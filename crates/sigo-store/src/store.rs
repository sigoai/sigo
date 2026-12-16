use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex, mpsc};
use std::thread::{self, JoinHandle};
use std::time::Duration;

use rusqlite::{Connection, OpenFlags};

use crate::error::StoreError;
use crate::migrations::{SchemaPlan, rehearse_and_apply};
use crate::permissions::{enforce_private_file_mode, ensure_private_dir};

/// Configuration for a single WAL-backed `SqliteStore`.
#[derive(Debug, Clone)]
pub struct StoreConfig {
    /// SQLite `PRAGMA cache_size` for the dedicated writer connection (negative = KiB).
    pub writer_cache_size_kib: i32,
    /// SQLite `PRAGMA cache_size` for each `query_only` reader connection (negative = KiB).
    pub reader_cache_size_kib: i32,
    /// Maximum number of concurrent `query_only` reader connections in the pool.
    pub reader_pool_size: usize,
    /// Busy timeout for lock contention.
    pub busy_timeout: Duration,
    /// Stack size for the dedicated writer thread.
    pub writer_stack_size: usize,
}

impl Default for StoreConfig {
    fn default() -> Self {
        Self {
            writer_cache_size_kib: -2048,
            reader_cache_size_kib: -1024,
            reader_pool_size: 2,
            busy_timeout: Duration::from_secs(5),
            writer_stack_size: 256 * 1024,
        }
    }
}

/// Opens an existing SQLite database in read-write mode and immediately sets `PRAGMA query_only = ON`.
///
/// Per ADR-0068, we MUST NOT use `SQLITE_OPEN_READ_ONLY` on WAL databases whose `-wal`/`-shm`
/// sidecar files may be absent after a clean close, because SQLite requires write permission to
/// recreate the `-shm` index even for read-only queries.
pub fn open_query_only_existing(
    path: &Path,
    cache_size_kib: i32,
    busy_timeout: Duration,
) -> Result<Connection, StoreError> {
    let conn = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )?;
    conn.busy_timeout(busy_timeout)?;
    conn.execute_batch(&format!(
        "PRAGMA cache_size = {cache_size_kib}; PRAGMA query_only = ON;"
    ))?;
    Ok(conn)
}

/// Validates an existing SQLite WAL database without mutating it (ADR-0068).
///
/// Works even on a closed WAL database that has no `-wal`/`-shm` sidecar files.
pub fn verify_existing_wal_database(path: &Path) -> Result<(), StoreError> {
    let conn = open_query_only_existing(path, -1024, Duration::from_secs(5)).map_err(|err| {
        if err.is_corrupt() {
            StoreError::Corrupt {
                path: path.to_path_buf(),
                detail: err.to_string(),
            }
        } else {
            err
        }
    })?;
    let status: String = conn
        .query_row("PRAGMA quick_check(1)", [], |row| row.get(0))
        .map_err(|err| StoreError::Corrupt {
            path: path.to_path_buf(),
            detail: err.to_string(),
        })?;
    if status != "ok" {
        return Err(StoreError::Corrupt {
            path: path.to_path_buf(),
            detail: format!("quick_check returned: {status}"),
        });
    }
    Ok(())
}

type WriterTask = Box<dyn FnOnce(&mut Connection) + Send + 'static>;

enum WriterCommand {
    Run(WriterTask),
    Shutdown,
}

struct ReaderPoolState {
    idle: Vec<Connection>,
    checked_out: usize,
}

struct ReaderPool {
    path: PathBuf,
    max_size: usize,
    cache_size_kib: i32,
    busy_timeout: Duration,
    state: Mutex<ReaderPoolState>,
    available: Condvar,
}

impl ReaderPool {
    fn new(path: PathBuf, max_size: usize, cache_size_kib: i32, busy_timeout: Duration) -> Self {
        Self {
            path,
            max_size: max_size.max(1),
            cache_size_kib,
            busy_timeout,
            state: Mutex::new(ReaderPoolState {
                idle: Vec::new(),
                checked_out: 0,
            }),
            available: Condvar::new(),
        }
    }

    fn checkout(&self) -> Result<Connection, StoreError> {
        let mut guard = self.state.lock().expect("reader pool lock poisoned");
        loop {
            if let Some(conn) = guard.idle.pop() {
                guard.checked_out += 1;
                return Ok(conn);
            }
            if guard.checked_out < self.max_size {
                guard.checked_out += 1;
                drop(guard);
                match open_query_only_existing(&self.path, self.cache_size_kib, self.busy_timeout) {
                    Ok(conn) => return Ok(conn),
                    Err(err) => {
                        let mut guard = self.state.lock().expect("reader pool lock poisoned");
                        guard.checked_out = guard.checked_out.saturating_sub(1);
                        self.available.notify_one();
                        return Err(err);
                    }
                }
            }
            guard = self
                .available
                .wait(guard)
                .expect("reader pool condvar poisoned");
        }
    }

    fn checkin(&self, conn: Connection) {
        let mut guard = self.state.lock().expect("reader pool lock poisoned");
        guard.checked_out = guard.checked_out.saturating_sub(1);
        if guard.idle.len() < self.max_size {
            guard.idle.push(conn);
        }
        self.available.notify_one();
    }
}

struct ReaderGuard<'a> {
    pool: &'a ReaderPool,
    conn: Option<Connection>,
}

impl<'a> ReaderGuard<'a> {
    fn conn(&self) -> &Connection {
        self.conn.as_ref().expect("reader guard connection present")
    }
}

impl Drop for ReaderGuard<'_> {
    fn drop(&mut self) {
        if let Some(conn) = self.conn.take() {
            self.pool.checkin(conn);
        }
    }
}

struct StoreInner {
    path: PathBuf,
    writer_tx: Mutex<Option<mpsc::Sender<WriterCommand>>>,
    writer_handle: Mutex<Option<JoinHandle<()>>>,
    readers: ReaderPool,
}

impl Drop for StoreInner {
    fn drop(&mut self) {
        if let Some(tx) = self.writer_tx.lock().expect("writer tx lock").take() {
            let _ = tx.send(WriterCommand::Shutdown);
        }
        if let Some(handle) = self
            .writer_handle
            .lock()
            .expect("writer handle lock")
            .take()
        {
            let _ = handle.join();
        }
    }
}

/// Reusable SQLite WAL store with 1 dedicated writer thread and a bounded `query_only` reader pool.
#[derive(Clone)]
pub struct SqliteStore {
    inner: Arc<StoreInner>,
}

impl SqliteStore {
    /// Opens (or creates) a WAL database, verifies integrity, rehearses and applies any pending
    /// migrations on a copy, and spawns the dedicated writer thread.
    pub fn open(
        path: impl AsRef<Path>,
        plan: Option<&SchemaPlan>,
        config: StoreConfig,
    ) -> Result<Self, StoreError> {
        let path = path.as_ref().to_path_buf();
        if let Some(parent) = path.parent()
            && !parent.as_os_str().is_empty()
        {
            ensure_private_dir(parent)?;
        }

        let mut writer = Connection::open_with_flags(
            &path,
            OpenFlags::SQLITE_OPEN_READ_WRITE
                | OpenFlags::SQLITE_OPEN_CREATE
                | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;
        enforce_private_file_mode(&path)?;
        writer.busy_timeout(config.busy_timeout)?;
        writer.execute_batch(&format!(
            "PRAGMA journal_mode = WAL;
             PRAGMA synchronous = NORMAL;
             PRAGMA foreign_keys = ON;
             PRAGMA cache_size = {};",
            config.writer_cache_size_kib
        ))?;

        let check: String = writer
            .query_row("PRAGMA quick_check(1)", [], |row| row.get(0))
            .map_err(|err| StoreError::Corrupt {
                path: path.clone(),
                detail: err.to_string(),
            })?;
        if check != "ok" {
            return Err(StoreError::Corrupt {
                path,
                detail: format!("quick_check returned: {check}"),
            });
        }

        if let Some(schema_plan) = plan {
            rehearse_and_apply(&path, &mut writer, schema_plan)?;
        }

        let (tx, rx) = mpsc::channel::<WriterCommand>();
        let thread_name = path
            .file_stem()
            .and_then(|s| s.to_str())
            .map(|s| format!("sigo-sql-{s}"))
            .unwrap_or_else(|| "sigo-sql-writer".to_owned());

        let handle = thread::Builder::new()
            .name(thread_name)
            .stack_size(config.writer_stack_size)
            .spawn(move || {
                let mut conn = writer;
                while let Ok(cmd) = rx.recv() {
                    match cmd {
                        WriterCommand::Run(task) => task(&mut conn),
                        WriterCommand::Shutdown => break,
                    }
                }
                drop(conn);
            })?;

        let readers = ReaderPool::new(
            path.clone(),
            config.reader_pool_size,
            config.reader_cache_size_kib,
            config.busy_timeout,
        );

        Ok(Self {
            inner: Arc::new(StoreInner {
                path,
                writer_tx: Mutex::new(Some(tx)),
                writer_handle: Mutex::new(Some(handle)),
                readers,
            }),
        })
    }

    pub fn path(&self) -> &Path {
        &self.inner.path
    }

    fn run_writer_erased(
        &self,
        f: Box<dyn FnOnce(&mut Connection) + Send + 'static>,
    ) -> Result<(), StoreError> {
        let (done_tx, done_rx) = mpsc::sync_channel::<()>(1);
        let task: WriterTask = Box::new(move |conn| {
            f(conn);
            let _ = done_tx.send(());
        });
        {
            let guard = self.inner.writer_tx.lock().expect("writer tx lock");
            let Some(tx) = guard.as_ref() else {
                return Err(StoreError::WriterClosed);
            };
            tx.send(WriterCommand::Run(task))
                .map_err(|_| StoreError::WriterClosed)?;
        }
        done_rx.recv().map_err(|_| StoreError::WriterClosed)
    }

    /// Executes a write closure sequentially on the dedicated writer thread.
    pub fn write<R, F>(&self, f: F) -> Result<R, StoreError>
    where
        R: Send + 'static,
        F: FnOnce(&mut Connection) -> Result<R, StoreError> + Send + 'static,
    {
        let slot: Arc<Mutex<Option<Result<R, StoreError>>>> = Arc::new(Mutex::new(None));
        let slot_writer = Arc::clone(&slot);
        self.run_writer_erased(Box::new(move |conn| {
            let result = f(conn);
            *slot_writer.lock().expect("writer result lock") = Some(result);
        }))?;
        slot.lock()
            .expect("writer result lock")
            .take()
            .unwrap_or(Err(StoreError::WriterClosed))
    }

    /// Executes a read-only closure on a pooled `PRAGMA query_only = ON` connection.
    pub fn read<R, F>(&self, f: F) -> Result<R, StoreError>
    where
        F: FnOnce(&Connection) -> Result<R, StoreError>,
    {
        let guard = ReaderGuard {
            pool: &self.inner.readers,
            conn: Some(self.inner.readers.checkout()?),
        };
        f(guard.conn())
    }

    /// Shuts down the dedicated writer thread cleanly.
    pub fn close(&self) {
        if let Some(tx) = self.inner.writer_tx.lock().expect("writer tx lock").take() {
            let _ = tx.send(WriterCommand::Shutdown);
        }
        if let Some(handle) = self
            .inner
            .writer_handle
            .lock()
            .expect("writer handle lock")
            .take()
        {
            let _ = handle.join();
        }
    }
}
