//! `crates/sigo-store/migrations.lock` holds the checksum of every migration, one per line. A
//! migration on main may already be in the ledger of an installed computer, where different SQL is
//! migration drift. This test keeps the file equal to the code, and `pnpm check:migration-lock`
//! refuses to change a line that main already has (SIGO-1157).

use std::fmt::Write as _;
use std::fs;
use std::path::Path;

use sigo_store::{Migration, SchemaPlan};

const UPDATE: &str = "SIGO_UPDATE_MIGRATION_LOCK";

/// Every plan that a release can apply, sorted by namespace.
fn plans() -> Vec<SchemaPlan> {
    let mut plans = sigo_runtime::schema_plans();
    plans.extend(sigo_daemon::schema_plans());
    plans.sort_by_key(|plan| plan.namespace);
    plans
}

fn render(plans: &[SchemaPlan]) -> String {
    let mut lock = String::new();
    for plan in plans {
        for migration in plan.migrations {
            writeln!(
                lock,
                "{} {} {} {}",
                plan.namespace,
                migration.version,
                migration.name,
                migration.checksum()
            )
            .unwrap();
        }
    }
    lock
}

/// Lines that one side has and the other does not.
fn differences(committed: &str, current: &str) -> Vec<String> {
    let missing = |from: &str, other: &str, sign: char| -> Vec<String> {
        from.lines()
            .filter(|line| !other.lines().any(|candidate| candidate == *line))
            .map(|line| format!("{sign} {line}"))
            .collect()
    };
    [
        missing(committed, current, '-'),
        missing(current, committed, '+'),
    ]
    .concat()
}

#[test]
fn the_lock_holds_every_migration_in_the_code() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../sigo-store/migrations.lock");
    let current = render(&plans());
    if std::env::var_os(UPDATE).is_some() {
        fs::write(&path, &current).unwrap();
        return;
    }
    let committed = fs::read_to_string(&path).unwrap_or_default();
    assert!(
        committed == current,
        "crates/sigo-store/migrations.lock differs from the code:\n{}\n\
         Never change a migration that is on main; add a new one instead.\n\
         For a new migration, run `pnpm migrations:lock` and commit the file.",
        differences(&committed, &current).join("\n")
    );
}

#[test]
fn versions_ascend_and_namespaces_are_unique() {
    let plans = plans();
    for pair in plans.windows(2) {
        assert_ne!(pair[0].namespace, pair[1].namespace);
    }
    for plan in &plans {
        assert!(
            plan.migrations
                .windows(2)
                .all(|pair| pair[0].version < pair[1].version),
            "{}",
            plan.namespace
        );
        for migration in plan.migrations {
            assert!(!migration.name.contains(char::is_whitespace));
        }
    }
}

const CREATE: Migration = Migration {
    version: 1,
    name: "create",
    sql: "CREATE TABLE a (id TEXT)",
};
const EXTEND: Migration = Migration {
    version: 2,
    name: "extend",
    sql: "ALTER TABLE a ADD COLUMN b TEXT",
};

fn plan(migrations: &'static [Migration]) -> SchemaPlan {
    SchemaPlan {
        namespace: "demo",
        migrations,
    }
}

#[test]
fn changed_sql_replaces_a_line_and_a_new_migration_adds_one() {
    const CHANGED: Migration = Migration {
        sql: "CREATE TABLE a (id TEXT, b TEXT)",
        ..CREATE
    };
    let published = render(&[plan(&[CREATE])]);
    // `printf %s 'CREATE TABLE a (id TEXT)' | shasum -a 256`
    assert_eq!(
        published,
        "demo 1 create 1c037c556fc6ca083b04c303db147fe5b52751c46085488623ba9192260b4a91\n"
    );

    let changed = differences(&published, &render(&[plan(&[CHANGED])]));
    assert_eq!(changed.len(), 2);
    assert!(changed[0].starts_with("- demo 1 create "));
    assert!(changed[1].starts_with("+ demo 1 create "));

    let appended = differences(&published, &render(&[plan(&[CREATE, EXTEND])]));
    assert_eq!(appended.len(), 1);
    assert!(appended[0].starts_with("+ demo 2 extend "));
}
