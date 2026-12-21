use crate::local_skills::mcp::{self as skill_mcp, SkillTool};
use crate::project_mcp::{self, ProjectTool};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::io::{self, BufRead, Write};
use std::path::Path;
use std::time::Duration;

const NAME: &str = "blok-local";
const ARG: &str = "--local-mcp-stdio";
const ENVELOPE_VERSION: &str = "/params/_meta/io.modelcontextprotocol~1protocolVersion";

/// A tool the relay answers from this device after the server checks the session.
#[derive(Clone, Copy)]
enum LocalTool {
    Skill(SkillTool),
    Project(ProjectTool),
}

impl LocalTool {
    fn for_request(message: &Value) -> Option<Self> {
        SkillTool::for_request(message)
            .map(Self::Skill)
            .or_else(|| ProjectTool::for_request(message).map(Self::Project))
    }

    fn upstream(self, message: &Value) -> Option<Value> {
        match self {
            Self::Skill(tool) => tool.upstream(message),
            Self::Project(tool) => tool.upstream(message),
        }
    }

    fn apply(self, home: Option<&Path>, arguments: Option<&Value>, result: &mut Value) {
        match self {
            Self::Skill(tool) => tool.apply(home, arguments, result),
            Self::Project(tool) => tool.apply(home, arguments, result),
        }
    }
}

#[derive(Serialize, Deserialize)]
struct Connection {
    origin: String,
    token: String,
}

/// Each client keeps its own token, so revoking one never silences the other.
/// Codex was here first and its vault entry is unsuffixed: a Mac already
/// connected keeps working after this app is replaced.
fn vault_key(provider: &str) -> String {
    if provider == "codex" { NAME.into() } else { format!("{NAME}-{provider}") }
}

/// The arguments the client is registered with. The provider rides along so
/// the relaunched Blok knows whose token to read; Codex's existing entries
/// carry only ARG, and still resolve to Codex.
fn relaunch_args(provider: &str) -> Vec<String> {
    if provider == "codex" { vec![ARG.into()] } else { vec![ARG.into(), provider.into()] }
}

fn entry_for(provider: &str) -> Result<keyring::Entry, String> {
    keyring::Entry::new("dev.notiooon.blok.mcp", &vault_key(provider))
        .map_err(|_| "Trousseau MCP indisponible.".into())
}

fn owned(server: &Value, exe: &Path, provider: &str) -> bool {
    server
        .pointer("/transport/command")
        .and_then(Value::as_str)
        .is_some_and(|s| Path::new(s) == exe)
        && server.pointer("/transport/args") == Some(&json!(relaunch_args(provider)))
}

/// Claude Code has no `mcp list --json`. Its `mcp get <name>` prints a block
/// and exits non-zero when the name is unknown; these two fields identify the
/// registration as surely as the JSON transport does for Codex.
fn owned_report(report: &str, exe: &Path, provider: &str) -> bool {
    let field = |name: &str| {
        report
            .lines()
            .find_map(|line| line.trim().strip_prefix(name).map(str::trim))
    };
    field("Command:").is_some_and(|command| Path::new(command) == exe)
        && field("Args:") == Some(relaunch_args(provider).join(" ").as_str())
}

/// Where the registration must live. Codex keeps a single global config, so it
/// takes no scope. Claude Code defaults to the calling directory — for a
/// relaunched app that is nowhere the user works from — so it is asked for the
/// user scope, which every project sees.
fn add_scope(provider: &str) -> &'static [&'static str] {
    if provider == "codex" { &[] } else { &["--scope", "user"] }
}

/// Whether NAME is already registered with this client, and whether it is ours.
/// `None` means absent. Each client is asked in the only dialect it speaks.
fn registered(
    provider: &str,
    exe: &Path,
    command: &impl Fn() -> std::process::Command,
) -> Result<Option<bool>, String> {
    if provider == "codex" {
        let list = command()
            .args(["mcp", "list", "--json"])
            .output()
            .map_err(|_| "Codex indisponible.")?;
        if !list.status.success() {
            return Err("Impossible de lire les connexions Codex.".into());
        }
        let servers: Vec<Value> =
            serde_json::from_slice(&list.stdout).map_err(|_| "Configuration Codex illisible.")?;
        return Ok(servers
            .iter()
            .find(|server| server["name"] == NAME)
            .map(|server| owned(server, exe, provider)));
    }
    let report = command()
        .args(["mcp", "get", NAME])
        .output()
        .map_err(|_| "Claude Code indisponible.")?;
    if !report.status.success() {
        return Ok(None);
    }
    Ok(Some(owned_report(
        &String::from_utf8_lossy(&report.stdout),
        exe,
        provider,
    )))
}

// Called only by a bundled Blok window and for the running embedded server's origin.
pub(crate) fn connect(provider: String, origin: String, token: String) -> Result<Option<String>, String> {
    if token.len() != 43
        || !token
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    {
        return Err("Jeton MCP invalide.".into());
    }
    let cli = super::agent_binary(&provider)?;
    let exe = std::env::current_exe().map_err(|_| "Application introuvable.")?;
    configure(&provider, origin, token, &exe, &entry_for(&provider)?, || {
        super::agent_command(&cli)
    })
}

fn configure(
    provider: &str,
    origin: String,
    token: String,
    exe: &Path,
    vault: &keyring::Entry,
    command: impl Fn() -> std::process::Command,
) -> Result<Option<String>, String> {
    let existing = registered(provider, exe, &command)?;
    if existing == Some(false) {
        return Err(format!("Le nom {NAME} est déjà utilisé dans ce client."));
    }

    let old = match vault.get_password() {
        Ok(s) => serde_json::from_str::<Connection>(&s).ok(),
        Err(keyring::Error::NoEntry) => None,
        Err(_) => return Err("Impossible de lire le trousseau MCP.".into()),
    };
    if existing.is_none() {
        let add = command()
            .args(["mcp", "add"])
            .args(add_scope(provider))
            .args([NAME, "--"])
            .arg(exe)
            .args(relaunch_args(provider))
            .output()
            .map_err(|_| "Client MCP indisponible.")?;
        if !add.status.success() {
            return Err("Le client a refusé la connexion.".into());
        }
    }
    let old_id = old
        .filter(|c| c.origin == origin)
        .map(|c| super::sha256_hex(c.token.as_bytes()));
    let value = serde_json::to_string(&Connection { origin, token })
        .map_err(|_| "Configuration invalide.")?;
    if vault.set_password(&value).is_err() {
        if existing.is_none() {
            let _ = command()
                .args(["mcp", "remove", NAME])
                .args(add_scope(provider))
                .output();
        }
        return Err("Impossible d’enregistrer le jeton dans le trousseau.".into());
    }
    Ok(old_id)
}

pub fn requested() -> bool {
    std::env::args_os().nth(1).is_some_and(|a| a == ARG)
}

/// Whose token this relaunch should read. Absent means Codex: that is how the
/// clients registered before a second one existed still identify themselves.
fn serving() -> String {
    std::env::args()
        .nth(2)
        .filter(|a| a == "codex" || a == "claude")
        .unwrap_or_else(|| "codex".into())
}

pub fn serve() -> Result<(), String> {
    let raw = entry_for(&serving())?
        .get_password()
        .map_err(|_| "Reconnecte le client dans les réglages MCP de Blok.")?;
    let connection: Connection =
        serde_json::from_str(&raw).map_err(|_| "Configuration MCP illisible.")?;
    let home = std::env::home_dir();
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|e| e.to_string())?
        .block_on(forward(connection, io::stdin().lock(), io::stdout().lock(), home.as_deref()))
}

fn name_header_value(name: &str) -> std::borrow::Cow<'_, str> {
    // HTTP trims surrounding whitespace and the SDK interprets the sentinel.
    if name.is_empty()
        || name.trim() != name
        || (name.starts_with("=?base64?") && name.ends_with("?="))
        || !name.bytes().all(|b| b == b'\t' || (b' '..=b'~').contains(&b))
    {
        return format!("=?base64?{}?=", STANDARD.encode(name)).into();
    }
    name.into()
}

fn modern_headers(
    mut request: reqwest::RequestBuilder,
    message: &Value,
    version: &str,
) -> reqwest::RequestBuilder {
    request = request.header("MCP-Protocol-Version", version);
    if let Some(method) = message["method"].as_str() {
        request = request.header("Mcp-Method", method);
        let name_field = match method {
            "tools/call" | "prompts/get" => "name",
            "resources/read" => "uri",
            "tasks/get" | "tasks/update" | "tasks/cancel" => "taskId",
            _ => return request,
        };
        if let Some(name) = message["params"][name_field].as_str() {
            request = request.header("Mcp-Name", name_header_value(name).as_ref());
        }
    }
    request
}

struct ForwardError {
    code: i64,
    message: String,
}

impl From<&str> for ForwardError {
    fn from(message: &str) -> Self {
        Self {
            code: -32000,
            message: message.into(),
        }
    }
}

impl ForwardError {
    fn transport(message: &str, error: reqwest::Error) -> Self {
        let class = if error.is_timeout() {
            "timeout"
        } else if error.is_connect() {
            "connect"
        } else if error.is_builder() {
            "builder"
        } else if error.is_body() {
            "body"
        } else if error.is_decode() {
            "decode"
        } else {
            "request"
        };
        let mut failure = Self::from(message);
        failure.message.push_str(&format!(" (transport: {class})"));
        failure
    }

    fn send(error: reqwest::Error) -> Self {
        Self::transport("Impossible de joindre le MCP local de Blok.", error)
    }

    async fn http(response: reqwest::Response) -> Self {
        let status = response.status();
        let mut failure = Self::from(if status == reqwest::StatusCode::UNAUTHORIZED {
            "Jeton expiré ou révoqué. Reconnecte ce client dans Blok."
        } else {
            "Requête MCP locale refusée."
        });
        let mut details = format!("HTTP {}", status.as_u16());
        if let Some(id) = response
            .headers()
            .get("X-Request-Id")
            .and_then(|id| id.to_str().ok())
        {
            details.push_str(&format!(", X-Request-Id: {id}"));
        }
        let body = response.json::<Value>().await.ok();
        if let Some(code) = body
            .as_ref()
            .filter(|body| body["jsonrpc"] == "2.0")
            .and_then(|body| body.pointer("/error/code"))
            .and_then(Value::as_i64)
        {
            failure.code = code;
            details.push_str(&format!(", MCP {code}"));
        }
        failure.message.push_str(&format!(" ({details})"));
        failure
    }
}

async fn forward(
    connection: Connection,
    input: impl BufRead,
    mut output: impl Write,
    home: Option<&Path>,
) -> Result<(), String> {
    if !super::embedded_server::valid_endpoint(&connection.origin) {
        return Err("Adresse MCP locale invalide.".into());
    }
    let url = connection.origin + "/mcp";
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(120))
        .build()
        .map_err(|e| e.to_string())?;
    let mut protocol = None::<String>;
    let mut session = None::<String>;
    for line in input.lines() {
        let line = line.map_err(|e| e.to_string())?;
        if line.trim().is_empty() {
            continue;
        }
        let message: Value = serde_json::from_str(&line).map_err(|_| "Message MCP invalide.")?;
        let skill = LocalTool::for_request(&message);
        // Local tools validate the session and workspace through the embedded server.
        // Skill files and their metadata stay in the local connector.
        let mut upstream = skill.and_then(|tool| tool.upstream(&message));
        if let Some(upstream) = upstream
            .as_mut()
            .filter(|_| message.pointer(ENVELOPE_VERSION).is_some())
        {
            upstream["params"]["_meta"] = message["params"]["_meta"].clone();
            // The modern SDK has no ping method. Discovery serves the same read-only check.
            if upstream["method"] == "ping" {
                upstream["method"] = json!("tools/list");
            }
        }
        let upstream = upstream.as_ref().unwrap_or(&message);
        let envelope_version = upstream.pointer(ENVELOPE_VERSION).and_then(Value::as_str);
        let mut request = client
            .post(&url)
            .bearer_auth(&connection.token)
            .header("Accept", "application/json, text/event-stream")
            .json(upstream);
        if let Some(version) = envelope_version {
            request = modern_headers(request, upstream, version);
        } else {
            if let Some(v) = &protocol {
                request = request.header("MCP-Protocol-Version", v);
            }
            if let Some(v) = &session {
                request = request.header("Mcp-Session-Id", v);
            }
        }
        let result = async {
            let request_retry = (skill.is_some()
                || matches!(message["method"].as_str(), Some("initialize" | "tools/list")))
            .then(|| request.try_clone())
            .flatten();
            let mut response = request.send().await.map_err(ForwardError::send)?;
            // The embedded HTTP gateway can close a request with an empty 400
            // before a protocol response. Repeat discovery and skill reads once.
            if let Some(retry) = request_retry.filter(|_| {
                response.status() == reqwest::StatusCode::BAD_REQUEST
                    && !response.headers().contains_key(reqwest::header::CONTENT_TYPE)
                    && response.content_length().is_none_or(|length| length == 0)
            }) {
                response = retry.send().await.map_err(ForwardError::send)?;
            }
            if !response.status().is_success() {
                return Err(ForwardError::http(response).await);
            }
            if envelope_version.is_none() {
                if let Some(id) = response
                    .headers()
                    .get("Mcp-Session-Id")
                    .and_then(|h| h.to_str().ok())
                {
                    session = Some(id.into());
                }
            }
            if message.get("id").is_none() {
                return Ok(Vec::new());
            }
            let sse = response
                .headers()
                .get("content-type")
                .and_then(|h| h.to_str().ok())
                .is_some_and(|v| v.starts_with("text/event-stream"));
            let body = response
                .text()
                .await
                .map_err(|error| ForwardError::transport("Réponse MCP illisible.", error))?;
            if sse {
                let mut messages = Vec::new();
                for event in body.replace("\r\n", "\n").split("\n\n") {
                    let data = event
                        .lines()
                        .filter_map(|s| s.strip_prefix("data:"))
                        .map(str::trim_start)
                        .collect::<Vec<_>>()
                        .join("\n");
                    if !data.is_empty() {
                        messages.push(
                            serde_json::from_str(&data).map_err(|_| "Événement MCP invalide.")?,
                        );
                    }
                }
                if messages.is_empty() {
                    return Err("Réponse MCP vide.".into());
                }
                Ok(messages)
            } else {
                Ok(vec![
                    serde_json::from_str::<Value>(&body).map_err(|_| "Réponse MCP invalide.")?,
                ])
            }
        }
        .await;
        let replies = match result {
            Ok(v) => v,
            Err(error) if message.get("id").is_some() => vec![
                json!({"jsonrpc":"2.0","id":message["id"],"error":{"code":error.code,"message":error.message}}),
            ],
            Err(error) => {
                eprintln!("{}", error.message);
                Vec::new()
            }
        };
        for mut reply in replies {
            if message.get("id").is_some() && reply.get("id") == message.get("id") {
                if message["method"] == "initialize" && envelope_version.is_none() {
                    protocol = reply
                        .pointer("/result/protocolVersion")
                        .and_then(Value::as_str)
                        .map(str::to_owned);
                }
                if message["method"] == "tools/list" && reply.pointer("/result/nextCursor").is_none_or(Value::is_null) {
                    if let Some(tools) = reply.pointer_mut("/result/tools").and_then(Value::as_array_mut) {
                        skill_mcp::add_to_catalog(tools);
                        project_mcp::add_to_catalog(tools);
                    }
                } else if let Some(skill) = skill {
                    if let Some(result) = reply.get_mut("result") {
                        // Local results still need the SDK's modern wire fields.
                        let fields = ["resultType", "_meta"];
                        let envelope = fields.map(|field| result.get(field).cloned());
                        skill.apply(home, message.pointer("/params/arguments"), result);
                        for (field, value) in fields.into_iter().zip(envelope) {
                            if let Some(value) = value {
                                result[field] = value;
                            }
                        }
                    }
                }
            }
            writeln!(output, "{reply}").map_err(|e| e.to_string())?;
        }
        output.flush().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufReader, Read};

    #[test]
    fn keeps_each_client_apart_and_leaves_codex_registration_untouched() {
        // Codex was connected before a second client existed: its vault entry
        // and its registered arguments must not move, or every Mac already
        // connected goes silent after an update.
        assert_eq!(vault_key("codex"), NAME);
        assert_eq!(relaunch_args("codex"), vec![ARG.to_string()]);
        assert_eq!(vault_key("claude"), format!("{NAME}-claude"));
        assert_eq!(relaunch_args("claude"), vec![ARG.to_string(), "claude".to_string()]);

        // A registration belongs to the client it names, and to no other.
        let exe = Path::new("/Applications/Blok.app/Contents/MacOS/blok-desktop");
        let codex = json!({"transport":{"command":exe,"args":relaunch_args("codex")}});
        let claude = json!({"transport":{"command":exe,"args":relaunch_args("claude")}});
        assert!(owned(&codex, exe, "codex") && !owned(&codex, exe, "claude"));
        assert!(owned(&claude, exe, "claude") && !owned(&claude, exe, "codex"));
    }

    #[test]
    fn reads_a_claude_registration_from_its_text_report() {
        // Claude Code has no `mcp list --json`. Its `mcp get` prints a block,
        // and that block is the only way to tell our registration from a
        // stranger wearing the same name.
        let exe = Path::new("/Applications/Blok.app/Contents/MacOS/blok-desktop");
        let report = "blok-local:\n  Scope: User config\n  Status: Connected\n  Type: stdio\n  Command: /Applications/Blok.app/Contents/MacOS/blok-desktop\n  Args: --local-mcp-stdio claude\n  Environment:\n";
        assert!(owned_report(report, exe, "claude"));
        assert!(!owned_report(report, exe, "codex"));
        assert!(!owned_report(report, Path::new("/elsewhere"), "claude"));
        let http = "blok-local:\n  Type: http\n  URL: http://x/mcp\n";
        assert!(!owned_report(http, exe, "claude"));
    }

    #[test]
    fn registers_claude_for_every_project_and_leaves_codex_global() {
        // Codex keeps one global config. Claude Code defaults to the calling
        // directory, which for a relaunched app is nowhere the user will ever
        // work from: without the user scope the connection exists nowhere.
        assert!(add_scope("codex").is_empty());
        assert_eq!(add_scope("claude"), ["--scope", "user"]);
    }

    // Run explicitly with the Codex CLI installed. All configuration is confined to a disposable profile.
    #[test]
    #[ignore = "requires the Codex CLI"]
    fn registers_and_rotates_in_an_isolated_codex_profile() {
        let profile = tempfile::tempdir().unwrap();
        let codex = super::super::agent_binary("codex").unwrap();
        let cli = || {
            let mut command = super::super::agent_command(&codex);
            command.env("CODEX_HOME", profile.path());
            command
        };
        let vault =
            keyring::Entry::new_with_credential(Box::new(keyring::mock::MockCredential::default()));
        let exe = std::env::current_exe().unwrap();
        let origin = "http://127.0.0.1:52191";
        let first = "A".repeat(43);
        assert_eq!(
            configure("codex", origin.into(), first.clone(), &exe, &vault, cli).unwrap(),
            None
        );
        assert_eq!(
            configure("codex", origin.into(), "B".repeat(43), &exe, &vault, cli).unwrap(),
            Some(super::super::sha256_hex(first.as_bytes()))
        );
        let config = std::fs::read_to_string(profile.path().join("config.toml")).unwrap();
        assert!(
            config.contains(ARG) && !config.contains(&first) && !config.contains(&"B".repeat(43))
        );
        assert!(
            configure(
                "codex",
                origin.into(),
                "C".repeat(43),
                Path::new("/elsewhere"),
                &vault,
                cli
            )
            .is_err()
        );
    }

    #[tokio::test]
    async fn exchanges_stdio_for_authenticated_http_and_preserves_negotiation() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        let home = tempfile::tempdir().unwrap();
        let markdown = "---\ndescription: >\n  A local\n  skill.\nmetadata:\n  repository: https://github.com/example/variant\n---\n# Skill";
        for root in [".agents", ".codex"] {
            let skill = home.path().join(root).join("skills/example");
            std::fs::create_dir_all(&skill).unwrap();
            std::fs::write(skill.join("SKILL.md"), markdown).unwrap();
        }
        std::fs::write(home.path().join(".agents/.skill-lock.json"), r#"{
          "skills": {"example":{"sourceUrl":"https://github.com/example/original.git","commit":"abcd","skillPath":"skills/example/SKILL.md"}}
        }"#).unwrap();
        let server = std::thread::spawn(move || {
            for (i, stream) in listener.incoming().take(12).enumerate() {
                let mut socket = stream.unwrap();
                let mut input = BufReader::new(socket.try_clone().unwrap());
                let mut headers = String::new();
                loop {
                    let mut line = String::new();
                    assert_ne!(input.read_line(&mut line).unwrap(), 0);
                    if line == "\r\n" {
                        break;
                    }
                    headers.push_str(&line.to_ascii_lowercase());
                }
                assert!(
                    headers.starts_with("post /mcp ")
                        && headers.contains("authorization: bearer test")
                );
                if i > 0 {
                    assert!(
                        headers.contains("mcp-session-id: fixture")
                            && headers.contains("mcp-protocol-version: 2025-03-26")
                    );
                }
                let n = headers
                    .lines()
                    .find_map(|l| l.strip_prefix("content-length: "))
                    .unwrap()
                    .trim()
                    .parse::<usize>()
                    .unwrap();
                let mut body = vec![0; n];
                input.read_exact(&mut body).unwrap();
                let request: Value = serde_json::from_slice(&body).unwrap();
                assert_eq!(
                    request["method"],
                    ["initialize", "notifications/initialized", "tools/list", "ping", "ping", "ping", "ping", "ping",
                      "tools/call", "tools/call", "tools/call", "tools/call"][i]
                );
                if i < 8 {
                    assert!(request.pointer("/params/arguments").is_none());
                } else {
                    assert_eq!(request["params"]["name"],
                        ["blok_list_databases", "blok_list_workspaces", "blok_list_workspaces", "blok_query_database"][i - 8]);
                }
                if i == 3 {
                    assert_eq!(request["id"], 3);
                    write!(socket, "HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n").unwrap();
                    continue;
                }
                if i == 4 {
                    assert_eq!(request["id"], 3);
                }
                let pong = json!({"jsonrpc":"2.0","id":request["id"],"result":{}}).to_string();
                let databases = json!({"databases":[{"id":"existing","page":"page","title":"Existing"}]});
                let workspaces = json!({"workspaces":[{"id":"w1","slug":"local"}]});
                let content = match i {
                    8 => &databases,
                    9 | 10 => &workspaces,
                    _ => &Value::Null,
                };
                let catalog = json!({"jsonrpc":"2.0","id":request["id"],"result":{
                    "content":[{"type":"text","text":content.to_string()}]
                }}).to_string();
                let (status, kind, body) = match i {
                    0 => (
                        "200 OK",
                        "application/json",
                        r#"{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-03-26"}}"#,
                    ),
                    1 => ("202 Accepted", "application/json", ""),
                    2 => (
                        "200 OK",
                        "text/event-stream",
                        "event: message\r\ndata: {\"jsonrpc\":\"2.0\",\"id\":2,\"result\":{\"tools\":[]}}\r\n\r\n",
                    ),
                    7 => ("401 Unauthorized", "application/json", "{}"),
                    8..=10 => ("200 OK", "application/json", catalog.as_str()),
                    _ => ("200 OK", "application/json", pong.as_str()),
                };
                write!(socket,"HTTP/1.1 {status}\r\nMcp-Session-Id: fixture\r\nContent-Type: {kind}\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{body}",body.len()).unwrap();
            }
        });
        let requests = r#"{"jsonrpc":"2.0","id":1,"method":"initialize"}
{"jsonrpc":"2.0","method":"notifications/initialized"}
{"jsonrpc":"2.0","id":2,"method":"tools/list"}
{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"blok_list_skills","arguments":{}}}
{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"blok_get_skill","arguments":{"id":"example"}}}
{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"blok_get_skill","arguments":{"id":"../example"}}}
{"jsonrpc":"2.0","id":6,"method":"tools/call","params":{"name":"blok_get_skill","arguments":{"id":"example"}}}
{"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"blok_list_databases","arguments":{"workspace":"local"}}}
{"jsonrpc":"2.0","id":8,"method":"tools/call","params":{"name":"blok_query_database","arguments":{"workspace":"w1","page":"library:skills","database":"library:skills","filters":[{"column":"agents","value":"codex"},{"column":"variants","value":"1"}]}}}
{"jsonrpc":"2.0","id":9,"method":"tools/call","params":{"name":"blok_query_database","arguments":{"workspace":"unavailable","page":"library:skills","database":"library:skills","filters":[]}}}
{"jsonrpc":"2.0","id":10,"method":"tools/call","params":{"name":"blok_query_database","arguments":{"workspace":"local","page":"page","database":"existing","filters":[]}}}
"#;
        let mut output = Vec::new();
        forward(
            Connection {
                origin,
                token: "test".into(),
            },
            requests.as_bytes(),
            &mut output,
            Some(home.path()),
        )
        .await
        .unwrap();
        server.join().unwrap();
        let text = String::from_utf8(output).unwrap();
        let replies: Vec<Value> = text
            .lines()
            .map(|l| serde_json::from_str(l).unwrap())
            .collect();
        assert_eq!(replies.len(), 10);
        assert_eq!(replies[1]["result"]["tools"][0]["name"], "blok_list_skills");
        assert_eq!(replies[1]["result"]["tools"][1]["name"], "blok_get_skill");
        assert!(replies[1]["result"]["tools"].as_array().unwrap().iter().any(|tool| tool["name"] == "blok_project_status"));
        let listed = &replies[2]["result"]["structuredContent"]["skills"][0];
        assert_eq!(listed["id"], "example");
        assert_eq!(listed["description"], "A local skill.");
        assert_eq!(listed["variantCount"], 1);
        assert!(listed.get("variants").is_none());
        assert_eq!(listed["sources"][0]["evidence"], "install-lock");
        assert_eq!(listed["sources"][0]["url"], "https://github.com/example/original.git");
        assert_eq!(listed["sources"][0]["commit"], "abcd");
        assert_eq!(listed["sources"][1]["url"], "https://github.com/example/variant");
        let variant = &replies[3]["result"]["structuredContent"]["variants"][0];
        assert_eq!(variant["paths"].as_array().unwrap().len(), 2);
        assert_eq!(variant["markdown"], markdown);
        assert_eq!(variant["sources"][0]["evidence"], "frontmatter");
        assert_eq!(replies[4]["result"]["isError"], true);
        assert_eq!(replies[5]["error"]["code"], -32000);
        assert_eq!(
            replies[5]["error"]["message"],
            "Jeton expiré ou révoqué. Reconnecte ce client dans Blok. (HTTP 401)"
        );
        assert!(replies[5].get("result").is_none());
        let catalog: Value = serde_json::from_str(replies[6]["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(catalog["databases"][0]["id"], "existing");
        assert_eq!(catalog["databases"][1]["id"], "library:skills");
        assert_eq!(catalog["databases"][1]["page"], "library:skills");
        assert_eq!(replies[7]["result"]["structuredContent"], json!({
            "title": "Skills", "total": 1, "rows": [{"id":"example","title":"example"}]
        }));
        assert_eq!(replies[8]["result"]["isError"], true);
        assert_eq!(replies[9]["result"], json!({}));
    }

    #[tokio::test]
    async fn reports_the_transport_class_on_connection_failure() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        drop(listener);
        let mut output = Vec::new();
        forward(
            Connection {
                origin,
                token: "test".into(),
            },
            &br#"{"jsonrpc":"2.0","id":1,"method":"tools/list"}"#[..],
            &mut output,
            None,
        )
        .await
        .unwrap();
        let reply: Value = serde_json::from_slice(&output).unwrap();
        assert_eq!(reply["error"]["code"], -32000);
        assert_eq!(
            reply["error"]["message"],
            "Impossible de joindre le MCP local de Blok. (transport: connect)"
        );
    }
}

#[cfg(test)]
#[path = "../tests/fixtures/local_mcp_sdk.rs"]
mod sdk_tests;
