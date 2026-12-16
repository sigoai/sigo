use std::path::PathBuf;

use thiserror::Error;

/// Errors surfaced by `sigo-store` operations.
#[derive(Debug, Error)]
pub enum StoreError {
    #[error("store I/O error: {0}")]
    Io(#[from] std::io::Error),

    #[error("SQLite error: {0}")]
    Sqlite(#[from] rusqlite::Error),

    #[error("invalid private permissions on {path}: {reason}")]
    InvalidPermissions { path: PathBuf, reason: String },

    #[error("SQLite store is corrupt ({path}): {detail}")]
    Corrupt { path: PathBuf, detail: String },

    #[error("migration rehearsal failed for namespace '{namespace}' on {path}: {detail}")]
    MigrationRehearsalFailed {
        namespace: String,
        path: PathBuf,
        detail: String,
    },

    #[error("store writer thread has closed")]
    WriterClosed,

    #[error("single-instance lock could not identify running holder")]
    LockUnidentified,
}

impl StoreError {
    pub fn is_sqlite_busy(&self) -> bool {
        matches!(
            self,
            Self::Sqlite(rusqlite::Error::SqliteFailure(err, _))
                if matches!(
                    err.code,
                    rusqlite::ErrorCode::DatabaseBusy | rusqlite::ErrorCode::DatabaseLocked
                )
        )
    }

    pub fn is_corrupt(&self) -> bool {
        matches!(self, Self::Corrupt { .. })
            || matches!(
                self,
                Self::Sqlite(rusqlite::Error::SqliteFailure(err, _))
                    if matches!(
                        err.code,
                        rusqlite::ErrorCode::DatabaseCorrupt | rusqlite::ErrorCode::NotADatabase
                    )
            )
    }
}
