//! The migration ledger: which migrations of each namespace a database holds, and whether they
//! are the ones of this build.
//!
//! `schema_migrations` is a persisted contract (ADR-0090) shared by every release that opens the
//! file. Releases up to `desktop-v0.1.30` created it without `checksum` and name their columns in
//! every statement, so the column is nullable and added in place: they keep reading and appending
//! to an upgraded ledger after a rollback, and the next checked start fills what they left empty.

use std::path::{Path, PathBuf};

use rusqlite::{Connection, params};
use sha2::{Digest, Sha256};
use sigo_types::error::{DomainError, ErrorKind, IntoDomainError, codes};
use sigo_types::time::{Clock, SystemClock};

use crate::error::StoreError;
use crate::migrations::{Migration, SchemaPlan};

const CREATE_TABLE: &str = "
CREATE TABLE IF NOT EXISTS schema_migrations (
    namespace TEXT NOT NULL,
    version INTEGER NOT NULL,
    name TEXT NOT NULL,
    applied_at INTEGER NOT NULL,
    checksum TEXT,
    PRIMARY KEY (namespace, version)
);
";

/// Migration drift: a namespace holds a migration that this build does not know under that
/// version, so its tables may not have the shape the code expects. Nothing may query them.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error(
    "{} To start with an empty store and keep the old file, run: {}",
    self.summary(),
    self.recovery_action()
)]
pub struct MigrationDrift {
    pub namespace: String,
    pub path: PathBuf,
    pub version: u32,
    pub mismatch: LedgerMismatch,
}

/// How the ledger and the plan disagree at one version.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LedgerMismatch {
    /// Another migration was applied under this version.
    Name { expected: String, actual: String },
    /// The migration has the right name but was applied with other SQL.
    Checksum { expected: String, actual: String },
    /// A later version is applied, but this one is not in the ledger.
    NotApplied { expected: String },
    /// The ledger holds a version that this build skips.
    NotInPlan { actual: String },
}

impl LedgerMismatch {
    const NONE: &str = "no migration";

    pub fn expected(&self) -> &str {
        match self {
            Self::Name { expected, .. }
            | Self::Checksum { expected, .. }
            | Self::NotApplied { expected } => expected,
            Self::NotInPlan { .. } => Self::NONE,
        }
    }

    pub fn actual(&self) -> &str {
        match self {
            Self::Name { actual, .. }
            | Self::Checksum { actual, .. }
            | Self::NotInPlan { actual } => actual,
            Self::NotApplied { .. } => Self::NONE,
        }
    }
}

impl MigrationDrift {
    /// What drifted, without the next step.
    pub fn summary(&self) -> String {
        format!(
            "Migration drift in namespace '{}' at version {}: expected {}, found {}.",
            self.namespace,
            self.version,
            self.mismatch.expected(),
            self.mismatch.actual()
        )
    }

    /// Command that moves the database aside, so its data is kept, and starts with a new one.
    ///
    /// The database goes into a directory of its own together with `-wal` and `-shm`, which can hold
    /// committed pages, and `mkdir` stops the command when that directory exists. `find` moves the
    /// files that are there in any shell; after a clean stop there is only the database.
    pub fn recovery_action(&self) -> String {
        let directory = self.path.parent().unwrap_or(Path::new(""));
        let file = self.path.file_name().unwrap_or_default().to_string_lossy();
        let aside = (1..=u32::MAX)
            .map(|copy| match copy {
                1 => directory.join(format!("{file}.drift")),
                _ => directory.join(format!("{file}.drift-{copy}")),
            })
            .find(|path| !path.exists())
            .unwrap_or_default();
        format!(
            "sigo daemon stop && mkdir {aside} && find {directory} -maxdepth 1 -type f \\( -name {file} -o -name {sidecars} \\) -exec mv {{}} {aside} \\; && sigo daemon start",
            aside = shell_quote(&aside.to_string_lossy()),
            directory = shell_quote(&directory.to_string_lossy()),
            sidecars = shell_quote(&format!("{file}-*")),
            file = shell_quote(&file),
        )
    }
}

/// One shell word, whatever `text` contains.
fn shell_quote(text: &str) -> String {
    format!("'{}'", text.replace('\'', r"'\''"))
}

impl IntoDomainError for MigrationDrift {
    fn into_domain_error(self) -> DomainError {
        DomainError::new(
            ErrorKind::FailedPrecondition,
            codes::STORE_MIGRATION_DRIFT,
            self.to_string(),
        )
        .with_detail("namespace", self.namespace.clone())
        .with_detail("version", self.version.to_string())
        .with_detail("expected", self.mismatch.expected())
        .with_detail("actual", self.mismatch.actual())
        .with_detail("recovery_action", self.recovery_action())
    }
}

struct Applied {
    version: u32,
    name: String,
    checksum: Option<String>,
}

/// A ledger whose applied migrations all belong to the plan.
pub(crate) struct LedgerState {
    /// Applied by a release that recorded no checksum; version and name match.
    pub unverified: Vec<Migration>,
    pub pending: Vec<Migration>,
}

impl Migration {
    /// Lowercase hex sha256 of the exact SQL text.
    pub fn checksum(&self) -> String {
        use std::fmt::Write as _;

        let digest = Sha256::digest(self.sql.as_bytes());
        let mut hex = String::with_capacity(64);
        for byte in digest {
            let _ = write!(hex, "{byte:02x}");
        }
        hex
    }
}

fn has_column(conn: &Connection, column: &str) -> Result<bool, StoreError> {
    Ok(conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM pragma_table_info('schema_migrations') WHERE name = ?1)",
        params![column],
        |row| row.get(0),
    )?)
}

fn read_applied(conn: &Connection, namespace: &str) -> Result<Vec<Applied>, StoreError> {
    // Without the table, `pragma_table_info` returns no rows.
    if !has_column(conn, "version")? {
        return Ok(Vec::new());
    }
    let checksum = if has_column(conn, "checksum")? {
        "checksum"
    } else {
        "NULL"
    };
    let mut stmt = conn.prepare(&format!(
        "SELECT version, name, {checksum} FROM schema_migrations
         WHERE namespace = ?1 ORDER BY version"
    ))?;
    let rows = stmt.query_map(params![namespace], |row| {
        Ok(Applied {
            version: row.get(0)?,
            name: row.get(1)?,
            checksum: row.get(2)?,
        })
    })?;
    Ok(rows.collect::<Result<_, _>>()?)
}

fn mismatch(migration: &Migration, applied: &Applied) -> Option<LedgerMismatch> {
    if applied.name != migration.name {
        return Some(LedgerMismatch::Name {
            expected: migration.name.to_owned(),
            actual: applied.name.clone(),
        });
    }
    let actual = applied.checksum.as_ref()?;
    let expected = migration.checksum();
    (*actual != expected).then(|| LedgerMismatch::Checksum {
        expected,
        actual: actual.clone(),
    })
}

/// Compares every applied migration of `plan.namespace` with the plan. Only reads.
///
/// Versions after the last one of the plan come from a newer release that was rolled back. The
/// previous release must keep working on those databases (ADR-0068), so they are not drift.
pub(crate) fn check(
    db_path: &Path,
    conn: &Connection,
    plan: &SchemaPlan,
) -> Result<LedgerState, StoreError> {
    let drift = |version, mismatch| {
        StoreError::from(Box::new(MigrationDrift {
            namespace: plan.namespace.to_owned(),
            path: db_path.to_path_buf(),
            version,
            mismatch,
        }))
    };
    let applied = read_applied(conn, plan.namespace)?;
    let last_applied = applied.last().map_or(0, |row| row.version);
    let last_planned = plan.migrations.last().map_or(0, |m| m.version);

    let mut state = LedgerState {
        unverified: Vec::new(),
        pending: Vec::new(),
    };
    for migration in plan.migrations {
        match applied.iter().find(|row| row.version == migration.version) {
            Some(row) => {
                if let Some(mismatch) = mismatch(migration, row) {
                    return Err(drift(migration.version, mismatch));
                }
                if row.checksum.is_none() {
                    state.unverified.push(*migration);
                }
            }
            None if migration.version < last_applied => {
                return Err(drift(
                    migration.version,
                    LedgerMismatch::NotApplied {
                        expected: migration.name.to_owned(),
                    },
                ));
            }
            None => state.pending.push(*migration),
        }
    }
    let unknown = applied.iter().find(|row| {
        row.version < last_planned && !plan.migrations.iter().any(|m| m.version == row.version)
    });
    if let Some(row) = unknown {
        return Err(drift(
            row.version,
            LedgerMismatch::NotInPlan {
                actual: row.name.clone(),
            },
        ));
    }
    Ok(state)
}

/// Checks the applied migrations of `plan` without writing, for connections that only read.
///
/// Pending migrations and a ledger without checksums are fine here; only drift is an error.
pub fn verify_migration_ledger(
    db_path: &Path,
    conn: &Connection,
    plan: &SchemaPlan,
) -> Result<(), StoreError> {
    check(db_path, conn, plan).map(|_| ())
}

/// Creates the ledger, or adds the column that releases without checksums did not have.
pub(crate) fn ensure_table(tx: &Connection) -> Result<(), StoreError> {
    tx.execute_batch(CREATE_TABLE)?;
    if !has_column(tx, "checksum")? {
        tx.execute_batch("ALTER TABLE schema_migrations ADD COLUMN checksum TEXT;")?;
    }
    Ok(())
}

pub(crate) fn record_applied(
    tx: &Connection,
    namespace: &str,
    migration: &Migration,
) -> Result<(), StoreError> {
    tx.execute(
        "INSERT INTO schema_migrations (namespace, version, name, applied_at, checksum)
         VALUES (?1, ?2, ?3, ?4, ?5)",
        params![
            namespace,
            migration.version,
            migration.name,
            SystemClock.now().0,
            migration.checksum()
        ],
    )?;
    Ok(())
}

pub(crate) fn record_checksum(
    tx: &Connection,
    namespace: &str,
    migration: &Migration,
) -> Result<(), StoreError> {
    tx.execute(
        "UPDATE schema_migrations SET checksum = ?3 WHERE namespace = ?1 AND version = ?2",
        params![namespace, migration.version, migration.checksum()],
    )?;
    Ok(())
}
