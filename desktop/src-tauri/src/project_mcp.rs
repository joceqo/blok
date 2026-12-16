//! Read-only MCP tools over the code folders linked to Blok project pages.
//! The relay answers them from disk; every path goes through `projects`.

use serde_json::{Value, json};
use std::path::{Path, PathBuf};

const IDENTIFIER: &str = "dev.notiooon.blok";
const LINKS_FILE: &str = "projects.json";
const LINKS_LIMIT: usize = 256 * 1024;

const TREE_LIMIT: usize = 2000;
const CHANGES_LIMIT: usize = 500;
const ACTIONS_LIMIT: usize = 100;
const TEXT_LIMIT: usize = 200 * 1024;
const DIFF_FILE_LIMIT: u64 = 1024 * 1024;
const UNKNOWN_PAGE: &str = "Aucun projet relié à cette page.";

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum ProjectTool { List, Status, Tree, Read, Diff, Log, Requests }

const TOOLS: [(&str, ProjectTool); 7] = [
    ("blok_list_projects", ProjectTool::List),
    ("blok_project_status", ProjectTool::Status),
    ("blok_project_tree", ProjectTool::Tree),
    ("blok_project_read", ProjectTool::Read),
    ("blok_project_diff", ProjectTool::Diff),
    ("blok_project_log", ProjectTool::Log),
    ("blok_project_requests", ProjectTool::Requests),
];

impl ProjectTool {
    pub(crate) fn for_request(message: &Value) -> Option<Self> {
        if message["method"] != "tools/call" || message["jsonrpc"] != "2.0" {
            return None;
        }
        let name = message.pointer("/params/name")?.as_str()?;
        TOOLS.iter().find(|(tool, _)| *tool == name).map(|(_, tool)| *tool)
    }

    /// Like the skill tools: a ping lets the embedded server check the session
    /// before anything is read from disk.
    pub(crate) fn upstream(self, message: &Value) -> Option<Value> {
        let mut request = json!({"jsonrpc": "2.0", "method": "ping"});
        if let Some(id) = message.get("id") {
            request["id"] = id.clone();
        }
        Some(request)
    }

    pub(crate) fn apply(self, home: Option<&Path>, arguments: Option<&Value>, upstream_result: &mut Value) {
        if upstream_result["isError"] == true {
            return;
        }
        let empty = json!({});
        let arguments = arguments.filter(|value| !value.is_null()).unwrap_or(&empty);
        let result = match home {
            None => Err("Dossier personnel introuvable.".to_string()),
            Some(_) if !arguments.is_object() => Err("Arguments invalides.".to_string()),
            Some(home) => self.run(home, arguments),
        };
        *upstream_result = match result {
            Ok(data) => json!({
                "content": [{"type": "text", "text": data.to_string()}],
                "structuredContent": data
            }),
            Err(message) => json!({"isError": true, "content": [{"type": "text", "text": message}]}),
        };
    }

    fn run(self, home: &Path, arguments: &Value) -> Result<Value, String> {
        let links = read_links(home);
        // Root checks compare canonical paths, so `home` must be canonical too.
        let home = home.canonicalize().map_err(|_| "Dossier personnel introuvable.".to_string())?;
        let home = home.as_path();
        if self == Self::List {
            return Ok(json!({"projects": list(&links, home)}));
        }
        let root = target(&links, home, arguments)?;
        let root_arg = root.to_string_lossy().into_owned();
        let text_arg = |name: &str| arguments.get(name).and_then(Value::as_str).filter(|v| !v.is_empty());
        match self {
            Self::List => unreachable!(),
            Self::Status => status(&root_arg, home),
            Self::Tree => {
                let tree = crate::projects::tree_in(&root_arg, home)?;
                let truncated = tree.truncated || tree.entries.len() > TREE_LIMIT;
                let entries: Vec<_> = tree.entries.into_iter().take(TREE_LIMIT).collect();
                Ok(json!({"root": root_arg, "entries": entries, "truncated": truncated}))
            }
            Self::Read => {
                let path = text_arg("path").ok_or("blok_project_read attend un chemin (path).")?;
                let file = crate::projects::read_in(&root_arg, path, home)?;
                let (text, truncated) = match file.text {
                    Some(text) => { let (text, cut) = cap(text, TEXT_LIMIT); (Some(text), cut) }
                    None => (None, false),
                };
                Ok(json!({"path": file.path, "size": file.size, "binary": file.binary,
                    "tooLarge": file.too_large, "text": text, "truncated": truncated}))
            }
            Self::Diff => match text_arg("path") {
                Some(path) => file_diff(&root_arg, path, home),
                None => tree_diff(&root),
            },
            Self::Log => {
                let limit = arguments.get("limit").and_then(Value::as_u64).map(|n| n.min(200) as u32);
                Ok(json!({"commits": crate::projects::log_in(&root_arg, limit, home)?}))
            }
            Self::Requests => {
                let dir = crate::demandes::demandes_dir(home);
                Ok(json!({"requests": crate::demandes::list_in(&dir, Some(&root_arg), home)?}))
            }
        }
    }
}

pub(crate) fn add_to_catalog(tools: &mut Vec<Value>) {
    let page = json!({"type": "string", "minLength": 1, "description": "Id of the Blok page linked to the folder."});
    let root = json!({"type": "string", "minLength": 1, "description": "The linked folder, as blok_list_projects reports it."});
    let workspace = json!({"type": "string", "description": "Workspace key from blok_list_projects, when a page id is ambiguous."});
    let target = |extra: Value| {
        let mut properties = json!({"pageId": page, "root": root, "workspace": workspace});
        if let (Some(target), Value::Object(extra)) = (properties.as_object_mut(), extra) {
            target.extend(extra);
        }
        properties
    };
    let schema = |properties: Value, required: &[&str]| json!({
        "type": "object", "properties": properties, "required": required, "additionalProperties": false
    });
    const SUFFIX: &str = "Reads the code folder linked to a Blok project page; read-only, never returns git-ignored files or the .git folder.";
    let entries = [
        ("blok_list_projects", "List Blok project pages and the local code folders they are linked to. Read-only; never returns file contents.".to_string(),
            schema(json!({}), &[])),
        ("blok_project_status", format!("Show a project's branch, last commit, changed files and declared actions. Give pageId or root. {SUFFIX}"),
            schema(target(json!({})), &[])),
        ("blok_project_tree", format!("List a project's files and folders (up to {TREE_LIMIT}). {SUFFIX}"),
            schema(target(json!({})), &[])),
        ("blok_project_read", format!("Read one text file of a project by its relative path (up to 200 KB). {SUFFIX}"),
            schema(target(json!({"path": {"type": "string", "minLength": 1}})), &["path"])),
        ("blok_project_diff", format!("Unified diff of uncommitted changes against HEAD, for one file (path) or the whole working tree (up to 200 KB). {SUFFIX}"),
            schema(target(json!({"path": {"type": "string", "minLength": 1}})), &[])),
        ("blok_project_log", format!("List a project's recent commits, newest first. {SUFFIX}"),
            schema(target(json!({"limit": {"type": "integer", "minimum": 1, "maximum": 200}})), &[])),
        ("blok_project_requests", "List the assistant's background improvement requests (demandes) for a Blok project, newest first (up to 50): text, state, summary, changed files, tests, commit. Give pageId or root. Read-only; never creates, keeps or cancels a request.".to_string(),
            schema(target(json!({})), &[])),
    ];
    for (name, description, schema) in entries {
        if !tools.iter().any(|tool| tool["name"] == name) {
            tools.push(json!({
                "name": name, "description": description, "inputSchema": schema,
                "annotations": {"readOnlyHint": true, "openWorldHint": false}
            }));
        }
    }
}

// ---------------------------------------------------------------- links

/// Where the frontend keeps page -> folder links: the folder Tauri's
/// `app_data_dir()` gives the app (data dir + bundle identifier). The relay has
/// no AppHandle, so it rebuilds that path from the home folder.
pub(crate) fn links_path(home: &Path) -> PathBuf {
    data_dir(home).join(IDENTIFIER).join(LINKS_FILE)
}

#[cfg(target_os = "macos")]
fn data_dir(home: &Path) -> PathBuf { home.join("Library/Application Support") }

#[cfg(target_os = "windows")]
fn data_dir(home: &Path) -> PathBuf {
    std::env::var_os("APPDATA").map(PathBuf::from).unwrap_or_else(|| home.join("AppData/Roaming"))
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn data_dir(home: &Path) -> PathBuf {
    std::env::var_os("XDG_DATA_HOME").map(PathBuf::from).filter(|dir| dir.is_absolute())
        .unwrap_or_else(|| home.join(".local/share"))
}

/// `{ "<workspaceKey>": { "<pageId>": { "root": "<path>" } } }`, at most 256 KB.
pub(crate) fn validate_links(json: &str) -> Result<(), String> {
    const INVALID: &str = "Liens de projets invalides.";
    if json.len() > LINKS_LIMIT { return Err("Liens de projets trop volumineux.".into()); }
    let value: Value = serde_json::from_str(json).map_err(|_| INVALID.to_string())?;
    let valid = value.as_object().is_some_and(|workspaces| workspaces.iter().all(|(key, pages)| {
        !key.is_empty() && pages.as_object().is_some_and(|pages| pages.iter().all(|(page, link)| {
            !page.is_empty() && link.get("root").and_then(Value::as_str).is_some_and(|root| !root.trim().is_empty())
        }))
    }));
    if valid { Ok(()) } else { Err(INVALID.into()) }
}

fn write_links(path: &Path, json: &str) -> Result<(), String> {
    validate_links(json)?;
    let dir = path.parent().ok_or("Dossier de l’app introuvable.")?;
    std::fs::create_dir_all(dir).map_err(|error| error.to_string())?;
    let mut temp = tempfile::NamedTempFile::new_in(dir).map_err(|error| error.to_string())?;
    std::io::Write::write_all(&mut temp, json.as_bytes()).map_err(|error| error.to_string())?;
    temp.persist(path).map_err(|error| error.error.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn project_links_save(app: tauri::AppHandle, json: String) -> Result<(), String> {
    use tauri::Manager;
    let dir = app.path().app_data_dir().map_err(|error| error.to_string())?;
    write_links(&dir.join(LINKS_FILE), &json)
}

/// The saved links, or `{}` when the file is missing, too big or damaged.
fn load_links(path: &Path) -> String {
    std::fs::metadata(path).ok().filter(|meta| meta.len() <= LINKS_LIMIT as u64)
        .and_then(|_| std::fs::read_to_string(path).ok())
        .filter(|json| validate_links(json).is_ok())
        .unwrap_or_else(|| "{}".to_string())
}

#[tauri::command]
pub fn project_links_load(app: tauri::AppHandle) -> Result<String, String> {
    use tauri::Manager;
    let dir = app.path().app_data_dir().map_err(|error| error.to_string())?;
    Ok(load_links(&dir.join(LINKS_FILE)))
}

struct Link { workspace: String, page: String, root: String }

fn read_links(home: &Path) -> Vec<Link> {
    let path = links_path(home);
    let Some(text) = std::fs::metadata(&path).ok().filter(|meta| meta.len() <= LINKS_LIMIT as u64)
        .and_then(|_| std::fs::read_to_string(&path).ok()) else { return Vec::new() };
    let Ok(Value::Object(workspaces)) = serde_json::from_str::<Value>(&text) else { return Vec::new() };
    let mut links = Vec::new();
    for (workspace, pages) in workspaces {
        let Value::Object(pages) = pages else { continue };
        for (page, link) in pages {
            if let Some(root) = link.get("root").and_then(Value::as_str) {
                links.push(Link { workspace: workspace.clone(), page, root: root.to_string() });
            }
        }
    }
    links
}

fn list(links: &[Link], home: &Path) -> Vec<Value> {
    links.iter().map(|link| {
        let mut entry = json!({"pageId": link.page, "workspace": link.workspace, "root": link.root});
        match crate::projects::resolve_root_in(&link.root, home) {
            Ok(root) => {
                entry["root"] = json!(root.to_string_lossy());
                entry["name"] = json!(root.file_name().map(|name| name.to_string_lossy()).unwrap_or_default());
            }
            Err(error) => entry["error"] = json!(error),
        }
        entry
    }).collect()
}

/// The validated folder a call targets. A page goes through its link; a root
/// is accepted only when some page links it, so MCP never opens an arbitrary folder.
fn target(links: &[Link], home: &Path, arguments: &Value) -> Result<PathBuf, String> {
    let text = |name: &str| arguments.get(name).and_then(Value::as_str).map(str::trim).filter(|v| !v.is_empty());
    let workspace = text("workspace");
    if let Some(page) = text("pageId") {
        let mut roots: Vec<&str> = links.iter()
            .filter(|link| link.page == page && workspace.is_none_or(|w| link.workspace == w))
            .map(|link| link.root.as_str()).collect();
        roots.dedup();
        return match roots.as_slice() {
            [] => Err(UNKNOWN_PAGE.into()),
            [root] => crate::projects::resolve_root_in(root, home),
            _ => Err("Cette page est reliée dans plusieurs espaces : précise workspace.".into()),
        };
    }
    let root = text("root").ok_or("Indique pageId ou root.")?;
    let root = crate::projects::resolve_root_in(root, home)?;
    let linked = links.iter().any(|link| crate::projects::resolve_root_in(&link.root, home).is_ok_and(|linked| linked == root));
    if linked { Ok(root) } else { Err("Ce dossier n’est relié à aucune page Blok.".into()) }
}

// ---------------------------------------------------------------- results

/// At most `limit` bytes, cut on a character boundary.
fn cap(mut text: String, limit: usize) -> (String, bool) {
    if text.len() <= limit { return (text, false); }
    let mut end = limit;
    while !text.is_char_boundary(end) { end -= 1; }
    text.truncate(end);
    (text, true)
}

fn status(root: &str, home: &Path) -> Result<Value, String> {
    let info = crate::projects::inspect_in(root, home)?;
    let actions = crate::projects::actions_of(Path::new(&info.root));
    let changed_count = info.changed.len();
    Ok(json!({
        "name": info.name, "root": info.root, "isGit": info.is_git, "branch": info.branch, "head": info.head,
        "changed": info.changed.into_iter().take(CHANGES_LIMIT).collect::<Vec<_>>(),
        "changedTruncated": changed_count > CHANGES_LIMIT,
        "actions": actions.into_iter().take(ACTIONS_LIMIT)
            .map(|action| json!({"name": action.name, "command": action.command, "source": action.source}))
            .collect::<Vec<_>>(),
    }))
}

fn file_diff(root: &str, path: &str, home: &Path) -> Result<Value, String> {
    let diff = crate::projects::diff_in(root, path, home)?;
    if diff.binary || diff.too_large {
        return Ok(json!({"path": diff.path, "binary": diff.binary, "tooLarge": diff.too_large, "diff": null, "truncated": false}));
    }
    let name = Path::new(&diff.path);
    let mut options = git2::DiffOptions::new();
    let mut patch = git2::Patch::from_buffers(
        diff.before.as_deref().unwrap_or_default().as_bytes(), Some(name),
        diff.after.as_deref().unwrap_or_default().as_bytes(), Some(name), Some(&mut options),
    ).map_err(crate::projects::git_error)?;
    let buffer = patch.to_buf().map_err(crate::projects::git_error)?;
    let (text, truncated) = cap(String::from_utf8_lossy(&buffer).into_owned(), TEXT_LIMIT);
    Ok(json!({"path": diff.path, "binary": false, "tooLarge": false, "diff": text, "truncated": truncated}))
}

/// The working tree (index included) against HEAD, untracked files as additions.
/// Ignored files and `.git` never appear.
fn tree_diff(root: &Path) -> Result<Value, String> {
    use crate::projects::{git_error, has_git_part, is_ignored, open_repo};
    let repo = open_repo(root).ok_or("Ce dossier n’est pas un dépôt git.")?;
    let head = repo.head().ok().and_then(|head| head.peel_to_tree().ok());
    let mut options = git2::DiffOptions::new();
    options.include_untracked(true).recurse_untracked_dirs(true).show_untracked_content(true)
        .include_ignored(false).max_size(DIFF_FILE_LIMIT as i64);
    let diff = repo.diff_tree_to_workdir_with_index(head.as_ref(), Some(&mut options)).map_err(git_error)?;
    let mut text = String::new();
    let mut truncated = false;
    let printed = diff.print(git2::DiffFormat::Patch, |delta, _hunk, line| {
        let private = [delta.old_file().path(), delta.new_file().path()].into_iter().flatten().any(|path| {
            has_git_part(path) || is_ignored(&repo, &path.to_string_lossy())
        });
        if private { return true; }
        let content = String::from_utf8_lossy(line.content());
        let prefix = match line.origin() { origin @ ('+' | '-' | ' ') => Some(origin), _ => None };
        if text.len() + content.len() + 1 > TEXT_LIMIT {
            truncated = true;
            return false;
        }
        if let Some(prefix) = prefix { text.push(prefix); }
        text.push_str(&content);
        true
    });
    if !truncated { printed.map_err(git_error)?; }
    Ok(json!({"diff": text, "truncated": truncated}))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    struct Fixture { _dir: tempfile::TempDir, home: PathBuf, root: PathBuf }

    fn commit_all(repo: &git2::Repository, message: &str) {
        let mut index = repo.index().unwrap();
        index.add_all(["*"], git2::IndexAddOption::DEFAULT, None).unwrap();
        index.write().unwrap();
        let tree = repo.find_tree(index.write_tree().unwrap()).unwrap();
        let who = git2::Signature::now("Ada", "ada@example.test").unwrap();
        repo.commit(Some("HEAD"), &who, &who, message, &tree, &[]).unwrap();
    }

    /// A fake home with a committed git project `proj` linked to page `p1`,
    /// an ignored `.env`, and a link to a folder outside home.
    fn fixture() -> Fixture {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().canonicalize().unwrap();
        let root = home.join("proj");
        fs::create_dir_all(root.join("src")).unwrap();
        let repo = git2::Repository::init(&root).unwrap();
        fs::write(root.join("a.txt"), "one\ntwo\n").unwrap();
        fs::write(root.join("src/lib.rs"), "fn main() {}\n").unwrap();
        fs::write(root.join(".gitignore"), ".env\n").unwrap();
        fs::write(root.join("blok.json"), r#"{"actions":{"Tests":"make test"}}"#).unwrap();
        commit_all(&repo, "First commit");
        fs::write(root.join(".env"), "TOKEN=abc").unwrap();
        let links = links_path(&home);
        fs::create_dir_all(links.parent().unwrap()).unwrap();
        fs::write(&links, json!({
            "local:default": {"p1": {"root": root}, "bad": {"root": "/"}},
        }).to_string()).unwrap();
        Fixture { _dir: dir, home, root }
    }

    fn call(tool: &str, home: &Path, arguments: Value) -> Value {
        let message = json!({"jsonrpc": "2.0", "id": 1, "method": "tools/call",
            "params": {"name": tool, "arguments": arguments}});
        let tool = ProjectTool::for_request(&message).expect("a project tool");
        let mut result = json!({});
        tool.apply(Some(home), message.pointer("/params/arguments"), &mut result);
        result
    }

    fn data(result: &Value) -> &Value {
        assert_ne!(result["isError"], true, "{result}");
        &result["structuredContent"]
    }

    fn error_text(result: &Value) -> &str {
        assert_eq!(result["isError"], true, "{result}");
        result["content"][0]["text"].as_str().unwrap()
    }

    #[test]
    fn catalog_lists_the_read_only_tools_once() {
        let mut tools = vec![json!({"name": "blok_read"})];
        add_to_catalog(&mut tools);
        add_to_catalog(&mut tools);
        let names: Vec<&str> = tools.iter().filter_map(|t| t["name"].as_str()).collect();
        assert_eq!(names, vec!["blok_read", "blok_list_projects", "blok_project_status", "blok_project_tree",
            "blok_project_read", "blok_project_diff", "blok_project_log", "blok_project_requests"]);
        for tool in &tools[1..] {
            assert_eq!(tool["annotations"]["readOnlyHint"], true);
            assert!(tool["description"].as_str().unwrap().contains("never"), "{tool}");
        }
        let other = json!({"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "blok_read"}});
        assert!(ProjectTool::for_request(&other).is_none());
    }

    #[test]
    fn links_live_in_the_app_data_dir() {
        #[cfg(target_os = "macos")]
        assert_eq!(links_path(Path::new("/Users/x")),
            Path::new("/Users/x/Library/Application Support/dev.notiooon.blok/projects.json"));
    }

    #[test]
    fn list_reads_projects_json_and_flags_bad_roots() {
        let fx = fixture();
        let listed = data(&call("blok_list_projects", &fx.home, json!({}))).clone();
        let projects = listed["projects"].as_array().unwrap();
        let good = projects.iter().find(|p| p["pageId"] == "p1").unwrap();
        assert_eq!(good["workspace"], "local:default");
        assert_eq!(good["root"], fx.root.to_string_lossy().as_ref());
        assert_eq!(good["name"], "proj");
        assert!(good.get("error").is_none());
        let bad = projects.iter().find(|p| p["pageId"] == "bad").unwrap();
        assert!(bad["error"].is_string());
    }

    #[test]
    fn status_by_page_id() {
        let fx = fixture();
        fs::write(fx.root.join("a.txt"), "one\nthree\n").unwrap();
        let status = data(&call("blok_project_status", &fx.home, json!({"pageId": "p1"}))).clone();
        assert_eq!(status["name"], "proj");
        assert_eq!(status["head"]["summary"], "First commit");
        assert!(status["branch"].is_string());
        assert_eq!(status["changed"], json!([{"path": "a.txt", "status": "M"}]));
        assert_eq!(status["actions"][0]["name"], "Tests");
        assert_eq!(status["actions"][0]["command"], "make test");
        // A root works too, but only when a page links it.
        let by_root = call("blok_project_status", &fx.home, json!({"root": fx.root}));
        assert_eq!(data(&by_root)["name"], "proj");
        let other = fx.home.join("other");
        fs::create_dir_all(&other).unwrap();
        assert!(error_text(&call("blok_project_status", &fx.home, json!({"root": other}))).contains("relié"));
    }

    #[test]
    fn unknown_page_is_an_error_in_french() {
        let fx = fixture();
        let result = call("blok_project_status", &fx.home, json!({"pageId": "nope"}));
        assert_eq!(error_text(&result), "Aucun projet relié à cette page.");
        assert!(error_text(&call("blok_project_tree", &fx.home, json!({}))).contains("pageId"));
    }

    #[test]
    fn tree_and_log() {
        let fx = fixture();
        let tree = data(&call("blok_project_tree", &fx.home, json!({"pageId": "p1"}))).clone();
        let paths: Vec<&str> = tree["entries"].as_array().unwrap().iter().filter_map(|e| e["path"].as_str()).collect();
        assert!(paths.contains(&"src/lib.rs") && !paths.contains(&".env"), "{paths:?}");
        assert_eq!(tree["truncated"], false);
        let log = data(&call("blok_project_log", &fx.home, json!({"pageId": "p1", "limit": 5}))).clone();
        assert_eq!(log["commits"][0]["summary"], "First commit");
    }

    #[test]
    fn read_returns_text_and_refuses_private_files() {
        let fx = fixture();
        let file = data(&call("blok_project_read", &fx.home, json!({"pageId": "p1", "path": "a.txt"}))).clone();
        assert_eq!(file["text"], "one\ntwo\n");
        assert!(error_text(&call("blok_project_read", &fx.home, json!({"pageId": "p1", "path": ".git/config"}))).contains(".git"));
        assert!(error_text(&call("blok_project_read", &fx.home, json!({"pageId": "p1", "path": ".env"}))).contains("ignoré"));
        assert!(call("blok_project_read", &fx.home, json!({"pageId": "p1", "path": "../x"}))["isError"] == true);
    }

    #[test]
    fn diff_is_unified_text() {
        let fx = fixture();
        fs::write(fx.root.join("a.txt"), "one\nthree\n").unwrap();
        fs::write(fx.root.join("new.txt"), "fresh\n").unwrap();
        let one = data(&call("blok_project_diff", &fx.home, json!({"pageId": "p1", "path": "a.txt"}))).clone();
        let text = one["diff"].as_str().unwrap();
        assert!(text.contains("\n-two\n") && text.contains("\n+three\n") && text.contains("@@"), "{text}");
        let all = data(&call("blok_project_diff", &fx.home, json!({"pageId": "p1"}))).clone();
        let text = all["diff"].as_str().unwrap();
        assert!(text.contains("-two") && text.contains("+three") && text.contains("+fresh"), "{text}");
        assert!(!text.contains("TOKEN"), "{text}");
        assert_eq!(all["truncated"], false);
        assert!(error_text(&call("blok_project_diff", &fx.home, json!({"pageId": "p1", "path": ".env"}))).contains("ignoré"));
    }

    #[test]
    fn requests_lists_the_project_demandes_read_only() {
        let fx = fixture();
        let dir = crate::demandes::demandes_dir(&fx.home);
        fs::create_dir_all(&dir).unwrap();
        let other = fx.home.join("other");
        fs::create_dir_all(&other).unwrap();
        let demande = |id: &str, root: &Path, cree_le: i64| json!({
            "version": 1, "id": id, "cree_le": cree_le, "maj_le": cree_le, "source": "cli",
            "projet": {"nom": "x", "root": root}, "agent": "codex", "texte": "fais X", "etat": "en_attente",
            "worktree": "/secret", "fichiers": []
        }).to_string();
        fs::write(dir.join("20261216-1000-aaaa.json"), demande("20261216-1000-aaaa", &fx.root, 1)).unwrap();
        fs::write(dir.join("20261216-1100-bbbb.json"), demande("20261216-1100-bbbb", &fx.root, 2)).unwrap();
        fs::write(dir.join("20261216-1200-cccc.json"), demande("20261216-1200-cccc", &other, 3)).unwrap();
        let listed = data(&call("blok_project_requests", &fx.home, json!({"pageId": "p1"}))).clone();
        let ids: Vec<&str> = listed["requests"].as_array().unwrap().iter().filter_map(|d| d["id"].as_str()).collect();
        assert_eq!(ids, vec!["20261216-1100-bbbb", "20261216-1000-aaaa"]);
        assert!(!listed.to_string().contains("/secret"));
        let by_root = data(&call("blok_project_requests", &fx.home, json!({"root": fx.root}))).clone();
        assert_eq!(by_root["requests"].as_array().unwrap().len(), 2);
        assert!(error_text(&call("blok_project_requests", &fx.home, json!({"root": other}))).contains("relié"));
        assert!(error_text(&call("blok_project_requests", &fx.home, json!({}))).contains("pageId"));
    }

    #[test]
    fn saved_links_must_have_the_expected_shape() {
        assert!(validate_links(r#"{"local:default":{"p1":{"root":"/Users/x/proj"}}}"#).is_ok());
        assert!(validate_links("{}").is_ok());
        for bad in ["", "not json", "[]", r#"{"w":[]}"#, r#"{"w":{"p":{}}}"#, r#"{"w":{"p":{"root":3}}}"#, r#"{"w":{"p":"x"}}"#] {
            assert!(validate_links(bad).is_err(), "{bad}");
        }
        let big = format!(r#"{{"w":{{"p":{{"root":"{}"}}}}}}"#, "a".repeat(LINKS_LIMIT));
        assert!(validate_links(&big).is_err());
    }

    #[test]
    fn saving_links_is_atomic() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("sub").join(LINKS_FILE);
        write_links(&path, r#"{"w":{"p":{"root":"/x"}}}"#).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), r#"{"w":{"p":{"root":"/x"}}}"#);
        assert!(write_links(&path, "nope").is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), r#"{"w":{"p":{"root":"/x"}}}"#);
        assert_eq!(fs::read_dir(path.parent().unwrap()).unwrap().count(), 1);
    }
    #[test]
    fn loading_links_returns_the_saved_file_or_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(LINKS_FILE);
        assert_eq!(load_links(&path), "{}");
        write_links(&path, r#"{"w":{"p":{"root":"/x"}}}"#).unwrap();
        assert_eq!(load_links(&path), r#"{"w":{"p":{"root":"/x"}}}"#);
        fs::write(&path, "damaged").unwrap();
        assert_eq!(load_links(&path), "{}");
    }
}
