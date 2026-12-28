use crate::types::WorkspaceScopeKey;
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde_json::Value;
use sigo_service_client::{WORKSPACE_SYNC_CONTRACT_VERSION, WorkspaceRole};
use sigo_store::StoreError;
use sigo_types::id::{ReceiptId, WorkspaceId, WorkspaceMutationId};

use super::helpers::read_workspace_tx;
use crate::model::EnqueueResult;
use crate::mutations::{MutationOutcome, OutboxEntry, ReplicaMutation};
use crate::store::{WorkspaceReplicaStore, invalid_data};
use crate::types::WorkspaceReplicaScope;

impl WorkspaceReplicaStore {
    pub async fn enqueue(
        &self,
        scope: &WorkspaceReplicaScope,
        workspace_id: &WorkspaceId,
        mutation: ReplicaMutation,
    ) -> Result<EnqueueResult, StoreError> {
        let scope_id = scope.scope_key();
        let receipt_id = scope.receipt_id.clone();
        let workspace_id = workspace_id.to_owned();
        let now_ms = self.now_ms();
        self.backend
            .write(move |conn| {
                let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
                if is_receipt_revoked(&tx, &scope_id, receipt_id.as_ref())? {
                    return Ok(EnqueueResult::Unavailable);
                }
                let Some(workspace) = read_workspace_tx(&tx, &scope_id, &workspace_id)? else {
                    return Ok(EnqueueResult::Unavailable);
                };
                if workspace.role == WorkspaceRole::Guest {
                    return Ok(EnqueueResult::Guest);
                }
                prune_mutations_tx(&tx, &scope_id, now_ms)?;
                if rejected_start(&tx, &scope_id, &workspace_id, &mutation.mutation_id)?.is_some() {
                    tx.commit()?;
                    return Ok(EnqueueResult::Conflict);
                }
                let serialized = serde_json::to_string(&mutation)
                    .map_err(|err| invalid_data(format!("serialize mutation: {err}")))?;
                let existing: Option<String> = tx
                    .query_row(
                        "SELECT mutation FROM replica_outbox
                     WHERE scope_id = ?1 AND workspace_id = ?2 AND mutation_id = ?3",
                        params![
                            scope_id,
                            workspace_id.as_str(),
                            mutation.mutation_id.as_str()
                        ],
                        |r| r.get(0),
                    )
                    .optional()?;
                if let Some(existing_json) = existing {
                    if existing_json != serialized {
                        return Ok(EnqueueResult::Conflict);
                    }
                    tx.commit()?;
                    return Ok(EnqueueResult::Ok);
                }
                tx.execute(
                    "INSERT INTO replica_outbox
                   (scope_id, workspace_id, mutation_id, mutation, queued_at, contract_version)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                    params![
                        scope_id,
                        workspace_id.as_str(),
                        mutation.mutation_id.as_str(),
                        serialized,
                        now_ms,
                        WORKSPACE_SYNC_CONTRACT_VERSION
                    ],
                )?;
                tx.commit()?;
                Ok(EnqueueResult::Ok)
            })
            .await
    }
    pub async fn next_mutation(
        &self,
        scope: &WorkspaceReplicaScope,
    ) -> Result<Option<OutboxEntry>, StoreError> {
        Ok(self.pending_mutations(scope).await?.into_iter().next())
    }

    /// Preserve order within each Workspace while allowing other Workspaces
    /// to make progress during a retry.
    pub async fn pending_mutations(
        &self,
        scope: &WorkspaceReplicaScope,
    ) -> Result<Vec<OutboxEntry>, StoreError> {
        let scope_id = scope.scope_key();
        let receipt_id = scope.receipt_id.clone();
        self.backend.read(move |conn| {
            if is_receipt_revoked(conn, &scope_id, receipt_id.as_ref())? {
                return Ok(Vec::new());
            }
            let mut stmt = conn.prepare(
                "SELECT workspace_id, mutation, queued_at, first_attempt_at, ack_seq, result, error_code, finished_at
                 FROM replica_outbox
                 WHERE position IN (
                    SELECT MIN(position) FROM replica_outbox
                    WHERE scope_id = ?1 AND finished_at IS NULL GROUP BY workspace_id
                 ) ORDER BY position",
            )?;
            let mut rows = stmt.query(params![scope_id])?;
            let mut entries = Vec::new();
            while let Some(row) = rows.next()? {
                entries.push(parse_outbox_row(row)?);
            }
            Ok(entries)
        }).await
    }
    /// Withdraws a queued mutation that the Service has not accepted.
    pub(crate) async fn discard_pending(
        &self,
        scope: &WorkspaceReplicaScope,
        workspace_id: &WorkspaceId,
        mutation_id: &WorkspaceMutationId,
    ) -> Result<(), StoreError> {
        let scope_id = scope.scope_key();
        let workspace_id = workspace_id.to_owned();
        let mutation_id = mutation_id.to_owned();
        self.backend
            .write(move |conn| {
                conn.execute(
                    "DELETE FROM replica_outbox
                 WHERE scope_id = ?1 AND workspace_id = ?2 AND mutation_id = ?3
                   AND finished_at IS NULL",
                    params![scope_id, workspace_id.as_str(), mutation_id.as_str()],
                )?;
                Ok(())
            })
            .await
    }
    pub async fn begin_attempt(
        &self,
        scope: &WorkspaceReplicaScope,
        entry: &OutboxEntry,
    ) -> Result<bool, StoreError> {
        let scope_id = scope.scope_key();
        let receipt_id = scope.receipt_id.clone();
        let workspace_id = entry.workspace_id.clone();
        let mutation_id = entry.mutation.mutation_id.clone();
        let now_ms = self.now_ms();
        self.backend.write(move |conn| {
            let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
            if is_receipt_revoked(&tx, &scope_id, receipt_id.as_ref())? {
                return Ok(false);
            }
            let Some(workspace) = read_workspace_tx(&tx, &scope_id, &workspace_id)? else {
                return Ok(false);
            };
            if workspace.role == WorkspaceRole::Guest {
                finish_mutation_tx(
                    &tx,
                    &scope_id,
                    &workspace_id,
                    &mutation_id,
                    &MutationOutcome::Rejected {
                        code: "usage".to_owned(),
                        message: None,
                    },
                    now_ms,
                )?;
                tx.commit()?;
                return Ok(false);
            }
            let changed = tx.execute(
                "UPDATE replica_outbox SET first_attempt_at = coalesce(first_attempt_at, ?1)
                 WHERE scope_id = ?2 AND workspace_id = ?3 AND mutation_id = ?4 AND finished_at IS NULL",
                params![now_ms, scope_id, workspace_id.as_str(), mutation_id.as_str()],
            )?;
            tx.commit()?;
            Ok(changed == 1)
        }).await
    }
    pub async fn finish_mutation(
        &self,
        scope: &WorkspaceReplicaScope,
        entry: &OutboxEntry,
        outcome: MutationOutcome,
    ) -> Result<(), StoreError> {
        let scope_id = scope.scope_key();
        let receipt_id = scope.receipt_id.clone();
        let workspace_id = entry.workspace_id.clone();
        let mutation_id = entry.mutation.mutation_id.clone();
        let now_ms = self.now_ms();
        self.backend
            .write(move |conn| {
                let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
                if is_receipt_revoked(&tx, &scope_id, receipt_id.as_ref())? {
                    return Ok(());
                }
                if read_workspace_tx(&tx, &scope_id, &workspace_id)?.is_none() {
                    return Ok(());
                }
                finish_mutation_tx(
                    &tx,
                    &scope_id,
                    &workspace_id,
                    &mutation_id,
                    &outcome,
                    now_ms,
                )?;
                tx.commit()?;
                Ok(())
            })
            .await
    }
    pub async fn outcome(
        &self,
        scope: &WorkspaceReplicaScope,
        workspace_id: &WorkspaceId,
        mutation_id: &WorkspaceMutationId,
    ) -> Result<Option<MutationOutcome>, StoreError> {
        let scope_id = scope.scope_key();
        let receipt_id = scope.receipt_id.clone();
        let workspace_id = workspace_id.to_owned();
        let mutation_id = mutation_id.to_owned();
        self.backend
            .read(move |conn| {
                if is_receipt_revoked(conn, &scope_id, receipt_id.as_ref())? {
                    return Ok(None);
                }
                read_outcome(conn, &scope_id, &workspace_id, &mutation_id)
            })
            .await
    }
    pub async fn forget(&self, scope: &WorkspaceReplicaScope) -> Result<(), StoreError> {
        let scope_id = scope.scope_key();
        let receipt_id = scope.receipt_id.clone();
        self.backend
            .write(move |conn| {
                {
                    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
                    if let Some(ref receipt) = receipt_id {
                        tx.execute(
                            "INSERT OR IGNORE INTO replica_revoked_receipts (scope_id, receipt_id)
                         VALUES (?1, ?2)",
                            params![scope_id, receipt.as_str()],
                        )?;
                    }
                    tx.execute(
                        "DELETE FROM replica_scopes WHERE id = ?1",
                        params![scope_id],
                    )?;
                    tx.commit()?;
                }
                let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
                Ok(())
            })
            .await
    }
}

pub(super) fn is_receipt_revoked(
    conn: &Connection,
    scope_id: &WorkspaceScopeKey,
    receipt_id: Option<&ReceiptId>,
) -> Result<bool, StoreError> {
    let Some(receipt) = receipt_id else {
        return Ok(false);
    };
    let found: Option<i64> = conn
        .query_row(
            "SELECT 1 FROM replica_revoked_receipts WHERE scope_id = ?1 AND receipt_id = ?2",
            params![scope_id, receipt.as_str()],
            |r| r.get(0),
        )
        .optional()?;
    Ok(found.is_some())
}

pub(super) fn read_outcome(
    conn: &Connection,
    scope_id: &WorkspaceScopeKey,
    workspace_id: &WorkspaceId,
    mutation_id: &WorkspaceMutationId,
) -> Result<Option<MutationOutcome>, StoreError> {
    let mut stmt = conn.prepare(
                "SELECT workspace_id, mutation, queued_at, first_attempt_at, ack_seq, result, error_code, finished_at
                 FROM replica_outbox
                 WHERE scope_id = ?1 AND workspace_id = ?2 AND mutation_id = ?3",
            )?;
    let mut rows = stmt.query(params![
        scope_id,
        workspace_id.as_str(),
        mutation_id.as_str()
    ])?;
    let Some(row) = rows.next()? else {
        return Ok(None);
    };
    let entry = parse_outbox_row(row)?;
    if let Some(code) = entry.error_code {
        let message = entry
            .result
            .as_ref()
            .and_then(Value::as_str)
            .map(ToOwned::to_owned);
        return Ok(Some(MutationOutcome::Rejected { code, message }));
    }
    if let Some(seq) = entry.ack_seq {
        return Ok(Some(MutationOutcome::Confirmed {
            seq,
            result: entry.result.unwrap_or(Value::Null),
        }));
    }
    Ok(Some(MutationOutcome::Pending))
}

pub(super) fn parse_outbox_row(row: &rusqlite::Row<'_>) -> Result<OutboxEntry, StoreError> {
    let workspace_id = sigo_store::row_id(row, 0)?;
    let mutation_json: String = row.get(1)?;
    let queued_at: i64 = row.get(2)?;
    let first_attempt_at: Option<i64> = row.get(3)?;
    let ack_seq: Option<i64> = row.get(4)?;
    let result_json: Option<String> = row.get(5)?;
    let error_code: Option<String> = row.get(6)?;
    let finished_at: Option<i64> = row.get(7)?;
    let mutation: ReplicaMutation = serde_json::from_str(&mutation_json)
        .map_err(|err| invalid_data(format!("invalid outbox mutation: {err}")))?;
    let result = match result_json {
        Some(text) => Some(
            serde_json::from_str(&text)
                .map_err(|err| invalid_data(format!("invalid outbox result: {err}")))?,
        ),
        None => None,
    };
    Ok(OutboxEntry {
        workspace_id,
        mutation,
        queued_at,
        first_attempt_at,
        ack_seq,
        result,
        error_code,
        finished_at,
    })
}

pub(super) fn read_mutation_overlay(
    conn: &Connection,
    scope_id: &WorkspaceScopeKey,
    workspace_id: &WorkspaceId,
    seq: i64,
) -> Result<Vec<OutboxEntry>, StoreError> {
    let mut stmt = conn.prepare(
        "SELECT workspace_id, mutation, queued_at, first_attempt_at, ack_seq, result, error_code, finished_at
         FROM replica_outbox
         WHERE scope_id = ?1 AND workspace_id = ?2
           AND (finished_at IS NULL OR ack_seq > ?3)
         ORDER BY position",
    )?;
    let mut rows = stmt.query(params![scope_id, workspace_id.as_str(), seq])?;
    let mut out = Vec::new();
    while let Some(row) = rows.next()? {
        if let Ok(entry) = parse_outbox_row(row) {
            out.push(entry);
        }
    }
    Ok(out)
}

pub(super) fn finish_mutation_tx(
    conn: &Connection,
    scope_id: &WorkspaceScopeKey,
    workspace_id: &WorkspaceId,
    mutation_id: &WorkspaceMutationId,
    outcome: &MutationOutcome,
    now_ms: i64,
) -> Result<(), StoreError> {
    let (ack_seq, result_json, error_code) = match outcome {
        MutationOutcome::Confirmed { seq, result } => {
            let encoded = serde_json::to_string(result)
                .map_err(|err| invalid_data(format!("serialize mutation result: {err}")))?;
            (Some(*seq), Some(encoded), None)
        }
        MutationOutcome::Rejected { code, message } => {
            let encoded =
                match message {
                    Some(msg) => Some(serde_json::to_string(msg).map_err(|err| {
                        invalid_data(format!("serialize rejection message: {err}"))
                    })?),
                    None => None,
                };
            (None, encoded, Some(code.as_str()))
        }
        MutationOutcome::Pending => return Ok(()),
    };
    conn.execute(
        "UPDATE replica_outbox
         SET finished_at = ?1, ack_seq = ?2, result = ?3, error_code = ?4
         WHERE scope_id = ?5 AND workspace_id = ?6 AND mutation_id = ?7 AND finished_at IS NULL",
        params![
            now_ms,
            ack_seq,
            result_json,
            error_code,
            scope_id,
            workspace_id.as_str(),
            mutation_id.as_str()
        ],
    )?;
    Ok(())
}

pub(super) fn rejected_start(
    conn: &Connection,
    scope_id: &WorkspaceScopeKey,
    workspace_id: &WorkspaceId,
    mutation_id: &WorkspaceMutationId,
) -> Result<Option<String>, StoreError> {
    Ok(conn
        .query_row(
            "SELECT reason FROM replica_rejected_starts
         WHERE scope_id = ?1 AND workspace_id = ?2 AND mutation_id = ?3",
            params![scope_id, workspace_id.as_str(), mutation_id.as_str()],
            |row| row.get(0),
        )
        .optional()?)
}

pub(super) fn prune_mutations_tx(
    conn: &Connection,
    scope_id: &WorkspaceScopeKey,
    now_ms: i64,
) -> Result<(), StoreError> {
    let cutoff = now_ms - 24 * 60 * 60 * 1000;
    // The Runtime may still need to cancel an offline report after the receipt expires.
    conn.execute(
        "INSERT INTO replica_rejected_starts (scope_id, workspace_id, mutation_id, reason)
         SELECT scope_id, workspace_id, mutation_id, coalesce(json_extract(result, '$'), ?3)
         FROM replica_outbox
         WHERE scope_id = ?1 AND finished_at < ?2 AND archived = 0
           AND error_code <> 'unconfirmed' AND json_extract(mutation, '$.type') = 'tasks.startWork'",
        params![scope_id, cutoff, super::tasks::START_REFUSED],
    )?;
    conn.execute(
        "DELETE FROM replica_outbox AS item
         WHERE scope_id = ?1 AND finished_at < ?2 AND archived = 0
           AND (error_code IS NOT NULL OR ack_seq <= (
             SELECT seq FROM replica_sync
             WHERE scope_id = item.scope_id AND workspace_id = item.workspace_id
           ))",
        params![scope_id, cutoff],
    )?;
    Ok(())
}
