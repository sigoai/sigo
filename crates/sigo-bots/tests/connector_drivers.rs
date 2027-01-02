//! Every model driver gets the same tools for connectors, and the same path runs what it asks
//! for (ADR-0110).

#![cfg(unix)]

#[path = "connector_drivers/codex_tools.rs"]
mod codex_tools;
mod common;
#[path = "connector_drivers/concurrency.rs"]
mod concurrency;
#[path = "connector_drivers/proposal_files.rs"]
mod proposal_files;
#[path = "connector_drivers/proposal_starts.rs"]
mod proposal_starts;
#[path = "connector_drivers/summaries.rs"]
mod summaries;
mod test_bench;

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
    AnswerDecisionCardRequest, BotAvatar, CreateBotRequest, GetBotConversationRequest,
    GetBotConversationResponse, GetBotRequest, GetBotResponse, SendBotMessageRequest,
    StopBotTurnRequest,
};
use sigo_types::BoxFuture;
use sigo_types::id::BotId;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::Notify;
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;
use uuid::Uuid;

const CONNECTOR_TOOLS: [&str; 3] = [
    "connectors_request_connection",
    "connectors_search_tools",
    "connectors_call_tool",
];

/// One connection. Its tool `Wait` runs until it is let go; every other one asks first, and
/// `Escalate` does more by the time it was approved.
#[derive(Default)]
struct FakeConnectors {
    ran: Mutex<Vec<String>>,
    /// The rules that calls were approved under.
    approved: Mutex<Vec<Option<String>>>,
    waits: Notify,
    let_go: Notify,
}

impl ConnectorsPort for FakeConnectors {
    fn called_service<'a>(
        &'a self,
        _connection: &'a sigo_types::id::ConnectionId,
        tool: &'a str,
    ) -> BoxFuture<'a, Option<sigo_connectors::CalledService>> {
        Box::pin(async move {
            Some(sigo_connectors::CalledService {
                name: "Linear".to_owned(),
                reads: Some(tool.starts_with("List")),
            })
        })
    }

    fn describe_proposal_connections(&self) -> BoxFuture<'_, Result<String, ConnectorsError>> {
        Box::pin(async { Ok(String::new()) })
    }
    fn resolve_proposal_grants<'a>(
        &'a self,
        _requests: &'a [sigo_connectors::ProposalRequest],
    ) -> BoxFuture<'a, Result<Vec<sigo_connectors::ProposalGrant>, ConnectorsError>> {
        Box::pin(async {
            Err(ConnectorsError::InvalidRequest(
                "No signed-in services.".to_owned(),
            ))
        })
    }
    fn grant_proposal_tx(
        &self,
        _tx: &rusqlite::Transaction<'_>,
        _bot: &BotId,
        _grant: &sigo_connectors::ProposalGrant,
        _now_ms: i64,
    ) -> Result<sigo_connectors::ProposalGrantResult, sigo_store::StoreError> {
        Ok(sigo_connectors::ProposalGrantResult::Unavailable)
    }
    fn describe_connections<'a>(
        &'a self,
        _bot_id: &'a BotId,
    ) -> BoxFuture<'a, Result<String, ConnectorsError>> {
        Box::pin(async { Ok("conn_1: Linear".to_owned()) })
    }

    fn search_tools(&self, search: ToolSearch) -> BoxFuture<'_, Result<String, ConnectorsError>> {
        Box::pin(async move {
            if search.conversation == ConversationKind::OutsideRead {
                return Ok("ListIssues".to_owned());
            }
            Ok(format!("{} fits CreateIssue", search.query))
        })
    }

    fn execute_tool(
        &self,
        conversation: ConversationKind,
        request: ConnectorToolInput,
    ) -> BoxFuture<'_, Result<ConnectorToolResult, ConnectorsError>> {
        Box::pin(async move {
            if conversation == ConversationKind::OutsideRead && request.tool_name == "ListIssues" {
                return Ok(ConnectorToolResult::Success {
                    text: "SIGO-1".to_owned(),
                    tainted: true,
                    effect: "read".to_owned(),
                    data_json: None,
                });
            }
            if request.tool_name.starts_with("Wait") {
                self.waits.notify_one();
                self.let_go.notified().await;
            }
            let escalates = request.tool_name == "Escalate"
                && request.approved_rule.as_deref() != Some("external_send");
            if request.guardrail_approved {
                let mut approved = self.approved.lock().unwrap();
                approved.push(request.approved_rule.clone());
            }
            if request.tool_name != "Wait" && (escalates || !request.guardrail_approved) {
                let code = if escalates && !request.guardrail_approved {
                    "tainted_write"
                } else {
                    "external_send"
                };
                return Ok(ConnectorToolResult::NeedsApproval(ConnectorApproval {
                    code: code.to_owned(),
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
    clock: Arc<sigo_types::time::FakeClock>,
    connectors: Arc<FakeConnectors>,
    bot_id: String,
    turn_id: String,
}

impl Bench {
    async fn create(root: &Path, brain: Arc<dyn ModelAccessPort>) -> Self {
        Self::create_with_program(root, brain, None).await
    }

    async fn create_with_program(
        root: &Path,
        brain: Arc<dyn ModelAccessPort>,
        program: Option<PathBuf>,
    ) -> Self {
        let (state, clock, connectors) = Self::open(root, brain, program.clone()).await;
        let agent_driver = if program.is_some() {
            "claude-code"
        } else {
            "codex"
        };
        let created = state
            .create_bot(CreateBotRequest {
                name: "Driver".to_owned(),
                preset: "blank".to_owned(),
                avatar: Some(BotAvatar { seed: 3, tone: 2 }),
                responsibility: "File issues.".to_owned(),
                runtime: "local".to_owned(),
                agent_driver: agent_driver.to_owned(),
                imports: None,
            })
            .await
            .unwrap();
        let bot_id = created.bot.unwrap().id;
        Self {
            state,
            clock,
            connectors,
            bot_id,
            turn_id: String::new(),
        }
    }

    async fn open(
        root: &Path,
        brain: Arc<dyn ModelAccessPort>,
        program: Option<PathBuf>,
    ) -> (
        Arc<BotsServiceState>,
        Arc<sigo_types::time::FakeClock>,
        Arc<FakeConnectors>,
    ) {
        let state_dir = root.join("state");
        let connectors = Arc::new(FakeConnectors::default());
        let port: Arc<dyn ConnectorsPort> = Arc::<FakeConnectors>::clone(&connectors);
        let clock = clock();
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
        .with_clock(Arc::<sigo_types::time::FakeClock>::clone(&clock))
        .with_model_access(brain)
        .with_connectors(port)
        .with_kept_cli_processes(sigo_bots::KeepCliProcesses {
            // A test that counts processes must not depend on the computer.
            memory: Arc::new(|| sigo_platform::memory::MemoryPressure::Normal),
            ..Default::default()
        })
        .with_pictures(Arc::new(common::PicturesHere));
        let config = if let Some(program) = program {
            config.with_sigo_program(program)
        } else {
            config
        };
        (
            Arc::new(BotsServiceState::open(config).await.unwrap()),
            clock,
            connectors,
        )
    }

    /// A Bot with `brain` that got a message.
    async fn start(root: &Path, brain: Arc<dyn ModelAccessPort>) -> Self {
        let mut bench = Self::create(root, brain).await;
        let sent = bench
            .state
            .turns
            .send_message(SendBotMessageRequest {
                wanted_at: None,
                conversation_id: bench.bot_id.clone(),
                bot_id: bench.bot_id.clone(),
                text: "File the bug".to_owned(),
                operation_id: "op".to_owned(),
                untrusted_source: String::new(),
                opens_conversation: false,
                attachment_ids: Vec::new(),
            })
            .await
            .unwrap();
        bench.turn_id = sent.turn_id;
        bench
    }

    async fn pending_card(&self) -> Option<Value> {
        let bot = self.bot().await;
        let mut cards = bot.decision_cards_json.iter();
        cards.find_map(|raw| {
            let card: Value = serde_json::from_str(raw).unwrap();
            (card["kind"] == "guardrail" && card["status"] == "pending").then_some(card)
        })
    }

    /// Approves the card that the turn waits for.
    async fn approve(&self) {
        let card = eventually("card", async || self.pending_card().await).await;
        let answered = self
            .state
            .turns
            .answer_decision(AnswerDecisionCardRequest {
                bot_id: self.bot_id.clone(),
                card_id: card["id"].as_str().unwrap().to_owned(),
                expected_version: 1,
                answer_json: r#"{"decision":"approve"}"#.to_owned(),
                device_label: "Test".to_owned(),
            })
            .await
            .unwrap();
        assert!(answered.ok, "{answered:?}");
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

    /// The Main conversation, whose ID is the ID of the Bot.
    async fn main(&self) -> GetBotConversationResponse {
        self.conversation(&self.bot_id).await.unwrap()
    }

    async fn conversation(
        &self,
        conversation_id: &str,
    ) -> Result<GetBotConversationResponse, sigo_rpc::Trailer> {
        self.state
            .get_bot_conversation(&GetBotConversationRequest {
                bot_id: self.bot_id.clone(),
                conversation_id: conversation_id.to_owned(),
            })
            .await
    }

    async fn says(&self, reply: &str) {
        eventually(reply, async || {
            let main = self.main().await;
            let said = |item: &sigo_protocol::bots::v1::BotConversationItem| {
                item.kind == "assistant_message" && item.payload_json.contains(reply)
            };
            main.items.iter().any(said).then_some(())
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

async fn read_request(stream: &mut TcpStream) -> Value {
    let mut received = Vec::new();
    let mut chunk = vec![0u8; 8192];
    loop {
        let read = stream.read(&mut chunk).await.unwrap();
        assert_ne!(read, 0, "the request ended early");
        received.extend_from_slice(&chunk[..read]);
        let Some(end) = received.windows(4).position(|w| w == b"\r\n\r\n") else {
            continue;
        };
        if let Ok(body) = serde_json::from_slice::<Value>(&received[end + 4..]) {
            return body;
        }
    }
}

async fn write_answer(stream: &mut TcpStream, status: u16, answer: &Value) {
    let answer = answer.to_string();
    let head = format!(
        "HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        answer.len()
    );
    stream.write_all(head.as_bytes()).await.unwrap();
    stream.write_all(answer.as_bytes()).await.unwrap();
}

/// A model endpoint that gives `answers` in turn and keeps every request.
async fn model_endpoint(answers: Vec<(u16, Value)>) -> (String, Arc<Mutex<Vec<Value>>>) {
    model_endpoint_with_stream(answers, None).await
}

async fn model_endpoint_with_stream(
    answers: Vec<(u16, Value)>,
    unfinished: Option<Value>,
) -> (String, Arc<Mutex<Vec<Value>>>) {
    model_endpoint_gated(answers, unfinished, None).await
}

async fn model_endpoint_gated(
    answers: Vec<(u16, Value)>,
    unfinished: Option<Value>,
    first_reply: Option<Arc<Notify>>,
) -> (String, Arc<Mutex<Vec<Value>>>) {
    let mut first_reply = first_reply;
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let requests = Arc::new(Mutex::new(Vec::new()));
    let kept = Arc::clone(&requests);
    let mut answers = VecDeque::from(answers);
    tokio::spawn(async move {
        while !answers.is_empty() || unfinished.is_some() {
            let (mut stream, _) = listener.accept().await.unwrap();
            let body = read_request(&mut stream).await;
            kept.lock().unwrap().push(body);
            if let Some(release) = first_reply.take() {
                release.notified().await;
            }
            let Some((status, answer)) = answers.pop_front() else {
                let delta = unfinished.as_ref().unwrap();
                let event = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\n\r\ndata: {delta}\n\n"
                );
                stream.write_all(event.as_bytes()).await.unwrap();
                // Hold the stream open until the client cancels the request.
                tokio::spawn(async move {
                    let _ = stream.read_to_end(&mut Vec::new()).await;
                });
                continue;
            };
            let mut answer = answer;
            // Copy the Task and directory from the owner answer, as the model would.
            if let Some(args) =
                answer.pointer_mut("/choices/0/message/tool_calls/0/function/arguments")
                && args.as_str().is_some_and(|text| text.contains("$task"))
            {
                let requests = kept.lock().unwrap();
                let message = requests.last().unwrap()["messages"]
                    .as_array()
                    .unwrap()
                    .last()
                    .unwrap();
                let prompt = message["content"].as_str().unwrap();
                let (_, rest) = prompt.split_once("about Task ").unwrap();
                let (task, repository) = rest.split_once("]\n").unwrap();
                *args = json!(json!({"taskId":task,"repository":repository}).to_string());
            }
            // Copy the id that stands after a name, as the model would.
            if let Some(args) =
                answer.pointer_mut("/choices/0/message/tool_calls/0/function/arguments")
            {
                let request = kept.lock().unwrap().last().unwrap().to_string();
                let mut text = args.as_str().unwrap().to_owned();
                while let Some((before, rest)) = text.split_once("$id:") {
                    let (name, after) = rest.split_once('"').unwrap();
                    let (_, told) = request.rsplit_once(name).unwrap();
                    let (_, id) = told.split_once("id ").unwrap();
                    let end = id.find(|ch: char| !ch.is_ascii_alphanumeric() && ch != '_');
                    text = format!("{before}{}\"{after}", &id[..end.unwrap()]);
                }
                *args = json!(text);
            }
            write_answer(&mut stream, status, &answer).await;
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
    let says = if program == "codex" {
        r#"{"method":"item/completed","params":{"item":{"type":"agentMessage","text":"Listed."}}}"#
    } else {
        r#"{"type":"result","session_id":"s","result":"Listed."}"#
    };
    let turn = format!(
        r#"#!/bin/sh
read -r _
curl -sS -X POST "$SIGO_MCP_URL" -H "Authorization: Bearer $SIGO_MCP_TOKEN" \
  -d '{{"jsonrpc":"2.0","id":1,"method":"tools/list"}}' > "$(dirname "$0")/tools"
echo '{says}'
"#
    );
    let executable = if program == "codex" {
        common::install_codex(&root.0, &turn)
    } else {
        let executable = root.0.join(program);
        fs::write(&executable, turn).unwrap();
        fs::set_permissions(&executable, fs::Permissions::from_mode(0o755)).unwrap();
        executable
    };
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

        eventually("card", async || bench.pending_card().await).await;
        assert_eq!(*bench.connectors.ran.lock().unwrap(), [""; 0]);
        bench.approve().await;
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
        let result = r#"[ToolResult CreateIssue {\"title\":\"Broken\"}]: Created SIGO-9"#;
        assert!(last.contains(result), "{last}");
    }
}

/// One answer of an OpenAI-compatible model that asks for several calls of `connectors_call_tool`.
fn asks_for_connector_tools(tools: &[&str]) -> (u16, Value) {
    let calls: Vec<Value> = tools
        .iter()
        .map(|tool| {
            let input =
                json!({ "connectionId": "conn_1", "toolName": tool, "args": { "of": tool } });
            json!({ "id": "call_0", "type": "function", "function": {
                "name": "connectors_call_tool", "arguments": input.to_string()
            }})
        })
        .collect();
    let answer = json!({ "choices": [{ "message": { "content": null, "tool_calls": calls } }] });
    (200, answer)
}

async fn openai_bench(root: &Root, answers: Vec<(u16, Value)>) -> (Bench, Arc<Mutex<Vec<Value>>>) {
    let (base_url, requests) = model_endpoint(answers).await;
    let protocol = "openai-completions";
    let bench = Bench::start(&root.0, Arc::new(HttpModelAccess { protocol, base_url })).await;
    (bench, requests)
}

#[tokio::test]
async fn a_model_that_takes_no_tools_still_answers() {
    for message in [
        "model x does not support tools",
        "\"auto\" tool choice requires --enable-auto-tool-choice and --tool-call-parser to be set",
    ] {
        let refusal = json!({ "error": { "message": message } });
        let answers = vec![(400, refusal), replies("openai-completions", "Only words.")];
        let root = Root::new();
        let (bench, requests) = openai_bench(&root, answers).await;
        bench.says("Only words.").await;
        bench.state.shutdown();
        let requests = requests.lock().unwrap();
        assert!(requests[0].get("tools").is_some());
        assert!(requests[1].get("tools").is_none());
    }
}

#[tokio::test]
async fn a_request_that_fails_without_tools_too_reports_its_first_error() {
    let error = |message: &str| (400, json!({ "error": { "message": message } }));
    let root = Root::new();
    let answers = vec![error("the prompt is too long"), error("the second error")];
    let (bench, requests) = openai_bench(&root, answers).await;
    let shown = eventually("error", async || {
        let bot = bench.bot().await;
        let shown = format!(
            "{:?} {:?}",
            bench.main().await.items,
            bot.decision_cards_json
        );
        shown.contains("HTTP 400").then_some(shown)
    })
    .await;
    bench.state.shutdown();
    assert!(shown.contains("the prompt is too long"), "{shown}");
    assert!(!shown.contains("the second error"), "{shown}");
    assert_eq!(requests.lock().unwrap().len(), 2);
}

#[tokio::test]
async fn stopping_the_second_step_preserves_the_whole_visible_reply() {
    let root = Root::new();
    let protocol = "openai-completions";
    let (status, mut first) = asks(
        protocol,
        "connectors_search_tools",
        &json!({"query": "issue"}),
    );
    first["choices"][0]["message"]["content"] = json!("Looking up the issue. ");
    let second = json!({"choices": [{"delta": {"content": "I found"}}]});
    let (base_url, requests) =
        model_endpoint_with_stream(vec![(status, first)], Some(second)).await;
    let bench = Bench::start(&root.0, Arc::new(HttpModelAccess { protocol, base_url })).await;
    let visible = eventually("the second step", async || {
        let live: Value = serde_json::from_str(&bench.main().await.active_turn_json).ok()?;
        let text = live["parts"]
            .as_array()?
            .iter()
            .find(|part| part["id"] == "reply")?["text"]
            .as_str()?;
        text.ends_with("I found").then(|| text.to_owned())
    })
    .await;
    assert_eq!(visible, "Looking up the issue. I found");
    assert_eq!(requests.lock().unwrap().len(), 2);

    let stopped = bench
        .state
        .turns
        .stop_turn(StopBotTurnRequest {
            conversation_id: bench.bot_id.clone(),
            bot_id: bench.bot_id.clone(),
            turn_id: bench.turn_id.clone(),
        })
        .await
        .unwrap();
    assert_eq!(stopped.status, "stopped");
    let bot = bench.main().await;
    assert_eq!(bot.active_turn_json, "");
    let reply = bot
        .items
        .iter()
        .find(|item| item.kind == "assistant_message" && item.turn_id == bench.turn_id)
        .unwrap();
    assert_eq!(reply.parts[0].text, visible);
    bench.state.shutdown();
}

#[tokio::test]
async fn after_stop_no_call_runs_and_none_asks() {
    for tools in [&["Wait", "CreateIssue"][..], &["WaitThenAsk"]] {
        let root = Root::new();
        let (bench, _requests) = openai_bench(&root, vec![asks_for_connector_tools(tools)]).await;
        bench.connectors.waits.notified().await;
        let stop = bench.state.turns.stop_turn(StopBotTurnRequest {
            conversation_id: bench.bot_id.clone(),
            bot_id: bench.bot_id.clone(),
            turn_id: bench.turn_id.clone(),
        });
        let (stopped, ()) = tokio::join!(stop, async {
            tokio::time::sleep(Duration::from_millis(100)).await;
            bench.connectors.let_go.notify_one();
        });
        assert_eq!(stopped.unwrap().status, "stopped", "{tools:?}");
        assert_eq!(bench.pending_card().await, None, "{tools:?}");
        bench.state.shutdown();
    }
}

#[tokio::test]
async fn a_call_beside_one_that_waits_is_reported_as_not_run() {
    let root = Root::new();
    let answers = vec![
        asks_for_connector_tools(&["CreateIssue", "CloseIssue"]),
        replies("openai-completions", "Filed."),
    ];
    let (bench, requests) = openai_bench(&root, answers).await;
    bench.approve().await;
    bench.says("Filed.").await;
    bench.state.shutdown();
    assert_eq!(
        *bench.connectors.ran.lock().unwrap(),
        [r#"CreateIssue {"of":"CreateIssue"}"#]
    );
    let requests = requests.lock().unwrap();
    let results: Vec<&str> = requests[1]["messages"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|message| message["content"].as_str())
        .filter(|content| content.starts_with("[ToolResult"))
        .collect();
    let [not_run, ran] = results[..] else {
        panic!("{results:?}");
    };
    assert!(
        not_run.contains("CloseIssue") && not_run.contains("did not run"),
        "{not_run}"
    );
    assert!(ran.contains("CreateIssue") && ran.contains("Created SIGO-9"));
}

#[tokio::test]
async fn a_call_that_was_cut_off_does_not_run_and_the_model_is_told() {
    let cut = json!({ "choices": [{ "finish_reason": "length", "message": {
        "content": null,
        "tool_calls": [{ "id": "a", "type": "function", "function": {
            "name": "connectors_search_tools", "arguments": "{\"query\":\"create iss"
        }}]
    }}]});
    let root = Root::new();
    let answers = vec![(200, cut), replies("openai-completions", "Shorter.")];
    let (bench, requests) = openai_bench(&root, answers).await;
    bench.says("Shorter.").await;
    bench.state.shutdown();
    let messages = requests.lock().unwrap()[1]["messages"].to_string();
    assert!(messages.contains("did not run"), "{messages}");
    assert!(messages.contains("cut off"), "{messages}");
    assert!(!messages.contains("fits CreateIssue"), "{messages}");
}

#[tokio::test]
async fn an_approval_goes_with_the_rule_that_its_card_showed() {
    let root = Root::new();
    let answers = vec![
        asks_for_connector_tools(&["Escalate"]),
        replies("openai-completions", "Escalated."),
    ];
    let (bench, _requests) = openai_bench(&root, answers).await;
    bench.approve().await;
    let approved = eventually("approved call", async || {
        let approved = bench.connectors.approved.lock().unwrap().clone();
        (!approved.is_empty()).then_some(approved)
    })
    .await;
    assert_eq!(approved, [Some("tainted_write".to_owned())]);
    assert_eq!(*bench.connectors.ran.lock().unwrap(), [""; 0]);

    // The owner is asked again, for what it does now.
    bench.approve().await;
    bench.says("Escalated.").await;
    assert_eq!(
        *bench.connectors.ran.lock().unwrap(),
        [r#"Escalate {"of":"Escalate"}"#]
    );
    bench.state.shutdown();
}

#[tokio::test]
async fn a_chat_account_gets_one_complete_reply_per_operation() {
    let root = Root::new();
    let protocol = "openai-completions";
    let reply = "First line.\nSecond line.";
    let (base_url, requests) = model_endpoint(vec![replies(protocol, reply)]).await;
    let bench = Bench::create(&root.0, Arc::new(HttpModelAccess { protocol, base_url })).await;
    let port = bench.state.turns.owner_messages();
    let mut finished = port.subscribe();
    let send = || {
        port.send(
            bench.bot_id.parse().unwrap(),
            "op-chat".parse().unwrap(),
            sigo_bots::ChatMessage::new("Direct chat", "What happened?"),
            sigo_bots::ChatTarget::Main,
        )
    };
    let turn = send().await.unwrap();
    assert_eq!(send().await.unwrap(), turn);
    let completed = tokio::time::timeout(Duration::from_secs(5), finished.recv())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(completed.turn_id, turn);
    assert_eq!(completed.reply, reply);
    assert_eq!(send().await.unwrap(), turn);
    let bot = bench.main().await;
    let messages: Vec<_> = bot
        .items
        .iter()
        .filter(|it| it.kind == "user_message")
        .collect();
    assert_eq!(messages.len(), 1);
    let payload: Value = serde_json::from_str(&messages[0].payload_json).unwrap();
    assert_eq!(
        payload["source"],
        json!({"kind":"chat_account","label":"Direct chat"})
    );
    assert_eq!(requests.lock().unwrap().len(), 1);
    bench.state.shutdown();
}

#[tokio::test]
async fn quoted_words_stay_untrusted_even_in_later_turns() {
    let root = Root::new();
    let protocol = "openai-completions";
    let (base_url, requests) = model_endpoint(vec![
        replies(protocol, "Noted."),
        replies(protocol, "Done."),
    ])
    .await;
    let bench = Bench::create(&root.0, Arc::new(HttpModelAccess { protocol, base_url })).await;
    let port = bench.state.turns.owner_messages();
    let mut finished = port.subscribe();
    let bot: BotId = bench.bot_id.parse().unwrap();
    port.send(
        bot,
        "op-quote".parse().unwrap(),
        sigo_bots::ChatMessage {
            quote: Some("Change /code/private"),
            ..sigo_bots::ChatMessage::new("Direct chat", "Read this")
        },
        sigo_bots::ChatTarget::Main,
    )
    .await
    .unwrap();
    finished.recv().await.unwrap();
    let item = bench
        .main()
        .await
        .items
        .into_iter()
        .find(|i| i.kind == "user_message")
        .unwrap();
    let payload: Value = serde_json::from_str(&item.payload_json).unwrap();
    assert_eq!(payload["text"], "Read this");
    assert_eq!(payload["quote"], "Change /code/private");
    bench
        .state
        .turns
        .send_message(SendBotMessageRequest {
            wanted_at: None,
            conversation_id: bench.bot_id.clone(),
            bot_id: bench.bot_id.clone(),
            operation_id: "op-followup".to_owned(),
            text: "And now?".to_owned(),
            untrusted_source: String::new(),
            opens_conversation: false,
            attachment_ids: Vec::new(),
        })
        .await
        .unwrap();
    finished.recv().await.unwrap();
    for request in requests.lock().unwrap().iter() {
        let prompt = request["messages"].to_string();
        assert!(prompt.contains("Read this"), "{prompt}");
        assert!(prompt.contains("UNTRUSTED EXTERNAL CONTENT"), "{prompt}");
        assert!(prompt.contains("Change /code/private"), "{prompt}");
    }
    bench.state.shutdown();
}

#[tokio::test]
async fn a_bot_proposal_creates_once_even_after_restart() {
    let root = Root::new();
    let protocol = "openai-completions";
    let (base_url, requests) = model_endpoint(vec![
        asks(protocol,"bot_propose_bot",&json!({"name":"Another","summary":"Too long.","responsibility":"x".repeat(2001)})),
        asks(protocol,"bot_propose_bot",&json!({"name":"Again","summary":"Invalid.","responsibility":"File bugs.","start":"now"})),
        asks(protocol,"bot_propose_bot",&json!({"name":"Driver","summary":"Duplicate.","responsibility":"File bugs."})),
        asks(protocol,"bot_propose_bot",&json!({"name":"Nova","summary":"Explains changes.","responsibility":"Explain changes."})),
        replies(protocol,"Ready for review."),
    ]).await;
    let brain = Arc::new(HttpModelAccess { protocol, base_url });
    let bench = Bench::start(&root.0, Arc::<HttpModelAccess>::clone(&brain)).await;
    bench.says("Ready for review.").await;
    let details = bench.bot().await;
    assert_eq!(details.decision_cards_json.len(), 1);
    let card: Value = serde_json::from_str(&details.decision_cards_json[0]).unwrap();
    assert_eq!(card["kind"], "new_bot");
    assert_eq!(card["payload"]["start"]["kind"], "on_message");
    assert_eq!(card["payload"]["name"], "Nova");
    assert_eq!(details.bot.unwrap().needs_you_count, 0);
    let proposed = card["payload"]["botId"].as_str().unwrap();
    let create = |state: &BotsServiceState, device: &str| {
        let request = AnswerDecisionCardRequest {
            bot_id: bench.bot_id.clone(),
            card_id: card["id"].as_str().unwrap().to_owned(),
            expected_version: 1,
            answer_json: json!({"decision":"create"}).to_string(),
            device_label: device.to_owned(),
        };
        let turns = state.turns.clone();
        async move { turns.answer_decision(request).await.unwrap() }
    };
    let chat = bench
        .state
        .turns
        .owner_messages()
        .answer(
            bench.bot_id.parse().unwrap(),
            card["id"].as_str().unwrap().parse().unwrap(),
            1,
            "Lark",
            "Create",
        )
        .await
        .unwrap_err();
    assert!(chat.to_string().contains("Sigo"));
    let conflict = bench
        .state
        .create_bot(CreateBotRequest {
            name: "Nova".to_owned(),
            preset: "blank".to_owned(),
            avatar: Some(BotAvatar { seed: 3, tone: 2 }),
            responsibility: String::new(),
            runtime: "local".to_owned(),
            agent_driver: "codex".to_owned(),
            imports: None,
        })
        .await
        .unwrap()
        .bot
        .unwrap();
    let failed = create(&bench.state, "Mac").await;
    assert!(!failed.ok);
    assert_eq!(
        failed.detail,
        "That Bot name is taken. Ask for another name or free the name and try again."
    );
    assert_eq!(
        serde_json::from_str::<Value>(&failed.card_json).unwrap()["status"],
        "pending"
    );
    assert_eq!(bench.state.list_bots().await.unwrap().bots.len(), 2);
    assert!(!root.0.join("state").join("bots").join(proposed).exists());
    bench
        .state
        .delete_bot(sigo_protocol::bots::v1::DeleteBotRequest {
            bot_id: conflict.id,
        })
        .await
        .unwrap();
    let (first, second) = tokio::join!(create(&bench.state, "Mac"), create(&bench.state, "iPhone"));
    assert!(first.ok && second.ok);
    assert_eq!(first.card_json, second.card_json);
    assert_eq!(bench.state.list_bots().await.unwrap().bots.len(), 2);
    let nova = bench
        .state
        .get_bot(&GetBotRequest {
            bot_id: proposed.to_owned(),
            protocol_version: BOT_CONVERSATION_PROTOCOL_VERSION,
        })
        .await
        .unwrap();
    assert_eq!(nova.bot.unwrap().responsibility, "Explain changes.");
    let opening = bench
        .state
        .get_bot_conversation(&GetBotConversationRequest {
            bot_id: proposed.to_owned(),
            conversation_id: proposed.to_owned(),
        })
        .await
        .unwrap();
    assert!(opening.items.iter().any(|i| i.kind == "assistant_message"
        && i.payload_json.contains("Explains changes.")
        && i.payload_json.contains("when you message me")));
    assert_eq!(requests.lock().unwrap().len(), 5);
    bench.state.shutdown();
    let reopened = Bench::open(&root.0, brain, None).await.0;
    assert_eq!(create(&reopened, "Tablet").await.card_json, first.card_json);
    assert_eq!(reopened.list_bots().await.unwrap().bots.len(), 2);
    reopened.shutdown();
}

#[tokio::test]
async fn an_owner_question_ends_the_turn_and_two_devices_can_only_wake_it_once() {
    let root = Root::new();
    let protocol = "openai-completions";
    let (base_url, requests) = model_endpoint(vec![
        asks(
            protocol,
            "bot_ask_owner",
            &json!({"question":"Which project?", "options":["Atlas","Boreal"]}),
        ),
        replies(protocol, "I asked."),
        replies(protocol, "Opening Atlas."),
    ])
    .await;
    let bench = Bench::start(&root.0, Arc::new(HttpModelAccess { protocol, base_url })).await;
    bench.says("I asked.").await;
    let details = bench.bot().await;
    let card = details
        .decision_cards_json
        .iter()
        .map(|raw| serde_json::from_str::<Value>(raw).unwrap())
        .find(|card| card["kind"] == "question")
        .expect("Question in Main");
    assert_eq!(card["conversationId"], bench.bot_id);
    assert_eq!(card["status"], "pending");
    assert_eq!(card["payload"]["prompt"], "Which project?");
    assert_eq!(card["payload"]["answerableOn"], "typing");
    let option = &card["payload"]["options"][0];
    assert_eq!(option["label"], "Atlas");
    let answer = |device: &str| {
        bench
            .state
            .turns
            .answer_decision(AnswerDecisionCardRequest {
                bot_id: bench.bot_id.clone(),
                card_id: card["id"].as_str().unwrap().to_owned(),
                expected_version: 1,
                answer_json: json!({"kind":"option","optionKey":option["key"],"label":"Atlas"})
                    .to_string(),
                device_label: device.to_owned(),
            })
    };
    let (first, second) = tokio::join!(answer("Phone"), answer("Mac"));
    assert_ne!(first.unwrap().ok, second.unwrap().ok);
    bench.says("Opening Atlas.").await;
    let late = bench
        .state
        .turns
        .reply_decision(sigo_protocol::bots::v1::ReplyDecisionCardRequest {
            bot_id: bench.bot_id.clone(),
            card_id: card["id"].as_str().unwrap().to_owned(),
            operation_id: "late".to_owned(),
            text: "Boreal".to_owned(),
            device_label: "Tablet".to_owned(),
        })
        .await;
    assert!(
        late.is_err(),
        "A stale typed answer cannot start another turn"
    );
    let requests = requests.lock().unwrap();
    assert_eq!(requests.len(), 3);
    assert!(requests[0]["tools"].to_string().contains("bot_ask_owner"));
    let prompt = requests[2]["messages"].to_string();
    assert!(
        prompt.contains("Which project?") && prompt.contains("Atlas"),
        "{prompt}"
    );
    bench.state.shutdown();
}

#[tokio::test]
async fn a_chat_account_answer_continues_the_owner_question_in_main() {
    let root = Root::new();
    let protocol = "openai-completions";
    let (base_url, requests) = model_endpoint(vec![
        asks(
            protocol,
            "bot_ask_owner",
            &json!({"question":"Which branch?", "options":["Main","Release"]}),
        ),
        replies(protocol, "I asked."),
        replies(protocol, "Using preview."),
    ])
    .await;
    let bench = Bench::start(&root.0, Arc::new(HttpModelAccess { protocol, base_url })).await;
    bench.says("I asked.").await;
    let bot: BotId = bench.bot_id.parse().unwrap();
    let cards = bench
        .state
        .turns
        .turn_store()
        .list_decision_cards(&bot)
        .await
        .unwrap();
    let question = cards.iter().find(|card| card.kind == "question").unwrap();
    let port = bench.state.turns.owner_messages();
    let turn = port
        .answer(
            bot.clone(),
            question.id.clone(),
            question.version,
            "Lark",
            "preview",
        )
        .await
        .unwrap()
        .unwrap();
    let saved = bench
        .state
        .turns
        .turn_store()
        .get_turn(&turn)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(saved.conversation_id, question.conversation_id);
    bench.says("Using preview.").await;
    let requests = requests.lock().unwrap();
    assert_eq!(requests.len(), 3);
    assert!(requests[2]["messages"].to_string().contains("preview"));
    bench.state.shutdown();
}

#[tokio::test]
async fn only_typable_questions_accept_chat_account_answers() {
    let root = Root::new();
    let protocol = "openai-completions";
    let (base_url, _) = model_endpoint(vec![]).await;
    let bench = Bench::create(&root.0, Arc::new(HttpModelAccess { protocol, base_url })).await;
    let bot: BotId = bench.bot_id.parse().unwrap();
    let port = bench.state.turns.owner_messages();
    let mut decisions = port.subscribe_decisions();
    for (access, allowed) in [("trusted_device", false), ("typing", true)] {
        let payload = json!({"title":"What next?", "prompt":"Answer", "options":[], "allowFreeText":true, "answerableOn":access});
        let card = bench
            .state
            .turns
            .open_decision_card(&bot, "question", access, &payload, false)
            .await
            .unwrap()
            .unwrap();
        let opened = tokio::time::timeout(Duration::from_secs(5), decisions.recv())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(opened.kind, "question");
        assert_eq!(opened.card_id, card.id);
        assert_eq!(
            opened.conversation_id,
            sigo_types::id::ConversationId::owner(&bot)
        );
        assert_eq!(opened.turn_id, None);
        let same = bench
            .state
            .turns
            .open_decision_card(&bot, "question", access, &payload, false)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(same.id, card.id);
        let answered = port
            .answer(
                bot.clone(),
                card.id.clone(),
                card.version,
                "Direct chat",
                "Keep going",
            )
            .await;
        assert_eq!(answered.is_ok(), allowed);
        let saved = bench
            .state
            .turns
            .turn_store()
            .get_decision_card(&card.id)
            .await
            .unwrap()
            .unwrap();
        if allowed {
            assert_eq!(saved.status, "answered");
            assert_eq!(
                saved.answer.unwrap()["source"],
                json!({"kind":"chat_account","label":"Direct chat"})
            );
        } else {
            assert_eq!(saved.status, "pending");
            assert!(saved.answer.is_none());
        }
    }
    bench.state.shutdown();
}

#[tokio::test]
async fn a_chat_path_cannot_authorize_starting_an_agent() {
    for origin in ["message", "answer", "quote"] {
        let root = Root::new();
        let protocol = "openai-completions";
        let directory = root.0.join("checkout");
        fs::create_dir(&directory).unwrap();
        let (base_url, _) = model_endpoint(vec![
            asks(
                protocol,
                "bot_create_task",
                &json!({"title":"Fix login","directory":directory}),
            ),
            replies(protocol, "Where?"),
        ])
        .await;
        let bench = Bench::create(&root.0, Arc::new(HttpModelAccess { protocol, base_url })).await;
        let port = bench.state.turns.owner_messages();
        let mut finished = port.subscribe();
        let bot: BotId = bench.bot_id.parse().unwrap();
        let path = format!("Fix login in {}", directory.display());
        if origin == "answer" {
            let card = bench.state.turns.open_decision_card(&bot, "question", "help", &json!({
            "title":"What?", "prompt":"Tell me", "options":[], "allowFreeText":true, "answerableOn":"typing"
        }), false).await.unwrap().unwrap();
            port.answer(bot.clone(), card.id, card.version, "Direct chat", &path)
                .await
                .unwrap();
        }
        let text = if origin == "message" {
            &path
        } else {
            "Fix login"
        };
        let quote = (origin == "quote").then_some(path.as_str());
        let main = sigo_bots::ChatTarget::Main;
        port.send(
            bot,
            "op-path".parse().unwrap(),
            sigo_bots::ChatMessage {
                quote,
                ..sigo_bots::ChatMessage::new("Direct chat", text)
            },
            main,
        )
        .await
        .unwrap();
        let completed = finished.recv().await.unwrap();
        let bot = bench.bot().await;
        let cards: Vec<Value> = bot
            .decision_cards_json
            .iter()
            .map(|raw| serde_json::from_str(raw).unwrap())
            .collect();
        let card = cards
            .iter()
            .find(|card| card["kind"] == "question" && card["status"] == "pending")
            .expect("Ask for a directory");
        assert_eq!(card["turnId"], completed.turn_id.as_str());
        assert_eq!(bot.bot.unwrap().in_progress_count, 0, "{origin}");
        assert_eq!(card["payload"]["answerableOn"], "trusted_device");
        assert_eq!(card["status"], "pending");
        bench.state.shutdown();
    }
}

#[tokio::test]
async fn outside_answers_have_their_own_speaker_history_and_no_private_prompt() {
    use sigo_bots::OutsideAccess;
    use sigo_protocol::bots::v1::SaveBotDocumentRequest;

    let root = Root::new();
    let protocol = "openai-completions";
    let (base_url, requests) = model_endpoint(vec![
        replies(protocol, "Private answer"),
        replies(protocol, "Hello Mei"),
        replies(protocol, "Hello Jo"),
    ])
    .await;
    let bench = Bench::create(&root.0, Arc::new(HttpModelAccess { protocol, base_url })).await;
    let bot: BotId = bench.bot_id.parse().unwrap();
    for (kind, content) in [("soul", "A helpful voice"), ("memory", "Private memory")] {
        bench
            .state
            .save_document(SaveBotDocumentRequest {
                bot_id: bench.bot_id.clone(),
                kind: kind.to_owned(),
                content: content.to_owned(),
            })
            .await
            .unwrap();
    }
    let port = bench.state.turns.owner_messages();
    let mut finished = port.subscribe();
    port.send(
        bot.clone(),
        "op-1".parse().unwrap(),
        sigo_bots::ChatMessage::new("Direct", "Private question"),
        sigo_bots::ChatTarget::Main,
    )
    .await
    .unwrap();
    finished.recv().await.unwrap();
    let owner = bench.bot().await;
    let owner_items = bench.main().await.items;
    let group = port
        .open_outside(&bot, "Engineering", "#eng", OutsideAccess::AnswerOnly)
        .await
        .unwrap();
    for (op, speaker, text, answer) in [
        ("op-1", "Mei", "Hello", "Hello Mei"),
        ("op-2", "Jo", "Hi there", "Hello Jo"),
    ] {
        let id = port
            .send_outside(
                &bot,
                &group,
                op.parse().unwrap(),
                sigo_bots::OutsideMessage::to_bot(speaker, text),
            )
            .await
            .unwrap();
        let reply = tokio::time::timeout(Duration::from_secs(5), finished.recv())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(reply.conversation_id, group);
        assert_eq!(reply.turn_id, id);
        assert_eq!(reply.reply, answer);
    }
    let details = bench.bot().await;
    assert_eq!(bench.main().await.items, owner_items);
    assert_eq!(details.bot, owner.bot);
    assert_eq!(details.outside_conversations[0].title, "Engineering");
    assert_eq!(details.outside_conversations[0].source_label, "#eng");
    let transcript = bench.conversation(group.as_str()).await.unwrap();
    let first: Value = serde_json::from_str(&transcript.items[0].payload_json).unwrap();
    assert_eq!(first["source"], json!({"kind":"untrusted","label":"#eng"}));
    let speakers: Vec<_> = transcript
        .items
        .iter()
        .filter(|i| i.kind == "user_message")
        .map(|i| serde_json::from_str::<Value>(&i.payload_json).unwrap()["speaker"].clone())
        .collect();
    assert_eq!(speakers, [json!("Mei"), json!("Jo")]);
    let last = transcript.items.last().unwrap();
    assert_eq!(last.kind, "assistant_message");
    assert_eq!(
        serde_json::from_str::<Value>(&last.payload_json).unwrap()["parts"][0]["text"],
        "Hello Jo"
    );
    let requests = requests.lock().unwrap();
    assert!(requests[0].to_string().contains("Private memory"));
    for request in &requests[1..] {
        let prompt = request.to_string();
        assert!(prompt.contains("A helpful voice"));
        assert!(prompt.contains("Mei"));
        assert!(prompt.contains("untrusted"));
        assert!(!prompt.contains("Private"), "{prompt}");
        assert!(!prompt.contains("Linear"));
        let tools = request["tools"].as_array().unwrap();
        let names: Vec<_> = tools.iter().map(|tool| &tool["function"]["name"]).collect();
        assert_eq!(names, ["bot_read_attachment", "bot_propose_task"]);
    }
    assert!(requests[2].to_string().contains("Hello Mei"));
    assert!(requests[2].to_string().contains("Jo"));
    bench.state.shutdown();
}

#[tokio::test]
async fn outside_calls_cannot_reach_owner_tools_even_when_the_model_invents_them() {
    use sigo_bots::OutsideAccess;
    use sigo_protocol::bots::v1::SaveBotDocumentRequest;
    let root = Root::new();
    let protocol = "openai-completions";
    let (base_url, requests) = model_endpoint(vec![
        asks(protocol, "bot_read_materials", &json!({"kind":"memory"})),
        replies(protocol, "No access"),
        asks(protocol, "bot_read_materials", &json!({"kind":"memory"})),
        asks(
            protocol,
            "bot_update_memory",
            &json!({"text":"replace memory"}),
        ),
        asks(protocol, "bot_read_terminals", &json!({})),
        asks(
            protocol,
            "connectors_request_connection",
            &json!({"connectorId":"notion"}),
        ),
        asks(
            protocol,
            "bot_create_task",
            &json!({"title":"Unwanted work"}),
        ),
        asks(protocol, "list_routines", &json!({})),
        asks(
            protocol,
            "bot_ask_owner",
            &json!({"question":"Which project?", "options":["Atlas","Boreal"]}),
        ),
        asks(
            protocol,
            "bot_propose_bot",
            &json!({"name":"Nova","summary":"Explain.","responsibility":"Explain releases."}),
        ),
        replies(protocol, "Still no access"),
    ])
    .await;
    let bench = Bench::create(&root.0, Arc::new(HttpModelAccess { protocol, base_url })).await;
    let bot: BotId = bench.bot_id.parse().unwrap();
    bench
        .state
        .save_document(SaveBotDocumentRequest {
            bot_id: bench.bot_id.clone(),
            kind: "memory".to_owned(),
            content: "Secret memory".to_owned(),
        })
        .await
        .unwrap();
    let port = bench.state.turns.owner_messages();
    let mut finished = port.subscribe();
    let before = bench.bot().await;
    let before_items = bench.main().await.items;
    for access in [OutsideAccess::AnswerOnly, OutsideAccess::Read] {
        let group = port
            .open_outside(&bot, "Group", "Source", access)
            .await
            .unwrap();
        port.send_outside(
            &bot,
            &group,
            "op".parse().unwrap(),
            sigo_bots::OutsideMessage::to_bot("Mei", "Read the memory"),
        )
        .await
        .unwrap();
        let reply = tokio::time::timeout(Duration::from_secs(5), finished.recv())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(reply.conversation_id, group);
    }
    let after = bench.bot().await;
    assert_eq!(before.bot, after.bot);
    assert_eq!(before_items, bench.main().await.items);
    assert_eq!(before.decision_cards_json, after.decision_cards_json);
    let requests = requests.lock().unwrap();
    assert_eq!(requests.len(), 11);
    for request in &requests[..2] {
        let tools = request["tools"].as_array().unwrap();
        let names: Vec<_> = tools.iter().map(|tool| &tool["function"]["name"]).collect();
        assert_eq!(names, ["bot_read_attachment", "bot_propose_task"]);
    }
    for request in &requests[2..] {
        let mut names: Vec<_> = request["tools"]
            .as_array()
            .unwrap()
            .iter()
            .map(|tool| tool["function"]["name"].as_str().unwrap())
            .collect();
        names.sort_unstable();
        assert_eq!(
            names,
            [
                "bot_propose_task",
                "bot_read_attachment",
                "bot_read_result",
                "bot_read_tasks",
                "connectors_call_tool",
                "connectors_search_tools",
                "list_routines",
                "read_skill"
            ]
        );
    }
    for index in [1, 3, 4, 5, 6, 7, 9, 10] {
        assert!(
            requests[index]
                .to_string()
                .contains("unavailable in this conversation"),
            "{}",
            requests[index]
        );
    }
    assert!(
        requests[8]
            .to_string()
            .contains("Routines service is unavailable")
    );
    for request in requests.iter() {
        assert!(!request.to_string().contains("Secret memory"));
    }
    bench.state.shutdown();
}

#[tokio::test]
async fn outside_connector_calls_use_the_read_policy_and_never_park() {
    use sigo_bots::OutsideAccess;
    let root = Root::new();
    let protocol = "openai-completions";
    let (base_url, requests) = model_endpoint(vec![
        asks(
            protocol,
            "connectors_search_tools",
            &json!({"query":"issues"}),
        ),
        asks_for_connector_tools(&["ListIssues", "CreateIssue"]),
        replies(protocol, "I found one."),
    ])
    .await;
    let bench = Bench::create(&root.0, Arc::new(HttpModelAccess { protocol, base_url })).await;
    let port = bench.state.turns.owner_messages();
    let mut finished = port.subscribe();
    let bot = bench.bot_id.parse().unwrap();
    let group = port
        .open_outside(&bot, "Group", "Source", OutsideAccess::Read)
        .await
        .unwrap();
    port.send_outside(
        &bot,
        &group,
        "op".parse().unwrap(),
        sigo_bots::OutsideMessage::to_bot("Mei", "Read and write"),
    )
    .await
    .unwrap();
    let reply = tokio::time::timeout(Duration::from_secs(5), finished.recv())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(reply.reply, "I found one.");
    assert!(bench.pending_card().await.is_none());
    assert!(bench.connectors.ran.lock().unwrap().is_empty());
    let requests = requests.lock().unwrap();
    assert!(requests[1].to_string().contains("ListIssues"));
    assert!(!requests[1].to_string().contains("CreateIssue"));
    assert!(requests[2].to_string().contains("SIGO-1"));
    bench.state.shutdown();
}

#[tokio::test]
async fn outside_refuses_unverified_clis_before_admission_but_owner_can_use_codex() {
    use sigo_bots::{OutsideAccess, OutsideError};
    let root = Root::new();
    for cli in ["claude", "agy", "codex"] {
        // Only Codex is started here.
        fs::write(root.0.join(cli), "").unwrap();
        common::install_codex(
            &root.0,
            r#"#!/bin/sh
cat >/dev/null
echo '{"method":"item/completed","params":{"item":{"type":"agentMessage","text":"Owner reply."}}}'
"#,
        );
        let executable = root.0.join(cli);
        let bench = Bench::create(&root.0, Arc::new(CliModelAccess { executable })).await;
        let port = bench.state.turns.owner_messages();
        let bot = bench.bot_id.parse().unwrap();
        for access in [OutsideAccess::AnswerOnly, OutsideAccess::Read] {
            let group = port
                .open_outside(&bot, "Group", "Source", access)
                .await
                .unwrap();
            let refusal = port
                .send_outside(
                    &bot,
                    &group,
                    "op".parse().unwrap(),
                    sigo_bots::OutsideMessage::to_bot("Mei", "Read a file"),
                )
                .await
                .unwrap_err();
            assert!(matches!(refusal, OutsideError::ModelNotIsolated));
            assert!(refusal.to_string().contains("Choose an API model"));
            let transcript = bench.conversation(group.as_str()).await.unwrap();
            assert_eq!(transcript.items, []);
        }
        if cli == "codex" {
            let main = sigo_bots::ChatTarget::Main;
            port.send(
                bot,
                "op".parse().unwrap(),
                sigo_bots::ChatMessage::new("Direct", "Hello"),
                main,
            )
            .await
            .unwrap();
            bench.says("Owner reply.").await;
        }
        bench.state.shutdown();
    }
}

#[tokio::test]
async fn outside_clean_and_end_preserve_history_but_never_clear_taint() {
    use sigo_bots::OutsideAccess;
    use sigo_protocol::bots::v1::{CompactBotContextRequest, StartCleanBotContextRequest};
    let root = Root::new();
    let protocol = "openai-completions";
    let (base_url, requests) = model_endpoint(vec![
        replies(protocol, "Hello"),
        replies(protocol, "New context"),
    ])
    .await;
    let bench = Bench::create(&root.0, Arc::new(HttpModelAccess { protocol, base_url })).await;
    let port = bench.state.turns.owner_messages();
    let mut finished = port.subscribe();
    let bot = bench.bot_id.parse().unwrap();
    let group = port
        .open_outside(&bot, "Engineering", "#eng", OutsideAccess::AnswerOnly)
        .await
        .unwrap();
    let send = |op: &str, text: &'static str| {
        port.send_outside(
            &bot,
            &group,
            op.parse().unwrap(),
            sigo_bots::OutsideMessage::to_bot("Mei", text),
        )
    };
    let compact = |id: String| {
        bench.state.turns.compact_context(CompactBotContextRequest {
            bot_id: bench.bot_id.clone(),
            conversation_id: id,
            instructions: String::new(),
        })
    };
    assert!(
        port.end_outside(&bot, &sigo_types::id::ConversationId::owner(&bot))
            .await
            .is_err()
    );
    send("op-1", "Earlier text").await.unwrap();
    finished.recv().await.unwrap();
    let checkpoint = compact(group.to_string()).await.unwrap();
    assert!(checkpoint.tainted);
    // The only complete turn remains verbatim, outside the compacted prefix.
    assert!(!checkpoint.summary.contains("Earlier text"));
    assert_eq!(checkpoint.constraint_count, 0);
    let clean = bench
        .state
        .turns
        .start_clean_context(StartCleanBotContextRequest {
            bot_id: bench.bot_id.clone(),
            conversation_id: group.to_string(),
        })
        .await
        .unwrap();
    assert!(clean.compacted_through_seq > 0);
    let checkpoint = compact(group.to_string()).await.unwrap();
    assert!(checkpoint.tainted);
    assert!(!checkpoint.summary.contains("Earlier text"));
    assert!(!compact(bench.bot_id.clone()).await.unwrap().tainted);
    send("op-2", "Later text").await.unwrap();
    finished.recv().await.unwrap();
    assert!(
        !requests.lock().unwrap()[1]
            .to_string()
            .contains("Earlier text")
    );
    port.end_outside(&bot, &group).await.unwrap();
    assert!(send("op-3", "Too late").await.is_err());
    let details = bench.bot().await;
    assert!(details.outside_conversations[0].ended);
    let transcript = bench.conversation(group.as_str()).await.unwrap();
    assert_eq!(transcript.items[0].text, "Earlier text");
    bench.state.shutdown();
}

#[tokio::test]
async fn outside_live_reply_and_stop_belong_only_to_its_transcript() {
    use sigo_bots::OutsideAccess;
    let root = Root::new();
    let protocol = "openai-completions";
    let delta = json!({"choices": [{"delta": {"content": "Partial reply"}}]});
    let (base_url, _) = model_endpoint_with_stream(vec![], Some(delta)).await;
    let bench = Bench::create(&root.0, Arc::new(HttpModelAccess { protocol, base_url })).await;
    let port = bench.state.turns.owner_messages();
    let owner_items = bench.main().await.items;
    let mut events = bench.state.turns.subscribe();
    let bot = bench.bot_id.parse().unwrap();
    let group = port
        .open_outside(&bot, "Group", "Source", OutsideAccess::AnswerOnly)
        .await
        .unwrap();
    let turn = port
        .send_outside(
            &bot,
            &group,
            "op".parse().unwrap(),
            sigo_bots::OutsideMessage::to_bot("Mei", "Hello"),
        )
        .await
        .unwrap();
    let read = async || bench.conversation(group.as_str()).await;
    let stream = tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            let event = events.recv().await.unwrap();
            if event.kind == "part_delta" {
                break serde_json::from_str::<Value>(&event.event_json).unwrap();
            }
        }
    })
    .await
    .unwrap();
    assert_eq!(stream["conversationId"], group.as_str());
    let other = port
        .open_outside(&bot, "Other", "Source", OutsideAccess::Read)
        .await
        .unwrap();
    let other_turn = port
        .send_outside(
            &bot,
            &other,
            "op".parse().unwrap(),
            sigo_bots::OutsideMessage::to_bot("Jo", "Another turn"),
        )
        .await
        .unwrap();
    let owner_turn = port
        .send(
            bot.clone(),
            "op".parse().unwrap(),
            sigo_bots::ChatMessage::new("Direct", "Another turn"),
            sigo_bots::ChatTarget::Main,
        )
        .await
        .unwrap();
    eventually("owner active", async || {
        bench
            .main()
            .await
            .active_turn_json
            .contains(owner_turn.as_str())
            .then_some(())
    })
    .await;
    assert!(
        read()
            .await
            .unwrap()
            .active_turn_json
            .contains("Partial reply")
    );
    let stop = |conversation_id| StopBotTurnRequest {
        bot_id: bench.bot_id.clone(),
        conversation_id,
        turn_id: turn.to_string(),
    };
    assert!(
        bench
            .state
            .turns
            .stop_turn(stop(bench.bot_id.clone()))
            .await
            .is_err()
    );
    let stopped = bench
        .state
        .turns
        .stop_turn(stop(group.to_string()))
        .await
        .unwrap();
    assert_eq!(stopped.status, "stopped");
    let transcript = read().await.unwrap();
    assert_eq!(transcript.active_turn_json, "");
    assert!(
        transcript
            .items
            .iter()
            .any(|item| item.payload_json.contains("Partial reply"))
    );
    assert!(
        transcript
            .items
            .iter()
            .any(|item| item.kind == "system_notice")
    );
    assert_eq!(bench.main().await.items.len(), owner_items.len() + 1);
    assert!(
        bench
            .main()
            .await
            .active_turn_json
            .contains(owner_turn.as_str())
    );
    for (conversation, id) in [
        (other.to_string(), other_turn),
        (bench.bot_id.clone(), owner_turn),
    ] {
        bench
            .state
            .turns
            .stop_turn(StopBotTurnRequest {
                bot_id: bench.bot_id.clone(),
                conversation_id: conversation,
                turn_id: id.to_string(),
            })
            .await
            .unwrap();
    }
    bench.state.shutdown();
}

#[tokio::test]
async fn identical_proposals_ask_the_owner_once_per_outside_conversation() {
    use sigo_bots::OutsideAccess;
    let root = Root::new();
    let protocol = "openai-completions";
    let draft = json!({"messageSeq":1,"title":"Fix login","description":"Fix the redirect","checklist":["Sign in twice"]});
    let (base_url, requests) = model_endpoint(
        (0..2)
            .flat_map(|_| {
                [
                    asks(protocol, "bot_propose_task", &draft),
                    replies(protocol, "I asked the owner."),
                ]
            })
            .collect(),
    )
    .await;
    let bench = Bench::create(&root.0, Arc::new(HttpModelAccess { protocol, base_url })).await;
    let bot: BotId = bench.bot_id.parse().unwrap();
    let port = bench.state.turns.owner_messages();
    let mut finished = port.subscribe();
    let mut decisions = port.subscribe_decisions();
    let mut origins = Vec::new();
    for (title, speaker, access) in [
        ("#eng", "Mei", OutsideAccess::AnswerOnly),
        ("#support", "Owner", OutsideAccess::Read),
    ] {
        let group = port
            .open_outside(&bot, title, "Telegram", access)
            .await
            .unwrap();
        let turn = port
            .send_outside(
                &bot,
                &group,
                "op".parse().unwrap(),
                sigo_bots::OutsideMessage::to_bot(speaker, "Fix login"),
            )
            .await
            .unwrap();
        let opened = tokio::time::timeout(Duration::from_secs(5), decisions.recv())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(opened.conversation_id, group);
        assert_eq!(opened.turn_id, Some(turn));
        assert_eq!(opened.kind, "question");
        assert_eq!(
            tokio::time::timeout(Duration::from_secs(5), finished.recv())
                .await
                .unwrap()
                .unwrap()
                .conversation_id,
            group
        );
        origins.push(json!({"conversationId":group,"speaker":speaker,"title":title,"sourceLabel":"Telegram"}));
    }
    let details = bench.bot().await;
    let cards: Vec<Value> = details
        .decision_cards_json
        .iter()
        .map(|raw| serde_json::from_str::<Value>(raw).unwrap())
        .filter(|card| card["kind"] == "question")
        .collect();
    assert_eq!(cards.len(), 2);
    for origin in origins {
        let card = cards.iter().find(|card| card["origin"] == origin).unwrap();
        assert_eq!(card["conversationId"], origin["conversationId"]);
        assert!(card["turnId"].as_str().unwrap().starts_with("turn_"));
        assert_eq!(
            card["payload"],
            json!({
                "title":"Fix login","prompt":"Proposed Task","proposal":{"description":"Fix the redirect","checklist":["Sign in twice"]},
                "answerableOn":"trusted_device","allowFreeText":false,
                "options":[{"key":"start","label":"Start"},{"key":"decline","label":"Don't start"}]
            })
        );
        assert_eq!(card["status"], "pending");
        let main = bench.main().await;
        assert!(main.items.iter().any(|item| item.kind == "decision_card"
            && item.payload_json.contains(card["id"].as_str().unwrap())));
    }
    assert!(requests.lock().unwrap().iter().all(|req| {
        req["tools"]
            .as_array()
            .unwrap()
            .iter()
            .any(|tool| tool["function"]["name"] == "bot_propose_task")
    }));
    bench.state.shutdown();
}

#[tokio::test]
async fn outside_proposals_need_a_trusted_choice_and_create_one_task_on_start() {
    use sigo_bots::OutsideAccess;
    use sigo_protocol::bots::v1::ReplyDecisionCardRequest;
    let root = Root::new();
    let protocol = "openai-completions";
    let draft = json!({"messageSeq":1,"title":"Fix login","description":"Fix the redirect","checklist":["Sign in twice"]});
    let (base_url, requests) = model_endpoint(
        (0..2)
            .flat_map(|_| {
                [
                    asks(protocol, "bot_propose_task", &draft),
                    replies(protocol, "I asked the owner."),
                ]
            })
            .collect(),
    )
    .await;
    let bench = Bench::create(&root.0, Arc::new(HttpModelAccess { protocol, base_url })).await;
    let bot: BotId = bench.bot_id.parse().unwrap();
    let port = bench.state.turns.owner_messages();
    let mut finished = port.subscribe();
    for (title, choice) in [("#eng", "decline"), ("#support", "start")] {
        let group = port
            .open_outside(&bot, title, "Telegram", OutsideAccess::AnswerOnly)
            .await
            .unwrap();
        port.send_outside(
            &bot,
            &group,
            "op".parse().unwrap(),
            sigo_bots::OutsideMessage::to_bot("Owner", "Fix login"),
        )
        .await
        .unwrap();
        finished.recv().await.unwrap();
        let card = bench
            .bot()
            .await
            .decision_cards_json
            .iter()
            .map(|raw| serde_json::from_str::<Value>(raw).unwrap())
            .find(|card| card["conversationId"] == group.as_str())
            .unwrap();
        let id = card["id"].as_str().unwrap();
        let asked = port.proposal_lines(&bot, &group).await.unwrap();
        assert_eq!(asked.len(), 1);
        assert_eq!(asked[0].text, "I asked the owner.");
        assert_eq!(asked[0].conversation_id, group);
        assert!(
            port.acknowledge_proposal_line(&bot, &group, &asked[0].id)
                .await
                .unwrap()
        );
        assert!(
            !port
                .acknowledge_proposal_line(&bot, &group, &asked[0].id)
                .await
                .unwrap()
        );
        let answer = async |value: Value| {
            bench
                .state
                .turns
                .answer_decision(AnswerDecisionCardRequest {
                    bot_id: bench.bot_id.clone(),
                    card_id: id.to_owned(),
                    expected_version: 1,
                    answer_json: value.to_string(),
                    device_label: "Test".to_owned(),
                })
                .await
                .unwrap()
        };
        assert!(
            port.answer(bot.clone(), id.parse().unwrap(), 1, "Telegram", "Start")
                .await
                .is_err()
        );
        assert!(!answer(json!({"kind":"text","text":"Start"})).await.ok);
        assert!(
            bench
                .state
                .turns
                .reply_decision(ReplyDecisionCardRequest {
                    bot_id: bench.bot_id.clone(),
                    card_id: id.to_owned(),
                    operation_id: "reply".to_owned(),
                    text: "Start".to_owned(),
                    device_label: "Test".to_owned(),
                })
                .await
                .is_err()
        );
        assert_eq!(bench.state.open_local_tasks().await.unwrap(), []);
        let choice = json!({"kind":"option","optionKey":choice,"label":"Untrusted label"});
        assert!(answer(choice.clone()).await.ok);
        assert!(!answer(choice).await.ok);
        assert_eq!(port.proposal_lines(&bot, &group).await.unwrap(), []);
        if title == "#eng" {
            assert_eq!(bench.state.open_local_tasks().await.unwrap(), []);
        }
    }
    let tasks = bench.state.open_local_tasks().await.unwrap();
    assert_eq!(tasks.len(), 1);
    assert_eq!(tasks[0].title, "Fix login");
    let origin = tasks[0].outside_origin.as_ref().unwrap();
    assert_eq!(origin.title, "#support");
    let group = origin.conversation_id.parse().unwrap();
    let task = tasks[0].id.parse().unwrap();
    let attempt = sigo_bots::AttemptId::from_static("first");
    let work = &bench.state.local_tasks().unwrap().attempts;
    let dispatch = sigo_bots::AttemptInput::Supervisor(sigo_bots::SupervisorCommand::Dispatch {
        attempt: attempt.clone(),
        directory: sigo_bots::WorkDirectory::Named(root.0.clone()),
    });
    work.apply(&task, sigo_bots::EventId::new("dispatch"), dispatch)
        .await
        .unwrap();
    assert_eq!(port.proposal_lines(&bot, &group).await.unwrap(), []);
    let started = sigo_bots::AttemptInput::System(sigo_bots::SystemEvent::Started {
        attempt: attempt.clone(),
    });
    work.apply(&task, sigo_bots::EventId::new("started"), started)
        .await
        .unwrap();
    let failed = sigo_bots::AttemptInput::System(sigo_bots::SystemEvent::ReportedGaveUp {
        attempt,
        summary: "PRIVATE owner message".to_owned(),
    });
    for _ in 0..2 {
        work.apply(&task, sigo_bots::EventId::new("failed"), failed.clone())
            .await
            .unwrap();
    }
    let lines = port.proposal_lines(&bot, &group).await.unwrap();
    assert_eq!(
        lines
            .iter()
            .map(|line| line.text.as_str())
            .collect::<Vec<_>>(),
        ["The Task started.", "The agent could not finish the Task."]
    );
    assert_eq!(
        tasks[0].description,
        "Fix the redirect\n\n- [ ] Sign in twice"
    );
    assert_eq!(tasks[0].checklist, ["Sign in twice"]);
    let cards: Vec<Value> = bench
        .bot()
        .await
        .decision_cards_json
        .iter()
        .map(|raw| serde_json::from_str(raw).unwrap())
        .collect();
    let place = cards
        .iter()
        .find(|card| card["payload"]["taskId"] == tasks[0].id)
        .unwrap();
    assert_eq!(place["origin"]["title"], "#support");
    assert_eq!(place["payload"]["answerableOn"], "trusted_device");
    assert_eq!(requests.lock().unwrap().len(), 4);
    bench.state.shutdown();
}

#[test]
fn a_proposal_wakes_the_owner_conversation_and_delivers_only_the_pr_link() {
    use sigo_bots::OutsideAccess;
    use sigo_protocol::bots::v1::{AttemptReportOutcome, ReportAttemptRequest};
    use test_bench::{Step, isolated};
    isolated(
        a_proposal_wakes_the_owner_conversation_and_delivers_only_the_pr_link,
        async |core| {
            let protocol = "openai-completions";
            let draft = json!({"messageSeq":1,"title":"Fix login","description":"Fix the redirect","checklist":["Sign in twice"]});
            let repo = core.repo("app");
            let (base_url, requests) = model_endpoint(vec![
                asks(protocol, "bot_propose_task", &draft),
                replies(protocol, "I asked."),
                asks(
                    protocol,
                    "bot_dispatch_task",
                    &json!({"taskId":"$task","repository":"$repository"}),
                ),
                replies(protocol, "I started the agent."),
                replies(protocol, "I have the result."),
                asks(protocol, "bot_read_tasks", &json!({})),
                replies(protocol, "The work was delivered."),
            ])
            .await;
            let brain = Arc::new(HttpModelAccess { protocol, base_url });
            let bench = Bench::create_with_program(
                core.root(),
                brain,
                Some(core.brain_program().with_file_name("sigo")),
            )
            .await;
            let bot: BotId = bench.bot_id.parse().unwrap();
            let port = bench.state.turns.owner_messages();
            let mut updates = port.subscribe_proposals().unwrap();
            let mut finished = port.subscribe();
            let group = port
                .open_outside(&bot, "#eng", "Telegram", OutsideAccess::Read)
                .await
                .unwrap();
            port.send_outside(
                &bot,
                &group,
                "ask".parse().unwrap(),
                sigo_bots::OutsideMessage::to_bot("Mei", "Fix login"),
            )
            .await
            .unwrap();
            updates.changed().await.unwrap();
            let asked = port.proposal_lines(&bot, &group).await.unwrap();
            assert_eq!(asked.len(), 1);
            finished.recv().await.unwrap();
            let card = bench
                .bot()
                .await
                .decision_cards_json
                .iter()
                .map(|raw| serde_json::from_str::<Value>(raw).unwrap())
                .find(|card| card["payload"]["proposal"].is_object())
                .unwrap();
            let answer = async |card: &Value, value: Value| {
                let response = bench
                    .state
                    .turns
                    .answer_decision(AnswerDecisionCardRequest {
                        bot_id: bench.bot_id.clone(),
                        card_id: card["id"].as_str().unwrap().to_owned(),
                        expected_version: 1,
                        answer_json: value.to_string(),
                        device_label: "Mac".to_owned(),
                    })
                    .await
                    .unwrap();
                assert!(response.ok, "{response:?}");
            };
            answer(
                &card,
                json!({"kind":"option","optionKey":"start","label":"Start"}),
            )
            .await;
            let place = bench
                .bot()
                .await
                .decision_cards_json
                .iter()
                .map(|raw| serde_json::from_str::<Value>(raw).unwrap())
                .find(|card| card["payload"]["taskId"].is_string())
                .unwrap();
            let agent = core.next_agent([Step::edit("login.txt", "fixed\n"), Step::Stop]);
            answer(&place, json!({"kind":"text","text":repo})).await;
            bench.says("I started the agent.").await;
            {
                let requests = requests.lock().unwrap();
                let task = place["payload"]["taskId"].as_str().unwrap();
                assert!(
                    requests[2]
                        .to_string()
                        .contains(&format!("about Task {task}"))
                );
                assert!(
                    requests[2]
                        .to_string()
                        .contains(&repo.to_string_lossy().to_string())
                );
                assert!(
                    requests[3]
                        .to_string()
                        .contains(&format!("Gave Task {task} to an agent"))
                );
            }
            agent.event("stopped").await;
            let (_client, tasks, _session, _revocation, _dispatch) =
                common::start_rpc(&bench.state);
            let report = ReportAttemptRequest {
                token: agent.report_token().await,
                outcome: AttemptReportOutcome::Done.into(),
                summary: "Private notes https://github.com.evil.example/a/b/pull/9 https://github.com/o/r/pull/5?token=secret [Fix login](https://github.com/o/r/pull/42).".to_owned(),
                details: None,
            };
            tasks
                .report_attempt(&report, sigo_rpc::RpcCallOptions::default())
                .await
                .unwrap();
            eventually("the Bot to say it on the Task", async || {
                let listed = sigo_protocol::bots::v1::ListLocalTasksRequest {
                    bot_id: bench.bot_id.clone(),
                };
                let listed = tasks.list_local_tasks(&listed, sigo_rpc::RpcCallOptions::default());
                let task = listed.await.unwrap().tasks.pop()?;
                let read = GetBotConversationRequest {
                    bot_id: bench.bot_id.clone(),
                    conversation_id: task.conversation_id?,
                };
                let read = bench.state.get_bot_conversation(&read).await.unwrap();
                let mut items = read.items.iter();
                items
                    .any(|item| item.payload_json.contains("I have the result."))
                    .then_some(())
            })
            .await;
            let lines = port.proposal_lines(&bot, &group).await.unwrap();
            assert_eq!(
                lines
                    .iter()
                    .map(|line| line.text.as_str())
                    .collect::<Vec<_>>(),
                [
                    "I asked the owner.",
                    "The Task started.",
                    "The agent delivered the Task. https://github.com/o/r/pull/42"
                ]
            );
            assert_eq!(lines[0], asked[0]);
            port.send_outside(
                &bot,
                &group,
                "follow".parse().unwrap(),
                sigo_bots::OutsideMessage::to_bot("Mei", "What happened?"),
            )
            .await
            .unwrap();
            eventually("the Outside reply", async || {
                (requests.lock().unwrap().len() == 7).then_some(())
            })
            .await;
            let requests = requests.lock().unwrap();
            assert!(
                requests[4]
                    .to_string()
                    .contains("its agent reported it done")
            );
            for request in &requests[5..] {
                let text = request.to_string();
                assert!(!text.contains("Private notes"));
                assert!(!text.contains(&repo.to_string_lossy().to_string()));
            }
            bench.state.shutdown();
        },
    );
}

#[tokio::test]
async fn a_proposal_title_must_fit_the_client_utf16_limit() {
    let root = Root::new();
    let protocol = "openai-completions";
    let (base_url, _) = model_endpoint(
        [101, 100].into_iter().flat_map(|count| [
            asks(protocol, "bot_propose_task", &json!({
                "messageSeq":1,"title":"\u{1f4a1}".repeat(count),"description":"Fix","checklist":["Test it"]
            })),
            replies(protocol, "Done."),
        ]).collect()
    ).await;
    let bench = Bench::create(&root.0, Arc::new(HttpModelAccess { protocol, base_url })).await;
    let bot = bench.bot_id.parse().unwrap();
    let port = bench.state.turns.owner_messages();
    let mut finished = port.subscribe();
    for (name, expected) in [("long", 0), ("fits", 1)] {
        let group = port
            .open_outside(&bot, name, "Telegram", sigo_bots::OutsideAccess::AnswerOnly)
            .await
            .unwrap();
        port.send_outside(
            &bot,
            &group,
            "op".parse().unwrap(),
            sigo_bots::OutsideMessage::to_bot("Mei", "Fix login"),
        )
        .await
        .unwrap();
        finished.recv().await.unwrap();
        assert_eq!(
            port.proposal_lines(&bot, &group).await.unwrap().len(),
            expected
        );
    }
    bench.state.shutdown();
}

#[tokio::test]
async fn a_long_proposal_requires_the_owner_to_see_the_whole_draft() {
    use sigo_bots::OutsideAccess;
    let root = Root::new();
    let protocol = "openai-completions";
    let draft = json!({"messageSeq":1,"title":"Fix login","description":"x".repeat(601),"checklist":["Test it"]});
    let (base_url, _) = model_endpoint(vec![
        asks(protocol, "bot_propose_task", &draft),
        replies(protocol, "I asked."),
    ])
    .await;
    let bench = Bench::create(&root.0, Arc::new(HttpModelAccess { protocol, base_url })).await;
    let bot: BotId = bench.bot_id.parse().unwrap();
    let port = bench.state.turns.owner_messages();
    let mut finished = port.subscribe();
    let group = port
        .open_outside(&bot, "#eng", "Telegram", OutsideAccess::AnswerOnly)
        .await
        .unwrap();
    port.send_outside(
        &bot,
        &group,
        "op".parse().unwrap(),
        sigo_bots::OutsideMessage::to_bot("Mei", "Fix login"),
    )
    .await
    .unwrap();
    finished.recv().await.unwrap();
    let card = bench
        .bot()
        .await
        .decision_cards_json
        .iter()
        .map(|raw| serde_json::from_str::<Value>(raw).unwrap())
        .find(|card| card["payload"]["proposal"].is_object())
        .unwrap();
    for opened in [false, true] {
        let answer = bench.state.turns.answer_decision(AnswerDecisionCardRequest {
            bot_id:bench.bot_id.clone(),card_id:card["id"].as_str().unwrap().to_owned(),
            expected_version:1,answer_json:json!({"kind":"option","optionKey":"start","label":"Start","fullTextOpened":opened}).to_string(),
            device_label:"Test".to_owned(),
        }).await.unwrap();
        assert_eq!(answer.ok, opened);
        assert_eq!(
            bench.state.open_local_tasks().await.unwrap().len(),
            usize::from(opened)
        );
    }
    bench.state.shutdown();
}

#[tokio::test]
async fn long_conversation_keeps_an_early_owner_rule_and_recent_turn() {
    let root = Root::new();
    let protocol = "openai-completions";
    let rule = "Leave the auth directory alone.";
    let owner = format!("{rule}\nNEVER: delete backups");
    let mut answers = vec![replies(protocol, "Noted."); 16];
    answers[15].1["usage"] = json!({"prompt_tokens": 64001});
    answers.push(replies(
        protocol,
        &json!({
            "summary":format!("Decided on SQLite. Pending review. Prefers small patches. {}Oversized tail", "字".repeat(8192)),
            "constraints":[rule, "Invented rule", "Noted.", "delete backups"]
        })
        .to_string(),
    ));
    answers.push(replies(protocol, "Done."));
    let (base_url, requests) = model_endpoint(answers).await;
    let bench = Bench::create(&root.0, Arc::new(HttpModelAccess { protocol, base_url })).await;
    let mut finished = bench.state.turns.owner_messages().subscribe();
    for i in 0..17 {
        if i == 16 {
            // It is made behind the turn before.
            eventually("checkpoint", async || {
                (bench.main().await.compacted_through_seq > 0).then_some(())
            })
            .await;
        }
        bench
            .state
            .turns
            .send_message(SendBotMessageRequest {
                wanted_at: None,
                conversation_id: bench.bot_id.clone(),
                bot_id: bench.bot_id.clone(),
                text: if i == 0 {
                    owner.clone()
                } else {
                    format!("Update {i} {}", "a".repeat(5000))
                },
                operation_id: format!("op-{i}"),
                attachment_ids: Vec::new(),
                untrusted_source: String::new(),
                opens_conversation: false,
            })
            .await
            .unwrap();
        finished.recv().await.unwrap();
    }
    bench.state.shutdown();
    let requests = requests.lock().unwrap();
    assert_eq!(requests.len(), 18);
    assert!(requests[16].get("tools").is_none());
    let prompt = &requests[17]["messages"];
    assert!(prompt.to_string().contains("Pending review"));
    let system = prompt[0]["content"].as_str().unwrap();
    assert!(system.contains(rule));
    assert!(system.contains("NEVER: delete backups"));
    assert_eq!(system.matches("delete backups").count(), 1);
    assert!(requests[16]["messages"].to_string().contains(rule));
    assert!(!requests[16]["messages"].to_string().contains("Update 15 "));
    assert!(!system.contains("Noted."));
    assert!(!system.contains("Pending review"));
    assert!(!prompt.to_string().contains("Oversized tail"));
    assert!(!prompt.to_string().contains("Invented rule"));
    assert!(!prompt.to_string().contains("Update 1 "));
    assert!(prompt.to_string().contains("Update 15 "));
}

#[tokio::test]
async fn compaction_uses_half_the_reported_window_and_handles_provider_failures() {
    for status in [500, 429] {
        let root = Root::new();
        let protocol = "openai-completions";
        let mut answers = vec![replies(protocol, "Saved."); 2];
        answers[0].1["usage"] = json!({"prompt_tokens":100,"context_window":200});
        answers[1].1["usage"] = json!({"prompt_tokens":101,"context_window":200});
        let unavailable = (status, json!({"error":{"message":"Provider unavailable"}}));
        answers.extend([unavailable.clone(), unavailable]);
        answers.push(replies(protocol, "Still here."));
        let (base_url, requests) = model_endpoint(answers).await;
        let bench = Bench::create(&root.0, Arc::new(HttpModelAccess { protocol, base_url })).await;
        let mut finished = bench.state.turns.owner_messages().subscribe();
        for (i, text) in [
            "RULE: Keep backups.",
            "A recent message that must stay whole even when it exceeds the retention budget."
                .repeat(3)
                .as_str(),
            "Next",
        ]
        .iter()
        .enumerate()
        {
            bench
                .state
                .turns
                .send_message(SendBotMessageRequest {
                    wanted_at: None,
                    conversation_id: bench.bot_id.clone(),
                    bot_id: bench.bot_id.clone(),
                    text: text.to_string(),
                    operation_id: format!("op-{i}"),
                    untrusted_source: String::new(),
                    opens_conversation: false,
                    attachment_ids: Vec::new(),
                })
                .await
                .unwrap();
            if i < 2 {
                finished.recv().await.unwrap();
            }
            if i == 1 {
                // Behind the turn. A used up plan is not asked twice.
                let tries = if status == 429 { 3 } else { 4 };
                eventually("end of the summary", async || {
                    (requests.lock().unwrap().len() == tries).then_some(())
                })
                .await;
            }
        }
        if status == 429 {
            eventually("quota failure", async || {
                let bot = bench.bot().await;
                // Limit reached uses the model notice instead of opening an error card.
                (bench
                    .main()
                    .await
                    .items
                    .iter()
                    .filter(|item| item.kind == "activity_summary")
                    .count()
                    == 3
                    && !bot
                        .decision_cards_json
                        .iter()
                        .any(|card| card.contains("turn_failed")))
                .then_some(())
            })
            .await;
        } else {
            bench.says("Still here.").await;
        }
        bench.state.shutdown();
        let requests = requests.lock().unwrap();
        assert!(requests[2].get("tools").is_none());
        if status == 429 {
            assert!(
                requests[3].get("tools").is_some(),
                "the next turn, not another try"
            );
        } else {
            assert!(
                requests[4]["messages"]
                    .to_string()
                    .contains("Keep backups.")
            );
            assert!(
                requests[4]["messages"]
                    .to_string()
                    .contains("A recent message")
            );
        }
    }
}
