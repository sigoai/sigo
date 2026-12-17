//! Canonical Workspace replica domain types, Task query/filter engine, optimistic overlay,
//! and Protobuf conversions matching `@sigo/tasks/contract` and `@sigo/workspaces/contract`.

use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use sigo_protocol::workspaces::v1::{
    DocumentEntry, DocumentListItemEntry, ReplicaCacheInfo, TaskCommentEntry, TaskEntry,
    TaskProjectContextEntry, TaskStatusEntry, WorkspaceEntry,
};
use sigo_service_client::workspaces::{Workspace, WorkspaceRole};

use super::projects::{
    CREATE_PROJECT_MUTATION, DELETE_PROJECT_MUTATION, RESTORE_PROJECT_MUTATION,
    UPDATE_PROJECT_MUTATION, WorkspaceProject, is_strict_uuid, validate_project_mutation,
};
use super::sort_key::{
    MoveTaskPositionInput, document_short_id_from_id, generate_trailing_sort_key,
    order_task_insertion, preview_task_move, task_siblings,
};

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
    pub account_id: String,
    pub receipt_id: Option<String>,
}

impl WorkspaceReplicaScope {
    pub fn scope_key(&self) -> String {
        workspace_scope_key(&self.service, &self.account_id)
    }
}

/// Canonical SQLite scope key matching `crates/sigo/src/completion.rs` and TS `workspaceScopeKey`.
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

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskStatusRow {
    pub id: String,
    pub name: String,
    pub category: TaskStatusCategory,
    pub position: i64,
    pub anchor: Option<String>,
    pub is_default: bool,
}

pub fn default_task_statuses() -> Vec<TaskStatusRow> {
    vec![
        TaskStatusRow {
            id: "status_backlog".to_owned(),
            name: "Backlog".to_owned(),
            category: TaskStatusCategory::Backlog,
            position: 0,
            anchor: None,
            is_default: false,
        },
        TaskStatusRow {
            id: "status_planned".to_owned(),
            name: "Planned".to_owned(),
            category: TaskStatusCategory::Unstarted,
            position: 0,
            anchor: None,
            is_default: true,
        },
        TaskStatusRow {
            id: "status_in_progress".to_owned(),
            name: "In progress".to_owned(),
            category: TaskStatusCategory::Started,
            position: 0,
            anchor: Some("in_progress".to_owned()),
            is_default: false,
        },
        TaskStatusRow {
            id: "status_in_review".to_owned(),
            name: "In review".to_owned(),
            category: TaskStatusCategory::Started,
            position: 1,
            anchor: Some("in_review".to_owned()),
            is_default: false,
        },
        TaskStatusRow {
            id: "status_changes_requested".to_owned(),
            name: "Changes requested".to_owned(),
            category: TaskStatusCategory::Started,
            position: 2,
            anchor: Some("changes_requested".to_owned()),
            is_default: false,
        },
        TaskStatusRow {
            id: "status_accepted".to_owned(),
            name: "Accepted".to_owned(),
            category: TaskStatusCategory::Completed,
            position: 0,
            anchor: Some("accepted".to_owned()),
            is_default: false,
        },
        TaskStatusRow {
            id: "status_canceled".to_owned(),
            name: "Canceled".to_owned(),
            category: TaskStatusCategory::Canceled,
            position: 0,
            anchor: Some("canceled".to_owned()),
            is_default: false,
        },
        TaskStatusRow {
            id: "status_duplicate".to_owned(),
            name: "Duplicate".to_owned(),
            category: TaskStatusCategory::Canceled,
            position: 1,
            anchor: Some("duplicate".to_owned()),
            is_default: false,
        },
    ]
}

/// Full Task row matching `taskRowSchema`.
///
/// NOTE: `deleted_at` MUST always serialize (including `null`) so `crates/sigo/src/completion.rs`'s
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

#[allow(clippy::too_many_arguments)]
pub fn create_workspace_document_list_item(
    id: String,
    title: String,
    parent_id: Option<String>,
    project_id: Option<String>,
    sort_key: Option<String>,
    icon: Option<String>,
    now: i64,
    actor_account_id: Option<String>,
) -> WorkspaceDocumentListItem {
    let short_id = document_short_id_from_id(&id).unwrap_or_default();
    let sort_key = sort_key
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| generate_trailing_sort_key(None));
    WorkspaceDocumentListItem {
        id,
        short_id,
        parent_id,
        sort_key,
        project_id,
        title,
        icon,
        created_by: actor_account_id.clone(),
        last_edited_by: actor_account_id,
        last_edited_at: Some(now),
        deleted_at: None,
        deleted_by: None,
        deleted_by_name: None,
        delete_root_id: None,
        created_at: now,
        updated_at: now,
    }
}

/// Builds the optimistic metadata-only Document map from pending and recently-confirmed
/// `documents.create` outbox entries (matching `queuedDocuments` in `workspace-replica-documents.ts`).
pub fn queued_documents(
    entries: &[OutboxEntry],
    role: WorkspaceRole,
) -> HashMap<String, WorkspaceDocumentListItem> {
    let mut documents = HashMap::new();
    if role == WorkspaceRole::Guest {
        return documents;
    }
    for entry in entries {
        if entry.mutation.mutation_type != CREATE_DOCUMENT_MUTATION {
            continue;
        }
        let Some(obj) = entry.mutation.payload.as_object() else {
            continue;
        };
        let Some(id) = obj.get("id").and_then(Value::as_str) else {
            continue;
        };
        if let Some(ref result) = entry.result
            && let Some(doc_val) = result.get("document")
            && let Ok(confirmed) =
                serde_json::from_value::<WorkspaceDocumentListItem>(doc_val.clone())
        {
            documents.insert(id.to_owned(), confirmed.with_defaults());
            continue;
        }
        let title = obj
            .get("title")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_owned();
        let parent_id = obj
            .get("parentId")
            .and_then(Value::as_str)
            .map(ToOwned::to_owned);
        let project_id = obj
            .get("projectId")
            .and_then(Value::as_str)
            .map(ToOwned::to_owned);
        let sort_key = obj
            .get("sortKey")
            .and_then(Value::as_str)
            .map(ToOwned::to_owned);
        let icon = obj
            .get("icon")
            .and_then(Value::as_str)
            .map(|s| s.trim().to_owned())
            .filter(|s| !s.is_empty());
        documents.insert(
            id.to_owned(),
            create_workspace_document_list_item(
                id.to_owned(),
                title,
                parent_id,
                project_id,
                sort_key,
                icon,
                entry.queued_at,
                None,
            ),
        );
    }
    documents
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct TaskFilters {
    pub status: Option<String>,
    pub priority: Option<TaskPriority>,
    pub owner: Option<String>,
    pub search: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReplicaMutation {
    pub mutation_id: String,
    #[serde(rename = "type")]
    pub mutation_type: String,
    pub payload: Value,
}

#[derive(Debug, Clone, PartialEq)]
pub struct OutboxEntry {
    pub workspace_id: String,
    pub mutation: ReplicaMutation,
    pub queued_at: i64,
    pub first_attempt_at: Option<i64>,
    pub ack_seq: Option<i64>,
    pub result: Option<Value>,
    pub error_code: Option<String>,
    pub finished_at: Option<i64>,
}

#[derive(Debug, Clone, PartialEq)]
pub enum MutationOutcome {
    Pending,
    Confirmed {
        seq: i64,
        result: Value,
    },
    Rejected {
        code: String,
        message: Option<String>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReplicaEntity {
    pub collection: String,
    pub id: String,
    pub number: Option<i64>,
    pub data_json: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ReplicaChange {
    Upsert(ReplicaEntity),
    Delete { collection: String, id: String },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WorkspaceSyncMetadata {
    pub key: String,
    pub role: WorkspaceRole,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CacheInfo {
    pub synced_at: i64,
    pub age_ms: i64,
}

/// Why a synced row or a mutation payload was rejected.
#[derive(Debug, thiserror::Error)]
pub enum ReplicaValidationError {
    /// A fixed rule of the Workspace contract was broken.
    #[error("{0}")]
    Rule(&'static str),

    #[error("missing {0}")]
    Missing(&'static str),

    #[error("invalid {0}")]
    Invalid(&'static str),

    #[error("{0} must be a UUID string")]
    NotUuid(&'static str),

    #[error("unexpected field: {0}")]
    UnexpectedField(String),

    #[error("unexpected field in tasks.move: {0}")]
    UnexpectedMoveField(String),

    #[error("missing id in {0} entity")]
    MissingEntityId(String),

    #[error("unsupported mutation type: {0}")]
    UnsupportedMutation(String),

    #[error("unsupported project mutation: {0}")]
    UnsupportedProjectMutation(String),

    #[error("invalid {what}: {source}")]
    Row {
        what: &'static str,
        source: serde_json::Error,
    },

    #[error("serialize {what}: {source}")]
    Serialize {
        what: &'static str,
        source: serde_json::Error,
    },
}

/// Validates and extracts a `ReplicaEntity` from a raw sync item, consuming `value` to avoid extra clones.
pub fn parse_replica_entity(
    collection: &str,
    value: Value,
) -> Result<Option<ReplicaEntity>, ReplicaValidationError> {
    if !is_replica_collection(collection) {
        return Ok(None);
    }
    match collection {
        TASKS_COLLECTION => {
            let task: TaskRow =
                serde_json::from_value(value).map_err(|source| ReplicaValidationError::Row {
                    what: "task row",
                    source,
                })?;
            if task.id.is_empty() || task.id.len() > 64 {
                return Err(ReplicaValidationError::Rule("invalid task id"));
            }
            let data_json = serde_json::to_string(&task).map_err(|source| {
                ReplicaValidationError::Serialize {
                    what: "task",
                    source,
                }
            })?;
            Ok(Some(ReplicaEntity {
                collection: collection.to_owned(),
                id: task.id,
                number: task.number,
                data_json,
            }))
        }
        TASK_STATUSES_COLLECTION => {
            let status: TaskStatusRow =
                serde_json::from_value(value).map_err(|source| ReplicaValidationError::Row {
                    what: "task status",
                    source,
                })?;
            let data_json = serde_json::to_string(&status).map_err(|source| {
                ReplicaValidationError::Serialize {
                    what: "status",
                    source,
                }
            })?;
            Ok(Some(ReplicaEntity {
                collection: collection.to_owned(),
                id: status.id,
                number: None,
                data_json,
            }))
        }
        TASK_COMMENTS_COLLECTION => {
            let comment: TaskComment =
                serde_json::from_value(value).map_err(|source| ReplicaValidationError::Row {
                    what: "task comment",
                    source,
                })?;
            let data_json = serde_json::to_string(&comment).map_err(|source| {
                ReplicaValidationError::Serialize {
                    what: "comment",
                    source,
                }
            })?;
            Ok(Some(ReplicaEntity {
                collection: collection.to_owned(),
                id: comment.id,
                number: None,
                data_json,
            }))
        }
        DOCUMENTS_COLLECTION => {
            let doc: WorkspaceDocumentListItem =
                serde_json::from_value::<WorkspaceDocumentListItem>(value)
                    .map_err(|source| ReplicaValidationError::Row {
                        what: "document row",
                        source,
                    })?
                    .with_defaults();
            if uuid::Uuid::parse_str(&doc.id).is_err() {
                return Err(ReplicaValidationError::Rule("invalid document id"));
            }
            let data_json = serde_json::to_string(&doc).map_err(|source| {
                ReplicaValidationError::Serialize {
                    what: "document",
                    source,
                }
            })?;
            Ok(Some(ReplicaEntity {
                collection: collection.to_owned(),
                id: doc.id,
                number: None,
                data_json,
            }))
        }
        PROJECTS_COLLECTION => {
            let project: WorkspaceProject = serde_json::from_value::<WorkspaceProject>(value)
                .map_err(|source| ReplicaValidationError::Row {
                    what: "project row",
                    source,
                })?
                .with_default_short_id();
            if !is_strict_uuid(&project.id) {
                return Err(ReplicaValidationError::Rule("invalid project id"));
            }
            let data_json = serde_json::to_string(&project).map_err(|source| {
                ReplicaValidationError::Serialize {
                    what: "project",
                    source,
                }
            })?;
            Ok(Some(ReplicaEntity {
                collection: collection.to_owned(),
                id: project.id,
                number: None,
                data_json,
            }))
        }
        PROJECT_EVENTS_COLLECTION => {
            let id = value
                .get("id")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| ReplicaValidationError::MissingEntityId(collection.to_owned()))?
                .to_owned();
            let data_json = serde_json::to_string(&value).map_err(|source| {
                ReplicaValidationError::Serialize {
                    what: "entity",
                    source,
                }
            })?;
            Ok(Some(ReplicaEntity {
                collection: collection.to_owned(),
                id,
                number: None,
                data_json,
            }))
        }
        _ => Ok(None),
    }
}

/// Validates a Task mutation (`tasks.create`, `tasks.update`, `tasks.comment`) before enqueueing.
pub fn validate_replica_mutation(mutation: &ReplicaMutation) -> Result<(), ReplicaValidationError> {
    if uuid::Uuid::parse_str(&mutation.mutation_id).is_err() {
        return Err(ReplicaValidationError::Rule("mutationId must be a UUID"));
    }
    let Some(obj) = mutation.payload.as_object() else {
        return Err(ReplicaValidationError::Rule(
            "mutation payload must be an object",
        ));
    };
    match mutation.mutation_type.as_str() {
        CREATE_TASK_MUTATION => {
            validate_id_field(obj, "id")?;
            validate_title_field(obj, "title", true)?;
            validate_optional_task_fields(obj)?;
            if let Some(val) = obj.get("beforeTaskId") {
                let s = val.as_str().ok_or(ReplicaValidationError::Rule(
                    "beforeTaskId must be a string",
                ))?;
                if s.is_empty() || s.len() > 64 {
                    return Err(ReplicaValidationError::Rule("invalid beforeTaskId"));
                }
            }
            Ok(())
        }
        MOVE_TASK_MUTATION => validate_move_task_payload(obj),
        UPDATE_TASK_MUTATION => {
            validate_id_field(obj, "id")?;
            validate_title_field(obj, "title", false)?;
            validate_optional_task_fields(obj)?;
            Ok(())
        }
        COMMENT_TASK_MUTATION => {
            validate_id_field(obj, "id")?;
            validate_id_field(obj, "taskId")?;
            let body = obj
                .get("body")
                .and_then(Value::as_str)
                .map(str::trim)
                .ok_or(ReplicaValidationError::Rule("comment body is required"))?;
            if body.is_empty() || body.chars().count() > 4000 {
                return Err(ReplicaValidationError::Rule(
                    "comment body must be 1..=4000 characters",
                ));
            }
            Ok(())
        }
        CREATE_DOCUMENT_MUTATION => {
            validate_uuid_field(obj, "id", true)?;
            let title = obj
                .get("title")
                .and_then(Value::as_str)
                .map(str::trim)
                .ok_or(ReplicaValidationError::Rule("title is required"))?;
            if title.chars().count() > 256 {
                return Err(ReplicaValidationError::Rule(
                    "title must be at most 256 characters",
                ));
            }
            validate_uuid_field(obj, "parentId", false)?;
            validate_uuid_field(obj, "projectId", false)?;
            if let Some(val) = obj.get("sortKey") {
                let s = val
                    .as_str()
                    .ok_or(ReplicaValidationError::Rule("sortKey must be a string"))?;
                if s.is_empty() || s.chars().count() > 256 {
                    return Err(ReplicaValidationError::Rule(
                        "sortKey must be 1..=256 characters",
                    ));
                }
            }
            if let Some(val) = obj.get("icon")
                && !val.is_null()
            {
                let s = val
                    .as_str()
                    .map(str::trim)
                    .ok_or(ReplicaValidationError::Rule(
                        "icon must be a string or null",
                    ))?;
                if s.is_empty() || s.chars().count() > 64 {
                    return Err(ReplicaValidationError::Rule(
                        "icon must be 1..=64 characters",
                    ));
                }
            }
            Ok(())
        }
        CREATE_PROJECT_MUTATION
        | UPDATE_PROJECT_MUTATION
        | DELETE_PROJECT_MUTATION
        | RESTORE_PROJECT_MUTATION => {
            validate_project_mutation(&mutation.mutation_type, &mutation.payload)
        }
        other => Err(ReplicaValidationError::UnsupportedMutation(
            other.to_owned(),
        )),
    }
}

fn validate_uuid_field(
    obj: &serde_json::Map<String, Value>,
    key: &'static str,
    required: bool,
) -> Result<(), ReplicaValidationError> {
    match obj.get(key) {
        None => {
            if required {
                Err(ReplicaValidationError::Missing(key))
            } else {
                Ok(())
            }
        }
        Some(Value::String(s)) => {
            if uuid::Uuid::parse_str(s).is_err() {
                Err(ReplicaValidationError::Invalid(key))
            } else {
                Ok(())
            }
        }
        Some(_) => Err(ReplicaValidationError::NotUuid(key)),
    }
}

fn validate_id_field(
    obj: &serde_json::Map<String, Value>,
    key: &'static str,
) -> Result<(), ReplicaValidationError> {
    let val = obj
        .get(key)
        .and_then(Value::as_str)
        .ok_or(ReplicaValidationError::Missing(key))?;
    if val.is_empty() || val.len() > 64 {
        return Err(ReplicaValidationError::Invalid(key));
    }
    Ok(())
}

fn validate_title_field(
    obj: &serde_json::Map<String, Value>,
    key: &'static str,
    required: bool,
) -> Result<(), ReplicaValidationError> {
    match obj.get(key) {
        None => {
            if required {
                Err(ReplicaValidationError::Rule("title is required"))
            } else {
                Ok(())
            }
        }
        Some(Value::String(s)) => {
            let trimmed = s.trim();
            if trimmed.is_empty() || trimmed.chars().count() > 500 {
                Err(ReplicaValidationError::Rule(
                    "title must be 1..=500 characters",
                ))
            } else {
                Ok(())
            }
        }
        Some(_) => Err(ReplicaValidationError::Rule("title must be a string")),
    }
}

fn validate_move_task_payload(
    obj: &serde_json::Map<String, Value>,
) -> Result<(), ReplicaValidationError> {
    if obj.contains_key("undoOperationId") {
        if obj.len() != 1 {
            return Err(ReplicaValidationError::Rule(
                "unexpected fields in tasks.move undo payload",
            ));
        }
        let op = obj.get("undoOperationId").and_then(Value::as_str).ok_or(
            ReplicaValidationError::Rule("undoOperationId must be a string"),
        )?;
        if op.is_empty() {
            return Err(ReplicaValidationError::Rule(
                "undoOperationId must not be empty",
            ));
        }
        return Ok(());
    }
    for key in obj.keys() {
        if !matches!(
            key.as_str(),
            "ids" | "parentTaskId" | "beforeTaskId" | "keepPositionInParent"
        ) {
            return Err(ReplicaValidationError::UnexpectedMoveField(key.clone()));
        }
    }
    let ids = obj
        .get("ids")
        .and_then(Value::as_array)
        .ok_or(ReplicaValidationError::Rule(
            "tasks.move requires ids array",
        ))?;
    if ids.is_empty() {
        return Err(ReplicaValidationError::Rule(
            "tasks.move ids must not be empty",
        ));
    }
    for id in ids {
        let s = id.as_str().ok_or(ReplicaValidationError::Rule(
            "tasks.move id must be a string",
        ))?;
        if s.is_empty() || s.len() > 64 {
            return Err(ReplicaValidationError::Rule("invalid tasks.move id"));
        }
    }
    match obj.get("parentTaskId") {
        Some(Value::Null) => {}
        Some(Value::String(s)) if !s.is_empty() && s.len() <= 64 => {}
        _ => {
            return Err(ReplicaValidationError::Rule(
                "tasks.move requires valid parentTaskId or null",
            ));
        }
    }
    if let Some(val) = obj.get("beforeTaskId") {
        let s = val.as_str().ok_or(ReplicaValidationError::Rule(
            "beforeTaskId must be a string",
        ))?;
        if s.is_empty() || s.len() > 64 {
            return Err(ReplicaValidationError::Rule("invalid beforeTaskId"));
        }
    }
    if let Some(val) = obj.get("keepPositionInParent")
        && val != &Value::Bool(true)
    {
        return Err(ReplicaValidationError::Rule(
            "keepPositionInParent must be true",
        ));
    }
    Ok(())
}

fn validate_optional_task_fields(
    obj: &serde_json::Map<String, Value>,
) -> Result<(), ReplicaValidationError> {
    if let Some(val) = obj.get("statusId") {
        let s = val
            .as_str()
            .ok_or(ReplicaValidationError::Rule("statusId must be a string"))?;
        if s.is_empty() || s.len() > 64 {
            return Err(ReplicaValidationError::Rule("invalid statusId"));
        }
    }
    if let Some(val) = obj.get("priority") {
        let s = val
            .as_str()
            .ok_or(ReplicaValidationError::Rule("priority must be a string"))?;
        if TaskPriority::parse(s).is_none() || s != s.to_ascii_lowercase() {
            return Err(ReplicaValidationError::Rule("invalid priority"));
        }
    }
    if let Some(val) = obj.get("ownerId")
        && !val.is_null()
    {
        let s = val.as_str().ok_or(ReplicaValidationError::Rule(
            "ownerId must be string or null",
        ))?;
        if s.is_empty() || s.len() > 128 {
            return Err(ReplicaValidationError::Rule("invalid ownerId"));
        }
    }
    if let Some(val) = obj.get("dueDate")
        && !val.is_null()
    {
        let s = val.as_str().ok_or(ReplicaValidationError::Rule(
            "dueDate must be YYYY-MM-DD or null",
        ))?;
        if !is_valid_iso_date(s) {
            return Err(ReplicaValidationError::Rule("invalid dueDate"));
        }
    }
    Ok(())
}

/// Applies pending and recently-confirmed outbox Task mutations on top of base rows
/// (matches `optimisticTaskRows` in `workspace-replica-optimistic.ts`).
pub fn optimistic_task_rows(
    tasks: Vec<TaskRow>,
    statuses: &[TaskStatusRow],
    entries: &[OutboxEntry],
    account_id: &str,
) -> Vec<TaskRow> {
    if entries.is_empty() {
        return tasks;
    }
    let mut rows: HashMap<String, TaskRow> = tasks.into_iter().map(|t| (t.id.clone(), t)).collect();
    let default_status_id = statuses
        .iter()
        .find(|s| s.is_default)
        .map(|s| s.id.as_str())
        .unwrap_or(DEFAULT_NEW_TASK_STATUS_ID);

    for entry in entries {
        let mutation = &entry.mutation;
        if mutation.mutation_type == MOVE_TASK_MUTATION {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct MoveTaskResult {
                #[allow(dead_code)]
                operation_id: String,
                tasks: Vec<TaskRow>,
            }
            if let Some(ref result) = entry.result
                && let Ok(confirmed) = serde_json::from_value::<MoveTaskResult>(result.clone())
            {
                for task in confirmed.tasks {
                    rows.insert(task.id.clone(), task);
                }
            } else if let Ok(mv) =
                serde_json::from_value::<MoveTaskPositionInput>(mutation.payload.clone())
            {
                let snapshot: Vec<TaskRow> = rows.values().cloned().collect();
                let patches = preview_task_move(&snapshot, &mv, entry.queued_at);
                for (id, patch) in patches {
                    if let Some(task) = rows.get_mut(&id) {
                        if let Some(parent_task_id) = patch.parent_task_id {
                            task.parent_task_id = parent_task_id;
                        }
                        if let Some(sort_key) = patch.sort_key {
                            task.sort_key = sort_key;
                        }
                        if let Some(project_id) = patch.project_id {
                            task.project_id = project_id;
                        }
                        if let Some(updated_at) = patch.updated_at {
                            task.updated_at = updated_at;
                        }
                    }
                }
            }
            continue;
        }
        if mutation.mutation_type != CREATE_TASK_MUTATION
            && mutation.mutation_type != UPDATE_TASK_MUTATION
        {
            continue;
        }
        if let Some(ref result) = entry.result
            && let Some(task_val) = result.get("task")
            && let Ok(confirmed_task) = serde_json::from_value::<TaskRow>(task_val.clone())
        {
            rows.insert(confirmed_task.id.clone(), confirmed_task);
            continue;
        }
        let Some(obj) = mutation.payload.as_object() else {
            continue;
        };
        let Some(id) = obj.get("id").and_then(Value::as_str) else {
            continue;
        };
        if mutation.mutation_type == CREATE_TASK_MUTATION {
            if !rows.contains_key(id) {
                let title = obj
                    .get("title")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_owned();
                let status_id = obj
                    .get("statusId")
                    .and_then(Value::as_str)
                    .unwrap_or(default_status_id)
                    .to_owned();
                let priority = obj
                    .get("priority")
                    .and_then(Value::as_str)
                    .and_then(TaskPriority::parse)
                    .unwrap_or(TaskPriority::None);
                let owner_id = obj
                    .get("ownerId")
                    .and_then(Value::as_str)
                    .map(ToOwned::to_owned);
                let due_date = obj
                    .get("dueDate")
                    .and_then(Value::as_str)
                    .map(ToOwned::to_owned);
                let description_source = obj
                    .get("descriptionSource")
                    .and_then(Value::as_str)
                    .unwrap_or("client")
                    .to_owned();
                let description_markdown = obj
                    .get("descriptionMarkdown")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_owned();
                let parent_task_id = obj
                    .get("parentTaskId")
                    .and_then(Value::as_str)
                    .map(ToOwned::to_owned);
                let before_task_id = obj.get("beforeTaskId").and_then(Value::as_str);
                let sort_key = match parent_task_id.as_deref() {
                    None => None,
                    Some(pid) => {
                        let empty = HashSet::new();
                        let sibs = task_siblings(rows.values(), pid, &empty);
                        order_task_insertion(&sibs, 1, before_task_id)
                            .or_else(|| order_task_insertion(&sibs, 1, None))
                            .and_then(|mut keys| keys.pop())
                    }
                };
                let project_id = match parent_task_id.as_deref() {
                    None => obj
                        .get("projectId")
                        .and_then(Value::as_str)
                        .map(ToOwned::to_owned),
                    Some(pid) => rows.get(pid).and_then(|parent| parent.project_id.clone()),
                };
                rows.insert(
                    id.to_owned(),
                    TaskRow {
                        id: id.to_owned(),
                        number: None,
                        identifier: None,
                        title,
                        status_id,
                        priority,
                        owner_id,
                        due_date,
                        description_markdown,
                        description_source,
                        project_id,
                        parent_task_id,
                        sort_key,
                        created_by: account_id.to_owned(),
                        created_at: entry.queued_at,
                        updated_at: entry.queued_at,
                        deleted_at: None,
                        deleted_by: None,
                    },
                );
            }
        } else if let Some(current) = rows.get_mut(id)
            && current.deleted_at.is_none()
        {
            if let Some(title) = obj.get("title").and_then(Value::as_str) {
                current.title = title.to_owned();
            }
            if let Some(status_id) = obj.get("statusId").and_then(Value::as_str) {
                current.status_id = status_id.to_owned();
            }
            if let Some(priority) = obj
                .get("priority")
                .and_then(Value::as_str)
                .and_then(TaskPriority::parse)
            {
                current.priority = priority;
            }
            if let Some(owner_val) = obj.get("ownerId") {
                current.owner_id = owner_val.as_str().map(ToOwned::to_owned);
            }
            if let Some(due_val) = obj.get("dueDate") {
                current.due_date = due_val.as_str().map(ToOwned::to_owned);
            }
            if let Some(proj_val) = obj.get("projectId") {
                current.project_id = proj_val.as_str().map(ToOwned::to_owned);
            }
            current.updated_at = entry.queued_at;
        }
    }

    rows.into_values().collect()
}

/// Applies optimistic comment overlay (matches `optimisticTaskComments`).
pub fn optimistic_task_comments(
    comments: Vec<TaskComment>,
    entries: &[OutboxEntry],
    task_id: &str,
    account_id: &str,
) -> Vec<TaskComment> {
    let mut order: Vec<String> = Vec::with_capacity(comments.len());
    let mut rows: HashMap<String, TaskComment> = HashMap::with_capacity(comments.len());
    for comment in comments {
        order.push(comment.id.clone());
        rows.insert(comment.id.clone(), comment);
    }
    for entry in entries {
        let mutation = &entry.mutation;
        if mutation.mutation_type != COMMENT_TASK_MUTATION {
            continue;
        }
        let Some(obj) = mutation.payload.as_object() else {
            continue;
        };
        if obj.get("taskId").and_then(Value::as_str) != Some(task_id) {
            continue;
        }
        let Some(id) = obj.get("id").and_then(Value::as_str) else {
            continue;
        };
        if let Some(ref result) = entry.result
            && let Some(comment_val) = result.get("comment")
            && let Ok(confirmed) = serde_json::from_value::<TaskComment>(comment_val.clone())
        {
            if !rows.contains_key(&confirmed.id) {
                order.push(confirmed.id.clone());
            }
            rows.insert(confirmed.id.clone(), confirmed);
            continue;
        }
        if !rows.contains_key(id) {
            let body = obj
                .get("body")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_owned();
            order.push(id.to_owned());
            rows.insert(
                id.to_owned(),
                TaskComment {
                    id: id.to_owned(),
                    task_id: task_id.to_owned(),
                    body,
                    author_id: account_id.to_owned(),
                    created_at: entry.queued_at,
                },
            );
        }
    }
    order
        .into_iter()
        .filter_map(|id| rows.remove(&id))
        .collect()
}

/// Resolves effective project ID walking parent tasks while guarding cycles (`effectiveTaskProjectId`).
pub fn effective_task_project_id<F>(task: &TaskRow, mut find_parent: F) -> Option<String>
where
    F: FnMut(&str) -> Option<TaskRow>,
{
    let mut visited = HashSet::new();
    let mut current = task.clone();
    loop {
        if !visited.insert(current.id.clone()) {
            return None;
        }
        let Some(ref parent_id) = current.parent_task_id else {
            return current.project_id;
        };
        match find_parent(parent_id) {
            Some(parent) => current = parent,
            None => return current.project_id,
        }
    }
}

/// Filters, searches, groups by status category, and sorts Tasks identically to `selectTaskRows`.
pub fn select_task_rows(
    tasks: Vec<TaskRow>,
    statuses: &[TaskStatusRow],
    filters: &TaskFilters,
    account_id: &str,
) -> Vec<TaskRow> {
    let effective_statuses: Vec<TaskStatusRow> = if statuses.is_empty() {
        default_task_statuses()
    } else {
        statuses.to_vec()
    };

    let status_id_filter: Option<HashSet<&str>> = if let Some(ref raw_status) = filters.status {
        let lower = raw_status.to_lowercase();
        let matched: HashSet<&str> = effective_statuses
            .iter()
            .filter(|s| s.id.to_lowercase() == lower || s.name.to_lowercase() == lower)
            .map(|s| s.id.as_str())
            .collect();
        if matched.is_empty() {
            return Vec::new();
        }
        Some(matched)
    } else {
        None
    };

    let owner_filter: Option<Option<&str>> = filters.owner.as_deref().map(|raw| {
        if raw == "me" {
            Some(account_id)
        } else if raw == "unassigned" {
            None
        } else {
            Some(raw)
        }
    });

    let normalized_search = filters
        .search
        .as_deref()
        .map(|s| s.trim().to_lowercase())
        .unwrap_or_default();
    let search_tokens: Vec<&str> = if normalized_search.is_empty() {
        Vec::new()
    } else {
        normalized_search.split_whitespace().collect()
    };

    let category_by_status: HashMap<&str, TaskStatusCategory> = effective_statuses
        .iter()
        .map(|s| (s.id.as_str(), s.category))
        .collect();

    let mut buckets: HashMap<TaskStatusCategory, Vec<TaskRow>> = HashMap::new();
    for task in tasks {
        if task.deleted_at.is_some() {
            continue;
        }
        if let Some(ref allowed) = status_id_filter
            && !allowed.contains(task.status_id.as_str())
        {
            continue;
        }
        if let Some(priority) = filters.priority
            && task.priority != priority
        {
            continue;
        }
        if let Some(expected_owner) = owner_filter
            && task.owner_id.as_deref() != expected_owner
        {
            continue;
        }
        if !normalized_search.is_empty()
            && !matches_task_search(&task, &normalized_search, &search_tokens)
        {
            continue;
        }
        let category = category_by_status
            .get(task.status_id.as_str())
            .copied()
            .unwrap_or(TaskStatusCategory::Unstarted);
        buckets.entry(category).or_default().push(task);
    }

    let mut ordered = Vec::new();
    for &category in TaskStatusCategory::list_order() {
        if let Some(mut bucket) = buckets.remove(&category) {
            bucket.sort_by(|a, b| {
                a.priority
                    .weight()
                    .cmp(&b.priority.weight())
                    .then_with(|| b.updated_at.cmp(&a.updated_at))
                    .then_with(|| {
                        let na = a.number.unwrap_or(i64::MAX);
                        let nb = b.number.unwrap_or(i64::MAX);
                        nb.cmp(&na)
                    })
            });
            ordered.extend(bucket);
        }
    }
    ordered
}

fn matches_task_search(task: &TaskRow, normalized_query: &str, tokens: &[&str]) -> bool {
    let id_lower = match (&task.identifier, task.number) {
        (Some(ident), _) => ident.to_lowercase(),
        (None, Some(num)) => num.to_string(),
        (None, None) => String::new(),
    };
    if !id_lower.is_empty() && id_lower.contains(normalized_query) {
        return true;
    }
    let title_lower = task.title.to_lowercase();
    if title_lower.contains(normalized_query) {
        return true;
    }
    let desc_lower = if task.description_markdown.is_empty() {
        String::new()
    } else {
        task.description_markdown.to_lowercase()
    };
    if !desc_lower.is_empty() && desc_lower.contains(normalized_query) {
        return true;
    }
    if tokens.len() <= 1 {
        return false;
    }
    tokens.iter().all(|tok| {
        (!id_lower.is_empty() && id_lower.contains(tok))
            || title_lower.contains(tok)
            || (!desc_lower.is_empty() && desc_lower.contains(tok))
    })
}

// ---- Protobuf conversions ----

pub fn workspace_role_to_str(role: WorkspaceRole) -> &'static str {
    match role {
        WorkspaceRole::Owner => "owner",
        WorkspaceRole::Member => "member",
        WorkspaceRole::Guest => "guest",
    }
}

pub fn workspace_role_from_str(raw: &str) -> WorkspaceRole {
    match raw {
        "owner" => WorkspaceRole::Owner,
        "guest" => WorkspaceRole::Guest,
        _ => WorkspaceRole::Member,
    }
}

pub fn workspace_to_proto(ws: &Workspace) -> WorkspaceEntry {
    WorkspaceEntry {
        id: ws.id.clone(),
        name: ws.name.clone(),
        key: ws.key.clone(),
        color: ws.color.clone(),
        version: ws.version,
        role: workspace_role_to_str(ws.role).to_owned(),
        member_count: ws.member_count,
        members_can_invite: ws.members_can_invite,
        can_invite: ws.can_invite,
        created_at: ws.created_at,
        updated_at: ws.updated_at,
    }
}

pub fn workspace_from_proto(entry: WorkspaceEntry) -> Workspace {
    Workspace {
        id: entry.id,
        name: entry.name,
        key: entry.key,
        color: entry.color,
        version: entry.version,
        role: workspace_role_from_str(&entry.role),
        member_count: entry.member_count,
        members_can_invite: entry.members_can_invite,
        can_invite: entry.can_invite,
        created_at: entry.created_at,
        updated_at: entry.updated_at,
    }
}

pub fn status_to_proto(status: &TaskStatusRow) -> TaskStatusEntry {
    TaskStatusEntry {
        id: status.id.clone(),
        name: status.name.clone(),
        category: status.category.as_str().to_owned(),
        position: status.position,
        has_anchor: status.anchor.is_some(),
        anchor: status.anchor.clone().unwrap_or_default(),
        is_default: status.is_default,
    }
}

pub fn status_from_proto(entry: TaskStatusEntry) -> TaskStatusRow {
    TaskStatusRow {
        id: entry.id,
        name: entry.name,
        category: TaskStatusCategory::parse(&entry.category)
            .unwrap_or(TaskStatusCategory::Unstarted),
        position: entry.position,
        anchor: entry.has_anchor.then_some(entry.anchor),
        is_default: entry.is_default,
    }
}

pub fn task_to_proto(task: &TaskRow) -> TaskEntry {
    TaskEntry {
        id: task.id.clone(),
        has_number: task.number.is_some(),
        number: task.number.unwrap_or(0),
        has_identifier: task.identifier.is_some(),
        identifier: task.identifier.clone().unwrap_or_default(),
        title: task.title.clone(),
        status_id: task.status_id.clone(),
        priority: task.priority.as_str().to_owned(),
        has_owner_id: task.owner_id.is_some(),
        owner_id: task.owner_id.clone().unwrap_or_default(),
        has_due_date: task.due_date.is_some(),
        due_date: task.due_date.clone().unwrap_or_default(),
        description_markdown: task.description_markdown.clone(),
        description_source: task.description_source.clone(),
        has_project_id: task.project_id.is_some(),
        project_id: task.project_id.clone().unwrap_or_default(),
        has_parent_task_id: task.parent_task_id.is_some(),
        parent_task_id: task.parent_task_id.clone().unwrap_or_default(),
        created_by: task.created_by.clone(),
        created_at: task.created_at,
        updated_at: task.updated_at,
        has_deleted_at: task.deleted_at.is_some(),
        deleted_at: task.deleted_at.unwrap_or(0),
        has_deleted_by: task.deleted_by.is_some(),
        deleted_by: task.deleted_by.clone().unwrap_or_default(),
        has_sort_key: task.sort_key.is_some(),
        sort_key: task.sort_key.clone().unwrap_or_default(),
    }
}

pub fn task_from_proto(entry: TaskEntry) -> TaskRow {
    TaskRow {
        id: entry.id,
        number: entry.has_number.then_some(entry.number),
        identifier: entry.has_identifier.then_some(entry.identifier),
        title: entry.title,
        status_id: entry.status_id,
        priority: TaskPriority::parse(&entry.priority).unwrap_or(TaskPriority::None),
        owner_id: entry.has_owner_id.then_some(entry.owner_id),
        due_date: entry.has_due_date.then_some(entry.due_date),
        description_markdown: entry.description_markdown,
        description_source: entry.description_source,
        project_id: entry.has_project_id.then_some(entry.project_id),
        parent_task_id: entry.has_parent_task_id.then_some(entry.parent_task_id),
        sort_key: entry.has_sort_key.then_some(entry.sort_key),
        created_by: entry.created_by,
        created_at: entry.created_at,
        updated_at: entry.updated_at,
        deleted_at: entry.has_deleted_at.then_some(entry.deleted_at),
        deleted_by: entry.has_deleted_by.then_some(entry.deleted_by),
    }
}

pub fn comment_to_proto(comment: &TaskComment) -> TaskCommentEntry {
    TaskCommentEntry {
        id: comment.id.clone(),
        task_id: comment.task_id.clone(),
        body: comment.body.clone(),
        author_id: comment.author_id.clone(),
        created_at: comment.created_at,
    }
}

pub fn comment_from_proto(entry: TaskCommentEntry) -> TaskComment {
    TaskComment {
        id: entry.id,
        task_id: entry.task_id,
        body: entry.body,
        author_id: entry.author_id,
        created_at: entry.created_at,
    }
}

pub fn project_context_to_proto(ctx: &TaskProjectContext) -> TaskProjectContextEntry {
    TaskProjectContextEntry {
        id: ctx.id.clone(),
        brief_markdown: ctx.brief_markdown.clone(),
        has_default_repository: ctx.default_repository.is_some(),
        default_repository: ctx.default_repository.clone().unwrap_or_default(),
    }
}

pub fn project_context_from_proto(entry: TaskProjectContextEntry) -> TaskProjectContext {
    TaskProjectContext {
        id: entry.id,
        brief_markdown: entry.brief_markdown,
        default_repository: entry
            .has_default_repository
            .then_some(entry.default_repository),
    }
}

pub fn cache_to_proto(cache: CacheInfo) -> ReplicaCacheInfo {
    ReplicaCacheInfo {
        synced_at_ms: cache.synced_at,
        age_ms: cache.age_ms,
    }
}

pub fn cache_from_proto(entry: ReplicaCacheInfo) -> CacheInfo {
    CacheInfo {
        synced_at: entry.synced_at_ms,
        age_ms: entry.age_ms,
    }
}

pub fn document_list_item_to_proto(item: &WorkspaceDocumentListItem) -> DocumentListItemEntry {
    DocumentListItemEntry {
        id: item.id.clone(),
        title: item.title.clone(),
        has_parent_id: item.parent_id.is_some(),
        parent_id: item.parent_id.clone().unwrap_or_default(),
        has_project_id: item.project_id.is_some(),
        project_id: item.project_id.clone().unwrap_or_default(),
        created_at: item.created_at,
        updated_at: item.updated_at,
        short_id: item.short_id.clone(),
        sort_key: item.sort_key.clone(),
        has_icon: item.icon.is_some(),
        icon: item.icon.clone().unwrap_or_default(),
        has_created_by: item.created_by.is_some(),
        created_by: item.created_by.clone().unwrap_or_default(),
        has_last_edited_by: item.last_edited_by.is_some(),
        last_edited_by: item.last_edited_by.clone().unwrap_or_default(),
        has_last_edited_at: item.last_edited_at.is_some(),
        last_edited_at: item.last_edited_at.unwrap_or(0),
        has_deleted_at: item.deleted_at.is_some(),
        deleted_at: item.deleted_at.unwrap_or(0),
        has_deleted_by: item.deleted_by.is_some(),
        deleted_by: item.deleted_by.clone().unwrap_or_default(),
        has_deleted_by_name: item.deleted_by_name.is_some(),
        deleted_by_name: item.deleted_by_name.clone().unwrap_or_default(),
        has_delete_root_id: item.delete_root_id.is_some(),
        delete_root_id: item.delete_root_id.clone().unwrap_or_default(),
    }
}

pub fn document_list_item_from_proto(entry: DocumentListItemEntry) -> WorkspaceDocumentListItem {
    WorkspaceDocumentListItem {
        id: entry.id,
        short_id: entry.short_id,
        parent_id: entry.has_parent_id.then_some(entry.parent_id),
        sort_key: entry.sort_key,
        project_id: entry.has_project_id.then_some(entry.project_id),
        title: entry.title,
        icon: entry.has_icon.then_some(entry.icon),
        created_by: entry.has_created_by.then_some(entry.created_by),
        last_edited_by: entry.has_last_edited_by.then_some(entry.last_edited_by),
        last_edited_at: entry.has_last_edited_at.then_some(entry.last_edited_at),
        deleted_at: entry.has_deleted_at.then_some(entry.deleted_at),
        deleted_by: entry.has_deleted_by.then_some(entry.deleted_by),
        deleted_by_name: entry.has_deleted_by_name.then_some(entry.deleted_by_name),
        delete_root_id: entry.has_delete_root_id.then_some(entry.delete_root_id),
        created_at: entry.created_at,
        updated_at: entry.updated_at,
    }
    .with_defaults()
}

pub fn document_to_proto(doc: &WorkspaceDocument) -> DocumentEntry {
    DocumentEntry {
        id: doc.id.clone(),
        title: doc.title.clone(),
        has_parent_id: doc.parent_id.is_some(),
        parent_id: doc.parent_id.clone().unwrap_or_default(),
        has_project_id: doc.project_id.is_some(),
        project_id: doc.project_id.clone().unwrap_or_default(),
        created_at: doc.created_at,
        updated_at: doc.updated_at,
        markdown: doc.markdown.clone(),
        short_id: doc.short_id.clone(),
        sort_key: doc.sort_key.clone(),
        has_icon: doc.icon.is_some(),
        icon: doc.icon.clone().unwrap_or_default(),
        has_created_by: doc.created_by.is_some(),
        created_by: doc.created_by.clone().unwrap_or_default(),
        has_last_edited_by: doc.last_edited_by.is_some(),
        last_edited_by: doc.last_edited_by.clone().unwrap_or_default(),
        has_last_edited_at: doc.last_edited_at.is_some(),
        last_edited_at: doc.last_edited_at.unwrap_or(0),
        has_deleted_at: doc.deleted_at.is_some(),
        deleted_at: doc.deleted_at.unwrap_or(0),
        has_deleted_by: doc.deleted_by.is_some(),
        deleted_by: doc.deleted_by.clone().unwrap_or_default(),
        has_deleted_by_name: doc.deleted_by_name.is_some(),
        deleted_by_name: doc.deleted_by_name.clone().unwrap_or_default(),
        has_delete_root_id: doc.delete_root_id.is_some(),
        delete_root_id: doc.delete_root_id.clone().unwrap_or_default(),
        plain_text: doc.plain_text.clone(),
        block_count: doc.block_count,
        word_count: doc.word_count,
        revision_number: doc.revision_number,
    }
}

pub fn document_from_proto(entry: DocumentEntry) -> WorkspaceDocument {
    WorkspaceDocument {
        id: entry.id,
        short_id: entry.short_id,
        parent_id: entry.has_parent_id.then_some(entry.parent_id),
        sort_key: entry.sort_key,
        project_id: entry.has_project_id.then_some(entry.project_id),
        title: entry.title,
        icon: entry.has_icon.then_some(entry.icon),
        created_by: entry.has_created_by.then_some(entry.created_by),
        last_edited_by: entry.has_last_edited_by.then_some(entry.last_edited_by),
        last_edited_at: entry.has_last_edited_at.then_some(entry.last_edited_at),
        deleted_at: entry.has_deleted_at.then_some(entry.deleted_at),
        deleted_by: entry.has_deleted_by.then_some(entry.deleted_by),
        deleted_by_name: entry.has_deleted_by_name.then_some(entry.deleted_by_name),
        delete_root_id: entry.has_delete_root_id.then_some(entry.delete_root_id),
        created_at: entry.created_at,
        updated_at: entry.updated_at,
        markdown: entry.markdown,
        plain_text: entry.plain_text,
        block_count: entry.block_count,
        word_count: entry.word_count,
        revision_number: entry.revision_number,
    }
    .with_defaults()
}
