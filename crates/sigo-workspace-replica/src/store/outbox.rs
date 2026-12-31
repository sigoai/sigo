use crate::comments::{COMMENTS_COLLECTION, POST_COMMENT_MUTATION};
use crate::types::WorkspaceScopeKey;
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde_json::Value;
use sigo_service_client::{WORKSPACE_SYNC_CONTRACT_VERSION, Workspace};
use sigo_store::StoreError;
use sigo_types::delivery::DELIVER_TASK_MUTATION;
use sigo_types::id::{ReceiptId, WorkspaceId, WorkspaceMutationId};

use super::helpers::read_workspace_tx;
use crate::model::EnqueueResult;
use crate::mutations::{MutationOutcome, OutboxEntry, ReplicaMutation};
use crate::store::{WorkspaceReplicaStore, invalid_data};
use crate::types::WorkspaceReplicaScope;

fn retry_cutoff(now: i64) -> i64 {
    now.saturating_sub(crate::types::WORKSPACE_MUTATION_RETENTION_MS - 60_000)
}

/// The Service forgets most writes after a while, so an old one that may have arrived is not sent
/// again. It finds a report by the work that made it for as long as the Task exists, and nobody can
/// write one a second time.
fn may_expire(mutation_type: &str) -> bool {
    mutation_type != DELIVER_TASK_MUTATION
}

impl WorkspaceReplicaStore {
    pub async fn enqueue(
        &self,
        scope: &WorkspaceReplicaScope,
        workspace_id: &WorkspaceId,
        mutation: ReplicaMutation,
    ) -> Result<EnqueueResult, StoreError> {
        self.enqueue_with_origin(scope, workspace_id, mutation, self.generation, None)
            .await
    }

    pub(crate) async fn enqueue_with_origin(
        &self,
        scope: &WorkspaceReplicaScope,
        workspace_id: &WorkspaceId,
        mutation: ReplicaMutation,
        generation: i64,
        first_attempt: Option<i64>,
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
                if !workspace.role.may_send(&mutation.mutation_type) {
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
                    if existing_json != serialized && !is_without_text(&existing_json, &mutation)? {
                        return Ok(EnqueueResult::Conflict);
                    }
                    tx.commit()?;
                    return Ok(EnqueueResult::Ok);
                }
                // A lost Host reply can outlive the result itself. Acknowledge that handoff
                // without putting the same ID back into the sender.
                let retired: bool = tx.query_row(
                    "SELECT EXISTS(SELECT 1 FROM replica_retired_writes
                     WHERE scope_id = ?1 AND workspace_id = ?2 AND mutation_id = ?3)",
                    params![scope_id, workspace_id.as_str(), mutation.mutation_id.as_str()],
                    |row| row.get(0),
                )?;
                if retired {
                    tx.commit()?;
                    return Ok(if first_attempt.is_some() {
                        EnqueueResult::Ok
                    } else {
                        EnqueueResult::Conflict
                    });
                }
                let current = super::recovery::matches_generation(&tx, &scope_id, &workspace_id, generation)?;
                let paused = !current
                    || (may_expire(&mutation.mutation_type)
                        && first_attempt.is_some_and(|first| {
                            first <= 0 || first > now_ms || first <= retry_cutoff(now_ms)
                        }));
                let added = tx.execute(
                    "INSERT INTO replica_outbox
                   (scope_id, workspace_id, mutation_id, mutation, queued_at, contract_version, recovery_generation,
                    first_attempt_at, archived, finished_at, error_code)
                 SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, CASE WHEN ?9 THEN ?5 END,
                    CASE WHEN ?9 THEN CASE WHEN ?8 IS NULL THEN 'paused' ELSE 'unconfirmed' END END
                 FROM replica_workspaces WHERE scope_id = ?1 AND id = ?2 AND (resetting = 0 OR ?9)",
                    params![
                        scope_id,
                        workspace_id.as_str(),
                        mutation.mutation_id.as_str(),
                        serialized,
                        now_ms,
                        WORKSPACE_SYNC_CONTRACT_VERSION,
                        generation,
                        first_attempt,
                        paused
                    ],
                )?;
                if added == 0 {
                    return Ok(EnqueueResult::Unavailable);
                }
                tx.commit()?;
                Ok(EnqueueResult::Ok)
            })
            .await
    }
    pub(crate) async fn reports(&self) -> Result<Vec<OutboxEntry>, StoreError> {
        self.backend.read(read_reports).await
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
                "SELECT workspace_id, mutation, queued_at, first_attempt_at, ack_seq, result, error_code, finished_at, recovery_generation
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
    /// Keep a refused write for inspection after an upgrade.
    pub(crate) async fn pause_pending(
        &self,
        scope: &WorkspaceReplicaScope,
        workspace_id: &WorkspaceId,
        mutation_id: &WorkspaceMutationId,
    ) -> Result<(), StoreError> {
        let scope_id = scope.scope_key();
        let workspace_id = workspace_id.to_owned();
        let mutation_id = mutation_id.to_owned();
        let now_ms = self.now_ms();
        self.backend
            .write(move |conn| {
                conn.execute(
                    "UPDATE replica_outbox SET archived = 1, finished_at = ?4,
                       error_code = CASE WHEN first_attempt_at IS NULL THEN 'paused' ELSE 'unconfirmed' END
                     WHERE scope_id = ?1 AND workspace_id = ?2 AND mutation_id = ?3
                       AND finished_at IS NULL",
                    params![scope_id, workspace_id.as_str(), mutation_id.as_str(),now_ms],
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
        let generation = entry.recovery_generation;
        let mutation_id = entry.mutation.mutation_id.clone();
        let mutation_type = entry.mutation.mutation_type.clone();
        let now_ms = self.now_ms();
        self.backend.write(move |conn| {
            let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
            if !super::recovery::matches_generation(&tx, &scope_id, &workspace_id, generation)?
                || is_receipt_revoked(&tx, &scope_id, receipt_id.as_ref())? {
                return Ok(false);
            }
            let Some(workspace) = read_workspace_tx(&tx, &scope_id, &workspace_id)? else {
                return Ok(false);
            };
            // Read the durable first attempt, even if the sender holds an older entry.
            let cutoff = retry_cutoff(now_ms);
            if may_expire(&mutation_type) && tx.execute(
                "UPDATE replica_outbox SET finished_at = ?1, error_code = 'unconfirmed', archived = 1
                 WHERE scope_id = ?2 AND workspace_id = ?3 AND mutation_id = ?4 AND finished_at IS NULL
                   AND (?1 <= 0 OR first_attempt_at <= 0 OR first_attempt_at > ?1 OR first_attempt_at <= ?5)",
                params![now_ms,scope_id,workspace_id.as_str(),mutation_id.as_str(),cutoff],
            )? != 0 {
                tx.commit()?;
                return Ok(false);
            }
            if !workspace.role.may_send(&mutation_type) {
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
        let generation = entry.recovery_generation;
        let mutation_id = entry.mutation.mutation_id.clone();
        let now_ms = self.now_ms();
        self.backend
            .write(move |conn| {
                let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
                if !super::recovery::matches_generation(&tx, &scope_id, &workspace_id, generation)?
                    || is_receipt_revoked(&tx, &scope_id, receipt_id.as_ref())?
                {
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
                // The comment may have changed before this answer to its post.
                let forgotten = forget_replaced_comments_tx(&tx, &scope_id, &workspace_id, now_ms)?;
                tx.commit()?;
                clear_journal_if(conn, forgotten);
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
                "SELECT workspace_id, mutation, queued_at, first_attempt_at, ack_seq, result, error_code, finished_at, recovery_generation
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
        recovery_generation: row.get(8)?,
        ack_seq,
        result,
        error_code,
        finished_at,
    })
}

/// Changes the replica does not hold yet. Those that the person may no longer send are left out.
pub(super) fn read_mutation_overlay(
    conn: &Connection,
    scope_id: &WorkspaceScopeKey,
    workspace: &Workspace,
    seq: i64,
) -> Result<Vec<OutboxEntry>, StoreError> {
    let mut stmt = conn.prepare(
        "SELECT workspace_id, mutation, queued_at, first_attempt_at, ack_seq, result, error_code, finished_at, recovery_generation
         FROM replica_outbox
         WHERE scope_id = ?1 AND workspace_id = ?2
           AND archived = 0 AND (finished_at IS NULL OR ack_seq > ?3)
         ORDER BY position",
    )?;
    let mut rows = stmt.query(params![scope_id, workspace.id.as_str(), seq])?;
    let mut out = Vec::new();
    while let Some(row) = rows.next()? {
        if let Ok(entry) = parse_outbox_row(row)
            && workspace.role.may_send(&entry.mutation.mutation_type)
        {
            out.push(entry);
        }
    }
    Ok(out)
}

/// Every report that is still here, also a refused one, with the files that it names.
pub(super) fn read_reports(conn: &Connection) -> Result<Vec<OutboxEntry>, StoreError> {
    let mut stmt = conn.prepare(
        "SELECT workspace_id, mutation, queued_at, first_attempt_at, ack_seq, result, error_code, finished_at, recovery_generation
         FROM replica_outbox WHERE json_extract(mutation, '$.type') = ?1",
    )?;
    let mut rows = stmt.query([DELIVER_TASK_MUTATION])?;
    let mut reports = Vec::new();
    while let Some(row) = rows.next()? {
        reports.push(parse_outbox_row(row)?);
    }
    Ok(reports)
}

/// Ends a write. A refused report is kept for its person, who finds it with `sigo workspace unsent`:
/// the agent that wrote it is gone.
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
         SET finished_at = ?1, ack_seq = ?2, result = ?3, error_code = ?4,
             archived = max(archived, ?4 IS NOT NULL AND json_extract(mutation, '$.type') = ?8)
         WHERE scope_id = ?5 AND workspace_id = ?6 AND mutation_id = ?7 AND finished_at IS NULL",
        params![
            now_ms,
            ack_seq,
            result_json,
            error_code,
            scope_id,
            workspace_id.as_str(),
            mutation_id.as_str(),
            DELIVER_TASK_MUTATION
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

/// Whether `existing` is this write after `forget_replaced_comments_tx` took its text.
fn is_without_text(existing: &str, mutation: &ReplicaMutation) -> Result<bool, StoreError> {
    let existing: ReplicaMutation = serde_json::from_str(existing)
        .map_err(|err| invalid_data(format!("invalid outbox mutation: {err}")))?;
    let mut asked = mutation.clone();
    let taken = asked
        .payload
        .as_object_mut()
        .and_then(|payload| payload.remove("body"));
    Ok(taken.is_some() && mutation.mutation_type == POST_COMMENT_MUTATION && existing == asked)
}

/// Takes the text out of finished comment posts whose comment was edited or deleted since, wherever
/// that happened. A person who deletes a comment expects its text to leave every computer (ADR-0112).
/// Who asks for the outcome gets the comment as it is now. Posts that wait to be sent keep their text,
/// and so do those that the replica does not reach yet. Returns whether there was any.
pub(super) fn forget_replaced_comments_tx(
    conn: &Connection,
    scope_id: &WorkspaceScopeKey,
    workspace_id: &WorkspaceId,
    now_ms: i64,
) -> Result<bool, StoreError> {
    let forgotten = conn.execute(
        "UPDATE replica_outbox AS item
         SET mutation = json_remove(mutation, '$.payload.body'),
             result = coalesce(
               (SELECT json_set(item.result, '$.comment', json(comment.data))
                FROM replica_entities AS comment
                WHERE comment.scope_id = item.scope_id AND comment.workspace_id = item.workspace_id
                  AND comment.collection = ?3 AND comment.id = json_extract(item.mutation, '$.payload.id')),
               json_set(result, '$.comment.body', NULL, '$.comment.deletedAt', ?5))
         WHERE scope_id = ?1 AND workspace_id = ?2
           AND archived = 0 AND error_code IS NULL
           AND ack_seq <= (
             SELECT seq FROM replica_sync
             WHERE scope_id = item.scope_id AND workspace_id = item.workspace_id
               AND needs_content_snapshot = 0)
           AND json_extract(mutation, '$.type') = ?4
           AND json_extract(result, '$.comment.body') IS NOT NULL
           AND NOT EXISTS (
             SELECT 1 FROM replica_entities AS comment
             WHERE comment.scope_id = item.scope_id AND comment.workspace_id = item.workspace_id
               AND comment.collection = ?3 AND comment.id = json_extract(item.mutation, '$.payload.id')
               AND json_extract(comment.data, '$.body') = json_extract(item.result, '$.comment.body'))",
        params![
            scope_id,
            workspace_id.as_str(),
            COMMENTS_COLLECTION,
            POST_COMMENT_MUTATION,
            now_ms
        ],
    )?;
    Ok(forgotten > 0)
}

/// Text that left the tables is still in the write-ahead log until it is written back.
pub(super) fn clear_journal_if(conn: &Connection, forgotten: bool) {
    if forgotten {
        let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
    }
}

/// Removes finished writes after a day. It runs with every read of the catalog, so it does not wait
/// for another write.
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
