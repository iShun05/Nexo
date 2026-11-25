#[cfg(target_os = "windows")]
use std::process::Command;
use tauri::AppHandle;

#[tauri::command]
pub async fn pick_directory(app: AppHandle) -> Result<Option<String>, String> {
    picker(app, true).await.map(|mut paths| paths.pop())
}

#[tauri::command]
pub async fn pick_images(app: AppHandle) -> Result<Vec<String>, String> {
    picker(app, false).await
}

#[cfg(not(target_os = "macos"))]
async fn picker(_: AppHandle, directory: bool) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || select(directory))
        .await
        .map_err(|error| error.to_string())?
}

#[cfg(target_os = "macos")]
async fn picker(app: AppHandle, directory: bool) -> Result<Vec<String>, String> {
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSModalResponseOK, NSOpenPanel};
    use objc2_foundation::NSString;

    let (sender, mut result) = tauri::async_runtime::channel(1);
    app.run_on_main_thread(move || {
        let Some(main) = MainThreadMarker::new() else {
            return;
        };
        let panel = NSOpenPanel::openPanel(main);
        panel.setCanChooseFiles(!directory);
        panel.setCanChooseDirectories(directory);
        panel.setAllowsMultipleSelection(!directory);
        let prompt = if directory {
            "abrir proyecto"
        } else {
            "adjuntar archivos"
        };
        panel.setPrompt(Some(&NSString::from_str(prompt)));
        let urls = if panel.runModal() == NSModalResponseOK {
            panel
                .URLs()
                .iter()
                .filter_map(|url| url.path().map(|path| path.to_string()))
                .collect()
        } else {
            Vec::new()
        };
        let _ = sender.try_send(urls);
    })
    .map_err(|error| error.to_string())?;
    result
        .recv()
        .await
        .ok_or_else(|| "no se pudo abrir el selector.".into())
}

#[cfg(target_os = "windows")]
fn select(directory: bool) -> Result<Vec<String>, String> {
    use std::os::windows::process::CommandExt;
    let setup = if directory {
        "$d=New-Object Windows.Forms.FolderBrowserDialog; $d.Description='Selecciona la carpeta del proyecto';"
    } else {
        "$d=New-Object Windows.Forms.OpenFileDialog; $d.Multiselect=$true; $d.Filter='Archivos|*.png;*.jpg;*.jpeg;*.webp;*.pdf;*.docx;*.sql;*.txt;*.md;*.csv;*.tsv;*.json;*.xml;*.yaml;*.yml;*.log;*.html;*.css;*.js;*.ts;*.py;*.rs';"
    };
    let selected = if directory {
        "@($d.SelectedPath)"
    } else {
        "@($d.FileNames)"
    };
    let script = format!(
        "Add-Type -AssemblyName System.Windows.Forms; [Console]::OutputEncoding=[Text.Encoding]::UTF8; {setup} if($d.ShowDialog() -eq 'OK') {{ ConvertTo-Json -InputObject {selected} -Compress }} else {{ '[]' }}"
    );
    let output = Command::new("powershell.exe")
        .creation_flags(0x08000000)
        .args(["-NoProfile", "-STA", "-Command", &script])
        .output()
        .map_err(|error| error.to_string())?;
    if !output.status.success() {
        return Err("no se pudo abrir el selector de Windows.".into());
    }
    serde_json::from_slice(&output.stdout).map_err(|error| error.to_string())
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn select(_: bool) -> Result<Vec<String>, String> {
    Err("selector disponible en macOS y Windows.".into())
}

#[tauri::command]
pub async fn start_dictation(app: AppHandle) -> Result<bool, String> {
    #[cfg(target_os = "macos")]
    {
        use objc2::{sel, MainThreadMarker};
        use objc2_app_kit::NSApplication;
        let (sender, mut result) = tauri::async_runtime::channel(1);
        app.run_on_main_thread(move || {
            let started = MainThreadMarker::new().is_some_and(|main| {
                let application = NSApplication::sharedApplication(main);
                unsafe { application.sendAction_to_from(sel!(startDictation:), None, None) }
            });
            let _ = sender.try_send(started);
        })
        .map_err(|error| error.to_string())?;
        Ok(result.recv().await.unwrap_or(false))
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
        Ok(false)
    }
}
