use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use rusqlite::{Connection, OpenFlags, params};
use uuid::Uuid;

use crate::error::StoreError;
use crate::permissions::enforce_private_file_mode;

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

fn copy_database_files(src: &Path, dst: &RehearsalGuard) -> Result<(), StoreError> {
    if src.exists() {
        fs::copy(src, &dst.base)?;
        enforce_private_file_mode(&dst.base)?;
    }
    for suffix in ["-wal", "-shm"] {
        let mut src_sidecar = src.as_os_str().to_os_string();
        src_sidecar.push(suffix);
        let src_path = PathBuf::from(src_sidecar);
        if src_path.exists() {
            let dst_path = dst.sidecar(suffix);
            fs::copy(&src_path, &dst_path)?;
            enforce_private_file_mode(&dst_path)?;
        }
    }
    Ok(())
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

fn check_integrity(conn: &Connection) -> Result<(), String> {
    let status: String = conn
        .query_row("PRAGMA quick_check(1)", [], |row| row.get(0))
        .map_err(|err| err.to_string())?;
    if status != "ok" {
        return Err(format!("quick_check returned: {status}"));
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

    // Rehearse pending migrations on a private copy before modifying the live database.
    let rehearsal = RehearsalGuard::new(db_path);
    copy_database_files(db_path, &rehearsal).map_err(|err| {
        StoreError::MigrationRehearsalFailed {
            namespace: plan.namespace.to_owned(),
            path: db_path.to_path_buf(),
            detail: format!("failed to copy database for rehearsal: {err}"),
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
    if let Err(detail) = check_integrity(&copy_conn) {
        return Err(StoreError::MigrationRehearsalFailed {
            namespace: plan.namespace.to_owned(),
            path: db_path.to_path_buf(),
            detail,
        });
    }
    drop(copy_conn);
    drop(rehearsal);

    apply_pending_tx(conn, plan.namespace, &pending)?;
    Ok(pending.len())
}
