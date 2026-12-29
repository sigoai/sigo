use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex, PoisonError, mpsc};
use std::thread::{self, JoinHandle};
use std::time::Duration;

use rusqlite::{Connection, OpenFlags};
use sigo_types::BoxFuture;
use sigo_types::sync::MutexExt;
use tokio::sync::{Semaphore, mpsc as async_mpsc, oneshot};

use crate::error::StoreError;
use crate::migrations::{SchemaPlan, rehearse_and_apply};
use crate::permissions::{enforce_private_file_mode, ensure_private_dir};

/// Configuration for a single WAL-backed `SqliteStore`.
#[derive(Debug, Clone, Copy)]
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

/// Dispatches a self-contained SQLite operation for an owner with its own
/// connection policy (for example, an offline snapshot or migration check).
/// The operation must own the full open/query/close sequence. Use the resident
/// store's read and write queues for pooled connections.
pub async fn run_sqlite_async<T: Send + 'static>(
    operation: impl FnOnce() -> T + Send + 'static,
) -> Result<T, StoreError> {
    tokio::task::spawn_blocking(operation)
        .await
        .map_err(|_| StoreError::ReaderClosed)
}

/// Runs a one-off read of an existing database without opening a writer or creating a file.
/// Used for databases owned by another process where this process only inspects a snapshot.
pub async fn read_existing_async<R, E>(
    path: PathBuf,
    busy_timeout: Duration,
    read: impl FnOnce(&Connection) -> Result<R, E> + Send + 'static,
) -> Result<Option<R>, E>
where
    R: Send + 'static,
    E: From<StoreError> + Send + 'static,
{
    run_sqlite_async(move || {
        if !path.exists() {
            return Ok(None);
        }
        let conn = open_query_only_existing(&path, -1024, busy_timeout)?;
        read(&conn).map(Some)
    })
    .await?
}

/// A short-lived writer for a database with no resident pool. The owner supplies
/// its schema and transaction. Opening, migration, commit and close stay together,
/// including when the caller stops waiting for the result.
pub async fn write_once_async<R, E>(
    path: PathBuf,
    write: impl FnOnce(Connection) -> Result<R, E> + Send + 'static,
) -> Result<R, E>
where
    R: Send + 'static,
    E: From<StoreError> + Send + 'static,
{
    tokio::task::spawn_blocking(move || {
        let conn = Connection::open(path).map_err(StoreError::from)?;
        write(conn)
    })
    .await
    .map_err(|_| StoreError::WriterClosed)?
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

const MAX_ASYNC_WRITES: usize = 64;
type WriterTask = Box<dyn FnOnce(&mut Connection) + Send + 'static>;

fn join_worker(handle: JoinHandle<()>) {
    // A cancelled request can leave the last store clone in its closure. That worker
    // cannot join itself, but its closed channel will end the loop on return.
    if handle.thread().id() != thread::current().id() {
        let _ = handle.join();
    }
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

    /// Takes an idle connection or opens a new one, blocking while every slot is in use.
    fn checkout(&self) -> Result<(ReaderSlot<'_>, Connection), StoreError> {
        let mut guard = self.state.lock_unpoisoned();
        loop {
            if let Some(conn) = guard.idle.pop() {
                guard.checked_out += 1;
                return Ok((ReaderSlot { pool: self }, conn));
            }
            if guard.checked_out < self.max_size {
                guard.checked_out += 1;
                drop(guard);
                let slot = ReaderSlot { pool: self };
                let conn =
                    open_query_only_existing(&self.path, self.cache_size_kib, self.busy_timeout)?;
                return Ok((slot, conn));
            }
            guard = self
                .available
                .wait(guard)
                .unwrap_or_else(PoisonError::into_inner);
        }
    }

    fn checkin(&self, slot: ReaderSlot<'_>, conn: Connection) {
        {
            let mut guard = self.state.lock_unpoisoned();
            if guard.idle.len() < self.max_size {
                guard.idle.push(conn);
            }
        }
        drop(slot);
    }

    fn read<R>(
        &self,
        f: impl FnOnce(&Connection) -> Result<R, StoreError>,
    ) -> Result<R, StoreError> {
        let (slot, conn) = self.checkout()?;
        let result = f(&conn);
        self.checkin(slot, conn);
        result
    }
}

/// One of the pool's `max_size` places. Dropping it, even on an error or unwind, frees the place.
struct ReaderSlot<'a> {
    pool: &'a ReaderPool,
}

impl Drop for ReaderSlot<'_> {
    fn drop(&mut self) {
        let mut guard = self.pool.state.lock_unpoisoned();
        guard.checked_out = guard.checked_out.saturating_sub(1);
        self.pool.available.notify_one();
    }
}

const MAX_PENDING_READS: usize = 64;
type ReaderTask = Box<dyn FnOnce(&ReaderPool) + Send + 'static>;

struct ReaderWorkers {
    sender: async_mpsc::Sender<ReaderTask>,
    handles: Vec<JoinHandle<()>>,
}

impl ReaderWorkers {
    fn start(pool: &Arc<ReaderPool>) -> Result<Self, StoreError> {
        let (sender, receiver) = async_mpsc::channel::<ReaderTask>(MAX_PENDING_READS);
        let receiver = Arc::new(Mutex::new(receiver));
        let mut workers = Self {
            sender,
            handles: Vec::new(),
        };
        for _ in 0..pool.max_size {
            let pool = Arc::clone(pool);
            let receiver = Arc::clone(&receiver);
            #[expect(
                clippy::disallowed_methods,
                reason = "SQLite readers block on pool checkout and queries; the store joins them on drop"
            )]
            let handle = thread::Builder::new()
                .name("sigo-sql-reader".to_owned())
                .spawn(move || {
                    loop {
                        // Only one worker waits for the next job. Release the lock before SQLite I/O.
                        let task = receiver.lock_unpoisoned().blocking_recv();
                        let Some(task) = task else { break };
                        task(&pool);
                    }
                });
            let handle = match handle {
                Ok(handle) => handle,
                Err(err) => {
                    workers.shutdown();
                    return Err(err.into());
                }
            };
            workers.handles.push(handle);
        }
        Ok(workers)
    }

    fn shutdown(self) {
        drop(self.sender);
        for handle in self.handles {
            join_worker(handle);
        }
    }
}

struct StoreInner {
    path: PathBuf,
    writer_tx: Mutex<Option<mpsc::Sender<WriterTask>>>,
    writer_handle: Mutex<Option<JoinHandle<()>>>,
    write_slots: Arc<Semaphore>,
    readers: Arc<ReaderPool>,
    reader_workers: Mutex<Option<ReaderWorkers>>,
}

impl StoreInner {
    fn close_writer(&self) {
        self.write_slots.close();
        self.writer_tx.lock_unpoisoned().take();
        if let Some(handle) = self.writer_handle.lock_unpoisoned().take() {
            join_worker(handle);
        }
    }
}

impl Drop for StoreInner {
    fn drop(&mut self) {
        self.close_writer();
        if let Some(workers) = self.reader_workers.lock_unpoisoned().take() {
            workers.shutdown();
        }
    }
}

/// Reusable SQLite WAL store with 1 dedicated writer thread and a bounded `query_only` reader pool.
#[derive(Clone)]
pub struct SqliteStore {
    inner: Arc<StoreInner>,
}

/// The one writer of a database, on the thread of the caller. Only an updater, which has no
/// runtime, needs it; everybody else opens a [`SqliteStore`].
pub fn open_writer(path: &Path, config: &StoreConfig) -> Result<Connection, StoreError> {
    if let Some(parent) = path.parent()
        && !parent.as_os_str().is_empty()
    {
        ensure_private_dir(parent)?;
    }

    let writer = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_WRITE
            | OpenFlags::SQLITE_OPEN_CREATE
            | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )?;
    enforce_private_file_mode(path)?;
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
            path: path.to_owned(),
            detail: err.to_string(),
        })?;
    if check != "ok" {
        return Err(StoreError::Corrupt {
            path: path.to_owned(),
            detail: format!("quick_check returned: {check}"),
        });
    }

    Ok(writer)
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
        let mut writer = open_writer(&path, &config)?;
        if let Some(schema_plan) = plan {
            rehearse_and_apply(&path, &mut writer, schema_plan)?;
        }

        // Unbounded: sync callers submit one write per blocked thread, async callers hold a permit through completion.
        let (tx, rx) = mpsc::channel::<WriterTask>();
        let thread_name = path
            .file_stem()
            .and_then(|s| s.to_str())
            .map_or_else(|| "sigo-sql-writer".to_owned(), |s| format!("sigo-sql-{s}"));

        #[expect(
            clippy::disallowed_methods,
            reason = "dedicated SQLite writer thread; the store joins it on drop"
        )]
        let handle = thread::Builder::new()
            .name(thread_name)
            .stack_size(config.writer_stack_size)
            .spawn(move || {
                let mut conn = writer;
                while let Ok(task) = rx.recv() {
                    task(&mut conn);
                }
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
                write_slots: Arc::new(Semaphore::new(MAX_ASYNC_WRITES)),
                readers: Arc::new(readers),
                reader_workers: Mutex::new(None),
            }),
        })
    }

    /// Opening includes integrity checks, migration rehearsal and writer startup.
    pub async fn open_async(
        path: PathBuf,
        plan: Option<&'static SchemaPlan>,
        config: StoreConfig,
    ) -> Result<Self, StoreError> {
        tokio::task::spawn_blocking(move || Self::open(path, plan, config))
            .await
            .map_err(|_| StoreError::WriterClosed)?
    }

    /// Drain and join the writer off the executor before releasing the store.
    pub async fn close_async(self) {
        let _ = tokio::task::spawn_blocking(move || self.close()).await;
    }

    pub fn path(&self) -> &Path {
        &self.inner.path
    }

    fn submit_write(&self, task: WriterTask) -> Result<(), StoreError> {
        let tx = self
            .inner
            .writer_tx
            .lock_unpoisoned()
            .clone()
            .ok_or(StoreError::WriterClosed)?;
        tx.send(task).map_err(|_| StoreError::WriterClosed)
    }

    /// Blocks until the dedicated writer finishes. Reserved for zero-Tokio CLI paths
    /// and migration rehearsal. Async callers should use [`Self::write_async`].
    pub fn write<R, F>(&self, f: F) -> Result<R, StoreError>
    where
        R: Send + 'static,
        F: FnOnce(&mut Connection) -> Result<R, StoreError> + Send + 'static,
    {
        let (reply, result) = mpsc::sync_channel(1);
        self.submit_write(Box::new(move |conn| {
            let _ = reply.send(f(conn));
        }))?;
        result.recv().map_err(|_| StoreError::WriterClosed)?
    }

    /// Runs on the same FIFO writer as [`Self::write`]. When all async slots are
    /// busy, the caller awaits capacity. Dropping the future before submission
    /// cancels the request. Once submitted, the write runs even if its reply is dropped.
    pub async fn write_async<R, F>(&self, f: F) -> Result<R, StoreError>
    where
        R: Send + 'static,
        F: FnOnce(&mut Connection) -> Result<R, StoreError> + Send + 'static,
    {
        let (reply, result) = oneshot::channel();
        self.queue_write(Box::new(move |conn| {
            let _ = reply.send(f(conn));
        }))
        .await?;
        result.await.map_err(|_| StoreError::WriterClosed)?
    }

    /// The part of [`Self::write_async`] that does not depend on the caller's types, so the
    /// executable holds it once instead of once per query. The future is boxed because every crate
    /// that awaits a plain one compiles its own copy.
    fn queue_write(&self, task: WriterTask) -> BoxFuture<'_, Result<(), StoreError>> {
        Box::pin(async move {
            let slot = Arc::clone(&self.inner.write_slots)
                .acquire_owned()
                .await
                .map_err(|_| StoreError::WriterClosed)?;
            self.submit_write(Box::new(move |conn| {
                task(conn);
                drop(slot);
            }))
        })
    }

    /// Blocks on a pooled `query_only` connection. Reserved for zero-Tokio CLI paths
    /// and migration rehearsal. Async callers should use [`Self::read_async`].
    pub fn read<R, F>(&self, f: F) -> Result<R, StoreError>
    where
        F: FnOnce(&Connection) -> Result<R, StoreError>,
    {
        self.inner.readers.read(f)
    }

    /// Runs a read on a store-owned worker using the same bounded connection pool as
    /// [`Self::read`]. Workers start on first use. A full queue suspends the caller.
    pub async fn read_async<R, F>(&self, f: F) -> Result<R, StoreError>
    where
        R: Send + 'static,
        F: FnOnce(&Connection) -> Result<R, StoreError> + Send + 'static,
    {
        let (reply, result) = oneshot::channel();
        self.queue_read(Box::new(move |pool| {
            if !reply.is_closed() {
                let _ = reply.send(pool.read(f));
            }
        }))
        .await?;
        result.await.map_err(|_| StoreError::ReaderClosed)?
    }

    /// The part of [`Self::read_async`] that does not depend on the caller's types, boxed like
    /// [`Self::queue_write`].
    fn queue_read(&self, task: ReaderTask) -> BoxFuture<'_, Result<(), StoreError>> {
        Box::pin(async move {
            let sender = {
                let mut workers = self.inner.reader_workers.lock_unpoisoned();
                if workers.is_none() {
                    *workers = Some(ReaderWorkers::start(&self.inner.readers)?);
                }
                workers
                    .as_ref()
                    .ok_or(StoreError::ReaderClosed)?
                    .sender
                    .clone()
            };
            sender
                .send(task)
                .await
                .map_err(|_| StoreError::ReaderClosed)
        })
    }

    /// Rejects new writes and waits for the writer to finish every submitted write.
    pub fn close(&self) {
        self.inner.close_writer();
    }
}
