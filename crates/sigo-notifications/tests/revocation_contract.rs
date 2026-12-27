//! Black-box tests for `notifications.sqlite` ownership, FakeClock timestamps, immediate
//! `DeviceRevoked` cleanup, and startup reconciliation after revoke + immediate restart.

mod common;

use std::fs;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;
use tokio_util::sync::CancellationToken;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use common::*;
use rusqlite::Connection;
use sigo_notifications::{
    Config, LiveActivityKeyInput, NOTIFICATIONS_DB_FILE, NotificationsManager, OpenTarget,
    PushPlatform, PushRegistrationInput, PushTransportConfig, schema_plan,
};
use sigo_types::error::{DomainError, codes};
use sigo_types::id::DeviceId;
use sigo_types::time::{Clock, FakeClock, UnixMs};
use tokio_util::task::TaskTracker;
use url::Url;
use uuid::Uuid;

fn registration_count(state_dir: &Path, device: &DeviceId) -> i64 {
    if !state_dir.join(NOTIFICATIONS_DB_FILE).exists() {
        return 0;
    }
    let conn = Connection::open(state_dir.join(NOTIFICATIONS_DB_FILE)).unwrap();
    conn.busy_timeout(Duration::from_secs(5)).unwrap();
    conn.query_row(
        "SELECT COUNT(*) FROM registrations WHERE device = ?1",
        [device.as_str()],
        |row| row.get(0),
    )
    .unwrap_or(0)
}

fn live_activity_key_count(state_dir: &Path, device: &DeviceId) -> i64 {
    let conn = Connection::open(state_dir.join(NOTIFICATIONS_DB_FILE)).unwrap();
    conn.busy_timeout(Duration::from_secs(5)).unwrap();
    conn.query_row(
        "SELECT COUNT(*) FROM live_activity_keys WHERE device = ?1",
        [device.as_str()],
        |row| row.get(0),
    )
    .unwrap_or(0)
}

fn direct_expo_config(state_dir: &Path, clock: Arc<dyn Clock>, tasks: TaskTracker) -> Config {
    Config::new(state_dir.to_path_buf(), tasks)
        .with_clock(clock)
        .with_transport_config(PushTransportConfig {
            expo_origin: Url::parse("https://exp.host").unwrap(),
            expo_access_token: None,
            direct_expo: true,
        })
}

fn sample_registration(with_live_activity: bool) -> PushRegistrationInput {
    let key_b64 = STANDARD.encode([5u8; 32]);
    PushRegistrationInput {
        registration: Uuid::new_v4().to_string().parse().unwrap(),
        encryption_key: key_b64.into(),
        token: "ExpoPushToken[clock-test]".to_owned().into(),
        platform: PushPlatform::Ios,
        done_only_when_away: true,
        live_activity: with_live_activity.then(|| LiveActivityKeyInput {
            installation: Uuid::new_v4().to_string().parse().unwrap(),
            display_key: STANDARD.encode([6u8; 32]).into(),
        }),
        gateway_credential: None,
    }
}

#[tokio::test]
async fn schema_plan_owns_notifications_sqlite_and_registration_uses_injected_clock() {
    assert_eq!(schema_plan().namespace, "notifications");
    assert_eq!(NOTIFICATIONS_DB_FILE, "notifications.sqlite");

    let root = temp_dir("sigo-notif-schema");
    let state_dir = root.join("state");
    fs::create_dir_all(&state_dir).unwrap();
    let device = device_id('c');
    let fixed_ms = 1_700_000_000_000i64;
    let clock_impl = Arc::new(FakeClock::new(UnixMs(fixed_ms)));
    let clock: Arc<dyn Clock> = Arc::<FakeClock>::clone(&clock_impl);
    let tasks = TaskTracker::new();
    let inbox = FakeInbox::new(&state_dir, tasks.clone(), Arc::clone(&clock), 60_000);
    let access = Arc::new(FakeAccess::new());
    access.add_trusted(device.clone());
    let manager = NotificationsManager::new(
        direct_expo_config(&state_dir, clock, tasks),
        Arc::new(inbox.clone()),
        access,
        Arc::new(FakeTerminal::new()),
        Arc::new(FakeLink::new()),
    );

    // Reads must never create notifications.sqlite before the first push registration.
    let _ = manager
        .open_inbox(None, None, Some(OpenTarget::Terminal(reference("t1"))))
        .await
        .unwrap();
    assert!(!state_dir.join(NOTIFICATIONS_DB_FILE).exists());

    manager
        .register_push(&device, &sample_registration(true))
        .unwrap();
    assert!(state_dir.join(NOTIFICATIONS_DB_FILE).exists());

    let conn = Connection::open(state_dir.join(NOTIFICATIONS_DB_FILE)).unwrap();
    let registered_at: i64 = conn
        .query_row(
            "SELECT registered_at FROM registrations WHERE device = ?1",
            [device.as_str()],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(registered_at, fixed_ms);
    let live_activity_keys: i64 = conn
        .query_row("SELECT COUNT(*) FROM live_activity_keys", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(live_activity_keys, 1);

    inbox.close().await;
    let _ = fs::remove_dir_all(&root);
}

#[tokio::test]
async fn device_revoked_event_deletes_registration_immediately_while_running() {
    let root = temp_dir("sigo-notif-revoke");
    let state_dir = root.join("state");
    fs::create_dir_all(&state_dir).unwrap();
    let device = device_id('d');
    let clock_impl = Arc::new(FakeClock::new(UnixMs(i64::try_from(now_ms()).unwrap())));
    let clock: Arc<dyn Clock> = Arc::<FakeClock>::clone(&clock_impl);
    let tasks = TaskTracker::new();
    let inbox = FakeInbox::new(&state_dir, tasks.clone(), Arc::clone(&clock), 60_000);
    let access = Arc::new(FakeAccess::new());
    access.add_trusted(device.clone());
    let manager = NotificationsManager::new(
        direct_expo_config(&state_dir, clock, tasks),
        Arc::new(inbox.clone()),
        Arc::<FakeAccess>::clone(&access),
        Arc::new(FakeTerminal::new()),
        Arc::new(FakeLink::new()),
    );
    let shutdown_tx = CancellationToken::new();
    let shutdown_rx = shutdown_tx.clone();
    let notif_task = manager.spawn_loop(shutdown_rx);

    manager
        .register_push(&device, &sample_registration(true))
        .unwrap();
    assert_eq!(registration_count(&state_dir, &device), 1);

    access.revoke(&device);
    wait_for(Duration::from_secs(5), || {
        registration_count(&state_dir, &device) == 0
    })
    .await;
    assert_eq!(live_activity_key_count(&state_dir, &device), 0);

    shutdown_tx.cancel();
    let _ = notif_task.await;
    inbox.close().await;
    let _ = fs::remove_dir_all(&root);
}

#[tokio::test]
async fn startup_reconcile_cleans_registration_left_by_revoke_during_restart() {
    let root = temp_dir("sigo-notif-restart");
    let state_dir = root.join("state");
    fs::create_dir_all(&state_dir).unwrap();
    let device = device_id('e');
    let clock_impl = Arc::new(FakeClock::new(UnixMs(i64::try_from(now_ms()).unwrap())));
    let clock: Arc<dyn Clock> = Arc::<FakeClock>::clone(&clock_impl);

    // First daemon lifetime: device trusted and registered, then revoked while the daemon is down.
    {
        let tasks = TaskTracker::new();
        let inbox = FakeInbox::new(&state_dir, tasks.clone(), Arc::clone(&clock), 60_000);
        let access = Arc::new(FakeAccess::new());
        access.add_trusted(device.clone());
        let manager = NotificationsManager::new(
            direct_expo_config(&state_dir, Arc::clone(&clock), tasks),
            Arc::new(inbox.clone()),
            Arc::<FakeAccess>::clone(&access),
            Arc::new(FakeTerminal::new()),
            Arc::new(FakeLink::new()),
        );
        manager
            .register_push(&device, &sample_registration(true))
            .unwrap();
        assert_eq!(registration_count(&state_dir, &device), 1);
        access.revoke(&device);
        manager.shutdown().await;
        inbox.close().await;
    }

    // Immediate restart: the new daemon reconciles registrations against current trusted devices.
    let tasks2 = TaskTracker::new();
    let inbox2 = FakeInbox::new(&state_dir, tasks2.clone(), Arc::clone(&clock), 60_000);
    let access2 = Arc::new(FakeAccess::new());
    let manager2 = NotificationsManager::new(
        direct_expo_config(&state_dir, clock, tasks2),
        Arc::new(inbox2.clone()),
        access2,
        Arc::new(FakeTerminal::new()),
        Arc::new(FakeLink::new()),
    );
    let shutdown_tx = CancellationToken::new();
    let shutdown_rx = shutdown_tx.clone();
    let notif_task = manager2.spawn_loop(shutdown_rx);

    wait_for(Duration::from_secs(5), || {
        registration_count(&state_dir, &device) == 0
    })
    .await;
    assert_eq!(live_activity_key_count(&state_dir, &device), 0);

    shutdown_tx.cancel();
    let _ = notif_task.await;
    inbox2.close().await;
    let _ = fs::remove_dir_all(&root);
}

fn manager_at(state_dir: &Path, now_ms: i64) -> (NotificationsManager, FakeInbox) {
    let clock: Arc<dyn Clock> = Arc::new(FakeClock::new(UnixMs(now_ms)));
    let tasks = TaskTracker::new();
    let inbox = FakeInbox::new(state_dir, tasks.clone(), Arc::clone(&clock), 60_000);
    let manager = NotificationsManager::new(
        direct_expo_config(state_dir, clock, tasks),
        Arc::new(inbox.clone()),
        Arc::new(FakeAccess::new()),
        Arc::new(FakeTerminal::new()),
        Arc::new(FakeLink::new()),
    );
    (manager, inbox)
}

fn ledger(conn: &Connection) -> Vec<(u32, String, Option<String>)> {
    conn.prepare(
        "SELECT version, name, checksum FROM schema_migrations WHERE namespace = 'notifications'",
    )
    .unwrap()
    .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
    .unwrap()
    .map(Result::unwrap)
    .collect()
}

/// The first schema that a release wrote, before the columns that later releases added in place.
const FIRST_SCHEMA: &str = "
    CREATE TABLE registrations (
      device TEXT PRIMARY KEY, registration TEXT NOT NULL, key TEXT NOT NULL, token TEXT NOT NULL
    );
    CREATE TABLE deliveries (
      id TEXT PRIMARY KEY, device TEXT NOT NULL REFERENCES registrations(device) ON DELETE CASCADE,
      request_key TEXT NOT NULL, request TEXT NOT NULL, state TEXT NOT NULL,
      ticket TEXT, receipt_due INTEGER, sent_to TEXT NOT NULL, sent_at INTEGER NOT NULL,
      read_at INTEGER, handled_at INTEGER,
      UNIQUE (device, request_key)
    );
    INSERT INTO registrations VALUES ('old', 'r', 'k', 't');
    INSERT INTO deliveries VALUES ('d', 'old', 'q', '{}', 'sent', NULL, NULL, 't', 5, NULL, NULL);
";

#[tokio::test]
async fn a_database_from_before_the_ledger_becomes_its_baseline() {
    let root = temp_dir("sigo-notif-baseline");
    let state_dir = root.join("state");
    fs::create_dir_all(&state_dir).unwrap();
    let path = state_dir.join(NOTIFICATIONS_DB_FILE);
    Connection::open(&path)
        .unwrap()
        .execute_batch(FIRST_SCHEMA)
        .unwrap();

    let device = device_id('c');
    for now_ms in [1_700_000_000_000, 1_800_000_000_000] {
        let (manager, inbox) = manager_at(&state_dir, now_ms);
        manager
            .register_push(&device, &sample_registration(true))
            .unwrap();
        inbox.close().await;
    }

    let conn = Connection::open(&path).unwrap();
    let expected = &schema_plan().migrations[0];
    assert_eq!(
        ledger(&conn),
        [(1, expected.name.to_owned(), Some(expected.checksum()))]
    );
    let kept: (String, i64, i64, String, String) = conn
        .query_row(
            "SELECT platform, registered_at, done_only_when_away, alert, via
             FROM registrations JOIN deliveries USING (device) WHERE device = 'old'",
            [],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                ))
            },
        )
        .unwrap();
    assert_eq!(
        kept,
        (
            "unknown".to_owned(),
            1_700_000_000_000,
            1,
            "blocked".to_owned(),
            String::new()
        )
    );
    let _ = fs::remove_dir_all(&root);
}

#[tokio::test]
async fn a_drifted_database_is_refused_and_left_alone() {
    let root = temp_dir("sigo-notif-drift");
    let state_dir = root.join("state");
    fs::create_dir_all(&state_dir).unwrap();
    let device = device_id('c');
    let (manager, inbox) = manager_at(&state_dir, 1);
    manager
        .register_push(&device, &sample_registration(false))
        .unwrap();
    inbox.close().await;
    drop(manager);
    let conn = Connection::open(state_dir.join(NOTIFICATIONS_DB_FILE)).unwrap();
    conn.execute("UPDATE schema_migrations SET checksum = 'other'", [])
        .unwrap();

    let (manager, inbox) = manager_at(&state_dir, 2);
    let refused = manager
        .register_push(&device, &sample_registration(true))
        .unwrap_err();
    assert_eq!(
        DomainError::from(refused).code,
        codes::STORE_MIGRATION_DRIFT
    );
    let live_activity_keys: i64 = conn
        .query_row("SELECT COUNT(*) FROM live_activity_keys", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(live_activity_keys, 0);
    inbox.close().await;
    let _ = fs::remove_dir_all(&root);
}
