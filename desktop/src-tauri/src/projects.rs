//! Projects: a local folder linked to a Blok page and shown in the Atelier.

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tauri::ipc::Channel;

#[derive(serde::Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Commit { pub id: String, pub summary: String, pub author: String, pub time: i64 }

#[derive(serde::Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Change { pub path: String, pub status: &'static str }

#[derive(serde::Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ProjectInfo {
    pub root: String, pub name: String, pub is_git: bool, pub branch: Option<String>,
    pub head: Option<Commit>, pub changed: Vec<Change>, pub config: Option<String>,
}

#[derive(serde::Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Entry { pub path: String, pub kind: &'static str, pub size: u64 }

#[derive(serde::Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct TreeResult { pub entries: Vec<Entry>, pub truncated: bool }

#[derive(serde::Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct FileContent { pub path: String, pub size: u64, pub binary: bool, pub text: Option<String>, pub too_large: bool }

#[derive(serde::Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct FileDiff { pub path: String, pub before: Option<String>, pub after: Option<String>, pub binary: bool, pub too_large: bool }

#[derive(serde::Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Action { pub name: String, pub command: String, pub source: &'static str }

const TEXT_LIMIT: u64 = 1024 * 1024;
pub(crate) const CONFIG_LIMIT: u64 = 64 * 1024;
const TREE_LIMIT: usize = 5000;
const CHANGES_LIMIT: usize = 5000;
/// Never listed: heavy, generated, or git's own.
const SKIPPED: [&str; 6] = [".git", "node_modules", ".venv", "__pycache__", "target", "dist"];
/// Folders of the home directory a project may never be opened in.
const PROTECTED: [&str; 5] = ["Library", ".ssh", ".gnupg", ".aws", ".config"];

const OUTSIDE: &str = "Ce chemin sort du projet.";

pub(crate) fn home_dir() -> Result<PathBuf, String> {
    std::env::var_os("HOME").filter(|home| !home.is_empty())
        .and_then(|home| PathBuf::from(home).canonicalize().ok())
        .ok_or_else(|| "Dossier personnel introuvable.".to_string())
}

/// The project folder, canonical. It must sit strictly inside `home`, out of
/// the folders that hold keys and app data.
pub(crate) fn resolve_root_in(root: &str, home: &Path) -> Result<PathBuf, String> {
    let raw = root.trim();
    let expanded = match raw.strip_prefix("~/") {
        Some(rest) => home.join(rest),
        None if raw == "~" => home.to_path_buf(),
        None => PathBuf::from(raw),
    };
    if !expanded.is_absolute() { return Err("Le dossier du projet doit être un chemin absolu.".into()); }
    let canonical = expanded.canonicalize().map_err(|_| "Ce dossier n’existe pas.".to_string())?;
    if !canonical.is_dir() { return Err("Ce chemin n’est pas un dossier.".into()); }
    let inside = canonical.strip_prefix(home).ok().filter(|rest| !rest.as_os_str().is_empty())
        .ok_or_else(|| "Le projet doit être un dossier de ton dossier personnel.".to_string())?;
    let first = inside.components().next().map(|part| part.as_os_str().to_string_lossy().to_lowercase()).unwrap_or_default();
    if PROTECTED.iter().any(|name| name.to_lowercase() == first) {
        return Err("Ce dossier est protégé.".into());
    }
    Ok(canonical)
}

/// The repository whose working tree is exactly `root`, if any.
pub(crate) fn open_repo(root: &Path) -> Option<git2::Repository> {
    let repo = git2::Repository::open(root).ok()?;
    let workdir = repo.workdir()?.canonicalize().ok()?;
    (workdir == root).then_some(repo)
}

pub(crate) fn is_ignored(repo: &git2::Repository, relative: &str) -> bool {
    // Fails closed: a path git cannot judge is treated as private.
    repo.is_path_ignored(relative).unwrap_or(true)
}

pub(crate) fn has_git_part(path: &Path) -> bool {
    path.components().any(|part| part.as_os_str().eq_ignore_ascii_case(".git"))
}

fn slash_path(path: &Path) -> String {
    path.components().map(|part| part.as_os_str().to_string_lossy()).collect::<Vec<_>>().join("/")
}

/// A path the frontend names inside `root` (canonical): relative, no `..`,
/// still inside once symlinks are resolved, never in `.git`, never ignored.
/// Returns the absolute path and the canonical relative one. The file itself
/// may be missing (a deleted file still has a diff).
fn resolve_path(root: &Path, path: &str) -> Result<(PathBuf, String), String> {
    use std::path::Component;
    let requested = Path::new(path);
    if path.trim().is_empty() || requested.is_absolute() { return Err("Chemin invalide.".into()); }
    let mut parts = PathBuf::new();
    for part in requested.components() {
        match part {
            Component::Normal(name) => parts.push(name),
            Component::CurDir => {}
            _ => return Err(OUTSIDE.into()),
        }
    }
    if parts.as_os_str().is_empty() { return Err("Chemin invalide.".into()); }
    if has_git_part(&parts) { return Err("Le dossier .git n’est pas accessible.".into()); }
    // Canonicalize the deepest part that exists, then put the rest back.
    let mut probe = root.join(&parts);
    let mut missing = Vec::new();
    let mut full = loop {
        match probe.canonicalize() {
            Ok(found) => break found,
            Err(_) => {
                missing.push(probe.file_name().ok_or(OUTSIDE)?.to_owned());
                if !probe.pop() { return Err(OUTSIDE.into()); }
            }
        }
    };
    for name in missing.into_iter().rev() { full.push(name); }
    let inside = full.strip_prefix(root).map_err(|_| OUTSIDE.to_string())?;
    if inside.as_os_str().is_empty() { return Err("Chemin invalide.".into()); }
    if has_git_part(inside) { return Err("Le dossier .git n’est pas accessible.".into()); }
    let relative = slash_path(inside);
    if let Some(repo) = open_repo(root) {
        if is_ignored(&repo, &relative) || is_ignored(&repo, &slash_path(&parts)) {
            return Err("Ce fichier est ignoré par git.".into());
        }
    }
    Ok((full, relative))
}

pub(crate) fn read_project_file(root: &Path, name: &str, limit: u64) -> Option<String> {
    let (path, _) = resolve_path(root, name).ok()?;
    let meta = std::fs::metadata(&path).ok()?;
    if !meta.is_file() || meta.len() > limit { return None; }
    std::fs::read_to_string(path).ok()
}

/// Text when the bytes are UTF-8 without a NUL; otherwise binary.
fn decode(bytes: Vec<u8>) -> (bool, Option<String>) {
    if bytes[..bytes.len().min(8000)].contains(&0) { return (true, None); }
    match String::from_utf8(bytes) {
        Ok(text) => (false, Some(text)),
        Err(_) => (true, None),
    }
}

pub(crate) fn git_error(error: git2::Error) -> String {
    format!("Git n’a pas pu lire ce dépôt : {}", error.message())
}

fn commit_of(commit: &git2::Commit) -> Commit {
    Commit {
        id: commit.id().to_string().chars().take(7).collect(),
        summary: commit.summary().unwrap_or_default().to_string(),
        author: commit.author().name().unwrap_or_default().to_string(),
        time: commit.time().seconds(),
    }
}

fn branch_of(repo: &git2::Repository) -> Option<String> {
    let head = repo.find_reference("HEAD").ok()?;
    let target = head.symbolic_target()?;
    Some(target.strip_prefix("refs/heads/").unwrap_or(target).to_string())
}

fn changes_of(repo: &git2::Repository) -> Result<Vec<Change>, String> {
    use git2::Status;
    let mut options = git2::StatusOptions::new();
    options.include_untracked(true).recurse_untracked_dirs(true).include_ignored(false)
        .renames_head_to_index(true).renames_index_to_workdir(true);
    let statuses = repo.statuses(Some(&mut options)).map_err(git_error)?;
    let mut changes = Vec::new();
    for entry in statuses.iter().take(CHANGES_LIMIT) {
        let status = entry.status();
        let code = if status.contains(Status::INDEX_NEW) { "A" }
            else if status.contains(Status::WT_NEW) { "?" }
            else if status.intersects(Status::INDEX_DELETED | Status::WT_DELETED) { "D" }
            else if status.intersects(Status::INDEX_RENAMED | Status::WT_RENAMED) { "R" }
            else if status.intersects(Status::INDEX_MODIFIED | Status::WT_MODIFIED | Status::INDEX_TYPECHANGE
                | Status::WT_TYPECHANGE | Status::CONFLICTED) { "M" }
            else { continue };
        let renamed = entry.index_to_workdir().or_else(|| entry.head_to_index())
            .and_then(|delta| delta.new_file().path().map(slash_path));
        let path = if code == "R" { renamed } else { None }
            .or_else(|| entry.path().map(str::to_string));
        if let Some(path) = path { changes.push(Change { path, status: code }); }
    }
    Ok(changes)
}

pub(crate) fn inspect_in(root: &str, home: &Path) -> Result<ProjectInfo, String> {
    let root = resolve_root_in(root, home)?;
    let name = root.file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_default();
    let config = read_project_file(&root, "blok.json", CONFIG_LIMIT);
    let (is_git, branch, head, changed) = match open_repo(&root) {
        Some(repo) => {
            let head = repo.head().ok().and_then(|head| head.peel_to_commit().ok()).map(|commit| commit_of(&commit));
            (true, branch_of(&repo), head, changes_of(&repo)?)
        }
        None => (false, None, None, Vec::new()),
    };
    Ok(ProjectInfo { root: root.to_string_lossy().into_owned(), name, is_git, branch, head, changed, config })
}

/// Depth-first, directories before files, by name. Returns true once the cap is hit.
fn walk(root: &Path, dir: &Path, prefix: &str, repo: Option<&git2::Repository>, out: &mut Vec<Entry>) -> bool {
    let Ok(listing) = std::fs::read_dir(dir) else { return false };
    let mut items: Vec<(String, bool, u64, PathBuf)> = Vec::new();
    for item in listing.flatten() {
        let Ok(name) = item.file_name().into_string() else { continue };
        if SKIPPED.contains(&name.as_str()) { continue; }
        let path = item.path();
        let Ok(meta) = std::fs::symlink_metadata(&path) else { continue };
        let (is_dir, size) = if meta.file_type().is_symlink() {
            // Shown only when it lands on a file of the project.
            match path.canonicalize() {
                Ok(target) if target.starts_with(root) && target.is_file() =>
                    (false, std::fs::metadata(&target).map(|m| m.len()).unwrap_or(0)),
                _ => continue,
            }
        } else if meta.is_dir() { (true, 0) } else { (false, meta.len()) };
        let relative = if prefix.is_empty() { name.clone() } else { format!("{prefix}/{name}") };
        if repo.is_some_and(|repo| is_ignored(repo, &relative)) { continue; }
        items.push((relative, is_dir, size, path));
    }
    items.sort_by(|a, b| b.1.cmp(&a.1)
        .then_with(|| a.0.to_lowercase().cmp(&b.0.to_lowercase()))
        .then_with(|| a.0.cmp(&b.0)));
    for (relative, is_dir, size, path) in items {
        if out.len() >= TREE_LIMIT { return true; }
        out.push(Entry { path: relative.clone(), kind: if is_dir { "dir" } else { "file" }, size });
        if is_dir && walk(root, &path, &relative, repo, out) { return true; }
    }
    false
}

pub(crate) fn tree_in(root: &str, home: &Path) -> Result<TreeResult, String> {
    let root = resolve_root_in(root, home)?;
    let repo = open_repo(&root);
    let mut entries = Vec::new();
    let truncated = walk(&root, &root, "", repo.as_ref(), &mut entries);
    Ok(TreeResult { entries, truncated })
}

pub(crate) fn read_in(root: &str, path: &str, home: &Path) -> Result<FileContent, String> {
    let root = resolve_root_in(root, home)?;
    let (full, relative) = resolve_path(&root, path)?;
    let meta = std::fs::metadata(&full).map_err(|_| "Ce fichier n’existe pas.".to_string())?;
    if !meta.is_file() { return Err("Ce chemin n’est pas un fichier.".into()); }
    let size = meta.len();
    if size > TEXT_LIMIT {
        let mut head = vec![0u8; 8000];
        let read = std::fs::File::open(&full).and_then(|mut file| file.read(&mut head)).unwrap_or(0);
        return Ok(FileContent { path: relative, size, binary: head[..read].contains(&0), text: None, too_large: true });
    }
    let bytes = std::fs::read(&full).map_err(|_| "Ce fichier n’est pas lisible.".to_string())?;
    let (binary, text) = decode(bytes);
    Ok(FileContent { path: relative, size, binary, text, too_large: false })
}

pub(crate) fn diff_in(root: &str, path: &str, home: &Path) -> Result<FileDiff, String> {
    let root = resolve_root_in(root, home)?;
    let (full, relative) = resolve_path(&root, path)?;
    let (mut binary, mut too_large) = (false, false);
    let after = match std::fs::metadata(&full) {
        Ok(meta) if !meta.is_file() => return Err("Ce chemin n’est pas un fichier.".into()),
        Ok(meta) if meta.len() > TEXT_LIMIT => { too_large = true; None }
        Ok(_) => {
            let (is_binary, text) = decode(std::fs::read(&full).map_err(|_| "Ce fichier n’est pas lisible.".to_string())?);
            binary |= is_binary;
            text
        }
        Err(_) => None,
    };
    let mut in_head = false;
    let before = open_repo(&root).and_then(|repo| {
        let tree = repo.head().ok()?.peel_to_tree().ok()?;
        let entry = tree.get_path(Path::new(&relative)).ok()?;
        let blob = repo.find_blob(entry.id()).ok()?;
        in_head = true;
        if blob.size() as u64 > TEXT_LIMIT { too_large = true; return None; }
        let (is_binary, text) = decode(blob.content().to_vec());
        binary |= is_binary;
        text
    });
    if !in_head && !full.exists() { return Err("Ce fichier n’existe pas.".into()); }
    Ok(FileDiff { path: relative, before, after, binary, too_large })
}

pub(crate) fn log_in(root: &str, limit: Option<u32>, home: &Path) -> Result<Vec<Commit>, String> {
    let root = resolve_root_in(root, home)?;
    let limit = limit.unwrap_or(30).clamp(1, 200) as usize;
    let Some(repo) = open_repo(&root) else { return Ok(Vec::new()) };
    let mut walk = repo.revwalk().map_err(git_error)?;
    if walk.push_head().is_err() { return Ok(Vec::new()); }
    walk.set_sorting(git2::Sort::TIME).map_err(git_error)?;
    Ok(walk.flatten().take(limit).filter_map(|id| repo.find_commit(id).ok()).map(|commit| commit_of(&commit)).collect())
}

fn usable_name(name: &str) -> bool {
    !name.trim().is_empty() && name.chars().count() <= 100 && !name.chars().any(char::is_control)
}

fn shell_quote(text: &str) -> String {
    format!("'{}'", text.replace('\'', "'\\''"))
}

pub(crate) fn actions_of(root: &Path) -> Vec<Action> {
    let mut actions: Vec<Action> = Vec::new();
    let parse = |name: &str, limit: u64| read_project_file(root, name, limit)
        .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok());
    if let Some(map) = parse("blok.json", CONFIG_LIMIT).as_ref().and_then(|v| v.get("actions")).and_then(|v| v.as_object()) {
        for (name, command) in map {
            let Some(command) = command.as_str() else { continue };
            if usable_name(name) && !command.trim().is_empty() {
                actions.push(Action { name: name.clone(), command: command.to_string(), source: "blok.json" });
            }
        }
    }
    if let Some(map) = parse("package.json", TEXT_LIMIT).as_ref().and_then(|v| v.get("scripts")).and_then(|v| v.as_object()) {
        for (name, script) in map {
            if !script.is_string() || !usable_name(name) || actions.iter().any(|action| &action.name == name) { continue; }
            actions.push(Action { name: name.clone(), command: format!("npm run {}", shell_quote(name)), source: "package.json" });
        }
    }
    actions
}

fn actions_in(root: &str, home: &Path) -> Result<Vec<Action>, String> {
    Ok(actions_of(&resolve_root_in(root, home)?))
}

/// The action by NAME, as the project declares it. A command never comes from the caller.
fn find_action_in(root: &str, name: &str, home: &Path) -> Result<(PathBuf, Action), String> {
    let root = resolve_root_in(root, home)?;
    let action = actions_of(&root).into_iter().find(|action| action.name == name)
        .ok_or_else(|| "Cette action n’existe pas dans le projet.".to_string())?;
    Ok((root, action))
}

/// A folder of `~/Blok/projets` that looks like a project.
#[derive(serde::Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Discovered { pub root: String, pub name: String, pub page_id: Option<String> }

const PROJECTS_DIR: &str = "Blok/projets";
const DISCOVER_LIMIT: usize = 200;

/// The page a project names in its `blok.json` (`"page": "<id>"`), when it looks like an id.
fn page_of(root: &Path) -> Option<String> {
    let text = read_project_file(root, "blok.json", CONFIG_LIMIT)?;
    let value: serde_json::Value = serde_json::from_str(&text).ok()?;
    let page = value.get("page")?.as_str()?.trim();
    let valid = (8..=64).contains(&page.len()) && page.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    valid.then(|| page.to_string())
}

/// Direct subfolders of `~/Blok/projets` that are git repositories or carry a
/// `blok.json` or an `AGENTS.md`. A missing folder gives an empty list.
pub(crate) fn discover_in(home: &Path) -> Vec<Discovered> {
    let Ok(listing) = std::fs::read_dir(home.join(PROJECTS_DIR)) else { return Vec::new() };
    let mut found = Vec::new();
    for item in listing.flatten() {
        let Ok(name) = item.file_name().into_string() else { continue };
        if name.starts_with('.') { continue; }
        let Ok(root) = resolve_root_in(&item.path().to_string_lossy(), home) else { continue };
        let is_project = open_repo(&root).is_some()
            || ["blok.json", "AGENTS.md"].iter().any(|file| std::fs::symlink_metadata(root.join(file)).is_ok_and(|meta| meta.is_file()));
        if !is_project { continue; }
        let page_id = page_of(&root);
        found.push(Discovered { root: root.to_string_lossy().into_owned(), name, page_id });
    }
    found.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()).then_with(|| a.name.cmp(&b.name)));
    found.truncate(DISCOVER_LIMIT);
    found
}

// ---------------------------------------------------------------- commands

async fn blocking<T: Send + 'static>(work: impl FnOnce(&Path) -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(move || work(&home_dir()?))
        .await.map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn projects_discover() -> Result<Vec<Discovered>, String> {
    blocking(|home| Ok(discover_in(home))).await
}

#[tauri::command]
pub async fn project_inspect(root: String) -> Result<ProjectInfo, String> {
    blocking(move |home| inspect_in(&root, home)).await
}

#[tauri::command]
pub async fn project_tree(root: String) -> Result<TreeResult, String> {
    blocking(move |home| tree_in(&root, home)).await
}

#[tauri::command]
pub async fn project_read(root: String, path: String) -> Result<FileContent, String> {
    blocking(move |home| read_in(&root, &path, home)).await
}

#[tauri::command]
pub async fn project_diff(root: String, path: String) -> Result<FileDiff, String> {
    blocking(move |home| diff_in(&root, &path, home)).await
}

#[tauri::command]
pub async fn project_log(root: String, limit: Option<u32>) -> Result<Vec<Commit>, String> {
    blocking(move |home| log_in(&root, limit, home)).await
}

#[tauri::command]
pub async fn project_actions(root: String) -> Result<Vec<Action>, String> {
    blocking(move |home| actions_in(&root, home)).await
}

#[derive(serde::Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct RunEvent { pub kind: &'static str, pub text: Option<String>, pub code: Option<i32> }

/// Running actions: run id -> process (group) id.
#[derive(Default)]
pub struct ProjectRuns(Arc<Mutex<HashMap<String, u32>>>);

fn new_run_id() -> String {
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    format!("run-{nanos:x}-{}", COUNTER.fetch_add(1, Ordering::SeqCst))
}

fn shell_command(command: &str) -> Command {
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        let shell = if Path::new("/bin/zsh").exists() { "/bin/zsh" } else { "/bin/sh" };
        let mut shell = Command::new(shell);
        shell.arg("-lc").arg(command);
        // Its own process group, so a cancel reaches npm, node and the rest.
        shell.process_group(0);
        shell
    }
    #[cfg(not(unix))]
    {
        let mut shell = Command::new("cmd");
        shell.arg("/C").arg(command);
        shell
    }
}

fn stream(reader: impl Read + Send + 'static, kind: &'static str, channel: Channel<RunEvent>) -> std::thread::JoinHandle<()> {
    std::thread::spawn(move || {
        let mut reader = BufReader::new(reader);
        let mut line = Vec::new();
        loop {
            line.clear();
            match reader.read_until(b'\n', &mut line) {
                Ok(0) | Err(_) => break,
                Ok(_) => {
                    while matches!(line.last(), Some(b'\n' | b'\r')) { line.pop(); }
                    let text = String::from_utf8_lossy(&line).into_owned();
                    let _ = channel.send(RunEvent { kind, text: Some(text), code: None });
                }
            }
        }
    })
}

fn start_run(cwd: &Path, command: &str, channel: Channel<RunEvent>, registry: Arc<Mutex<HashMap<String, u32>>>) -> Result<String, String> {
    let mut shell = shell_command(command);
    shell.current_dir(cwd).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    if let Some(path) = crate::child_path() { shell.env("PATH", path); }
    // Secrets the project declares in blok.json; a missing one is a warning line, never a failure.
    let (secrets, warnings) = crate::secrets::env_for_root(cwd);
    shell.envs(secrets);
    for warning in warnings { let _ = channel.send(RunEvent { kind: "stderr", text: Some(warning), code: None }); }
    let mut child = shell.spawn().map_err(|error| format!("Impossible de lancer l’action : {error}"))?;
    let id = new_run_id();
    registry.lock().map_err(|error| error.to_string())?.insert(id.clone(), child.id());
    let stdout = child.stdout.take().ok_or("Sortie de l’action indisponible.")?;
    let stderr = child.stderr.take().ok_or("Sortie d’erreur de l’action indisponible.")?;
    let out = stream(stdout, "stdout", channel.clone());
    let err = stream(stderr, "stderr", channel.clone());
    let run_id = id.clone();
    std::thread::spawn(move || {
        let status = child.wait();
        let _ = out.join();
        let _ = err.join();
        if let Ok(mut active) = registry.lock() { active.remove(&run_id); }
        // No code when a signal ended it (a cancel).
        let code = status.ok().and_then(|status| status.code());
        let _ = channel.send(RunEvent { kind: "exit", text: None, code });
    });
    Ok(id)
}

#[tauri::command]
pub async fn project_run(root: String, action: String, on_output: Channel<RunEvent>, runs: tauri::State<'_, ProjectRuns>) -> Result<String, String> {
    let registry = Arc::clone(&runs.0);
    blocking(move |home| {
        let (cwd, action) = find_action_in(&root, &action, home)?;
        start_run(&cwd, &action.command, on_output, registry)
    }).await
}

#[cfg(unix)]
fn signal_group(pid: u32, signal: i32) -> bool {
    let Ok(pid) = i32::try_from(pid) else { return false };
    // SAFETY: kill(2) with a negative pid signals that process group; no memory is touched.
    unsafe { libc::kill(-pid, signal) == 0 }
}

#[tauri::command]
pub fn project_cancel(run_id: String, runs: tauri::State<'_, ProjectRuns>) -> Result<bool, String> {
    let Some(pid) = runs.0.lock().map_err(|error| error.to_string())?.get(&run_id).copied() else { return Ok(false) };
    #[cfg(unix)]
    {
        let sent = signal_group(pid, libc::SIGTERM);
        let registry = Arc::clone(&runs.0);
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_secs(3));
            let still = registry.lock().map(|active| active.get(&run_id) == Some(&pid)).unwrap_or(false);
            if still { signal_group(pid, libc::SIGKILL); }
        });
        Ok(sent)
    }
    #[cfg(not(unix))]
    {
        let killed = Command::new("taskkill").args(["/T", "/F", "/PID", &pid.to_string()]).status();
        Ok(killed.is_ok_and(|status| status.success()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    struct Fixture { _dir: tempfile::TempDir, home: PathBuf, root: PathBuf }

    impl Fixture {
        fn root_arg(&self) -> String { self.root.to_string_lossy().into_owned() }
    }

    /// A fake home with a project folder `proj` in it.
    fn fixture() -> Fixture {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().canonicalize().unwrap();
        let root = home.join("proj");
        fs::create_dir_all(&root).unwrap();
        Fixture { _dir: dir, home, root }
    }

    fn commit_all(repo: &git2::Repository, message: &str) {
        let mut index = repo.index().unwrap();
        index.add_all(["*"], git2::IndexAddOption::DEFAULT, None).unwrap();
        index.update_all(["*"], None).unwrap();
        index.write().unwrap();
        let tree = repo.find_tree(index.write_tree().unwrap()).unwrap();
        let who = git2::Signature::now("Ada", "ada@example.test").unwrap();
        let parent = repo.head().ok().and_then(|head| head.peel_to_commit().ok());
        let parents: Vec<&git2::Commit> = parent.iter().collect();
        repo.commit(Some("HEAD"), &who, &who, message, &tree, &parents).unwrap();
    }

    /// A git project with a commit: a.txt, src/lib.rs, .gitignore (ignores .env and secret/).
    fn git_fixture() -> (Fixture, git2::Repository) {
        let fx = fixture();
        let repo = git2::Repository::init(&fx.root).unwrap();
        fs::write(fx.root.join("a.txt"), "one\n").unwrap();
        fs::create_dir_all(fx.root.join("src")).unwrap();
        fs::write(fx.root.join("src/lib.rs"), "fn main() {}\n").unwrap();
        fs::write(fx.root.join(".gitignore"), ".env\nsecret/\n").unwrap();
        commit_all(&repo, "First commit");
        fs::write(fx.root.join(".env"), "TOKEN=abc").unwrap();
        fs::create_dir_all(fx.root.join("secret")).unwrap();
        fs::write(fx.root.join("secret/data.txt"), "private").unwrap();
        (fx, repo)
    }

    #[test]
    fn root_must_be_strictly_inside_home() {
        let fx = fixture();
        assert_eq!(resolve_root_in(&fx.root_arg(), &fx.home).unwrap(), fx.root);
        assert_eq!(resolve_root_in("~/proj", &fx.home).unwrap(), fx.root);
        assert!(resolve_root_in(&fx.home.to_string_lossy(), &fx.home).is_err());
        assert!(resolve_root_in("~/", &fx.home).is_err());
        assert!(resolve_root_in("/", &fx.home).is_err());
        assert!(resolve_root_in("proj", &fx.home).is_err());
        assert!(resolve_root_in("~/missing", &fx.home).is_err());
        fs::write(fx.home.join("file.txt"), "x").unwrap();
        assert!(resolve_root_in("~/file.txt", &fx.home).is_err());
    }

    #[test]
    fn root_refuses_sensitive_folders() {
        let fx = fixture();
        for name in ["Library/Thing", ".ssh", ".gnupg/x", ".aws", ".config/app"] {
            fs::create_dir_all(fx.home.join(name)).unwrap();
            assert!(resolve_root_in(&format!("~/{name}"), &fx.home).is_err(), "{name}");
        }
    }

    #[test]
    fn root_refuses_a_symlink_out_of_home() {
        let fx = fixture();
        let outside = tempfile::tempdir().unwrap();
        std::os::unix::fs::symlink(outside.path(), fx.home.join("link")).unwrap();
        assert!(resolve_root_in("~/link", &fx.home).is_err());
    }

    #[test]
    fn path_escape_is_refused() {
        let (fx, _repo) = git_fixture();
        let root = &fx.root;
        assert!(resolve_path(root, "a.txt").is_ok());
        assert_eq!(resolve_path(root, "src/lib.rs").unwrap().1, "src/lib.rs");
        assert!(resolve_path(root, "../x").is_err());
        assert!(resolve_path(root, "src/../../x").is_err());
        assert!(resolve_path(root, "").is_err());
        assert!(resolve_path(root, &root.join("a.txt").to_string_lossy()).is_err());
        assert!(resolve_path(root, "/etc/passwd").is_err());
        let outside = tempfile::tempdir().unwrap();
        fs::write(outside.path().join("x.txt"), "outside").unwrap();
        std::os::unix::fs::symlink(outside.path().join("x.txt"), root.join("out.txt")).unwrap();
        std::os::unix::fs::symlink(outside.path(), root.join("outdir")).unwrap();
        assert!(resolve_path(root, "out.txt").is_err());
        assert!(resolve_path(root, "outdir/x.txt").is_err());
        assert!(read_in(&fx.root_arg(), "out.txt", &fx.home).is_err());
    }

    #[test]
    fn git_folder_is_refused() {
        let (fx, _repo) = git_fixture();
        assert!(resolve_path(&fx.root, ".git/config").is_err());
        assert!(resolve_path(&fx.root, ".git").is_err());
        assert!(resolve_path(&fx.root, "src/.git/x").is_err());
        assert!(read_in(&fx.root_arg(), ".git/HEAD", &fx.home).is_err());
    }

    #[test]
    fn ignored_files_are_refused() {
        let (fx, _repo) = git_fixture();
        assert!(resolve_path(&fx.root, ".env").is_err());
        assert!(resolve_path(&fx.root, "secret/data.txt").is_err());
        assert!(read_in(&fx.root_arg(), ".env", &fx.home).is_err());
        assert!(diff_in(&fx.root_arg(), ".env", &fx.home).is_err());
    }

    #[test]
    fn tree_skips_git_ignored_and_heavy_folders() {
        let (fx, _repo) = git_fixture();
        fs::create_dir_all(fx.root.join("node_modules/pkg")).unwrap();
        fs::write(fx.root.join("node_modules/pkg/index.js"), "x").unwrap();
        fs::create_dir_all(fx.root.join("b")).unwrap();
        fs::write(fx.root.join("b/z.txt"), "z").unwrap();
        let tree = tree_in(&fx.root_arg(), &fx.home).unwrap();
        assert!(!tree.truncated);
        let paths: Vec<&str> = tree.entries.iter().map(|e| e.path.as_str()).collect();
        assert_eq!(paths, vec!["b", "b/z.txt", "src", "src/lib.rs", ".gitignore", "a.txt"]);
        assert_eq!(tree.entries[0].kind, "dir");
        assert_eq!(tree.entries[5], Entry { path: "a.txt".into(), kind: "file", size: 4 });
    }

    #[test]
    fn tree_without_git_still_skips_heavy_folders() {
        let fx = fixture();
        fs::create_dir_all(fx.root.join("target/debug")).unwrap();
        fs::write(fx.root.join("readme.md"), "hi").unwrap();
        let tree = tree_in(&fx.root_arg(), &fx.home).unwrap();
        let paths: Vec<&str> = tree.entries.iter().map(|e| e.path.as_str()).collect();
        assert_eq!(paths, vec!["readme.md"]);
    }

    #[test]
    fn inspect_lists_statuses() {
        let (fx, repo) = git_fixture();
        fs::write(fx.root.join("a.txt"), "one\ntwo\n").unwrap();
        fs::write(fx.root.join("new.txt"), "new").unwrap();
        fs::write(fx.root.join("staged.txt"), "staged").unwrap();
        let mut index = repo.index().unwrap();
        index.add_path(Path::new("staged.txt")).unwrap();
        index.write().unwrap();
        fs::remove_file(fx.root.join("src/lib.rs")).unwrap();
        fs::write(fx.root.join("blok.json"), r#"{"actions":{}}"#).unwrap();
        let info = inspect_in("~/proj", &fx.home).unwrap();
        assert_eq!(info.root, fx.root.to_string_lossy());
        assert_eq!(info.name, "proj");
        assert!(info.is_git);
        assert!(info.branch.is_some());
        let head = info.head.unwrap();
        assert_eq!(head.summary, "First commit");
        assert_eq!(head.author, "Ada");
        assert_eq!(head.id.len(), 7);
        let status = |p: &str| info.changed.iter().find(|c| c.path == p).map(|c| c.status);
        assert_eq!(status("a.txt"), Some("M"));
        assert_eq!(status("new.txt"), Some("?"));
        assert_eq!(status("staged.txt"), Some("A"));
        assert_eq!(status("src/lib.rs"), Some("D"));
        assert_eq!(status(".env"), None);
        assert_eq!(status("secret/data.txt"), None);
        assert_eq!(info.config.as_deref(), Some(r#"{"actions":{}}"#));
    }

    #[test]
    fn inspect_works_without_git() {
        let fx = fixture();
        let info = inspect_in(&fx.root_arg(), &fx.home).unwrap();
        assert!(!info.is_git);
        assert!(info.head.is_none() && info.branch.is_none() && info.changed.is_empty() && info.config.is_none());
        assert!(log_in(&fx.root_arg(), None, &fx.home).unwrap().is_empty());
    }

    #[test]
    fn read_reports_text_binary_and_size() {
        let (fx, _repo) = git_fixture();
        let file = read_in(&fx.root_arg(), "a.txt", &fx.home).unwrap();
        assert_eq!(file.text.as_deref(), Some("one\n"));
        assert!(!file.binary && !file.too_large);
        fs::write(fx.root.join("img.bin"), [0u8, 159, 146, 150]).unwrap();
        let file = read_in(&fx.root_arg(), "img.bin", &fx.home).unwrap();
        assert!(file.binary && file.text.is_none());
        fs::write(fx.root.join("big.txt"), "a".repeat(1_100_000)).unwrap();
        let file = read_in(&fx.root_arg(), "big.txt", &fx.home).unwrap();
        assert!(file.too_large && file.text.is_none());
        assert_eq!(file.size, 1_100_000);
        assert!(read_in(&fx.root_arg(), "src", &fx.home).is_err());
        assert!(read_in(&fx.root_arg(), "missing.txt", &fx.home).is_err());
    }

    #[test]
    fn diff_gives_before_and_after() {
        let (fx, _repo) = git_fixture();
        fs::write(fx.root.join("a.txt"), "one\ntwo\n").unwrap();
        let diff = diff_in(&fx.root_arg(), "a.txt", &fx.home).unwrap();
        assert_eq!(diff.before.as_deref(), Some("one\n"));
        assert_eq!(diff.after.as_deref(), Some("one\ntwo\n"));
        fs::write(fx.root.join("new.txt"), "new").unwrap();
        let diff = diff_in(&fx.root_arg(), "new.txt", &fx.home).unwrap();
        assert_eq!((diff.before, diff.after.as_deref()), (None, Some("new")));
        fs::remove_file(fx.root.join("src/lib.rs")).unwrap();
        let diff = diff_in(&fx.root_arg(), "src/lib.rs", &fx.home).unwrap();
        assert_eq!((diff.before.as_deref(), diff.after), (Some("fn main() {}\n"), None));
    }

    #[test]
    fn log_lists_recent_commits_first() {
        let (fx, repo) = git_fixture();
        fs::write(fx.root.join("a.txt"), "two\n").unwrap();
        commit_all(&repo, "Second commit");
        let log = log_in(&fx.root_arg(), None, &fx.home).unwrap();
        let summaries: Vec<&str> = log.iter().map(|c| c.summary.as_str()).collect();
        assert_eq!(summaries, vec!["Second commit", "First commit"]);
        assert_eq!(log_in(&fx.root_arg(), Some(1), &fx.home).unwrap().len(), 1);
    }

    #[test]
    fn actions_come_from_blok_json_and_package_json() {
        let fx = fixture();
        fs::write(fx.root.join("blok.json"), r#"{"actions":{"Tests":"make test","Bad":3}}"#).unwrap();
        fs::write(fx.root.join("package.json"), r#"{"scripts":{"dev":"vite","Tests":"jest"}}"#).unwrap();
        let actions = actions_in(&fx.root_arg(), &fx.home).unwrap();
        assert_eq!(actions, vec![
            Action { name: "Tests".into(), command: "make test".into(), source: "blok.json" },
            Action { name: "dev".into(), command: "npm run 'dev'".into(), source: "package.json" },
        ]);
    }

    #[test]
    fn run_refuses_an_unknown_action() {
        let fx = fixture();
        fs::write(fx.root.join("blok.json"), r#"{"actions":{"Tests":"make test"}}"#).unwrap();
        assert!(find_action_in(&fx.root_arg(), "rm -rf ~", &fx.home).is_err());
        assert!(find_action_in(&fx.root_arg(), "make test", &fx.home).is_err());
        let (cwd, action) = find_action_in(&fx.root_arg(), "Tests", &fx.home).unwrap();
        assert_eq!((cwd, action.command.as_str()), (fx.root.clone(), "make test"));
    }

    #[test]
    fn run_streams_lines_then_exit() {
        let fx = fixture();
        let (sender, receiver) = std::sync::mpsc::channel::<serde_json::Value>();
        let sender = Mutex::new(sender);
        let channel = Channel::<RunEvent>::new(move |body| {
            if let tauri::ipc::InvokeResponseBody::Json(json) = body {
                let _ = sender.lock().unwrap().send(serde_json::from_str(&json).unwrap());
            }
            Ok(())
        });
        let registry: Arc<Mutex<HashMap<String, u32>>> = Arc::default();
        let id = start_run(&fx.root, "pwd; echo oops >&2; exit 3", channel, Arc::clone(&registry)).unwrap();
        assert!(id.starts_with("run-"));
        let mut events = Vec::new();
        while let Ok(event) = receiver.recv_timeout(std::time::Duration::from_secs(20)) {
            let done = event["kind"] == "exit";
            events.push(event);
            if done { break; }
        }
        assert!(events.iter().any(|e| e["kind"] == "stdout" && e["text"] == fx.root.to_string_lossy().as_ref()), "{events:?}");
        assert!(events.iter().any(|e| e["kind"] == "stderr" && e["text"] == "oops"), "{events:?}");
        assert_eq!(events.last().unwrap()["code"], 3);
        assert!(registry.lock().unwrap().is_empty());
    }
    #[test]
    fn discover_lists_project_folders_of_blok_projets() {
        let fx = fixture();
        let base = fx.home.join("Blok/projets");
        fs::create_dir_all(base.join("zeta")).unwrap();
        git2::Repository::init(base.join("zeta")).unwrap();
        fs::create_dir_all(base.join("assistant")).unwrap();
        fs::write(base.join("assistant/blok.json"), r#"{"page": "d9ea9ef0-ab4e-426d-802d-9266e3463576", "actions": {}}"#).unwrap();
        fs::create_dir_all(base.join("notes")).unwrap();
        fs::write(base.join("notes/AGENTS.md"), "# Agents").unwrap();
        fs::create_dir_all(base.join("vide")).unwrap();
        fs::create_dir_all(base.join(".cache")).unwrap();
        fs::write(base.join(".cache/AGENTS.md"), "x").unwrap();
        fs::write(base.join("fichier.txt"), "x").unwrap();
        let found = discover_in(&fx.home);
        let names: Vec<&str> = found.iter().map(|p| p.name.as_str()).collect();
        assert_eq!(names, ["assistant", "notes", "zeta"]);
        assert_eq!(found[0].root, base.join("assistant").to_string_lossy());
        assert_eq!(found[0].page_id.as_deref(), Some("d9ea9ef0-ab4e-426d-802d-9266e3463576"));
        assert_eq!(found[1].page_id, None);
        assert_eq!(found[2].page_id, None);
        let json = serde_json::to_value(&found[0]).unwrap();
        assert_eq!(json["pageId"], "d9ea9ef0-ab4e-426d-802d-9266e3463576");
    }

    #[test]
    fn discover_is_empty_without_the_folder() {
        let fx = fixture();
        assert!(discover_in(&fx.home).is_empty());
    }

    #[test]
    fn discover_ignores_a_bad_page_id_and_links_outside_home() {
        let fx = fixture();
        let base = fx.home.join("Blok/projets");
        for (name, page) in [("a", "\"../x\""), ("b", "42"), ("c", "\"\""), ("d", "\"a b\"")] {
            fs::create_dir_all(base.join(name)).unwrap();
            fs::write(base.join(name).join("blok.json"), format!("{{\"page\": {page}}}")).unwrap();
        }
        fs::create_dir_all(base.join("e")).unwrap();
        fs::write(base.join("e/blok.json"), "not json").unwrap();
        let found = discover_in(&fx.home);
        assert_eq!(found.len(), 5);
        assert!(found.iter().all(|p| p.page_id.is_none()), "{found:?}");
        #[cfg(unix)]
        {
            let outside = tempfile::tempdir().unwrap();
            fs::write(outside.path().join("AGENTS.md"), "x").unwrap();
            std::os::unix::fs::symlink(outside.path(), base.join("dehors")).unwrap();
            assert!(discover_in(&fx.home).iter().all(|p| p.name != "dehors"));
        }
    }
}
