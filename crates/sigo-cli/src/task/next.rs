//! `sigo task next`: which Sub-tasks can start now, and what the others wait on (ADR-0132).

use serde_json::json;
use sigo_types::id::TaskId;
use sigo_workspace_replica::{
    TaskFilters, TaskListRow, TaskRelationEntry, TaskStatusCategory, TaskStatusRole,
    compare_task_positions, default_task_statuses, resolve_task_status, task_status_for_role,
};

use super::read_task_reference;
use super::record::{TaskRecord, blockers, waiting_text};
use crate::codes::ErrorCode;
use crate::local_state::cli_state_dir;
use crate::output::{CliError, OutputWriter};
use crate::workspace::{
    TaskListData, WorkspaceOperation, WorkspaceReply, cache_text, sanitize_display,
    workspace_request,
};

/// The open Sub-tasks of one Task. Each is in one group.
#[derive(Default)]
struct Groups<'a> {
    /// An agent can take these, the first one first.
    ready: Vec<&'a TaskListRow>,
    waiting: Vec<&'a TaskListRow>,
    working: Vec<&'a TaskListRow>,
    /// Nobody works on these and nothing holds them, but their status is not the one of new work.
    other: Vec<&'a TaskListRow>,
}

pub async fn run_next(
    parent: &str,
    workspace_flag: Option<&str>,
    output: &mut OutputWriter<'_>,
) -> Result<(), CliError> {
    let state_dir = cli_state_dir();
    let parent = read_task_reference(&state_dir, workspace_flag, parent, output.is_json()).await?;
    let WorkspaceReply::TaskList(mut list) = workspace_request(
        &state_dir,
        WorkspaceOperation::TaskList {
            workspace_id: parent.workspace.id,
            filters: TaskFilters {
                parent: Some(parent.task.id.clone()),
                ..TaskFilters::default()
            },
            confirm: true,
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
    if list.statuses.is_empty() {
        list.statuses = default_task_statuses();
    }
    let groups = group(&list);
    let record = |task: &TaskListRow| {
        json!(TaskRecord::new(
            task,
            &task.label_ids,
            &list.labels,
            relations(&list, &task.id),
        ))
    };
    let records = |tasks: &[&TaskListRow]| tasks.iter().copied().map(record).collect::<Vec<_>>();
    output.result(
        &json!({
            "type": "task_next",
            "workspace": list.workspace,
            "parent": {
                "id": parent.task.id,
                "identifier": parent.task.identifier,
                "title": parent.task.title,
            },
            "ready": records(&groups.ready),
            "waiting": records(&groups.waiting),
            "working": records(&groups.working),
            "other": records(&groups.other),
            "cache": list.cache,
        }),
        &text(
            &format!(
                "{}  {}",
                parent
                    .task
                    .identifier
                    .as_deref()
                    .unwrap_or(parent.task.id.as_str()),
                sanitize_display(&parent.task.title)
            ),
            &groups,
            &list,
        ),
    );
    Ok(())
}

fn relations<'a>(list: &'a TaskListData, task: &TaskId) -> &'a [TaskRelationEntry] {
    list.relations.get(task).map_or(&[], Vec::as_slice)
}

fn group(list: &TaskListData) -> Groups<'_> {
    let new_task = task_status_for_role(&list.statuses, TaskStatusRole::NewTask);
    let mut tasks: Vec<&TaskListRow> = list.tasks.iter().collect();
    tasks.sort_by(|a, b| {
        a.priority.weight().cmp(&b.priority.weight()).then_with(|| {
            compare_task_positions(
                &a.id,
                a.sub_task_order_key.as_deref(),
                &b.id,
                b.sub_task_order_key.as_deref(),
            )
        })
    });
    let mut groups = Groups::default();
    for task in tasks {
        let status = resolve_task_status(&task.status_id, &list.statuses);
        if status.is_some_and(|status| {
            matches!(
                status.category,
                TaskStatusCategory::Completed | TaskStatusCategory::Canceled
            )
        }) {
            continue;
        }
        let group = if task.work.is_some() {
            &mut groups.working
        } else if blockers(relations(list, &task.id)).next().is_some() {
            &mut groups.waiting
        } else if status.is_some()
            && status.map(|status| &status.id) == new_task.map(|status| &status.id)
        {
            &mut groups.ready
        } else {
            &mut groups.other
        };
        group.push(task);
    }
    groups
}

fn text(parent: &str, groups: &Groups<'_>, list: &TaskListData) -> String {
    let status = |task: &TaskListRow| {
        resolve_task_status(&task.status_id, &list.statuses)
            .map(|status| sanitize_display(&status.name))
    };
    let mut lines = vec![parent.to_owned()];
    let mut section =
        |title: &str, tasks: &[&TaskListRow], more: &dyn Fn(&TaskListRow) -> Option<String>| {
            if tasks.is_empty() {
                return;
            }
            lines.push(format!("\n{title}"));
            for task in tasks {
                let name = task.identifier.as_deref().unwrap_or(task.id.as_str());
                let mut line = format!("{name}  {}", sanitize_display(&task.title));
                if let Some(more) = more(task) {
                    line.push_str("  ");
                    line.push_str(&more);
                }
                lines.push(line);
            }
        };
    section("Ready", &groups.ready, &|task| {
        Some(task.priority.label().to_owned())
    });
    section("Waiting", &groups.waiting, &|task| {
        waiting_text(relations(list, &task.id))
    });
    section("Working", &groups.working, &|task| {
        task.work.as_ref().map(|work| {
            format!(
                "{} on {}",
                sanitize_display(&work.agent_name),
                sanitize_display(&work.environment_name)
            )
        })
    });
    section("Not ready", &groups.other, &status);
    if lines.len() == 1 {
        lines.push(if list.tasks.is_empty() {
            "\nIt has no Sub-tasks.".to_owned()
        } else {
            "\nAll its Sub-tasks are closed.".to_owned()
        });
    }
    lines.push(String::new());
    lines.push(cache_text(list.cache));
    if let Some(first) = groups.ready.first() {
        let name = first.identifier.as_deref().unwrap_or(first.id.as_str());
        lines.push(format!("sigo task start {name}"));
    }
    lines.join("\n")
}
