//! Black-box tests for the Runtime `runtime-state.pb` snapshot publisher and incremental
//! `RuntimeInternalService/WatchRuntimeState` push stream (ADR-0082 section 2).

use std::fs;
use std::os::unix::fs::PermissionsExt as _;
use std::time::{Duration, Instant};

use sigo_channel::session::{MuxSession, SessionOptions, SessionRole};
use sigo_protocol::bots::v1::{
    BotAvatar, BotsServiceClient, CreateBotRequest, CreateBotTaskRequest, DeleteBotRequest,
    UpdateBotTaskRequest,
};
use sigo_protocol::routines::v1::{
    CreateRoutineRequest, RoutineTriggerInput, RoutinesServiceClient, ScheduleTrigger,
    routine_trigger_input::Trigger as RoutineTriggerInputOneof,
};
use sigo_protocol::runtime::v1::{
    DrainRequest, RuntimeInternalServiceClient, WakeRequest, WakeSource, WatchRuntimeStateRequest,
};
use sigo_protocol::runtime_state::{read_runtime_state, runtime_state_path};
use sigo_rpc::generated::Message;
use sigo_rpc::{RpcCallOptions, RpcClient};
use sigo_runtime::{RuntimeHostConfig, RuntimeLifecycle, serve_runtime_unix_stream_with_lifecycle};
use tokio::net::UnixStream;
use uuid::Uuid;

async fn wait_for_bot_in_snapshot(state_dir: &std::path::Path, bot_id: &str) {
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        if let Ok(Some(snapshot)) = read_runtime_state(state_dir)
            && snapshot.bots.iter().any(|bot| bot.id == bot_id)
        {
            return;
        }
        assert!(
            Instant::now() < deadline,
            "runtime-state.pb never contained bot {bot_id}"
        );
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

#[tokio::test]
async fn runtime_publishes_owner_only_snapshot_and_pushes_incremental_updates() {
    let state_dir =
        std::env::temp_dir().join(format!("sigo-runtime-state-snap-{}", Uuid::new_v4()));
    sigo_store::ensure_private_dir(&state_dir).unwrap();
    let (server_sock, client_sock) = UnixStream::pair().unwrap();
    let lifecycle = RuntimeLifecycle::new();
    let server_task = tokio::spawn(serve_runtime_unix_stream_with_lifecycle(
        server_sock,
        RuntimeHostConfig {
            state_dir: state_dir.clone(),
            environment_id: "env-runtime-state".parse().unwrap(),
            environment_name: Some("State Test".to_owned()),
        },
        lifecycle.clone(),
    ));

    let client_session = MuxSession::open_local_unix(
        client_sock,
        SessionRole::Initiator,
        SessionOptions::default(),
    )
    .unwrap();
    let rpc = RpcClient::new(client_session.clone());
    let internal = RuntimeInternalServiceClient::new(rpc.clone());
    let bots = BotsServiceClient::new(rpc.clone());
    let routines = RoutinesServiceClient::new(rpc);

    // Initial empty state has no runtime-state.pb file.
    let mut updates = internal
        .watch_runtime_state(&WatchRuntimeStateRequest {}, RpcCallOptions::default())
        .await
        .unwrap();
    let initial = updates.recv().await.unwrap().expect("initial state update");
    // A full update includes explicit false flags and empty lists, even on a fresh Computer.
    assert_eq!(
        initial.encode_to_vec(),
        b"\x08\x01\x10\x00\x18\x00\x22\x00\x2a\x00\x32\x00\x3a\x00\x42\x00\x4a\x00\x50\x00"
    );
    assert!(!runtime_state_path(&state_dir).exists());

    // Creating a Bot writes the snapshot atomically, owner-only, and pushes an incremental update.
    let created = bots
        .create_bot(
            &CreateBotRequest {
                name: "Sentinel".to_owned(),
                preset: "blank".to_owned(),
                avatar: Some(BotAvatar { seed: 5, tone: 2 }),
                responsibility: "Publish state.".to_owned(),
                runtime: "local".to_owned(),
                agent_driver: "claude-code".to_owned(),
                imports: None,
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    let bot_id = created.bot.expect("bot").id;

    wait_for_bot_in_snapshot(&state_dir, &bot_id).await;
    let path = runtime_state_path(&state_dir);
    assert_eq!(
        fs::metadata(&path).unwrap().permissions().mode() & 0o777,
        0o600
    );
    // The file carries the time of the store it was computed from, never a later one.
    let modified = |name: &str| {
        fs::metadata(state_dir.join(name))
            .unwrap()
            .modified()
            .unwrap()
    };
    let store = modified("bots.sqlite").max(modified("bots.sqlite-wal"));
    assert!(fs::metadata(&path).unwrap().modified().unwrap() <= store);
    let snapshot = read_runtime_state(&state_dir)
        .unwrap()
        .expect("snapshot present");
    assert!(snapshot.has_configured_work);
    assert!(!snapshot.demand.unwrap().wake_now);
    assert_eq!(snapshot.bots[0].name, "Sentinel");

    let pushed = tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            let update = updates.recv().await.unwrap().expect("state update");
            if update
                .bots
                .as_ref()
                .is_some_and(|list| list.items.iter().any(|bot| bot.id == bot_id))
            {
                return update;
            }
        }
    })
    .await
    .expect("pushed bot update");
    assert!(pushed.revision >= 2);
    assert!(pushed.bots.is_some());
    assert!(pushed.push_alerts.is_none());

    // Tasks feed Live Activity and Routines feed demand/next-wake in the snapshot.
    let task = bots
        .create_bot_task(
            &CreateBotTaskRequest {
                bot_id: bot_id.clone(),
                title: "Review billing patch".to_owned(),
                source: "manual".to_owned(),
                acceptance_criteria: Vec::new(),
                has_start_session: true,
                start_session: false,
                command: String::new(),
                cwd: String::new(),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    let task_json: serde_json::Value = serde_json::from_str(&task.task_json).unwrap();
    let task_id = task_json["id"].as_str().expect("task id").to_owned();
    bots.update_bot_task(
        &UpdateBotTaskRequest {
            bot_id: bot_id.clone(),
            task_id,
            action: "set_status".to_owned(),
            status: "needs_you".to_owned(),
            has_criteria: false,
            criteria_json: Vec::new(),
        },
        RpcCallOptions::default(),
    )
    .await
    .unwrap();
    let created_routine = routines
        .create_routine(
            &CreateRoutineRequest {
                bot_id: bot_id.clone(),
                name: "Nightly Audit".to_owned(),
                instructions: "Check billing anomalies.".to_owned(),
                trigger: Some(RoutineTriggerInput {
                    trigger: Some(RoutineTriggerInputOneof::Schedule(ScheduleTrigger {
                        schedule_kind: "interval".to_owned(),
                        has_interval_ms: true,
                        interval_ms: 3_600_000,
                        cron: String::new(),
                        timezone: String::new(),
                    })),
                }),
                model_slot: "routineCheap".to_owned(),
                has_enabled: false,
                enabled: true,
                has_cooldown_ms: false,
                cooldown_ms: 0,
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert_eq!(created_routine.routine.unwrap().name, "Nightly Audit");

    let deadline = Instant::now() + Duration::from_secs(5);
    let mut saw_live = false;
    let mut saw_routine = false;
    while Instant::now() < deadline && !(saw_live && saw_routine) {
        if let Ok(Some(snapshot)) = read_runtime_state(&state_dir) {
            let live = snapshot.live_activity.unwrap_or_default();
            if live.waiting >= 1 {
                saw_live = true;
            }
            if !snapshot.routines.is_empty()
                && snapshot
                    .demand
                    .as_ref()
                    .and_then(|demand| demand.next_wake_at_ms)
                    .is_some()
            {
                saw_routine = true;
            }
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(
        saw_live,
        "snapshot live activity must reflect needs_you task"
    );
    assert!(saw_routine, "snapshot must list routine and next wake time");

    // Wake keeps the snapshot demand up to date.
    let wake = internal
        .wake(
            &WakeRequest {
                source: WakeSource::Request as i32,
                detail: None,
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert!(wake.accepted);

    // Drain persists the final snapshot before the Runtime shell exits.
    let drain = internal
        .drain(&DrainRequest {}, RpcCallOptions::default())
        .await
        .unwrap();
    assert!(drain.drained);
    tokio::time::timeout(Duration::from_secs(5), server_task)
        .await
        .expect("runtime exits after Drain")
        .unwrap()
        .unwrap();
    let drained = read_runtime_state(&state_dir)
        .unwrap()
        .expect("snapshot exists after Drain");
    assert!(drained.bots.iter().any(|bot| bot.id == bot_id));

    client_session.close("test done");
    let _ = fs::remove_dir_all(&state_dir);
}

#[tokio::test]
async fn empty_runtime_drain_leaves_no_snapshot_file() {
    let state_dir =
        std::env::temp_dir().join(format!("sigo-runtime-state-empty-{}", Uuid::new_v4()));
    sigo_store::ensure_private_dir(&state_dir).unwrap();
    let (server_sock, client_sock) = UnixStream::pair().unwrap();
    let server_task = tokio::spawn(sigo_runtime::serve_runtime_unix_stream(
        server_sock,
        RuntimeHostConfig {
            state_dir: state_dir.clone(),
            environment_id: "env-empty-state".parse().unwrap(),
            environment_name: None,
        },
    ));
    let client_session = MuxSession::open_local_unix(
        client_sock,
        SessionRole::Initiator,
        SessionOptions::default(),
    )
    .unwrap();
    let rpc = RpcClient::new(client_session.clone());
    let internal = RuntimeInternalServiceClient::new(rpc);
    let drain = internal
        .drain(&DrainRequest {}, RpcCallOptions::default())
        .await
        .unwrap();
    assert!(drain.drained);
    tokio::time::timeout(Duration::from_secs(5), server_task)
        .await
        .expect("runtime exits after Drain")
        .unwrap()
        .unwrap();
    assert!(!runtime_state_path(&state_dir).exists());
    client_session.close("test done");
    let _ = fs::remove_dir_all(&state_dir);
}

#[tokio::test]
async fn deleting_last_bot_removes_snapshot_file() {
    let state_dir = std::env::temp_dir().join(format!("sigo-runtime-state-del-{}", Uuid::new_v4()));
    sigo_store::ensure_private_dir(&state_dir).unwrap();
    let (server_sock, client_sock) = UnixStream::pair().unwrap();
    let server_task = tokio::spawn(sigo_runtime::serve_runtime_unix_stream(
        server_sock,
        RuntimeHostConfig {
            state_dir: state_dir.clone(),
            environment_id: "env-del-state".parse().unwrap(),
            environment_name: None,
        },
    ));
    let client_session = MuxSession::open_local_unix(
        client_sock,
        SessionRole::Initiator,
        SessionOptions::default(),
    )
    .unwrap();
    let rpc = RpcClient::new(client_session.clone());
    let internal = RuntimeInternalServiceClient::new(rpc.clone());
    let bots = BotsServiceClient::new(rpc);
    let created = bots
        .create_bot(
            &CreateBotRequest {
                name: "Temp".to_owned(),
                preset: "blank".to_owned(),
                avatar: Some(BotAvatar { seed: 1, tone: 1 }),
                responsibility: String::new(),
                runtime: "local".to_owned(),
                agent_driver: "claude-code".to_owned(),
                imports: None,
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    let bot_id = created.bot.expect("bot").id;
    wait_for_bot_in_snapshot(&state_dir, &bot_id).await;
    assert!(runtime_state_path(&state_dir).exists());

    bots.delete_bot(
        &DeleteBotRequest {
            bot_id: bot_id.clone(),
        },
        RpcCallOptions::default(),
    )
    .await
    .unwrap();

    let deadline = Instant::now() + Duration::from_secs(5);
    while runtime_state_path(&state_dir).exists() {
        assert!(Instant::now() < deadline, "snapshot file should be removed");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    let _ = internal
        .drain(&DrainRequest {}, RpcCallOptions::default())
        .await;
    tokio::time::timeout(Duration::from_secs(5), server_task)
        .await
        .expect("runtime exits after Drain")
        .unwrap()
        .unwrap();
    client_session.close("test done");
    let _ = fs::remove_dir_all(&state_dir);
}
