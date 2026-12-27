//! Durable Bot and conversation records. RPC projections live in the conversion module.
use serde::{Deserialize, Serialize};
use sigo_types::id::{
    BotId, ConversationId, ConversationItemId, EnvironmentId, GuardrailRuleId, ReplyPartId, TurnId,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BotAvatar {
    pub seed: u32,
    pub tone: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BotGuardrailRule {
    pub id: GuardrailRuleId,
    pub label: String,
    pub description: String,
    pub enabled: bool,
    pub non_delegable: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pattern: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BotSummary {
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

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BotDocument {
    pub kind: String,
    pub file_name: String,
    pub content: String,
    pub updated_at: i64,
    pub updated_by: String,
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
    pub created_at: i64,
    pub payload_json: String,
}
