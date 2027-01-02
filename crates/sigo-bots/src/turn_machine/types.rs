//! Zero-I/O pure state machine for durable Bot turns (ADR-0085 section 3.1,
//! `docs/bot-durable-turn-state-machine.md` sections 3-7).
//!
//! [`step`] maps `(TurnSnapshot, TurnEvent, UnixMs)` to the next snapshot plus the atomic
//! [`TurnEffect`] list the production store applies to SQLite WAL. [`reconcile_on_startup`] maps a
//! post-crash [`BotDurableState`] to the startup-recovery effects. The module performs no I/O,
//! reads no clock, and uses no randomness or UUIDs, so simulations are fully deterministic.

use sigo_types::id::{
    BotId, CliSessionId, ConversationId, ConversationItemId, DecisionCardId, OperationId, TaskId,
    ToolCallId, TurnId, TurnMessageId,
};
use std::sync::Arc;

use crate::attachments::Attachment;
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
    Queued,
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
            Self::Queued => "queued",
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
            "queued" => Self::Queued,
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

/// What the model reads of a call that began and whose end nobody knows. It is not run again. `because` says
/// what cut it off.
pub(crate) fn outcome_unknown(tool: &str, because: &str) -> ToolExecutionResultState {
    ToolExecutionResultState {
        text: format!(
            "Tool '{tool}' outcome is unknown (outcome_unknown) because {because}; it was not re-executed."
        ),
        is_error: true,
        details: Some(serde_json::json!({ "code": "outcome_unknown" })),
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
    pub operation_id: OperationId,
    pub kind: String,
    pub started_at: i64,
    pub prompt_text: Option<String>,
}

/// The columns that a lifecycle transition may update.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TurnProgress {
    pub id: TurnId,
    pub bot_id: BotId,
    pub status: TurnStatus,
    pub tainted: bool,
    pub taint_source: Option<String>,
    pub finished_at: Option<i64>,
    pub steering_count: u32,
    #[serde(default)]
    pub routine_interruptions: u8,
    #[serde(default)]
    pub model_retry: Option<bool>,
    pub parked_card_id: Option<DecisionCardId>,
    pub parked_call_id: Option<ToolCallId>,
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
            routine_interruptions: self.routine_interruptions,
            model_retry: self.model_retry,
            parked_card_id: self.parked_card_id.clone(),
            parked_call_id: self.parked_call_id.clone(),
            updated_at: now,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ToolCallState {
    pub bot_id: BotId,
    pub call_id: ToolCallId,
    pub turn_id: TurnId,
    pub tool_name: String,
    pub effect: ToolEffect,
    pub args_json: String,
    pub args_hash: String,
    pub status: ToolCallStatus,
    pub result: Option<ToolExecutionResultState>,
    pub task_id: Option<TaskId>,
    pub signal_key: Option<String>,
    pub card_id: Option<DecisionCardId>,
    pub tainted_at_call: bool,
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DecisionCardState {
    pub id: DecisionCardId,
    pub bot_id: BotId,
    pub kind: String,
    pub intent_hash: String,
    pub status: CardStatus,
    pub version: u32,
    pub payload: Value,
    pub answer: Option<Value>,
    pub answered_by: Option<String>,
    pub superseded_by: Option<DecisionCardId>,
    pub stale_reason: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
    pub expires_at: Option<i64>,
    pub settled_at: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CompactionMirrorState {
    pub conversation_id: ConversationId,
    pub bot_id: BotId,
    pub compaction_epoch: u32,
    pub summary: String,
    pub constraints: Vec<ConstraintLedgerEntry>,
    pub compacted_through_seq: u32,
    pub tainted: bool,
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CliCursorState {
    pub bot_id: BotId,
    pub adapter: String,
    pub compaction_epoch: u32,
    pub cli_session_id: CliSessionId,
    pub synced_message_count: u32,
    pub prefix_hash: String,
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ConversationItemState {
    pub id: ConversationItemId,
    pub bot_id: BotId,
    pub seq: u32,
    pub kind: String,
    pub turn_id: Option<TurnId>,
    pub payload: Value,
    /// Given to the item in the transaction that adds it. No effect of a turn changes them.
    pub attachments: Vec<Attachment>,
    pub created_at: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TurnMessageState {
    pub id: TurnMessageId,
    pub bot_id: BotId,
    pub turn_id: TurnId,
    pub seq: u32,
    pub role: String,
    pub tool_name: Option<String>,
    pub tool_call_id: Option<ToolCallId>,
    pub content: String,
    pub tainted: bool,
    pub created_at: i64,
}

/// Trust belongs to a conversation. Only Outside conversations have an access level.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum ConversationKind {
    Owner(OwnerScope),
    Outside(OutsideAccess),
    Webhook { verified: bool },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OwnerScope {
    Main,
    Routine,
    /// A topic that the owner opened. Its first message creates it (ADR-0116).
    Side,
    /// Everything about one Task: what happens to it, and what the owner and the Bot say about it.
    Task,
}

impl OwnerScope {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Main => "main",
            Self::Routine => "routine",
            Self::Side => "side",
            Self::Task => "task",
        }
    }

    pub fn parse(stored: &str) -> Option<Self> {
        match stored {
            "main" => Some(Self::Main),
            "routine" => Some(Self::Routine),
            "side" => Some(Self::Side),
            "task" => Some(Self::Task),
            _ => None,
        }
    }
}

impl ConversationKind {
    pub const ROUTINE: Self = Self::Owner(OwnerScope::Routine);
    pub const MAIN: Self = Self::Owner(OwnerScope::Main);
    pub const SIDE: Self = Self::Owner(OwnerScope::Side);

    pub const TASK: Self = Self::Owner(OwnerScope::Task);

    /// The owner talks to the Bot here: Main, a Side conversation or a Task conversation. None is a
    /// Routine hit.
    pub fn owner_talks(self) -> bool {
        matches!(self, Self::MAIN | Self::SIDE | Self::TASK)
    }

    pub fn is_routine(self) -> bool {
        matches!(self, Self::ROUTINE | Self::Webhook { .. })
    }

    pub fn always_tainted(self) -> bool {
        matches!(self, Self::TASK | Self::Outside(_) | Self::Webhook { .. })
    }

    pub fn read_or_propose(self) -> bool {
        matches!(self, Self::Outside(_) | Self::Webhook { verified: false })
    }

    pub fn is_outside(self) -> bool {
        matches!(self, Self::Outside(_))
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum OutsideAccess {
    AnswerOnly,
    Read,
}

/// Complete durable state of one conversation as seen by the pure turn state machine.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BotDurableState {
    pub conversation_id: ConversationId,
    pub conversation_kind: ConversationKind,
    pub bot_id: BotId,
    pub bot_name: String,
    pub computer_name: String,
    pub bot_active: bool,
    pub turns: Vec<TurnState>,
    pub tool_calls: Vec<ToolCallState>,
    pub cards: Vec<DecisionCardState>,
    pub compaction_mirror: Option<CompactionMirrorState>,
    /// When the older messages could not be summed up, unless a checkpoint came after that.
    pub summary_failed_at: Option<i64>,
    pub cli_cursors: Vec<CliCursorState>,
    pub items: Vec<ConversationItemState>,
    pub turn_messages: Vec<TurnMessageState>,
    pub needs_you_count: u32,
}

/// Alias used by [`super::step`]: the snapshot is one conversation's complete durable state.
pub type TurnSnapshot = BotDurableState;

impl BotDurableState {
    /// Whether a turn is `running` or `compacting`, or can go on after a decision.
    pub fn has_pending_durable_work(&self) -> bool {
        self.turns
            .iter()
            .any(|turn| turn.progress.status.has_pending_durable_work())
            || (self.bot_active && self.next_to_go_on().is_some())
    }

    pub fn turn(&self, turn_id: &TurnId) -> Option<&TurnState> {
        self.turns.iter().find(|turn| &turn.progress.id == turn_id)
    }

    pub fn tool_call(&self, bot_id: &BotId, call_id: &ToolCallId) -> Option<&ToolCallState> {
        self.tool_calls
            .iter()
            .find(|call| &call.bot_id == bot_id && &call.call_id == call_id)
    }

    pub fn card(&self, card_id: &DecisionCardId) -> Option<&DecisionCardState> {
        self.cards.iter().find(|card| &card.id == card_id)
    }

    /// Whether the model context of the next step holds untrusted content.
    ///
    /// The context is the compaction checkpoint plus everything after it: a resumed CLI session
    /// still holds the raw tool output of those turns, and a replayed history holds what the model
    /// wrote after reading it. A turn that ended before the checkpoint counts through the
    /// checkpoint's own latch.
    pub fn context_tainted(&self) -> bool {
        if self.conversation_kind.always_tainted() {
            return true;
        }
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
                                && item.turn_id.as_ref() == Some(&turn.progress.id)
                        }))
            })
    }
}

/// A single deterministic turn event.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum TurnEvent {
    SendMessage {
        turn_id: TurnId,
        operation_id: OperationId,
        display_text: String,
        prompt_text: String,
        tainted: bool,
        taint_source: Option<String>,
    },
    SteerMessage {
        turn_id: TurnId,
        operation_id: OperationId,
        display_text: String,
        prompt_text: String,
        tainted: bool,
        taint_source: Option<String>,
    },
    ModelTextDelta {
        turn_id: TurnId,
        text: String,
    },
    ToolCall {
        turn_id: TurnId,
        call_id: ToolCallId,
        tool_name: String,
        effect: ToolEffect,
        args: Value,
        approved_for_call: bool,
        expires_at: Option<i64>,
    },
    ToolCallCommitted {
        turn_id: TurnId,
        call_id: ToolCallId,
        tool_name: String,
        result: ToolExecutionResultState,
        tainted_output: bool,
    },
    AnswerDecision {
        card_id: DecisionCardId,
        expected_version: u32,
        answer: Value,
        answered_by: String,
    },
    /// A connector call, or a request for a service, that needs the owner first.
    WaitForConnection(ConnectionWait),
    /// What a card about a connection asked for was done, or will not be. The turns that wait for it go
    /// on one by one, each with its own [`Self::GoOn`].
    EndConnectionWait {
        card_id: DecisionCardId,
        expected_version: u32,
        end: ConnectionWaitEnd,
    },
    /// Resume a parked turn whose card is settled.
    GoOn {
        turn_id: TurnId,
    },
    AdvanceClock,
    CompactionRequired {
        turn_id: TurnId,
    },
    CompactionCommit {
        turn_id: Option<TurnId>,
        candidates: Vec<ConstraintCandidate>,
        /// The words of the model. Nothing else ever takes their place.
        summary: String,
        /// The last message that the summary covers.
        through: u32,
    },
    /// The model could not sum up the older messages, also not on the second try.
    SummaryFailed,
    /// The user asked for an empty model context. The only event that ends context taint.
    StartCleanContext,
    ModelCompleted {
        turn_id: TurnId,
        reply_text: String,
    },
    StopTurn {
        turn_id: TurnId,
        partial_text: String,
    },
    ModelError {
        turn_id: TurnId,
        failure_code: String,
        summary: String,
        retry_item_id: Option<ConversationItemId>,
    },
}

/// What happens to a call after its wait for a connection. The record of the call keeps it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ConnectionWaitKind {
    /// A call to the service, which then runs.
    Call,
    /// A request for the service. That it works is the answer.
    Request,
}

/// A call that cannot run until the owner connects a service, and the card that asks for it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ConnectionWait {
    pub turn_id: TurnId,
    pub call_id: ToolCallId,
    pub tool_name: String,
    pub effect: ToolEffect,
    pub args: Value,
    pub kind: ConnectionWaitKind,
    /// The same for every call that needs this connection.
    pub intent_hash: String,
    pub card_payload: Value,
}

/// How a wait for a connection ends.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ConnectionWaitEnd {
    /// The connection works for the Bot.
    Granted,
    NotNow {
        answered_by: String,
    },
    /// The owner decided otherwise in another place. `reason` is a sentence for them.
    Withdrawn {
        reason: String,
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
        steered_turn_id: Option<TurnId>,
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
        bot_id: BotId,
        turn_id: TurnId,
        call_id: ToolCallId,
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
        bot_id: BotId,
        call_id: ToolCallId,
        tool_name: String,
        result: ToolExecutionResultState,
    },
    /// The answer is durable. A parked turn stays parked until `GoOn`.
    AnswerDecisionCard {
        card: DecisionCardState,
        now: i64,
    },
    ExpireDecisionCard {
        card: DecisionCardState,
        parked_turn: Option<TurnProgress>,
        expired_tool_call: Option<ToolCallState>,
        now: i64,
    },
    EndConnectionWait {
        card: DecisionCardState,
        now: i64,
    },
    /// A call without an answer runs now.
    GoOn {
        turn: TurnProgress,
        answered: Option<(ToolCallState, TurnMessageState)>,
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
    /// Keeps that there is no new checkpoint. Nothing else changes: the checkpoint before and every
    /// message after it stay in the context. The next checkpoint ends it.
    RecordSummaryFailure {
        conversation_id: ConversationId,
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
        bot_id: BotId,
        now: i64,
    },
}

/// Rejected transition reasons.
#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum TurnError {
    #[error("Turn {turn_id} not found.")]
    TurnNotFound { turn_id: TurnId },
    #[error("Bot {bot_id} is not active.")]
    BotNotActive { bot_id: BotId },
    #[error("Turn {turn_id} is terminal ({status:?}) and rejects further transitions.")]
    TerminalTurn { turn_id: TurnId, status: TurnStatus },
    #[error("Turn {turn_id} cannot handle {event} while {from:?}.")]
    InvalidTransition {
        turn_id: TurnId,
        from: TurnStatus,
        event: &'static str,
    },
    #[error("No active turn on Bot {bot_id} to steer.")]
    NoActiveTurn { bot_id: BotId },
    #[error("Decision card {card_id} not found.")]
    DecisionNotFound { card_id: DecisionCardId },
    #[error("Decision card {card_id} is already {status:?}.")]
    DecisionAlreadySettled {
        card_id: DecisionCardId,
        status: CardStatus,
    },
    #[error("Decision card {card_id} version conflict: expected {expected}, actual {actual}.")]
    StaleDecisionVersion {
        card_id: DecisionCardId,
        expected: u32,
        actual: u32,
    },
    #[error("Decision card {card_id} has expired.")]
    DecisionExpired { card_id: DecisionCardId },
    #[error("Invalid answer for Decision card {card_id}: {detail}")]
    InvalidDecisionAnswer {
        card_id: DecisionCardId,
        detail: String,
    },
    #[error("Tool call {call_id} cannot commit from status {status:?}.")]
    ToolCallNotInFlight {
        call_id: ToolCallId,
        status: ToolCallStatus,
    },
    #[error("Tool call {call_id} approval is not bound to these arguments.")]
    ApprovalMismatch { call_id: ToolCallId },
    #[error("{}", ApprovalTextTooLong)]
    ApprovalTextTooLong,
    #[error("Turn {turn_id} already has an in-flight tool call awaiting commit.")]
    ToolCallInFlight { turn_id: TurnId },
    #[error("Turn {turn_id} has not ended, so its context cannot be replaced.")]
    TurnNotSettled { turn_id: TurnId },
}
