//! Reusable SQLite WAL store foundation and single-instance lock for Sigo (ADR-0068, ADR-0072).

pub mod checkouts;
pub mod envelope;
pub mod error;
pub mod instance_lock;
mod ledger;
pub mod maintenance;
pub mod migrations;
pub mod permissions;
mod registration;
mod row_id;
pub mod store;

pub use error::StoreError;
pub use instance_lock::{
    AcquireOutcome, HolderRecord, INSTANCE_LOCK_FILE, InstanceLock, is_process_alive,
    read_instance_holder, read_instance_holder_async,
};
pub use ledger::{LedgerMismatch, MigrationDrift, verify_migration_ledger};
pub use migrations::{Migration, SchemaPlan, rehearse_and_apply, snapshot_sqlite_database};
pub use permissions::{
    enforce_private_file_mode, ensure_private_dir, ensure_private_dir_async,
    verify_private_dir_meta,
};
pub use registration::acquire_registration_lock;
pub use row_id::{row_id, row_optional_id};
pub use store::{
    SqliteStore, StoreConfig, open_query_only_existing, open_writer, run_sqlite_async,
    verify_existing_wal_database,
};

#[cfg(test)]
mod tests {
    use std::fs;
    use std::path::PathBuf;
    use std::time::{SystemTime, UNIX_EPOCH};

    use rusqlite::Connection;

    use super::*;

    fn temp_dir(prefix: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("{prefix}-{}-{nanos}", std::process::id()));
        ensure_private_dir(&dir).unwrap();
        dir
    }

    #[test]
    fn wal_store_sets_cache_size_uses_query_only_readers_and_survives_closed_wal_without_sidecars()
    {
        let dir = temp_dir("sigo-store-wal");
        let db_path = dir.join("test.sqlite");

        // Create a WAL database, write a row, and close it cleanly so -wal/-shm sidecars disappear.
        {
            let conn = Connection::open(&db_path).unwrap();
            let mode: String = conn
                .query_row("PRAGMA journal_mode = WAL", [], |r| r.get(0))
                .unwrap();
            assert_eq!(mode.to_ascii_lowercase(), "wal");
            conn.execute("CREATE TABLE items (id INTEGER PRIMARY KEY, val TEXT)", [])
                .unwrap();
            conn.execute("INSERT INTO items VALUES (1, 'hello')", [])
                .unwrap();
        }
        assert!(!dir.join("test.sqlite-wal").exists());
        assert!(!dir.join("test.sqlite-shm").exists());

        // ADR-0068: verifying a closed WAL database without sidecar files must succeed.
        verify_existing_wal_database(&db_path).unwrap();

        let store = SqliteStore::open(&db_path, None, StoreConfig::default()).unwrap();

        // Writer thread has explicit cache_size = -2048 and can write.
        let writer_cache: i32 = store
            .write(|conn| {
                conn.execute("INSERT INTO items VALUES (2, 'world')", [])?;
                let cache: i32 = conn.query_row("PRAGMA cache_size", [], |r| r.get(0))?;
                Ok(cache)
            })
            .unwrap();
        assert_eq!(writer_cache, -2048);

        // Reader pool enforces query_only = ON and explicit cache_size = -1024.
        let (count, reader_cache, query_only): (i64, i32, i32) = store
            .read(|conn| {
                let count: i64 = conn.query_row("SELECT COUNT(*) FROM items", [], |r| r.get(0))?;
                let cache: i32 = conn.query_row("PRAGMA cache_size", [], |r| r.get(0))?;
                let qo: i32 = conn.query_row("PRAGMA query_only", [], |r| r.get(0))?;
                Ok((count, cache, qo))
            })
            .unwrap();
        assert_eq!(count, 2);
        assert_eq!(reader_cache, -1024);
        assert_eq!(query_only, 1);

        // Attempting to write on a pooled reader must fail because PRAGMA query_only = ON.
        let write_on_reader = store.read(|conn| {
            conn.execute("INSERT INTO items VALUES (3, 'forbidden')", [])?;
            Ok(())
        });
        assert!(write_on_reader.is_err());

        store.close();
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn migration_rehearsal_protects_live_db_when_migration_fails() {
        const MIG_V1: Migration = Migration {
            version: 1,
            name: "create_kv",
            sql: "CREATE TABLE kv (k TEXT PRIMARY KEY, v TEXT NOT NULL);
                  INSERT INTO kv VALUES ('seed', 'ok');",
        };
        const V1_PLAN: SchemaPlan = SchemaPlan {
            namespace: "core",
            migrations: &[MIG_V1],
        };

        const BROKEN_V2_PLAN: SchemaPlan = SchemaPlan {
            namespace: "core",
            migrations: &[
                MIG_V1,
                Migration {
                    version: 2,
                    name: "broken_sql",
                    sql: "INSERT INTO kv VALUES ('partial', 'should_not_persist');
                          THIS IS INVALID SQL;",
                },
            ],
        };

        let dir = temp_dir("sigo-store-mig");
        let db_path = dir.join("state.sqlite");

        {
            let store =
                SqliteStore::open(&db_path, Some(&V1_PLAN), StoreConfig::default()).unwrap();
            let val: String = store
                .read(|c| Ok(c.query_row("SELECT v FROM kv WHERE k = 'seed'", [], |r| r.get(0))?))
                .unwrap();
            assert_eq!(val, "ok");
            store.close();
        }

        // Now attempt a broken v2 migration: rehearsal on a copy must fail and leave v1 intact!
        let err = SqliteStore::open(&db_path, Some(&BROKEN_V2_PLAN), StoreConfig::default())
            .err()
            .expect("broken migration must fail");
        assert!(matches!(err, StoreError::MigrationRehearsalFailed { .. }));

        // Verify original DB was untouched and has no leftover rehearsal files.
        let store = SqliteStore::open(&db_path, Some(&V1_PLAN), StoreConfig::default()).unwrap();
        let count: i64 = store
            .read(|c| Ok(c.query_row("SELECT COUNT(*) FROM kv", [], |r| r.get(0))?))
            .unwrap();
        assert_eq!(count, 1);
        store.close();

        let leftover: Vec<_> = fs::read_dir(&dir)
            .unwrap()
            .filter_map(Result::ok)
            .filter(|e| e.file_name().to_string_lossy().contains("rehearsal"))
            .collect();
        assert!(
            leftover.is_empty(),
            "leftover rehearsal files: {leftover:?}"
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn corrupt_sqlite_file_returns_corrupt_error() {
        let dir = temp_dir("sigo-store-corrupt");
        let db_path = dir.join("corrupt.sqlite");
        fs::write(&db_path, b"not a valid sqlite database file at all").unwrap();

        let err = verify_existing_wal_database(&db_path).unwrap_err();
        assert!(err.is_corrupt(), "expected corrupt error, got: {err:?}");

        let open_err = SqliteStore::open(&db_path, None, StoreConfig::default())
            .err()
            .expect("corrupt store must fail");
        assert!(
            open_err.is_corrupt(),
            "expected corrupt error, got: {open_err:?}"
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn instance_lock_prevents_second_holder_and_releases_cleanly() {
        let dir = temp_dir("sigo-store-lock");

        // Fresh directory: read_instance_holder returns None without creating instance.lock.
        assert_eq!(read_instance_holder(&dir, false).unwrap(), None);
        assert!(!dir.join(INSTANCE_LOCK_FILE).exists());

        let mut lock = match InstanceLock::acquire(&dir, "cli").unwrap() {
            AcquireOutcome::Acquired(lock) => lock,
            AcquireOutcome::Held(other) => panic!("unexpected holder: {other:?}"),
        };
        assert_eq!(lock.holder().host, "cli");
        assert_eq!(lock.holder().pid, std::process::id());

        // Second acquire sees the live holder immediately.
        match InstanceLock::acquire(&dir, "cli").unwrap() {
            AcquireOutcome::Held(holder) => {
                assert_eq!(holder.pid, std::process::id());
                assert_eq!(holder.host, "cli");
            }
            AcquireOutcome::Acquired(_) => panic!("second lock acquisition should be rejected"),
        }

        // read_instance_holder also reports the live holder.
        let read_back = read_instance_holder(&dir, false).unwrap().unwrap();
        assert_eq!(read_back.pid, std::process::id());

        lock.release();
        assert_eq!(read_instance_holder(&dir, false).unwrap(), None);

        // After release, another instance can acquire the lock.
        let mut lock2 = match InstanceLock::acquire(&dir, "cli").unwrap() {
            AcquireOutcome::Acquired(lock) => lock,
            AcquireOutcome::Held(other) => panic!("unexpected holder after release: {other:?}"),
        };
        lock2.release();

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn online_backup_snapshot_captures_uncheckpointed_wal_without_mutating_live_db() {
        let dir = temp_dir("sigo-store-snapshot-wal");
        let db_path = dir.join("live.sqlite");
        let snapshot_path = dir.join("snapshot.sqlite");

        // Keep an active writer connection with WAL autocheckpoint disabled so committed rows live
        // only in the `-wal` file and not in the main `.sqlite` file.
        let writer = Connection::open(&db_path).unwrap();
        writer
            .execute_batch(
                "PRAGMA journal_mode = WAL;
                 PRAGMA wal_autocheckpoint = 0;
                 CREATE TABLE events (id INTEGER PRIMARY KEY, body TEXT NOT NULL);
                 INSERT INTO events VALUES (1, 'checkpointed-or-wal');
                 INSERT INTO events VALUES (2, 'wal-only-row');",
            )
            .unwrap();
        assert!(
            dir.join("live.sqlite-wal").exists(),
            "expected active -wal file before snapshot"
        );

        snapshot_sqlite_database(&db_path, &snapshot_path).unwrap();
        assert!(snapshot_path.exists());

        // Snapshot must be a standalone consistent database containing both rows even without -wal.
        assert!(!dir.join("snapshot.sqlite-wal").exists());
        let snap_conn =
            open_query_only_existing(&snapshot_path, -1024, std::time::Duration::from_secs(5))
                .unwrap();
        let rows: Vec<(i64, String)> = snap_conn
            .prepare("SELECT id, body FROM events ORDER BY id")
            .unwrap()
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap()
            .map(Result::unwrap)
            .collect();
        assert_eq!(
            rows,
            vec![
                (1, "checkpointed-or-wal".to_owned()),
                (2, "wal-only-row".to_owned()),
            ]
        );
        drop(snap_conn);

        // Mutating the snapshot must never affect the live database.
        let snap_rw = Connection::open(&snapshot_path).unwrap();
        snap_rw
            .execute("INSERT INTO events VALUES (3, 'mutated-in-copy')", [])
            .unwrap();
        drop(snap_rw);

        let live_count: i64 = writer
            .query_row("SELECT COUNT(*) FROM events", [], |r| r.get(0))
            .unwrap();
        assert_eq!(live_count, 2);

        drop(writer);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn failed_or_panicking_reads_free_their_reader_slot() {
        let dir = temp_dir("sigo-store-slot");
        let db_path = dir.join("test.sqlite");
        let config = StoreConfig {
            reader_pool_size: 1,
            ..StoreConfig::default()
        };
        let store = SqliteStore::open(&db_path, None, config).unwrap();
        let read_one =
            || store.read(|conn| Ok(conn.query_row("SELECT 1", [], |r| r.get::<_, i64>(0))?));

        let panicked = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            store.read::<(), _>(|_| panic!("reader closure failed"))
        }));
        assert!(panicked.is_err());

        // The pool has no idle connection now, so each read has to open one and fails.
        let moved = dir.join("moved.sqlite");
        fs::rename(&db_path, &moved).unwrap();
        for _ in 0..2 {
            assert!(read_one().is_err());
        }
        fs::rename(&moved, &db_path).unwrap();

        // A leaked slot would block this single-connection pool forever.
        assert_eq!(read_one().unwrap(), 1);
        store.close();
        let _ = fs::remove_dir_all(dir);
    }
}
