//! Migration ledger contract: drift detection, in-place upgrade of an installed ledger, crash
//! recovery, and what a build without checksums does with an upgraded database.

use std::fs;
use std::path::{Path, PathBuf};

use rusqlite::{Connection, params};
use sigo_store::{Migration, SchemaPlan, SqliteStore, StoreConfig, StoreError, ensure_private_dir};
use sigo_types::error::{DomainError, ErrorKind};
use uuid::Uuid;

const CREATE_NOTES: Migration = Migration {
    version: 1,
    name: "create_notes",
    sql: "CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT NOT NULL);",
};
const ADD_PINNED: Migration = Migration {
    version: 2,
    name: "add_pinned",
    sql: "ALTER TABLE notes ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;",
};
const ADD_COLOR: Migration = Migration {
    version: 3,
    name: "add_color",
    sql: "ALTER TABLE notes ADD COLUMN color TEXT;",
};
const NOTES_V2: SchemaPlan = SchemaPlan {
    namespace: "notes",
    migrations: &[CREATE_NOTES, ADD_PINNED],
};
const NOTES_V3: SchemaPlan = SchemaPlan {
    namespace: "notes",
    migrations: &[CREATE_NOTES, ADD_PINNED, ADD_COLOR],
};
const TAGS: SchemaPlan = SchemaPlan {
    namespace: "tags",
    migrations: &[Migration {
        version: 1,
        name: "create_tags",
        sql: "CREATE TABLE tags (id INTEGER PRIMARY KEY);",
    }],
};

/// sha256 of each `sql` above, computed with `shasum -a 256` so the stored format is pinned.
const CHECKSUMS: [&str; 3] = [
    "c1571ead9a90db4672d5abb72889b5f363acfef23c868fd4c84cc479f89fc1f5",
    "819b379f8c92ab251d27e32d09baf1f3f1873e5dbe40a2354409d7ee4aea3570",
    "fa0f4a210a03673767d0ac81245f5fb1ffaff3a0c3bb6e23469dc053bb3a7109",
];

/// The migration runner of `desktop-v0.1.18` through `desktop-v0.1.29`, statement for statement
/// (`crates/sigo-store/src/migrations.rs` at those tags, without the rehearsal copy).
fn released_runner(conn: &mut Connection, plan: &SchemaPlan) -> usize {
    let has_table = conn
        .query_row(
            "SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'schema_migrations'",
            [],
            |_| Ok(true),
        )
        .unwrap_or(false);
    let current: u32 = if has_table {
        conn.query_row(
            "SELECT MAX(version) FROM schema_migrations WHERE namespace = ?1",
            params![plan.namespace],
            |row| row.get::<_, Option<u32>>(0),
        )
        .unwrap()
        .unwrap_or(0)
    } else {
        0
    };
    let pending: Vec<Migration> = plan
        .migrations
        .iter()
        .copied()
        .filter(|m| m.version > current)
        .collect();
    if pending.is_empty() {
        return 0;
    }
    let tx = conn
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .unwrap();
    tx.execute_batch(
        "
CREATE TABLE IF NOT EXISTS schema_migrations (
    namespace TEXT NOT NULL,
    version INTEGER NOT NULL,
    name TEXT NOT NULL,
    applied_at INTEGER NOT NULL,
    PRIMARY KEY (namespace, version)
);
",
    )
    .unwrap();
    for m in &pending {
        tx.execute_batch(m.sql).unwrap();
        tx.execute(
            "INSERT INTO schema_migrations (namespace, version, name, applied_at) VALUES (?1, ?2, ?3, ?4)",
            params![plan.namespace, m.version, m.name, 1_000],
        )
        .unwrap();
    }
    tx.commit().unwrap();
    pending.len()
}

struct TestDb {
    dir: PathBuf,
    path: PathBuf,
}

impl TestDb {
    fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("sigo-ledger-{}", Uuid::new_v4()));
        ensure_private_dir(&dir).unwrap();
        let path = dir.join("store.sqlite");
        Self { dir, path }
    }

    /// A database as a released build leaves it, with one row of user data.
    fn installed(plan: &SchemaPlan) -> Self {
        let db = Self::new();
        let mut conn = Connection::open(&db.path).unwrap();
        conn.execute_batch("PRAGMA journal_mode = WAL;").unwrap();
        released_runner(&mut conn, plan);
        conn.execute("INSERT INTO notes (id, body) VALUES (1, 'kept')", [])
            .unwrap();
        db
    }

    fn conn(&self) -> Connection {
        Connection::open(&self.path).unwrap()
    }

    fn edit(&self, sql: &str) {
        self.conn().execute_batch(sql).unwrap();
    }

    fn open(&self, plan: &SchemaPlan) -> Result<(), StoreError> {
        open_at(&self.path, plan)
    }

    fn drift(&self, plan: &SchemaPlan) -> DomainError {
        let err = self.open(plan).expect_err("drift must be reported");
        let domain = DomainError::from(err);
        assert_eq!(
            (domain.kind, domain.code.as_ref()),
            (ErrorKind::FailedPrecondition, "store_migration_drift"),
            "{domain:?}"
        );
        domain
    }

    fn ledger(&self) -> Vec<(u32, String, i64, Option<String>)> {
        ledger_at(&self.path)
    }

    fn checksums(&self) -> Vec<Option<String>> {
        self.ledger().into_iter().map(|row| row.3).collect()
    }

    fn body(&self) -> String {
        self.conn()
            .query_row("SELECT body FROM notes WHERE id = 1", [], |r| r.get(0))
            .unwrap()
    }

    fn columns(&self, table: &str) -> Vec<String> {
        self.conn()
            .prepare("SELECT name FROM pragma_table_info(?1)")
            .unwrap()
            .query_map([table], |r| r.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap()
    }
}

impl Drop for TestDb {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.dir);
    }
}

fn open_at(path: &Path, plan: &SchemaPlan) -> Result<(), StoreError> {
    let store = SqliteStore::open(path, Some(plan), StoreConfig::default())?;
    store.close();
    Ok(())
}

fn ledger_at(path: &Path) -> Vec<(u32, String, i64, Option<String>)> {
    Connection::open(path)
        .unwrap()
        .prepare(
            "SELECT version, name, applied_at, checksum FROM schema_migrations
             WHERE namespace = 'notes' ORDER BY version",
        )
        .unwrap()
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap()
}

fn expected(count: usize) -> Vec<Option<String>> {
    CHECKSUMS[..count]
        .iter()
        .map(|sum| Some((*sum).to_owned()))
        .collect()
}

#[test]
fn a_fresh_database_records_the_sha256_of_each_migration() {
    let db = TestDb::new();
    db.open(&NOTES_V2).unwrap();
    assert_eq!(db.checksums(), expected(2));
}

#[test]
fn an_installed_ledger_gets_its_checksums_in_place_and_keeps_its_data() {
    let db = TestDb::installed(&NOTES_V2);
    db.open(&NOTES_V2).unwrap();
    assert_eq!(
        db.ledger(),
        [
            (1, "create_notes".to_owned(), 1_000, expected(1)[0].clone()),
            (2, "add_pinned".to_owned(), 1_000, expected(2)[1].clone()),
        ]
    );
    assert_eq!(db.body(), "kept");
}

#[test]
fn the_ledger_upgrade_is_idempotent_and_then_writes_nothing() {
    let db = TestDb::installed(&NOTES_V2);
    db.open(&NOTES_V2).unwrap();
    let ledger = db.ledger();
    let bytes = fs::read(&db.path).unwrap();

    // `data_version` changes when another connection commits anything.
    let watcher = db.conn();
    let version = || -> i64 {
        watcher
            .query_row("PRAGMA data_version", [], |r| r.get(0))
            .unwrap()
    };
    let before = version();
    db.open(&NOTES_V2).unwrap();
    db.open(&NOTES_V2).unwrap();
    assert_eq!(version(), before, "a current ledger must not be written");
    drop(watcher);
    assert_eq!(db.ledger(), ledger);
    assert_eq!(fs::read(&db.path).unwrap(), bytes);
}

#[test]
fn an_installed_ledger_is_upgraded_together_with_a_new_migration() {
    let db = TestDb::installed(&NOTES_V2);
    db.open(&NOTES_V3).unwrap();
    assert_eq!(db.checksums(), expected(3));
    assert_eq!(db.body(), "kept");
    assert_eq!(db.columns("notes"), ["id", "body", "pinned", "color"]);
}

#[test]
fn a_failed_migration_leaves_the_installed_ledger_untouched() {
    const BROKEN: SchemaPlan = SchemaPlan {
        namespace: "notes",
        migrations: &[
            CREATE_NOTES,
            ADD_PINNED,
            Migration {
                version: 3,
                name: "broken",
                sql: "ALTER TABLE missing ADD COLUMN x TEXT;",
            },
        ],
    };
    let db = TestDb::installed(&NOTES_V2);
    assert!(matches!(
        db.open(&BROKEN),
        Err(StoreError::MigrationRehearsalFailed { .. })
    ));
    assert_eq!(
        db.columns("schema_migrations"),
        ["namespace", "version", "name", "applied_at"]
    );
    db.open(&NOTES_V3).unwrap();
    assert_eq!(db.checksums(), expected(3));
}

#[test]
fn a_renamed_migration_is_drift() {
    let db = TestDb::installed(&NOTES_V2);
    db.edit("UPDATE schema_migrations SET name = 'add_starred' WHERE version = 2;");
    let drift = db.drift(&NOTES_V2);
    for (key, value) in [
        ("namespace", "notes"),
        ("version", "2"),
        ("expected", "add_pinned"),
        ("actual", "add_starred"),
    ] {
        assert_eq!(drift.details.get(key).map(String::as_str), Some(value));
        assert!(drift.message.contains(value), "{}", drift.message);
    }
    let next = &drift.details["recovery_action"];
    assert!(drift.message.contains(next), "{}", drift.message);
}

#[test]
fn a_changed_migration_is_drift() {
    const EDITED: SchemaPlan = SchemaPlan {
        namespace: "notes",
        migrations: &[
            CREATE_NOTES,
            Migration {
                sql: "ALTER TABLE notes ADD COLUMN pinned INTEGER;",
                ..ADD_PINNED
            },
        ],
    };
    let db = TestDb::new();
    db.open(&NOTES_V2).unwrap();
    let drift = db.drift(&EDITED);
    assert_eq!(drift.details["version"], "2");
    assert_eq!(drift.details["actual"], CHECKSUMS[1]);
    assert_ne!(drift.details["expected"], CHECKSUMS[1]);
}

const WITHOUT_V2: SchemaPlan = SchemaPlan {
    namespace: "notes",
    migrations: &[CREATE_NOTES, ADD_COLOR],
};

#[test]
fn a_hole_or_an_unknown_version_in_the_applied_prefix_is_drift() {
    let hole = TestDb::installed(&NOTES_V3);
    hole.edit("DELETE FROM schema_migrations WHERE version = 2;");
    assert_eq!(hole.drift(&NOTES_V3).details["version"], "2");

    let unknown = TestDb::installed(&NOTES_V3);
    let drift = unknown.drift(&WITHOUT_V2);
    assert_eq!(drift.details["version"], "2");
    assert_eq!(drift.details["actual"], "add_pinned");
}

#[test]
fn drift_applies_no_pending_migration_and_writes_nothing() {
    let db = TestDb::installed(&NOTES_V2);
    db.edit("UPDATE schema_migrations SET name = 'other' WHERE version = 1;");
    let bytes = fs::read(&db.path).unwrap();
    db.drift(&NOTES_V3);
    assert_eq!(fs::read(&db.path).unwrap(), bytes);
    assert_eq!(db.columns("notes"), ["id", "body", "pinned"]);
    assert_eq!(fs::read_dir(&db.dir).unwrap().count(), 1, "no copy is left");
}

#[test]
fn drift_in_one_namespace_leaves_the_others_in_the_same_file_working() {
    let db = TestDb::installed(&NOTES_V2);
    db.edit("UPDATE schema_migrations SET name = 'other' WHERE version = 1;");
    db.drift(&NOTES_V2);
    db.open(&TAGS).unwrap();
    assert_eq!(db.columns("tags"), ["id"]);
    db.drift(&NOTES_V2);
}

#[test]
fn a_partly_filled_ledger_is_completed() {
    let db = TestDb::installed(&NOTES_V3);
    db.edit("ALTER TABLE schema_migrations ADD COLUMN checksum TEXT;");
    db.open(&NOTES_V3).unwrap();
    assert_eq!(db.checksums(), expected(3));

    db.edit("UPDATE schema_migrations SET checksum = NULL WHERE version = 2;");
    db.open(&NOTES_V3).unwrap();
    assert_eq!(db.checksums(), expected(3));
}

/// Copies the database with its WAL while the upgrade transaction is open: the files a power loss
/// or `kill -9` at that moment leaves behind.
#[test]
fn a_crash_inside_the_upgrade_transaction_recovers_on_the_next_start() {
    let steps = [
        "ALTER TABLE schema_migrations ADD COLUMN checksum TEXT;",
        "UPDATE schema_migrations SET checksum = 'x' WHERE version = 1;",
        "ALTER TABLE notes ADD COLUMN color TEXT;",
        "INSERT INTO schema_migrations (namespace, version, name, applied_at, checksum)
         VALUES ('notes', 3, 'add_color', 2, 'x');",
    ];
    for reached in 1..=steps.len() {
        let db = TestDb::installed(&NOTES_V2);
        let conn = db.conn();
        // Spill every dirty page into the WAL, so uncommitted frames reach the copied files.
        conn.execute_batch("PRAGMA cache_size = 1; PRAGMA cache_spill = 1; BEGIN IMMEDIATE;")
            .unwrap();
        for step in &steps[..reached] {
            conn.execute_batch(step).unwrap();
        }
        conn.execute_batch(
            "CREATE TABLE filler (body BLOB);
             WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 200)
             INSERT INTO filler SELECT randomblob(3000) FROM n;",
        )
        .unwrap();
        let crashed = TestDb::new();
        for suffix in ["", "-wal"] {
            let from = PathBuf::from(format!("{}{suffix}", db.path.display()));
            let to = PathBuf::from(format!("{}{suffix}", crashed.path.display()));
            fs::copy(from, to).unwrap();
        }
        let wal = fs::metadata(format!("{}-wal", crashed.path.display())).unwrap();
        assert!(wal.len() > 100_000, "the open transaction reached the WAL");
        drop(conn);

        crashed.open(&NOTES_V3).unwrap();
        assert_eq!(
            crashed.checksums(),
            expected(3),
            "crash after step {reached}"
        );
        assert_eq!(crashed.body(), "kept");
    }
}

#[test]
fn concurrent_first_starts_upgrade_the_ledger_once() {
    let db = TestDb::installed(&NOTES_V2);
    std::thread::scope(|scope| {
        for _ in 0..4 {
            scope.spawn(|| db.open(&NOTES_V3).unwrap());
        }
    });
    assert_eq!(db.checksums(), expected(3));
}

/// An update that fails its health check restarts the previous release on the live databases.
#[test]
fn a_released_build_keeps_working_on_an_upgraded_database() {
    let db = TestDb::installed(&NOTES_V2);
    db.open(&NOTES_V2).unwrap();

    // Same plan: nothing to do. A plan with one more migration: it applies without a checksum.
    let mut conn = db.conn();
    assert_eq!(released_runner(&mut conn, &NOTES_V2), 0);
    assert_eq!(released_runner(&mut conn, &NOTES_V3), 1);
    drop(conn);
    assert_eq!(
        db.checksums(),
        [expected(1)[0].clone(), expected(2)[1].clone(), None]
    );

    // Updating again completes the ledger.
    db.open(&NOTES_V3).unwrap();
    assert_eq!(db.checksums(), expected(3));
    assert_eq!(db.body(), "kept");
}

/// The same rollback between two builds that both check the ledger.
#[test]
fn migrations_newer_than_the_build_are_not_drift() {
    let db = TestDb::installed(&NOTES_V2);
    db.open(&NOTES_V3).unwrap();
    db.open(&NOTES_V2).unwrap();
    assert_eq!(db.checksums(), expected(3));

    db.edit("UPDATE schema_migrations SET name = 'other' WHERE version = 1;");
    assert_eq!(db.drift(&NOTES_V2).details["version"], "1");
}

/// Runs `command` in a POSIX shell with a `sigo` that does nothing.
#[cfg(unix)]
fn run_with_stub_sigo(root: &Path, command: &str) -> bool {
    use std::os::unix::fs::PermissionsExt as _;

    let bin = root.join("bin");
    fs::create_dir_all(&bin).unwrap();
    let sigo = bin.join("sigo");
    fs::write(&sigo, "#!/bin/sh\nexit 0\n").unwrap();
    fs::set_permissions(&sigo, fs::Permissions::from_mode(0o755)).unwrap();
    std::process::Command::new("/bin/sh")
        .args(["-c", command])
        .env("PATH", format!("{}:/usr/bin:/bin", bin.display()))
        .output()
        .unwrap()
        .status
        .success()
}

#[cfg(unix)]
#[test]
fn the_recovery_command_keeps_every_page_and_every_earlier_copy() {
    let root = std::env::temp_dir().join(format!("sigo-ledger-{}", Uuid::new_v4()));
    let state = root.join("Zoe's $HOME `state` dir");
    fs::create_dir_all(&state).unwrap();
    let path = state.join("notes.sqlite");
    let drift = sigo_store::MigrationDrift {
        namespace: "notes".to_owned(),
        path,
        version: 1,
        mismatch: sigo_store::LedgerMismatch::NotInPlan {
            actual: "other".to_owned(),
        },
    };
    let write = |round: &str, suffixes: &[&str]| {
        for suffix in suffixes {
            fs::write(state.join(format!("notes.sqlite{suffix}")), round).unwrap();
        }
    };
    fs::write(state.join("other.sqlite"), "other").unwrap();
    // A copy that the command of an earlier release made.
    fs::write(state.join("notes.sqlite.drift"), "zero").unwrap();

    write("one", &["", "-wal", "-shm"]);
    let first = drift.recovery_action();
    assert!(run_with_stub_sigo(&root, &first), "{first}");
    // A clean stop leaves no log.
    write("two", &[""]);
    assert!(
        !run_with_stub_sigo(&root, &first),
        "the same command must not run over its own copy"
    );
    let second = drift.recovery_action();
    assert!(run_with_stub_sigo(&root, &second), "{second}");

    let read = |name: &str| fs::read_to_string(state.join(name)).ok();
    assert_eq!(read("notes.sqlite.drift").as_deref(), Some("zero"));
    for suffix in ["", "-wal", "-shm"] {
        assert_eq!(read(&format!("notes.sqlite{suffix}")), None);
        assert_eq!(
            read(&format!("notes.sqlite.drift-2/notes.sqlite{suffix}")).as_deref(),
            Some("one")
        );
    }
    assert_eq!(
        read("notes.sqlite.drift-3/notes.sqlite").as_deref(),
        Some("two")
    );
    assert_eq!(read("other.sqlite").as_deref(), Some("other"));
    let _ = fs::remove_dir_all(&root);
}
