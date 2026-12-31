use crate::comments::{
    TaskComment, TaskCommentThread, TaskCommentThreadView, group_task_comment_threads,
};
use crate::deliveries::TaskDelivery;
use crate::mutations::{ReplicaChange, WorkspaceSyncMetadata};
use crate::relations::TaskRelationRow;
use crate::store::invalid_data;
use crate::types::WorkspaceScopeKey;
use crate::types::{
    TASK_LABELS_COLLECTION, TASK_RELATIONS_COLLECTION, TASK_STATUSES_COLLECTION, TASKS_COLLECTION,
    TaskLabel, TaskRow, TaskStatusRow, format_task_identifier,
};
use rusqlite::{Connection, OptionalExtension, params};
use sigo_service_client::{Workspace, WorkspaceRole};
use sigo_store::StoreError;
use sigo_types::id::TaskId;
use sigo_types::id::WorkspaceId;
use std::collections::HashMap;

pub(super) fn read_workspace_tx(
    conn: &Connection,
    scope_id: &WorkspaceScopeKey,
    workspace_id: &WorkspaceId,
) -> Result<Option<Workspace>, StoreError> {
    let raw: Option<String> = conn
        .query_row(
            "SELECT data FROM replica_workspaces WHERE scope_id = ?1 AND id = ?2",
            params![scope_id, workspace_id.as_str()],
            |r| r.get(0),
        )
        .optional()?;
    match raw {
        Some(text) => {
            let ws: Workspace = serde_json::from_str(&text)
                .map_err(|err| invalid_data(format!("invalid workspace row: {err}")))?;
            Ok(Some(ws))
        }
        None => Ok(None),
    }
}

pub(super) fn remove_workspace_tx(
    conn: &Connection,
    scope_id: &WorkspaceScopeKey,
    workspace_id: &WorkspaceId,
) -> Result<bool, StoreError> {
    let removed = conn.execute(
        "DELETE FROM replica_workspaces WHERE scope_id = ?1 AND id = ?2",
        params![scope_id, workspace_id.as_str()],
    )?;
    conn.execute(
        "UPDATE replica_scopes SET default_id = NULL WHERE id = ?1 AND default_id = ?2",
        params![scope_id, workspace_id.as_str()],
    )?;
    Ok(removed > 0)
}

pub(super) fn update_workspace_metadata(
    conn: &Connection,
    scope_id: &WorkspaceScopeKey,
    workspace: &Workspace,
    metadata: &WorkspaceSyncMetadata,
) -> Result<(), StoreError> {
    let mut updated = workspace.clone();
    updated.key.clone_from(&metadata.key);
    updated.role = metadata.role;
    updated.can_invite = metadata.role == WorkspaceRole::Owner
        || (metadata.role == WorkspaceRole::Member && updated.members_can_invite);
    let data = serde_json::to_string(&updated)
        .map_err(|err| invalid_data(format!("serialize workspace: {err}")))?;
    conn.execute(
        "UPDATE replica_workspaces SET data = ?1 WHERE scope_id = ?2 AND id = ?3",
        params![data, scope_id, workspace.id.as_str()],
    )?;
    Ok(())
}

pub(super) fn read_task_checkpoint(
    conn: &Connection,
    scope_id: &WorkspaceScopeKey,
    workspace_id: &WorkspaceId,
) -> Result<Option<(i64, i64)>, StoreError> {
    conn.query_row(
        "SELECT seq, synced_at FROM replica_sync WHERE scope_id = ?1 AND workspace_id = ?2",
        params![scope_id, workspace_id.as_str()],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )
    .optional()
    .map_err(StoreError::from)
}

/// The cursor of a replica that holds everything. `None` for one that needs a snapshot.
pub(super) fn read_whole_checkpoint(
    conn: &Connection,
    scope_id: &WorkspaceScopeKey,
    workspace_id: &WorkspaceId,
) -> Result<Option<i64>, StoreError> {
    conn.query_row(
        "SELECT seq FROM replica_sync
         WHERE scope_id = ?1 AND workspace_id = ?2 AND needs_content_snapshot = 0",
        params![scope_id, workspace_id.as_str()],
        |r| r.get(0),
    )
    .optional()
    .map_err(StoreError::from)
}

pub(super) fn write_task_checkpoint(
    conn: &Connection,
    scope_id: &WorkspaceScopeKey,
    workspace_id: &WorkspaceId,
    seq: i64,
    now_ms: i64,
) -> Result<(), StoreError> {
    conn.execute(
        "INSERT INTO replica_sync (scope_id, workspace_id, seq, synced_at) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT (scope_id, workspace_id) DO UPDATE
           SET seq = excluded.seq, synced_at = excluded.synced_at",
        params![scope_id, workspace_id.as_str(), seq, now_ms],
    )?;
    Ok(())
}

pub(super) fn apply_replica_change_tx(
    conn: &Connection,
    scope_id: &WorkspaceScopeKey,
    workspace_id: &WorkspaceId,
    change: &ReplicaChange,
) -> Result<(), StoreError> {
    match change {
        ReplicaChange::Upsert(entity) => {
            conn.execute(
                "INSERT INTO replica_entities (scope_id, workspace_id, collection, id, number, data)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                 ON CONFLICT (scope_id, workspace_id, collection, id) DO UPDATE
                   SET number = excluded.number, data = excluded.data",
                params![
                    scope_id,
                    workspace_id.as_str(),
                    entity.collection,
                    entity.id,
                    entity.number,
                    entity.data_json,
                ],
            )?;
        }
        ReplicaChange::Delete { collection, id } => {
            conn.execute(
                "DELETE FROM replica_entities
                 WHERE scope_id = ?1 AND workspace_id = ?2 AND collection = ?3 AND id = ?4",
                params![scope_id, workspace_id.as_str(), collection, id],
            )?;
        }
    }
    Ok(())
}

pub(super) fn parse_replica_task(workspace: &Workspace, raw: &str) -> Result<TaskRow, StoreError> {
    let mut task: TaskRow = serde_json::from_str(raw)
        .map_err(|err| invalid_data(format!("invalid task row: {err}")))?;
    task.identifier = task
        .number
        .map(|num| format_task_identifier(&workspace.key, num));
    Ok(task)
}

pub(super) fn read_task_labels(
    conn: &Connection,
    scope_id: &WorkspaceScopeKey,
    workspace_id: &WorkspaceId,
) -> Result<Vec<TaskLabel>, StoreError> {
    let mut stmt = conn.prepare(
        "SELECT data FROM replica_entities
         WHERE scope_id = ?1 AND workspace_id = ?2 AND collection = ?3",
    )?;
    let rows = stmt.query_map(
        params![scope_id, workspace_id.as_str(), TASK_LABELS_COLLECTION],
        |r| r.get::<_, String>(0),
    )?;
    let mut labels = Vec::new();
    for raw in rows {
        let label: TaskLabel = serde_json::from_str(&raw?)
            .map_err(|err| invalid_data(format!("invalid task label: {err}")))?;
        // The name of a merged one leads to the label it went into.
        if label.is_live() || label.merged_into_id.is_some() {
            labels.push(label);
        }
    }
    Ok(labels)
}

pub(super) fn read_task_relations(
    conn: &Connection,
    scope_id: &WorkspaceScopeKey,
    workspace_id: &WorkspaceId,
) -> Result<Vec<TaskRelationRow>, StoreError> {
    let mut stmt = conn.prepare(
        "SELECT data FROM replica_entities
         WHERE scope_id = ?1 AND workspace_id = ?2 AND collection = ?3",
    )?;
    let rows = stmt.query_map(
        params![scope_id, workspace_id.as_str(), TASK_RELATIONS_COLLECTION],
        |r| r.get::<_, String>(0),
    )?;
    let mut relations: Vec<TaskRelationRow> = rows
        .map(|raw| {
            serde_json::from_str(&raw?)
                .map_err(|err| invalid_data(format!("invalid task relation: {err}")))
        })
        .collect::<Result<_, StoreError>>()?;
    relations.sort_by(|a, b| (a.created_at, &a.id).cmp(&(b.created_at, &b.id)));
    Ok(relations)
}

pub(super) fn read_task_deliveries(
    conn: &Connection,
    scope_id: &WorkspaceScopeKey,
    workspace_id: &WorkspaceId,
    task: &TaskId,
) -> Result<Vec<TaskDelivery>, StoreError> {
    // The literal lets SQLite use `replica_deliveries_by_task`.
    let mut stmt = conn.prepare(
        "SELECT data FROM replica_entities
         WHERE scope_id = ?1 AND workspace_id = ?2 AND collection = 'task_deliveries'
           AND json_extract(data, '$.taskId') = ?3",
    )?;
    let rows = stmt.query_map(
        params![scope_id, workspace_id.as_str(), task.as_str()],
        |row| row.get::<_, String>(0),
    )?;
    rows.map(|raw| {
        serde_json::from_str(&raw?)
            .map_err(|err| invalid_data(format!("invalid task delivery: {err}")))
    })
    .collect()
}

pub(super) fn read_task_statuses(
    conn: &Connection,
    scope_id: &WorkspaceScopeKey,
    workspace_id: &WorkspaceId,
) -> Result<Vec<TaskStatusRow>, StoreError> {
    let mut stmt = conn.prepare(
        "SELECT data FROM replica_entities
         WHERE scope_id = ?1 AND workspace_id = ?2 AND collection = ?3",
    )?;
    let rows = stmt.query_map(
        params![scope_id, workspace_id.as_str(), TASK_STATUSES_COLLECTION],
        |r| r.get::<_, String>(0),
    )?;
    let mut statuses = Vec::new();
    for raw in rows {
        let text = raw?;
        let status: TaskStatusRow = serde_json::from_str(&text)
            .map_err(|err| invalid_data(format!("invalid status row: {err}")))?;
        statuses.push(status);
    }
    Ok(statuses)
}

pub(super) fn read_all_tasks(
    conn: &Connection,
    scope_id: &WorkspaceScopeKey,
    workspace: &Workspace,
) -> Result<Vec<TaskRow>, StoreError> {
    let mut stmt = conn.prepare(
        "SELECT data FROM replica_entities
         WHERE scope_id = ?1 AND workspace_id = ?2 AND collection = ?3",
    )?;
    let rows = stmt.query_map(
        params![scope_id, workspace.id.as_str(), TASKS_COLLECTION],
        |r| r.get::<_, String>(0),
    )?;
    let mut tasks = Vec::new();
    for raw in rows {
        let text = raw?;
        tasks.push(parse_replica_task(workspace, &text)?);
    }
    Ok(tasks)
}

/// Reads the discussion of one Task through the partial indexes of migration 10, whose collection
/// names have to be literals here.
pub(super) fn read_task_comment_threads(
    conn: &Connection,
    scope_id: &WorkspaceScopeKey,
    workspace_id: &WorkspaceId,
    task_id: &TaskId,
) -> Result<Vec<TaskCommentThreadView>, StoreError> {
    fn rows<T: serde::de::DeserializeOwned>(
        conn: &Connection,
        sql: &str,
        params: impl rusqlite::Params,
    ) -> Result<Vec<T>, StoreError> {
        conn.prepare(sql)?
            .query_map(params, |row| row.get::<_, String>(0))?
            .map(|raw| {
                serde_json::from_str(&raw?)
                    .map_err(|err| invalid_data(format!("invalid comment row: {err}")))
            })
            .collect()
    }
    let threads: Vec<TaskCommentThread> = rows(
        conn,
        "SELECT data FROM replica_entities
         WHERE scope_id = ?1 AND workspace_id = ?2 AND collection = 'comment_threads'
           AND json_extract(data, '$.subject.kind') = 'task' AND json_extract(data, '$.subject.id') = ?3",
        params![scope_id, workspace_id.as_str(), task_id.as_str()],
    )?;
    let mut comments: Vec<TaskComment> = Vec::new();
    for thread in &threads {
        comments.extend(rows::<TaskComment>(
            conn,
            "SELECT data FROM replica_entities
             WHERE scope_id = ?1 AND workspace_id = ?2 AND collection = 'comments'
               AND json_extract(data, '$.threadId') = ?3",
            params![scope_id, workspace_id.as_str(), thread.id.as_str()],
        )?);
    }
    Ok(group_task_comment_threads(threads, comments))
}

pub(super) fn load_cached_task(
    conn: &Connection,
    scope_id: &WorkspaceScopeKey,
    workspace: &Workspace,
    cache: &mut HashMap<TaskId, Option<TaskRow>>,
    task_id: &TaskId,
) -> Option<TaskRow> {
    if let Some(cached) = cache.get(task_id) {
        return cached.clone();
    }
    let raw: Option<String> = conn
        .query_row(
            "SELECT data FROM replica_entities
             WHERE scope_id = ?1 AND workspace_id = ?2 AND collection = ?3 AND id = ?4",
            params![
                scope_id,
                workspace.id.as_str(),
                TASKS_COLLECTION,
                task_id.as_str()
            ],
            |r| r.get(0),
        )
        .optional()
        .ok()
        .flatten();
    let parsed = raw.and_then(|text| parse_replica_task(workspace, &text).ok());
    cache.insert(task_id.to_owned(), parsed.clone());
    parsed
}
