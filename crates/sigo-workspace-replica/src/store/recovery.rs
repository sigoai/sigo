//! A generation change and the loss of its cursor are one durable decision.
//! An interrupted reset can only resume by installing a snapshot.
use super::{WorkspaceReplicaStore, invalid_data, outbox::is_receipt_revoked};
use crate::types::{WorkspaceReplicaScope, WorkspaceScopeKey};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use sigo_store::StoreError;
use sigo_types::id::WorkspaceId;

pub(super) fn matches_generation(
    conn: &Connection,
    key: &WorkspaceScopeKey,
    id: &WorkspaceId,
    generation: i64,
) -> Result<bool, StoreError> {
    Ok(conn
        .query_row(
            "SELECT recovery_generation = ?3 FROM replica_workspaces WHERE scope_id=?1 AND id=?2",
            params![key, id.as_str(), generation],
            |row| row.get(0),
        )
        .optional()?
        .unwrap_or(false))
}

pub(super) fn complete(
    conn: &Connection,
    key: &WorkspaceScopeKey,
    id: &WorkspaceId,
) -> Result<(), StoreError> {
    conn.execute(
        "UPDATE replica_workspaces SET resetting=0 WHERE scope_id=?1 AND id=?2 AND resetting=1",
        params![key, id.as_str()],
    )?;
    Ok(())
}

impl WorkspaceReplicaStore {
    pub(crate) async fn generation(
        &self,
        scope: &WorkspaceReplicaScope,
        id: &WorkspaceId,
    ) -> Result<i64, StoreError> {
        let key = scope.scope_key();
        let id = id.clone();
        self.backend
            .read(move |conn| {
                Ok(conn.query_row(
                    "SELECT recovery_generation FROM replica_workspaces WHERE scope_id = ?1 AND id = ?2",
                    params![key, id.as_str()],
                    |row| row.get(0),
                )?)
            })
            .await
    }

    /// Returns a handle pinned to the authorized generation for this sync session.
    pub async fn observe_recovery(
        &self,
        scope: &WorkspaceReplicaScope,
        id: &WorkspaceId,
        generation: i64,
    ) -> Result<Self, StoreError> {
        let key = scope.scope_key();
        let receipt = scope.receipt_id.clone();
        let id = id.clone();
        let now = self.now_ms();
        self.backend
            .write(move |conn| {
                let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
                if is_receipt_revoked(&tx, &key, receipt.as_ref())? {
                    return Err(invalid_data("Workspace access expired.".into()));
                }
                if matches_generation(&tx, &key, &id, generation)? {
                    return Ok(());
                }
                let changed = tx.execute(
                    "UPDATE replica_workspaces SET recovery_generation = ?3, resetting = 1
                 WHERE scope_id = ?1 AND id = ?2 AND recovery_generation < ?3",
                    params![key, id.as_str(), generation],
                )?;
                if changed != 1 {
                    return Err(invalid_data(
                        "Workspace generation changed. Refresh the Workspace.".into(),
                    ));
                }
                tx.execute(
                "UPDATE replica_outbox SET archived = 1, finished_at = coalesce(finished_at, ?3),
                   error_code = CASE WHEN ack_seq IS NOT NULL THEN 'unconfirmed'
                     WHEN first_attempt_at IS NULL THEN 'paused' ELSE 'unconfirmed' END
                 WHERE scope_id = ?1 AND workspace_id = ?2 AND archived = 0 AND
                   (finished_at IS NULL OR error_code = 'unconfirmed' OR ack_seq > coalesce((
                     SELECT seq FROM replica_sync WHERE scope_id = ?1 AND workspace_id = ?2
                       AND needs_content_snapshot = 0), -1))",
                params![key, id.as_str(), now],
            )?;
                // Even a previously observed receipt could overlay a lower cursor after rollback.
                tx.execute(
                    "DELETE FROM replica_outbox WHERE scope_id = ?1 AND workspace_id = ?2
                   AND archived = 0 AND ack_seq IS NOT NULL",
                    params![key, id.as_str()],
                )?;
                tx.execute(
                "DELETE FROM replica_snapshot_staging WHERE scope_id = ?1 AND workspace_id = ?2",
                params![key, id.as_str()],
            )?;
                tx.execute(
                    "DELETE FROM replica_sync WHERE scope_id = ?1 AND workspace_id = ?2",
                    params![key, id.as_str()],
                )?;
                tx.commit()?;
                Ok(())
            })
            .await?;
        Ok(Self {
            generation,
            ..self.clone()
        })
    }
}
