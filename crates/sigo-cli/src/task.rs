//! CLI Task commands: `sigo task list|view|create|edit|close|comment` (ADR-0063, SIGO-837).

use sigo_types::id::{AccountId, TaskCommentId, TaskId};
use sigo_types::id::{WorkspaceId, WorkspaceMutationId};
use std::collections::HashMap;
use std::fmt::Write as _;
use std::io::Read;
use std::path::Path;

use serde::Serialize;
use serde_json::{Map, Value, json};
use sigo_service_client::{ServiceClient, WorkspaceRole};
use sigo_workspace_replica::{
    COMMENT_TASK_MUTATION, CREATE_TASK_MUTATION, CacheInfo, ReplicaMutation, TaskAssignee,
    TaskComment, TaskFilters, TaskLabel, TaskListRow, TaskPriority, TaskProjectContext, TaskRow,
    TaskStatusCategory, TaskStatusRole, TaskStatusRow, UPDATE_TASK_MUTATION,
    find_task_status_by_name, parse_task_identifier, resolve_task_status, suggest_task_statuses,
    task_status_for_role, validate_replica_mutation,
};
use uuid::Uuid;

use crate::account::resolve_account;
use crate::codes::ErrorCode;
use crate::failure::{FailureContext, service_failure};
use crate::local_state::{cli_state_dir, read_active_account_link};
use crate::output::{CliError, OutputWriter, RequestId};
use crate::workspace::{
    MutationData, PickerOption, TaskListData, TaskViewData, Workspace, WorkspaceOperation,
    WorkspaceReply, cache_text, can_choose_reference, choose_reference, new_id, open_workspace_web,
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

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TaskListRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    workspace: &'a Workspace,
    tasks: &'a [TaskListRow],
    statuses: &'a [TaskStatusRow],
    cache: &'a Option<CacheInfo>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TaskViewRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    workspace: &'a Workspace,
    task: &'a TaskRow,
    status: &'a Option<TaskStatusRow>,
    comments: &'a [TaskComment],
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

fn normalized_filter(value: Option<&str>, max: usize) -> Result<Option<String>, CliError> {
    let Some(raw) = value else {
        return Ok(None);
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed.chars().count() > max {
        return Err(CliError::new(
            ErrorCode::Usage,
            "A Task filter exceeds its supported length.",
            "sigo task list --help",
        ));
    }
    Ok(Some(trimmed.to_owned()))
}

fn assert_can_write(workspace: &Workspace) -> Result<(), CliError> {
    if workspace.role == WorkspaceRole::Guest {
        return Err(CliError::new(
            ErrorCode::Usage,
            "Guests can only view this Workspace.",
            "sigo task list",
        ));
    }
    Ok(())
}

async fn read_task_list(
    state_dir: &Path,
    workspace_id: &WorkspaceId,
) -> Result<TaskListData, CliError> {
    match workspace_request(
        state_dir,
        WorkspaceOperation::TaskList {
            workspace_id: workspace_id.to_owned(),
            filters: TaskFilters::default(),
        },
    )
    .await?
    {
        WorkspaceReply::TaskList(data) => Ok(data),
        _ => Err(CliError::new(
            ErrorCode::Failed,
            "Could not read Tasks.",
            "sigo task list",
        )),
    }
}

fn resolve_status_argument<'a>(
    statuses: &'a [TaskStatusRow],
    raw: &str,
) -> Result<&'a TaskStatusRow, CliError> {
    find_task_status_by_name(raw, statuses).ok_or_else(|| {
        let suggestions = suggest_task_statuses(raw, statuses, 3);
        let mut message = format!("Unknown Task status: \"{}\".", sanitize_display(raw.trim()));
        if !suggestions.is_empty() {
            let rendered: Vec<String> = suggestions
                .iter()
                .map(|status| {
                    let name = sanitize_display(&status.name);
                    let description = sanitize_display(&status.description);
                    if description.is_empty() {
                        name
                    } else {
                        format!("{name} ({description})")
                    }
                })
                .collect();
            let _ = write!(message, " Did you mean {}?", rendered.join(" or "));
        }
        CliError::new(ErrorCode::Usage, message, "sigo task list --json")
    })
}

async fn resolve_assignee(
    state_dir: &Path,
    workspace: &Workspace,
    raw: &str,
) -> Result<Option<AccountId>, CliError> {
    let invalid = || {
        CliError::new(
            ErrorCode::Usage,
            "Use me, none, a member's email, or an Account ID for --assignee.",
            "sigo task list --help",
        )
    };
    let account_id = match raw {
        "none" => return Ok(None),
        email if email.contains('@') => {
            if workspace.role != WorkspaceRole::Owner {
                return Err(CliError::new(
                    ErrorCode::Usage,
                    "Only the Workspace Owner can look up member emails. Use the member's Account ID.",
                    "sigo task list --help",
                ));
            }
            let account = resolve_account(state_dir, true).await?;
            let client = ServiceClient::new(account.service).map_err(|_| {
                CliError::new(
                    ErrorCode::Failed,
                    "Could not look up Workspace members.",
                    "sigo task list --help",
                )
            })?;
            let members = client
                .list_workspace_members(account.credential.bearer.expose_secret(), &workspace.id)
                .await
                .map_err(|err| {
                    CliError::from_domain(service_failure(err), FailureContext::WorkspaceRead)
                })?;
            let member = members.into_iter()
                .find(|member| member.email.as_deref().is_some_and(|value| value.eq_ignore_ascii_case(email)))
                .ok_or_else(|| CliError::new(
                    ErrorCode::Usage, "No Workspace member matches that email. Check the address or use an Account ID.",
                    "sigo task list --help"
                ))?;
            if member.role == WorkspaceRole::Guest {
                return Err(CliError::new(
                    ErrorCode::Usage,
                    "Guests cannot be assigned Tasks. Choose a Workspace Owner or Member.",
                    "sigo task list --help",
                ));
            }
            member.account_id
        }
        id if id.chars().count() <= 128 => id.parse::<AccountId>().map_err(|_| invalid())?,
        _ => return Err(invalid()),
    };
    Ok(Some(account_id))
}

async fn assignee_argument(
    state_dir: &Path,
    raw: Option<&str>,
) -> Result<Option<String>, CliError> {
    match raw.map(str::trim) {
        Some("me") => {
            let link = read_active_account_link(state_dir).await.ok_or_else(|| {
                CliError::new(
                    ErrorCode::SignInRequired,
                    "Link this Computer to your account before using --assignee me.",
                    "sigo computer link",
                )
            })?;
            Ok(Some(link.account_id.into_inner()))
        }
        other => Ok(other.map(str::to_owned)),
    }
}

fn read_description(options: &TaskWriteOptions) -> Result<Option<String>, CliError> {
    // UTF-8 is at most three bytes per UTF-16 unit. Bound the read before decoding.
    const MAX_BYTES: u64 = 3 * 524_288;
    let Some(path) = &options.description_file else {
        return Ok(options.description.clone());
    };
    let mut text = String::new();
    let read = if path == Path::new("-") {
        std::io::stdin()
            .take(MAX_BYTES + 1)
            .read_to_string(&mut text)
    } else {
        std::fs::File::open(path)
            .and_then(|file| file.take(MAX_BYTES + 1).read_to_string(&mut text))
    };
    if read.is_err() || text.encode_utf16().count() > 524_288 {
        return Err(CliError::new(
            ErrorCode::Usage,
            "Read a UTF-8 description of up to 524288 UTF-16 units from --description-file.",
            "sigo task edit --help",
        ));
    }
    Ok(Some(text))
}

fn resolve_labels(
    labels: &[TaskLabel],
    values: &[String],
    adding: bool,
) -> Result<Vec<String>, CliError> {
    let mut ids = Vec::new();
    for value in values {
        let reference = value.trim();
        let normalized = reference.to_lowercase();
        let label = labels
            .iter()
            .find(|label| label.id == reference)
            .or_else(|| {
                labels
                    .iter()
                    .find(|label| label.name.to_lowercase() == normalized)
            })
            .filter(|label| !adding || label.archived_at.is_none())
            .ok_or_else(|| {
                CliError::new(
                    ErrorCode::Usage,
                    format!(
                        "No available label matches \"{}\". Use a label name or ID.",
                        sanitize_display(reference)
                    ),
                    "sigo task edit --help",
                )
            })?;
        if !ids.contains(&label.id) {
            ids.push(label.id.clone());
        }
    }
    Ok(ids)
}

fn resolve_parent<'a>(
    tasks: &'a [TaskListRow],
    raw: &str,
    current: Option<&TaskRow>,
) -> Result<&'a TaskListRow, CliError> {
    let find = |reference: &str| tasks.iter().find(|task| task.id.as_str() == reference);
    let parent = find(raw)
        .or_else(|| {
            tasks.iter().find(|task| {
                task.identifier
                    .as_deref()
                    .is_some_and(|id| id.eq_ignore_ascii_case(raw))
            })
        })
        .ok_or_else(|| {
            CliError::new(
                ErrorCode::Usage,
                "Choose a parent Task in the same Workspace.",
                "sigo task list",
            )
        })?;
    let mut seen = std::collections::HashSet::new();
    let mut ancestor = Some(parent);
    while let Some(task) = ancestor {
        if !seen.insert(&task.id) || current.is_some_and(|current| current.id == task.id) {
            return Err(CliError::new(
                ErrorCode::Usage,
                "That parent would create a cycle.",
                "sigo task list",
            ));
        }
        ancestor = task
            .parent_task_id
            .as_ref()
            .and_then(|id| find(id.as_str()));
    }
    Ok(parent)
}

async fn resolve_task_fields(
    state_dir: &Path,
    workspace: &Workspace,
    options: &TaskWriteOptions,
    current: Option<&TaskRow>,
    remove_labels: &[String],
) -> Result<Map<String, Value>, CliError> {
    let assignee = assignee_argument(state_dir, options.assignee.as_deref()).await?;
    let list = if options.status.is_some()
        || options.parent.is_some()
        || !options.add_label.is_empty()
        || !remove_labels.is_empty()
    {
        Some(read_task_list(state_dir, &workspace.id).await?)
    } else {
        None
    };
    let mut map = Map::new();
    if let Some(raw_status) = options.status.as_deref() {
        let statuses = list
            .as_ref()
            .map_or(&[][..], |list| list.statuses.as_slice());
        let resolved = resolve_status_argument(statuses, raw_status)?;
        map.insert(
            "statusId".to_owned(),
            Value::String(resolved.id.to_string()),
        );
    }
    if let Some(raw) = assignee {
        let resolved = resolve_assignee(state_dir, workspace, &raw).await?;
        map.insert(
            "assignee".to_owned(),
            json!(resolved.map(|account_id| TaskAssignee::Member { account_id })),
        );
    }
    if let Some(raw_priority) = options.priority.as_deref() {
        map.insert(
            "priority".to_owned(),
            Value::String(raw_priority.to_lowercase()),
        );
    }
    if let Some(raw_due) = options.due_date.as_deref() {
        if raw_due == "none" {
            map.insert("dueDate".to_owned(), Value::Null);
        } else {
            map.insert("dueDate".to_owned(), Value::String(raw_due.to_owned()));
        }
    }
    if let Some(description) = read_description(options)? {
        map.insert("descriptionMarkdown".to_owned(), Value::String(description));
        if let Some(task) = current {
            map.insert(
                "expectedDescriptionMarkdown".to_owned(),
                json!(task.description_markdown),
            );
        } else {
            map.insert("descriptionSource".to_owned(), json!("markdown"));
        }
    }
    if let Some(list) = list {
        let add = resolve_labels(&list.labels, &options.add_label, true)?;
        let remove = resolve_labels(&list.labels, remove_labels, false)?;
        if add.iter().any(|id| remove.contains(id)) {
            return Err(CliError::new(
                ErrorCode::Usage,
                "A label cannot be added and removed together.",
                "sigo task edit --help",
            ));
        }
        let remaining = current.map_or(0, |task| {
            task.label_ids
                .iter()
                .filter(|id| !remove.contains(id) && !add.contains(id))
                .count()
        });
        if remaining + add.len() > 20 {
            return Err(CliError::new(
                ErrorCode::Usage,
                "A Task can have up to 20 labels.",
                "sigo task edit --help",
            ));
        }
        if !add.is_empty() {
            let key = if current.is_some() {
                "addLabelIds"
            } else {
                "labelIds"
            };
            map.insert(key.to_owned(), json!(add));
        }
        if !remove.is_empty() {
            map.insert("removeLabelIds".to_owned(), json!(remove));
        }
        if let Some(raw) = options.parent.as_deref() {
            let parent = if raw == "none" {
                None
            } else {
                Some(resolve_parent(&list.tasks, raw, current)?)
            };
            map.insert("parentTaskId".to_owned(), json!(parent.map(|row| &row.id)));
        }
    }
    if let Some(reference) = options.project.as_deref() {
        let is_child = options.parent.as_deref().map_or_else(
            || current.is_some_and(|task| task.parent_task_id.is_some()),
            |parent| parent != "none",
        );
        if is_child {
            return Err(CliError::new(
                ErrorCode::Usage,
                "A sub-task follows its parent's Project. Use --parent none to set its own Project.",
                "sigo task edit --help",
            ));
        }
        let project = if reference == "none" {
            Value::Null
        } else {
            let WorkspaceReply::ProjectList(data) = workspace_request(
                state_dir,
                WorkspaceOperation::ProjectList {
                    workspace_id: workspace.id.clone(),
                },
            )
            .await?
            else {
                return Err(CliError::new(
                    ErrorCode::Failed,
                    "Could not read Projects.",
                    "sigo project list",
                ));
            };
            let matches =
                sigo_workspace_replica::matching_workspace_projects(&data.projects, reference);
            let [project] = matches.as_slice() else {
                return Err(CliError::new(
                    ErrorCode::Usage,
                    "Choose a unique Project name or ID.",
                    "sigo project list",
                ));
            };
            if project.deleted_at.is_some() {
                return Err(CliError::new(
                    ErrorCode::Usage,
                    "Choose an active Project.",
                    "sigo project list",
                ));
            }
            json!(project.id)
        };
        map.insert("projectId".to_owned(), project);
    }
    Ok(map)
}

fn completed_status(statuses: &[TaskStatusRow]) -> Option<&TaskStatusRow> {
    if let Some(accepted) = task_status_for_role(statuses, TaskStatusRole::Accepted) {
        return Some(accepted);
    }
    let mut completed: Vec<&TaskStatusRow> = statuses
        .iter()
        .filter(|s| {
            s.category == TaskStatusCategory::Completed
                && resolve_task_status(&s.id, statuses).is_some_and(|resolved| resolved.id == s.id)
        })
        .collect();
    completed.sort_by_key(|s| s.position);
    completed.into_iter().next()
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
            let ws = select_workspace(&catalog.workspaces, selection, is_json)?;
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
                    _ => select_workspace(&matches, requested, is_json)?,
                };
                (ws.id, Some(number), None)
            } else if catalog.cache.is_none() {
                let selected_id = match selection {
                    Some(sel) => {
                        Some(select_workspace(&catalog.workspaces, Some(sel), is_json)?.id)
                    }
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
    let workspace = select_workspace(&catalog.workspaces, selection, is_json)?;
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
            format!("Invalid Task fields: {error}."),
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
    let workspace = select_workspace(&catalog.workspaces, selector, output.is_json())?;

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
                status,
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
            tasks: &resolved_tasks,
            statuses: &live_statuses,
            cache: &result.cache,
        },
        &lines.join("\n"),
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
        Some(TaskAssignee::Bot { bot_id }) => sanitize_display(bot_id),
    };
    sections.push(format!("Assignee: {assignee}"));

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
    if !result.task.label_ids.is_empty() {
        let list = read_task_list(&state_dir, &result.workspace.id).await;
        let names: Vec<_> = result
            .task
            .label_ids
            .iter()
            .map(|id| {
                let label = list
                    .as_ref()
                    .ok()
                    .and_then(|list| list.labels.iter().find(|label| label.id == *id));
                sanitize_display(label.map_or(id, |label| &label.name))
            })
            .collect();
        sections.push(format!("Labels: {}", names.join(", ")));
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

    if !result.comments.is_empty() {
        sections.push("Comments".to_owned());
        for comment in &result.comments {
            let body = comment
                .body
                .split('\n')
                .map(sanitize_display)
                .collect::<Vec<_>>()
                .join("\n");
            if !body.is_empty() {
                sections.push(body);
            }
        }
    }
    sections.push(cache_text(result.cache));

    output.result(
        &TaskViewRecord {
            record_type: "task_view",
            workspace: &result.workspace,
            task: &result.task,
            status: &result.status,
            comments: &result.comments,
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
    let workspace = select_workspace(&catalog.workspaces, selector, output.is_json())?;
    assert_can_write(&workspace)?;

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
    assert_can_write(&viewed.workspace)?;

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
    assert_can_write(&viewed.workspace)?;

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
    body: String,
    workspace_flag: Option<&str>,
    no_wait: bool,
    output: &mut OutputWriter<'_>,
) -> Result<(), CliError> {
    let state_dir = cli_state_dir();
    let viewed =
        read_task_reference(&state_dir, workspace_flag, &selector, output.is_json()).await?;
    assert_can_write(&viewed.workspace)?;

    let id: TaskCommentId = new_id()?;
    let payload = json!({
        "id": id,
        "taskId": viewed.task.id,
        "body": body,
    });
    write_task(
        TaskWriteParams {
            state_dir: &state_dir,
            workspace: &viewed.workspace,
            no_wait,
            operation: "comment",
            mutation_type: COMMENT_TASK_MUTATION,
            id: WrittenId::Comment(id),
            payload,
        },
        output,
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use sigo_workspace_replica::default_task_statuses;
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
        accepted.name = "Done".to_owned();
        accepted.name_key = "done".to_owned();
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
        assert_eq!(target.name, "Done");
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
