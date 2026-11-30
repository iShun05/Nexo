//! Explicit, local desktop actions. No permission prompt is triggered by diagnostics.
use serde::{Deserialize, Serialize};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopStatus {
    pub supported: bool,
    pub accessibility: bool,
    pub input_control: bool,
    pub screen_recording: bool,
}

#[derive(Serialize)]
pub struct DesktopPreview {
    data: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum DesktopAction {
    Activate { application: String },
    Click { x: f64, y: f64 },
    TypeText { text: String },
    OpenSettings { pane: String },
    RequestInput,
}

#[cfg(target_os = "macos")]
mod mac {
    use super::*;
    use std::ffi::c_void;
    use std::process::Command;

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct Point {
        x: f64,
        y: f64,
    }
    #[repr(C)]
    struct Size {
        width: f64,
        height: f64,
    }
    #[repr(C)]
    struct Rect {
        origin: Point,
        size: Size,
    }
    type Event = *mut c_void;
    #[link(name = "ApplicationServices", kind = "framework")]
    extern "C" {
        fn AXIsProcessTrusted() -> bool;
    }
    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGPreflightScreenCaptureAccess() -> bool;
        fn CGPreflightPostEventAccess() -> bool;
        fn CGRequestPostEventAccess() -> bool;
        fn CGMainDisplayID() -> u32;
        fn CGDisplayBounds(display: u32) -> Rect;
        fn CGEventCreateMouseEvent(
            source: *const c_void,
            kind: u32,
            point: Point,
            button: u32,
        ) -> Event;
        fn CGEventCreateKeyboardEvent(source: *const c_void, key: u16, down: bool) -> Event;
        fn CGEventKeyboardSetUnicodeString(event: Event, length: usize, text: *const u16);
        fn CGEventPost(tap: u32, event: Event);
    }
    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFRelease(value: *const c_void);
    }

    pub fn status() -> DesktopStatus {
        DesktopStatus {
            supported: true,
            accessibility: unsafe { AXIsProcessTrusted() },
            input_control: unsafe { CGPreflightPostEventAccess() },
            screen_recording: unsafe { CGPreflightScreenCaptureAccess() },
        }
    }
    pub fn preview() -> Result<DesktopPreview, String> {
        use base64::{engine::general_purpose::STANDARD, Engine};
        use std::{fs, io::Read, os::unix::fs::DirBuilderExt};

        if !status().screen_recording {
            return Err("activa Grabación de pantalla para iNexo en Ajustes del Sistema.".into());
        }
        let bounds = unsafe { CGDisplayBounds(CGMainDisplayID()) };
        if bounds.size.width <= 0.0 || bounds.size.height <= 0.0 {
            return Err("no se pudo identificar la pantalla principal.".into());
        }
        let dir = std::env::temp_dir().join(format!("nexo-screen-{}", uuid::Uuid::new_v4()));
        fs::DirBuilder::new()
            .mode(0o700)
            .create(&dir)
            .map_err(|e| e.to_string())?;
        let file = dir.join("preview.jpg");
        let result = (|| {
            let status = Command::new("/usr/sbin/screencapture")
                .args(["-x", "-m", "-t", "jpg"])
                .arg(&file)
                .status()
                .map_err(|e| e.to_string())?;
            if !status.success() {
                return Err("macOS no permitió capturar la pantalla principal.".into());
            }
            let mut bytes = Vec::new();
            fs::File::open(&file)
                .map_err(|e| e.to_string())?
                .take(8_000_001)
                .read_to_end(&mut bytes)
                .map_err(|e| e.to_string())?;
            if bytes.len() > 8_000_000 || !bytes.starts_with(&[0xff, 0xd8]) {
                return Err(
                    "la vista previa supera el tamaño admitido o el archivo no es válido.".into(),
                );
            }
            Ok(DesktopPreview {
                data: format!("data:image/jpeg;base64,{}", STANDARD.encode(bytes)),
                x: bounds.origin.x,
                y: bounds.origin.y,
                width: bounds.size.width,
                height: bounds.size.height,
            })
        })();
        let _ = fs::remove_dir_all(dir);
        result
    }

    fn open(args: &[&str]) -> Result<(), String> {
        let result = Command::new("/usr/bin/open")
            .args(args)
            .status()
            .map_err(|e| e.to_string())?;
        if result.success() {
            Ok(())
        } else {
            Err("no se pudo abrir el destino solicitado.".into())
        }
    }
    pub fn action(action: DesktopAction) -> Result<(), String> {
        match action {
            DesktopAction::Activate { application } => {
                let app = application.trim();
                if app.is_empty()
                    || app.len() > 256
                    || app.starts_with('-')
                    || app.contains('/')
                    || app.contains('\0')
                {
                    return Err("indica un nombre de aplicación válido.".into());
                }
                open(&["-a", app])
            }
            DesktopAction::OpenSettings { pane } => {
                let url = match pane.as_str() {
                    "microphone" => "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone",
                    "files" => "x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders",
                    "photos" => "x-apple.systempreferences:com.apple.preference.security?Privacy_Photos",
                    "fullDisk" => "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles",
                    "dictation" => "x-apple.systempreferences:com.apple.Keyboard-Settings.extension?Dictation",
                    "accessibility" => "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
                    "screenRecording" => "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
                    _ => return Err("panel de privacidad desconocido.".into()),
                };
                open(&[url])
            }
            DesktopAction::RequestInput => {
                unsafe {
                    CGRequestPostEventAccess();
                }
                Ok(())
            }
            DesktopAction::Click { x, y } => {
                if !status().input_control {
                    return Err("habilita accesibilidad para iNexo antes de hacer clic.".into());
                }
                if !x.is_finite() || !y.is_finite() || x.abs() > 100_000.0 || y.abs() > 100_000.0 {
                    return Err("coordenadas inválidas.".into());
                }
                unsafe {
                    let down = CGEventCreateMouseEvent(std::ptr::null(), 1, Point { x, y }, 0);
                    let up = CGEventCreateMouseEvent(std::ptr::null(), 2, Point { x, y }, 0);
                    if down.is_null() || up.is_null() {
                        if !down.is_null() {
                            CFRelease(down);
                        }
                        if !up.is_null() {
                            CFRelease(up);
                        }
                        return Err("no se pudo preparar el clic.".into());
                    }
                    CGEventPost(0, down);
                    CGEventPost(0, up);
                    CFRelease(down);
                    CFRelease(up);
                }
                Ok(())
            }
            DesktopAction::TypeText { text } => {
                if !status().input_control {
                    return Err("habilita accesibilidad para iNexo antes de escribir.".into());
                }
                let utf16: Vec<u16> = text.encode_utf16().collect();
                if utf16.is_empty() || utf16.len() > 4096 {
                    return Err("el texto debe tener entre 1 y 4096 unidades UTF-16.".into());
                }
                unsafe {
                    let down = CGEventCreateKeyboardEvent(std::ptr::null(), 0, true);
                    let up = CGEventCreateKeyboardEvent(std::ptr::null(), 0, false);
                    if down.is_null() || up.is_null() {
                        if !down.is_null() {
                            CFRelease(down);
                        }
                        if !up.is_null() {
                            CFRelease(up);
                        }
                        return Err("no se pudo preparar el texto.".into());
                    }
                    CGEventKeyboardSetUnicodeString(down, utf16.len(), utf16.as_ptr());
                    CGEventPost(0, down);
                    CGEventPost(0, up);
                    CFRelease(down);
                    CFRelease(up);
                }
                Ok(())
            }
        }
    }
}

#[tauri::command]
pub fn desktop_status() -> DesktopStatus {
    #[cfg(target_os = "macos")]
    {
        mac::status()
    }
    #[cfg(not(target_os = "macos"))]
    {
        DesktopStatus {
            supported: false,
            accessibility: false,
            input_control: false,
            screen_recording: false,
        }
    }
}
#[tauri::command]
pub fn desktop_action(action: DesktopAction) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        mac::action(action)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = action;
        Err("la automatización local requiere macOS.".into())
    }
}

#[tauri::command]
pub async fn desktop_preview() -> Result<DesktopPreview, String> {
    #[cfg(target_os = "macos")]
    return tauri::async_runtime::spawn_blocking(mac::preview)
        .await
        .map_err(|e| e.to_string())?;
    #[cfg(not(target_os = "macos"))]
    Err("la vista previa del escritorio requiere macOS.".into())
}
