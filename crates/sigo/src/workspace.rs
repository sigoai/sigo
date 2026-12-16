//! CLI Workspace commands (`sigo workspace list|use|view`), local replica RPC transport with
//! daemonless HTTP fallback, `--web` browser linking, and interactive TTY fuzzy selection.

use sigo_types::secret::SecretString;
use std::fs::{self, OpenOptions};
use std::io::{IsTerminal, Read, Write};
use std::path::{Path, PathBuf};
use std::time::Duration;

#[cfg(unix)]
use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt, PermissionsExt};

use serde::Serialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sigo_daemon::client::{LocalClientError, LocalDaemonClient};
use sigo_daemon::loopback::read_local_owner_info;
use sigo_daemon::paths::SocketPermissionError;
use sigo_daemon::workspace_replica::projects::{
    ProjectProgress, WorkspaceProject, matching_workspace_projects, project_from_proto,
    project_progress_from_proto, sort_workspace_projects, task_project_progress,
};
use sigo_daemon::workspace_replica::types::{
    CacheInfo, PROJECTS_COLLECTION, ReplicaMutation, TASK_STATUSES_COLLECTION, TASKS_COLLECTION,
    TaskComment, TaskFilters, TaskListRow, TaskProjectContext, TaskRow, TaskStatusRow,
    WorkspaceDocument, WorkspaceDocumentListItem, cache_from_proto, comment_from_proto,
    document_from_proto, document_list_item_from_proto, effective_task_project_id,
    project_context_from_proto, select_task_rows, status_from_proto, task_from_proto,
    workspace_from_proto,
};
use sigo_protocol::workspaces::v1::{
    CatalogRequest, GetDocumentRequest, GetProjectRequest, GetTaskRequest, ListDocumentsRequest,
    ListProjectsRequest, ListTasksRequest, MutateRequest, ReplicaScopeCredential,
    SelectWorkspaceRequest, TaskListFilters,
};
use sigo_service_client::workspaces::{
    ResolvedTask, Workspace, WorkspaceMutateInput, WorkspacePullOutput, WorkspaceQueryInput,
    WorkspaceRole,
};
use sigo_service_client::{ServiceClient, ServiceError, ServiceOrigin};
use sigo_store::read_instance_holder;
use unicode_width::UnicodeWidthStr;
use url::Url;
use uuid::Uuid;

use crate::account::{ResolvedAccount, read_service_origin, resolve_account};
use crate::child_env::launch_browser;
use crate::codes::{ErrorCode, ExitCode};
use crate::local_state::{cli_state_dir, format_iso_utc_ms};
use crate::output::{CliError, OutputWriter};

const REPLICA_CONNECT_TIMEOUT: Duration = Duration::from_millis(1_500);
const REPLICA_RPC_TIMEOUT: Duration = Duration::from_secs(10);
const LIVE_HTTP_TIMEOUT: Duration = Duration::from_secs(5);
const GET_TASK_CONTEXT_QUERY: &str = "tasks.getContext";
const LIST_DOCUMENTS_QUERY: &str = "documents.list";
const GET_DOCUMENT_QUERY: &str = "documents.get";

#[derive(Debug, Clone)]
pub struct CatalogData {
    pub workspaces: Vec<Workspace>,
    pub default_id: Option<String>,
    pub cache: Option<CacheInfo>,
}

#[derive(Debug, Clone)]
pub struct TaskListData {
    pub workspace: Workspace,
    pub tasks: Vec<TaskListRow>,
    pub statuses: Vec<TaskStatusRow>,
    pub cache: Option<CacheInfo>,
}

#[derive(Debug, Clone)]
pub struct TaskViewData {
    pub workspace: Workspace,
    pub task: TaskRow,
    pub status: Option<TaskStatusRow>,
    pub comments: Vec<TaskComment>,
    pub project: Option<TaskProjectContext>,
    pub content_trust: String,
    pub cache: Option<CacheInfo>,
}

#[derive(Debug, Clone)]
pub struct DocumentListData {
    pub workspace: Workspace,
    pub documents: Vec<WorkspaceDocumentListItem>,
    pub cache: Option<CacheInfo>,
}

#[derive(Debug, Clone)]
pub struct DocumentViewData {
    pub workspace: Workspace,
    pub document: WorkspaceDocument,
    pub cache: Option<CacheInfo>,
}

#[derive(Debug, Clone)]
pub struct ProjectListData {
    pub workspace: Workspace,
    pub projects: Vec<WorkspaceProject>,
    pub cache: Option<CacheInfo>,
}

#[derive(Debug, Clone)]
pub struct ProjectViewData {
    pub workspace: Workspace,
    pub project: WorkspaceProject,
    pub progress: Option<ProjectProgress>,
    pub cache: Option<CacheInfo>,
}

#[derive(Debug, Clone)]
pub enum MutationData {
    Queued { mutation_id: String },
    Confirmed { mutation_id: String, result: Value },
}

#[derive(Debug, Clone)]
pub enum WorkspaceOperation {
    Catalog,
    Select {
        workspace_id: String,
    },
    TaskList {
        workspace_id: String,
        filters: TaskFilters,
    },
    TaskView {
        workspace_id: String,
        number: Option<i64>,
        task_id: Option<String>,
    },
    DocumentList {
        workspace_id: String,
    },
    DocumentView {
        workspace_id: String,
        document_id: String,
    },
    ProjectList {
        workspace_id: String,
    },
    ProjectView {
        workspace_id: String,
        reference: String,
    },
    Mutate {
        workspace_id: String,
        mutation: ReplicaMutation,
        wait: bool,
    },
}

#[derive(Debug, Clone)]
pub enum WorkspaceReply {
    Catalog(CatalogData),
    Ok,
    TaskList(TaskListData),
    TaskView(Box<TaskViewData>),
    DocumentList(DocumentListData),
    DocumentView(Box<DocumentViewData>),
    ProjectList(ProjectListData),
    ProjectView(Box<ProjectViewData>),
    Mutation(MutationData),
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct WorkspaceListRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    workspaces: &'a [Workspace],
    default_id: &'a Option<String>,
    cache: &'a Option<CacheInfo>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct WorkspaceViewRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    workspace: &'a Workspace,
    cache: &'a Option<CacheInfo>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct WebOpenRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    url: &'a str,
}

pub fn build_runtime() -> Result<tokio::runtime::Runtime, CliError> {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|_| {
            CliError::new(
                ErrorCode::Failed,
                "Could not initialize async runtime.",
                "sigo --help",
            )
        })
}

pub fn sanitize_display(text: &str) -> String {
    text.chars()
        .map(|ch| {
            let cp = ch as u32;
            if cp <= 0x1F || (0x7F..=0x9F).contains(&cp) {
                ' '
            } else {
                ch
            }
        })
        .collect()
}

pub fn workspace_role_text(entry: &Workspace) -> &'static str {
    match entry.role {
        WorkspaceRole::Guest => "Guest (can view only)",
        WorkspaceRole::Owner => "Owner",
        WorkspaceRole::Member => "Member",
    }
}

pub fn cache_text(cache: Option<CacheInfo>) -> String {
    match cache {
        None => "Live data from the Service.".to_owned(),
        Some(info) => {
            let iso = format_iso_utc_ms(info.synced_at);
            let secs = info.age_ms / 1_000;
            format!("Local replica as of {iso} ({secs}s ago).")
        }
    }
}

fn pad_width(value: &str, width: usize) -> String {
    let w = UnicodeWidthStr::width(value);
    if w >= width {
        value.to_owned()
    } else {
        let mut out = String::with_capacity(value.len() + (width - w));
        out.push_str(value);
        for _ in 0..(width - w) {
            out.push(' ');
        }
        out
    }
}

// ---- Workspace default file persistence (daemonless mode) ----

fn workspace_default_path(state_dir: &Path, service: &str, account_id: &str) -> PathBuf {
    let key_json = serde_json::to_string(&[service, account_id]).unwrap_or_default();
    let digest = Sha256::digest(key_json.as_bytes());
    let mut hex = String::with_capacity(64);
    for b in digest {
        use std::fmt::Write as _;
        let _ = write!(&mut hex, "{b:02x}");
    }
    state_dir.join("workspace-defaults").join(hex)
}

pub fn read_workspace_default(state_dir: &Path, service: &str, account_id: &str) -> Option<String> {
    let path = workspace_default_path(state_dir, service, account_id);
    let meta = fs::symlink_metadata(&path).ok()?;
    if !meta.is_file() || meta.len() > 256 {
        return None;
    }
    #[cfg(unix)]
    {
        // SAFETY: `getuid` has no preconditions and always succeeds.
        if meta.uid() != unsafe { libc::getuid() } {
            return None;
        }
    }
    let text = fs::read_to_string(&path).ok()?;
    let trimmed = text.trim();
    if trimmed.is_empty() || trimmed.len() > 64 {
        return None;
    }
    Some(trimmed.to_owned())
}

pub fn save_workspace_default(
    state_dir: &Path,
    service: &str,
    account_id: &str,
    workspace_id: &str,
) -> Result<(), CliError> {
    let path = workspace_default_path(state_dir, service, account_id);
    let Some(dir) = path.parent() else {
        return Ok(());
    };
    if !dir.exists() {
        let mut builder = fs::DirBuilder::new();
        builder.recursive(true);
        #[cfg(unix)]
        builder.mode(0o700);
        builder.create(dir).map_err(|_| {
            CliError::new(
                ErrorCode::Failed,
                "Could not save default Workspace.",
                "sigo workspace list",
            )
        })?;
    }
    let tmp = path.with_extension(Uuid::new_v4().to_string());
    let mut opts = OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    opts.mode(0o600);
    let write_res = (|| -> std::io::Result<()> {
        let mut file = opts.open(&tmp)?;
        #[cfg(unix)]
        file.set_permissions(fs::Permissions::from_mode(0o600))?;
        file.write_all(workspace_id.as_bytes())?;
        file.sync_all()?;
        drop(file);
        fs::rename(&tmp, &path)?;
        Ok(())
    })();
    let _ = fs::remove_file(&tmp);
    write_res.map_err(|_| {
        CliError::new(
            ErrorCode::Failed,
            "Could not save default Workspace.",
            "sigo workspace list",
        )
    })
}

pub fn forget_workspace_default(state_dir: &Path, service: &str, account_id: &str) {
    let path = workspace_default_path(state_dir, service, account_id);
    let _ = fs::remove_file(path);
}

// ---- Daemon RPC + daemonless HTTP fallback ----

fn is_replica_offline(err: &LocalClientError) -> bool {
    matches!(
        err,
        LocalClientError::Permissions(SocketPermissionError::Missing)
            | LocalClientError::Connect(_)
    )
}

pub async fn workspace_request(
    state_dir: &Path,
    action: WorkspaceOperation,
) -> Result<WorkspaceReply, CliError> {
    let service = read_service_origin()?;
    let token = std::env::var("SIGO_TOKEN").ok().map(SecretString::new);
    let credential = ReplicaScopeCredential {
        service: service.as_str().to_owned(),
        token: token
            .as_ref()
            .map(|token| token.expose_secret().to_owned())
            .unwrap_or_default(),
    };

    match LocalDaemonClient::connect(state_dir, REPLICA_CONNECT_TIMEOUT).await {
        Ok(client) => {
            let result = call_daemon_replica(&client, credential, &action).await;
            client.close();
            match result {
                Ok(reply) => Ok(reply),
                Err(LocalClientError::Domain { code, message, .. }) => {
                    let cli_code = match code.as_str() {
                        "sign_in_required" => ErrorCode::SignInRequired,
                        "account_mismatch" => ErrorCode::AccountMismatch,
                        "usage" => ErrorCode::Usage,
                        _ => ErrorCode::Failed,
                    };
                    let project_write = matches!(
                        &action,
                        WorkspaceOperation::Mutate { mutation, .. }
                            if mutation.mutation_type.starts_with("projects.")
                    );
                    let next = match cli_code {
                        ErrorCode::AccountMismatch => "sigo unlink",
                        ErrorCode::SignInRequired => "sigo login",
                        ErrorCode::Usage if project_write => "sigo project list",
                        _ => "sigo workspace list",
                    };
                    Err(CliError::new(cli_code, sanitize_display(&message), next))
                }
                Err(err) if is_replica_offline(&err) => {
                    handle_offline_fallback(state_dir, action).await
                }
                Err(_) => match action {
                    WorkspaceOperation::Mutate { mutation, .. } => Err(CliError {
                        code: ErrorCode::Failed,
                        message: "Could not confirm the local Workspace write. Check current data before retrying.".to_owned(),
                        next: "sigo task list".to_owned(),
                        request_id: Some(mutation.mutation_id),
                    }),
                    _ => Err(CliError::new(
                        ErrorCode::Failed,
                        "Could not read the local Workspace replica.",
                        "sigo status",
                    )),
                },
            }
        }
        Err(err) if is_replica_offline(&err) => handle_offline_fallback(state_dir, action).await,
        Err(_) => Err(CliError::new(
            ErrorCode::Failed,
            "Could not read the local Workspace replica.",
            "sigo status",
        )),
    }
}

async fn call_daemon_replica(
    client: &LocalDaemonClient,
    credential: ReplicaScopeCredential,
    action: &WorkspaceOperation,
) -> Result<WorkspaceReply, LocalClientError> {
    match action {
        WorkspaceOperation::Catalog => {
            let resp = client
                .workspace_catalog(
                    &CatalogRequest {
                        credential: Some(credential),
                    },
                    REPLICA_RPC_TIMEOUT,
                )
                .await?;
            Ok(WorkspaceReply::Catalog(CatalogData {
                workspaces: resp
                    .workspaces
                    .into_iter()
                    .map(workspace_from_proto)
                    .collect(),
                default_id: resp.has_default_id.then_some(resp.default_id),
                cache: resp.cache.map(cache_from_proto),
            }))
        }
        WorkspaceOperation::Select { workspace_id } => {
            client
                .workspace_select(
                    &SelectWorkspaceRequest {
                        credential: Some(credential),
                        workspace_id: workspace_id.clone(),
                    },
                    REPLICA_RPC_TIMEOUT,
                )
                .await?;
            Ok(WorkspaceReply::Ok)
        }
        WorkspaceOperation::TaskList {
            workspace_id,
            filters,
        } => {
            let resp = client
                .workspace_list_tasks(
                    &ListTasksRequest {
                        credential: Some(credential),
                        workspace_id: workspace_id.clone(),
                        filters: Some(TaskListFilters {
                            status: filters.status.clone().unwrap_or_default(),
                            priority: filters
                                .priority
                                .map(|p| p.as_str().to_owned())
                                .unwrap_or_default(),
                            owner: filters.owner.clone().unwrap_or_default(),
                            search: filters.search.clone().unwrap_or_default(),
                        }),
                    },
                    REPLICA_RPC_TIMEOUT,
                )
                .await?;
            let workspace = resp
                .workspace
                .map(workspace_from_proto)
                .ok_or_else(|| LocalClientError::Rpc("missing workspace".to_owned()))?;
            let tasks = resp
                .tasks
                .into_iter()
                .map(|t| TaskListRow::from(task_from_proto(t)))
                .collect();
            let statuses = resp.statuses.into_iter().map(status_from_proto).collect();
            Ok(WorkspaceReply::TaskList(TaskListData {
                workspace,
                tasks,
                statuses,
                cache: resp.cache.map(cache_from_proto),
            }))
        }
        WorkspaceOperation::TaskView {
            workspace_id,
            number,
            task_id,
        } => {
            let resp = client
                .workspace_get_task(
                    &GetTaskRequest {
                        credential: Some(credential),
                        workspace_id: workspace_id.clone(),
                        has_number: number.is_some(),
                        number: number.unwrap_or(0),
                        task_id: task_id.clone().unwrap_or_default(),
                    },
                    REPLICA_RPC_TIMEOUT,
                )
                .await?;
            let workspace = resp
                .workspace
                .map(workspace_from_proto)
                .ok_or_else(|| LocalClientError::Rpc("missing workspace".to_owned()))?;
            let task = resp
                .task
                .map(task_from_proto)
                .ok_or_else(|| LocalClientError::Rpc("missing task".to_owned()))?;
            Ok(WorkspaceReply::TaskView(Box::new(TaskViewData {
                workspace,
                task,
                status: resp.status.map(status_from_proto),
                comments: resp.comments.into_iter().map(comment_from_proto).collect(),
                project: resp.project.map(project_context_from_proto),
                content_trust: if resp.content_trust.is_empty() {
                    "untrusted".to_owned()
                } else {
                    resp.content_trust
                },
                cache: resp.cache.map(cache_from_proto),
            })))
        }
        WorkspaceOperation::DocumentList { workspace_id } => {
            let resp = client
                .workspace_list_documents(
                    &ListDocumentsRequest {
                        credential: Some(credential),
                        workspace_id: workspace_id.clone(),
                    },
                    REPLICA_RPC_TIMEOUT,
                )
                .await?;
            let workspace = resp
                .workspace
                .map(workspace_from_proto)
                .ok_or_else(|| LocalClientError::Rpc("missing workspace".to_owned()))?;
            let documents = resp
                .documents
                .into_iter()
                .map(document_list_item_from_proto)
                .collect();
            Ok(WorkspaceReply::DocumentList(DocumentListData {
                workspace,
                documents,
                cache: resp.cache.map(cache_from_proto),
            }))
        }
        WorkspaceOperation::DocumentView {
            workspace_id,
            document_id,
        } => {
            let resp = client
                .workspace_get_document(
                    &GetDocumentRequest {
                        credential: Some(credential),
                        workspace_id: workspace_id.clone(),
                        document_id: document_id.clone(),
                    },
                    REPLICA_RPC_TIMEOUT,
                )
                .await?;
            let workspace = resp
                .workspace
                .map(workspace_from_proto)
                .ok_or_else(|| LocalClientError::Rpc("missing workspace".to_owned()))?;
            let document = resp
                .document
                .map(document_from_proto)
                .ok_or_else(|| LocalClientError::Rpc("missing document".to_owned()))?;
            Ok(WorkspaceReply::DocumentView(Box::new(DocumentViewData {
                workspace,
                document,
                cache: resp.cache.map(cache_from_proto),
            })))
        }
        WorkspaceOperation::ProjectList { workspace_id } => {
            let resp = client
                .workspace_list_projects(
                    &ListProjectsRequest {
                        credential: Some(credential),
                        workspace_id: workspace_id.clone(),
                    },
                    REPLICA_RPC_TIMEOUT,
                )
                .await?;
            let workspace = resp
                .workspace
                .map(workspace_from_proto)
                .ok_or_else(|| LocalClientError::Rpc("missing workspace".to_owned()))?;
            let projects = resp.projects.into_iter().map(project_from_proto).collect();
            Ok(WorkspaceReply::ProjectList(ProjectListData {
                workspace,
                projects,
                cache: resp.cache.map(cache_from_proto),
            }))
        }
        WorkspaceOperation::ProjectView {
            workspace_id,
            reference,
        } => {
            let resp = client
                .workspace_get_project(
                    &GetProjectRequest {
                        credential: Some(credential),
                        workspace_id: workspace_id.clone(),
                        reference: reference.clone(),
                    },
                    REPLICA_RPC_TIMEOUT,
                )
                .await?;
            let workspace = resp
                .workspace
                .map(workspace_from_proto)
                .ok_or_else(|| LocalClientError::Rpc("missing workspace".to_owned()))?;
            let project = resp
                .project
                .map(project_from_proto)
                .ok_or_else(|| LocalClientError::Rpc("missing project".to_owned()))?;
            Ok(WorkspaceReply::ProjectView(Box::new(ProjectViewData {
                workspace,
                project,
                progress: resp.progress.map(project_progress_from_proto),
                cache: resp.cache.map(cache_from_proto),
            })))
        }
        WorkspaceOperation::Mutate {
            workspace_id,
            mutation,
            wait,
        } => {
            let payload_json = serde_json::to_string(&mutation.payload)
                .map_err(|err| LocalClientError::Rpc(err.to_string()))?;
            let resp = client
                .workspace_mutate(
                    &MutateRequest {
                        credential: Some(credential),
                        workspace_id: workspace_id.clone(),
                        mutation_id: mutation.mutation_id.clone(),
                        mutation_type: mutation.mutation_type.clone(),
                        payload_json,
                        wait: *wait,
                    },
                    REPLICA_RPC_TIMEOUT,
                )
                .await?;
            if resp.queued {
                Ok(WorkspaceReply::Mutation(MutationData::Queued {
                    mutation_id: resp.mutation_id,
                }))
            } else {
                let result: Value = if resp.result_json.is_empty() {
                    Value::Null
                } else {
                    serde_json::from_str(&resp.result_json).unwrap_or(Value::Null)
                };
                Ok(WorkspaceReply::Mutation(MutationData::Confirmed {
                    mutation_id: resp.mutation_id,
                    result,
                }))
            }
        }
    }
}

async fn handle_offline_fallback(
    state_dir: &Path,
    action: WorkspaceOperation,
) -> Result<WorkspaceReply, CliError> {
    if read_instance_holder(state_dir, false)
        .ok()
        .flatten()
        .is_some()
    {
        return Err(CliError::new(
            ErrorCode::ComputerOffline,
            "The Workspace replica is unavailable. Wait for the Computer service and retry.",
            "sigo daemon status",
        ));
    }
    read_workspace_http(state_dir, action).await
}

async fn read_workspace_http(
    state_dir: &Path,
    action: WorkspaceOperation,
) -> Result<WorkspaceReply, CliError> {
    let account: ResolvedAccount = resolve_account(state_dir, true).await?;
    let client =
        ServiceClient::with_timeout(account.service.clone(), LIVE_HTTP_TIMEOUT).map_err(|_| {
            CliError::new(
                ErrorCode::Failed,
                "Could not read your Workspace from the Service.",
                "sigo workspace list",
            )
        })?;

    let workspaces = match client
        .list_workspaces(account.credential.bearer.expose_secret())
        .await
    {
        Ok(list) => list,
        Err(ServiceError::Unauthorized) => {
            return Err(CliError::new(
                ErrorCode::SignInRequired,
                "Sign in to your Sigo account.",
                "sigo login",
            ));
        }
        Err(_) => {
            return Err(CliError::new(
                ErrorCode::Failed,
                "Could not read your Workspace from the Service.",
                "sigo workspace list",
            ));
        }
    };

    if matches!(action, WorkspaceOperation::Catalog) {
        let saved =
            read_workspace_default(state_dir, account.service.as_str(), &account.account.id);
        let default_id = saved.filter(|id| workspaces.iter().any(|w| &w.id == id));
        return Ok(WorkspaceReply::Catalog(CatalogData {
            workspaces,
            default_id,
            cache: None,
        }));
    }

    let target_ws_id = match &action {
        WorkspaceOperation::Select { workspace_id }
        | WorkspaceOperation::TaskList { workspace_id, .. }
        | WorkspaceOperation::TaskView { workspace_id, .. }
        | WorkspaceOperation::DocumentList { workspace_id }
        | WorkspaceOperation::DocumentView { workspace_id, .. }
        | WorkspaceOperation::ProjectList { workspace_id }
        | WorkspaceOperation::ProjectView { workspace_id, .. }
        | WorkspaceOperation::Mutate { workspace_id, .. } => workspace_id.as_str(),
        WorkspaceOperation::Catalog => unreachable!(),
    };

    let Some(workspace) = workspaces.into_iter().find(|w| w.id == target_ws_id) else {
        return Err(CliError::new(
            ErrorCode::Usage,
            "That Workspace is unavailable.",
            "sigo workspace list",
        ));
    };

    match action {
        WorkspaceOperation::Select { .. } => {
            save_workspace_default(
                state_dir,
                account.service.as_str(),
                &account.account.id,
                &workspace.id,
            )?;
            Ok(WorkspaceReply::Ok)
        }
        WorkspaceOperation::Mutate { mutation, wait, .. } => {
            let project_write = mutation.mutation_type.starts_with("projects.");
            let next_cmd = if project_write {
                "sigo project list"
            } else {
                "sigo task list"
            };
            if workspace.role == WorkspaceRole::Guest {
                return Err(CliError::new(
                    ErrorCode::Usage,
                    "Guests can only view this Workspace.",
                    next_cmd,
                ));
            }
            if !wait {
                return Err(CliError::new(
                    ErrorCode::ComputerOffline,
                    "Start the Computer service to queue writes with --no-wait.",
                    "sigo daemon run",
                ));
            }
            let input = WorkspaceMutateInput {
                mutation_id: mutation.mutation_id.clone(),
                mutation_type: mutation.mutation_type.clone(),
                payload: mutation.payload,
            };
            match client
                .mutate_workspace(
                    account.credential.bearer.expose_secret(),
                    &workspace.id,
                    &input,
                )
                .await
            {
                Ok(ack) if ack.mutation_id == mutation.mutation_id => {
                    Ok(WorkspaceReply::Mutation(MutationData::Confirmed {
                        mutation_id: ack.mutation_id,
                        result: ack.result,
                    }))
                }
                Ok(_) => Err(CliError {
                    code: ErrorCode::Failed,
                    message:
                        "Could not confirm the Workspace write. Check current data before retrying."
                            .to_owned(),
                    next: "sigo task list".to_owned(),
                    request_id: Some(mutation.mutation_id),
                }),
                Err(ServiceError::Unauthorized) => Err(CliError::new(
                    ErrorCode::SignInRequired,
                    "Sign in to your Sigo account.",
                    "sigo login",
                )),
                Err(ServiceError::Forbidden { code }) => {
                    if code.as_deref() == Some("GUEST_READ_ONLY") {
                        Err(CliError::new(
                            ErrorCode::Usage,
                            "Guests can only view this Workspace.",
                            next_cmd,
                        ))
                    } else {
                        Err(CliError::new(
                            ErrorCode::Usage,
                            "The Service rejected the Workspace write. Check the inputs and current data.",
                            next_cmd,
                        ))
                    }
                }
                Err(ServiceError::NotFound) => Err(CliError::new(
                    ErrorCode::Usage,
                    "The Service rejected the Workspace write. Check the inputs and current data.",
                    next_cmd,
                )),
                Err(ServiceError::Status {
                    status,
                    code,
                    message,
                }) if matches!(
                    code.as_deref(),
                    Some(
                        "GUEST_READ_ONLY"
                            | "INVALID_MUTATION"
                            | "CONFLICT"
                            | "NOT_FOUND"
                            | "FORBIDDEN"
                            | "BAD_REQUEST"
                    )
                ) || matches!(status, 400 | 403 | 404 | 409) =>
                {
                    if code.as_deref() == Some("GUEST_READ_ONLY") {
                        Err(CliError::new(
                            ErrorCode::Usage,
                            "Guests can only view this Workspace.",
                            next_cmd,
                        ))
                    } else {
                        let detail = if project_write {
                            message
                                .as_deref()
                                .map(sanitize_display)
                                .filter(|m| !m.trim().is_empty())
                                .unwrap_or_else(|| {
                                    "The Service rejected the Workspace write. Check the inputs and current data."
                                        .to_owned()
                                })
                        } else {
                            "The Service rejected the Workspace write. Check the inputs and current data."
                                .to_owned()
                        };
                        Err(CliError::new(ErrorCode::Usage, detail, next_cmd))
                    }
                }
                Err(_) => Err(CliError {
                    code: ErrorCode::Failed,
                    message:
                        "Could not confirm the Workspace write. Check current data before retrying."
                            .to_owned(),
                    next: "sigo task list".to_owned(),
                    request_id: Some(mutation.mutation_id),
                }),
            }
        }
        WorkspaceOperation::TaskView {
            number, task_id, ..
        } => {
            let payload = match (task_id, number) {
                (Some(id), _) => json!({ "taskId": id }),
                (None, Some(num)) => json!({ "number": num }),
                (None, None) => {
                    return Err(CliError::new(
                        ErrorCode::Usage,
                        "Use a Task number such as PAY-41 or its ID.",
                        "sigo task list",
                    ));
                }
            };
            let output = client
                .query_workspace(
                    account.credential.bearer.expose_secret(),
                    &workspace.id,
                    &WorkspaceQueryInput {
                        query_type: GET_TASK_CONTEXT_QUERY.to_owned(),
                        payload,
                    },
                )
                .await
                .map_err(|err| match err {
                    ServiceError::Unauthorized => CliError::new(
                        ErrorCode::SignInRequired,
                        "Sign in to your Sigo account.",
                        "sigo login",
                    ),
                    _ => CliError::new(
                        ErrorCode::Failed,
                        "Could not read your Workspace from the Service.",
                        "sigo workspace list",
                    ),
                })?;
            if output.result.is_null() {
                return Err(CliError::new(
                    ErrorCode::Usage,
                    "No Task matches that reference.",
                    "sigo task list",
                ));
            }
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct LiveTaskContext {
                task: TaskRow,
                status: Option<TaskStatusRow>,
                #[serde(default)]
                comments: Vec<TaskComment>,
                #[serde(default)]
                project: Option<TaskProjectContext>,
                #[serde(default = "default_untrusted")]
                content_trust: String,
            }
            fn default_untrusted() -> String {
                "untrusted".to_owned()
            }
            let detail: LiveTaskContext = serde_json::from_value(output.result).map_err(|_| {
                CliError::new(
                    ErrorCode::Failed,
                    "Could not read your Workspace from the Service.",
                    "sigo workspace list",
                )
            })?;
            Ok(WorkspaceReply::TaskView(Box::new(TaskViewData {
                workspace,
                task: detail.task,
                status: detail.status,
                comments: detail.comments,
                project: detail.project,
                content_trust: detail.content_trust,
                cache: None,
            })))
        }
        WorkspaceOperation::TaskList { filters, .. } => {
            let pulled = client
                .pull_workspace(account.credential.bearer.expose_secret(), &workspace.id, 0)
                .await
                .map_err(|err| match err {
                    ServiceError::Unauthorized => CliError::new(
                        ErrorCode::SignInRequired,
                        "Sign in to your Sigo account.",
                        "sigo login",
                    ),
                    _ => CliError::new(
                        ErrorCode::Failed,
                        "Could not read your Workspace from the Service.",
                        "sigo workspace list",
                    ),
                })?;
            let WorkspacePullOutput::Snapshot { collections, .. } = pulled else {
                return Err(CliError::new(
                    ErrorCode::Failed,
                    "Could not read your Workspace from the Service.",
                    "sigo workspace list",
                ));
            };
            let mut tasks = Vec::new();
            let mut statuses = Vec::new();
            for col in collections {
                if col.collection == TASKS_COLLECTION {
                    for item in col.items {
                        if let Ok(task) = serde_json::from_value::<TaskRow>(item) {
                            tasks.push(task);
                        }
                    }
                } else if col.collection == TASK_STATUSES_COLLECTION {
                    for item in col.items {
                        if let Ok(status) = serde_json::from_value::<TaskStatusRow>(item) {
                            statuses.push(status);
                        }
                    }
                }
            }
            let selected = select_task_rows(tasks, &statuses, &filters, &account.account.id)
                .into_iter()
                .map(TaskListRow::from)
                .collect();
            Ok(WorkspaceReply::TaskList(TaskListData {
                workspace,
                tasks: selected,
                statuses,
                cache: None,
            }))
        }
        WorkspaceOperation::DocumentList { .. } => {
            let output = client
                .query_workspace(
                    account.credential.bearer.expose_secret(),
                    &workspace.id,
                    &WorkspaceQueryInput {
                        query_type: LIST_DOCUMENTS_QUERY.to_owned(),
                        payload: Value::Null,
                    },
                )
                .await
                .map_err(|err| match err {
                    ServiceError::Unauthorized => CliError::new(
                        ErrorCode::SignInRequired,
                        "Sign in to your Sigo account.",
                        "sigo login",
                    ),
                    _ => CliError::new(
                        ErrorCode::Failed,
                        "Could not read your Workspace from the Service.",
                        "sigo workspace list",
                    ),
                })?;
            let documents: Vec<WorkspaceDocumentListItem> = serde_json::from_value(output.result)
                .map_err(|_| {
                CliError::new(
                    ErrorCode::Failed,
                    "Could not read your Workspace from the Service.",
                    "sigo workspace list",
                )
            })?;
            Ok(WorkspaceReply::DocumentList(DocumentListData {
                workspace,
                documents,
                cache: None,
            }))
        }
        WorkspaceOperation::DocumentView { document_id, .. } => {
            let output = client
                .query_workspace(
                    account.credential.bearer.expose_secret(),
                    &workspace.id,
                    &WorkspaceQueryInput {
                        query_type: GET_DOCUMENT_QUERY.to_owned(),
                        payload: Value::String(document_id),
                    },
                )
                .await
                .map_err(|err| match err {
                    ServiceError::Unauthorized => CliError::new(
                        ErrorCode::SignInRequired,
                        "Sign in to your Sigo account.",
                        "sigo login",
                    ),
                    _ => CliError::new(
                        ErrorCode::Failed,
                        "Could not read your Workspace from the Service.",
                        "sigo workspace list",
                    ),
                })?;
            if output.result.is_null() {
                return Err(CliError::new(
                    ErrorCode::Usage,
                    "No Document matches that reference.",
                    "sigo document list",
                ));
            }
            let document: WorkspaceDocument =
                serde_json::from_value(output.result).map_err(|_| {
                    CliError::new(
                        ErrorCode::Failed,
                        "Could not read your Workspace from the Service.",
                        "sigo workspace list",
                    )
                })?;
            Ok(WorkspaceReply::DocumentView(Box::new(DocumentViewData {
                workspace,
                document: document.with_defaults(),
                cache: None,
            })))
        }
        WorkspaceOperation::ProjectList { .. } => {
            let pulled = client
                .pull_workspace(account.credential.bearer.expose_secret(), &workspace.id, 0)
                .await
                .map_err(|err| match err {
                    ServiceError::Unauthorized => CliError::new(
                        ErrorCode::SignInRequired,
                        "Sign in to your Sigo account.",
                        "sigo login",
                    ),
                    _ => CliError::new(
                        ErrorCode::Failed,
                        "Could not read your Workspace from the Service.",
                        "sigo workspace list",
                    ),
                })?;
            let WorkspacePullOutput::Snapshot { collections, .. } = pulled else {
                return Err(CliError::new(
                    ErrorCode::Failed,
                    "Could not read your Workspace from the Service.",
                    "sigo workspace list",
                ));
            };
            let mut projects = Vec::new();
            for col in collections {
                if col.collection == PROJECTS_COLLECTION {
                    for item in col.items {
                        if let Ok(proj) = serde_json::from_value::<WorkspaceProject>(item) {
                            let proj = proj.with_default_short_id();
                            if proj.deleted_at.is_none() {
                                projects.push(proj);
                            }
                        }
                    }
                }
            }
            sort_workspace_projects(&mut projects);
            Ok(WorkspaceReply::ProjectList(ProjectListData {
                workspace,
                projects,
                cache: None,
            }))
        }
        WorkspaceOperation::ProjectView { reference, .. } => {
            let pulled = client
                .pull_workspace(account.credential.bearer.expose_secret(), &workspace.id, 0)
                .await
                .map_err(|err| match err {
                    ServiceError::Unauthorized => CliError::new(
                        ErrorCode::SignInRequired,
                        "Sign in to your Sigo account.",
                        "sigo login",
                    ),
                    _ => CliError::new(
                        ErrorCode::Failed,
                        "Could not read your Workspace from the Service.",
                        "sigo workspace list",
                    ),
                })?;
            let WorkspacePullOutput::Snapshot { collections, .. } = pulled else {
                return Err(CliError::new(
                    ErrorCode::Failed,
                    "Could not read your Workspace from the Service.",
                    "sigo workspace list",
                ));
            };
            let mut projects = Vec::new();
            let mut tasks = Vec::new();
            let mut statuses = Vec::new();
            for col in collections {
                if col.collection == PROJECTS_COLLECTION {
                    for item in col.items {
                        if let Ok(proj) = serde_json::from_value::<WorkspaceProject>(item) {
                            projects.push(proj.with_default_short_id());
                        }
                    }
                } else if col.collection == TASKS_COLLECTION {
                    for item in col.items {
                        if let Ok(task) = serde_json::from_value::<TaskRow>(item) {
                            tasks.push(task);
                        }
                    }
                } else if col.collection == TASK_STATUSES_COLLECTION {
                    for item in col.items {
                        if let Ok(status) = serde_json::from_value::<TaskStatusRow>(item) {
                            statuses.push(status);
                        }
                    }
                }
            }
            let matches = matching_workspace_projects(&projects, &reference);
            if matches.len() != 1 {
                return Err(CliError::new(
                    ErrorCode::Usage,
                    "No unique Project matches that reference. Use a Project ID from the list.",
                    "sigo project list",
                ));
            }
            let project = matches[0].clone();
            let effective_tasks = if tasks.iter().any(|t| t.parent_task_id.is_some()) {
                let by_id: std::collections::HashMap<String, TaskRow> =
                    tasks.iter().map(|t| (t.id.clone(), t.clone())).collect();
                let mut rows = Vec::with_capacity(tasks.len());
                for mut task in tasks {
                    if task.parent_task_id.is_some() {
                        task.project_id =
                            effective_task_project_id(&task, |id| by_id.get(id).cloned());
                    }
                    rows.push(task);
                }
                rows
            } else {
                tasks
            };
            let progress = task_project_progress(&project.id, &effective_tasks, &statuses);
            Ok(WorkspaceReply::ProjectView(Box::new(ProjectViewData {
                workspace,
                project,
                progress: Some(progress),
                cache: None,
            })))
        }
        WorkspaceOperation::Catalog => unreachable!(),
    }
}

pub async fn resolve_live_task(
    state_dir: &Path,
    identifier: &str,
    workspace_id: Option<&str>,
) -> Result<Option<ResolvedTask>, CliError> {
    let account = resolve_account(state_dir, true).await?;
    let client = ServiceClient::with_timeout(account.service, LIVE_HTTP_TIMEOUT).map_err(|_| {
        CliError::new(
            ErrorCode::Failed,
            "Could not read your Workspace from the Service.",
            "sigo workspace list",
        )
    })?;
    client
        .resolve_task_by_identifier(
            account.credential.bearer.expose_secret(),
            identifier,
            workspace_id,
        )
        .await
        .map_err(|_| {
            CliError::new(
                ErrorCode::Failed,
                "Could not read your Workspace from the Service.",
                "sigo workspace list",
            )
        })
}

pub async fn read_catalog(state_dir: &Path) -> Result<CatalogData, CliError> {
    match workspace_request(state_dir, WorkspaceOperation::Catalog).await? {
        WorkspaceReply::Catalog(cat) => Ok(cat),
        _ => Err(CliError::new(
            ErrorCode::Failed,
            "Could not read your Workspaces.",
            "sigo workspace list",
        )),
    }
}

pub fn preferred_workspace_selector<'a>(
    catalog: &'a CatalogData,
    flag: Option<&'a str>,
    env_workspace: Option<&'a str>,
) -> Option<&'a str> {
    flag.or(env_workspace).or(catalog.default_id.as_deref())
}

fn choose_by_name<'a>(entries: &'a [Workspace], selector: &str) -> Vec<&'a Workspace> {
    let value = selector.trim().to_lowercase();
    if value.is_empty() {
        return Vec::new();
    }
    if let Some(found) = entries.iter().find(|e| e.id == selector) {
        return vec![found];
    }
    let exact: Vec<&Workspace> = entries
        .iter()
        .filter(|e| e.key.trim().to_lowercase() == value || e.name.trim().to_lowercase() == value)
        .collect();
    if !exact.is_empty() {
        return exact;
    }
    entries
        .iter()
        .filter(|e| {
            [e.id.as_str(), e.key.as_str(), e.name.as_str()]
                .iter()
                .any(|c| c.trim().to_lowercase().starts_with(&value))
        })
        .collect()
}

pub fn select_workspace(
    workspaces: &[Workspace],
    selector: Option<&str>,
    is_json: bool,
) -> Result<Workspace, CliError> {
    if let Some(sel) = selector {
        let matches = choose_by_name(workspaces, sel);
        if matches.len() == 1 {
            return Ok(matches[0].clone());
        }
        if matches.len() > 1 {
            let joined = matches
                .iter()
                .map(|m| format!("{} ({})", m.key, m.id))
                .collect::<Vec<_>>()
                .join(", ");
            return Err(CliError::new(
                ErrorCode::Usage,
                format!("Workspace reference is ambiguous. Matches: {joined}."),
                "sigo workspace list",
            ));
        }
        return Err(CliError::new(
            ErrorCode::Usage,
            "No Workspace matches that reference.",
            "sigo workspace list",
        ));
    }
    if !workspaces.is_empty() && can_choose_reference(is_json) {
        let options: Vec<PickerOption> = workspaces
            .iter()
            .map(|entry| PickerOption {
                value: entry.id.clone(),
                label: format!("{}  {}", entry.key, sanitize_display(&entry.name)),
                hint: None,
            })
            .collect();
        let chosen = choose_reference("Workspace", &options, "sigo workspace list")?;
        if let Some(found) = workspaces.iter().find(|w| w.id == chosen) {
            return Ok(found.clone());
        }
    }
    Err(CliError::new(
        ErrorCode::Usage,
        "Select a Workspace key with --workspace or save a default Workspace.",
        "sigo workspace use <key>",
    ))
}

// ---- `--web` URL resolution & browser launching ----

fn official_web_origin_for_service(service_origin: &str) -> Option<&'static str> {
    match service_origin {
        "https://api.sigo.sh" => Some("https://sigo.sh"),
        "https://api.staging.sigo.sh" => Some("https://staging.sigo.sh"),
        _ => None,
    }
}

pub(crate) async fn resolve_service_web_origin(service: &ServiceOrigin) -> Option<String> {
    if let Some(official) = official_web_origin_for_service(service.as_str()) {
        return Some(official.to_owned());
    }
    let client = ServiceClient::with_timeout(service.clone(), LIVE_HTTP_TIMEOUT).ok()?;
    let meta = client.discover().await.ok()?;
    let web = meta.web?;
    let parsed = ServiceOrigin::parse(&web).ok()?;
    (parsed.as_str() == web).then_some(web)
}

pub async fn open_workspace_web(
    state_dir: &Path,
    workspace_id: &str,
    resource: Option<(&str, &str)>,
    output: &mut OutputWriter<'_>,
) -> Result<(), CliError> {
    let service = read_service_origin()?;
    let mut origin = resolve_service_web_origin(&service).await;
    if origin.is_none() {
        origin = read_local_owner_info(state_dir).map(|info| info.origin);
    }
    let Some(origin) = origin else {
        return Err(CliError::new(
            ErrorCode::Failed,
            "No trusted Web origin is available for the resource.",
            "Check the Service configuration or start the local Computer service.",
        ));
    };

    let mut url = Url::parse(&origin).map_err(|_| {
        CliError::new(
            ErrorCode::Failed,
            "No trusted Web origin is available for the resource.",
            "Check the Service configuration or start the local Computer service.",
        )
    })?;
    url.set_path("/");
    {
        let mut pairs = url.query_pairs_mut();
        pairs.append_pair("workspaces", workspace_id);
        if let Some((key, value)) = resource {
            pairs.append_pair(key, value);
        }
        pairs.append_pair("service", service.as_str());
    }

    let href = url.as_str().to_owned();
    if !launch_browser(&href).await {
        return Err(CliError::new(
            ErrorCode::Failed,
            "Could not start a browser.",
            format!("Open this address in your browser: {href}"),
        ));
    }
    output.result(
        &WebOpenRecord {
            record_type: "web_open",
            url: &href,
        },
        &href,
    );
    Ok(())
}

// ---- Interactive TTY fuzzy picker (with RAII termios restore) ----

#[derive(Debug, Clone)]
pub struct PickerOption {
    pub value: String,
    pub label: String,
    pub hint: Option<String>,
}

pub fn can_choose_reference(is_json: bool) -> bool {
    !is_json && std::io::stdin().is_terminal() && std::io::stderr().is_terminal()
}

fn fuzzy_match(query: &str, text: &str) -> bool {
    let mut chars = text.chars();
    for q in query.chars() {
        let mut matched = false;
        for c in chars.by_ref() {
            if c == q {
                matched = true;
                break;
            }
        }
        if !matched {
            return false;
        }
    }
    true
}

fn filter_options<'a>(options: &'a [PickerOption], query: &str) -> Vec<&'a PickerOption> {
    let q = query.to_lowercase();
    if q.is_empty() {
        return options.iter().collect();
    }
    options
        .iter()
        .filter(|opt| {
            fuzzy_match(&q, &opt.label.to_lowercase())
                || fuzzy_match(&q, &opt.value.to_lowercase())
                || opt
                    .hint
                    .as_deref()
                    .is_some_and(|h| fuzzy_match(&q, &h.to_lowercase()))
        })
        .collect()
}

#[cfg(unix)]
pub(crate) struct RawModeGuard {
    fd: std::os::fd::RawFd,
    original: libc::termios,
}

#[cfg(unix)]
impl RawModeGuard {
    pub(crate) fn enter(fd: std::os::fd::RawFd) -> std::io::Result<Self> {
        let mut original = std::mem::MaybeUninit::<libc::termios>::uninit();
        // SAFETY: `fd` is stdin's open file descriptor and `original` is valid writable storage.
        if unsafe { libc::tcgetattr(fd, original.as_mut_ptr()) } != 0 {
            return Err(std::io::Error::last_os_error());
        }
        // SAFETY: `tcgetattr` succeeded, so `original` is initialized.
        let original = unsafe { original.assume_init() };
        let mut raw = original;
        raw.c_lflag &= !(libc::ICANON | libc::ECHO);
        raw.c_cc[libc::VMIN] = 1;
        raw.c_cc[libc::VTIME] = 0;
        // SAFETY: `raw` is a valid modified copy of `original`.
        if unsafe { libc::tcsetattr(fd, libc::TCSANOW, &raw) } != 0 {
            return Err(std::io::Error::last_os_error());
        }
        Ok(Self { fd, original })
    }
}

#[cfg(unix)]
impl Drop for RawModeGuard {
    fn drop(&mut self) {
        // SAFETY: Restores the exact `termios` captured on `enter()`. Using `TCSAFLUSH` (rather
        // than `TCSANOW`) clears macOS `PENDIN` so `termios.tcgetattr` matches bit-for-bit.
        unsafe {
            let _ = libc::tcsetattr(self.fd, libc::TCSAFLUSH, &self.original);
        }
    }
}

pub fn choose_reference(
    subject: &str,
    options: &[PickerOption],
    next: &str,
) -> Result<String, CliError> {
    if options.is_empty() {
        return Err(CliError::new(
            ErrorCode::Usage,
            format!("No {subject} references are available."),
            next,
        ));
    }

    #[cfg(unix)]
    let _raw_guard = {
        use std::os::fd::AsRawFd;
        RawModeGuard::enter(std::io::stdin().as_raw_fd()).map_err(|_| {
            CliError::new(
                ErrorCode::Failed,
                "Could not open interactive selector.",
                next,
            )
        })?
    };

    let mut stderr = std::io::stderr();
    let mut stdin = std::io::stdin();
    let mut query = String::new();
    let mut selected_idx: usize = 0;

    let render = |stderr: &mut std::io::Stderr, query: &str, selected_idx: usize| {
        let matches = filter_options(options, query);
        let _ = write!(stderr, "\r\nSelect a {subject}: {query}\r\n");
        for (idx, opt) in matches.iter().take(10).enumerate() {
            let marker = if idx == selected_idx { ">" } else { " " };
            if let Some(ref hint) = opt.hint {
                let _ = write!(stderr, "{marker} {} ({hint})\r\n", opt.label);
            } else {
                let _ = write!(stderr, "{marker} {}\r\n", opt.label);
            }
        }
        let _ = stderr.flush();
    };

    render(&mut stderr, &query, selected_idx);

    let mut buf = [0u8; 1];
    loop {
        match stdin.read(&mut buf) {
            Ok(0) => {
                return Err(CliError::new(
                    ErrorCode::Failed,
                    "Selection canceled.",
                    next,
                ));
            }
            Ok(_) => match buf[0] {
                b'\r' | b'\n' => {
                    let matches = filter_options(options, &query);
                    if let Some(chosen) = matches.get(selected_idx).or_else(|| matches.first()) {
                        let _ = write!(stderr, "\r\n");
                        let _ = stderr.flush();
                        return Ok(chosen.value.clone());
                    }
                }
                0x03 => {
                    return Err(CliError::new(
                        ErrorCode::Failed,
                        "Selection canceled.",
                        next,
                    ));
                }
                0x7f | 0x08 => {
                    query.pop();
                    selected_idx = 0;
                    render(&mut stderr, &query, selected_idx);
                }
                0x1b => {
                    let mut seq = [0u8; 2];
                    if stdin.read(&mut seq[0..1]).ok() == Some(1) && seq[0] == b'[' {
                        if stdin.read(&mut seq[1..2]).ok() == Some(1) {
                            let count = filter_options(options, &query).len();
                            if count > 0 {
                                if seq[1] == b'A' {
                                    selected_idx = selected_idx.saturating_sub(1);
                                } else if seq[1] == b'B' {
                                    selected_idx = (selected_idx + 1).min(count - 1);
                                }
                            }
                            render(&mut stderr, &query, selected_idx);
                        }
                    } else {
                        return Err(CliError::new(
                            ErrorCode::Failed,
                            "Selection canceled.",
                            next,
                        ));
                    }
                }
                byte if byte >= 0x20 => {
                    // Decode UTF-8 byte sequence if non-ASCII.
                    if byte < 0x80 {
                        query.push(byte as char);
                    } else {
                        let mut utf8 = vec![byte];
                        let needed = if byte & 0xE0 == 0xC0 {
                            1
                        } else if byte & 0xF0 == 0xE0 {
                            2
                        } else if byte & 0xF8 == 0xF0 {
                            3
                        } else {
                            0
                        };
                        for _ in 0..needed {
                            let mut next_b = [0u8; 1];
                            if stdin.read(&mut next_b).ok() == Some(1) {
                                utf8.push(next_b[0]);
                            }
                        }
                        if let Ok(s) = std::str::from_utf8(&utf8) {
                            query.push_str(s);
                        }
                    }
                    selected_idx = 0;
                    render(&mut stderr, &query, selected_idx);
                }
                _ => {}
            },
            Err(_) => {
                return Err(CliError::new(
                    ErrorCode::Failed,
                    "Selection canceled.",
                    next,
                ));
            }
        }
    }
}

// ---- `sigo workspace list|use|view` entrypoints ----

pub fn run_list(output: &mut OutputWriter<'_>) -> ExitCode {
    let rt = match build_runtime() {
        Ok(rt) => rt,
        Err(err) => return output.failure(&err),
    };
    match rt.block_on(list_async(output)) {
        Ok(()) => ExitCode::Success,
        Err(err) => output.failure(&err),
    }
}

async fn list_async(output: &mut OutputWriter<'_>) -> Result<(), CliError> {
    let state_dir = cli_state_dir();
    let catalog = read_catalog(&state_dir).await?;
    let mut sorted = catalog.workspaces;
    sorted.sort_by(|a, b| {
        a.name
            .to_lowercase()
            .cmp(&b.name.to_lowercase())
            .then_with(|| a.name.cmp(&b.name))
            .then_with(|| a.id.cmp(&b.id))
    });

    let key_width = sorted
        .iter()
        .map(|w| UnicodeWidthStr::width(w.key.as_str()))
        .max()
        .unwrap_or(0)
        .max(3);
    let name_width = sorted
        .iter()
        .map(|w| UnicodeWidthStr::width(sanitize_display(&w.name).as_str()))
        .max()
        .unwrap_or(0)
        .max(4);

    let mut lines = Vec::new();
    if sorted.is_empty() {
        lines.push("No Workspaces.".to_owned());
    } else {
        lines.push(format!(
            "{}  {}  Role",
            pad_width("Key", key_width),
            pad_width("Name", name_width)
        ));
        for entry in &sorted {
            let suffix = if catalog.default_id.as_deref() == Some(entry.id.as_str()) {
                " (default)"
            } else {
                ""
            };
            lines.push(format!(
                "{}  {}  {}{suffix}",
                pad_width(&entry.key, key_width),
                pad_width(&sanitize_display(&entry.name), name_width),
                workspace_role_text(entry),
            ));
        }
    }
    lines.push(String::new());
    lines.push(cache_text(catalog.cache));
    lines.push("sigo workspace use <key>".to_owned());

    output.result(
        &WorkspaceListRecord {
            record_type: "workspace_list",
            workspaces: &sorted,
            default_id: &catalog.default_id,
            cache: &catalog.cache,
        },
        &lines.join("\n"),
    );
    Ok(())
}

pub fn run_use(
    workspace_arg: Option<String>,
    workspace_flag: Option<String>,
    output: &mut OutputWriter<'_>,
) -> ExitCode {
    let rt = match build_runtime() {
        Ok(rt) => rt,
        Err(err) => return output.failure(&err),
    };
    match rt.block_on(use_async(
        workspace_arg.as_deref(),
        workspace_flag.as_deref(),
        output,
    )) {
        Ok(()) => ExitCode::Success,
        Err(err) => output.failure(&err),
    }
}

async fn use_async(
    workspace_arg: Option<&str>,
    workspace_flag: Option<&str>,
    output: &mut OutputWriter<'_>,
) -> Result<(), CliError> {
    let state_dir = cli_state_dir();
    let catalog = read_catalog(&state_dir).await?;
    let env_ws = std::env::var("SIGO_WORKSPACE").ok();
    let selector = workspace_arg
        .or_else(|| preferred_workspace_selector(&catalog, workspace_flag, env_ws.as_deref()));
    let workspace = select_workspace(&catalog.workspaces, selector, output.is_json())?;
    workspace_request(
        &state_dir,
        WorkspaceOperation::Select {
            workspace_id: workspace.id.clone(),
        },
    )
    .await?;

    let text = format!(
        "Default Workspace is {} ({}).\n{}\n\nsigo workspace view",
        sanitize_display(&workspace.name),
        workspace.key,
        workspace_role_text(&workspace),
    );
    output.result(
        &WorkspaceViewRecord {
            record_type: "workspace_use",
            workspace: &workspace,
            cache: &catalog.cache,
        },
        &text,
    );
    Ok(())
}

pub fn run_view(
    workspace_arg: Option<String>,
    workspace_flag: Option<String>,
    web: bool,
    output: &mut OutputWriter<'_>,
) -> ExitCode {
    let rt = match build_runtime() {
        Ok(rt) => rt,
        Err(err) => return output.failure(&err),
    };
    match rt.block_on(view_async(
        workspace_arg.as_deref(),
        workspace_flag.as_deref(),
        web,
        output,
    )) {
        Ok(()) => ExitCode::Success,
        Err(err) => output.failure(&err),
    }
}

async fn view_async(
    workspace_arg: Option<&str>,
    workspace_flag: Option<&str>,
    web: bool,
    output: &mut OutputWriter<'_>,
) -> Result<(), CliError> {
    let state_dir = cli_state_dir();
    let catalog = read_catalog(&state_dir).await?;
    let env_ws = std::env::var("SIGO_WORKSPACE").ok();
    let selector = workspace_arg
        .or_else(|| preferred_workspace_selector(&catalog, workspace_flag, env_ws.as_deref()));
    let workspace = select_workspace(&catalog.workspaces, selector, output.is_json())?;
    if web {
        return open_workspace_web(&state_dir, &workspace.id, None, output).await;
    }

    let text = format!(
        "{} ({})\n{}\n{}\n\nsigo workspace list",
        sanitize_display(&workspace.name),
        workspace.key,
        workspace_role_text(&workspace),
        cache_text(catalog.cache),
    );
    output.result(
        &WorkspaceViewRecord {
            record_type: "workspace_view",
            workspace: &workspace,
            cache: &catalog.cache,
        },
        &text,
    );
    Ok(())
}
