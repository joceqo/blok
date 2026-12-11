//! La clé des pages privées d'un espace, au trousseau du système.
//!
//! Elle n'en ressort qu'après Touch ID, Face ID ou le mot de passe de la
//! session macOS. L'app la garde ensuite en mémoire le temps de la session ;
//! elle n'est écrite nulle part ailleurs.

const SERVICE: &str = "dev.notiooon.blok.private";

fn entry(workspace: &str) -> Result<keyring::Entry, String> {
    keyring::Entry::new(SERVICE, workspace).map_err(|error| error.to_string())
}

#[cfg(target_os = "macos")]
unsafe extern "C" {
    fn blok_authenticate_owner(reason: *const std::os::raw::c_char) -> std::os::raw::c_int;
}

/// Ce que vaut la réponse de macOS.
fn outcome(code: i32) -> Result<(), String> {
    match code {
        1 => Ok(()),
        -1 => Err("Ce Mac n'a ni Touch ID ni mot de passe de session : impossible de vérifier que c'est vous.".into()),
        _ => Err("Déverrouillage annulé.".into()),
    }
}

#[cfg(target_os = "macos")]
fn authenticate(reason: &str) -> Result<(), String> {
    let reason = std::ffi::CString::new(reason).map_err(|_| "Raison invalide".to_string())?;
    outcome(unsafe { blok_authenticate_owner(reason.as_ptr()) })
}

#[cfg(not(target_os = "macos"))]
fn authenticate(_reason: &str) -> Result<(), String> {
    Err("Le déverrouillage par empreinte n'existe que sur macOS.".into())
}

/// Range la clé (créée ou retrouvée par le mot de passe de secours).
#[tauri::command]
pub fn private_key_store(workspace: String, key: String) -> Result<(), String> {
    if key.is_empty() {
        return Err("Clé vide".into());
    }
    entry(&workspace)?.set_password(&key).map_err(|error| error.to_string())
}

/// Rend la clé après confirmation par empreinte ; `None` si l'espace n'en a pas.
#[tauri::command]
pub async fn private_key_unlock(workspace: String, reason: String) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        authenticate(&reason)?;
        match entry(&workspace)?.get_password() {
            Ok(key) => Ok(Some(key)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(error) => Err(error.to_string()),
        }
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Oublie la clé sur ce Mac. Le mot de passe de secours la retrouve.
#[tauri::command]
pub fn private_key_forget(workspace: String) -> Result<(), String> {
    match entry(&workspace)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(error) => Err(error.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::outcome;

    #[test]
    fn only_an_approval_unlocks() {
        assert!(outcome(1).is_ok());
        assert!(outcome(0).is_err());
        assert!(outcome(-1).unwrap_err().contains("Touch ID"));
    }
}
