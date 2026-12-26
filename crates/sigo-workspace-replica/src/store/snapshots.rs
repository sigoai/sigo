use crate::types::WorkspaceScopeKey;
use rusqlite::{TransactionBehavior, params};
use sigo_store::StoreError;
use sigo_types::id::WorkspaceId;

use super::helpers::{
    apply_replica_change_tx, read_task_checkpoint, read_workspace_tx, update_workspace_metadata,
    write_task_checkpoint,
};
use super::outbox::is_receipt_revoked;
use crate::model::SyncResult;
use crate::mutations::{ReplicaChange, ReplicaEntity, WorkspaceSyncMetadata};
use crate::store::WorkspaceReplicaStore;
use crate::types::WorkspaceReplicaScope;

impl WorkspaceReplicaStore {
    /// The HTTP parser is synchronous. Decode rows in the writer transaction,
    /// checking cancellation as we go. A failed parse rolls back the entire batch.
    pub(crate) async fn stage_pull(
        &self,
        scope: &WorkspaceReplicaScope,
        workspace_id: &WorkspaceId,
        response: sigo_service_client::workspaces::StreamedPull,
        cancel: tokio::sync::watch::Receiver<bool>,
    ) -> Result<sigo_service_client::workspaces::StreamedPullHeader, crate::sync::PullOutcome> {
        use crate::sync::{PullOutcome, parse_snapshot_item};
        use sigo_service_client::workspaces::{SnapshotItemError, StreamedPullHeader};

        let scope_id = scope.scope_key();
        let receipt_id = scope.receipt_id.clone();
        let workspace = workspace_id.clone();
        self.backend
            .write(move |conn| {
                let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
                if is_receipt_revoked(&tx, &scope_id, receipt_id.as_ref())?
                    || read_workspace_tx(&tx, &scope_id, &workspace)?.is_none()
                {
                    return Ok(Err(PullOutcome::Unavailable));
                }
                tx.execute(
                "DELETE FROM replica_snapshot_staging WHERE scope_id = ?1 AND workspace_id = ?2",
                params![scope_id, workspace.as_str()],
            )?;
                let mut failure = PullOutcome::Offline;
                let parsed = response.parse(|collection, item| {
                    if *cancel.borrow() {
                        return Err("pull cancelled".into());
                    }
                    if !crate::types::is_replica_collection(collection) {
                        return Ok(());
                    }
                    let entity =
                        parse_snapshot_item(&workspace, collection, item).map_err(|err| {
                            failure = PullOutcome::InvalidRow;
                            SnapshotItemError::from(err.to_string())
                        })?;
                    if let Some(entity) = entity {
                        insert_staging(&tx, &scope_id, &workspace, vec![entity])
                            .map_err(|err| SnapshotItemError::from(err.to_string()))?;
                    }
                    Ok(())
                });
                let Ok(header) = parsed else {
                    return Ok(Err(failure));
                };
                if matches!(header, StreamedPullHeader::Snapshot { .. }) && !*cancel.borrow() {
                    tx.commit()?;
                }
                Ok(Ok(header))
            })
            .await
            .map_err(|_| PullOutcome::Offline)?
    }

    pub async fn begin_snapshot_staging(
        &self,
        scope: &WorkspaceReplicaScope,
        workspace_id: &WorkspaceId,
    ) -> Result<SyncResult, StoreError> {
        let scope_id = scope.scope_key();
        let receipt_id = scope.receipt_id.clone();
        let workspace_id = workspace_id.to_owned();
        self.backend
            .write(move |conn| {
                let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
                if is_receipt_revoked(&tx, &scope_id, receipt_id.as_ref())? {
                    return Ok(SyncResult::Unavailable);
                }
                if read_workspace_tx(&tx, &scope_id, &workspace_id)?.is_none() {
                    return Ok(SyncResult::Unavailable);
                }
                tx.execute(
                "DELETE FROM replica_snapshot_staging WHERE scope_id = ?1 AND workspace_id = ?2",
                params![scope_id, workspace_id.as_str()],
            )?;
                tx.commit()?;
                Ok(SyncResult::Ok)
            })
            .await
    }
    pub async fn stage_snapshot_chunk(
        &self,
        scope: &WorkspaceReplicaScope,
        workspace_id: &WorkspaceId,
        entries: Vec<ReplicaEntity>,
    ) -> Result<SyncResult, StoreError> {
        if entries.is_empty() {
            return Ok(SyncResult::Ok);
        }
        let scope_id = scope.scope_key();
        let receipt_id = scope.receipt_id.clone();
        let workspace_id = workspace_id.to_owned();
        self.backend
            .write(move |conn| {
                let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
                if is_receipt_revoked(&tx, &scope_id, receipt_id.as_ref())? {
                    return Ok(SyncResult::Unavailable);
                }
                if read_workspace_tx(&tx, &scope_id, &workspace_id)?.is_none() {
                    return Ok(SyncResult::Unavailable);
                }
                insert_staging(&tx, &scope_id, &workspace_id, entries)?;
                tx.commit()?;
                Ok(SyncResult::Ok)
            })
            .await
    }
    pub async fn commit_staged_snapshot(
        &self,
        scope: &WorkspaceReplicaScope,
        workspace_id: &WorkspaceId,
        seq: i64,
        metadata: WorkspaceSyncMetadata,
    ) -> Result<SyncResult, StoreError> {
        let scope_id = scope.scope_key();
        let receipt_id = scope.receipt_id.clone();
        let workspace_id = workspace_id.to_owned();
        let now_ms = self.now_ms();
        self.backend
            .write(move |conn| {
                let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
                if is_receipt_revoked(&tx, &scope_id, receipt_id.as_ref())? {
                    return Ok(SyncResult::Unavailable);
                }
                let Some(workspace) = read_workspace_tx(&tx, &scope_id, &workspace_id)? else {
                    return Ok(SyncResult::Unavailable);
                };
                write_task_checkpoint(&tx, &scope_id, &workspace_id, seq, now_ms)?;
                tx.execute(
                    "UPDATE replica_sync SET needs_content_snapshot = 0
                 WHERE scope_id = ?1 AND workspace_id = ?2",
                    params![scope_id, workspace_id.as_str()],
                )?;
                tx.execute(
                    "DELETE FROM replica_entities WHERE scope_id = ?1 AND workspace_id = ?2",
                    params![scope_id, workspace_id.as_str()],
                )?;
                tx.execute(
                "INSERT INTO replica_entities (scope_id, workspace_id, collection, id, number, data)
                 SELECT scope_id, workspace_id, collection, id, number, data
                 FROM replica_snapshot_staging
                 WHERE scope_id = ?1 AND workspace_id = ?2",
                params![scope_id, workspace_id.as_str()],
            )?;
                tx.execute(
                "DELETE FROM replica_snapshot_staging WHERE scope_id = ?1 AND workspace_id = ?2",
                params![scope_id, workspace_id.as_str()],
            )?;
                update_workspace_metadata(&tx, &scope_id, &workspace, &metadata)?;
                tx.commit()?;
                let _ = conn.execute_batch("PRAGMA shrink_memory;");
                Ok(SyncResult::Ok)
            })
            .await
    }
    pub async fn abort_snapshot_staging(
        &self,
        scope: &WorkspaceReplicaScope,
        workspace_id: &WorkspaceId,
    ) -> Result<(), StoreError> {
        let scope_id = scope.scope_key();
        let workspace_id = workspace_id.to_owned();
        self.backend
            .write(move |conn| {
                conn.execute(
                "DELETE FROM replica_snapshot_staging WHERE scope_id = ?1 AND workspace_id = ?2",
                params![scope_id, workspace_id.as_str()],
            )?;
                Ok(())
            })
            .await
    }
    pub async fn apply_snapshot(
        &self,
        scope: &WorkspaceReplicaScope,
        workspace_id: &WorkspaceId,
        seq: i64,
        entries: Vec<ReplicaEntity>,
        metadata: WorkspaceSyncMetadata,
    ) -> Result<SyncResult, StoreError> {
        const CHUNK_SIZE: usize = 250;
        let begin = self.begin_snapshot_staging(scope, workspace_id).await?;
        if begin != SyncResult::Ok {
            return Ok(begin);
        }
        let mut iter = entries.into_iter();
        loop {
            let chunk: Vec<ReplicaEntity> = iter.by_ref().take(CHUNK_SIZE).collect();
            if chunk.is_empty() {
                break;
            }
            let staged = self
                .stage_snapshot_chunk(scope, workspace_id, chunk)
                .await?;
            if staged != SyncResult::Ok {
                let _ = self.abort_snapshot_staging(scope, workspace_id).await;
                return Ok(staged);
            }
        }
        self.commit_staged_snapshot(scope, workspace_id, seq, metadata)
            .await
    }
    pub async fn apply_delta(
        &self,
        scope: &WorkspaceReplicaScope,
        workspace_id: &WorkspaceId,
        seq: i64,
        change: Option<ReplicaChange>,
    ) -> Result<SyncResult, StoreError> {
        let scope_id = scope.scope_key();
        let receipt_id = scope.receipt_id.clone();
        let workspace_id = workspace_id.to_owned();
        let now_ms = self.now_ms();
        self.backend
            .write(move |conn| {
                let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
                if is_receipt_revoked(&tx, &scope_id, receipt_id.as_ref())? {
                    return Ok(SyncResult::Unavailable);
                }
                if read_workspace_tx(&tx, &scope_id, &workspace_id)?.is_none() {
                    return Ok(SyncResult::Unavailable);
                }
                let Some((prev_seq, _)) = read_task_checkpoint(&tx, &scope_id, &workspace_id)?
                else {
                    return Ok(SyncResult::Gap);
                };
                if seq > prev_seq + 1 {
                    return Ok(SyncResult::Gap);
                }
                if seq <= prev_seq {
                    return Ok(SyncResult::Ok);
                }
                if let Some(ch) = change {
                    apply_replica_change_tx(&tx, &scope_id, &workspace_id, &ch)?;
                }
                write_task_checkpoint(&tx, &scope_id, &workspace_id, seq, now_ms)?;
                tx.commit()?;
                Ok(SyncResult::Ok)
            })
            .await
    }
    pub async fn confirm_sync(
        &self,
        scope: &WorkspaceReplicaScope,
        workspace_id: &WorkspaceId,
        metadata: WorkspaceSyncMetadata,
        seq: Option<i64>,
    ) -> Result<SyncResult, StoreError> {
        let scope_id = scope.scope_key();
        let receipt_id = scope.receipt_id.clone();
        let workspace_id = workspace_id.to_owned();
        let now_ms = self.now_ms();
        self.backend
            .write(move |conn| {
                let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
                if is_receipt_revoked(&tx, &scope_id, receipt_id.as_ref())? {
                    return Ok(SyncResult::Unavailable);
                }
                let Some(workspace) = read_workspace_tx(&tx, &scope_id, &workspace_id)? else {
                    return Ok(SyncResult::Unavailable);
                };
                if let Some(expected_seq) = seq {
                    let current = read_task_checkpoint(&tx, &scope_id, &workspace_id)?;
                    if current.map(|(s, _)| s) != Some(expected_seq) {
                        return Ok(SyncResult::Gap);
                    }
                    write_task_checkpoint(&tx, &scope_id, &workspace_id, expected_seq, now_ms)?;
                }
                update_workspace_metadata(&tx, &scope_id, &workspace, &metadata)?;
                tx.commit()?;
                let _ = conn.execute_batch("PRAGMA shrink_memory;");
                Ok(SyncResult::Ok)
            })
            .await
    }
}

fn insert_staging(
    tx: &rusqlite::Transaction<'_>,
    scope_id: &WorkspaceScopeKey,
    workspace_id: &WorkspaceId,
    entries: Vec<ReplicaEntity>,
) -> Result<(), StoreError> {
    let mut stmt = tx.prepare_cached(
                "INSERT INTO replica_snapshot_staging (scope_id, workspace_id, collection, id, number, data)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                 ON CONFLICT (scope_id, workspace_id, collection, id) DO UPDATE
                   SET number = excluded.number, data = excluded.data",
            )?;
    for entry in entries {
        stmt.execute(params![
            scope_id,
            workspace_id.as_str(),
            entry.collection,
            entry.id,
            entry.number,
            entry.data_json,
        ])?;
    }

    Ok(())
}
