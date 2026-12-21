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

/// Ce que répond le trousseau protégé (celui que macOS ne rouvre qu'après l'empreinte).
#[derive(Debug, PartialEq, Eq)]
enum Protected {
    /// L'app n'a pas le droit keychain-access-groups : niveau 1 seulement.
    Unavailable,
    /// Aucune clé rangée là.
    Missing,
    /// La personne a annulé ou l'empreinte a échoué.
    Cancelled,
    Failed(i32),
}

fn protected_answer(code: i32) -> Protected {
    match code {
        -34018 => Protected::Unavailable, // errSecMissingEntitlement
        -25300 => Protected::Missing,     // errSecItemNotFound
        -128 | -25293 => Protected::Cancelled, // errSecUserCanceled, errSecAuthFailed
        other => Protected::Failed(other),
    }
}

#[cfg(target_os = "macos")]
mod protected {
    use security_framework::passwords::{delete_generic_password_options, generic_password, set_generic_password_options};
    use security_framework::passwords_options::{AccessControlOptions, PasswordOptions};

    fn options(workspace: &str) -> PasswordOptions {
        let mut options = PasswordOptions::new_generic_password(super::SERVICE, workspace);
        options.use_protected_keychain();
        options
    }

    /// Range la clé : macOS exigera l'empreinte (ou le mot de passe de session)
    /// pour la rendre, et l'oubliera si les empreintes enregistrées changent.
    pub fn store(workspace: &str, key: &str) -> Result<(), i32> {
        let _ = delete_generic_password_options(options(workspace));
        let mut options = options(workspace);
        options.set_access_control_options(AccessControlOptions::BIOMETRY_CURRENT_SET | AccessControlOptions::OR | AccessControlOptions::DEVICE_PASSCODE);
        set_generic_password_options(key.as_bytes(), options).map_err(|error| error.code())
    }

    pub fn read(workspace: &str) -> Result<String, i32> {
        let bytes = generic_password(options(workspace)).map_err(|error| error.code())?;
        String::from_utf8(bytes).map_err(|_| -1)
    }

    pub fn forget(workspace: &str) {
        let _ = delete_generic_password_options(options(workspace));
    }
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
pub(crate) fn authenticate(reason: &str) -> Result<(), String> {
    let reason = std::ffi::CString::new(reason).map_err(|_| "Raison invalide".to_string())?;
    outcome(unsafe { blok_authenticate_owner(reason.as_ptr()) })
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn authenticate(_reason: &str) -> Result<(), String> {
    Err("Le déverrouillage par empreinte n'existe que sur macOS.".into())
}

/// Range la clé (créée ou retrouvée par le mot de passe de secours).
#[tauri::command]
pub fn private_key_store(workspace: String, key: String) -> Result<(), String> {
    if key.is_empty() {
        return Err("Clé vide".into());
    }
    #[cfg(target_os = "macos")]
    match protected::store(&workspace, &key).map_err(protected_answer) {
        Ok(()) => {
            let _ = entry(&workspace)?.delete_credential();
            return Ok(());
        }
        Err(Protected::Unavailable) => {}
        Err(other) => return Err(format!("Trousseau : {other:?}")),
    }
    entry(&workspace)?.set_password(&key).map_err(|error| error.to_string())
}

/// Rend la clé après confirmation par empreinte ; `None` si l'espace n'en a pas.
#[tauri::command]
pub async fn private_key_unlock(workspace: String, reason: String) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        // Niveau 2 : macOS lui-même demande l'empreinte avant de rendre la clé.
        #[cfg(target_os = "macos")]
        match protected::read(&workspace).map_err(protected_answer) {
            Ok(key) => return Ok(Some(key)),
            Err(Protected::Cancelled) => return Err("Déverrouillage annulé.".into()),
            Err(Protected::Failed(code)) => return Err(format!("Trousseau : erreur {code}")),
            Err(Protected::Unavailable | Protected::Missing) => {}
        }
        // Niveau 1 : l'app demande l'empreinte, puis lit le trousseau classique.
        authenticate(&reason)?;
        match entry(&workspace)?.get_password() {
            Ok(key) => {
                // Une clé d'avant passe au niveau 2 dès que l'app en a le droit.
                #[cfg(target_os = "macos")]
                if protected::store(&workspace, &key).is_ok() {
                    let _ = entry(&workspace)?.delete_credential();
                }
                Ok(Some(key))
            }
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
    #[cfg(target_os = "macos")]
    protected::forget(&workspace);
    match entry(&workspace)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(error) => Err(error.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::outcome;

    #[test]
    fn reads_the_protected_keychain_answers() {
        use super::{protected_answer, Protected};
        assert_eq!(protected_answer(-34018), Protected::Unavailable);
        assert_eq!(protected_answer(-25300), Protected::Missing);
        assert_eq!(protected_answer(-128), Protected::Cancelled);
        assert_eq!(protected_answer(-25293), Protected::Cancelled);
        assert_eq!(protected_answer(-1), Protected::Failed(-1));
    }

    #[test]
    fn only_an_approval_unlocks() {
        assert!(outcome(1).is_ok());
        assert!(outcome(0).is_err());
        assert!(outcome(-1).unwrap_err().contains("Touch ID"));
    }
}
