use tauri::WebviewWindow;

#[cfg(target_os = "macos")]
mod macos {
    use std::ffi::{c_char, c_void, CStr};
    use tauri::{Emitter, WebviewWindow};

    extern "C" {
        fn nexo_start_dictation(
            session: u32,
            notify: extern "C" fn(*mut c_void, i32, *const c_char),
            context: *mut c_void,
        );
        fn nexo_stop_dictation(session: u32, discard: bool);
    }

    struct Session {
        window: WebviewWindow,
        id: u32,
    }

    #[derive(Clone, serde::Serialize)]
    struct DictationEvent {
        session: u32,
        status: &'static str,
        text: String,
    }

    extern "C" fn report(context: *mut c_void, status: i32, text: *const c_char) {
        let status_label = match status {
            0 => "listening",
            1 => "complete",
            2 => "error",
            _ => "cancelled",
        };
        // El último evento devuelve la propiedad del contexto a Rust.
        let completed = (status != 0).then(|| unsafe { Box::from_raw(context.cast::<Session>()) });
        let session = completed
            .as_deref()
            .unwrap_or_else(|| unsafe { &*context.cast::<Session>() });
        let text = if text.is_null() {
            String::new()
        } else {
            unsafe { CStr::from_ptr(text) }
                .to_string_lossy()
                .into_owned()
        };
        let _ = session.window.emit_to(
            session.window.label(),
            "dictation-event",
            DictationEvent {
                session: session.id,
                status: status_label,
                text,
            },
        );
    }

    pub fn start(window: WebviewWindow, id: u32) -> Result<(), String> {
        let session = Session {
            window: window.clone(),
            id,
        };
        window
            .run_on_main_thread(move || unsafe {
                nexo_start_dictation(id, report, Box::into_raw(Box::new(session)).cast())
            })
            .map_err(|error| error.to_string())
    }

    pub fn stop(window: WebviewWindow, id: u32, discard: bool) -> Result<(), String> {
        window
            .run_on_main_thread(move || unsafe { nexo_stop_dictation(id, discard) })
            .map_err(|error| error.to_string())
    }
}

#[tauri::command]
pub fn start_dictation(window: WebviewWindow, session: u32) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    return macos::start(window, session);
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (window, session);
        Err("El dictado de inexo está disponible en macOS.".into())
    }
}

#[tauri::command]
pub fn stop_dictation(window: WebviewWindow, session: u32, discard: bool) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    return macos::stop(window, session, discard);
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (window, session, discard);
        Ok(())
    }
}
