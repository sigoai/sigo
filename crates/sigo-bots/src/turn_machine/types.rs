//! Zero-I/O pure state machine for durable Bot turns (ADR-0085 section 3.1,
//! `docs/bot-durable-turn-state-machine.md` sections 3-7).
//!
//! [`step`] maps `(TurnSnapshot, TurnEvent, UnixMs)` to the next snapshot plus the atomic
//! [`TurnEffect`] list the production store applies to SQLite WAL. [`reconcile_on_startup`] maps a
//! post-crash [`BotDurableState`] to the startup-recovery effects. The module performs no I/O,
//! reads no clock, and uses no randomness or UUIDs, so simulations are fully deterministic.

use std::sync::Arc;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use thiserror::Error;

use crate::approval_text::ApprovalTextTooLong;
pub use crate::turns::compaction::ConstraintCandidate;
pub(crate) use crate::turns::compaction::ConstraintLedgerEntry;
pub use crate::turns::taint::ToolEffect;

/// Durable lifecycle status of a Bot turn (`bot_turns.status`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TurnStatus {
    Running,
    ParkedDecision,
    Compacting,
    Done,
    Aborted,
    Failed,
    Interrupted,
    Unanswered,
}

impl TurnStatus {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Running => "running",
            Self::ParkedDecision => "parked_decision",
            Self::Compacting => "compacting",
            Self::Done => "done",
            Self::Aborted => "aborted",
            Self::Failed => "failed",
            Self::Interrupted => "interrupted",
            Self::Unanswered => "unanswered",
        }
    }

    pub fn from_str_lossy(raw: &str) -> Self {
        match raw {
            "running" => Self::Running,
            "parked_decision" => Self::ParkedDecision,
            "compacting" => Self::Compacting,
            "done" => Self::Done,
            "aborted" => Self::Aborted,
            "failed" => Self::Failed,
            "interrupted" => Self::Interrupted,
            _ => Self::Unanswered,
        }
    }

    /// Terminal states are immutable and always carry `finished_at`.
    pub const fn is_terminal(self) -> bool {
        matches!(
            self,
            Self::Done | Self::Aborted | Self::Failed | Self::Interrupted | Self::Unanswered
        )
    }

    /// Only `running` and `compacting` hold the active Runtime lease and pending durable work.
    pub const fn holds_lease(self) -> bool {
        matches!(self, Self::Running | Self::Compacting)
    }

    pub const fn has_pending_durable_work(self) -> bool {
        self.holds_lease()
    }
}

/// Durable idempotency status of a tool call (`bot_tool_idempotency.status`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ToolCallStatus {
    Parked,
    InFlight,
    Committed,
    Uncertain,
}

impl ToolCallStatus {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Parked => "parked",
            Self::InFlight => "in_flight",
            Self::Committed => "committed",
            Self::Uncertain => "uncertain",
        }
    }

    pub fn from_str_lossy(raw: &str) -> Self {
        match raw {
            "parked" => Self::Parked,
            "in_flight" => Self::InFlight,
            "committed" => Self::Committed,
            _ => Self::Uncertain,
        }
    }
}

/// Durable Decision card status (`bot_decision_cards.status`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CardStatus {
    Pending,
    Answered,
    Expired,
    Superseded,
}

impl CardStatus {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Pending => "pending",
            Self::Answered => "answered",
            Self::Expired => "expired",
            Self::Superseded => "superseded",
        }
    }

    pub fn from_str_lossy(raw: &str) -> Self {
        match raw {
            "pending" => Self::Pending,
            "answered" => Self::Answered,
            "expired" => Self::Expired,
            _ => Self::Superseded,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolExecutionResultState {
    pub text: String,
    #[serde(default)]
    pub is_error: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub details: Option<Value>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TurnState {
    #[serde(flatten)]
    pub origin: Arc<TurnOrigin>,
    #[serde(flatten)]
    pub progress: TurnProgress,
}

/// Immutable input shared by the snapshot and effects that can insert a turn.
#[derive(Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TurnOrigin {
    pub operation_id: String,
    pub kind: String,
    pub started_at: i64,
    pub prompt_text: Option<String>,
}

/// The columns that a lifecycle transition may update.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TurnProgress {
    pub id: String,
    pub bot_id: String,
    pub status: TurnStatus,
    pub tainted: bool,
    pub taint_source: Option<String>,
    pub finished_at: Option<i64>,
    pub steering_count: u32,
    pub parked_card_id: Option<String>,
    pub parked_call_id: Option<String>,
    pub updated_at: i64,
}

impl TurnProgress {
    pub(super) fn settle(&self, status: TurnStatus, now: i64) -> Self {
        Self {
            parked_card_id: None,
            parked_call_id: None,
            ..self.advance(status, now)
        }
    }

    pub(super) fn advance(&self, status: TurnStatus, now: i64) -> Self {
        Self {
            id: self.id.clone(),
            bot_id: self.bot_id.clone(),
            status,
            tainted: self.tainted,
            taint_source: self.taint_source.clone(),
            finished_at: status.is_terminal().then_some(now),
            steering_count: self.steering_count,
            parked_card_id: self.parked_card_id.clone(),
            parked_call_id: self.parked_call_id.clone(),
            updated_at: now,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ToolCallState {
    pub bot_id: String,
    pub call_id: String,
    pub turn_id: String,
    pub tool_name: String,
    pub effect: ToolEffect,
    pub args_json: String,
    pub args_hash: String,
    pub status: ToolCallStatus,
    pub result: Option<ToolExecutionResultState>,
    pub task_id: Option<String>,
    pub signal_key: Option<String>,
    pub card_id: Option<String>,
    pub tainted_at_call: bool,
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DecisionCardState {
    pub id: String,
    pub bot_id: String,
    pub kind: String,
    pub intent_hash: String,
    pub status: CardStatus,
    pub version: u32,
    pub payload: Value,
    pub answer: Option<Value>,
    pub answered_by: Option<String>,
    pub superseded_by: Option<String>,
    pub stale_reason: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
    pub expires_at: Option<i64>,
    pub settled_at: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CompactionMirrorState {
    pub bot_id: String,
    pub compaction_epoch: u32,
    pub summary: String,
    pub constraints: Vec<ConstraintLedgerEntry>,
    pub compacted_through_seq: u32,
    pub tainted: bool,
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CliCursorState {
    pub bot_id: String,
    pub adapter: String,
    pub compaction_epoch: u32,
    pub cli_session_id: String,
    pub synced_message_count: u32,
    pub prefix_hash: String,
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ConversationItemState {
    pub id: String,
    pub bot_id: String,
    pub seq: u32,
    pub kind: String,
    pub turn_id: Option<String>,
    pub payload: Value,
    pub created_at: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TurnMessageState {
    pub id: String,
    pub bot_id: String,
    pub turn_id: String,
    pub seq: u32,
    pub role: String,
    pub tool_name: Option<String>,
    pub tool_call_id: Option<String>,
    pub content: String,
    pub tainted: bool,
    pub created_at: i64,
}

/// Complete durable state of one Bot as seen by the pure turn state machine.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BotDurableState {
    pub bot_id: String,
    pub bot_name: String,
    pub computer_name: String,
    pub bot_active: bool,
    pub turns: Vec<TurnState>,
    pub tool_calls: Vec<ToolCallState>,
    pub cards: Vec<DecisionCardState>,
    pub compaction_mirror: Option<CompactionMirrorState>,
    pub cli_cursors: Vec<CliCursorState>,
    pub items: Vec<ConversationItemState>,
    pub turn_messages: Vec<TurnMessageState>,
    pub needs_you_count: u32,
}

/// Alias used by [`super::step`]: the snapshot is one Bot's complete durable state.
pub type TurnSnapshot = BotDurableState;

impl BotDurableState {
    /// `has_pending_durable_work` is true iff any turn is `running` or `compacting`.
    pub fn has_pending_durable_work(&self) -> bool {
        self.turns
            .iter()
            .any(|turn| turn.progress.status.has_pending_durable_work())
    }

    pub fn turn(&self, turn_id: &str) -> Option<&TurnState> {
        self.turns.iter().find(|turn| turn.progress.id == turn_id)
    }

    pub fn tool_call(&self, bot_id: &str, call_id: &str) -> Option<&ToolCallState> {
        self.tool_calls
            .iter()
            .find(|call| call.bot_id == bot_id && call.call_id == call_id)
    }

    pub fn card(&self, card_id: &str) -> Option<&DecisionCardState> {
        self.cards.iter().find(|card| card.id == card_id)
    }

    /// Whether the model context of the next step holds untrusted content.
    ///
    /// The context is the compaction checkpoint plus everything after it: a resumed CLI session
    /// still holds the raw tool output of those turns, and a replayed history holds what the model
    /// wrote after reading it. A turn that ended before the checkpoint counts through the
    /// checkpoint's own latch.
    pub fn context_tainted(&self) -> bool {
        let (checkpoint_seq, checkpoint_tainted) = self
            .compaction_mirror
            .as_ref()
            .map_or((0, false), |mirror| {
                (mirror.compacted_through_seq, mirror.tainted)
            });
        checkpoint_tainted
            || self.turns.iter().any(|turn| {
                turn.progress.tainted
                    && (!turn.progress.status.is_terminal()
                        || self.items.iter().any(|item| {
                            item.seq > checkpoint_seq
                                && item.turn_id.as_deref() == Some(turn.progress.id.as_str())
                        }))
            })
    }
}

/// A single deterministic turn event.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum TurnEvent {
    SendMessage {
        turn_id: String,
        operation_id: String,
        display_text: String,
        prompt_text: String,
        tainted: bool,
        taint_source: Option<String>,
    },
    SteerMessage {
        turn_id: String,
        operation_id: String,
        display_text: String,
        prompt_text: String,
        tainted: bool,
        taint_source: Option<String>,
    },
    ModelTextDelta {
        turn_id: String,
        text: String,
    },
    ToolCall {
        turn_id: String,
        call_id: String,
        tool_name: String,
        effect: ToolEffect,
        args: Value,
        approved_for_call: bool,
        expires_at: Option<i64>,
    },
    ToolCallCommitted {
        turn_id: String,
        call_id: String,
        tool_name: String,
        result: ToolExecutionResultState,
        tainted_output: bool,
    },
    AnswerDecision {
        card_id: String,
        expected_version: u32,
        answer: Value,
        answered_by: String,
    },
    AdvanceClock,
    CompactionRequired {
        turn_id: String,
    },
    CompactionCommit {
        turn_id: Option<String>,
        instructions: Option<String>,
        candidates: Vec<ConstraintCandidate>,
    },
    /// The user asked for an empty model context. The only event that ends context taint.
    StartCleanContext,
    ModelCompleted {
        turn_id: String,
        reply_text: String,
    },
    StopTurn {
        turn_id: String,
        partial_text: String,
    },
    ModelError {
        turn_id: String,
        failure_code: String,
        summary: String,
        retry_item_id: Option<String>,
    },
}

/// Atomic durable transition (or external tool execution boundary) emitted by the pure machine.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum TurnEffect {
    InsertUserTurn {
        turn: TurnState,
        item: ConversationItemState,
        turn_message: TurnMessageState,
        steered_turn_id: Option<String>,
        steered_tainted: bool,
        steered_taint_source: Option<String>,
        steered_at: i64,
    },
    ParkTurn {
        card: DecisionCardState,
        card_created: bool,
        card_item: Option<ConversationItemState>,
        tool_call: ToolCallState,
        turn: TurnState,
        now: i64,
    },
    RecordToolInFlight {
        tool_call: ToolCallState,
    },
    ExecuteTool {
        bot_id: String,
        turn_id: String,
        call_id: String,
        tool_name: String,
        effect: ToolEffect,
        args: Value,
        args_json: String,
        args_hash: String,
        tainted: bool,
    },
    CommitToolResult {
        tool_call: ToolCallState,
        taint_source: Option<String>,
        message: TurnMessageState,
        tainted_result: bool,
        now: i64,
    },
    RecordToolOutcomeUnknown {
        tool_call: ToolCallState,
        message: TurnMessageState,
    },
    ReplayToolResult {
        bot_id: String,
        call_id: String,
        tool_name: String,
        result: ToolExecutionResultState,
    },
    AnswerDecisionCard {
        card: DecisionCardState,
        parked_turn: Option<TurnProgress>,
        reject_tool_call: Option<ToolCallState>,
        tool_message: Option<TurnMessageState>,
        now: i64,
    },
    ExpireDecisionCard {
        card: DecisionCardState,
        parked_turn: Option<TurnProgress>,
        expired_tool_call: Option<ToolCallState>,
        now: i64,
    },
    SetTurnStatus {
        turn: TurnProgress,
    },
    CommitCompactionCheckpoint {
        record: CompactionMirrorState,
        active_turn: Option<TurnProgress>,
        delete_cursors_before_epoch: u32,
        now: i64,
    },
    /// Replaces the checkpoint with an empty, untainted one and drops every CLI session.
    StartCleanContext {
        record: CompactionMirrorState,
    },
    SettleTurnDone {
        turn: TurnProgress,
        items: Vec<ConversationItemState>,
        expired_cards: Vec<DecisionCardState>,
        now: i64,
    },
    SettleTurnAborted {
        turn: TurnProgress,
        items: Vec<ConversationItemState>,
        superseded_cards: Vec<DecisionCardState>,
        now: i64,
    },
    SettleTurnFailed {
        turn: TurnProgress,
        items: Vec<ConversationItemState>,
        error_card: Option<DecisionCardState>,
        card_created: bool,
        now: i64,
    },
    InterruptTurn {
        turn: TurnProgress,
        uncertain_tool_calls: Vec<ToolCallState>,
        error_card: Option<DecisionCardState>,
        card_created: bool,
        card_item: Option<ConversationItemState>,
        now: i64,
    },
    RecomputeNeedsYou {
        bot_id: String,
        now: i64,
    },
}

/// Rejected transition reasons.
#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum TurnError {
    #[error("Turn {turn_id} not found.")]
    TurnNotFound { turn_id: String },
    #[error("Bot {bot_id} is not active.")]
    BotNotActive { bot_id: String },
    #[error("Turn {turn_id} is terminal ({status:?}) and rejects further transitions.")]
    TerminalTurn { turn_id: String, status: TurnStatus },
    #[error("Turn {turn_id} cannot handle {event} while {from:?}.")]
    InvalidTransition {
        turn_id: String,
        from: TurnStatus,
        event: &'static str,
    },
    #[error("No active turn on Bot {bot_id} to steer.")]
    NoActiveTurn { bot_id: String },
    #[error("Decision card {card_id} not found.")]
    DecisionNotFound { card_id: String },
    #[error("Decision card {card_id} is already {status:?}.")]
    DecisionAlreadySettled { card_id: String, status: CardStatus },
    #[error("Decision card {card_id} version conflict: expected {expected}, actual {actual}.")]
    StaleDecisionVersion {
        card_id: String,
        expected: u32,
        actual: u32,
    },
    #[error("Decision card {card_id} has expired.")]
    DecisionExpired { card_id: String },
    #[error("Invalid answer for Decision card {card_id}: {detail}")]
    InvalidDecisionAnswer { card_id: String, detail: String },
    #[error("Tool call {call_id} cannot commit from status {status:?}.")]
    ToolCallNotInFlight {
        call_id: String,
        status: ToolCallStatus,
    },
    #[error("Tool call {call_id} approval is not bound to these arguments.")]
    ApprovalMismatch { call_id: String },
    #[error("{}", ApprovalTextTooLong)]
    ApprovalTextTooLong,
    #[error("Turn {turn_id} already has an in-flight tool call awaiting commit.")]
    ToolCallInFlight { turn_id: String },
    #[error("Turn {turn_id} has not ended, so its context cannot be replaced.")]
    TurnNotSettled { turn_id: String },
}
