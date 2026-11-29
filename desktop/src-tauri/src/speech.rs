// The Objective-C microphone writer calls the statically linked encoder.
#[cfg(target_os = "macos")]
use mp3lame_sys as _;

#[tauri::command]
pub(crate) async fn speech_session(
    webview: tauri::WebviewWindow, operation: String, key: String, language: String,
) -> Result<serde_json::Value, String> {
    if !crate::embedded_server::trusted_webview(webview.label(), &webview.url().map_err(|e| e.to_string())?)
        || !matches!(operation.as_str(), "start" | "start-mp3" | "reveal-mp3" | "play-mp3" | "export-mp3" | "delete-mp3" | "poll" | "pause" | "resume" | "stop" | "cancel")
        || key.len() != 36 || !key.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-')
        || language.len() > 32 || !language.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') {
        return Err("Session de transcription invalide.".into());
    }
    #[cfg(target_os = "macos")]
    {
        use std::ffi::{CStr, CString, c_char};
        use std::os::unix::ffi::OsStrExt;
        use tauri::Manager;

        unsafe extern "C" {
            fn blok_choose_mp3_export(owner: *const std::ffi::c_void, destination: *mut *mut c_char) -> i32;
            fn blok_speech(operation: *const c_char, key: *const c_char, language: *const c_char,
                owner: *const std::ffi::c_void, recording_path: *const c_char) -> *mut c_char;
        }
        let recording_path = if operation.ends_with("-mp3") {
            let file = webview.path().app_data_dir().map_err(|e| e.to_string())?
                .join("recordings").join(format!("Blok-{key}.mp3"));
            if operation == "delete-mp3" && !file.try_exists().map_err(|e| e.to_string())? {
                // The file may already have been removed in Finder or another window.
                return Ok(serde_json::json!({"phase": "done"}));
            }
            if operation == "play-mp3" {
                if !file.is_file() { return Err("Fichier MP3 introuvable sur ce Mac.".into()); }
                webview.asset_protocol_scope().allow_file(&file).map_err(|e| e.to_string())?;
                return Ok(serde_json::json!({"phase": "done", "path": file}));
            }
            Some(CString::new(file.as_os_str().as_bytes()).map_err(|e| e.to_string())?)
        } else {
            None
        };
        let owner = if matches!(operation.as_str(), "start" | "start-mp3" | "export-mp3") { webview.ns_window().map_err(|e| e.to_string())? as usize } else { 0 };
        tauri::async_runtime::spawn_blocking(move || {
            if operation == "export-mp3" {
                use std::ffi::OsStr;
                use std::path::Path;
                let source = Path::new(OsStr::from_bytes(recording_path.as_ref().unwrap().as_bytes()));
                let mut input = std::fs::File::open(source).map_err(|e| e.to_string())?;
                let mut raw = std::ptr::null_mut();
                let choice = unsafe { blok_choose_mp3_export(owner as *const std::ffi::c_void, &mut raw) };
                if choice == 0 { return Ok(serde_json::json!({"phase": "done", "cancelled": true})); }
                if raw.is_null() { return Err("Export MP3 indisponible.".into()); }
                let target = Path::new(OsStr::from_bytes(unsafe { CStr::from_ptr(raw) }.to_bytes())).to_owned();
                unsafe { libc::free(raw.cast()); }
                let folder = target.parent().ok_or("Destination invalide.")?;
                let mut copy = tempfile::NamedTempFile::new_in(folder).map_err(|e| e.to_string())?;
                std::io::copy(&mut input, &mut copy).map_err(|e| e.to_string())?;
                copy.persist(&target).map_err(|e| e.to_string())?;
                return Ok(serde_json::json!({"phase": "done"}));
            }
            let operation = CString::new(operation).unwrap();
            let key = CString::new(key).unwrap();
            let language = CString::new(language).unwrap();
            let ptr = unsafe { blok_speech(operation.as_ptr(), key.as_ptr(), language.as_ptr(), owner as *const std::ffi::c_void,
                recording_path.as_ref().map_or(std::ptr::null(), |path| path.as_ptr())) };
            if ptr.is_null() { return Err("Transcription indisponible.".into()); }
            let result = serde_json::from_slice(unsafe { CStr::from_ptr(ptr) }.to_bytes()).map_err(|e| e.to_string());
            unsafe { libc::free(ptr.cast()); }
            result
        }).await.map_err(|e| e.to_string())?
    }
    #[cfg(not(target_os = "macos"))]
    Err("La transcription locale nécessite macOS.".into())
}
