use crate::{
    antigravity, claude, codex, local,
    storage::{Message, ProviderProfile, Role, Storage},
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::time::{Duration, Instant};
use std::{
    collections::{HashMap, HashSet},
    env, fs,
    path::{Path, PathBuf},
    process::Command,
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc, Mutex,
    },
};
use tauri::{AppHandle, Emitter, Manager, State};

#[derive(Default)]
pub struct Providers {
    jobs: Mutex<HashMap<String, ActiveTurn>>,
    pauses: Mutex<HashMap<String, Arc<AtomicBool>>>,
    approvals: Mutex<HashMap<String, mpsc::SyncSender<bool>>>,
}

pub(crate) struct ActiveTurn {
    pub run_id: Option<String>,
    pub cancel: Arc<AtomicBool>,
}

impl ActiveTurn {
    pub(crate) fn stop(&self, run_id: Option<&str>) {
        if run_id.is_none() || run_id == self.run_id.as_deref() {
            self.cancel.store(true, Ordering::Release);
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    provider: String,
    model: Option<String>,
    thread_id: String,
    run_id: Option<String>,
    text: String,
    #[serde(default)]
    images: Vec<PathBuf>,
    #[serde(default)]
    project_tools: bool,
    #[serde(default)]
    patch_mode: bool,
    #[serde(default)]
    interactive_quiz: bool,
    #[serde(default)]
    full_access: bool,
    #[serde(default)]
    team: Vec<Member>,
    #[serde(default)]
    team_options: TeamOptions,
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct TeamOptions {
    parallel: bool,
    retry: bool,
    fallback: bool,
    review: bool,
    context_chars: Option<usize>,
}

#[derive(Deserialize)]
struct Member {
    provider: String,
    model: Option<String>,
    role: String,
}

pub(crate) struct Turn<'a> {
    pub cwd: PathBuf,
    pub downloads: Option<PathBuf>,
    pub local_request: Option<String>,
    pub text: String,
    pub images: Vec<PathBuf>,
    pub model: Option<String>,
    pub cancel: Arc<AtomicBool>,
    pub history: Vec<Value>,
    pub project_tools: bool,
    pub full_access: bool,
    pub approve: Option<&'a dyn Fn(&str) -> bool>,
    output: &'a dyn Fn(Value),
}

impl Turn<'_> {
    pub(crate) fn delta(&self, text: &str) {
        (self.output)(json!({"kind":"delta","text":text}));
    }

    pub(crate) fn progress(&self, id: &str, label: &str, status: &str, category: &str) {
        (self.output)(progress(id, label, status, category));
    }

    pub(crate) fn models(&self, models: Vec<Value>, default_model: Option<String>) {
        (self.output)(
            json!({"kind":"models","usage":{"installed":true,"authenticated":true,"models":models,"defaultModel":default_model}}),
        );
    }

    pub(crate) fn model_used(&self, model: &str) {
        (self.output)(json!({"kind":"modelUsed","model":model}));
    }

    pub(crate) fn limits(&self, limits: Vec<Value>) {
        (self.output)(
            json!({"kind":"usage","usage":{"installed":true,"authenticated":true,"limits":limits}}),
        );
    }

    pub(crate) fn token_metrics(&self, last: Option<u64>, context: Option<u64>, turn: Option<u64>) {
        if last.is_some() || turn.is_some() {
            (self.output)(
                json!({"kind":"tokens","tokens":{"last":last,"contextWindow":context,"turn":turn}}),
            );
        }
    }

    pub(crate) fn tokens(&self, count: u64, context: Option<u64>) {
        (self.output)(
            json!({"kind":"tokens","tokens":{"last":count,"total":null,"contextWindow":context}}),
        );
    }
}

fn progress(id: &str, label: &str, status: &str, category: &str) -> Value {
    json!({"kind":"activity","activity":{"id":id,"label":label,"status":status,"category":category}})
}

fn checkpoint(
    pause: &AtomicBool,
    cancel: &AtomicBool,
    id: &str,
    label: &str,
    emit: &dyn Fn(Value),
) -> bool {
    let was_paused = pause.load(Ordering::Acquire);
    if was_paused {
        emit(json!({"kind":"checkpoint","id":id,"label":label,"state":"paused"}));
    }
    while pause.load(Ordering::Acquire) && !cancel.load(Ordering::Acquire) {
        std::thread::sleep(Duration::from_millis(80));
    }
    if pause.load(Ordering::Acquire) {
        emit(json!({"kind":"checkpoint","id":id,"label":label,"state":"paused"}));
    } else if was_paused {
        emit(json!({"kind":"checkpoint","id":id,"label":label,"state":"resumed"}));
    }
    !cancel.load(Ordering::Acquire)
}

struct TeamSandbox {
    repo: PathBuf,
    private_root: PathBuf,
    path: PathBuf,
}

impl TeamSandbox {
    fn create(project: &Path) -> Result<Self, String> {
        let output = Command::new("git")
            .args(["rev-parse", "--show-toplevel"])
            .current_dir(project)
            .output()
            .map_err(|_| "el equipo requiere Git.")?;
        if !output.status.success() {
            return Err(
                "inicializa Git y guarda el primer commit para aislar la implementación.".into(),
            );
        }
        let repo = PathBuf::from(String::from_utf8_lossy(&output.stdout).trim())
            .canonicalize()
            .map_err(|_| "no se pudo abrir la raíz Git.")?;
        if project.canonicalize().ok().as_ref() != Some(&repo) {
            return Err(
                "abre la raíz del repositorio como proyecto para aislar la implementación.".into(),
            );
        }
        let private_root = env::temp_dir().join(format!("nexo-team-{}", uuid::Uuid::new_v4()));
        let mut dir = fs::DirBuilder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            dir.mode(0o700);
        }
        dir.create(&private_root)
            .map_err(|_| "no se pudo preparar el espacio temporal del equipo.")?;
        let path = private_root.join("workspace");
        let sandbox = Self {
            repo,
            private_root,
            path,
        };
        let output = sandbox
            .git()
            .args(["worktree", "add", "--detach"])
            .arg(&sandbox.path)
            .arg("HEAD")
            .output()
            .map_err(|_| "no se pudo reservar el worktree Git.")?;
        if !output.status.success() {
            return Err(
                "no se pudo crear el worktree desde HEAD. comprueba que exista un commit.".into(),
            );
        }
        Ok(sandbox)
    }

    fn git(&self) -> Command {
        let mut command = Command::new("git");
        command
            .args([
                "-c",
                "core.hooksPath=/dev/null",
                "-c",
                "core.fsmonitor=false",
            ])
            .current_dir(&self.repo);
        command
    }

    fn apply_patch(&self, patch: &str) -> Result<(), String> {
        let files = crate::changes::patch_files(&self.path, patch)?;
        crate::changes::check_reported_paths(&self.path, patch, &files)?;
        crate::changes::apply_git(&self.path, patch, true)?;
        crate::changes::apply_git(&self.path, patch, false)
    }
}

impl Drop for TeamSandbox {
    fn drop(&mut self) {
        if self.path.exists() {
            let _ = self
                .git()
                .args(["worktree", "remove", "--force"])
                .arg(&self.path)
                .output();
        }
        let _ = fs::remove_dir_all(&self.private_root);
    }
}

fn strip_patch_chunks(text: &str) -> String {
    let mut inside = false;
    let mut result = Vec::new();
    for line in text.lines() {
        match line.trim() {
            "```diff" | "```patch" if !inside => inside = true,
            "```" if inside => inside = false,
            _ if !inside => result.push(line),
            _ => {}
        }
    }
    result.join("\n").trim().to_owned()
}

#[derive(Clone)]
enum Route {
    Codex,
    Claude,
    Antigravity,
    Ollama,
    OpenAi(ProviderProfile),
}

impl Route {
    fn id(&self) -> &str {
        match self {
            Self::Codex => "codex",
            Self::Claude => "claude",
            Self::Antigravity => "antigravity",
            Self::Ollama => "ollama",
            Self::OpenAi(profile) => &profile.id,
        }
    }
    fn resolve(id: &str, profiles: &[ProviderProfile]) -> Result<Self, String> {
        match id {
            "codex" => Ok(Self::Codex),
            "claude" => Ok(Self::Claude),
            "antigravity" => Ok(Self::Antigravity),
            "ollama" => Ok(Self::Ollama),
            _ => profiles
                .iter()
                .find(|profile| profile.id == id)
                .cloned()
                .map(Self::OpenAi)
                .ok_or_else(|| "la conexión seleccionada ya no existe.".into()),
        }
    }

    fn label(&self) -> &str {
        match self {
            Self::Codex => "Codex",
            Self::Claude => "Claude Code",
            Self::Antigravity => "Antigravity",
            Self::Ollama => "Ollama",
            Self::OpenAi(profile) => &profile.label,
        }
    }

    fn status(&self) -> Value {
        match self {
            Self::Codex => codex::status(),
            Self::Claude => claude::status(),
            Self::Antigravity => antigravity::status(),
            Self::Ollama => local::status(None),
            Self::OpenAi(profile) => local::status(Some(&profile.url)),
        }
    }

    fn run(&self, turn: &Turn<'_>) -> Result<(), String> {
        match self {
            Self::Codex => codex::team_turn(turn),
            Self::Claude => claude::run(turn),
            Self::Antigravity => antigravity::run(turn),
            Self::Ollama => local::run(turn, None),
            Self::OpenAi(profile) => local::run(turn, Some(&profile.url)),
        }
    }
}

#[tauri::command]
pub async fn provider_status(app: AppHandle, provider: String) -> Result<Value, String> {
    let route = Route::resolve(&provider, &app.state::<Storage>().providers()?)?;
    tauri::async_runtime::spawn_blocking(move || route.status())
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn provider_list(storage: State<'_, Storage>) -> Result<Vec<ProviderProfile>, String> {
    storage.providers()
}

#[tauri::command]
pub fn provider_save(
    storage: State<'_, Storage>,
    name: String,
    url: String,
) -> Result<ProviderProfile, String> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 48 || name.chars().any(char::is_control) {
        return Err("escribe un nombre de hasta 48 caracteres.".into());
    }
    storage.save_provider(name.into(), local::connection_url(&url)?)
}

#[tauri::command]
pub fn provider_remove(storage: State<'_, Storage>, provider: String) -> Result<(), String> {
    storage.remove_provider(&provider)
}

#[tauri::command]
pub fn provider_permission(
    state: State<'_, Providers>,
    id: String,
    allowed: bool,
) -> Result<(), String> {
    let sender = state
        .approvals
        .lock()
        .map_err(|_| "no se pudo responder al permiso.")?
        .remove(&id)
        .ok_or("esta solicitud de permiso ya terminó.")?;
    sender
        .try_send(allowed)
        .map_err(|_| "esta solicitud de permiso ya terminó.".into())
}

fn ask_permission(
    state: &Providers,
    cancel: &AtomicBool,
    title: &str,
    output: &dyn Fn(Value),
) -> bool {
    let id = uuid::Uuid::new_v4().to_string();
    let (sender, receiver) = mpsc::sync_channel(1);
    let Ok(mut approvals) = state.approvals.lock() else {
        return false;
    };
    approvals.insert(id.clone(), sender);
    drop(approvals);
    output(json!({"kind":"permission","permissionId":id,"text":title}));
    let deadline = Instant::now() + Duration::from_secs(90);
    let mut allowed = false;
    while !cancel.load(Ordering::Acquire) && Instant::now() < deadline {
        match receiver.recv_timeout(Duration::from_millis(100)) {
            Ok(answer) => {
                allowed = answer;
                break;
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
            Err(mpsc::RecvTimeoutError::Timeout) => {}
        }
    }
    if let Ok(mut approvals) = state.approvals.lock() {
        approvals.remove(&id);
    }
    output(json!({"kind":"permissionClosed","permissionId":id}));
    allowed && !cancel.load(Ordering::Acquire)
}

pub(crate) const QUIZ_FORMAT: &str = r#"

Para el test solicitado, responde con un único bloque Markdown de lenguaje nexo-quiz. Su contenido es JSON válido, sin comentarios ni comas finales. Puedes incluir un breve texto fuera del bloque. Respeta la cantidad, el idioma, el tema y los tipos que pida la persona. Si no especifica cantidad, crea entre 5 y 8 preguntas. Si no especifica tipo, mezcla los tres. Esquema y ejemplo:
{"title":"Título","questions":[{"type":"true-false","prompt":"Dos más dos son cuatro.","options":["Verdadero","Falso"],"correct":[0],"hints":["Primera pista breve","Otra pista más concreta"],"explanation":"La suma de dos y dos da cuatro."}]}
Los tipos admitidos son true-false, single y multiple. Usa cuatro opciones para single y multiple si no se solicita otra cantidad. Para multiple selecciona todas las correctas con índices de base cero. Para single y true-false especifica un solo índice. Incluye pistas progresivas que no revelen de entrada la solución y una explicación por pregunta. Antes de responder, verifica que cada índice de correct coincide exactamente con la opción correcta y con la explicación. En verdadero/falso, si usas el orden del ejemplo, Verdadero es 0 y Falso es 1. No señales las soluciones fuera del JSON. El máximo es 50 preguntas por bloque."#;

pub(crate) fn quiz_topic(request: &str) -> Option<&str> {
    request
        .trim_start()
        .strip_prefix("/test")
        .filter(|rest| rest.is_empty() || rest.starts_with(char::is_whitespace))
        .map(str::trim_start)
}

#[tauri::command]
pub async fn provider_send(app: AppHandle, mut request: Request) -> Result<(), String> {
    if request.text.trim().is_empty() && request.images.is_empty() {
        return Err("escribe un mensaje o adjunta una imagen.".into());
    }
    let storage = app.state::<Storage>();
    let profiles = storage.providers()?;
    let (cwd, history) =
        storage.thread_context(&request.thread_id, &request.text, &request.images)?;
    if request.interactive_quiz {
        if let Some(topic) = quiz_topic(&request.text) {
            request.text = format!("Prepara un test interactivo. {topic}");
        }
    }
    let local_request =
        (request.provider == "ollama" && !request.patch_mode).then(|| request.text.clone());
    let paths = request.images.clone();
    let budget = if request.provider == "ollama" {
        3_600
    } else {
        24_000
    };
    request.text.push_str(
        &tauri::async_runtime::spawn_blocking(move || crate::documents::context(&paths, budget))
            .await
            .map_err(|error| error.to_string())?,
    );
    if request.full_access && !request.patch_mode {
        request.text.push_str(crate::artifacts::DELIVERABLE_LINKS);
    }
    if request.interactive_quiz && !request.patch_mode {
        request.text.push_str(QUIZ_FORMAT);
    }
    request.images.retain(|path| crate::documents::image(path));
    if !cwd.is_dir() {
        return Err("la carpeta del proyecto ya no está disponible.".into());
    }
    let stages = if request.provider == "team" {
        if !(2..=4).contains(&request.team.len()) || !request.images.is_empty() {
            return Err("elige entre dos y cuatro etapas y envía la tarea como texto.".into());
        }
        let distinct: HashSet<_> = request.team.iter().map(|member| &member.provider).collect();
        if distinct.len() < 2
            || request
                .team
                .iter()
                .any(|member| member.role.trim().is_empty() || member.role.chars().count() > 180)
        {
            return Err(
                "elige al menos dos proveedores y asigna un rol breve a cada etapa.".into(),
            );
        }
        request
            .team
            .iter()
            .map(|member| {
                Ok((
                    Route::resolve(&member.provider, &profiles)?,
                    member.model.clone(),
                    member.role.clone(),
                ))
            })
            .collect::<Result<Vec<_>, String>>()?
    } else {
        vec![(
            Route::resolve(&request.provider, &profiles)?,
            request.model.clone(),
            String::new(),
        )]
    };
    let cancel = Arc::new(AtomicBool::new(false));
    let pause = Arc::new(AtomicBool::new(false));
    {
        let state = app.state::<Providers>();
        let mut jobs = state
            .jobs
            .lock()
            .map_err(|_| "no se pudo iniciar la respuesta.")?;
        if jobs.contains_key(&request.thread_id) {
            return Err("este hilo ya tiene una respuesta en curso.".into());
        }
        jobs.insert(
            request.thread_id.clone(),
            ActiveTurn {
                run_id: request.run_id.clone(),
                cancel: cancel.clone(),
            },
        );
        state
            .pauses
            .lock()
            .map_err(|_| "no se pudo preparar el punto de control.")?
            .insert(request.thread_id.clone(), pause.clone());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let sandbox = if request.provider == "team" {
            match TeamSandbox::create(&cwd) {
                Ok(sandbox) => {
                    let _ = app.emit(
                        "codex-event",
                        json!({"threadId": request.thread_id, "provider": request.provider, "kind":"teamIsolation", "state":"ready", "text":"el equipo trabaja en un worktree temporal aislado."}),
                    );
                    Some(sandbox)
                }
                Err(error) => {
                    let kind = if request.patch_mode {
                        "error"
                    } else {
                        "teamIsolation"
                    };
                    let _ = app.emit(
                        "codex-event",
                        json!({
                            "threadId":request.thread_id, "provider":request.provider,
                            "kind":kind, "state":"unavailable", "text":error
                        }),
                    );
                    None
                }
            }
        } else {
            None
        };
        if request.provider == "team" && request.patch_mode && sandbox.is_none() {
            if let Ok(mut jobs) = app.state::<Providers>().jobs.lock() {
                jobs.remove(&request.thread_id);
            }
            if let Ok(mut pauses) = app.state::<Providers>().pauses.lock() {
                pauses.remove(&request.thread_id);
            }
            return;
        }
        let run_cwd = sandbox
            .as_ref()
            .map(|sandbox| sandbox.path.as_path())
            .unwrap_or(cwd.as_path());
        let capture_before = if request.provider != "team"
            && (request.full_access
                || local_request.as_deref().is_some_and(|text| {
                    let previous = history.iter().rev().find(|message| role(message) == "user");
                    crate::local::file_write_for_turn(
                        text,
                        previous.map(|message| message.text.as_str()),
                    )
                }))
            && !request.patch_mode
        {
            match crate::changes::capture_project(&cwd) {
                Ok(snapshot) => Some(snapshot),
                Err(error) => {
                    let _ = app.emit(
                        "codex-event",
                        json!({"threadId": request.thread_id, "provider": request.provider, "kind":"activity", "activity":{"id":"history-capture","label":"historial automático","status":"error","category":"history"}, "text":format!("no se pudo preparar el historial automático: {error}")}),
                    );
                    None
                }
            }
        } else {
            None
        };
        let output = |mut value: Value| {
            value["threadId"] = json!(request.thread_id);
            value["provider"] = json!(request.provider);
            let _ = app.emit("codex-event", value);
        };
        let result = if request.provider == "team" {
            team(
                &stages,
                run_cwd,
                &history,
                &request,
                &cancel,
                &pause,
                &output,
                sandbox.as_ref(),
            )
        } else {
            let (route, model, _) = &stages[0];
            let history_json = history
                .iter()
                .map(|message| json!({"role":role(message), "content":message.text}))
                .collect();
            let is_local = matches!(route, Route::Ollama | Route::OpenAi(_));
            let mut text = if is_local {
                request.text.clone()
            } else if matches!(route, Route::Claude) && request.text.trim_start().starts_with('/') {
                let transcript = with_history(&history, "");
                format!("{}\n\n{transcript}", request.text)
            } else {
                with_history(&history, &request.text)
            };
            if request.patch_mode {
                text.push_str(crate::changes::PATCH_INSTRUCTIONS);
            }
            output(progress(
                "provider-session",
                "iniciar sesión del agente",
                "running",
                "session",
            ));
            let full_access = request.full_access && !request.patch_mode;
            let state = app.state::<Providers>();
            let approve = |title: &str| ask_permission(&state, &cancel, title, &output);
            route.run(&Turn {
                cwd,
                downloads: app.path().download_dir().ok(),
                local_request,
                text,
                images: request.images.clone(),
                model: model.clone(),
                cancel: cancel.clone(),
                history: history_json,
                full_access,
                approve: Some(&approve),
                project_tools: request.project_tools && matches!(route, Route::Ollama),
                output: &output,
            })
        };
        if let Some(before) = capture_before {
            match crate::changes::record_capture(
                &app.state::<Storage>(),
                &request.thread_id,
                before,
            ) {
                Ok(changes) if !changes.files.is_empty() => output(json!({
                    "kind": "history",
                    "text": format!("se registraron {} archivo(s) modificados en el historial.", changes.files.len()),
                    "turnChanges": changes,
                })),
                Err(error) => output(json!({
                    "kind": "activity",
                    "activity": {"id":"history-capture","label":"historial automático","status":"error","category":"history"},
                    "text": format!("la respuesta terminó, pero no se pudo registrar el historial automático: {error}"),
                })),
                _ => {}
            }
        }
        if let Ok(mut jobs) = app.state::<Providers>().jobs.lock() {
            jobs.remove(&request.thread_id);
        }
        if let Ok(mut pauses) = app.state::<Providers>().pauses.lock() {
            pauses.remove(&request.thread_id);
        }
        match result {
            Err(error) if !cancel.load(Ordering::Acquire) => {
                output(json!({"kind":"error","text":error}))
            }
            _ => output(json!({"kind":"done","cancelled":cancel.load(Ordering::Acquire)})),
        }
    });
    Ok(())
}

fn role(message: &Message) -> &'static str {
    match message.role {
        Role::User => "user",
        Role::Assistant => "assistant",
    }
}

pub(crate) fn with_history(history: &[Message], request: &str) -> String {
    if history.is_empty() {
        return request.to_owned();
    }
    let transcript: Vec<_> = history
        .iter()
        .map(|message| json!({"role":role(message),"text":message.text}))
        .collect();
    format!(
        "historial de la conversación, solo como contexto:\n{}\n\npetición actual:\n{request}",
        json!(transcript)
    )
}

fn parallel_team(
    stages: &[(Route, Option<String>, String)],
    cwd: &Path,
    base: &str,
    cancel: &Arc<AtomicBool>,
    pause: &Arc<AtomicBool>,
    emit: &(dyn Fn(Value) + Sync),
    present: &impl Fn(&Route) -> bool,
) -> Result<(), String> {
    let mut tasks = Vec::new();
    for (index, (route, model, role)) in stages.iter().enumerate() {
        let id = format!("parallel-{}", index + 1);
        let label = format!("{} · {}", route.label(), role);
        emit(progress(&id, &label, "pending", "stage"));
        tasks.push((id, label, route, model, role, present(route)));
    }
    if !checkpoint(
        pause,
        cancel,
        "parallel-start",
        "inicio de las tareas paralelas",
        emit,
    ) {
        return Ok(());
    }
    let results = std::thread::scope(|scope| {
        tasks.into_iter().map(|(id, label, route, model, role, available)| {
            scope.spawn(move || {
                if !available {
                    emit(progress(&id, &label, "skipped", "stage"));
                    return Err(format!("{label}: proveedor no disponible."));
                }
                if cancel.load(Ordering::Acquire) {
                    return Err(format!("{label}: cancelado."));
                }
                emit(progress(&id, &label, "running", "stage"));
                let collected = Mutex::new(String::new());
                let output = |event: Value| {
                    if let Some(value) = event["text"].as_str().filter(|_| event["kind"] == "delta") {
                        if let Ok(mut text) = collected.lock() {
                            text.push_str(value);
                        }
                    }
                };
                let turn = Turn {
                    cwd: cwd.to_path_buf(),
                    downloads: None,
                local_request: None,
                    text: format!("{base}\n\nTu tarea independiente: {role}. Trabaja en modo de lectura y devuelve el resultado de esta tarea."),
                    images: vec![],
                    model: model.clone(),
                    cancel: cancel.clone(),
                    history: vec![],
                    full_access: false,
                    approve: None,
                    output: &output,
                    project_tools: false,
                };
                let result = route.run(&turn).and_then(|()| {
                    let text = collected.into_inner().map_err(|_| "no se pudo recoger el resultado.")?;
                    if text.trim().is_empty() { return Err("el agente no devolvió texto.".into()); }
                    Ok(text)
                });
                let status = if cancel.load(Ordering::Acquire) { "cancelled" }
                    else if result.is_ok() { "done" } else { "error" };
                emit(progress(&id, &label, status, "stage"));
                result.map(|text| (label.clone(), text)).map_err(|error| format!("{label}: {error}"))
            })
        }).collect::<Vec<_>>().into_iter().map(|task| {
            task.join().unwrap_or_else(|_| Err("una tarea del equipo terminó inesperadamente.".into()))
        }).collect::<Vec<_>>()
    });
    if cancel.load(Ordering::Acquire) {
        return Ok(());
    }
    if !checkpoint(
        pause,
        cancel,
        "parallel-results",
        "publicar las aportaciones",
        emit,
    ) {
        return Ok(());
    }
    let mut failures = Vec::new();
    let mut completed = false;
    for result in results {
        match result {
            Ok((label, text)) => {
                completed = true;
                emit(
                    json!({"kind":"delta","text":format!("\n\n### {label}\n\n{}", strip_patch_chunks(&text))}),
                );
            }
            Err(error) => failures.push(error),
        }
    }
    if !completed {
        return Err(failures.join("\n"));
    }
    if !failures.is_empty() {
        emit(
            json!({"kind":"delta","text":format!("\n\nTareas sin resultado: {}", failures.join("; "))}),
        );
    }
    Ok(())
}

fn team(
    stages: &[(Route, Option<String>, String)],
    cwd: &Path,
    history: &[Message],
    request: &Request,
    cancel: &Arc<AtomicBool>,
    pause: &Arc<AtomicBool>,
    emit: &(dyn Fn(Value) + Sync),
    sandbox: Option<&TeamSandbox>,
) -> Result<(), String> {
    let options = &request.team_options;
    let mut ready = HashMap::new();
    // Probe each configured provider once. An alternate can only come from this team.
    for (route, _, _) in stages {
        if !checkpoint(
            pause,
            cancel,
            "team-probe",
            "comprobar disponibilidad de proveedores",
            emit,
        ) {
            return Ok(());
        }
        if !ready.contains_key(route.id()) {
            let id = format!("check-{}", route.id());
            let label = format!("comprobar {}", route.label());
            emit(progress(&id, &label, "running", "session"));
            let status = route.status();
            let available = status["authenticated"] == true
                && (!matches!(route, Route::Ollama | Route::OpenAi(_))
                    || status["defaultModel"].is_string()
                    || stages
                        .iter()
                        .any(|(member, model, _)| member.id() == route.id() && model.is_some()));
            emit(progress(
                &id,
                &label,
                if available { "done" } else { "error" },
                "session",
            ));
            if !available && !options.fallback {
                return Err(format!(
                    "{}: {}",
                    route.label(),
                    status["error"]
                        .as_str()
                        .unwrap_or("el agente o su modelo no están disponibles.")
                ));
            }
            ready.insert(route.id().to_owned(), available);
        }
    }
    let present = |route: &Route| ready.get(route.id()) == Some(&true);
    if !stages.iter().any(|(route, _, _)| present(route)) {
        return Err("ningún proveedor del equipo está disponible.".into());
    }
    let base = with_history(history, &request.text);
    if options.parallel && !request.patch_mode {
        return parallel_team(stages, cwd, &base, cancel, pause, emit, &present);
    }
    let mut queue = stages.to_vec();
    if options.review || queue.len() == 2 {
        let final_route = &stages[stages.len() - 1].0;
        if let Some((reviewer, model, _)) = stages
            .iter()
            .find(|(route, _, _)| route.id() != final_route.id() && present(route))
        {
            queue.push((
                reviewer.clone(),
                model.clone(),
                "revisión cruzada y síntesis final".into(),
            ));
        } else {
            emit(progress(
                "review-skipped",
                "revisión cruzada: no hay un segundo proveedor disponible",
                "skipped",
                "stage",
            ));
        }
    }
    let context_limit = options.context_chars.unwrap_or(6_000).clamp(1_000, 10_000);
    let mut prior = Vec::new();
    let mut builder_patch: Option<String> = None;
    for (index, (requested, model, stage_role)) in queue.iter().enumerate() {
        if !checkpoint(
            pause,
            cancel,
            "team-stage",
            "esperando la siguiente etapa",
            emit,
        ) {
            return Ok(());
        }
        let stage_id = format!("stage-{}", index + 1);
        let stage_label = format!("{}/{} · {}", index + 1, queue.len(), stage_role);
        let mut candidates = vec![(requested, model)];
        if options.retry {
            candidates.push((requested, model));
        }
        if options.fallback {
            if let Some((route, model, _)) = stages
                .iter()
                .find(|(route, _, _)| route.id() != requested.id() && present(route))
            {
                candidates.push((route, model));
            }
        }
        let last = index + 1 == queue.len();
        let goal = if index == 1 && sandbox.is_some() {
            "si hacen falta cambios, prepara la implementación en exactamente un bloque Markdown diff unificado. si basta una respuesta de texto, explica la solución."
        } else if last {
            "contrasta las aportaciones, señala desacuerdos y termina con una propuesta y los puntos pendientes."
        } else {
            "resuelve tu etapa, señala dudas y deja un traspaso concreto. reserva cualquier diff unificado para la última etapa."
        };
        let mut text = format!("{base}\n\nRol de esta etapa: {stage_role}. {goal} Trabaja en modo de lectura.\n\nAportaciones previas: {}", json!(prior));
        if request.patch_mode && index == 1 {
            text.push_str(crate::changes::PATCH_INSTRUCTIONS);
        }
        let mut last_error = None;
        let mut answer = None;
        for (attempt, (route, model)) in candidates
            .into_iter()
            .filter(|(route, _)| present(route))
            .enumerate()
        {
            if !checkpoint(pause, cancel, &stage_id, &stage_label, emit) {
                return Ok(());
            }
            let attempt_id = format!("{stage_id}-{}", attempt + 1);
            let activity_label = format!(
                "{} · {stage_label}{}",
                route.label(),
                if attempt > 0 || route.id() != requested.id() {
                    " · recuperación"
                } else {
                    ""
                }
            );
            emit(progress(&attempt_id, &activity_label, "running", "stage"));
            let collected = Mutex::new(String::new());
            let output = |mut event: Value| {
                if let Some(value) = event["text"].as_str().filter(|_| event["kind"] == "delta") {
                    if let Ok(mut text) = collected.lock() {
                        text.push_str(value);
                    }
                } else if event["kind"] == "activity" {
                    if let Some(id) = event["activity"]["id"].as_str() {
                        event["activity"]["id"] = json!(format!("{attempt_id}-{id}"));
                    }
                    event["activity"]["provider"] = json!(route.label());
                    emit(event);
                }
            };
            let turn = Turn {
                cwd: cwd.to_path_buf(),
                downloads: None,
                local_request: None,
                text: text.clone(),
                images: vec![],
                model: model.clone(),
                cancel: cancel.clone(),
                history: vec![],
                full_access: false,
                approve: None,
                output: &output,
                project_tools: request.project_tools && matches!(route, Route::Ollama),
            };
            let result = route.run(&turn);
            if let Err(error) = &result {
                if matches!(route, Route::Claude) && claude::is_stream_abort(error) {
                    emit(progress(&attempt_id, &activity_label, "error", "stage"));
                    return Err(error.clone());
                }
            }
            let collected = collected
                .into_inner()
                .map_err(|_| "no se pudo recoger la aportación.")?;
            if cancel.load(Ordering::Acquire) {
                return Ok(());
            }
            match result {
                Ok(()) if !collected.trim().is_empty() => {
                    emit(progress(&attempt_id, &activity_label, "done", "stage"));
                    answer = Some((route.label().to_owned(), collected));
                    break;
                }
                result => {
                    emit(progress(&attempt_id, &activity_label, "error", "stage"));
                    last_error = Some(
                        result
                            .err()
                            .unwrap_or_else(|| "el agente no devolvió texto.".into()),
                    );
                }
            }
        }
        if let Some((agent, text)) = answer {
            let display_text = strip_patch_chunks(&text);
            if index == 1 {
                if let Some(sandbox) = sandbox {
                    if let Some(patch) = crate::changes::extract_patch(&text) {
                        sandbox
                            .apply_patch(&patch)
                            .map_err(|error| format!("{stage_label}: {error}"))?;
                        builder_patch = Some(patch);
                        emit(json!({
                            "kind":"teamTransfer", "state":"applied-isolated",
                            "text":"la implementación se aplicó al worktree para revisión."
                        }));
                    } else if request.patch_mode {
                        return Err(format!(
                            "{stage_label}: falta un único diff de texto válido."
                        ));
                    }
                }
            }
            emit(
                json!({"kind":"delta","text":format!("\n\n{agent} · {stage_label}\n\n{display_text}")}),
            );
            prior.push(json!({"agente":agent,"rol":stage_role,"texto":display_text.chars().take(context_limit).collect::<String>()}));
        } else {
            let error =
                last_error.unwrap_or_else(|| "no había un agente disponible para la etapa.".into());
            return Err(format!("{stage_label}: {error}"));
        }
    }
    if let Some(patch) = builder_patch {
        emit(json!({"kind":"delta","text":format!("\n\n```diff\n{}```", patch)}));
        emit(json!({"kind":"teamTransfer","state":"review",
            "text":"implementación revisada en el worktree. el proyecto se actualiza al aplicar el parche manualmente."}));
    }
    Ok(())
}

#[tauri::command]
pub fn provider_cancel(
    state: State<'_, Providers>,
    thread_id: String,
    run_id: Option<String>,
) -> Result<(), String> {
    if let Some(job) = state
        .jobs
        .lock()
        .map_err(|_| "no se pudo detener la respuesta.")?
        .get(&thread_id)
    {
        job.stop(run_id.as_deref());
    }
    Ok(())
}

#[tauri::command]
pub fn provider_pause(state: State<'_, Providers>, thread_id: String) -> Result<(), String> {
    let pauses = state
        .pauses
        .lock()
        .map_err(|_| "no se pudo pausar la respuesta.")?;
    let pause = pauses
        .get(&thread_id)
        .ok_or_else(|| "este hilo no tiene una respuesta en curso.".to_string())?;
    pause.store(true, Ordering::Release);
    Ok(())
}

#[tauri::command]
pub fn provider_resume(state: State<'_, Providers>, thread_id: String) -> Result<(), String> {
    let pauses = state
        .pauses
        .lock()
        .map_err(|_| "no se pudo reanudar la respuesta.")?;
    let pause = pauses
        .get(&thread_id)
        .ok_or_else(|| "este hilo no tiene una respuesta en curso.".to_string())?;
    pause.store(false, Ordering::Release);
    Ok(())
}

impl Providers {
    pub fn shutdown(&self) {
        if let Ok(jobs) = self.jobs.lock() {
            for job in jobs.values() {
                job.stop(None);
            }
        }
        if let Ok(pauses) = self.pauses.lock() {
            for pause in pauses.values() {
                pause.store(false, Ordering::Release);
            }
        }
    }
}

pub(crate) fn find_binary(name: &str) -> Option<PathBuf> {
    binary_candidates(name).into_iter().next()
}

pub(crate) fn binary_candidates(name: &str) -> Vec<PathBuf> {
    let binary = if cfg!(windows) {
        format!("{name}.exe")
    } else {
        name.to_owned()
    };
    let mut dirs: Vec<_> = env::var_os("PATH")
        .iter()
        .flat_map(env::split_paths)
        .filter(|path| path.is_absolute())
        .collect();
    if let Some(home) = env::var_os("HOME").map(PathBuf::from) {
        dirs.extend([
            home.join(".local/bin"),
            home.join(".gemini/bin"),
            home.join(".gemini/antigravity/bin"),
        ]);
    }
    #[cfg(target_os = "windows")]
    {
        if let Some(home) = env::var_os("USERPROFILE").map(PathBuf::from) {
            dirs.extend([
                home.join(".local/bin"),
                home.join(".gemini/antigravity/bin"),
            ]);
        }
        if let Some(apps) = env::var_os("LOCALAPPDATA").map(PathBuf::from) {
            dirs.extend([
                apps.join("Microsoft/WinGet/Links"),
                apps.join("Programs/Ollama"),
                apps.join("Programs/Git/cmd"),
            ]);
        }
        if let Some(program_files) = env::var_os("ProgramFiles").map(PathBuf::from) {
            dirs.push(program_files.join("Git/cmd"));
        }
    }
    if cfg!(target_os = "macos") {
        dirs.extend(
            [
                "/opt/homebrew/bin",
                "/usr/local/bin",
                "/usr/bin",
                "/Applications/Ollama.app/Contents/Resources",
            ]
            .map(PathBuf::from),
        );
    }
    let mut seen = HashSet::new();
    dirs.into_iter()
        .filter(|directory| directory.is_absolute())
        .map(|directory| directory.join(&binary))
        .filter(|path| path.is_file())
        .filter(|path| seen.insert(path.canonicalize().unwrap_or_else(|_| path.clone())))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stale_cancellation_does_not_stop_the_next_turn() {
        let cancel = Arc::new(AtomicBool::new(false));
        let job = ActiveTurn {
            run_id: Some("turno-actual".into()),
            cancel: cancel.clone(),
        };
        job.stop(Some("turno-anterior"));
        assert!(!cancel.load(Ordering::Acquire));
        job.stop(Some("turno-actual"));
        assert!(cancel.load(Ordering::Acquire));
    }

    #[test]
    fn team_patch_can_add_a_file_without_touching_the_original_project() {
        let root = env::temp_dir().join(format!("nexo-team-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        let run_git = |args: &[&str]| {
            assert!(Command::new("git")
                .current_dir(&root)
                .args(args)
                .output()
                .unwrap()
                .status
                .success());
        };
        run_git(&["init"]);
        run_git(&[
            "-c",
            "user.name=Nexo Test",
            "-c",
            "user.email=nexo-test@example.invalid",
            "-c",
            "commit.gpgsign=false",
            "commit",
            "--allow-empty",
            "-m",
            "test",
        ]);
        let sandbox = TeamSandbox::create(&root).unwrap();
        let patch = "diff --git a/nota.txt b/nota.txt\nnew file mode 100644\n--- /dev/null\n+++ b/nota.txt\n@@ -0,0 +1 @@\n+prueba\n";
        sandbox.apply_patch(patch).unwrap();
        assert_eq!(
            fs::read_to_string(sandbox.path.join("nota.txt")).unwrap(),
            "prueba\n"
        );
        assert!(!root.join("nota.txt").exists());
        let directory = sandbox.private_root.clone();
        drop(sandbox);
        assert!(!directory.exists());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn checkpoint_resumes_without_repeating_a_stage() {
        let pause = Arc::new(AtomicBool::new(true));
        let cancel = AtomicBool::new(false);
        let events = Mutex::new(Vec::new());
        let stopped = pause.clone();
        assert!(checkpoint(
            &pause,
            &cancel,
            "second",
            "segunda etapa",
            &|event| {
                if event["state"] == "paused" {
                    stopped.store(false, Ordering::Release);
                }
                events
                    .lock()
                    .unwrap()
                    .push(event["state"].as_str().unwrap().to_owned());
            }
        ));
        assert_eq!(events.into_inner().unwrap(), vec!["paused", "resumed"]);
    }
}

#[cfg(test)]
mod live_ollama_validation {
    use super::*;

    #[test]
    #[ignore = "requiere qwen3:4b-agente en Ollama"]
    fn ollama_creates_and_edits_files_after_permission() {
        let project = tempfile::tempdir().unwrap();
        let downloads = tempfile::tempdir().unwrap();
        let responses = std::cell::RefCell::new(Vec::new());
        let output = |event: Value| responses.borrow_mut().push(event);
        let grants = std::cell::Cell::new(0);
        let allow = |_: &str| {
            grants.set(grants.get() + 1);
            true
        };
        let mut turn = Turn {
            cwd: project.path().into(),
            downloads: Some(downloads.path().into()),
            local_request: None,
            text: String::new(),
            images: vec![],
            model: Some("qwen3:4b-agente".into()),
            cancel: Arc::new(AtomicBool::new(false)),
            history: Vec::new(),
            project_tools: true,
            full_access: false,
            approve: Some(&allow),
            output: &output,
        };
        turn.history = vec![
            json!({"role":"user","content":"Quiero que me crees el archivo hola.html con este contenido exacto: <h1>Hola</h1>"}),
            json!({"role":"assistant","content":"¿En qué carpeta?"}),
        ];
        turn.text = "quiero que esté en /Users/alguien/Downloads".into();
        turn.local_request = Some(turn.text.clone());
        local::run(&turn, None).unwrap_or_else(|error| panic!("{error}; {:?}", responses.borrow()));
        assert_eq!(
            fs::read_to_string(downloads.path().join("hola.html")).unwrap(),
            "<h1>Hola</h1>"
        );
        assert_eq!(grants.get(), 1);
        turn.history.clear();
        turn.text = "Edita el archivo nota.txt del proyecto: reemplaza PENDIENTE por LISTO.".into();
        fs::write(project.path().join("nota.txt"), "Estado: PENDIENTE").unwrap();
        turn.local_request = Some(turn.text.clone());
        local::run(&turn, None).unwrap_or_else(|error| panic!("{error}; {:?}", responses.borrow()));
        assert_eq!(
            fs::read_to_string(project.path().join("nota.txt")).unwrap(),
            "Estado: LISTO"
        );
        assert_eq!(grants.get(), 2);

        turn.history.clear();
        turn.text =
            "/crear proyecto exacto.txt\nLa palabra Descargas es parte del contenido.".into();
        turn.local_request = Some(turn.text.clone());
        local::run(&turn, None).unwrap();
        assert_eq!(
            fs::read_to_string(project.path().join("exacto.txt")).unwrap(),
            "La palabra Descargas es parte del contenido."
        );
        assert_eq!(grants.get(), 3);

        #[cfg(target_os = "macos")]
        {
            responses.borrow_mut().clear();
            turn.text = "/abrir Finder".into();
            turn.local_request = Some(turn.text.clone());
            local::run(&turn, None).unwrap();
            assert_eq!(grants.get(), 4);
            assert!(
                responses
                    .borrow()
                    .iter()
                    .any(|event| event["kind"] == "delta"
                        && event["text"] == "Abrí Finder en el Mac.")
            );
        }
    }
}
