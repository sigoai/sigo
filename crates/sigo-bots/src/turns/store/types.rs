//! Durable SQLite WAL state-machine store for Bot turns, write-ahead tool idempotency,
//! CAS-versioned Decision cards, compaction checkpoints, CLI session cursors, and startup
//! crash recovery (see `docs/bot-durable-turn-state-machine.md`).

use crate::attachments::{Attachment, MessageAttachments, SkippedAttachment};
use crate::records::{BotConversationItem, BotSummary};
use crate::turns::provider::BrainMessage;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sigo_store::StoreError;
use sigo_types::id::{
    BotId, CliSessionId, DecisionCardId, OperationId, TaskId, ToolCallId, TurnId, TurnMessageId,
};

use crate::turns::{QuestionAccess, reply::TurnReply, taint::ToolEffect};

pub(in crate::turns) fn new_turn_id() -> Result<TurnId, StoreError> {
    let id = format!("turn_{}", crate::turns::short_hex_12()).parse();
    Ok(id.map_err(std::io::Error::other)?)
}

pub(in crate::turns) enum FailureNotice {
    Card(Option<Value>),
    Routine {
        reason: String,
        next_step: &'static str,
    },
}

/// Durable row in `bot_turns`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TurnRecord {
    pub id: TurnId,
    pub conversation_id: sigo_types::id::ConversationId,
    pub bot_id: BotId,
    pub operation_id: OperationId,
    pub kind: String,
    pub status: String,
    pub tainted: bool,
    pub taint_source: Option<String>,
    pub started_at: i64,
    pub finished_at: Option<i64>,
    pub steering_count: u32,
    pub parked_card_id: Option<DecisionCardId>,
    pub parked_call_id: Option<ToolCallId>,
    pub prompt_text: Option<String>,
    pub updated_at: i64,
    pub reply: TurnReply,
    /// The turn that ran when its message came.
    pub during_turn_id: Option<TurnId>,
}

/// The kind of a turn that no message of the owner started. Its prompt is not in the conversation.
pub(crate) const WAKE_TURN_KIND: &str = "wake";

/// How many turns one wake-up gets when restarts cut them off. A turn that ends Sigo each time must
/// not do so for ever.
pub(crate) const WAKE_TURNS: u32 = 3;

/// The operation ID of the turn number `turn`, counted from 1, for the wake-up in `effect`.
pub(crate) fn wake_operation(effect: i64, turn: u32) -> Result<OperationId, StoreError> {
    let operation = match turn {
        1 => format!("wake:{effect}"),
        turn => format!("wake:{effect}:{turn}"),
    };
    Ok(operation.parse().map_err(std::io::Error::other)?)
}

/// Whether Sigo starts the turn of this operation again by itself when a restart cut it off.
pub(crate) fn runs_again(operation_id: &OperationId) -> bool {
    operation_id
        .as_str()
        .strip_prefix("wake:")
        .is_some_and(|wake| {
            let turn = wake
                .split_once(':')
                .map_or(Some(1), |(_, turn)| turn.parse().ok());
            turn.is_some_and(|turn: u32| turn < WAKE_TURNS)
        })
}

/// The kind of a turn that judges a Request of an agent. When it fails the Request goes to the
/// owner, so it opens no card of its own: they would be asked twice.
pub(crate) const JUDGE_TURN_KIND: &str = "judge";

/// Where a turn runs that no message starts.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum QuietPlace {
    Main,
    /// A Side or a Task conversation that is there.
    There(sigo_types::id::ConversationId),
    /// The conversation about this Task, which is made when there is none.
    Task(TaskId),
}

/// Whether a turn of this kind can end with a decision about its Task instead of a message.
pub(crate) fn ends_with_a_decision(kind: &str) -> bool {
    matches!(kind, WAKE_TURN_KIND | JUDGE_TURN_KIND)
}

/// A turn that adds no message to the conversation.
#[derive(Debug, Clone)]
pub struct InsertQuietTurnInput {
    pub bot_id: BotId,
    pub place: QuietPlace,
    pub turn_id: TurnId,
    pub operation_id: OperationId,
    pub kind: String,
    pub prompt_text: String,
    /// The message that this turn answers again, with when its owner last said that they want it. What came
    /// with it is in `attachments`.
    pub item: Option<(sigo_types::id::ConversationItemId, i64)>,
    pub attachments: MessageAttachments,
    pub tainted: bool,
    /// Whether the owner gets a message from it. One that starts as `Undecided` shows nothing of itself,
    /// unless the owner joins it.
    pub reply: TurnReply,
    /// Whether to insert nothing while another turn runs there, or while the Bot has no slot for it.
    pub only_when_idle: bool,
    pub now_ms: i64,
}

/// What became of the turn that an operation started earlier.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EarlierTurn {
    Runs,
    /// A restart cut it off.
    Interrupted,
    /// It ended in another way, or it waits for a person.
    Over,
}

#[derive(Debug, Clone)]
pub enum QuietTurnOutcome {
    Inserted(Box<TurnRecord>),
    /// The operation started its turn earlier.
    InsertedBefore(EarlierTurn),
    Busy,
    NoBot,
}

/// Serialized tool execution outcome persisted in `bot_tool_idempotency.result_json`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolExecutionResult {
    pub text: String,
    #[serde(default)]
    pub is_error: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub details: Option<Value>,
}

/// Durable row in `bot_tool_idempotency`.
#[derive(Debug, Clone, PartialEq)]
pub struct ToolIdempotencyRecord {
    pub bot_id: BotId,
    pub pi_tool_call_id: ToolCallId,
    pub turn_id: TurnId,
    pub tool_name: String,
    pub effect_class: ToolEffect,
    pub args_json: String,
    pub args_hash: String,
    pub status: String,
    pub result: Option<ToolExecutionResult>,
    pub task_id: Option<TaskId>,
    pub signal_key: Option<String>,
    pub card_id: Option<DecisionCardId>,
    pub tainted_at_call: bool,
    pub updated_at: i64,
}

/// Display metadata from the conversation and the user item that prompted the decision.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DecisionOrigin {
    pub conversation_id: sigo_types::id::ConversationId,
    pub speaker: String,
    pub title: String,
    pub source_label: String,
}

impl DecisionOrigin {
    pub(crate) fn unsigned_webhook(conversation_id: sigo_types::id::ConversationId) -> Self {
        Self {
            conversation_id,
            speaker: "another service".to_owned(),
            title: "Routine".to_owned(),
            source_label: "a Routine without a signature".to_owned(),
        }
    }
}

/// Durable row in `bot_decision_cards` serialized directly to the contract `BotDecisionCardView`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DecisionCardView {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub origin: Option<DecisionOrigin>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_id: Option<TurnId>,
    pub id: DecisionCardId,
    pub conversation_id: sigo_types::id::ConversationId,
    /// The conversation is the one of a Task, which no list of conversations has.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub in_task_conversation: bool,
    pub bot_id: BotId,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub task_id: Option<TaskId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub task_number: Option<u32>,
    pub kind: String,
    pub status: String,
    pub version: u32,
    pub payload: Value,
    /// What a proposed Task names, as the records are now. The payload has only the ids.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub attachments: Vec<Attachment>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub answer: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub answered_by: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stale_reason: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub settled_at: Option<i64>,
}

impl DecisionCardView {
    /// Whether the owner may answer it by typing, wherever they speak. Anything else needs a Trusted
    /// device.
    pub fn takes_typing(&self) -> bool {
        let field = |name: &str| self.payload.get(name);
        self.kind == "question"
            && field("proposal").is_none()
            && field("answerableOn").and_then(|access| QuestionAccess::deserialize(access).ok())
                == Some(QuestionAccess::Typing)
            && field("allowFreeText").and_then(Value::as_bool) != Some(false)
    }

    /// A question asked by a Bot turn in Main or in a Task conversation. Standalone notices do not start a turn.
    pub(crate) fn is_owner_question(&self) -> bool {
        self.turn_id.is_some() && self.takes_typing()
    }

    /// The choices of a Question, without those that ask for words.
    pub fn choices(&self) -> Vec<&str> {
        self.options()
            .filter(|option| option.get("typed").and_then(Value::as_bool) != Some(true))
            .filter_map(|option| option.get("label")?.as_str())
            .collect()
    }

    /// What a Question was answered with, in words.
    pub fn answer_text(&self) -> Option<&str> {
        let answer = self.answer.as_ref()?;
        let words = answer.get("text").or_else(|| answer.get("label"));
        let key = answer.get("optionKey");
        words
            .or_else(|| {
                self.options()
                    .find(|option| key.is_some() && option.get("key") == key)?
                    .get("label")
            })?
            .as_str()
    }

    fn options(&self) -> impl Iterator<Item = &Value> {
        let options = self.payload.get("options").and_then(Value::as_array);
        options.into_iter().flatten()
    }
}

/// Durable message row in `bot_turn_messages`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TurnMessageRecord {
    pub id: TurnMessageId,
    pub bot_id: BotId,
    pub turn_id: TurnId,
    pub seq: u32,
    pub role: String,
    pub tool_name: Option<String>,
    pub tool_call_id: Option<ToolCallId>,
    pub content: String,
    pub attachments: Vec<Attachment>,
    pub skipped_attachments: Vec<SkippedAttachment>,
    pub tainted: bool,
    pub created_at: i64,
}

impl TurnMessageRecord {
    pub(crate) fn for_model(self, outside: bool) -> BrainMessage {
        BrainMessage {
            tool_name: self.tool_name,
            tool_call_id: self.tool_call_id,
            attachments: self.attachments,
            skipped_attachments: self.skipped_attachments,
            outside,
            ..BrainMessage::new(&self.role, self.content)
        }
    }
}

/// Persistent Coding plan session cursor in `bot_cli_cursors`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CliCursorRecord {
    pub conversation_id: sigo_types::id::ConversationId,
    pub bot_id: BotId,
    pub adapter: String,
    pub compaction_epoch: u32,
    pub cli_session_id: CliSessionId,
    pub synced_message_count: u32,
    pub prefix_hash: String,
    pub updated_at: i64,
    /// What the session was told of the memory.
    pub(crate) memory: crate::memory::HeldMemory,
}

/// Resolution returned when checking whether a persisted Coding plan session cursor can resume.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum CliCursorResolution {
    /// Start a fresh Coding plan session sending `<system>` and the full epoch history.
    Seed,
    /// Resume an existing provider session sending only messages starting at `delta_start_index`.
    Resume {
        cli_session_id: CliSessionId,
        delta_start_index: usize,
    },
}

/// Outcome of inserting a user turn with `operation_id` idempotency.
#[derive(Debug, Clone)]
pub enum UserTurnAdmission {
    AtCapacity,
    Accepted(Box<InsertUserTurnOutcome>),
    Paused(String),
    Unavailable,
    /// The ID that a first message named belongs to another Bot or to another kind of conversation.
    WrongConversation,
    /// The owner deleted the conversation that this message opened or names.
    DeletedConversation,
    /// It names an Attachment that is not a staged one of its conversation.
    UnknownAttachment,
}

#[derive(Debug, Clone)]
pub struct InsertUserTurnOutcome {
    pub reset: Option<BotConversationItem>,
    pub replayed: bool,
    pub turn: TurnRecord,
    pub user_item: BotConversationItem,
    pub bot: BotSummary,
    /// It joined a turn that runs or is next in line.
    pub steered: bool,
}

#[derive(Debug, Clone)]
pub struct RoutineContext {
    pub text: String,
    pub webhook_verified: Option<bool>,
}

/// The conversation that a message creates when it is the first one in it.
#[derive(Debug, Clone)]
pub enum OpenedConversation {
    /// The private conversation of a Routine hit.
    Routine(RoutineContext),
    /// A Side conversation whose ID the client made. A message that is sent again finds the
    /// conversation it created.
    Side,
}

impl OpenedConversation {
    pub(crate) fn routine(&self) -> Option<&RoutineContext> {
        match self {
            Self::Routine(context) => Some(context),
            Self::Side => None,
        }
    }
}

/// What becomes of a message while the Bot is paused or has no model that is ready.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Unanswerable {
    /// The sender is told at once, and sends it again.
    Refuse,
    /// It waits. With a reason the model is not ready now.
    Wait(Option<crate::records::WaitReason>),
}

/// Parameters for creating a user turn and appending its `user_message` atomically.
#[derive(Debug, Clone)]
pub struct InsertUserTurnInput {
    /// Set when the message may be the first of its conversation.
    pub opens: Option<OpenedConversation>,
    pub conversation_id: sigo_types::id::ConversationId,
    pub speaker: Option<String>,
    pub bot_id: BotId,
    pub turn_id: TurnId,
    pub operation_id: OperationId,
    pub display_text: String,
    pub source: crate::MessageSource,
    pub quote: Option<String>,
    pub attachments: MessageAttachments,
    /// Main, when the Attachments may have been staged there for another conversation of the owner.
    pub staged_in: Option<sigo_types::id::ConversationId>,
    pub prompt_text: String,
    pub tainted: bool,
    pub taint_source: Option<String>,
    pub reply_to_card_id: Option<DecisionCardId>,
    pub reply_to_title: Option<String>,
    /// Whether the message was for the Bot, or its turn has to find out.
    pub reply: TurnReply,
    /// What to do with it while nothing can answer it.
    pub unanswerable: Unanswerable,
    /// When its owner last said that they want it, if it waited elsewhere before.
    pub wanted_at: Option<i64>,
    pub now_ms: i64,
}

/// Parameters for atomically parking a turn behind a guardrail DecisionCard.
#[derive(Debug, Clone)]
pub struct ParkTurnDecisionInput {
    pub bot_id: BotId,
    pub turn_id: TurnId,
    pub call_id: ToolCallId,
    pub tool_name: String,
    pub effect: ToolEffect,
    pub args_json: String,
    pub args_hash: String,
    pub tainted_at_call: bool,
    pub signal_key: String,
    pub intent_hash: String,
    pub card_payload: Value,
    pub expires_at: Option<i64>,
    pub now_ms: i64,
}

/// Outcome of parking a turn behind a DecisionCard.
#[derive(Debug, Clone)]
pub struct ParkTurnDecisionOutcome {
    pub card: DecisionCardView,
    pub card_item: Option<BotConversationItem>,
    pub bot: BotSummary,
    pub created_card: bool,
}

pub(crate) type SettledTurnTuple = (Vec<BotConversationItem>, Vec<DecisionCardView>, BotSummary);
pub(crate) type FailedTurnTuple = (
    Vec<BotConversationItem>,
    Option<DecisionCardView>,
    BotSummary,
);

/// Discriminated outcome of a CAS `answer_decision_card` call.
#[derive(Debug, Clone)]
pub enum AnswerCardOutcome {
    Answered {
        card: DecisionCardView,
        bot: BotSummary,
        resume_parked: bool,
        place_question: Option<Box<OpenDecisionCardOutcome>>,
        /// The turn in which the Bot takes the answer, which is queued.
        queued_answer: Option<TurnId>,
    },
    Rejected {
        reason: &'static str,
        detail: Option<String>,
        card: Option<DecisionCardView>,
        bot: Option<BotSummary>,
    },
}

/// Summary of startup crash recovery actions performed before accepting RPC traffic.
#[derive(Debug, Clone, Default)]
pub struct StartupRecoveryReport {
    pub interrupted_turns: Vec<TurnId>,
    pub uncertain_tools: Vec<(ToolCallId, String)>,
    pub preserved_parked_turns: Vec<TurnId>,
    pub expired_cards: Vec<DecisionCardId>,
}

#[derive(Debug, Clone)]
pub struct OpenDecisionCardOutcome {
    pub created: bool,
    pub card: DecisionCardView,
    pub card_item: Option<BotConversationItem>,
    pub bot: BotSummary,
}
