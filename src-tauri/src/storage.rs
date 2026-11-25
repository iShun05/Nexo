use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File, OpenOptions},
    io::{BufWriter, Write},
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::{AppHandle, Manager, State};
use uuid::Uuid;

type CommandResult<T> = Result<T, String>;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    id: String,
    name: String,
    path: PathBuf,
    #[serde(default)]
    auto_apply: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    icon_data: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    icon_shape: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    icon_color: Option<String>,
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub(crate) mcp_approvals: std::collections::BTreeMap<String, String>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Thread {
    id: String,
    project_id: String,
    title: String,
    provider_thread_id: Option<String>,
}

#[derive(Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    User,
    Assistant,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Message {
    id: String,
    thread_id: String,
    pub(crate) role: Role,
    pub(crate) text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) provider: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) model: Option<String>,
    #[serde(default)]
    pub(crate) images: Vec<PathBuf>,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct ProviderProfile {
    pub id: String,
    pub label: String,
    pub url: String,
}

#[derive(Clone, Default, Serialize, Deserialize)]
pub struct Workspace {
    projects: Vec<Project>,
    threads: Vec<Thread>,
    messages: Vec<Message>,
    #[serde(default)]
    providers: Vec<ProviderProfile>,
    #[serde(default)]
    audit: Vec<crate::changes::AuditEntry>,
}

pub struct Storage {
    directory: PathBuf,
    workspace: Mutex<Workspace>,
    pub(crate) patch_lock: Mutex<()>,
}

impl Storage {
    pub fn open(directory: PathBuf) -> Result<Self, Box<dyn std::error::Error>> {
        fs::create_dir_all(directory.join("attachments"))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&directory, fs::Permissions::from_mode(0o700))?;
            fs::set_permissions(
                directory.join("attachments"),
                fs::Permissions::from_mode(0o700),
            )?;
            let history = directory.join("workspace.json");
            if history.is_file() {
                fs::set_permissions(history, fs::Permissions::from_mode(0o600))?;
            }
            // Existing attachments were already placed inside the now-private directory.
        }
        let workspace = match File::open(directory.join("workspace.json")) {
            Ok(file) => serde_json::from_reader(std::io::BufReader::new(file))?,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Workspace::default(),
            Err(error) => return Err(error.into()),
        };
        Ok(Self {
            directory,
            workspace: Mutex::new(workspace),
            patch_lock: Mutex::new(()),
        })
    }

    fn update<T>(
        &self,
        operation: impl FnOnce(&mut Workspace) -> CommandResult<T>,
    ) -> CommandResult<T> {
        let mut workspace = self.workspace.lock().map_err(display)?;
        let mut next = workspace.clone();
        let result = operation(&mut next)?;
        let temp = self
            .directory
            .join(format!("workspace-{}.tmp", Uuid::new_v4()));
        let write = (|| -> CommandResult<()> {
            let file = private_create(&temp).map_err(display)?;
            let mut writer = BufWriter::new(file);
            serde_json::to_writer(&mut writer, &next).map_err(display)?;
            writer.flush().map_err(display)?;
            writer.get_ref().sync_all().map_err(display)?;
            fs::rename(&temp, self.directory.join("workspace.json")).map_err(display)
        })();
        if write.is_err() {
            let _ = fs::remove_file(&temp);
        }
        write?;
        *workspace = next;
        Ok(result)
    }

    pub(crate) fn project(&self, project_id: &str) -> CommandResult<Project> {
        self.workspace
            .lock()
            .map_err(display)?
            .projects
            .iter()
            .find(|project| project.id == project_id)
            .cloned()
            .ok_or_else(|| "el proyecto no existe.".into())
    }

    pub(crate) fn project_for_thread(&self, id: &str) -> CommandResult<String> {
        self.workspace
            .lock()
            .map_err(display)?
            .threads
            .iter()
            .find(|thread| thread.id == id)
            .map(|thread| thread.project_id.clone())
            .ok_or_else(|| "el hilo no existe.".into())
    }

    pub(crate) fn project_policy(&self, project_id: &str) -> CommandResult<(PathBuf, bool)> {
        let project = self.project(project_id)?;
        let path = project.path.canonicalize().map_err(display)?;
        if !path.is_dir() || path != project.path {
            return Err("la carpeta del proyecto ha cambiado de ubicación.".into());
        }
        Ok((path, project.auto_apply))
    }

    pub(crate) fn project_mcp(
        &self,
        project_id: &str,
        name: String,
        revision: Option<String>,
    ) -> CommandResult<()> {
        self.update(|workspace| {
            let project = workspace
                .projects
                .iter_mut()
                .find(|project| project.id == project_id)
                .ok_or("el proyecto no existe.")?;
            if let Some(revision) = revision {
                project.mcp_approvals.insert(name, revision);
            } else {
                project.mcp_approvals.remove(&name);
            }
            Ok(())
        })
    }

    pub(crate) fn project_auto(&self, project_id: &str, enabled: bool) -> CommandResult<()> {
        self.update(|workspace| {
            let project = workspace
                .projects
                .iter_mut()
                .find(|project| project.id == project_id)
                .ok_or("el proyecto no existe.")?;
            project.auto_apply = enabled;
            Ok(())
        })
    }

    pub(crate) fn patch_message(
        &self,
        project_id: &str,
        message_id: &str,
    ) -> CommandResult<String> {
        let workspace = self.workspace.lock().map_err(display)?;
        let message = workspace
            .messages
            .iter()
            .find(|message| message.id == message_id && message.role == Role::Assistant)
            .ok_or("no encontré la respuesta del agente.")?;
        if !workspace
            .threads
            .iter()
            .any(|thread| thread.id == message.thread_id && thread.project_id == project_id)
        {
            return Err("la respuesta no pertenece a este proyecto.".into());
        }
        Ok(message.text.clone())
    }

    pub(crate) fn audit(&self) -> CommandResult<Vec<crate::changes::AuditEntry>> {
        Ok(self.workspace.lock().map_err(display)?.audit.clone())
    }

    pub(crate) fn record_audit(&self, entry: crate::changes::AuditEntry) -> CommandResult<()> {
        self.update(|workspace| {
            let previous = workspace
                .audit
                .last()
                .map(|previous| previous.hash.as_str());
            workspace.audit.push(entry.seal(previous)?);
            Ok(())
        })
    }

    pub(crate) fn providers(&self) -> CommandResult<Vec<ProviderProfile>> {
        Ok(self.workspace.lock().map_err(display)?.providers.clone())
    }

    pub(crate) fn save_provider(
        &self,
        label: String,
        url: String,
    ) -> CommandResult<ProviderProfile> {
        self.update(|workspace| {
            if let Some(existing) = workspace
                .providers
                .iter()
                .find(|profile| profile.label == label && profile.url == url)
            {
                return Ok(existing.clone());
            }
            if workspace.providers.len() >= 30 {
                return Err("se alcanzó el límite de conexiones locales.".into());
            }
            let profile = ProviderProfile {
                id: Uuid::new_v4().to_string(),
                label,
                url,
            };
            workspace.providers.push(profile.clone());
            Ok(profile)
        })
    }

    pub(crate) fn remove_provider(&self, id: &str) -> CommandResult<()> {
        self.update(|workspace| {
            workspace.providers.retain(|profile| profile.id != id);
            Ok(())
        })
    }

    pub(crate) fn thread_context(
        &self,
        id: &str,
        text: &str,
        images: &[PathBuf],
    ) -> CommandResult<(PathBuf, Vec<Message>)> {
        let workspace = self.workspace.lock().map_err(display)?;
        let thread = workspace
            .threads
            .iter()
            .find(|thread| thread.id == id)
            .ok_or("el hilo no existe.")?;
        let project = workspace
            .projects
            .iter()
            .find(|project| project.id == thread.project_id)
            .ok_or("el proyecto no existe.")?;
        let mut messages = workspace
            .messages
            .iter()
            .rev()
            .filter(|message| message.thread_id == id);
        let current = messages
            .next()
            .ok_or("guarda el mensaje antes de enviarlo.")?;
        if current.role != Role::User || current.text != text || current.images != images {
            return Err(
                "el mensaje debe coincidir con el último mensaje guardado del hilo.".into(),
            );
        }
        let mut history = Vec::new();
        let mut remaining = 24_000;
        for message in messages.take(24) {
            if message.role == Role::Assistant
                && (message.text.ends_with("\n\nejecución interrumpida.")
                    || (message.provider.as_deref() == Some("claude")
                        && crate::claude::contains_tool_markup(&message.text)))
            {
                continue;
            }
            if message.text.len() > remaining {
                break;
            }
            remaining -= message.text.len();
            history.push(message.clone());
        }
        history.reverse();
        Ok((project.path.clone(), history))
    }

    pub(crate) fn check_thread(
        &self,
        thread_id: &str,
        project: &Path,
        provider_thread: Option<&str>,
    ) -> CommandResult<()> {
        let workspace = self.workspace.lock().map_err(display)?;
        let thread = workspace
            .threads
            .iter()
            .find(|item| item.id == thread_id)
            .ok_or("el hilo no existe.")?;
        let registered = workspace
            .projects
            .iter()
            .find(|item| item.id == thread.project_id)
            .ok_or("el proyecto no existe.")?;
        if project.canonicalize().map_err(display)? != registered.path
            || thread.provider_thread_id.as_deref() != provider_thread
        {
            return Err("la sesión de Codex no pertenece a este proyecto e hilo.".into());
        }
        Ok(())
    }
}

#[tauri::command]
pub fn workspace_load(state: State<'_, Storage>) -> CommandResult<Workspace> {
    Ok(state.workspace.lock().map_err(display)?.clone())
}

#[tauri::command]
pub fn project_set_icon(
    state: State<'_, Storage>,
    project_id: String,
    path: Option<PathBuf>,
    shape: Option<String>,
    color: Option<String>,
) -> CommandResult<Project> {
    let valid_token = |value: &str| {
        !value.is_empty()
            && value.len() <= 24
            && value
                .bytes()
                .all(|byte| byte.is_ascii_lowercase() || byte == b'-')
    };
    if shape.as_deref().is_some_and(|value| !valid_token(value))
        || color.as_deref().is_some_and(|value| !valid_token(value))
        || shape.is_some() != color.is_some()
        || (path.is_some() && shape.is_some())
    {
        return Err("Elige una forma y un color válidos.".into());
    }
    let icon_data = path
        .map(|path| -> CommandResult<String> {
            if fs::metadata(&path).map_err(display)?.len() > 524_288 {
                return Err("El icono puede ocupar hasta 512 KB.".into());
            }
            let (bytes, _, mime) = load_image(&path)?;
            if bytes.len() > 524_288 {
                return Err("El icono puede ocupar hasta 512 KB.".into());
            }
            Ok(format!("data:{mime};base64,{}", STANDARD.encode(bytes)))
        })
        .transpose()?;
    state.update(|workspace| {
        let project = workspace
            .projects
            .iter_mut()
            .find(|item| item.id == project_id)
            .ok_or("El proyecto no existe.")?;
        project.icon_data = icon_data;
        project.icon_shape = shape;
        project.icon_color = color;
        Ok(project.clone())
    })
}

#[tauri::command]
pub fn project_create(state: State<'_, Storage>, path: PathBuf) -> CommandResult<Project> {
    register_project(&state, path)
}

#[tauri::command]
pub fn project_new(
    app: AppHandle,
    state: State<'_, Storage>,
    name: String,
) -> CommandResult<Project> {
    let name = name.trim();
    if name.is_empty()
        || name.chars().count() > 70
        || name.starts_with('.')
        || name.ends_with('.')
        || name
            .chars()
            .any(|ch| ch.is_control() || "/\\:*?\"<>|".contains(ch))
    {
        return Err("escribe un nombre de carpeta válido de hasta 70 caracteres.".into());
    }
    let base = app.path().document_dir().map_err(display)?.join("Nexo");
    fs::create_dir_all(&base).map_err(display)?;
    if fs::symlink_metadata(&base).map_err(display)?.is_symlink() {
        return Err("la carpeta Documentos/Nexo debe ser una carpeta normal.".into());
    }
    let path = base.join(name);
    fs::create_dir(&path).map_err(|error| {
        if error.kind() == std::io::ErrorKind::AlreadyExists {
            "ya existe una carpeta con ese nombre en Documentos/Nexo.".into()
        } else {
            display(error)
        }
    })?;
    let result = register_project(&state, path.clone());
    if result.is_err() {
        let _ = fs::remove_dir(path);
    }
    result
}

fn register_project(state: &Storage, path: PathBuf) -> CommandResult<Project> {
    let path = path.canonicalize().map_err(display)?;
    if !path.is_dir() {
        return Err("selecciona una carpeta de proyecto.".into());
    }
    let name = path
        .file_name()
        .unwrap_or(path.as_os_str())
        .to_string_lossy()
        .into_owned();
    state.update(|workspace| {
        if let Some(existing) = workspace.projects.iter().find(|item| item.path == path) {
            return Ok(existing.clone());
        }
        let project = Project {
            id: Uuid::new_v4().to_string(),
            name,
            path,
            auto_apply: false,
            icon_data: None,
            icon_shape: None,
            icon_color: None,
            mcp_approvals: Default::default(),
        };
        workspace.projects.push(project.clone());
        Ok(project)
    })
}

#[tauri::command]
pub fn thread_create(state: State<'_, Storage>, project_id: String) -> CommandResult<Thread> {
    state.update(|workspace| {
        if !workspace
            .projects
            .iter()
            .any(|project| project.id == project_id)
        {
            return Err("el proyecto no existe.".into());
        }
        let thread = Thread {
            id: Uuid::new_v4().to_string(),
            project_id,
            title: "chat nuevo".into(),
            provider_thread_id: None,
        };
        workspace.threads.push(thread.clone());
        Ok(thread)
    })
}

#[tauri::command]
pub fn thread_set_provider(
    state: State<'_, Storage>,
    thread_id: String,
    provider_thread_id: String,
) -> CommandResult<()> {
    state.update(|workspace| {
        let thread = workspace
            .threads
            .iter_mut()
            .find(|item| item.id == thread_id)
            .ok_or("el hilo no existe.")?;
        if thread
            .provider_thread_id
            .as_ref()
            .is_some_and(|existing| existing != &provider_thread_id)
        {
            return Err("el hilo ya está vinculado a otra sesión de Codex.".into());
        }
        thread.provider_thread_id = Some(provider_thread_id);
        Ok(())
    })
}

#[tauri::command]
pub fn message_add(
    state: State<'_, Storage>,
    thread_id: String,
    role: Role,
    text: String,
    images: Option<Vec<PathBuf>>,
    provider: Option<String>,
    model: Option<String>,
) -> CommandResult<Message> {
    let images = images.unwrap_or_default();
    if images.len() > 5 || text.len() > 500_000 {
        return Err("el mensaje supera el límite de texto o adjuntos.".into());
    }
    let mut saved = Vec::new();
    let result = state.update(|workspace| {
        let thread = workspace
            .threads
            .iter_mut()
            .find(|item| item.id == thread_id)
            .ok_or("el hilo no existe.")?;
        let is_first_user_message = role == Role::User
            && !workspace
                .messages
                .iter()
                .any(|message| message.thread_id == thread_id && message.role == Role::User);
        for source in images {
            let (bytes, filename) = if crate::documents::image(&source) {
                let (bytes, extension, _) = load_image(&source)?;
                (bytes, format!("{}.{}", Uuid::new_v4(), extension))
            } else {
                let original = source
                    .file_name()
                    .and_then(|name| name.to_str())
                    .ok_or("El nombre del adjunto necesita texto Unicode.")?;
                let safe: String = original
                    .chars()
                    .filter(|ch| !ch.is_control())
                    .take(52)
                    .collect();
                let ext = source
                    .extension()
                    .and_then(|ext| ext.to_str())
                    .unwrap_or("");
                let label = if original == safe {
                    safe
                } else {
                    format!("{safe}.{ext}")
                };
                (
                    crate::documents::load(&source)?,
                    format!("{}--{label}", Uuid::new_v4()),
                )
            };
            let target = state.directory.join("attachments").join(filename);
            let mut file = private_create(&target).map_err(display)?;
            saved.push(target);
            file.write_all(&bytes).map_err(display)?;
            file.sync_all().map_err(display)?;
        }
        if is_first_user_message {
            let title = text.split_whitespace().collect::<Vec<_>>().join(" ");
            thread.title = if title.is_empty() {
                "archivos adjuntos".into()
            } else {
                title.chars().take(54).collect()
            };
        }
        let message = Message {
            id: Uuid::new_v4().to_string(),
            thread_id,
            role,
            text,
            images: saved.clone(),
            provider,
            model,
        };
        workspace.messages.push(message.clone());
        Ok(message)
    });
    if result.is_err() {
        for path in saved {
            let _ = fs::remove_file(path);
        }
    }
    result
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryChange {
    thread: Thread,
    messages: Vec<Message>,
}

impl Storage {
    fn revise_message(
        &self,
        thread_id: &str,
        message_id: &str,
        new_text: Option<String>,
    ) -> CommandResult<HistoryChange> {
        self.update(|workspace| {
            let thread = workspace
                .threads
                .iter_mut()
                .find(|thread| thread.id == thread_id)
                .ok_or("el hilo no existe.")?;
            let index = workspace
                .messages
                .iter()
                .position(|item| item.id == message_id && item.thread_id == thread_id)
                .ok_or("el mensaje no existe en esta conversación.")?;
            let attachment = !workspace.messages[index].images.is_empty();
            if let Some(text) = new_text {
                if text.len() > 500_000 || (text.trim().is_empty() && !attachment) {
                    return Err("escribe un mensaje válido de hasta 500.000 bytes.".into());
                }
                workspace.messages[index].text = text;
            } else {
                workspace.messages.remove(index);
            }
            let messages: Vec<_> = workspace
                .messages
                .iter()
                .filter(|item| item.thread_id == thread_id)
                .cloned()
                .collect();
            thread.title =
                conversation_title(messages.iter().find(|message| message.role == Role::User));
            thread.provider_thread_id = None;
            Ok(HistoryChange {
                thread: thread.clone(),
                messages,
            })
        })
    }
}

fn conversation_title(message: Option<&Message>) -> String {
    let Some(message) = message else {
        return "Nueva conversación".into();
    };
    let title = message
        .text
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    if title.is_empty() {
        "archivos adjuntos".into()
    } else {
        title.chars().take(54).collect()
    }
}

#[tauri::command]
pub fn message_edit(
    state: State<'_, Storage>,
    thread_id: String,
    message_id: String,
    text: String,
) -> CommandResult<HistoryChange> {
    state.revise_message(&thread_id, &message_id, Some(text))
}

#[tauri::command]
pub fn message_delete(
    state: State<'_, Storage>,
    thread_id: String,
    message_id: String,
) -> CommandResult<HistoryChange> {
    state.revise_message(&thread_id, &message_id, None)
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FolderDestination {
    Downloads,
    Documents,
    Desktop,
    Project,
}

fn create_folder(root: &Path, name: &str) -> CommandResult<(PathBuf, bool)> {
    if name.trim() != name
        || name.is_empty()
        || name.len() > 200
        || name.starts_with('.')
        || name.ends_with('.')
        || name
            .chars()
            .any(|ch| ch.is_control() || "/\\:*?\"<>|".contains(ch))
    {
        return Err(
            "escribe un nombre de carpeta válido, sin rutas ni caracteres especiales.".into(),
        );
    }
    let path = root.canonicalize().map_err(display)?.join(name);
    match fs::create_dir(&path) {
        Ok(()) => Ok((path, true)),
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
            if fs::symlink_metadata(&path).map_err(display)?.is_dir() {
                Ok((path, false))
            } else {
                Err("ya existe un archivo o enlace con ese nombre.".into())
            }
        }
        Err(error) => Err(format!("no se pudo crear la carpeta. {error}")),
    }
}

#[tauri::command]
pub fn folder_from_chat(
    app: AppHandle,
    state: State<'_, Storage>,
    thread_id: String,
    destination: FolderDestination,
    name: String,
    text: String,
) -> CommandResult<HistoryChange> {
    if text.len() > 500_000 {
        return Err("el mensaje supera el límite de texto.".into());
    }
    let project_id = state
        .workspace
        .lock()
        .map_err(display)?
        .threads
        .iter()
        .find(|thread| thread.id == thread_id)
        .ok_or("el hilo no existe.")?
        .project_id
        .clone();
    let root = match destination {
        FolderDestination::Downloads => app.path().download_dir().map_err(display)?,
        FolderDestination::Documents => app.path().document_dir().map_err(display)?,
        FolderDestination::Desktop => app.path().desktop_dir().map_err(display)?,
        FolderDestination::Project => state.project_policy(&project_id)?.0,
    };
    let mut created_path = None;
    let result = state.update(|workspace| {
        let thread = workspace
            .threads
            .iter_mut()
            .find(|thread| thread.id == thread_id)
            .ok_or("el hilo no existe.")?;
        let (path, created) = create_folder(&root, &name)?;
        if created {
            created_path = Some(path.clone());
        }
        let request = Message {
            id: Uuid::new_v4().to_string(),
            thread_id: thread_id.clone(),
            role: Role::User,
            text,
            provider: Some("nexo".into()),
            model: None,
            images: vec![],
        };
        if !workspace
            .messages
            .iter()
            .any(|message| message.thread_id == thread_id && message.role == Role::User)
        {
            thread.title = conversation_title(Some(&request));
        }
        workspace.messages.push(request);
        workspace.messages.push(Message {
            id: Uuid::new_v4().to_string(),
            thread_id: thread_id.clone(),
            role: Role::Assistant,
            text: format!(
                "{}
{}",
                if created {
                    "carpeta creada."
                } else {
                    "la carpeta ya existía."
                },
                path.display()
            ),
            provider: Some("nexo".into()),
            model: None,
            images: vec![],
        });
        Ok(HistoryChange {
            thread: thread.clone(),
            messages: workspace
                .messages
                .iter()
                .filter(|message| message.thread_id == thread_id)
                .cloned()
                .collect(),
        })
    });
    if result.is_err() {
        if let Some(path) = created_path {
            let _ = fs::remove_dir(path);
        }
    }
    result
}

#[tauri::command]
pub fn image_preview(state: State<'_, Storage>, path: PathBuf) -> CommandResult<String> {
    if !state
        .workspace
        .lock()
        .map_err(display)?
        .messages
        .iter()
        .any(|message| message.images.contains(&path))
    {
        return Err("el archivo no es un adjunto guardado.".into());
    }
    let (bytes, _, mime) = load_image(&path)?;
    Ok(format!("data:{mime};base64,{}", STANDARD.encode(bytes)))
}

fn load_image(path: &Path) -> CommandResult<(Vec<u8>, &'static str, &'static str)> {
    use std::io::Read;
    const MAX_BYTES: u64 = 10 * 1024 * 1024;
    if !path.is_file() {
        return Err("selecciona un archivo de imagen.".into());
    }
    let mut bytes = Vec::new();
    File::open(path)
        .map_err(display)?
        .take(MAX_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(display)?;
    if bytes.len() as u64 > MAX_BYTES {
        return Err("cada imagen puede ocupar hasta 10 MB.".into());
    }
    let (extension, mime) = match bytes.as_slice() {
        [137, 80, 78, 71, 13, 10, 26, 10, ..] => ("png", "image/png"),
        [255, 216, 255, ..] => ("jpg", "image/jpeg"),
        [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'E', b'B', b'P', ..] => ("webp", "image/webp"),
        _ => return Err("elige una imagen PNG, JPEG o WebP.".into()),
    };
    Ok((bytes, extension, mime))
}

fn display(error: impl std::fmt::Display) -> String {
    error.to_string()
}

fn private_create(path: &Path) -> std::io::Result<File> {
    let mut options = OpenOptions::new();
    options.create_new(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options.open(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn folder_creation_is_scoped_and_idempotent() {
        let root = std::env::temp_dir().join(format!("nexo-folder-{}", Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        assert!(create_folder(&root, "hola soy gemini").unwrap().1);
        assert!(!create_folder(&root, "hola soy gemini").unwrap().1);
        assert!(create_folder(&root, "../escape").is_err());
        assert!(create_folder(&root, ".").is_err());
        fs::write(root.join("archivo"), "contenido").unwrap();
        assert!(create_folder(&root, "archivo").is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(root.join("hola soy gemini"), root.join("enlace")).unwrap();
            assert!(create_folder(&root, "enlace").is_err());
        }
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn history_edit_and_delete_persist_and_detach_codex_session() {
        let root = std::env::temp_dir().join(format!("nexo-history-{}", Uuid::new_v4()));
        let storage = Storage::open(root.clone()).unwrap();
        storage
            .update(|workspace| {
                workspace.threads.push(Thread {
                    id: "conversation".into(),
                    project_id: "project".into(),
                    title: "original".into(),
                    provider_thread_id: Some("session".into()),
                });
                for (id, role) in [("a", Role::User), ("b", Role::Assistant)] {
                    workspace.messages.push(Message {
                        id: id.into(),
                        thread_id: "conversation".into(),
                        role,
                        text: "original".into(),
                        provider: Some("codex".into()),
                        model: Some("modelo".into()),
                        images: vec![],
                    });
                }
                Ok(())
            })
            .unwrap();
        assert!(storage.revise_message("otro", "a", None).is_err());
        let edited = storage
            .revise_message("conversation", "a", Some("editado".into()))
            .unwrap();
        assert_eq!(edited.thread.title, "editado");
        assert!(edited.thread.provider_thread_id.is_none());
        assert_eq!(edited.messages[0].text, "editado");
        let revised = storage
            .revise_message("conversation", "b", Some("respuesta editada".into()))
            .unwrap();
        assert_eq!(revised.messages[1].model.as_deref(), Some("modelo"));
        storage.revise_message("conversation", "a", None).unwrap();
        let reloaded = Storage::open(root.clone()).unwrap();
        let workspace = reloaded.workspace.lock().unwrap();
        assert_eq!(workspace.messages.len(), 1);
        assert_eq!(workspace.messages[0].text, "respuesta editada");
        assert_eq!(workspace.threads[0].title, "Nueva conversación");
        fs::remove_dir_all(root).unwrap();
    }
}
