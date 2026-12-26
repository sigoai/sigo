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

pub(crate) mod adapters;
pub(crate) mod compaction;
mod execution;
mod lifecycle;
pub(crate) mod provider;
mod rpc;
mod state_machine;
pub(crate) mod store;
mod supervisor;
pub(crate) mod taint;
pub(crate) mod tools;

pub use supervisor::TurnSupervisor;

use std::collections::{HashMap, HashSet};
use std::io;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::Value;
use sigo_protocol::bots::v1::{
    AnswerDecisionCardRequest, AnswerDecisionCardResponse, BotConversationItem, BotDocument,
    BotSummary, CompactBotContextRequest, CompactBotContextResponse, MarkBotReadRequest,
    MarkBotReadResponse, ReplyDecisionCardRequest, ReplyDecisionCardResponse,
    SendBotMessageRequest, SendBotMessageResponse, StartCleanBotContextRequest,
    StartCleanBotContextResponse, StopBotTurnRequest, StopBotTurnResponse,
};
use sigo_protocol::connectors::v1::{ExecuteConnectorToolRequest, ExecuteConnectorToolResponse};
use sigo_protocol::model_access::v1::ModelReadiness;
use sigo_rpc::{StatusCode, Trailer};
use sigo_store::StoreError;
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
use self::adapters::mcp_bridge::{BoxMcpToolFuture, McpToolCallResult, McpToolExecutor};
use self::compaction::{CompactionMirrorRecord, estimate_tokens, render_compaction_mirror_section};
use self::provider::{
    BrainMessage, BrainToolSpec, ModelToolCall, ProviderFailure, ProviderInvokeRequest,
    ProviderStepOutcome, ProviderStreamEvent, ResolvedBrainTarget, invoke_brain_provider,
};
pub(crate) use self::store::EarlierTurn;
use self::store::{
    AnswerCardOutcome, CliCursorRecord, CliCursorResolution, DecisionCardView,
    InsertQuietTurnInput, InsertUserTurnInput, JUDGE_TURN_KIND, ParkTurnDecisionInput,
    QuietTurnOutcome, ResumedParkedTurn, StartupRecoveryReport, ToolExecutionResult,
    ToolIdempotencyRecord, TurnRecord, TurnStore, WAKE_TURN_KIND, compute_cli_cursor_prefix_hash,
};
pub(crate) use self::store::{WAKE_TURNS, wake_operation};
use self::taint::{
    ToolEffect, canonical_json, compute_intent_hash, compute_tool_args_hash, wrap_untrusted_content,
};
use self::tools::{
    builtin_tool_specs, execute_builtin_tool, tool_effect_for_name, wait_at_barrier,
};
use sigo_connectors::{BotConnectorToolRoute, ConnectorsError};
use sigo_model_access::{ModelTargetError, ResolvedModelTarget};
use sigo_routines::{AutomationError, scrub_webhook_tokens};
use sigo_types::id::BotId;

use crate::config::{ConnectorsPort, ModelAccessPort, RoutinesPort, SkillsPort};
use crate::core::BotCore;
use crate::foreman::AttemptTerminalsPort;
use crate::local_tasks::LocalTaskWork;
use crate::presets::{BOT_CONVERSATION_PROTOCOL_VERSION, is_valid_bot_id, truncate_preview};
use crate::tasks::list_bot_tasks_for_snapshot;

/// Reason a Bot has no usable model. The text is stored as the turn's failure summary.
#[derive(Debug, Error)]
enum BrainTargetError {
    #[error("Model access is not configured on this Runtime.")]
    ModelAccessUnavailable,
    #[error(transparent)]
    Target(#[from] ModelTargetError),
}

/// Failure while reading or compacting the context a turn sends to its model.
#[derive(Debug, Error)]
pub(crate) enum TurnContextError {
    #[error(transparent)]
    Document(#[from] io::Error),
    #[error(transparent)]
    Store(#[from] StoreError),
    #[error(transparent)]
    Task(#[from] JoinError),
    #[error(transparent)]
    Machine(#[from] crate::turn_machine::TurnError),
}

impl IntoDomainError for TurnContextError {
    fn into_domain_error(self) -> DomainError {
        // RPC clients receive these failures without a domain code.
        DomainError::new(ErrorKind::Internal, "", self.to_string())
    }
}

/// A tool call that ended without a saved result. The text is shown to the user or the model.
#[derive(Debug, Error)]
enum ToolRunError {
    #[error("\"{tool}\" did not run because Sigo could not record it first: {reason}")]
    NotRun {
        tool: String,
        reason: TurnContextError,
    },
    #[error(
        "\"{tool}\" ran, but Sigo could not save its result: {reason}. Check whether it completed before you retry."
    )]
    ResultNotSaved {
        tool: String,
        reason: TurnContextError,
    },
}

/// The Coding plan session a finished turn leaves behind, and the context it was built from.
struct FinishedCliSession<'a> {
    adapter: &'a str,
    model_id: &'a str,
    cli_session_id: String,
    compaction_epoch: u32,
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
}

/// Shared durable turn engine coordinated with `BotsServiceState` via constructor-wired Ports.
#[derive(Clone)]
pub struct TurnEngine {
    pub(crate) core: Arc<BotCore>,
    ports: TurnEnginePorts,
    supervisor: TurnSupervisor,
    published_readiness: Arc<Mutex<HashMap<String, String>>>,
    active_turns_token: CancellationToken,
}

impl TurnEngine {
    pub(crate) fn new(
        core: Arc<BotCore>,
        ports: TurnEnginePorts,
        supervisor: TurnSupervisor,
        active_turns_token: CancellationToken,
    ) -> Self {
        let engine = Self {
            core,
            ports,
            supervisor,
            published_readiness: Arc::new(Mutex::new(HashMap::new())),
            active_turns_token,
        };
        let computer_name = engine
            .core
            .environment_name
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or("this computer");
        if let Ok(report) = engine
            .core
            .turn_store
            .reconcile_on_startup(engine.core.now_ms(), computer_name)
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
        &self.core.turn_store
    }

    pub(crate) fn shutdown(&self) {
        self.supervisor.shutdown();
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

    fn load_documents(&self, bot: &BotSummary) -> Result<Vec<BotDocument>, Trailer> {
        let soul = self
            .core
            .files
            .read_document(&bot.id, "soul")
            .map_err(internal_err)?
            .unwrap_or_default();
        let memory = self
            .core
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

pub(crate) fn bot_document_to_json(doc: &BotDocument) -> Value {
    serde_json::json!({
        "kind": doc.kind,
        "fileName": doc.file_name,
        "content": doc.content,
        "updatedAt": doc.updated_at,
        "updatedBy": doc.updated_by,
    })
}

pub(crate) fn bot_item_to_json(item: &BotConversationItem) -> Value {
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

pub(crate) fn model_readiness_to_json(r: &ModelReadiness) -> Value {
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
        effect: ToolEffect,
    },
    RemoteMcpDirect {
        connection_id: String,
        remote_tool_name: String,
        effect: ToolEffect,
    },
    RemoteMcpGeneric,
}

#[derive(Debug, Clone, Default)]
struct McpToolRouting {
    routes: HashMap<String, McpToolRoute>,
}

/// One connector action, resolved from the tool name and arguments the model sent.
struct ConnectorCall {
    call_id: String,
    connection_id: String,
    tool_name: String,
    effect: ToolEffect,
    args: Value,
}

/// Why a connector tool the model named cannot be called. The text goes back to the model.
#[derive(Debug, Error)]
enum ConnectorCallError {
    #[error("Connector runtime is unavailable for tool \"{0}\".")]
    RuntimeUnavailable(String),
    #[error("Tool \"{0}\" is not declared for this Bot.")]
    NotDeclared(String),
    #[error("mcp_call_tool requires a non-empty {0}.")]
    MissingArgument(&'static str),
}

enum ConnectorOutcome {
    /// The action ran, or was refused for good.
    Finished(tools::ExecutedToolOutcome),
    /// Nothing ran; the connector policy wants the user to decide first.
    NeedsApproval(ExecuteConnectorToolResponse),
}

struct TurnMcpToolExecutor {
    engine: TurnEngine,
    bot_id: String,
    turn_id: String,
    routing: McpToolRouting,
    /// Whether a call in this provider run parked the turn.
    parked: Arc<AsyncMutex<bool>>,
}

impl McpToolExecutor for TurnMcpToolExecutor {
    fn execute<'a>(
        &'a self,
        call_id: &'a str,
        name: &'a str,
        arguments: Value,
    ) -> BoxMcpToolFuture<'a> {
        let call = ModelToolCall {
            id: call_id.to_owned(),
            name: name.to_owned(),
            arguments,
        };
        Box::pin(self.engine.execute_mcp_bridge_tool(
            &self.bot_id,
            &self.turn_id,
            call,
            &self.routing,
            &self.parked,
        ))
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
