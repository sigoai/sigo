//! CLI Task commands: `sigo task list|view|start|create|edit|close|comment` (ADR-0063, SIGO-837).

use sigo_types::id::WorkspaceMutationId;
use sigo_types::id::{AccountId, TaskCommentId, TaskId};
use std::collections::HashMap;
use std::path::Path;

use serde::Serialize;
use serde_json::{Value, json};
use sigo_service_client::GUEST_REFUSAL_MESSAGE;
use sigo_workspace_replica::{
    CREATE_TASK_MUTATION, CacheInfo, POST_COMMENT_MUTATION, ReplicaMutation,
    TASK_COMMENT_LENGTH_RULE, TaskAssignee, TaskComment, TaskCommentThreadView, TaskFilters,
    TaskListRow, TaskPriority, TaskProjectContext, TaskRow, TaskStatusRow, UPDATE_TASK_MUTATION,
    parse_task_identifier, resolve_task_status, validate_replica_mutation,
};
use uuid::Uuid;

mod attachments;
mod comments;
mod fields;
mod labels;

use attachments::{read_comment_files, upload_comment_files};
use comments::{comment_thread_text, find_comment_thread};
use fields::{
    assignee_argument, completed_status, normalized_filter, read_comment_body, read_task_list,
    resolve_assignee, resolve_task_fields,
};

use labels::LabeledTask;

use crate::codes::ErrorCode;
use crate::comment_mentions::link_mentions;
use crate::local_state::cli_state_dir;
use crate::output::{CliError, OutputWriter, RequestId};
use crate::workspace::{
    MutationData, PickerOption, TaskViewData, Workspace, WorkspaceOperation, WorkspaceReply,
    cache_text, can_choose_reference, choose_reference, new_id, open_workspace_web,
    preferred_workspace_selector, read_catalog, resolve_live_task, sanitize_display,
    select_workspace, workspace_request, workspace_role_text,
};

#[derive(Debug, Default)]
pub struct TaskListOptions {
    pub workspace: Option<String>,
    pub status: Option<String>,
    pub priority: Option<String>,
    pub assignee: Option<String>,
    pub search: Option<String>,
}

#[derive(Debug, Default, clap::Args)]
pub struct TaskWriteOptions {
    #[arg(long)]
    pub workspace: Option<String>,
    #[arg(long)]
    pub no_wait: bool,
    #[arg(long)]
    pub status: Option<String>,
    #[arg(long)]
    pub priority: Option<String>,
    /// Use me, none, a member's Account ID, or an email visible to the Workspace Owner.
    #[arg(long)]
    pub assignee: Option<String>,
    #[arg(long)]
    pub due_date: Option<String>,
    /// Markdown description. Pass an empty string to clear it.
    #[arg(long, conflicts_with = "description_file")]
    pub description: Option<String>,
    /// Read the Markdown description from a UTF-8 file, or use - for stdin.
    #[arg(long)]
    pub description_file: Option<std::path::PathBuf>,
    /// Add a label by name or ID. Repeat to add more labels.
    #[arg(long)]
    pub add_label: Vec<String>,
    /// Project name, ID, short reference, or none to clear.
    #[arg(long)]
    pub project: Option<String>,
    /// Parent Task number or ID, or none to make this a top-level Task.
    #[arg(long)]
    pub parent: Option<String>,
}

#[derive(Debug, Default, clap::Args)]
pub struct TaskCommentOptions {
    /// Markdown, up to 65,536 characters.
    pub text: Option<String>,
    /// Read the text from a UTF-8 file, or use - for stdin.
    #[arg(long, value_name = "FILE", conflicts_with = "text")]
    pub body_file: Option<std::path::PathBuf>,
    /// Attach a file of up to 25 MB. Repeat to attach more. This needs a connection to the Service.
    #[arg(long, value_name = "FILE")]
    pub attach: Vec<std::path::PathBuf>,
    /// Reply to this thread. `sigo task view` shows the ID.
    #[arg(long, value_name = "THREAD")]
    pub thread: Option<String>,
    #[arg(long)]
    pub workspace: Option<String>,
    #[arg(long)]
    pub no_wait: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TaskListRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    workspace: &'a Workspace,
    tasks: Vec<LabeledTask<'a, TaskListRow>>,
    statuses: &'a [TaskStatusRow],
    cache: &'a Option<CacheInfo>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TaskViewRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    workspace: &'a Workspace,
    task: LabeledTask<'a, TaskRow>,
    status: &'a Option<TaskStatusRow>,
    comment_threads: &'a [TaskCommentThreadView],
    project: &'a Option<TaskProjectContext>,
    content_trust: &'a str,
    cache: &'a Option<CacheInfo>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TaskWriteQueuedRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    operation: &'a str,
    id: &'a WrittenId,
    mutation_id: &'a WorkspaceMutationId,
    queued: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TaskWriteConfirmedTaskRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    operation: &'a str,
    id: &'a WrittenId,
    mutation_id: &'a WorkspaceMutationId,
    queued: bool,
    task: &'a TaskRow,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TaskWriteConfirmedCommentRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    operation: &'a str,
    id: &'a WrittenId,
    mutation_id: &'a WorkspaceMutationId,
    queued: bool,
    comment: &'a TaskComment,
}

fn assert_can_send(workspace: &Workspace, mutation_type: &str) -> Result<(), CliError> {
    if !workspace.role.may_send(mutation_type) {
        return Err(CliError::new(
            ErrorCode::Usage,
            GUEST_REFUSAL_MESSAGE,
            "sigo task list",
        ));
    }
    Ok(())
}

async fn read_task_reference(
    state_dir: &Path,
    workspace_flag: Option<&str>,
    selector: &str,
    is_json: bool,
) -> Result<TaskViewData, CliError> {
    enum ParsedRef {
        Number { key: String, number: i64 },
        Id(TaskId),
    }

    let parsed = if let Some((key, number)) = parse_task_identifier(selector) {
        ParsedRef::Number { key, number }
    } else if Uuid::parse_str(selector).is_ok() {
        ParsedRef::Id(selector.parse().map_err(|_| {
            CliError::new(
                ErrorCode::Usage,
                "Use a Task number such as PAY-41 or its ID.",
                "sigo task list",
            )
        })?)
    } else {
        return Err(CliError::new(
            ErrorCode::Usage,
            "Use a Task number such as PAY-41 or its ID.",
            "sigo task list",
        ));
    };

    let catalog = read_catalog(state_dir).await?;
    let env_ws = std::env::var("SIGO_WORKSPACE").ok();
    let selection = preferred_workspace_selector(&catalog, workspace_flag, env_ws.as_deref());

    let (workspace_id, number, task_id) = match parsed {
        ParsedRef::Id(id) => {
            let ws = select_workspace(state_dir, &catalog.workspaces, selection, is_json).await?;
            (ws.id, None, Some(id))
        }
        ParsedRef::Number { key, number } => {
            let matches: Vec<Workspace> = catalog
                .workspaces
                .iter()
                .filter(|w| w.key == key)
                .cloned()
                .collect();
            if !matches.is_empty() {
                let requested = workspace_flag.or(if matches.len() > 1 { selection } else { None });
                let ws = match (matches.as_slice(), requested) {
                    ([only], None) => only.clone(),
                    _ => select_workspace(state_dir, &matches, requested, is_json).await?,
                };
                (ws.id, Some(number), None)
            } else if let Some(error) = crate::workspace::paused_access(state_dir, &key).await {
                return Err(error);
            } else if catalog.cache.is_none() {
                let selected_id = match selection {
                    Some(sel) => Some(
                        select_workspace(state_dir, &catalog.workspaces, Some(sel), is_json)
                            .await?
                            .id,
                    ),
                    None => None,
                };
                let identifier = format!("{key}-{number}");
                let resolved =
                    resolve_live_task(state_dir, &identifier, selected_id.as_ref()).await?;
                match resolved {
                    Some(r) if r.status == "active" => (r.workspace_id, None, Some(r.task_id)),
                    _ => {
                        return Err(CliError::new(
                            ErrorCode::Usage,
                            "No Task matches that reference.",
                            "sigo task list",
                        ));
                    }
                }
            } else {
                return Err(CliError::new(
                    ErrorCode::Usage,
                    "No Workspace matches that Task number.",
                    "sigo workspace list",
                ));
            }
        }
    };

    match workspace_request(
        state_dir,
        WorkspaceOperation::TaskView {
            workspace_id,
            number,
            task_id,
        },
    )
    .await?
    {
        WorkspaceReply::TaskView(data) => Ok(*data),
        _ => Err(CliError::new(
            ErrorCode::Failed,
            "Could not read the Task.",
            "sigo task list",
        )),
    }
}

async fn choose_task(
    state_dir: &Path,
    workspace_flag: Option<&str>,
    is_json: bool,
) -> Result<TaskViewData, CliError> {
    let next = "sigo task list";
    if !can_choose_reference(is_json) {
        return Err(CliError::new(
            ErrorCode::Usage,
            "Use a Task number such as PAY-41 or its ID.",
            next,
        ));
    }
    let catalog = read_catalog(state_dir).await?;
    let env_ws = std::env::var("SIGO_WORKSPACE").ok();
    let selection = preferred_workspace_selector(&catalog, workspace_flag, env_ws.as_deref());
    let workspace = select_workspace(state_dir, &catalog.workspaces, selection, is_json).await?;
    let WorkspaceReply::TaskList(list) = workspace_request(
        state_dir,
        WorkspaceOperation::TaskList {
            workspace_id: workspace.id.clone(),
            filters: TaskFilters::default(),
        },
    )
    .await?
    else {
        return Err(CliError::new(
            ErrorCode::Failed,
            "Could not read Tasks.",
            next,
        ));
    };

    let options: Vec<_> = list
        .tasks
        .iter()
        .map(|row| PickerOption {
            value: row.id.clone(),
            label: sanitize_display(&row.title),
            hint: Some(row.identifier.clone().unwrap_or_else(|| row.id.to_string())),
        })
        .collect();
    let task_id = choose_reference("Task", &options, next)?;
    match workspace_request(
        state_dir,
        WorkspaceOperation::TaskView {
            workspace_id: workspace.id,
            number: None,
            task_id: Some(task_id),
        },
    )
    .await?
    {
        WorkspaceReply::TaskView(data) => Ok(*data),
        _ => Err(CliError::new(
            ErrorCode::Failed,
            "Could not read the Task.",
            next,
        )),
    }
}

#[derive(Serialize)]
#[serde(untagged)]
enum WrittenId {
    Task(TaskId),
    Comment(TaskCommentId),
}

impl std::fmt::Display for WrittenId {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Task(id) => id.fmt(f),
            Self::Comment(id) => id.fmt(f),
        }
    }
}

struct TaskWriteParams<'a> {
    state_dir: &'a Path,
    workspace: &'a Workspace,
    no_wait: bool,
    operation: &'static str,
    mutation_type: &'static str,
    id: WrittenId,
    payload: Value,
}

async fn write_task(
    params: TaskWriteParams<'_>,
    output: &mut OutputWriter<'_>,
) -> Result<(), CliError> {
    let TaskWriteParams {
        state_dir,
        workspace,
        no_wait,
        operation,
        mutation_type,
        id,
        payload,
    } = params;
    let mutation_id: WorkspaceMutationId = new_id()?;
    let mutation = ReplicaMutation {
        mutation_id: mutation_id.clone(),
        mutation_type: mutation_type.to_owned(),
        payload,
    };
    if let Err(error) = validate_replica_mutation(&mutation) {
        return Err(CliError::new(
            ErrorCode::Usage,
            if mutation_type == POST_COMMENT_MUTATION {
                TASK_COMMENT_LENGTH_RULE.to_owned()
            } else {
                format!("Invalid Task fields: {error}.")
            },
            format!("sigo task {operation} --help"),
        ));
    }

    let reply = workspace_request(
        state_dir,
        WorkspaceOperation::Mutate {
            workspace_id: workspace.id.clone(),
            mutation,
            wait: !no_wait,
        },
    )
    .await?;

    let WorkspaceReply::Mutation(outcome) = reply else {
        return Err(CliError {
            code: ErrorCode::Failed,
            message: "Could not confirm the Workspace write.".to_owned(),
            next: "sigo task list".to_owned(),
            request_id: Some(RequestId::Mutation(mutation_id.clone())),
            required_version: None,
        });
    };

    match outcome {
        MutationData::Queued {
            mutation_id: confirmed_id,
        } => {
            if confirmed_id != mutation_id {
                return Err(CliError {
                    code: ErrorCode::Failed,
                    message: "Could not confirm the Workspace write.".to_owned(),
                    next: "sigo task list".to_owned(),
                    request_id: Some(RequestId::Mutation(mutation_id.clone())),
                    required_version: None,
                });
            }
            let text = format!("Queued Task {operation} ({id}).");
            output.result(
                &TaskWriteQueuedRecord {
                    record_type: "task_write",
                    operation,
                    id: &id,
                    mutation_id: &confirmed_id,
                    queued: true,
                },
                &text,
            );
            Ok(())
        }
        MutationData::Confirmed {
            mutation_id: confirmed_id,
            result,
        } => {
            if confirmed_id != mutation_id {
                return Err(CliError {
                    code: ErrorCode::Failed,
                    message: "Could not confirm the Workspace write.".to_owned(),
                    next: "sigo task list".to_owned(),
                    request_id: Some(RequestId::Mutation(mutation_id.clone())),
                    required_version: None,
                });
            }
            if operation == "comment" {
                let comment: TaskComment = result
                    .get("comment")
                    .cloned()
                    .and_then(|v| serde_json::from_value(v).ok())
                    .ok_or_else(|| {
                        CliError::new(
                            ErrorCode::Failed,
                            "Could not confirm the Workspace write.",
                            "sigo task list",
                        )
                    })?;
                output.result(
                    &TaskWriteConfirmedCommentRecord {
                        record_type: "task_write",
                        operation,
                        id: &id,
                        mutation_id: &confirmed_id,
                        queued: false,
                        comment: &comment,
                    },
                    "Task comment posted.",
                );
            } else {
                let task: TaskRow = result
                    .get("task")
                    .cloned()
                    .and_then(|v| serde_json::from_value(v).ok())
                    .ok_or_else(|| {
                        CliError::new(
                            ErrorCode::Failed,
                            "Could not confirm the Workspace write.",
                            "sigo task list",
                        )
                    })?;
                let label = task.identifier.as_deref().unwrap_or(task.id.as_str());
                let text = format!("{label}  {}", sanitize_display(&task.title));
                output.result(
                    &TaskWriteConfirmedTaskRecord {
                        record_type: "task_write",
                        operation,
                        id: &id,
                        mutation_id: &confirmed_id,
                        queued: false,
                        task: &task,
                    },
                    &text,
                );
            }
            Ok(())
        }
    }
}

// ---- Public CLI command entrypoints ----

pub async fn run_list(
    opts: TaskListOptions,
    output: &mut OutputWriter<'_>,
) -> Result<(), CliError> {
    let priority_str = normalized_filter(opts.priority.as_deref(), 10)?;
    let priority = match priority_str {
        Some(raw) => Some(TaskPriority::parse(&raw).ok_or_else(|| {
            CliError::new(
                ErrorCode::Usage,
                "Priority must be one of urgent, high, medium, low, none.",
                "sigo task list --help",
            )
        })?),
        None => None,
    };
    let status = normalized_filter(opts.status.as_deref(), 128)?;
    let search = normalized_filter(opts.search.as_deref(), 500)?;

    let state_dir = cli_state_dir();
    let catalog = read_catalog(&state_dir).await?;
    let env_ws = std::env::var("SIGO_WORKSPACE").ok();
    let selector =
        preferred_workspace_selector(&catalog, opts.workspace.as_deref(), env_ws.as_deref());
    let workspace =
        select_workspace(&state_dir, &catalog.workspaces, selector, output.is_json()).await?;

    let assignee = assignee_argument(&state_dir, opts.assignee.as_deref()).await?;
    let assignee = match assignee.as_deref() {
        Some(raw) => Some(
            resolve_assignee(&state_dir, &workspace, raw)
                .await?
                .map_or_else(|| "none".to_owned(), AccountId::into_inner),
        ),
        None => None,
    };
    let WorkspaceReply::TaskList(result) = workspace_request(
        &state_dir,
        WorkspaceOperation::TaskList {
            workspace_id: workspace.id,
            filters: TaskFilters {
                status: status.clone(),
                priority,
                assignee,
                search,
            },
        },
    )
    .await?
    else {
        return Err(CliError::new(
            ErrorCode::Failed,
            "Could not read Tasks.",
            "sigo task list",
        ));
    };

    // Validate against the status catalog returned with these rows. The replica
    // returns no rows for both an unknown filter and a valid status with no Tasks.
    if let Some(raw) = status.as_deref() {
        let defaults;
        let statuses = if result.statuses.is_empty() {
            defaults = sigo_workspace_replica::default_task_statuses();
            &defaults
        } else {
            &result.statuses
        };
        fields::resolve_status_argument(statuses, raw)?;
    }

    let live_statuses: Vec<TaskStatusRow> = result
        .statuses
        .iter()
        .filter(|s| s.deleted_at.is_none() && s.merged_into_id.is_none())
        .cloned()
        .collect();
    let status_names: HashMap<&str, String> = live_statuses
        .iter()
        .map(|s| (s.id.as_str(), sanitize_display(&s.name)))
        .collect();
    let resolved_tasks: Vec<TaskListRow> = result
        .tasks
        .iter()
        .map(|row| {
            let mut display = row.clone();
            if let Some(status) = resolve_task_status(&row.status_id, &result.statuses) {
                display.status_id.clone_from(&status.id);
            }
            display
        })
        .collect();

    let mut lines = Vec::new();
    lines.push(format!(
        "{} ({})",
        sanitize_display(&result.workspace.name),
        result.workspace.key
    ));
    lines.push(workspace_role_text(&result.workspace).to_owned());
    lines.push(String::new());
    if resolved_tasks.is_empty() {
        lines.push("No Tasks.".to_owned());
    } else {
        for row in &resolved_tasks {
            let ident = row.identifier.as_deref().unwrap_or(row.id.as_str());
            let status_name = status_names
                .get(row.status_id.as_str())
                .map_or("", String::as_str);
            lines.push(format!(
                "{ident}  {}  {status_name}",
                sanitize_display(&row.title)
            ));
        }
    }
    lines.push(String::new());
    lines.push(cache_text(result.cache));

    output.result(
        &TaskListRecord {
            record_type: "task_list",
            workspace: &result.workspace,
            tasks: resolved_tasks
                .iter()
                .map(|task| LabeledTask::new(task, &task.label_ids, &result.labels))
                .collect(),
            statuses: &live_statuses,
            cache: &result.cache,
        },
        &lines.join("\n"),
    );
    Ok(())
}

pub async fn run_start(
    selector: &str,
    workspace: Option<&str>,
    output: &mut OutputWriter<'_>,
) -> Result<(), CliError> {
    use sigo_daemon_client::LocalDaemonClient;
    use sigo_protocol::workspaces::v1::{StartTaskRequest, WorkspaceTaskServiceClient};
    use sigo_rpc::RpcCallOptions;
    use sigo_types::report_command::{ReportCommand, ReportOutcome};

    let state_dir = cli_state_dir();
    // A routed address can only rule out a caller. The daemon still identifies
    // the local agent from kernel credentials and never trusts a supplied ID.
    if std::env::var("HC_TERMINAL_ID").is_ok_and(|id| id.contains('/')) {
        return Err(CliError::new(
            ErrorCode::Failed,
            "This terminal is on a Remote machine.",
            "Run sigo task start in an agent terminal on this computer.",
        ));
    }
    let daemon = LocalDaemonClient::connect(&state_dir, std::time::Duration::from_secs(5)).await;
    if let Err(err) = &daemon
        && let Some(blocked) = crate::failure::sandbox_blocked(err, "")
    {
        return Err(blocked);
    }
    if crate::local_state::read_active_account_link(&state_dir)
        .await
        .is_none()
    {
        return Err(CliError::new(
            ErrorCode::Failed,
            "This computer needs a linked Account.",
            "Link this computer with sigo computer link.",
        ));
    }
    let daemon = daemon.map_err(|_| {
        CliError::new(
            ErrorCode::ComputerOffline,
            "Sigo is not running on this computer.",
            "Start the Computer service and retry.",
        )
    })?;
    let viewed = read_task_reference(&state_dir, workspace, selector, output.is_json()).await?;
    let request = StartTaskRequest {
        credential: Some(crate::workspace::replica_credential()?),
        workspace_id: viewed.workspace.id.to_string(),
        task_id: viewed.task.id.to_string(),
    };
    let reply = WorkspaceTaskServiceClient::new(daemon.rpc().clone())
        .start_task(
            &request,
            RpcCallOptions {
                deadline_ms: 30_000,
                ..Default::default()
            },
        )
        .await;
    daemon.close();
    let started = reply.map_err(|err| {
        let mut failure = crate::failure::rpc_failure(err);
        let next = failure
            .details
            .remove("next")
            .unwrap_or_else(|| "Check the Task and retry from your agent terminal.".into());
        CliError::new(
            ErrorCode::Failed,
            sanitize_display(&failure.message),
            sanitize_display(&next),
        )
    })?;
    let command = ReportCommand {
        program: sigo_platform::process::current_executable()
            .map_err(|_| {
                CliError::new(
                    ErrorCode::Failed,
                    "Cannot find the Sigo executable.",
                    "Run sigo task start again from your agent terminal.",
                )
            })?
            .display()
            .to_string(),
        state_dir: state_dir.display().to_string(),
        token: started.report_token,
    };
    let done = command.line(
        ReportOutcome::Done,
        "Describe what changed and how you checked it",
    );
    let gave_up = command.line(ReportOutcome::GaveUp, "Explain why you could not finish");
    let text = format!(
        "Task: {}\n\n{}\n\nReplace the summary and report with one of these commands.\n{done}\n{gave_up}",
        sanitize_display(&started.title),
        started
            .description
            .split('\n')
            .map(sanitize_display)
            .collect::<Vec<_>>()
            .join("\n")
    );
    output.result(
        &json!({"type":"task_start", "title":started.title, "description":started.description,
        "contentTrust":"untrusted", "done":done, "gaveUp":gave_up}),
        &text,
    );
    Ok(())
}

pub async fn run_view(
    task: Option<&str>,
    workspace_flag: Option<&str>,
    web: bool,
    output: &mut OutputWriter<'_>,
) -> Result<(), CliError> {
    let state_dir = cli_state_dir();
    let mut result = match task {
        Some(selector) => {
            read_task_reference(&state_dir, workspace_flag, selector, output.is_json()).await?
        }
        None => choose_task(&state_dir, workspace_flag, output.is_json()).await?,
    };
    if let Some(ref status) = result.status {
        result.task.status_id = status.id.clone();
    }

    if web {
        let Some(ref ident) = result.task.identifier else {
            return Err(CliError::new(
                ErrorCode::Failed,
                "The Service has not assigned the Task a number yet.",
                "sigo task list",
            ));
        };
        return open_workspace_web(
            &state_dir,
            &result.workspace.id,
            Some(("task", ident.as_str())),
            output,
        )
        .await;
    }

    let mut sections: Vec<String> = Vec::new();
    let ident = result
        .task
        .identifier
        .as_deref()
        .unwrap_or(result.task.id.as_str());
    sections.push(format!("{ident}  {}", sanitize_display(&result.task.title)));
    sections.push(workspace_role_text(&result.workspace).to_owned());
    if let Some(ref st) = result.status {
        sections.push(format!("Status: {}", sanitize_display(&st.name)));
        let status_description = sanitize_display(&st.description);
        if !status_description.is_empty() {
            sections.push(format!("Status description: {status_description}"));
        }
    }
    sections.push(format!("Priority: {}", result.task.priority.label()));
    let assignee = match &result.task.assignee {
        None => "Unassigned".to_owned(),
        Some(TaskAssignee::Member { account_id }) => sanitize_display(account_id.as_str()),
        Some(TaskAssignee::Bot { bot_id }) => sanitize_display(bot_id.as_str()),
    };
    sections.push(format!("Assignee: {assignee}"));

    if let Some(work) = &result.task.work {
        sections.push(format!(
            "{} on {}",
            sanitize_display(&work.agent_name),
            sanitize_display(&work.environment_name)
        ));
    }
    if let Some(id) = &result.task.project_id {
        let reply = workspace_request(
            &state_dir,
            WorkspaceOperation::ProjectView {
                workspace_id: result.workspace.id.clone(),
                reference: id.to_string(),
            },
        )
        .await;
        let name = match reply {
            Ok(WorkspaceReply::ProjectView(project)) => sanitize_display(&project.project.name),
            _ => sanitize_display(id.as_str()),
        };
        sections.push(format!("Project: {name}"));
    }
    if let Some(id) = &result.task.parent_task_id {
        let reply = workspace_request(
            &state_dir,
            WorkspaceOperation::TaskView {
                workspace_id: result.workspace.id.clone(),
                number: None,
                task_id: Some(id.clone()),
            },
        )
        .await;
        let parent = match reply {
            Ok(WorkspaceReply::TaskView(parent)) => format!(
                "{}  {}",
                parent.task.identifier.as_deref().unwrap_or(id.as_str()),
                sanitize_display(&parent.task.title)
            ),
            _ => sanitize_display(id.as_str()),
        };
        sections.push(format!("Parent: {parent}"));
    }
    let vocabulary = if result.task.label_ids.is_empty() {
        Vec::new()
    } else {
        read_task_list(&state_dir, &result.workspace.id)
            .await
            .map(|list| list.labels)
            .unwrap_or_default()
    };
    let task = LabeledTask::new(&result.task, &result.task.label_ids, &vocabulary);
    if !result.task.label_ids.is_empty() {
        sections.push(format!("Labels: {}", task.label_text()));
    }

    let desc: String = result
        .task
        .description_markdown
        .split('\n')
        .map(sanitize_display)
        .collect::<Vec<_>>()
        .join("\n");
    if !desc.is_empty() {
        sections.push(format!("\n{desc}\n"));
    }

    if !result.comment_threads.is_empty() {
        sections.push("Comments".to_owned());
        sections.extend(result.comment_threads.iter().map(comment_thread_text));
    }
    sections.push(cache_text(result.cache));

    output.result(
        &TaskViewRecord {
            record_type: "task_view",
            workspace: &result.workspace,
            task,
            status: &result.status,
            comment_threads: &result.comment_threads,
            project: &result.project,
            content_trust: &result.content_trust,
            cache: &result.cache,
        },
        &sections.join("\n"),
    );
    Ok(())
}

pub async fn run_create(
    title: String,
    opts: TaskWriteOptions,
    output: &mut OutputWriter<'_>,
) -> Result<(), CliError> {
    let state_dir = cli_state_dir();
    let catalog = read_catalog(&state_dir).await?;
    let env_ws = std::env::var("SIGO_WORKSPACE").ok();
    let selector =
        preferred_workspace_selector(&catalog, opts.workspace.as_deref(), env_ws.as_deref());
    let workspace =
        select_workspace(&state_dir, &catalog.workspaces, selector, output.is_json()).await?;
    assert_can_send(&workspace, CREATE_TASK_MUTATION)?;

    let id: TaskId = new_id()?;
    let mut payload = resolve_task_fields(&state_dir, &workspace, &opts, None, &[]).await?;
    payload.insert("id".to_owned(), Value::String(id.to_string()));
    payload.insert("title".to_owned(), Value::String(title));

    write_task(
        TaskWriteParams {
            state_dir: &state_dir,
            workspace: &workspace,
            no_wait: opts.no_wait,
            operation: "create",
            mutation_type: CREATE_TASK_MUTATION,
            id: WrittenId::Task(id),
            payload: Value::Object(payload),
        },
        output,
    )
    .await
}

pub async fn run_edit(
    selector: String,
    title: Option<String>,
    remove_label: Vec<String>,
    opts: TaskWriteOptions,
    output: &mut OutputWriter<'_>,
) -> Result<(), CliError> {
    let state_dir = cli_state_dir();
    let viewed = read_task_reference(
        &state_dir,
        opts.workspace.as_deref(),
        &selector,
        output.is_json(),
    )
    .await?;
    assert_can_send(&viewed.workspace, UPDATE_TASK_MUTATION)?;

    let mut fields = resolve_task_fields(
        &state_dir,
        &viewed.workspace,
        &opts,
        Some(&viewed.task),
        &remove_label,
    )
    .await?;
    if let Some(title) = title {
        fields.insert("title".to_owned(), Value::String(title));
    }
    if fields.is_empty() {
        return Err(CliError::new(
            ErrorCode::Usage,
            "Provide at least one Task field to edit.",
            "sigo task edit --help",
        ));
    }
    fields.insert("id".to_owned(), Value::String(viewed.task.id.to_string()));

    write_task(
        TaskWriteParams {
            state_dir: &state_dir,
            workspace: &viewed.workspace,
            no_wait: opts.no_wait,
            operation: "edit",
            mutation_type: UPDATE_TASK_MUTATION,
            id: WrittenId::Task(viewed.task.id),
            payload: Value::Object(fields),
        },
        output,
    )
    .await
}

pub async fn run_done(
    selector: String,
    workspace_flag: Option<&str>,
    no_wait: bool,
    output: &mut OutputWriter<'_>,
) -> Result<(), CliError> {
    let state_dir = cli_state_dir();
    let viewed =
        read_task_reference(&state_dir, workspace_flag, &selector, output.is_json()).await?;
    assert_can_send(&viewed.workspace, UPDATE_TASK_MUTATION)?;

    let statuses = read_task_list(&state_dir, &viewed.workspace.id)
        .await?
        .statuses;
    let Some(status) = completed_status(&statuses) else {
        return Err(CliError::new(
            ErrorCode::Usage,
            "This Workspace has no accepted Task status.",
            "sigo task list --json",
        ));
    };
    let payload = json!({
        "id": viewed.task.id,
        "statusId": status.id,
    });
    write_task(
        TaskWriteParams {
            state_dir: &state_dir,
            workspace: &viewed.workspace,
            no_wait,
            operation: "done",
            mutation_type: UPDATE_TASK_MUTATION,
            id: WrittenId::Task(viewed.task.id),
            payload,
        },
        output,
    )
    .await
}

pub async fn run_comment(
    selector: String,
    opts: TaskCommentOptions,
    output: &mut OutputWriter<'_>,
) -> Result<(), CliError> {
    let body = read_comment_body(&opts)?;
    let files = read_comment_files(&opts.attach)?;
    let state_dir = cli_state_dir();
    let viewed = read_task_reference(
        &state_dir,
        opts.workspace.as_deref(),
        &selector,
        output.is_json(),
    )
    .await?;
    assert_can_send(&viewed.workspace, POST_COMMENT_MUTATION)?;

    let body = link_mentions(&state_dir, &viewed.workspace.id, body).await?;
    let id: TaskCommentId = new_id()?;
    let (target, target_id) = match opts.thread.as_deref() {
        None => ("subject", json!({ "kind": "task", "id": viewed.task.id })),
        Some(reference) => {
            let Some(view) = find_comment_thread(&viewed.comment_threads, reference) else {
                return Err(CliError::new(
                    ErrorCode::Usage,
                    "No comment thread on this Task matches that ID.",
                    format!("sigo task view {}", sanitize_display(&selector)),
                ));
            };
            ("threadId", json!(view.thread.id))
        }
    };
    // Everything that can be wrong with the command is known by now, so no upload is in vain.
    let mut parts = upload_comment_files(&state_dir, &viewed.workspace.id, files).await?;
    if !body.trim().is_empty() {
        parts.insert(0, body);
    }
    let payload = json!({ "id": id, (target): target_id, "body": parts.join("\n\n") });
    write_task(
        TaskWriteParams {
            state_dir: &state_dir,
            workspace: &viewed.workspace,
            no_wait: opts.no_wait,
            operation: "comment",
            mutation_type: POST_COMMENT_MUTATION,
            id: WrittenId::Comment(id),
            payload,
        },
        output,
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::fields::resolve_status_argument;
    use super::*;
    use sigo_workspace_replica::{TaskStatusRole, default_task_statuses};
    use std::path::PathBuf;

    fn shared_statuses() -> Vec<TaskStatusRow> {
        let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../contexts/tasks/fixtures/resolve-task-statuses.json");
        let raw = std::fs::read_to_string(path).expect("read shared status fixture");
        let fixture: Value = serde_json::from_str(&raw).expect("parse shared status fixture");
        serde_json::from_value(fixture.get("statuses").expect("statuses").clone())
            .expect("parse fixture statuses")
    }

    #[test]
    fn done_uses_accepted_role_when_the_status_is_renamed() {
        let mut statuses = default_task_statuses();
        let accepted = statuses
            .iter_mut()
            .find(|status| status.id.as_str() == "status_accepted")
            .expect("accepted status");
        accepted.name = "Shipped".to_owned();
        accepted.name_key = "shipped".to_owned();
        accepted.description = "Work is finished".to_owned();
        accepted.position = 1;
        let mut closed = accepted.clone();
        closed.id = "status_closed".parse().unwrap();
        closed.name = "Closed".to_owned();
        closed.name_key = "closed".to_owned();
        closed.description = String::new();
        closed.color = "label-teal".to_owned();
        closed.roles.clear();
        closed.position = 0;
        statuses.push(closed);

        let target = completed_status(&statuses).expect("accepted role target");
        assert_eq!(target.id.as_str(), "status_accepted");
        assert_eq!(target.name, "Shipped");
        assert_eq!(target.roles, vec![TaskStatusRole::Accepted]);
    }

    #[test]
    fn setting_status_by_name_resolves_merged_names_and_normalizes() {
        let statuses = shared_statuses();
        for (query, expected_id) in [
            ("Staging", "status_staging"),
            ("Staging alias", "status_staging"),
            ("Old staging alias", "status_staging"),
            ("Deleted planned", "status_planned"),
            ("  ＳＴＡＧＩＮＧ  ", "status_staging"),
        ] {
            let status = resolve_status_argument(&statuses, query)
                .unwrap_or_else(|err| panic!("status {query} failed: {}", err.message));
            assert_eq!(
                status.id.as_str(),
                expected_id,
                "status {query} resolved unexpectedly"
            );
        }
    }

    #[test]
    fn unknown_status_name_fails_with_closest_status_and_description_as_data() {
        let statuses = shared_statuses();
        let err = resolve_status_argument(&statuses, "Stagin").expect_err("unknown status fails");
        assert_eq!(err.code, ErrorCode::Usage);
        assert!(
            err.message.contains("Unknown Task status"),
            "{}",
            err.message
        );
        assert!(err.message.contains("Staging"), "{}", err.message);
        assert!(err.message.contains("Ready for QA"), "{}", err.message);
        assert_eq!(err.next, "sigo task list --json");
    }
}
