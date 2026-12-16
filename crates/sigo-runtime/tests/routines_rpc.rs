//! End-to-end integration tests for `sigo.routines.v1.RoutinesService`, scheduled wake ticks,
//! condition baselines, sealed webhook ingestion, HMAC verification, and cross-restart
//! deduplication over a real `MuxSession` Unix socketpair.

use std::collections::BTreeMap;
use std::fs;
use std::path::Path;
use std::process::Command as StdCommand;
use std::time::{SystemTime, UNIX_EPOCH};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64_STD;
use sigo_channel::error::RpcError;
use sigo_channel::rpc::{RpcClient, StatusCode};
use sigo_channel::session::{MuxSession, SessionOptions, SessionRole};
use sigo_protocol::bots::v1::{BotAvatar, CreateBotRequest, CreateBotResponse};
use sigo_protocol::routines::v1::{
    CheckConditionsRequest, CheckConditionsResponse, ClaimProposalWebhookUrlRequest,
    ClaimProposalWebhookUrlResponse, ConditionSource, ConditionTrigger, CreateRoutineRequest,
    CreateRoutineResponse, DeleteRoutineRequest, DeleteRoutineResponse, GetRoutineRequest,
    GetRoutineResponse, IngestSealedWebhookRequest, IngestSealedWebhookResponse,
    ListRoutinesRequest, ListRoutinesResponse, RoutineTriggerInput, RunRoutineNowRequest,
    RunRoutineNowResponse, ScheduleTrigger, SealedWebhookBox, SealedWebhookDelivery,
    SetBotRoutineMuteRequest, SetBotRoutineMuteResponse, ToggleRoutineRequest,
    ToggleRoutineResponse, UpdateRoutineRequest, UpdateRoutineResponse, WebhookTriggerInput,
    routine_trigger::Trigger as TriggerOneof, routine_trigger_input::Trigger as TriggerInputOneof,
};
use sigo_protocol::{
    DOMAIN_CODE_ROUTINE_NOT_FOUND, DOMAIN_CODE_VERSION_CONFLICT, METHOD_BOTS_CREATE,
    METHOD_ROUTINES_CHECK_CONDITIONS, METHOD_ROUTINES_CLAIM_PROPOSAL_URL, METHOD_ROUTINES_CREATE,
    METHOD_ROUTINES_DELETE, METHOD_ROUTINES_GET, METHOD_ROUTINES_INGEST_WEBHOOK,
    METHOD_ROUTINES_LIST, METHOD_ROUTINES_RUN_NOW, METHOD_ROUTINES_SET_MUTE,
    METHOD_ROUTINES_TOGGLE, METHOD_ROUTINES_UPDATE, METHOD_RUNTIME_INTERNAL_DRAIN,
    METHOD_RUNTIME_INTERNAL_IDLE_CHECK, METHOD_RUNTIME_INTERNAL_WAKE,
};
use sigo_runtime::routines::crypto::{WebhookPlaintextEnvelope, seal_webhook_payload};
use sigo_runtime::{
    BotStore, RuntimeDrainResponse, RuntimeHostConfig, RuntimeIdleCheckResponse,
    RuntimeWakeRequest, RuntimeWakeResponse, RuntimeWakeSource, serve_runtime_unix_stream,
};
use tokio::net::UnixStream;
use uuid::Uuid;

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64
}

fn create_temp_git_repo(dir: &Path) {
    fs::create_dir_all(dir).unwrap();
    for args in [
        &["init", "-q"][..],
        &["config", "user.email", "test@sigo.sh"][..],
        &["config", "user.name", "Sigo Test"][..],
    ] {
        assert!(
            StdCommand::new("git")
                .args(args)
                .current_dir(dir)
                .status()
                .unwrap()
                .success()
        );
    }
    fs::write(dir.join("README.md"), "# test\n").unwrap();
    assert!(
        StdCommand::new("git")
            .args(["add", "README.md"])
            .current_dir(dir)
            .status()
            .unwrap()
            .success()
    );
    assert!(
        StdCommand::new("git")
            .args(["commit", "-q", "-m", "init"])
            .current_dir(dir)
            .status()
            .unwrap()
            .success()
    );
}

async fn start_runtime(
    state_dir: &Path,
) -> (
    RpcClient,
    MuxSession,
    tokio::task::JoinHandle<Result<(), sigo_runtime::RuntimeHostError>>,
) {
    let (server_sock, client_sock) = UnixStream::pair().unwrap();
    let server_task = tokio::spawn(serve_runtime_unix_stream(
        server_sock,
        RuntimeHostConfig {
            state_dir: state_dir.to_path_buf(),
            environment_id: "01234567-89ab-4cde-8012-3456789abcde".to_owned(),
            environment_name: Some("Test Mac".to_owned()),
        },
    ));
    let client_session = MuxSession::open_local_unix(
        client_sock,
        SessionRole::Initiator,
        SessionOptions::default(),
    )
    .unwrap();
    let rpc = RpcClient::new(client_session.clone());
    (rpc, client_session, server_task)
}

async fn drain_runtime(
    rpc: &RpcClient,
    session: MuxSession,
    task: tokio::task::JoinHandle<Result<(), sigo_runtime::RuntimeHostError>>,
) {
    let raw = rpc
        .unary_bytes(
            METHOD_RUNTIME_INTERNAL_DRAIN,
            Vec::new(),
            Default::default(),
        )
        .await
        .unwrap();
    let drained: RuntimeDrainResponse = serde_json::from_slice(&raw).unwrap();
    assert!(drained.drained);
    task.await.unwrap().unwrap();
    session.close("drained");
}

#[tokio::test]
async fn routines_crud_run_now_conditions_webhook_and_cross_restart_dedup() {
    let root = std::env::temp_dir().join(format!("sigo-routines-e2e-{}", Uuid::new_v4()));
    let state_dir = root.join("state");
    let repo_dir = root.join("repo");
    sigo_store::ensure_private_dir(&state_dir).unwrap();
    create_temp_git_repo(&repo_dir);

    let (rpc, session, task) = start_runtime(&state_dir).await;

    // 1. Create a Bot.
    let created_bot: CreateBotResponse = rpc
        .unary(
            METHOD_BOTS_CREATE,
            &CreateBotRequest {
                name: "Automator".to_owned(),
                preset: "blank".to_owned(),
                avatar: Some(BotAvatar { seed: 4, tone: 2 }),
                responsibility: "Run routines.".to_owned(),
                runtime: "local".to_owned(),
                agent_driver: "claude-code".to_owned(),
                imports: None,
            },
            Default::default(),
        )
        .await
        .unwrap();
    let bot_id = created_bot.bot.unwrap().id;

    // 2. Create a Webhook routine with HMAC secret and verify one-time URL is returned once.
    let created_wh: CreateRoutineResponse = rpc
        .unary(
            METHOD_ROUTINES_CREATE,
            &CreateRoutineRequest {
                bot_id: bot_id.clone(),
                name: "Deploy Hook".to_owned(),
                instructions: "Check deploy payload.".to_owned(),
                trigger: Some(RoutineTriggerInput {
                    trigger: Some(TriggerInputOneof::Webhook(WebhookTriggerInput {
                        hmac_header: "x-sigo-signature-256".to_owned(),
                        hmac_secret: "top-secret-hmac".to_owned(),
                        hmac_algorithm: "sha256".to_owned(),
                        url_origin: "https://hooks.example.test".to_owned(),
                    })),
                }),
                model_slot: "routineCheap".to_owned(),
                has_enabled: true,
                enabled: true,
                has_cooldown_ms: true,
                cooldown_ms: 0,
            },
            Default::default(),
        )
        .await
        .unwrap();
    assert!(
        created_wh
            .one_time_webhook_url
            .starts_with("https://hooks.example.test/wh/wh_")
    );
    let wh_routine = created_wh.routine.unwrap();
    let wh_id = wh_routine.id.clone();
    let route_id = match wh_routine
        .trigger
        .as_ref()
        .unwrap()
        .trigger
        .as_ref()
        .unwrap()
    {
        TriggerOneof::Webhook(w) => {
            assert!(w.has_hmac_secret);
            assert!(w.masked_url.ends_with("/wh/••••••••"));
            w.route_id.clone()
        }
        other => panic!("expected webhook trigger, got {other:?}"),
    };

    // 3. Matrix Section 8 gap: run-now records exact 1 output; local webhook/ingest records exact 1 output.
    let run_now: RunRoutineNowResponse = rpc
        .unary(
            METHOD_ROUTINES_RUN_NOW,
            &RunRoutineNowRequest {
                routine_id: wh_id.clone(),
                trigger_summary: "Manual smoke".to_owned(),
            },
            Default::default(),
        )
        .await
        .unwrap();
    assert!(run_now.executed);
    assert!(run_now.output.is_some());

    let detail1: GetRoutineResponse = rpc
        .unary(
            METHOD_ROUTINES_GET,
            &GetRoutineRequest {
                routine_id: wh_id.clone(),
            },
            Default::default(),
        )
        .await
        .unwrap();
    assert_eq!(detail1.outputs.len(), 1);

    // Read ingress public key from bots.sqlite to seal a genuine X25519 delivery.
    let ingress_pub: String = {
        let bs = BotStore::open_in_state_dir(&state_dir).unwrap();
        let pub_key: String = bs
            .sqlite()
            .read(|conn| {
                Ok(conn.query_row(
                    "SELECT ingress_public_key FROM routine_webhook_endpoints WHERE route_id = ?1",
                    [&route_id],
                    |r| r.get(0),
                )?)
            })
            .unwrap();
        bs.close();
        pub_key
    };

    let body_bytes = br#"{"deploy":"v1.2.3"}"#;
    let hmac_key = aws_lc_rs::hmac::Key::new(aws_lc_rs::hmac::HMAC_SHA256, b"top-secret-hmac");
    let tag = aws_lc_rs::hmac::sign(&hmac_key, body_bytes);
    let hex_sig: String = tag.as_ref().iter().map(|b| format!("{b:02x}")).collect();

    let mut bad_headers = BTreeMap::new();
    bad_headers.insert(
        "x-sigo-signature-256".to_owned(),
        "sha256=0000000000000000000000000000000000000000000000000000000000000000".to_owned(),
    );
    let bad_box = seal_webhook_payload(
        &ingress_pub,
        &route_id,
        &WebhookPlaintextEnvelope {
            method: "POST".to_owned(),
            path: "/wh/test".to_owned(),
            query: String::new(),
            headers: bad_headers,
            body_base64: BASE64_STD.encode(body_bytes),
            received_at: now_ms(),
        },
    )
    .unwrap();
    let rejected: IngestSealedWebhookResponse = rpc
        .unary(
            METHOD_ROUTINES_INGEST_WEBHOOK,
            &IngestSealedWebhookRequest {
                delivery: Some(SealedWebhookDelivery {
                    delivery_id: Uuid::new_v4().to_string(),
                    route_id: route_id.clone(),
                    bot_id: bot_id.clone(),
                    received_at: now_ms(),
                    r#box: Some(SealedWebhookBox {
                        version: bad_box.version,
                        epk: bad_box.epk,
                        ciphertext: bad_box.ciphertext,
                    }),
                }),
            },
            Default::default(),
        )
        .await
        .unwrap();
    assert_eq!(rejected.outcome, "rejected_hmac");
    assert!(rejected.ack);

    let mut good_headers = BTreeMap::new();
    good_headers.insert(
        "x-sigo-signature-256".to_owned(),
        format!("sha256={hex_sig}"),
    );
    good_headers.insert("x-github-delivery".to_owned(), "gh-dedup-42".to_owned());
    let good_box = seal_webhook_payload(
        &ingress_pub,
        &route_id,
        &WebhookPlaintextEnvelope {
            method: "POST".to_owned(),
            path: "/wh/test".to_owned(),
            query: String::new(),
            headers: good_headers.clone(),
            body_base64: BASE64_STD.encode(body_bytes),
            received_at: now_ms(),
        },
    )
    .unwrap();
    let ingested: IngestSealedWebhookResponse = rpc
        .unary(
            METHOD_ROUTINES_INGEST_WEBHOOK,
            &IngestSealedWebhookRequest {
                delivery: Some(SealedWebhookDelivery {
                    delivery_id: Uuid::new_v4().to_string(),
                    route_id: route_id.clone(),
                    bot_id: bot_id.clone(),
                    received_at: now_ms(),
                    r#box: Some(SealedWebhookBox {
                        version: good_box.version,
                        epk: good_box.epk.clone(),
                        ciphertext: good_box.ciphertext.clone(),
                    }),
                }),
            },
            Default::default(),
        )
        .await
        .unwrap();
    assert_eq!(ingested.outcome, "processed");
    assert!(ingested.ack);

    let detail2: GetRoutineResponse = rpc
        .unary(
            METHOD_ROUTINES_GET,
            &GetRoutineRequest {
                routine_id: wh_id.clone(),
            },
            Default::default(),
        )
        .await
        .unwrap();
    assert_eq!(detail2.outputs.len(), 2);

    // 4. Create Condition routine, arm baseline, and test Update CAS + Mute + ClaimProposalUrl.
    let created_cond: CreateRoutineResponse = rpc
        .unary(
            METHOD_ROUTINES_CREATE,
            &CreateRoutineRequest {
                bot_id: bot_id.clone(),
                name: "Dirty Watch".to_owned(),
                instructions: "Alert on dirty repo.".to_owned(),
                trigger: Some(RoutineTriggerInput {
                    trigger: Some(TriggerInputOneof::Condition(ConditionTrigger {
                        source: Some(ConditionSource {
                            source_kind: "repository".to_owned(),
                            repo_path: repo_dir.to_string_lossy().into_owned(),
                            metric: "dirty_files".to_owned(),
                            connection_id: String::new(),
                            tool_name: String::new(),
                            args_json: String::new(),
                        }),
                        operator: "gte".to_owned(),
                        has_threshold: true,
                        threshold: 1.0,
                        has_rearm_threshold: false,
                        rearm_threshold: 0.0,
                        poll_interval_ms: 1_000,
                    })),
                }),
                model_slot: "routineCheap".to_owned(),
                has_enabled: true,
                enabled: true,
                has_cooldown_ms: false,
                cooldown_ms: 0,
            },
            Default::default(),
        )
        .await
        .unwrap();
    let cond_id = created_cond.routine.unwrap().id;

    let arm: CheckConditionsResponse = rpc
        .unary(
            METHOD_ROUTINES_CHECK_CONDITIONS,
            &CheckConditionsRequest {
                bot_id: String::new(),
                routine_id: cond_id.clone(),
                force: true,
            },
            Default::default(),
        )
        .await
        .unwrap();
    assert_eq!(arm.checked.len(), 1);
    assert_eq!(arm.checked[0].state, "armed");
    assert!(!arm.checked[0].fired);

    // CAS version conflict returns FailedPrecondition + version_conflict.
    let conflict = rpc
        .unary::<UpdateRoutineRequest, UpdateRoutineResponse>(
            METHOD_ROUTINES_UPDATE,
            &UpdateRoutineRequest {
                routine_id: cond_id.clone(),
                has_expected_version: true,
                expected_version: 99,
                has_name: true,
                name: "Stale Name".to_owned(),
                ..Default::default()
            },
            Default::default(),
        )
        .await
        .unwrap_err();
    match conflict {
        RpcError::Status {
            status,
            domain_code,
            ..
        } => {
            assert_eq!(status, StatusCode::FailedPrecondition as i32);
            assert_eq!(domain_code, DOMAIN_CODE_VERSION_CONFLICT);
        }
        other => panic!("expected version_conflict, got {other:?}"),
    }

    // Mute + List + ClaimProposalUrl.
    let muted: SetBotRoutineMuteResponse = rpc
        .unary(
            METHOD_ROUTINES_SET_MUTE,
            &SetBotRoutineMuteRequest {
                bot_id: bot_id.clone(),
                muted: true,
            },
            Default::default(),
        )
        .await
        .unwrap();
    assert!(muted.notifications_muted);

    let listed: ListRoutinesResponse = rpc
        .unary(
            METHOD_ROUTINES_LIST,
            &ListRoutinesRequest {
                bot_id: bot_id.clone(),
            },
            Default::default(),
        )
        .await
        .unwrap();
    assert_eq!(listed.routines.len(), 2);
    assert!(listed.notifications_muted);
    assert!(listed.has_next_scheduled_wake_at);

    let claimed: ClaimProposalWebhookUrlResponse = rpc
        .unary(
            METHOD_ROUTINES_CLAIM_PROPOSAL_URL,
            &ClaimProposalWebhookUrlRequest {
                card_id: "card-nonexistent".to_owned(),
            },
            Default::default(),
        )
        .await
        .unwrap();
    assert!(!claimed.has_one_time_webhook_url);

    // 5. Drain Runtime completely, mutate git repo, restart fresh Runtime, verify:
    //    (a) armed baseline survived exit -> fires once on wake!
    //    (b) replaying same webhook dedup key after restart returns `duplicate` (still 2 outputs)!
    let idle_raw = rpc
        .unary_bytes(
            METHOD_RUNTIME_INTERNAL_IDLE_CHECK,
            Vec::new(),
            Default::default(),
        )
        .await
        .unwrap();
    let idle: RuntimeIdleCheckResponse = serde_json::from_slice(&idle_raw).unwrap();
    assert!(idle.idle);
    assert!(idle.next_wake_at_ms.is_some());

    drain_runtime(&rpc, session, task).await;

    fs::write(repo_dir.join("dirty.txt"), "dirty while stopped\n").unwrap();
    tokio::time::sleep(std::time::Duration::from_millis(1_100)).await;

    let (rpc2, session2, task2) = start_runtime(&state_dir).await;

    // Wake with Schedule source executes due condition check!
    let wake_raw = rpc2
        .unary_bytes(
            METHOD_RUNTIME_INTERNAL_WAKE,
            serde_json::to_vec(&RuntimeWakeRequest {
                source: RuntimeWakeSource::Schedule,
                detail: None,
            })
            .unwrap(),
            Default::default(),
        )
        .await
        .unwrap();
    let wake_resp: RuntimeWakeResponse = serde_json::from_slice(&wake_raw).unwrap();
    assert!(wake_resp.accepted);

    let cond_after: GetRoutineResponse = rpc2
        .unary(
            METHOD_ROUTINES_GET,
            &GetRoutineRequest {
                routine_id: cond_id.clone(),
            },
            Default::default(),
        )
        .await
        .unwrap();
    assert_eq!(
        cond_after.routine.unwrap().condition_state.unwrap().state,
        "triggered"
    );
    assert_eq!(cond_after.outputs.len(), 1);

    // Replay same webhook delivery with fresh delivery_id but same X-GitHub-Delivery header -> duplicate!
    let replay_box = seal_webhook_payload(
        &ingress_pub,
        &route_id,
        &WebhookPlaintextEnvelope {
            method: "POST".to_owned(),
            path: "/wh/test".to_owned(),
            query: String::new(),
            headers: good_headers,
            body_base64: BASE64_STD.encode(body_bytes),
            received_at: now_ms(),
        },
    )
    .unwrap();
    let replayed: IngestSealedWebhookResponse = rpc2
        .unary(
            METHOD_ROUTINES_INGEST_WEBHOOK,
            &IngestSealedWebhookRequest {
                delivery: Some(SealedWebhookDelivery {
                    delivery_id: Uuid::new_v4().to_string(),
                    route_id: route_id.clone(),
                    bot_id: bot_id.clone(),
                    received_at: now_ms(),
                    r#box: Some(SealedWebhookBox {
                        version: replay_box.version,
                        epk: replay_box.epk,
                        ciphertext: replay_box.ciphertext,
                    }),
                }),
            },
            Default::default(),
        )
        .await
        .unwrap();
    assert_eq!(replayed.outcome, "duplicate");
    assert!(replayed.ack);

    let wh_after: GetRoutineResponse = rpc2
        .unary(
            METHOD_ROUTINES_GET,
            &GetRoutineRequest {
                routine_id: wh_id.clone(),
            },
            Default::default(),
        )
        .await
        .unwrap();
    assert_eq!(wh_after.outputs.len(), 2);

    // 6. Toggle + Schedule + Delete.
    let created_sched: CreateRoutineResponse = rpc2
        .unary(
            METHOD_ROUTINES_CREATE,
            &CreateRoutineRequest {
                bot_id: bot_id.clone(),
                name: "Cron Check".to_owned(),
                instructions: "Run every 5 min.".to_owned(),
                trigger: Some(RoutineTriggerInput {
                    trigger: Some(TriggerInputOneof::Schedule(ScheduleTrigger {
                        schedule_kind: "cron".to_owned(),
                        has_interval_ms: false,
                        interval_ms: 0,
                        cron: "*/5 * * * *".to_owned(),
                        timezone: "UTC".to_owned(),
                    })),
                }),
                model_slot: "brain".to_owned(),
                has_enabled: true,
                enabled: true,
                has_cooldown_ms: false,
                cooldown_ms: 0,
            },
            Default::default(),
        )
        .await
        .unwrap();
    let sched_id = created_sched.routine.as_ref().unwrap().id.clone();
    assert!(created_sched.routine.as_ref().unwrap().has_next_run_at);

    let toggled: ToggleRoutineResponse = rpc2
        .unary(
            METHOD_ROUTINES_TOGGLE,
            &ToggleRoutineRequest {
                routine_id: sched_id.clone(),
                enabled: false,
                has_expected_version: true,
                expected_version: 1,
            },
            Default::default(),
        )
        .await
        .unwrap();
    assert!(!toggled.routine.as_ref().unwrap().enabled);
    assert!(!toggled.routine.as_ref().unwrap().has_next_run_at);

    let deleted: DeleteRoutineResponse = rpc2
        .unary(
            METHOD_ROUTINES_DELETE,
            &DeleteRoutineRequest {
                routine_id: sched_id.clone(),
                has_expected_version: true,
                expected_version: 2,
            },
            Default::default(),
        )
        .await
        .unwrap();
    assert!(deleted.deleted);

    let missing = rpc2
        .unary::<GetRoutineRequest, GetRoutineResponse>(
            METHOD_ROUTINES_GET,
            &GetRoutineRequest {
                routine_id: sched_id,
            },
            Default::default(),
        )
        .await
        .unwrap_err();
    match missing {
        RpcError::Status {
            status,
            domain_code,
            ..
        } => {
            assert_eq!(status, StatusCode::NotFound as i32);
            assert_eq!(domain_code, DOMAIN_CODE_ROUTINE_NOT_FOUND);
        }
        other => panic!("expected routine_not_found, got {other:?}"),
    }

    drain_runtime(&rpc2, session2, task2).await;
    let _ = fs::remove_dir_all(&root);
}
