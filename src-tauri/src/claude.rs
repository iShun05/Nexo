use crate::providers::{find_binary, Turn};
use serde_json::{json, Value};
use std::{
    cell::RefCell,
    collections::{HashMap, HashSet},
    io::{BufRead, BufReader, Read, Write},
    path::Path,
    process::{Child, Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc, LazyLock, Mutex,
    },
    thread,
    time::{Duration, Instant},
};

const LOGIN_HINT: &str =
    "conecta tu cuenta de Claude para que inexo pueda usar la sesión de Claude Code.";

pub(crate) fn status() -> Value {
    let Some(binary) = find_binary("claude") else {
        return json!({"installed":false,"authenticated":false,"hint":"instala Claude Code para conectar tu suscripción."});
    };
    let Ok(output) = Command::new(&binary)
        .args(["auth", "status", "--json"])
        .output()
    else {
        return json!({"installed":true,"authenticated":false,"hint":LOGIN_HINT});
    };
    let status: Value = serde_json::from_slice(&output.stdout).unwrap_or_default();
    let authenticated = status["loggedIn"] == true;
    let mut response =
        json!({"installed":true,"authenticated":authenticated,"needsLogin":!authenticated});
    if authenticated {
        response["plan"] = status["subscriptionType"].clone();
        if let Some(catalog) = cached_catalog(&binary) {
            response["models"] = catalog["models"].clone();
            response["defaultModel"] = catalog["defaultModel"].clone();
            response["defaultModelLabel"] = catalog["defaultModelLabel"].clone();
        } else {
            response["models"] = json!([
                {"id":"sonnet","label":"Sonnet"},
                {"id":"opus","label":"Opus"},
                {"id":"haiku","label":"Haiku"}
            ]);
        }
    } else {
        response["hint"] = json!(LOGIN_HINT);
    }
    response
}

static CATALOG: Mutex<Option<(Instant, Value)>> = Mutex::new(None);

fn cached_catalog(binary: &Path) -> Option<Value> {
    let mut cache = CATALOG.lock().ok()?;
    if let Some((at, item)) = cache.as_ref() {
        if at.elapsed() < Duration::from_secs(120) {
            return Some(item.clone());
        }
    }
    let item = probe_catalog(binary)?;
    *cache = Some((Instant::now(), item.clone()));
    Some(item)
}

fn probe_catalog(binary: &Path) -> Option<Value> {
    let mut command = Command::new(binary);
    command.current_dir(std::env::temp_dir()).args([
        "-p",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--verbose",
        "--tools",
        "",
        "--setting-sources",
        "",
        "--strict-mcp-config",
        "--no-session-persistence",
        "--settings",
        r#"{"disableAllHooks":true}"#,
    ]);
    let (_child, stdout, mut stdin) = ManagedChild::start(&mut command).ok()?;
    let (send, receive) = mpsc::sync_channel(1);
    stdin.write_all(b"{\"type\":\"control_request\",\"request_id\":\"nexo-models\",\"request\":{\"subtype\":\"initialize\"}}\n").ok()?;
    drop(stdin);
    thread::spawn(move || {
        let mut line = String::new();
        let mut reader = BufReader::new(stdout).take(LIMIT_EVENT as u64);
        while reader.read_line(&mut line).is_ok_and(|size| size > 0) {
            if let Ok(value) = serde_json::from_str::<Value>(&line) {
                if value
                    .pointer("/response/request_id")
                    .and_then(Value::as_str)
                    == Some("nexo-models")
                {
                    let _ = send.send(model_catalog(&value["response"]["response"]));
                    return;
                }
            }
            line.clear();
        }
    });
    receive.recv_timeout(Duration::from_secs(4)).ok()?
}

fn model_catalog(response: &Value) -> Option<Value> {
    let raw = response["models"].as_array()?;
    let default_id = raw
        .iter()
        .find(|model| model["value"] == "default")
        .and_then(|model| model["resolvedModel"].as_str());
    let mut default_label = None;
    let models: Vec<_> = raw
        .iter()
        .filter_map(|model| {
            let id = model["value"].as_str()?;
            if id == "default" {
                return None;
            }
            let label = model["displayName"].as_str().unwrap_or(id);
            let resolved = model["resolvedModel"].as_str().unwrap_or(id);
            if Some(resolved) == default_id && default_label.is_none() {
                default_label = Some(label);
            }
            Some(json!({"id":id,"label":label,"version":resolved}))
        })
        .collect();
    Some(
        json!({"models":models,"defaultModel":default_id,"defaultModelLabel":default_label.or(default_id)}),
    )
}

fn token_count(usage: &Value) -> Option<u64> {
    usage["input_tokens"].as_u64().map(|input| {
        [
            "cache_read_input_tokens",
            "cache_creation_input_tokens",
            "output_tokens",
        ]
        .iter()
        .fold(input, |sum, key| {
            sum.saturating_add(usage[*key].as_u64().unwrap_or(0))
        })
    })
}

#[derive(Default)]
struct Telemetry {
    model: Option<String>,
    last: Option<u64>,
    input: Option<u64>,
    windows: HashMap<String, Value>,
}

impl Telemetry {
    fn observe(&mut self, turn: &Turn<'_>, frame: &Value) {
        let event = &frame["event"];
        let reported_model = match frame["type"].as_str() {
            Some("system") if frame["subtype"] == "init" => frame["model"].as_str(),
            Some("assistant") => frame["message"]["model"].as_str(),
            Some("stream_event") if event["type"] == "message_start" => {
                event["message"]["model"].as_str()
            }
            _ => None,
        };
        if let Some(model) =
            reported_model.filter(|model| !model.is_empty() && !model.starts_with('<'))
        {
            if self.model.as_deref() != Some(model) {
                self.model = Some(model.to_owned());
                turn.model_used(model);
            }
        }
        if frame["type"] == "rate_limit_event" {
            let info = &frame["rate_limit_info"];
            if let (Some(bucket), Some(ratio)) =
                (info["rateLimitType"].as_str(), info["utilization"].as_f64())
            {
                if (0.0..=1.0).contains(&ratio) {
                    let label = match bucket {
                        "five_hour" => "5 horas",
                        "seven_day" => "Semanal",
                        "seven_day_opus" => "Semanal · Opus",
                        "seven_day_sonnet" => "Semanal · Sonnet",
                        other => other,
                    };
                    self.windows.insert(bucket.to_owned(), json!({"label":label,"usedPercent":ratio*100.0,"resetsAt":info["resetsAt"]}));
                    let mut ordered: Vec<_> = self.windows.iter().collect();
                    ordered.sort_by_key(|(key, _)| *key);
                    turn.limits(
                        ordered
                            .into_iter()
                            .map(|(_, value)| value.clone())
                            .collect(),
                    );
                }
            }
        }
        let mut total = None;
        let mut context = None;
        match frame["type"].as_str() {
            Some("stream_event") if event["type"] == "message_start" => {
                let usage = &event["message"]["usage"];
                self.input = token_count(usage).map(|count| {
                    count.saturating_sub(usage["output_tokens"].as_u64().unwrap_or(0))
                });
                self.last = token_count(usage);
            }
            Some("stream_event") if event["type"] == "message_delta" => {
                if let (Some(input), Some(output)) =
                    (self.input, event["usage"]["output_tokens"].as_u64())
                {
                    self.last = Some(input.saturating_add(output));
                }
            }
            Some("assistant") => {
                if let Some(count) = token_count(&frame["message"]["usage"]) {
                    self.last = Some(count);
                } else {
                    return;
                }
            }
            Some("result") => {
                total = token_count(&frame["usage"]);
                context = self
                    .model
                    .as_deref()
                    .and_then(|id| frame["modelUsage"][id]["contextWindow"].as_u64());
            }
            _ => return,
        }
        turn.token_metrics(self.last, context, total);
    }
}

const LIMIT_TEXT: usize = 32 * 1024;
const LIMIT_EVENT: usize = 256 * 1024;
const IDLE_TIMEOUT: Duration = Duration::from_secs(45);
const TURN_TIMEOUT: Duration = Duration::from_secs(120);
const POLL: Duration = Duration::from_millis(100);
const BLOCK_PROTOCOL: &str =
    "se detuvo Claude porque estaba emitiendo llamadas a herramientas en la respuesta.";
const BLOCK_REPEAT: &str = "se detuvo Claude porque estaba repitiendo el mismo texto.";
const BLOCK_SIZE: &str = "se detuvo Claude porque la respuesta superó el límite de tamaño.";
const BLOCK_IDLE: &str = "se detuvo Claude porque dejó de enviar texto.";
const BLOCK_TIME: &str = "se detuvo Claude al alcanzar el tiempo máximo de respuesta.";
const BLOCK_TURNS: &str = "se detuvo Claude al alcanzar el límite de pasos de esta petición.";
const BLOCK_TOOL_REPEAT: &str = "se detuvo Claude porque repitió la misma operación varias veces.";
const AGENT_IDLE_TIMEOUT: Duration = Duration::from_secs(180);
const AGENT_TURN_TIMEOUT: Duration = Duration::from_secs(15 * 60);
const NO_TOOLS_PROMPT: &str = "Eres el asistente de texto de inexo. Responde directamente en el idioma del usuario. No tienes herramientas disponibles. No escribas llamadas simuladas, etiquetas de invocación, planes internos ni mensajes que afirmen haber ejecutado acciones. Si una solicitud requiere acceso al equipo, explica brevemente esa limitación y ofrece una instrucción o un parche de texto cuando proceda. Termina después de la respuesta.";

type RunningChild = Arc<Mutex<Option<Child>>>;

#[derive(Default)]
struct ClaudeProcesses {
    closed: bool,
    children: HashMap<u32, RunningChild>,
}

static PROCESSES: LazyLock<Mutex<ClaudeProcesses>> = LazyLock::new(Default::default);

struct ManagedChild {
    child: RunningChild,
    id: u32,
}

impl ManagedChild {
    fn start(
        command: &mut Command,
    ) -> Result<(Self, std::process::ChildStdout, std::process::ChildStdin), String> {
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            command.process_group(0);
        }
        let mut processes = PROCESSES
            .lock()
            .map_err(|_| "no se pudo preparar el proceso de Claude.")?;
        if processes.closed {
            return Err("inexo se está cerrando.".into());
        }
        let mut child = command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| "no se pudo ejecutar Claude Code.")?;
        let stdout = child.stdout.take().expect("configured stdout");
        let stdin = child.stdin.take().expect("configured stdin");
        let id = child.id();
        let child = Arc::new(Mutex::new(Some(child)));
        processes.children.insert(id, child.clone());
        Ok((Self { child, id }, stdout, stdin))
    }
}

fn stop_child(slot: &mut Option<Child>) {
    let Some(mut child) = slot.take() else {
        return;
    };
    #[cfg(unix)]
    {
        // Stop descendants before reaping the group leader. The slot is consumed once.
        unsafe {
            libc::killpg(child.id() as libc::pid_t, libc::SIGKILL);
        }
    }
    let _ = child.kill();
    let _ = child.wait();
}

impl Drop for ManagedChild {
    fn drop(&mut self) {
        let mut processes = PROCESSES.lock().unwrap_or_else(|err| err.into_inner());
        processes.children.remove(&self.id);
        stop_child(&mut self.child.lock().unwrap_or_else(|err| err.into_inner()));
    }
}

pub(crate) fn shutdown() {
    let mut processes = PROCESSES.lock().unwrap_or_else(|err| err.into_inner());
    processes.closed = true;
    for child in processes.children.values() {
        stop_child(&mut child.lock().unwrap_or_else(|err| err.into_inner()));
    }
}

pub(crate) fn is_stream_abort(error: &str) -> bool {
    matches!(
        error,
        BLOCK_PROTOCOL
            | BLOCK_REPEAT
            | BLOCK_SIZE
            | BLOCK_IDLE
            | BLOCK_TIME
            | BLOCK_TURNS
            | BLOCK_TOOL_REPEAT
    )
}

pub(crate) fn contains_tool_markup(text: &str) -> bool {
    let text = text.to_ascii_lowercase();
    [
        "<invoke",
        "<function_calls",
        "<function_call",
        "<tool_call",
        "<tool_use",
        "<parameter name=",
    ]
    .iter()
    .any(|marker| text.contains(marker))
}

#[derive(Default)]
struct StreamGuard {
    text: String,
    emitted: usize,
}

impl StreamGuard {
    fn push(&mut self, chunk: &str, emit: &impl Fn(&str)) -> Result<(), String> {
        if self.text.len().saturating_add(chunk.len()) > LIMIT_TEXT {
            return Err(BLOCK_SIZE.into());
        }
        self.text.push_str(chunk);
        if contains_tool_markup(&self.text) {
            return Err(BLOCK_PROTOCOL.into());
        }
        if repeated_tail(self.text.as_bytes()) {
            return Err(BLOCK_REPEAT.into());
        }
        // Hold back enough text to recognize a marker split across stream events.
        let mut end = self.text.len().saturating_sub(48);
        while !self.text.is_char_boundary(end) {
            end -= 1;
        }
        if end > self.emitted {
            emit(&self.text[self.emitted..end]);
            self.emitted = end;
        }
        Ok(())
    }

    fn flush(&self, emit: &impl Fn(&str)) {
        if self.emitted < self.text.len() {
            emit(&self.text[self.emitted..]);
        }
    }
}

fn repeated_tail(text: &[u8]) -> bool {
    let end = text.len();
    (16..=1024.min(end / 3)).any(|length| {
        let block = &text[end - length..];
        block
            .iter()
            .filter(|byte| byte.is_ascii_alphabetic())
            .take(8)
            .count()
            == 8
            && text[end - length * 2..end - length] == *block
            && text[end - length * 3..end - length * 2] == *block
    })
}

#[derive(Clone, Copy)]
struct StreamLimits {
    idle: Duration,
    total: Duration,
}

pub(crate) fn run(turn: &Turn<'_>) -> Result<(), String> {
    if !turn.images.is_empty() {
        return Err("esta conexión con Claude Code admite mensajes de texto.".into());
    }
    let binary = find_binary("claude").ok_or("instala Claude Code para continuar.")?;
    let mut command = Command::new(binary);
    command.current_dir(&turn.cwd).args([
        "--print",
        "--input-format",
        "text",
        "--output-format",
        "stream-json",
        "--verbose",
        "--include-partial-messages",
        "--settings",
        r#"{"disableAllHooks":true,"disableAutoMode":true}"#,
        "--no-session-persistence",
    ]);
    let prompt = turn.text.trim_start();
    let explicit_mcp = prompt
        .strip_prefix("/claude-mcp")
        .filter(|rest| rest.starts_with(char::is_whitespace));
    if explicit_mcp.is_some() && !turn.full_access {
        return Err("Activa Acceso al equipo para usar /claude-mcp.".into());
    }
    let explicit_skill = turn.full_access && prompt.starts_with('/') && explicit_mcp.is_none();
    command.args([
        "--setting-sources",
        if explicit_skill || explicit_mcp.is_some() {
            "user"
        } else {
            ""
        },
    ]);
    if !explicit_skill {
        command.arg("--disable-slash-commands");
    }
    if explicit_mcp.is_none() {
        command.arg("--strict-mcp-config");
    }
    if turn.full_access {
        command.args([
            "--max-turns", "18", "--permission-mode", "bypassPermissions", "--tools", "default",
            "--append-system-prompt",
            "Trabajas en inexo. Usa tus herramientas nativas para la petición actual. El historial se incluye solo como contexto. Antes de responder, verifica el resultado de las acciones que afirmes haber completado.",
        ]);
    } else {
        command.args([
            "--max-turns",
            "1",
            "--permission-mode",
            "default",
            "--tools",
            "",
            "--system-prompt",
            NO_TOOLS_PROMPT,
        ]);
    }
    if let Some(model) = turn
        .model
        .as_deref()
        .filter(|model| !model.trim().is_empty())
    {
        command.arg(format!("--model={model}"));
    }
    let telemetry = RefCell::new(Telemetry::default());
    run_command(
        &mut command,
        explicit_mcp.map(str::trim_start).unwrap_or(&turn.text),
        &turn.cancel,
        StreamLimits {
            idle: if turn.full_access {
                AGENT_IDLE_TIMEOUT
            } else {
                IDLE_TIMEOUT
            },
            total: if turn.full_access {
                AGENT_TURN_TIMEOUT
            } else {
                TURN_TIMEOUT
            },
        },
        turn.full_access,
        |text| turn.delta(text),
        |id, label, state, kind| turn.progress(id, label, state, kind),
        |frame| telemetry.borrow_mut().observe(turn, frame),
    )
}

fn run_command(
    command: &mut Command,
    prompt: &str,
    cancel: &AtomicBool,
    limits: StreamLimits,
    allow_tools: bool,
    emit: impl Fn(&str),
    progress: impl Fn(&str, &str, &str, &str),
    observe: impl Fn(&Value),
) -> Result<(), String> {
    if cancel.load(Ordering::Acquire) {
        return Ok(());
    }
    let (_process, stdout, mut stdin) = ManagedChild::start(command)?;
    let input = prompt.as_bytes().to_vec();
    thread::spawn(move || {
        let _ = stdin.write_all(&input);
    });
    let (send, receive) = mpsc::sync_channel(48);
    thread::spawn(move || {
        let mut reader = BufReader::new(stdout);
        let mut line = Vec::new();
        loop {
            line.clear();
            match reader
                .by_ref()
                .take(LIMIT_EVENT as u64 + 1)
                .read_until(b'\n', &mut line)
            {
                Ok(0) | Err(_) => return,
                Ok(size) if size > LIMIT_EVENT => {
                    let _ = send.send(Err(BLOCK_SIZE));
                    return;
                }
                Ok(_) => {}
            }
            if let Ok(event) = serde_json::from_slice::<Value>(&line) {
                if send.send(Ok(event)).is_err() {
                    return;
                }
            }
        }
    });

    let mut stream = StreamGuard::default();
    let started = Instant::now();
    let mut last_activity = started;
    let mut tool_ids = HashSet::new();
    let mut previous_tool = None;
    let mut consecutive = 0;
    loop {
        if cancel.load(Ordering::Acquire) {
            return Ok(());
        }
        let now = Instant::now();
        if now.duration_since(started) >= limits.total {
            return Err(BLOCK_TIME.into());
        }
        if now.duration_since(last_activity) >= limits.idle {
            return Err(BLOCK_IDLE.into());
        }
        let event = match receive.recv_timeout(POLL) {
            Ok(event) => event?,
            Err(mpsc::RecvTimeoutError::Timeout) => continue,
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                return Err("Claude cerró el turno sin confirmar que había terminado.".into())
            }
        };
        observe(&event);
        if event["type"] == "system" && event["subtype"] == "init" {
            progress(
                "provider-session",
                "iniciar sesión del agente",
                "done",
                "session",
            );
        }
        let partial_tool = event
            .pointer("/event/content_block/type")
            .and_then(Value::as_str)
            == Some("tool_use");
        if !allow_tools && partial_tool {
            return Err(BLOCK_PROTOCOL.into());
        }
        let blocks = event.pointer("/message/content").and_then(Value::as_array);
        if event["type"] == "assistant" {
            for block in blocks
                .into_iter()
                .flatten()
                .filter(|item| item["type"] == "tool_use")
            {
                if !allow_tools {
                    return Err(BLOCK_PROTOCOL.into());
                }
                let Some(id) = block["id"].as_str() else {
                    continue;
                };
                if !tool_ids.insert(id.to_owned()) {
                    continue;
                }
                let signature = (block["name"].clone(), block["input"].clone());
                if previous_tool.as_ref() == Some(&signature) {
                    consecutive += 1;
                    if consecutive >= 3 {
                        return Err(BLOCK_TOOL_REPEAT.into());
                    }
                } else {
                    previous_tool = Some(signature);
                    consecutive = 1;
                }
                let label = match block["name"].as_str() {
                    Some("Bash") => "comando de terminal",
                    Some("Write" | "Edit" | "MultiEdit") => "edición de archivos",
                    Some("Read") => "lectura de archivo",
                    Some("Glob") => "búsqueda de archivos",
                    Some("Grep") => "búsqueda en el contenido",
                    Some("WebSearch") => "búsqueda web",
                    Some("WebFetch") => "lectura de página web",
                    _ => "herramienta de Claude",
                };
                progress(id, label, "running", "tool");
                last_activity = now;
            }
        } else if allow_tools && event["type"] == "user" {
            for block in blocks
                .into_iter()
                .flatten()
                .filter(|item| item["type"] == "tool_result")
            {
                if let Some(id) = block["tool_use_id"]
                    .as_str()
                    .filter(|id| tool_ids.contains(*id))
                {
                    let state = if block["is_error"] == true {
                        "error"
                    } else {
                        "done"
                    };
                    progress(id, "resultado de la herramienta", state, "tool");
                    last_activity = now;
                }
            }
        }
        if event["type"] == "stream_event"
            && event.pointer("/event/delta/type").and_then(Value::as_str) == Some("text_delta")
        {
            if let Some(text) = event
                .pointer("/event/delta/text")
                .and_then(Value::as_str)
                .filter(|text| !text.is_empty())
            {
                stream.push(text, &emit)?;
                last_activity = now;
            }
        }
        if event["type"] != "result" {
            continue;
        }
        if event["subtype"] == "error_max_turns" {
            return Err(BLOCK_TURNS.into());
        }
        let result = event["result"]
            .as_str()
            .or_else(|| event["errors"][0].as_str())
            .unwrap_or("");
        if event["is_error"] == true || event["subtype"] != "success" {
            return Err(if result.to_ascii_lowercase().contains("not logged in") {
                "Claude Code no tiene una sesión válida. usa Conectar Claude Code y vuelve a intentarlo.".into()
            } else if result.is_empty() {
                "Claude Code no pudo responder.".into()
            } else {
                result.chars().take(400).collect()
            });
        }
        if allow_tools
            && event["permission_denials"]
                .as_array()
                .is_some_and(|items| !items.is_empty())
        {
            progress(
                "provider-permissions",
                "Claude informó de permisos denegados",
                "error",
                "tool",
            );
        }
        if !result.is_empty() && result != stream.text {
            // Validate the final answer as well, without emitting a second copy of streamed text.
            StreamGuard::default().push(result, &|_| {})?;
        }
        if stream.text.trim().is_empty() {
            if result.trim().is_empty() {
                return Err("Claude Code no devolvió texto.".into());
            }
            emit(result);
        } else {
            stream.flush(&emit);
        }
        return Ok(());
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    fn replay(lines: &[Value], hang: bool) -> (Result<(), String>, String) {
        replay_mode(lines, hang, false)
    }

    fn replay_mode(lines: &[Value], hang: bool, allow_tools: bool) -> (Result<(), String>, String) {
        use std::cell::RefCell;
        let wire = lines
            .iter()
            .map(Value::to_string)
            .collect::<Vec<_>>()
            .join("\n");
        let mut command = Command::new("/bin/sh");
        command.args([
            "-c",
            if hang {
                "printf '%s\n' \"$1\"; sleep 30"
            } else {
                "printf '%s\n' \"$1\""
            },
            "mock-claude",
            &wire,
        ]);
        let text = RefCell::new(String::new());
        let result = run_command(
            &mut command,
            "prueba local",
            &AtomicBool::new(false),
            StreamLimits {
                idle: Duration::from_millis(220),
                total: Duration::from_secs(2),
            },
            allow_tools,
            |chunk| text.borrow_mut().push_str(chunk),
            |_, _, _, _| {},
            |_| {},
        );
        (result, text.into_inner())
    }

    fn delta(chunk: &str) -> Value {
        json!({"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":chunk}}})
    }

    #[test]
    fn catalog_uses_provider_resolved_ids_and_default() {
        let catalog = model_catalog(&json!({"models":[
            {"value":"default","resolvedModel":"claude-opus-5-5","displayName":"Default"},
            {"value":"opus","resolvedModel":"claude-opus-5-5","displayName":"Opus 5.5"},
            {"value":"claude-sonnet-4-6","displayName":"Sonnet 4.6"}
        ]}))
        .unwrap();
        assert_eq!(catalog["defaultModel"], "claude-opus-5-5");
        assert_eq!(catalog["defaultModelLabel"], "Opus 5.5");
        assert_eq!(catalog["models"][0]["id"], "opus");
        assert_eq!(catalog["models"][1]["version"], "claude-sonnet-4-6");
    }

    #[test]
    fn context_counts_cache_and_output_without_guessing_when_missing() {
        assert_eq!(
            token_count(&json!({
                "input_tokens": 14, "cache_read_input_tokens": 1200,
                "cache_creation_input_tokens": 40, "output_tokens": 30
            })),
            Some(1284)
        );
        assert_eq!(token_count(&json!({})), None);
    }

    #[test]
    fn accepts_native_tool_events_only_in_agent_mode() {
        let events = [
            json!({"type":"assistant","message":{"content":[{"type":"tool_use","id":"tool-1","name":"Edit","input":{"file_path":"doc.txt"}}]}}),
            json!({"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"tool-1","content":"ok"}]}}),
            json!({"type":"result","subtype":"success","is_error":false,"result":"archivo editado."}),
        ];
        assert_eq!(
            replay_mode(&events, false, true),
            (Ok(()), "archivo editado.".into())
        );
        assert_eq!(replay(&events, false).0, Err(BLOCK_PROTOCOL.into()));
    }

    #[test]
    fn final_event_never_repeats_the_stream() {
        let (result, text) = replay(
            &[
                delta("hola, "),
                delta("mundo"),
                json!({"type":"stream_event","event":{"delta":{"type":"thinking_delta","thinking":"privado"}}}),
                json!({"type":"result","subtype":"success","is_error":false,"result":"hola, mundo"}),
            ],
            true,
        );
        assert_eq!(result, Ok(()));
        assert_eq!(text, "hola, mundo");
    }

    #[test]
    fn stops_fragmented_tool_markup_and_kills_the_process_group() {
        let (result, text) = replay(&[delta("plan\n<invo"), delta("ke name=\"Write\">")], true);
        assert_eq!(result, Err(BLOCK_PROTOCOL.into()));
        assert!(!text.contains("<invo"));
    }

    #[test]
    fn stops_repeated_output_and_a_stalled_provider() {
        let repeated = "voy a escribir el mismo plan otra vez.\n";
        let (result, _) = replay(&[delta(repeated), delta(repeated), delta(repeated)], true);
        assert_eq!(result, Err(BLOCK_REPEAT.into()));
        let (result, _) = replay(&[json!({"type":"system","subtype":"init"})], true);
        assert_eq!(result, Err(BLOCK_IDLE.into()));
    }

    #[test]
    fn reports_the_turn_limit_without_retry() {
        let (result, _) = replay(
            &[json!({"type":"result","subtype":"error_max_turns","is_error":true})],
            true,
        );
        let error = result.unwrap_err();
        assert_eq!(error, BLOCK_TURNS);
        assert!(is_stream_abort(&error));
    }

    #[test]
    fn truncates_no_output_and_reports_oversized_streams() {
        let output = "a".repeat(LIMIT_TEXT + 1);
        let (result, shown) = replay(&[delta(&output)], true);
        assert_eq!(result, Err(BLOCK_SIZE.into()));
        assert!(shown.is_empty());
    }
}
