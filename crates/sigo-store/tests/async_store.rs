use std::path::PathBuf;
use std::sync::mpsc;
use std::thread;
use std::time::Duration;

use sigo_store::{SqliteStore, StoreConfig, StoreError};
use tokio::sync::oneshot;
use uuid::Uuid;

const TIMEOUT: Duration = Duration::from_secs(5);

struct Database(PathBuf);

impl Database {
    fn new() -> Self {
        Self(std::env::temp_dir().join(format!("sigo-store-{}", Uuid::new_v4())))
    }

    fn open(&self) -> SqliteStore {
        SqliteStore::open(self.0.join("test.sqlite"), None, StoreConfig::default()).unwrap()
    }
}

impl Drop for Database {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[tokio::test]
async fn write_runs_on_the_existing_writer_and_yields_to_the_caller() {
    let db = Database::new();
    let store = db.open();
    let writer = store.write(|_| Ok(thread::current().id())).unwrap();
    let (started, running) = oneshot::channel();
    let (resume, wait) = mpsc::sync_channel(1);
    let write = store.write_async(move |conn| {
        started.send(thread::current().id()).unwrap();
        wait.recv_timeout(TIMEOUT).unwrap();
        Ok(conn.execute("CREATE TABLE items (id INTEGER PRIMARY KEY)", [])?)
    });
    let caller = async {
        assert_eq!(running.await.unwrap(), writer);
        resume.send(()).unwrap();
    };
    let (result, ()) = tokio::time::timeout(TIMEOUT, async { tokio::join!(write, caller) })
        .await
        .unwrap();
    assert_eq!(result.unwrap(), 0);
}

#[tokio::test]
async fn a_closed_writer_rejects_new_writes() {
    let db = Database::new();
    let store = db.open();
    store.close();
    let result = tokio::time::timeout(TIMEOUT, store.write_async(|_| Ok(())))
        .await
        .unwrap();
    assert!(matches!(result, Err(StoreError::WriterClosed)));
}

#[tokio::test]
async fn concurrent_writes_commit_in_submission_order_across_clones() {
    let db = Database::new();
    let store = db.open();
    let other = store.clone();
    let (resume, wait) = mpsc::sync_channel(1);
    let first = store.write_async(move |conn| {
        let tx = conn.transaction()?;
        wait.recv_timeout(TIMEOUT).unwrap();
        tx.execute_batch("CREATE TABLE items (value TEXT); INSERT INTO items VALUES ('first')")?;
        tx.commit()?;
        Ok(())
    });
    let second = other.write_async(|conn| {
        conn.execute("INSERT INTO items VALUES ('second')", [])?;
        Ok(())
    });
    let third = store.write_async(|conn| {
        conn.execute("INSERT INTO items VALUES ('third')", [])?;
        Ok(())
    });
    // Poll each write once before the first transaction can commit.
    let writes =
        async { tokio::join!(biased; first, second, third, async { resume.send(()).unwrap() }) };
    let (one, two, three, ()) = tokio::time::timeout(TIMEOUT, writes).await.unwrap();
    one.unwrap();
    two.unwrap();
    three.unwrap();
    let order: String = store
        .read(|conn| {
            Ok(conn.query_row(
                "SELECT group_concat(value, ',' ORDER BY rowid) FROM items",
                [],
                |row| row.get(0),
            )?)
        })
        .unwrap();
    assert_eq!(order, "first,second,third");
}

#[tokio::test]
async fn losing_the_writer_before_its_reply_returns_writer_closed() {
    let db = Database::new();
    let store = db.open();
    let write = store.write_async::<(), _>(|_| panic!("simulated writer failure"));
    let result = tokio::time::timeout(TIMEOUT, write).await.unwrap();
    assert!(matches!(result, Err(StoreError::WriterClosed)));
    assert!(matches!(
        store.write_async(|_| Ok(())).await,
        Err(StoreError::WriterClosed)
    ));
}

#[tokio::test]
async fn dropping_a_pending_write_keeps_its_transaction_and_releases_its_result() {
    let db = Database::new();
    let store = db.open();
    let (started, running) = oneshot::channel();
    let (resume, wait) = mpsc::sync_channel(1);
    let (released, dropped) = oneshot::channel::<()>();
    let write = store.write_async(move |conn| {
        let tx = conn.transaction()?;
        tx.execute("CREATE TABLE items (id INTEGER PRIMARY KEY)", [])?;
        started.send(()).unwrap();
        wait.recv_timeout(TIMEOUT).unwrap();
        tx.execute("INSERT INTO items VALUES (1)", [])?;
        tx.commit()?;
        Ok(released)
    });
    tokio::select! {
        result = write => panic!("write finished before cancellation: {result:?}"),
        result = running => result.unwrap(),
    }
    resume.send(()).unwrap();
    let next = store.write_async(|conn| {
        Ok(conn.query_row("SELECT id FROM items", [], |row| row.get::<_, i64>(0))?)
    });
    assert_eq!(
        tokio::time::timeout(TIMEOUT, next).await.unwrap().unwrap(),
        1
    );
    assert!(dropped.await.is_err());
}

#[tokio::test]
async fn reads_can_overlap_on_query_only_connections_away_from_the_caller() {
    let db = Database::new();
    let store = db.open();
    let caller = thread::current().id();
    let (started, running) = oneshot::channel();
    let (resume, wait) = mpsc::sync_channel(1);
    let first = store.read_async(move |conn| {
        started.send(thread::current().id()).unwrap();
        wait.recv_timeout(TIMEOUT).unwrap();
        Ok(conn.query_row("PRAGMA query_only", [], |row| row.get::<_, bool>(0))?)
    });
    let second = async {
        let reader = running.await.unwrap();
        assert_ne!(reader, caller);
        let concurrent = store
            .read_async(|_| Ok(thread::current().id()))
            .await
            .unwrap();
        assert_ne!(concurrent, caller);
        assert_ne!(concurrent, reader);
        resume.send(()).unwrap();
    };
    let (result, ()) = tokio::time::timeout(TIMEOUT, async { tokio::join!(first, second) })
        .await
        .unwrap();
    assert!(result.unwrap());
}

#[tokio::test]
async fn cancelling_a_read_frees_the_only_reader_for_the_next_query() {
    let db = Database::new();
    let config = StoreConfig {
        reader_pool_size: 1,
        ..StoreConfig::default()
    };
    let store = SqliteStore::open(db.0.join("test.sqlite"), None, config).unwrap();
    let (started, running) = oneshot::channel();
    let (resume, wait) = mpsc::sync_channel(1);
    let read = store.read_async(move |_| {
        started.send(()).unwrap();
        wait.recv_timeout(TIMEOUT).unwrap();
        Ok(())
    });
    tokio::select! {
        result = read => panic!("read finished before cancellation: {result:?}"),
        result = running => result.unwrap(),
    }
    resume.send(()).unwrap();
    let next =
        store.read_async(|conn| Ok(conn.query_row("SELECT 42", [], |row| row.get::<_, i64>(0))?));
    assert_eq!(
        tokio::time::timeout(TIMEOUT, next).await.unwrap().unwrap(),
        42
    );
}
