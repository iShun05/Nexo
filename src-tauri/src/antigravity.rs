use crate::providers::{binary_candidates, Turn};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::{
    fs,
    io::{BufRead, BufReader, Write},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::{self, Receiver, RecvTimeoutError},
    },
    thread,
    time::{Duration, Instant},
};

const LOGIN_HINT: &str = "abre una terminal, ejecuta agy y completa el inicio de sesión de Google. después, actualiza la conexión en iNexo.";
const POLL: Duration = Duration::from_millis(100);
const RPC_TIMEOUT: Duration = Duration::from_secs(12);

pub(crate) fn acp_binary() -> Result<PathBuf, String> {
    let candidates = binary_candidates("agy");
    let mut failure = "instala Antigravity CLI 1.5.0 o posterior para usar ACP.".to_owned();
    for path in candidates {
        match check_version(&path) {
            Ok(()) => return Ok(path),
            Err(error) => failure = error,
        }
    }
    Err(failure)
}

pub(crate) fn status() -> Value {
    let path = match acp_binary() {
        Ok(path) => path,
        Err(error) => {
            return json!({"installed":!binary_candidates("agy").is_empty(),"authenticated":false,"error":error})
        }
    };
    let result = (|| {
        let cwd = std::env::temp_dir()
            .canonicalize()
            .map_err(|_| "no se pudo abrir la carpeta temporal.".to_string())?;
        let mut agent = Agent::start(&path, &cwd, false)?;
        let caps = agent.initialize(None)?;
        let (id, session) = agent.session(&cwd, None)?;
        let (models, default_model) = model_inventory(&session);
        if caps
            .pointer("/agentCapabilities/sessionCapabilities/close")
            .is_some_and(Value::is_object)
        {
            let _ = agent.request("session/close", json!({"sessionId":id}));
        }
        let mut result = json!({"installed":true, "authenticated":true, "models":models, "defaultModel": default_model});
        if execution_mode(&session, true).is_none() {
            result["hint"] = json!(
                "Antigravity se conectó, pero esta CLI no anuncia un modo de edición compatible."
            );
        }
        Ok::<_, String>(result)
    })();
    match result {
        Ok(status) => status,
        Err(error) => {
            json!({"installed":true, "authenticated":false, "needsLogin":error.to_lowercase().contains("autentic") || error.to_lowercase().contains("login") || error.to_lowercase().contains("auth"), "error":error, "hint":LOGIN_HINT})
        }
    }
}

pub(crate) fn run(turn: &Turn) -> Result<(), String> {
    let path = acp_binary()?;
    if turn.cancel.load(Ordering::Acquire) {
        return Ok(());
    }
    let mut agent = Agent::start(&path, &turn.cwd, turn.full_access)?;
    let initialized = agent.initialize(Some(&turn.cancel))?;
    let (id, session) = agent.session(&turn.cwd, Some(&turn.cancel))?;
    turn.progress(
        "provider-session",
        "iniciar sesión del agente",
        "done",
        "session",
    );
    if turn.cancel.load(Ordering::Acquire) {
        return Ok(());
    }
    let (models, default_model) = model_inventory(&session);
    if !models.is_empty() {
        turn.models(models.clone(), default_model);
    }
    let mut mode = execution_mode(&session, turn.full_access).ok_or_else(|| {
        if turn.full_access {
            "esta versión de Antigravity no anuncia un modo de edición compatible. actualiza la CLI."
        } else {
            "esta versión de Antigravity no anuncia un modo de planificación compatible."
        }.to_string()
    })?;
    if let Some(model) = &turn.model {
        if !models
            .iter()
            .any(|choice| choice["id"].as_str() == Some(model))
        {
            return Err("el modelo seleccionado ya no está disponible en Antigravity.".into());
        }
        let choice = model_choice(&session, model);
        choice.apply(&mut agent, &id, Some(&turn.cancel))?;
        mode.current = None;
    }
    mode.apply(&mut agent, &id, Some(&turn.cancel))?;
    if let Some(model) = turn.model.as_deref().or_else(|| {
        config_option(&session, "model")
            .and_then(|item| item["currentValue"].as_str())
            .or_else(|| session["models"]["currentModelId"].as_str())
    }) {
        turn.model_used(model);
    }

    let mut prompt = Vec::new();
    if !turn.text.trim().is_empty() {
        prompt.push(json!({"type":"text","text":turn.text}));
    }
    if !turn.images.is_empty()
        && initialized
            .pointer("/agentCapabilities/promptCapabilities/image")
            .and_then(Value::as_bool)
            != Some(true)
    {
        return Err("esta sesión de Antigravity no admite imágenes.".into());
    }
    for image in &turn.images {
        prompt.push(image_content(image)?);
    }
    if prompt.is_empty() {
        return Err("escribe un mensaje o adjunta una imagen.".into());
    }
    if turn.cancel.load(Ordering::Acquire) {
        return Ok(());
    }
    agent.prompt(&id, prompt, turn)
}

fn image_content(path: &Path) -> Result<Value, String> {
    let file_size = fs::metadata(path)
        .ok()
        .filter(|meta| meta.is_file())
        .map(|meta| meta.len());
    if !matches!(file_size, Some(1..=20_971_520)) {
        return Err("el adjunto no está disponible o supera los 20 MB.".into());
    }
    let bytes = fs::read(path).map_err(|_| "no se pudo leer la imagen adjunta.")?;
    let mime = if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        "image/png"
    } else if bytes.starts_with(b"\xff\xd8\xff") {
        "image/jpeg"
    } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
        "image/webp"
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        "image/gif"
    } else {
        return Err("el adjunto debe ser una imagen PNG, JPEG, WEBP o GIF.".into());
    };
    Ok(json!({"type":"image","mimeType":mime,"data":STANDARD.encode(bytes)}))
}

struct Selection<'a> {
    config_id: Option<&'a str>,
    legacy_method: &'static str,
    legacy_field: &'static str,
    value: &'a str,
    current: Option<&'a str>,
}

impl Selection<'_> {
    fn apply(
        &self,
        agent: &mut Agent,
        session: &str,
        cancel: Option<&AtomicBool>,
    ) -> Result<(), String> {
        if self.current == Some(self.value) {
            return Ok(());
        }
        if let Some(config_id) = self.config_id {
            let result = agent.call(
                "session/set_config_option",
                json!({
                    "sessionId":session, "configId":config_id, "value":self.value,
                }),
                cancel,
            )?;
            let applied =
                config_options(&result).find(|item| item["id"].as_str() == Some(config_id));
            if applied.and_then(|item| item["currentValue"].as_str()) != Some(self.value) {
                return Err("Antigravity no confirmó el ajuste de la sesión.".into());
            }
        } else {
            let mut params = json!({"sessionId":session});
            params[self.legacy_field] = json!(self.value);
            agent.call(self.legacy_method, params, cancel)?;
        }
        Ok(())
    }
}

fn config_options(session: &Value) -> impl Iterator<Item = &Value> {
    session["configOptions"].as_array().into_iter().flatten()
}

fn config_option<'a>(session: &'a Value, category: &str) -> Option<&'a Value> {
    config_options(session).find(|item| item["category"].as_str() == Some(category))
}

fn options(value: &Value) -> impl Iterator<Item = &Value> {
    value.as_array().into_iter().flatten().flat_map(|entry| {
        entry["options"]
            .as_array()
            .map_or_else(|| std::slice::from_ref(entry), Vec::as_slice)
    })
}

fn execution_mode(session: &Value, full_access: bool) -> Option<Selection<'_>> {
    let (source, id_key, config_id, current) = if let Some(config) = config_option(session, "mode")
    {
        (
            &config["options"],
            "value",
            Some(config["id"].as_str()?),
            config["currentValue"].as_str(),
        )
    } else {
        let modes = &session["modes"];
        (
            &modes["availableModes"],
            "id",
            None,
            modes["currentModeId"].as_str(),
        )
    };
    let candidates: &[&str] = if full_access {
        &["auto_edit", "auto", "default"]
    } else {
        &["plan"]
    };
    let value = candidates.iter().copied().find(|&name| {
        current == Some(name) || options(source).any(|item| item[id_key].as_str() == Some(name))
    })?;
    Some(Selection {
        config_id,
        legacy_method: "session/set_mode",
        legacy_field: "modeId",
        value,
        current,
    })
}

fn model_inventory(session: &Value) -> (Vec<Value>, Option<String>) {
    let (source, key, current) = if let Some(config) = config_option(session, "model") {
        (&config["options"], "value", config["currentValue"].as_str())
    } else {
        let models = &session["models"];
        (
            &models["availableModels"],
            "modelId",
            models["currentModelId"].as_str(),
        )
    };
    let inventory = options(source)
        .filter_map(|option| {
            let id = option[key].as_str()?;
            Some(json!({"id":id, "label":option["name"].as_str().unwrap_or(id)}))
        })
        .collect();
    (inventory, current.map(str::to_owned))
}

fn model_choice<'a>(session: &'a Value, model: &'a str) -> Selection<'a> {
    let config = config_option(session, "model");
    Selection {
        config_id: config.and_then(|item| item["id"].as_str()),
        legacy_method: "session/set_model",
        legacy_field: "modelId",
        value: model,
        current: config
            .and_then(|item| item["currentValue"].as_str())
            .or_else(|| {
                session
                    .pointer("/models/currentModelId")
                    .and_then(Value::as_str)
            }),
    }
}

fn command(path: &Path) -> Command {
    #[allow(unused_mut)]
    let mut command = Command::new(path);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    command
}

fn check_version(path: &Path) -> Result<(), String> {
    let mut child = command(path)
        .arg("--version")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| "no se pudo ejecutar Antigravity CLI.".to_string())?;
    let deadline = Instant::now() + Duration::from_secs(3);
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if Instant::now() < deadline => thread::sleep(POLL),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return Err("Antigravity CLI no informó su versión.".into());
            }
        }
    }
    let output = child
        .wait_with_output()
        .map_err(|_| "no se pudo leer la versión de Antigravity CLI.")?;
    let stdout = String::from_utf8_lossy(&output.stdout);
    let Some((major, minor)) = stdout.split_whitespace().find_map(|part| {
        let mut numbers = part.trim_start_matches('v').split('.');
        let major = numbers.next()?.parse::<u32>().ok()?;
        let minor = numbers.next()?.parse::<u32>().ok()?;
        let _patch = numbers.next()?;
        Some((major, minor))
    }) else {
        return Err("no se pudo comprobar la versión de Antigravity CLI.".into());
    };
    if (major, minor) < (1, 5) {
        return Err(format!(
            "Antigravity CLI {} requiere una actualización. instala la versión 1.5.0 o posterior para usar ACP.",
            stdout.trim()
        ));
    }
    Ok(())
}

struct Agent {
    child: Child,
    stdin: Option<ChildStdin>,
    frames: Receiver<Value>,
    next_id: u64,
}

impl Agent {
    fn start(path: &PathBuf, cwd: &Path, full_access: bool) -> Result<Self, String> {
        let mut process = command(path);
        process.arg("acp");
        if !full_access {
            process.arg("--sandbox");
        }
        let mut child = process
            .current_dir(cwd)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| "no se pudo iniciar Antigravity ACP.".to_string())?;
        let stdin = child.stdin.take();
        let stdout = child.stdout.take().expect("stdout is piped");
        let (sender, frames) = mpsc::channel();
        thread::spawn(move || {
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                if let Ok(message) = serde_json::from_str::<Value>(&line) {
                    if message["jsonrpc"] == "2.0" && sender.send(message).is_err() {
                        break;
                    }
                }
            }
        });
        Ok(Self {
            child,
            stdin,
            frames,
            next_id: 1,
        })
    }

    fn initialize(&mut self, cancel: Option<&AtomicBool>) -> Result<Value, String> {
        let response = self.call("initialize", json!({
            "protocolVersion":1,
            "clientInfo":{"name":"nexo", "title":"iNexo", "version":env!("CARGO_PKG_VERSION")},
            "clientCapabilities":{"fs":{"readTextFile":false,"writeTextFile":false},"terminal":false},
        }), cancel)?;
        if response["protocolVersion"].as_u64() != Some(1) {
            return Err("Antigravity no negoció la versión 1 del protocolo ACP.".into());
        }
        Ok(response)
    }

    fn session(
        &mut self,
        cwd: &Path,
        cancel: Option<&AtomicBool>,
    ) -> Result<(String, Value), String> {
        let response = self.call("session/new", json!({"cwd":cwd, "mcpServers":[]}), cancel)?;
        let id = response["sessionId"]
            .as_str()
            .filter(|id| !id.is_empty())
            .ok_or_else(|| "Antigravity devolvió una sesión ACP incompleta.".to_string())?
            .to_owned();
        Ok((id, response))
    }

    fn write(&mut self, value: Value) -> Result<(), String> {
        let stdin = self
            .stdin
            .as_mut()
            .ok_or("la conexión con Antigravity está cerrada.")?;
        serde_json::to_writer(&mut *stdin, &value)
            .map_err(|_| "no se pudo enviar la solicitud a Antigravity.")?;
        stdin
            .write_all(b"\n")
            .and_then(|()| stdin.flush())
            .map_err(|_| "se interrumpió la conexión con Antigravity.".into())
    }

    fn request(&mut self, method: &str, params: Value) -> Result<u64, String> {
        let id = self.next_id;
        self.next_id += 1;
        self.write(json!({"jsonrpc":"2.0", "id":id, "method":method, "params":params}))?;
        Ok(id)
    }

    fn next(&mut self) -> Result<Option<Value>, String> {
        match self.frames.recv_timeout(POLL) {
            Ok(message) => Ok(Some(message)),
            Err(RecvTimeoutError::Timeout) => Ok(None),
            Err(RecvTimeoutError::Disconnected) => {
                Err("se cerró la conexión con Antigravity ACP.".into())
            }
        }
    }

    fn handle_request(
        &mut self,
        message: &Value,
        cancelled: bool,
        approve: Option<&dyn Fn(&str) -> bool>,
    ) -> Result<bool, String> {
        let (Some(method), Some(id)) = (message["method"].as_str(), message.get("id")) else {
            return Ok(false);
        };
        let mut response = json!({"jsonrpc":"2.0", "id":id});
        if method == "session/request_permission" {
            let params = &message["params"];
            let options = params["options"].as_array();
            let option_id = |kind: &str| {
                options
                    .and_then(|options| options.iter().find(|option| option["kind"] == kind))
                    .and_then(|option| option["optionId"].as_str())
            };
            let granted = !cancelled
                && option_id("allow_once").is_some()
                && approve.is_some_and(|ask| {
                    let title = params["toolCall"]["title"]
                        .as_str()
                        .unwrap_or("Antigravity solicita ejecutar una herramienta.");
                    let title: String = title.chars().take(300).collect();
                    ask(&title)
                });
            let selected = if cancelled {
                None
            } else if granted {
                option_id("allow_once")
            } else {
                option_id("reject_once")
            };
            let outcome = selected.map_or_else(
                || json!({"outcome":"cancelled"}),
                |id| json!({"outcome":"selected", "optionId":id}),
            );
            response["result"] = json!({"outcome":outcome});
        } else {
            response["error"] = json!({"code":-32601,"message":"Client capability not available."});
        }
        self.write(response)?;
        Ok(true)
    }

    fn call(
        &mut self,
        method: &str,
        params: Value,
        cancel: Option<&AtomicBool>,
    ) -> Result<Value, String> {
        let id = self.request(method, params)?;
        let deadline = Instant::now() + RPC_TIMEOUT;
        while Instant::now() < deadline {
            if cancel.is_some_and(|cancel| cancel.load(Ordering::Acquire)) {
                return Err("se canceló el turno de Antigravity.".into());
            }
            let Some(message) = self.next()? else {
                continue;
            };
            if !self.handle_request(&message, false, None)? && message["id"].as_u64() == Some(id) {
                return reply_result(message, method);
            }
        }
        Err(format!("Antigravity no respondió a tiempo ({method})."))
    }

    fn prompt(&mut self, id: &str, prompt: Vec<Value>, turn: &Turn) -> Result<(), String> {
        let method = "session/prompt";
        let request = self.request(method, json!({"sessionId":id, "prompt":prompt}))?;
        let deadline = Instant::now() + Duration::from_secs(20 * 60);
        let mut last_output = Instant::now();
        let mut cancel_deadline = None;
        while Instant::now() < deadline {
            if cancel_deadline.is_none() && last_output.elapsed() > Duration::from_secs(150) {
                let _ = self.cancel(id);
                return Err("Antigravity no devolvió texto en 150 segundos. prueba otro modelo o un hilo nuevo.".into());
            }
            if turn.cancel.load(Ordering::Acquire) && cancel_deadline.is_none() {
                let _ = self.cancel(id);
                cancel_deadline = Some(Instant::now() + Duration::from_secs(2));
            }
            if cancel_deadline.is_some_and(|deadline| Instant::now() >= deadline) {
                return Ok(());
            }
            let message = match self.next() {
                Ok(Some(message)) => message,
                Ok(None) => continue,
                Err(_) if cancel_deadline.is_some() => return Ok(()),
                Err(error) => return Err(error),
            };
            let approve = if turn.full_access
                && message.pointer("/params/sessionId").and_then(Value::as_str) == Some(id)
            {
                turn.approve
            } else {
                None
            };
            if self.handle_request(&message, cancel_deadline.is_some(), approve)? {
                last_output = Instant::now();
                continue;
            }
            if message["id"].as_u64() == Some(request) {
                if cancel_deadline.is_some() {
                    return Ok(());
                }
                let result = reply_result(message, method)?;
                return match result["stopReason"].as_str() {
                    Some(
                        "end_turn" | "refusal" | "max_tokens" | "max_turn_requests" | "cancelled",
                    ) => Ok(()),
                    _ => Err("Antigravity devolvió un estado de turno desconocido.".into()),
                };
            }
            if message["method"] != "session/update"
                || message.pointer("/params/sessionId").and_then(Value::as_str) != Some(id)
            {
                continue;
            }
            let update = &message["params"]["update"];
            match update["sessionUpdate"].as_str() {
                Some("usage_update") => {
                    turn.token_metrics(update["used"].as_u64(), update["size"].as_u64(), None);
                }
                Some("agent_message_chunk") if update["content"]["type"] == "text" => {
                    if let Some(text) = update["content"]["text"].as_str() {
                        last_output = Instant::now();
                        turn.delta(text);
                    }
                }
                Some("tool_call" | "tool_call_update") => {
                    last_output = Instant::now();
                    if let Some(id) = update["toolCallId"].as_str() {
                        let label = match update["kind"].as_str() {
                            Some("read") => "lectura de recurso",
                            Some("edit") => "edición de archivos",
                            Some("search") => "búsqueda",
                            Some("execute") => "ejecución de herramienta",
                            Some("fetch") => "consulta de recurso remoto",
                            Some("think") => "preparación de un paso",
                            _ => "llamada a herramienta",
                        };
                        let state = match update["status"].as_str() {
                            Some("completed") => "done",
                            Some("failed") => "error",
                            Some("pending") => "pending",
                            _ => "running",
                        };
                        turn.progress(id, label, state, "tool");
                    }
                }
                Some("current_mode_update")
                    if !turn.full_access && update["currentModeId"] != "plan" =>
                {
                    let _ = self.cancel(id);
                    return Err(
                        "Antigravity salió del modo de planificación y se detuvo el turno.".into(),
                    );
                }
                Some("config_option_update") => {
                    if !turn.full_access
                        && config_option(update, "mode")
                            .is_some_and(|mode| mode["currentValue"] != "plan")
                    {
                        let _ = self.cancel(id);
                        return Err(
                            "Antigravity salió del modo de planificación y se detuvo el turno."
                                .into(),
                        );
                    }
                }
                _ => {}
            }
        }
        let _ = self.cancel(id);
        Err("el turno de Antigravity superó el tiempo de espera.".into())
    }

    fn cancel(&mut self, id: &str) -> Result<(), String> {
        self.write(json!({"jsonrpc":"2.0", "method":"session/cancel", "params":{"sessionId":id}}))
    }
}

impl Drop for Agent {
    fn drop(&mut self) {
        drop(self.stdin.take());
        let deadline = Instant::now() + Duration::from_millis(250);
        while Instant::now() < deadline {
            match self.child.try_wait() {
                Ok(Some(_)) => return,
                Ok(None) => thread::sleep(Duration::from_millis(20)),
                Err(_) => break,
            }
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn reply_result(message: Value, method: &str) -> Result<Value, String> {
    if let Some(error) = message.get("error") {
        let description = error["message"].as_str().unwrap_or("").to_ascii_lowercase();
        if description.contains("sign in")
            || description.contains("not logged in")
            || description.contains("authentication required")
            || description.contains("login required")
            || description.contains("not authenticated")
        {
            return Err(LOGIN_HINT.into());
        }
        if description.contains("language server failed") {
            return Err("Antigravity no pudo arrancar su servidor local. comprueba que la CLI pueda abrir una sesión.".into());
        }
        let code = error["code"].as_i64().unwrap_or_default();
        return Err(format!(
            "Antigravity rechazó la solicitud ({method}, {code})."
        ));
    }
    message
        .get("result")
        .cloned()
        .ok_or_else(|| "Antigravity devolvió una respuesta ACP incompleta.".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn selects_advertised_modes_for_editing_and_review() {
        let config = json!({"configOptions":[{
            "id":"execution", "category":"mode", "currentValue":"plan",
            "options":[{"value":"plan"},{"value":"auto_edit"},{"value":"yolo"}]
        }]});
        assert_eq!(execution_mode(&config, true).unwrap().value, "auto_edit");
        assert_eq!(execution_mode(&config, false).unwrap().value, "plan");
        let legacy = json!({"modes":{"currentModeId":"default",
            "availableModes":[{"id":"default"},{"id":"yolo"}]}});
        assert_eq!(execution_mode(&legacy, true).unwrap().value, "default");
        assert!(execution_mode(&legacy, false).is_none());
    }
}
