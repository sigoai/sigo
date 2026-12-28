use sigo_types::id::TaskId;
use sigo_types::id::WorkspaceId;
use std::collections::HashMap;

use rusqlite::{OptionalExtension, params};
use serde_json::Value;
use sigo_service_client::WorkspaceRole;
use sigo_store::StoreError;
use sigo_types::time::UnixMs;

use super::helpers::{
    parse_replica_task, read_all_tasks, read_task_checkpoint, read_task_comments, read_task_labels,
    read_task_statuses, read_workspace_tx,
};
use super::outbox::{is_receipt_revoked, read_mutation_overlay};
use super::projects::read_projected_project_rows;
use crate::model::{ReadContentError, TaskListSnapshot, TaskViewSnapshot};
use crate::mutations::{CacheInfo, MutationOutcome, OutboxEntry, TaskFilters};
use crate::optimistic::{
    effective_task_project_id, optimistic_task_comments, optimistic_task_rows, select_task_rows,
};
use crate::projects::WorkspaceProject;
use crate::store::WorkspaceReplicaStore;
use crate::types::{
    CREATE_TASK_MUTATION, MOVE_TASK_MUTATION, TASKS_COLLECTION, TaskRow, WorkspaceReplicaScope,
    resolve_task_status,
};

pub(super) const START_REFUSED: &str = "The Service refused this start.";

impl WorkspaceReplicaStore {
    /// Read the receipt and authoritative Task in one snapshot. Optimistic edits and
    /// a replica behind the start acknowledgement cannot revoke an Attempt.
    pub async fn check_work(
        &self,
        scope: &WorkspaceReplicaScope,
        workspace: &WorkspaceId,
        task: &TaskId,
        work: &sigo_types::id::WorkspaceMutationId,
    ) -> Result<crate::WorkCheck, StoreError> {
        let key = scope.scope_key();
        let account = scope.account_id.clone();
        let receipt = scope.receipt_id.clone();
        let workspace = workspace.clone();
        let task = task.clone();
        let work = work.clone();
        self.backend
            .read(move |conn| {
                if is_receipt_revoked(conn, &key, receipt.as_ref())? {
                    return Ok(crate::WorkCheck::Pending);
                }
                if let Some(reason) = super::outbox::rejected_start(conn, &key, &workspace, &work)?
                {
                    return Ok(crate::WorkCheck::Rejected(reason));
                }
                let outcome = super::outbox::read_outcome(conn, &key, &workspace, &work)?;
                if let Some(MutationOutcome::Rejected { code, message }) = &outcome
                    && code != "unconfirmed"
                {
                    return Ok(crate::WorkCheck::Rejected(
                        message.clone().unwrap_or_else(|| START_REFUSED.into()),
                    ));
                }
                let Some((seq, _)) = read_task_checkpoint(conn, &key, &workspace)? else {
                    return Ok(crate::WorkCheck::Pending);
                };
                match outcome {
                    Some(MutationOutcome::Confirmed { seq: ack, .. }) if ack <= seq => (),
                    // A confirmed receipt can be pruned only once its sequence is applied.
                    None => (),
                    _ => return Ok(crate::WorkCheck::Pending),
                }
                let Some(ws) = read_workspace_tx(conn, &key, &workspace)? else {
                    return Ok(crate::WorkCheck::Pending);
                };
                let raw: Option<String> = conn.query_row(
                    "SELECT data FROM replica_entities WHERE scope_id = ?1 AND workspace_id = ?2
                     AND collection = ?3 AND id = ?4",
                    params![key, workspace.as_str(), TASKS_COLLECTION, task.as_str()],
                    |row| row.get(0),
                ).optional()?;
                let row = raw.map(|raw| parse_replica_task(&ws, &raw)).transpose()?;
                let Some(row) = row.filter(|row| row.deleted_at.is_none()) else {
                    return Ok(crate::WorkCheck::Ended("The Task was deleted.".into()));
                };
                if let Some(active) = row.work {
                    return Ok(if active.id == work {
                        crate::WorkCheck::Active
                    } else {
                        crate::WorkCheck::Ended(format!(
                            "This Task is already being worked on {}.",
                            active.environment_name
                        ))
                    });
                }
                let statuses = read_task_statuses(conn, &key, &workspace)?;
                let reason =
                    match resolve_task_status(&row.status_id, &statuses).map(|s| s.category) {
                        Some(crate::TaskStatusCategory::Completed) => "The Task was closed.",
                        Some(crate::TaskStatusCategory::Canceled) => "The Task was canceled.",
                        _ => match row.assignee {
                            None => "The Task was unassigned.",
                            Some(crate::TaskAssignee::Member { account_id })
                                if account_id == account =>
                            {
                                "This work ended on the Workspace."
                            }
                            _ => "The Task was reassigned.",
                        },
                    };
                Ok(crate::WorkCheck::Ended(reason.into()))
            })
            .await
    }

    pub async fn read_task_list(
        &self,
        scope: &WorkspaceReplicaScope,
        workspace_id: &WorkspaceId,
        filters: &TaskFilters,
    ) -> Result<Result<TaskListSnapshot, ReadContentError>, StoreError> {
        let scope_id = scope.scope_key();
        let receipt_id = scope.receipt_id.clone();
        let account_id = scope.account_id.clone();
        let workspace_id = workspace_id.to_owned();
        let filters = filters.clone();
        let now_ms = self.now_ms();
        self.backend
            .read(move |conn| {
                if is_receipt_revoked(conn, &scope_id, receipt_id.as_ref())? {
                    return Ok(Err(ReadContentError::WorkspaceUnavailable));
                }
                let Some(workspace) = read_workspace_tx(conn, &scope_id, &workspace_id)? else {
                    return Ok(Err(ReadContentError::WorkspaceUnavailable));
                };
                let Some((seq, synced_at)) = read_task_checkpoint(conn, &scope_id, &workspace_id)?
                else {
                    return Ok(Err(ReadContentError::SyncPending));
                };
                let cache = CacheInfo {
                    synced_at: UnixMs(synced_at),
                    age_ms: (now_ms - synced_at).max(0),
                };
                let overlay = if workspace.role == WorkspaceRole::Guest {
                    Vec::new()
                } else {
                    read_mutation_overlay(conn, &scope_id, &workspace_id, seq)?
                };
                let statuses = read_task_statuses(conn, &scope_id, &workspace_id)?;
                let raw_tasks = read_all_tasks(conn, &scope_id, &workspace)?;
                let projected = optimistic_task_rows(raw_tasks, &statuses, &overlay, &account_id);
                let effective_rows = if projected.iter().any(|t| t.parent_task_id.is_some()) {
                    let by_id: HashMap<TaskId, TaskRow> = projected
                        .iter()
                        .map(|t| (t.id.clone(), t.clone()))
                        .collect();
                    let mut rows = Vec::with_capacity(projected.len());
                    for mut task in projected {
                        if task.parent_task_id.is_some() {
                            task.project_id =
                                effective_task_project_id(&task, |id| by_id.get(id).cloned());
                        }
                        rows.push(task);
                    }
                    rows
                } else {
                    projected
                };
                let selected = select_task_rows(effective_rows, &statuses, &filters, &account_id);
                Ok(Ok(TaskListSnapshot {
                    workspace,
                    tasks: selected,
                    statuses,
                    labels: read_task_labels(conn, &scope_id, &workspace_id)?,
                    cache,
                }))
            })
            .await
    }
    pub async fn read_task_view(
        &self,
        scope: &WorkspaceReplicaScope,
        workspace_id: &WorkspaceId,
        number: Option<i64>,
        task_id: Option<&TaskId>,
    ) -> Result<Result<TaskViewSnapshot, ReadContentError>, StoreError> {
        let scope_id = scope.scope_key();
        let receipt_id = scope.receipt_id.clone();
        let account_id = scope.account_id.clone();
        let workspace_id = workspace_id.to_owned();
        let task_id = task_id.map(ToOwned::to_owned);
        let now_ms = self.now_ms();
        self.backend
            .read(move |conn| {
                if is_receipt_revoked(conn, &scope_id, receipt_id.as_ref())? {
                    return Ok(Err(ReadContentError::WorkspaceUnavailable));
                }
                let Some(workspace) = read_workspace_tx(conn, &scope_id, &workspace_id)? else {
                    return Ok(Err(ReadContentError::WorkspaceUnavailable));
                };
                let Some((seq, synced_at)) = read_task_checkpoint(conn, &scope_id, &workspace_id)?
                else {
                    return Ok(Err(ReadContentError::SyncPending));
                };
                let cache = CacheInfo {
                    synced_at: UnixMs(synced_at),
                    age_ms: (now_ms - synced_at).max(0),
                };
                let overlay = if workspace.role == WorkspaceRole::Guest {
                    Vec::new()
                } else {
                    read_mutation_overlay(conn, &scope_id, &workspace_id, seq)?
                };
                let statuses = read_task_statuses(conn, &scope_id, &workspace_id)?;

                let base_raw: Option<String> = if let Some(ref id) = task_id {
                    conn.query_row(
                        "SELECT data FROM replica_entities
                     WHERE scope_id = ?1 AND workspace_id = ?2 AND collection = ?3 AND id = ?4",
                        params![
                            scope_id,
                            workspace.id.as_str(),
                            TASKS_COLLECTION,
                            id.as_str()
                        ],
                        |r| r.get(0),
                    )
                    .optional()?
                } else if let Some(num) = number {
                    conn.query_row(
                        "SELECT data FROM replica_entities
                     WHERE scope_id = ?1 AND workspace_id = ?2 AND collection = ?3 AND number = ?4",
                        params![scope_id, workspace.id.as_str(), TASKS_COLLECTION, num],
                        |r| r.get(0),
                    )
                    .optional()?
                } else {
                    None
                };
                let base = match base_raw {
                    Some(raw) => Some(parse_replica_task(&workspace, &raw)?),
                    None => None,
                };

                let target_id = base
                    .as_ref()
                    .map(|t| t.id.clone())
                    .or_else(|| task_id.clone())
                    .or_else(|| {
                        let target_num = number?;
                        overlay.iter().find_map(|entry| {
                            let res = entry.result.as_ref()?;
                            let confirmed_num =
                                res.pointer("/task/number").and_then(Value::as_i64)?;
                            if confirmed_num == target_num {
                                res.pointer("/task/id")
                                    .and_then(Value::as_str)
                                    .and_then(|id| id.parse().ok())
                            } else {
                                None
                            }
                        })
                    });
                let Some(target_id) = target_id else {
                    return Ok(Err(ReadContentError::TaskNotFound));
                };

                let needs_tree = overlay.iter().any(|entry| {
                    entry.mutation.mutation_type == MOVE_TASK_MUTATION
                        || entry.mutation.payload.get("parentTaskId").is_some()
                        || entry.mutation.mutation_type == CREATE_TASK_MUTATION
                        || entry.mutation.mutation_type == "tasks.manualOrder"
                        || entry.mutation.mutation_type == "tasks.boardMove"
                });
                let tree: Option<HashMap<TaskId, TaskRow>> = if needs_tree {
                    let all_tasks = read_all_tasks(conn, &scope_id, &workspace)?;
                    let projected =
                        optimistic_task_rows(all_tasks, &statuses, &overlay, &account_id);
                    Some(projected.into_iter().map(|t| (t.id.clone(), t)).collect())
                } else {
                    None
                };

                let project_one = |id: &TaskId, current: Option<TaskRow>| -> Option<TaskRow> {
                    if let Some(ref map) = tree {
                        return map.get(id).cloned();
                    }
                    let matching: Vec<OutboxEntry> = overlay
                        .iter()
                        .filter(|entry| {
                            let payload = &entry.mutation.payload;
                            payload
                                .get("id")
                                .or_else(|| payload.get("taskId"))
                                .and_then(Value::as_str)
                                == Some(id.as_str())
                        })
                        .cloned()
                        .collect();
                    let seed = current.into_iter().collect();
                    optimistic_task_rows(seed, &statuses, &matching, &account_id)
                        .into_iter()
                        .next()
                };

                let Some(mut task) = project_one(&target_id, base) else {
                    return Ok(Err(ReadContentError::TaskNotFound));
                };
                if task.deleted_at.is_some() {
                    return Ok(Err(ReadContentError::TaskNotFound));
                }

                let project_id = effective_task_project_id(&task, |parent_id| {
                    let raw: Option<String> = conn
                        .query_row(
                            "SELECT data FROM replica_entities
                         WHERE scope_id = ?1 AND workspace_id = ?2 AND collection = ?3 AND id = ?4",
                            params![
                                scope_id,
                                workspace.id.as_str(),
                                TASKS_COLLECTION,
                                parent_id.as_str()
                            ],
                            |r| r.get(0),
                        )
                        .optional()
                        .ok()
                        .flatten();
                    let parent = raw.and_then(|r| parse_replica_task(&workspace, &r).ok());
                    project_one(parent_id, parent)
                });
                task.project_id.clone_from(&project_id);

                let project = match project_id {
                    Some(ref pid) => read_projected_project_rows(
                        conn,
                        &scope_id,
                        &account_id,
                        &workspace,
                        seq,
                        Some(pid),
                    )?
                    .into_iter()
                    .next()
                    .and_then(WorkspaceProject::into_task_context),
                    None => None,
                };

                let base_comments = read_task_comments(conn, &scope_id, &workspace_id, &task.id)?;
                let comments =
                    optimistic_task_comments(base_comments, &overlay, &task.id, &account_id);
                let status = resolve_task_status(&task.status_id, &statuses).cloned();

                Ok(Ok(TaskViewSnapshot {
                    workspace,
                    task,
                    status,
                    comments,
                    project,
                    content_trust: "untrusted".to_owned(),
                    cache,
                }))
            })
            .await
    }
}
