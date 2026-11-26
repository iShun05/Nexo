//! Shell sessions backed by the platform's native pseudo-terminal.

use portable_pty::{native_pty_system, Child, ChildKiller, CommandBuilder, MasterPty, PtySize};
use std::{
    collections::HashMap,
    io::{Read, Write},
    path::Path,
    sync::{Arc, Mutex},
    thread,
};
use tauri::{AppHandle, Emitter, State};

type SharedMaster = Arc<Mutex<Box<dyn MasterPty + Send>>>;
type SharedWriter = Arc<Mutex<Box<dyn Write + Send>>>;
type SharedChild = Arc<Mutex<Box<dyn Child + Send + Sync>>>;

struct Session {
    token: Arc<()>,
    master: SharedMaster,
    writer: SharedWriter,
    child: SharedChild,
    killer: Arc<Mutex<Box<dyn ChildKiller + Send + Sync>>>,
}

pub struct TerminalState {
    sessions: Arc<Mutex<HashMap<String, Session>>>,
}

impl Default for TerminalState {
    fn default() -> Self {
        Self {
            sessions: Arc::new(Mutex::new(HashMap::new())),
        }
    }
}

impl TerminalState {
    pub fn shutdown(&self) {
        if let Ok(mut sessions) = self.sessions.lock() {
            for (_, session) in sessions.drain() {
                if let Ok(mut killer) = session.killer.lock() {
                    let _ = killer.kill();
                }
            }
        }
    }
}

#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct TerminalOutput {
    tab_id: String,
    bytes: Vec<u8>,
}

#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct TerminalExit {
    tab_id: String,
}

fn valid_ssh_alias(alias: &str) -> bool {
    !alias.is_empty()
        && alias.len() <= 100
        && alias.as_bytes()[0].is_ascii_alphanumeric()
        && alias
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-'))
}

fn shell_program() -> (String, Vec<String>) {
    #[cfg(windows)]
    {
        let shell = std::env::var("COMSPEC").unwrap_or_else(|_| "powershell.exe".into());
        if shell.to_ascii_lowercase().ends_with("cmd.exe") {
            return (shell, vec![]);
        }
        return (shell, vec!["-NoLogo".into()]);
    }
    #[cfg(not(windows))]
    {
        (
            std::env::var("SHELL").unwrap_or_else(|_| "/bin/sh".into()),
            vec!["-l".into()],
        )
    }
}

fn command_for(
    login: Option<&str>,
    remote: Option<&str>,
    command: Option<&str>,
) -> Result<CommandBuilder, String> {
    if command.is_some() && (remote.is_some() || login.is_some()) {
        return Err("El comando necesita una pestaña local propia.".into());
    }
    if let Some(alias) = remote {
        if login.is_some() || !valid_ssh_alias(alias) {
            return Err("alias SSH inválido.".into());
        }
        let mut builder = CommandBuilder::new("ssh");
        builder.args([
            "-tt",
            "-o",
            "ForwardAgent=no",
            "-o",
            "ClearAllForwardings=yes",
            "--",
            alias,
        ]);
        return Ok(builder);
    }
    if let Some(command) = command {
        let (shell, _) = shell_program();
        #[cfg(windows)]
        let is_cmd = shell.to_ascii_lowercase().ends_with("cmd.exe");
        let mut builder = CommandBuilder::new(shell);
        #[cfg(windows)]
        {
            if is_cmd {
                builder.args(["/C", command]);
            } else {
                builder.args(["-NoLogo", "-Command", command]);
            }
        }
        #[cfg(not(windows))]
        {
            builder.args(["-lc", command]);
        }
        return Ok(builder);
    }
    match login {
        Some("claude") => {
            let mut builder = CommandBuilder::new(
                crate::providers::find_binary("claude").ok_or("Claude Code no está instalado.")?,
            );
            builder.args(["auth", "login", "--claudeai"]);
            Ok(builder)
        }
        Some("antigravity") => {
            let mut builder = CommandBuilder::new(crate::antigravity::acp_binary()?);
            builder.args(["acp", "--login"]);
            Ok(builder)
        }
        Some(_) => Err("proveedor de inicio de sesión desconocido.".into()),
        None => {
            let (shell, args) = shell_program();
            let mut builder = CommandBuilder::new(shell);
            builder.args(args);
            Ok(builder)
        }
    }
}

fn open_shell(
    path: &Path,
    cols: u16,
    rows: u16,
    login: Option<&str>,
    remote: Option<&str>,
    command: Option<&str>,
) -> Result<
    (
        Box<dyn MasterPty + Send>,
        Box<dyn Write + Send>,
        Box<dyn Child + Send + Sync>,
        Box<dyn Read + Send>,
    ),
    String,
> {
    let system = native_pty_system();
    let pair = system
        .openpty(PtySize {
            rows: rows.max(1),
            cols: cols.max(1),
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|error| error.to_string())?;
    let mut builder = command_for(login, remote, command)?;
    builder.cwd(path);
    builder.env("TERM", "xterm-256color");
    builder.env("COLORTERM", "truecolor");
    let reader = pair
        .master
        .try_clone_reader()
        .map_err(|error| error.to_string())?;
    let writer = pair
        .master
        .take_writer()
        .map_err(|error| error.to_string())?;
    let child = pair
        .slave
        .spawn_command(builder)
        .map_err(|error| error.to_string())?;
    drop(pair.slave);
    Ok((pair.master, writer, child, reader))
}

#[tauri::command(rename_all = "camelCase")]
pub fn terminal_open(
    app: AppHandle,
    state: State<'_, TerminalState>,
    path: String,
    tab_id: String,
    cols: u16,
    rows: u16,
    login: Option<String>,
    remote: Option<String>,
    command: Option<String>,
) -> Result<(), String> {
    if tab_id.trim().is_empty() {
        return Err("tab id must not be empty".into());
    }
    let requested = if login.is_some() && path.is_empty() {
        std::env::temp_dir()
    } else {
        std::path::PathBuf::from(path)
    };
    let cwd = requested
        .canonicalize()
        .map_err(|e| format!("invalid terminal directory: {e}"))?;
    if !cwd.is_dir() {
        return Err("terminal path is not a directory".into());
    }

    let (master, writer, child, mut reader) = open_shell(
        &cwd,
        cols,
        rows,
        login.as_deref(),
        remote.as_deref(),
        command.as_deref(),
    )?;
    let token = Arc::new(());
    let killer = child.clone_killer();
    let child = Arc::new(Mutex::new(child));
    let session = Session {
        token: token.clone(),
        master: Arc::new(Mutex::new(master)),
        writer: Arc::new(Mutex::new(writer)),
        child: child.clone(),
        killer: Arc::new(Mutex::new(killer)),
    };
    {
        let mut sessions = state
            .sessions
            .lock()
            .map_err(|_| "terminal state poisoned")?;
        if sessions.contains_key(&tab_id) {
            drop(sessions);
            if let Ok(mut killer) = session.killer.lock() {
                let _ = killer.kill();
            }
            if let Ok(mut child) = session.child.lock() {
                let _ = child.wait();
            }
            return Err("ya existe esa pestaña.".into());
        }
        sessions.insert(tab_id.clone(), session);
    }
    let exit_app = app.clone();
    let exit_state = state.inner().sessions.clone();
    let exit_id = tab_id.clone();
    thread::spawn(move || {
        let mut bytes = [0u8; 8192];
        while let Ok(n) = reader.read(&mut bytes) {
            if n == 0 {
                break;
            }
            let _ = exit_app.emit(
                "terminal-output",
                TerminalOutput {
                    tab_id: exit_id.clone(),
                    bytes: bytes[..n].to_vec(),
                },
            );
        }
        if let Ok(mut child) = child.lock() {
            let _ = child.wait();
        }
        if let Ok(mut map) = exit_state.lock() {
            if map
                .get(&exit_id)
                .map(|session| Arc::ptr_eq(&session.token, &token))
                .unwrap_or(false)
            {
                map.remove(&exit_id);
            }
        }
        let _ = app.emit("terminal-exit", TerminalExit { tab_id: exit_id });
    });
    Ok(())
}

#[tauri::command(rename_all = "camelCase")]
pub async fn terminal_write(
    state: State<'_, TerminalState>,
    tab_id: String,
    data: String,
) -> Result<(), String> {
    let writer = {
        let sessions = state
            .sessions
            .lock()
            .map_err(|_| "terminal state poisoned")?;
        sessions
            .get(&tab_id)
            .ok_or("terminal session not found")?
            .writer
            .clone()
    };
    tauri::async_runtime::spawn_blocking(move || {
        writer
            .lock()
            .map_err(|_| "terminal writer poisoned")?
            .write_all(data.as_bytes())
            .map_err(|error| format!("terminal write failed: {error}"))
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command(rename_all = "camelCase")]
pub fn terminal_resize(
    state: State<'_, TerminalState>,
    tab_id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    let master = {
        let sessions = state
            .sessions
            .lock()
            .map_err(|_| "terminal state poisoned")?;
        sessions
            .get(&tab_id)
            .ok_or("terminal session not found")?
            .master
            .clone()
    };
    let result = master
        .lock()
        .map_err(|_| "terminal master poisoned")?
        .resize(PtySize {
            rows: rows.max(1),
            cols: cols.max(1),
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|error| error.to_string());
    result
}

#[tauri::command(rename_all = "camelCase")]
pub fn terminal_close(state: State<'_, TerminalState>, tab_id: String) -> Result<(), String> {
    if let Some(session) = state
        .sessions
        .lock()
        .map_err(|_| "terminal state poisoned")?
        .remove(&tab_id)
    {
        if let Ok(mut killer) = session.killer.lock() {
            let _ = killer.kill();
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::valid_ssh_alias;

    #[test]
    fn remote_targets_cannot_inject_ssh_options_or_shell_tokens() {
        assert!(valid_ssh_alias("mi-pc-windows"));
        assert!(valid_ssh_alias("windows.local"));
        for invalid in ["-o", "host;hola", "host -o x", "usuario@host", "a/b", ""] {
            assert!(!valid_ssh_alias(invalid));
        }
    }
}
