#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod antigravity;
mod artifacts;
mod browser;
mod changes;
mod claude;
mod codex;
mod desktop;
mod dictation;
mod documents;
mod local;
mod picker;
mod project_mcp;
mod providers;
mod storage;
mod terminal;

use tauri::Manager;

#[tauri::command]
fn set_appearance(window: tauri::WebviewWindow, dark: Option<bool>) -> Result<(), String> {
    let theme = dark.map(|dark| {
        if dark {
            tauri::Theme::Dark
        } else {
            tauri::Theme::Light
        }
    });
    window.set_theme(theme).map_err(|error| error.to_string())
}

#[tauri::command]
fn copy_message_text(text: String) -> Result<(), String> {
    if text.len() > 500_000 {
        return Err("el texto supera el límite del portapapeles.".into());
    }
    #[cfg(target_os = "macos")]
    {
        use std::{
            io::Write,
            process::{Command, Stdio},
        };
        let mut process = Command::new("/usr/bin/pbcopy")
            .env("LC_CTYPE", "en_US.UTF-8")
            .stdin(Stdio::piped())
            .spawn()
            .map_err(|error| error.to_string())?;
        let result = process
            .stdin
            .take()
            .expect("stdin configurada")
            .write_all(text.as_bytes());
        let status = process.wait().map_err(|error| error.to_string())?;
        result.map_err(|error| error.to_string())?;
        if status.success() {
            return Ok(());
        }
        return Err("no se pudo escribir en el portapapeles.".into());
    }
    #[cfg(windows)]
    {
        return clipboard_win::set_clipboard_string(&text).map_err(|error| error.to_string());
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    Err("no se pudo escribir en el portapapeles.".into())
}

#[tauri::command]
async fn read_clipboard_text() -> Result<String, String> {
    #[cfg(target_os = "macos")]
    return tauri::async_runtime::spawn_blocking(|| {
        let output = std::process::Command::new("/usr/bin/pbpaste")
            .args(["-Prefer", "txt"])
            .env("LC_CTYPE", "en_US.UTF-8")
            .output()
            .map_err(|error| error.to_string())?;
        if !output.status.success() || output.stdout.len() > 500_000 {
            return Err("No se pudo leer el texto del portapapeles o supera el límite.".into());
        }
        String::from_utf8(output.stdout)
            .map_err(|_| "El portapapeles no contiene texto UTF-8.".into())
    })
    .await
    .map_err(|error| error.to_string())?;
    #[cfg(windows)]
    return tauri::async_runtime::spawn_blocking(|| {
        let text = clipboard_win::get_clipboard_string().map_err(|error| error.to_string())?;
        if text.len() > 500_000 {
            return Err("El portapapeles supera el límite admitido.".into());
        }
        Ok(text)
    })
    .await
    .map_err(|error| error.to_string())?;
    #[cfg(not(any(target_os = "macos", windows)))]
    Err("Este atajo de portapapeles requiere macOS.".into())
}

fn main() {
    tauri::Builder::default()
        .manage(providers::Providers::default())
        .manage(codex::CodexState::default())
        .manage(terminal::TerminalState::default())
        .setup(|app| {
            let data_dir = app.path().app_data_dir()?;
            app.manage(storage::Storage::open(data_dir)?);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            set_appearance,
            changes::project_changes,
            artifacts::project_artifacts,
            artifacts::project_search_content,
            artifacts::project_save_quiz,
            artifacts::project_artifact_versions,
            artifacts::project_artifact_preview,
            artifacts::project_artifact_edit,
            artifacts::project_pdf_edit,
            artifacts::project_document_preview,
            artifacts::project_docx_edit,
            artifacts::project_docx_runs,
            artifacts::project_artifact_open,
            artifacts::project_artifact_reveal,
            artifacts::project_artifact_location,
            artifacts::project_reveal_root,
            changes::project_set_auto,
            changes::project_apply,
            changes::project_undo,
            changes::project_change_diff,
            desktop::desktop_status,
            desktop::desktop_action,
            desktop::desktop_preview,
            storage::workspace_load,
            picker::pick_directory,
            picker::pick_images,
            dictation::start_dictation,
            dictation::stop_dictation,
            browser::browser_task,
            artifacts::create_obsidian_note,
            storage::image_preview,
            storage::project_create,
            storage::project_set_icon,
            storage::project_new,
            storage::thread_create,
            storage::message_add,
            storage::message_edit,
            storage::message_delete,
            storage::folder_from_chat,
            copy_message_text,
            read_clipboard_text,
            storage::thread_set_provider,
            providers::provider_status,
            project_mcp::project_mcp_list,
            project_mcp::project_mcp_set,
            project_mcp::project_mcp_add_http,
            providers::provider_list,
            providers::provider_save,
            providers::provider_remove,
            providers::provider_send,
            providers::provider_permission,
            providers::provider_cancel,
            providers::provider_pause,
            providers::provider_resume,
            codex::codex_status,
            codex::codex_skills,
            codex::codex_login,
            codex::codex_send,
            codex::codex_cancel,
            terminal::terminal_open,
            terminal::terminal_write,
            terminal::terminal_resize,
            terminal::terminal_close,
        ])
        .build(tauri::generate_context!())
        .expect("no se pudo iniciar Nexo")
        .run(|app, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                app.state::<terminal::TerminalState>().shutdown();
                app.state::<providers::Providers>().shutdown();
                claude::shutdown();
            }
        });
}
