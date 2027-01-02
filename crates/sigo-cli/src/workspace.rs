//! CLI Workspace commands (`sigo workspace list|use|view`), local replica RPC transport with
//! daemonless HTTP fallback, `--web` browser linking, and interactive TTY fuzzy selection.

use sigo_types::id::{AccountId, DocumentId, TaskId, WorkspaceId, WorkspaceMutationId};
use sigo_types::page_address::Page;
use sigo_types::secret::SecretString;
use std::fs::{self, OpenOptions};
use std::io::{IsTerminal, Read, Write};
use std::path::{Path, PathBuf};
use std::time::Duration;

#[cfg(unix)]
use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt, PermissionsExt};

use crate::daemon_rpc::CliDaemonClient;
use serde::Serialize;
use serde_json::{Value, json};
use sigo_daemon_client::LocalClientError;
use sigo_host_state::SocketPermissionError;
#[cfg(unix)]
use sigo_platform::tty::{RawMode, RawTerminalGuard};
use sigo_protocol::workspaces::v1::ReplicaScopeCredential;
use sigo_service_client::{
    GUEST_REFUSAL_MESSAGE, WorkspaceMember, WorkspaceMutateInput, WorkspacePullOutput,
    WorkspaceQueryInput, WorkspaceRole,
};
use sigo_service_client::{ServiceClient, ServiceError, ServiceOrigin};
use sigo_store::read_instance_holder_async;
use sigo_workspace_replica::{
    CacheInfo, PROJECT_DECISIONS_COLLECTION, PROJECT_OUTCOMES_COLLECTION, PROJECTS_COLLECTION,
    ProjectDecision, ProjectOutcome, ProjectProgress, ReplicaMutation, TASK_DELIVERIES_COLLECTION,
    TASK_LABELS_COLLECTION, TASK_RELATIONS_COLLECTION, TASK_STATUSES_COLLECTION, TASKS_COLLECTION,
    TaskCommentThreadView, TaskDelivery, TaskFilters, TaskGraph, TaskLabel, TaskListRow,
    TaskProjectContext, TaskRelationEntry, TaskRelations, TaskRow, TaskStatusRow, TaskTable,
    WorkspaceDocument, WorkspaceDocumentListItem, WorkspaceProject, calculate_project_progress,
    matching_workspace_projects, project_decisions, project_outcomes, resolve_task_status,
    sort_workspace_projects,
};
use unicode_width::UnicodeWidthStr;
use uuid::Uuid;

mod defaults;
mod http;
mod picker;
mod selection;
mod unsent;
mod web;
pub use defaults::{forget_workspace_default, read_workspace_default, save_workspace_default};
use http::read_workspace_http;
pub(crate) use http::read_workspace_members;
pub use http::resolve_live_task;
pub use picker::{PickerOption, can_choose_reference, choose_reference, choose_reference_by};
pub(crate) use selection::paused_access;
pub use selection::{preferred_workspace_selector, select_workspace};
pub(crate) use unsent::{announce_unsent, run_unsent};
pub(crate) use web::{open_workspace_web, resolve_service_web_origin, web_page_url};
mod identity;
mod replica;
use crate::account::{ResolvedAccount, read_service_origin, resolve_account};
use crate::child_env::launch_browser;
use crate::codes::ErrorCode;
use crate::failure::{
    FailureContext, local_client_failure, sandbox_blocked, service_failure,
    unconfirmed_service_write,
};
use crate::local_state::{cli_state_dir, format_iso_utc_ms};
use crate::output::{CliError, OutputWriter, RequestId};
pub(crate) use identity::new_id;
pub use identity::{ResolvedTask, Workspace};
use replica::call_daemon_replica;

const REPLICA_CONNECT_TIMEOUT: Duration = Duration::from_millis(1_500);

const LIVE_HTTP_TIMEOUT: Duration = Duration::from_secs(5);
const GET_TASK_CONTEXT_QUERY: &str = "tasks.getContext";
const LIST_DOCUMENTS_QUERY: &str = "documents.list";
const GET_DOCUMENT_QUERY: &str = "documents.get";

#[derive(Debug, Clone)]
pub struct CatalogData {
    pub workspaces: Vec<Workspace>,
    pub default_id: Option<WorkspaceId>,
    pub cache: Option<CacheInfo>,
}

#[derive(Debug, Clone)]
pub struct TaskListData {
    pub workspace: Workspace,
    pub tasks: Vec<TaskListRow>,
    pub statuses: Vec<TaskStatusRow>,
    pub labels: Vec<TaskLabel>,
    pub relations: TaskRelations,
    /// How many Tasks are found only in their description, listed or not. `None` without a search,
    /// and from a Host daemon that is too old to count them.
    pub description_count: Option<u32>,
    pub cache: Option<CacheInfo>,
}

#[derive(Debug, Clone)]
pub struct TaskViewData {
    pub workspace: Workspace,
    pub task: TaskRow,
    pub status: Option<TaskStatusRow>,
    pub comment_threads: Vec<TaskCommentThreadView>,
    pub project: Option<TaskProjectContext>,
    pub relations: Vec<TaskRelationEntry>,
    /// The Delivery revisions, the newest first.
    pub deliveries: Vec<TaskDelivery>,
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
    pub outcomes: Vec<ProjectOutcome>,
    pub evidence: Vec<Value>,
    pub decisions: Vec<ProjectDecision>,
    pub progress: Option<ProjectProgress>,
    pub cache: Option<CacheInfo>,
}

#[derive(Debug, Clone)]
pub enum MutationData {
    Queued {
        mutation_id: WorkspaceMutationId,
    },
    Confirmed {
        mutation_id: WorkspaceMutationId,
        result: Value,
    },
}

#[derive(Debug, Clone)]
pub enum WorkspaceOperation {
    Catalog,
    Select {
        workspace_id: WorkspaceId,
    },
    TaskList {
        workspace_id: WorkspaceId,
        filters: TaskFilters,
        /// Fail when the Service does not answer, because the caller decides from the rows.
        confirm: bool,
    },
    TaskView {
        workspace_id: WorkspaceId,
        number: Option<i64>,
        task_id: Option<TaskId>,
    },
    DocumentList {
        workspace_id: WorkspaceId,
    },
    DocumentView {
        workspace_id: WorkspaceId,
        document_id: DocumentId,
    },
    ProjectList {
        workspace_id: WorkspaceId,
    },
    ProjectView {
        workspace_id: WorkspaceId,
        reference: String,
    },
    Mutate {
        workspace_id: WorkspaceId,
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
    default_id: &'a Option<WorkspaceId>,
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
        WorkspaceRole::Guest => "Guest (can view and comment)",
        WorkspaceRole::Owner => "Owner",
        WorkspaceRole::Member => "Member",
    }
}

/// Where the rows of a Workspace come from, and whether they may be old.
pub fn cache_text(cache: Option<CacheInfo>) -> String {
    let mut text = catalog_cache_text(cache);
    if cache.is_some_and(|info| !info.current) {
        text.push_str(" The Service did not answer, so it may be out of date.");
    }
    text
}

/// The list of Workspaces is read once for a session, so its age is all there is to say.
fn catalog_cache_text(cache: Option<CacheInfo>) -> String {
    match cache {
        None => "Live data from the Service.".to_owned(),
        Some(info) => {
            let iso = format_iso_utc_ms(info.synced_at.0);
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

fn is_replica_offline(err: &LocalClientError) -> bool {
    matches!(
        err,
        LocalClientError::Permissions(SocketPermissionError::Missing)
            | LocalClientError::Connect(_)
    )
}

pub(crate) fn replica_credential() -> Result<ReplicaScopeCredential, CliError> {
    let service = read_service_origin()?;
    let token = std::env::var("SIGO_TOKEN").ok().map(SecretString::new);
    Ok(ReplicaScopeCredential {
        service: service.as_str().to_owned(),
        token: token
            .as_ref()
            .map(|token| token.expose_secret().to_owned())
            .unwrap_or_default(),
    })
}

pub async fn workspace_request(
    state_dir: &Path,
    action: WorkspaceOperation,
) -> Result<WorkspaceReply, CliError> {
    let credential = replica_credential()?;
    match CliDaemonClient::connect(state_dir, REPLICA_CONNECT_TIMEOUT).await {
        Ok(client) => {
            let result = call_daemon_replica(&client, credential, &action).await;
            client.close();
            match result {
                Ok(reply) => Ok(reply),
                // A lost daemon response can follow a committed enqueue. Never send it again over HTTP.
                Err(err)
                    if is_replica_offline(&err)
                        && matches!(&action, WorkspaceOperation::Mutate { .. }) =>
                {
                    Err(CliError::new(
                        ErrorCode::Failed,
                        "The write outcome is unknown. Check the Workspace before retrying.",
                        "sigo workspace unsent",
                    ))
                }
                Err(err) if is_replica_offline(&err) => {
                    handle_offline_fallback(state_dir, action).await
                }
                Err(err) => {
                    let (project_write, mutation_id) = match &action {
                        WorkspaceOperation::Mutate { mutation, .. } => (
                            mutation.mutation_type.starts_with("projects."),
                            Some(&mutation.mutation_id),
                        ),
                        _ => (false, None),
                    };
                    Err(CliError::from_domain(
                        local_client_failure(err),
                        FailureContext::WorkspaceReplica {
                            project_write,
                            mutation_id,
                        },
                    ))
                }
            }
        }
        Err(err) => {
            if let Some(blocked) = sandbox_blocked(&err, "") {
                return Err(blocked);
            }
            if is_replica_offline(&err) {
                return handle_offline_fallback(state_dir, action).await;
            }
            Err(CliError::new(
                ErrorCode::Failed,
                "Could not read the local Workspace replica.",
                "sigo status",
            ))
        }
    }
}

async fn handle_offline_fallback(
    state_dir: &Path,
    action: WorkspaceOperation,
) -> Result<WorkspaceReply, CliError> {
    if let Ok(Some(_)) = read_instance_holder_async(state_dir).await {
        return Err(CliError::new(
            ErrorCode::ComputerOffline,
            "The Workspace replica is unavailable. Wait for the Computer service and retry.",
            "sigo daemon status",
        ));
    }
    read_workspace_http(state_dir, action).await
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

pub(crate) async fn current_workspace(
    state_dir: &Path,
    flag: Option<&str>,
    is_json: bool,
) -> Result<Workspace, CliError> {
    let catalog = read_catalog(state_dir).await?;
    let env_ws = std::env::var("SIGO_WORKSPACE").ok();
    let selector = preferred_workspace_selector(&catalog, flag, env_ws.as_deref());
    select_workspace(state_dir, &catalog.workspaces, selector, is_json).await
}

/// A write accepted for the local queue or confirmed by the Service.
pub(crate) struct Written {
    pub(crate) mutation_id: WorkspaceMutationId,
    pub(crate) result: Option<Value>,
}

pub(crate) fn unconfirmed_write(mutation_id: &WorkspaceMutationId, next: &'static str) -> CliError {
    CliError {
        request_id: Some(RequestId::Mutation(mutation_id.clone())),
        ..CliError::new(
            ErrorCode::Failed,
            "Could not confirm the Workspace write.",
            next,
        )
    }
}

pub(crate) async fn submit_mutation(
    state_dir: &Path,
    workspace_id: WorkspaceId,
    mutation: ReplicaMutation,
    wait: bool,
    unconfirmed: fn(&WorkspaceMutationId) -> CliError,
) -> Result<Written, CliError> {
    let expected = mutation.mutation_id.clone();
    let reply = workspace_request(
        state_dir,
        WorkspaceOperation::Mutate {
            workspace_id,
            mutation,
            wait,
        },
    )
    .await?;
    let (mutation_id, result) = match reply {
        WorkspaceReply::Mutation(MutationData::Queued { mutation_id }) => (mutation_id, None),
        WorkspaceReply::Mutation(MutationData::Confirmed {
            mutation_id,
            result,
        }) => (mutation_id, Some(result)),
        _ => return Err(unconfirmed(&expected)),
    };
    if mutation_id != expected {
        return Err(unconfirmed(&expected));
    }
    Ok(Written {
        mutation_id,
        result,
    })
}

// ---- `sigo workspace list|use|view` entrypoints ----

pub async fn run_list(output: &mut OutputWriter<'_>) -> Result<(), CliError> {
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
            let suffix = if catalog.default_id.as_ref().map(WorkspaceId::as_str)
                == Some(entry.id.as_str())
            {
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
    lines.push(catalog_cache_text(catalog.cache));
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

pub async fn run_use(
    workspace_arg: Option<&str>,
    workspace_flag: Option<&str>,
    output: &mut OutputWriter<'_>,
) -> Result<(), CliError> {
    let state_dir = cli_state_dir();
    let catalog = read_catalog(&state_dir).await?;
    let env_ws = std::env::var("SIGO_WORKSPACE").ok();
    let selector = workspace_arg
        .or_else(|| preferred_workspace_selector(&catalog, workspace_flag, env_ws.as_deref()));
    let workspace =
        select_workspace(&state_dir, &catalog.workspaces, selector, output.is_json()).await?;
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

pub async fn run_view(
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
    let workspace =
        select_workspace(&state_dir, &catalog.workspaces, selector, output.is_json()).await?;
    if web {
        return open_workspace_web(
            &workspace,
            |address| {
                Ok(Page::Tasks {
                    address,
                    view: None,
                    label: None,
                    status: None,
                    find: None,
                })
            },
            output,
        )
        .await;
    }

    let text = format!(
        "{} ({})\n{}\n{}\n\nsigo workspace list",
        sanitize_display(&workspace.name),
        workspace.key,
        workspace_role_text(&workspace),
        catalog_cache_text(catalog.cache),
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

fn recovery_time(ms: i64) -> String {
    #[cfg(unix)]
    if let Some(time) = sigo_platform::local_time::local_timestamp(sigo_types::time::UnixMs(ms)) {
        return time;
    }
    format_iso_utc_ms(ms)
}

pub(crate) async fn run_recovery(
    selector: Option<&str>,
    output: &mut OutputWriter<'_>,
) -> Result<(), CliError> {
    let state_dir = cli_state_dir();
    let catalog = read_catalog(&state_dir).await?;
    let env_ws = std::env::var("SIGO_WORKSPACE").ok();
    let workspace = select_workspace(
        &state_dir,
        &catalog.workspaces,
        preferred_workspace_selector(&catalog, selector, env_ws.as_deref()),
        output.is_json(),
    )
    .await?;
    let account = resolve_account(&state_dir, true).await?;
    let client =
        ServiceClient::with_timeout(account.service.clone(), LIVE_HTTP_TIMEOUT).map_err(|_| {
            CliError::new(
                ErrorCode::Failed,
                "Could not connect. Check your Service and retry.",
                "sigo workspace recovery",
            )
        })?;
    let status = client
        .workspace_recovery(account.credential.bearer.expose_secret(), &workspace.id)
        .await
        .map_err(|err| {
            CliError::from_domain(service_failure(err), FailureContext::WorkspaceRead)
        })?;
    let progress = match status.phase.as_str() {
        "open" if status.recovery_generation == 1 => "Open",
        "open" => "Restored",
        "freezing" => "Pausing changes",
        "frozen" => "Frozen",
        _ => "Checking restored content",
    };
    let mut lines = vec![format!(
        "{} - {progress}",
        sanitize_display(&workspace.name)
    )];
    if let Some(t) = &status.timeline {
        lines.push(format!("Changes may be missing throughout this period.\nRecovery point: {}\nFreeze: {}\nLast update: {}",recovery_time(t.point_at),recovery_time(t.frozen_at),recovery_time(t.updated_at)));
    } else if status.recovery_generation > 1 || status.phase != "open" {
        lines.push("Affected time range unknown.".to_owned());
    }
    if status.phase != "open" {
        lines.push(
            "Changes are paused. Retry sigo workspace recovery before continuing.".to_owned(),
        );
    }
    lines.push(
        "Review paused changes with sigo workspace unsent. Check unknown outcomes before retrying."
            .to_owned(),
    );
    output.result(
        &json!({"type":"workspace_recovery","workspaceId":workspace.id,"status":status}),
        &lines.join("\n"),
    );
    Ok(())
}
