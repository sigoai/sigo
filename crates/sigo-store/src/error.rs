use std::path::PathBuf;

use sigo_types::error::{DomainError, ErrorKind, IntoDomainError};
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

impl IntoDomainError for StoreError {
    fn into_domain_error(self) -> DomainError {
        let (kind, code) = if self.is_corrupt() {
            (ErrorKind::Internal, "store_corrupt")
        } else if self.is_sqlite_busy() {
            (ErrorKind::Unavailable, "store_busy")
        } else {
            match &self {
                Self::Io(_) | Self::Sqlite(_) | Self::Corrupt { .. } => {
                    (ErrorKind::Internal, "internal_error")
                }
                Self::InvalidPermissions { .. } => {
                    (ErrorKind::FailedPrecondition, "store_permissions_invalid")
                }
                Self::MigrationRehearsalFailed { .. } => {
                    (ErrorKind::Internal, "store_migration_failed")
                }
                Self::WriterClosed => (ErrorKind::Unavailable, "store_closed"),
                Self::LockUnidentified => {
                    (ErrorKind::FailedPrecondition, "instance_lock_unidentified")
                }
            }
        };
        DomainError::new(kind, code, self.to_string())
    }
}
