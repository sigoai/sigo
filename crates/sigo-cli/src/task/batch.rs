//! `sigo task create --from`: a parent and its Sub-tasks with their order, in one write (ADR-0132).
//!
//! Everything that can be wrong with the file is refused with its place in it, before anything is sent.

use std::collections::{HashMap, HashSet};
use std::path::Path;

use serde::Deserialize;
use serde_json::{Map, Value, json};
use sigo_types::id::TaskId;
use sigo_workspace_replica::{
    CREATE_MANY_TASKS_MUTATION, CREATE_TASK_MUTATION, MAX_CREATE_TASK_BATCH_SIZE, ReplicaMutation,
    TaskAssignee, TaskPriority, TaskRelation, TaskRelationKind, TaskRow, parse_task_identifier,
    validate_replica_mutation,
};

use super::TaskWriteOptions;
use super::fields::{
    assignee_argument, find_task, read_task_list, read_text, resolve_assignee, resolve_labels,
    resolve_status_argument, resolve_task_fields,
};
use super::write::TaskWriter;
use crate::codes::ErrorCode;
use crate::output::{CliError, OutputWriter};
use crate::workspace::{TaskListData, Workspace, new_id, sanitize_display};

/// More than the Service takes in one write.
const MAX_FILE_UNITS: usize = 4 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct TaskFile {
    parent: Option<FileTask>,
    #[serde(default)]
    sub_tasks: Vec<FileTask>,
}

/// A reference in `blocked_by`, `related_to` and `duplicate_of` is the `key` of a Task in the file, or
/// a Task number or ID.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct FileTask {
    key: Option<String>,
    title: String,
    description: Option<String>,
    status: Option<String>,
    priority: Option<String>,
    #[serde(default)]
    labels: Vec<String>,
    assignee: Option<String>,
    #[serde(default)]
    blocked_by: Vec<String>,
    #[serde(default)]
    related_to: Vec<String>,
    duplicate_of: Option<String>,
}

/// One Task in the answer of the Service.
#[derive(Deserialize)]
struct Created {
    task: TaskRow,
}

struct Placed {
    /// Where the Task is in the file, such as `subTasks[2]`.
    place: String,
    id: TaskId,
    task: FileTask,
}

pub(super) async fn create_from_file(
    state_dir: &Path,
    workspace: &Workspace,
    file: &Path,
    options: &TaskWriteOptions,
    writer: &TaskWriter<'_>,
    output: &mut OutputWriter<'_>,
) -> Result<(), CliError> {
    let tasks = place(read_file(file)?, options.parent.is_some())?;
    let list = read_task_list(state_dir, &workspace.id).await?;
    // `--parent` and `--project` say where the Tasks of the file go.
    let position =
        resolve_task_fields(state_dir, workspace, options, None, &[], Some(&list)).await?;
    let relations = relations(&tasks, &list)?;
    let payloads = payloads(state_dir, workspace, &tasks, &list, &position).await?;

    let mut payload = Map::new();
    payload.insert("tasks".to_owned(), json!(payloads));
    if !relations.is_empty() {
        payload.insert("relations".to_owned(), json!(relations));
    }
    let written = writer.send(CREATE_MANY_TASKS_MUTATION, payload).await?;
    let created: Option<Vec<Created>> = written.read("/tasks")?;
    let created: HashMap<TaskId, TaskRow> = created
        .into_iter()
        .flatten()
        .map(|it| (it.task.id.clone(), it.task))
        .collect();
    let mut records = Vec::new();
    let mut lines = Vec::new();
    if written.is_queued() {
        lines.push(format!("Queued {} Tasks.", tasks.len()));
    }
    for Placed { id, task, .. } in &tasks {
        let row = created.get(id);
        let number = row.and_then(|row| row.identifier.as_deref());
        let name = number.unwrap_or(id.as_str());
        let title = sanitize_display(&task.title);
        lines.push(match &task.key {
            Some(key) => format!("{name}  {title}  ({})", sanitize_display(key)),
            None => format!("{name}  {title}"),
        });
        records.push(json!({ "key": task.key, "id": id, "task": row }));
    }
    output.result(
        &json!({
            "type": "task_write",
            "operation": "create",
            "mutationId": written.mutation_id(),
            "queued": written.is_queued(),
            "tasks": records,
        }),
        &lines.join("\n"),
    );
    Ok(())
}

fn refused(message: String) -> CliError {
    CliError::new(
        ErrorCode::Usage,
        message,
        "Nothing was created. Correct the file, then run the same command again.",
    )
}

fn read_file(path: &Path) -> Result<TaskFile, CliError> {
    let text = read_text(path, MAX_FILE_UNITS)
        .ok_or_else(|| refused("Read a UTF-8 JSON file of up to 4 MB from --from.".to_owned()))?;
    serde_json::from_str(&text)
        .map_err(|error| refused(format!("The file is not a list of Tasks: {error}.")))
}

/// Gives each Task its ID and its place, parents first as the Service creates them.
fn place(file: TaskFile, under_existing: bool) -> Result<Vec<Placed>, CliError> {
    if file.parent.is_none() && !under_existing {
        return Err(refused(
            "The Sub-tasks have no parent. Give the file a \"parent\", or name a Task with --parent."
                .to_owned(),
        ));
    }
    let parent = file.parent.map(|task| ("parent".to_owned(), task));
    let sub_tasks = file.sub_tasks.into_iter().enumerate();
    let tasks: Vec<Placed> = parent
        .into_iter()
        .chain(sub_tasks.map(|(index, task)| (format!("subTasks[{index}]"), task)))
        .map(|(place, task)| {
            Ok(Placed {
                place,
                id: new_id()?,
                task,
            })
        })
        .collect::<Result<_, CliError>>()?;
    if tasks.is_empty() {
        return Err(refused("The file has no Task.".to_owned()));
    }
    if tasks.len() > MAX_CREATE_TASK_BATCH_SIZE {
        return Err(refused(format!(
            "The file has {} Tasks. One write creates up to {MAX_CREATE_TASK_BATCH_SIZE}.",
            tasks.len()
        )));
    }
    let mut keys = HashSet::new();
    for Placed { place, task, .. } in &tasks {
        let Some(key) = task.key.as_deref() else {
            continue;
        };
        let problem = if key.trim().is_empty() || key.trim() != key {
            "needs a name without spaces around it"
        } else if parse_task_identifier(key).is_some() {
            "looks like a Task number"
        } else if !keys.insert(key) {
            "is the key of another Task in the file"
        } else {
            continue;
        };
        return Err(refused(format!(
            "{place}.key: \"{}\" {problem}.",
            sanitize_display(key)
        )));
    }
    Ok(tasks)
}

fn relations(tasks: &[Placed], list: &TaskListData) -> Result<Vec<TaskRelation>, CliError> {
    let keys: HashMap<&str, &TaskId> = tasks
        .iter()
        .filter_map(|placed| Some((placed.task.key.as_deref()?, &placed.id)))
        .collect();
    let mut relations = Vec::new();
    for Placed { place, id, task } in tasks {
        let listed = |field: &'static str, kind, names: &[String]| {
            names
                .iter()
                .enumerate()
                .map(|(index, name)| (format!("{place}.{field}[{index}]"), kind, name.clone()))
                .collect::<Vec<_>>()
        };
        let mut named = listed("blockedBy", TaskRelationKind::BlockedBy, &task.blocked_by);
        named.extend(listed(
            "relatedTo",
            TaskRelationKind::RelatedTo,
            &task.related_to,
        ));
        named.extend(task.duplicate_of.iter().map(|name| {
            (
                format!("{place}.duplicateOf"),
                TaskRelationKind::DuplicateOf,
                name.clone(),
            )
        }));
        for (at, kind, name) in named {
            let related = keys
                .get(name.as_str())
                .copied()
                .or_else(|| find_task(&list.tasks, &name).map(|task| &task.id))
                .ok_or_else(|| {
                    refused(format!(
                        "{at}: \"{}\" is neither a key in the file nor a Task of this Workspace.",
                        sanitize_display(&name)
                    ))
                })?;
            if related == id {
                return Err(refused(format!("{at}: a Task cannot name itself.")));
            }
            relations.push(TaskRelation {
                kind,
                task_id: id.clone(),
                related_task_id: related.clone(),
            });
        }
    }
    Ok(relations)
}

async fn payloads(
    state_dir: &Path,
    workspace: &Workspace,
    tasks: &[Placed],
    list: &TaskListData,
    position: &Map<String, Value>,
) -> Result<Vec<Value>, CliError> {
    let parent = tasks
        .first()
        .filter(|placed| placed.place == "parent")
        .map(|placed| &placed.id);
    let mut assignees: HashMap<String, Value> = HashMap::new();
    let mut payloads = Vec::with_capacity(tasks.len());
    for Placed { place, id, task } in tasks {
        let at =
            |field: &str, error: CliError| refused(format!("{place}.{field}: {}", error.message));
        let mut fields = match parent.filter(|parent| *parent != id) {
            Some(parent) => Map::from_iter([("parentTaskId".to_owned(), json!(parent))]),
            None => position.clone(),
        };
        fields.insert("id".to_owned(), json!(id));
        fields.insert("title".to_owned(), json!(task.title));
        if let Some(raw) = &task.status {
            let status = resolve_status_argument(&list.statuses, raw)
                .map_err(|error| at("status", error))?;
            fields.insert("statusId".to_owned(), json!(status.id));
        }
        if let Some(raw) = &task.priority {
            let priority = TaskPriority::parse(raw).ok_or_else(|| {
                refused(format!(
                    "{place}.priority: use urgent, high, medium, low, or none."
                ))
            })?;
            fields.insert("priority".to_owned(), json!(priority.as_str()));
        }
        if !task.labels.is_empty() {
            let labels = resolve_labels(&list.labels, &task.labels, true)
                .map_err(|error| at("labels", error))?;
            fields.insert("labelIds".to_owned(), json!(labels));
        }
        if let Some(raw) = &task.assignee {
            // Ten Tasks for one member ask for that member once.
            if !assignees.contains_key(raw) {
                let named = assignee_argument(state_dir, Some(raw)).await?;
                let account =
                    resolve_assignee(state_dir, workspace, named.as_deref().unwrap_or(raw))
                        .await
                        .map_err(|error| at("assignee", error))?;
                let assignee = account.map(|account_id| TaskAssignee::Member { account_id });
                assignees.insert(raw.clone(), json!(assignee));
            }
            if let Some(assignee) = assignees.get(raw) {
                fields.insert("assignee".to_owned(), assignee.clone());
            }
        }
        if let Some(description) = &task.description {
            fields.insert("descriptionMarkdown".to_owned(), json!(description));
            fields.insert("descriptionSource".to_owned(), json!("markdown"));
        }
        let payload = Value::Object(fields);
        // The rules of one Task, checked here to say which one breaks them.
        validate_replica_mutation(&ReplicaMutation {
            mutation_id: new_id()?,
            mutation_type: CREATE_TASK_MUTATION.to_owned(),
            payload: payload.clone(),
        })
        .map_err(|error| refused(format!("{place}: {error}.")))?;
        payloads.push(payload);
    }
    Ok(payloads)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn placed(file: Value, under_existing: bool) -> Result<Vec<Placed>, String> {
        let file = serde_json::from_value(file).map_err(|error| error.to_string())?;
        place(file, under_existing).map_err(|error| error.message)
    }

    fn message(file: Value) -> String {
        placed(file, false).err().expect("the file is refused")
    }

    #[test]
    fn a_parent_comes_before_its_sub_tasks() {
        let file = json!({
            "parent": { "key": "all", "title": "Import" },
            "subTasks": [{ "key": "read", "title": "Read" }, { "title": "Write" }],
        });
        let places: Vec<_> = placed(file, false)
            .expect("the file is taken")
            .into_iter()
            .map(|it| it.place)
            .collect();
        assert_eq!(places, ["parent", "subTasks[0]", "subTasks[1]"]);
    }

    #[test]
    fn a_problem_is_named_with_its_place() {
        assert!(message(json!({ "subTasks": [{ "title": "Read" }] })).contains("--parent"));
        assert!(message(json!({ "parent": { "title": "a", "blocks": [] } })).contains("`blocks`"));
        let parent = json!({ "key": "a", "title": "a" });
        for (key, problem) in [
            ("a", "is the key of another Task in the file"),
            ("PAY-3", "looks like a Task number"),
            (" ", "needs a name"),
        ] {
            let sub_tasks = json!([{ "title": "b" }, { "key": key, "title": "c" }]);
            let refusal = message(json!({ "parent": parent, "subTasks": sub_tasks }));
            assert!(
                refusal.starts_with("subTasks[1].key: ") && refusal.contains(problem),
                "{refusal}"
            );
        }
        let many: Vec<_> = (0..100).map(|_| json!({ "title": "b" })).collect();
        let refusal = message(json!({ "parent": parent, "subTasks": many }));
        assert_eq!(
            refusal,
            "The file has 101 Tasks. One write creates up to 100."
        );
    }
}
