//! Every model driver gets the same tools for connectors, and the same path runs what it asks
//! for (ADR-0110).

#![cfg(unix)]

mod common;

use std::collections::VecDeque;
use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use common::{CliModelAccess, FakeActivity, HttpModelAccess, clock};
use serde_json::{Value, json};
use sigo_bots::{
    BOT_CONVERSATION_PROTOCOL_VERSION, BotsServiceState, BotsStore, Config, ConnectorsPort,
    ModelAccessPort,
};
use sigo_connectors::{
    AccessStanding, ConnectorApproval, ConnectorToolInput, ConnectorToolResult, ConnectorsError,
    ConversationKind, MissingAccess, ToolSearch, WantedAccess,
};
use sigo_protocol::bots::v1::{
    AnswerDecisionCardRequest, BotAvatar, CreateBotRequest, GetBotRequest, GetBotResponse,
    SendBotMessageRequest,
};
use sigo_types::BoxFuture;
use sigo_types::id::BotId;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;
use uuid::Uuid;

const CONNECTOR_TOOLS: [&str; 3] = [
    "connectors_request_connection",
    "connectors_search_tools",
    "connectors_call_tool",
];

/// One connection, whose only tool asks first.
#[derive(Default)]
struct FakeConnectors {
    ran: Mutex<Vec<String>>,
}

impl ConnectorsPort for FakeConnectors {
    fn describe_connections<'a>(
        &'a self,
        _bot_id: &'a BotId,
    ) -> BoxFuture<'a, Result<String, ConnectorsError>> {
        Box::pin(async { Ok("conn_1: Linear".to_owned()) })
    }

    fn search_tools(&self, search: ToolSearch) -> BoxFuture<'_, Result<String, ConnectorsError>> {
        Box::pin(async move { Ok(format!("{} fits CreateIssue", search.query)) })
    }

    fn execute_tool(
        &self,
        _conversation: ConversationKind,
        request: ConnectorToolInput,
    ) -> BoxFuture<'_, Result<ConnectorToolResult, ConnectorsError>> {
        Box::pin(async move {
            if !request.guardrail_approved {
                return Ok(ConnectorToolResult::NeedsApproval(ConnectorApproval {
                    code: "external_send".to_owned(),
                    message: "Asks first.".to_owned(),
                    intent_hash: String::new(),
                    connection_name: "Linear".to_owned(),
                }));
            }
            let ran = format!("{} {}", request.tool_name, request.args_json);
            self.ran.lock().unwrap().push(ran);
            Ok(ConnectorToolResult::Success {
                text: "Created SIGO-9".to_owned(),
                tainted: true,
                effect: "external_send".to_owned(),
                data_json: None,
            })
        })
    }

    fn missing_access<'a>(
        &'a self,
        _bot_id: &'a BotId,
        _wanted: &'a WantedAccess,
    ) -> BoxFuture<'a, Result<Option<MissingAccess>, ConnectorsError>> {
        Box::pin(async { Ok(None) })
    }

    fn access_standing<'a>(
        &'a self,
        _bot_id: &'a BotId,
        _missing: &'a MissingAccess,
    ) -> BoxFuture<'a, Result<AccessStanding, ConnectorsError>> {
        Box::pin(async { Ok(AccessStanding::Granted) })
    }
}

struct Root(PathBuf);

impl Root {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!("sigo-bots-drivers-{}", Uuid::new_v4()));
        sigo_store::ensure_private_dir(&root.join("state")).unwrap();
        Self(root)
    }
}

impl Drop for Root {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

struct Bench {
    state: Arc<BotsServiceState>,
    connectors: Arc<FakeConnectors>,
    bot_id: String,
}

impl Bench {
    /// A Bot with `brain` that got a message.
    async fn start(root: &Path, brain: Arc<dyn ModelAccessPort>) -> Self {
        let state_dir = root.join("state");
        let connectors = Arc::new(FakeConnectors::default());
        let port: Arc<dyn ConnectorsPort> = Arc::<FakeConnectors>::clone(&connectors);
        let config = Config::new(
            &state_dir,
            "env-drivers".parse().unwrap(),
            Some("Driver Mac".to_owned()),
            BotsStore::open_in_state_dir(&state_dir).await.unwrap(),
            Arc::new(FakeActivity::new()),
            CancellationToken::new(),
            CancellationToken::new(),
            TaskTracker::new(),
            Arc::new(common::SavedSocket(None)),
        )
        .with_clock(clock())
        .with_model_access(brain)
        .with_connectors(port);
        let state = Arc::new(BotsServiceState::open(config).await.unwrap());
        let created = state
            .create_bot(CreateBotRequest {
                name: "Driver".to_owned(),
                preset: "blank".to_owned(),
                avatar: Some(BotAvatar { seed: 3, tone: 2 }),
                responsibility: "File issues.".to_owned(),
                runtime: "local".to_owned(),
                agent_driver: "codex".to_owned(),
                imports: None,
            })
            .await
            .unwrap();
        let bot_id = created.bot.unwrap().id;
        state
            .turns
            .send_message(SendBotMessageRequest {
                bot_id: bot_id.clone(),
                text: "File the bug".to_owned(),
                operation_id: "op".to_owned(),
                untrusted_source: String::new(),
            })
            .await
            .unwrap();
        Self {
            state,
            connectors,
            bot_id,
        }
    }

    async fn bot(&self) -> GetBotResponse {
        self.state
            .get_bot(&GetBotRequest {
                bot_id: self.bot_id.clone(),
                protocol_version: BOT_CONVERSATION_PROTOCOL_VERSION,
            })
            .await
            .unwrap()
    }

    async fn says(&self, reply: &str) {
        eventually(reply, async || {
            let bot = self.bot().await;
            let said = |item: &sigo_protocol::bots::v1::BotConversationItem| {
                item.kind == "assistant_message" && item.payload_json.contains(reply)
            };
            bot.items.iter().any(said).then_some(())
        })
        .await;
    }
}

async fn eventually<T>(what: &str, mut probe: impl AsyncFnMut() -> Option<T>) -> T {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(20);
    loop {
        if let Some(value) = probe().await {
            return value;
        }
        assert!(tokio::time::Instant::now() < deadline, "no {what}");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

/// A model endpoint that gives `answers` in turn and keeps every request.
async fn model_endpoint(answers: Vec<(u16, Value)>) -> (String, Arc<Mutex<Vec<Value>>>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let requests = Arc::new(Mutex::new(Vec::new()));
    let kept = Arc::clone(&requests);
    let mut answers = VecDeque::from(answers);
    tokio::spawn(async move {
        while let Some((status, answer)) = answers.pop_front() {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut received = Vec::new();
            let mut chunk = [0u8; 8192];
            let body = loop {
                let read = stream.read(&mut chunk).await.unwrap();
                assert_ne!(read, 0, "the request ended early");
                received.extend_from_slice(&chunk[..read]);
                let Some(end) = received.windows(4).position(|w| w == b"\r\n\r\n") else {
                    continue;
                };
                if let Ok(body) = serde_json::from_slice::<Value>(&received[end + 4..]) {
                    break body;
                }
            };
            kept.lock().unwrap().push(body);
            let answer = answer.to_string();
            let head = format!(
                "HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                answer.len()
            );
            stream.write_all(head.as_bytes()).await.unwrap();
            stream.write_all(answer.as_bytes()).await.unwrap();
        }
    });
    (url, requests)
}

/// An answer of the model in the words of `protocol`: a call of a tool, or text.
fn asks(protocol: &str, tool: &str, input: &Value) -> (u16, Value) {
    let answer = if protocol == "anthropic-messages" {
        json!({ "content": [{ "type": "tool_use", "id": "t", "name": tool, "input": input }] })
    } else {
        json!({ "choices": [{ "message": { "content": null, "tool_calls": [
            { "id": "call_0", "type": "function", "function": { "name": tool, "arguments": input.to_string() } }
        ]}}]})
    };
    (200, answer)
}

fn replies(protocol: &str, text: &str) -> (u16, Value) {
    let answer = if protocol == "anthropic-messages" {
        json!({ "content": [{ "type": "text", "text": text }] })
    } else {
        json!({ "choices": [{ "message": { "content": text } }] })
    };
    (200, answer)
}

/// `(name, description, parameters)` of the tools for connectors that a driver declared.
fn connector_tools(declared: &[Value]) -> Vec<[Value; 3]> {
    declared
        .iter()
        .map(|tool| tool.get("function").unwrap_or(tool))
        .filter(|tool| CONNECTOR_TOOLS.contains(&tool["name"].as_str().unwrap()))
        .map(|tool| {
            let parameters = ["inputSchema", "input_schema", "parameters"]
                .iter()
                .find_map(|key| tool.get(*key));
            [
                tool["name"].clone(),
                tool["description"].clone(),
                parameters.unwrap().clone(),
            ]
        })
        .collect()
}

/// The names of all tools that a CLI gets over the MCP bridge.
async fn tools_of_cli(program: &str) -> Vec<Value> {
    let root = Root::new();
    let executable = root.0.join(program);
    fs::write(
        &executable,
        r#"#!/bin/sh
input=$(cat)
curl -sS -X POST "$SIGO_MCP_URL" -H "Authorization: Bearer $SIGO_MCP_TOKEN" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' > "$(dirname "$0")/tools"
echo '{"type":"result","session_id":"s","result":"Listed."}'
"#,
    )
    .unwrap();
    fs::set_permissions(&executable, fs::Permissions::from_mode(0o755)).unwrap();
    let bench = Bench::start(&root.0, Arc::new(CliModelAccess { executable })).await;
    bench.says("Listed.").await;
    bench.state.shutdown();
    let listed: Value =
        serde_json::from_str(&fs::read_to_string(root.0.join("tools")).unwrap()).unwrap();
    listed["result"]["tools"].as_array().unwrap().clone()
}

#[tokio::test(flavor = "multi_thread")]
async fn every_driver_gets_the_same_tools_and_runs_them_the_same_way() {
    let claude = tools_of_cli("claude").await;
    let codex = tools_of_cli("codex").await;
    assert_eq!(claude, codex);
    let offered = connector_tools(&claude);
    assert_eq!(offered.len(), CONNECTOR_TOOLS.len());

    for protocol in ["anthropic-messages", "openai-completions"] {
        let call = json!({
            "connectionId": "conn_1",
            "toolName": "CreateIssue",
            "args": { "title": "Broken" }
        });
        let (base_url, requests) = model_endpoint(vec![
            asks(
                protocol,
                "connectors_search_tools",
                &json!({ "query": "create issue" }),
            ),
            asks(protocol, "connectors_call_tool", &call),
            replies(protocol, "Filed."),
        ])
        .await;
        let root = Root::new();
        let bench = Bench::start(&root.0, Arc::new(HttpModelAccess { protocol, base_url })).await;

        let card = eventually("card", async || {
            let bot = bench.bot().await;
            let mut cards = bot.decision_cards_json.iter();
            cards.find_map(|raw| {
                let card: Value = serde_json::from_str(raw).unwrap();
                (card["kind"] == "guardrail").then_some(card)
            })
        })
        .await;
        assert_eq!(*bench.connectors.ran.lock().unwrap(), [""; 0]);
        let answered = bench
            .state
            .turns
            .answer_decision(AnswerDecisionCardRequest {
                bot_id: bench.bot_id.clone(),
                card_id: card["id"].as_str().unwrap().to_owned(),
                expected_version: 1,
                answer_json: r#"{"decision":"approve"}"#.to_owned(),
                device_label: "Test".to_owned(),
            })
            .await
            .unwrap();
        assert!(answered.ok, "{answered:?}");
        bench.says("Filed.").await;
        assert_eq!(
            *bench.connectors.ran.lock().unwrap(),
            [r#"CreateIssue {"title":"Broken"}"#]
        );
        bench.state.shutdown();

        let requests = requests.lock().unwrap();
        assert_eq!(requests.len(), 3);
        assert_eq!(
            requests[0]["tools"].as_array().unwrap().len(),
            claude.len(),
            "{protocol}"
        );
        assert_eq!(
            connector_tools(requests[0]["tools"].as_array().unwrap()),
            offered
        );
        let last = requests[2]["messages"].to_string();
        assert!(last.contains("create issue fits CreateIssue"), "{last}");
        assert!(last.contains("[ToolResult CreateIssue]: Created SIGO-9"));
    }
}

#[tokio::test]
async fn a_model_that_takes_no_tools_still_answers() {
    let protocol = "openai-completions";
    let refusal = json!({ "error": { "message": "model x does not support tools" } });
    let (base_url, requests) =
        model_endpoint(vec![(400, refusal), replies(protocol, "Only words.")]).await;
    let root = Root::new();
    let bench = Bench::start(&root.0, Arc::new(HttpModelAccess { protocol, base_url })).await;
    bench.says("Only words.").await;
    bench.state.shutdown();
    let requests = requests.lock().unwrap();
    assert!(requests[0].get("tools").is_some());
    assert!(requests[1].get("tools").is_none());
}
