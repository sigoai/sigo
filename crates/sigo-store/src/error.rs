use std::path::PathBuf;

use sigo_types::error::{DomainError, ErrorKind, IntoDomainError, codes};
use thiserror::Error;

use crate::ledger::MigrationDrift;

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

    #[error(transparent)]
    MigrationDrift(#[from] Box<MigrationDrift>),

    #[error("store writer thread has closed")]
    WriterClosed,

    #[error("store reader thread has closed")]
    ReaderClosed,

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

    /// The drift, when the applied migrations do not match the ones of this build.
    pub fn migration_drift(&self) -> Option<&MigrationDrift> {
        match self {
            Self::MigrationDrift(drift) => Some(drift),
            _ => None,
        }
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
            (ErrorKind::Internal, codes::STORE_CORRUPT)
        } else if self.is_sqlite_busy() {
            (ErrorKind::Unavailable, codes::STORE_BUSY)
        } else {
            match &self {
                Self::MigrationDrift(drift) => return (**drift).clone().into_domain_error(),
                Self::Io(_) | Self::Sqlite(_) | Self::Corrupt { .. } => {
                    (ErrorKind::Internal, codes::INTERNAL_ERROR)
                }
                Self::InvalidPermissions { .. } => (
                    ErrorKind::FailedPrecondition,
                    codes::STORE_PERMISSIONS_INVALID,
                ),
                Self::MigrationRehearsalFailed { .. } => {
                    (ErrorKind::Internal, codes::STORE_MIGRATION_FAILED)
                }
                Self::WriterClosed | Self::ReaderClosed => {
                    (ErrorKind::Unavailable, codes::STORE_CLOSED)
                }
                Self::LockUnidentified => (
                    ErrorKind::FailedPrecondition,
                    codes::INSTANCE_LOCK_UNIDENTIFIED,
                ),
            }
        };
        DomainError::new(kind, code, self.to_string())
    }
}
