use sigo_types::id::TaskId;
use sigo_types::id::WorkspaceId;
use std::collections::HashMap;

use rusqlite::{OptionalExtension, params};
use serde_json::Value;
use sigo_store::StoreError;
use sigo_types::delivery::DELIVER_TASK_MUTATION;

use super::helpers::{
    parse_replica_task, read_all_tasks, read_task_checkpoint, read_task_comment_threads,
    read_task_deliveries, read_task_labels, read_task_relations, read_task_statuses,
    read_workspace_tx,
};
use super::outbox::{is_receipt_revoked, read_mutation_overlay};
use super::projects::read_projected_project_rows;
use crate::comments::optimistic_task_comment_threads;
use crate::deliveries::{TaskDeliveryState, optimistic_deliveries};
use crate::model::{ReadContentError, TaskListSnapshot, TaskViewSnapshot};
use crate::mutations::{CacheInfo, MutationOutcome, OutboxEntry, ReplicaMutation, TaskFilters};
use crate::optimistic::{effective_task_placement, optimistic_task_rows};
use crate::projects::{DELETE_OUTCOME_MUTATION, WorkspaceProject};
use crate::relations::{TaskRelationEntry, TaskRelationRow, optimistic_relations};
use crate::store::WorkspaceReplicaStore;
use crate::task_graph::TaskGraph;
use crate::task_list::{TaskListing, TaskTable};
use crate::types::{
    CHANGE_TASK_RELATIONS_MUTATION, CREATE_MANY_TASKS_MUTATION, CREATE_TASK_MUTATION,
    MOVE_TASK_MUTATION, TASKS_COLLECTION, TaskRow, TaskStatusRow, UPDATE_TASK_MUTATION,
    WorkspaceReplicaScope, default_task_statuses, resolve_task_status,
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
                    && !matches!(code.as_str(), "unconfirmed" | "paused")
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
                                "Its Assignee ended it on the page of the Task."
                            }
                            _ => "The Task was reassigned.",
                        },
                    };
                Ok(crate::WorkCheck::Ended(reason.into()))
            })
            .await
    }

    /// The number of the revision that waits for a review, when `mutation` is an agent that would close
    /// its Task as completed. The Service refuses it too; this says so at once, also offline.
    pub(crate) async fn review_in_the_way(
        &self,
        scope: &WorkspaceReplicaScope,
        workspace: &WorkspaceId,
        mutation: &ReplicaMutation,
    ) -> Result<Option<u32>, StoreError> {
        let field = |name| mutation.payload.get(name).and_then(Value::as_str);
        let (Some(task), Some(status), Some(_), UPDATE_TASK_MUTATION) = (
            field("id").and_then(|id| id.parse::<TaskId>().ok()),
            field("statusId").and_then(|id| id.parse().ok()),
            field("via"),
            mutation.mutation_type.as_str(),
        ) else {
            return Ok(None);
        };
        let view = self
            .read_task_view(scope, workspace, None, Some(&task))
            .await?;
        let waits = view.ok().and_then(|view| view.task.delivery);
        let Some(delivery) = waits.filter(|it| it.state == TaskDeliveryState::Open) else {
            return Ok(None);
        };
        let key = scope.scope_key();
        let workspace = workspace.clone();
        let statuses = self
            .backend
            .read(move |conn| read_task_statuses(conn, &key, &workspace))
            .await?;
        let closes = resolve_task_status(&status, &statuses)
            .is_some_and(|it| it.category == crate::TaskStatusCategory::Completed);
        Ok(closes.then_some(delivery.revision))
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
                let cache = CacheInfo::stored(synced_at, now_ms);
                let overlay = read_mutation_overlay(conn, &scope_id, &workspace, seq)?;
                let statuses = read_task_statuses(conn, &scope_id, &workspace_id)?;
                let raw_tasks = read_all_tasks(conn, &scope_id, &workspace)?;
                let relations = read_task_relations(conn, &scope_id, &workspace_id)?;
                let mut table = TaskTable {
                    tasks: optimistic_task_rows(raw_tasks, &statuses, &overlay, &account_id),
                    relations: optimistic_relations(relations, &overlay, &account_id),
                    labels: read_task_labels(conn, &scope_id, &workspace_id)?,
                    statuses,
                };
                let TaskListing {
                    tasks,
                    description_count,
                    relations,
                } = table.list(&filters, &account_id);
                Ok(Ok(TaskListSnapshot {
                    workspace,
                    tasks,
                    description_count,
                    relations,
                    statuses: table.statuses,
                    labels: table.labels,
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
                let cache = CacheInfo::stored(synced_at, now_ms);
                let overlay = read_mutation_overlay(conn, &scope_id, &workspace, seq)?;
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

                let needs_tree = overlay.iter().any(|entry| {
                    entry.mutation.payload.get("parentTaskId").is_some()
                        || matches!(
                            entry.mutation.mutation_type.as_str(),
                            DELETE_OUTCOME_MUTATION
                                | MOVE_TASK_MUTATION
                                | CREATE_TASK_MUTATION
                                | CREATE_MANY_TASKS_MUTATION
                                | CHANGE_TASK_RELATIONS_MUTATION
                                | "tasks.manualOrder"
                                | "tasks.boardMove"
                                | DELIVER_TASK_MUTATION
                        )
                });
                let tree: Option<HashMap<TaskId, TaskRow>> = if needs_tree {
                    let all_tasks = read_all_tasks(conn, &scope_id, &workspace)?;
                    let projected =
                        optimistic_task_rows(all_tasks, &statuses, &overlay, &account_id);
                    Some(projected.into_iter().map(|t| (t.id.clone(), t)).collect())
                } else {
                    None
                };
                let target_id = base
                    .as_ref()
                    .map(|task| task.id.clone())
                    .or_else(|| task_id.clone())
                    .or_else(|| {
                        // Created here a moment ago: it has its number, and the replica not its row.
                        let created = tree.as_ref()?.values();
                        let mut created = created.filter(|task| task.number.is_some());
                        created
                            .find(|task| task.number == number)
                            .map(|task| task.id.clone())
                    });
                let Some(target_id) = target_id else {
                    return Ok(Err(ReadContentError::TaskNotFound));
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

                let find_task = |id: &TaskId| {
                    let raw: Option<String> = conn
                        .query_row(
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
                        .optional()
                        .ok()
                        .flatten();
                    let stored = raw.and_then(|raw| parse_replica_task(&workspace, &raw).ok());
                    project_one(id, stored)
                };
                let (project_id, outcome_id) = effective_task_placement(&task, find_task);
                task.outcome_id = outcome_id;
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

                let comment_threads = optimistic_task_comment_threads(
                    read_task_comment_threads(conn, &scope_id, &workspace_id, &task.id)?,
                    &overlay,
                    &task.id,
                    &account_id,
                );
                let status = resolve_task_status(&task.status_id, &statuses).cloned();
                let relations = optimistic_relations(
                    read_task_relations(conn, &scope_id, &workspace_id)?,
                    &overlay,
                    &account_id,
                );
                let relations = related_tasks(&task, &statuses, &relations, find_task);

                let deliveries = optimistic_deliveries(
                    read_task_deliveries(conn, &scope_id, &workspace_id, &task.id)?,
                    &overlay,
                    &task.id,
                    &account_id,
                );

                Ok(Ok(TaskViewSnapshot {
                    relations,
                    deliveries,
                    workspace,
                    task,
                    status,
                    comment_threads,
                    project,
                    content_trust: "untrusted".to_owned(),
                    cache,
                }))
            })
            .await
    }
}

/// The relations of `task`, with only the Tasks that they and the rule about blockers need.
fn related_tasks(
    task: &TaskRow,
    statuses: &[TaskStatusRow],
    relations: &[TaskRelationRow],
    find: impl Fn(&TaskId) -> Option<TaskRow>,
) -> Vec<TaskRelationEntry> {
    let mut pending: Vec<TaskId> = relations
        .iter()
        .map(|row| &row.relation)
        .filter(|it| it.task_id == task.id || it.related_task_id == task.id)
        .flat_map(|it| [it.task_id.clone(), it.related_task_id.clone()])
        .collect();
    if pending.is_empty() {
        return Vec::new();
    }
    let mut needed: HashMap<TaskId, TaskRow> = HashMap::from([(task.id.clone(), task.clone())]);
    pending.extend(task.parent_task_id.clone());
    // Which top-level Task they are under decides when a delivered blocker lets go.
    while let Some(id) = pending.pop() {
        if needed.contains_key(&id) {
            continue;
        }
        if let Some(found) = find(&id) {
            pending.extend(found.parent_task_id.clone());
            needed.insert(id, found);
        }
    }
    let defaults;
    let statuses = if statuses.is_empty() {
        defaults = default_task_statuses();
        &defaults
    } else {
        statuses
    };
    TaskGraph::new(needed.values(), statuses, relations).entries(&task.id)
}
