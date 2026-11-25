use std::{process::Command, sync::OnceLock};

#[tauri::command]
pub async fn browser_task(task: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || run(&task))
        .await
        .map_err(|error| error.to_string())?
}

fn run(task: &str) -> Result<String, String> {
    static SESSION: OnceLock<String> = OnceLock::new();
    let session = SESSION.get_or_init(|| format!("nexo-{}", uuid::Uuid::new_v4()));
    let binary = crate::providers::find_binary("agent-browser")
        .ok_or("No se encontró agent-browser en el Mac.")?;
    let call = |args: &[&str]| -> Result<String, String> {
        let mut command = Command::new(&binary);
        command.args([
            "--session",
            session,
            "--max-output",
            "12000",
            "--idle-timeout",
            "10m",
        ]);
        let chrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
        if std::path::Path::new(chrome).is_file() {
            command.args(["--executable-path", chrome]);
        }
        let output = command
            .args(args)
            .env("AGENT_BROWSER_DEFAULT_TIMEOUT", "12000")
            .output()
            .map_err(|error| error.to_string())?;
        if output.status.success() {
            Ok(String::from_utf8_lossy(&output.stdout).trim().to_owned())
        } else {
            let error = if output.stderr.is_empty() {
                &output.stdout
            } else {
                &output.stderr
            };
            let error: String = String::from_utf8_lossy(error).chars().take(1200).collect();
            Err(if error.trim().is_empty() {
                format!("El navegador terminó con {}.", output.status)
            } else {
                error
            })
        }
    };
    let task = task.trim();
    match task {
        "leer" => call(&["read"]),
        "inspeccionar" => call(&["snapshot", "-i"]),
        "consola" => call(&["console"]),
        "errores" => call(&["errors"]),
        "recargar" => {
            call(&["reload"])?;
            call(&["snapshot", "-i"])
        }
        "cerrar" => {
            call(&["close"])?;
            Ok("Sesión de navegador cerrada.".into())
        }
        _ if task.starts_with("clic ") => {
            let element = task[5..].trim();
            if !element.strip_prefix("@e").is_some_and(|number| {
                !number.is_empty() && number.bytes().all(|byte| byte.is_ascii_digit())
            }) {
                return Err("Usa una referencia de Inspeccionar, por ejemplo @e1.".into());
            }
            call(&["click", element])?;
            call(&["snapshot", "-i"])
        }
        _ => {
            let url =
                tauri::Url::parse(task).map_err(|_| "Indica una URL http:// o https:// válida.")?;
            if !matches!(url.scheme(), "http" | "https")
                || url.host().is_none()
                || !url.username().is_empty()
                || url.password().is_some()
            {
                return Err("La URL debe usar HTTP o HTTPS y carecer de credenciales.".into());
            }
            let page = call(&["open", url.as_str()])?;
            let snapshot = call(&["snapshot", "-i"])?;
            Ok(format!("{page}\n\n{snapshot}"))
        }
    }
}
