//! Paused edits stay in the outbox for the originating Account to review (ADR-0090).

use rusqlite::params;
use sigo_service_client::Workspace;
use sigo_store::StoreError;
use sigo_types::id::WorkspaceMutationId;

use crate::model::UnsentChange;
use crate::mutations::ReplicaMutation;
use crate::store::{WorkspaceReplicaStore, invalid_data};
use crate::types::WorkspaceReplicaScope;

impl WorkspaceReplicaStore {
    /// Every unsent change of the signed-in Account, in the order in which they were made.
    pub async fn unsent_changes(
        &self,
        scope: &WorkspaceReplicaScope,
    ) -> Result<Vec<UnsentChange>, StoreError> {
        let scope_id = scope.scope_key();
        let receipt = scope.receipt_id.clone();
        self.backend
            .read(move |conn| {
                if super::outbox::is_receipt_revoked(conn, &scope_id, receipt.as_ref())? {
                    return Ok(Vec::new());
                }
                let mut stmt = conn.prepare(
                    "SELECT workspace.data, item.mutation, item.queued_at, item.recovery_generation,
                     item.ack_seq IS NOT NULL, item.first_attempt_at IS NOT NULL OR item.error_code = 'unconfirmed',
                     item.error_code = 'usage', json_extract(item.result, '$')
                     FROM replica_outbox AS item
                     JOIN replica_workspaces AS workspace
                       ON workspace.scope_id = item.scope_id AND workspace.id = item.workspace_id
                     WHERE item.scope_id = ?1 AND item.archived = 1
                     ORDER BY item.position",
                )?;
                let mut rows = stmt.query(params![scope_id])?;
                let mut changes = Vec::new();
                while let Some(row) = rows.next()? {
                    let workspace: Workspace = serde_json::from_str(&row.get::<_, String>(0)?)
                        .map_err(|err| invalid_data(format!("invalid workspace row: {err}")))?;
                    let mutation: ReplicaMutation = serde_json::from_str(&row.get::<_, String>(1)?)
                        .map_err(|err| invalid_data(format!("invalid outbox mutation: {err}")))?;
                    let refused = row.get::<_, Option<bool>>(6)?.unwrap_or(false);
                    changes.push(UnsentChange {
                        workspace,
                        mutation,
                        queued_at: row.get(2)?,
                        recovery_generation: row.get(3)?,
                        refusal: if refused { row.get(7)? } else { None },
                        state: if refused {
                            "refused"
                        } else if row.get(4)? {
                            "confirmed_unobserved"
                        } else if row.get::<_, Option<bool>>(5)?.unwrap_or(false) {
                            "unknown"
                        } else {
                            "unsent"
                        },
                    });
                }
                Ok(changes)
            })
            .await
    }

    /// Forgets unsent changes for good. A change that still waits to be sent stays.
    pub async fn discard_unsent(
        &self,
        scope: &WorkspaceReplicaScope,
        mutation_ids: Vec<WorkspaceMutationId>,
    ) -> Result<(), StoreError> {
        let scope_id = scope.scope_key();
        self.backend
            .write(move |conn| {
                let tx = conn.transaction()?;
                for id in &mutation_ids {
                    tx.execute(
                        "DELETE FROM replica_outbox
                         WHERE scope_id = ?1 AND mutation_id = ?2 AND archived = 1",
                        params![scope_id, id.as_str()],
                    )?;
                }
                tx.commit()?;
                Ok(())
            })
            .await
    }

    /// How many unsent changes nobody was told about yet. Each is counted once.
    pub async fn announce_unsent(&self, scope: &WorkspaceReplicaScope) -> Result<i64, StoreError> {
        let scope_id = scope.scope_key();
        let now_ms = self.now_ms();
        self.backend
            .write(move |conn| {
                let told = conn.execute(
                    "UPDATE replica_outbox SET told_at = ?1
                     WHERE scope_id = ?2 AND archived = 1 AND told_at IS NULL",
                    params![now_ms, scope_id],
                )?;
                Ok(i64::try_from(told).unwrap_or(i64::MAX))
            })
            .await
    }
}
