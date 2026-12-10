use super::{Connection, forward};
use serde_json::{Value, json};
use std::io::{BufRead, BufReader};
use std::path::Path;
use std::process::{Command, Stdio};

#[tokio::test]
#[ignore = "requires Node and the installed Yarn workspace dependencies"]
async fn routes_both_protocols_through_the_gateway_to_the_sdk() {
    let fixture = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/local_mcp_sdk.mjs");
    let mut server = Command::new("node")
        .arg(fixture)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut ready = BufReader::new(server.stdout.take().unwrap());
    let mut origin = String::new();
    ready.read_line(&mut origin).unwrap();
    assert!(origin.starts_with("http://127.0.0.1:"), "{origin:?}");

    let client = json!({"name":"bridge-test","version":"1"});
    let modern = |id, method, mut params: Value| {
        params["_meta"] = json!({
            "io.modelcontextprotocol/protocolVersion":"2026-07-28",
            "io.modelcontextprotocol/clientInfo":client,
            "io.modelcontextprotocol/clientCapabilities":{},
        });
        json!({"jsonrpc":"2.0","id":id,"method":method,"params":params})
    };
    let legacy_call = json!({"name":"echo","arguments":{"text":"legacy"}});
    let requests = [
        modern(1, "tools/list", json!({})),
        modern(
            2,
            "tools/call",
            json!({"name":"echo","arguments":{"text":"modern"}}),
        ),
        modern(
            3,
            "tools/call",
            json!({"name":"blok_list_skills","arguments":{}}),
        ),
        modern(
            4,
            "tools/call",
            json!({"name":"blok_query_database","arguments":{
                "workspace":"test-workspace","page":"library:skills","database":"library:skills","filters":[]
            }}),
        ),
        modern(5, "resources/read", json!({"uri":"fixture://café"})),
        json!({"jsonrpc":"2.0","id":6,"method":"tools/list","params":{"_meta":{
            "io.modelcontextprotocol/protocolVersion":"2026-07-28"
        }}}),
        json!({"jsonrpc":"2.0","id":7,"method":"initialize","params":{
            "protocolVersion":"2025-03-26","clientInfo":client,"capabilities":{}
        }}),
        json!({"jsonrpc":"2.0","method":"notifications/initialized"}),
        modern(8, "tools/list", json!({})),
        json!({"jsonrpc":"2.0","id":9,"method":"tools/list","params":{}}),
        json!({"jsonrpc":"2.0","id":10,"method":"tools/call","params":legacy_call}),
    ];
    let input = requests.map(|request| request.to_string()).join("\n");
    let home = tempfile::tempdir().unwrap();
    let mut output = Vec::new();
    let result = forward(
        Connection {
            origin: origin.trim().into(),
            token: "test".into(),
        },
        input.as_bytes(),
        &mut output,
        Some(home.path()),
    )
    .await;
    drop(server.stdin.take());
    assert!(server.wait().unwrap().success());
    result.unwrap();

    let replies: Vec<Value> = String::from_utf8(output)
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    assert_eq!(
        replies
            .iter()
            .map(|reply| reply["id"].as_i64().unwrap())
            .collect::<Vec<_>>(),
        (1..=10).collect::<Vec<_>>(),
        "{replies:#?}"
    );
    for id in [1, 8, 9] {
        let tools = &replies[id - 1]["result"]["tools"];
        assert_eq!(tools[0]["name"], "echo", "{replies:#?}");
        assert_eq!(tools[2]["name"], "blok_list_skills");
    }
    assert_eq!(replies[1]["result"]["content"][0]["text"], "modern");
    for reply in &replies[2..4] {
        assert_eq!(reply["result"]["resultType"], "complete", "{reply}");
        assert_eq!(
            reply["result"]["_meta"]["io.modelcontextprotocol/serverInfo"]["name"], "bridge-test",
            "{reply}"
        );
        assert!(reply["result"].get("ttlMs").is_none(), "{reply}");
    }
    assert_eq!(
        replies[2]["result"]["structuredContent"]["skills"],
        json!([]),
        "{}",
        replies[2]
    );
    assert_eq!(
        replies[3]["result"]["structuredContent"]["rows"],
        json!([]),
        "{}",
        replies[3]
    );
    assert_eq!(
        replies[4]["result"]["contents"][0]["text"],
        "fixture://café"
    );
    assert_eq!(replies[5]["error"]["code"], -32602);
    assert_eq!(
        replies[5]["error"]["message"],
        "Requête MCP locale refusée. (HTTP 400, X-Request-Id: bridge-sdk-test, MCP -32602)"
    );
    assert_eq!(replies[6]["result"]["protocolVersion"], "2025-03-26");
    assert_eq!(
        replies[9]["result"]["content"][0]["text"], "legacy",
        "{}",
        replies[9]
    );
}
