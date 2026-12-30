//! SQLite WAL store for the Workspace replica (`workspace-replica.sqlite`).

mod backend;
mod catalog;
mod contract;
mod documents;
mod helpers;
mod outbox;
mod projects;
mod recovery;
mod snapshots;
mod tasks;
mod unsent;

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use sigo_types::BoxFuture;

use sigo_store::{SqliteStore, StoreConfig, StoreError, store::read_existing_async};
use sigo_types::time::{Clock, SystemClock};

use crate::schema::REPLICA_SCHEMA_PLAN;
use crate::types::{REPLICA_DATABASE_FILE, WorkspaceReplicaScope};

pub(crate) use backend::StoreBackend;

/// Checks whether `workspace-replica.sqlite` already exists and has pending outbox services
/// without creating the database or spawning a writer thread.
pub async fn pending_services_if_exists(state_dir: &Path) -> Vec<String> {
    let db_path = state_dir.join(REPLICA_DATABASE_FILE);
    read_existing_async(
        db_path.clone(),
        Duration::from_secs(2),
        move |conn| -> Result<Vec<String>, StoreError> {
            sigo_store::verify_migration_ledger(&db_path, conn, &REPLICA_SCHEMA_PLAN)?;
            let has_table: bool = conn
                .query_row(
                    "SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'replica_outbox'",
                    [],
                    |_| Ok(true),
                )
                .unwrap_or(false);
            if !has_table {
                return Ok(Vec::new());
            }
            let Ok(mut stmt) = conn.prepare(
                "SELECT DISTINCT scope.service
         FROM replica_scopes AS scope
         WHERE EXISTS (
           SELECT 1
           FROM replica_outbox AS item
           WHERE item.scope_id = scope.id AND item.finished_at IS NULL
         )",
            ) else {
                return Ok(Vec::new());
            };
            Ok(stmt
                .query_map([], |row| row.get::<_, String>(0))
                .map(|rows| rows.flatten().collect())
                .unwrap_or_default())
        },
    )
    .await
    .ok()
    .flatten()
    .unwrap_or_default()
}

/// Thread-safe handle to `workspace-replica.sqlite` backed by `sigo_store::SqliteStore` (or an
/// in-memory SQLite connection for deterministic simulations).
#[derive(Clone)]
pub struct WorkspaceReplicaStore {
    generation: i64,
    backend: StoreBackend,
    clock: Arc<dyn Clock>,
}

impl WorkspaceReplicaStore {
    fn config() -> StoreConfig {
        StoreConfig {
            writer_cache_size_kib: -2048,
            reader_cache_size_kib: -1024,
            reader_pool_size: 2,
            busy_timeout: Duration::from_secs(5),
            writer_stack_size: 256 * 1024,
        }
    }

    pub async fn open(state_dir: &Path) -> Result<Self, StoreError> {
        Self::open_with_clock(state_dir, Arc::new(SystemClock)).await
    }

    pub async fn open_with_clock(
        state_dir: &Path,
        clock: Arc<dyn Clock>,
    ) -> Result<Self, StoreError> {
        let db_path = state_dir.join(REPLICA_DATABASE_FILE);
        let store =
            SqliteStore::open_async(db_path, Some(&REPLICA_SCHEMA_PLAN), Self::config()).await?;
        let now_ms = clock.now().0;
        store
            .write_async(move |conn| {
                conn.execute_batch("PRAGMA secure_delete = ON;")?;
                contract::rebuild_for_contract(conn, now_ms)?;
                Ok(())
            })
            .await?;
        Ok(Self {
            generation: 1,
            backend: StoreBackend::File(store),
            clock,
        })
    }

    /// Opens a private in-memory SQLite replica with the identical schema and SQL statements.
    pub fn open_in_memory(clock: Arc<dyn Clock>) -> Result<Self, StoreError> {
        let backend = StoreBackend::open_in_memory(clock.now().0)?;
        Ok(Self {
            generation: 1,
            backend,
            clock,
        })
    }

    pub(crate) fn now_ms(&self) -> i64 {
        self.clock.now().0
    }

    pub async fn close(&self) {
        self.backend.close().await;
    }

    pub async fn pending_services(&self) -> Result<Vec<String>, StoreError> {
        self.backend
            .read(move |conn| {
                let mut stmt = conn.prepare(
                    "SELECT DISTINCT scope.service
                 FROM replica_scopes AS scope
                 WHERE EXISTS (
                   SELECT 1
                   FROM replica_outbox AS item
                   WHERE item.scope_id = scope.id AND item.finished_at IS NULL
                 )",
                )?;
                let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
                let mut out = Vec::new();
                for row in rows {
                    out.push(row?);
                }
                Ok(out)
            })
            .await
    }

    pub fn receipt_revoked<'a>(
        &'a self,
        scope: &'a WorkspaceReplicaScope,
    ) -> BoxFuture<'a, Result<bool, StoreError>> {
        Box::pin(async move {
            let Some(ref receipt_id) = scope.receipt_id else {
                return Ok(false);
            };
            let scope_id = scope.scope_key();
            let receipt_id = receipt_id.clone();
            self.backend
                .read(move |conn| outbox::is_receipt_revoked(conn, &scope_id, Some(&receipt_id)))
                .await
        })
    }
}

/// Forgets a replica scope directly when the Host daemon is stopped (preserving revocation fence
/// and secure-delete + WAL truncation so purged titles never remain on disk).
pub async fn forget_stopped_workspace_replica(
    state_dir: &Path,
    scope: &WorkspaceReplicaScope,
) -> Result<(), StoreError> {
    let db_path = state_dir.join(REPLICA_DATABASE_FILE);
    if !tokio::fs::try_exists(db_path).await.unwrap_or(false) {
        return Ok(());
    }
    let store = WorkspaceReplicaStore::open(state_dir).await?;
    let result = store.forget(scope).await;
    store.close().await;
    result
}

pub(crate) fn invalid_data(msg: String) -> StoreError {
    StoreError::Io(std::io::Error::new(std::io::ErrorKind::InvalidData, msg))
}
