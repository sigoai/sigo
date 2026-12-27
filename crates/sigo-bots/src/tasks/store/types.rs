use super::{BotConversationItem, BotSummary, DecisionCardView, Deserialize, Serialize};
use sigo_types::id::{
    BotId, CoreId, DelegatedAnswerId, EnvironmentId, RunId, SpaceId, TaskCriterionId, TaskId,
};
use sigo_types::patch::Patch;

/// Terminal reference targeting a Bot-managed coding terminal (`BotTerminalRef`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BotTerminalRef {
    pub environment_id: EnvironmentId,
    pub core_id: CoreId,
    pub address: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub space_id: Option<SpaceId>,
}

/// Acceptance criterion attached to a BotTask (`BotTaskCriterion`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BotTaskCriterion {
    pub id: TaskCriterionId,
    pub text: String,
    pub status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

/// Numbered BotTask (`#1`, `#2`, ...) matching `@sigo/bots/contract` `BotTask`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BotTask {
    pub id: TaskId,
    pub bot_id: BotId,
    pub number: u32,
    pub title: String,
    pub source: String,
    pub acceptance_criteria: Vec<BotTaskCriterion>,
    pub status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub waiting_reason: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_terminal: Option<BotTerminalRef>,
    pub attempt_count: u32,
    pub retry_count: u32,
    pub max_retries: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pr_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pr_label: Option<String>,
    pub read: bool,
    pub created_at: i64,
    pub updated_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub completed_at: Option<i64>,
}

/// Internal durable run record in `bot_runs`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BotRunRow {
    pub id: RunId,
    pub task_id: TaskId,
    pub bot_id: BotId,
    pub attempt: u32,
    pub status: String,
    pub core_id: CoreId,
    pub terminal_address: String,
    pub space_id: Option<SpaceId>,
    pub worktree_path: Option<String>,
    pub repo_root: Option<String>,
    pub branch: Option<String>,
    pub command: Option<String>,
    pub started_at: i64,
    pub finished_at: Option<i64>,
    pub exit_summary: Option<String>,
    pub last_prompt_key: Option<String>,
}

/// Logged delegated answer matching `@sigo/bots/contract` `BotDelegatedAnswer`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BotDelegatedAnswer {
    pub id: DelegatedAnswerId,
    pub bot_id: BotId,
    pub task_id: TaskId,
    pub task_number: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub run_id: Option<RunId>,
    pub question: String,
    pub answer: String,
    pub policy_reason: String,
    pub corrected: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub correction_text: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub corrected_at: Option<i64>,
    pub created_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BotInboxAvatar {
    pub seed: u32,
    pub tone: u32,
}

/// Single-row BotTask Inbox projection matching `@sigo/bots/contract` `BotTaskInboxEntry`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BotTaskInboxEntry {
    pub kind: String,
    pub environment_id: EnvironmentId,
    pub bot_id: BotId,
    pub bot_name: String,
    pub bot_avatar: BotInboxAvatar,
    pub task_id: TaskId,
    pub task_number: u32,
    pub title: String,
    pub status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub waiting_reason: Option<String>,
    pub inbox_group: String,
    pub unread: bool,
    pub since: i64,
    pub updated_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pending_card: Option<DecisionCardView>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub terminal_ref: Option<BotTerminalRef>,
}

#[derive(Debug, Clone)]
pub struct CreateTaskInput {
    pub bot_id: BotId,
    pub title: String,
    pub source: String,
    pub acceptance_criteria: Vec<BotTaskCriterion>,
    pub status: String,
    pub max_retries: u32,
    pub now_ms: i64,
}

#[derive(Debug, Clone, Default)]
pub struct TaskPatch {
    pub status: Option<String>,
    pub waiting_reason: Patch<Option<String>>,
    pub active_terminal: Patch<Option<BotTerminalRef>>,
    pub attempt_count: Option<u32>,
    pub retry_count: Option<u32>,
    pub read: Option<bool>,
    pub pr_url: Patch<Option<String>>,
    pub pr_label: Patch<Option<String>>,
    pub acceptance_criteria: Option<Vec<BotTaskCriterion>>,
    pub completed_at: Patch<Option<i64>>,
    pub updated_at: i64,
}

#[derive(Debug, Clone)]
pub struct InsertRunInput {
    pub id: RunId,
    pub task_id: TaskId,
    pub bot_id: BotId,
    pub attempt: u32,
    pub core_id: CoreId,
    pub terminal_address: String,
    pub space_id: Option<SpaceId>,
    pub worktree_path: Option<String>,
    pub repo_root: Option<String>,
    pub branch: Option<String>,
    pub command: Option<String>,
    pub started_at: i64,
}

#[derive(Debug, Clone, Default)]
pub struct RunPatch {
    pub status: Option<String>,
    pub finished_at: Patch<Option<i64>>,
    pub exit_summary: Patch<Option<String>>,
    pub last_prompt_key: Patch<Option<String>>,
}

#[derive(Debug, Clone)]
pub struct InsertDelegatedInput {
    pub bot_id: BotId,
    pub task_id: TaskId,
    pub task_number: u32,
    pub run_id: Option<RunId>,
    pub question: String,
    pub answer: String,
    pub policy_reason: String,
    pub created_at: i64,
}

#[derive(Debug, Clone)]
pub struct OpenTaskCardOutcome {
    pub created: bool,
    pub card: DecisionCardView,
    pub item: Option<BotConversationItem>,
    pub task: Option<BotTask>,
    pub bot: BotSummary,
}

#[derive(Debug, Clone)]
pub struct CorrectDelegatedOutcome {
    pub delegated_answer: BotDelegatedAnswer,
    pub updated_item: Option<BotConversationItem>,
    pub bot: BotSummary,
}

#[derive(Debug, Clone)]
pub struct CancelTaskOutcome {
    pub task: BotTask,
    pub bot: BotSummary,
    pub expired_cards: Vec<DecisionCardView>,
}
