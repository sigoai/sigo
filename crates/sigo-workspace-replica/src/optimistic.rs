use sigo_types::delivery::DELIVER_TASK_MUTATION;
use sigo_types::id::{
    AccountId, OperationId, ProjectId, ProjectOutcomeId, TaskId, TaskLabelId, TaskStatusId,
};
use std::collections::{HashMap, HashSet};

use serde::Deserialize;
use serde_json::Value;

use crate::deliveries::{TaskDeliveryState, TaskDeliverySummary};
use crate::mutations::{OutboxEntry, TaskFilters};
use crate::projects::DELETE_OUTCOME_MUTATION;
use crate::relations::{TaskRelation, TaskRelationKind};
use crate::sort_key::{
    MoveTaskPositionInput, leading_manual_order_key, order_task_insertion, preview_task_move,
    task_siblings,
};
use crate::types::{
    CHANGE_TASK_RELATIONS_MUTATION, CREATE_MANY_TASKS_MUTATION, CREATE_TASK_MUTATION,
    MOVE_TASK_MUTATION, TaskAssignee, TaskPriority, TaskRow, TaskStatusCategory, TaskStatusRole,
    TaskStatusRow, UPDATE_TASK_MUTATION, default_task_statuses, find_task_status_by_name,
    resolve_task_status, task_status_for_role,
};

pub fn optimistic_task_rows(
    tasks: Vec<TaskRow>,
    statuses: &[TaskStatusRow],
    entries: &[OutboxEntry],
    account_id: &AccountId,
) -> Vec<TaskRow> {
    if entries.is_empty() {
        return tasks;
    }
    let mut rows: HashMap<TaskId, TaskRow> = tasks.into_iter().map(|t| (t.id.clone(), t)).collect();
    let default_status_id = task_status_for_role(statuses, TaskStatusRole::NewTask)
        .map(|s| s.id.clone())
        .or_else(|| {
            let defaults = default_task_statuses();
            task_status_for_role(&defaults, TaskStatusRole::NewTask).map(|s| s.id.clone())
        });

    for entry in entries {
        let mutation = &entry.mutation;
        if mutation.mutation_type == DELETE_OUTCOME_MUTATION {
            if let Some(id) = mutation.payload.get("id").and_then(Value::as_str) {
                for task in rows.values_mut() {
                    if task.outcome_id.as_ref().map(ProjectOutcomeId::as_str) == Some(id) {
                        task.outcome_id = None;
                    }
                }
            }
            continue;
        }
        if matches!(
            mutation.mutation_type.as_str(),
            "tasks.manualOrder" | "tasks.boardMove"
        ) {
            if let Some(tasks) = entry.result.as_ref().and_then(|result| result.get("tasks"))
                && let Ok(confirmed) = serde_json::from_value::<Vec<TaskRow>>(tasks.clone())
            {
                for task in confirmed {
                    rows.insert(task.id.clone(), task);
                }
            } else if let Some(positions) =
                mutation.payload.get("positions").and_then(Value::as_array)
            {
                for position in positions {
                    if let Some(id) = position.get("id").and_then(Value::as_str)
                        && let Some(task) = rows.get_mut(id)
                    {
                        if let Some(key) = position.get("manualOrderKey").and_then(Value::as_str) {
                            key.clone_into(&mut task.manual_order_key);
                        }
                        if let Some(id) = position
                            .get("statusId")
                            .and_then(Value::as_str)
                            .and_then(|id| id.parse().ok())
                        {
                            task.status_id = id;
                            task.updated_at = entry.queued_at;
                        }
                        if let Some(priority) = position
                            .get("priority")
                            .and_then(Value::as_str)
                            .and_then(TaskPriority::parse)
                        {
                            task.priority = priority;
                            task.updated_at = entry.queued_at;
                        }
                        if let Some(assignee) = position.get("assignee") {
                            task.assignee =
                                Option::<TaskAssignee>::deserialize(assignee).ok().flatten();
                            task.updated_at = entry.queued_at;
                        }
                        if let Some(project) = position.get("projectId") {
                            let next = project.as_str().and_then(|id| id.parse().ok());
                            if task.project_id != next {
                                task.outcome_id = None;
                            }
                            task.project_id = next;
                            task.updated_at = entry.queued_at;
                        }
                        apply_label_edits(task, position, entry.queued_at);
                    }
                }
                let project_moves: Vec<_> = rows
                    .values()
                    .filter(|task| task.parent_task_id.is_some())
                    .map(|task| {
                        (
                            task.id.clone(),
                            effective_task_placement(task, |id| rows.get(id).cloned()),
                        )
                    })
                    .collect();
                for (id, (project_id, outcome_id)) in project_moves {
                    if let Some(task) = rows.get_mut(&id) {
                        task.project_id = project_id;
                        task.outcome_id = outcome_id;
                    }
                }
            }
            continue;
        }
        if mutation.mutation_type == MOVE_TASK_MUTATION {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct MoveTaskResult {
                #[expect(
                    dead_code,
                    reason = "required so only confirmed moveTask results take this branch"
                )]
                operation_id: OperationId,
                tasks: Vec<TaskRow>,
            }
            if let Some(ref result) = entry.result
                && let Ok(confirmed) = serde_json::from_value::<MoveTaskResult>(result.clone())
            {
                for task in confirmed.tasks {
                    rows.insert(task.id.clone(), task);
                }
            } else if let Ok(mv) =
                serde_json::from_value::<MoveTaskPositionInput>(mutation.payload.clone())
            {
                apply_move(&mut rows, &mv, entry.queued_at);
            }
            continue;
        }
        if mutation.mutation_type == CREATE_MANY_TASKS_MUTATION {
            if let Some(result) = &entry.result {
                let created = result.get("tasks").and_then(Value::as_array);
                for task in created
                    .into_iter()
                    .flatten()
                    .filter_map(|it| it.get("task"))
                {
                    if let Ok(task) = TaskRow::deserialize(task) {
                        rows.insert(task.id.clone(), task);
                    }
                }
            } else {
                let items = mutation.payload.get("tasks").and_then(Value::as_array);
                for item in items.into_iter().flatten().filter_map(Value::as_object) {
                    create_task(
                        &mut rows,
                        item,
                        default_status_id.as_ref(),
                        entry.queued_at,
                        account_id,
                    );
                }
            }
            continue;
        }
        if mutation.mutation_type == CHANGE_TASK_RELATIONS_MUTATION {
            if let Some(result) = &entry.result {
                let changed = result.get("tasks").map(Vec::<TaskRow>::deserialize);
                for task in changed.and_then(Result::ok).unwrap_or_default() {
                    rows.insert(task.id.clone(), task);
                }
            } else {
                mark_duplicates(&mut rows, &mutation.payload, statuses, entry.queued_at);
            }
            continue;
        }
        if mutation.mutation_type != CREATE_TASK_MUTATION
            && mutation.mutation_type != UPDATE_TASK_MUTATION
            && !matches!(
                mutation.mutation_type.as_str(),
                "tasks.startWork" | "tasks.endWork" | DELIVER_TASK_MUTATION
            )
        {
            continue;
        }
        if let Some(ref result) = entry.result
            && let Some(task_val) = result.get("task")
            && let Ok(confirmed_task) = serde_json::from_value::<TaskRow>(task_val.clone())
        {
            rows.insert(confirmed_task.id.clone(), confirmed_task);
            continue;
        }
        let Some(obj) = mutation.payload.as_object() else {
            continue;
        };
        if mutation.mutation_type == DELIVER_TASK_MUTATION {
            let task = obj.get("taskId").and_then(Value::as_str);
            if let Some(task) = task.and_then(|id| rows.get_mut(id)) {
                show_delivered(task, statuses, entry.queued_at);
            }
            continue;
        }
        let Some(id) = obj
            .get("id")
            .and_then(Value::as_str)
            .and_then(|id| id.parse::<TaskId>().ok())
        else {
            continue;
        };
        if mutation.mutation_type == CREATE_TASK_MUTATION {
            create_task(
                &mut rows,
                obj,
                default_status_id.as_ref(),
                entry.queued_at,
                account_id,
            );
        } else {
            if let Some(parent) = obj.get("parentTaskId") {
                let movement = MoveTaskPositionInput {
                    ids: vec![id.clone()],
                    parent_task_id: parent.as_str().and_then(|id| id.parse().ok()),
                    before_task_id: None,
                    keep_position_in_parent: Some(true),
                };
                apply_move(&mut rows, &movement, entry.queued_at);
            }
            if let Some(current) = rows.get_mut(&id)
                && current.deleted_at.is_none()
            {
                apply_task_update(current, obj, entry.queued_at);
                apply_label_edits(current, &mutation.payload, entry.queued_at);
            }
        }
    }

    rows.into_values().collect()
}

/// A report that waits to be sent, as the Service will write it.
fn show_delivered(task: &mut TaskRow, statuses: &[TaskStatusRow], queued_at: i64) {
    let last = task.delivery.map_or(0, |delivery| delivery.revision);
    task.work = None;
    task.delivery = Some(TaskDeliverySummary {
        revision: last + 1,
        state: TaskDeliveryState::Open,
    });
    if let Some(review) = task_status_for_role(statuses, TaskStatusRole::ReviewRequested) {
        task.status_id = review.id.clone();
    }
    task.updated_at = queued_at;
}

/// The Task that a queued create will be, until the Service gives it its number.
fn create_task(
    rows: &mut HashMap<TaskId, TaskRow>,
    obj: &serde_json::Map<String, Value>,
    default_status_id: Option<&TaskStatusId>,
    queued_at: i64,
    account_id: &AccountId,
) {
    let id = obj.get("id").and_then(Value::as_str);
    let Some(id) = id.and_then(|id| id.parse::<TaskId>().ok()) else {
        return;
    };
    if rows.contains_key(&id) {
        return;
    }
    let title = obj
        .get("title")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    let Some(status_id) = obj
        .get("statusId")
        .and_then(Value::as_str)
        .and_then(|id| id.parse().ok())
        .or_else(|| default_status_id.cloned())
    else {
        return;
    };
    let (parent_task_id, sub_task_order_key, project_id) = new_task_position(obj, rows);
    let outcome_id = match &parent_task_id {
        None => obj
            .get("outcomeId")
            .and_then(Value::as_str)
            .and_then(|id| id.parse().ok()),
        Some(id) => rows.get(id).and_then(|parent| parent.outcome_id.clone()),
    };
    let priority = obj
        .get("priority")
        .and_then(Value::as_str)
        .and_then(TaskPriority::parse)
        .or_else(|| {
            parent_task_id
                .as_ref()
                .and_then(|id| rows.get(id))
                .map(|parent| parent.priority)
        })
        .unwrap_or(TaskPriority::None);
    let due_date = obj
        .get("dueDate")
        .and_then(Value::as_str)
        .map(ToOwned::to_owned);
    let description_source = obj
        .get("descriptionSource")
        .and_then(Value::as_str)
        .unwrap_or("client")
        .to_owned();
    let description_markdown = obj
        .get("descriptionMarkdown")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    let assignee = match obj.get("assignee") {
        Some(value) => Option::<TaskAssignee>::deserialize(value).ok().flatten(),
        None => parent_task_id
            .as_ref()
            .and_then(|id| rows.get(id))
            .and_then(|parent| parent.assignee.clone()),
    };
    let first = rows
        .values()
        .filter(|task| task.deleted_at.is_none())
        .map(|task| task.manual_order_key.as_str())
        .min();
    let manual_order_key = leading_manual_order_key(first);
    rows.insert(
        id.clone(),
        TaskRow {
            id,
            number: None,
            identifier: None,
            title,
            status_id,
            priority,
            assignee,
            work: None,
            delivery: None,
            due_date,
            description_markdown,
            description_source,
            project_id,
            outcome_id,
            parent_task_id,
            sub_task_order_key,
            manual_order_key,
            label_ids: obj
                .get("labelIds")
                .and_then(Value::as_array)
                .map(|ids| {
                    ids.iter()
                        .filter_map(|id| TaskLabelId::deserialize(id).ok())
                        .collect()
                })
                .unwrap_or_default(),
            created_by: account_id.to_string(),
            created_at: queued_at,
            updated_at: queued_at,
            deleted_at: None,
            deleted_by: None,
        },
    );
}

fn apply_move(rows: &mut HashMap<TaskId, TaskRow>, mv: &MoveTaskPositionInput, queued_at: i64) {
    // A queued root edit can leave a descendant's stored placement stale. Resolve the
    // new parent's placement, or each detached Task's placement, before changing the tree.
    let sources: HashSet<_> = match &mv.parent_task_id {
        Some(parent) => HashSet::from([parent]),
        None => mv.ids.iter().collect(),
    };
    let mut snapshot: Vec<TaskRow> = rows.values().cloned().collect();
    for task in &mut snapshot {
        if task.parent_task_id.is_some() && sources.contains(&task.id) {
            (task.project_id, task.outcome_id) =
                effective_task_placement(task, |id| rows.get(id).cloned());
        }
    }
    let patches = preview_task_move(&snapshot, mv, queued_at);
    for (id, patch) in patches {
        if let Some(task) = rows.get_mut(&id) {
            if let Some(parent_task_id) = patch.parent_task_id {
                task.parent_task_id = parent_task_id;
            }
            if let Some(sub_task_order_key) = patch.sub_task_order_key {
                task.sub_task_order_key = sub_task_order_key;
            }
            if let Some(project_id) = patch.project_id {
                task.project_id = project_id;
            }
            if let Some(outcome_id) = patch.outcome_id {
                task.outcome_id = outcome_id;
            }
            if let Some(updated_at) = patch.updated_at {
                task.updated_at = updated_at;
            }
        }
    }
}

/// A Task that becomes a duplicate goes to the status with that role. Only the Service knows which one
/// it had before, so nothing is shown when the relation is taken away.
fn mark_duplicates(
    rows: &mut HashMap<TaskId, TaskRow>,
    payload: &Value,
    statuses: &[TaskStatusRow],
    queued_at: i64,
) {
    let Some(status) = task_status_for_role(statuses, TaskStatusRole::Duplicate) else {
        return;
    };
    let added = payload.get("add").map(Vec::<TaskRelation>::deserialize);
    for relation in added.and_then(Result::ok).unwrap_or_default() {
        if relation.kind == TaskRelationKind::DuplicateOf
            && let Some(task) = rows.get_mut(&relation.task_id)
        {
            task.status_id = status.id.clone();
            task.updated_at = queued_at;
        }
    }
}

fn apply_label_edits(task: &mut TaskRow, fields: &Value, queued_at: i64) {
    if let Some(removes) = fields.get("removeLabelIds").and_then(Value::as_array) {
        task.label_ids.retain(|id| {
            !removes
                .iter()
                .any(|value| value.as_str() == Some(id.as_str()))
        });
        task.updated_at = queued_at;
    }
    if let Some(adds) = fields.get("addLabelIds").and_then(Value::as_array) {
        for label in adds
            .iter()
            .filter_map(|id| TaskLabelId::deserialize(id).ok())
        {
            if !task.label_ids.contains(&label) {
                task.label_ids.push(label);
            }
        }
        task.label_ids.sort();
        task.updated_at = queued_at;
    }
}

fn new_task_position(
    obj: &serde_json::Map<String, Value>,
    rows: &HashMap<TaskId, TaskRow>,
) -> (Option<TaskId>, Option<String>, Option<ProjectId>) {
    let parent_task_id = obj
        .get("parentTaskId")
        .and_then(Value::as_str)
        .and_then(|id| id.parse().ok());
    let before_task_id = obj
        .get("beforeTaskId")
        .and_then(Value::as_str)
        .and_then(|id| id.parse().ok());
    let sub_task_order_key = match parent_task_id.as_ref() {
        None => None,
        Some(pid) => {
            let empty = HashSet::new();
            let sibs = task_siblings(rows.values(), pid, &empty);
            order_task_insertion(&sibs, 1, before_task_id.as_ref())
                .or_else(|| order_task_insertion(&sibs, 1, None))
                .and_then(|mut keys| keys.pop())
        }
    };
    let project_id = match parent_task_id.as_ref() {
        None => obj
            .get("projectId")
            .and_then(Value::as_str)
            .and_then(|id| id.parse().ok()),
        Some(pid) => rows.get(pid).and_then(|parent| parent.project_id.clone()),
    };
    (parent_task_id, sub_task_order_key, project_id)
}

fn apply_task_update(current: &mut TaskRow, obj: &serde_json::Map<String, Value>, queued_at: i64) {
    if let Some(description) = obj.get("descriptionMarkdown").and_then(Value::as_str) {
        description.clone_into(&mut current.description_markdown);
    }
    if let Some(title) = obj.get("title").and_then(Value::as_str) {
        title.clone_into(&mut current.title);
    }
    if let Some(id) = obj
        .get("statusId")
        .and_then(Value::as_str)
        .and_then(|id| id.parse().ok())
    {
        current.status_id = id;
    }
    if let Some(priority) = obj
        .get("priority")
        .and_then(Value::as_str)
        .and_then(TaskPriority::parse)
    {
        current.priority = priority;
    }
    if let Some(assignee) = obj.get("assignee") {
        current.assignee = Option::<TaskAssignee>::deserialize(assignee).ok().flatten();
    }
    if let Some(due_val) = obj.get("dueDate") {
        current.due_date = due_val.as_str().map(ToOwned::to_owned);
    }
    if let Some(proj_val) = obj.get("projectId") {
        let next = proj_val.as_str().and_then(|id| id.parse().ok());
        if current.project_id != next {
            current.outcome_id = None;
        }
        current.project_id = next;
    }
    if let Some(outcome) = obj.get("outcomeId") {
        current.outcome_id = outcome.as_str().and_then(|id| id.parse().ok());
    }
    current.updated_at = queued_at;
}

/// Resolves effective project ID walking parent tasks while guarding cycles (`effectiveTaskProjectId`).
pub fn effective_task_project_id<F>(task: &TaskRow, find_parent: F) -> Option<ProjectId>
where
    F: FnMut(&TaskId) -> Option<TaskRow>,
{
    effective_task_placement(task, find_parent).0
}

pub(crate) fn effective_task_placement<F>(
    task: &TaskRow,
    mut find_parent: F,
) -> (Option<ProjectId>, Option<ProjectOutcomeId>)
where
    F: FnMut(&TaskId) -> Option<TaskRow>,
{
    let mut visited = HashSet::new();
    let mut current = task.clone();
    loop {
        if !visited.insert(current.id.clone()) {
            return (None, None);
        }
        let Some(ref parent_id) = current.parent_task_id else {
            return (current.project_id, current.outcome_id);
        };
        match find_parent(parent_id) {
            Some(parent) => current = parent,
            None => return (current.project_id, current.outcome_id),
        }
    }
}

/// Filters, searches, groups by status category, and sorts Tasks identically to `selectTaskRows`.
pub fn select_task_rows(
    tasks: Vec<TaskRow>,
    statuses: &[TaskStatusRow],
    filters: &TaskFilters,
    account_id: &AccountId,
) -> Vec<TaskRow> {
    let effective_statuses: Vec<TaskStatusRow> = if statuses.is_empty() {
        default_task_statuses()
    } else {
        statuses.to_vec()
    };

    let status_id_filter: Option<&str> = if let Some(ref raw_status) = filters.status {
        match find_task_status_by_name(raw_status, &effective_statuses) {
            Some(status) => Some(status.id.as_str()),
            None => return Vec::new(),
        }
    } else {
        None
    };

    let normalized_search = filters
        .search
        .as_deref()
        .map(|s| s.trim().to_lowercase())
        .unwrap_or_default();
    let search_tokens: Vec<&str> = if normalized_search.is_empty() {
        Vec::new()
    } else {
        normalized_search.split_whitespace().collect()
    };

    let mut buckets: HashMap<TaskStatusCategory, Vec<TaskRow>> = HashMap::new();
    for task in tasks {
        if task.deleted_at.is_some() {
            continue;
        }
        let resolved_status = resolve_task_status(&task.status_id, &effective_statuses);
        if let Some(status_id) = status_id_filter
            && resolved_status.map(|status| status.id.as_str()) != Some(status_id)
        {
            continue;
        }
        if let Some(priority) = filters.priority
            && task.priority != priority
        {
            continue;
        }
        if let Some(filter) = filters.assignee.as_deref()
            && !match (&task.assignee, filter) {
                (None, "none") => true,
                (Some(TaskAssignee::Member { account_id: id }), "me") => id == account_id,
                (_, "none") => false,
                (Some(TaskAssignee::Member { account_id: id }), raw) => id.as_str() == raw,
                _ => false,
            }
        {
            continue;
        }
        if !normalized_search.is_empty()
            && !matches_task_search(&task, &normalized_search, &search_tokens)
        {
            continue;
        }
        let category =
            resolved_status.map_or(TaskStatusCategory::Unstarted, |status| status.category);
        buckets.entry(category).or_default().push(task);
    }

    let mut ordered = Vec::new();
    for &category in TaskStatusCategory::list_order() {
        if let Some(mut bucket) = buckets.remove(&category) {
            bucket.sort_by(|a, b| {
                a.priority
                    .weight()
                    .cmp(&b.priority.weight())
                    .then_with(|| b.updated_at.cmp(&a.updated_at))
                    .then_with(|| {
                        let na = a.number.unwrap_or(i64::MAX);
                        let nb = b.number.unwrap_or(i64::MAX);
                        nb.cmp(&na)
                    })
            });
            ordered.extend(bucket);
        }
    }
    ordered
}

fn matches_task_search(task: &TaskRow, normalized_query: &str, tokens: &[&str]) -> bool {
    let id_lower = match (&task.identifier, task.number) {
        (Some(ident), _) => ident.to_lowercase(),
        (None, Some(num)) => num.to_string(),
        (None, None) => String::new(),
    };
    if !id_lower.is_empty() && id_lower.contains(normalized_query) {
        return true;
    }
    let title_lower = task.title.to_lowercase();
    if title_lower.contains(normalized_query) {
        return true;
    }
    let desc_lower = if task.description_markdown.is_empty() {
        String::new()
    } else {
        task.description_markdown.to_lowercase()
    };
    if !desc_lower.is_empty() && desc_lower.contains(normalized_query) {
        return true;
    }
    if tokens.len() <= 1 {
        return false;
    }
    tokens.iter().all(|tok| {
        (!id_lower.is_empty() && id_lower.contains(tok))
            || title_lower.contains(tok)
            || (!desc_lower.is_empty() && desc_lower.contains(tok))
    })
}
