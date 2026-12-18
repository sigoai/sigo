//! Canonical Workspace replica domain types matching `@sigo/tasks/contract` and
//! `@sigo/workspaces/contract`.

use crate::sort_key::{document_short_id_from_id, generate_trailing_sort_key};
use serde::{Deserialize, Serialize};
use sigo_types::id::AccountId;

pub const REPLICA_DATABASE_FILE: &str = "workspace-replica.sqlite";

pub const TASKS_COLLECTION: &str = "tasks";
pub const TASK_STATUSES_COLLECTION: &str = "task_statuses";
pub const TASK_COMMENTS_COLLECTION: &str = "task_comments";
pub const DOCUMENTS_COLLECTION: &str = "documents";
pub const PROJECTS_COLLECTION: &str = "projects";
pub const PROJECT_EVENTS_COLLECTION: &str = "project_events";

pub const CREATE_TASK_MUTATION: &str = "tasks.create";
pub const MOVE_TASK_MUTATION: &str = "tasks.move";
pub const UPDATE_TASK_MUTATION: &str = "tasks.update";
pub const COMMENT_TASK_MUTATION: &str = "tasks.comment";
pub const CREATE_DOCUMENT_MUTATION: &str = "documents.create";
pub const GET_DOCUMENT_QUERY: &str = "documents.get";
pub const DEFAULT_NEW_TASK_STATUS_ID: &str = "status_planned";

/// 7 days in milliseconds (matches `WORKSPACE_MUTATION_RETENTION_MS`).
pub const WORKSPACE_MUTATION_RETENTION_MS: i64 = 7 * 24 * 60 * 60 * 1000;

/// Scope identifying a single `(service_origin, account_id)` replica partition and optional credential receipt.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WorkspaceReplicaScope {
    pub service: String,
    pub account_id: AccountId,
    pub receipt_id: Option<String>,
}

impl WorkspaceReplicaScope {
    pub fn scope_key(&self) -> String {
        workspace_scope_key(&self.service, self.account_id.as_str())
    }
}

/// Canonical SQLite scope key matching `crates/sigo-cli/src/completion.rs` and TS `workspaceScopeKey`.
pub fn workspace_scope_key(service: &str, account_id: &str) -> String {
    serde_json::json!([service, account_id]).to_string()
}

pub fn is_replica_collection(collection: &str) -> bool {
    matches!(
        collection,
        TASKS_COLLECTION
            | TASK_STATUSES_COLLECTION
            | TASK_COMMENTS_COLLECTION
            | DOCUMENTS_COLLECTION
            | PROJECTS_COLLECTION
            | PROJECT_EVENTS_COLLECTION
    )
}

pub fn is_valid_workspace_key(key: &str) -> bool {
    let bytes = key.as_bytes();
    (2..=5).contains(&bytes.len()) && bytes.iter().all(|b| b.is_ascii_uppercase())
}

pub fn format_task_identifier(workspace_key: &str, number: i64) -> String {
    format!("{workspace_key}-{number}")
}

/// Parses `<KEY>-<number>` (case-insensitive key of 2..=5 ASCII letters, positive integer number).
pub fn parse_task_identifier(raw: &str) -> Option<(String, i64)> {
    let trimmed = raw.trim();
    let (raw_key, raw_num) = trimmed.split_once('-')?;
    if !(2..=5).contains(&raw_key.len()) || !raw_key.bytes().all(|b| b.is_ascii_alphabetic()) {
        return None;
    }
    if raw_num.is_empty()
        || raw_num.starts_with('0')
        || !raw_num.bytes().all(|b| b.is_ascii_digit())
    {
        return None;
    }
    let number: i64 = raw_num.parse().ok()?;
    if number <= 0 {
        return None;
    }
    Some((raw_key.to_ascii_uppercase(), number))
}

/// Validates a calendar date in `YYYY-MM-DD` format (rejecting impossible dates such as `2026-02-29`).
pub fn is_valid_iso_date(value: &str) -> bool {
    let bytes = value.as_bytes();
    if bytes.len() != 10 || bytes[4] != b'-' || bytes[7] != b'-' {
        return false;
    }
    let Ok(year) = value[0..4].parse::<i32>() else {
        return false;
    };
    let Ok(month) = value[5..7].parse::<u32>() else {
        return false;
    };
    let Ok(day) = value[8..10].parse::<u32>() else {
        return false;
    };
    if !(1..=12).contains(&month) || day == 0 {
        return false;
    }
    let leap = (year % 4 == 0 && year % 100 != 0) || (year % 400 == 0);
    let max_day = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if leap => 29,
        2 => 28,
        _ => return false,
    };
    day <= max_day
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TaskPriority {
    Urgent,
    High,
    Medium,
    Low,
    None,
}

impl TaskPriority {
    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "urgent" => Some(Self::Urgent),
            "high" => Some(Self::High),
            "medium" => Some(Self::Medium),
            "low" => Some(Self::Low),
            "none" => Some(Self::None),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Urgent => "urgent",
            Self::High => "high",
            Self::Medium => "medium",
            Self::Low => "low",
            Self::None => "none",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Urgent => "Urgent",
            Self::High => "High",
            Self::Medium => "Medium",
            Self::Low => "Low",
            Self::None => "No priority",
        }
    }

    pub fn weight(self) -> u8 {
        match self {
            Self::Urgent => 0,
            Self::High => 1,
            Self::Medium => 2,
            Self::Low => 3,
            Self::None => 4,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TaskStatusCategory {
    Backlog,
    Unstarted,
    Started,
    Completed,
    Canceled,
}

impl TaskStatusCategory {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Backlog => "backlog",
            Self::Unstarted => "unstarted",
            Self::Started => "started",
            Self::Completed => "completed",
            Self::Canceled => "canceled",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            "backlog" => Some(Self::Backlog),
            "unstarted" => Some(Self::Unstarted),
            "started" => Some(Self::Started),
            "completed" => Some(Self::Completed),
            "canceled" => Some(Self::Canceled),
            _ => None,
        }
    }

    pub fn list_order() -> &'static [Self] {
        &[
            Self::Started,
            Self::Unstarted,
            Self::Backlog,
            Self::Completed,
            Self::Canceled,
        ]
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TaskStatusRole {
    NewTask,
    WorkStarted,
    ReviewRequested,
    ChangesRequested,
    Accepted,
    Canceled,
    Duplicate,
}

impl TaskStatusRole {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::NewTask => "new_task",
            Self::WorkStarted => "work_started",
            Self::ReviewRequested => "review_requested",
            Self::ChangesRequested => "changes_requested",
            Self::Accepted => "accepted",
            Self::Canceled => "canceled",
            Self::Duplicate => "duplicate",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            "new_task" => Some(Self::NewTask),
            "work_started" => Some(Self::WorkStarted),
            "review_requested" => Some(Self::ReviewRequested),
            "changes_requested" => Some(Self::ChangesRequested),
            "accepted" => Some(Self::Accepted),
            "canceled" => Some(Self::Canceled),
            "duplicate" => Some(Self::Duplicate),
            _ => None,
        }
    }

    pub fn allowed_categories(self) -> &'static [TaskStatusCategory] {
        match self {
            Self::NewTask => &[TaskStatusCategory::Backlog, TaskStatusCategory::Unstarted],
            Self::WorkStarted | Self::ReviewRequested | Self::ChangesRequested => {
                &[TaskStatusCategory::Started]
            }
            Self::Accepted => &[TaskStatusCategory::Completed],
            Self::Canceled | Self::Duplicate => &[TaskStatusCategory::Canceled],
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskStatusRow {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub name_key: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub color: String,
    pub category: TaskStatusCategory,
    pub position: i64,
    #[serde(default)]
    pub roles: Vec<TaskStatusRole>,
    #[serde(default)]
    pub merged_into_id: Option<String>,
    #[serde(default)]
    pub deleted_at: Option<i64>,
    #[serde(default)]
    pub anchor: Option<String>,
    #[serde(default)]
    pub is_default: bool,
    #[serde(default)]
    pub created_by: String,
    #[serde(default)]
    pub updated_by: String,
    #[serde(default)]
    pub created_at: i64,
    #[serde(default)]
    pub updated_at: i64,
}

pub fn default_task_statuses() -> Vec<TaskStatusRow> {
    vec![
        TaskStatusRow {
            id: "status_backlog".to_owned(),
            name: "Backlog".to_owned(),
            name_key: "backlog".to_owned(),
            description: String::new(),
            color: "label-gray".to_owned(),
            category: TaskStatusCategory::Backlog,
            position: 0,
            roles: Vec::new(),
            merged_into_id: None,
            deleted_at: None,
            anchor: None,
            is_default: false,
            created_by: String::new(),
            updated_by: String::new(),
            created_at: 0,
            updated_at: 0,
        },
        TaskStatusRow {
            id: "status_planned".to_owned(),
            name: "Planned".to_owned(),
            name_key: "planned".to_owned(),
            description: String::new(),
            color: "label-gray".to_owned(),
            category: TaskStatusCategory::Unstarted,
            position: 0,
            roles: vec![TaskStatusRole::NewTask],
            merged_into_id: None,
            deleted_at: None,
            anchor: None,
            is_default: true,
            created_by: String::new(),
            updated_by: String::new(),
            created_at: 0,
            updated_at: 0,
        },
        TaskStatusRow {
            id: "status_in_progress".to_owned(),
            name: "In progress".to_owned(),
            name_key: "in progress".to_owned(),
            description: String::new(),
            color: "label-yellow".to_owned(),
            category: TaskStatusCategory::Started,
            position: 0,
            roles: vec![TaskStatusRole::WorkStarted],
            merged_into_id: None,
            deleted_at: None,
            anchor: Some("in_progress".to_owned()),
            is_default: false,
            created_by: String::new(),
            updated_by: String::new(),
            created_at: 0,
            updated_at: 0,
        },
        TaskStatusRow {
            id: "status_in_review".to_owned(),
            name: "In review".to_owned(),
            name_key: "in review".to_owned(),
            description: String::new(),
            color: "label-blue".to_owned(),
            category: TaskStatusCategory::Started,
            position: 1,
            roles: vec![TaskStatusRole::ReviewRequested],
            merged_into_id: None,
            deleted_at: None,
            anchor: Some("in_review".to_owned()),
            is_default: false,
            created_by: String::new(),
            updated_by: String::new(),
            created_at: 0,
            updated_at: 0,
        },
        TaskStatusRow {
            id: "status_changes_requested".to_owned(),
            name: "Changes requested".to_owned(),
            name_key: "changes requested".to_owned(),
            description: String::new(),
            color: "label-red".to_owned(),
            category: TaskStatusCategory::Started,
            position: 2,
            roles: vec![TaskStatusRole::ChangesRequested],
            merged_into_id: None,
            deleted_at: None,
            anchor: Some("changes_requested".to_owned()),
            is_default: false,
            created_by: String::new(),
            updated_by: String::new(),
            created_at: 0,
            updated_at: 0,
        },
        TaskStatusRow {
            id: "status_accepted".to_owned(),
            name: "Accepted".to_owned(),
            name_key: "accepted".to_owned(),
            description: String::new(),
            color: "label-green".to_owned(),
            category: TaskStatusCategory::Completed,
            position: 0,
            roles: vec![TaskStatusRole::Accepted],
            merged_into_id: None,
            deleted_at: None,
            anchor: Some("accepted".to_owned()),
            is_default: false,
            created_by: String::new(),
            updated_by: String::new(),
            created_at: 0,
            updated_at: 0,
        },
        TaskStatusRow {
            id: "status_canceled".to_owned(),
            name: "Canceled".to_owned(),
            name_key: "canceled".to_owned(),
            description: String::new(),
            color: "label-gray".to_owned(),
            category: TaskStatusCategory::Canceled,
            position: 0,
            roles: vec![TaskStatusRole::Canceled],
            merged_into_id: None,
            deleted_at: None,
            anchor: Some("canceled".to_owned()),
            is_default: false,
            created_by: String::new(),
            updated_by: String::new(),
            created_at: 0,
            updated_at: 0,
        },
        TaskStatusRow {
            id: "status_duplicate".to_owned(),
            name: "Duplicate".to_owned(),
            name_key: "duplicate".to_owned(),
            description: String::new(),
            color: "label-gray".to_owned(),
            category: TaskStatusCategory::Canceled,
            position: 1,
            roles: vec![TaskStatusRole::Duplicate],
            merged_into_id: None,
            deleted_at: None,
            anchor: Some("duplicate".to_owned()),
            is_default: false,
            created_by: String::new(),
            updated_by: String::new(),
            created_at: 0,
            updated_at: 0,
        },
    ]
}

/// Follows `merged_into_id` from a stored status reference to a live, non-merged status.
pub fn resolve_task_status<'a>(
    status_id: &str,
    statuses: &'a [TaskStatusRow],
) -> Option<&'a TaskStatusRow> {
    let mut visited = std::collections::HashSet::new();
    let mut current = statuses.iter().find(|status| status.id == status_id)?;
    loop {
        if !visited.insert(current.id.as_str()) {
            return None;
        }
        if current.deleted_at.is_none() && current.merged_into_id.is_none() {
            return Some(current);
        }
        let next_id = current.merged_into_id.as_deref()?;
        current = statuses.iter().find(|status| status.id == next_id)?;
    }
}

/// Full Task row matching `taskRowSchema`.
///
/// NOTE: `deleted_at` MUST always serialize (including `null`) so `crates/sigo-cli/src/completion.rs`'s
/// `json_type(entity.data, '$.deletedAt') = 'null'` filter matches offline tasks!
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskRow {
    pub id: String,
    pub number: Option<i64>,
    pub identifier: Option<String>,
    pub title: String,
    pub status_id: String,
    pub priority: TaskPriority,
    pub owner_id: Option<String>,
    pub due_date: Option<String>,
    #[serde(default)]
    pub description_markdown: String,
    #[serde(default = "default_description_source")]
    pub description_source: String,
    pub project_id: Option<String>,
    pub parent_task_id: Option<String>,
    #[serde(default)]
    pub sort_key: Option<String>,
    pub created_by: String,
    pub created_at: i64,
    pub updated_at: i64,
    pub deleted_at: Option<i64>,
    pub deleted_by: Option<String>,
}

fn default_description_source() -> String {
    "client".to_owned()
}

/// Task row emitted by `task list` (omits `descriptionMarkdown`, matching `replicaTaskListRowSchema`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskListRow {
    pub id: String,
    pub number: Option<i64>,
    pub identifier: Option<String>,
    pub title: String,
    pub status_id: String,
    pub priority: TaskPriority,
    pub owner_id: Option<String>,
    pub due_date: Option<String>,
    pub description_source: String,
    pub project_id: Option<String>,
    pub parent_task_id: Option<String>,
    #[serde(default)]
    pub sort_key: Option<String>,
    pub created_by: String,
    pub created_at: i64,
    pub updated_at: i64,
    pub deleted_at: Option<i64>,
    pub deleted_by: Option<String>,
}

impl From<TaskRow> for TaskListRow {
    fn from(task: TaskRow) -> Self {
        Self {
            id: task.id,
            number: task.number,
            identifier: task.identifier,
            title: task.title,
            status_id: task.status_id,
            priority: task.priority,
            owner_id: task.owner_id,
            due_date: task.due_date,
            description_source: task.description_source,
            project_id: task.project_id,
            parent_task_id: task.parent_task_id,
            sort_key: task.sort_key,
            created_by: task.created_by,
            created_at: task.created_at,
            updated_at: task.updated_at,
            deleted_at: task.deleted_at,
            deleted_by: task.deleted_by,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskComment {
    pub id: String,
    pub task_id: String,
    pub body: String,
    pub author_id: String,
    pub created_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskProjectContext {
    pub id: String,
    pub brief_markdown: String,
    pub default_repository: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredProjectProjection {
    pub id: String,
    #[serde(default)]
    pub brief_markdown: String,
    #[serde(default)]
    pub repositories: Vec<String>,
    #[serde(default)]
    pub deleted_at: Option<i64>,
}

impl StoredProjectProjection {
    pub fn into_task_context(self) -> Option<TaskProjectContext> {
        if self.deleted_at.is_some() {
            return None;
        }
        Some(TaskProjectContext {
            id: self.id,
            brief_markdown: self.brief_markdown,
            default_repository: self.repositories.into_iter().next(),
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceDocumentListItem {
    pub id: String,
    #[serde(default)]
    pub short_id: String,
    pub parent_id: Option<String>,
    #[serde(default)]
    pub sort_key: String,
    #[serde(default)]
    pub project_id: Option<String>,
    pub title: String,
    #[serde(default)]
    pub icon: Option<String>,
    #[serde(default)]
    pub created_by: Option<String>,
    #[serde(default)]
    pub last_edited_by: Option<String>,
    #[serde(default)]
    pub last_edited_at: Option<i64>,
    #[serde(default)]
    pub deleted_at: Option<i64>,
    #[serde(default)]
    pub deleted_by: Option<String>,
    #[serde(default)]
    pub deleted_by_name: Option<String>,
    #[serde(default)]
    pub delete_root_id: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

impl WorkspaceDocumentListItem {
    /// Ensures `short_id` and `sort_key` are populated when deserialized from a legacy row.
    pub fn with_defaults(mut self) -> Self {
        if self.short_id.is_empty()
            && let Some(short) = document_short_id_from_id(&self.id)
        {
            self.short_id = short;
        }
        if self.sort_key.is_empty() {
            self.sort_key = generate_trailing_sort_key(None);
        }
        self
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceDocument {
    pub id: String,
    #[serde(default)]
    pub short_id: String,
    pub parent_id: Option<String>,
    #[serde(default)]
    pub sort_key: String,
    #[serde(default)]
    pub project_id: Option<String>,
    pub title: String,
    #[serde(default)]
    pub icon: Option<String>,
    #[serde(default)]
    pub created_by: Option<String>,
    #[serde(default)]
    pub last_edited_by: Option<String>,
    #[serde(default)]
    pub last_edited_at: Option<i64>,
    #[serde(default)]
    pub deleted_at: Option<i64>,
    #[serde(default)]
    pub deleted_by: Option<String>,
    #[serde(default)]
    pub deleted_by_name: Option<String>,
    #[serde(default)]
    pub delete_root_id: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
    pub markdown: String,
    #[serde(default)]
    pub plain_text: String,
    #[serde(default)]
    pub block_count: i64,
    #[serde(default)]
    pub word_count: i64,
    #[serde(default)]
    pub revision_number: i64,
}

impl WorkspaceDocument {
    /// Wraps metadata-only replica row with empty content fields for offline/fallback reads.
    pub fn from_empty_content(item: WorkspaceDocumentListItem) -> Self {
        Self {
            id: item.id,
            short_id: item.short_id,
            parent_id: item.parent_id,
            sort_key: item.sort_key,
            project_id: item.project_id,
            title: item.title,
            icon: item.icon,
            created_by: item.created_by,
            last_edited_by: item.last_edited_by,
            last_edited_at: item.last_edited_at,
            deleted_at: item.deleted_at,
            deleted_by: item.deleted_by,
            deleted_by_name: item.deleted_by_name,
            delete_root_id: item.delete_root_id,
            created_at: item.created_at,
            updated_at: item.updated_at,
            markdown: String::new(),
            plain_text: String::new(),
            block_count: 0,
            word_count: 0,
            revision_number: 0,
        }
    }

    pub fn with_defaults(mut self) -> Self {
        if self.short_id.is_empty()
            && let Some(short) = document_short_id_from_id(&self.id)
        {
            self.short_id = short;
        }
        if self.sort_key.is_empty() {
            self.sort_key = generate_trailing_sort_key(None);
        }
        self
    }
}

impl From<WorkspaceDocument> for WorkspaceDocumentListItem {
    fn from(doc: WorkspaceDocument) -> Self {
        Self {
            id: doc.id,
            short_id: doc.short_id,
            parent_id: doc.parent_id,
            sort_key: doc.sort_key,
            project_id: doc.project_id,
            title: doc.title,
            icon: doc.icon,
            created_by: doc.created_by,
            last_edited_by: doc.last_edited_by,
            last_edited_at: doc.last_edited_at,
            deleted_at: doc.deleted_at,
            deleted_by: doc.deleted_by,
            deleted_by_name: doc.deleted_by_name,
            delete_root_id: doc.delete_root_id,
            created_at: doc.created_at,
            updated_at: doc.updated_at,
        }
    }
}
