use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::io::{self, BufRead, Write};
use std::path::Path;
use std::time::Duration;

const NAME: &str = "blok-local";
const ARG: &str = "--local-mcp-stdio";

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
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|e| e.to_string())?
        .block_on(forward(connection, io::stdin().lock(), io::stdout().lock()))
}

async fn forward(
    connection: Connection,
    input: impl BufRead,
    mut output: impl Write,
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
        let mut request = client
            .post(&url)
            .bearer_auth(&connection.token)
            .header("Accept", "application/json, text/event-stream")
            .json(&message);
        if let Some(v) = &protocol {
            request = request.header("MCP-Protocol-Version", v);
        }
        if let Some(v) = &session {
            request = request.header("Mcp-Session-Id", v);
        }
        let result = async {
            let response = request
                .send()
                .await
                .map_err(|_| "Ouvre Blok pour utiliser le MCP local.")?;
            if !response.status().is_success() {
                return Err(if response.status() == 401 {
                    "Jeton expiré ou révoqué. Reconnecte ce client dans Blok."
                } else {
                    "Requête MCP locale refusée."
                });
            }
            if let Some(id) = response
                .headers()
                .get("Mcp-Session-Id")
                .and_then(|h| h.to_str().ok())
            {
                session = Some(id.into());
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
                .map_err(|_| "Réponse MCP illisible.")?;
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
                    return Err("Réponse MCP vide.");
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
            Err(e) if message.get("id").is_some() => vec![
                json!({"jsonrpc":"2.0","id":message["id"],"error":{"code":-32000,"message":e}}),
            ],
            Err(_) => Vec::new(),
        };
        for reply in replies {
            if message["method"] == "initialize" {
                protocol = reply
                    .pointer("/result/protocolVersion")
                    .and_then(Value::as_str)
                    .map(str::to_owned);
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
        let server = std::thread::spawn(move || {
            for (i, stream) in listener.incoming().take(3).enumerate() {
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
                    ["initialize", "notifications/initialized", "tools/list"][i]
                );
                let (status, kind, body) = match i {
                    0 => (
                        "200 OK",
                        "application/json",
                        r#"{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-03-26"}}"#,
                    ),
                    1 => ("202 Accepted", "application/json", ""),
                    _ => (
                        "200 OK",
                        "text/event-stream",
                        "event: message\r\ndata: {\"jsonrpc\":\"2.0\",\"id\":2,\"result\":{\"tools\":[]}}\r\n\r\n",
                    ),
                };
                write!(socket,"HTTP/1.1 {status}\r\nMcp-Session-Id: fixture\r\nContent-Type: {kind}\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{body}",body.len()).unwrap();
            }
        });
        let requests = r#"{"jsonrpc":"2.0","id":1,"method":"initialize"}
{"jsonrpc":"2.0","method":"notifications/initialized"}
{"jsonrpc":"2.0","id":2,"method":"tools/list"}
"#;
        let mut output = Vec::new();
        forward(
            Connection {
                origin,
                token: "test".into(),
            },
            requests.as_bytes(),
            &mut output,
        )
        .await
        .unwrap();
        server.join().unwrap();
        let text = String::from_utf8(output).unwrap();
        let replies: Vec<Value> = text
            .lines()
            .map(|l| serde_json::from_str(l).unwrap())
            .collect();
        assert_eq!(replies.len(), 2);
        assert_eq!(replies[1]["result"]["tools"], json!([]));
    }
}
