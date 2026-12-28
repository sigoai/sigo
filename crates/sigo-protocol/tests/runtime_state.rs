use std::fs;
use std::os::unix::fs::PermissionsExt as _;

use sigo_protocol::runtime::v1::{
    RuntimeBot, RuntimeBotList, RuntimeBotPushAlert, RuntimeBotPushAlertList, RuntimeDemand,
    RuntimeLimitedPlan, RuntimeLiveActivity, RuntimeModelFacts, RuntimeStateSnapshot,
    RuntimeTerminalLoan, WatchRuntimeStateResponse,
};
use sigo_protocol::runtime_state::{
    RUNTIME_STATE_FILE, apply_runtime_state_update, diff_runtime_state, read_runtime_state,
    runtime_state_path, write_runtime_state,
};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

static NEXT_ID: AtomicU64 = AtomicU64::new(1);

fn temp_dir(prefix: &str) -> std::path::PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
    let dir = std::env::temp_dir().join(format!("{prefix}-{}-{nanos}-{id}", std::process::id()));
    fs::create_dir_all(&dir).unwrap();
    dir
}

fn sample_snapshot(revision: u64) -> RuntimeStateSnapshot {
    RuntimeStateSnapshot {
        revision,
        has_configured_work: true,
        has_webhook_endpoints: true,
        demand: Some(RuntimeDemand {
            wake_now: true,
            next_wake_at_ms: Some(1_234_567),
        }),
        bots: vec![RuntimeBot {
            id: "bot-1".to_owned(),
            name: "Iris".to_owned(),
            status: "active".to_owned(),
            notifications_muted: false,
        }],
        routines: Vec::new(),
        push_alerts: vec![RuntimeBotPushAlert {
            key: "bot:env:bot-1:c1".to_owned(),
            category: "guardrail".to_owned(),
            environment_id: "env".to_owned(),
            bot_id: "bot-1".to_owned(),
            bot_name: "Iris".to_owned(),
            card_id: "c1".to_owned(),
            card_version: 1,
            task_id: Some("t1".to_owned()),
            task_number: Some(2),
            title: "Iris".to_owned(),
            message: "#2 Merge main · Guardrail".to_owned(),
            tail: vec!["Approval required.".to_owned()],
            options: Vec::new(),
            created_at: 42,
            resolved: false,
            expires_at_ms: None,
        }],
        live_activity: Some(RuntimeLiveActivity {
            running: 1,
            waiting: 1,
            front_title: Some("Iris".to_owned()),
            front_message: Some("#2 Merge main".to_owned()),
            front_since: Some(42),
        }),
        degraded_connectors: Vec::new(),
        bot_turn_running: false,
        loans: Vec::new(),
        model_facts: None,
    }
}

#[test]
fn writes_owner_only_snapshot_and_reads_it_back() {
    let dir = temp_dir("sigo-runtime-state");
    let snapshot = sample_snapshot(7);
    write_runtime_state(&dir, &snapshot, None).unwrap();

    let path = runtime_state_path(&dir);
    assert_eq!(path.file_name().unwrap().to_str(), Some(RUNTIME_STATE_FILE));
    assert_eq!(
        fs::metadata(&path).unwrap().permissions().mode() & 0o777,
        0o600
    );

    let loaded = read_runtime_state(&dir).unwrap().expect("snapshot exists");
    assert_eq!(loaded, snapshot);
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn missing_or_empty_snapshot_removes_the_file() {
    let dir = temp_dir("sigo-runtime-state-empty");
    assert!(read_runtime_state(&dir).unwrap().is_none());

    write_runtime_state(&dir, &sample_snapshot(1), None).unwrap();
    assert!(runtime_state_path(&dir).exists());

    write_runtime_state(&dir, &RuntimeStateSnapshot::default(), None).unwrap();
    assert!(!runtime_state_path(&dir).exists());
    assert!(read_runtime_state(&dir).unwrap().is_none());
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn incremental_update_only_carries_changed_sections_and_reconstructs_next_snapshot() {
    let first = sample_snapshot(1);
    let mut second = first.clone();
    second.revision = 2;
    second.demand = Some(RuntimeDemand {
        wake_now: false,
        next_wake_at_ms: Some(9_999_999),
    });
    second.live_activity = Some(RuntimeLiveActivity {
        running: 0,
        waiting: 1,
        front_title: Some("Iris".to_owned()),
        front_message: Some("#2 Merge main".to_owned()),
        front_since: Some(42),
    });

    let update = diff_runtime_state(Some(&first), &second);
    assert_eq!(update.revision, 2);
    assert!(update.demand.is_some());
    assert!(update.live_activity.is_some());
    assert!(update.bots.is_none());
    assert!(update.push_alerts.is_none());

    let rebuilt = apply_runtime_state_update(&first, &update);
    assert_eq!(rebuilt, second);

    let full = diff_runtime_state(None, &first);
    assert_eq!(
        full.bots,
        Some(RuntimeBotList {
            items: first.bots.clone()
        })
    );
    assert_eq!(
        full.push_alerts,
        Some(RuntimeBotPushAlertList {
            items: first.push_alerts
        })
    );
}

#[test]
fn update_replaces_whole_list_sections() {
    let first = sample_snapshot(1);
    let mut update = WatchRuntimeStateResponse {
        revision: 3,
        bots: Some(RuntimeBotList { items: Vec::new() }),
        push_alerts: Some(RuntimeBotPushAlertList { items: Vec::new() }),
        demand: Some(RuntimeDemand {
            wake_now: false,
            next_wake_at_ms: None,
        }),
        ..Default::default()
    };
    let next = apply_runtime_state_update(&first, &update);
    assert_eq!(next.bots, Vec::<RuntimeBot>::new());
    assert_eq!(next.push_alerts, Vec::<RuntimeBotPushAlert>::new());
    assert_eq!(next.revision, 3);
    assert_eq!(
        next.demand,
        Some(RuntimeDemand {
            wake_now: false,
            next_wake_at_ms: None,
        })
    );

    update.revision = 4;
    update.bots = Some(RuntimeBotList {
        items: vec![RuntimeBot {
            id: "bot-2".to_owned(),
            name: "Nova".to_owned(),
            status: "paused".to_owned(),
            notifications_muted: true,
        }],
    });
    let next = apply_runtime_state_update(&next, &update);
    assert_eq!(next.bots.len(), 1);
    assert_eq!(next.bots[0].id, "bot-2");
}

#[test]
fn a_running_bot_turn_reaches_the_watcher_but_never_the_file() {
    let idle = sample_snapshot(1);
    let mut busy = sample_snapshot(2);
    busy.bot_turn_running = true;

    let started = diff_runtime_state(Some(&idle), &busy);
    assert_eq!(started.bot_turn_running, Some(true));
    assert!(apply_runtime_state_update(&idle, &started).bot_turn_running);
    let ended = diff_runtime_state(Some(&busy), &idle);
    assert_eq!(ended.bot_turn_running, Some(false));
    assert!(!apply_runtime_state_update(&busy, &ended).bot_turn_running);
    assert_eq!(diff_runtime_state(None, &busy).bot_turn_running, Some(true));

    let dir = temp_dir("sigo-runtime-state-turn");
    write_runtime_state(&dir, &busy, None).unwrap();
    assert!(!read_runtime_state(&dir).unwrap().unwrap().bot_turn_running);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn a_loan_alone_is_kept_and_its_end_reaches_the_host_daemon() {
    let none = RuntimeStateSnapshot::default();
    let lent = RuntimeStateSnapshot {
        loans: vec![RuntimeTerminalLoan {
            core_id: "core".to_owned(),
            terminal_id: "term".to_owned(),
            assignee: Some(sigo_protocol::terminals::v1::LocalTaskAssignee::bot(
                "bot-1".to_owned(),
                "Iris".to_owned(),
            )),
            bot_answers: true,
            ..RuntimeTerminalLoan::default()
        }],
        ..RuntimeStateSnapshot::default()
    };
    let begun = diff_runtime_state(Some(&none), &lent);
    assert_eq!(apply_runtime_state_update(&none, &begun), lent);
    let ended = diff_runtime_state(Some(&lent), &none);
    assert_eq!(ended.loans.as_ref().map(|list| list.items.len()), Some(0));
    assert_eq!(apply_runtime_state_update(&lent, &ended), none);
    assert_eq!(diff_runtime_state(Some(&lent), &lent).loans, None);

    let dir = temp_dir("sigo-runtime-state-loan");
    write_runtime_state(&dir, &lent, None).unwrap();
    assert_eq!(read_runtime_state(&dir).unwrap(), Some(lent));
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn model_facts_travel_when_they_change_and_can_be_taken_back() {
    let plain = sample_snapshot(1);
    let mut limited = sample_snapshot(2);
    limited.model_facts = Some(RuntimeModelFacts {
        limited_plans: vec![RuntimeLimitedPlan {
            coding_plan: "codex".to_owned(),
            resets_at: Some(99),
        }],
        key_ready: true,
    });
    assert_eq!(diff_runtime_state(Some(&plain), &plain).model_facts, None);
    let update = diff_runtime_state(Some(&plain), &limited);
    let mut known = plain;
    known = apply_runtime_state_update(&known, &update);
    assert_eq!(known.model_facts, limited.model_facts);

    let freed = sample_snapshot(3);
    known = apply_runtime_state_update(&known, &diff_runtime_state(Some(&limited), &freed));
    assert_eq!(known.model_facts, Some(RuntimeModelFacts::default()));
}
