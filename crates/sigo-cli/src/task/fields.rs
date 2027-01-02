//! Resolve Task arguments against the Workspace catalog before sending a mutation.

use std::fmt::Write as _;
use std::io::Read;
use std::path::Path;

use serde_json::{Map, Value, json};
use sigo_service_client::{ServiceClient, WorkspaceRole};
use sigo_types::id::{AccountId, TaskLabelId, WorkspaceId};
use sigo_workspace_replica::{
    TaskAssignee, TaskFilters, TaskLabel, TaskListRow, TaskRow, TaskStatusCategory, TaskStatusRole,
    TaskStatusRow, find_task_label, find_task_status_by_name, resolve_task_status,
    suggest_task_statuses, task_status_for_role,
};

use super::{TaskCommentOptions, TaskWriteOptions};
use crate::account::resolve_account;
use crate::codes::ErrorCode;
use crate::failure::{FailureContext, service_failure};
use crate::local_state::read_active_account_link;
use crate::output::CliError;
use crate::workspace::{
    TaskListData, Workspace, WorkspaceOperation, WorkspaceReply, sanitize_display,
    workspace_request,
};

pub(super) async fn read_task_list(
    state_dir: &Path,
    workspace_id: &WorkspaceId,
) -> Result<TaskListData, CliError> {
    match workspace_request(
        state_dir,
        WorkspaceOperation::TaskList {
            workspace_id: workspace_id.to_owned(),
            filters: TaskFilters::default(),
            confirm: false,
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

pub(super) fn normalized_filter(
    value: Option<&str>,
    max: usize,
) -> Result<Option<String>, CliError> {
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

pub(super) fn completed_status(statuses: &[TaskStatusRow]) -> Option<&TaskStatusRow> {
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

pub(super) fn resolve_status_argument<'a>(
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

pub(super) async fn resolve_assignee(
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

pub(super) async fn assignee_argument(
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

/// Reads UTF-8 text of up to `max_units` UTF-16 units from a file, or from stdin for `-`.
pub(crate) fn read_text(path: &Path, max_units: usize) -> Option<String> {
    // UTF-8 is at most three bytes per UTF-16 unit. Bound the read before decoding.
    let max_bytes = max_units as u64 * 3 + 1;
    let mut text = String::new();
    if path == Path::new("-") {
        std::io::stdin().take(max_bytes).read_to_string(&mut text)
    } else {
        std::fs::File::open(path).and_then(|file| file.take(max_bytes).read_to_string(&mut text))
    }
    .ok()?;
    (text.encode_utf16().count() <= max_units).then_some(text)
}

fn read_description(options: &TaskWriteOptions) -> Result<Option<String>, CliError> {
    let Some(path) = &options.description_file else {
        return Ok(options.description.clone());
    };
    read_text(path, 524_288).map(Some).ok_or_else(|| {
        CliError::new(
            ErrorCode::Usage,
            "Read a UTF-8 description of up to 524288 UTF-16 units from --description-file.",
            "sigo task edit --help",
        )
    })
}

/// The text of a comment, which can be empty when the comment has files. A final line break of the
/// file is not part of the comment.
pub(super) fn read_comment_body(options: &TaskCommentOptions) -> Result<String, CliError> {
    let usage =
        |message: &str| CliError::new(ErrorCode::Usage, message, "sigo task comment --help");
    let body = match (&options.text, &options.body_file) {
        (Some(text), _) => text.clone(),
        (None, Some(path)) => {
            let text = read_text(path, 65_536).ok_or_else(|| {
                usage("Read a UTF-8 comment of up to 65,536 characters from --body-file.")
            })?;
            text.trim_end_matches(['\r', '\n']).to_owned()
        }
        (None, None) => String::new(),
    };
    if body.trim().is_empty() && options.attach.is_empty() {
        return Err(usage(
            "Write a comment, or give it with --body-file or --attach.",
        ));
    }
    Ok(body)
}

pub(super) fn resolve_labels(
    labels: &[TaskLabel],
    values: &[String],
    adding: bool,
) -> Result<Vec<TaskLabelId>, CliError> {
    let mut ids = Vec::new();
    for value in values {
        let label = find_task_label(value, labels)
            .filter(|label| !adding || label.archived_at.is_none())
            .ok_or_else(|| unknown_label(value))?;
        if !ids.contains(&label.id) {
            ids.push(label.id.clone());
        }
    }
    Ok(ids)
}

pub(super) fn unknown_label(raw: &str) -> CliError {
    CliError::new(
        ErrorCode::Usage,
        format!(
            "No available label matches \"{}\". Use a label name or ID.",
            sanitize_display(raw.trim())
        ),
        "sigo task edit --help",
    )
}

/// The Task with this number or ID.
pub(super) fn find_task<'a>(tasks: &'a [TaskListRow], raw: &str) -> Option<&'a TaskListRow> {
    let raw = raw.trim();
    tasks.iter().find(|task| {
        let identifier = task.identifier.as_deref();
        task.id.as_str() == raw || identifier.is_some_and(|it| it.eq_ignore_ascii_case(raw))
    })
}

fn resolve_parent<'a>(
    tasks: &'a [TaskListRow],
    raw: &str,
    current: Option<&TaskRow>,
) -> Result<&'a TaskListRow, CliError> {
    let parent = find_task(tasks, raw).ok_or_else(|| {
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
            .and_then(|id| tasks.iter().find(|task| task.id == *id));
    }
    Ok(parent)
}

/// Whether the options name anything that only the Task list can resolve.
pub(super) fn needs_task_list(options: &TaskWriteOptions, remove_labels: &[String]) -> bool {
    options.status.is_some()
        || options.parent.is_some()
        || !options.add_label.is_empty()
        || !options.relations.is_empty()
        || !remove_labels.is_empty()
}

/// `list` is there whenever `needs_task_list` says so.
pub(super) async fn resolve_task_fields(
    state_dir: &Path,
    workspace: &Workspace,
    options: &TaskWriteOptions,
    current: Option<&TaskRow>,
    remove_labels: &[String],
    list: Option<&TaskListData>,
) -> Result<Map<String, Value>, CliError> {
    let assignee = assignee_argument(state_dir, options.assignee.as_deref()).await?;
    let mut map = Map::new();
    if let Some(raw_status) = options.status.as_deref() {
        let statuses = list.map_or(&[][..], |list| list.statuses.as_slice());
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
    if let Some(id) = options.outcome.as_deref() {
        let outcome = if id == "none" { Value::Null } else { json!(id) };
        map.insert("outcomeId".to_owned(), outcome);
    }
    Ok(map)
}
