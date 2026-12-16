use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use rusqlite::backup::Backup;
use rusqlite::{Connection, OpenFlags, params};
use uuid::Uuid;

use crate::error::StoreError;
use crate::permissions::enforce_private_file_mode;
use crate::store::open_query_only_existing;

/// A single idempotent schema migration step.
#[derive(Debug, Clone, Copy)]
pub struct Migration {
    pub version: u32,
    pub name: &'static str,
    pub sql: &'static str,
}

/// Namespaced set of strictly ascending migrations for one store module.
#[derive(Debug, Clone, Copy)]
pub struct SchemaPlan {
    pub namespace: &'static str,
    pub migrations: &'static [Migration],
}

const CREATE_MIGRATIONS_TABLE: &str = "
CREATE TABLE IF NOT EXISTS schema_migrations (
    namespace TEXT NOT NULL,
    version INTEGER NOT NULL,
    name TEXT NOT NULL,
    applied_at INTEGER NOT NULL,
    PRIMARY KEY (namespace, version)
);
";

struct RehearsalGuard {
    base: PathBuf,
}

impl RehearsalGuard {
    fn new(db_path: &Path) -> Self {
        let file_name = db_path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("store.sqlite");
        let temp_name = format!(".{file_name}.rehearsal-{}.sqlite", Uuid::new_v4());
        Self {
            base: db_path.with_file_name(temp_name),
        }
    }

    fn sidecar(&self, suffix: &str) -> PathBuf {
        let mut os = self.base.as_os_str().to_os_string();
        os.push(suffix);
        PathBuf::from(os)
    }
}

impl Drop for RehearsalGuard {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.base);
        let _ = fs::remove_file(self.sidecar("-wal"));
        let _ = fs::remove_file(self.sidecar("-shm"));
    }
}

fn snapshot_connection_to_path(src: &Connection, dst: &Path) -> Result<(), StoreError> {
    let mut dst_conn = Connection::open_with_flags(
        dst,
        OpenFlags::SQLITE_OPEN_READ_WRITE
            | OpenFlags::SQLITE_OPEN_CREATE
            | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )?;
    enforce_private_file_mode(dst)?;
    let _ = dst_conn.busy_timeout(Duration::from_secs(5));

    let backup_result = (|| -> Result<(), StoreError> {
        let backup = Backup::new(src, &mut dst_conn)?;
        backup.run_to_completion(100, Duration::from_millis(10), None)?;
        Ok(())
    })();

    drop(dst_conn);
    if backup_result.is_err() {
        let _ = fs::remove_file(dst);
        for suffix in ["-wal", "-shm"] {
            let mut sidecar = dst.as_os_str().to_os_string();
            sidecar.push(suffix);
            let _ = fs::remove_file(PathBuf::from(sidecar));
        }
    }
    backup_result
}

/// Creates a transactionally consistent standalone SQLite snapshot of `src` at `dst` using the
/// SQLite Online Backup API.
///
/// Opens `src` read-write with `PRAGMA query_only = ON` (ADR-0068) so closed WAL databases without
/// sidecars work and active uncheckpointed `-wal` pages are captured without mutating `src`.
pub fn snapshot_sqlite_database(src: &Path, dst: &Path) -> Result<(), StoreError> {
    let src_conn = open_query_only_existing(src, -1024, Duration::from_secs(5))?;
    snapshot_connection_to_path(&src_conn, dst)
}

fn read_applied_max_version(conn: &Connection, namespace: &str) -> Result<u32, StoreError> {
    let has_table: bool = conn
        .query_row(
            "SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'schema_migrations'",
            [],
            |_| Ok(true),
        )
        .unwrap_or(false);
    if !has_table {
        return Ok(0);
    }
    let max: Option<u32> = conn.query_row(
        "SELECT MAX(version) FROM schema_migrations WHERE namespace = ?1",
        params![namespace],
        |row| row.get(0),
    )?;
    Ok(max.unwrap_or(0))
}

fn validate_plan(plan: &SchemaPlan) -> Result<(), StoreError> {
    let mut prev = 0u32;
    for m in plan.migrations {
        if m.version == 0 || m.version <= prev {
            return Err(StoreError::MigrationRehearsalFailed {
                namespace: plan.namespace.to_owned(),
                path: PathBuf::new(),
                detail: format!(
                    "migration versions must be strictly ascending positive integers (saw {} after {prev})",
                    m.version
                ),
            });
        }
        prev = m.version;
    }
    Ok(())
}

fn now_unix_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn apply_pending_tx(
    conn: &mut Connection,
    namespace: &str,
    pending: &[Migration],
) -> Result<(), StoreError> {
    let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    tx.execute_batch(CREATE_MIGRATIONS_TABLE)?;
    let now = now_unix_ms();
    for m in pending {
        tx.execute_batch(m.sql)?;
        tx.execute(
            "INSERT INTO schema_migrations (namespace, version, name, applied_at) VALUES (?1, ?2, ?3, ?4)",
            params![namespace, m.version, m.name, now],
        )?;
    }
    tx.commit()?;
    Ok(())
}

#[derive(Debug, thiserror::Error)]
enum IntegrityError {
    #[error(transparent)]
    Sqlite(#[from] rusqlite::Error),
    #[error("quick_check returned: {0}")]
    CheckFailed(String),
}

fn check_integrity(conn: &Connection) -> Result<(), IntegrityError> {
    let status: String = conn.query_row("PRAGMA quick_check(1)", [], |row| row.get(0))?;
    if status != "ok" {
        return Err(IntegrityError::CheckFailed(status));
    }
    Ok(())
}

/// Rehearses all pending migrations on a private copy of `db_path` before applying them to `conn`.
///
/// If rehearsal fails, `db_path` is left completely untouched and `MigrationRehearsalFailed` is returned.
pub fn rehearse_and_apply(
    db_path: &Path,
    conn: &mut Connection,
    plan: &SchemaPlan,
) -> Result<usize, StoreError> {
    validate_plan(plan)?;
    let current = read_applied_max_version(conn, plan.namespace)?;
    let pending: Vec<Migration> = plan
        .migrations
        .iter()
        .copied()
        .filter(|m| m.version > current)
        .collect();
    if pending.is_empty() {
        return Ok(0);
    }

    // Rehearse pending migrations on a consistent online-backup snapshot before modifying the live database.
    let rehearsal = RehearsalGuard::new(db_path);
    snapshot_connection_to_path(conn, &rehearsal.base).map_err(|err| {
        StoreError::MigrationRehearsalFailed {
            namespace: plan.namespace.to_owned(),
            path: db_path.to_path_buf(),
            detail: format!("failed to snapshot database for rehearsal: {err}"),
        }
    })?;

    let mut copy_conn = Connection::open_with_flags(
        &rehearsal.base,
        OpenFlags::SQLITE_OPEN_READ_WRITE
            | OpenFlags::SQLITE_OPEN_CREATE
            | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|err| StoreError::MigrationRehearsalFailed {
        namespace: plan.namespace.to_owned(),
        path: db_path.to_path_buf(),
        detail: format!("failed to open rehearsal copy: {err}"),
    })?;
    let _ = copy_conn.busy_timeout(Duration::from_secs(5));
    let _ = copy_conn.execute_batch("PRAGMA foreign_keys = ON; PRAGMA cache_size = -1024;");

    if let Err(err) = apply_pending_tx(&mut copy_conn, plan.namespace, &pending) {
        return Err(StoreError::MigrationRehearsalFailed {
            namespace: plan.namespace.to_owned(),
            path: db_path.to_path_buf(),
            detail: err.to_string(),
        });
    }
    if let Err(err) = check_integrity(&copy_conn) {
        return Err(StoreError::MigrationRehearsalFailed {
            namespace: plan.namespace.to_owned(),
            path: db_path.to_path_buf(),
            detail: err.to_string(),
        });
    }
    drop(copy_conn);
    drop(rehearsal);

    apply_pending_tx(conn, plan.namespace, &pending)?;
    Ok(pending.len())
}
