use std::path::Path;
use std::thread;
use std::time::Duration;

use rusqlite::{Connection, ErrorCode as SqliteErrorCode, OpenFlags, params};
use serde::{Deserialize, Serialize};
use sigo_types::time::{Clock, SystemClock};
use uuid::Uuid;

use crate::error::StoreError;
use crate::permissions::{enforce_private_file_mode, ensure_private_dir};
use crate::store::open_query_only_existing;

/// Filename of the Rust Host daemon single-instance SQLite WAL lock.
pub const INSTANCE_LOCK_FILE: &str = "instance.lock";

const ACQUIRE_ATTEMPTS: usize = 40;
const RETRY_DELAY: Duration = Duration::from_millis(50);
const LOCK_CACHE_SIZE_KIB: i32 = -512;

/// Committed holder metadata stored inside `instance.lock`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HolderRecord {
    pub host: String,
    pub pid: u32,
    pub started_at: i64,
}

#[derive(Debug)]
struct HolderRow {
    holder: HolderRecord,
    attempt: String,
}

/// Outcome of attempting to acquire the single-instance lock for a state directory.
#[derive(Debug)]
pub enum AcquireOutcome {
    Acquired(InstanceLock),
    Held(HolderRecord),
}

enum Step {
    Acquired(InstanceLock),
    Held(HolderRecord),
    Retry,
}

/// Exclusive single-instance lock held for the lifetime of a Host daemon process.
///
/// Backed by an open SQLite WAL `BEGIN IMMEDIATE` write transaction so the OS kernel releases
/// the lock automatically if the process crashes, while concurrent readers can still inspect
/// the committed `holder` record without blocking.
#[derive(Debug)]
pub struct InstanceLock {
    conn: Option<Connection>,
    attempt: String,
    holder: HolderRecord,
}

impl InstanceLock {
    /// Acquires the single-instance lock in `state_dir` for `host` (e.g. `"cli"` or `"desktop"`).
    pub fn acquire(state_dir: &Path, host: &str) -> Result<AcquireOutcome, StoreError> {
        ensure_private_dir(state_dir)?;
        let lock_path = state_dir.join(INSTANCE_LOCK_FILE);

        for _ in 0..ACQUIRE_ATTEMPTS {
            match try_acquire_once(&lock_path, host)? {
                Step::Acquired(lock) => return Ok(AcquireOutcome::Acquired(lock)),
                Step::Held(holder) => return Ok(AcquireOutcome::Held(holder)),
                Step::Retry => thread::sleep(RETRY_DELAY),
            }
        }
        Err(StoreError::LockUnidentified)
    }

    /// Lock contention and SQLite recovery must not block the daemon executor.
    pub async fn acquire_async(state_dir: &Path, host: &str) -> Result<AcquireOutcome, StoreError> {
        let state_dir = state_dir.to_owned();
        let host = host.to_owned();
        tokio::task::spawn_blocking(move || Self::acquire(&state_dir, &host))
            .await
            .map_err(|_| StoreError::LockUnidentified)?
    }

    pub async fn release_async(mut self) {
        let _ = tokio::task::spawn_blocking(move || self.release()).await;
    }

    pub fn holder(&self) -> &HolderRecord {
        &self.holder
    }

    /// Deletes this instance's holder row and releases the SQLite write lock (idempotent).
    pub fn release(&mut self) {
        if let Some(conn) = self.conn.take() {
            let _ = conn.execute(
                "DELETE FROM holder WHERE attempt = ?1",
                params![&self.attempt],
            );
            let _ = conn.execute_batch("COMMIT");
            drop(conn);
        }
    }
}

impl Drop for InstanceLock {
    fn drop(&mut self) {
        self.release();
    }
}

/// Inspect the instance lock off the executor, including SQLite recovery and retries.
pub async fn read_instance_holder_async(
    state_dir: &Path,
) -> Result<Option<HolderRecord>, StoreError> {
    let state_dir = state_dir.to_owned();
    crate::run_sqlite_async(move || read_instance_holder(&state_dir, false)).await?
}

/// Reads the live instance lock holder without taking ownership of the lock.
///
/// Never creates `instance.lock` or any directory if the file does not exist.
pub fn read_instance_holder(
    state_dir: &Path,
    wait_for_holder: bool,
) -> Result<Option<HolderRecord>, StoreError> {
    let lock_path = state_dir.join(INSTANCE_LOCK_FILE);
    if !lock_path.exists() {
        return Ok(None);
    }

    let conn = open_lock_conn(&lock_path, false)?;
    for _ in 0..ACQUIRE_ATTEMPTS {
        match conn.execute_batch("BEGIN IMMEDIATE") {
            Ok(()) => {
                let _ = conn.execute_batch("ROLLBACK");
                return Ok(None);
            }
            Err(err) if is_busy(&err) => {
                if let Step::Held(holder) = read_live_holder(&lock_path, None) {
                    return Ok(Some(holder));
                }
                if !wait_for_holder {
                    return Ok(None);
                }
                thread::sleep(RETRY_DELAY);
            }
            Err(err) => return Err(StoreError::Sqlite(err)),
        }
    }
    Err(StoreError::LockUnidentified)
}

fn open_lock_conn(lock_path: &Path, create: bool) -> Result<Connection, StoreError> {
    let mut flags = OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    if create {
        flags |= OpenFlags::SQLITE_OPEN_CREATE;
    }
    let conn = Connection::open_with_flags(lock_path, flags)?;
    if create {
        enforce_private_file_mode(lock_path)?;
    }
    conn.busy_timeout(Duration::ZERO)?;
    let _ = conn.execute_batch(&format!("PRAGMA cache_size = {LOCK_CACHE_SIZE_KIB};"));
    Ok(conn)
}

fn try_acquire_once(lock_path: &Path, host: &str) -> Result<Step, StoreError> {
    let conn = open_lock_conn(lock_path, true)?;
    // The lock is live process state, not durable user data: WAL with synchronous=NORMAL keeps the
    // database crash-consistent without an fsync on the daemon start-to-hello path (ADR-0072).
    if let Err(err) = conn
        .execute_batch("PRAGMA synchronous = NORMAL; PRAGMA journal_mode = WAL; BEGIN IMMEDIATE;")
    {
        if is_busy(&err) {
            return Ok(read_live_holder(lock_path, None));
        }
        return Err(StoreError::Sqlite(err));
    }

    let attempt = Uuid::new_v4().to_string();
    let started_at = SystemClock.now().0;
    let pid = std::process::id();
    let holder = HolderRecord {
        host: host.to_owned(),
        pid,
        started_at,
    };

    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS holder (
            singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
            host TEXT NOT NULL,
            pid INTEGER NOT NULL,
            started_at INTEGER NOT NULL,
            attempt TEXT NOT NULL
        );",
    )?;
    conn.execute(
        "INSERT OR REPLACE INTO holder (singleton, host, pid, started_at, attempt)
         VALUES (1, ?1, ?2, ?3, ?4)",
        params![
            &holder.host,
            i64::from(holder.pid),
            holder.started_at,
            &attempt
        ],
    )?;
    // Commit first so concurrent readers can see the holder record, then immediately re-acquire
    // the write lock to hold for the process lifetime.
    conn.execute_batch("COMMIT")?;

    if let Err(err) = conn.execute_batch("BEGIN IMMEDIATE") {
        if is_busy(&err) {
            return Ok(read_live_holder(lock_path, Some(&attempt)));
        }
        return Err(StoreError::Sqlite(err));
    }

    Ok(Step::Acquired(InstanceLock {
        conn: Some(conn),
        attempt,
        holder,
    }))
}

fn read_live_holder(lock_path: &Path, own_attempt: Option<&str>) -> Step {
    let Ok(reader) = open_query_only_existing(lock_path, LOCK_CACHE_SIZE_KIB, Duration::ZERO)
    else {
        return Step::Retry;
    };
    let row: Result<HolderRow, _> = reader.query_row(
        "SELECT host, pid, started_at, attempt FROM holder WHERE singleton = 1",
        [],
        |r| {
            let pid_raw: i64 = r.get(1)?;
            let pid = u32::try_from(pid_raw).unwrap_or(0);
            Ok(HolderRow {
                holder: HolderRecord {
                    host: r.get(0)?,
                    pid,
                    started_at: r.get(2)?,
                },
                attempt: r.get(3)?,
            })
        },
    );
    match row {
        Ok(found)
            if found.holder.pid > 0
                && Some(found.attempt.as_str()) != own_attempt
                && is_process_alive(found.holder.pid) =>
        {
            Step::Held(found.holder)
        }
        _ => Step::Retry,
    }
}

fn is_busy(err: &rusqlite::Error) -> bool {
    matches!(
        err,
        rusqlite::Error::SqliteFailure(inner, _)
            if matches!(
                inner.code,
                SqliteErrorCode::DatabaseBusy | SqliteErrorCode::DatabaseLocked
            )
    )
}

pub fn is_process_alive(pid: u32) -> bool {
    #[cfg(unix)]
    {
        sigo_platform::process::is_process_alive(pid)
    }
    #[cfg(not(unix))]
    {
        pid > 0
    }
}
