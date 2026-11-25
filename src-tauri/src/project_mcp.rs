use crate::storage::Storage;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    env, fs,
    path::{Path, PathBuf},
};
use tauri::State;

type Registry = BTreeMap<String, String>;

#[derive(Serialize)]
pub struct Choice {
    name: String,
    enabled: bool,
    available: bool,
}

fn servers(path: &Path) -> Option<toml::Table> {
    let input = fs::read_to_string(path).ok()?;
    let mut parsed = input.parse::<toml::Table>().ok()?;
    match parsed.remove("mcp_servers")? {
        toml::Value::Table(table) => Some(table),
        _ => None,
    }
}

fn local_config() -> Option<PathBuf> {
    env::var_os("CODEX_HOME")
        .map(PathBuf::from)
        .or_else(|| env::var_os("HOME").map(|home| PathBuf::from(home).join(".codex")))
        .map(|dir| dir.join("config.toml"))
}

fn project_configs(root: &Path) -> impl Iterator<Item = PathBuf> + '_ {
    let own = local_config();
    root.ancestors()
        .map(|dir| dir.join(".codex/config.toml"))
        .filter(move |path| Some(path) != own.as_ref())
}

fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 80
        && name
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}

fn installed(path: Option<&Path>) -> Registry {
    path.and_then(servers)
        .into_iter()
        .flatten()
        .filter(|(name, config)| valid_name(name) && config.is_table())
        .map(|(name, config)| {
            let hash = Sha256::digest(config.to_string().as_bytes());
            let revision: String = hash.iter().map(|byte| format!("{byte:02x}")).collect();
            (name, revision)
        })
        .collect()
}

fn conflicting(root: &Path) -> BTreeSet<String> {
    project_configs(root)
        .filter_map(|path| servers(&path))
        .flat_map(|table| table.into_iter().map(|(key, _)| key))
        .collect()
}

pub fn allows_desktop(root: &Path, approved: &Registry) -> bool {
    let name = "open-computer-use";
    !conflicting(root).contains(name)
        && installed(local_config().as_deref())
            .get(name)
            .is_some_and(|revision| approved.get(name) == Some(revision))
}

pub fn overrides(root: Option<&Path>, approved: &Registry) -> Vec<String> {
    let installed = installed(local_config().as_deref());
    let conflicts = root.map(conflicting).unwrap_or_default();
    let names: BTreeSet<_> = installed
        .keys()
        .chain(conflicts.iter())
        .filter(|name| valid_name(name))
        .collect();
    names
        .into_iter()
        .flat_map(|name| {
            let enabled = root.is_some()
                && !conflicts.contains(name)
                && installed
                    .get(name)
                    .is_some_and(|revision| approved.get(name) == Some(revision));
            [
                "-c".to_owned(),
                format!("mcp_servers.{name}.enabled={enabled}"),
            ]
        })
        .collect()
}

#[tauri::command]
pub fn project_mcp_list(
    storage: State<'_, Storage>,
    project_id: String,
) -> Result<Vec<Choice>, String> {
    let (root, _) = storage.project_policy(&project_id)?;
    let project = storage.project(&project_id)?;
    let conflicts = conflicting(&root);
    Ok(installed(local_config().as_deref())
        .into_iter()
        .map(|(name, revision)| {
            let available = !conflicts.contains(&name);
            let enabled = available && project.mcp_approvals.get(&name) == Some(&revision);
            Choice {
                name,
                enabled,
                available,
            }
        })
        .collect())
}

#[tauri::command]
pub fn project_mcp_set(
    storage: State<'_, Storage>,
    project_id: String,
    name: String,
    enabled: bool,
) -> Result<(), String> {
    let (root, _) = storage.project_policy(&project_id)?;
    if !valid_name(&name) {
        return Err("nombre de servidor MCP inválido.".into());
    }
    let revision = if enabled {
        if conflicting(&root).contains(&name) {
            return Err(
                "hay un servidor con el mismo nombre en la configuración del proyecto.".into(),
            );
        }
        Some(
            installed(local_config().as_deref())
                .remove(&name)
                .ok_or("el servidor ha cambiado o ya no está configurado en Codex.")?,
        )
    } else {
        None
    };
    storage.project_mcp(&project_id, name, revision)
}

#[tauri::command]
pub async fn project_mcp_add_http(app: tauri::AppHandle, project_id: String, name: String, url: String) -> Result<(), String> {
    use tauri::Manager;
    let (root, _) = app.state::<Storage>().project_policy(&project_id)?;
    if !valid_name(&name) || name.starts_with('-') {
        return Err("El nombre del servidor debe usar letras, números, guiones o guiones bajos.".into());
    }
    let url = tauri::Url::parse(&url).map_err(|_| "Escribe la URL HTTPS del servidor MCP.")?;
    if url.scheme() != "https" || url.host_str().is_none() || !url.username().is_empty()
        || url.password().is_some() || url.query().is_some() || url.fragment().is_some() {
        return Err("Usa una URL HTTPS sin credenciales, consulta ni fragmento.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        static INSTALL: std::sync::Mutex<()> = std::sync::Mutex::new(());
        let _lock = INSTALL.lock().map_err(|error| error.to_string())?;
        if conflicting(&root).contains(&name) || installed(local_config().as_deref()).contains_key(&name) {
            return Err("Ya hay un servidor con ese nombre. Elige otro nombre.".into());
        }
        let executable = crate::codex::find_codex().ok_or("Codex CLI no está disponible.")?;
        let output = std::process::Command::new(executable)
            .args(["mcp", "add", &name, "--url", url.as_str()])
            .current_dir(&root).stdin(std::process::Stdio::null())
            .output().map_err(|error| error.to_string())?;
        if !installed(local_config().as_deref()).contains_key(&name) {
            return Err("Codex no registró el servidor. Revisa la configuración de Codex CLI.".into());
        }
        if !output.status.success() {
            return Err("El servidor está en la configuración. Codex devolvió un error durante el registro o la autenticación.".into());
        }
        Ok(())
    }).await.map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn revisions_change_when_definition_changes() {
        let file = std::env::temp_dir().join(format!("nexo-mcp-{}.toml", uuid::Uuid::new_v4()));
        fs::write(
            &file,
            "[mcp_servers.docs]\nurl = 'https://a.test'\n[mcp_servers.'x.y']\nurl = 'no'",
        )
        .unwrap();
        let before = installed(Some(&file));
        fs::write(&file, "[mcp_servers.docs]\nurl = 'https://b.test'").unwrap();
        let after = installed(Some(&file));
        assert_eq!(before.len(), 1);
        assert_ne!(before["docs"], after["docs"]);
        fs::remove_file(file).unwrap();
    }
}
