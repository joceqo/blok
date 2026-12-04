use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use tauri::Manager;

pub(crate) mod mcp;
mod sources;

const SKILL_ROOTS: &[(&str, &[&str])] = &[
    (".agents/skills", &["Codex", "OpenCode"]),
    (".codex/skills", &["Codex"]),
    (".codex/skills/.system", &["Codex"]),
    (".claude/skills", &["Claude Code", "OpenCode"]),
    (".claude/skills/synced", &["Claude Code"]),
    (".cursor/skills", &["Cursor"]),
    (".config/opencode/skills", &["OpenCode"]),
];

#[derive(Serialize)]
pub(crate) struct LocalSkillFile {
    id: String,
    path: String,
    agents: &'static [&'static str],
    markdown: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    source: Option<sources::Source>,
}

fn checked_skill_path(home: &Path, path: &Path) -> Option<PathBuf> {
    let directory = path.parent()?;
    let root = directory.parent()?;
    if path.file_name()? != "SKILL.md"
        || directory.file_name().is_none()
        || !SKILL_ROOTS
            .iter()
            .any(|(location, _)| home.join(location) == root)
    {
        return None;
    }
    let resolved = path.canonicalize().ok()?;
    let canonical_home = home.canonicalize().ok()?;
    (resolved.starts_with(canonical_home)
        && resolved.file_name()? == "SKILL.md"
        && resolved.is_file())
    .then_some(resolved)
}

fn scan(home: &Path) -> Vec<LocalSkillFile> {
    scan_matching(home, None)
}

fn scan_matching(home: &Path, id: Option<&str>) -> Vec<LocalSkillFile> {
    let mut files = Vec::new();
    for (location, agents) in SKILL_ROOTS {
        let Ok(directories) = fs::read_dir(home.join(location)) else {
            continue;
        };
        let mut directories = directories.flatten().collect::<Vec<_>>();
        directories.sort_by_key(|entry| entry.file_name());
        for directory in directories {
            let Ok(name) = directory.file_name().into_string() else {
                continue;
            };
            if id.is_some_and(|id| id != name) {
                continue;
            }
            let file = directory.path().join("SKILL.md");
            let Some(resolved) = checked_skill_path(home, &file) else {
                continue;
            };
            let Ok(markdown) = fs::read_to_string(resolved) else {
                continue;
            };
            let Some(path) = file.to_str() else { continue };
            files.push(LocalSkillFile {
                id: name,
                path: path.into(),
                agents,
                markdown,
                source: None,
            });
        }
    }
    files
}

#[tauri::command]
pub(crate) async fn list_local_skill_files(
    app: tauri::AppHandle,
) -> Result<Vec<LocalSkillFile>, String> {
    let home = app.path().home_dir().map_err(|error| error.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        let lock = sources::installation_lock(&home);
        let mut files = scan(&home);
        for file in &mut files {
            file.source = sources::installation_source(&lock, &file.id)
                .or_else(|| sources::metadata(&file.markdown).1.into_iter().next());
        }
        files
    })
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub(crate) async fn open_local_skill_file(
    app: tauri::AppHandle,
    path: String,
) -> Result<(), String> {
    let home = app.path().home_dir().map_err(|error| error.to_string())?;
    let file =
        checked_skill_path(&home, Path::new(&path)).ok_or("Fichier de skill introuvable.")?;
    tauri::async_runtime::spawn_blocking(move || open_in_editor(&file))
        .await
        .map_err(|error| error.to_string())?
}

fn open_in_editor(file: &Path) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let result = Command::new("/usr/bin/open")
            .args(["-t", "--"])
            .arg(file)
            .output()
            .map_err(|error| error.to_string())?;
        if !result.status.success() {
            return Err(String::from_utf8_lossy(&result.stderr).trim().to_owned());
        }
    }
    #[cfg(target_os = "windows")]
    Command::new("notepad.exe")
        .arg(file)
        .spawn()
        .map_err(|error| error.to_string())?;
    #[cfg(target_os = "linux")]
    Command::new("xdg-open")
        .arg(file)
        .spawn()
        .map_err(|error| error.to_string())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scans_only_skill_files_and_preserves_the_original_path() {
        let home = tempfile::tempdir().unwrap();
        let path = home.path().join(".agents/skills/review notes/SKILL.md");
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path.with_file_name("REFERENCE.md"), "Other material").unwrap();
        assert!(scan(home.path()).is_empty());
        fs::write(&path, "# Skill\nNotes.").unwrap();
        let rows = scan(home.path());
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].path, path.to_str().unwrap());
        assert_eq!(rows[0].markdown, "# Skill\nNotes.");
        assert!(checked_skill_path(home.path(), &path).is_some());
        assert!(checked_skill_path(home.path(), &path.with_file_name("REFERENCE.md")).is_none());
    }

    #[cfg(unix)]
    #[test]
    fn supports_in_home_links_and_rejects_paths_outside_the_inventory() {
        use std::os::unix::fs::symlink;
        let home = tempfile::tempdir().unwrap();
        let other = tempfile::tempdir().unwrap();
        let root = home.path().join(".agents/skills");
        let source = home.path().join("project/skills/review");
        fs::create_dir_all(&root).unwrap();
        fs::create_dir_all(&source).unwrap();
        fs::write(source.join("SKILL.md"), "in-home").unwrap();
        fs::write(other.path().join("SKILL.md"), "out-of-home").unwrap();
        symlink(&source, root.join("review")).unwrap();
        symlink(other.path(), root.join("external")).unwrap();
        assert_eq!(scan(home.path()).len(), 1);
        assert!(checked_skill_path(home.path(), &source.join("SKILL.md")).is_none());
        assert!(checked_skill_path(home.path(), &root.join("external/SKILL.md")).is_none());
    }
}
