use super::*;
use sigo_protocol::routines::v1::{
    CreateRoutineRequest, GetRoutineRequest, RoutineTriggerInput, RoutinesServiceClient,
    RunRoutineNowRequest, ScheduleTrigger, routine_hit::State, routine_trigger_input::Trigger,
};

const RECORDED: &str = "routine_before_admission";
const RUNNING: &str = "routine_before_report";

#[tokio::test]
async fn sigkill_after_recording_a_hit_recovers_one_report() {
    crash_routine(RECORDED, 1).await;
}

#[tokio::test]
async fn sigkill_during_a_routine_recovers_one_report_then_idles() {
    crash_routine(RUNNING, 1).await;
}

#[tokio::test]
async fn sigkill_three_times_fails_the_same_hit_and_stops() {
    crash_routine(RUNNING, 3).await;
}

async fn crash_routine(stage: &'static str, kills: usize) {
    let root = temp_dir("sigo-kill-hit");
    let _cleanup = crate::isolated_hc::TempDirGuard(root.clone());
    let state = root.join("state");
    ensure_private_dir(&state).unwrap();
    install_fake_codex(
        &root,
        r#"#!/bin/sh
if [ "$1" = "--version" ]; then echo "codex 0.99.0"; exit 0; fi
if [ "$1" = "login" ]; then exit 0; fi
cat >/dev/null
echo '{"type":"item.completed","item":{"type":"agent_message","text":"One digest"}}'
echo '{"type":"turn.completed","usage":{"input_tokens":1,"output_tokens":1}}'
"#,
    );
    let core = std::env::var_os("SIGO_TEST_HC")
        .filter(|hc| !hc.is_empty())
        .map(|hc| crate::isolated_hc::start_isolated_hc(Path::new(&hc), &root.join("core")));
    let absent = root.join("absent.sock");
    let socket = core.as_ref().map_or(&absent, |(_, socket)| {
        assert!(socket.exists(), "Missing isolated core socket");
        socket
    });
    let daemon = SpawnedDaemon::start(
        &root,
        &state,
        socket,
        &[
            ("SIGO_RUNTIME_BARRIER_DIR", root.to_str().unwrap()),
            ("SIGO_RUNTIME_IDLE_MS", "600"),
        ],
    );
    let pid = daemon.pid;
    let result = tokio::spawn(exercise(state, pid, stage, kills)).await;
    daemon.stop();
    result.unwrap();
}

async fn exercise(state: PathBuf, daemon: u32, stage: &str, kills: usize) {
    let root = state.parent().unwrap();
    release_barrier(root, if stage == RECORDED { RUNNING } else { RECORDED });
    let client = CliDaemonClient::connect(&state, Duration::from_secs(5))
        .await
        .unwrap();
    let bot_id = setup_bot_with_codex(&client).await;
    let routines = RoutinesServiceClient::new(client.rpc().clone());
    let routine_id = routines
        .create_routine(
            &CreateRoutineRequest {
                bot_id,
                name: "Daily digest".into(),
                instructions: "Summarize the inbox".into(),
                trigger: Some(RoutineTriggerInput {
                    trigger: Some(Trigger::Schedule(ScheduleTrigger {
                        schedule_kind: "interval".into(),
                        has_interval_ms: true,
                        interval_ms: 3_600_000,
                        ..Default::default()
                    })),
                }),
                ..Default::default()
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap()
        .routine
        .unwrap()
        .id;
    let request = RunRoutineNowRequest {
        routine_id: routine_id.clone(),
        ..Default::default()
    };
    let run = tokio::spawn(async move {
        routines
            .run_routine_now(&request, RpcCallOptions::default())
            .await
    });
    for attempt in 1..=kills {
        let pid = wait_for_barrier_ready(root, stage).await;
        if stage == RUNNING && attempt == 1 {
            tokio::time::sleep(Duration::from_millis(1200)).await;
        }
        assert_eq!(runtime_child_pids(daemon), [pid]);
        fs::remove_file(root.join(format!("{stage}.ready"))).unwrap();
        sigkill_pid(pid);
        wait_for_runtime_exit(pid).await;
    }
    release_barrier(root, stage);
    let result = run.await.unwrap();
    if stage == RUNNING {
        assert!(result.unwrap().executed);
    }
    // No RPC should be needed to restart. Observe the recovered outcome after idle exit.
    let db = Connection::open(state.join("bots.sqlite")).unwrap();
    let deadline = Instant::now() + Duration::from_secs(20);
    loop {
        let ended: bool = db
            .query_row(
                "SELECT EXISTS (SELECT 1 FROM routine_hits WHERE finished_at IS NOT NULL)",
                [],
                |row| row.get(0),
            )
            .unwrap();
        if ended && runtime_child_pids(daemon).is_empty() {
            break;
        }
        assert!(Instant::now() < deadline, "Routine did not settle and idle");
        tokio::time::sleep(Duration::from_millis(80)).await;
    }
    let routines = RoutinesServiceClient::new(client.rpc().clone());
    let detail = routines
        .get_routine(&GetRoutineRequest { routine_id }, RpcCallOptions::default())
        .await
        .unwrap();
    assert_eq!(detail.hits.len(), 1);
    let hit = &detail.hits[0];
    match hit.state.as_ref().unwrap() {
        State::Reported(text) if kills < 3 => assert_eq!(text, "One digest"),
        State::Failed(failure) if kills == 3 => {
            assert!(failure.reason.contains("interrupted"));
            assert!(failure.next_step.contains("Start now"));
        }
        other => panic!("Unexpected outcome {other:?}"),
    }
    let counts: (i64, i64, i64) = db.query_row(
        "SELECT (SELECT count(*) FROM bot_conversations WHERE scope='routine'),
                (SELECT count(*) FROM bot_turns WHERE kind='routine'),
                (SELECT count(*) FROM bot_conversation_items WHERE conversation_id=?1 AND kind='assistant_message')",
        [&hit.conversation_id],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
    ).unwrap();
    assert_eq!(counts, (1, 1, i64::from(kills < 3)));
    client.close();
}
