//! Shared access to `environment.sqlite` and the cross-process account link lock.

use std::fs;
use std::io;
#[cfg(unix)]
use std::os::unix::fs::DirBuilderExt;
use std::path::Path;
use std::time::{Duration, Instant};

use rusqlite::{Connection, ErrorCode as SqliteErrorCode};
use sigo_service_client::ServiceError;
use sigo_store::StoreError;
use thiserror::Error;

const ENVIRONMENT_DB_FILE: &str = "environment.sqlite";
const ACCOUNT_LINK_LOCK_FILE: &str = "account-link.lock";

/// Failure reading or writing `environment.sqlite`, the keys it holds, or the account link lock.
#[derive(Debug, Error)]
pub enum EnvironmentStoreError {
    #[error("failed to create state directory: {0}")]
    CreateStateDir(#[source] io::Error),

    #[error("failed to open environment.sqlite: {0}")]
    Open(#[source] rusqlite::Error),

    #[error("failed to open account-link.lock: {0}")]
    OpenLock(#[source] rusqlite::Error),

    #[error("failed to acquire account link lock: {0}")]
    AcquireLock(#[source] rusqlite::Error),

    #[error(transparent)]
    Sqlite(#[from] rusqlite::Error),

    #[error(transparent)]
    Store(#[from] StoreError),

    #[error(transparent)]
    Signing(#[from] ServiceError),

    #[error(transparent)]
    Certificate(#[from] serde_json::Error),
}

fn ensure_state_dir(state_dir: &Path) -> Result<(), EnvironmentStoreError> {
    if state_dir.exists() {
        return Ok(());
    }
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    builder.mode(0o700);
    builder
        .create(state_dir)
        .map_err(EnvironmentStoreError::CreateStateDir)
}

/// Opens `environment.sqlite` for writing, creating it and the state directory if absent.
pub(crate) fn open_environment_db_rw(
    state_dir: &Path,
) -> Result<Connection, EnvironmentStoreError> {
    ensure_state_dir(state_dir)?;
    let conn = Connection::open(state_dir.join(ENVIRONMENT_DB_FILE))
        .map_err(EnvironmentStoreError::Open)?;
    let _ = conn.busy_timeout(Duration::from_secs(5));
    Ok(conn)
}

/// Blocks for up to 12 s until this process holds the account link lock. Dropping the returned
/// connection releases it.
pub(crate) fn acquire_account_link_lock(
    state_dir: &Path,
) -> Result<Connection, EnvironmentStoreError> {
    ensure_state_dir(state_dir)?;
    let conn = Connection::open(state_dir.join(ACCOUNT_LINK_LOCK_FILE))
        .map_err(EnvironmentStoreError::OpenLock)?;
    let _ = conn.busy_timeout(Duration::from_millis(0));
    let deadline = Instant::now() + Duration::from_secs(12);
    loop {
        match conn.execute_batch("BEGIN IMMEDIATE") {
            Ok(()) => return Ok(conn),
            Err(rusqlite::Error::SqliteFailure(err, _))
                if err.code == SqliteErrorCode::DatabaseBusy && Instant::now() < deadline =>
            {
                std::thread::sleep(Duration::from_millis(25));
            }
            Err(err) => return Err(EnvironmentStoreError::AcquireLock(err)),
        }
    }
}
