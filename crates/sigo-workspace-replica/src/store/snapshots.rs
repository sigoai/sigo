use rusqlite::{TransactionBehavior, params};
use sigo_store::StoreError;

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
    pub fn begin_snapshot_staging(
        &self,
        scope: &WorkspaceReplicaScope,
        workspace_id: &str,
    ) -> Result<SyncResult, StoreError> {
        let scope_id = scope.scope_key();
        let receipt_id = scope.receipt_id.clone();
        let workspace_id = workspace_id.to_owned();
        self.backend.write(move |conn| {
            let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
            if is_receipt_revoked(&tx, &scope_id, receipt_id.as_deref())? {
                return Ok(SyncResult::Unavailable);
            }
            if read_workspace_tx(&tx, &scope_id, &workspace_id)?.is_none() {
                return Ok(SyncResult::Unavailable);
            }
            tx.execute(
                "DELETE FROM replica_snapshot_staging WHERE scope_id = ?1 AND workspace_id = ?2",
                params![scope_id, workspace_id],
            )?;
            tx.commit()?;
            Ok(SyncResult::Ok)
        })
    }
    pub fn stage_snapshot_chunk(
        &self,
        scope: &WorkspaceReplicaScope,
        workspace_id: &str,
        entries: Vec<ReplicaEntity>,
    ) -> Result<SyncResult, StoreError> {
        if entries.is_empty() {
            return Ok(SyncResult::Ok);
        }
        let scope_id = scope.scope_key();
        let receipt_id = scope.receipt_id.clone();
        let workspace_id = workspace_id.to_owned();
        self.backend.write(move |conn| {
            let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
            if is_receipt_revoked(&tx, &scope_id, receipt_id.as_deref())? {
                return Ok(SyncResult::Unavailable);
            }
            if read_workspace_tx(&tx, &scope_id, &workspace_id)?.is_none() {
                return Ok(SyncResult::Unavailable);
            }
            let mut stmt = tx.prepare(
                "INSERT INTO replica_snapshot_staging (scope_id, workspace_id, collection, id, number, data)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                 ON CONFLICT (scope_id, workspace_id, collection, id) DO UPDATE
                   SET number = excluded.number, data = excluded.data",
            )?;
            for entry in entries {
                stmt.execute(params![
                    scope_id,
                    workspace_id,
                    entry.collection,
                    entry.id,
                    entry.number,
                    entry.data_json,
                ])?;
            }
            drop(stmt);
            tx.commit()?;
            Ok(SyncResult::Ok)
        })
    }
    pub fn commit_staged_snapshot(
        &self,
        scope: &WorkspaceReplicaScope,
        workspace_id: &str,
        seq: i64,
        metadata: WorkspaceSyncMetadata,
    ) -> Result<SyncResult, StoreError> {
        let scope_id = scope.scope_key();
        let receipt_id = scope.receipt_id.clone();
        let workspace_id = workspace_id.to_owned();
        let now_ms = self.now_ms();
        self.backend.write(move |conn| {
            let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
            if is_receipt_revoked(&tx, &scope_id, receipt_id.as_deref())? {
                return Ok(SyncResult::Unavailable);
            }
            let Some(workspace) = read_workspace_tx(&tx, &scope_id, &workspace_id)? else {
                return Ok(SyncResult::Unavailable);
            };
            write_task_checkpoint(&tx, &scope_id, &workspace_id, seq, now_ms)?;
            tx.execute(
                "UPDATE replica_sync SET needs_content_snapshot = 0
                 WHERE scope_id = ?1 AND workspace_id = ?2",
                params![scope_id, workspace_id],
            )?;
            tx.execute(
                "DELETE FROM replica_entities WHERE scope_id = ?1 AND workspace_id = ?2",
                params![scope_id, workspace_id],
            )?;
            tx.execute(
                "INSERT INTO replica_entities (scope_id, workspace_id, collection, id, number, data)
                 SELECT scope_id, workspace_id, collection, id, number, data
                 FROM replica_snapshot_staging
                 WHERE scope_id = ?1 AND workspace_id = ?2",
                params![scope_id, workspace_id],
            )?;
            tx.execute(
                "DELETE FROM replica_snapshot_staging WHERE scope_id = ?1 AND workspace_id = ?2",
                params![scope_id, workspace_id],
            )?;
            update_workspace_metadata(&tx, &scope_id, &workspace, &metadata)?;
            tx.commit()?;
            let _ = conn.execute_batch("PRAGMA shrink_memory;");
            Ok(SyncResult::Ok)
        })
    }
    pub fn abort_snapshot_staging(
        &self,
        scope: &WorkspaceReplicaScope,
        workspace_id: &str,
    ) -> Result<(), StoreError> {
        let scope_id = scope.scope_key();
        let workspace_id = workspace_id.to_owned();
        self.backend.write(move |conn| {
            conn.execute(
                "DELETE FROM replica_snapshot_staging WHERE scope_id = ?1 AND workspace_id = ?2",
                params![scope_id, workspace_id],
            )?;
            Ok(())
        })
    }
    pub fn apply_snapshot(
        &self,
        scope: &WorkspaceReplicaScope,
        workspace_id: &str,
        seq: i64,
        entries: Vec<ReplicaEntity>,
        metadata: WorkspaceSyncMetadata,
    ) -> Result<SyncResult, StoreError> {
        const CHUNK_SIZE: usize = 250;
        let begin = self.begin_snapshot_staging(scope, workspace_id)?;
        if begin != SyncResult::Ok {
            return Ok(begin);
        }
        let mut iter = entries.into_iter();
        loop {
            let chunk: Vec<ReplicaEntity> = iter.by_ref().take(CHUNK_SIZE).collect();
            if chunk.is_empty() {
                break;
            }
            let staged = self.stage_snapshot_chunk(scope, workspace_id, chunk)?;
            if staged != SyncResult::Ok {
                let _ = self.abort_snapshot_staging(scope, workspace_id);
                return Ok(staged);
            }
        }
        self.commit_staged_snapshot(scope, workspace_id, seq, metadata)
    }
    pub fn apply_delta(
        &self,
        scope: &WorkspaceReplicaScope,
        workspace_id: &str,
        seq: i64,
        change: Option<ReplicaChange>,
    ) -> Result<SyncResult, StoreError> {
        let scope_id = scope.scope_key();
        let receipt_id = scope.receipt_id.clone();
        let workspace_id = workspace_id.to_owned();
        let now_ms = self.now_ms();
        self.backend.write(move |conn| {
            let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
            if is_receipt_revoked(&tx, &scope_id, receipt_id.as_deref())? {
                return Ok(SyncResult::Unavailable);
            }
            if read_workspace_tx(&tx, &scope_id, &workspace_id)?.is_none() {
                return Ok(SyncResult::Unavailable);
            }
            let Some((prev_seq, _)) = read_task_checkpoint(&tx, &scope_id, &workspace_id)? else {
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
    }
    pub fn confirm_sync(
        &self,
        scope: &WorkspaceReplicaScope,
        workspace_id: &str,
        metadata: WorkspaceSyncMetadata,
        seq: Option<i64>,
    ) -> Result<SyncResult, StoreError> {
        let scope_id = scope.scope_key();
        let receipt_id = scope.receipt_id.clone();
        let workspace_id = workspace_id.to_owned();
        let now_ms = self.now_ms();
        self.backend.write(move |conn| {
            let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
            if is_receipt_revoked(&tx, &scope_id, receipt_id.as_deref())? {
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
    }
}
