//! Registration is serialized with older Sigo processes using the same SQLite transaction.

use std::path::Path;
use std::time::Duration;

use rusqlite::{Connection, OpenFlags};

/// Hold the legacy registration transaction until the caller finishes the lifecycle change.
pub fn acquire_registration_lock(path: &Path) -> Result<Box<dyn Send>, String> {
    let connection = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_WRITE
            | OpenFlags::SQLITE_OPEN_CREATE
            | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|err| format!("Could not open daemon registration lock: {err}"))?;
    let _ = connection.busy_timeout(Duration::from_secs(10));
    connection.execute_batch("BEGIN IMMEDIATE").map_err(|_| {
        "Could not lock the Host daemon registration. Wait for the other operation to finish."
            .to_owned()
    })?;
    Ok(Box::new(connection))
}

#[cfg(test)]
mod tests {
    use super::acquire_registration_lock;
    use rusqlite::{Connection, ErrorCode};
    use std::time::Duration;

    #[test]
    fn registration_excludes_old_service_managers_until_the_guard_drops() {
        let path = std::env::temp_dir().join(format!(
            "sigo-daemon-registration-{}.lock",
            uuid::Uuid::new_v4()
        ));
        let guard = acquire_registration_lock(&path).unwrap();
        let previous = Connection::open(&path).unwrap();
        previous.busy_timeout(Duration::ZERO).unwrap();
        let busy = previous.execute_batch("BEGIN IMMEDIATE").unwrap_err();
        assert_eq!(busy.sqlite_error_code(), Some(ErrorCode::DatabaseBusy));
        drop(guard);
        previous.execute_batch("BEGIN IMMEDIATE").unwrap();
        drop(previous);
        std::fs::remove_file(path).unwrap();
    }
}
