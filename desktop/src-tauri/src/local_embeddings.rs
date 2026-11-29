//! The embedded runner accepts only fixed commands over fictional inputs.
use serde::Deserialize;
use serde_json::Value;
use tauri::{AppHandle, Manager, WebviewWindow};

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Model {
    Harrier,
    Qwen,
}
impl Model {
    fn id(self) -> &'static str {
        match self {
            Self::Harrier => "harrier",
            Self::Qwen => "qwen",
        }
    }
}
#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Candidate {
    Harrier,
    Openai,
}
enum Task {
    Status,
    Install(Model),
    Probe(Model),
    Compare(Candidate),
}

async fn run(app: AppHandle, webview: WebviewWindow, task: Task) -> Result<Value, String> {
    static LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    if !crate::embedded_server::trusted_webview(
        webview.label(),
        &webview.url().map_err(|e| e.to_string())?,
    ) {
        return Err("Commande réservée à Blok Desktop.".into());
    }
    let _guard = if matches!(task, Task::Status) {
        None
    } else {
        Some(
            LOCK.try_lock()
                .map_err(|_| "Une opération sur les modèles est déjà en cours.")?,
        )
    };
    let root = app.path().resource_dir().map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut node = root.join("bundled-runtime/bin/node");
        let mut script = root.join("embedding-trial/compare.mjs");
        if cfg!(debug_assertions) && (!node.is_file() || !script.is_file()) {
            let source = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
            node = source.join("bundled-runtime/bin/node");
            script = source.join("../runtime/embedding-trial/compare.mjs");
        }
        let mut command = std::process::Command::new(node);
        command
            .env_clear()
            .env(
                "HOME",
                std::env::var_os("HOME").ok_or("Dossier personnel indisponible.")?,
            )
            .env("PATH", "/usr/bin:/bin")
            .arg(script);
        match task {
            Task::Status => command.arg("--status"),
            Task::Install(model) => command.args(["--install", model.id()]),
            Task::Probe(model) => command.args(["--probe", model.id()]),
            Task::Compare(Candidate::Harrier) => command.args(["qwen", "harrier"]),
            Task::Compare(Candidate::Openai) => command
                .args(["qwen", "openai"])
                .env("OPENAI_API_KEY", crate::ai::embedding_trial_key()?),
        };
        let result = command
            .output()
            .map_err(|_| "Moteur local indisponible dans cette version de Blok.")?;
        if !result.status.success() {
            return Err(String::from_utf8_lossy(&result.stderr)
                .trim()
                .chars()
                .take(300)
                .collect());
        }
        serde_json::from_slice(&result.stdout)
            .map_err(|_| "Résultat du moteur local illisible.".into())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn test_local_embeddings(
    app: AppHandle,
    webview: WebviewWindow,
    model: Model,
) -> Result<Value, String> {
    run(app, webview, Task::Probe(model)).await
}
#[tauri::command]
pub(crate) async fn compare_embedding_profiles(
    app: AppHandle,
    webview: WebviewWindow,
    candidate: Candidate,
) -> Result<Value, String> {
    run(app, webview, Task::Compare(candidate)).await
}
#[tauri::command]
pub(crate) async fn local_embedding_models(
    app: AppHandle,
    webview: WebviewWindow,
    install: Option<Model>,
) -> Result<Value, String> {
    run(app, webview, install.map_or(Task::Status, Task::Install)).await
}
