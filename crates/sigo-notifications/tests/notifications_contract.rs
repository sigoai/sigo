//! Black-box contract tests for the `sigo-notifications` public facade: direct Expo push,
//! remind-later re-push, Handled-elsewhere withdrawal, Desktop handoff, Bot pushes, Service
//! gateway sync, Live Activity reports, and DeviceRevoked registration cleanup.

mod common;

use std::fs;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio_util::sync::CancellationToken;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use common::*;
use rusqlite::Connection;
use serde_json::{Value, json};
use sigo_notifications::{
    BotLiveActivitySummary, BotPushAlert, BotPushCategory, BotPushOption, Config,
    InboxEntryIdentity, InboxResolution, LiveActivityKeyInput, NotificationsManager, OpenTarget,
    ProjectionOrigin, PushPlatform, PushRegistrationInput, PushTransportConfig,
};
use sigo_types::id::{CoreId, DeviceId, TerminalId};
use sigo_types::time::{Clock, FakeClock, UnixMs};
use tokio_util::task::TaskTracker;
use url::Url;
use uuid::Uuid;

fn stored_delivery(state_dir: &Path, delivery: &str) -> (String, String) {
    let conn = Connection::open(state_dir.join("notifications.sqlite")).unwrap();
    conn.query_row(
        "SELECT request_key, request FROM deliveries WHERE id = ?1",
        [delivery],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )
    .unwrap()
}

/// The bodies of the alerts that left, in order.
fn sends(http: &MockHttp) -> Vec<String> {
    let recorded = http.recorded.lock().unwrap();
    recorded
        .iter()
        .filter(|r| r.path.ends_with("/send"))
        .map(|r| r.body.clone())
        .collect()
}

fn notifications_has_registration(state_dir: &Path, device: &DeviceId) -> bool {
    let conn = Connection::open(state_dir.join("notifications.sqlite")).unwrap();
    conn.busy_timeout(Duration::from_secs(5)).unwrap();
    conn.query_row(
        "SELECT COUNT(*) FROM registrations WHERE device = ?1",
        [device.as_str()],
        |row| row.get::<_, i64>(0),
    )
    .unwrap_or(0)
        > 0
}

#[tokio::test]
async fn direct_expo_push_remind_later_repush_and_handoff_lifecycle() {
    let root = temp_dir("sigo-notif-e2e");
    let state_dir = root.join("state");
    fs::create_dir_all(&state_dir).unwrap();
    let device = device_id('a');
    let access = Arc::new(FakeAccess::new());
    access.add_trusted(device.clone());

    let t0 = now_ms();
    let clock_impl = Arc::new(FakeClock::new(UnixMs(i64::try_from(t0).unwrap())));
    let clock: Arc<dyn Clock> = Arc::<FakeClock>::clone(&clock_impl);
    let tasks = TaskTracker::new();

    let inbox = FakeInbox::new(&state_dir, tasks.clone(), Arc::clone(&clock), 250);
    let terminal = Arc::new(FakeTerminal::new());
    terminal.set_tail(vec!["screen-line: secret-diff +42".to_owned()]);
    let link = Arc::new(FakeLink::new());

    let ticket_counter = Arc::new(Mutex::new(0u64));
    let tc = Arc::clone(&ticket_counter);
    let http = MockHttp::start(Arc::new(move |req| {
        if req.path.ends_with("/send") {
            let mut n = tc.lock().unwrap();
            *n += 1;
            (
                200,
                json!({ "data": { "status": "ok", "id": format!("tkt-{}", *n) } }).to_string(),
            )
        } else {
            (
                200,
                json!({
                    "data": {
                        "tkt-1": { "status": "ok" },
                        "tkt-2": { "status": "ok" }
                    }
                })
                .to_string(),
            )
        }
    }))
    .await;

    let transport = PushTransportConfig {
        expo_origin: http.origin.clone(),
        expo_access_token: None,
        direct_expo: true,
    };
    let stub_bots = Arc::new(StubBots::default());
    let changed = Arc::new(tokio::sync::Notify::new());
    let manager = NotificationsManager::new(
        Config::new(&state_dir, tasks.clone())
            .with_clock(Arc::clone(&clock))
            .with_transport_config(transport)
            .with_bot_push(Arc::<StubBots>::clone(&stub_bots), Arc::clone(&changed)),
        Arc::new(inbox.clone()),
        Arc::<FakeAccess>::clone(&access),
        Arc::<FakeTerminal>::clone(&terminal),
        link,
    );
    let shutdown_tx = CancellationToken::new();
    let shutdown_rx = shutdown_tx.clone();
    let notif_task = manager.spawn_loop(shutdown_rx);

    // Lazy DB: notifications.sqlite must NOT exist before the first push registration.
    assert!(!state_dir.join("notifications.sqlite").exists());

    let key_bytes = [9u8; 32];
    let key_b64 = STANDARD.encode(key_bytes);
    let reg_id = "550E8400-E29B-41D4-A716-446655440000".to_owned();
    manager
        .register_push(
            &device,
            &PushRegistrationInput {
                registration: reg_id.parse().unwrap(),
                encryption_key: key_b64.clone().into(),
                token: "ExpoPushToken[test-1]".to_owned().into(),
                platform: PushPlatform::Ios,
                done_only_when_away: true,
                live_activity: None,
                gateway_credential: None,
            },
        )
        .unwrap();

    let created_ms = t0.saturating_sub(60_000);
    inbox.emit(
        make_terminal(
            "t1",
            "blocked",
            1,
            created_ms,
            t0,
            Some("private-agent"),
            Some("Force push secret-branch?"),
        ),
        ProjectionOrigin::Event,
    );

    wait_for(Duration::from_secs(5), || {
        http.recorded
            .lock()
            .unwrap()
            .iter()
            .filter(|r| r.path.ends_with("/send"))
            .count()
            >= 1
    })
    .await;

    let first_send = http
        .recorded
        .lock()
        .unwrap()
        .iter()
        .find(|r| r.path.ends_with("/send"))
        .unwrap()
        .body
        .clone();
    assert!(!first_send.contains("private-agent"));
    assert!(!first_send.contains("secret-branch"));
    assert!(!first_send.contains("secret-diff"));
    let first_json: Value = serde_json::from_str(&first_send).unwrap();
    assert_eq!(first_json["data"]["registration"], reg_id);
    assert_eq!(first_json["title"], "Sigo");
    assert_eq!(first_json["mutableContent"], true);
    assert_eq!(first_json["interruptionLevel"], "time-sensitive");
    assert_eq!(first_json["categoryId"], "sigo.request");
    let first_collapse = first_json["collapseId"].as_str().unwrap().to_owned();
    let decrypted = decrypt_sealed(
        &key_bytes,
        &reg_id,
        first_json["data"]["sealed"].as_str().unwrap(),
    );
    assert_eq!(decrypted["state"], "blocked");
    assert_eq!(decrypted["title"], "private-agent");
    assert_eq!(decrypted["message"], "Force push secret-branch?");
    assert_eq!(decrypted["tail"], json!(["screen-line: secret-diff +42"]));
    let delivery_id: sigo_notifications::DeliveryId =
        decrypted["deliveryId"].as_str().unwrap().parse().unwrap();

    // Clients read the terminal as `terminalId`; the stored delivery keeps `address`.
    let request_naming = |terminal: &str| {
        format!(
            r#"{{"reference":{{"environmentId":"env-1","coreId":"core-1","{terminal}":"t1"}},"createdAt":{created_ms},"turn":1,"blockedAt":{t0}}}"#
        )
    };
    let expected_request = request_naming("address");
    assert_eq!(
        decrypted["request"].to_string(),
        request_naming("terminalId")
    );
    assert!(decrypted.get("terminal").is_none());
    let expected_key = format!(r#"["env-1","core-1","t1",{created_ms},1]"#);
    assert_eq!(
        stored_delivery(&state_dir, delivery_id.as_str()),
        (expected_key.clone(), expected_request)
    );

    // Receipt check drives the delivery to provider_accepted.
    wait_for(Duration::from_secs(5), || {
        http.recorded
            .lock()
            .unwrap()
            .iter()
            .any(|r| r.path.ends_with("/getReceipts"))
    })
    .await;
    tokio::time::sleep(Duration::from_millis(150)).await;

    // Snooze (Remind later) -> after the 250 ms clock advance and settle, re-push with SAME collapseId.
    let entry = inbox.current_entries().into_iter().next().unwrap();
    let identity = InboxEntryIdentity::from_entry(&entry);
    inbox.mark_snooze(&identity).await;
    clock_impl.set(UnixMs(i64::try_from(t0 + 250).unwrap()));
    inbox.settle().await;
    wait_for(Duration::from_secs(5), || {
        http.recorded
            .lock()
            .unwrap()
            .iter()
            .filter(|r| r.path.ends_with("/send"))
            .count()
            >= 2
    })
    .await;
    let second_send = http
        .recorded
        .lock()
        .unwrap()
        .iter()
        .filter(|r| r.path.ends_with("/send"))
        .nth(1)
        .unwrap()
        .body
        .clone();
    let second_json: Value = serde_json::from_str(&second_send).unwrap();
    assert_eq!(second_json["collapseId"], first_collapse);
    let second_decrypted = decrypt_sealed(
        &key_bytes,
        &reg_id,
        second_json["data"]["sealed"].as_str().unwrap(),
    );
    assert_ne!(second_decrypted["deliveryId"], delivery_id.as_str());

    let (reminder, _) =
        stored_delivery(&state_dir, second_decrypted["deliveryId"].as_str().unwrap());
    assert_eq!(
        reminder,
        format!(r#"[{expected_key:?},"remind",{}]"#, t0 + 250)
    );

    // OpenInboxFromPush with deliveryId (device) -> Current + provider_accepted + read_at set.
    let opened = manager
        .open_inbox(Some(&device), Some(&delivery_id), None)
        .await
        .unwrap();
    assert!(matches!(opened.resolution, InboxResolution::Current(_)));
    let delivery = opened.delivery.unwrap();
    assert_eq!(
        delivery.state,
        sigo_notifications::DeliveryState::ProviderAccepted
    );
    assert_eq!(
        delivery.read_at,
        Some(UnixMs(i64::try_from(t0 + 250).unwrap()))
    );
    assert!(delivery.handled_at.is_none());

    // Local owner OpenInboxFromPush with terminal reference works.
    let owner_open = manager
        .open_inbox(None, None, Some(OpenTarget::Terminal(reference("t1"))))
        .await
        .unwrap();
    assert!(matches!(owner_open.resolution, InboxResolution::Current(_)));
    assert!(owner_open.delivery.is_none());

    // Desktop handoff: focus for > 30 s then away -> handoff appears.
    let handoff_now = t0 + 250;
    manager.report_handoff_focus(
        Some(sigo_notifications::HandoffTarget {
            core_id: CoreId::from_static(CORE_ID),
            address: TerminalId::from_static("t1"),
        }),
        UnixMs(i64::try_from(handoff_now).unwrap() - 30_000 - 5_000),
    );
    manager.report_handoff_presence(true, UnixMs(i64::try_from(handoff_now).unwrap()));
    wait_for(Duration::from_secs(3), || inbox.handoff_current().is_some()).await;
    let handoff = inbox.handoff_current().unwrap();
    assert_eq!(handoff.title, "private-agent");
    assert_eq!(handoff.reference.address.as_str(), "t1");

    // A Trusted device opening the terminal clears the handoff via the TerminalPort callback.
    terminal.device_opened(
        &CoreId::try_from(CORE_ID.to_owned()).unwrap(),
        &TerminalId::try_from("t1".to_owned()).unwrap(),
    );
    assert!(inbox.handoff_current().is_none());

    // Returning to Desktop suppresses Done push (already cleared handoff remains clear).
    manager.report_handoff_presence(false, UnixMs(i64::try_from(handoff_now).unwrap() + 1));
    assert!(inbox.handoff_current().is_none());

    let sends_before_done = http
        .recorded
        .lock()
        .unwrap()
        .iter()
        .filter(|r| r.path.ends_with("/send"))
        .count();
    inbox.emit(
        make_terminal(
            "t1",
            "done",
            1,
            created_ms,
            handoff_now + 1,
            Some("private-agent"),
            None,
        ),
        ProjectionOrigin::Event,
    );
    tokio::time::sleep(Duration::from_millis(250)).await;
    let sends_after_done: Vec<Value> = http
        .recorded
        .lock()
        .unwrap()
        .iter()
        .filter(|r| r.path.ends_with("/send"))
        .skip(sends_before_done)
        .map(|r| {
            let msg: Value = serde_json::from_str(&r.body).unwrap();
            decrypt_sealed(&key_bytes, &reg_id, msg["data"]["sealed"].as_str().unwrap())
        })
        .collect();
    assert!(
        !sends_after_done.iter().any(|c| c["state"] == "done"),
        "done_only_when_away must suppress Done push while user is active at Desktop: {sends_after_done:?}"
    );
    assert!(
        sends_after_done.iter().any(|c| c["state"] == "handled"),
        "transitioning out of blocked must withdraw unread reminder with state=handled"
    );

    // An alert without a request names its terminal, so that a tap can open it at once.
    let sends_before_error = sends(&http).len();
    inbox.emit(
        make_terminal(
            "t1",
            "error",
            2,
            created_ms,
            handoff_now + 2,
            Some("private-agent"),
            None,
        ),
        ProjectionOrigin::Event,
    );
    wait_for(Duration::from_secs(5), || {
        sends(&http).len() > sends_before_error
    })
    .await;
    let error_send: Value = serde_json::from_str(&sends(&http)[sends_before_error]).unwrap();
    let error = decrypt_sealed(
        &key_bytes,
        &reg_id,
        error_send["data"]["sealed"].as_str().unwrap(),
    );
    assert_eq!(error["state"], "error");
    assert_eq!(error["request"], Value::Null);
    assert_eq!(
        error["terminal"],
        json!({ "environmentId": "env-1", "coreId": "core-1", "terminalId": "t1" })
    );

    // Bot pushes come only through the narrow BotPushSnapshotPort.
    let sends_before_bot = http
        .recorded
        .lock()
        .unwrap()
        .iter()
        .filter(|r| r.path.ends_with("/send"))
        .count();
    *stub_bots.alerts.lock().unwrap() = vec![BotPushAlert {
        key: "bot:env:b1:c1:v1".parse().unwrap(),
        category: BotPushCategory::Question,
        environment_id: ENV_ID.parse().unwrap(),
        bot_id: "b1".parse().unwrap(),
        bot_name: "Deploy Bot".to_owned(),
        conversation_id: Some("side_1".parse().unwrap()),
        card_id: "c1".parse().unwrap(),
        card_version: 1,
        task_id: None,
        task_number: None,
        title: "Deploy Bot".to_owned(),
        message: "Ship to staging?".to_owned(),
        tail: vec!["diff --stat".to_owned()],
        options: vec![BotPushOption {
            key: "1".into(),
            label: "Yes".to_owned(),
        }],
        created_at: UnixMs(i64::try_from(handoff_now).unwrap()),
        resolved: false,
    }];
    *stub_bots.live_activity.lock().unwrap() = BotLiveActivitySummary {
        running: 1,
        waiting: 1,
        front_title: Some("Deploy Bot".to_owned()),
        front_message: Some("Approve deploy?".to_owned()),
        front_since: Some(UnixMs(i64::try_from(handoff_now).unwrap())),
    };
    changed.notify_one();
    wait_for(Duration::from_secs(5), || {
        http.recorded
            .lock()
            .unwrap()
            .iter()
            .filter(|r| r.path.ends_with("/send"))
            .count()
            > sends_before_bot
    })
    .await;
    let bot_send = http
        .recorded
        .lock()
        .unwrap()
        .iter()
        .rfind(|r| r.path.ends_with("/send"))
        .unwrap()
        .body
        .clone();
    let bot_json: Value = serde_json::from_str(&bot_send).unwrap();
    assert_eq!(bot_json["categoryId"], "sigo.bot.question");
    let bot_plain = decrypt_sealed(
        &key_bytes,
        &reg_id,
        bot_json["data"]["sealed"].as_str().unwrap(),
    );
    let expected_target = r#"{"environmentId":"env-1","botId":"b1","botName":"Deploy Bot","conversationId":"side_1","cardId":"c1","cardVersion":1,"category":"question","options":[{"key":"1","label":"Yes"}]}"#;
    assert_eq!(bot_plain["bot"].to_string(), expected_target);
    let (key, target) = stored_delivery(&state_dir, bot_plain["deliveryId"].as_str().unwrap());
    assert_eq!(key, "bot:env:b1:c1:v1");
    assert_eq!(target, expected_target);

    // A pairing is delivered to the trusted device without a lock-screen action.
    {
        let mut alerts = stub_bots.alerts.lock().unwrap();
        let mut pairing = alerts[0].clone();
        pairing.key = "bot:env:b1:pairing:account".parse().unwrap();
        pairing.card_id = "pairing:account".parse().unwrap();
        pairing.category = BotPushCategory::Pairing;
        pairing.message = "Telegram paired.".to_owned();
        pairing.options.clear();
        alerts.push(pairing);
    }
    changed.notify_one();
    wait_for(Duration::from_secs(5), || {
        http.recorded
            .lock()
            .unwrap()
            .iter()
            .filter(|r| r.path.ends_with("/send"))
            .count()
            > sends_before_bot + 1
    })
    .await;
    let body = http
        .recorded
        .lock()
        .unwrap()
        .iter()
        .rfind(|r| r.path.ends_with("/send"))
        .unwrap()
        .body
        .clone();
    let push: Value = serde_json::from_str(&body).unwrap();
    assert!(push["categoryId"].is_null());
    let content = decrypt_sealed(
        &key_bytes,
        &reg_id,
        push["data"]["sealed"].as_str().unwrap(),
    );
    assert_eq!(content["bot"]["category"], "pairing");
    assert!(content["bot"]["options"].is_null());

    shutdown_tx.cancel();
    let _ = notif_task.await;
    inbox.close().await;
    http.stop();
    let _ = fs::remove_dir_all(&root);
}

/// An answer of a Bot is sent once, to who has not looked at it.
#[tokio::test]
async fn an_answer_is_pushed_once_and_only_while_nobody_has_read_it() {
    let root = temp_dir("sigo-notif-reply");
    let state_dir = root.join("state");
    fs::create_dir_all(&state_dir).unwrap();
    let device = device_id('a');
    let access = Arc::new(FakeAccess::new());
    access.add_trusted(device.clone());
    let clock_impl = Arc::new(FakeClock::new(UnixMs(i64::try_from(now_ms()).unwrap())));
    let clock: Arc<dyn Clock> = Arc::<FakeClock>::clone(&clock_impl);
    let tasks = TaskTracker::new();
    let inbox = FakeInbox::new(&state_dir, tasks.clone(), Arc::clone(&clock), 250);
    let http = MockHttp::start(Arc::new(|_| {
        let ticket = json!({ "data": { "status": "ok", "id": "tkt-1" } });
        (200, ticket.to_string())
    }))
    .await;
    let bots = Arc::new(StubBots::default());
    let changed = Arc::new(tokio::sync::Notify::new());
    let manager = NotificationsManager::new(
        Config::new(&state_dir, tasks.clone())
            .with_clock(Arc::clone(&clock))
            .with_transport_config(PushTransportConfig {
                expo_origin: http.origin.clone(),
                expo_access_token: None,
                direct_expo: true,
            })
            .with_bot_push(Arc::<StubBots>::clone(&bots), Arc::clone(&changed)),
        Arc::new(inbox.clone()),
        Arc::<FakeAccess>::clone(&access),
        Arc::new(FakeTerminal::new()),
        Arc::new(FakeLink::new()),
    );
    let shutdown = CancellationToken::new();
    let running = manager.spawn_loop(shutdown.clone());
    let key = [9u8; 32];
    let registration = "550E8400-E29B-41D4-A716-446655440000";
    let register = || PushRegistrationInput {
        registration: registration.parse().unwrap(),
        encryption_key: STANDARD.encode(key).into(),
        token: "ExpoPushToken[test-1]".to_owned().into(),
        platform: PushPlatform::Ios,
        done_only_when_away: true,
        live_activity: None,
        gateway_credential: None,
    };
    let answered = |turn: &str, at: UnixMs| BotPushAlert {
        key: format!("bot:env-1:b1:reply:{turn}").parse().unwrap(),
        category: BotPushCategory::Reply,
        environment_id: ENV_ID.parse().unwrap(),
        bot_id: "b1".parse().unwrap(),
        bot_name: "Iris".to_owned(),
        conversation_id: None,
        card_id: format!("reply:{turn}").parse().unwrap(),
        card_version: 1,
        task_id: None,
        task_number: None,
        title: "Iris".to_owned(),
        message: "The release notes are done.".to_owned(),
        tail: Vec::new(),
        options: Vec::new(),
        created_at: at,
        resolved: false,
    };
    let show = |alerts: Vec<BotPushAlert>| {
        *bots.alerts.lock().unwrap() = alerts;
        changed.notify_one();
    };
    // Long enough for the loop to do what it is going to do.
    let settled = async || {
        tokio::time::sleep(Duration::from_millis(300)).await;
        sends(&http).len()
    };
    let seconds = |count| Duration::from_secs(count);

    // What was answered before this phone was there is not news for it.
    let earlier = answered("turn_0", clock.now());
    clock_impl.advance(seconds(1));
    manager.register_push(&device, &register()).unwrap();
    clock_impl.advance(seconds(60));
    show(vec![earlier]);
    assert_eq!(settled().await, 0);

    // A device that shows the conversation says so within seconds.
    show(vec![answered("turn_1", clock.now())]);
    clock_impl.advance(seconds(5));
    changed.notify_one();
    assert_eq!(settled().await, 0);
    show(Vec::new());
    clock_impl.advance(seconds(60));
    changed.notify_one();
    assert_eq!(settled().await, 0);

    // The person uses this computer, and wants to hear of what is done only when they do not.
    manager.report_handoff_presence(false, clock.now());
    show(vec![answered("turn_2", clock.now())]);
    clock_impl.advance(seconds(11));
    changed.notify_one();
    assert_eq!(settled().await, 0);
    manager.report_handoff_presence(true, clock.now());
    wait_for(Duration::from_secs(5), || sends(&http).len() == 1).await;
    let push: Value = serde_json::from_str(&sends(&http)[0]).unwrap();
    assert_eq!(push["badge"], 0);
    let sealed = push["data"]["sealed"].as_str().unwrap();
    let content = decrypt_sealed(&key, registration, sealed);
    assert_eq!(content["state"], "done");
    assert_eq!(content["title"], "Iris");
    assert_eq!(content["message"], "The release notes are done.");
    // Released phones know no other word for it.
    assert_eq!(content["bot"]["category"], "delivery");

    // Once for a turn: not again, and nothing when it is read.
    changed.notify_one();
    assert_eq!(settled().await, 1);
    show(Vec::new());
    assert_eq!(settled().await, 1);

    shutdown.cancel();
    let _ = running.await;
    inbox.close().await;
    http.stop();
    let _ = fs::remove_dir_all(&root);
}

#[tokio::test]
async fn service_push_gateway_sync_send_live_activity_and_revocation_cleanup() {
    let root = temp_dir("sigo-notif-gw");
    let state_dir = root.join("state");
    fs::create_dir_all(&state_dir).unwrap();
    let env_id = "env-gw-1";
    let device = device_id('b');
    let access = Arc::new(FakeAccess::new());
    access.add_trusted(device.clone());

    let t0 = now_ms();
    let clock_impl = Arc::new(FakeClock::new(UnixMs(i64::try_from(t0).unwrap())));
    let clock: Arc<dyn Clock> = Arc::<FakeClock>::clone(&clock_impl);
    let tasks = TaskTracker::new();
    let inbox = FakeInbox::new(&state_dir, tasks.clone(), Arc::clone(&clock), 60_000);
    let terminal = Arc::new(FakeTerminal::new());
    let link = Arc::new(FakeLink::new());

    let http = MockHttp::start(Arc::new(|req| {
        if req.path.ends_with("/send") {
            (
                200,
                json!({ "data": { "status": "ok", "id": "gw-tkt-1" } }).to_string(),
            )
        } else if req.path.ends_with("/receipts") {
            (
                200,
                json!({ "data": { "gw-tkt-1": { "status": "ok" } } }).to_string(),
            )
        } else {
            (200, json!({ "ok": true }).to_string())
        }
    }))
    .await;
    link.set_linked(env_id, http.origin.as_str());

    let manager = NotificationsManager::new(
        Config::new(&state_dir, tasks.clone())
            .with_clock(Arc::clone(&clock))
            .with_transport_config(PushTransportConfig {
                expo_origin: Url::parse("https://exp.host").unwrap(),
                expo_access_token: None,
                direct_expo: false,
            }),
        Arc::new(inbox.clone()),
        Arc::<FakeAccess>::clone(&access),
        Arc::<FakeTerminal>::clone(&terminal),
        link,
    );
    let shutdown_tx = CancellationToken::new();
    let shutdown_rx = shutdown_tx.clone();
    let notif_task = manager.spawn_loop(shutdown_rx);

    inbox.emit(
        make_terminal(
            "t1",
            "working",
            1,
            t0.saturating_sub(10_000),
            t0,
            Some("gw-agent"),
            None,
        ),
        ProjectionOrigin::Snapshot,
    );

    let key_b64 = STANDARD.encode([3u8; 32]);
    let la_key_b64 = STANDARD.encode([4u8; 32]);
    let reg_id = Uuid::new_v4().to_string();
    let inst_id = Uuid::new_v4().to_string();
    manager
        .register_push(
            &device,
            &PushRegistrationInput {
                registration: reg_id.parse().unwrap(),
                encryption_key: key_b64.into(),
                token: "ExpoPushToken[gw-token]".to_owned().into(),
                platform: PushPlatform::Ios,
                done_only_when_away: true,
                live_activity: Some(LiveActivityKeyInput {
                    installation: inst_id.parse().unwrap(),
                    display_key: la_key_b64.into(),
                }),
                gateway_credential: None,
            },
        )
        .unwrap();

    // Expect signed PUT registration & PUT live-activity to Service gateway.
    wait_for(Duration::from_secs(5), || {
        let g = http.recorded.lock().unwrap();
        g.iter().any(|r| {
            r.method == "PUT"
                && r.path
                    == format!(
                        "/v1/push/environments/{env_id}/registrations/{}",
                        device.as_str()
                    )
        }) && g.iter().any(|r| {
            r.method == "PUT" && r.path == format!("/v1/push/environments/{env_id}/live-activity")
        })
    })
    .await;
    {
        let g = http.recorded.lock().unwrap();
        let reg_req = g
            .iter()
            .find(|r| r.path.contains("/registrations/"))
            .unwrap();
        assert!(
            reg_req
                .auth
                .as_deref()
                .is_some_and(|a| a.starts_with("Sigo-Environment "))
        );
        let la_req = g
            .iter()
            .find(|r| r.path.ends_with("/live-activity"))
            .unwrap();
        let body: Value = serde_json::from_str(&la_req.body).unwrap();
        assert_eq!(body["counts"]["working"], 1);
    }

    // Trigger blocked event -> expect signed POST /send without `to` field.
    inbox.emit(
        make_terminal(
            "t1",
            "blocked",
            1,
            t0.saturating_sub(10_000),
            t0,
            Some("gw-agent"),
            Some("Proceed?"),
        ),
        ProjectionOrigin::Event,
    );
    wait_for(Duration::from_secs(5), || {
        http.recorded
            .lock()
            .unwrap()
            .iter()
            .any(|r| r.method == "POST" && r.path == format!("/v1/push/environments/{env_id}/send"))
    })
    .await;
    {
        let g = http.recorded.lock().unwrap();
        let send_req = g.iter().find(|r| r.path.ends_with("/send")).unwrap();
        let body: Value = serde_json::from_str(&send_req.body).unwrap();
        assert_eq!(body["device"], device.as_str());
        assert!(body["message"].get("to").is_none());
    }

    // Revoking the device emits DeviceRevoked: delete its registration and gateway row.
    access.revoke(&device);
    wait_for(Duration::from_secs(5), || {
        http.recorded.lock().unwrap().iter().any(|r| {
            r.method == "DELETE"
                && r.path
                    == format!(
                        "/v1/push/environments/{env_id}/registrations/{}",
                        device.as_str()
                    )
        })
    })
    .await;
    wait_for(Duration::from_secs(5), || {
        !notifications_has_registration(&state_dir, &device)
    })
    .await;

    shutdown_tx.cancel();
    let _ = notif_task.await;
    inbox.close().await;
    http.stop();
    let _ = fs::remove_dir_all(&root);
}

#[tokio::test]
async fn a_projection_without_registrations_reads_the_link_only_for_live_activity() {
    use std::sync::atomic::Ordering;

    let dir = temp_dir("sigo-notif-reads");
    fs::write(dir.join("notifications.sqlite"), []).unwrap();
    let tasks = TaskTracker::new();
    let clock = Arc::new(FakeClock::new(UnixMs(1000)));
    let inbox = FakeInbox::new(&dir, tasks.clone(), clock, 250);
    let link = Arc::new(FakeLink::new());
    inbox.emit(
        make_terminal("t1", "working", 1, 1, 1, None, None),
        ProjectionOrigin::Event,
    );
    let manager = NotificationsManager::new(
        Config::new(&dir, tasks).with_transport_config(PushTransportConfig {
            direct_expo: false,
            ..PushTransportConfig::from_env()
        }),
        Arc::new(inbox.clone()),
        Arc::new(FakeAccess::new()),
        Arc::new(FakeTerminal::new()),
        Arc::<FakeLink>::clone(&link),
    );
    let shutdown = CancellationToken::new();
    let task = manager.spawn_loop(shutdown.clone());
    wait_for(Duration::from_secs(2), || {
        link.reads.load(Ordering::Relaxed) != 0
    })
    .await;
    shutdown.cancel();
    task.await.unwrap();
    inbox.close().await;
    fs::remove_dir_all(dir).unwrap();
    assert_eq!(link.reads.load(Ordering::Relaxed), 1);
}
