//! Durable Bot turn state machine and streaming engine for `sigo-bots` (ADR-0072, SIGO-864).
//!
//! Implements `docs/bot-durable-turn-state-machine.md`:
//! - Write-ahead SQLite WAL tool idempotency (`in_flight` -> `committed` / `uncertain`)
//! - Parked human Decision cards with CAS settlement and zero-lease idle exit
//! - Untrusted-content taint of the model context, carried across turns, crashes, approvals, and
//!   compaction until the user starts a clean context
//! - Atomic context compaction checkpoints with verbatim `ConstraintLedger` verification
//! - Real-time multi-subscriber `StreamBots` fan-out (`part_started`, `part_delta`, `part_completed`,
//!   `conversation_item`, `decision_card_updated`, `model_readiness_updated`, `turn_finished`).
use sigo_types::id::{BotId, CliSessionId, ModelId, ToolCallId, TurnId};

pub(crate) mod adapters;
pub(crate) mod compaction;
mod connection_waits;
mod connector_calls;
mod conversation_tools;
mod conversations;
mod decisions;
mod direct_reply;
pub use direct_reply::{DirectReply, FailureCause, TurnFailure};
mod attachment_text;
mod execution;
mod http_tools;
pub(crate) mod joining;
mod lifecycle;
mod live_text;
mod memory_tool;
mod messaging;
mod new_bot;
mod owner_messages;
pub use owner_messages::{
    ChatMessage, ChatTarget, DecisionEvents, DecisionOpened, FinishedTurn, MessageSource,
    OutsideError, OutsideMessage, OutsideReply, OwnerMessages, ProposalLine, QuestionAccess,
};
mod progress;
mod proposals;
pub(crate) use proposals::{proposal_title, record_proposal_lines};
pub(crate) mod provider;
mod questions;
mod quiet_turns;
pub(crate) mod reply;
pub(crate) mod request_images;
pub use reply::Overheard;
pub(crate) use reply::TurnReply;
mod rpc;
mod side_changes;
mod state_machine;
pub(crate) mod store;
mod supervisor;
mod system_prompt;
pub(crate) mod taint;
pub(crate) mod tools;
mod waiting;

pub use lifecycle::TurnSnapshotError;
pub use supervisor::TurnSupervisor;

use std::collections::HashMap;
use std::io;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use crate::records::{BotConversationItem, BotDocument, BotSummary};
use serde_json::Value;
use sigo_connectors::{
    ConnectorApproval, ConnectorToolInput, ConnectorToolResult, ConversationKind, MissingAccess,
    ToolSearch,
};
use sigo_model_access::{ModelReadiness, ModelReadinessFix};
use sigo_store::StoreError;
use sigo_types::BoxFuture;
use sigo_types::error::codes;
use sigo_types::error::{DomainError, ErrorKind, IntoDomainError};
use sigo_types::sync::MutexExt;
use sigo_types::time::UnixMs;
use thiserror::Error;
use tokio::sync::{Mutex as AsyncMutex, broadcast, mpsc, watch};
use tokio::task::JoinError;
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

use self::adapters::is_session_resume_error_text;
use self::adapters::mcp_bridge::{McpToolCallResult, McpToolExecutor};
use self::compaction::{CompactionMirrorRecord, estimate_tokens, render_compaction_mirror_section};
use self::provider::{
    BrainMessage, BrainToolSpec, FailureCode, ModelToolCall, ProviderFailure,
    ProviderInvokeRequest, ProviderStepOutcome, ProviderStreamEvent, ResolvedBrainTarget,
    invoke_brain_provider,
};
pub(crate) use self::store::EarlierTurn;
use self::store::{
    AnswerCardOutcome, CliCursorRecord, CliCursorResolution, DecisionCardView,
    InsertQuietTurnInput, InsertUserTurnInput, JUDGE_TURN_KIND, ParkTurnDecisionInput,
    QuietTurnOutcome, StartupRecoveryReport, ToolExecutionResult, ToolIdempotencyRecord,
    TurnRecord, TurnStore, WAKE_TURN_KIND, compute_cli_cursor_prefix_hash,
};
pub(crate) use self::store::{WAKE_TURNS, wake_operation};
use self::taint::{
    ToolEffect, canonical_json, compute_intent_hash, compute_tool_args_hash, wrap_untrusted_content,
};
use self::tools::{
    builtin_tool_specs, execute_builtin_tool, tool_effect_for_name, wait_at_barrier,
};
use sigo_model_access::{ModelTargetError, ResolvedModelTarget};
use sigo_routines::{AutomationError, scrub_webhook_tokens};

use crate::BOT_CONVERSATION_PROTOCOL_VERSION;
use crate::attachments::AttachmentError;
use crate::config::{ConnectorsPort, ModelAccessPort, RoutinesPort, SkillsPort};
use crate::core::BotCore;
use crate::foreman::AttemptTerminalsPort;
use crate::local_tasks::LocalTaskWork;
use crate::presets::truncate_preview;

/// Reason a Bot has no usable model. The text is stored as the turn's failure summary.
#[derive(Debug, Error)]
enum BrainTargetError {
    #[error("Model access is not configured on this Runtime.")]
    ModelAccessUnavailable,
    #[error("{0}")]
    Target(#[from] ModelTargetError),
    #[error(transparent)]
    Outside(#[from] OutsideError),
}

/// Failure while reading or compacting the context a turn sends to its model.
#[derive(Debug, Error)]
pub(crate) enum TurnContextError {
    /// The plan or the key of the model needs the owner first.
    #[error("{}", .0.summary)]
    Model(Box<ProviderFailure>),
    #[error("The older messages could not be summed up. Nothing was deleted. Try again.")]
    SummaryFailed,
    #[error(
        "The older messages could not be summed up, so there is no room for a new one. Nothing was deleted. Try again, or start fresh."
    )]
    Full,
    #[error("Stopped.")]
    Stopped,
    #[error("{0}")]
    Document(#[from] io::Error),
    #[error("{0}")]
    Memory(#[from] crate::memory::MemoryError),
    #[error("{0}")]
    Store(#[from] StoreError),
    #[error("{0}")]
    Task(#[from] JoinError),
    #[error("{0}")]
    Machine(#[from] crate::turn_machine::TurnError),
    #[error("{0}")]
    Connectors(#[from] sigo_connectors::ConnectorsError),
}

impl IntoDomainError for TurnContextError {
    fn into_domain_error(self) -> DomainError {
        // RPC clients receive these failures without a domain code.
        DomainError::new(ErrorKind::Internal, "", self.to_string())
    }
}

/// A turn command rejected before it could complete.
#[derive(Debug, Error)]
enum TurnCommandError {
    #[error("Waiting for a free Bot turn.")]
    AtCapacity,
    #[error("Bot not found.")]
    BotNotFound,
    #[error("Invalid AnswerDecisionCardRequest.")]
    InvalidAnswer,
    #[error("Expected the owner's conversation for this Bot.")]
    WrongConversation,
    #[error(
        "Choose an API model for this Bot. The current model is not verified for Outside conversations."
    )]
    ModelNotIsolated,
    #[error("{}", crate::error::CONVERSATION_GONE)]
    ConversationNotFound,
    /// Only a Side conversation is renamed, archived or deleted by its owner.
    #[error("{this_is} cannot be {asked}. Choose a Side conversation.")]
    NotSide {
        asked: &'static str,
        this_is: &'static str,
    },
    #[error("Decision card not found.")]
    DecisionNotFound,
    #[error("Bot \"{0}\" is paused.")]
    BotPaused(String),
    #[error(
        "The Bot is still answering or waiting for a decision. Stop the turn or answer the card first."
    )]
    TurnActive(#[source] crate::turn_machine::TurnError),
    #[error("{0}")]
    ModelNotReady(#[from] ModelNotReady),
    #[error("{0}")]
    Attachment(#[from] AttachmentError),
    #[error("{0}")]
    Store(#[from] StoreError),
    #[error("{0}")]
    Id(#[from] sigo_types::id::IdError),
    #[error("{0}")]
    Context(#[from] TurnContextError),
}

impl store::UserTurnAdmission {
    fn accepted(self) -> Result<store::InsertUserTurnOutcome, TurnCommandError> {
        match self {
            Self::Accepted(outcome) => Ok(*outcome),
            Self::AtCapacity => Err(TurnCommandError::AtCapacity),
            Self::Paused(name) => Err(TurnCommandError::BotPaused(name)),
            Self::Unavailable => Err(TurnCommandError::BotNotFound),
            Self::WrongConversation => Err(TurnCommandError::WrongConversation),
            Self::DeletedConversation => Err(TurnCommandError::ConversationNotFound),
            Self::UnknownAttachment => Err(AttachmentError::NotFound.into()),
        }
    }
}

impl IntoDomainError for TurnCommandError {
    fn into_domain_error(self) -> DomainError {
        let (kind, code) = match self {
            Self::BotNotFound => (ErrorKind::NotFound, codes::BOT_NOT_FOUND),
            Self::ModelNotIsolated => (ErrorKind::FailedPrecondition, codes::MODEL_NOT_READY),
            Self::InvalidAnswer | Self::WrongConversation => {
                (ErrorKind::InvalidArgument, codes::INVALID_REQUEST)
            }
            Self::ConversationNotFound => (ErrorKind::NotFound, codes::BOT_CONVERSATION_NOT_FOUND),
            Self::NotSide { .. } => (
                ErrorKind::FailedPrecondition,
                codes::BOT_CONVERSATION_NOT_SIDE,
            ),
            Self::DecisionNotFound => (ErrorKind::NotFound, codes::DECISION_NOT_FOUND),
            Self::BotPaused(_) => (ErrorKind::FailedPrecondition, codes::BOT_PAUSED),
            Self::AtCapacity | Self::TurnActive(_) => {
                (ErrorKind::FailedPrecondition, codes::BOT_TURN_ACTIVE)
            }
            Self::ModelNotReady(error) => return error.into_domain_error(),
            Self::Attachment(error) => return error.into_domain_error(),
            Self::Store(_) | Self::Id(_) | Self::Context(_) => (ErrorKind::Internal, ""),
        };
        DomainError::new(kind, code, self.to_string())
    }
}

#[derive(Debug, Error)]
#[error("{name} cannot answer until its model is ready.")]
struct ModelNotReady {
    name: String,
    readiness: Box<ModelReadiness>,
}

impl IntoDomainError for ModelNotReady {
    fn into_domain_error(self) -> DomainError {
        let mut error = DomainError::new(
            ErrorKind::FailedPrecondition,
            codes::MODEL_NOT_READY,
            self.to_string(),
        );
        if let Ok(raw) = serde_json::to_string(&model_readiness_to_json(&self.readiness)) {
            error = error.with_detail("model_readiness", raw);
        }
        error.with_detail("http_status", "412")
    }
}

/// A tool call that ended without a saved result. The text is shown to the user or the model.
#[derive(Debug, Error)]
enum ToolRunError {
    #[error("{service} is unavailable to this Bot.")]
    RoutineConnection { service: String, started_at: i64 },
    #[error("\"{tool}\" did not run because Sigo could not record it first: {reason}")]
    NotRun {
        tool: String,
        #[source]
        reason: TurnContextError,
    },
    #[error(
        "\"{tool}\" ran, but Sigo could not save its result: {reason}. Check whether it completed before you retry."
    )]
    ResultNotSaved {
        tool: String,
        #[source]
        reason: TurnContextError,
    },
}

/// The Coding plan session a finished turn leaves behind, and the context it was built from.
struct FinishedCliSession<'a> {
    target: &'a ResolvedBrainTarget,
    adapter: &'a str,
    model_id: &'a ModelId,
    cli_session_id: CliSessionId,
    compaction_epoch: u32,
    pictures: crate::attachments::PicturesSeen,
    tools: &'a [BrainToolSpec],
    /// What the session knows of the memory. Of a change that came during the turn it does not.
    memory: crate::memory::HeldMemory,
}

impl FinishedCliSession<'_> {
    fn basis<'b>(&'b self, system_prompt: &'b str) -> store::CliSessionBasis<'b> {
        store::CliSessionBasis {
            adapter: self.adapter,
            model_id: self.model_id,
            system_prompt,
            tools: self.tools,
        }
    }
}

/// What came of waking a Bot.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum WakeTurn {
    Started,
    /// The same wake-up started its turn earlier.
    StartedBefore(EarlierTurn),
    /// Another turn of the Bot runs.
    Busy,
    NoBot,
}

/// What the turn does after a tool call.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ToolCallFlow {
    Continue,
    /// The turn is `parked_decision` until its Decision card is answered.
    Parked,
}

/// A driver without a loop of its own takes one step for each round of tool calls.
const MAX_TOOL_STEPS_PER_TURN: usize = 32;
const COMPACTION_TRIGGER_TOKENS: usize = 64_000;
const RETRY_OPERATION_PREFIX: &str = "retry:";
const MAX_SUMMARY_CHARS: usize = 2000;
const MAX_TAIL_LINE_CHARS: usize = 400;

/// Broadcast stream event envelope delivered to `StreamBots` subscribers.
#[derive(Debug, Clone)]
pub struct StreamEventEnvelope {
    pub kind: String,
    pub revision: i64,
    pub bot_id: Option<BotId>,
    pub event_json: String,
}

/// Constructor-injected narrow Ports and fixed collaborators for [`TurnEngine`].
#[derive(Clone)]
pub(crate) struct TurnEnginePorts {
    pub model_access: Option<Arc<dyn ModelAccessPort>>,
    pub skills: Option<Arc<dyn SkillsPort>>,
    pub connectors: Option<Arc<dyn ConnectorsPort>>,
    pub routines: Option<Arc<dyn RoutinesPort>>,
    /// The Local Tasks, or the migration drift that keeps them closed.
    pub local_tasks: Result<LocalTaskWork, DomainError>,
    pub attempt_terminals: Option<Arc<dyn AttemptTerminalsPort>>,
    pub relay: Option<Arc<dyn sigo_service_client::RuntimeRelay>>,
}

/// Shared durable turn engine coordinated with `BotsServiceState` via constructor-wired Ports.
#[derive(Clone)]
pub struct TurnEngine {
    pub(crate) core: Arc<BotCore>,
    ports: TurnEnginePorts,
    supervisor: TurnSupervisor,
    finished: broadcast::Sender<FinishedTurn>,
    published_readiness: Arc<Mutex<HashMap<BotId, String>>>,
    active_turns_token: CancellationToken,
    /// Last provider measurement per conversation. After restart use the local estimate.
    prompt_usage: Arc<Mutex<HashMap<sigo_types::id::ConversationId, state_machine::LastRequest>>>,
    /// Held by whoever uses the CLI session of a conversation: its turn, or the preparation of the next one.
    sessions: Arc<Mutex<HashMap<sigo_types::id::ConversationId, std::sync::Weak<AsyncMutex<()>>>>>,
    /// Serializes the final reply with new messages in its conversation.
    admissions:
        Arc<Mutex<HashMap<sigo_types::id::ConversationId, std::sync::Weak<AsyncMutex<()>>>>>,
    /// Held while turns of a Bot go on after a wait for a connection.
    going_on: Arc<Mutex<HashMap<BotId, Arc<AsyncMutex<()>>>>>,
    /// Wakes the turn that runs in a conversation when a message of the owner waits for it.
    arrivals:
        Arc<Mutex<HashMap<sigo_types::id::ConversationId, std::sync::Weak<tokio::sync::Notify>>>>,
    overheard: Arc<reply::OverheardLines>,
    summaries: Arc<state_machine::Summaries>,
    /// Held while the turns of a Bot are brought in line with what holds it back.
    settling: Arc<Mutex<HashMap<BotId, std::sync::Weak<AsyncMutex<()>>>>>,
    /// Something that Sigo looks after by itself may wait now.
    look: Arc<tokio::sync::Notify>,
}

fn shared_lock<K: Clone + std::hash::Hash + Eq, L: Default>(
    locks: &Mutex<HashMap<K, std::sync::Weak<L>>>,
    key: &K,
) -> Arc<L> {
    let mut locks = locks.lock_unpoisoned();
    if let Some(lock) = locks.get(key).and_then(std::sync::Weak::upgrade) {
        return lock;
    }
    locks.retain(|_, lock| lock.strong_count() > 0);
    let lock = Arc::new(L::default());
    locks.insert(key.clone(), Arc::downgrade(&lock));
    lock
}

impl TurnEngine {
    pub(crate) async fn new(
        core: Arc<BotCore>,
        ports: TurnEnginePorts,
        supervisor: TurnSupervisor,
        active_turns_token: CancellationToken,
    ) -> Self {
        let engine = Self {
            core,
            ports,
            supervisor,
            finished: broadcast::channel(512).0,
            published_readiness: Arc::new(Mutex::new(HashMap::new())),
            active_turns_token,
            going_on: Arc::default(),
            arrivals: Arc::default(),
            overheard: Arc::default(),
            summaries: Arc::default(),
            settling: Arc::default(),
            look: Arc::default(),
            admissions: Arc::default(),
            sessions: Arc::default(),
            prompt_usage: Arc::default(),
        };
        if let Ok(report) = engine.run_startup_reconciliation().await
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
        engine.start_all_waiting().await;
        let looks = Box::pin(engine.clone().look_after_waits());
        let _ = engine.supervisor.spawn_task(looks).await;
        engine
    }

    fn admission(&self, conversation: &sigo_types::id::ConversationId) -> Arc<AsyncMutex<()>> {
        shared_lock(&self.admissions, conversation)
    }

    pub fn turn_store(&self) -> &TurnStore {
        &self.core.turn_store
    }

    pub(crate) fn shutdown(&self) {
        self.summaries.give_up(|_, _| true);
        self.supervisor.shutdown();
    }

    /// The Bot moves or is gone, so its summaries are of no use.
    pub(crate) fn give_up_summaries(&self, bot: &BotId) {
        self.summaries.give_up(|of, _| of == bot);
    }

    pub async fn wait_for_active_turns(&self) {
        self.supervisor.wait_empty().await;
    }

    /// Whether any Bot has an active turn; a turn that waits for a person is not active.
    pub fn watch_running(&self) -> watch::Receiver<bool> {
        self.supervisor.watch_running()
    }

    pub fn subscribe(&self) -> broadcast::Receiver<StreamEventEnvelope> {
        self.core.subscribe()
    }

    pub fn next_revision(&self) -> i64 {
        self.core.next_revision()
    }

    pub fn current_revision(&self) -> i64 {
        self.core.current_revision()
    }
}

// ---- JSON Projection Helpers Matching `@sigo/bots/contract` ----

pub(crate) fn bot_summary_to_json(bot: &BotSummary) -> Value {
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
            if let Some(pattern) = &g.pattern
                && let Some(m) = obj.as_object_mut()
            {
                m.insert("pattern".to_owned(), Value::String(pattern.clone()));
            }
            obj
        })
        .collect();
    serde_json::json!({
        "id": bot.id,
        "environmentId": bot.environment_id,
        "ownerConversationId": bot.owner_conversation_id,
        "ownerConversationScope": crate::OwnerScope::Main,
        "name": bot.name,
        "preset": bot.preset,
        "avatar": {
            "seed": bot.avatar.seed,
            "tone": bot.avatar.tone,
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
        "pausedAt": bot.paused_at,
        "soulUpdatedAt": bot.soul_updated_at,
        "soulUpdatedBy": bot.soul_updated_by,
        "memoryUpdatedAt": bot.memory_updated_at,
        "memoryUpdatedBy": bot.memory_updated_by,
        "memoryNoteCount": bot.memory_note_count,
        "autonomyLevel": bot.autonomy_level,
        "guardrails": guardrails,
    })
}

pub(crate) fn bot_document_to_json(doc: &BotDocument) -> Value {
    serde_json::json!({
        "kind": doc.kind,
        "fileName": doc.file_name,
        "content": doc.content,
        "updatedAt": doc.updated_at,
        "updatedBy": doc.updated_by,
        "undoableChanges": doc.undoable_changes,
        "undoneChanges": doc.undone_changes,
    })
}

pub(crate) fn bot_item_to_json(item: &BotConversationItem) -> Value {
    let mut obj = serde_json::from_str::<Value>(&item.payload_json)
        .ok()
        .filter(Value::is_object)
        .unwrap_or_else(|| serde_json::json!({ "kind": item.kind }));
    if let Some(map) = obj.as_object_mut() {
        map.insert("kind".to_owned(), Value::String(item.kind.clone()));
        map.insert("id".to_owned(), Value::String(item.id.to_string()));
        map.insert("botId".to_owned(), Value::String(item.bot_id.to_string()));
        map.insert(
            "conversationId".to_owned(),
            Value::String(item.conversation_id.to_string()),
        );
        map.insert("seq".to_owned(), Value::from(item.seq));
        map.insert("createdAt".to_owned(), Value::from(item.created_at));
        if let Some(turn_id) = &item.turn_id
            && !map.contains_key("turnId")
        {
            map.insert("turnId".to_owned(), Value::String(turn_id.to_string()));
        }
        if item.waits {
            map.insert("waits".to_owned(), Value::Bool(true));
        }
        if item.joining {
            map.insert("joining".to_owned(), Value::Bool(true));
        }
        if !item.attachments.is_empty() {
            map.insert(
                "attachments".to_owned(),
                serde_json::json!(item.attachments),
            );
        }
    }
    obj
}

pub(crate) fn model_readiness_to_json(r: &ModelReadiness) -> Value {
    let fix = r.fix.as_ref().map(|fix| match fix {
        ModelReadinessFix::Install {
            coding_plan,
            command,
            guide_url,
        } => {
            let mut result = serde_json::json!({
                "kind": "install", "codingPlan": coding_plan, "guideUrl": guide_url,
            });
            if !command.is_empty()
                && let Some(fields) = result.as_object_mut()
            {
                fields.insert("command".to_owned(), Value::String(command.clone()));
            }
            result
        }
        ModelReadinessFix::SignIn {
            coding_plan,
            command,
        } => serde_json::json!({
            "kind": "sign_in", "codingPlan": coding_plan, "command": command,
        }),
        ModelReadinessFix::WaitForReset { resets_at } => serde_json::json!({
            "kind": "wait_for_reset", "resetsAt": resets_at,
        }),
        ModelReadinessFix::ReplaceKey { credential_id } => {
            let mut result = serde_json::json!({ "kind": "replace_key" });
            if let Some(id) = credential_id
                && let Some(fields) = result.as_object_mut()
            {
                fields.insert("credentialId".to_owned(), Value::String(id.to_string()));
            }
            result
        }
        ModelReadinessFix::AddCredit {
            credential_id,
            provider_name,
            billing_url,
        } => {
            let mut result = serde_json::json!({ "kind": "add_credit" });
            if let Some(id) = credential_id
                && let Some(fields) = result.as_object_mut()
            {
                fields.insert("credentialId".to_owned(), Value::String(id.to_string()));
            }
            if !provider_name.is_empty()
                && let Some(fields) = result.as_object_mut()
            {
                fields.insert(
                    "providerName".to_owned(),
                    Value::String(provider_name.clone()),
                );
            }
            if !billing_url.is_empty()
                && let Some(fields) = result.as_object_mut()
            {
                fields.insert("billingUrl".to_owned(), Value::String(billing_url.clone()));
            }
            result
        }
        ModelReadinessFix::OpenModelSettings => {
            serde_json::json!({ "kind": "open_model_settings" })
        }
    });
    let mut result = serde_json::json!({ "state": r.state, "fix": fix, "checkedAt": r.checked_at });
    if !r.coding_plan.is_empty()
        && let Some(fields) = result.as_object_mut()
    {
        fields.insert(
            "codingPlan".to_owned(),
            Value::String(r.coding_plan.clone()),
        );
    }
    if let Some(id) = &r.credential_id
        && let Some(fields) = result.as_object_mut()
    {
        fields.insert("credentialId".to_owned(), Value::String(id.to_string()));
    }
    result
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

enum ConnectorOutcome {
    /// The action ran, or was refused for good.
    Finished(tools::ExecutedToolOutcome),
    /// Nothing ran; the connector policy wants the user to decide first.
    NeedsApproval(ConnectorApproval),
    /// Nothing ran; the owner has to connect the service first.
    NeedsConnection(MissingAccess),
}

struct TurnMcpToolExecutor {
    engine: TurnEngine,
    bot_id: BotId,
    turn_id: TurnId,
    /// Whether a call in this provider run parked the turn.
    parked: Arc<AsyncMutex<bool>>,
}

impl McpToolExecutor for TurnMcpToolExecutor {
    fn execute<'a>(
        &'a self,
        call_id: &'a ToolCallId,
        name: &'a str,
        arguments: Value,
    ) -> BoxFuture<'a, McpToolCallResult> {
        let call = ModelToolCall {
            id: call_id.to_owned(),
            name: name.to_owned(),
            arguments,
        };
        Box::pin(self.engine.execute_mcp_bridge_tool(
            &self.bot_id,
            &self.turn_id,
            call,
            &self.parked,
        ))
    }
}

fn is_session_resume_failure(failure: &ProviderFailure) -> bool {
    if failure.failure_code == FailureCode::SessionLost {
        return true;
    }
    if is_session_resume_error_text(&failure.summary) {
        return true;
    }
    failure
        .output_tail
        .iter()
        .any(|line| is_session_resume_error_text(line))
}

fn compaction_trigger_tokens(window: Option<usize>) -> usize {
    std::env::var("SIGO_COMPACTION_TRIGGER_TOKENS")
        .ok()
        .and_then(|v| v.trim().parse::<usize>().ok())
        .filter(|&v| v > 0)
        .or_else(|| window.map(|tokens| tokens / 2))
        .unwrap_or(COMPACTION_TRIGGER_TOKENS)
}
