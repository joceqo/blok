//! Terminals: real PTY sessions (a shell, claude or codex) in a project folder.
//!
//! The frontend never names a command: it picks a `kind`, and the folder goes
//! through the same validation as the project views.

use std::collections::HashMap;
use std::ffi::OsString;
use std::io::{Read, Write};
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use base64::Engine;
use portable_pty::{ChildKiller, CommandBuilder, MasterPty, PtySize};
use tauri::ipc::Channel;

/// `data`: `data` is the base64 of raw PTY bytes. `exit`: `code` is the exit
/// code, or none when a signal ended it.
#[derive(serde::Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TerminalEvent { pub kind: &'static str, pub data: Option<String>, pub code: Option<i32> }

const MAX_SESSIONS: usize = 12;
/// One `data` event carries at most this much, gathered over at most `BATCH_DELAY`.
const BATCH_BYTES: usize = 64 * 1024;
const BATCH_DELAY: Duration = Duration::from_millis(8);
/// After the child exits, how long to wait for the last output before `exit`.
const DRAIN_GRACE: Duration = Duration::from_millis(300);
/// Between SIGHUP and SIGKILL on close.
const KILL_GRACE: Duration = Duration::from_millis(1500);

pub struct Session {
    /// The webview that opened it: a reloaded page gets its orphans back with `terminal_reset`.
    owner: String,
    master: Box<dyn MasterPty + Send>,
    writer: Arc<Mutex<Box<dyn Write + Send>>>,
    killer: Box<dyn ChildKiller + Send + Sync>,
    pid: Option<u32>,
    exited: Arc<AtomicBool>,
}

impl Session {
    fn terminate(mut self) {
        if self.exited.load(Ordering::SeqCst) { return; }
        #[cfg(unix)]
        if let Some(pid) = self.pid.and_then(|pid| i32::try_from(pid).ok()) {
            // The child leads its own session (setsid), so -pid reaches all it started.
            // SAFETY: kill(2) only sends a signal; no memory is touched.
            unsafe { libc::kill(-pid, libc::SIGHUP); }
            let exited = Arc::clone(&self.exited);
            std::thread::spawn(move || {
                std::thread::sleep(KILL_GRACE);
                // SAFETY: as above; skipped once the waiter has reaped the child.
                if !exited.load(Ordering::SeqCst) { unsafe { libc::kill(-pid, libc::SIGKILL); } }
            });
            return;
        }
        let _ = self.killer.kill();
    }
}

type Registry = Arc<Mutex<HashMap<String, Session>>>;

/// Open terminals: session id -> session.
#[derive(Default)]
pub struct TerminalSessions(Registry);

impl TerminalSessions {
    /// Ends every terminal; called when the app exits.
    pub fn close_all(&self) {
        let sessions: Vec<Session> = match self.0.lock() {
            Ok(mut active) => active.drain().map(|(_, session)| session).collect(),
            Err(_) => return,
        };
        for session in sessions { session.terminate(); }
    }
}

fn new_session_id() -> String {
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    format!("term-{nanos:x}-{}", COUNTER.fetch_add(1, Ordering::SeqCst))
}

fn login_shell() -> OsString {
    std::env::var_os("SHELL").filter(|shell| !shell.is_empty()).unwrap_or_else(|| OsString::from("/bin/zsh"))
}

/// The program for a kind. Only these three; never a free-form command.
fn command_for(kind: &str, shell: &OsString) -> Result<CommandBuilder, String> {
    let mut command = CommandBuilder::new(shell);
    match kind {
        "shell" => command.arg("-l"),
        "claude" => command.args(["-lc", "exec claude"]),
        "codex" => command.args(["-lc", "exec codex"]),
        _ => return Err("Agent inconnu.".into()),
    }
    Ok(command)
}

fn size(cols: u16, rows: u16) -> PtySize {
    PtySize { rows: rows.clamp(1, 1000), cols: cols.clamp(1, 1000), pixel_width: 0, pixel_height: 0 }
}

enum Chunk { Data(Vec<u8>), ReaderDone, Exited(Option<i32>) }

/// Coalesces PTY output into `data` events, then sends one `exit`.
fn pump(chunks: Receiver<Chunk>, sink: impl Fn(TerminalEvent), on_exit: impl FnOnce()) {
    let encode = |bytes: &[u8]| base64::engine::general_purpose::STANDARD.encode(bytes);
    let mut pending: Vec<u8> = Vec::new();
    let flush = |pending: &mut Vec<u8>| {
        if !pending.is_empty() {
            sink(TerminalEvent { kind: "data", data: Some(encode(pending)), code: None });
            pending.clear();
        }
    };
    let (mut reader_done, mut exit): (bool, Option<(Option<i32>, Instant)>) = (false, None);
    let mut batch_started: Option<Instant> = None;
    loop {
        if reader_done && exit.is_some() { break; }
        let wait = match (batch_started, exit) {
            (Some(started), _) => BATCH_DELAY.saturating_sub(started.elapsed()),
            (None, Some((_, at))) => DRAIN_GRACE.saturating_sub(at.elapsed()),
            (None, None) => Duration::from_secs(3600),
        };
        match chunks.recv_timeout(wait) {
            Ok(Chunk::Data(bytes)) => {
                batch_started.get_or_insert_with(Instant::now);
                pending.extend_from_slice(&bytes);
                if pending.len() >= BATCH_BYTES { flush(&mut pending); batch_started = None; }
            }
            Ok(Chunk::ReaderDone) => reader_done = true,
            Ok(Chunk::Exited(code)) => exit = Some((code, Instant::now())),
            Err(RecvTimeoutError::Timeout) => {
                if batch_started.take().is_some() { flush(&mut pending); }
                // A background job may hold the PTY open: the exit does not wait forever.
                else if exit.is_some_and(|(_, at)| at.elapsed() >= DRAIN_GRACE) { break; }
            }
            Err(RecvTimeoutError::Disconnected) => break,
        }
    }
    flush(&mut pending);
    on_exit();
    sink(TerminalEvent { kind: "exit", data: None, code: exit.and_then(|(code, _)| code) });
}

fn read_into(mut reader: Box<dyn Read + Send>, chunks: Sender<Chunk>) {
    let mut buffer = vec![0u8; 16 * 1024];
    loop {
        match reader.read(&mut buffer) {
            Ok(0) => break,
            Ok(read) => { if chunks.send(Chunk::Data(buffer[..read].to_vec())).is_err() { return; } }
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            // EIO once the child side is gone (macOS, Linux).
            Err(_) => break,
        }
    }
    let _ = chunks.send(Chunk::ReaderDone);
}

#[allow(clippy::too_many_arguments)]
fn open_in(root: &str, kind: &str, cols: u16, rows: u16, home: &Path, shell: &OsString, owner: &str,
    sink: impl Fn(TerminalEvent) + Send + Sync + 'static, registry: &Registry) -> Result<String, String> {
    let mut command = command_for(kind, shell)?;
    let root = crate::projects::resolve_root_in(root, home)?;
    command.cwd(&root);
    command.env("TERM", "xterm-256color");
    command.env("COLORTERM", "truecolor");
    command.env("BLOK_PROJECT_ROOT", &root);
    if let Some(path) = crate::child_path() { command.env("PATH", path); }
    // Secrets the project declares in blok.json; a missing one is a warning line, never a failure.
    let (secrets, warnings) = crate::secrets::env_for_root(&root);
    for (name, value) in secrets { command.env(name, value); }

    let mut active = registry.lock().map_err(|error| error.to_string())?;
    if active.len() >= MAX_SESSIONS { return Err("Trop de terminaux ouverts.".into()); }
    let pair = portable_pty::native_pty_system().openpty(size(cols, rows))
        .map_err(|error| format!("Impossible d’ouvrir un terminal : {error}"))?;
    let mut child = pair.slave.spawn_command(command)
        .map_err(|error| format!("Impossible de lancer le terminal : {error}"))?;
    // Only the child keeps the slave side, so the reader sees EOF when it ends.
    drop(pair.slave);
    let reader = pair.master.try_clone_reader().map_err(|error| error.to_string())?;
    let writer = pair.master.take_writer().map_err(|error| error.to_string())?;
    let id = new_session_id();
    let exited = Arc::new(AtomicBool::new(false));
    let session = Session {
        owner: owner.to_owned(),
        killer: child.clone_killer(), pid: child.process_id(), master: pair.master,
        writer: Arc::new(Mutex::new(writer)), exited: Arc::clone(&exited),
    };

    for warning in warnings {
        let line = format!("\x1b[33m{warning}\x1b[0m\r\n");
        sink(TerminalEvent { kind: "data", data: Some(base64::engine::general_purpose::STANDARD.encode(line)), code: None });
    }
    let (chunks, receiver) = std::sync::mpsc::channel();
    let reader_chunks = chunks.clone();
    std::thread::spawn(move || read_into(reader, reader_chunks));
    std::thread::spawn(move || {
        let status = child.wait();
        exited.store(true, Ordering::SeqCst);
        let code = status.ok().filter(|status| status.signal().is_none()).map(|status| status.exit_code() as i32);
        let _ = chunks.send(Chunk::Exited(code));
    });
    let (pump_registry, pump_id) = (Arc::clone(registry), id.clone());
    std::thread::spawn(move || pump(receiver, sink, move || {
        if let Ok(mut active) = pump_registry.lock() { active.remove(&pump_id); }
    }));
    active.insert(id.clone(), session);
    Ok(id)
}

fn write_in(registry: &Registry, id: &str, data: &str) -> Result<(), String> {
    let writer = registry.lock().map_err(|error| error.to_string())?.get(id)
        .map(|session| Arc::clone(&session.writer)).ok_or("Ce terminal n’existe plus.")?;
    let mut writer = writer.lock().map_err(|error| error.to_string())?;
    writer.write_all(data.as_bytes()).and_then(|()| writer.flush()).map_err(|error| error.to_string())
}

fn resize_in(registry: &Registry, id: &str, cols: u16, rows: u16) -> Result<(), String> {
    let active = registry.lock().map_err(|error| error.to_string())?;
    let session = active.get(id).ok_or("Ce terminal n’existe plus.")?;
    session.master.resize(size(cols, rows)).map_err(|error| error.to_string())
}

fn close_in(registry: &Registry, id: &str) -> bool {
    let session = registry.lock().ok().and_then(|mut active| active.remove(id));
    match session {
        Some(session) => { session.terminate(); true }
        None => false,
    }
}

/// Ends every terminal a webview opened; returns how many.
fn close_owned_in(registry: &Registry, owner: &str) -> usize {
    let sessions: Vec<Session> = match registry.lock() {
        Ok(mut active) => {
            let ids: Vec<String> = active.iter().filter(|(_, session)| session.owner == owner).map(|(id, _)| id.clone()).collect();
            ids.iter().filter_map(|id| active.remove(id)).collect()
        }
        Err(_) => return 0,
    };
    let count = sessions.len();
    for session in sessions { session.terminate(); }
    count
}

// ---------------------------------------------------------------- commands

#[tauri::command]
pub async fn terminal_open(root: String, kind: String, cols: u16, rows: u16, on_output: Channel<TerminalEvent>,
    webview: tauri::Webview, sessions: tauri::State<'_, TerminalSessions>) -> Result<String, String> {
    let registry = Arc::clone(&sessions.0);
    let owner = webview.label().to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        let home = crate::projects::home_dir()?;
        open_in(&root, &kind, cols, rows, &home, &login_shell(), &owner, move |event| { let _ = on_output.send(event); }, &registry)
    }).await.map_err(|error| error.to_string())?
}

#[tauri::command]
pub fn terminal_write(id: String, data: String, sessions: tauri::State<'_, TerminalSessions>) -> Result<(), String> {
    write_in(&sessions.0, &id, &data)
}

#[tauri::command]
pub fn terminal_resize(id: String, cols: u16, rows: u16, sessions: tauri::State<'_, TerminalSessions>) -> Result<(), String> {
    resize_in(&sessions.0, &id, cols, rows)
}

/// Called once by a freshly loaded page: the terminals its previous load left running end.
#[tauri::command]
pub fn terminal_reset(webview: tauri::Webview, sessions: tauri::State<'_, TerminalSessions>) -> usize {
    close_owned_in(&sessions.0, webview.label())
}

#[tauri::command]
pub fn terminal_close(id: String, sessions: tauri::State<'_, TerminalSessions>) -> bool {
    close_in(&sessions.0, &id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::Engine;
    use std::sync::mpsc::{Receiver, channel};
    use std::time::{Duration, Instant};

    struct Fixture { _dir: tempfile::TempDir, home: std::path::PathBuf, root: String }

    fn fixture() -> Fixture {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().canonicalize().unwrap();
        let root = home.join("proj");
        std::fs::create_dir_all(&root).unwrap();
        Fixture { _dir: dir, home, root: root.to_string_lossy().into_owned() }
    }

    fn sh() -> OsString { OsString::from("/bin/sh") }

    fn open(fx: &Fixture, kind: &str, registry: &Registry) -> Result<(String, Receiver<TerminalEvent>), String> {
        let (sender, receiver) = channel();
        let sender = Mutex::new(sender);
        let id = open_in(&fx.root, kind, 80, 24, &fx.home, &sh(), "main", move |event| { let _ = sender.lock().unwrap().send(event); }, registry)?;
        Ok((id, receiver))
    }

    /// Decoded output until `needle` shows up or `exit` arrives; returns (output, exit code if any).
    fn read_until(receiver: &Receiver<TerminalEvent>, needle: &str) -> (String, Option<Option<i32>>) {
        let deadline = Instant::now() + Duration::from_secs(20);
        let mut output = String::new();
        while let Some(left) = deadline.checked_duration_since(Instant::now()) {
            let Ok(event) = receiver.recv_timeout(left) else { break };
            match event.kind {
                "data" => {
                    let bytes = base64::engine::general_purpose::STANDARD.decode(event.data.unwrap()).unwrap();
                    output.push_str(&String::from_utf8_lossy(&bytes));
                    if !needle.is_empty() && output.contains(needle) { return (output, None); }
                }
                "exit" => return (output, Some(event.code)),
                other => panic!("unexpected event {other}"),
            }
        }
        (output, None)
    }

    #[test]
    fn unknown_kind_is_refused() {
        let fx = fixture();
        let registry = Registry::default();
        for kind in ["bash", "rm -rf ~", "", "Shell"] {
            assert_eq!(open(&fx, kind, &registry).unwrap_err(), "Agent inconnu.", "{kind}");
        }
        assert!(registry.lock().unwrap().is_empty());
    }

    #[test]
    fn root_outside_home_is_refused() {
        let fx = fixture();
        let registry = Registry::default();
        let outside = tempfile::tempdir().unwrap();
        let (sender, _receiver) = channel::<TerminalEvent>();
        let sender = Mutex::new(sender);
        let result = open_in(&outside.path().to_string_lossy(), "shell", 80, 24, &fx.home, &sh(), "main",
            move |event| { let _ = sender.lock().unwrap().send(event); }, &registry);
        assert!(result.is_err());
        std::fs::create_dir_all(fx.home.join(".ssh")).unwrap();
        let (sender, _receiver) = channel::<TerminalEvent>();
        let sender = Mutex::new(sender);
        assert!(open_in("~/.ssh", "shell", 80, 24, &fx.home, &sh(), "main", move |event| { let _ = sender.lock().unwrap().send(event); }, &registry).is_err());
        assert!(registry.lock().unwrap().is_empty());
    }

    #[test]
    fn shell_echoes_written_input_in_the_project() {
        let fx = fixture();
        let registry = Registry::default();
        let (id, receiver) = open(&fx, "shell", &registry).unwrap();
        // `h""i` is echoed as typed; only the shell's output reads `hi`.
        write_in(&registry, &id, "echo h\"\"i-$BLOK_PROJECT_ROOT-$TERM\n").unwrap();
        let expected = format!("hi-{}-xterm-256color", fx.root);
        let (output, exit) = read_until(&receiver, &expected);
        assert!(exit.is_none() && output.contains(&expected), "{output:?}");
        assert!(close_in(&registry, &id));
    }

    #[test]
    fn resize_works_and_unknown_ids_fail() {
        let fx = fixture();
        let registry = Registry::default();
        let (id, receiver) = open(&fx, "shell", &registry).unwrap();
        resize_in(&registry, &id, 120, 40).unwrap();
        write_in(&registry, &id, "stty size\n").unwrap();
        let (output, _) = read_until(&receiver, "40 120");
        assert!(output.contains("40 120"), "{output:?}");
        assert!(resize_in(&registry, "nope", 10, 10).is_err());
        assert!(write_in(&registry, "nope", "x").is_err());
        assert!(close_in(&registry, &id));
    }

    #[test]
    fn close_returns_true_then_false() {
        let fx = fixture();
        let registry = Registry::default();
        let (id, receiver) = open(&fx, "shell", &registry).unwrap();
        assert!(close_in(&registry, &id));
        assert!(!close_in(&registry, &id));
        assert!(registry.lock().unwrap().is_empty());
        let (_, exit) = read_until(&receiver, "");
        assert!(exit.is_some(), "a closed session still reports its exit");
    }

    #[test]
    fn exit_event_follows_the_shell_exit() {
        let fx = fixture();
        let registry = Registry::default();
        let (id, receiver) = open(&fx, "shell", &registry).unwrap();
        write_in(&registry, &id, "exit 7\n").unwrap();
        let (_, exit) = read_until(&receiver, "");
        assert_eq!(exit, Some(Some(7)));
        let deadline = Instant::now() + Duration::from_secs(5);
        while !registry.lock().unwrap().is_empty() && Instant::now() < deadline { std::thread::sleep(Duration::from_millis(20)); }
        assert!(registry.lock().unwrap().is_empty(), "an ended session leaves the registry");
        assert!(!close_in(&registry, &id));
    }

    #[test]
    fn sessions_are_capped() {
        let fx = fixture();
        let registry = Registry::default();
        let mut ids = Vec::new();
        for _ in 0..MAX_SESSIONS { ids.push(open(&fx, "shell", &registry).unwrap()); }
        assert_eq!(open(&fx, "shell", &registry).unwrap_err(), "Trop de terminaux ouverts.");
        for (id, _) in &ids { assert!(close_in(&registry, id)); }
    }

    #[test]
    fn a_reloaded_page_ends_only_its_own_orphans() {
        let fx = fixture();
        let registry = Registry::default();
        let open_as = |owner: &str| open_in(&fx.root, "shell", 80, 24, &fx.home, &sh(), owner, |_| {}, &registry).unwrap();
        let (first, second, other) = (open_as("main"), open_as("main"), open_as("other"));
        assert_eq!(close_owned_in(&registry, "main"), 2);
        assert!(!close_in(&registry, &first));
        assert!(!close_in(&registry, &second));
        assert!(close_in(&registry, &other));
        assert_eq!(close_owned_in(&registry, "main"), 0);
    }
}
