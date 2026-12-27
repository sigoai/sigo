use std::path::PathBuf;

use rusqlite::ffi;
use sigo_store::{LedgerMismatch, MigrationDrift, StoreError};
use sigo_types::error::{DomainError, ErrorKind};

fn sqlite_failure(code: i32) -> StoreError {
    StoreError::Sqlite(rusqlite::Error::SqliteFailure(ffi::Error::new(code), None))
}

#[test]
fn store_errors_project_to_domain_errors() {
    let path = PathBuf::from("/state/store.sqlite");
    let cases = [
        (
            StoreError::Io(std::io::Error::other("disk")),
            ErrorKind::Internal,
            "internal_error",
        ),
        (
            sqlite_failure(ffi::SQLITE_CONSTRAINT),
            ErrorKind::Internal,
            "internal_error",
        ),
        (
            sqlite_failure(ffi::SQLITE_BUSY),
            ErrorKind::Unavailable,
            "store_busy",
        ),
        (
            sqlite_failure(ffi::SQLITE_NOTADB),
            ErrorKind::Internal,
            "store_corrupt",
        ),
        (
            StoreError::Corrupt {
                path: path.clone(),
                detail: "bad page".to_owned(),
            },
            ErrorKind::Internal,
            "store_corrupt",
        ),
        (
            StoreError::InvalidPermissions {
                path: path.clone(),
                reason: "mode 0755".to_owned(),
            },
            ErrorKind::FailedPrecondition,
            "store_permissions_invalid",
        ),
        (
            StoreError::MigrationRehearsalFailed {
                namespace: "tasks".to_owned(),
                path,
                detail: "syntax error".to_owned(),
            },
            ErrorKind::Internal,
            "store_migration_failed",
        ),
        (
            StoreError::from(Box::new(MigrationDrift {
                namespace: "tasks".to_owned(),
                path: PathBuf::from("/state/store.sqlite"),
                version: 2,
                mismatch: LedgerMismatch::Checksum {
                    expected: "aa".to_owned(),
                    actual: "bb".to_owned(),
                },
            })),
            ErrorKind::FailedPrecondition,
            "store_migration_drift",
        ),
        (
            StoreError::WriterClosed,
            ErrorKind::Unavailable,
            "store_closed",
        ),
        (
            StoreError::ReaderClosed,
            ErrorKind::Unavailable,
            "store_closed",
        ),
        (
            StoreError::LockUnidentified,
            ErrorKind::FailedPrecondition,
            "instance_lock_unidentified",
        ),
    ];
    for (err, kind, code) in cases {
        let message = err.to_string();
        let domain = DomainError::from(err);
        assert_eq!((domain.kind, domain.code.as_ref()), (kind, code));
        assert_eq!(domain.message, message);
    }
}
