//! Contract tests for approving connector actions a Coding plan CLI requests through the MCP
//! bridge: an approved action runs exactly once, a declined one never runs, and no tool runs
//! before its write-ahead record is saved (`docs/bot-durable-turn-state-machine.md` section 4).

#![cfg(unix)]
use sigo_types::id::{BotId, CredentialId, DecisionCardId, TurnId};

mod common;

use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use common::{FakeActivity, clock};
use rusqlite::Connection;
use serde_json::Value;
use sigo_bots::{
    BOT_CONVERSATION_PROTOCOL_VERSION, BotsServiceState, BotsStore, Config, ConnectorsPort,
    ModelAccessPort,
};
use sigo_connectors::{
    BotConnectorTool, BotConnectorToolRoute, BotConnectorTools, ConnectorsError,
};
use sigo_model_access::{ModelTargetError, ResolvedModelTarget};
use sigo_protocol::bots::v1::{
    AnswerDecisionCardRequest, AnswerDecisionCardResponse, BotAvatar, CreateBotRequest,
    GetBotRequest, GetBotResponse, SendBotMessageRequest, StartCleanBotContextRequest,
};
use sigo_protocol::connectors::v1::{ExecuteConnectorToolRequest, ExecuteConnectorToolResponse};
use sigo_protocol::model_access::v1::ModelReadiness;
use sigo_rpc::Trailer;
use sigo_types::BoxFuture;
use sigo_types::time::UnixMs;
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;
use uuid::Uuid;

const WRITE_TOOL: &str = "linear_create_issue";
const READ_TOOL: &str = "linear_list_issues";
/// Reaches its remote service, which answers with an error.
const FAILING_TOOL: &str = "linear_get_issue";
const CONNECTION: &str = "conn_linear";

/// Resolves every Bot to one fake Codex executable.
struct CliModelAccess {
    executable: PathBuf,
}

impl ModelAccessPort for CliModelAccess {
    fn auto_assign_ready_coding_plan<'a>(&'a self, _bot_id: &'a BotId) -> BoxFuture<'a, ()> {
        Box::pin(async move {})
    }

    fn model_readiness<'a>(&'a self, _bot_id: &'a BotId) -> BoxFuture<'a, ModelReadiness> {
        Box::pin(async move {
            ModelReadiness {
                state: "ready".to_owned(),
                ..Default::default()
            }
        })
    }

    fn resolve_model_target<'a>(
        &'a self,
        _bot_id: &'a BotId,
    ) -> BoxFuture<'a, Result<ResolvedModelTarget, ModelTargetError>> {
        Box::pin(async move {
            Ok(ResolvedModelTarget::SubscriptionCli {
                adapter: "codex-app-server".to_owned(),
                cli_kind: "codex".to_owned(),
                executable_path: self.executable.to_string_lossy().into_owned(),
                model_id: "gpt-5-codex".parse().unwrap(),
                effort: None,
            })
        })
    }

    fn report_cli_quota_exhausted<'a>(
        &'a self,
        _cli_kind: &'a str,
        _summary: &'a str,
        _resets_at: Option<UnixMs>,
        _affected_bot_ids: Vec<BotId>,
    ) -> BoxFuture<'a, ()> {
        Box::pin(async move {})
    }

    fn report_credential_runtime_failure<'a>(
        &'a self,
        _credential_id: &'a CredentialId,
        _status: &'a str,
    ) -> BoxFuture<'a, ()> {
        Box::pin(async move {})
    }

    fn refresh_host_runtimes(&self, _fresh: bool) -> BoxFuture<'_, ()> {
        Box::pin(async {})
    }
}

/// Applies the connector approval policy and records every action that really ran.
#[derive(Default)]
struct FakeConnectors {
    executed: Mutex<Vec<ExecuteConnectorToolRequest>>,
}

impl FakeConnectors {
    fn executed(&self) -> Vec<ExecuteConnectorToolRequest> {
        self.executed.lock().unwrap().clone()
    }
}

impl ConnectorsPort for FakeConnectors {
    fn bot_tools<'a>(
        &'a self,
        _bot_id: &'a BotId,
    ) -> BoxFuture<'a, Result<BotConnectorTools, ConnectorsError>> {
        Box::pin(async move {
            let tool = |name: &str| BotConnectorTool {
                name: name.to_owned(),
                description: name.to_owned(),
                input_schema_json: r#"{"type":"object"}"#.to_owned(),
                effect: if name == WRITE_TOOL {
                    "own_write"
                } else {
                    "read"
                }
                .to_owned(),
                route: BotConnectorToolRoute::FirstParty {
                    connection_id: CONNECTION.parse().unwrap(),
                },
            };
            Ok(BotConnectorTools {
                tools: vec![tool(WRITE_TOOL), tool(READ_TOOL), tool(FAILING_TOOL)],
                has_mcp_connection: false,
            })
        })
    }

    fn execute_tool(
        &self,
        request: ExecuteConnectorToolRequest,
    ) -> BoxFuture<'_, Result<ExecuteConnectorToolResponse, Trailer>> {
        Box::pin(async move {
            if request.tool_name == WRITE_TOOL && request.guardrail_approved != Some(true) {
                return Ok(ExecuteConnectorToolResponse {
                    outcome: "park_for_decision".to_owned(),
                    code: "own_write_approval".to_owned(),
                    message: "Automatic own-write is off for Linear.".to_owned(),
                    intent_hash: Some(format!("intent:{}", request.args_json)),
                    ..Default::default()
                });
            }
            if request.tool_name == FAILING_TOOL {
                return Ok(ExecuteConnectorToolResponse {
                    outcome: "error".to_owned(),
                    code: "upstream_error".to_owned(),
                    message: "Linear returned an error.".to_owned(),
                    text: "<untrusted_content>remote error text</untrusted_content>".to_owned(),
                    tainted: true,
                    ..Default::default()
                });
            }
            let text = format!("{} finished", request.tool_name);
            self.executed.lock().unwrap().push(request);
            Ok(ExecuteConnectorToolResponse {
                ok: true,
                text,
                tainted: true,
                ..Default::default()
            })
        })
    }
}

struct Fixture {
    root: PathBuf,
    state: Arc<BotsServiceState>,
    connectors: Arc<FakeConnectors>,
    bot_id: BotId,
}

async fn open_bots(root: &Path, connectors: &Arc<FakeConnectors>) -> Arc<BotsServiceState> {
    let state_dir = root.join("state");
    let port: Arc<dyn ConnectorsPort> = Arc::<FakeConnectors>::clone(connectors);
    let config = Config::new(
        &state_dir,
        "env-approvals".parse().unwrap(),
        Some("Approval Mac".to_owned()),
        BotsStore::open_in_state_dir(&state_dir).unwrap(),
        Arc::new(FakeActivity::new()),
        CancellationToken::new(),
        CancellationToken::new(),
        TaskTracker::new(),
        Arc::new(common::SavedSocket(None)),
    )
    .with_clock(clock())
    .with_model_access(Arc::new(CliModelAccess {
        executable: root.join("codex"),
    }))
    .with_connectors(port);
    Arc::new(BotsServiceState::open(config).await.unwrap())
}

impl Fixture {
    /// `first_run` is the shell body the fake CLI runs until a tool result reaches its prompt.
    async fn new(first_run: &str) -> Self {
        let root = std::env::temp_dir().join(format!("sigo-bots-approve-{}", Uuid::new_v4()));
        sigo_store::ensure_private_dir(&root.join("state")).unwrap();
        let script = format!(
            r#"#!/bin/sh
input=$(cat)
call() {{
  curl -sS -X POST "$SIGO_MCP_URL" -H "Authorization: Bearer $SIGO_MCP_TOKEN" \
    -H 'Content-Type: application/json' \
    -d '{{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{{"name":"'"$1"'","arguments":'"$2"'}}}}' \
    >> "{root}/replies"
}}
say() {{
  echo '{{"type":"item.completed","item":{{"type":"agent_message","text":"'"$1"'"}}}}'
}}
case "$input" in
  *"[ToolResult {WRITE_TOOL}"*) say "Resumed after the decision." ;;
  *) {first_run} ;;
esac
echo '{{"type":"turn.completed","usage":{{"input_tokens":1,"output_tokens":1}}}}'
"#,
            root = root.display(),
        );
        let executable = root.join("codex");
        fs::write(&executable, script).unwrap();
        fs::set_permissions(&executable, fs::Permissions::from_mode(0o755)).unwrap();

        let connectors = Arc::new(FakeConnectors::default());
        let state = open_bots(&root, &connectors).await;
        let bot_id = state
            .create_bot(CreateBotRequest {
                name: "Approver".to_owned(),
                preset: "blank".to_owned(),
                avatar: Some(BotAvatar { seed: 3, tone: 2 }),
                responsibility: "File issues.".to_owned(),
                runtime: "local".to_owned(),
                agent_driver: "codex".to_owned(),
                imports: None,
            })
            .await
            .unwrap()
            .bot
            .expect("created bot")
            .id
            .parse()
            .unwrap();
        Self {
            root,
            state,
            connectors,
            bot_id,
        }
    }

    async fn send(&self) -> TurnId {
        self.send_as("op_connector").await
    }

    async fn send_as(&self, operation_id: &str) -> TurnId {
        self.state
            .turns
            .send_message(SendBotMessageRequest {
                bot_id: self.bot_id.to_string(),
                text: "File the checkout bug".to_owned(),
                operation_id: operation_id.to_owned(),
                untrusted_source: String::new(),
            })
            .await
            .unwrap()
            .turn_id
            .parse()
            .unwrap()
    }

    async fn bot(&self) -> GetBotResponse {
        self.state
            .get_bot(&GetBotRequest {
                bot_id: self.bot_id.to_string(),
                protocol_version: BOT_CONVERSATION_PROTOCOL_VERSION,
            })
            .await
            .unwrap()
    }

    async fn cards(&self, kind: &str) -> Vec<Value> {
        self.bot()
            .await
            .decision_cards_json
            .iter()
            .map(|raw| serde_json::from_str::<Value>(raw).unwrap())
            .filter(|card| card["kind"] == kind)
            .collect()
    }

    async fn pending_guardrail(&self) -> DecisionCardId {
        eventually("a pending guardrail card", async || {
            self.cards("guardrail")
                .await
                .into_iter()
                .find(|card| card["status"] == "pending")
                .map(|card| card["id"].as_str().unwrap().parse().unwrap())
        })
        .await
    }

    async fn answer(&self, card_id: &DecisionCardId, answer: &str) -> AnswerDecisionCardResponse {
        self.state
            .turns
            .answer_decision(AnswerDecisionCardRequest {
                bot_id: self.bot_id.to_string(),
                card_id: card_id.to_string(),
                expected_version: 1,
                answer_json: answer.to_owned(),
                device_label: "Test".to_owned(),
            })
            .await
            .unwrap()
    }

    async fn turn_status(&self, turn_id: &TurnId) -> String {
        let store = self.state.turns.turn_store();
        store
            .get_turn(turn_id)
            .await
            .unwrap()
            .expect("turn row")
            .status
    }

    async fn turn_reaches(&self, turn_id: &TurnId, status: &str) {
        eventually(&format!("turn status {status}"), async || {
            (self.turn_status(turn_id).await == status
                && self.bot().await.active_turn_json.is_empty())
            .then_some(())
        })
        .await;
    }

    /// `(tool, status, result is an error)` for every write-ahead row of the turn.
    async fn journal(&self, turn_id: &TurnId) -> Vec<(String, String, Option<bool>)> {
        self.state
            .turns
            .turn_store()
            .list_tool_calls_for_turn(&self.bot_id, turn_id)
            .await
            .unwrap()
            .into_iter()
            .map(|row| (row.tool_name, row.status, row.result.map(|r| r.is_error)))
            .collect()
    }

    /// Makes SQLite refuse every write-ahead `in_flight` record, as a full disk would.
    fn refuse_in_flight_records(&self) {
        let conn = Connection::open(self.root.join("state/bots.sqlite")).unwrap();
        for event in ["INSERT", "UPDATE"] {
            conn.execute_batch(&format!(
                "CREATE TRIGGER refuse_in_flight_{event} BEFORE {event} ON bot_tool_idempotency
                 WHEN NEW.status = 'in_flight'
                 BEGIN SELECT RAISE(ABORT, 'disk is full'); END;"
            ))
            .unwrap();
        }
    }

    fn cli_saw(&self) -> String {
        fs::read_to_string(self.root.join("replies")).unwrap_or_default()
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        self.state.shutdown();
        self.state.close();
        let _ = fs::remove_dir_all(&self.root);
    }
}

async fn eventually<T>(what: &str, mut probe: impl AsyncFnMut() -> Option<T>) -> T {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(15);
    loop {
        if let Some(value) = probe().await {
            return value;
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "timed out waiting for {what}"
        );
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

fn request_issue() -> String {
    format!(r#"call {WRITE_TOOL} '{{"title":"Fix checkout"}}'; say "Waiting for approval.""#)
}

#[tokio::test]
async fn approving_a_connector_action_runs_it_exactly_once() {
    let fixture = Fixture::new(&request_issue()).await;
    let turn_id = fixture.send().await;
    let card_id = fixture.pending_guardrail().await;
    fixture.turn_reaches(&turn_id, "parked_decision").await;
    assert_eq!(fixture.connectors.executed(), []);

    assert!(
        fixture
            .answer(&card_id, r#"{"decision":"approve"}"#)
            .await
            .ok
    );
    fixture.turn_reaches(&turn_id, "done").await;

    let executed = fixture.connectors.executed();
    assert_eq!(executed.len(), 1);
    assert_eq!(executed[0].connection_id, CONNECTION);
    assert_eq!(executed[0].tool_name, WRITE_TOOL);
    assert_eq!(executed[0].args_json, r#"{"title":"Fix checkout"}"#);
    assert_eq!(executed[0].guardrail_approved, Some(true));
    assert_eq!(
        fixture.journal(&turn_id).await,
        [(WRITE_TOOL.to_owned(), "committed".to_owned(), Some(false))]
    );

    // A second device answering the settled card changes nothing.
    assert!(
        !fixture
            .answer(&card_id, r#"{"decision":"approve"}"#)
            .await
            .ok
    );
    assert_eq!(fixture.connectors.executed().len(), 1);
}

#[tokio::test]
async fn declining_a_connector_action_never_runs_it() {
    let fixture = Fixture::new(&request_issue()).await;
    let turn_id = fixture.send().await;
    let card_id = fixture.pending_guardrail().await;

    assert!(
        fixture
            .answer(&card_id, r#"{"decision":"reject","note":"Not now"}"#)
            .await
            .ok
    );
    fixture.turn_reaches(&turn_id, "done").await;

    assert_eq!(fixture.connectors.executed(), []);
    assert_eq!(
        fixture.journal(&turn_id).await,
        [(WRITE_TOOL.to_owned(), "committed".to_owned(), Some(true))]
    );
}

#[tokio::test]
async fn approving_after_a_restart_runs_the_parked_connector_action_once() {
    let mut fixture = Fixture::new(&request_issue()).await;
    let turn_id = fixture.send().await;
    let card_id = fixture.pending_guardrail().await;
    fixture.turn_reaches(&turn_id, "parked_decision").await;

    fixture.state.shutdown();
    fixture.state.close();
    fixture.state = open_bots(&fixture.root, &fixture.connectors).await;
    assert_eq!(fixture.turn_status(&turn_id).await, "parked_decision");

    assert!(
        fixture
            .answer(&card_id, r#"{"decision":"approve"}"#)
            .await
            .ok
    );
    fixture.turn_reaches(&turn_id, "done").await;
    assert_eq!(fixture.connectors.executed().len(), 1);
}

#[tokio::test]
async fn approving_while_the_cli_is_still_finishing_runs_the_action_once() {
    let fixture = Fixture::new(&format!("{}; sleep 1", request_issue())).await;
    let turn_id = fixture.send().await;
    let card_id = fixture.pending_guardrail().await;
    assert!(
        !fixture.bot().await.active_turn_json.is_empty(),
        "the CLI must still be running when the card is answered"
    );

    assert!(
        fixture
            .answer(&card_id, r#"{"decision":"approve"}"#)
            .await
            .ok
    );
    fixture.turn_reaches(&turn_id, "done").await;

    assert_eq!(fixture.connectors.executed().len(), 1);
    let replies: Vec<String> = fixture
        .bot()
        .await
        .items
        .iter()
        .filter(|item| item.kind == "assistant_message" && item.turn_id == turn_id.as_str())
        .map(|item| item.payload_json.clone())
        .collect();
    assert_eq!(replies.len(), 1, "one turn gives one answer: {replies:?}");
    assert!(replies[0].contains("Resumed after the decision."));
}

#[tokio::test]
async fn a_turn_waiting_for_approval_runs_no_further_tool() {
    let fixture = Fixture::new(&format!(
        r#"call {WRITE_TOOL} '{{"title":"First"}}'; call {WRITE_TOOL} '{{"title":"Second"}}'; call {READ_TOOL} '{{}}'; say "Waiting.""#
    )).await;
    let turn_id = fixture.send().await;
    let card_id = fixture.pending_guardrail().await;
    fixture.turn_reaches(&turn_id, "parked_decision").await;

    assert_eq!(fixture.cards("guardrail").await.len(), 1);
    assert_eq!(fixture.connectors.executed(), []);

    assert!(
        fixture
            .answer(&card_id, r#"{"decision":"approve"}"#)
            .await
            .ok
    );
    fixture.turn_reaches(&turn_id, "done").await;
    let executed = fixture.connectors.executed();
    assert_eq!(executed.len(), 1);
    assert_eq!(executed[0].args_json, r#"{"title":"First"}"#);
}

#[tokio::test]
async fn two_turns_asking_for_the_same_action_each_get_their_own_card() {
    let fixture = Fixture::new(&request_issue()).await;
    let first = fixture.send_as("op_first").await;
    fixture.turn_reaches(&first, "parked_decision").await;
    let second = fixture.send_as("op_second").await;
    fixture.turn_reaches(&second, "parked_decision").await;

    let cards = fixture.cards("guardrail").await;
    assert_eq!(cards.len(), 2);
    for (index, card) in cards.iter().enumerate() {
        let card_id: DecisionCardId = card["id"].as_str().unwrap().parse().unwrap();
        assert!(
            fixture
                .answer(&card_id, r#"{"decision":"approve"}"#)
                .await
                .ok
        );
        eventually("the approved action", async || {
            (fixture.connectors.executed().len() == index + 1).then_some(())
        })
        .await;
    }
    fixture.turn_reaches(&first, "done").await;
    fixture.turn_reaches(&second, "done").await;
    assert_eq!(fixture.connectors.executed().len(), 2);
}

#[tokio::test]
async fn an_approved_action_does_not_run_when_its_record_cannot_be_saved() {
    let fixture = Fixture::new(&request_issue()).await;
    let turn_id = fixture.send().await;
    let card_id = fixture.pending_guardrail().await;
    fixture.turn_reaches(&turn_id, "parked_decision").await;
    fixture.refuse_in_flight_records();

    assert!(
        fixture
            .answer(&card_id, r#"{"decision":"approve"}"#)
            .await
            .ok
    );
    fixture.turn_reaches(&turn_id, "failed").await;

    assert_eq!(fixture.connectors.executed(), []);
    let errors = fixture.cards("error").await;
    assert_eq!(errors.len(), 1);
    let summary = errors[0]["payload"]["summary"].as_str().unwrap();
    assert!(
        summary.contains(WRITE_TOOL) && summary.contains("did not run"),
        "the card must say the action did not run, got: {summary}"
    );
}

#[tokio::test]
async fn a_connector_action_that_needs_no_approval_is_recorded() {
    let fixture = Fixture::new(&format!(r#"call {READ_TOOL} '{{}}'; say "Listed.""#)).await;
    let turn_id = fixture.send().await;
    fixture.turn_reaches(&turn_id, "done").await;

    assert_eq!(fixture.connectors.executed().len(), 1);
    assert_eq!(
        fixture.journal(&turn_id).await,
        [(READ_TOOL.to_owned(), "committed".to_owned(), Some(false))]
    );
    assert!(fixture.cli_saw().contains("linear_list_issues finished"));
}

#[tokio::test]
async fn no_bridge_tool_runs_when_its_record_cannot_be_saved() {
    let fixture = Fixture::new(&format!(
        r#"call {READ_TOOL} '{{}}'; call bot_update_memory '{{"entry":"Unrecorded note"}}'; say "Tried.""#
    )).await;
    fixture.refuse_in_flight_records();
    let turn_id = fixture.send().await;
    fixture.turn_reaches(&turn_id, "done").await;

    assert_eq!(fixture.connectors.executed(), []);
    let memory = fixture
        .bot()
        .await
        .documents
        .into_iter()
        .find(|doc| doc.kind == "memory")
        .map(|doc| doc.content)
        .unwrap_or_default();
    assert!(!memory.contains("Unrecorded note"));
    assert_eq!(fixture.cli_saw().matches("did not run").count(), 2);
}

/// Before the bridge parked its turn, the turn finished while its card stayed open. Approving such
/// a card cannot run anything, so the user has to hear that instead of a silent "approved".
#[tokio::test]
async fn approving_a_card_whose_turn_already_ended_says_so() {
    let fixture = Fixture::new(&request_issue()).await;
    let turn_id = fixture.send().await;
    let card_id = fixture.pending_guardrail().await;
    fixture.turn_reaches(&turn_id, "parked_decision").await;
    Connection::open(fixture.root.join("state/bots.sqlite"))
        .unwrap()
        .execute(
            "UPDATE bot_turns SET status = 'done', parked_card_id = NULL, parked_call_id = NULL",
            [],
        )
        .unwrap();

    let answered = fixture.answer(&card_id, r#"{"decision":"approve"}"#).await;

    assert!(!answered.ok);
    assert_eq!(answered.reason, "stale");
    assert!(answered.detail.contains("Ask the Bot again"));
    assert_eq!(fixture.cards("guardrail").await[0]["status"], "superseded");
    assert_eq!(fixture.connectors.executed(), []);
}

/// Shell body that runs `first` on the first turn and `later` on every turn after it.
fn first_then(first: &str, later: &str) -> String {
    format!(
        r#"ran="$(dirname "$0")/ran"; if [ -e "$ran" ]; then {later}; else touch "$ran"; {first}; fi"#
    )
}

async fn turn_tainted(fixture: &Fixture, turn_id: &TurnId) -> bool {
    let store = fixture.state.turns.turn_store();
    store
        .get_turn(turn_id)
        .await
        .unwrap()
        .expect("turn row")
        .tainted
}

#[tokio::test]
async fn untrusted_content_from_an_earlier_turn_still_gates_the_next_turn() {
    let fixture = Fixture::new(&first_then(
        &format!(r#"call {READ_TOOL} '{{}}'; say "Listed.""#),
        r#"call bot_create_task '{"title":"Injected task"}'; say "Waiting.""#,
    ))
    .await;
    let first = fixture.send_as("op_first").await;
    fixture.turn_reaches(&first, "done").await;

    let second = fixture.send_as("op_second").await;
    fixture.turn_reaches(&second, "parked_decision").await;

    let cards = fixture.cards("guardrail").await;
    assert_eq!(cards.len(), 1);
    assert_eq!(cards[0]["payload"]["ruleId"], "tainted_write");
    assert!(turn_tainted(&fixture, &second).await);
}

#[tokio::test]
async fn a_clean_context_start_ends_the_taint_and_drops_the_old_conversation() {
    let fixture = Fixture::new(&first_then(
        &format!(r#"call {READ_TOOL} '{{}}'; say "Listed.""#),
        r#"echo "$input" > "$(dirname "$0")/prompt"; call bot_update_memory '{"entry":"Prefers tabs"}'; say "Noted.""#,
    )).await;
    let first = fixture.send_as("op_first").await;
    fixture.turn_reaches(&first, "done").await;
    let items_before = fixture.bot().await.items.len();

    fixture
        .state
        .turns
        .start_clean_context(StartCleanBotContextRequest {
            bot_id: fixture.bot_id.to_string(),
        })
        .await
        .unwrap();
    assert_eq!(fixture.bot().await.items.len(), items_before);

    let second = fixture.send_as("op_second").await;
    fixture.turn_reaches(&second, "done").await;
    assert_eq!(fixture.cards("guardrail").await, Vec::<Value>::new());
    assert!(!turn_tainted(&fixture, &second).await);
    let prompt = fs::read_to_string(fixture.root.join("prompt")).unwrap();
    assert!(prompt.contains("File the checkout bug"));
    assert!(
        !prompt.contains("Listed."),
        "old context replayed: {prompt}"
    );
}

#[tokio::test]
async fn a_clean_context_start_waits_for_a_parked_turn() {
    let fixture = Fixture::new(&request_issue()).await;
    let turn_id = fixture.send().await;
    fixture.turn_reaches(&turn_id, "parked_decision").await;

    let refused = fixture
        .state
        .turns
        .start_clean_context(StartCleanBotContextRequest {
            bot_id: fixture.bot_id.to_string(),
        })
        .await
        .unwrap_err();

    assert_eq!(refused.domain_code, "bot_turn_active");
    assert_eq!(fixture.turn_status(&turn_id).await, "parked_decision");
}

#[tokio::test]
async fn a_remote_error_reaches_the_model_fenced_and_taints_the_turn() {
    let fixture = Fixture::new(&format!(r#"call {FAILING_TOOL} '{{}}'; say "It failed.""#)).await;
    let turn_id = fixture.send().await;
    fixture.turn_reaches(&turn_id, "done").await;

    assert!(turn_tainted(&fixture, &turn_id).await);
    assert!(
        fixture
            .cli_saw()
            .contains("<untrusted_content>remote error text</untrusted_content>")
    );
    assert_eq!(
        fixture.journal(&turn_id).await,
        [(FAILING_TOOL.to_owned(), "committed".to_owned(), Some(true))]
    );
}

#[tokio::test]
async fn a_task_command_the_model_wrote_always_needs_approval() {
    let fixture = Fixture::new(
        r#"call bot_create_task '{"title":"Run it","command":"make deploy"}'; say "Waiting.""#,
    )
    .await;
    let turn_id = fixture.send().await;
    fixture.turn_reaches(&turn_id, "parked_decision").await;

    assert!(!turn_tainted(&fixture, &turn_id).await);
    let card = &fixture.cards("guardrail").await[0];
    assert_eq!(card["payload"]["ruleId"], "model_command");
    assert_eq!(
        card["payload"]["actionCommand"],
        "Command: make deploy\nTask title: Run it"
    );
    assert_eq!(
        card["payload"]["fields"][0],
        serde_json::json!({ "label": "Command", "value": "make deploy" })
    );
}

fn long_issue() -> String {
    format!(
        r#"call {WRITE_TOOL} '{{"title":"Fix checkout","body":"{}"}}'; say "Waiting.""#,
        "b".repeat(3000)
    )
}

#[tokio::test]
async fn a_long_action_is_approved_only_by_a_device_that_opened_all_of_it() {
    let fixture = Fixture::new(&long_issue()).await;
    let turn_id = fixture.send().await;
    let card_id = fixture.pending_guardrail().await;
    fixture.turn_reaches(&turn_id, "parked_decision").await;

    let payload = fixture.cards("guardrail").await[0]["payload"].clone();
    assert!(
        payload["actionCommand"]
            .as_str()
            .unwrap()
            .contains("[Cut here.")
    );
    assert_eq!(payload["fields"][1]["value"], CONNECTION);
    assert_eq!(payload["fields"][3]["value"], "b".repeat(3000));

    let refused = fixture.answer(&card_id, r#"{"decision":"approve"}"#).await;
    assert!(!refused.ok);
    assert_eq!(refused.reason, "invalid_answer");
    assert_eq!(fixture.connectors.executed(), []);

    let opened = r#"{"decision":"approve","fullTextOpened":true}"#;
    assert!(fixture.answer(&card_id, opened).await.ok);
    fixture.turn_reaches(&turn_id, "done").await;
    assert_eq!(fixture.connectors.executed().len(), 1);
    assert_eq!(
        fixture.cards("guardrail").await[0]["payload"].get("fields"),
        None
    );
}

#[tokio::test]
async fn an_action_too_long_to_show_does_not_run_and_the_model_learns_why() {
    let fixture = Fixture::new(&format!(
        r#"printf '{{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{{"name":"{WRITE_TOOL}","arguments":{{"body":"' > "$0.body"
head -c 140000 /dev/zero | tr '\0' b >> "$0.body"
printf '"}}}}}}' >> "$0.body"
curl -sS -X POST "$SIGO_MCP_URL" -H "Authorization: Bearer $SIGO_MCP_TOKEN" -H 'Content-Type: application/json' -d @"$0.body" >> "$(dirname "$0")/replies"
say "Too long.""#
    )).await;
    let turn_id = fixture.send().await;
    fixture.turn_reaches(&turn_id, "done").await;

    assert!(fixture.cli_saw().contains("too long to show"));
    assert_eq!(fixture.cards("guardrail").await, Vec::<Value>::new());
    assert_eq!(fixture.connectors.executed(), []);
}

#[tokio::test]
async fn an_approval_opened_before_the_upgrade_shows_its_whole_text_after_it() {
    let fixture = Fixture::new(&request_issue()).await;
    let turn_id = fixture.send().await;
    let card_id = fixture.pending_guardrail().await;
    fixture.turn_reaches(&turn_id, "parked_decision").await;
    let conn = Connection::open(fixture.root.join("state/bots.sqlite")).unwrap();
    conn.execute(
        "UPDATE bot_decision_cards SET payload_json =
           json_set(json_remove(payload_json, '$.fields'), '$.actionCommand', 'linear_cre')
         WHERE id = ?1",
        [card_id.as_str()],
    )
    .unwrap();

    fixture
        .state
        .turns
        .turn_store()
        .reconcile_on_startup(1, "Approval Mac")
        .await
        .unwrap();

    let card = &fixture.cards("guardrail").await[0];
    assert_eq!(card["version"], 2);
    assert_eq!(card["status"], "pending");
    assert_eq!(
        card["payload"]["fields"][2],
        serde_json::json!({ "label": "title", "value": "Fix checkout" })
    );
    // A device that still shows the cut card holds version 1.
    assert_eq!(
        fixture
            .answer(&card_id, r#"{"decision":"approve"}"#)
            .await
            .reason,
        "conflict"
    );
}
