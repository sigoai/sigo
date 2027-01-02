//! Layer 3 Workspace replica domain crate (ADR-0082, ADR-0085).
//!
//! Owns the local-first Workspace, Task, Project, and Document replica in
//! `workspace-replica.sqlite`, WebSocket sync, and the persistent outbox. The crate exports only
//! the minimal service facade: service handles and constructors, `Config`, narrow Port traits,
//! public DTOs and errors, `schema_plan()`, and the generated `WorkspaceReplicaService`
//! implementation.

mod comments;
mod completion;
mod config;
mod deliveries;
mod documents;
mod error;
mod manager;
mod model;
mod mutations;
mod optimistic;
mod project_evidence;
mod project_validation;
mod projects;
mod proto;
mod relations;
mod report_files;
mod rpc;
mod schema;
mod sender;
mod short_id;
pub use short_id::{DocumentShortId, ProjectShortId};
mod sort_key;
mod store;
mod sync;
mod task_graph;
mod task_list;
mod task_match;
mod types;

pub use comments::{
    COMMENT_THREADS_COLLECTION, COMMENTS_COLLECTION, MAX_TASK_COMMENT_LENGTH,
    POST_COMMENT_MUTATION, TASK_COMMENT_LENGTH_RULE, TaskComment, TaskCommentThread,
    TaskCommentThreadResolution, TaskCommentThreadView, group_task_comment_threads,
    optimistic_task_comment_threads,
};
pub use completion::{
    CompletionTaskCandidate, completion_receipt_revoked, completion_task_candidates,
};
pub use config::{
    ActiveAccountLink, ActiveAccountLinkPort, CallerAgentPort, Config, ReplicaCredentialPort,
    StoredReplicaCredential,
};
pub use deliveries::{
    TASK_DELIVERIES_COLLECTION, TaskDelivery, TaskDeliveryDecision, TaskDeliveryState,
    TaskDeliverySummary,
};
pub use documents::{create_workspace_document_list_item, queued_documents};
pub use error::{ReplicaError, SyncContractMismatch};
pub use manager::{
    WorkspaceReplicaManager,
    handlers::{TaskToWork, WorkRequest},
};
pub use model::{
    CatalogSnapshot, DocumentListSnapshot, DocumentViewSnapshot, EnqueueResult,
    ProjectListSnapshot, ProjectViewSnapshot, ReadContentError, SyncResult, TaskListSnapshot,
    TaskViewSnapshot, WorkCheck,
};
pub use mutations::{
    CacheInfo, MutationOutcome, OutboxEntry, ReplicaChange, ReplicaEntity, ReplicaMutation,
    ReplicaValidationError, TaskFilters, TaskSearch, WorkspaceSyncMetadata, parse_replica_entity,
    validate_replica_mutation,
};
pub use optimistic::{
    TaskSelection, effective_task_project_id, optimistic_task_rows, select_task_rows,
};
pub use project_evidence::{
    ADD_EVIDENCE_MUTATION, REMOVE_EVIDENCE_MUTATION, project_evidence, valid_evidence,
};
pub use project_validation::{
    can_restore_project, create_workspace_project_from_payload, deleted_project_message,
    is_strict_uuid, is_valid_account_id, is_valid_project_icon, is_valid_project_name,
    is_valid_project_summary, is_valid_short_id, is_valid_workspace_color,
    normalize_create_project_payload, normalize_project_repositories, normalize_project_repository,
    normalize_update_project_payload, project_restore_deadline, project_short_id,
    update_fields_from_payload, validate_project_lifecycle_payload, validate_project_mutation,
};
pub use projects::{
    ADD_DECISION_MUTATION, ADD_OUTCOME_MUTATION, CREATE_PROJECT_MUTATION, DELETE_OUTCOME_MUTATION,
    DELETE_PROJECT_MUTATION, MARK_MET_MUTATION, MAX_PROJECT_REPOSITORIES, MOVE_OUTCOME_MUTATION,
    PROJECT_RESTORE_WINDOW_MS, ProjectDecision, ProjectLinkLookup, ProjectOutcome, ProjectOverlay,
    ProjectProgress, ProjectStatus, ProjectUpdateFields, REOPEN_OUTCOME_MUTATION,
    RESTORE_DECISION_MUTATION, RESTORE_PROJECT_MUTATION, TAKE_BACK_DECISION_MUTATION,
    UPDATE_DECISION_MUTATION, UPDATE_OUTCOME_MUTATION, UPDATE_PROJECT_MUTATION, WorkspaceProject,
    apply_project_overlay, calculate_project_progress, find_linked_project,
    matching_workspace_projects, parse_project_link_reference, project_decisions,
    project_link_reference, project_outcomes, sort_workspace_projects, update_workspace_project,
};
pub use proto::{
    cache_from_proto, cache_to_proto, comment_thread_from_proto, comment_thread_to_proto,
    document_from_proto, document_list_item_from_proto, document_list_item_to_proto,
    document_to_proto, project_context_from_proto, project_context_to_proto, project_from_proto,
    project_outcome_from_proto, project_outcome_to_proto, project_progress_from_proto,
    project_progress_to_proto, project_to_proto, status_from_proto, status_to_proto,
    task_from_proto, task_label_from_proto, task_relation_from_proto, task_relation_to_proto,
    task_to_proto, workspace_from_proto, workspace_role_from_str, workspace_role_to_str,
    workspace_to_proto,
};
pub use relations::{
    ChangeTaskRelations, TASK_RELATION_CHANGE_LIMIT, TaskRelation, TaskRelationEntry,
    TaskRelationKind, TaskRelationRow, TaskRelationSide,
};
pub use rpc::WorkspaceReplicaRpc;
pub use sort_key::{
    DocumentLinkLookup, MoveTaskPositionInput, SortKeyBoundsError, TaskMovePatch, TaskSibling,
    compare_task_positions, create_document_id, create_document_id_at, document_link_reference,
    document_short_id_from_id, find_linked_document, generate_sort_key_between,
    generate_trailing_sort_key, leading_manual_order_key, order_task_insertion,
    parse_document_link_reference, preview_task_move, task_siblings,
};
pub use store::{
    WorkspaceReplicaStore, forget_stopped_workspace_replica, pending_services_if_exists,
};
pub use task_graph::{TaskGraph, list_names};
pub use task_list::{TaskListing, TaskRelations, TaskTable, find_task_label, resolve_task_label};
pub use task_match::{TaskMatchCircle, TaskQuery};
pub use types::{
    CHANGE_TASK_RELATIONS_MUTATION, CREATE_DOCUMENT_MUTATION, CREATE_MANY_TASKS_MUTATION,
    CREATE_TASK_MUTATION, DOCUMENTS_COLLECTION, GET_DOCUMENT_QUERY, MAX_CREATE_TASK_BATCH_SIZE,
    MOVE_TASK_MUTATION, PROJECT_DECISIONS_COLLECTION, PROJECT_EVENTS_COLLECTION,
    PROJECT_EVIDENCE_COLLECTION, PROJECT_OUTCOMES_COLLECTION, PROJECTS_COLLECTION,
    REPLICA_DATABASE_FILE, StoredProjectProjection, TASK_LABELS_COLLECTION,
    TASK_RELATIONS_COLLECTION, TASK_STATUSES_COLLECTION, TASKS_COLLECTION, TaskAssignee, TaskLabel,
    TaskListRow, TaskPriority, TaskProjectContext, TaskRow, TaskStatusCategory, TaskStatusRole,
    TaskStatusRow, TaskWork, UPDATE_TASK_MUTATION, WORKSPACE_MUTATION_RETENTION_MS,
    WorkspaceDocument, WorkspaceDocumentListItem, WorkspaceReplicaScope, WorkspaceScopeKey,
    default_task_statuses, find_task_status_by_name, format_task_identifier, is_replica_collection,
    is_valid_iso_date, is_valid_workspace_key, parse_task_identifier, resolve_task_status,
    suggest_task_statuses, task_status_for_role, task_status_name_key, task_status_names_similar,
    workspace_scope_key,
};

/// The `workspace-replica.sqlite` schema plan owned by this crate.
pub const fn schema_plan() -> &'static sigo_store::SchemaPlan {
    &schema::REPLICA_SCHEMA_PLAN
}

/// Apply this store's migrations to the updater's isolated copy.
pub fn rehearse_store(copy_dir: &std::path::Path) -> Result<(), sigo_store::StoreError> {
    sigo_store::maintenance::Database::WorkspaceReplica.rehearse(copy_dir, schema_plan())
}
