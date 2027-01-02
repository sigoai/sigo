//! A Bot whose fake CLI calls tools of a fake Linear through the MCP bridge.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use rusqlite::Connection;
use serde_json::Value;
use sigo_bots::{
    BOT_CONVERSATION_PROTOCOL_VERSION, BotsServiceState, BotsStore, Config, ConnectorsPort,
};
use sigo_connectors::{
    AccessStanding, AccessStep, ConnectorApproval, ConnectorFailureKind, ConnectorToolFailure,
    ConnectorToolInput, ConnectorToolResult, ConnectorsError, ConversationKind, MissingAccess,
    ToolSearch, WantedAccess,
};
use sigo_protocol::bots::v1::{
    AnswerDecisionCardRequest, AnswerDecisionCardResponse, BotAvatar, CreateBotRequest,
    GetBotConversationRequest, GetBotConversationResponse, GetBotRequest, GetBotResponse,
    SendBotMessageRequest, UpdateBotRequest,
};
use sigo_types::BoxFuture;
use sigo_types::id::{BotId, DecisionCardId, TurnId};
use sigo_types::time::FakeClock;
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;
use uuid::Uuid;

use super::{CliModelAccess, FakeActivity, clock};

pub(crate) const WRITE_TOOL: &str = "linear_create_issue";
pub(crate) const READ_TOOL: &str = "linear_list_issues";
/// Reaches its remote service, which answers with an error.
pub(crate) const FAILING_TOOL: &str = "linear_get_issue";
pub(crate) const CONNECTION: &str = "conn_linear";

/// Applies the connector approval policy and records every action that really ran.
#[derive(Default)]
pub(crate) struct FakeConnectors {
    executed: Mutex<Vec<ConnectorToolInput>>,
    linear: Mutex<Linear>,
    /// Nobody is signed in to Notion until this is set.
    notion: Mutex<bool>,
    /// The service takes its time with an approved action.
    slow: Mutex<bool>,
}

/// How the Bot stands with Linear.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(crate) enum Linear {
    #[default]
    Works,
    SignInEnded,
    TurnedOff,
    NotConnected,
}

impl FakeConnectors {
    /// What the owner or the service did to the connection. Tell the Bots with
    /// `settle_connection_waits`, as the Runtime does.
    pub(crate) fn set(&self, linear: Linear) {
        *self.linear.lock().unwrap() = linear;
    }

    pub(crate) fn be_slow(&self, slow: bool) {
        *self.slow.lock().unwrap() = slow;
    }

    pub(crate) fn connect_notion(&self) {
        *self.notion.lock().unwrap() = true;
    }

    fn missing_notion(&self) -> Option<MissingAccess> {
        (!*self.notion.lock().unwrap()).then(|| MissingAccess {
            step: AccessStep::Connect,
            connector_id: "notion".parse().unwrap(),
            service: "Notion".to_owned(),
            connection_id: None,
            account: None,
        })
    }

    fn missing(&self) -> Option<MissingAccess> {
        let (step, connected) = match *self.linear.lock().unwrap() {
            Linear::Works => return None,
            Linear::SignInEnded => (AccessStep::Reconnect, true),
            Linear::TurnedOff => (AccessStep::TurnOn, true),
            Linear::NotConnected => (AccessStep::Connect, false),
        };
        Some(MissingAccess {
            step,
            connector_id: "linear".parse().unwrap(),
            service: "Linear".to_owned(),
            connection_id: connected.then(|| CONNECTION.parse().unwrap()),
            account: connected.then(|| "Ada".to_owned()),
        })
    }

    pub(crate) fn executed(&self) -> Vec<ConnectorToolInput> {
        self.executed.lock().unwrap().clone()
    }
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
                reads: Some(tool == READ_TOOL),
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
        Box::pin(async { Ok(format!("{CONNECTION}: Linear, read and write")) })
    }

    fn search_tools(&self, search: ToolSearch) -> BoxFuture<'_, Result<String, ConnectorsError>> {
        Box::pin(async move { Ok(format!("{READ_TOOL} fits \"{}\"", search.query)) })
    }

    fn execute_tool(
        &self,
        conversation: ConversationKind,
        request: ConnectorToolInput,
    ) -> BoxFuture<'_, Result<ConnectorToolResult, ConnectorsError>> {
        assert_eq!(conversation, ConversationKind::Owner);
        Box::pin(async move {
            let refused = match *self.linear.lock().unwrap() {
                Linear::Works => None,
                Linear::SignInEnded => Some(ConnectorFailureKind::SignInEnded),
                Linear::TurnedOff => Some(ConnectorFailureKind::TurnedOff),
                Linear::NotConnected => Some(ConnectorFailureKind::Denied),
            };
            if let Some(kind) = refused {
                return Ok(ConnectorToolResult::Failure(ConnectorToolFailure {
                    kind,
                    code: "refused".to_owned(),
                    message: "Linear cannot be used.".to_owned(),
                    text: String::new(),
                    // The service was asked before it said so.
                    tainted: true,
                }));
            }
            if request.tool_name == WRITE_TOOL && !request.guardrail_approved {
                return Ok(ConnectorToolResult::NeedsApproval(ConnectorApproval {
                    code: "external_send".to_owned(),
                    message: "Linear asks before it sends anything.".to_owned(),
                    intent_hash: format!("intent:{}", request.args_json),
                    connection_name: "Linear (Ada)".to_owned(),
                }));
            }
            if request.tool_name == FAILING_TOOL {
                return Ok(ConnectorToolResult::Failure(ConnectorToolFailure {
                    kind: ConnectorFailureKind::Error,
                    code: "upstream_error".to_owned(),
                    message: "Linear returned an error.".to_owned(),
                    text: "<untrusted_content>remote error text</untrusted_content>".to_owned(),
                    tainted: true,
                }));
            }
            while *self.slow.lock().unwrap() {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
            let text = format!("{} finished", request.tool_name);
            self.executed.lock().unwrap().push(request);
            Ok(ConnectorToolResult::Success {
                effect: "read".to_owned(),
                data_json: None,
                text,
                tainted: true,
            })
        })
    }

    fn missing_access<'a>(
        &'a self,
        _bot_id: &'a BotId,
        wanted: &'a WantedAccess,
    ) -> BoxFuture<'a, Result<Option<MissingAccess>, ConnectorsError>> {
        Box::pin(async move {
            if matches!(wanted, WantedAccess::Service(id) if id.as_str() == "notion") {
                return Ok(self.missing_notion());
            }
            Ok(self.missing().filter(|missing| match wanted {
                WantedAccess::Connection(id) => missing.connection_id.as_ref() == Some(id),
                WantedAccess::Service(id) => missing.connector_id == *id,
            }))
        })
    }

    fn access_standing<'a>(
        &'a self,
        _bot_id: &'a BotId,
        missing: &'a MissingAccess,
    ) -> BoxFuture<'a, Result<AccessStanding, ConnectorsError>> {
        Box::pin(async move {
            let now = if missing.connector_id.as_str() == "notion" {
                self.missing_notion()
            } else {
                self.missing()
            };
            Ok(match now {
                None => AccessStanding::Granted,
                Some(now) if now.step == missing.step => AccessStanding::StillMissing,
                Some(_) => AccessStanding::Withdrawn("Linear was disconnected.".to_owned()),
            })
        })
    }
}

pub(crate) struct Fixture {
    pub(crate) root: PathBuf,
    pub(crate) state: Arc<BotsServiceState>,
    pub(crate) connectors: Arc<FakeConnectors>,
    pub(crate) bot_id: BotId,
    pub(crate) clock: Arc<FakeClock>,
}

pub(crate) async fn open_bots(
    root: &Path,
    connectors: &Arc<FakeConnectors>,
) -> Arc<BotsServiceState> {
    open_bots_at(root, connectors, &clock()).await
}

pub(crate) async fn open_bots_at(
    root: &Path,
    connectors: &Arc<FakeConnectors>,
    clock: &Arc<FakeClock>,
) -> Arc<BotsServiceState> {
    let state_dir = root.join("state");
    let port: Arc<dyn ConnectorsPort> = Arc::<FakeConnectors>::clone(connectors);
    let config = Config::new(
        &state_dir,
        "env-approvals".parse().unwrap(),
        Some("Approval Mac".to_owned()),
        BotsStore::open_in_state_dir(&state_dir).await.unwrap(),
        Arc::new(FakeActivity::new()),
        CancellationToken::new(),
        CancellationToken::new(),
        TaskTracker::new(),
        Arc::new(super::SavedSocket(None)),
    )
    .with_clock(Arc::<FakeClock>::clone(clock))
    .with_model_access(Arc::new(CliModelAccess {
        executable: root.join("codex"),
    }))
    .with_connectors(port);
    Arc::new(BotsServiceState::open(config).await.unwrap())
}

impl Fixture {
    /// `first_run` is the shell body the fake CLI runs until a tool result reaches its prompt.
    pub(crate) async fn new(first_run: &str) -> Self {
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
use_tool() {{
  call connectors_call_tool '{{"connectionId":"{CONNECTION}","toolName":"'"$1"'","args":'"$2"'}}'
}}
say() {{
  echo '{{"method":"item/completed","params":{{"item":{{"type":"agentMessage","text":"'"$1"'"}}}}}}'
}}
case "$input" in
  *"[ToolResult "*) say "Resumed after the decision." ;;
  *) {first_run} ;;
esac
"#,
            root = root.display(),
        );
        super::install_codex(&root, &script);

        let connectors = Arc::new(FakeConnectors::default());
        let clock = clock();
        let state = open_bots_at(&root, &connectors, &clock).await;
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
            clock,
        }
    }

    /// Hold the fake CLI after it sees the result of a parked tool call.
    pub(crate) fn gate_resumptions(&self) {
        let script = fs::read_to_string(self.root.join("turn")).unwrap();
        let gated = script.replace(
            r#"*"[ToolResult "*)"#,
            r#"*"[ToolResult "*)
                dir="$(dirname "$0")"
                echo start >> "$dir/runs"
                while [ ! -e "$dir/gate" ]; do sleep 0.02; done
                echo end >> "$dir/runs"
            "#,
        );
        assert_ne!(script, gated);
        fs::write(self.root.join("turn"), gated).unwrap();
    }

    pub(crate) fn runs(&self) -> String {
        fs::read_to_string(self.root.join("runs")).unwrap_or_default()
    }

    pub(crate) fn open_gate(&self) {
        fs::write(self.root.join("gate"), "").unwrap();
    }

    pub(crate) async fn set_status(&self, action: &str) {
        let request = UpdateBotRequest {
            bot_id: self.bot_id.to_string(),
            action: action.to_owned(),
            ..Default::default()
        };
        self.state.update_bot(&request).await.unwrap();
    }

    pub(crate) async fn send(&self) -> TurnId {
        self.send_as("op_connector").await
    }

    pub(crate) async fn send_as(&self, operation_id: &str) -> TurnId {
        self.write("File the checkout bug", operation_id).await
    }

    pub(crate) async fn write(&self, text: &str, operation_id: &str) -> TurnId {
        self.state
            .turns
            .send_message(SendBotMessageRequest {
                wanted_at: None,
                conversation_id: self.bot_id.to_string(),
                bot_id: self.bot_id.to_string(),
                text: text.to_owned(),
                operation_id: operation_id.to_owned(),
                untrusted_source: String::new(),
                opens_conversation: false,
                attachment_ids: Vec::new(),
            })
            .await
            .unwrap()
            .turn_id
            .parse()
            .unwrap()
    }

    pub(crate) async fn bot(&self) -> GetBotResponse {
        self.state
            .get_bot(&GetBotRequest {
                bot_id: self.bot_id.to_string(),
                protocol_version: BOT_CONVERSATION_PROTOCOL_VERSION,
            })
            .await
            .unwrap()
    }

    /// The Main conversation, whose ID is the ID of the Bot.
    pub(crate) async fn main(&self) -> GetBotConversationResponse {
        self.state
            .get_bot_conversation(&GetBotConversationRequest {
                bot_id: self.bot_id.to_string(),
                conversation_id: self.bot_id.to_string(),
            })
            .await
            .unwrap()
    }

    pub(crate) async fn cards(&self, kind: &str) -> Vec<Value> {
        self.bot()
            .await
            .decision_cards_json
            .iter()
            .map(|raw| serde_json::from_str::<Value>(raw).unwrap())
            .filter(|card| card["kind"] == kind)
            .collect()
    }

    pub(crate) async fn pending_guardrail(&self) -> DecisionCardId {
        eventually("a pending guardrail card", async || {
            self.cards("guardrail")
                .await
                .into_iter()
                .find(|card| card["status"] == "pending")
                .map(|card| card["id"].as_str().unwrap().parse().unwrap())
        })
        .await
    }

    pub(crate) async fn answer(
        &self,
        card_id: &DecisionCardId,
        answer: &str,
    ) -> AnswerDecisionCardResponse {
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

    pub(crate) async fn turn_status(&self, turn_id: &TurnId) -> String {
        let store = self.state.turns.turn_store();
        store
            .get_turn(turn_id)
            .await
            .unwrap()
            .expect("turn row")
            .status
    }

    pub(crate) async fn turn_reaches(&self, turn_id: &TurnId, status: &str) {
        eventually(&format!("turn status {status}"), async || {
            (self.turn_status(turn_id).await == status
                && self.main().await.active_turn_json.is_empty())
            .then_some(())
        })
        .await;
    }

    /// `(tool, status, result is an error)` for every write-ahead row of the turn.
    pub(crate) async fn journal(&self, turn_id: &TurnId) -> Vec<(String, String, Option<bool>)> {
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
    pub(crate) fn refuse_in_flight_records(&self) {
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

    pub(crate) fn cli_saw(&self) -> String {
        fs::read_to_string(self.root.join("replies")).unwrap_or_default()
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        self.state.shutdown();
        let _ = fs::remove_dir_all(&self.root);
    }
}

pub(crate) async fn eventually<T>(what: &str, mut probe: impl AsyncFnMut() -> Option<T>) -> T {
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

pub(crate) fn request_issue() -> String {
    format!(r#"use_tool {WRITE_TOOL} '{{"title":"Fix checkout"}}'; say "Waiting for approval.""#)
}
