//! Changes that an older version of Sigo queued and that were never sent (ADR-0090). They stay in the
//! outbox with their content until the person discards them.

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
        self.backend
            .read(move |conn| {
                let mut stmt = conn.prepare(
                    "SELECT workspace.data, item.mutation, item.queued_at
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
                    changes.push(UnsentChange {
                        workspace,
                        mutation,
                        queued_at: row.get(2)?,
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
