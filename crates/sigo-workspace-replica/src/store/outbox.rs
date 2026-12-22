use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde_json::Value;
use sigo_service_client::workspaces::WorkspaceRole;
use sigo_store::StoreError;

use super::helpers::read_workspace_tx;
use crate::model::EnqueueResult;
use crate::mutations::{MutationOutcome, OutboxEntry, ReplicaMutation};
use crate::sort_key::{
    LEGACY_TASK_MOVE_MESSAGE, UpgradedOutboxMutation, upgrade_workspace_outbox_mutation,
};
use crate::store::{WorkspaceReplicaStore, invalid_data};
use crate::types::WorkspaceReplicaScope;

impl WorkspaceReplicaStore {
    pub fn enqueue(
        &self,
        scope: &WorkspaceReplicaScope,
        workspace_id: &str,
        mutation: ReplicaMutation,
    ) -> Result<EnqueueResult, StoreError> {
        let scope_id = scope.scope_key();
        let receipt_id = scope.receipt_id.clone();
        let workspace_id = workspace_id.to_owned();
        let now_ms = self.now_ms();
        self.backend.write(move |conn| {
            let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
            if is_receipt_revoked(&tx, &scope_id, receipt_id.as_deref())? {
                return Ok(EnqueueResult::Unavailable);
            }
            let Some(workspace) = read_workspace_tx(&tx, &scope_id, &workspace_id)? else {
                return Ok(EnqueueResult::Unavailable);
            };
            if workspace.role == WorkspaceRole::Guest {
                return Ok(EnqueueResult::Guest);
            }
            prune_mutations_tx(&tx, &scope_id, now_ms)?;
            let serialized = serde_json::to_string(&mutation)
                .map_err(|err| invalid_data(format!("serialize mutation: {err}")))?;
            let existing: Option<String> = tx
                .query_row(
                    "SELECT mutation FROM replica_outbox
                     WHERE scope_id = ?1 AND workspace_id = ?2 AND mutation_id = ?3",
                    params![scope_id, workspace_id, mutation.mutation_id],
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
                "INSERT INTO replica_outbox (scope_id, workspace_id, mutation_id, mutation, queued_at)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![
                    scope_id,
                    workspace_id,
                    mutation.mutation_id,
                    serialized,
                    now_ms
                ],
            )?;
            tx.commit()?;
            Ok(EnqueueResult::Ok)
        })
    }
    pub fn next_mutation(
        &self,
        scope: &WorkspaceReplicaScope,
    ) -> Result<Option<OutboxEntry>, StoreError> {
        let scope_id = scope.scope_key();
        let receipt_id = scope.receipt_id.clone();
        self.backend.read(|conn| {
            if is_receipt_revoked(conn, &scope_id, receipt_id.as_deref())? {
                return Ok(None);
            }
            let mut stmt = conn.prepare(
                "SELECT workspace_id, mutation, queued_at, first_attempt_at, ack_seq, result, error_code, finished_at
                 FROM replica_outbox
                 WHERE scope_id = ?1 AND finished_at IS NULL
                 ORDER BY position LIMIT 1",
            )?;
            let mut rows = stmt.query(params![scope_id])?;
            match rows.next()? {
                Some(row) => Ok(Some(parse_outbox_row(row)?)),
                None => Ok(None),
            }
        })
    }
    pub fn begin_attempt(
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
            if is_receipt_revoked(&tx, &scope_id, receipt_id.as_deref())? {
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
                params![now_ms, scope_id, workspace_id, mutation_id],
            )?;
            tx.commit()?;
            Ok(changed == 1)
        })
    }
    pub fn finish_mutation(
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
        self.backend.write(move |conn| {
            let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
            if is_receipt_revoked(&tx, &scope_id, receipt_id.as_deref())? {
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
    }
    pub fn outcome(
        &self,
        scope: &WorkspaceReplicaScope,
        workspace_id: &str,
        mutation_id: &str,
    ) -> Result<Option<MutationOutcome>, StoreError> {
        let scope_id = scope.scope_key();
        let receipt_id = scope.receipt_id.clone();
        let workspace_id = workspace_id.to_owned();
        let mutation_id = mutation_id.to_owned();
        self.backend.read(|conn| {
            if is_receipt_revoked(conn, &scope_id, receipt_id.as_deref())? {
                return Ok(None);
            }
            let mut stmt = conn.prepare(
                "SELECT workspace_id, mutation, queued_at, first_attempt_at, ack_seq, result, error_code, finished_at
                 FROM replica_outbox
                 WHERE scope_id = ?1 AND workspace_id = ?2 AND mutation_id = ?3",
            )?;
            let mut rows = stmt.query(params![scope_id, workspace_id, mutation_id])?;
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
        })
    }
    pub fn forget(&self, scope: &WorkspaceReplicaScope) -> Result<(), StoreError> {
        let scope_id = scope.scope_key();
        let receipt_id = scope.receipt_id.clone();
        self.backend.write(move |conn| {
            {
                let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
                if let Some(ref receipt) = receipt_id {
                    tx.execute(
                        "INSERT OR IGNORE INTO replica_revoked_receipts (scope_id, receipt_id)
                         VALUES (?1, ?2)",
                        params![scope_id, receipt],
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
    }
}

pub(super) fn is_receipt_revoked(
    conn: &Connection,
    scope_id: &str,
    receipt_id: Option<&str>,
) -> Result<bool, StoreError> {
    let Some(receipt) = receipt_id else {
        return Ok(false);
    };
    let found: Option<i64> = conn
        .query_row(
            "SELECT 1 FROM replica_revoked_receipts WHERE scope_id = ?1 AND receipt_id = ?2",
            params![scope_id, receipt],
            |r| r.get(0),
        )
        .optional()?;
    Ok(found.is_some())
}

pub(super) fn parse_outbox_row(row: &rusqlite::Row<'_>) -> Result<OutboxEntry, StoreError> {
    let workspace_id: String = row.get(0)?;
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

pub(super) fn upgrade_task_outbox_tx(conn: &Connection, now_ms: i64) -> Result<(), StoreError> {
    let mut stmt = conn.prepare(
        "SELECT position, mutation FROM replica_outbox
         WHERE finished_at IS NULL AND json_extract(mutation, '$.type') = 'tasks.update'",
    )?;
    let pending: Vec<(i64, String)> = stmt
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
        .collect::<Result<Vec<_>, _>>()?;
    drop(stmt);
    if pending.is_empty() {
        return Ok(());
    }
    let archived_result = serde_json::to_string(LEGACY_TASK_MOVE_MESSAGE)
        .map_err(|err| invalid_data(format!("serialize legacy task move message: {err}")))?;
    let now = now_ms;
    for (position, raw_mutation) in pending {
        let Ok(mutation) = serde_json::from_str::<ReplicaMutation>(&raw_mutation) else {
            continue;
        };
        match upgrade_workspace_outbox_mutation(&mutation) {
            UpgradedOutboxMutation::Keep => {}
            UpgradedOutboxMutation::Replace(upgraded) => {
                let encoded = serde_json::to_string(&upgraded)
                    .map_err(|err| invalid_data(format!("serialize upgraded mutation: {err}")))?;
                conn.execute(
                    "UPDATE replica_outbox SET mutation = ?1 WHERE position = ?2",
                    params![encoded, position],
                )?;
            }
            UpgradedOutboxMutation::Archive => {
                conn.execute(
                    "UPDATE replica_outbox
                     SET error_code = 'usage', result = ?1, finished_at = ?2, archived = 1
                     WHERE position = ?3",
                    params![archived_result, now, position],
                )?;
            }
        }
    }
    Ok(())
}

pub(super) fn read_mutation_overlay(
    conn: &Connection,
    scope_id: &str,
    workspace_id: &str,
    seq: i64,
) -> Result<Vec<OutboxEntry>, StoreError> {
    let mut stmt = conn.prepare(
        "SELECT workspace_id, mutation, queued_at, first_attempt_at, ack_seq, result, error_code, finished_at
         FROM replica_outbox
         WHERE scope_id = ?1 AND workspace_id = ?2
           AND (finished_at IS NULL OR ack_seq > ?3)
         ORDER BY position",
    )?;
    let mut rows = stmt.query(params![scope_id, workspace_id, seq])?;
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
    scope_id: &str,
    workspace_id: &str,
    mutation_id: &str,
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
            workspace_id,
            mutation_id
        ],
    )?;
    Ok(())
}

pub(super) fn prune_mutations_tx(
    conn: &Connection,
    scope_id: &str,
    now_ms: i64,
) -> Result<(), StoreError> {
    let cutoff = now_ms - 24 * 60 * 60 * 1000;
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
