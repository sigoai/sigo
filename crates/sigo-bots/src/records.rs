//! Durable Bot and conversation records. RPC projections live in the conversion module.
use crate::attachments::{Attachment, SkippedAttachment};
use serde::{Deserialize, Serialize};
use sigo_types::id::{
    BotId, ConversationId, ConversationItemId, EnvironmentId, ReplyPartId, TurnId,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct BotAvatar {
    pub seed: u32,
    pub tone: u32,
}

pub use crate::attempts::guardrails::GuardrailRule as BotGuardrailRule;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BotSummary {
    pub owner_conversation_id: ConversationId,
    pub id: BotId,
    pub environment_id: EnvironmentId,
    pub name: String,
    pub preset: String,
    pub avatar: BotAvatar,
    pub responsibility: String,
    pub runtime: String,
    pub agent_driver: String,
    pub status: String,
    pub created_at: i64,
    pub updated_at: i64,
    pub last_activity_at: i64,
    pub last_message_preview: String,
    pub last_message_seq: u32,
    pub read_seq: u32,
    pub unread: bool,
    pub needs_you_count: u32,
    pub in_progress_count: u32,
    pub paused_at: Option<i64>,
    pub soul_updated_at: i64,
    pub soul_updated_by: String,
    pub memory_updated_at: i64,
    pub memory_updated_by: String,
    pub memory_note_count: u32,
    pub autonomy_level: String,
    pub guardrails: Vec<BotGuardrailRule>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct OutsideConversation {
    pub id: ConversationId,
    pub title: String,
    pub source_label: String,
    pub last_activity_at: i64,
    pub working: bool,
    pub ended: bool,
}

/// Where the title of a Side conversation came from. The Bot names a conversation only while
/// its title is still the beginning of the first message, and never replaces a name by the owner.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TitleSource {
    FirstWords,
    Bot,
    Owner,
}

impl TitleSource {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::FirstWords => "first_words",
            Self::Bot => "bot",
            Self::Owner => "owner",
        }
    }

    pub fn parse(stored: &str) -> Option<Self> {
        match stored {
            "first_words" => Some(Self::FirstWords),
            "bot" => Some(Self::Bot),
            "owner" => Some(Self::Owner),
            _ => None,
        }
    }
}

/// One conversation of a Bot with its owner as a list shows it: Main or a Side conversation.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BotConversationSummary {
    pub id: ConversationId,
    pub scope: crate::turn_machine::OwnerScope,
    /// Empty for Main.
    pub title: String,
    /// `None` for Main.
    pub title_source: Option<TitleSource>,
    pub last_message_preview: String,
    pub last_message_seq: u32,
    pub read_seq: u32,
    pub unread: bool,
    pub last_activity_at: i64,
    pub archived_at: Option<i64>,
    /// The turn of this conversation that waits for a shared slot. A stored summary names none.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub waiting_turn: Option<TurnWait>,
    /// The older messages could not be summed up, and they are all still in the context.
    pub summary_failed: bool,
}

/// What a turn waits for while the three slots that every conversation but Main shares are
/// taken (ADR-0116).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TurnWait {
    pub turn_id: TurnId,
    /// How many turns hold the slots in another conversation with the owner: a Side or a Routine
    /// conversation.
    pub busy_owner_conversations: u32,
    /// How many hold them in an Outside conversation.
    pub busy_outside_conversations: u32,
}

/// What has to end before a model can answer a message of the owner (ADR-0133).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum WaitReason {
    /// The coding plan is used up, or without one the provider of the API key limits requests.
    Limit {
        #[serde(skip_serializing_if = "Option::is_none")]
        coding_plan: Option<String>,
        /// Only when the provider named the time.
        #[serde(skip_serializing_if = "Option::is_none")]
        resets_at: Option<i64>,
    },
    SignIn {
        coding_plan: String,
    },
    NotInstalled {
        coding_plan: String,
    },
    NoModel,
    KeyRejected,
    NoCredit {
        provider_name: String,
    },
    Paused,
    /// The conversation was full. Only a message that asks first says so.
    Room,
    /// The Bot answered something else. Only a message that asks first says so.
    ItsTurn,
}

impl WaitReason {
    /// What keeps the model from answering, or `None` when it is ready.
    pub(crate) fn of(readiness: &sigo_model_access::ModelReadiness) -> Option<Self> {
        use sigo_model_access::ModelReadinessFix as Fix;
        let coding_plan = || readiness.coding_plan.clone();
        Some(match readiness.state.as_str() {
            "ready" => return None,
            "limit_reached" => match &readiness.fix {
                Some(Fix::AddCredit { provider_name, .. }) => Self::NoCredit {
                    provider_name: provider_name.clone(),
                },
                fix => Self::Limit {
                    coding_plan: Some(coding_plan()).filter(|plan| !plan.is_empty()),
                    resets_at: match fix {
                        Some(Fix::WaitForReset { resets_at }) => *resets_at,
                        _ => None,
                    },
                },
            },
            "sign_in_required" => Self::SignIn {
                coding_plan: coding_plan(),
            },
            "not_found" => Self::NotInstalled {
                coding_plan: coding_plan(),
            },
            "credential_rejected" => Self::KeyRejected,
            _ => Self::NoModel,
        })
    }
}

/// A turn of the owner that no model can answer now, with the messages that wait in it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MessageWait {
    pub turn_id: TurnId,
    pub reason: WaitReason,
    /// The reason is over, and the owner says first whether the old messages are still wanted.
    pub asks: bool,
    /// Since when the oldest of the messages waits.
    pub since: i64,
    /// Oldest first.
    pub messages: Vec<WaitingMessage>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WaitingMessage {
    pub id: ConversationItemId,
    /// Nothing was done for it yet, so its words can still change.
    pub can_edit: bool,
    /// `false` for one that came while the turn worked and that its model has read.
    pub can_cancel: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BotDocument {
    pub kind: String,
    pub file_name: String,
    pub content: String,
    pub updated_at: i64,
    pub updated_by: String,
    /// Changes by the Bot that can be undone, and those that were. Only Memory has any.
    pub undoable_changes: Vec<String>,
    pub undone_changes: Vec<String>,
}

/// The part of a reply that holds what the Bot said. Every reader of a reply takes this kind alone.
pub(crate) const REPLY_TEXT: &str = "text";
/// Text that was shown and does not count, because the program ran a tool that it may not use. It is
/// for the eyes of the owner: no model reads it, and no search finds it.
pub(crate) const REPLY_WITHDRAWN: &str = "withdrawn";

/// The words of an answer that count, which those that were withdrawn do not.
pub(crate) fn reply_text(parts: &[BotReplyPart]) -> String {
    let words = parts.iter().filter(|part| part.kind == REPLY_TEXT);
    words
        .map(|part| part.text.as_str())
        .collect::<Vec<_>>()
        .join("\n")
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BotReplyPart {
    pub id: ReplyPartId,
    pub kind: String,
    #[serde(default)]
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BotConversationItem {
    pub kind: String,
    pub id: ConversationItemId,
    pub bot_id: BotId,
    pub conversation_id: ConversationId,
    pub seq: u32,
    pub turn_id: Option<TurnId>,
    pub code: String,
    pub text: String,
    pub parts: Vec<BotReplyPart>,
    /// As they are now: the state of their bytes changes after the item was written.
    pub attachments: Vec<Attachment>,
    pub skipped_attachments: Vec<SkippedAttachment>,
    pub created_at: i64,
    /// A message whose turn has not started.
    pub waits: bool,
    /// It was sent to the model of the turn that runs, so its words are fixed.
    pub joining: bool,
    pub payload_json: String,
}
