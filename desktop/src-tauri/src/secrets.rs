//! Le coffre de secrets : une seule réserve pour la personne, au trousseau.
//!
//! Un secret a un chemin (`telegram/bot`). Sa valeur ne vit QUE dans le
//! trousseau (service `dev.notiooon.blok.secrets`, compte = chemin). Le fichier
//! `secrets.json` du dossier de l'app ne garde que `{ path, updatedAt }`.
//!
//! Un projet déclare ce qu'il lui faut dans son `blok.json` :
//! `"secrets": { "TELEGRAM_TOKEN": "telegram/bot" }`. Les actions, les
//! terminaux et `blok-desktop --secrets-run` reçoivent ces variables.
//!
//! Aucune valeur n'est jamais journalisée, renvoyée au webview ni à MCP.

use serde_json::Value;
use std::collections::BTreeMap;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

const SERVICE: &str = "dev.notiooon.blok.secrets";
const INDEX_FILE: &str = "secrets.json";
const INDEX_LIMIT: u64 = 256 * 1024;
const LINKS_LIMIT: u64 = 256 * 1024;
const VALUE_LIMIT: usize = 16 * 1024;
const PATH_LIMIT: usize = 120;
const MAX_SEGMENTS: usize = 4;
/// Au-delà, le reste de la carte d'un projet est ignoré.
const MAX_DECLARED: usize = 64;
pub(crate) const CLI_ARG: &str = "--secrets-run";

/// Variables qu'un projet ne peut pas remplacer par un secret.
const RESERVED_ENV: [&str; 9] = ["PATH", "HOME", "SHELL", "USER", "LOGNAME", "TERM", "PWD", "TMPDIR", "BLOK_PROJECT_ROOT"];
const RESERVED_PREFIXES: [&str; 2] = ["DYLD_", "LD_"];

// ---------------------------------------------------------------- validation

/// `[a-z0-9._-]` par segment, 1 à 4 segments séparés par `/`, 120 caractères au plus.
pub(crate) fn valid_path(path: &str) -> bool {
    if path.is_empty() || path.len() > PATH_LIMIT { return false; }
    let segments: Vec<&str> = path.split('/').collect();
    segments.len() <= MAX_SEGMENTS && segments.iter().all(|segment| {
        !segment.is_empty() && *segment != "." && *segment != ".."
            && segment.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'.' | b'_' | b'-'))
    })
}

/// `[A-Z_][A-Z0-9_]*`, hors variables réservées.
pub(crate) fn valid_env(name: &str) -> bool {
    let mut bytes = name.bytes();
    let shaped = matches!(bytes.next(), Some(b'A'..=b'Z' | b'_'))
        && bytes.all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'_');
    shaped && name.len() <= 128
        && !RESERVED_ENV.contains(&name)
        && !RESERVED_PREFIXES.iter().any(|prefix| name.starts_with(prefix))
}

/// Une ligne de la carte `secrets` d'un `blok.json`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Declared { pub env: String, pub path: String }

/// La carte `secrets` d'un `blok.json` déjà lu. Les lignes mal formées (nom de
/// variable, chemin) sont écartées, jamais devinées.
pub(crate) fn parse_declared(config: &Value) -> Vec<Declared> {
    let Some(map) = config.get("secrets").and_then(Value::as_object) else { return Vec::new() };
    map.iter()
        .filter_map(|(env, path)| {
            let path = path.as_str()?;
            (valid_env(env) && valid_path(path)).then(|| Declared { env: env.clone(), path: path.to_string() })
        })
        .take(MAX_DECLARED)
        .collect()
}

/// Ce que déclare le projet (racine déjà validée), lu par le même lecteur
/// prudent que les actions.
pub(crate) fn declared_in(root: &Path) -> Vec<Declared> {
    crate::projects::read_project_file(root, "blok.json", crate::projects::CONFIG_LIMIT)
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .map(|config| parse_declared(&config))
        .unwrap_or_default()
}

// ---------------------------------------------------------------- store

/// Où vivent les valeurs. Le vrai est le trousseau ; les tests en ont un en mémoire.
pub(crate) trait Store {
    fn get(&self, path: &str) -> Result<Option<String>, String>;
    fn set(&self, path: &str, value: &str) -> Result<(), String>;
    fn delete(&self, path: &str) -> Result<(), String>;
}

pub(crate) struct Keychain;

impl Keychain {
    fn entry(path: &str) -> Result<keyring::Entry, String> {
        keyring::Entry::new(SERVICE, path).map_err(|error| error.to_string())
    }
}

impl Store for Keychain {
    fn get(&self, path: &str) -> Result<Option<String>, String> {
        match Self::entry(path)?.get_password() {
            Ok(value) => Ok(Some(value)),
            Err(keyring::Error::NoEntry) => Ok(None),
            // Le texte d'erreur du trousseau ne contient jamais la valeur.
            Err(error) => Err(error.to_string()),
        }
    }
    fn set(&self, path: &str, value: &str) -> Result<(), String> {
        Self::entry(path)?.set_password(value).map_err(|error| error.to_string())
    }
    fn delete(&self, path: &str) -> Result<(), String> {
        match Self::entry(path)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(error) => Err(error.to_string()),
        }
    }
}

// ---------------------------------------------------------------- injection

/// Les paires `(ENV, valeur)` à ajouter, et un avertissement (sans valeur) par
/// secret absent ou illisible. Un manque ne fait jamais échouer le lancement.
pub(crate) fn env_pairs(declared: &[Declared], store: &dyn Store) -> (Vec<(String, String)>, Vec<String>) {
    let mut pairs = Vec::new();
    let mut warnings = Vec::new();
    for item in declared {
        match store.get(&item.path) {
            Ok(Some(value)) => pairs.push((item.env.clone(), value)),
            Ok(None) => warnings.push(format!("Blok : le secret « {} » ({}) n’est pas défini, variable ignorée.", item.path, item.env)),
            Err(_) => warnings.push(format!("Blok : le secret « {} » ({}) est illisible, variable ignorée.", item.path, item.env)),
        }
    }
    (pairs, warnings)
}

/// Pour les actions et les terminaux : ce que le projet (racine validée) demande, lu au trousseau.
pub(crate) fn env_for_root(root: &Path) -> (Vec<(String, String)>, Vec<String>) {
    let declared = declared_in(root);
    if declared.is_empty() { return (Vec::new(), Vec::new()); }
    env_pairs(&declared, &Keychain)
}

// ---------------------------------------------------------------- index

#[derive(serde::Serialize, serde::Deserialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct IndexEntry { pub path: String, pub updated_at: u64 }

/// Les écritures de l'index passent une à une.
static INDEX_LOCK: Mutex<()> = Mutex::new(());

/// À côté de `projects.json`, dans le dossier de données de l'app.
pub(crate) fn index_path(home: &Path) -> PathBuf {
    crate::project_mcp::links_path(home).with_file_name(INDEX_FILE)
}

fn read_index(path: &Path) -> Vec<IndexEntry> {
    let Some(text) = std::fs::metadata(path).ok().filter(|meta| meta.len() <= INDEX_LIMIT)
        .and_then(|_| std::fs::read_to_string(path).ok()) else { return Vec::new() };
    serde_json::from_str::<Vec<IndexEntry>>(&text).unwrap_or_default()
        .into_iter().filter(|entry| valid_path(&entry.path)).collect()
}

fn write_index(path: &Path, entries: &[IndexEntry]) -> Result<(), String> {
    let dir = path.parent().ok_or("Dossier de l’app introuvable.")?;
    std::fs::create_dir_all(dir).map_err(|error| error.to_string())?;
    let json = serde_json::to_string_pretty(entries).map_err(|error| error.to_string())?;
    let mut temp = tempfile::NamedTempFile::new_in(dir).map_err(|error| error.to_string())?;
    std::io::Write::write_all(&mut temp, json.as_bytes()).map_err(|error| error.to_string())?;
    temp.persist(path).map_err(|error| error.error.to_string())?;
    Ok(())
}

fn update_index(path: &Path, change: impl FnOnce(&mut Vec<IndexEntry>)) -> Result<(), String> {
    let _guard = INDEX_LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let mut entries = read_index(path);
    change(&mut entries);
    entries.sort_by(|a, b| a.path.cmp(&b.path));
    write_index(path, &entries)
}

fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

// ---------------------------------------------------------------- operations

#[derive(serde::Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct UsedBy { pub name: String, pub root: String }

#[derive(serde::Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SecretInfo { pub path: String, pub updated_at: u64, pub used_by: Vec<UsedBy> }

#[derive(serde::Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSecret { pub env: String, pub path: String, pub defined: bool }

/// Les dossiers reliés dans `projects.json`, validés, sans doublon.
fn linked_roots(links_file: &Path, home: &Path) -> Vec<PathBuf> {
    let Some(text) = std::fs::metadata(links_file).ok().filter(|meta| meta.len() <= LINKS_LIMIT)
        .and_then(|_| std::fs::read_to_string(links_file).ok()) else { return Vec::new() };
    let Ok(Value::Object(workspaces)) = serde_json::from_str::<Value>(&text) else { return Vec::new() };
    let mut roots: Vec<PathBuf> = Vec::new();
    for pages in workspaces.values() {
        let Some(pages) = pages.as_object() else { continue };
        for link in pages.values() {
            let Some(root) = link.get("root").and_then(Value::as_str) else { continue };
            let Ok(root) = crate::projects::resolve_root_in(root, home) else { continue };
            if !roots.contains(&root) { roots.push(root); }
        }
    }
    roots
}

pub(crate) fn list_in(home: &Path) -> Vec<SecretInfo> {
    let mut used: BTreeMap<String, Vec<UsedBy>> = BTreeMap::new();
    for root in linked_roots(&crate::project_mcp::links_path(home), home) {
        let name = root.file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_default();
        let root_text = root.to_string_lossy().into_owned();
        for item in declared_in(&root) {
            let users = used.entry(item.path).or_default();
            if !users.iter().any(|user| user.root == root_text) {
                users.push(UsedBy { name: name.clone(), root: root_text.clone() });
            }
        }
    }
    read_index(&index_path(home)).into_iter().map(|entry| SecretInfo {
        used_by: used.remove(&entry.path).unwrap_or_default(),
        path: entry.path,
        updated_at: entry.updated_at,
    }).collect()
}

pub(crate) fn project_in(root: &str, home: &Path, store: &dyn Store) -> Result<Vec<ProjectSecret>, String> {
    let root = crate::projects::resolve_root_in(root, home)?;
    Ok(declared_in(&root).into_iter().map(|item| ProjectSecret {
        defined: matches!(store.get(&item.path), Ok(Some(_))),
        env: item.env,
        path: item.path,
    }).collect())
}

/// `confirm` est la vérification de présence (Touch ID) : rien n'est écrit sans elle.
pub(crate) fn set_in(path: &str, value: &str, index: &Path, store: &dyn Store,
    confirm: impl FnOnce(&str) -> Result<(), String>) -> Result<(), String> {
    if !valid_path(path) { return Err("Chemin de secret invalide.".into()); }
    if value.is_empty() { return Err("Valeur vide.".into()); }
    if value.len() > VALUE_LIMIT { return Err("Valeur trop longue (16 Ko au plus).".into()); }
    confirm(&format!("enregistrer le secret « {path} »"))?;
    store.set(path, value).map_err(|_| "Le trousseau a refusé ce secret.".to_string())?;
    let updated_at = now_ms();
    update_index(index, |entries| {
        entries.retain(|entry| entry.path != path);
        entries.push(IndexEntry { path: path.to_string(), updated_at });
    })
}

pub(crate) fn delete_in(path: &str, index: &Path, store: &dyn Store,
    confirm: impl FnOnce(&str) -> Result<(), String>) -> Result<(), String> {
    if !valid_path(path) { return Err("Chemin de secret invalide.".into()); }
    confirm(&format!("supprimer le secret « {path} »"))?;
    store.delete(path).map_err(|_| "Le trousseau n’a pas pu supprimer ce secret.".to_string())?;
    update_index(index, |entries| entries.retain(|entry| entry.path != path))
}

// ---------------------------------------------------------------- commands

async fn blocking<T: Send + 'static>(work: impl FnOnce(&Path) -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(move || work(&crate::projects::home_dir()?))
        .await.map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn secrets_list() -> Result<Vec<SecretInfo>, String> {
    blocking(|home| Ok(list_in(home))).await
}

#[tauri::command]
pub async fn secrets_project(root: String) -> Result<Vec<ProjectSecret>, String> {
    blocking(move |home| project_in(&root, home, &Keychain)).await
}

#[tauri::command]
pub async fn secrets_set(path: String, value: String) -> Result<(), String> {
    blocking(move |home| set_in(&path, &value, &index_path(home), &Keychain, crate::private_keys::authenticate)).await
}

#[tauri::command]
pub async fn secrets_delete(path: String) -> Result<(), String> {
    blocking(move |home| delete_in(&path, &index_path(home), &Keychain, crate::private_keys::authenticate)).await
}

// ---------------------------------------------------------------- CLI

/// `blok-desktop --secrets-run <root> -- <program> [args…]`
#[derive(Debug, PartialEq)]
pub(crate) struct CliRun { pub root: OsString, pub program: OsString, pub args: Vec<OsString> }

pub(crate) const CLI_USAGE: &str = "usage : blok-desktop --secrets-run <dossier du projet> -- <programme> [arguments…]";

/// `args` sans le nom du binaire.
pub(crate) fn parse_cli(args: &[OsString]) -> Result<CliRun, String> {
    let mut rest = args.iter();
    if rest.next().map(OsString::as_os_str) != Some(CLI_ARG.as_ref()) { return Err(CLI_USAGE.into()); }
    let root = rest.next().filter(|root| !root.is_empty() && root.as_os_str() != "--").ok_or(CLI_USAGE)?;
    if rest.next().map(OsString::as_os_str) != Some("--".as_ref()) { return Err(CLI_USAGE.into()); }
    let program = rest.next().filter(|program| !program.is_empty()).ok_or(CLI_USAGE)?;
    Ok(CliRun { root: root.clone(), program: program.clone(), args: rest.cloned().collect() })
}

pub fn requested() -> bool {
    std::env::args_os().nth(1).is_some_and(|arg| arg == CLI_ARG)
}

/// Prépare la commande : racine validée, variables lues au trousseau. Les
/// avertissements partent sur stderr, sans valeur.
fn cli_command(run: &CliRun, home: &Path, store: &dyn Store) -> Result<std::process::Command, String> {
    let root = crate::projects::resolve_root_in(&run.root.to_string_lossy(), home)?;
    let (pairs, warnings) = env_pairs(&declared_in(&root), store);
    for warning in warnings { eprintln!("{warning}"); }
    let mut command = std::process::Command::new(&run.program);
    command.args(&run.args).envs(pairs);
    Ok(command)
}

/// Ne rend la main qu'en cas d'erreur : le programme remplace ce processus.
pub fn run_cli() -> ! {
    let args: Vec<OsString> = std::env::args_os().skip(1).collect();
    let result: Result<(), String> = parse_cli(&args).and_then(|run| {
        let home = crate::projects::home_dir()?;
        let mut command = cli_command(&run, &home, &Keychain)?;
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            let error = command.exec();
            Err(format!("Impossible de lancer {} : {error}", run.program.to_string_lossy()))
        }
        #[cfg(not(unix))]
        {
            let status = command.status().map_err(|error| format!("Impossible de lancer {} : {error}", run.program.to_string_lossy()))?;
            std::process::exit(status.code().unwrap_or(1));
        }
    });
    if let Err(error) = result { eprintln!("{error}"); }
    std::process::exit(127);
}

// ---------------------------------------------------------------- tests

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::collections::HashMap;
    use std::fs;

    #[derive(Default)]
    struct Memory(Mutex<HashMap<String, String>>);

    impl Store for Memory {
        fn get(&self, path: &str) -> Result<Option<String>, String> { Ok(self.0.lock().unwrap().get(path).cloned()) }
        fn set(&self, path: &str, value: &str) -> Result<(), String> {
            self.0.lock().unwrap().insert(path.into(), value.into());
            Ok(())
        }
        fn delete(&self, path: &str) -> Result<(), String> {
            self.0.lock().unwrap().remove(path);
            Ok(())
        }
    }

    fn approve(_: &str) -> Result<(), String> { Ok(()) }
    fn refuse(_: &str) -> Result<(), String> { Err("Déverrouillage annulé.".into()) }

    struct Fixture { _dir: tempfile::TempDir, home: PathBuf, root: PathBuf }

    fn fixture(blok: Value) -> Fixture {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().canonicalize().unwrap();
        let root = home.join("proj");
        fs::create_dir_all(&root).unwrap();
        fs::write(root.join("blok.json"), blok.to_string()).unwrap();
        Fixture { _dir: dir, home, root }
    }

    #[test]
    fn validates_secret_paths() {
        for good in ["telegram/bot", "blok/mcp", "assistant/foo", "a", "a.b_c-d/0/1/2", &"x".repeat(120)] {
            assert!(valid_path(good), "{good}");
        }
        for bad in ["", "Telegram/bot", "a//b", "/a", "a/", "a/b/c/d/e", "a b", "a/../b", "..", ".", "é", &"x".repeat(121), "a\\b"] {
            assert!(!valid_path(bad), "{bad}");
        }
    }

    #[test]
    fn parses_the_blok_json_map_and_refuses_bad_env_names() {
        let config = json!({ "secrets": {
            "TELEGRAM_TOKEN": "telegram/bot", "_X1": "a/b",
            "lower": "a/b", "1ABC": "a/b", "A-B": "a/b", "PATH": "a/b", "DYLD_INSERT_LIBRARIES": "a/b",
            "GOOD_BUT_BAD_PATH": "Bad/Path", "NOT_A_STRING": 3,
        }});
        let mut declared = parse_declared(&config);
        declared.sort_by(|a, b| a.env.cmp(&b.env));
        assert_eq!(declared, vec![
            Declared { env: "TELEGRAM_TOKEN".into(), path: "telegram/bot".into() },
            Declared { env: "_X1".into(), path: "a/b".into() },
        ]);
        assert!(parse_declared(&json!({ "actions": {} })).is_empty());
        assert!(parse_declared(&json!({ "secrets": ["a/b"] })).is_empty());
    }

    #[test]
    fn project_reports_defined_and_missing() {
        let fx = fixture(json!({ "secrets": { "TOKEN": "telegram/bot", "KEY": "blok/mcp" } }));
        let store = Memory::default();
        store.set("telegram/bot", "s3cret").unwrap();
        let mut found = project_in(&fx.root.to_string_lossy(), &fx.home, &store).unwrap();
        found.sort_by(|a, b| a.env.cmp(&b.env));
        assert_eq!(found, vec![
            ProjectSecret { env: "KEY".into(), path: "blok/mcp".into(), defined: false },
            ProjectSecret { env: "TOKEN".into(), path: "telegram/bot".into(), defined: true },
        ]);
        assert!(!serde_json::to_string(&found).unwrap().contains("s3cret"));
        assert!(project_in("/etc", &fx.home, &store).is_err());
    }

    #[test]
    fn injection_returns_pairs_and_skips_missing() {
        let store = Memory::default();
        store.set("telegram/bot", "s3cret").unwrap();
        let declared = vec![
            Declared { env: "TOKEN".into(), path: "telegram/bot".into() },
            Declared { env: "OTHER".into(), path: "missing/one".into() },
        ];
        let (pairs, warnings) = env_pairs(&declared, &store);
        assert_eq!(pairs, vec![("TOKEN".to_string(), "s3cret".to_string())]);
        assert_eq!(warnings.len(), 1);
        assert!(warnings[0].contains("missing/one") && warnings[0].contains("OTHER"));
        assert!(!warnings[0].contains("s3cret"));
    }

    #[test]
    fn used_by_comes_from_projects_json() {
        let fx = fixture(json!({ "secrets": { "TOKEN": "telegram/bot" } }));
        let links = crate::project_mcp::links_path(&fx.home);
        fs::create_dir_all(links.parent().unwrap()).unwrap();
        let root = fx.root.to_string_lossy();
        fs::write(&links, json!({
            "ws1": { "page-a": { "root": root }, "page-b": { "root": root } },
            "ws2": { "page-c": { "root": "/nowhere" } },
        }).to_string()).unwrap();
        let store = Memory::default();
        set_in("telegram/bot", "s3cret", &index_path(&fx.home), &store, approve).unwrap();
        set_in("blok/mcp", "other", &index_path(&fx.home), &store, approve).unwrap();
        let list = list_in(&fx.home);
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].path, "blok/mcp");
        assert!(list[0].used_by.is_empty());
        assert_eq!(list[1].path, "telegram/bot");
        assert_eq!(list[1].used_by, vec![UsedBy { name: "proj".into(), root: root.into_owned() }]);
        let shown = serde_json::to_string(&list).unwrap();
        assert!(!shown.contains("s3cret") && !shown.contains("other\""));
    }

    #[test]
    fn index_never_holds_values() {
        let fx = fixture(json!({}));
        let index = index_path(&fx.home);
        let store = Memory::default();
        set_in("telegram/bot", "s3cret-value", &index, &store, approve).unwrap();
        set_in("telegram/bot", "s3cret-again", &index, &store, approve).unwrap();
        let text = fs::read_to_string(&index).unwrap();
        assert!(!text.contains("s3cret"));
        let entries: Vec<IndexEntry> = serde_json::from_str(&text).unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].path, "telegram/bot");
        assert_eq!(store.get("telegram/bot").unwrap().as_deref(), Some("s3cret-again"));
        delete_in("telegram/bot", &index, &store, approve).unwrap();
        assert!(read_index(&index).is_empty());
        assert_eq!(store.get("telegram/bot").unwrap(), None);
    }

    #[test]
    fn writes_need_presence_and_limits() {
        let fx = fixture(json!({}));
        let index = index_path(&fx.home);
        let store = Memory::default();
        assert!(set_in("a/b", "v", &index, &store, refuse).is_err());
        assert_eq!(store.get("a/b").unwrap(), None);
        assert!(!index.exists());
        assert!(set_in("A/b", "v", &index, &store, approve).is_err());
        assert!(set_in("a/b", "", &index, &store, approve).is_err());
        assert!(set_in("a/b", &"x".repeat(VALUE_LIMIT + 1), &index, &store, approve).is_err());
        assert!(set_in("a/b", &"x".repeat(VALUE_LIMIT), &index, &store, approve).is_ok());
        assert!(delete_in("a/b", &index, &store, refuse).is_err());
        assert!(store.get("a/b").unwrap().is_some());
    }

    #[test]
    fn parses_the_secrets_run_arguments() {
        let os = |items: &[&str]| items.iter().map(OsString::from).collect::<Vec<_>>();
        assert_eq!(parse_cli(&os(&["--secrets-run", "/Users/x/proj", "--", "node", "bot.js", "--flag"])).unwrap(), CliRun {
            root: "/Users/x/proj".into(), program: "node".into(), args: os(&["bot.js", "--flag"]),
        });
        assert_eq!(parse_cli(&os(&["--secrets-run", "/p", "--", "prog"])).unwrap().args, Vec::<OsString>::new());
        for bad in [&["--secrets-run"][..], &["--secrets-run", "/p"], &["--secrets-run", "/p", "prog"],
            &["--secrets-run", "/p", "--"], &["--secrets-run", "--", "prog"], &["--other", "/p", "--", "prog"]] {
            assert!(parse_cli(&os(bad)).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn cli_command_adds_the_declared_variables() {
        let fx = fixture(json!({ "secrets": { "TOKEN": "telegram/bot", "GONE": "missing/x" } }));
        let store = Memory::default();
        store.set("telegram/bot", "s3cret").unwrap();
        let run = CliRun { root: fx.root.clone().into_os_string(), program: "/usr/bin/env".into(), args: vec![] };
        let command = cli_command(&run, &fx.home, &store).unwrap();
        let envs: Vec<_> = command.get_envs().map(|(k, v)| (k.to_owned(), v.map(|v| v.to_owned()))).collect();
        assert_eq!(envs, vec![(OsString::from("TOKEN"), Some(OsString::from("s3cret")))]);
        let outside = CliRun { root: "/etc".into(), program: "/usr/bin/env".into(), args: vec![] };
        assert!(cli_command(&outside, &fx.home, &store).is_err());
    }
}
