use std::sync::{Arc, Mutex};
use std::time::Duration;

use rusqlite::Connection;
use sigo_store::SqliteStore;
use sigo_types::sync::MutexExt;

use crate::schema::REPLICA_SCHEMA_PLAN;
use crate::store::contract;

#[derive(Clone)]
pub(crate) enum StoreBackend {
    File(SqliteStore),
    Memory(Arc<Mutex<Option<Connection>>>),
}

impl StoreBackend {
    pub(crate) fn open_in_memory(now_ms: i64) -> Result<Self, sigo_store::StoreError> {
        let mut conn = Connection::open_in_memory()?;
        conn.busy_timeout(Duration::from_secs(5))?;
        conn.execute_batch("PRAGMA foreign_keys = ON; PRAGMA cache_size = -2048;")?;
        let probe = std::env::temp_dir().join(format!(
            "sigo-workspace-replica-rehearsal-{}.sqlite",
            uuid::Uuid::new_v4()
        ));
        sigo_store::migrations::rehearse_and_apply(&probe, &mut conn, &REPLICA_SCHEMA_PLAN)?;
        conn.execute_batch("PRAGMA secure_delete = ON;")?;
        contract::rebuild_for_contract(&mut conn, now_ms)?;
        Ok(Self::Memory(Arc::new(Mutex::new(Some(conn)))))
    }

    pub(crate) async fn read<R, F>(&self, f: F) -> Result<R, sigo_store::StoreError>
    where
        R: Send + 'static,
        F: FnOnce(&Connection) -> Result<R, sigo_store::StoreError> + Send + 'static,
    {
        match self {
            Self::File(store) => store.read_async(f).await,
            Self::Memory(conn) => {
                let guard = conn.lock_unpoisoned();
                let Some(ref conn) = *guard else {
                    return Err(sigo_store::StoreError::WriterClosed);
                };
                f(conn)
            }
        }
    }

    pub(crate) async fn write<R, F>(&self, f: F) -> Result<R, sigo_store::StoreError>
    where
        R: Send + 'static,
        F: FnOnce(&mut Connection) -> Result<R, sigo_store::StoreError> + Send + 'static,
    {
        match self {
            Self::File(store) => store.write_async(f).await,
            Self::Memory(conn) => {
                let mut guard = conn.lock_unpoisoned();
                let Some(ref mut conn) = *guard else {
                    return Err(sigo_store::StoreError::WriterClosed);
                };
                f(conn)
            }
        }
    }

    pub(crate) async fn close(&self) {
        match self {
            Self::File(store) => store.clone().close_async().await,
            Self::Memory(conn) => {
                let _ = conn.lock_unpoisoned().take();
            }
        }
    }
}
