//! Production SQLite opens belong to their owners (ADR-0107).

use crate::support::Fixture;
use xtask::Rule;

#[test]
fn only_host_and_cli_construct_environment_stores() {
    let fixture = Fixture::new("sqlite-environment");
    let source = r"
use sigo_environment_store::{self as env, EnvironmentStore as Store};
fn read() { Store::new(root); }
fn other() { env::EnvironmentStore::new(root); }
#[cfg(test)] fn seed() { Store::new(root); }
";
    for name in [
        "sigo-daemon",
        "sigo-cli",
        "sigo-bots",
        "sigo-native",
        "sigo-environment",
        "sigo-explainers",
        "sigo-relay-host",
    ] {
        fixture
            .member(name, "")
            .write(&format!("crates/{name}/src/lib.rs"), source);
    }
    let errors = fixture.violations(&[Rule::SqliteOwnership]);
    assert_eq!(errors.len(), 8, "{errors:?}");
    assert!(
        errors
            .iter()
            .all(|error| error.contains("environment.sqlite"))
    );
}

#[test]
fn raw_opens_require_a_classified_owner_even_through_wrappers() {
    let fixture = Fixture::new("sqlite-raw");
    fixture.member("sigo-bots", "").write(
        "crates/sigo-bots/src/lib.rs",
        r#"
use rusqlite::Connection as Db;
use sigo_store::{self as store, SqliteStore as Pool};
const FILE: &str = "environment.sqlite";
fn open(path: &Path) { Db::open(path); }
fn read() { open(&root.join(FILE)); }
fn other() { Pool::open(root.join(FILE), None, cfg); }
fn inspect() { store::store::read_existing_async(path, timeout, f); }
fn writer() { use rusqlite::Connection::open as connect; connect(path); }
fn reference() { let connect = rusqlite::Connection::open_with_flags; }
fn names() { let _ = "bots.sqlite"; let _ = FILE; }
#[cfg(test)] fn seed() { Db::open(FILE); }
"#,
    );
    let errors = fixture.violations(&[Rule::SqliteOwnership]);
    assert_eq!(errors.len(), 5, "{errors:?}");
    assert!(errors.iter().all(|error| error.contains("SQLite")));
}

#[test]
fn a_store_owner_can_open_its_database_but_not_another_one() {
    let fixture = Fixture::new("sqlite-owner");
    fixture.member("sigo-access", "").write(
        "crates/sigo-access/src/store/mod.rs",
        r#"
use rusqlite::Connection;
const ACCESS_DB_FILE: &str = "access.sqlite";
fn open_rw(root: &Path) { Connection::open(root.join(ACCESS_DB_FILE)); }
"#,
    );
    assert_eq!(
        fixture.violations(&[Rule::SqliteOwnership]),
        Vec::<String>::new()
    );
    fixture.write(
        "crates/sigo-access/src/store/mod.rs",
        r#"
use rusqlite::Connection;
const ACCESS_DB_FILE: &str = "environment.sqlite";
fn open_rw(root: &Path) { Connection::open(root.join(ACCESS_DB_FILE)); }
"#,
    );
    assert_eq!(fixture.violations(&[Rule::SqliteOwnership]).len(), 1);
}

#[test]
fn foreign_typed_owners_and_sqlite_aliases_cannot_open_databases() {
    let fixture = Fixture::new("sqlite-typed");
    fixture.member("sigo-routines", "").write(
        "crates/sigo-routines/src/lib.rs",
        r"
use sigo_bots::BotsStore as Bots;
use sigo_environment_store::EnvironmentStore as Env;
type Db = rusqlite::Connection;
fn load() { Bots::open_in_state_dir(dir); }
fn read() { let connect = Env::new; connect(root); }
fn raw() { Db::open_with_flags(root.join(NAME), flags); }
fn nested() { use sigo_store::store::write_once_async as write; write(path, f); }
fn read_only() { let _ = sigo_environment_store::ENVIRONMENT_DB_FILE; }
#[cfg(test)] fn seed() { Env::new(root); }
",
    );
    let errors = fixture.violations(&[Rule::SqliteOwnership]);
    assert_eq!(errors.len(), 4, "{errors:?}");
}

#[test]
fn a_renamed_environment_dependency_is_a_production_edge_only() {
    let fixture = Fixture::new("sqlite-edge");
    fixture.member("sigo-environment-store", "");
    fixture.member(
        "sigo-files",
        r#"
[dependencies]
local = { package = "sigo-environment-store", path = "../sigo-environment-store" }
"#,
    );
    fixture.member(
        "sigo-bots",
        r#"
[dev-dependencies]
local = { package = "sigo-environment-store", path = "../sigo-environment-store" }
"#,
    );
    fixture.member(
        "sigo-environment",
        r#"
[dependencies]
local = { package = "sigo-environment-store", path = "../sigo-environment-store" }
"#,
    );
    fixture.member(
        "sigo-explainers",
        r#"
[dependencies]
local = { package = "sigo-environment-store", path = "../sigo-environment-store" }
"#,
    );
    fixture.member(
        "sigo-relay-host",
        r#"
[dependencies]
local = { package = "sigo-environment-store", path = "../sigo-environment-store" }
"#,
    );
    let errors = fixture.violations(&[Rule::SqliteDependencies]);
    assert_eq!(errors.len(), 1, "{errors:?}");
    assert!(errors[0].contains("sigo-files/Cargo.toml"));
}

#[test]
fn maintenance_cannot_be_used_as_a_second_store_api() {
    let fixture = Fixture::new("sqlite-maintenance");
    fixture.member("sigo-routines", "").write(
        "crates/sigo-routines/src/lib.rs",
        r"
use sigo_store::maintenance::Database as Db;
fn check() { Db::Environment.verify(root); }
fn snapshot() { Db::Bots.snapshot(root, dst); }
fn copy() { Db::Inbox.rehearse(root, plan); }
",
    );
    let errors = fixture.violations(&[Rule::SqliteOwnership]);
    assert_eq!(errors.len(), 3, "{errors:?}");
}

#[test]
fn only_explainers_can_open_the_explainer_outbox_and_ledger() {
    let fixture = Fixture::new("sqlite-explainer-owner");
    for name in ["sigo-daemon", "sigo-explainers"] {
        let member = fixture.member(name, "");
        member.write(
            &format!("crates/{name}/src/explainer_follow_ups/ledger.rs"),
            r"fn open() { rusqlite::Connection::open(path); }",
        );
        member.write(
            &format!("crates/{name}/src/explainer_outbox/store.rs"),
            r"async fn open() { sigo_store::SqliteStore::open_async(path, None, config).await; }",
        );
    }
    let errors = fixture.violations(&[Rule::SqliteOwnership]);
    assert_eq!(errors.len(), 2, "{errors:?}");
    assert!(errors.iter().all(|error| error.contains("sigo-daemon")));
}

#[test]
fn synchronous_store_access_fails_even_through_aliases_and_typed_receivers() {
    let fixture = Fixture::new("sqlite-sync");
    fixture.member("sigo-inbox", "").write(
        "crates/sigo-inbox/src/marks.rs",
        r"
use sigo_store::{self as storage, SqliteStore as Pool};
use storage::SqliteStore::read as query;
type Database = Pool;
struct Marks { db: Option<Database> }
impl Marks {
    fn open_sync() { Database::open(path, None, config); }
    fn write(&self, sql: &Pool, file: File) {
        query(sql, f);
        Database::write(sql, f);
        self.db.take().unwrap().close();
        let alias = sql.clone();
        alias.read(f);
        file.read(buf);
    }
    async fn ensure_open() {
        let db = Pool::open_async(path, None, config).await?;
        db.write(f);
        db.close_async().await;
    }
}
#[cfg(test)] fn setup() { Pool::open(path, None, config); }
",
    );
    fixture
        .write(
            "crates/sigo-inbox/src/state.rs",
            "struct State { sqlite: SqliteStore }",
        )
        .write(
            "crates/sigo-inbox/src/service.rs",
            r"
fn save(state: State) {
    let db = match cache { None => state.sqlite, Some(db) => db };
    db.read(f);
    let pool = state.sqlite;
    pool.close();
}
",
        );
    let errors = fixture.violations(&[Rule::SqliteOwnership]);
    assert_eq!(errors.len(), 8, "{errors:?}");
    assert!(
        errors
            .iter()
            .all(|error| error.contains("synchronous SQLite"))
    );
}

#[test]
fn offline_cli_and_store_rehearsal_allow_sync_access_but_tokio_does_not() {
    let fixture = Fixture::new("sqlite-offline");
    let source = r"
use sigo_store::SqliteStore as Pool;
fn offline(db: &Pool) { db.read(f); }
async fn online(db: &Pool) { db.write(f); }
fn runtime(db: &Pool) { tokio::runtime::Runtime::new(); db.close(); }
";
    fixture
        .member("sigo-cli", "")
        .write("crates/sigo-cli/src/lib.rs", source)
        .member("sigo-store", "")
        .write("crates/sigo-store/src/maintenance.rs", source);
    let errors = fixture.violations(&[Rule::SqliteOwnership]);
    assert_eq!(errors.len(), 2, "{errors:?}");
    assert!(errors.iter().all(|error| error.contains("sigo-cli")));
}
