use crate::comments::{
    COMMENT_THREADS_COLLECTION, COMMENTS_COLLECTION, POST_COMMENT_MUTATION, TaskComment,
    TaskCommentThread, is_agent_name, validate_post_comment,
};
use crate::deliveries::{TASK_DELIVERIES_COLLECTION, TaskDelivery};
use crate::project_evidence::{ADD_EVIDENCE_MUTATION, REMOVE_EVIDENCE_MUTATION, valid_evidence};
use crate::project_validation::{is_strict_uuid, validate_project_mutation};
use crate::projects::{
    ADD_DECISION_MUTATION, ADD_OUTCOME_MUTATION, CREATE_PROJECT_MUTATION, DELETE_OUTCOME_MUTATION,
    DELETE_PROJECT_MUTATION, MARK_MET_MUTATION, MOVE_OUTCOME_MUTATION, ProjectDecision,
    ProjectOutcome, REOPEN_OUTCOME_MUTATION, RESTORE_DECISION_MUTATION, RESTORE_PROJECT_MUTATION,
    TAKE_BACK_DECISION_MUTATION, UPDATE_DECISION_MUTATION, UPDATE_OUTCOME_MUTATION,
    UPDATE_PROJECT_MUTATION, WorkspaceProject, validate_decision_mutation,
};
use crate::relations::{ChangeTaskRelations, TaskRelation, TaskRelationRow, validate_relations};
use crate::types::{
    CHANGE_TASK_RELATIONS_MUTATION, CREATE_DOCUMENT_MUTATION, CREATE_MANY_TASKS_MUTATION,
    CREATE_TASK_MUTATION, DOCUMENTS_COLLECTION, MAX_CREATE_TASK_BATCH_SIZE, MOVE_TASK_MUTATION,
    PROJECT_DECISIONS_COLLECTION, PROJECT_EVENTS_COLLECTION, PROJECT_EVIDENCE_COLLECTION,
    PROJECT_OUTCOMES_COLLECTION, PROJECT_PINS_COLLECTION, PROJECTS_COLLECTION,
    TASK_LABELS_COLLECTION, TASK_RELATIONS_COLLECTION, TASK_STATUSES_COLLECTION, TASKS_COLLECTION,
    TaskAssignee, TaskLabel, TaskPriority, TaskRow, TaskStatusRow, UPDATE_TASK_MUTATION,
    WorkspaceDocumentListItem, is_replica_collection, is_valid_iso_date,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sigo_service_client::{WORKSPACE_SYNC_REQUIRED_FIELDS, WorkspaceRole};
use sigo_types::delivery::{DELIVER_TASK_MUTATION, Report};
use sigo_types::id::{
    ProjectId, TaskCommentId, TaskId, TaskLabelId, TaskStatusId, WorkspaceId, WorkspaceMutationId,
};
use sigo_types::time::UnixMs;

/// The limit of the reason that an agent gives for a write.
const MAX_REASON_CHARS: usize = 200;

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct TaskFilters {
    pub status: Option<String>,
    pub priority: Option<TaskPriority>,
    pub assignee: Option<String>,
    pub search: Option<String>,
    /// Only the direct Sub-tasks of this Task.
    pub parent: Option<TaskId>,
    /// The name or the ID of a label.
    pub label: Option<String>,
    /// Only what an agent can take now.
    pub ready: bool,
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
    pub recovery_generation: i64,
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

impl ReplicaChange {
    pub(crate) fn collection(&self) -> &str {
        match self {
            Self::Upsert(entity) => &entity.collection,
            Self::Delete { collection, .. } => collection,
        }
    }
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
    /// Whether the Service confirmed these rows for this answer: it was asked while answering, or its
    /// live stream is connected and has delivered everything. Never true after a failed pull. A
    /// connection that died without a sign can still count, so a command that decides from the rows
    /// asks for a confirmed read instead.
    pub current: bool,
}

impl CacheInfo {
    /// What the store knows by itself. Only the manager asks the Service.
    pub(crate) fn stored(synced_at: i64, now_ms: i64) -> Self {
        Self {
            synced_at: UnixMs(synced_at),
            age_ms: (now_ms - synced_at).max(0),
            current: false,
        }
    }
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

/// Keeps the row as it was sent: a field that a later Service adds stays, so an updated client can
/// read it without a new snapshot.
fn comment_entity(collection: &str, id: TaskCommentId, row: &Value) -> ReplicaEntity {
    ReplicaEntity {
        collection: collection.to_owned(),
        id: id.into_inner(),
        number: None,
        data_json: row.to_string(),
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
        COMMENT_THREADS_COLLECTION => {
            let thread = TaskCommentThread::deserialize(&value).map_err(|source| {
                ReplicaValidationError::Row {
                    what: "task comment thread",
                    source,
                }
            })?;
            Ok(Some(comment_entity(collection, thread.id, &value)))
        }
        COMMENTS_COLLECTION => {
            let comment =
                TaskComment::deserialize(&value).map_err(|source| ReplicaValidationError::Row {
                    what: "task comment",
                    source,
                })?;
            Ok(Some(comment_entity(collection, comment.id, &value)))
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
        PROJECT_OUTCOMES_COLLECTION => {
            let outcome = ProjectOutcome::deserialize(&value).map_err(|source| {
                ReplicaValidationError::Row {
                    what: "outcome row",
                    source,
                }
            })?;
            if !outcome.valid() {
                return Err(ReplicaValidationError::Rule("invalid outcome row"));
            }
            Ok(Some(ReplicaEntity {
                collection: collection.to_owned(),
                id: outcome.id,
                number: None,
                data_json: value.to_string(),
            }))
        }
        PROJECT_DECISIONS_COLLECTION => {
            let decision = ProjectDecision::deserialize(&value).map_err(|source| {
                ReplicaValidationError::Row {
                    what: "decision row",
                    source,
                }
            })?;
            if !decision.valid() {
                return Err(ReplicaValidationError::Rule("invalid decision row"));
            }
            Ok(Some(ReplicaEntity {
                collection: collection.to_owned(),
                id: decision.id,
                number: None,
                data_json: value.to_string(),
            }))
        }
        PROJECT_PINS_COLLECTION => {
            let pin = value
                .as_object()
                .ok_or(ReplicaValidationError::Rule("invalid Project pin"))?;
            validate_uuid_field(pin, "id", true)?;
            validate_uuid_field(pin, "projectId", true)?;
            let id = pin
                .get("id")
                .and_then(Value::as_str)
                .ok_or(ReplicaValidationError::Invalid("id"))?;
            Ok(Some(ReplicaEntity {
                collection: collection.to_owned(),
                id: id.to_owned(),
                number: None,
                data_json: value.to_string(),
            }))
        }
        PROJECT_EVIDENCE_COLLECTION if !valid_evidence(&value, true) => {
            Err(ReplicaValidationError::Rule("invalid Project evidence"))
        }
        PROJECT_EVIDENCE_COLLECTION | PROJECT_EVENTS_COLLECTION => {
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
        TASK_RELATIONS_COLLECTION => {
            let row = TaskRelationRow::deserialize(&value).map_err(|source| {
                ReplicaValidationError::Row {
                    what: "task relation",
                    source,
                }
            })?;
            Ok(Some(ReplicaEntity {
                collection: collection.to_owned(),
                id: row.id,
                number: None,
                data_json: value.to_string(),
            }))
        }
        TASK_DELIVERIES_COLLECTION => {
            let row = TaskDelivery::deserialize(&value).map_err(|source| {
                ReplicaValidationError::Row {
                    what: "task delivery",
                    source,
                }
            })?;
            Ok(Some(ReplicaEntity {
                collection: collection.to_owned(),
                id: row.id.to_string(),
                number: None,
                data_json: value.to_string(),
            }))
        }
        _ => Ok(None),
    }
}

/// Validates a Task mutation (`tasks.create`, `tasks.update`, `comments.post`) before enqueueing.
pub fn validate_replica_mutation(mutation: &ReplicaMutation) -> Result<(), ReplicaValidationError> {
    if uuid::Uuid::parse_str(mutation.mutation_id.as_str()).is_err() {
        return Err(ReplicaValidationError::Rule("mutationId must be a UUID"));
    }
    let Some(obj) = mutation.payload.as_object() else {
        return Err(ReplicaValidationError::Rule(
            "mutation payload must be an object",
        ));
    };
    if takes_attribution(&mutation.mutation_type) {
        validate_attribution(obj)?;
    }
    match mutation.mutation_type.as_str() {
        CREATE_MANY_TASKS_MUTATION => validate_create_many(obj),
        CHANGE_TASK_RELATIONS_MUTATION => {
            let mut fields = obj.clone();
            fields.retain(|key, _| !is_attribution(key));
            let change =
                ChangeTaskRelations::deserialize(Value::Object(fields)).map_err(|source| {
                    ReplicaValidationError::Row {
                        what: "relations",
                        source,
                    }
                })?;
            if change.add.is_empty() && change.remove.is_empty() {
                return Err(ReplicaValidationError::Rule("name at least one relation"));
            }
            validate_relations(&change.add)?;
            validate_relations(&change.remove)
        }
        CREATE_TASK_MUTATION | UPDATE_TASK_MUTATION => {
            validate_task_fields(obj, mutation.mutation_type == CREATE_TASK_MUTATION)
        }
        "tasks.startWork" | "tasks.endWork" => {
            validate_work_payload(obj, mutation.mutation_type == "tasks.startWork")
        }
        DELIVER_TASK_MUTATION => {
            for field in ["taskId", "environmentId", "workId"] {
                if obj
                    .get(field)
                    .and_then(Value::as_str)
                    .is_none_or(str::is_empty)
                {
                    return Err(ReplicaValidationError::Missing(field));
                }
            }
            Report::deserialize(&mutation.payload).map_err(|source| {
                ReplicaValidationError::Row {
                    what: "task report",
                    source,
                }
            })?;
            Ok(())
        }
        MOVE_TASK_MUTATION => validate_move_task_payload(obj),
        POST_COMMENT_MUTATION => validate_post_comment(obj),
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
        ADD_EVIDENCE_MUTATION | REMOVE_EVIDENCE_MUTATION => {
            if mutation.mutation_type == ADD_EVIDENCE_MUTATION
                && valid_evidence(&mutation.payload, false)
            {
                return Ok(());
            }
            if mutation.mutation_type == REMOVE_EVIDENCE_MUTATION && obj.len() == 3 {
                for key in ["id", "projectId", "outcomeId"] {
                    validate_uuid_field(obj, key, true)?;
                }
                return Ok(());
            }
            Err(ReplicaValidationError::Rule(
                "Choose a Document, an HTTP link or a check with a result.",
            ))
        }
        ADD_OUTCOME_MUTATION
        | UPDATE_OUTCOME_MUTATION
        | MOVE_OUTCOME_MUTATION
        | DELETE_OUTCOME_MUTATION
        | MARK_MET_MUTATION
        | REOPEN_OUTCOME_MUTATION => validate_outcome_mutation(&mutation.mutation_type, obj),
        ADD_DECISION_MUTATION
        | UPDATE_DECISION_MUTATION
        | TAKE_BACK_DECISION_MUTATION
        | RESTORE_DECISION_MUTATION => validate_decision_mutation(&mutation.mutation_type, obj),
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

/// Whether the Service reads the acting agent of this write (ADR-0077 and ADR-0131).
pub(crate) fn takes_attribution(mutation_type: &str) -> bool {
    matches!(
        mutation_type,
        CREATE_TASK_MUTATION
            | CREATE_MANY_TASKS_MUTATION
            | UPDATE_TASK_MUTATION
            | MOVE_TASK_MUTATION
            | CHANGE_TASK_RELATIONS_MUTATION
            | POST_COMMENT_MUTATION
            | CREATE_PROJECT_MUTATION
            | UPDATE_PROJECT_MUTATION
            | DELETE_PROJECT_MUTATION
            | RESTORE_PROJECT_MUTATION
    )
}

fn is_attribution(key: &str) -> bool {
    matches!(key, "via" | "reason")
}

/// `via` and `reason` as the Service takes them: one line each, and a reason only from an agent.
fn validate_attribution(
    obj: &serde_json::Map<String, Value>,
) -> Result<(), ReplicaValidationError> {
    let via = obj.get("via");
    if via.is_some_and(|via| via.as_str().is_none_or(|via| !is_agent_name(via))) {
        return Err(ReplicaValidationError::Rule(
            "the name of an agent is one line of 1 to 100 characters",
        ));
    }
    let Some(reason) = obj.get("reason") else {
        return Ok(());
    };
    if via.is_none() {
        return Err(ReplicaValidationError::Rule(
            "only an agent gives a reason. Add --via and the name of the agent",
        ));
    }
    let fits = reason.as_str().is_some_and(|reason| {
        reason.chars().count() <= MAX_REASON_CHARS
            && !reason.chars().any(|c| {
                matches!(
                    c,
                    '\r' | '\n' | '\u{b}' | '\u{c}' | '\u{85}' | '\u{2028}' | '\u{2029}'
                )
            })
    });
    if fits {
        Ok(())
    } else {
        Err(ReplicaValidationError::Rule(
            "a reason is one line of up to 200 characters",
        ))
    }
}

/// Parents come before their Sub-tasks, as the Service creates them in this order.
fn validate_create_many(
    obj: &serde_json::Map<String, Value>,
) -> Result<(), ReplicaValidationError> {
    if let Some(key) = obj
        .keys()
        .find(|key| !is_attribution(key) && !matches!(key.as_str(), "tasks" | "relations"))
    {
        return Err(ReplicaValidationError::UnexpectedField(key.clone()));
    }
    let tasks = obj
        .get("tasks")
        .and_then(Value::as_array)
        .filter(|tasks| (1..=MAX_CREATE_TASK_BATCH_SIZE).contains(&tasks.len()))
        .ok_or(ReplicaValidationError::Rule(
            "create 1 to 100 Tasks at once",
        ))?;
    let mut ids = std::collections::HashSet::new();
    for task in tasks {
        let task = task
            .as_object()
            .ok_or(ReplicaValidationError::Invalid("tasks"))?;
        if let Some(key) = task
            .keys()
            .find(|key| is_attribution(key) || *key == "restoreLabelIds")
        {
            return Err(ReplicaValidationError::UnexpectedField(key.clone()));
        }
        validate_task_fields(task, true)?;
        if !ids.insert(task.get("id").and_then(Value::as_str)) {
            return Err(ReplicaValidationError::Rule(
                "each Task needs an ID of its own",
            ));
        }
    }
    let relations = obj.get("relations").map(Vec::<TaskRelation>::deserialize);
    let relations = relations
        .transpose()
        .map_err(|source| ReplicaValidationError::Row {
            what: "relations",
            source,
        })?;
    validate_relations(&relations.unwrap_or_default())
}

fn validate_outcome_mutation(
    mutation_type: &str,
    obj: &serde_json::Map<String, Value>,
) -> Result<(), ReplicaValidationError> {
    validate_uuid_field(obj, "projectId", true)?;
    validate_uuid_field(obj, "id", true)?;
    let sentence = matches!(
        mutation_type,
        ADD_OUTCOME_MUTATION | UPDATE_OUTCOME_MUTATION
    );
    let position = matches!(mutation_type, ADD_OUTCOME_MUTATION | MOVE_OUTCOME_MUTATION);
    if sentence
        && !obj
            .get("sentence")
            .and_then(Value::as_str)
            .is_some_and(|s| {
                !s.trim().is_empty() && crate::project_validation::is_valid_project_summary(s)
            })
    {
        return Err(ReplicaValidationError::Invalid("sentence"));
    }
    if position {
        validate_uuid_field(obj, "beforeId", false)?;
        validate_uuid_field(obj, "afterId", false)?;
        if mutation_type == MOVE_OUTCOME_MUTATION
            && !obj.contains_key("beforeId")
            && !obj.contains_key("afterId")
        {
            return Err(ReplicaValidationError::Rule(
                "choose an outcome to move before or after",
            ));
        }
    }
    for key in obj.keys() {
        match key.as_str() {
            "id" | "projectId" => (),
            "sentence" if sentence => (),
            "beforeId" | "afterId" if position => (),
            _ => return Err(ReplicaValidationError::UnexpectedField(key.clone())),
        }
    }
    Ok(())
}

pub(crate) fn validate_uuid_field(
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
        if obj
            .keys()
            .any(|key| !is_attribution(key) && key != "undoOperationId")
        {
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
    for key in obj.keys().filter(|key| !is_attribution(key)) {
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
            "outcomeId" => {
                if !value.is_null() && !value.as_str().is_some_and(is_strict_uuid) {
                    return Err(ReplicaValidationError::Invalid("outcomeId"));
                }
            }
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
            // Checked with the write that carries them.
            key if is_attribution(key) => {}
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
        && (obj.contains_key("projectId") || obj.contains_key("outcomeId"))
    {
        return Err(ReplicaValidationError::Rule(
            "Project and outcome follow the parent Task",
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
            .all(|key| is_attribution(key) || matches!(key.as_str(), "id" | "labelOperationId"))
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
