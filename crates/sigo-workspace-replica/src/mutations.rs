use crate::project_validation::{is_strict_uuid, validate_project_mutation};
use crate::projects::{
    CREATE_PROJECT_MUTATION, DELETE_PROJECT_MUTATION, RESTORE_PROJECT_MUTATION,
    UPDATE_PROJECT_MUTATION, WorkspaceProject,
};
use crate::types::{
    COMMENT_TASK_MUTATION, CREATE_DOCUMENT_MUTATION, CREATE_TASK_MUTATION, DOCUMENTS_COLLECTION,
    MOVE_TASK_MUTATION, PROJECT_EVENTS_COLLECTION, PROJECTS_COLLECTION, TASK_COMMENTS_COLLECTION,
    TASK_LABELS_COLLECTION, TASK_STATUSES_COLLECTION, TASKS_COLLECTION, TaskAssignee, TaskComment,
    TaskLabel, TaskPriority, TaskRow, TaskStatusRow, UPDATE_TASK_MUTATION,
    WorkspaceDocumentListItem, is_replica_collection, is_valid_iso_date,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sigo_service_client::{WORKSPACE_SYNC_REQUIRED_FIELDS, WorkspaceRole};
use sigo_types::id::{
    ProjectId, TaskCommentId, TaskId, TaskLabelId, TaskStatusId, WorkspaceId, WorkspaceMutationId,
};
use sigo_types::time::UnixMs;

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct TaskFilters {
    pub status: Option<String>,
    pub priority: Option<TaskPriority>,
    pub assignee: Option<String>,
    pub search: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReplicaMutation {
    pub mutation_id: WorkspaceMutationId,
    #[serde(rename = "type")]
    pub mutation_type: String,
    pub payload: Value,
}

#[derive(Debug, Clone, PartialEq)]
pub struct OutboxEntry {
    pub workspace_id: WorkspaceId,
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
    pub synced_at: UnixMs,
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

    #[error("{0} must contain up to 20 label IDs, each 1 to 64 characters")]
    InvalidLabelIds(String),

    #[error("unexpected field: {0}")]
    UnexpectedField(String),

    #[error("unexpected field in tasks.move: {0}")]
    UnexpectedMoveField(String),

    /// A synced row lacks a field the Workspace sync contract requires.
    #[error("missing required field `{field}`")]
    MissingRowField { field: &'static str },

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

/// Rejects a row without a contract-required field. `serde` alone would read a missing nullable field
/// as `null`, which turns a contract mismatch into wrong data.
fn require_contract_fields(collection: &str, value: &Value) -> Result<(), ReplicaValidationError> {
    let required = WORKSPACE_SYNC_REQUIRED_FIELDS
        .iter()
        .find_map(|(name, fields)| (*name == collection).then_some(*fields))
        .unwrap_or_default();
    match required.iter().find(|field| value.get(**field).is_none()) {
        Some(field) => Err(ReplicaValidationError::MissingRowField { field }),
        None => Ok(()),
    }
}

/// Validates and extracts a `ReplicaEntity` from a raw sync item, consuming `value` to avoid extra clones.
pub fn parse_replica_entity(
    collection: &str,
    value: Value,
) -> Result<Option<ReplicaEntity>, ReplicaValidationError> {
    if !is_replica_collection(collection) {
        return Ok(None);
    }
    require_contract_fields(collection, &value)?;
    match collection {
        TASKS_COLLECTION => {
            let task: TaskRow =
                serde_json::from_value(value).map_err(|source| ReplicaValidationError::Row {
                    what: "task row",
                    source,
                })?;
            if task.id.as_str().len() > 64 {
                return Err(ReplicaValidationError::Rule("invalid task id"));
            }
            if task.assignee.as_ref().is_some_and(|assignee| {
                matches!(assignee, TaskAssignee::Member { account_id }
                    if account_id.as_str().encode_utf16().count() > 128)
            }) {
                return Err(ReplicaValidationError::Rule("invalid assignee"));
            }
            if let Some(work) = &task.work
                && (work.environment_id.as_str().len() > 128
                    || work.environment_name.is_empty()
                    || work.environment_name.encode_utf16().count() > 128
                    || work.agent_name.trim().is_empty()
                    || work.agent_name.encode_utf16().count() > 128)
            {
                return Err(ReplicaValidationError::Rule("invalid Task work"));
            }
            let data_json = serde_json::to_string(&task).map_err(|source| {
                ReplicaValidationError::Serialize {
                    what: "task",
                    source,
                }
            })?;
            Ok(Some(ReplicaEntity {
                collection: collection.to_owned(),
                id: task.id.into_inner(),
                number: task.number,
                data_json,
            }))
        }
        TASK_LABELS_COLLECTION => {
            let label: TaskLabel = serde_json::from_value(value.clone()).map_err(|source| {
                ReplicaValidationError::Row {
                    what: "task label",
                    source,
                }
            })?;
            if label.name.trim().is_empty() {
                return Err(ReplicaValidationError::Invalid("task label"));
            }
            Ok(Some(ReplicaEntity {
                collection: collection.to_owned(),
                id: label.id.into_inner(),
                number: None,
                data_json: value.to_string(),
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
                id: status.id.into_inner(),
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
                id: comment.id.into_inner(),
                number: None,
                data_json,
            }))
        }
        DOCUMENTS_COLLECTION => {
            let doc: WorkspaceDocumentListItem =
                serde_json::from_value::<WorkspaceDocumentListItem>(value).map_err(|source| {
                    ReplicaValidationError::Row {
                        what: "document row",
                        source,
                    }
                })?;
            if uuid::Uuid::parse_str(doc.id.as_str()).is_err() {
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
                id: doc.id.into_inner(),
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
            if !is_strict_uuid(project.id.as_str()) {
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
                id: project.id.into_inner(),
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
    if uuid::Uuid::parse_str(mutation.mutation_id.as_str()).is_err() {
        return Err(ReplicaValidationError::Rule("mutationId must be a UUID"));
    }
    let Some(obj) = mutation.payload.as_object() else {
        return Err(ReplicaValidationError::Rule(
            "mutation payload must be an object",
        ));
    };
    match mutation.mutation_type.as_str() {
        CREATE_TASK_MUTATION | UPDATE_TASK_MUTATION => {
            validate_task_fields(obj, mutation.mutation_type == CREATE_TASK_MUTATION)
        }
        "tasks.startWork" | "tasks.endWork" => {
            validate_work_payload(obj, mutation.mutation_type == "tasks.startWork")
        }
        MOVE_TASK_MUTATION => validate_move_task_payload(obj),
        COMMENT_TASK_MUTATION => {
            for key in obj.keys() {
                if !matches!(key.as_str(), "id" | "taskId" | "body") {
                    return Err(ReplicaValidationError::UnexpectedField(key.clone()));
                }
            }
            validate_id_field(obj, "id")?;
            if TaskCommentId::deserialize(&obj["id"]).is_err() {
                return Err(ReplicaValidationError::Invalid("id"));
            }
            validate_id_field(obj, "taskId")?;
            let body = obj
                .get("body")
                .and_then(Value::as_str)
                .map(str::trim)
                .ok_or(ReplicaValidationError::Rule("comment body is required"))?;
            if body.is_empty() || body.encode_utf16().count() > 4000 {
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

fn validate_work_payload(
    obj: &serde_json::Map<String, Value>,
    start: bool,
) -> Result<(), ReplicaValidationError> {
    validate_id_field(obj, "taskId")?;
    let valid_text = |key: &str| {
        obj.get(key)
            .and_then(Value::as_str)
            .is_some_and(|text| !text.trim().is_empty() && text.encode_utf16().count() <= 128)
    };
    let valid = if start {
        valid_text("agentName") && obj.get("startedAt").and_then(Value::as_u64).is_some()
    } else {
        valid_text("workId")
            && matches!(
                obj.get("outcome").and_then(Value::as_str),
                Some("completed" | "abandoned" | "lost" | "canceled")
            )
    };
    if obj.len() != 4 || !valid || !valid_text("environmentId") {
        return Err(ReplicaValidationError::Rule("invalid Task work payload"));
    }
    Ok(())
}

fn validate_id_field(
    obj: &serde_json::Map<String, Value>,
    key: &'static str,
) -> Result<(), ReplicaValidationError> {
    let val = obj
        .get(key)
        .and_then(Value::as_str)
        .ok_or(ReplicaValidationError::Missing(key))?;
    let valid = match key {
        "statusId" => val.parse::<TaskStatusId>().is_ok(),
        "projectId" => val.parse::<ProjectId>().is_ok(),
        "labelOperationId" => val.parse::<WorkspaceMutationId>().is_ok(),
        _ => val.parse::<TaskId>().is_ok(),
    };
    if !valid || val.trim().is_empty() || val.encode_utf16().count() > 64 {
        return Err(ReplicaValidationError::Invalid(key));
    }
    Ok(())
}

fn valid_task_id(value: &str) -> bool {
    !value.trim().is_empty()
        && value.encode_utf16().count() <= 64
        && value.parse::<TaskId>().is_ok()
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
            if trimmed.is_empty() || trimmed.encode_utf16().count() > 500 {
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
        if op.trim().is_empty() || op.parse::<WorkspaceMutationId>().is_err() {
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
        if !valid_task_id(s) {
            return Err(ReplicaValidationError::Rule("invalid tasks.move id"));
        }
    }
    match obj.get("parentTaskId") {
        Some(Value::Null) => {}
        Some(Value::String(s)) if valid_task_id(s) => {}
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
        if !valid_task_id(s) {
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

fn validate_task_fields(
    obj: &serde_json::Map<String, Value>,
    create: bool,
) -> Result<(), ReplicaValidationError> {
    validate_id_field(obj, "id")?;
    validate_title_field(obj, "title", create)?;
    for (key, value) in obj {
        match key.as_str() {
            "id" | "title" | "statusId" | "priority" | "assignee" | "dueDate" => {}
            "parentTaskId" | "projectId" => {
                if !value.is_null() {
                    let field = if key == "parentTaskId" {
                        "parentTaskId"
                    } else {
                        "projectId"
                    };
                    validate_id_field(obj, field)?;
                    if field == "parentTaskId" && obj.get("id") == Some(value) {
                        return Err(ReplicaValidationError::Rule(
                            "parentTaskId cannot be the Task itself",
                        ));
                    }
                }
            }
            "descriptionMarkdown" | "expectedDescriptionMarkdown"
                if key == "descriptionMarkdown" || !create =>
            {
                if value
                    .as_str()
                    .is_none_or(|text| text.encode_utf16().count() > 524_288)
                {
                    return Err(ReplicaValidationError::Rule(
                        "descriptionMarkdown must be text up to 524288 UTF-16 units",
                    ));
                }
            }
            "descriptionSource" if create => {
                if !matches!(value.as_str(), Some("client" | "markdown")) {
                    return Err(ReplicaValidationError::Invalid("descriptionSource"));
                }
            }
            "beforeTaskId" if create => validate_id_field(obj, "beforeTaskId")?,
            "labelOperationId" if !create => validate_id_field(obj, "labelOperationId")?,
            "labelIds" | "restoreLabelIds" if create => validate_label_ids(key, value)?,
            "addLabelIds" | "removeLabelIds" if !create => validate_label_ids(key, value)?,
            _ => return Err(ReplicaValidationError::UnexpectedField(key.clone())),
        }
    }
    if create
        && obj
            .get("descriptionMarkdown")
            .and_then(Value::as_str)
            .is_some_and(|text| !text.is_empty())
        && obj.get("descriptionSource").and_then(Value::as_str) != Some("markdown")
    {
        return Err(ReplicaValidationError::Rule(
            "descriptionMarkdown requires descriptionSource markdown",
        ));
    }
    if !create
        && obj.contains_key("descriptionMarkdown")
            != obj.contains_key("expectedDescriptionMarkdown")
    {
        return Err(ReplicaValidationError::Rule(
            "descriptionMarkdown requires expectedDescriptionMarkdown",
        ));
    }
    if obj
        .get("parentTaskId")
        .is_some_and(|parent| !parent.is_null())
        && obj.contains_key("projectId")
    {
        return Err(ReplicaValidationError::Rule(
            "projectId follows the parent Task",
        ));
    }
    if let Some(add) = obj.get("addLabelIds").and_then(Value::as_array)
        && let Some(remove) = obj.get("removeLabelIds").and_then(Value::as_array)
        && add.iter().any(|id| remove.contains(id))
    {
        return Err(ReplicaValidationError::Rule(
            "addLabelIds and removeLabelIds cannot overlap",
        ));
    }
    if !create
        && obj
            .keys()
            .all(|key| matches!(key.as_str(), "id" | "labelOperationId"))
    {
        return Err(ReplicaValidationError::Rule(
            "Task update needs at least one field",
        ));
    }

    if obj.contains_key("statusId") {
        validate_id_field(obj, "statusId")?;
    }
    if let Some(val) = obj.get("priority") {
        let s = val
            .as_str()
            .ok_or(ReplicaValidationError::Rule("priority must be a string"))?;
        if TaskPriority::parse(s).is_none() || s != s.to_ascii_lowercase() {
            return Err(ReplicaValidationError::Rule("invalid priority"));
        }
    }
    if let Some(value) = obj.get("assignee") {
        match Option::<TaskAssignee>::deserialize(value) {
            Ok(None) => {}
            Ok(Some(TaskAssignee::Member { account_id }))
                if account_id.as_str().encode_utf16().count() <= 128 => {}
            Ok(Some(TaskAssignee::Bot { .. })) => {
                return Err(ReplicaValidationError::Rule(
                    "Bot assignments are not supported yet",
                ));
            }
            _ => return Err(ReplicaValidationError::Rule("invalid assignee")),
        }
    }
    if let Some(val) = obj.get("dueDate")
        && !val.is_null()
    {
        let s = val.as_str().ok_or(ReplicaValidationError::Rule(
            "dueDate must be YYYY-MM-DD or null",
        ))?;
        if !is_valid_iso_date(s) || &s[..4] < "0100" {
            return Err(ReplicaValidationError::Rule("invalid dueDate"));
        }
    }
    Ok(())
}

fn validate_label_ids(key: &str, value: &Value) -> Result<(), ReplicaValidationError> {
    let valid = value.as_array().is_some_and(|ids| {
        ids.len() <= 20
            && ids.iter().all(|id| {
                TaskLabelId::deserialize(id).is_ok_and(|id| !id.as_str().trim().is_empty())
            })
    });
    if valid {
        Ok(())
    } else {
        Err(ReplicaValidationError::InvalidLabelIds(key.to_owned()))
    }
}
