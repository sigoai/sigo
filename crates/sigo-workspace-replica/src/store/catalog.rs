use sigo_types::id::WorkspaceId;
use std::collections::HashSet;

use rusqlite::{OptionalExtension, TransactionBehavior, params};
use sigo_service_client::workspaces::Workspace;
use sigo_store::StoreError;
use sigo_types::time::UnixMs;

use super::helpers::remove_workspace_tx;
use super::outbox::is_receipt_revoked;
use crate::model::CatalogSnapshot;
use crate::mutations::CacheInfo;
use crate::store::{WorkspaceReplicaStore, invalid_data};
use crate::types::WorkspaceReplicaScope;

impl WorkspaceReplicaStore {
    pub async fn catalog(
        &self,
        scope: &WorkspaceReplicaScope,
    ) -> Result<Option<CatalogSnapshot>, StoreError> {
        let scope_id = scope.scope_key();
        let receipt_id = scope.receipt_id.clone();
        let now_ms = self.now_ms();
        self.backend
            .read(move |conn| {
                if is_receipt_revoked(conn, &scope_id, receipt_id.as_ref())? {
                    return Ok(None);
                }
                let row: Option<(i64, Option<WorkspaceId>)> = conn
                    .query_row(
                        "SELECT synced_at, default_id FROM replica_scopes WHERE id = ?1",
                        params![scope_id],
                        |row| Ok((row.get(0)?, sigo_store::row_optional_id(row, 1)?)),
                    )
                    .optional()?;
                let Some((synced_at, default_id)) = row else {
                    return Ok(None);
                };
                let mut stmt = conn.prepare(
                    "SELECT data FROM replica_workspaces WHERE scope_id = ?1 ORDER BY id",
                )?;
                let rows = stmt.query_map(params![scope_id], |r| r.get::<_, String>(0))?;
                let mut workspaces = Vec::new();
                for raw in rows {
                    let text = raw?;
                    let ws: Workspace = serde_json::from_str(&text)
                        .map_err(|err| invalid_data(format!("invalid workspace row: {err}")))?;
                    workspaces.push(ws);
                }
                let age_ms = (now_ms - synced_at).max(0);
                Ok(Some(CatalogSnapshot {
                    workspaces,
                    default_id,
                    cache: CacheInfo {
                        synced_at: UnixMs(synced_at),
                        age_ms,
                    },
                }))
            })
            .await
    }
    pub async fn save_catalog(
        &self,
        scope: &WorkspaceReplicaScope,
        rows: Vec<Workspace>,
    ) -> Result<bool, StoreError> {
        let scope_id = scope.scope_key();
        let service = scope.service.clone();
        let receipt_id = scope.receipt_id.clone();
        let now_ms = self.now_ms();
        self.backend
            .write(move |conn| {
                let mut removed = false;
                let saved = {
                    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
                    if is_receipt_revoked(&tx, &scope_id, receipt_id.as_ref())? {
                        false
                    } else {
                        tx.execute(
                        "INSERT INTO replica_scopes (id, service, synced_at) VALUES (?1, ?2, ?3)
                         ON CONFLICT (id) DO UPDATE SET synced_at = excluded.synced_at",
                        params![scope_id, service, now_ms],
                    )?;
                        let retained: HashSet<&str> = rows.iter().map(|r| r.id.as_str()).collect();
                        let existing_ids: Vec<WorkspaceId> = {
                            let mut stmt = tx
                                .prepare("SELECT id FROM replica_workspaces WHERE scope_id = ?1")?;
                            let mapped =
                                stmt.query_map(params![scope_id], |r| sigo_store::row_id(r, 0))?;
                            let mut ids = Vec::new();
                            for id in mapped {
                                ids.push(id?);
                            }
                            ids
                        };
                        for current in existing_ids {
                            if !retained.contains(current.as_str())
                                && remove_workspace_tx(&tx, &scope_id, &current)?
                            {
                                removed = true;
                            }
                        }
                        let mut upsert_stmt = tx.prepare(
                        "INSERT INTO replica_workspaces (scope_id, id, data) VALUES (?1, ?2, ?3)
                         ON CONFLICT (scope_id, id) DO UPDATE SET data = excluded.data",
                    )?;
                        for row in &rows {
                            let data = serde_json::to_string(row).map_err(|err| {
                                invalid_data(format!("serialize workspace: {err}"))
                            })?;
                            upsert_stmt.execute(params![scope_id, row.id.as_str(), data])?;
                        }
                        drop(upsert_stmt);
                        tx.commit()?;
                        true
                    }
                };
                if removed {
                    let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
                }
                Ok(saved)
            })
            .await
    }
    pub async fn select(
        &self,
        scope: &WorkspaceReplicaScope,
        workspace_id: &WorkspaceId,
    ) -> Result<bool, StoreError> {
        let scope_id = scope.scope_key();
        let receipt_id = scope.receipt_id.clone();
        let workspace_id = workspace_id.to_owned();
        self.backend
            .write(move |conn| {
                let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
                if is_receipt_revoked(&tx, &scope_id, receipt_id.as_ref())? {
                    return Ok(false);
                }
                let changed = tx.execute(
                    "UPDATE replica_scopes SET default_id = ?1 WHERE id = ?2
                 AND EXISTS (SELECT 1 FROM replica_workspaces WHERE scope_id = ?2 AND id = ?1)",
                    params![workspace_id.as_str(), scope_id],
                )?;
                tx.commit()?;
                Ok(changed == 1)
            })
            .await
    }
    pub async fn remove_workspace(
        &self,
        scope: &WorkspaceReplicaScope,
        workspace_id: &WorkspaceId,
    ) -> Result<(), StoreError> {
        let scope_id = scope.scope_key();
        let receipt_id = scope.receipt_id.clone();
        let workspace_id = workspace_id.to_owned();
        self.backend
            .write(move |conn| {
                let removed = {
                    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
                    if is_receipt_revoked(&tx, &scope_id, receipt_id.as_ref())? {
                        false
                    } else {
                        let changed = remove_workspace_tx(&tx, &scope_id, &workspace_id)?;
                        tx.commit()?;
                        changed
                    }
                };
                if removed {
                    let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
                }
                Ok(())
            })
            .await
    }
    pub async fn checkpoint(
        &self,
        scope: &WorkspaceReplicaScope,
        workspace_id: &WorkspaceId,
    ) -> Result<Option<i64>, StoreError> {
        let scope_id = scope.scope_key();
        let receipt_id = scope.receipt_id.clone();
        let workspace_id = workspace_id.to_owned();
        self.backend
            .read(move |conn| {
                if is_receipt_revoked(conn, &scope_id, receipt_id.as_ref())? {
                    return Ok(None);
                }
                let seq: Option<i64> = conn
                    .query_row(
                        "SELECT seq FROM replica_sync
                     WHERE scope_id = ?1 AND workspace_id = ?2 AND needs_content_snapshot = 0",
                        params![scope_id, workspace_id.as_str()],
                        |r| r.get(0),
                    )
                    .optional()?;
                Ok(seq)
            })
            .await
    }
}
