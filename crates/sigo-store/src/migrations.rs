use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

use rusqlite::backup::Backup;
use rusqlite::{Connection, OpenFlags};
use uuid::Uuid;

use crate::error::StoreError;
use crate::ledger::{self, MigrationDrift};
use crate::permissions::enforce_private_file_mode;
use crate::store::{StoreConfig, open_query_only_existing, open_writer};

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

/// Brings the ledger and the schema of `plan` up to date in one transaction, so a crash leaves
/// either the previous state or the finished one. Returns the number of migrations applied.
///
/// The ledger is checked again inside the transaction: another process may have moved it on since
/// the caller looked.
fn bring_current(
    db_path: &Path,
    conn: &mut Connection,
    plan: &SchemaPlan,
) -> Result<usize, StoreError> {
    let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    ledger::ensure_table(&tx)?;
    let state = ledger::check(db_path, &tx, plan)?;
    for m in &state.unverified {
        ledger::record_checksum(&tx, plan.namespace, m)?;
    }
    for m in &state.pending {
        tx.execute_batch(m.sql)?;
        ledger::record_applied(&tx, plan.namespace, m)?;
    }
    tx.commit()?;
    Ok(state.pending.len())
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

/// Rehearse a multi-namespace upgrade on an isolated copy without starting
/// Tokio or a worker. Continue past drift, but stop on any other failure.
pub fn rehearse_namespaces(
    path: &Path,
    plans: impl IntoIterator<Item = SchemaPlan>,
) -> Result<Vec<MigrationDrift>, StoreError> {
    let mut conn = open_writer(path, &StoreConfig::default())?;
    let mut drifts = Vec::new();
    for plan in plans {
        match rehearse_and_apply(path, &mut conn, &plan) {
            Ok(_) => {}
            Err(StoreError::MigrationDrift(drift)) => drifts.push(*drift),
            Err(err) => return Err(err),
        }
    }
    Ok(drifts)
}

/// Checks the applied migrations of `plan` against the ledger, then applies the pending ones to
/// `conn` after rehearsing them on a private copy of `db_path`.
///
/// Returns [`StoreError::MigrationDrift`] without writing anything when the ledger and the plan
/// disagree: nothing may read or migrate that schema. If rehearsal fails, `db_path` is left
/// completely untouched and `MigrationRehearsalFailed` is returned.
pub fn rehearse_and_apply(
    db_path: &Path,
    conn: &mut Connection,
    plan: &SchemaPlan,
) -> Result<usize, StoreError> {
    validate_plan(plan)?;
    let state = ledger::check(db_path, conn, plan)?;
    if state.pending.is_empty() {
        // Only a ledger of a release without checksums still needs a write. It touches no table
        // of the namespace, so there is nothing to rehearse.
        if !state.unverified.is_empty() {
            bring_current(db_path, conn, plan)?;
        }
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

    if let Err(err) = bring_current(db_path, &mut copy_conn, plan) {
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

    bring_current(db_path, conn, plan)
}
