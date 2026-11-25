//! Real shell sessions backed by a Unix PTY.

use std::{
    collections::HashMap,
    io::{Read, Write},
    path::Path,
    sync::{Arc, Mutex},
    thread,
};
use tauri::{AppHandle, Emitter, State};

#[cfg(unix)]
use std::{
    ffi::CString,
    os::fd::{AsRawFd, FromRawFd, RawFd},
};

#[cfg(unix)]
struct Master {
    file: std::fs::File,
}

#[cfg(unix)]
impl Master {
    fn resize(&self, cols: u16, rows: u16) -> Result<(), String> {
        let size = libc::winsize {
            ws_row: rows.max(1),
            ws_col: cols.max(1),
            ws_xpixel: 0,
            ws_ypixel: 0,
        };
        let result = unsafe { libc::ioctl(self.file.as_raw_fd(), libc::TIOCSWINSZ, &size) };
        if result == 0 {
            Ok(())
        } else {
            Err(std::io::Error::last_os_error().to_string())
        }
    }
}

#[cfg(unix)]
struct Child {
    pid: libc::pid_t,
}

#[cfg(unix)]
impl Child {
    fn kill(&mut self) {
        unsafe {
            libc::kill(-self.pid, libc::SIGKILL);
            libc::kill(self.pid, libc::SIGKILL);
        }
    }
}

struct Session {
    token: Arc<()>,
    #[cfg(unix)]
    master: Arc<Mutex<Master>>,
    #[cfg(unix)]
    writer: Arc<Mutex<std::fs::File>>,
    #[cfg(unix)]
    child: Arc<Mutex<Child>>,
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
        #[cfg(unix)]
        if let Ok(mut sessions) = self.sessions.lock() {
            for (_, session) in sessions.drain() {
                if let Ok(mut child) = session.child.lock() {
                    child.kill();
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

#[cfg(unix)]
fn open_shell(
    path: &Path,
    cols: u16,
    rows: u16,
    login: Option<&str>,
    remote: Option<&str>,
    command: Option<&str>,
) -> Result<(Master, std::fs::File, Child, Box<dyn Read + Send>), String> {
    let cwd = CString::new(path.as_os_str().as_encoded_bytes())
        .map_err(|_| "terminal path contains NUL".to_string())?;
    let remote_args;
    let command_args;
    if command.is_some() && (remote.is_some() || login.is_some()) {
        return Err("El comando necesita una pestaña local propia.".into());
    }
    let (program, arguments): (_, &[&str]) = if let Some(alias) = remote {
        if login.is_some() || !valid_ssh_alias(alias) {
            return Err("alias SSH inválido.".into());
        }
        remote_args = [
            "-tt",
            "-o",
            "ForwardAgent=no",
            "-o",
            "ClearAllForwardings=yes",
            "--",
            alias,
        ];
        ("/usr/bin/ssh".into(), &remote_args)
    } else if let Some(command) = command {
        command_args = ["-lc", command];
        (
            std::env::var_os("SHELL")
                .unwrap_or_else(|| "/bin/sh".into())
                .into(),
            &command_args,
        )
    } else {
        match login {
            Some("claude") => (
                crate::providers::find_binary("claude").ok_or("Claude Code no está instalado.")?,
                &["auth", "login", "--claudeai"],
            ),
            Some("antigravity") => (crate::antigravity::acp_binary()?, &["acp", "--login"]),
            Some(_) => return Err("proveedor de inicio de sesión desconocido.".into()),
            None => (
                std::env::var_os("SHELL")
                    .unwrap_or_else(|| "/bin/sh".into())
                    .into(),
                &["-l"],
            ),
        }
    };
    let program = CString::new(program.as_os_str().as_encoded_bytes())
        .map_err(|_| "la ruta del programa no es válida.")?;
    let arguments = arguments
        .iter()
        .map(|argument| CString::new(*argument))
        .collect::<Result<Vec<_>, _>>()
        .map_err(|_| "los argumentos no son válidos.")?;
    // Prepare every argument and variable before forking the multithreaded app.
    let mut environment: Vec<CString> = std::env::vars_os()
        .filter(|(key, _)| key != "TERM" && key != "COLORTERM")
        .filter_map(|(mut key, value)| {
            key.push("=");
            key.push(value);
            CString::new(key.as_encoded_bytes()).ok()
        })
        .collect();
    environment.push(c"TERM=xterm-256color".to_owned());
    environment.push(c"COLORTERM=truecolor".to_owned());
    let envp: Vec<_> = environment
        .iter()
        .map(|value| value.as_ptr())
        .chain(std::iter::once(std::ptr::null()))
        .collect();
    let argv: Vec<_> = std::iter::once(program.as_ptr())
        .chain(arguments.iter().map(|argument| argument.as_ptr()))
        .chain(std::iter::once(std::ptr::null()))
        .collect();
    let mut master_fd: libc::c_int = -1;
    let mut size = libc::winsize {
        ws_row: rows.max(1),
        ws_col: cols.max(1),
        ws_xpixel: 0,
        ws_ypixel: 0,
    };
    let pid = unsafe {
        libc::forkpty(
            &mut master_fd,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            &mut size,
        )
    };
    if pid < 0 {
        return Err(std::io::Error::last_os_error().to_string());
    }
    if pid == 0 {
        unsafe {
            if libc::chdir(cwd.as_ptr()) != 0 {
                libc::_exit(126);
            }
            libc::execve(program.as_ptr(), argv.as_ptr(), envp.as_ptr());
            libc::_exit(127);
        }
    }
    unsafe {
        libc::fcntl(master_fd, libc::F_SETFD, libc::FD_CLOEXEC);
    }
    let file = unsafe { std::fs::File::from_raw_fd(master_fd as RawFd) };
    let mut child = Child { pid };
    let descriptors = (|| Ok::<_, std::io::Error>((file.try_clone()?, file.try_clone()?)))();
    match descriptors {
        Ok((reader, writer)) => Ok((Master { file }, writer, child, Box::new(reader))),
        Err(error) => {
            child.kill();
            unsafe {
                libc::waitpid(pid, std::ptr::null_mut(), 0);
            }
            Err(error.to_string())
        }
    }
}

#[cfg(unix)]
fn valid_ssh_alias(alias: &str) -> bool {
    !alias.is_empty()
        && alias.len() <= 100
        && alias.as_bytes()[0].is_ascii_alphanumeric()
        && alias
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-'))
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
    #[cfg(not(unix))]
    {
        let _ = (app, state, cwd, cols, rows, remote, command);
        return Err("embedded terminal is unavailable on this platform".into());
    }
    #[cfg(unix)]
    let (master, writer, child, reader) = open_shell(
        &cwd,
        cols,
        rows,
        login.as_deref(),
        remote.as_deref(),
        command.as_deref(),
    )?;
    #[cfg(unix)]
    let pid = child.pid;
    #[cfg(unix)]
    let token = Arc::new(());
    #[cfg(unix)]
    let session = Session {
        token: token.clone(),
        master: Arc::new(Mutex::new(master)),
        writer: Arc::new(Mutex::new(writer)),
        child: Arc::new(Mutex::new(child)),
    };
    #[cfg(unix)]
    {
        let mut sessions = state
            .sessions
            .lock()
            .map_err(|_| "terminal state poisoned")?;
        if sessions.contains_key(&tab_id) {
            session
                .child
                .lock()
                .map_err(|_| "terminal child poisoned")?
                .kill();
            unsafe {
                libc::waitpid(pid, std::ptr::null_mut(), 0);
            }
            return Err("ya existe esa pestaña.".into());
        }
        sessions.insert(tab_id.clone(), session);
    }
    #[cfg(unix)]
    {
        let exit_app = app.clone();
        let exit_state = state.inner().sessions.clone();
        let exit_id = tab_id.clone();
        thread::spawn(move || {
            let mut reader = reader;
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
            if let Ok(mut map) = exit_state.lock() {
                if map
                    .get(&exit_id)
                    .map(|s| Arc::ptr_eq(&s.token, &token))
                    .unwrap_or(false)
                {
                    map.remove(&exit_id);
                }
            }
            unsafe {
                while libc::waitpid(pid, std::ptr::null_mut(), 0) < 0 {
                    if std::io::Error::last_os_error().kind() != std::io::ErrorKind::Interrupted {
                        break;
                    }
                }
            }
            let _ = app.emit("terminal-exit", TerminalExit { tab_id: exit_id });
        });
    }
    Ok(())
}

#[tauri::command(rename_all = "camelCase")]
pub async fn terminal_write(
    state: State<'_, TerminalState>,
    tab_id: String,
    data: String,
) -> Result<(), String> {
    #[cfg(not(unix))]
    {
        let _ = (state, tab_id, data);
        return Err("embedded terminal is unavailable on this platform".into());
    }
    #[cfg(unix)]
    {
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
}

#[tauri::command(rename_all = "camelCase")]
pub fn terminal_resize(
    state: State<'_, TerminalState>,
    tab_id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    #[cfg(not(unix))]
    {
        let _ = (state, tab_id, cols, rows);
        return Err("embedded terminal is unavailable on this platform".into());
    }
    #[cfg(unix)]
    {
        let sessions = state
            .sessions
            .lock()
            .map_err(|_| "terminal state poisoned")?;
        let session = sessions
            .get(&tab_id)
            .ok_or_else(|| "terminal session not found".to_string())?;
        let result = session
            .master
            .lock()
            .map_err(|_| "terminal master poisoned")?
            .resize(cols, rows);
        result
    }
}

#[tauri::command(rename_all = "camelCase")]
pub fn terminal_close(state: State<'_, TerminalState>, tab_id: String) -> Result<(), String> {
    #[cfg(not(unix))]
    {
        let _ = (state, tab_id);
        return Err("embedded terminal is unavailable on this platform".into());
    }
    #[cfg(unix)]
    {
        if let Some(session) = state
            .sessions
            .lock()
            .map_err(|_| "terminal state poisoned")?
            .remove(&tab_id)
        {
            if let Ok(master) = session.master.lock() {
                let foreground = unsafe { libc::tcgetpgrp(master.file.as_raw_fd()) };
                if foreground > 0 {
                    unsafe {
                        libc::kill(-foreground, libc::SIGHUP);
                    }
                }
            }
            session
                .child
                .lock()
                .map_err(|_| "terminal child poisoned")?
                .kill();
        }
        Ok(())
    }
}

#[cfg(all(test, unix))]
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
