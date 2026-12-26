use std::collections::{HashMap, HashSet};

use serde::Deserialize;
use serde_json::Value;

use crate::mutations::{OutboxEntry, TaskFilters};
use crate::sort_key::{
    MoveTaskPositionInput, leading_manual_order_key, order_task_insertion, preview_task_move,
    task_siblings,
};
use crate::types::{
    COMMENT_TASK_MUTATION, CREATE_TASK_MUTATION, MOVE_TASK_MUTATION, TaskComment, TaskPriority,
    TaskRow, TaskStatusCategory, TaskStatusRole, TaskStatusRow, UPDATE_TASK_MUTATION,
    default_task_statuses, find_task_status_by_name, resolve_task_status, task_status_for_role,
};

#[expect(clippy::too_many_lines, reason = "split in SIGO-1258")]
pub fn optimistic_task_rows(
    tasks: Vec<TaskRow>,
    statuses: &[TaskStatusRow],
    entries: &[OutboxEntry],
    account_id: &str,
) -> Vec<TaskRow> {
    if entries.is_empty() {
        return tasks;
    }
    let mut rows: HashMap<String, TaskRow> = tasks.into_iter().map(|t| (t.id.clone(), t)).collect();
    let default_status_id = task_status_for_role(statuses, TaskStatusRole::NewTask)
        .map(|s| s.id.clone())
        .or_else(|| {
            let defaults = default_task_statuses();
            task_status_for_role(&defaults, TaskStatusRole::NewTask).map(|s| s.id.clone())
        })
        .unwrap_or_default();

    for entry in entries {
        let mutation = &entry.mutation;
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
                        if let Some(status_id) = position.get("statusId").and_then(Value::as_str) {
                            status_id.clone_into(&mut task.status_id);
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
                        if let Some(owner) = position.get("ownerId") {
                            task.owner_id = owner.as_str().map(ToOwned::to_owned);
                            task.updated_at = entry.queued_at;
                        }
                        if let Some(project) = position.get("projectId") {
                            task.project_id = project.as_str().map(ToOwned::to_owned);
                            task.updated_at = entry.queued_at;
                        }
                        if let Some(removes) =
                            position.get("removeLabelIds").and_then(Value::as_array)
                        {
                            task.label_ids.retain(|id| {
                                !removes
                                    .iter()
                                    .any(|value| value.as_str() == Some(id.as_str()))
                            });
                            task.updated_at = entry.queued_at;
                        }
                        if let Some(adds) = position.get("addLabelIds").and_then(Value::as_array) {
                            for label in adds.iter().filter_map(Value::as_str) {
                                if !task.label_ids.iter().any(|id| id == label) {
                                    task.label_ids.push(label.to_owned());
                                }
                            }
                            task.label_ids.sort();
                            task.updated_at = entry.queued_at;
                        }
                    }
                }
                let project_moves: Vec<(String, Option<String>)> = rows
                    .values()
                    .filter(|task| task.parent_task_id.is_some())
                    .map(|task| {
                        (
                            task.id.clone(),
                            effective_task_project_id(task, |id| rows.get(id).cloned()),
                        )
                    })
                    .collect();
                for (id, project_id) in project_moves {
                    if let Some(task) = rows.get_mut(&id) {
                        task.project_id = project_id;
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
                operation_id: String,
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
                let snapshot: Vec<TaskRow> = rows.values().cloned().collect();
                let patches = preview_task_move(&snapshot, &mv, entry.queued_at);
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
                        if let Some(updated_at) = patch.updated_at {
                            task.updated_at = updated_at;
                        }
                    }
                }
            }
            continue;
        }
        if mutation.mutation_type != CREATE_TASK_MUTATION
            && mutation.mutation_type != UPDATE_TASK_MUTATION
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
        let Some(id) = obj.get("id").and_then(Value::as_str) else {
            continue;
        };
        if mutation.mutation_type == CREATE_TASK_MUTATION {
            if !rows.contains_key(id) {
                let title = obj
                    .get("title")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_owned();
                let status_id = obj
                    .get("statusId")
                    .and_then(Value::as_str)
                    .unwrap_or(default_status_id.as_str())
                    .to_owned();
                let priority = obj
                    .get("priority")
                    .and_then(Value::as_str)
                    .and_then(TaskPriority::parse)
                    .unwrap_or(TaskPriority::None);
                let owner_id = obj
                    .get("ownerId")
                    .and_then(Value::as_str)
                    .map(ToOwned::to_owned);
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
                let parent_task_id = obj
                    .get("parentTaskId")
                    .and_then(Value::as_str)
                    .map(ToOwned::to_owned);
                let before_task_id = obj.get("beforeTaskId").and_then(Value::as_str);
                let sub_task_order_key = match parent_task_id.as_deref() {
                    None => None,
                    Some(pid) => {
                        let empty = HashSet::new();
                        let sibs = task_siblings(rows.values(), pid, &empty);
                        order_task_insertion(&sibs, 1, before_task_id)
                            .or_else(|| order_task_insertion(&sibs, 1, None))
                            .and_then(|mut keys| keys.pop())
                    }
                };
                let project_id = match parent_task_id.as_deref() {
                    None => obj
                        .get("projectId")
                        .and_then(Value::as_str)
                        .map(ToOwned::to_owned),
                    Some(pid) => rows.get(pid).and_then(|parent| parent.project_id.clone()),
                };
                let first = rows
                    .values()
                    .filter(|task| task.deleted_at.is_none())
                    .map(|task| task.manual_order_key.as_str())
                    .min();
                let manual_order_key = leading_manual_order_key(first);
                rows.insert(
                    id.to_owned(),
                    TaskRow {
                        id: id.to_owned(),
                        number: None,
                        identifier: None,
                        title,
                        status_id,
                        priority,
                        owner_id,
                        due_date,
                        description_markdown,
                        description_source,
                        project_id,
                        parent_task_id,
                        sub_task_order_key,
                        manual_order_key,
                        label_ids: obj
                            .get("labelIds")
                            .and_then(Value::as_array)
                            .map(|ids| {
                                ids.iter()
                                    .filter_map(Value::as_str)
                                    .map(ToOwned::to_owned)
                                    .collect()
                            })
                            .unwrap_or_default(),
                        created_by: account_id.to_owned(),
                        created_at: entry.queued_at,
                        updated_at: entry.queued_at,
                        deleted_at: None,
                        deleted_by: None,
                    },
                );
            }
        } else if let Some(current) = rows.get_mut(id)
            && current.deleted_at.is_none()
        {
            if let Some(title) = obj.get("title").and_then(Value::as_str) {
                title.clone_into(&mut current.title);
            }
            if let Some(status_id) = obj.get("statusId").and_then(Value::as_str) {
                status_id.clone_into(&mut current.status_id);
            }
            if let Some(priority) = obj
                .get("priority")
                .and_then(Value::as_str)
                .and_then(TaskPriority::parse)
            {
                current.priority = priority;
            }
            if let Some(owner_val) = obj.get("ownerId") {
                current.owner_id = owner_val.as_str().map(ToOwned::to_owned);
            }
            if let Some(due_val) = obj.get("dueDate") {
                current.due_date = due_val.as_str().map(ToOwned::to_owned);
            }
            if let Some(proj_val) = obj.get("projectId") {
                current.project_id = proj_val.as_str().map(ToOwned::to_owned);
            }
            current.updated_at = entry.queued_at;
        }
    }

    rows.into_values().collect()
}

/// Applies optimistic comment overlay (matches `optimisticTaskComments`).
pub fn optimistic_task_comments(
    comments: Vec<TaskComment>,
    entries: &[OutboxEntry],
    task_id: &str,
    account_id: &str,
) -> Vec<TaskComment> {
    let mut order: Vec<String> = Vec::with_capacity(comments.len());
    let mut rows: HashMap<String, TaskComment> = HashMap::with_capacity(comments.len());
    for comment in comments {
        order.push(comment.id.clone());
        rows.insert(comment.id.clone(), comment);
    }
    for entry in entries {
        let mutation = &entry.mutation;
        if mutation.mutation_type != COMMENT_TASK_MUTATION {
            continue;
        }
        let Some(obj) = mutation.payload.as_object() else {
            continue;
        };
        if obj.get("taskId").and_then(Value::as_str) != Some(task_id) {
            continue;
        }
        let Some(id) = obj.get("id").and_then(Value::as_str) else {
            continue;
        };
        if let Some(ref result) = entry.result
            && let Some(comment_val) = result.get("comment")
            && let Ok(confirmed) = serde_json::from_value::<TaskComment>(comment_val.clone())
        {
            if !rows.contains_key(&confirmed.id) {
                order.push(confirmed.id.clone());
            }
            rows.insert(confirmed.id.clone(), confirmed);
            continue;
        }
        if !rows.contains_key(id) {
            let body = obj
                .get("body")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_owned();
            order.push(id.to_owned());
            rows.insert(
                id.to_owned(),
                TaskComment {
                    id: id.to_owned(),
                    task_id: task_id.to_owned(),
                    body,
                    author_id: account_id.to_owned(),
                    created_at: entry.queued_at,
                },
            );
        }
    }
    order
        .into_iter()
        .filter_map(|id| rows.remove(&id))
        .collect()
}

/// Resolves effective project ID walking parent tasks while guarding cycles (`effectiveTaskProjectId`).
pub fn effective_task_project_id<F>(task: &TaskRow, mut find_parent: F) -> Option<String>
where
    F: FnMut(&str) -> Option<TaskRow>,
{
    let mut visited = HashSet::new();
    let mut current = task.clone();
    loop {
        if !visited.insert(current.id.clone()) {
            return None;
        }
        let Some(ref parent_id) = current.parent_task_id else {
            return current.project_id;
        };
        match find_parent(parent_id) {
            Some(parent) => current = parent,
            None => return current.project_id,
        }
    }
}

/// Filters, searches, groups by status category, and sorts Tasks identically to `selectTaskRows`.
pub fn select_task_rows(
    tasks: Vec<TaskRow>,
    statuses: &[TaskStatusRow],
    filters: &TaskFilters,
    account_id: &str,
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

    let owner_filter: Option<Option<&str>> = filters.owner.as_deref().map(|raw| {
        if raw == "me" {
            Some(account_id)
        } else if raw == "unassigned" {
            None
        } else {
            Some(raw)
        }
    });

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
        if let Some(expected_owner) = owner_filter
            && task.owner_id.as_deref() != expected_owner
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
