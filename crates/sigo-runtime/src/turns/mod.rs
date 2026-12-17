//! Durable Bot turn state machine and streaming engine for `sigo-runtime` (ADR-0072, SIGO-864).
//!
//! Implements `docs/bot-durable-turn-state-machine.md`:
//! - Write-ahead SQLite WAL tool idempotency (`in_flight` -> `committed` / `uncertain`)
//! - Parked human Decision cards with CAS settlement and zero-lease idle exit
//! - Monotonic untrusted-content taint latching across crashes, approvals, and compaction
//! - Atomic context compaction checkpoints with verbatim `ConstraintLedger` verification
//! - Real-time multi-subscriber `StreamBots` fan-out (`part_started`, `part_delta`, `part_completed`,
//!   `conversation_item`, `decision_card_updated`, `model_readiness_updated`, `turn_finished`).

pub mod adapters;
pub mod compaction;
pub mod provider;
pub mod store;
pub mod taint;
pub mod tools;

use std::collections::{HashMap, HashSet};
use std::io;
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::{Arc, Mutex, OnceLock, Weak};
use std::time::Duration;

use serde_json::Value;
use sigo_protocol::bots::v1::{
    AnswerDecisionCardRequest, AnswerDecisionCardResponse, BotConversationItem, BotDocument,
    BotSummary, CompactBotContextRequest, CompactBotContextResponse, MarkBotReadRequest,
    MarkBotReadResponse, ReplyDecisionCardRequest, ReplyDecisionCardResponse,
    SendBotMessageRequest, SendBotMessageResponse, StopBotTurnRequest, StopBotTurnResponse,
};
use sigo_protocol::connectors::v1::ExecuteConnectorToolRequest;
use sigo_protocol::model_access::v1::{ModelReadiness, ModelSlotTarget};
use sigo_rpc::{StatusCode, Trailer};
use sigo_store::StoreError;
use sigo_types::error::codes;
use sigo_types::error::{DomainError, ErrorKind, IntoDomainError};
use sigo_types::secret::SecretString;
use sigo_types::sync::MutexExt;
use sigo_types::time::{Clock, SystemClock};
use thiserror::Error;
use tokio::sync::{Notify, broadcast, mpsc, watch};
use tokio::task::JoinError;
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;
use uuid::Uuid;

use self::adapters::is_session_resume_error_text;
use self::adapters::mcp_bridge::{BoxMcpToolFuture, McpToolCallResult, McpToolExecutor};
use self::compaction::{
    CompactionMirrorRecord, estimate_tokens, extract_constraint_candidates,
    format_compaction_summary, render_compaction_mirror_section, verify_constraint_candidates,
};
use self::provider::{
    BrainMessage, BrainToolSpec, ModelToolCall, ProviderFailure, ProviderInvokeRequest,
    ProviderStepOutcome, ProviderStreamEvent, ResolvedBrainTarget, invoke_brain_provider,
};
use self::store::{
    AnswerCardOutcome, CliCursorRecord, CliCursorResolution, DecisionCardView, InsertUserTurnInput,
    ParkTurnDecisionInput, ResumedParkedTurn, StartupRecoveryReport, ToolExecutionResult,
    TurnRecord, TurnStore, compute_cli_cursor_prefix_hash,
};
use self::taint::{
    CapabilityGateDecision, CapabilityGateRequest, ToolEffect, canonical_json,
    compute_tool_args_hash, evaluate_capability_gate, wrap_untrusted_content,
};
use self::tools::{
    builtin_tool_specs, execute_builtin_tool, tool_effect_for_name, wait_at_barrier,
};
use crate::connectors::ConnectorsServiceState;
use crate::connectors::catalog::get_connector_manifest;
use crate::connectors::mcp_manifest::format_untrusted_mcp_description;
use crate::connectors::vault::VaultError;
use crate::files::BotFileStore;
use crate::model_access::catalog::{
    CLI_SUBSCRIPTION_KINDS, CODING_PLAN_DEFAULT_MODEL_ID, brain_adapter_for_cli_kind,
    coding_plan_model_id, get_provider_endpoint, subscription_key_for_cli,
};
use crate::model_access::readiness::bot_model_readiness;
use crate::model_access::{ModelAccessServiceState, ModelStoreError};
use crate::presets::{BOT_CONVERSATION_PROTOCOL_VERSION, is_valid_bot_id, truncate_preview};
use crate::proofs::ProofCoordinator;
use crate::store::BotStore;
use crate::tasks::{TaskCoordinator, list_bot_tasks_for_snapshot};
use crate::wake::RuntimeActivityTracker;
use sigo_routines::{AutomationError, RoutinesServiceState, scrub_webhook_tokens};
use sigo_skills::SkillsServiceState;

/// Reason a Bot has no usable model. The text is stored as the turn's failure summary.
#[derive(Debug, Error)]
enum BrainTargetError {
    #[error("Model access is not configured on this Runtime.")]
    ModelAccessUnavailable,
    #[error("No model is configured for this Bot.")]
    NoModel,
    #[error("No brain model slot is configured for this Bot.")]
    NoBrainSlot,
    #[error("Coding plan '{0}' is not detected.")]
    PlanNotDetected(String),
    #[error("Executable path for '{0}' is missing.")]
    ExecutableMissing(String),
    #[error("Model credential was not found.")]
    CredentialNotFound,
    #[error("Model API key could not be decrypted.")]
    KeyUnreadable,
    #[error("Unsupported model mode: {0}")]
    UnsupportedMode(String),
    #[error(transparent)]
    Store(#[from] ModelStoreError),
}

/// Failure while reading or compacting the context a turn sends to its model.
#[derive(Debug, Error)]
enum TurnContextError {
    #[error(transparent)]
    Document(#[from] io::Error),
    #[error(transparent)]
    Store(#[from] StoreError),
    #[error(transparent)]
    Task(#[from] JoinError),
}

impl IntoDomainError for TurnContextError {
    fn into_domain_error(self) -> DomainError {
        // RPC clients receive these failures without a domain code.
        DomainError::new(ErrorKind::Internal, "", self.to_string())
    }
}

const MAX_TOOL_STEPS_PER_TURN: usize = 8;
const COMPACTION_TRIGGER_TOKENS: usize = 64_000;
const RETRY_OPERATION_PREFIX: &str = "retry:";
const MAX_SUMMARY_CHARS: usize = 2000;
const MAX_TAIL_LINE_CHARS: usize = 400;

/// Broadcast stream event envelope delivered to `StreamBots` subscribers.
#[derive(Debug, Clone)]
pub struct StreamEventEnvelope {
    pub kind: String,
    pub revision: i64,
    pub bot_id: Option<String>,
    pub event_json: String,
}

/// Live in-memory projection for an actively streaming turn.
struct ActiveTurnState {
    turn_id: String,
    started_at: i64,
    status: String,
    tool_name: Option<String>,
    reply_text: String,
    reply_part_started: bool,
    activities: Vec<Value>,
    cancel_tx: watch::Sender<bool>,
    done_notify: Arc<Notify>,
    finished: bool,
}

impl ActiveTurnState {
    fn new(turn_id: String, started_at: i64) -> Self {
        let (cancel_tx, _) = watch::channel(false);
        Self {
            turn_id,
            started_at,
            status: "thinking".to_owned(),
            tool_name: None,
            reply_text: String::new(),
            reply_part_started: false,
            activities: Vec::new(),
            cancel_tx,
            done_notify: Arc::new(Notify::new()),
            finished: false,
        }
    }

    fn snapshot_json(&self) -> Value {
        let mut parts: Vec<Value> = Vec::new();
        let mut status_part = serde_json::json!({
            "kind": "status",
            "id": "status",
            "status": self.status,
        });
        if let Some(ref tool) = self.tool_name
            && let Some(obj) = status_part.as_object_mut()
        {
            obj.insert("toolName".to_owned(), Value::String(tool.clone()));
        }
        parts.push(status_part);
        if !self.activities.is_empty() {
            parts.push(serde_json::json!({
                "kind": "activity",
                "id": "activity_live",
                "entries": self.activities,
            }));
        }
        if self.reply_part_started {
            parts.push(serde_json::json!({
                "kind": "text",
                "id": "reply",
                "text": self.reply_text,
            }));
        }
        serde_json::json!({
            "turnId": self.turn_id,
            "startedAt": self.started_at,
            "parts": parts,
        })
    }
}

/// Shared durable turn engine coordinated with `BotsServiceState`, `ModelAccessServiceState`,
/// and `ConnectorsServiceState`.
#[derive(Clone)]
pub struct TurnEngine {
    environment_id: String,
    environment_name: Option<String>,
    bot_store: BotStore,
    turn_store: TurnStore,
    files: BotFileStore,
    model_access: Option<Arc<ModelAccessServiceState>>,
    skills: Arc<OnceLock<Arc<SkillsServiceState>>>,
    connectors: Arc<OnceLock<Arc<ConnectorsServiceState>>>,
    routines: Arc<OnceLock<Arc<RoutinesServiceState>>>,
    activity: RuntimeActivityTracker,
    revision: Arc<AtomicI64>,
    events_tx: broadcast::Sender<StreamEventEnvelope>,
    active_turns: Arc<Mutex<HashMap<String, ActiveTurnState>>>,
    published_readiness: Arc<Mutex<HashMap<String, String>>>,
    tasks: Arc<Mutex<Option<Weak<TaskCoordinator>>>>,
    proofs: Arc<Mutex<Option<Weak<ProofCoordinator>>>>,
    active_turns_token: CancellationToken,
    turn_tracker: TaskTracker,
}

impl TurnEngine {
    pub fn new(
        environment_id: String,
        environment_name: Option<String>,
        bot_store: BotStore,
        files: BotFileStore,
        model_access: Option<Arc<ModelAccessServiceState>>,
        activity: RuntimeActivityTracker,
        revision: Arc<AtomicI64>,
    ) -> Self {
        Self::new_with_lifecycle(
            environment_id,
            environment_name,
            bot_store,
            files,
            model_access,
            activity,
            revision,
            CancellationToken::new(),
            TaskTracker::new(),
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub fn new_with_lifecycle(
        environment_id: String,
        environment_name: Option<String>,
        bot_store: BotStore,
        files: BotFileStore,
        model_access: Option<Arc<ModelAccessServiceState>>,
        activity: RuntimeActivityTracker,
        revision: Arc<AtomicI64>,
        active_turns_token: CancellationToken,
        turn_tracker: TaskTracker,
    ) -> Self {
        let turn_store = TurnStore::new(bot_store.sqlite().clone());
        let (events_tx, _) = broadcast::channel(512);
        let engine = Self {
            environment_id,
            environment_name,
            bot_store,
            turn_store,
            files,
            model_access,
            skills: Arc::new(OnceLock::new()),
            connectors: Arc::new(OnceLock::new()),
            routines: Arc::new(OnceLock::new()),
            activity,
            revision,
            events_tx,
            active_turns: Arc::new(Mutex::new(HashMap::new())),
            published_readiness: Arc::new(Mutex::new(HashMap::new())),
            tasks: Arc::new(Mutex::new(None)),
            proofs: Arc::new(Mutex::new(None)),
            active_turns_token,
            turn_tracker,
        };
        let computer_name = engine
            .environment_name
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or("this computer");
        if let Ok(report) = engine
            .turn_store
            .reconcile_on_startup(SystemClock.now().0, computer_name)
            && (!report.interrupted_turns.is_empty() || !report.preserved_parked_turns.is_empty())
        {
            tracing::info!(
                interrupted = report.interrupted_turns.len(),
                uncertain_tools = report.uncertain_tools.len(),
                preserved_parked = report.preserved_parked_turns.len(),
                expired_cards = report.expired_cards.len(),
                "Reconciled durable Bot turn state on Runtime startup"
            );
        }
        engine
    }

    pub fn turn_store(&self) -> &TurnStore {
        &self.turn_store
    }

    pub(crate) fn set_tasks(&self, coordinator: &Arc<TaskCoordinator>) {
        *self.tasks.lock_unpoisoned() = Some(Arc::downgrade(coordinator));
    }

    pub(crate) fn set_proofs(&self, coordinator: &Arc<ProofCoordinator>) {
        *self.proofs.lock_unpoisoned() = Some(Arc::downgrade(coordinator));
    }

    fn tasks(&self) -> Option<Arc<TaskCoordinator>> {
        self.tasks
            .lock_unpoisoned()
            .as_ref()
            .and_then(Weak::upgrade)
    }

    fn proofs(&self) -> Option<Arc<ProofCoordinator>> {
        self.proofs
            .lock_unpoisoned()
            .as_ref()
            .and_then(Weak::upgrade)
    }

    pub(crate) fn emit_raw_event(
        &self,
        kind: &str,
        revision: i64,
        bot_id: Option<&str>,
        payload: &Value,
    ) {
        self.emit_event(kind, revision, bot_id, payload);
    }

    pub fn set_skills(&self, skills: Arc<SkillsServiceState>) {
        let _ = self.skills.set(skills);
    }

    /// Wires `ConnectorsServiceState` into the turn engine so Coding plan CLI MCP bridges expose
    /// and execute granted first-party Connectors and owner-approved remote MCP servers.
    pub fn set_connectors(&self, connectors: Arc<ConnectorsServiceState>) {
        let _ = self.connectors.set(connectors);
    }

    /// Wires `RoutinesServiceState` into the turn engine for conversational automation proposals
    /// and SettingsCard settlement hooks.
    pub fn set_routines(&self, routines: Arc<RoutinesServiceState>) {
        let _ = self.routines.set(routines);
    }

    /// Opens (or deduplicates) a standalone `DecisionCard` for a Bot, optionally marking the Bot
    /// read immediately (used for first-run onboarding `Connect services` SettingsCards).
    pub fn open_decision_card(
        &self,
        bot_id: &str,
        kind: &str,
        intent_key: &str,
        payload: &Value,
        mark_read_after: bool,
    ) -> Result<Option<DecisionCardView>, sigo_store::StoreError> {
        let now_ms = SystemClock.now().0;
        let Some(outcome) = self
            .turn_store
            .open_decision_card(bot_id, kind, intent_key, payload, None, now_ms)?
        else {
            return Ok(None);
        };
        let created = outcome.created;
        let card = outcome.card;
        let card_item = outcome.card_item;
        let mut bot = outcome.bot;
        if mark_read_after
            && let Ok(Some(marked)) =
                self.turn_store
                    .mark_bot_read(bot_id, bot.last_message_seq, now_ms)
        {
            bot = marked;
        }
        if created && let Some(ref item) = card_item {
            let rev = self.next_revision();
            self.emit_event(
                "conversation_item",
                rev,
                Some(bot_id),
                &serde_json::json!({
                    "kind": "conversation_item",
                    "revision": rev,
                    "botId": bot_id,
                    "item": bot_item_to_json(item),
                }),
            );
        }
        let rev = self.next_revision();
        self.emit_event(
            "decision_card_updated",
            rev,
            Some(bot_id),
            &serde_json::json!({
                "kind": "decision_card_updated",
                "revision": rev,
                "botId": bot_id,
                "card": card,
                "bot": bot_summary_to_json(&bot),
            }),
        );
        self.emit_bots_updated();
        Ok(Some(card))
    }

    pub fn subscribe(&self) -> broadcast::Receiver<StreamEventEnvelope> {
        self.events_tx.subscribe()
    }

    pub fn next_revision(&self) -> i64 {
        self.revision.fetch_add(1, Ordering::AcqRel) + 1
    }

    pub fn current_revision(&self) -> i64 {
        self.revision.load(Ordering::Acquire)
    }

    pub fn run_startup_reconciliation(&self) -> Result<StartupRecoveryReport, Trailer> {
        let computer_name = self
            .environment_name
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or("this computer");
        self.turn_store
            .reconcile_on_startup(SystemClock.now().0, computer_name)
            .map_err(internal_err)
    }

    /// Auto-assigns the first Ready coding plan to a newly created Bot (ADR-0057 / SIGO-638).
    pub fn auto_assign_ready_coding_plan(&self, bot_id: &str) {
        let Some(ref ma) = self.model_access else {
            return;
        };
        let Ok(discovery) = ma.store.list_cli_detections() else {
            return;
        };
        let Ok(credentials) = ma.store.list_credentials() else {
            return;
        };
        let Ok(quota_windows) = ma.store.list_quota_windows() else {
            return;
        };
        for &cli_kind in CLI_SUBSCRIPTION_KINDS {
            let brain = ModelSlotTarget {
                mode: "subscription_cli".to_owned(),
                provider: brain_adapter_for_cli_kind(cli_kind).to_owned(),
                model_id: default_model_id_for_cli(cli_kind).to_owned(),
                credential_id: String::new(),
                cli_kind: cli_kind.to_owned(),
                effort: String::new(),
            };
            let synthetic = sigo_protocol::model_access::v1::ModelSlotConfig {
                bot_id: bot_id.to_owned(),
                brain: Some(brain.clone()),
                routine_cheap: None,
                updated_at: 0,
            };
            let readiness =
                bot_model_readiness(Some(&synthetic), &discovery, &credentials, &quota_windows);
            if readiness.state == "ready" {
                let _ = ma
                    .store
                    .upsert_bot_model(bot_id, &brain, None, SystemClock.now().0);
                return;
            }
        }
    }

    /// Computes JSON `BotModelReadiness` for `bot_id`, or `None` if ModelAccess is absent.
    pub fn model_readiness_value(&self, bot_id: &str) -> Option<Value> {
        let ma = self.model_access.as_ref()?;
        let selection = ma.store.get_bot_model(bot_id).ok().flatten();
        let discovery = ma.store.list_cli_detections().ok().unwrap_or_default();
        let credentials = ma.store.list_credentials().ok().unwrap_or_default();
        let quota_windows = ma.store.list_quota_windows().ok().unwrap_or_default();
        let readiness =
            bot_model_readiness(selection.as_ref(), &discovery, &credentials, &quota_windows);
        Some(model_readiness_to_json(&readiness))
    }

    pub fn model_readiness_json(&self, bot_id: &str) -> String {
        self.model_readiness_value(bot_id)
            .and_then(|v| serde_json::to_string(&v).ok())
            .unwrap_or_default()
    }

    /// Publishes `model_readiness_updated` events for any Bot whose readiness changed.
    pub fn publish_model_readiness(&self, bot_ids: Option<&[String]>) {
        if self.model_access.is_none() {
            return;
        }
        let ids: Vec<String> = match bot_ids {
            Some(list) => list.to_vec(),
            None => self
                .bot_store
                .list_bots()
                .map(|bots| bots.into_iter().map(|b| b.id).collect())
                .unwrap_or_default(),
        };
        for bot_id in ids {
            if self.bot_store.get_bot(&bot_id).ok().flatten().is_none() {
                self.published_readiness.lock_unpoisoned().remove(&bot_id);
                continue;
            }
            let Some(readiness) = self.model_readiness_value(&bot_id) else {
                continue;
            };
            let fingerprint = serde_json::to_string(&readiness).unwrap_or_default();
            let changed = {
                let mut cache = self.published_readiness.lock_unpoisoned();
                if cache.get(&bot_id).map(String::as_str) == Some(fingerprint.as_str()) {
                    false
                } else {
                    cache.insert(bot_id.clone(), fingerprint);
                    true
                }
            };
            if changed {
                let rev = self.next_revision();
                self.emit_event(
                    "model_readiness_updated",
                    rev,
                    Some(&bot_id),
                    &serde_json::json!({
                        "kind": "model_readiness_updated",
                        "revision": rev,
                        "botId": bot_id,
                        "modelReadiness": readiness,
                    }),
                );
            }
        }
    }

    pub fn active_turn_json(&self, bot_id: &str) -> String {
        let guard = self.active_turns.lock_unpoisoned();
        guard
            .get(bot_id)
            .filter(|st| !st.finished)
            .and_then(|st| serde_json::to_string(&st.snapshot_json()).ok())
            .unwrap_or_default()
    }

    pub fn active_turn_value(&self, bot_id: &str) -> Value {
        let guard = self.active_turns.lock_unpoisoned();
        guard
            .get(bot_id)
            .filter(|st| !st.finished)
            .map(ActiveTurnState::snapshot_json)
            .unwrap_or(Value::Null)
    }

    pub fn is_bot_busy(&self, bot_id: &str) -> bool {
        let guard = self.active_turns.lock_unpoisoned();
        guard.get(bot_id).is_some_and(|st| !st.finished)
    }

    pub async fn wait_for_turn_idle(&self, bot_id: &str) {
        let notify = {
            let guard = self.active_turns.lock_unpoisoned();
            guard
                .get(bot_id)
                .filter(|st| !st.finished)
                .map(|st| Arc::clone(&st.done_notify))
        };
        if let Some(done) = notify {
            let _ = tokio::time::timeout(Duration::from_secs(5), done.notified()).await;
        }
    }

    pub async fn cancel_active_turn_for_migration(&self, bot_id: &str) {
        let notify = {
            let guard = self.active_turns.lock_unpoisoned();
            if let Some(st) = guard.get(bot_id).filter(|st| !st.finished) {
                st.cancel_tx.send_replace(true);
                Some(Arc::clone(&st.done_notify))
            } else {
                None
            }
        };
        if let Some(done) = notify {
            let _ = tokio::time::timeout(Duration::from_secs(3), done.notified()).await;
        }
    }

    pub fn emit_bots_updated(&self) {
        if let Ok(bots) = self.bot_store.list_bots() {
            let rev = self.next_revision();
            let bots_json: Vec<Value> = bots.iter().map(bot_summary_to_json).collect();
            self.emit_event(
                "bots_updated",
                rev,
                None,
                &serde_json::json!({
                    "kind": "bots_updated",
                    "revision": rev,
                    "bots": bots_json,
                }),
            );
        }
    }

    pub fn emit_documents_updated(&self, bot: &BotSummary, documents: &[BotDocument]) {
        let rev = self.next_revision();
        let docs_json: Vec<Value> = documents.iter().map(bot_document_to_json).collect();
        self.emit_event(
            "documents_updated",
            rev,
            Some(&bot.id),
            &serde_json::json!({
                "kind": "documents_updated",
                "revision": rev,
                "botId": bot.id,
                "documents": docs_json,
                "bot": bot_summary_to_json(bot),
            }),
        );
    }

    pub fn emit_bot_deleted(&self, bot_id: &str) {
        {
            let mut active = self.active_turns.lock_unpoisoned();
            if let Some(st) = active.remove(bot_id) {
                st.cancel_tx.send_replace(true);
                st.done_notify.notify_waiters();
            }
        }
        let rev = self.next_revision();
        self.emit_event(
            "bot_deleted",
            rev,
            Some(bot_id),
            &serde_json::json!({
                "kind": "bot_deleted",
                "revision": rev,
                "botId": bot_id,
            }),
        );
        self.emit_bots_updated();
    }

    pub fn build_snapshot_event(
        &self,
        bot_id: Option<&str>,
        documents_builder: impl Fn(&BotSummary) -> Result<Vec<BotDocument>, Trailer>,
    ) -> Result<StreamEventEnvelope, Trailer> {
        let bots = self.bot_store.list_bots().map_err(internal_err)?;
        let rev = self.current_revision();
        let bots_json: Vec<Value> = bots.iter().map(bot_summary_to_json).collect();

        let conversation = if let Some(target_id) = bot_id {
            let Some(bot) = self.bot_store.get_bot(target_id).map_err(internal_err)? else {
                return Err(bot_not_found());
            };
            let items = self.bot_store.list_items(target_id).map_err(internal_err)?;
            let documents = documents_builder(&bot)?;
            let cards = self
                .turn_store
                .list_decision_cards(target_id)
                .map_err(internal_err)?;
            let (tasks, delegated_answers) = self
                .tasks()
                .map(|coord| list_bot_tasks_for_snapshot(coord.task_store(), target_id))
                .unwrap_or_default();
            let proofs = self
                .proofs()
                .and_then(|coord| coord.proof_store().list_proofs(target_id, None).ok())
                .unwrap_or_default();
            let active_turn = self.active_turn_value(target_id);
            let readiness = self.model_readiness_value(target_id);

            let mut conv = serde_json::json!({
                "bot": bot_summary_to_json(&bot),
                "items": items.iter().map(bot_item_to_json).collect::<Vec<_>>(),
                "documents": documents.iter().map(bot_document_to_json).collect::<Vec<_>>(),
                "tasks": tasks,
                "decisionCards": cards,
                "delegatedAnswers": delegated_answers,
                "proofs": proofs,
                "activeTurn": active_turn,
            });
            if let Some(r) = readiness
                && let Some(obj) = conv.as_object_mut()
            {
                obj.insert("modelReadiness".to_owned(), r);
            }
            Some(conv)
        } else {
            None
        };

        let mut payload = serde_json::json!({
            "kind": "snapshot",
            "protocolVersion": BOT_CONVERSATION_PROTOCOL_VERSION,
            "revision": rev,
            "environmentId": self.environment_id,
            "bots": bots_json,
        });
        if let Some(conv) = conversation
            && let Some(obj) = payload.as_object_mut()
        {
            obj.insert("conversation".to_owned(), conv);
        }
        let event_json = serde_json::to_string(&payload).map_err(internal_err)?;
        Ok(StreamEventEnvelope {
            kind: "snapshot".to_owned(),
            revision: rev,
            bot_id: bot_id.map(ToOwned::to_owned),
            event_json,
        })
    }

    fn emit_event(&self, kind: &str, revision: i64, bot_id: Option<&str>, payload: &Value) {
        if let Ok(event_json) = serde_json::to_string(payload) {
            let _ = self.events_tx.send(StreamEventEnvelope {
                kind: kind.to_owned(),
                revision,
                bot_id: bot_id.map(ToOwned::to_owned),
                event_json,
            });
        }
    }

    // ---- Model Readiness & Target Resolution ----

    async fn require_ready_model(&self, bot: &BotSummary) -> Result<(), Trailer> {
        let Some(ref ma) = self.model_access else {
            return Ok(());
        };
        let readiness = self.model_readiness_value(&bot.id);
        if readiness
            .as_ref()
            .and_then(|r| r.get("state"))
            .and_then(Value::as_str)
            == Some("ready")
        {
            return Ok(());
        }
        // Re-probe host runtimes once before refusing send (ADR-0057).
        let _ = ma.refresh_host_runtimes(false).await;
        let readiness = self.model_readiness_value(&bot.id);
        if readiness
            .as_ref()
            .and_then(|r| r.get("state"))
            .and_then(Value::as_str)
            == Some("ready")
        {
            self.publish_model_readiness(Some(std::slice::from_ref(&bot.id)));
            return Ok(());
        }

        // Force-publish readiness so open clients show the fix card immediately.
        self.published_readiness.lock_unpoisoned().remove(&bot.id);
        self.publish_model_readiness(Some(std::slice::from_ref(&bot.id)));

        let mut details = HashMap::new();
        if let Some(ref r) = readiness
            && let Ok(raw) = serde_json::to_string(r)
        {
            details.insert("model_readiness".to_owned(), raw);
        }
        details.insert("http_status".to_owned(), "412".to_owned());
        Err(Trailer::error(
            StatusCode::FailedPrecondition,
            codes::MODEL_NOT_READY,
            format!("{} cannot answer until its model is ready.", bot.name),
        )
        .with_details(details))
    }

    fn resolve_brain_target(&self, bot_id: &str) -> Result<ResolvedBrainTarget, BrainTargetError> {
        let Some(ref ma) = self.model_access else {
            return Err(BrainTargetError::ModelAccessUnavailable);
        };
        let selection = ma
            .store
            .get_bot_model(bot_id)?
            .ok_or(BrainTargetError::NoModel)?;
        let brain = selection.brain.ok_or(BrainTargetError::NoBrainSlot)?;

        match brain.mode.as_str() {
            "subscription_cli" => {
                let cli_kind = if brain.cli_kind.is_empty() {
                    "claude-code".to_owned()
                } else {
                    brain.cli_kind.clone()
                };
                let adapter = if brain.provider.is_empty() {
                    brain_adapter_for_cli_kind(&cli_kind).to_owned()
                } else {
                    brain.provider.clone()
                };
                let discovery = ma.store.list_cli_detections()?;
                let agent = discovery
                    .iter()
                    .find(|a| a.id == cli_kind)
                    .ok_or_else(|| BrainTargetError::PlanNotDetected(cli_kind.clone()))?;
                if agent.executable_path.is_empty() {
                    return Err(BrainTargetError::ExecutableMissing(cli_kind));
                }
                Ok(ResolvedBrainTarget::SubscriptionCli {
                    adapter,
                    cli_kind,
                    executable_path: agent.executable_path.clone(),
                    model_id: coding_plan_model_id(&brain.model_id).to_owned(),
                    effort: (!brain.effort.is_empty()).then(|| brain.effort.clone()),
                })
            }
            "byok_api" | "custom_https" => {
                let cred = if !brain.credential_id.is_empty() {
                    ma.store.get_credential(&brain.credential_id)?
                } else {
                    ma.store
                        .list_credentials()?
                        .into_iter()
                        .find(|c| c.mode == brain.mode && c.provider == brain.provider)
                }
                .ok_or(BrainTargetError::CredentialNotFound)?;
                let api_key = match ma.store.read_decrypted_secret(&cred.id)? {
                    Some(secret) => secret,
                    None if cred.mode == "custom_https" && cred.key_last4.is_empty() => {
                        SecretString::new(String::new())
                    }
                    None => return Err(BrainTargetError::KeyUnreadable),
                };
                let base_url = if let Some(override_url) = ma.provider_override(&cred.provider) {
                    override_url.to_owned()
                } else if !cred.base_url.is_empty() {
                    cred.base_url.clone()
                } else {
                    get_provider_endpoint(
                        &cred.provider,
                        (!cred.region.is_empty()).then_some(cred.region.as_str()),
                    )
                    .map(|ep| ep.base_url)
                    .unwrap_or("https://api.openai.com/v1")
                    .to_owned()
                };
                let protocol = if !cred.protocol.is_empty() {
                    cred.protocol.clone()
                } else if cred.provider == "anthropic" {
                    "anthropic-messages".to_owned()
                } else {
                    "openai-completions".to_owned()
                };
                Ok(ResolvedBrainTarget::HttpApi {
                    credential_id: cred.id,
                    provider: cred.provider,
                    protocol,
                    base_url,
                    api_key,
                    model_id: brain.model_id,
                })
            }
            other => Err(BrainTargetError::UnsupportedMode(other.to_owned())),
        }
    }

    // ---- Public RPC Implementations ----

    pub async fn send_message(
        &self,
        req: SendBotMessageRequest,
    ) -> Result<SendBotMessageResponse, Trailer> {
        let bot_id = req.bot_id.trim();
        let text = req.text.trim();
        let op_id = req.operation_id.trim();
        if !is_valid_bot_id(bot_id)
            || text.is_empty()
            || text.chars().count() > 32_000
            || op_id.is_empty()
            || op_id.len() > 128
        {
            return Err(invalid_request("Invalid SendBotMessageRequest."));
        }
        let untrusted_source = req.untrusted_source.trim();
        if untrusted_source.len() > 160 {
            return Err(invalid_request("untrustedSource exceeds 160 characters."));
        }

        let Some(bot) = self.bot_store.get_bot(bot_id).map_err(internal_err)? else {
            return Err(bot_not_found());
        };
        if bot.status == "paused" || bot.status == "quota_exhausted" {
            return Err(Trailer::error(
                StatusCode::FailedPrecondition,
                codes::BOT_PAUSED,
                format!("Bot \"{}\" is paused.", bot.name),
            ));
        }

        // Idempotent replay before model-readiness check.
        if let Some(existing_turn) = self
            .turn_store
            .get_turn_by_operation_id(op_id)
            .map_err(internal_err)?
            && existing_turn.bot_id == bot_id
            && let Some(item) = self
                .turn_store
                .find_user_item_for_turn(bot_id, &existing_turn.id)
                .map_err(internal_err)?
        {
            let steered = serde_json::from_str::<Value>(&item.payload_json)
                .ok()
                .and_then(|v| v.get("steered").and_then(Value::as_bool))
                .unwrap_or(false);
            return Ok(SendBotMessageResponse {
                bot: Some(bot),
                turn_id: existing_turn.id,
                user_item: Some(item),
                steered,
            });
        }

        self.require_ready_model(&bot).await?;

        let now_ms = SystemClock.now().0;
        let turn_id = format!("turn_{}", short_hex_12());
        let (raw_prompt_text, tainted, taint_source) = if !untrusted_source.is_empty() {
            let wrapped = wrap_untrusted_content(text, Some(untrusted_source));
            (wrapped.wrapped, true, Some(wrapped.source))
        } else if let Some(preprocessed) = self
            .skills
            .get()
            .and_then(|s| s.preprocess_user_message(bot_id, text))
        {
            (
                preprocessed.content,
                preprocessed.tainted,
                preprocessed.taint_source,
            )
        } else {
            (text.to_owned(), false, None)
        };
        let (display_text, _) = scrub_webhook_tokens(text);
        let (prompt_text, _) = scrub_webhook_tokens(&raw_prompt_text);

        let steered_turn_id = {
            let active = self.active_turns.lock_unpoisoned();
            active
                .get(bot_id)
                .filter(|st| !st.finished)
                .map(|st| st.turn_id.clone())
        };

        let turn_store = self.turn_store.clone();
        let input = InsertUserTurnInput {
            bot_id: bot_id.to_owned(),
            turn_id: turn_id.clone(),
            operation_id: op_id.to_owned(),
            display_text,
            prompt_text,
            steered_turn_id: steered_turn_id.clone(),
            tainted,
            taint_source,
            reply_to_card_id: None,
            reply_to_title: None,
            now_ms,
        };
        let Some(outcome) =
            tokio::task::spawn_blocking(move || turn_store.insert_user_turn_and_message(input))
                .await
                .map_err(internal_err)?
                .map_err(internal_err)?
        else {
            return Err(bot_not_found());
        };

        if outcome.replayed {
            return Ok(SendBotMessageResponse {
                bot: Some(outcome.bot),
                turn_id: outcome.turn.id,
                user_item: Some(outcome.user_item),
                steered: outcome.steered,
            });
        }

        // Emit user_message & bots_updated immediately.
        let rev = self.next_revision();
        self.emit_event(
            "conversation_item",
            rev,
            Some(bot_id),
            &serde_json::json!({
                "kind": "conversation_item",
                "revision": rev,
                "botId": bot_id,
                "item": bot_item_to_json(&outcome.user_item),
            }),
        );
        self.emit_bots_updated();

        if outcome.steered {
            // Record steer activity on the active turn.
            let steer_entry = serde_json::json!({
                "kind": "turn_steered",
                "id": format!("steer_{}", short_hex_12()),
                "summary": format!("Steered active turn with: {}", truncate_preview(text, 80)),
                "createdAt": now_ms,
            });
            self.push_live_activity(bot_id, steer_entry);
        }

        // Spawn the durable turn execution loop (holding an active lease until completion or park).
        let engine = self.clone();
        let turn_for_bg = outcome.turn.clone();
        let user_item_id = outcome.user_item.id.clone();
        self.turn_tracker.spawn(async move {
            engine
                .execute_turn_async(turn_for_bg, Some(user_item_id), None)
                .await;
        });

        Ok(SendBotMessageResponse {
            bot: Some(outcome.bot),
            turn_id: outcome.turn.id,
            user_item: Some(outcome.user_item),
            steered: outcome.steered,
        })
    }

    pub async fn stop_turn(&self, req: StopBotTurnRequest) -> Result<StopBotTurnResponse, Trailer> {
        let bot_id = req.bot_id.trim();
        let turn_id = req.turn_id.trim();
        if !is_valid_bot_id(bot_id) || turn_id.is_empty() || turn_id.len() > 128 {
            return Err(invalid_request("Invalid StopBotTurnRequest."));
        }

        let active_wait = {
            let active = self.active_turns.lock_unpoisoned();
            active.get(bot_id).and_then(|st| {
                if st.turn_id == turn_id && !st.finished {
                    st.cancel_tx.send_replace(true);
                    Some(Arc::clone(&st.done_notify))
                } else {
                    None
                }
            })
        };

        if let Some(notify) = active_wait {
            let waited = tokio::time::timeout(Duration::from_secs(10), notify.notified()).await;
            if waited.is_err() {
                return Ok(StopBotTurnResponse {
                    status: "failed".to_owned(),
                    reason: "still_working".to_owned(),
                });
            }
            let settled = self.turn_store.get_turn(turn_id).map_err(internal_err)?;
            return if settled.as_ref().is_some_and(|t| t.status == "aborted") {
                Ok(StopBotTurnResponse {
                    status: "stopped".to_owned(),
                    reason: String::new(),
                })
            } else {
                Ok(StopBotTurnResponse {
                    status: "failed".to_owned(),
                    reason: "finished".to_owned(),
                })
            };
        }

        // Check if the turn is durably parked waiting for a DecisionCard.
        if let Some(turn) = self.turn_store.get_turn(turn_id).map_err(internal_err)?
            && turn.bot_id == bot_id
            && turn.status == "parked_decision"
        {
            let now_ms = SystemClock.now().0;
            let duration = (now_ms - turn.started_at).max(0);
            let ts = self.turn_store.clone();
            let bid = bot_id.to_owned();
            let tid = turn_id.to_owned();
            let settled = tokio::task::spawn_blocking(move || {
                ts.settle_turn_aborted(&bid, &tid, "", &[], duration, now_ms)
            })
            .await
            .map_err(internal_err)?
            .map_err(internal_err)?;
            if let Some((items, cards, bot)) = settled {
                for item in items {
                    let rev = self.next_revision();
                    self.emit_event(
                        "conversation_item",
                        rev,
                        Some(bot_id),
                        &serde_json::json!({
                            "kind": "conversation_item",
                            "revision": rev,
                            "botId": bot_id,
                            "item": bot_item_to_json(&item),
                        }),
                    );
                }
                for card in cards {
                    let rev = self.next_revision();
                    self.emit_event(
                        "decision_card_updated",
                        rev,
                        Some(bot_id),
                        &serde_json::json!({
                            "kind": "decision_card_updated",
                            "revision": rev,
                            "botId": bot_id,
                            "card": card,
                            "bot": bot_summary_to_json(&bot),
                        }),
                    );
                }
                let rev = self.next_revision();
                self.emit_event(
                    "turn_finished",
                    rev,
                    Some(bot_id),
                    &serde_json::json!({
                        "kind": "turn_finished",
                        "revision": rev,
                        "botId": bot_id,
                        "turnId": turn_id,
                        "status": "stopped",
                        "bot": bot_summary_to_json(&bot),
                    }),
                );
                self.emit_bots_updated();
            }
            return Ok(StopBotTurnResponse {
                status: "stopped".to_owned(),
                reason: String::new(),
            });
        }

        Ok(StopBotTurnResponse {
            status: "noop".to_owned(),
            reason: String::new(),
        })
    }

    pub fn mark_read(&self, req: MarkBotReadRequest) -> Result<MarkBotReadResponse, Trailer> {
        let bot_id = req.bot_id.trim();
        if !is_valid_bot_id(bot_id) {
            return Err(invalid_request("Invalid botId."));
        }
        let Some(bot) = self
            .turn_store
            .mark_bot_read(bot_id, req.read_seq, SystemClock.now().0)
            .map_err(internal_err)?
        else {
            return Err(bot_not_found());
        };
        self.emit_bots_updated();
        Ok(MarkBotReadResponse { bot: Some(bot) })
    }

    pub async fn answer_decision(
        &self,
        req: AnswerDecisionCardRequest,
    ) -> Result<AnswerDecisionCardResponse, Trailer> {
        let bot_id = req.bot_id.trim();
        let card_id = req.card_id.trim();
        if !is_valid_bot_id(bot_id)
            || card_id.is_empty()
            || card_id.len() > 128
            || req.expected_version == 0
        {
            return Err(invalid_request("Invalid AnswerDecisionCardRequest."));
        }
        let answer: Value = serde_json::from_str(&req.answer_json)
            .map_err(|_| invalid_request("answer_json must be valid JSON."))?;

        // Preflight: if this is an Error turn Retry, verify the Bot's model is Ready first.
        let is_turn_retry = answer.get("decision").and_then(Value::as_str) == Some("retry");
        if is_turn_retry
            && let Some(card) = self
                .turn_store
                .get_decision_card(card_id)
                .map_err(internal_err)?
            && card.bot_id == bot_id
            && card.kind == "error"
            && card.status == "pending"
            && card
                .payload
                .get("retryItemId")
                .and_then(Value::as_str)
                .is_some()
            && let Some(bot) = self.bot_store.get_bot(bot_id).map_err(internal_err)?
        {
            self.require_ready_model(&bot).await?;
        }

        // Preflight: if this is an automation SettingsCard Confirm, apply the routine proposal
        // before settling the card so version conflicts mark the card stale atomically.
        if answer.get("decision").and_then(Value::as_str) == Some("confirm")
            && let Some(routines) = self.routines.get()
            && let Some(card) = self
                .turn_store
                .get_decision_card(card_id)
                .map_err(internal_err)?
            && card.bot_id == bot_id
            && card.kind == "setting"
            && card.status == "pending"
            && card.version == req.expected_version
            && card.payload.get("settingKind").and_then(Value::as_str) == Some("automation")
            && let Err(err) = routines.apply_proposal_by_card_id(card_id).await
        {
            let stale_reason = err.to_string();
            let ts_stale = self.turn_store.clone();
            let bid = bot_id.to_owned();
            let cid = card_id.to_owned();
            let reason_owned = stale_reason.clone();
            let expected_v = req.expected_version;
            let stale_now = SystemClock.now().0;
            let updated = tokio::task::spawn_blocking(move || {
                ts_stale.mark_decision_card_stale(&bid, &cid, expected_v, &reason_owned, stale_now)
            })
            .await
            .map_err(internal_err)?
            .map_err(internal_err)?;
            let mut card_json = String::new();
            if let Some((stale_card, stale_bot)) = updated {
                let rev = self.next_revision();
                self.emit_event(
                    "decision_card_updated",
                    rev,
                    Some(bot_id),
                    &serde_json::json!({
                        "kind": "decision_card_updated",
                        "revision": rev,
                        "botId": bot_id,
                        "card": stale_card,
                        "bot": bot_summary_to_json(&stale_bot),
                    }),
                );
                self.emit_bots_updated();
                card_json = serde_json::to_string(&stale_card).unwrap_or_default();
            }
            return Ok(AnswerDecisionCardResponse {
                ok: false,
                reason: "stale".to_owned(),
                detail: stale_reason,
                card_json,
                bot: None,
                task_json: String::new(),
            });
        }

        let answered_by = if req.device_label.trim().is_empty() {
            "This computer".to_owned()
        } else {
            req.device_label.trim().to_owned()
        };
        let now_ms = SystemClock.now().0;
        let ts = self.turn_store.clone();
        let env_id = self.environment_id.clone();
        let bid = bot_id.to_owned();
        let cid = card_id.to_owned();
        let ans_clone = answer.clone();
        let outcome = tokio::task::spawn_blocking(move || {
            ts.answer_decision_card(
                &env_id,
                &bid,
                &cid,
                req.expected_version,
                &ans_clone,
                &answered_by,
                now_ms,
            )
        })
        .await
        .map_err(internal_err)?
        .map_err(internal_err)?;

        match outcome {
            AnswerCardOutcome::Rejected {
                reason,
                detail,
                card,
                bot,
            } => {
                if reason == "expired"
                    && let (Some(c), Some(b)) = (card.as_ref(), bot.as_ref())
                {
                    let rev = self.next_revision();
                    self.emit_event(
                        "decision_card_updated",
                        rev,
                        Some(bot_id),
                        &serde_json::json!({
                            "kind": "decision_card_updated",
                            "revision": rev,
                            "botId": bot_id,
                            "card": c,
                            "bot": bot_summary_to_json(b),
                        }),
                    );
                    self.emit_bots_updated();
                }
                let card_json = card
                    .as_ref()
                    .and_then(|c| serde_json::to_string(c).ok())
                    .unwrap_or_default();
                Ok(AnswerDecisionCardResponse {
                    ok: false,
                    reason: reason.to_owned(),
                    detail: detail.unwrap_or_default(),
                    card_json,
                    bot: None,
                    task_json: String::new(),
                })
            }
            AnswerCardOutcome::Answered {
                card,
                bot,
                resumed_turn,
                updated_task,
                change_feedback_item,
            } => {
                if let Some(ref feedback_item) = change_feedback_item {
                    let rev = self.next_revision();
                    self.emit_event(
                        "conversation_item",
                        rev,
                        Some(bot_id),
                        &serde_json::json!({
                            "kind": "conversation_item",
                            "revision": rev,
                            "botId": bot_id,
                            "item": bot_item_to_json(feedback_item),
                        }),
                    );
                }
                let rev = self.next_revision();
                self.emit_event(
                    "decision_card_updated",
                    rev,
                    Some(bot_id),
                    &serde_json::json!({
                        "kind": "decision_card_updated",
                        "revision": rev,
                        "botId": bot_id,
                        "card": card,
                        "bot": bot_summary_to_json(&bot),
                    }),
                );

                // Route task-linked card answers (terminal PTY delivery, cancel_task, retry_direction).
                if let Some(coord) = self.tasks() {
                    coord
                        .on_decision_answered(&card, &answer, updated_task.as_deref(), &bot)
                        .await;
                }
                if card.kind == "setting"
                    && card.payload.get("settingKind").and_then(Value::as_str) == Some("automation")
                    && answer.get("decision").and_then(Value::as_str) == Some("later")
                    && let Some(routines) = self.routines.get()
                {
                    routines.reject_proposal_by_card_id(&card.id);
                }
                self.emit_bots_updated();

                // Resume parked guardrail turn OR retry failed turn!
                if let Some(resumed) = resumed_turn {
                    let engine = self.clone();
                    self.turn_tracker.spawn(async move {
                        engine.resume_parked_turn_async(*resumed).await;
                    });
                } else if card.kind == "error"
                    && answer.get("decision").and_then(Value::as_str) == Some("retry")
                    && let Some(retry_item_id) =
                        card.payload.get("retryItemId").and_then(Value::as_str)
                {
                    self.start_retry_turn_from_card(&bot, &card, retry_item_id)
                        .await;
                }

                let card_json = serde_json::to_string(&card).map_err(internal_err)?;
                let task_json = updated_task
                    .as_ref()
                    .and_then(|t| serde_json::to_string(t).ok())
                    .unwrap_or_default();
                Ok(AnswerDecisionCardResponse {
                    ok: true,
                    reason: String::new(),
                    detail: String::new(),
                    card_json,
                    bot: Some(bot),
                    task_json,
                })
            }
        }
    }

    pub async fn reply_decision(
        &self,
        req: ReplyDecisionCardRequest,
    ) -> Result<ReplyDecisionCardResponse, Trailer> {
        let bot_id = req.bot_id.trim();
        let card_id = req.card_id.trim();
        let text = req.text.trim();
        let op_id = req.operation_id.trim();
        if !is_valid_bot_id(bot_id) || card_id.is_empty() || text.is_empty() || op_id.is_empty() {
            return Err(invalid_request("Invalid ReplyDecisionCardRequest."));
        }
        let Some(card) = self
            .turn_store
            .get_decision_card(card_id)
            .map_err(internal_err)?
        else {
            return Err(Trailer::error(
                StatusCode::NotFound,
                codes::DECISION_NOT_FOUND,
                "Decision card not found.",
            ));
        };
        if card.bot_id != bot_id {
            return Err(Trailer::error(
                StatusCode::NotFound,
                codes::DECISION_NOT_FOUND,
                "Decision card not found.",
            ));
        }

        let now_ms = SystemClock.now().0;

        // A reply quoted from an open `question` card settles it with `{ kind: "text", text }`
        // and routes the answer to the live Run via `answer_to_run` (decision 0141).
        if card.kind == "question" && card.status == "pending" {
            let has_terminal = self
                .tasks()
                .is_some_and(|coord| coord.has_terminal_for_card(&card));
            let user_item_and_bot = if let Some(coord) = self.tasks() {
                let task_store = coord.task_store().clone();
                let bid = bot_id.to_owned();
                let card_clone = card.clone();
                let text_owned = text.to_owned();
                tokio::task::spawn_blocking(move || {
                    task_store.append_decision_reply_item(&bid, &card_clone, &text_owned, now_ms)
                })
                .await
                .map_err(internal_err)?
                .map_err(internal_err)?
            } else {
                None
            };
            if let Some((user_item, bot)) = user_item_and_bot {
                let rev = self.next_revision();
                self.emit_event(
                    "conversation_item",
                    rev,
                    Some(bot_id),
                    &serde_json::json!({
                        "kind": "conversation_item",
                        "revision": rev,
                        "botId": bot_id,
                        "item": bot_item_to_json(&user_item),
                    }),
                );
                self.emit_bots_updated();

                let answer_resp = Box::pin(self.answer_decision(AnswerDecisionCardRequest {
                    bot_id: bot_id.to_owned(),
                    card_id: card.id.clone(),
                    expected_version: card.version,
                    answer_json: serde_json::json!({ "kind": "text", "text": text }).to_string(),
                    device_label: req.device_label.clone(),
                }))
                .await?;
                if answer_resp.ok {
                    return Ok(ReplyDecisionCardResponse {
                        bot: answer_resp.bot,
                        user_item: Some(user_item),
                        routed_to_terminal: has_terminal,
                    });
                }
                let routed = if let Some(coord) = self.tasks() {
                    coord.route_decision_reply(&card, text).await
                } else {
                    false
                };
                return Ok(ReplyDecisionCardResponse {
                    bot: Some(bot),
                    user_item: Some(user_item),
                    routed_to_terminal: routed,
                });
            }
        }

        // Attempt to route quoted replies to the card's live coding terminal PTY first.
        if let Some(coord) = self.tasks()
            && coord.route_decision_reply(&card, text).await
        {
            let task_store = coord.task_store().clone();
            let bid = bot_id.to_owned();
            let card_clone = card.clone();
            let text_owned = text.to_owned();
            let Some((user_item, bot)) = tokio::task::spawn_blocking(move || {
                task_store.append_decision_reply_item(&bid, &card_clone, &text_owned, now_ms)
            })
            .await
            .map_err(internal_err)?
            .map_err(internal_err)?
            else {
                return Err(bot_not_found());
            };
            let rev = self.next_revision();
            self.emit_event(
                "conversation_item",
                rev,
                Some(bot_id),
                &serde_json::json!({
                    "kind": "conversation_item",
                    "revision": rev,
                    "botId": bot_id,
                    "item": bot_item_to_json(&user_item),
                }),
            );
            self.emit_bots_updated();
            return Ok(ReplyDecisionCardResponse {
                bot: Some(bot),
                user_item: Some(user_item),
                routed_to_terminal: true,
            });
        }

        let title = card
            .payload
            .get("title")
            .and_then(Value::as_str)
            .unwrap_or("Decision")
            .to_owned();
        let turn_id = format!("turn_{}", short_hex_12());
        let prompt = format!("[Reply to {title}]: {text}");
        let ts = self.turn_store.clone();
        let input = InsertUserTurnInput {
            bot_id: bot_id.to_owned(),
            turn_id,
            operation_id: op_id.to_owned(),
            display_text: text.to_owned(),
            prompt_text: prompt,
            steered_turn_id: None,
            tainted: false,
            taint_source: None,
            reply_to_card_id: Some(card.id.clone()),
            reply_to_title: Some(title),
            now_ms,
        };
        let Some(outcome) =
            tokio::task::spawn_blocking(move || ts.insert_user_turn_and_message(input))
                .await
                .map_err(internal_err)?
                .map_err(internal_err)?
        else {
            return Err(bot_not_found());
        };

        if !outcome.replayed {
            let rev = self.next_revision();
            self.emit_event(
                "conversation_item",
                rev,
                Some(bot_id),
                &serde_json::json!({
                    "kind": "conversation_item",
                    "revision": rev,
                    "botId": bot_id,
                    "item": bot_item_to_json(&outcome.user_item),
                }),
            );
            self.emit_bots_updated();

            let engine = self.clone();
            let turn = outcome.turn.clone();
            let user_item_id = outcome.user_item.id.clone();
            self.turn_tracker.spawn(async move {
                engine
                    .execute_turn_async(turn, Some(user_item_id), None)
                    .await;
            });
        }

        Ok(ReplyDecisionCardResponse {
            bot: Some(outcome.bot),
            user_item: Some(outcome.user_item),
            routed_to_terminal: false,
        })
    }

    /// Runs an atomic context compaction checkpoint for `bot_id`, preserving all
    /// `bot_conversation_items`, verbatim-verifying constraints, and latching `tainted`.
    pub async fn compact_context(
        &self,
        req: CompactBotContextRequest,
    ) -> Result<CompactBotContextResponse, Trailer> {
        let bot_id = req.bot_id.trim();
        if !is_valid_bot_id(bot_id) {
            return Err(invalid_request("Invalid botId."));
        }
        if self
            .bot_store
            .get_bot(bot_id)
            .map_err(internal_err)?
            .is_none()
        {
            return Err(bot_not_found());
        }
        let _lease = self.activity.acquire_lease();
        let instructions = (!req.instructions.trim().is_empty()).then_some(req.instructions.trim());
        let mirror = self
            .run_compaction_checkpoint(bot_id, None, instructions)
            .await
            .map_err(|err| Trailer::from(err.into_domain_error()))?;
        Ok(CompactBotContextResponse {
            compaction_epoch: mirror.compaction_epoch,
            compacted_through_seq: mirror.compacted_through_seq,
            tainted: mirror.tainted,
            constraint_count: mirror.constraints.len() as u32,
            summary: mirror.summary,
        })
    }

    async fn run_compaction_checkpoint(
        &self,
        bot_id: &str,
        active_turn_id: Option<&str>,
        instructions: Option<&str>,
    ) -> Result<CompactionMirrorRecord, TurnContextError> {
        let now_ms = SystemClock.now().0;
        if let Some(tid) = active_turn_id {
            let _ = self.turn_store.set_turn_status(tid, "compacting", now_ms);
        }

        let prev_mirror = self.turn_store.get_compaction_mirror(bot_id)?;
        let after_seq = prev_mirror.as_ref().map_or(0, |m| m.compacted_through_seq);
        let items = self.bot_store.list_items(bot_id)?;
        let any_tainted = self.turn_store.any_bot_turn_tainted(bot_id)?;
        let prev_tainted = prev_mirror.as_ref().is_some_and(|m| m.tainted);

        let mut max_seq = after_seq;
        let mut lines = Vec::new();
        for item in &items {
            if item.seq <= after_seq {
                continue;
            }
            max_seq = max_seq.max(item.seq);
            match item.kind.as_str() {
                "user_message" => lines.push(format!("[User]: {}", item.text)),
                "assistant_message" => {
                    let text: String = item
                        .parts
                        .iter()
                        .filter(|p| p.kind == "text")
                        .map(|p| p.text.as_str())
                        .collect::<Vec<_>>()
                        .join("\n");
                    if !text.is_empty() {
                        lines.push(format!("[Assistant]: {text}"));
                    }
                }
                _ => {}
            }
        }
        let transcript_text = lines.join("\n");
        let candidates = extract_constraint_candidates(&transcript_text);
        let existing_constraints = prev_mirror
            .as_ref()
            .map(|m| m.constraints.as_slice())
            .unwrap_or(&[]);
        let verified = verify_constraint_candidates(
            &candidates,
            &transcript_text,
            now_ms,
            existing_constraints,
        );
        let summary = format_compaction_summary(
            prev_mirror.as_ref().map(|m| m.summary.as_str()),
            &transcript_text,
            &verified,
            instructions,
        );
        let next_epoch = prev_mirror.as_ref().map_or(1, |m| m.compaction_epoch + 1);

        // Deterministic SIGKILL crash-injection boundary #4: during compaction before commit!
        wait_at_barrier("during_compaction").await;

        let record = CompactionMirrorRecord {
            bot_id: bot_id.to_owned(),
            compaction_epoch: next_epoch,
            summary,
            constraints: verified,
            compacted_through_seq: max_seq,
            tainted: prev_tainted || any_tainted,
            updated_at: SystemClock.now().0,
        };
        let ts = self.turn_store.clone();
        let active_owned = active_turn_id.map(ToOwned::to_owned);
        Ok(tokio::task::spawn_blocking(move || {
            ts.commit_compaction_checkpoint(record, active_owned.as_deref())
        })
        .await??)
    }

    // ---- Internal Durable Turn Execution Engine ----

    async fn start_retry_turn_from_card(
        &self,
        bot: &BotSummary,
        card: &DecisionCardView,
        retry_item_id: &str,
    ) {
        if bot.status != "active" {
            return;
        }
        let Ok(Some(user_item)) = self.turn_store.find_item_by_id(&bot.id, retry_item_id) else {
            return;
        };
        let op_id = format!("{RETRY_OPERATION_PREFIX}{}", card.id);
        let turn_id = format!("turn_{}", short_hex_12());
        let now_ms = SystemClock.now().0;
        let ts = self.turn_store.clone();
        let bid = bot.id.clone();
        let tid = turn_id.clone();
        let prompt = user_item.text.clone();
        let inserted = tokio::task::spawn_blocking(move || {
            ts.insert_retry_turn(&bid, &tid, &op_id, &prompt, false, now_ms)
        })
        .await
        .ok()
        .and_then(Result::ok)
        .flatten();
        if let Some(turn) = inserted {
            let engine = self.clone();
            let item_id = user_item.id.clone();
            self.turn_tracker.spawn(async move {
                engine.execute_turn_async(turn, Some(item_id), None).await;
            });
        }
    }

    async fn resume_parked_turn_async(&self, resumed: ResumedParkedTurn) {
        let _lease = self.activity.acquire_lease();
        let bot_id = resumed.turn.bot_id.clone();
        let turn_id = resumed.turn.id.clone();

        if resumed.approved {
            let call = &resumed.tool_call;
            let call_id = call.pi_tool_call_id.clone();
            let args: Value =
                serde_json::from_str(&call.args_json).unwrap_or_else(|_| serde_json::json!({}));

            // Check idempotency again before executing (guarantee zero double-execution!).
            let current_row = self
                .turn_store
                .get_tool_call(&bot_id, &call_id)
                .ok()
                .flatten();
            let should_execute = current_row.as_ref().is_some_and(|r| r.status == "parked");

            if should_execute {
                let now_ms = SystemClock.now().0;
                let _ = self.turn_store.record_tool_in_flight(
                    &bot_id,
                    &call_id,
                    &turn_id,
                    &call.tool_name,
                    call.effect_class,
                    &call.args_json,
                    &call.args_hash,
                    resumed.turn.tainted,
                    now_ms,
                );
                wait_at_barrier("before_tool_exec").await;

                let executed = self
                    .execute_registered_tool(
                        &bot_id,
                        &turn_id,
                        &call_id,
                        &call.tool_name,
                        &args,
                        resumed.turn.tainted,
                    )
                    .await;

                wait_at_barrier("after_tool_exec_before_commit").await;

                let _ = self.turn_store.record_tool_committed(
                    &bot_id,
                    &call_id,
                    &turn_id,
                    &call.tool_name,
                    &executed.result,
                    executed.tainted_output,
                    SystemClock.now().0,
                );
                if executed.documents_updated
                    && let Ok(Some(bot)) = self.bot_store.get_bot(&bot_id)
                    && let Ok(docs) = self.load_documents(&bot)
                {
                    self.emit_documents_updated(&bot, &docs);
                }
                if let Some(receipt) = executed.memory_receipt {
                    self.push_live_activity(&bot_id, receipt);
                }
            }
        }

        let retry_item_id = self
            .turn_store
            .find_user_item_for_turn(&bot_id, &turn_id)
            .ok()
            .flatten()
            .map(|i| i.id);

        // Reload turn so `tainted` reflects durable DB state (NEVER cleared by approval!).
        let refreshed_turn = self
            .turn_store
            .get_turn(&turn_id)
            .ok()
            .flatten()
            .unwrap_or(resumed.turn);

        Box::pin(self.execute_turn_async(refreshed_turn, retry_item_id, None)).await;
    }

    async fn execute_turn_async(
        &self,
        initial_turn: TurnRecord,
        retry_item_id: Option<String>,
        preapproved_call_id: Option<String>,
    ) {
        let _lease = self.activity.acquire_lease();
        let bot_id = initial_turn.bot_id.clone();
        let turn_id = initial_turn.id.clone();
        let started_at = initial_turn.started_at;

        // Register active turn tracker & emit initial status part.
        let turn_token = self.active_turns_token.child_token();
        let (cancel_tx, cancel_rx) = {
            let mut active = self.active_turns.lock_unpoisoned();
            let state = ActiveTurnState::new(turn_id.clone(), started_at);
            let tx = state.cancel_tx.clone();
            if turn_token.is_cancelled() {
                tx.send_replace(true);
            }
            let rx = state.cancel_tx.subscribe();
            active.insert(bot_id.clone(), state);
            (tx, rx)
        };
        let rev = self.next_revision();
        self.emit_event(
            "part_started",
            rev,
            Some(&bot_id),
            &serde_json::json!({
                "kind": "part_started",
                "revision": rev,
                "botId": bot_id,
                "turnId": turn_id,
                "startedAt": started_at,
                "part": { "kind": "status", "id": "status", "status": "thinking" },
            }),
        );

        let mut step_index = 0usize;
        let mut final_reply = String::new();

        loop {
            step_index += 1;
            if step_index > MAX_TOOL_STEPS_PER_TURN {
                self.finish_failed(
                    &bot_id,
                    &turn_id,
                    started_at,
                    retry_item_id.as_deref(),
                    ProviderFailure {
                        failure_code: "model_error".to_owned(),
                        summary: "Bot exceeded maximum tool execution steps in a single turn."
                            .to_owned(),
                        agent_name: None,
                        agent_label: None,
                        output_tail: Vec::new(),
                        is_quota_exhausted: false,
                        resets_at: None,
                    },
                );
                return;
            }

            let target = match self.resolve_brain_target(&bot_id) {
                Ok(t) => t,
                Err(err) => {
                    self.finish_failed(
                        &bot_id,
                        &turn_id,
                        started_at,
                        retry_item_id.as_deref(),
                        ProviderFailure {
                            failure_code: "model_access".to_owned(),
                            summary: err.to_string(),
                            agent_name: None,
                            agent_label: None,
                            output_tail: Vec::new(),
                            is_quota_exhausted: false,
                            resets_at: None,
                        },
                    );
                    return;
                }
            };

            let (mut system_prompt, mut messages, mut epoch) =
                match self.build_turn_prompt(&bot_id, &turn_id) {
                    Ok(triple) => triple,
                    Err(err) => {
                        self.finish_failed(
                            &bot_id,
                            &turn_id,
                            started_at,
                            retry_item_id.as_deref(),
                            ProviderFailure {
                                failure_code: "model_error".to_owned(),
                                summary: err.to_string(),
                                agent_name: None,
                                agent_label: None,
                                output_tail: Vec::new(),
                                is_quota_exhausted: false,
                                resets_at: None,
                            },
                        );
                        return;
                    }
                };

            // Automatic context compaction if transcript exceeds budget; rebuild prompt and
            // compaction epoch immediately so stale CLI session cursors are invalidated.
            let est_tokens = estimate_tokens(&system_prompt)
                + messages
                    .iter()
                    .map(|m| estimate_tokens(&m.text))
                    .sum::<usize>();
            if est_tokens > compaction_trigger_tokens()
                && self
                    .run_compaction_checkpoint(&bot_id, Some(&turn_id), None)
                    .await
                    .is_ok()
                && let Ok(rebuilt) = self.build_turn_prompt(&bot_id, &turn_id)
            {
                (system_prompt, messages, epoch) = rebuilt;
            }

            let (tools, mcp_routing) = match self.build_mcp_toolset_for_bot(&bot_id) {
                Ok(toolset) => toolset,
                Err(err) => {
                    self.finish_failed(
                        &bot_id,
                        &turn_id,
                        started_at,
                        retry_item_id.as_deref(),
                        ProviderFailure {
                            failure_code: "model_error".to_owned(),
                            summary: err.to_string(),
                            agent_name: None,
                            agent_label: None,
                            output_tail: Vec::new(),
                            is_quota_exhausted: false,
                            resets_at: None,
                        },
                    );
                    return;
                }
            };
            let mcp_executor: Option<Arc<dyn McpToolExecutor>> =
                if matches!(target, ResolvedBrainTarget::SubscriptionCli { .. }) {
                    Some(Arc::new(TurnMcpToolExecutor {
                        engine: self.clone(),
                        bot_id: bot_id.clone(),
                        turn_id: turn_id.clone(),
                        routing: mcp_routing,
                    }))
                } else {
                    None
                };

            // Resolve durable 4-tuple SQLite session cursor for Coding plan CLIs.
            let (mut mode_delta, mut resume_session_id, mut send_messages) = match &target {
                ResolvedBrainTarget::SubscriptionCli {
                    adapter, model_id, ..
                } => match self.turn_store.resolve_cli_cursor(
                    &bot_id,
                    adapter,
                    model_id,
                    epoch,
                    &system_prompt,
                    &messages,
                ) {
                    Ok(CliCursorResolution::Resume {
                        cli_session_id,
                        delta_start_index,
                    }) => (
                        true,
                        Some(cli_session_id),
                        messages[delta_start_index..].to_vec(),
                    ),
                    _ => (false, None, messages.clone()),
                },
                ResolvedBrainTarget::HttpApi { .. } => (false, None, messages.clone()),
            };

            let mut step_outcome;
            let mut retried_after_resume_error = false;
            loop {
                let (ev_tx, mut ev_rx) = mpsc::unbounded_channel::<ProviderStreamEvent>();
                let engine_for_stream = self.clone();
                let bot_for_stream = bot_id.clone();
                let turn_for_stream = turn_id.clone();
                let stream_task = self.turn_tracker.spawn(async move {
                    while let Some(evt) = ev_rx.recv().await {
                        engine_for_stream.apply_provider_stream_event(
                            &bot_for_stream,
                            &turn_for_stream,
                            evt,
                        );
                    }
                });

                let invoke_req = ProviderInvokeRequest {
                    bot_id: bot_id.clone(),
                    target: target.clone(),
                    system_prompt: system_prompt.clone(),
                    messages: send_messages.clone(),
                    tools: tools.clone(),
                    cli_session_id: resume_session_id.clone(),
                    mode_delta,
                    mcp_executor: mcp_executor.clone(),
                };

                step_outcome = {
                    let mut invoke =
                        Box::pin(invoke_brain_provider(invoke_req, ev_tx, cancel_rx.clone()));
                    let mut forwarded = turn_token.is_cancelled();
                    if forwarded {
                        cancel_tx.send_replace(true);
                    }
                    loop {
                        tokio::select! {
                            outcome = &mut invoke => break outcome,
                            () = turn_token.cancelled(), if !forwarded => {
                                forwarded = true;
                                cancel_tx.send_replace(true);
                            }
                        }
                    }
                };
                let _ = stream_task.await;

                // If a resumed delta session failed because the provider's CLI session is missing
                // or invalid, purge the stale SQLite cursor and retry once in fresh seed mode.
                if mode_delta
                    && !retried_after_resume_error
                    && let ProviderStepOutcome::Failed(ref failure) = step_outcome
                    && !failure.is_quota_exhausted
                    && failure.failure_code != "auth_failed"
                    && is_session_resume_failure(failure)
                    && let ResolvedBrainTarget::SubscriptionCli { ref adapter, .. } = target
                {
                    let _ = self.turn_store.delete_cli_cursor(&bot_id, adapter);
                    mode_delta = false;
                    resume_session_id = None;
                    send_messages = messages.clone();
                    retried_after_resume_error = true;
                    continue;
                }
                break;
            }

            match step_outcome {
                ProviderStepOutcome::Aborted { partial_text } => {
                    if let ResolvedBrainTarget::SubscriptionCli { ref adapter, .. } = target {
                        let _ = self.turn_store.delete_cli_cursor(&bot_id, adapter);
                    }
                    let text = {
                        let active = self.active_turns.lock_unpoisoned();
                        active
                            .get(&bot_id)
                            .map(|st| {
                                if !partial_text.is_empty() {
                                    partial_text.clone()
                                } else {
                                    st.reply_text.clone()
                                }
                            })
                            .unwrap_or(partial_text)
                    };
                    self.finish_aborted(&bot_id, &turn_id, started_at, &text);
                    return;
                }
                ProviderStepOutcome::Failed(failure) => {
                    match &target {
                        ResolvedBrainTarget::SubscriptionCli { cli_kind, .. }
                            if failure.is_quota_exhausted =>
                        {
                            if let Some(ref ma) = self.model_access {
                                let sub_key = subscription_key_for_cli(cli_kind);
                                ma.report_quota_exhausted(
                                    &sub_key,
                                    &failure.summary,
                                    failure.resets_at,
                                    vec![bot_id.clone()],
                                );
                            }
                        }
                        ResolvedBrainTarget::HttpApi { credential_id, .. }
                            if matches!(
                                failure.failure_code.as_str(),
                                "invalid_key" | "out_of_credit"
                            ) =>
                        {
                            if let Some(ref ma) = self.model_access {
                                ma.report_credential_runtime_failure(
                                    credential_id,
                                    &failure.failure_code,
                                );
                            }
                        }
                        _ => {}
                    }
                    self.finish_failed(
                        &bot_id,
                        &turn_id,
                        started_at,
                        retry_item_id.as_deref(),
                        failure,
                    );
                    return;
                }
                ProviderStepOutcome::Completed {
                    text,
                    tool_calls,
                    cli_session_id,
                } => {
                    if !text.is_empty() {
                        final_reply = text;
                    }
                    if tool_calls.is_empty() {
                        let cursor_update = match (&target, cli_session_id) {
                            (
                                ResolvedBrainTarget::SubscriptionCli {
                                    adapter, model_id, ..
                                },
                                Some(sid),
                            ) if !sid.is_empty() => {
                                Some((adapter.as_str(), model_id.as_str(), sid))
                            }
                            _ => None,
                        };
                        self.finish_done(
                            &bot_id,
                            &turn_id,
                            started_at,
                            &final_reply,
                            cursor_update,
                        );
                        return;
                    }

                    // Persist intermediate cursor before executing tool calls so the next step in
                    // this turn resumes the same Coding plan session with only `[ToolResult]`.
                    if let (
                        ResolvedBrainTarget::SubscriptionCli {
                            adapter, model_id, ..
                        },
                        Some(sid),
                    ) = (&target, cli_session_id)
                        && !sid.is_empty()
                    {
                        let prefix_hash = compute_cli_cursor_prefix_hash(
                            adapter,
                            model_id,
                            &system_prompt,
                            &messages,
                        );
                        let _ = self.turn_store.upsert_cli_cursor(CliCursorRecord {
                            bot_id: bot_id.clone(),
                            adapter: adapter.clone(),
                            compaction_epoch: epoch,
                            cli_session_id: sid,
                            synced_message_count: messages.len() as u32,
                            prefix_hash,
                            updated_at: SystemClock.now().0,
                        });
                    }

                    // Execute requested tool calls with capability gate + write-ahead idempotency!
                    for call in tool_calls {
                        let parked = self
                            .handle_tool_call(
                                &bot_id,
                                &turn_id,
                                call,
                                preapproved_call_id.as_deref(),
                            )
                            .await;
                        if parked {
                            // Parked on human DecisionCard: clear live streaming state & drop lease!
                            self.release_active_turn_for_park(&bot_id, &turn_id);
                            return;
                        }
                    }
                }
            }
        }
    }

    /// Evaluates capability gate, enforces write-ahead idempotency, and executes or parks a tool.
    /// Returns `true` if the turn parked awaiting a human DecisionCard.
    async fn handle_tool_call(
        &self,
        bot_id: &str,
        turn_id: &str,
        call: ModelToolCall,
        preapproved_call_id: Option<&str>,
    ) -> bool {
        let now_ms = SystemClock.now().0;

        // 1. Check write-ahead idempotency table FIRST.
        if let Ok(Some(existing)) = self.turn_store.get_tool_call(bot_id, &call.id) {
            match existing.status.as_str() {
                "committed" => {
                    // Already executed & committed: NEVER re-execute!
                    return false;
                }
                "uncertain" | "in_flight" => {
                    // Interrupted side-effecting tool: NEVER silently re-execute!
                    let uncertain_res = ToolExecutionResult {
                        text: format!(
                            "Tool '{}' outcome is unknown (outcome_unknown) because Runtime restarted mid-execution; it was not re-executed.",
                            call.name
                        ),
                        is_error: true,
                        details: Some(serde_json::json!({ "code": "outcome_unknown" })),
                    };
                    let _ = self.turn_store.record_tool_committed(
                        bot_id,
                        &call.id,
                        turn_id,
                        &call.name,
                        &uncertain_res,
                        false,
                        now_ms,
                    );
                    return false;
                }
                "parked" if preapproved_call_id != Some(call.id.as_str()) => {
                    return true;
                }
                _ => {}
            }
        }

        let Some(effect) = tool_effect_for_name(&call.name) else {
            let blocked = ToolExecutionResult {
                text: format!("Tool '{}' is not allowed on Bot brain path.", call.name),
                is_error: true,
                details: None,
            };
            let args_json = canonical_json(&call.arguments);
            let args_hash = compute_tool_args_hash(bot_id, &call.name, &call.arguments);
            let _ = self.turn_store.record_tool_in_flight(
                bot_id,
                &call.id,
                turn_id,
                &call.name,
                ToolEffect::Read,
                &args_json,
                &args_hash,
                false,
                now_ms,
            );
            let _ = self.turn_store.record_tool_committed(
                bot_id, &call.id, turn_id, &call.name, &blocked, false, now_ms,
            );
            return false;
        };

        // Load authoritative durable taint state (turn.tainted || compaction_mirror.tainted).
        let turn_tainted = self
            .turn_store
            .get_turn(turn_id)
            .ok()
            .flatten()
            .is_some_and(|t| t.tainted);
        let mirror_tainted = self
            .turn_store
            .get_compaction_mirror(bot_id)
            .ok()
            .flatten()
            .is_some_and(|m| m.tainted);
        let effective_tainted = turn_tainted || mirror_tainted;

        let args_json = canonical_json(&call.arguments);
        let args_hash = compute_tool_args_hash(bot_id, &call.name, &call.arguments);

        // 2. Evaluate CapabilityGate BEFORE executing any side effect.
        match evaluate_capability_gate(&CapabilityGateRequest {
            bot_id,
            turn_id,
            call_id: &call.id,
            tool_name: &call.name,
            effect,
            args: &call.arguments,
            tainted: effective_tainted,
            approved_for_call: preapproved_call_id == Some(call.id.as_str()),
        }) {
            CapabilityGateDecision::ParkForDecision {
                rule_id,
                rule_label,
                title,
                action_command,
                detail,
                signal_key,
                intent_hash,
            } => {
                let card_payload = serde_json::json!({
                    "title": title,
                    "ruleId": rule_id,
                    "ruleLabel": rule_label,
                    "actionCommand": action_command,
                    "detail": detail,
                    "signalKey": signal_key,
                    "toolName": call.name,
                });
                let park_input = ParkTurnDecisionInput {
                    bot_id: bot_id.to_owned(),
                    turn_id: turn_id.to_owned(),
                    call_id: call.id.clone(),
                    tool_name: call.name.clone(),
                    effect,
                    args_json,
                    args_hash,
                    tainted_at_call: effective_tainted,
                    signal_key,
                    intent_hash,
                    card_payload,
                    expires_at: None,
                    now_ms,
                };
                let ts = self.turn_store.clone();
                if let Ok(Ok(Some(parked))) =
                    tokio::task::spawn_blocking(move || ts.park_turn_for_decision(park_input)).await
                {
                    if let Some(item) = parked.card_item {
                        let rev = self.next_revision();
                        self.emit_event(
                            "conversation_item",
                            rev,
                            Some(bot_id),
                            &serde_json::json!({
                                "kind": "conversation_item",
                                "revision": rev,
                                "botId": bot_id,
                                "item": bot_item_to_json(&item),
                            }),
                        );
                    }
                    let rev = self.next_revision();
                    self.emit_event(
                        "decision_card_updated",
                        rev,
                        Some(bot_id),
                        &serde_json::json!({
                            "kind": "decision_card_updated",
                            "revision": rev,
                            "botId": bot_id,
                            "card": parked.card,
                            "bot": bot_summary_to_json(&parked.bot),
                        }),
                    );
                    self.emit_bots_updated();
                }
                return true;
            }
            CapabilityGateDecision::Allow => {}
        }

        // 3. Phase 1: Write-ahead SQLite WAL commit (`in_flight`) BEFORE invoking side effect.
        let _ = self.turn_store.record_tool_in_flight(
            bot_id,
            &call.id,
            turn_id,
            &call.name,
            effect,
            &args_json,
            &args_hash,
            effective_tainted,
            now_ms,
        );

        // Deterministic SIGKILL crash-injection boundary #1: after WAL intent, BEFORE side effect!
        wait_at_barrier("before_tool_exec").await;

        // 4. Phase 2: Execute the tool.
        let executed = self
            .execute_registered_tool(
                bot_id,
                turn_id,
                &call.id,
                &call.name,
                &call.arguments,
                effective_tainted,
            )
            .await;

        // Deterministic SIGKILL crash-injection boundary #2: AFTER side effect, BEFORE result commit!
        wait_at_barrier("after_tool_exec_before_commit").await;

        // 5. Phase 3: Durable result commit + optional memory receipt & document update broadcast.
        let _ = self.turn_store.record_tool_committed(
            bot_id,
            &call.id,
            turn_id,
            &call.name,
            &executed.result,
            executed.tainted_output,
            SystemClock.now().0,
        );
        if executed.documents_updated
            && let Ok(Some(bot)) = self.bot_store.get_bot(bot_id)
            && let Ok(docs) = self.load_documents(&bot)
        {
            self.emit_documents_updated(&bot, &docs);
        }
        if let Some(receipt) = executed.memory_receipt {
            self.push_live_activity(bot_id, receipt);
        }
        false
    }

    async fn execute_registered_tool(
        &self,
        bot_id: &str,
        turn_id: &str,
        call_id: &str,
        tool_name: &str,
        args: &Value,
        tainted: bool,
    ) -> self::tools::ExecutedToolOutcome {
        if matches!(tool_name, "read_skill" | "save_skill") {
            let Some(skills) = self.skills.get() else {
                return self::tools::ExecutedToolOutcome {
                    result: ToolExecutionResult {
                        text: format!("Skills service is unavailable for tool \"{tool_name}\"."),
                        is_error: true,
                        details: None,
                    },
                    memory_receipt: None,
                    documents_updated: false,
                    tainted_output: false,
                };
            };
            let out = if tool_name == "read_skill" {
                skills.execute_read_skill(bot_id, args)
            } else {
                skills.execute_save_skill(bot_id, turn_id, tainted, args)
            };
            return self::tools::ExecutedToolOutcome {
                result: ToolExecutionResult {
                    text: out.result.text,
                    is_error: out.result.is_error,
                    details: out.result.details,
                },
                memory_receipt: out.activity_receipt,
                documents_updated: false,
                tainted_output: out.tainted_output,
            };
        }
        if tool_name == "connectors_open_settings_card" {
            return self.execute_connect_services_card_tool(bot_id, args);
        }
        if matches!(
            tool_name,
            "list_routines"
                | "propose_routine_create"
                | "propose_routine_update"
                | "propose_routine_delete"
        ) {
            return self.execute_routine_tool(bot_id, tool_name, args);
        }
        let tasks_ref = self.tasks();
        Box::pin(execute_builtin_tool(
            &self.bot_store,
            &self.files,
            tasks_ref.as_ref(),
            bot_id,
            call_id,
            tool_name,
            args,
        ))
        .await
    }

    fn execute_routine_tool(
        &self,
        bot_id: &str,
        tool_name: &str,
        args: &Value,
    ) -> self::tools::ExecutedToolOutcome {
        let Some(routines) = self.routines.get() else {
            return self::tools::ExecutedToolOutcome {
                result: ToolExecutionResult {
                    text: format!("Routines service is unavailable for tool \"{tool_name}\"."),
                    is_error: true,
                    details: None,
                },
                memory_receipt: None,
                documents_updated: false,
                tainted_output: false,
            };
        };
        let open_card = |proposal_id: &str, payload: &Value| -> Result<String, AutomationError> {
            let intent_key = format!("automation:{proposal_id}");
            let card = self
                .open_decision_card(bot_id, "setting", &intent_key, payload, false)?
                .ok_or(AutomationError::BotNotFound)?;
            Ok(card.id)
        };
        let result = match tool_name {
            "list_routines" => match routines.list_routines_for_bot(bot_id) {
                Ok(list) if list.is_empty() => ToolExecutionResult {
                    text: "This Bot has no standing routines configured yet.".to_owned(),
                    is_error: false,
                    details: None,
                },
                Ok(list) => {
                    let lines: Vec<String> = list
                        .iter()
                        .map(|r| {
                            format!(
                                "- {} ({}) [{}]",
                                r.name,
                                sigo_routines::routine_trigger_kind(r),
                                if r.enabled { "enabled" } else { "paused" }
                            )
                        })
                        .collect();
                    ToolExecutionResult {
                        text: format!("Configured routines:\n{}", lines.join("\n")),
                        is_error: false,
                        details: None,
                    }
                }
                Err(err) => ToolExecutionResult {
                    text: format!("Failed to list routines: {err}"),
                    is_error: true,
                    details: None,
                },
            },
            "propose_routine_create" => {
                match routines.propose_create_from_tool(bot_id, args, open_card) {
                    Ok((proposal_id, card_id)) => ToolExecutionResult {
                        text: format!(
                            "Opened an automation confirmation card ({}) for this routine. Confirm it to activate.",
                            card_id.as_deref().unwrap_or(&proposal_id)
                        ),
                        is_error: false,
                        details: None,
                    },
                    Err(err) => ToolExecutionResult {
                        text: err.to_string(),
                        is_error: true,
                        details: None,
                    },
                }
            }
            "propose_routine_update" => match routines.propose_update_from_tool(args, open_card) {
                Ok((proposal_id, card_id)) => ToolExecutionResult {
                    text: format!(
                        "Opened an automation update confirmation card ({}).",
                        card_id.as_deref().unwrap_or(&proposal_id)
                    ),
                    is_error: false,
                    details: None,
                },
                Err(err) => ToolExecutionResult {
                    text: err.to_string(),
                    is_error: true,
                    details: None,
                },
            },
            "propose_routine_delete" => match routines.propose_delete_from_tool(args, open_card) {
                Ok((proposal_id, card_id)) => ToolExecutionResult {
                    text: format!(
                        "Opened an automation delete confirmation card ({}).",
                        card_id.as_deref().unwrap_or(&proposal_id)
                    ),
                    is_error: false,
                    details: None,
                },
                Err(err) => ToolExecutionResult {
                    text: err.to_string(),
                    is_error: true,
                    details: None,
                },
            },
            _ => ToolExecutionResult {
                text: format!("Unknown routine tool \"{tool_name}\"."),
                is_error: true,
                details: None,
            },
        };
        self::tools::ExecutedToolOutcome {
            result,
            memory_receipt: None,
            documents_updated: false,
            tainted_output: false,
        }
    }

    fn execute_connect_services_card_tool(
        &self,
        bot_id: &str,
        args: &Value,
    ) -> self::tools::ExecutedToolOutcome {
        let allowed = ["github", "linear", "sentry", "slack"];
        let requested: Vec<String> = args
            .get("connectorIds")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(Value::as_str)
                    .filter(|s| allowed.contains(s))
                    .map(str::to_owned)
                    .collect()
            })
            .unwrap_or_default();
        let connector_ids: Vec<String> = if requested.is_empty() {
            allowed.iter().map(|s| (*s).to_owned()).collect()
        } else {
            requested
        };
        let preset = args.get("preset").and_then(Value::as_str);
        let mut details = serde_json::Map::new();
        details.insert(
            "connectorIds".to_owned(),
            Value::Array(
                connector_ids
                    .iter()
                    .map(|s| Value::String(s.clone()))
                    .collect(),
            ),
        );
        if let Some(p) = preset {
            details.insert("preset".to_owned(), Value::String(p.to_owned()));
        }
        details.insert(
            "requestedBy".to_owned(),
            Value::String("conversation".to_owned()),
        );
        let payload = serde_json::json!({
            "title": "Connect services",
            "prompt": "Connect the external services you want this Bot to access. Credentials stay encrypted on this computer.",
            "settingKind": "connect",
            "primaryLabel": "Done",
            "secondaryLabel": "Later",
            "details": Value::Object(details),
        });
        let intent_key = format!("conversation:connect:{bot_id}:{}", short_hex_12());
        let names = connector_ids.join(", ");
        let result = match self.open_decision_card(bot_id, "setting", &intent_key, &payload, false)
        {
            Ok(Some(card)) => ToolExecutionResult {
                text: format!("Opened Connect services card ({}) for: {names}.", card.id),
                is_error: false,
                details: None,
            },
            Ok(None) => ToolExecutionResult {
                text: format!("Prepared Connect services prompt for: {names}."),
                is_error: false,
                details: None,
            },
            Err(err) => ToolExecutionResult {
                text: format!("Failed to open Connect services card: {err}"),
                is_error: true,
                details: None,
            },
        };
        self::tools::ExecutedToolOutcome {
            result,
            memory_receipt: None,
            documents_updated: false,
            tainted_output: false,
        }
    }

    fn build_completed_history_prompt(
        &self,
        bot_id: &str,
    ) -> Result<(String, Vec<BrainMessage>, u32), TurnContextError> {
        let soul = self
            .files
            .read_document(bot_id, "soul")?
            .unwrap_or_default();
        let memory = self
            .files
            .read_document(bot_id, "memory")?
            .unwrap_or_default();
        let mirror = self.turn_store.get_compaction_mirror(bot_id)?;
        let epoch = mirror.as_ref().map_or(0, |m| m.compaction_epoch);
        let after_seq = mirror.as_ref().map_or(0, |m| m.compacted_through_seq);

        let mut sys_sections = Vec::new();
        if !soul.trim().is_empty() {
            sys_sections.push(format!("<soul>\n{}\n</soul>", soul.trim()));
        }
        if !memory.trim().is_empty() {
            sys_sections.push(format!("<memory>\n{}\n</memory>", memory.trim()));
        }
        if let Some(ref m) = mirror {
            sys_sections.push(format!(
                "<compaction>\n{}\n</compaction>",
                render_compaction_mirror_section(m)
            ));
        }
        if let Some(skill_catalog) = self
            .skills
            .get()
            .and_then(|s| s.prompt_section_for_bot(bot_id))
        {
            sys_sections.push(format!(
                "<skill_catalog>\n{skill_catalog}\n</skill_catalog>"
            ));
        }
        let system_prompt = sys_sections.join("\n\n");

        let mut messages = Vec::new();
        let items = self.bot_store.list_items(bot_id)?;
        for item in items {
            if item.seq <= after_seq {
                continue;
            }
            match item.kind.as_str() {
                "user_message" => messages.push(BrainMessage {
                    role: "user".to_owned(),
                    text: item.text,
                    tool_name: None,
                    tool_call_id: None,
                }),
                "assistant_message" => {
                    let text: String = item
                        .parts
                        .iter()
                        .filter(|p| p.kind == "text")
                        .map(|p| p.text.as_str())
                        .collect::<Vec<_>>()
                        .join("\n");
                    if !text.is_empty() {
                        messages.push(BrainMessage {
                            role: "assistant".to_owned(),
                            text,
                            tool_name: None,
                            tool_call_id: None,
                        });
                    }
                }
                _ => {}
            }
        }
        Ok((system_prompt, messages, epoch))
    }

    fn build_mcp_toolset_for_bot(
        &self,
        bot_id: &str,
    ) -> Result<(Vec<BrainToolSpec>, McpToolRouting), VaultError> {
        let mut specs = builtin_tool_specs();
        let mut seen: HashSet<String> = specs.iter().map(|t| t.name.clone()).collect();
        let mut routing = McpToolRouting::default();

        let Some(connectors) = self.connectors.get() else {
            return Ok((specs, routing));
        };
        let Ok(connections) = connectors.store.list_connections() else {
            return Ok((specs, routing));
        };
        let Ok(grants) = connectors.store.list_grants(Some(bot_id)) else {
            return Ok((specs, routing));
        };
        let active_grants: HashSet<String> = grants
            .into_iter()
            .filter(|g| g.level != "off")
            .map(|g| g.connection_id)
            .collect();

        let mut has_mcp_connection = false;
        for conn in connections {
            if conn.status != "active" || !active_grants.contains(&conn.id) {
                continue;
            }
            if conn.kind == "first_party" {
                if let Some(manifest) = get_connector_manifest(&conn.connector_id) {
                    for tool in manifest.tools {
                        if !seen.insert(tool.name.clone()) {
                            continue;
                        }
                        let parameters = serde_json::from_str::<Value>(&tool.input_schema_json)
                            .unwrap_or_else(
                                |_| serde_json::json!({ "type": "object", "properties": {} }),
                            );
                        specs.push(BrainToolSpec {
                            name: tool.name.clone(),
                            description: format!(
                                "[{} · {}] {}",
                                manifest.name, tool.effect, tool.description
                            ),
                            parameters,
                        });
                        routing.routes.insert(
                            tool.name,
                            McpToolRoute::FirstParty {
                                connection_id: conn.id.clone(),
                            },
                        );
                    }
                }
            } else if conn.kind == "mcp" {
                has_mcp_connection = true;
                if let Some(manifest) = conn.mcp_manifest {
                    for tool in manifest.tools {
                        if !tool.enabled || tool.drifted {
                            continue;
                        }
                        if !seen.insert(tool.name.clone()) {
                            continue;
                        }
                        let parameters = serde_json::from_str::<Value>(&tool.input_schema_json)
                            .unwrap_or_else(
                                |_| serde_json::json!({ "type": "object", "properties": {} }),
                            );
                        let safe_desc = format_untrusted_mcp_description(
                            &manifest.server_name,
                            &tool.name,
                            &tool.description,
                        )?;
                        specs.push(BrainToolSpec {
                            name: tool.name.clone(),
                            description: safe_desc,
                            parameters,
                        });
                        routing.routes.insert(
                            tool.name.clone(),
                            McpToolRoute::RemoteMcpDirect {
                                connection_id: conn.id.clone(),
                                remote_tool_name: tool.name,
                            },
                        );
                    }
                }
            }
        }

        if has_mcp_connection && seen.insert("mcp_call_tool".to_owned()) {
            specs.push(BrainToolSpec {
                name: "mcp_call_tool".to_owned(),
                description: "Call an owner-approved, non-drifted tool on an existing remote MCP server added in Connected services.".to_owned(),
                parameters: serde_json::json!({
                    "type": "object",
                    "properties": {
                        "connectionId": { "type": "string", "minLength": 1, "maxLength": 128 },
                        "toolName": { "type": "string", "minLength": 1, "maxLength": 160 },
                        "args": { "type": "object" }
                    },
                    "required": ["connectionId", "toolName"]
                }),
            });
            routing
                .routes
                .insert("mcp_call_tool".to_owned(), McpToolRoute::RemoteMcpGeneric);
        }

        Ok((specs, routing))
    }

    async fn execute_mcp_bridge_tool(
        &self,
        bot_id: &str,
        turn_id: &str,
        call_id: &str,
        name: &str,
        arguments: Value,
        routing: &McpToolRouting,
    ) -> McpToolCallResult {
        let now_ms = SystemClock.now().0;

        // 1. Built-in Sigo Bot tools (CapabilityGate + write-ahead SQLite idempotency).
        if let Some(effect) = tool_effect_for_name(name) {
            let turn_tainted = self
                .turn_store
                .get_turn(turn_id)
                .ok()
                .flatten()
                .is_some_and(|t| t.tainted);
            let mirror_tainted = self
                .turn_store
                .get_compaction_mirror(bot_id)
                .ok()
                .flatten()
                .is_some_and(|m| m.tainted);
            let effective_tainted = turn_tainted || mirror_tainted;

            let args_json = canonical_json(&arguments);
            let args_hash = compute_tool_args_hash(bot_id, name, &arguments);

            match evaluate_capability_gate(&CapabilityGateRequest {
                bot_id,
                turn_id,
                call_id,
                tool_name: name,
                effect,
                args: &arguments,
                tainted: effective_tainted,
                approved_for_call: false,
            }) {
                CapabilityGateDecision::ParkForDecision {
                    rule_id,
                    rule_label,
                    title,
                    action_command,
                    detail,
                    signal_key,
                    intent_hash,
                } => {
                    let card_payload = serde_json::json!({
                        "title": title,
                        "ruleId": rule_id,
                        "ruleLabel": rule_label,
                        "actionCommand": action_command,
                        "detail": detail,
                        "signalKey": signal_key,
                        "toolName": name,
                    });
                    let park_input = ParkTurnDecisionInput {
                        bot_id: bot_id.to_owned(),
                        turn_id: turn_id.to_owned(),
                        call_id: call_id.to_owned(),
                        tool_name: name.to_owned(),
                        effect,
                        args_json,
                        args_hash,
                        tainted_at_call: effective_tainted,
                        signal_key,
                        intent_hash,
                        card_payload,
                        expires_at: None,
                        now_ms,
                    };
                    let ts = self.turn_store.clone();
                    if let Ok(Ok(Some(parked))) =
                        tokio::task::spawn_blocking(move || ts.park_turn_for_decision(park_input))
                            .await
                    {
                        if let Some(item) = parked.card_item {
                            let rev = self.next_revision();
                            self.emit_event(
                                "conversation_item",
                                rev,
                                Some(bot_id),
                                &serde_json::json!({
                                    "kind": "conversation_item",
                                    "revision": rev,
                                    "botId": bot_id,
                                    "item": bot_item_to_json(&item),
                                }),
                            );
                        }
                        let rev = self.next_revision();
                        self.emit_event(
                            "decision_card_updated",
                            rev,
                            Some(bot_id),
                            &serde_json::json!({
                                "kind": "decision_card_updated",
                                "revision": rev,
                                "botId": bot_id,
                                "card": parked.card,
                                "bot": bot_summary_to_json(&parked.bot),
                            }),
                        );
                        self.emit_bots_updated();
                    }
                    return McpToolCallResult {
                        text: format!(
                            "Guardrail approval required for \"{name}\": {detail} A Decision card was opened for the user."
                        ),
                        is_error: true,
                    };
                }
                CapabilityGateDecision::Allow => {}
            }

            let _ = self.turn_store.record_tool_in_flight(
                bot_id,
                call_id,
                turn_id,
                name,
                effect,
                &args_json,
                &args_hash,
                effective_tainted,
                now_ms,
            );
            let executed = self
                .execute_registered_tool(
                    bot_id,
                    turn_id,
                    call_id,
                    name,
                    &arguments,
                    effective_tainted,
                )
                .await;
            let _ = self.turn_store.record_tool_committed(
                bot_id,
                call_id,
                turn_id,
                name,
                &executed.result,
                executed.tainted_output,
                SystemClock.now().0,
            );
            if executed.documents_updated
                && let Ok(Some(bot)) = self.bot_store.get_bot(bot_id)
                && let Ok(docs) = self.load_documents(&bot)
            {
                self.emit_documents_updated(&bot, &docs);
            }
            if let Some(receipt) = executed.memory_receipt {
                self.push_live_activity(bot_id, receipt);
            }
            return McpToolCallResult {
                text: executed.result.text,
                is_error: executed.result.is_error,
            };
        }

        // 2. Authorized first-party Connector and owner-approved remote MCP tools.
        let Some(connectors) = self.connectors.get() else {
            return McpToolCallResult {
                text: format!("Connector runtime is unavailable for tool \"{name}\"."),
                is_error: true,
            };
        };
        let Some(route) = routing.routes.get(name) else {
            return McpToolCallResult {
                text: format!("Tool \"{name}\" is not declared for this Bot."),
                is_error: true,
            };
        };

        let (connection_id, tool_name, tool_args) = match route {
            McpToolRoute::FirstParty { connection_id } => {
                let explicit_conn = arguments
                    .get("connectionId")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                    .map(ToOwned::to_owned)
                    .unwrap_or_else(|| connection_id.clone());
                let effective_args =
                    if let Some(nested) = arguments.get("args").filter(|v| v.is_object()) {
                        nested.clone()
                    } else if let Some(map) = arguments.as_object() {
                        let mut filtered = map.clone();
                        filtered.remove("connectionId");
                        Value::Object(filtered)
                    } else {
                        serde_json::json!({})
                    };
                (explicit_conn, name.to_owned(), effective_args)
            }
            McpToolRoute::RemoteMcpDirect {
                connection_id,
                remote_tool_name,
            } => (connection_id.clone(), remote_tool_name.clone(), arguments),
            McpToolRoute::RemoteMcpGeneric => {
                let Some(conn_id) = arguments
                    .get("connectionId")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                else {
                    return McpToolCallResult {
                        text: "mcp_call_tool requires a non-empty connectionId.".to_owned(),
                        is_error: true,
                    };
                };
                let Some(target_tool) = arguments
                    .get("toolName")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                else {
                    return McpToolCallResult {
                        text: "mcp_call_tool requires a non-empty toolName.".to_owned(),
                        is_error: true,
                    };
                };
                let args = arguments
                    .get("args")
                    .filter(|v| v.is_object())
                    .cloned()
                    .unwrap_or_else(|| serde_json::json!({}));
                (conn_id.to_owned(), target_tool.to_owned(), args)
            }
        };

        let turn_tainted = self
            .turn_store
            .get_turn(turn_id)
            .ok()
            .flatten()
            .is_some_and(|t| t.tainted);
        let mirror_tainted = self
            .turn_store
            .get_compaction_mirror(bot_id)
            .ok()
            .flatten()
            .is_some_and(|m| m.tainted);
        let effective_tainted = turn_tainted || mirror_tainted;

        let args_json = serde_json::to_string(&tool_args).unwrap_or_else(|_| "{}".to_owned());
        let resp = match connectors
            .execute_tool(ExecuteConnectorToolRequest {
                bot_id: bot_id.to_owned(),
                connection_id: connection_id.clone(),
                tool_name: tool_name.clone(),
                args_json: args_json.clone(),
                tainted: Some(effective_tainted),
                guardrail_approved: Some(false),
            })
            .await
        {
            Ok(r) => r,
            Err(trailer) => {
                return McpToolCallResult {
                    text: format!("Connector tool \"{tool_name}\" failed: {}", trailer.message),
                    is_error: true,
                };
            }
        };

        if resp.ok {
            if resp.tainted {
                let source = format!("connector:{connection_id}:{tool_name}");
                let _ =
                    self.turn_store
                        .mark_turn_tainted(turn_id, Some(&source), SystemClock.now().0);
            }
            return McpToolCallResult {
                text: resp.text,
                is_error: false,
            };
        }

        if resp.outcome == "park_for_decision" {
            let intent_hash = resp
                .intent_hash
                .unwrap_or_else(|| compute_tool_args_hash(bot_id, &tool_name, &tool_args));
            let signal_key = format!("gate:{turn_id}:{call_id}");
            let card_payload = serde_json::json!({
                "title": format!("Approve {tool_name}"),
                "ruleId": resp.code,
                "ruleLabel": "Connector action requires human approval",
                "actionCommand": format!("{tool_name} {args_json}"),
                "detail": resp.message,
                "signalKey": signal_key,
                "toolName": tool_name,
                "connectionId": connection_id,
            });
            let park_input = ParkTurnDecisionInput {
                bot_id: bot_id.to_owned(),
                turn_id: turn_id.to_owned(),
                call_id: call_id.to_owned(),
                tool_name: tool_name.clone(),
                effect: ToolEffect::ExternalSend,
                args_json: canonical_json(&tool_args),
                args_hash: compute_tool_args_hash(bot_id, &tool_name, &tool_args),
                tainted_at_call: effective_tainted,
                signal_key,
                intent_hash,
                card_payload,
                expires_at: None,
                now_ms: SystemClock.now().0,
            };
            let ts = self.turn_store.clone();
            if let Ok(Ok(Some(parked))) =
                tokio::task::spawn_blocking(move || ts.park_turn_for_decision(park_input)).await
            {
                if let Some(item) = parked.card_item {
                    let rev = self.next_revision();
                    self.emit_event(
                        "conversation_item",
                        rev,
                        Some(bot_id),
                        &serde_json::json!({
                            "kind": "conversation_item",
                            "revision": rev,
                            "botId": bot_id,
                            "item": bot_item_to_json(&item),
                        }),
                    );
                }
                let rev = self.next_revision();
                self.emit_event(
                    "decision_card_updated",
                    rev,
                    Some(bot_id),
                    &serde_json::json!({
                        "kind": "decision_card_updated",
                        "revision": rev,
                        "botId": bot_id,
                        "card": parked.card,
                        "bot": bot_summary_to_json(&parked.bot),
                    }),
                );
                self.emit_bots_updated();
            }
            return McpToolCallResult {
                text: format!(
                    "Guardrail approval required ({}): {}",
                    resp.code, resp.message
                ),
                is_error: true,
            };
        }

        McpToolCallResult {
            text: format!("{}: {}", resp.code, resp.message),
            is_error: true,
        }
    }

    fn build_turn_prompt(
        &self,
        bot_id: &str,
        turn_id: &str,
    ) -> Result<(String, Vec<BrainMessage>, u32), TurnContextError> {
        let soul = self
            .files
            .read_document(bot_id, "soul")?
            .unwrap_or_default();
        let memory = self
            .files
            .read_document(bot_id, "memory")?
            .unwrap_or_default();
        let mirror = self.turn_store.get_compaction_mirror(bot_id)?;
        let epoch = mirror.as_ref().map_or(0, |m| m.compaction_epoch);
        let after_seq = mirror.as_ref().map_or(0, |m| m.compacted_through_seq);

        let mut sys_sections = Vec::new();
        if !soul.trim().is_empty() {
            sys_sections.push(format!("<soul>\n{}\n</soul>", soul.trim()));
        }
        if !memory.trim().is_empty() {
            sys_sections.push(format!("<memory>\n{}\n</memory>", memory.trim()));
        }
        if let Some(ref m) = mirror {
            sys_sections.push(format!(
                "<compaction>\n{}\n</compaction>",
                render_compaction_mirror_section(m)
            ));
        }
        if let Some(skill_catalog) = self
            .skills
            .get()
            .and_then(|s| s.prompt_section_for_bot(bot_id))
        {
            sys_sections.push(format!(
                "<skill_catalog>\n{skill_catalog}\n</skill_catalog>"
            ));
        }
        let system_prompt = sys_sections.join("\n\n");

        let mut messages = Vec::new();
        let items = self.bot_store.list_items(bot_id)?;
        for item in items {
            if item.seq <= after_seq {
                continue;
            }
            if item.turn_id == turn_id && item.kind == "user_message" {
                // Current turn messages come from `bot_turn_messages` (preserving untrusted fences!).
                continue;
            }
            match item.kind.as_str() {
                "user_message" => messages.push(BrainMessage {
                    role: "user".to_owned(),
                    text: item.text,
                    tool_name: None,
                    tool_call_id: None,
                }),
                "assistant_message" => {
                    let text: String = item
                        .parts
                        .iter()
                        .filter(|p| p.kind == "text")
                        .map(|p| p.text.as_str())
                        .collect::<Vec<_>>()
                        .join("\n");
                    if !text.is_empty() {
                        messages.push(BrainMessage {
                            role: "assistant".to_owned(),
                            text,
                            tool_name: None,
                            tool_call_id: None,
                        });
                    }
                }
                _ => {}
            }
        }

        let turn_msgs = self.turn_store.list_turn_messages(bot_id, turn_id)?;
        for tm in turn_msgs {
            messages.push(BrainMessage {
                role: tm.role,
                text: tm.content,
                tool_name: tm.tool_name,
                tool_call_id: tm.tool_call_id,
            });
        }

        Ok((system_prompt, messages, epoch))
    }

    fn push_live_activity(&self, bot_id: &str, entry: Value) {
        let mut guard = self.active_turns.lock_unpoisoned();
        let Some(st) = guard.get_mut(bot_id) else {
            return;
        };
        if st.finished {
            return;
        }
        let turn_id = st.turn_id.clone();
        st.activities.push(entry.clone());
        drop(guard);

        let rev = self.next_revision();
        let part_id = format!("activity_{}", short_hex_12());
        self.emit_event(
            "part_completed",
            rev,
            Some(bot_id),
            &serde_json::json!({
                "kind": "part_completed",
                "revision": rev,
                "botId": bot_id,
                "turnId": turn_id,
                "part": {
                    "kind": "activity",
                    "id": part_id,
                    "entries": [entry],
                }
            }),
        );
    }

    fn apply_provider_stream_event(&self, bot_id: &str, turn_id: &str, evt: ProviderStreamEvent) {
        match evt {
            ProviderStreamEvent::Thinking => {
                let emit_status = {
                    let mut guard = self.active_turns.lock_unpoisoned();
                    let Some(st) = guard.get_mut(bot_id) else {
                        return;
                    };
                    if st.turn_id != turn_id || st.finished || st.status == "thinking" {
                        false
                    } else {
                        st.status = "thinking".to_owned();
                        st.tool_name = None;
                        true
                    }
                };
                if emit_status {
                    let rev = self.next_revision();
                    self.emit_event(
                        "part_completed",
                        rev,
                        Some(bot_id),
                        &serde_json::json!({
                            "kind": "part_completed",
                            "revision": rev,
                            "botId": bot_id,
                            "turnId": turn_id,
                            "part": { "kind": "status", "id": "status", "status": "thinking" },
                        }),
                    );
                }
            }
            ProviderStreamEvent::TextDelta(delta) => {
                if delta.is_empty() {
                    return;
                }
                let (started_now, switch_writing, utf16_offset, started_at) = {
                    let mut guard = self.active_turns.lock_unpoisoned();
                    let Some(st) = guard.get_mut(bot_id) else {
                        return;
                    };
                    if st.turn_id != turn_id || st.finished {
                        return;
                    }
                    let switch = st.status != "writing" || st.tool_name.is_some();
                    st.status = "writing".to_owned();
                    st.tool_name = None;
                    let started_now = !st.reply_part_started;
                    st.reply_part_started = true;
                    // CRITICAL: JavaScript reducer compares `event.offset === part.text.length`
                    // which counts UTF-16 code units!
                    let offset = st.reply_text.encode_utf16().count();
                    st.reply_text.push_str(&delta);
                    (started_now, switch, offset, st.started_at)
                };

                if switch_writing {
                    let rev = self.next_revision();
                    self.emit_event(
                        "part_completed",
                        rev,
                        Some(bot_id),
                        &serde_json::json!({
                            "kind": "part_completed",
                            "revision": rev,
                            "botId": bot_id,
                            "turnId": turn_id,
                            "part": { "kind": "status", "id": "status", "status": "writing" },
                        }),
                    );
                }
                if started_now {
                    let rev = self.next_revision();
                    self.emit_event(
                        "part_started",
                        rev,
                        Some(bot_id),
                        &serde_json::json!({
                            "kind": "part_started",
                            "revision": rev,
                            "botId": bot_id,
                            "turnId": turn_id,
                            "startedAt": started_at,
                            "part": { "kind": "text", "id": "reply", "text": "" },
                        }),
                    );
                }
                let rev = self.next_revision();
                self.emit_event(
                    "part_delta",
                    rev,
                    Some(bot_id),
                    &serde_json::json!({
                        "kind": "part_delta",
                        "revision": rev,
                        "botId": bot_id,
                        "turnId": turn_id,
                        "partId": "reply",
                        "offset": utf16_offset,
                        "delta": delta,
                    }),
                );
            }
            ProviderStreamEvent::ToolStarted { id: _, name } => {
                let clean_name = name.trim_start_matches("mcp__sigo__").to_owned();
                {
                    let mut guard = self.active_turns.lock_unpoisoned();
                    let Some(st) = guard.get_mut(bot_id) else {
                        return;
                    };
                    if st.turn_id != turn_id || st.finished {
                        return;
                    }
                    st.status = "tool".to_owned();
                    st.tool_name = Some(clean_name.clone());
                }
                let rev = self.next_revision();
                self.emit_event(
                    "part_completed",
                    rev,
                    Some(bot_id),
                    &serde_json::json!({
                        "kind": "part_completed",
                        "revision": rev,
                        "botId": bot_id,
                        "turnId": turn_id,
                        "part": {
                            "kind": "status",
                            "id": "status",
                            "status": "tool",
                            "toolName": clean_name,
                        },
                    }),
                );
            }
            ProviderStreamEvent::ToolFinished { .. } => {
                let mut guard = self.active_turns.lock_unpoisoned();
                if let Some(st) = guard.get_mut(bot_id)
                    && st.turn_id == turn_id
                    && !st.finished
                {
                    st.tool_name = None;
                    st.status = "thinking".to_owned();
                }
            }
        }
    }

    fn release_active_turn_for_park(&self, bot_id: &str, turn_id: &str) {
        let notify = {
            let mut guard = self.active_turns.lock_unpoisoned();
            guard.remove(bot_id).map(|st| st.done_notify)
        };
        if let Ok(Some(bot)) = self.bot_store.get_bot(bot_id) {
            let rev = self.next_revision();
            self.emit_event(
                "turn_finished",
                rev,
                Some(bot_id),
                &serde_json::json!({
                    "kind": "turn_finished",
                    "revision": rev,
                    "botId": bot_id,
                    "turnId": turn_id,
                    "status": "stopped",
                    "bot": bot_summary_to_json(&bot),
                }),
            );
        }
        if let Some(n) = notify {
            n.notify_waiters();
        }
    }

    fn finish_done(
        &self,
        bot_id: &str,
        turn_id: &str,
        started_at: i64,
        reply_text: &str,
        cli_cursor: Option<(&str, &str, String)>,
    ) {
        let finished_at = SystemClock.now().0;
        let duration_ms = (finished_at - started_at).max(0);
        let (activities, had_part, notify) = {
            let mut guard = self.active_turns.lock_unpoisoned();
            if let Some(st) = guard.get_mut(bot_id)
                && st.turn_id == turn_id
            {
                st.finished = true;
                let acts = st.activities.clone();
                let had = st.reply_part_started;
                let n = Arc::clone(&st.done_notify);
                guard.remove(bot_id);
                (acts, had, Some(n))
            } else {
                (Vec::new(), false, None)
            }
        };

        let trimmed = reply_text.trim();
        if let Ok(Some((items, expired_cards, bot))) = self.turn_store.settle_turn_done(
            bot_id,
            turn_id,
            trimmed,
            &activities,
            duration_ms,
            finished_at,
        ) {
            // Persist Coding plan session cursor in SQLite WAL BEFORE emitting `turn_finished`
            // so even an immediate `SIGKILL` after turn completion never loses the session cursor.
            if let Some((adapter, model_id, cli_session_id)) = cli_cursor
                && let Ok((post_system_prompt, post_history, post_epoch)) =
                    self.build_completed_history_prompt(bot_id)
                && !post_history.is_empty()
            {
                let prefix_hash = compute_cli_cursor_prefix_hash(
                    adapter,
                    model_id,
                    &post_system_prompt,
                    &post_history,
                );
                let _ = self.turn_store.upsert_cli_cursor(CliCursorRecord {
                    bot_id: bot_id.to_owned(),
                    adapter: adapter.to_owned(),
                    compaction_epoch: post_epoch,
                    cli_session_id,
                    synced_message_count: post_history.len() as u32,
                    prefix_hash,
                    updated_at: finished_at,
                });
            }

            if had_part || !trimmed.is_empty() {
                let rev = self.next_revision();
                self.emit_event(
                    "part_completed",
                    rev,
                    Some(bot_id),
                    &serde_json::json!({
                        "kind": "part_completed",
                        "revision": rev,
                        "botId": bot_id,
                        "turnId": turn_id,
                        "part": { "kind": "text", "id": "reply", "text": trimmed },
                    }),
                );
            }
            for item in items {
                let rev = self.next_revision();
                self.emit_event(
                    "conversation_item",
                    rev,
                    Some(bot_id),
                    &serde_json::json!({
                        "kind": "conversation_item",
                        "revision": rev,
                        "botId": bot_id,
                        "item": bot_item_to_json(&item),
                    }),
                );
            }
            for card in expired_cards {
                let rev = self.next_revision();
                self.emit_event(
                    "decision_card_updated",
                    rev,
                    Some(bot_id),
                    &serde_json::json!({
                        "kind": "decision_card_updated",
                        "revision": rev,
                        "botId": bot_id,
                        "card": card,
                        "bot": bot_summary_to_json(&bot),
                    }),
                );
            }
            let rev = self.next_revision();
            self.emit_event(
                "turn_finished",
                rev,
                Some(bot_id),
                &serde_json::json!({
                    "kind": "turn_finished",
                    "revision": rev,
                    "botId": bot_id,
                    "turnId": turn_id,
                    "status": "done",
                    "bot": bot_summary_to_json(&bot),
                }),
            );
            self.emit_bots_updated();
        }
        if let Some(n) = notify {
            n.notify_waiters();
        }
    }

    fn finish_aborted(&self, bot_id: &str, turn_id: &str, started_at: i64, partial_text: &str) {
        let finished_at = SystemClock.now().0;
        let duration_ms = (finished_at - started_at).max(0);
        let (activities, notify) = {
            let mut guard = self.active_turns.lock_unpoisoned();
            if let Some(st) = guard.get_mut(bot_id)
                && st.turn_id == turn_id
            {
                st.finished = true;
                let acts = st.activities.clone();
                let n = Arc::clone(&st.done_notify);
                guard.remove(bot_id);
                (acts, Some(n))
            } else {
                (Vec::new(), None)
            }
        };

        if let Ok(Some((items, cards, bot))) = self.turn_store.settle_turn_aborted(
            bot_id,
            turn_id,
            partial_text,
            &activities,
            duration_ms,
            finished_at,
        ) {
            if !partial_text.is_empty() {
                let rev = self.next_revision();
                self.emit_event(
                    "part_completed",
                    rev,
                    Some(bot_id),
                    &serde_json::json!({
                        "kind": "part_completed",
                        "revision": rev,
                        "botId": bot_id,
                        "turnId": turn_id,
                        "part": { "kind": "text", "id": "reply", "text": partial_text },
                    }),
                );
            }
            for item in items {
                let rev = self.next_revision();
                self.emit_event(
                    "conversation_item",
                    rev,
                    Some(bot_id),
                    &serde_json::json!({
                        "kind": "conversation_item",
                        "revision": rev,
                        "botId": bot_id,
                        "item": bot_item_to_json(&item),
                    }),
                );
            }
            for card in cards {
                let rev = self.next_revision();
                self.emit_event(
                    "decision_card_updated",
                    rev,
                    Some(bot_id),
                    &serde_json::json!({
                        "kind": "decision_card_updated",
                        "revision": rev,
                        "botId": bot_id,
                        "card": card,
                        "bot": bot_summary_to_json(&bot),
                    }),
                );
            }
            let rev = self.next_revision();
            self.emit_event(
                "turn_finished",
                rev,
                Some(bot_id),
                &serde_json::json!({
                    "kind": "turn_finished",
                    "revision": rev,
                    "botId": bot_id,
                    "turnId": turn_id,
                    "status": "stopped",
                    "bot": bot_summary_to_json(&bot),
                }),
            );
            self.emit_bots_updated();
        }
        if let Some(n) = notify {
            n.notify_waiters();
        }
    }

    fn finish_failed(
        &self,
        bot_id: &str,
        turn_id: &str,
        started_at: i64,
        retry_item_id: Option<&str>,
        failure: ProviderFailure,
    ) {
        let finished_at = SystemClock.now().0;
        let duration_ms = (finished_at - started_at).max(0);
        let (activities, notify) = {
            let mut guard = self.active_turns.lock_unpoisoned();
            if let Some(st) = guard.get_mut(bot_id)
                && st.turn_id == turn_id
            {
                st.finished = true;
                let acts = st.activities.clone();
                let n = Arc::clone(&st.done_notify);
                guard.remove(bot_id);
                (acts, Some(n))
            } else {
                (Vec::new(), None)
            }
        };

        let opens_card = !matches!(
            failure.failure_code.as_str(),
            "limit_reached" | "invalid_key" | "out_of_credit"
        );
        let card_payload = if opens_card {
            let tail: Vec<String> = failure
                .output_tail
                .iter()
                .map(|line| clip_str(line, MAX_TAIL_LINE_CHARS))
                .collect();
            let title = format!(
                "{} stopped before answering",
                failure.agent_name.as_deref().unwrap_or("The Bot model")
            );
            let mut p = serde_json::json!({
                "title": title,
                "summary": clip_str(&failure.summary, MAX_SUMMARY_CHARS),
                "meta": "Turn ended",
                "tried": [],
                "cause": "model",
                "turnId": turn_id,
                "failureCode": failure.failure_code,
            });
            if let Some(obj) = p.as_object_mut() {
                if let Some(item_id) = retry_item_id {
                    obj.insert("retryItemId".to_owned(), Value::String(item_id.to_owned()));
                }
                if let Some(ref label) = failure.agent_label {
                    obj.insert("agentLabel".to_owned(), Value::String(label.clone()));
                }
                if !tail.is_empty() {
                    obj.insert("outputTail".to_owned(), Value::from(tail));
                }
            }
            Some(p)
        } else {
            None
        };

        if let Ok(Some((items, card, bot))) = self.turn_store.settle_turn_failed(
            bot_id,
            turn_id,
            &activities,
            duration_ms,
            card_payload,
            finished_at,
        ) {
            for item in items {
                let rev = self.next_revision();
                self.emit_event(
                    "conversation_item",
                    rev,
                    Some(bot_id),
                    &serde_json::json!({
                        "kind": "conversation_item",
                        "revision": rev,
                        "botId": bot_id,
                        "item": bot_item_to_json(&item),
                    }),
                );
            }
            if let Some(card) = card {
                let rev = self.next_revision();
                self.emit_event(
                    "decision_card_updated",
                    rev,
                    Some(bot_id),
                    &serde_json::json!({
                        "kind": "decision_card_updated",
                        "revision": rev,
                        "botId": bot_id,
                        "card": card,
                        "bot": bot_summary_to_json(&bot),
                    }),
                );
            }
            let rev = self.next_revision();
            self.emit_event(
                "turn_finished",
                rev,
                Some(bot_id),
                &serde_json::json!({
                    "kind": "turn_finished",
                    "revision": rev,
                    "botId": bot_id,
                    "turnId": turn_id,
                    "status": "failed",
                    "bot": bot_summary_to_json(&bot),
                }),
            );
            self.emit_bots_updated();
        }
        if let Some(n) = notify {
            n.notify_waiters();
        }
    }

    fn load_documents(&self, bot: &BotSummary) -> Result<Vec<BotDocument>, Trailer> {
        let soul = self
            .files
            .read_document(&bot.id, "soul")
            .map_err(internal_err)?
            .unwrap_or_default();
        let memory = self
            .files
            .read_document(&bot.id, "memory")
            .map_err(internal_err)?
            .unwrap_or_default();
        Ok(vec![
            BotDocument {
                kind: "soul".to_owned(),
                file_name: "SOUL.md".to_owned(),
                content: soul,
                updated_at: bot.soul_updated_at,
                updated_by: bot.soul_updated_by.clone(),
            },
            BotDocument {
                kind: "memory".to_owned(),
                file_name: "MEMORY.md".to_owned(),
                content: memory,
                updated_at: bot.memory_updated_at,
                updated_by: bot.memory_updated_by.clone(),
            },
        ])
    }
}

// ---- JSON Projection Helpers Matching `@sigo/bots/contract` ----

pub fn bot_summary_to_json(bot: &BotSummary) -> Value {
    let guardrails: Vec<Value> = bot
        .guardrails
        .iter()
        .map(|g| {
            let mut obj = serde_json::json!({
                "id": g.id,
                "label": g.label,
                "description": g.description,
                "enabled": g.enabled,
                "nonDelegable": g.non_delegable,
            });
            if let Some(m) = obj.as_object_mut() {
                if g.has_max_duration_ms {
                    m.insert("maxDurationMs".to_owned(), Value::from(g.max_duration_ms));
                }
                if !g.pattern.is_empty() {
                    m.insert("pattern".to_owned(), Value::String(g.pattern.clone()));
                }
            }
            obj
        })
        .collect();
    serde_json::json!({
        "id": bot.id,
        "environmentId": bot.environment_id,
        "name": bot.name,
        "preset": bot.preset,
        "avatar": {
            "seed": bot.avatar.as_ref().map_or(1, |a| a.seed),
            "tone": bot.avatar.as_ref().map_or(1, |a| a.tone),
        },
        "responsibility": bot.responsibility,
        "runtime": bot.runtime,
        "agentDriver": bot.agent_driver,
        "status": bot.status,
        "createdAt": bot.created_at,
        "updatedAt": bot.updated_at,
        "lastActivityAt": bot.last_activity_at,
        "lastMessagePreview": bot.last_message_preview,
        "lastMessageSeq": bot.last_message_seq,
        "readSeq": bot.read_seq,
        "unread": bot.unread,
        "needsYouCount": bot.needs_you_count,
        "inProgressCount": bot.in_progress_count,
        "pausedAt": if bot.has_paused_at { Value::from(bot.paused_at) } else { Value::Null },
        "soulUpdatedAt": bot.soul_updated_at,
        "soulUpdatedBy": bot.soul_updated_by,
        "memoryUpdatedAt": bot.memory_updated_at,
        "memoryUpdatedBy": bot.memory_updated_by,
        "memoryNoteCount": bot.memory_note_count,
        "autonomyLevel": bot.autonomy_level,
        "guardrails": guardrails,
    })
}

pub fn bot_document_to_json(doc: &BotDocument) -> Value {
    serde_json::json!({
        "kind": doc.kind,
        "fileName": doc.file_name,
        "content": doc.content,
        "updatedAt": doc.updated_at,
        "updatedBy": doc.updated_by,
    })
}

pub fn bot_item_to_json(item: &BotConversationItem) -> Value {
    let mut obj = serde_json::from_str::<Value>(&item.payload_json)
        .ok()
        .filter(Value::is_object)
        .unwrap_or_else(|| serde_json::json!({ "kind": item.kind }));
    if let Some(map) = obj.as_object_mut() {
        map.insert("kind".to_owned(), Value::String(item.kind.clone()));
        map.insert("id".to_owned(), Value::String(item.id.clone()));
        map.insert("botId".to_owned(), Value::String(item.bot_id.clone()));
        map.insert("seq".to_owned(), Value::from(item.seq));
        map.insert("createdAt".to_owned(), Value::from(item.created_at));
        if !item.turn_id.is_empty() && !map.contains_key("turnId") {
            map.insert("turnId".to_owned(), Value::String(item.turn_id.clone()));
        }
    }
    obj
}

pub fn model_readiness_to_json(r: &ModelReadiness) -> Value {
    let fix = r.fix.as_ref().map(|f| match f.kind.as_str() {
        "install" => {
            let mut m = serde_json::json!({
                "kind": "install",
                "codingPlan": f.coding_plan,
                "guideUrl": f.guide_url,
            });
            if !f.command.is_empty()
                && let Some(obj) = m.as_object_mut()
            {
                obj.insert("command".to_owned(), Value::String(f.command.clone()));
            }
            m
        }
        "sign_in" => serde_json::json!({
            "kind": "sign_in",
            "codingPlan": f.coding_plan,
            "command": f.command,
        }),
        "wait_for_reset" => serde_json::json!({
            "kind": "wait_for_reset",
            "resetsAt": if f.has_resets_at { Value::from(f.resets_at) } else { Value::Null },
        }),
        "replace_key" => {
            let mut m = serde_json::json!({ "kind": "replace_key" });
            if !f.credential_id.is_empty()
                && let Some(obj) = m.as_object_mut()
            {
                obj.insert(
                    "credentialId".to_owned(),
                    Value::String(f.credential_id.clone()),
                );
            }
            m
        }
        "add_credit" => {
            let mut m = serde_json::json!({ "kind": "add_credit" });
            if let Some(obj) = m.as_object_mut() {
                if !f.credential_id.is_empty() {
                    obj.insert(
                        "credentialId".to_owned(),
                        Value::String(f.credential_id.clone()),
                    );
                }
                if !f.provider_name.is_empty() {
                    obj.insert(
                        "providerName".to_owned(),
                        Value::String(f.provider_name.clone()),
                    );
                }
                if !f.billing_url.is_empty() {
                    obj.insert(
                        "billingUrl".to_owned(),
                        Value::String(f.billing_url.clone()),
                    );
                }
            }
            m
        }
        _ => serde_json::json!({ "kind": "open_model_settings" }),
    });

    let mut out = serde_json::json!({
        "state": r.state,
        "fix": fix,
        "checkedAt": if r.has_checked_at { Value::from(r.checked_at) } else { Value::Null },
    });
    if let Some(obj) = out.as_object_mut() {
        if !r.coding_plan.is_empty() {
            obj.insert(
                "codingPlan".to_owned(),
                Value::String(r.coding_plan.clone()),
            );
        }
        if !r.credential_id.is_empty() {
            obj.insert(
                "credentialId".to_owned(),
                Value::String(r.credential_id.clone()),
            );
        }
    }
    out
}

fn default_model_id_for_cli(_cli_kind: &str) -> &'static str {
    CODING_PLAN_DEFAULT_MODEL_ID
}

fn short_hex_12() -> String {
    let mut buf = Uuid::encode_buffer();
    let hex = Uuid::new_v4().simple().encode_lower(&mut buf);
    hex[..12].to_owned()
}

fn clip_str(text: &str, max_chars: usize) -> String {
    if text.chars().count() <= max_chars {
        return text.to_owned();
    }
    let prefix: String = text.chars().take(max_chars.saturating_sub(1)).collect();
    format!("{prefix}\u{2026}")
}

fn invalid_request(message: impl Into<String>) -> Trailer {
    Trailer::error(StatusCode::InvalidArgument, codes::INVALID_REQUEST, message)
}

fn bot_not_found() -> Trailer {
    Trailer::error(StatusCode::NotFound, codes::BOT_NOT_FOUND, "Bot not found.")
}

fn internal_err(err: impl std::fmt::Display) -> Trailer {
    Trailer::error(StatusCode::Internal, "", err.to_string())
}

#[derive(Debug, Clone)]
enum McpToolRoute {
    FirstParty {
        connection_id: String,
    },
    RemoteMcpDirect {
        connection_id: String,
        remote_tool_name: String,
    },
    RemoteMcpGeneric,
}

#[derive(Debug, Clone, Default)]
struct McpToolRouting {
    routes: HashMap<String, McpToolRoute>,
}

struct TurnMcpToolExecutor {
    engine: TurnEngine,
    bot_id: String,
    turn_id: String,
    routing: McpToolRouting,
}

impl McpToolExecutor for TurnMcpToolExecutor {
    fn execute<'a>(
        &'a self,
        call_id: &'a str,
        name: &'a str,
        arguments: Value,
    ) -> BoxMcpToolFuture<'a> {
        let engine = self.engine.clone();
        let bot_id = self.bot_id.clone();
        let turn_id = self.turn_id.clone();
        let call_id = call_id.to_owned();
        let name = name.to_owned();
        let routing = self.routing.clone();
        Box::pin(async move {
            engine
                .execute_mcp_bridge_tool(&bot_id, &turn_id, &call_id, &name, arguments, &routing)
                .await
        })
    }
}

fn is_session_resume_failure(failure: &ProviderFailure) -> bool {
    if is_session_resume_error_text(&failure.summary) {
        return true;
    }
    failure
        .output_tail
        .iter()
        .any(|line| is_session_resume_error_text(line))
}

fn compaction_trigger_tokens() -> usize {
    std::env::var("SIGO_COMPACTION_TRIGGER_TOKENS")
        .ok()
        .and_then(|v| v.trim().parse::<usize>().ok())
        .filter(|&v| v > 0)
        .unwrap_or(COMPACTION_TRIGGER_TOKENS)
}
