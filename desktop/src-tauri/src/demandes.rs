//! Demandes : les « améliore ce projet » que l'assistant exécute en arrière-plan.
//! Contrat : `~/Blok/projets/assistant/relance/DEMANDES.md`. Blok lit les fichiers
//! JSON en lecture seule ; toute écriture passe par la commande `demande`.

use serde::Serialize;
use serde_json::Value;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

#[derive(Serialize, Debug, Clone, PartialEq)]
pub struct Projet { pub nom: String, pub root: String }

#[derive(Serialize, Debug, Clone, PartialEq)]
pub struct Tests { pub ok: bool, pub resume: String }

/// Les champs documentés d'une demande, rien d'autre.
#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Demande {
    pub id: String, pub cree_le: i64, pub maj_le: i64, pub source: String, pub projet: Projet,
    pub agent: String, pub texte: String, pub etat: String, pub branche: Option<String>,
    pub resume: Option<String>, pub fichiers: Vec<String>, pub tests: Option<Tests>,
    pub commit: Option<String>, pub erreur: Option<String>,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
pub struct DemandeDiff { pub text: String, pub truncated: bool }

const LIST_LIMIT: usize = 50;
const FILE_LIMIT: u64 = 256 * 1024;
const TEXT_LIMIT: usize = 4000;
const DIFF_LIMIT: usize = 200 * 1024;
const SUMMARY_LIMIT: usize = 4 * 1024;
const CLI_TIMEOUT: Duration = Duration::from_secs(120);
const STATES: [&str; 6] = ["en_attente", "en_cours", "a_valider", "gardee", "annulee", "echec"];
const AGENTS: [&str; 2] = ["claude", "codex"];
const BAD_ID: &str = "Identifiant de demande invalide.";

pub(crate) fn demandes_dir(home: &Path) -> PathBuf {
    home.join(".local/share/assistant-relance/prive/demandes")
}

/// La seule porte d'écriture : le lien que `relance/demande.py` installe.
pub(crate) fn cli_path(home: &Path) -> PathBuf { home.join(".local/bin/demande") }

/// `AAAAMMJJ-HHMM-xxxx` : huit chiffres, quatre chiffres, quatre `[a-z0-9]`.
pub(crate) fn valid_id(id: &str) -> bool {
    let bytes = id.as_bytes();
    bytes.len() == 18 && bytes[8] == b'-' && bytes[13] == b'-'
        && bytes[..8].iter().chain(&bytes[9..13]).all(u8::is_ascii_digit)
        && bytes[14..].iter().all(|b| b.is_ascii_digit() || b.is_ascii_lowercase())
}

fn text_field(value: &Value, name: &str) -> Option<String> {
    value.get(name).and_then(Value::as_str).map(str::to_string)
}

/// Une demande `version: 1` bien formée, réduite à ses champs documentés.
fn parse(value: &Value) -> Option<Demande> {
    if value.get("version").and_then(Value::as_i64) != Some(1) { return None; }
    let id = text_field(value, "id").filter(|id| valid_id(id))?;
    let etat = text_field(value, "etat").filter(|etat| STATES.contains(&etat.as_str()))?;
    let projet = value.get("projet")?;
    let tests = value.get("tests").and_then(|tests| Some(Tests {
        ok: tests.get("ok")?.as_bool()?,
        resume: text_field(tests, "resume").unwrap_or_default(),
    }));
    Some(Demande {
        id, etat,
        cree_le: value.get("cree_le").and_then(Value::as_i64)?,
        maj_le: value.get("maj_le").and_then(Value::as_i64).unwrap_or_default(),
        source: text_field(value, "source").unwrap_or_default(),
        projet: Projet { nom: text_field(projet, "nom").unwrap_or_default(), root: text_field(projet, "root")? },
        agent: text_field(value, "agent").unwrap_or_default(),
        texte: text_field(value, "texte")?,
        branche: text_field(value, "branche"),
        resume: text_field(value, "resume"),
        fichiers: value.get("fichiers").and_then(Value::as_array)
            .map(|files| files.iter().filter_map(|f| f.as_str().map(str::to_string)).collect()).unwrap_or_default(),
        tests,
        commit: text_field(value, "commit"),
        erreur: text_field(value, "erreur"),
    })
}

/// Le dossier qu'une demande nomme, canonique, `~` compris ; `None` s'il n'existe plus.
fn canonical_root(root: &str, home: &Path) -> Option<PathBuf> {
    let path = match root.strip_prefix("~/") { Some(rest) => home.join(rest), None => PathBuf::from(root) };
    path.canonicalize().ok()
}

/// Lecture seule. Un fichier illisible, trop gros ou d'une autre version est ignoré.
pub(crate) fn list_in(dir: &Path, root: Option<&str>, home: &Path) -> Result<Vec<Demande>, String> {
    let filter = root.map(|root| crate::projects::resolve_root_in(root, home)).transpose()?;
    let Ok(entries) = std::fs::read_dir(dir) else { return Ok(Vec::new()) };
    let mut found: Vec<Demande> = entries.flatten().filter_map(|entry| {
        let path = entry.path();
        if path.extension().is_none_or(|ext| ext != "json") { return None; }
        entry.metadata().ok().filter(|meta| meta.is_file() && meta.len() <= FILE_LIMIT)?;
        let value: Value = serde_json::from_str(&std::fs::read_to_string(&path).ok()?).ok()?;
        parse(&value)
    }).filter(|demande| filter.as_ref().is_none_or(|wanted| {
        canonical_root(&demande.projet.root, home).is_some_and(|root| &root == wanted)
    })).collect();
    found.sort_by(|a, b| b.cree_le.cmp(&a.cree_le).then_with(|| b.id.cmp(&a.id)));
    found.truncate(LIST_LIMIT);
    Ok(found)
}

struct Output { code: Option<i32>, stdout: String, truncated: bool, stderr: String }

/// Lit tout le flux (l'enfant ne bloque jamais) et n'en garde que `limit` octets.
fn drain(mut reader: impl Read + Send + 'static, limit: usize) -> std::thread::JoinHandle<(Vec<u8>, bool)> {
    std::thread::spawn(move || {
        let mut kept = Vec::new();
        let mut buffer = [0u8; 8192];
        let mut truncated = false;
        while let Ok(read) = reader.read(&mut buffer) {
            if read == 0 { break; }
            let room = limit.saturating_sub(kept.len());
            if read > room { truncated = true; }
            kept.extend_from_slice(&buffer[..read.min(room)]);
        }
        (kept, truncated)
    })
}

/// Coupe sur une frontière de caractère.
fn utf8(bytes: Vec<u8>) -> String {
    match String::from_utf8(bytes) {
        Ok(text) => text,
        Err(error) => {
            let valid = error.utf8_error().valid_up_to();
            let mut bytes = error.into_bytes();
            if bytes.len() - valid < 4 { bytes.truncate(valid); }
            String::from_utf8_lossy(&bytes).into_owned()
        }
    }
}

/// Lance la commande sans shell : chaque argument est un élément d'argv.
fn run(cli: &Path, args: &[&str], limit: usize) -> Result<Output, String> {
    if !cli.is_file() {
        return Err(format!("La commande demande est introuvable ({}).", cli.display()));
    }
    let mut command = Command::new(cli);
    command.args(args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    if let Some(path) = crate::child_path() {
        let mut dirs: Vec<PathBuf> = cli.parent().map(Path::to_path_buf).into_iter().collect();
        dirs.extend(std::env::split_paths(&path));
        if let Ok(joined) = std::env::join_paths(dirs) { command.env("PATH", joined); }
    }
    let mut child = command.spawn().map_err(|error| format!("La commande demande n’a pas pu démarrer : {error}"))?;
    let stdout = drain(child.stdout.take().ok_or("Sortie de demande indisponible.")?, limit);
    let stderr = drain(child.stderr.take().ok_or("Sortie de demande indisponible.")?, SUMMARY_LIMIT);
    let deadline = Instant::now() + CLI_TIMEOUT;
    let status = loop {
        match child.try_wait().map_err(|error| error.to_string())? {
            Some(status) => break status,
            None if Instant::now() >= deadline => {
                let _ = child.kill();
                let _ = child.wait();
                return Err("La commande demande ne répond pas.".into());
            }
            None => std::thread::sleep(Duration::from_millis(20)),
        }
    };
    let (out, truncated) = stdout.join().unwrap_or_default();
    let (err, _) = stderr.join().unwrap_or_default();
    Ok(Output { code: status.code(), stdout: utf8(out), truncated, stderr: utf8(err) })
}

fn failure(output: &Output) -> String {
    let said = [output.stderr.trim(), output.stdout.trim()].into_iter().find(|text| !text.is_empty());
    match (said, output.code) {
        (Some(text), _) => text.to_string(),
        (None, Some(code)) => format!("La commande demande a échoué (code {code})."),
        (None, None) => "La commande demande a été interrompue.".into(),
    }
}

fn checked(output: Output) -> Result<Output, String> {
    if output.code == Some(0) { Ok(output) } else { Err(failure(&output)) }
}

pub(crate) fn create_in(cli: &Path, root: &str, agent: &str, texte: &str, home: &Path) -> Result<String, String> {
    let root = crate::projects::resolve_root_in(root, home)?;
    if !AGENTS.contains(&agent) { return Err("Agent inconnu : choisis claude ou codex.".into()); }
    if texte.trim().is_empty() { return Err("Écris ce que l’assistant doit faire.".into()); }
    if texte.chars().count() > TEXT_LIMIT { return Err(format!("Demande trop longue (plus de {TEXT_LIMIT} caractères).")); }
    let name = root.file_name().map(|name| name.to_string_lossy().into_owned()).ok_or("Projet sans nom.")?;
    let output = checked(run(cli, &["-p", &name, "--agent", agent, "--source", "blok", "--", texte], SUMMARY_LIMIT)?)?;
    output.stdout.split(|c: char| !(c.is_ascii_alphanumeric() || c == '-'))
        .find(|token| valid_id(token)).map(str::to_string)
        .ok_or_else(|| "La commande demande n’a pas donné d’identifiant.".into())
}

fn decide(cli: &Path, verb: &str, id: &str) -> Result<String, String> {
    if !valid_id(id) { return Err(BAD_ID.into()); }
    let output = checked(run(cli, &[verb, id], SUMMARY_LIMIT)?)?;
    let said = [output.stdout.trim(), output.stderr.trim()].into_iter().find(|text| !text.is_empty());
    Ok(said.unwrap_or("OK").to_string())
}

pub(crate) fn keep_in(cli: &Path, id: &str) -> Result<String, String> { decide(cli, "garder", id) }
pub(crate) fn cancel_in(cli: &Path, id: &str) -> Result<String, String> { decide(cli, "annuler", id) }

pub(crate) fn diff_in(cli: &Path, id: &str) -> Result<DemandeDiff, String> {
    if !valid_id(id) { return Err(BAD_ID.into()); }
    let output = checked(run(cli, &["voir", id, "--diff"], DIFF_LIMIT)?)?;
    Ok(DemandeDiff { truncated: output.truncated, text: output.stdout })
}

async fn blocking<T: Send + 'static>(work: impl FnOnce(&Path) -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(move || work(&crate::projects::home_dir()?))
        .await.map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn demandes_list(root: Option<String>) -> Result<Vec<Demande>, String> {
    blocking(move |home| list_in(&demandes_dir(home), root.as_deref(), home)).await
}

#[tauri::command]
pub async fn demande_create(root: String, agent: String, texte: String) -> Result<String, String> {
    blocking(move |home| create_in(&cli_path(home), &root, &agent, &texte, home)).await
}

#[tauri::command]
pub async fn demande_keep(id: String) -> Result<String, String> {
    blocking(move |home| keep_in(&cli_path(home), &id)).await
}

#[tauri::command]
pub async fn demande_cancel(id: String) -> Result<String, String> {
    blocking(move |home| cancel_in(&cli_path(home), &id)).await
}

#[tauri::command]
pub async fn demande_diff(id: String) -> Result<DemandeDiff, String> {
    blocking(move |home| diff_in(&cli_path(home), &id)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::fs;

    struct Fixture { _dir: tempfile::TempDir, home: PathBuf, root: PathBuf, dir: PathBuf, cli: PathBuf, log: PathBuf }

    /// Un dossier personnel factice avec un projet `assistant`, un dossier de
    /// demandes et une fausse commande `demande` qui note ses arguments.
    fn fixture(script_body: &str) -> Fixture {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().canonicalize().unwrap();
        let root = home.join("Blok/projets/assistant");
        fs::create_dir_all(&root).unwrap();
        let dir = demandes_dir(&home);
        fs::create_dir_all(&dir).unwrap();
        let log = home.join("argv.log");
        let cli = home.join("fake-demande");
        let script = format!("#!/bin/sh\nfor a in \"$@\"; do printf '%s\\n' \"$a\" >> '{}'; done\n{script_body}\n", log.display());
        fs::write(&cli, script).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&cli, fs::Permissions::from_mode(0o755)).unwrap();
        }
        Fixture { _dir: tmp, home, root, dir, cli, log }
    }

    fn write(dir: &Path, id: &str, value: Value) { fs::write(dir.join(format!("{id}.json")), value.to_string()).unwrap(); }

    fn sample(id: &str, root: &Path, cree_le: i64, etat: &str) -> Value {
        json!({
            "version": 1, "id": id, "cree_le": cree_le, "maj_le": cree_le + 10, "source": "telegram",
            "projet": {"nom": "assistant", "root": root}, "agent": "claude", "texte": "fais X",
            "etat": etat, "branche": format!("demande/{id}"), "worktree": "/secret/worktree",
            "resume": "Fait.", "fichiers": ["a.py"], "tests": {"ok": true, "resume": "3 tests OK"},
            "commit": "a1b2c3d", "erreur": null, "journal": false, "extra": "ne sort jamais"
        })
    }

    fn argv(fx: &Fixture) -> Vec<String> {
        fs::read_to_string(&fx.log).unwrap_or_default().lines().map(str::to_string).collect()
    }

    #[test]
    fn paths_follow_the_contract() {
        let home = Path::new("/Users/x");
        assert_eq!(demandes_dir(home), Path::new("/Users/x/.local/share/assistant-relance/prive/demandes"));
        assert_eq!(cli_path(home), Path::new("/Users/x/.local/bin/demande"));
    }

    #[test]
    fn ids_have_the_documented_shape() {
        assert!(valid_id("20261216-1452-a1b2"));
        for bad in ["", "20261216-1452-A1B2", "2026121-1452-a1b2", "20261216-1452-a1b", "20261216_1452-a1b2",
            "../../etc/passwd", "20261216-1452-a1b2 ", "-20261216-1452-a1b", "20261216-145a-a1b2"] {
            assert!(!valid_id(bad), "{bad:?}");
        }
    }

    #[test]
    fn list_reads_documented_fields_newest_first_and_skips_bad_files() {
        let fx = fixture("");
        write(&fx.dir, "20261216-1000-aaaa", sample("20261216-1000-aaaa", &fx.root, 100, "a_valider"));
        write(&fx.dir, "20261216-1100-bbbb", sample("20261216-1100-bbbb", &fx.root, 200, "en_cours"));
        let mut v2 = sample("20261216-1200-cccc", &fx.root, 300, "en_cours");
        v2["version"] = json!(2);
        write(&fx.dir, "20261216-1200-cccc", v2);
        let mut bad_state = sample("20261216-1300-dddd", &fx.root, 400, "en_cours");
        bad_state["etat"] = json!("perdu");
        write(&fx.dir, "20261216-1300-dddd", bad_state);
        fs::write(fx.dir.join("20261216-1400-eeee.json"), "{ pas du json").unwrap();
        fs::write(fx.dir.join("notes.txt"), "rien").unwrap();
        let listed = list_in(&fx.dir, None, &fx.home).unwrap();
        let ids: Vec<&str> = listed.iter().map(|d| d.id.as_str()).collect();
        assert_eq!(ids, vec!["20261216-1100-bbbb", "20261216-1000-aaaa"]);
        let first = &listed[1];
        assert_eq!(first.etat, "a_valider");
        assert_eq!(first.tests, Some(Tests { ok: true, resume: "3 tests OK".into() }));
        assert_eq!(first.fichiers, vec!["a.py".to_string()]);
        assert_eq!(first.commit.as_deref(), Some("a1b2c3d"));
        let text = serde_json::to_string(&listed).unwrap();
        assert!(!text.contains("worktree") && !text.contains("ne sort jamais") && !text.contains("journal"), "{text}");
        assert!(text.contains("\"creeLe\":100"), "{text}");
    }

    #[test]
    fn list_filters_by_canonical_root_and_caps_at_fifty() {
        let fx = fixture("");
        let other = fx.home.join("autre");
        fs::create_dir_all(&other).unwrap();
        for n in 0..60 {
            let id = format!("20261216-{:04}-aaaa", n);
            write(&fx.dir, &id, sample(&id, &fx.root, n, "gardee"));
        }
        write(&fx.dir, "20261217-0000-zzzz", sample("20261217-0000-zzzz", &other, 999, "en_attente"));
        // Un projet nommé avec ~ ou un chemin non canonique désigne le même dossier.
        let mut tilde = sample("20261217-0001-yyyy", &fx.root, 998, "en_attente");
        tilde["projet"]["root"] = json!(format!("{}/Blok/projets/../projets/assistant", fx.home.display()));
        write(&fx.dir, "20261217-0001-yyyy", tilde);
        let all = list_in(&fx.dir, None, &fx.home).unwrap();
        assert_eq!(all.len(), 50);
        assert_eq!(all[0].id, "20261217-0000-zzzz");
        let mine = list_in(&fx.dir, Some("~/Blok/projets/assistant"), &fx.home).unwrap();
        assert_eq!(mine.len(), 50);
        assert_eq!(mine[0].id, "20261217-0001-yyyy");
        assert!(mine.iter().all(|d| d.id != "20261217-0000-zzzz"));
        assert!(list_in(&fx.dir, Some("/"), &fx.home).is_err());
    }

    #[test]
    fn list_of_a_missing_folder_is_empty() {
        let fx = fixture("");
        assert_eq!(list_in(&fx.home.join("nope"), None, &fx.home).unwrap(), vec![]);
    }

    #[test]
    fn create_runs_the_cli_without_a_shell_and_returns_the_id() {
        let fx = fixture("echo 'Demande créée : 20261216-1452-a1b2'");
        let texte = "fais que ça marche; rm -rf / $(whoami) \"--agent\"";
        let id = create_in(&fx.cli, "~/Blok/projets/assistant", "codex", texte, &fx.home).unwrap();
        assert_eq!(id, "20261216-1452-a1b2");
        assert_eq!(argv(&fx), vec!["-p", "assistant", "--agent", "codex", "--source", "blok", "--", texte]);
    }

    #[test]
    fn create_validates_before_running() {
        let fx = fixture("echo 20261216-1452-a1b2");
        let root = fx.root.to_string_lossy().into_owned();
        assert!(create_in(&fx.cli, &root, "gpt", "x", &fx.home).is_err());
        assert!(create_in(&fx.cli, &root, "claude", "   ", &fx.home).is_err());
        assert!(create_in(&fx.cli, &root, "claude", &"é".repeat(4001), &fx.home).is_err());
        assert!(create_in(&fx.cli, &"é".repeat(1), "claude", "x", &fx.home).is_err());
        assert!(create_in(&fx.cli, "/", "claude", "x", &fx.home).is_err());
        assert!(argv(&fx).is_empty());
        assert!(create_in(&fx.cli, &root, "claude", &"é".repeat(4000), &fx.home).is_ok());
    }

    #[test]
    fn create_reports_cli_failures() {
        let fx = fixture("echo 'projet inconnu' >&2; exit 3");
        let error = create_in(&fx.cli, "~/Blok/projets/assistant", "claude", "x", &fx.home).unwrap_err();
        assert!(error.contains("projet inconnu"), "{error}");
        let silent = fixture("echo ok");
        assert!(create_in(&silent.cli, "~/Blok/projets/assistant", "claude", "x", &silent.home).is_err());
        let missing = create_in(&fx.home.join("absent"), "~/Blok/projets/assistant", "claude", "x", &fx.home).unwrap_err();
        assert!(missing.contains("introuvable"), "{missing}");
    }

    #[test]
    fn keep_and_cancel_pass_the_id_and_summarize() {
        let fx = fixture("echo \"$1 fait\"");
        assert_eq!(keep_in(&fx.cli, "20261216-1452-a1b2").unwrap(), "garder fait");
        assert_eq!(cancel_in(&fx.cli, "20261216-1452-a1b2").unwrap(), "annuler fait");
        assert_eq!(argv(&fx), vec!["garder", "20261216-1452-a1b2", "annuler", "20261216-1452-a1b2"]);
        assert!(keep_in(&fx.cli, "--help").is_err());
        assert!(cancel_in(&fx.cli, "../x").is_err());
        assert_eq!(argv(&fx).len(), 4);
        let failing = fixture("echo 'conflit de fusion' >&2; exit 1");
        assert!(keep_in(&failing.cli, "20261216-1452-a1b2").unwrap_err().contains("conflit"));
    }

    #[test]
    fn diff_is_capped() {
        let fx = fixture("echo 'diff --git a/x b/x'; head -c 300000 /dev/zero | tr '\\0' 'a'");
        let diff = diff_in(&fx.cli, "20261216-1452-a1b2").unwrap();
        assert!(diff.truncated);
        assert!(diff.text.starts_with("diff --git"));
        assert!(diff.text.len() <= 200 * 1024);
        assert_eq!(argv(&fx), vec!["voir", "20261216-1452-a1b2", "--diff"]);
        let small = fixture("echo '+ligne'");
        assert_eq!(diff_in(&small.cli, "20261216-1452-a1b2").unwrap(), DemandeDiff { text: "+ligne\n".into(), truncated: false });
        assert!(diff_in(&small.cli, "x").is_err());
    }
}
