//! Black-box tests for `notifications.sqlite` ownership, FakeClock timestamps, immediate
//! `DeviceRevoked` cleanup, and startup reconciliation after revoke + immediate restart.

mod common;

use std::fs;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use common::*;
use rusqlite::Connection;
use sigo_notifications::{
    Config, LiveActivityKeyInput, NOTIFICATIONS_DB_FILE, NotificationsManager, OpenTarget,
    PushPlatform, PushRegistrationInput, PushTransportConfig, schema_plan,
};
use sigo_types::id::DeviceId;
use sigo_types::time::{Clock, FakeClock, UnixMs};
use tokio::sync::watch;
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
        registration: Uuid::new_v4().to_string(),
        encryption_key: key_b64.into(),
        token: "ExpoPushToken[clock-test]".to_owned().into(),
        platform: PushPlatform::Ios,
        done_only_when_away: true,
        live_activity: with_live_activity.then(|| LiveActivityKeyInput {
            installation: Uuid::new_v4().to_string(),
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

    inbox.close();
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
    let (shutdown_tx, shutdown_rx) = watch::channel(false);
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

    let _ = shutdown_tx.send(true);
    let _ = notif_task.await;
    inbox.close();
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
        inbox.close();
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
    let (shutdown_tx, shutdown_rx) = watch::channel(false);
    let notif_task = manager2.spawn_loop(shutdown_rx);

    wait_for(Duration::from_secs(5), || {
        registration_count(&state_dir, &device) == 0
    })
    .await;
    assert_eq!(live_activity_key_count(&state_dir, &device), 0);

    let _ = shutdown_tx.send(true);
    let _ = notif_task.await;
    inbox2.close();
    let _ = fs::remove_dir_all(&root);
}
