//! CLI Task commands: `sigo task list|view|next|start|create|edit|done|comment` (ADR-0063, ADR-0132).

use sigo_types::id::{AccountId, TaskCommentId, TaskId};
use sigo_types::page_address::Page;
use std::collections::HashMap;
use std::path::Path;

use serde::Serialize;
use serde_json::{Map, Value, json};
use sigo_workspace_replica::{
    CHANGE_TASK_RELATIONS_MUTATION, CREATE_MANY_TASKS_MUTATION, CREATE_TASK_MUTATION, CacheInfo,
    ChangeTaskRelations, POST_COMMENT_MUTATION, TaskAssignee, TaskComment, TaskCommentThreadView,
    TaskDelivery, TaskFilters, TaskLabel, TaskListRow, TaskPriority, TaskProjectContext, TaskQuery,
    TaskRelationSide, TaskRow, TaskSearch, TaskStatusRow, UPDATE_TASK_MUTATION, find_task_label,
    parse_task_identifier, resolve_task_status,
};
use uuid::Uuid;

mod attachments;
mod batch;
mod comments;
mod delivery;
mod fields;
mod next;
mod record;
mod relations;
mod start;
mod write;

use attachments::upload_comment_files;
pub(crate) use attachments::{content_type, read_attached_files};
use comments::{comment_thread_text, find_comment_thread};
pub(crate) use fields::read_text;
use fields::{
    assignee_argument, completed_status, needs_task_list, normalized_filter, read_comment_body,
    read_task_list, resolve_assignee, resolve_task_fields, unknown_label,
};
use record::{TaskRecord, relation_lines, waiting_text};
use relations::{RelationOptions, existing_relation, relation_of};
use write::{AgentOptions, TaskWriter};

use crate::codes::ErrorCode;
use crate::comment_mentions::link_mentions;
use crate::local_state::cli_state_dir;
use crate::output::{CliError, OutputWriter};
use crate::workspace::{
    PickerOption, TaskViewData, Workspace, WorkspaceOperation, WorkspaceReply, cache_text,
    can_choose_reference, choose_reference_by, current_workspace, new_id, open_workspace_web,
    preferred_workspace_selector, read_catalog, resolve_live_task, sanitize_display,
    select_workspace, workspace_request, workspace_role_text,
};

pub use next::run_next;

#[derive(Debug, Default, clap::Args)]
pub struct TaskListOptions {
    #[arg(long)]
    pub workspace: Option<String>,
    #[arg(long)]
    pub status: Option<String>,
    #[arg(long)]
    pub priority: Option<String>,
    /// Use me, none, a member's Account ID, or an email visible to the Workspace Owner.
    #[arg(long)]
    pub assignee: Option<String>,
    /// Only Tasks with every one of these words in the number, the title or the names of the labels.
    /// The last line says how many more Tasks have them only with their description.
    #[arg(long, value_name = "TEXT")]
    pub search: Option<String>,
    /// With --search, also list the Tasks that are found only in their description.
    #[arg(long)]
    pub descriptions: bool,
    /// Only the direct Sub-tasks of this Task.
    #[arg(long, value_name = "TASK")]
    pub parent: Option<String>,
    /// Only Tasks with this label, by name or ID.
    #[arg(long)]
    pub label: Option<String>,
    /// Only Tasks that an agent can take now: new work that nobody has and that waits on nothing.
    /// This needs a connection to the Service.
    #[arg(long)]
    pub ready: bool,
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
    /// Outcome ID in the Task's Project, or none to clear.
    #[arg(long)]
    pub outcome: Option<String>,
    /// Parent Task number or ID, or none to make this a top-level Task.
    #[arg(long)]
    pub parent: Option<String>,
    #[command(flatten)]
    pub relations: RelationOptions,
    #[command(flatten)]
    pub agent: AgentOptions,
}

#[derive(Debug, Default, clap::Args)]
pub struct TaskCreateOptions {
    #[arg(required_unless_present = "from")]
    pub title: Option<String>,
    /// Create a parent and its Sub-tasks at once from a JSON file, or use - for stdin.
    #[arg(long, value_name = "FILE", conflicts_with_all = [
        "title", "status", "priority", "assignee", "due_date", "description", "description_file",
        "add_label", "outcome", "blocked_by", "related_to", "duplicate_of",
    ])]
    pub from: Option<std::path::PathBuf>,
    #[command(flatten)]
    pub fields: TaskWriteOptions,
}

#[derive(Debug, Default, clap::Args)]
pub struct TaskEditOptions {
    #[arg(long)]
    pub title: Option<String>,
    #[arg(long)]
    pub remove_label: Vec<String>,
    /// Take a blocker away. Repeat for each.
    #[arg(long, value_name = "TASK")]
    pub remove_blocked_by: Vec<String>,
    #[arg(long, value_name = "TASK")]
    pub remove_related_to: Vec<String>,
    #[command(flatten)]
    pub fields: TaskWriteOptions,
}

#[derive(Debug, Default, clap::Args)]
pub struct TaskDoneOptions {
    #[arg(long)]
    pub workspace: Option<String>,
    #[arg(long)]
    pub no_wait: bool,
    #[command(flatten)]
    pub agent: AgentOptions,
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
    /// Your name, for an agent that Sigo does not recognize, such as `Codex`.
    #[arg(long, value_name = "AGENT")]
    pub via: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TaskListRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    workspace: &'a Workspace,
    tasks: Vec<TaskRecord<'a, TaskListRow>>,
    statuses: &'a [TaskStatusRow],
    /// How many Tasks are found only in their description, listed or not. Null without a search,
    /// and from a Host daemon that is too old to count them.
    description_count: Option<u32>,
    cache: &'a Option<CacheInfo>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TaskViewRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    workspace: &'a Workspace,
    task: TaskRecord<'a, TaskRow>,
    status: &'a Option<TaskStatusRow>,
    comment_threads: &'a [TaskCommentThreadView],
    deliveries: &'a [TaskDelivery],
    project: &'a Option<TaskProjectContext>,
    content_trust: &'a str,
    cache: &'a Option<CacheInfo>,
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

/// The options whose Task the query finds, by the rule that `sigo task list --search` follows too.
/// `options` has one option for each of `tasks`, in their order.
fn find_task_options<'a>(
    options: &'a [PickerOption<TaskId>],
    tasks: &[TaskListRow],
    labels: &[TaskLabel],
    query: &str,
) -> Vec<&'a PickerOption<TaskId>> {
    let query = TaskQuery::parse(query);
    options
        .iter()
        .zip(tasks)
        .filter(|(_, task)| {
            query
                .as_ref()
                .is_none_or(|query| query.finds_row(task, labels))
        })
        .map(|(option, _)| option)
        .collect()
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
            confirm: false,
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
    let task_id = choose_reference_by("Task", &options, next, |query| {
        find_task_options(&options, &list.tasks, &list.labels, query)
    })?;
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
    let search = normalized_filter(opts.search.as_deref(), 500)?.map(|text| TaskSearch {
        text,
        descriptions: opts.descriptions,
    });
    let searched = search.is_some();
    if opts.descriptions && !searched {
        return Err(CliError::new(
            ErrorCode::Usage,
            "--descriptions needs a search. Add --search with the words to find.",
            "sigo task list --search <text> --descriptions",
        ));
    }

    let label = normalized_filter(opts.label.as_deref(), 128)?;

    let state_dir = cli_state_dir();
    // The number of a parent says which Workspace it is in, as everywhere else.
    let (workspace, parent) = match opts.parent.as_deref() {
        Some(parent) => {
            let flag = opts.workspace.as_deref();
            let viewed = read_task_reference(&state_dir, flag, parent, output.is_json()).await?;
            (viewed.workspace, Some(viewed.task.id))
        }
        None => (
            current_workspace(&state_dir, opts.workspace.as_deref(), output.is_json()).await?,
            None,
        ),
    };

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
                parent,
                label: label.clone(),
                ready: opts.ready,
            },
            confirm: opts.ready,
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
    if let Some(raw) = label.as_deref()
        && find_task_label(raw, &result.labels).is_none()
    {
        return Err(unknown_label(raw));
    }
    let relations = |task: &TaskId| result.relations.get(task).map_or(&[][..], Vec::as_slice);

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
            let mut line = format!("{ident}  {}  {status_name}", sanitize_display(&row.title));
            if let Some(waiting) = waiting_text(relations(&row.id)) {
                line.push_str("  ");
                line.push_str(&waiting);
            }
            lines.push(line);
        }
    }
    lines.push(String::new());
    lines.push(cache_text(result.cache));
    match result.description_count {
        Some(count @ 1..) if !opts.descriptions => lines.push(format!(
            "{count} more in descriptions. Add --descriptions to list them."
        )),
        // An older Host daemon does not know the option and lists them all.
        None if searched && !opts.descriptions => lines.push(
            "The Host daemon is older than this command, so Tasks found only in their description are listed too. Restart it after `sigo update`."
                .to_owned(),
        ),
        _ => {}
    }

    output.result(
        &TaskListRecord {
            record_type: "task_list",
            workspace: &result.workspace,
            tasks: resolved_tasks
                .iter()
                .map(|task| {
                    TaskRecord::new(task, &task.label_ids, &result.labels, relations(&task.id))
                })
                .collect(),
            statuses: &live_statuses,
            description_count: result.description_count,
            cache: &result.cache,
        },
        &lines.join("\n"),
    );
    Ok(())
}

pub use start::{TaskStartOptions, run_start};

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
            &result.workspace,
            |address| {
                Ok(Page::Task {
                    address,
                    task_id: ident.as_str().parse()?,
                    comment: None,
                })
            },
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
        if let Some(outcome_id) = &result.task.outcome_id {
            sections.push(format!(
                "Outcome: {}",
                sanitize_display(outcome_id.as_str())
            ));
        }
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
    let task = TaskRecord::new(
        &result.task,
        &result.task.label_ids,
        &vocabulary,
        &result.relations,
    );
    if !result.task.label_ids.is_empty() {
        sections.push(format!("Labels: {}", task.label_text()));
    }
    sections.extend(relation_lines(&result.relations));
    sections.extend(waiting_text(&result.relations));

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

    sections.extend(delivery::result_text(&result.deliveries));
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
            deliveries: &result.deliveries,
            project: &result.project,
            content_trust: &result.content_trust,
            cache: &result.cache,
        },
        &sections.join("\n"),
    );
    Ok(())
}

pub async fn run_create(
    options: TaskCreateOptions,
    output: &mut OutputWriter<'_>,
) -> Result<(), CliError> {
    let TaskCreateOptions {
        title,
        from,
        fields: opts,
    } = options;
    let state_dir = cli_state_dir();
    let workspace =
        current_workspace(&state_dir, opts.workspace.as_deref(), output.is_json()).await?;
    let writer = TaskWriter::new(
        &state_dir,
        &workspace,
        "create",
        CREATE_TASK_MUTATION,
        opts.no_wait,
        &opts.agent,
    )?;
    if let Some(file) = from {
        return batch::create_from_file(&state_dir, &workspace, &file, &opts, &writer, output)
            .await;
    }

    let id: TaskId = new_id()?;
    let list = if needs_task_list(&opts, &[]) {
        Some(read_task_list(&state_dir, &workspace.id).await?)
    } else {
        None
    };
    let mut task =
        resolve_task_fields(&state_dir, &workspace, &opts, None, &[], list.as_ref()).await?;
    task.insert("id".to_owned(), json!(id));
    task.insert("title".to_owned(), json!(title));
    let tasks = list.as_ref().map_or(&[][..], |list| list.tasks.as_slice());
    let relations = opts.relations.resolve(&id, tasks)?;
    if relations.is_empty() {
        let written = writer.send(CREATE_TASK_MUTATION, task).await?;
        let row: Option<TaskRow> = written.read("/task")?;
        writer.report_task(&written, &id, row.as_ref(), output);
    } else {
        // One write, so nobody can start the Task before it has its order.
        let payload = Map::from_iter([
            ("tasks".to_owned(), json!([task])),
            ("relations".to_owned(), json!(relations)),
        ]);
        let written = writer.send(CREATE_MANY_TASKS_MUTATION, payload).await?;
        let row: Option<TaskRow> = written.read("/tasks/0/task")?;
        writer.report_task(&written, &id, row.as_ref(), output);
    }
    Ok(())
}

/// What `sigo task edit` changes about the relations of a Task.
fn changed_relations(
    viewed: &TaskViewData,
    options: &TaskEditOptions,
    tasks: &[TaskListRow],
) -> Result<ChangeTaskRelations, CliError> {
    let id = &viewed.task.id;
    let mut remove = Vec::new();
    for (side, names) in [
        (TaskRelationSide::BlockedBy, &options.remove_blocked_by),
        (TaskRelationSide::RelatedTo, &options.remove_related_to),
    ] {
        for raw in names {
            remove.push(existing_relation(id, &viewed.relations, side, raw)?);
        }
    }
    let named = &options.fields.relations;
    if named.duplicate_of.as_deref() != Some("none") {
        let add = named.resolve(id, tasks)?;
        return Ok(ChangeTaskRelations { add, remove });
    }
    let original = viewed
        .relations
        .iter()
        .find(|entry| entry.side == TaskRelationSide::DuplicateOf)
        .and_then(|entry| relation_of(id, entry))
        .ok_or_else(|| {
            CliError::new(
                ErrorCode::Usage,
                "This Task is not a duplicate of another one.",
                "sigo task view shows the relations of a Task.",
            )
        })?;
    remove.push(original);
    let others = RelationOptions {
        blocked_by: named.blocked_by.clone(),
        related_to: named.related_to.clone(),
        duplicate_of: None,
    };
    Ok(ChangeTaskRelations {
        add: others.resolve(id, tasks)?,
        remove,
    })
}

pub async fn run_edit(
    selector: String,
    options: TaskEditOptions,
    output: &mut OutputWriter<'_>,
) -> Result<(), CliError> {
    let opts = &options.fields;
    let state_dir = cli_state_dir();
    let viewed = read_task_reference(
        &state_dir,
        opts.workspace.as_deref(),
        &selector,
        output.is_json(),
    )
    .await?;
    let writer = TaskWriter::new(
        &state_dir,
        &viewed.workspace,
        "edit",
        UPDATE_TASK_MUTATION,
        opts.no_wait,
        &opts.agent,
    )?;

    let list = if needs_task_list(opts, &options.remove_label) {
        Some(read_task_list(&state_dir, &viewed.workspace.id).await?)
    } else {
        None
    };
    let mut fields = resolve_task_fields(
        &state_dir,
        &viewed.workspace,
        opts,
        Some(&viewed.task),
        &options.remove_label,
        list.as_ref(),
    )
    .await?;
    if let Some(title) = &options.title {
        fields.insert("title".to_owned(), json!(title));
    }
    let tasks = list.as_ref().map_or(&[][..], |list| list.tasks.as_slice());
    let relations = changed_relations(&viewed, &options, tasks)?;
    let has_relations = !relations.add.is_empty() || !relations.remove.is_empty();
    if fields.is_empty() && !has_relations {
        return Err(CliError::new(
            ErrorCode::Usage,
            "Provide at least one Task field to edit.",
            "sigo task edit --help",
        ));
    }

    let id = viewed.task.id.clone();
    // The relations go first: the Service can refuse them for reasons that only it knows.
    let changed = if has_relations {
        let payload = relations::payload(&relations);
        Some(writer.send(CHANGE_TASK_RELATIONS_MUTATION, payload).await?)
    } else {
        None
    };
    if fields.is_empty()
        && let Some(written) = changed
    {
        // Only a duplicate changes its row, and the Service returns the rows that changed.
        let rows: Vec<TaskRow> = written.read("/tasks")?.unwrap_or_default();
        let row = rows.into_iter().find(|row| row.id == id);
        writer.report_task(&written, &id, Some(&row.unwrap_or(viewed.task)), output);
        return Ok(());
    }
    fields.insert("id".to_owned(), json!(id));
    let written = writer
        .send(UPDATE_TASK_MUTATION, fields)
        .await
        .map_err(|mut error| {
            if changed.is_some() {
                error.message = format!(
                    "The relations are saved, but not the other fields. {}",
                    error.message
                );
            }
            error
        })?;
    let row: Option<TaskRow> = written.read("/task")?;
    writer.report_task(&written, &id, row.as_ref(), output);
    Ok(())
}

pub async fn run_done(
    selector: String,
    options: TaskDoneOptions,
    output: &mut OutputWriter<'_>,
) -> Result<(), CliError> {
    let state_dir = cli_state_dir();
    let flag = options.workspace.as_deref();
    let viewed = read_task_reference(&state_dir, flag, &selector, output.is_json()).await?;
    let writer = TaskWriter::new(
        &state_dir,
        &viewed.workspace,
        "done",
        UPDATE_TASK_MUTATION,
        options.no_wait,
        &options.agent,
    )?;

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
    let id = viewed.task.id;
    let payload = Map::from_iter([
        ("id".to_owned(), json!(id)),
        ("statusId".to_owned(), json!(status.id)),
    ]);
    let written = writer.send(UPDATE_TASK_MUTATION, payload).await?;
    let row: Option<TaskRow> = written.read("/task")?;
    writer.report_task(&written, &id, row.as_ref(), output);
    Ok(())
}

pub async fn run_comment(
    selector: String,
    opts: TaskCommentOptions,
    output: &mut OutputWriter<'_>,
) -> Result<(), CliError> {
    let body = read_comment_body(&opts)?;
    let files = read_attached_files(&opts.attach, "sigo task comment --help")?;
    let state_dir = cli_state_dir();
    let viewed = read_task_reference(
        &state_dir,
        opts.workspace.as_deref(),
        &selector,
        output.is_json(),
    )
    .await?;
    let agent = AgentOptions {
        via: opts.via,
        reason: None,
    };
    let writer = TaskWriter::new(
        &state_dir,
        &viewed.workspace,
        "comment",
        POST_COMMENT_MUTATION,
        opts.no_wait,
        &agent,
    )?;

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
    let payload = Map::from_iter([
        ("id".to_owned(), json!(id)),
        (target.to_owned(), target_id),
        ("body".to_owned(), Value::String(parts.join("\n\n"))),
    ]);
    let written = writer.send(POST_COMMENT_MUTATION, payload).await?;
    let comment: Option<TaskComment> = written.read("/comment")?;
    let (more, text) = match comment {
        Some(comment) => (
            Some(("comment", json!(comment))),
            "Task comment posted.".to_owned(),
        ),
        None => (None, format!("Queued Task comment ({id}).")),
    };
    writer.report(&written, id.as_str(), more, &text, output);
    Ok(())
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
    fn the_picker_finds_a_task_by_its_words_and_labels_and_not_by_scattered_letters() {
        let task = |id: &str, identifier: &str, title: &str, labels: &[&str]| -> TaskListRow {
            serde_json::from_value(json!({
                "id": id, "number": null, "identifier": identifier, "title": title,
                "statusId": "status_planned", "priority": "none", "assignee": null, "dueDate": null,
                "descriptionSource": "", "projectId": null, "outcomeId": null, "parentTaskId": null,
                "subTaskOrderKey": null, "manualOrderKey": "a0", "labelIds": labels,
                "createdBy": "acct-1", "createdAt": 1, "updatedAt": 1, "deletedAt": null,
                "deletedBy": null,
            }))
            .expect("Task row")
        };
        let tasks = [
            task("t-1", "PAY-1", "Telegram \u{56fe}\u{7247}", &[]),
            task("t-2", "PAY-2", "Slow webhook", &["l-1"]),
        ];
        let labels: Vec<TaskLabel> = serde_json::from_value(json!([{
            "id": "l-1", "name": "Billing", "nameKey": "billing", "color": "label-blue",
            "description": "", "groupId": null, "position": 0, "version": 1, "createdBy": "acct-1",
            "createdAt": 1, "updatedAt": 1, "deletedAt": null, "mergedIntoId": null,
        }]))
        .expect("labels");
        let options: Vec<_> = tasks
            .iter()
            .map(|row| PickerOption {
                value: row.id.clone(),
                label: row.title.clone(),
                hint: None,
            })
            .collect();
        let found = |query| -> Vec<String> {
            find_task_options(&options, &tasks, &labels, query)
                .iter()
                .map(|option| option.value.to_string())
                .collect()
        };
        assert_eq!(found("\u{56fe}\u{7247} telegram"), ["t-1"]);
        assert_eq!(found("billing pay-2"), ["t-2"]);
        assert_eq!(found("slwh"), Vec::<String>::new());
        assert_eq!(found(" "), ["t-1", "t-2"]);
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
