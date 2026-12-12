//! Apple Calendar (EventKit) for the database sync. The work is in
//! `macos_calendar.m`; this file checks the request and moves it off the main
//! thread. EventKit changes (an edit on the phone, through iCloud) reach the
//! page as the `apple-calendar-changed` event.

use serde_json::Value;

const OPS: [&str; 8] = ["access", "requestAccess", "calendars", "createCalendar", "events", "find", "save", "remove"];
const MAX_REQUEST: usize = 256 * 1024;

/// The request as JSON text, once its operation is one this bridge knows.
pub(crate) fn checked_request(request: &Value) -> Result<String, String> {
    let op = request.get("op").and_then(Value::as_str).ok_or("Requête Calendrier invalide.")?;
    if !OPS.contains(&op) {
        return Err("Opération Calendrier inconnue.".into());
    }
    let text = serde_json::to_string(request).map_err(|error| error.to_string())?;
    if text.len() > MAX_REQUEST || text.contains('\0') {
        return Err("Requête Calendrier trop grande.".into());
    }
    Ok(text)
}

/// The bridge's answer, `{"ok": value}` or `{"error": text}`, as a result.
pub(crate) fn read_answer(text: &str) -> Result<Value, String> {
    let mut answer: Value = serde_json::from_str(text).map_err(|_| "Réponse Calendrier illisible.")?;
    if let Some(error) = answer.get("error").and_then(Value::as_str) {
        return Err(error.to_string());
    }
    answer.get_mut("ok").map(Value::take).ok_or_else(|| "Réponse Calendrier illisible.".into())
}

#[cfg(target_os = "macos")]
mod native {
    use std::ffi::{CStr, CString, c_char};
    use std::sync::OnceLock;
    use tauri::Emitter;

    unsafe extern "C" {
        fn blok_calendar_call(request: *const c_char) -> *mut c_char;
        fn blok_calendar_free(text: *mut c_char);
        fn blok_calendar_observe(changed: extern "C" fn());
    }

    static APP: OnceLock<tauri::AppHandle> = OnceLock::new();

    extern "C" fn changed() {
        if let Some(app) = APP.get() {
            let _ = app.emit("apple-calendar-changed", ());
        }
    }

    pub(super) fn observe(app: &tauri::AppHandle) {
        if APP.set(app.clone()).is_ok() {
            unsafe { blok_calendar_observe(changed) };
        }
    }

    pub(super) fn call(request: String) -> Result<String, String> {
        let request = CString::new(request).map_err(|_| "Requête Calendrier invalide.")?;
        unsafe {
            let raw = blok_calendar_call(request.as_ptr());
            if raw.is_null() {
                return Err("Calendrier ne répond pas.".into());
            }
            let text = CStr::from_ptr(raw).to_string_lossy().into_owned();
            blok_calendar_free(raw);
            Ok(text)
        }
    }
}

#[tauri::command]
pub(crate) async fn apple_calendar(app: tauri::AppHandle, request: Value) -> Result<Value, String> {
    let text = checked_request(&request)?;
    #[cfg(target_os = "macos")]
    {
        native::observe(&app);
        let answer = tauri::async_runtime::spawn_blocking(move || native::call(text))
            .await
            .map_err(|error| error.to_string())??;
        read_answer(&answer)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, text);
        Err("Apple Calendrier n'existe que sur Mac.".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn known_operations_pass_as_json() {
        let text = checked_request(&json!({"op": "events", "calendarId": "c", "from": "2026-01-01", "to": "2026-12-31"})).unwrap();
        assert!(text.contains("\"op\":\"events\""));
    }

    #[test]
    fn unknown_or_missing_operations_are_refused() {
        assert!(checked_request(&json!({"op": "removeCalendar"})).is_err());
        assert!(checked_request(&json!({"calendarId": "c"})).is_err());
    }

    #[test]
    fn oversized_requests_are_refused() {
        let notes = "x".repeat(MAX_REQUEST);
        assert!(checked_request(&json!({"op": "save", "fields": {"notes": notes}})).is_err());
    }

    #[test]
    fn answers_become_results() {
        assert_eq!(read_answer(r#"{"ok":[1,2]}"#).unwrap(), json!([1, 2]));
        assert_eq!(read_answer(r#"{"error":"Blok n'a pas accès à Calendrier."}"#).unwrap_err(), "Blok n'a pas accès à Calendrier.");
        assert!(read_answer("pas du json").is_err());
    }
}
