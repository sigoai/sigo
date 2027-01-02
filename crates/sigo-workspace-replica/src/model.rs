use crate::comments::TaskCommentThreadView;
use crate::deliveries::TaskDelivery;
use crate::mutations::{CacheInfo, ReplicaMutation};
use crate::projects::{ProjectDecision, ProjectOutcome, ProjectProgress, WorkspaceProject};
use crate::relations::TaskRelationEntry;
use crate::task_list::TaskRelations;
use crate::types::{
    TaskLabel, TaskProjectContext, TaskRow, TaskStatusRow, WorkspaceDocument,
    WorkspaceDocumentListItem,
};
use sigo_service_client::Workspace;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WorkCheck {
    Pending,
    Active,
    Rejected(String),
    Ended(String),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SyncResult {
    Ok,
    Unavailable,
    Gap,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EnqueueResult {
    Ok,
    Unavailable,
    Guest,
    Conflict,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CatalogSnapshot {
    pub generations: Vec<(sigo_types::id::WorkspaceId, i64)>,
    pub workspaces: Vec<Workspace>,
    pub default_id: Option<sigo_types::id::WorkspaceId>,
    pub cache: CacheInfo,
}

/// A paused change retained for review by the originating Account.
#[derive(Debug, Clone, PartialEq)]
pub struct UnsentChange {
    pub state: &'static str,
    /// What the Service said when it refused the change.
    pub refusal: Option<String>,
    pub recovery_generation: i64,
    pub workspace: Workspace,
    pub mutation: ReplicaMutation,
    pub queued_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskListSnapshot {
    pub workspace: Workspace,
    pub tasks: Vec<TaskRow>,
    /// How many Tasks are found only in their description, listed or not. `None` without a search.
    pub description_count: Option<u32>,
    pub relations: TaskRelations,
    pub statuses: Vec<TaskStatusRow>,
    pub labels: Vec<TaskLabel>,
    pub cache: CacheInfo,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskViewSnapshot {
    pub workspace: Workspace,
    pub task: TaskRow,
    pub relations: Vec<TaskRelationEntry>,
    /// The Delivery revisions, the newest first.
    pub deliveries: Vec<TaskDelivery>,
    pub status: Option<TaskStatusRow>,
    pub comment_threads: Vec<TaskCommentThreadView>,
    pub project: Option<TaskProjectContext>,
    pub content_trust: String,
    pub cache: CacheInfo,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DocumentListSnapshot {
    pub workspace: Workspace,
    pub documents: Vec<WorkspaceDocumentListItem>,
    pub cache: CacheInfo,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DocumentViewSnapshot {
    pub workspace: Workspace,
    pub document: WorkspaceDocument,
    pub cache: CacheInfo,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProjectListSnapshot {
    pub workspace: Workspace,
    pub projects: Vec<WorkspaceProject>,
    pub cache: CacheInfo,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ProjectViewSnapshot {
    pub workspace: Workspace,
    pub project: WorkspaceProject,
    pub outcomes: Vec<ProjectOutcome>,
    pub evidence: Vec<serde_json::Value>,
    pub decisions: Vec<ProjectDecision>,
    pub progress: ProjectProgress,
    pub cache: CacheInfo,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ReadContentError {
    WorkspaceUnavailable,
    SyncPending,
    TaskNotFound,
    DocumentNotFound,
    ProjectNotFound,
}
