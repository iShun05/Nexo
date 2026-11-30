use crate::providers::ActiveTurn;
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, HashMap, HashSet, VecDeque},
    env,
    io::{BufRead, BufReader, Write},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::{self, Receiver, RecvTimeoutError},
        Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager, State};

const RPC_TIMEOUT: Duration = Duration::from_secs(30);
const THREAD_TIMEOUT: Duration = Duration::from_secs(100);
const INTERRUPT_TIMEOUT: Duration = Duration::from_secs(3);
const POLL: Duration = Duration::from_millis(150);

#[derive(Default)]
pub struct CodexState {
    jobs: Arc<Mutex<HashMap<String, ActiveTurn>>>,
    login_pending: Arc<AtomicBool>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SendRequest {
    thread_id: String,
    run_id: Option<String>,
    provider_thread_id: Option<String>,
    project_path: String,
    text: String,
    model: Option<String>,
    #[serde(default)]
    patch_mode: bool,
    #[serde(default)]
    interactive_quiz: bool,
    #[serde(default)]
    full_access: bool,
    #[serde(skip)]
    mcp_approvals: BTreeMap<String, String>,
    #[serde(skip)]
    ephemeral: bool,
    #[serde(skip)]
    skill: Option<String>,
    #[serde(default)]
    images: Vec<String>,
}

pub(crate) fn status() -> Value {
    match AppServer::start(None) {
        Ok(Some(mut server)) => account_status(&mut server),
        Ok(None) => json!({"installed":false,"authenticated":false}),
        Err(error) => json!({"installed":true,"authenticated":false,"error":error}),
    }
}

#[tauri::command]
pub async fn codex_skills(
    app: AppHandle,
    project_id: String,
    extensions: bool,
) -> Result<Vec<Value>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let storage = app.state::<crate::storage::Storage>();
        let (cwd, _) = storage.project_policy(&project_id)?;
        let mut server = AppServer::start_with_mcp(Some(&cwd), &BTreeMap::new(), extensions, None)?
            .ok_or("Codex CLI no está disponible.")?;
        let result = server.call("skills/list", json!({"cwds": [cwd]}))?;
        let mut seen = HashSet::new();
        Ok(result["data"].as_array().into_iter().flatten()
            .flat_map(|entry| entry["skills"].as_array().into_iter().flatten())
            .filter_map(|skill| {
                let name = skill["name"].as_str()?;
                if skill["enabled"] != true || !seen.insert(name.to_owned()) { return None; }
                Some(json!({"name":name,"description":skill["shortDescription"].as_str().unwrap_or("")}))
            }).collect())
    }).await.map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn codex_status(_app: AppHandle) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(status)
        .await
        .map_err(|_| "no se pudo comprobar el estado de Codex.".to_string())
}

pub(crate) fn team_turn(turn: &crate::providers::Turn<'_>) -> Result<(), String> {
    let request = SendRequest {
        thread_id: String::new(),
        run_id: None,
        provider_thread_id: None,
        project_path: turn.cwd.to_string_lossy().into_owned(),
        text: turn.text.clone(),
        model: turn.model.clone(),
        patch_mode: false,
        interactive_quiz: false,
        full_access: false,
        mcp_approvals: BTreeMap::new(),
        ephemeral: true,
        skill: None,
        images: vec![],
    };
    run_turn(
        &|event| {
            if let Some(text) = event["text"].as_str().filter(|_| event["kind"] == "delta") {
                turn.delta(text);
            } else if event["kind"] == "activity" {
                let activity = &event["activity"];
                if let (Some(id), Some(label), Some(state), Some(category)) = (
                    activity["id"].as_str(),
                    activity["label"].as_str(),
                    activity["status"].as_str(),
                    activity["category"].as_str(),
                ) {
                    turn.progress(id, label, state, category);
                }
            }
        },
        &request,
        &turn.cancel,
    )
    .map(|_| ())
}

#[tauri::command]
pub async fn codex_login(app: AppHandle, state: State<'_, CodexState>) -> Result<(), String> {
    let pending = state.login_pending.clone();
    if pending.swap(true, Ordering::AcqRel) {
        return Err("ya hay un inicio de sesión de Codex en curso.".into());
    }

    let (opened, result) = tauri::async_runtime::channel(1);
    tauri::async_runtime::spawn_blocking(move || {
        let session = begin_login();
        match session {
            Ok((mut server, login_id)) => {
                let _ = opened.blocking_send(Ok(()));
                let outcome = wait_for_login(&mut server, &login_id);
                pending.store(false, Ordering::Release);
                let mut status = account_status(&mut server);
                if let Err(error) = outcome {
                    status["error"] = json!(error);
                }
                let _ = app.emit(
                    "codex-event",
                    json!({"threadId": "", "kind": "usage", "usage": status}),
                );
            }
            Err(error) => {
                pending.store(false, Ordering::Release);
                let _ = opened.blocking_send(Err(error));
            }
        }
    });
    let mut result = result;
    result
        .recv()
        .await
        .ok_or_else(|| "no se pudo iniciar la conexión con Codex.".to_string())?
}

#[tauri::command]
pub async fn codex_send(
    app: AppHandle,
    state: State<'_, CodexState>,
    mut request: SendRequest,
) -> Result<(), String> {
    let storage = app.state::<crate::storage::Storage>();
    storage.check_thread(
        &request.thread_id,
        Path::new(&request.project_path),
        request.provider_thread_id.as_deref(),
    )?;
    if request.full_access && !request.patch_mode {
        let project_id = storage.project_for_thread(&request.thread_id)?;
        request.mcp_approvals = storage.project(&project_id)?.mcp_approvals;
    }
    let images: Vec<PathBuf> = request.images.iter().map(PathBuf::from).collect();
    let (_, history) = storage.thread_context(&request.thread_id, &request.text, &images)?;
    if request.interactive_quiz {
        if let Some(topic) = crate::providers::quiz_topic(&request.text) {
            request.text = format!("Prepara un test interactivo. {topic}");
        }
    }
    request.skill = request
        .text
        .trim_start()
        .strip_prefix('/')
        .and_then(|slash| slash.split_whitespace().next())
        .filter(|name| {
            name.len() <= 100
                && name
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b':'))
        })
        .map(str::to_owned);
    if let Some(task) = request
        .text
        .trim_start()
        .strip_prefix("/mac")
        .filter(|rest| rest.starts_with(char::is_whitespace))
    {
        if !request.full_access || request.patch_mode {
            return Err("Para /mac, selecciona Acceso completo y desactiva Revisar parche.".into());
        }
        if !crate::project_mcp::allows_desktop(
            Path::new(&request.project_path),
            &request.mcp_approvals,
        ) {
            return Err(
                "Abre /mcp y activa open-computer-use para este proyecto antes de enviar /mac."
                    .into(),
            );
        }
        if task.trim().is_empty() {
            return Err("Escribe la tarea después de /mac.".into());
        }
        request.skill = None;
        request.text = format!("Tarea de escritorio solicitada por el usuario. Usa el servidor MCP open-computer-use. Inspecciona primero la aplicación, vuelve a inspeccionarla después de cada cambio y comprueba el resultado final. Limita las acciones al encargo y solicita intervención si macOS bloquea un permiso o si hace falta confirmar una acción irreversible. Petición: {}", task.trim());
    }
    let handoff_start = if request.provider_thread_id.is_none() {
        0
    } else {
        history
            .iter()
            .rposition(|message| {
                message.role == crate::storage::Role::Assistant
                    && message.provider.as_deref().unwrap_or("codex") == "codex"
            })
            .map(|position| position + 1)
            .unwrap_or(0)
    };
    let handoff = &history[handoff_start..];
    if request.provider_thread_id.is_none()
        || handoff
            .iter()
            .any(|message| message.provider.as_deref().unwrap_or("codex") != "codex")
    {
        request.text = crate::providers::with_history(handoff, &request.text);
    }
    request
        .text
        .push_str(&crate::documents::context(&images, 30_000));
    request
        .images
        .retain(|path| crate::documents::image(Path::new(path)));
    if request.full_access && !request.patch_mode {
        request.text.push_str(crate::artifacts::DELIVERABLE_LINKS);
    }
    if request.interactive_quiz && !request.patch_mode {
        request.text.push_str(crate::providers::QUIZ_FORMAT);
    }
    if request.patch_mode {
        request.text.push_str(crate::changes::PATCH_INSTRUCTIONS);
    }
    let jobs = state.jobs.clone();
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let mut active = jobs.lock().map_err(|_| "no se pudo iniciar el turno.")?;
        if active.contains_key(&request.thread_id) {
            return Err("ya hay un turno en curso en esta conversación.".into());
        }
        active.insert(request.thread_id.clone(), ActiveTurn {
            run_id: request.run_id.clone(),
            cancel: cancel.clone(),
        });
    }
    tauri::async_runtime::spawn_blocking(move || {
        let activity = |label: String, status: &str| {
            let _ = app.emit("codex-event", json!({
                "threadId":request.thread_id,"kind":"activity",
                "activity":{"id":"project-history","label":label,"status":status,"category":"tool"}
            }));
        };
        let capture = if request.full_access && !request.patch_mode {
            match crate::changes::capture_project(Path::new(&request.project_path)) {
                Ok(snapshot) => Some(snapshot),
                Err(error) => {
                    activity(error, "error");
                    None
                }
            }
        } else {
            None
        };
        let result = run_turn(
            &|event| {
                let _ = app.emit("codex-event", event);
            },
            &request,
            &cancel,
        );
        if let Some(before) = capture {
            match crate::changes::record_capture(
                &app.state::<crate::storage::Storage>(),
                &request.thread_id,
                before,
            ) {
                Ok(changes) if !changes.files.is_empty() => {
                    activity(format!("cambios detectados en {} archivos", changes.files.len()), "done");
                    let _ = app.emit("codex-event", json!({"threadId":request.thread_id,"kind":"history","turnChanges":changes}));
                }
                Ok(_) => {}
                Err(error) => activity(error, "error"),
            }
        }
        if let Ok(mut active) = jobs.lock() {
            active.remove(&request.thread_id);
        }
        let event = match result {
            _ if cancel.load(Ordering::Acquire) => {
                json!({"threadId": request.thread_id, "kind": "done", "cancelled": true})
            }
            Ok(cancelled) => {
                json!({"threadId": request.thread_id, "kind": "done", "cancelled": cancelled})
            }
            Err(error) => json!({"threadId": request.thread_id, "kind": "error", "text": error}),
        };
        let _ = app.emit("codex-event", event);
    });
    Ok(())
}

#[tauri::command]
pub async fn codex_cancel(
    state: State<'_, CodexState>,
    thread_id: String,
    run_id: Option<String>,
) -> Result<(), String> {
    let active = state
        .jobs
        .lock()
        .map_err(|_| "no se pudo detener el turno.")?;
    if let Some(job) = active.get(&thread_id) {
        job.stop(run_id.as_deref());
    }
    Ok(())
}

fn account_status(server: &mut AppServer) -> Value {
    let mut status = json!({"installed": true, "authenticated": false});
    match server.call("account/read", json!({"refreshToken": false})) {
        Ok(info) if info["account"]["type"] == "chatgpt" => {
            status = signed_in_status(&info);
            match server.call("account/rateLimits/read", Value::Null) {
                Ok(result) => {
                    let snapshot = result
                        .pointer("/rateLimitsByLimitId/codex")
                        .filter(|snapshot| snapshot.is_object())
                        .unwrap_or(&result["rateLimits"]);
                    status["limits"] = rate_limit_windows(snapshot);
                }
                Err(_) => status["error"] = json!("no se pudo consultar el uso de Codex."),
            }
            if let Ok(result) = server.call("model/list", json!({"limit":50})) {
                if let Some(entries) = result["data"].as_array() {
                    status["models"] = json!(entries.iter().filter_map(|entry| {
                       let id = entry["model"].as_str()?;
                       Some(json!({"id":id,"label":entry["displayName"].as_str().unwrap_or(id),"version":id}))
                    }).collect::<Vec<_>>());
                    status["defaultModel"] = entries
                        .iter()
                        .find(|entry| entry["isDefault"] == true)
                        .map(|entry| entry["model"].clone())
                        .unwrap_or_default();
                }
            }
        }
        Ok(info) if info["account"]["type"] == "apiKey" => {
            status["error"] =
                json!("conecta tu cuenta de ChatGPT para ver los límites de tu plan.");
        }
        Ok(_) => {}
        Err(error) => status["error"] = json!(error),
    }
    status
}

fn signed_in_status(account: &Value) -> Value {
    let mut status = json!({"installed": true, "authenticated": true});
    if let Some(plan) = account["account"]["planType"].as_str() {
        status["plan"] = json!(plan);
    }
    status
}

fn rate_limit_windows(snapshot: &Value) -> Value {
    let limits: Vec<_> = ["primary", "secondary"]
        .iter()
        .filter_map(|key| {
            let window = &snapshot[*key];
            let percent = window["usedPercent"].as_f64()?;
            let minutes = window["windowDurationMins"].as_u64();
            let label = match minutes {
                Some(300) => "5 horas",
                Some(10080) => "semanal",
                _ if *key == "primary" => "ventana principal",
                _ => "ventana secundaria",
            };
            Some(json!({
                "label": label,
                "usedPercent": percent,
                "resetsAt": window["resetsAt"],
                "windowDurationMins": minutes,
            }))
        })
        .collect();
    json!(limits)
}

fn begin_login() -> Result<(AppServer, String), String> {
    let mut server = AppServer::required(None)?;
    let login = server.call("account/login/start", json!({"type": "chatgpt"}))?;
    let id = required_string(&login, "/loginId")?.to_owned();
    let url = required_string(&login, "/authUrl")?;
    open_login_url(url)?;
    Ok((server, id))
}

fn wait_for_login(server: &mut AppServer, login_id: &str) -> Result<(), String> {
    let deadline = Instant::now() + Duration::from_secs(600);
    while Instant::now() < deadline {
        let Some(message) = server.next(POLL)? else {
            continue;
        };
        if message["method"] == "account/login/completed"
            && message["params"]["loginId"].as_str() == Some(login_id)
        {
            return if message["params"]["success"] == true {
                Ok(())
            } else {
                Err("Codex no pudo completar el inicio de sesión de ChatGPT.".into())
            };
        }
    }
    let _ = server.call("account/login/cancel", json!({"loginId": login_id}));
    Err("el inicio de sesión de Codex caducó.".into())
}

fn open_login_url(url: &str) -> Result<(), String> {
    let trusted_host =
        url.starts_with("https://auth.openai.com/") || url.starts_with("https://chatgpt.com/");
    if !trusted_host
        || url
            .chars()
            .any(|character| character.is_whitespace() || character.is_control())
    {
        return Err("Codex devolvió una dirección de inicio de sesión no válida.".into());
    }

    #[cfg(target_os = "macos")]
    let mut browser = Command::new("/usr/bin/open");
    #[cfg(target_os = "windows")]
    let mut browser = {
        let mut command = Command::new("rundll32.exe");
        command.arg("url.dll,FileProtocolHandler");
        command
    };
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let mut browser = Command::new("xdg-open");

    let status = hide_window(&mut browser)
        .arg(url)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map_err(|_| "no se pudo abrir el navegador para iniciar sesión.")?;
    if !status.success() {
        return Err("no se pudo abrir el navegador para iniciar sesión.".into());
    }
    Ok(())
}

fn codex_access(full_access: bool) -> (&'static str, Value) {
    if full_access {
        ("danger-full-access", json!({"type": "dangerFullAccess"}))
    } else {
        (
            "read-only",
            json!({"type": "readOnly", "networkAccess": false}),
        )
    }
}

fn run_turn(
    output: &dyn Fn(Value),
    request: &SendRequest,
    cancel: &AtomicBool,
) -> Result<bool, String> {
    if cancel.load(Ordering::Acquire) {
        return Ok(true);
    }
    let cwd = Path::new(&request.project_path)
        .canonicalize()
        .ok()
        .filter(|path| path.is_dir())
        .ok_or_else(|| "la carpeta local del proyecto ya no está disponible.".to_string())?;
    let mut input = Vec::new();
    if !request.text.trim().is_empty() {
        input.push(json!({"type": "text", "text": request.text, "text_elements": []}));
    }
    for image in &request.images {
        let path = Path::new(image)
            .canonicalize()
            .ok()
            .filter(|path| path.is_file())
            .ok_or_else(|| "una de las imágenes adjuntas ya no está disponible.".to_string())?;
        input.push(json!({"type": "localImage", "path": path}));
    }
    if input.is_empty() {
        return Err("escribe un mensaje o adjunta una imagen.".into());
    }

    let mut server = AppServer::start_with_mcp(
        Some(&cwd),
        &request.mcp_approvals,
        request.full_access && !request.patch_mode && !request.ephemeral,
        Some(cancel),
    )?
    .ok_or("instala Codex CLI para conectar tu cuenta de ChatGPT.")?;
    if let Some(name) = request.skill.as_deref() {
        let catalog = server.call_with_cancel("skills/list", json!({"cwds": [cwd]}), Some(cancel))?;
        let mut matches = catalog["data"]
            .as_array()
            .into_iter()
            .flatten()
            .flat_map(|entry| entry["skills"].as_array().into_iter().flatten())
            .filter(|skill| skill["enabled"] == true && skill["name"] == name);
        if let Some(skill) = matches.next() {
            if matches.next().is_some() {
                return Err(format!("Hay varias habilidades llamadas {name} en Codex."));
            }
            let path = skill["path"]
                .as_str()
                .ok_or("La habilidad no tiene ruta.")?;
            input.push(json!({"type": "skill", "name": name, "path": path}));
        } else {
            return Err(format!(
                "Codex no ofrece la habilidad /{name} en este proyecto."
            ));
        }
    }
    let account = server.call_with_cancel("account/read", json!({"refreshToken": false}), Some(cancel))?;
    if account["account"]["type"] != "chatgpt" {
        return Err("conecta tu cuenta de ChatGPT antes de enviar un mensaje.".into());
    }
    if cancel.load(Ordering::Acquire) {
        return Ok(true);
    }

    let full_access = request.full_access && !request.patch_mode && !request.ephemeral;
    let (sandbox, sandbox_policy) = codex_access(full_access);
    let mut settings = json!({"cwd": cwd, "approvalPolicy": "never", "sandbox": sandbox});
    let method = if let Some(previous) = request.provider_thread_id.as_ref() {
        settings["threadId"] = json!(previous);
        settings["excludeTurns"] = json!(true);
        "thread/resume"
    } else {
        "thread/start"
    };
    if request.ephemeral {
        settings["ephemeral"] = json!(true);
    }
    if let Some(model) = request.model.as_ref() {
        settings["model"] = json!(model);
    }
    let thread_start = server.call_with_cancel(method, settings, Some(cancel))?;
    let provider_thread = required_string(&thread_start, "/thread/id")?;
    if let Some(model) = request
        .model
        .as_deref()
        .or_else(|| thread_start["model"].as_str())
    {
        emit(output, request, "modelUsed", json!({"model":model}));
    }
    if cancel.load(Ordering::Acquire) {
        return Ok(true);
    }
    let mut turn_settings = json!({
        "threadId": provider_thread, "input": input, "cwd": cwd,
        "approvalPolicy": "never",
        "sandboxPolicy": sandbox_policy
    });
    if let Some(model) = request.model.as_ref() {
        turn_settings["model"] = json!(model);
    }
    let turn = server.call_with_cancel("turn/start", turn_settings, Some(cancel))?;
    let turn_id = required_string(&turn, "/turn/id")?;
    emit(
        output,
        request,
        "started",
        json!({"providerThreadId": provider_thread}),
    );

    let mut streamed_items = HashSet::new();
    let deadline = Instant::now() + Duration::from_secs(2 * 60 * 60);
    let mut interrupt = None;
    loop {
        if cancel.load(Ordering::Acquire) && interrupt.is_none() {
            server.request(
                "turn/interrupt",
                json!({"threadId": provider_thread, "turnId": turn_id}),
            )?;
            interrupt = Some(Instant::now() + INTERRUPT_TIMEOUT);
        }
        if interrupt.is_some_and(|deadline| Instant::now() >= deadline) {
            return Ok(true);
        }
        if Instant::now() >= deadline {
            return Err("el turno de Codex superó el tiempo de espera.".into());
        }
        let Some(message) = server.next(POLL)? else {
            continue;
        };
        let params = &message["params"];
        if message["method"] == "account/rateLimits/updated" {
            let snapshot = &params["rateLimits"];
            if snapshot.is_object() && matches!(snapshot["limitId"].as_str(), Some("codex") | None)
            {
                let mut usage = signed_in_status(&account);
                usage["limits"] = rate_limit_windows(snapshot);
                emit(output, request, "usage", json!({"usage": usage}));
            }
        }
        if params["threadId"].as_str() != Some(provider_thread) {
            continue;
        }
        if message["method"] == "turn/completed" && params["turn"]["id"].as_str() == Some(turn_id) {
            if interrupt.is_some() {
                return Ok(true);
            }
            return match params["turn"]["status"].as_str() {
                Some("completed") => Ok(false),
                Some("interrupted") => Ok(true),
                Some("failed") => Err("Codex no pudo completar este turno.".into()),
                _ => Err("Codex devolvió un estado de turno desconocido.".into()),
            };
        }
        if interrupt.is_some() {
            continue;
        }
        if params["turnId"].as_str() != Some(turn_id) {
            continue;
        }
        match message["method"].as_str() {
            Some("thread/tokenUsage/updated") => {
                let usage = &params["tokenUsage"];
                emit(
                    output,
                    request,
                    "tokens",
                    json!({
                        "tokens": {
                            "last": usage["last"]["totalTokens"],
                            "total": usage["total"]["totalTokens"],
                            "contextWindow": usage["modelContextWindow"],
                        }
                    }),
                );
            }
            Some("item/agentMessage/delta") => {
                if let (Some(id), Some(text)) =
                    (params["itemId"].as_str(), params["delta"].as_str())
                {
                    streamed_items.insert(id.to_owned());
                    emit(output, request, "delta", json!({"text": text}));
                }
            }
            Some("item/started" | "item/completed") => {
                let item = &params["item"];
                let finished = message["method"] == "item/completed";
                let kind = item["type"].as_str().unwrap_or("");
                let label = match kind {
                    "commandExecution" => Some(("ejecución de comando", "tool")),
                    "fileChange" => Some(("cambio de archivos", "tool")),
                    "mcpToolCall" | "dynamicToolCall" => Some(("llamada a herramienta", "tool")),
                    "webSearch" => Some(("búsqueda web", "tool")),
                    "collabAgentToolCall" if item["tool"] == "spawnAgent" => {
                        Some(("lanzamiento de subagente", "agent"))
                    }
                    "collabAgentToolCall" => Some(("coordinación de subagentes", "agent")),
                    "subAgentActivity" => Some(("actividad de subagente", "agent")),
                    "contextCompaction" => Some(("compactación del contexto", "session")),
                    _ => None,
                };
                if let (Some((label, category)), Some(id)) = (label, item["id"].as_str()) {
                    let state = if !finished {
                        "running"
                    } else if matches!(item["status"].as_str(), Some("failed" | "declined")) || item["exitCode"].as_i64().is_some_and(|code| code != 0) {
                        "error"
                    } else {
                        "done"
                    };
                    emit(
                        output,
                        request,
                        "activity",
                        json!({"activity":{"id":id,"label":label,"status":state,"category":category}}),
                    );
                }
                if !finished {
                    continue;
                }
                if item["type"] == "agentMessage"
                    && item["id"]
                        .as_str()
                        .is_some_and(|id| !streamed_items.contains(id))
                {
                    if let Some(text) = item["text"].as_str() {
                        emit(output, request, "delta", json!({"text": text}));
                    }
                }
                if item["type"] == "imageGeneration" && item["failure"].is_null() {
                    if let Some(path) = item["savedPath"].as_str() {
                        emit(output, request, "image", json!({"path": path}));
                    }
                }
            }
            _ => {}
        }
    }
}

fn emit(output: &dyn Fn(Value), request: &SendRequest, kind: &str, mut payload: Value) {
    payload["threadId"] = json!(request.thread_id);
    payload["kind"] = json!(kind);
    output(payload);
}

fn required_string<'a>(value: &'a Value, pointer: &str) -> Result<&'a str, String> {
    value
        .pointer(pointer)
        .and_then(Value::as_str)
        .ok_or_else(|| "Codex devolvió una respuesta incompleta.".into())
}

struct AppServer {
    child: Child,
    stdin: Option<ChildStdin>,
    messages: Receiver<Value>,
    buffered: VecDeque<Value>,
    next_id: u64,
}

impl AppServer {
    fn required(cwd: Option<&Path>) -> Result<Self, String> {
        Self::start(cwd)?
            .ok_or_else(|| "instala Codex CLI para conectar tu cuenta de ChatGPT.".into())
    }

    fn start(cwd: Option<&Path>) -> Result<Option<Self>, String> {
        Self::start_with_mcp(cwd, &BTreeMap::new(), false, None)
    }

    fn start_with_mcp(
        cwd: Option<&Path>,
        approved: &BTreeMap<String, String>,
        extensions: bool,
        cancel: Option<&AtomicBool>,
    ) -> Result<Option<Self>, String> {
        let Some(executable) = find_codex() else {
            return Ok(None);
        };
        let mut process = Command::new(executable);
        if let Some(cwd) = cwd {
            process.current_dir(cwd);
        } else if let Some(home) = env::var_os("HOME") {
            process.current_dir(home);
        }
        let command = hide_window(&mut process)
            .args([
                "app-server",
                "--listen",
                "stdio://",
                "-c",
                "model_provider=\"openai\"",
                "-c",
                "features.hooks=false",
                "-c",
                "features.skill_mcp_dependency_install=false",
            ])
            .args(crate::project_mcp::overrides(cwd, approved));
        if !extensions {
            command.args(["-c", "features.plugins=false", "-c", "features.apps=false"]);
        }
        let mut child = command
            .env_remove("OPENAI_API_KEY")
            .env_remove("CODEX_API_KEY")
            .env_remove("OPENAI_BASE_URL")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| "no se pudo ejecutar Codex CLI.".to_string())?;
        let stdin = child
            .stdin
            .take()
            .expect("child stdin was configured as piped");
        let stdout = child
            .stdout
            .take()
            .expect("child stdout was configured as piped");
        let (sender, messages) = mpsc::channel();
        thread::spawn(move || {
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                if let Ok(message) = serde_json::from_str(&line) {
                    if sender.send(message).is_err() {
                        break;
                    }
                }
            }
        });

        let mut server = Self {
            child,
            stdin: Some(stdin),
            messages,
            buffered: VecDeque::new(),
            next_id: 1,
        };
        server.call_with_cancel("initialize", json!({
            "clientInfo": {"name": "nexo", "title": "inexo", "version": env!("CARGO_PKG_VERSION")}
        }), cancel)?;
        server.write(json!({"method": "initialized"}))?;
        Ok(Some(server))
    }

    fn write(&mut self, frame: Value) -> Result<(), String> {
        let stdin = self
            .stdin
            .as_mut()
            .ok_or_else(|| "se cerró la conexión con Codex.".to_string())?;
        serde_json::to_writer(&mut *stdin, &frame)
            .map_err(|_| "no se pudo enviar la solicitud a Codex.".to_string())?;
        stdin
            .write_all(b"\n")
            .and_then(|()| stdin.flush())
            .map_err(|_| "se cerró la conexión con Codex.".to_string())
    }

    fn request(&mut self, method: &str, params: Value) -> Result<u64, String> {
        let id = self.next_id;
        self.next_id += 1;
        let mut frame = json!({"id": id, "method": method});
        if !params.is_null() {
            frame["params"] = params;
        }
        self.write(frame)?;
        Ok(id)
    }

    fn read(&mut self, timeout: Duration) -> Result<Option<Value>, String> {
        let deadline = Instant::now() + timeout;
        loop {
            let message = match self
                .messages
                .recv_timeout(deadline.saturating_duration_since(Instant::now()))
            {
                Ok(message) => message,
                Err(RecvTimeoutError::Timeout) => return Ok(None),
                Err(RecvTimeoutError::Disconnected) => {
                    return Err("se cerró la conexión con Codex.".into())
                }
            };
            if message.get("method").is_some() && message.get("id").is_some() {
                // Disallow any server-initiated operation that would need an interactive client.
                self.write(json!({
                    "id": message["id"],
                    "error": {"code": -32601, "message": "This client does not handle server requests."}
                }))?;
            } else {
                return Ok(Some(message));
            }
        }
    }

    fn call(&mut self, method: &str, params: Value) -> Result<Value, String> {
        self.call_with_cancel(method, params, None)
    }

    fn call_with_cancel(
        &mut self,
        method: &str,
        params: Value,
        cancel: Option<&AtomicBool>,
    ) -> Result<Value, String> {
        let ensure_active = || {
            if cancel.is_some_and(|flag| flag.load(Ordering::Acquire)) {
                Err("se canceló el turno de Codex.".to_string())
            } else {
                Ok(())
            }
        };
        ensure_active()?;
        let id = self.request(method, params)?;
        let timeout = if matches!(method, "thread/start" | "thread/resume") {
            THREAD_TIMEOUT
        } else {
            RPC_TIMEOUT
        };
        let deadline = Instant::now() + timeout;
        while Instant::now() < deadline {
            ensure_active()?;
            let remaining = deadline.saturating_duration_since(Instant::now());
            let wait = if cancel.is_some() { remaining.min(POLL) } else { remaining };
            let Some(message) = self.read(wait)? else {
                continue;
            };
            if message["id"].as_u64() == Some(id) {
                if let Some(error) = message.get("error") {
                    let code = error["code"].as_i64().unwrap_or_default();
                    return Err(format!("Codex rechazó la solicitud ({method}, {code})."));
                }
                return Ok(message["result"].clone());
            }
            self.buffered.push_back(message);
        }
        Err(format!("Codex no respondió a tiempo ({method})."))
    }

    fn next(&mut self, timeout: Duration) -> Result<Option<Value>, String> {
        if let Some(message) = self.buffered.pop_front() {
            return Ok(Some(message));
        }
        self.read(timeout)
    }
}

impl Drop for AppServer {
    fn drop(&mut self) {
        drop(self.stdin.take());
        let deadline = Instant::now() + Duration::from_millis(500);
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

fn hide_window(command: &mut Command) -> &mut Command {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command
}

pub(crate) fn find_codex() -> Option<PathBuf> {
    #[cfg(target_os = "windows")]
    const EXE: &str = "codex.exe";
    #[cfg(not(target_os = "windows"))]
    const EXE: &str = "codex";

    let mut candidates: Vec<_> = env::var_os("PATH")
        .iter()
        .flat_map(env::split_paths)
        .filter(|directory| directory.is_absolute())
        .map(|directory| directory.join(EXE))
        .collect();

    #[cfg(target_os = "macos")]
    candidates.extend([
        PathBuf::from("/opt/homebrew/bin/codex"),
        PathBuf::from("/usr/local/bin/codex"),
        PathBuf::from("/Applications/Codex.app/Contents/Resources/codex"),
        PathBuf::from("/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex"),
    ]);

    #[cfg(not(target_os = "windows"))]
    if let Some(home) = env::var_os("HOME").map(PathBuf::from) {
        candidates.extend([home.join(".local/bin/codex"), home.join(".cargo/bin/codex")]);
    }

    #[cfg(target_os = "windows")]
    {
        if let Some(local_apps) = env::var_os("LOCALAPPDATA").map(PathBuf::from) {
            candidates.extend([
                local_apps.join("Microsoft/WinGet/Links/codex.exe"),
                local_apps.join("Programs/Codex/codex.exe"),
                local_apps.join("OpenAI/Codex/codex.exe"),
            ]);
        }
        if let Some(npm) = env::var_os("APPDATA").map(PathBuf::from) {
            let packages = npm.join("npm/node_modules/@openai/codex/node_modules/@openai");
            let target = if cfg!(target_arch = "aarch64") {
                "codex-win32-arm64/vendor/aarch64-pc-windows-msvc/codex/codex.exe"
            } else {
                "codex-win32-x64/vendor/x86_64-pc-windows-msvc/codex/codex.exe"
            };
            candidates.extend([packages.join(target), npm.join("npm/codex.cmd")]);
        }
    }

    candidates.into_iter().find(|path| {
        path.is_absolute()
            && path.metadata().is_ok_and(|metadata| {
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    metadata.is_file() && metadata.permissions().mode() & 0o111 != 0
                }
                #[cfg(not(unix))]
                metadata.is_file()
            })
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[cfg(unix)]
    fn cancellation_ends_an_unanswered_codex_rpc() {
        let mut child = Command::new("/bin/cat")
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .spawn()
            .unwrap();
        let stdin = child.stdin.take();
        let (_sender, messages) = mpsc::channel();
        let mut server = AppServer {
            child,
            stdin,
            messages,
            buffered: VecDeque::new(),
            next_id: 1,
        };
        let cancel = AtomicBool::new(false);
        let started = Instant::now();
        thread::scope(|scope| {
            scope.spawn(|| {
                thread::sleep(Duration::from_millis(50));
                cancel.store(true, Ordering::Release);
            });
            assert_eq!(
                server.call_with_cancel("thread/start", Value::Null, Some(&cancel)),
                Err("se canceló el turno de Codex.".to_string())
            );
        });
        assert!(started.elapsed() < Duration::from_secs(2));
    }

    #[test]
    fn access_is_consistent_at_thread_and_turn_levels() {
        assert_eq!(
            codex_access(true),
            ("danger-full-access", json!({"type":"dangerFullAccess"}))
        );
        assert_eq!(
            codex_access(false),
            (
                "read-only",
                json!({"type":"readOnly","networkAccess":false})
            )
        );
    }
}
