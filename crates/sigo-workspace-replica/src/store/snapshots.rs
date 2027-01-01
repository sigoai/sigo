use crate::types::WorkspaceScopeKey;
use rusqlite::{TransactionBehavior, params};
use sigo_store::StoreError;
use sigo_types::id::WorkspaceId;
use tokio_util::sync::CancellationToken;

use super::helpers::{
    apply_replica_change_tx, read_task_checkpoint, read_whole_checkpoint, read_workspace_tx,
    update_workspace_metadata, write_task_checkpoint,
};
use super::outbox::{clear_journal_if, forget_replaced_comments_tx, is_receipt_revoked};
use crate::comments::COMMENTS_COLLECTION;
use crate::model::SyncResult;
use crate::mutations::{ReplicaChange, ReplicaEntity, WorkspaceSyncMetadata};
use crate::store::WorkspaceReplicaStore;
use crate::types::{WorkspaceReplicaScope, is_valid_workspace_key};

impl WorkspaceReplicaStore {
    /// Applies what an HTTP pull returned, except the changes of a delta, which the caller applies.
    ///
    /// A pulled snapshot holds what a first view needs, so the replica stays incomplete until the live
    /// stream has brought everything. Both can run at once: the pull writes in one transaction and
    /// never touches the stream's staging rows, and it leaves the replica alone when that moved on
    /// from `based_on`, the cursor at which the pull began.
    ///
    /// The HTTP parser is synchronous. Decode rows in the writer transaction,
    /// checking cancellation as we go. A failed parse rolls back the entire batch.
    pub(crate) async fn apply_pull(
        &self,
        scope: &WorkspaceReplicaScope,
        workspace_id: &WorkspaceId,
        response: sigo_service_client::StreamedPull,
        based_on: Option<i64>,
        cancel: CancellationToken,
    ) -> Result<sigo_service_client::StreamedPullHeader, crate::sync::PullOutcome> {
        use crate::sync::{PullOutcome, parse_snapshot_item};
        use sigo_service_client::{SnapshotItemError, StreamedPullHeader};

        let generation = self.generation;
        let scope_id = scope.scope_key();
        let receipt_id = scope.receipt_id.clone();
        let workspace_id = workspace_id.clone();
        let now_ms = self.now_ms();
        self.backend
            .write(move |conn| {
                let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
                if !super::recovery::matches_generation(&tx, &scope_id, &workspace_id, generation)?
                    || is_receipt_revoked(&tx, &scope_id, receipt_id.as_ref())?
                {
                    return Ok(Err(PullOutcome::Unavailable));
                }
                let Some(workspace) = read_workspace_tx(&tx, &scope_id, &workspace_id)? else {
                    return Ok(Err(PullOutcome::Unavailable));
                };
                let superseded = read_whole_checkpoint(&tx, &scope_id, &workspace_id)? != based_on;
                let clear = || {
                    write_task_checkpoint(&tx, &scope_id, &workspace_id, 0, now_ms)?;
                    tx.execute(
                        "DELETE FROM replica_entities WHERE scope_id = ?1 AND workspace_id = ?2",
                        params![scope_id, workspace_id.as_str()],
                    )
                    .map_err(StoreError::from)
                };
                let mut cleared = false;
                let mut failure = PullOutcome::Offline;
                let parsed = response.parse(|collection, item| {
                    if cancel.is_cancelled() {
                        return Err("pull cancelled".into());
                    }
                    if superseded || !crate::types::is_replica_collection(collection) {
                        return Ok(());
                    }
                    let entity =
                        parse_snapshot_item(&workspace_id, collection, item).map_err(|err| {
                            failure = PullOutcome::InvalidRow;
                            SnapshotItemError::from(err.to_string())
                        })?;
                    if let Some(entity) = entity {
                        if !cleared {
                            clear().map_err(|err| SnapshotItemError::from(err.to_string()))?;
                            cleared = true;
                        }
                        insert_rows(&tx, INSERT_ENTITY, &scope_id, &workspace_id, vec![entity])
                            .map_err(|err| SnapshotItemError::from(err.to_string()))?;
                    }
                    Ok(())
                });
                let Ok(header) = parsed else {
                    return Ok(Err(failure));
                };
                if let StreamedPullHeader::Snapshot {
                    seq,
                    workspace_key,
                    role,
                } = &header
                {
                    if cancel.is_cancelled() || !is_valid_workspace_key(workspace_key) {
                        return Ok(Err(PullOutcome::Offline));
                    }
                    if !superseded {
                        if !cleared {
                            clear()?;
                        }
                        super::recovery::complete(&tx, &scope_id, &workspace_id)?;
                        write_task_checkpoint(&tx, &scope_id, &workspace_id, *seq, now_ms)?;
                        tx.execute(
                            "UPDATE replica_sync SET needs_content_snapshot = 1
                             WHERE scope_id = ?1 AND workspace_id = ?2",
                            params![scope_id, workspace_id.as_str()],
                        )?;
                        let metadata = WorkspaceSyncMetadata {
                            key: workspace_key.clone(),
                            role: *role,
                        };
                        update_workspace_metadata(&tx, &scope_id, &workspace, &metadata)?;
                        tx.commit()?;
                    }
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
        let generation = self.generation;
        let scope_id = scope.scope_key();
        let receipt_id = scope.receipt_id.clone();
        let workspace_id = workspace_id.to_owned();
        self.backend
            .write(move |conn| {
                let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
                if !super::recovery::matches_generation(&tx, &scope_id, &workspace_id, generation)?
                    || is_receipt_revoked(&tx, &scope_id, receipt_id.as_ref())?
                {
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
        let generation = self.generation;
        let scope_id = scope.scope_key();
        let receipt_id = scope.receipt_id.clone();
        let workspace_id = workspace_id.to_owned();
        self.backend
            .write(move |conn| {
                let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
                if !super::recovery::matches_generation(&tx, &scope_id, &workspace_id, generation)?
                    || is_receipt_revoked(&tx, &scope_id, receipt_id.as_ref())?
                {
                    return Ok(SyncResult::Unavailable);
                }
                if read_workspace_tx(&tx, &scope_id, &workspace_id)?.is_none() {
                    return Ok(SyncResult::Unavailable);
                }
                insert_rows(&tx, INSERT_STAGED, &scope_id, &workspace_id, entries)?;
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
        let generation = self.generation;
        let scope_id = scope.scope_key();
        let receipt_id = scope.receipt_id.clone();
        let workspace_id = workspace_id.to_owned();
        let now_ms = self.now_ms();
        self.backend
            .write(move |conn| {
                let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
                if !super::recovery::matches_generation(&tx, &scope_id, &workspace_id, generation)?
                    || is_receipt_revoked(&tx, &scope_id, receipt_id.as_ref())?
                {
                    return Ok(SyncResult::Unavailable);
                }
                let Some(workspace) = read_workspace_tx(&tx, &scope_id, &workspace_id)? else {
                    return Ok(SyncResult::Unavailable);
                };
                super::recovery::complete(&tx, &scope_id, &workspace_id)?;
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
                let forgotten = forget_replaced_comments_tx(&tx, &scope_id, &workspace_id, now_ms)?;
                tx.commit()?;
                clear_journal_if(conn, forgotten);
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
        let generation = self.generation;
        let scope_id = scope.scope_key();
        let workspace_id = workspace_id.to_owned();
        self.backend
            .write(move |conn| {
                conn.execute(
                    "DELETE FROM replica_snapshot_staging WHERE scope_id = ?1 AND workspace_id = ?2
                       AND EXISTS (SELECT 1 FROM replica_workspaces
                         WHERE scope_id = ?1 AND id = ?2 AND recovery_generation = ?3)",
                    params![scope_id, workspace_id.as_str(), generation],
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
        let generation = self.generation;
        let scope_id = scope.scope_key();
        let receipt_id = scope.receipt_id.clone();
        let workspace_id = workspace_id.to_owned();
        let now_ms = self.now_ms();
        self.backend
            .write(move |conn| {
                let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
                if !super::recovery::matches_generation(&tx, &scope_id, &workspace_id, generation)?
                    || is_receipt_revoked(&tx, &scope_id, receipt_id.as_ref())?
                {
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
                if let Some(ch) = &change {
                    apply_replica_change_tx(&tx, &scope_id, &workspace_id, ch)?;
                }
                write_task_checkpoint(&tx, &scope_id, &workspace_id, seq, now_ms)?;
                let is_comment =
                    change.is_some_and(|change| change.collection() == COMMENTS_COLLECTION);
                let forgotten = is_comment
                    && forget_replaced_comments_tx(&tx, &scope_id, &workspace_id, now_ms)?;
                tx.commit()?;
                clear_journal_if(conn, forgotten);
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
        let generation = self.generation;
        let scope_id = scope.scope_key();
        let receipt_id = scope.receipt_id.clone();
        let workspace_id = workspace_id.to_owned();
        let now_ms = self.now_ms();
        self.backend
            .write(move |conn| {
                let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
                if !super::recovery::matches_generation(&tx, &scope_id, &workspace_id, generation)?
                    || is_receipt_revoked(&tx, &scope_id, receipt_id.as_ref())?
                {
                    return Ok(SyncResult::Unavailable);
                }
                let Some(workspace) = read_workspace_tx(&tx, &scope_id, &workspace_id)? else {
                    return Ok(SyncResult::Unavailable);
                };
                if let Some(expected_seq) = seq {
                    // An incomplete replica cannot be confirmed: it still needs a snapshot.
                    let current = read_whole_checkpoint(&tx, &scope_id, &workspace_id)?;
                    let Some(current) = current.filter(|current| *current >= expected_seq) else {
                        return Ok(SyncResult::Gap);
                    };
                    // The live stream may have brought more while this answer was on its way.
                    write_task_checkpoint(&tx, &scope_id, &workspace_id, current, now_ms)?;
                }
                update_workspace_metadata(&tx, &scope_id, &workspace, &metadata)?;
                tx.commit()?;
                let _ = conn.execute_batch("PRAGMA shrink_memory;");
                Ok(SyncResult::Ok)
            })
            .await
    }
}

const INSERT_STAGED: &str =
    "INSERT INTO replica_snapshot_staging (scope_id, workspace_id, collection, id, number, data)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6)
     ON CONFLICT (scope_id, workspace_id, collection, id) DO UPDATE
       SET number = excluded.number, data = excluded.data";
const INSERT_ENTITY: &str =
    "INSERT INTO replica_entities (scope_id, workspace_id, collection, id, number, data)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6)
     ON CONFLICT (scope_id, workspace_id, collection, id) DO UPDATE
       SET number = excluded.number, data = excluded.data";

fn insert_rows(
    tx: &rusqlite::Transaction<'_>,
    insert: &'static str,
    scope_id: &WorkspaceScopeKey,
    workspace_id: &WorkspaceId,
    entries: Vec<ReplicaEntity>,
) -> Result<(), StoreError> {
    let mut stmt = tx.prepare_cached(insert)?;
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
