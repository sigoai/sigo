//! Black-box contract tests for `sigo-routines` public facade.

use std::collections::{BTreeMap, HashMap};
use std::error::Error as _;
use std::fmt::Write as _;
use std::fs;
use std::path::Path;
use std::process::Command as StdCommand;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64_STD;
use prost::Message;
use sigo_channel::carrier::memory_carrier_pair;
use sigo_channel::limits::MAX_SECURE_CHANNEL_FRAME;
use sigo_channel::session::{MuxSession, SessionOptions, SessionRole};
use sigo_protocol::routines::v1::{
    CheckConditionsRequest, ClaimProposalWebhookUrlRequest, ConditionSource, ConditionTrigger,
    CreateRoutineRequest, DeleteRoutineRequest, GetRoutineRequest, IngestSealedWebhookRequest,
    ListRoutinesRequest, RoutineTriggerInput, RoutinesServiceClient, RoutinesServiceServer,
    RunRoutineNowRequest, ScheduleTrigger, SealedWebhookBox, SealedWebhookDelivery,
    SetBotRoutineMuteRequest, ToggleRoutineRequest, UpdateRoutineRequest, WebhookTriggerInput,
    routine_trigger::Trigger as TriggerOneof, routine_trigger_input::Trigger as InputTrigger,
};
use sigo_routines::{
    ActivityLease, AutomationError, BotDirectoryPort, BotRoutinesMigrationBundle, Config,
    PreparedWebhookKeys, RoutineError, RoutinesRpc, RoutinesServiceState, WebhookPlaintextEnvelope,
    generate_webhook_crypto_material, seal_webhook_payload,
};
use sigo_rpc::{
    RpcAuthorizer, RpcCallOptions, RpcCapability, RpcClient, RpcContext, RpcError, RpcRouter,
    StatusCode, Trailer,
};
use sigo_service_client::ServiceResult;
use sigo_service_client::runtime_relay::{RelayIdentity, RelayOperation, RuntimeRelay};
use sigo_store::{SqliteStore, StoreConfig};
use sigo_types::error::codes;
use sigo_types::error::{DomainError, ErrorKind, IntoDomainError};
use sigo_types::id::BotId;
use sigo_types::time::{Clock, FakeClock, UnixMs};
use sigo_types::{BoxFuture, secret::SecretString};
use tokio::sync::watch;
use uuid::Uuid;

struct Unlinked;

impl RuntimeRelay for Unlinked {
    fn linked_identity(&self) -> BoxFuture<'_, ServiceResult<Option<RelayIdentity>>> {
        Box::pin(async { Ok(None) })
    }

    fn authorize(
        &self,
        _: RelayIdentity,
        _: RelayOperation,
        _: [u8; 32],
    ) -> BoxFuture<'_, ServiceResult<SecretString>> {
        unreachable!("an unlinked Environment cannot authorize requests")
    }
}

struct FakeActivity {
    leases: AtomicUsize,
    next_wake: Mutex<Option<UnixMs>>,
}

impl FakeActivity {
    fn new() -> Self {
        Self {
            leases: AtomicUsize::new(0),
            next_wake: Mutex::new(None),
        }
    }
}

impl sigo_routines::RoutineActivityPort for FakeActivity {
    fn acquire_lease(&self) -> ActivityLease {
        self.leases.fetch_add(1, Ordering::SeqCst);
        Box::new(())
    }

    fn set_next_wake_at_ms(&self, wake_at: Option<UnixMs>) {
        *self.next_wake.lock().unwrap() = wake_at;
    }
}

struct FakeBots {
    active: bool,
}

impl BotDirectoryPort for FakeBots {
    fn is_bot_active<'a>(&'a self, _bot_id: &'a BotId) -> BoxFuture<'a, Result<bool, DomainError>> {
        Box::pin(async move { Ok(self.active) })
    }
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

async fn open_state(
    state_dir: &Path,
    clock: &Arc<FakeClock>,
    active: bool,
) -> RoutinesServiceState {
    let sqlite = SqliteStore::open(
        state_dir.join("bots.sqlite"),
        Some(&sigo_routines::schema_plan()),
        StoreConfig::default(),
    )
    .unwrap();
    let config = Config::new(
        state_dir.to_path_buf(),
        "01234567-89ab-4cde-8012-3456789abcde".parse().unwrap(),
        sqlite,
        Arc::new(FakeActivity::new()),
        Arc::new(FakeBots { active }),
        Arc::new(Unlinked),
    )
    .with_clock(Arc::<FakeClock>::clone(clock));
    RoutinesServiceState::open(config).await.unwrap()
}

fn base_time() -> UnixMs {
    UnixMs(1_760_000_000_000)
}

#[tokio::test]
async fn tool_proposals_round_trip_without_changing_stored_bytes() {
    use serde_json::json;
    let root = std::env::temp_dir().join(format!("sigo-routine-proposal-{}", Uuid::new_v4()));
    sigo_store::ensure_private_dir(&root).unwrap();
    let clock = Arc::new(FakeClock::new(base_time()));
    let state = open_state(&root, &clock, true).await;
    let bot: BotId = "bot_test1".parse().unwrap();
    let create = json!({"name": " Check ", "instructions": "Verify", "trigger": {"kind": "schedule", "cron": "0 9 * * *"}, "enabled": false, "cooldownMs": 0});
    let create_card = state
        .propose_create_from_tool(&bot, &create, |_, _| {
            Box::pin(std::future::ready(Ok("create-card".parse().unwrap())))
        })
        .await
        .unwrap()
        .1
        .unwrap();
    drop(state);
    let state = open_state(&root, &clock, true).await;
    state.apply_proposal_by_card_id(&create_card).await.unwrap();
    let routine = state.list_routines_for_bot(&bot).await.unwrap().remove(0);
    assert!(!routine.enabled);
    assert_eq!(routine.cooldown_ms, 0);
    let update = json!({"routineId": routine.id, "enabled": true});
    let card = state
        .propose_update_from_tool(&update, |_, _| {
            Box::pin(std::future::ready(Ok("update-card".parse().unwrap())))
        })
        .await
        .unwrap()
        .1
        .unwrap();
    state.apply_proposal_by_card_id(&card).await.unwrap();
    let delete = json!({"routineId": routine.id});
    let card = state
        .propose_delete_from_tool(&delete, |_, _| {
            Box::pin(std::future::ready(Ok("delete-card".parse().unwrap())))
        })
        .await
        .unwrap()
        .1
        .unwrap();
    state.apply_proposal_by_card_id(&card).await.unwrap();
    drop(state);
    let db = rusqlite::Connection::open(root.join("bots.sqlite")).unwrap();
    let json_for = |card: &str| -> String {
        db.query_row(
            "SELECT proposal_json FROM routine_proposals WHERE card_id = ?1",
            [card],
            |row| row.get(0),
        )
        .unwrap()
    };
    assert_eq!(
        json_for("create-card"),
        r#"{"action":"create","input":{"botId":"bot_test1","cooldownMs":0,"enabled":false,"instructions":"Verify","name":" Check ","trigger":{"cron":"0 9 * * *","kind":"schedule"}}}"#
    );
    assert_eq!(
        json_for("update-card"),
        format!(
            r#"{{"action":"update","input":{{"enabled":true,"expectedVersion":{},"routineId":"{}"}}}}"#,
            routine.version, routine.id
        )
    );
    assert_eq!(
        json_for("delete-card"),
        format!(
            r#"{{"action":"delete","expectedVersion":{},"routineId":"{}"}}"#,
            routine.version + 1,
            routine.id
        )
    );
    drop(db);
    fs::remove_dir_all(root).unwrap();
}

#[tokio::test]
async fn invalid_tool_arguments_never_open_a_proposal_card() {
    use serde_json::json;

    let root = std::env::temp_dir().join(format!("sigo-routine-tool-{}", Uuid::new_v4()));
    sigo_store::ensure_private_dir(&root).unwrap();
    let state = open_state(&root, &Arc::new(FakeClock::new(base_time())), true).await;
    let valid = json!({"name": "Check", "instructions": "Check", "trigger": {"kind": "webhook"}});
    for (field, value) in [
        ("enabled", json!(1)),
        ("botId", json!("untrusted")),
        ("cooldownMs", json!(-1)),
        (
            "trigger",
            json!({"kind": "condition", "source": {"sourceKind": "git", "typo": 1}}),
        ),
        (
            "trigger",
            json!({"kind": "webhook", "hmacSecret": "private", "typo": 1}),
        ),
        ("trigger", json!({"kind": "schedule", "cron": 12})),
    ] {
        let mut args = valid.clone();
        args[field] = value;
        let error = state
            .propose_create_from_tool(&"bot_test1".parse().unwrap(), &args, |_, _| {
                panic!("unexpected card")
            })
            .await
            .unwrap_err();
        assert!(error.to_string().contains(field), "{error}");
        assert!(!error.to_string().contains("private"));
    }
    let update = state
        .propose_update_from_tool(&json!({"routineId": 42}), |_, _| panic!("unexpected card"))
        .await
        .unwrap_err();
    assert!(update.to_string().contains("routineId"));
    let delete = state
        .propose_delete_from_tool(&json!({"routineId": "missing", "extra": true}), |_, _| {
            panic!("unexpected card")
        })
        .await
        .unwrap_err();
    assert!(delete.to_string().contains("extra"));
    drop(state);
    fs::remove_dir_all(root).unwrap();
}

#[tokio::test]
async fn routines_crud_webhooks_conditions_and_dedup_work_without_runtime() {
    let root = std::env::temp_dir().join(format!("sigo-routines-contract-{}", Uuid::new_v4()));
    let state_dir = root.join("state");
    let repo_dir = root.join("repo");
    sigo_store::ensure_private_dir(&state_dir).unwrap();
    create_temp_git_repo(&repo_dir);
    let clock = Arc::new(FakeClock::new(base_time()));
    let state = open_state(&state_dir, &clock, true).await;
    let client = rpc_client(&state);
    let bot_id = "bot_test1".to_owned();

    // 1. Create a Webhook routine with HMAC secret; one-time URL is returned once.
    let created_wh = client
        .create_routine(
            &CreateRoutineRequest {
                bot_id: bot_id.clone(),
                name: "Deploy Hook".to_owned(),
                instructions: "Check deploy payload.".to_owned(),
                trigger: Some(RoutineTriggerInput {
                    trigger: Some(InputTrigger::Webhook(WebhookTriggerInput {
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
            RpcCallOptions::default(),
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

    // 2. Run now records one output.
    let run_now = client
        .run_routine_now(
            &RunRoutineNowRequest {
                routine_id: wh_id.clone(),
                trigger_summary: "Manual smoke".to_owned(),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert!(run_now.executed);
    assert!(run_now.output.is_some());
    let detail1 = client
        .get_routine(
            &GetRoutineRequest {
                routine_id: wh_id.clone(),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert_eq!(detail1.outputs.len(), 1);

    // 3. Public endpoint DTO exposes ingress public key; seal invalid and valid deliveries.
    let endpoint = state
        .webhook_endpoint_for_routine(&wh_id.parse().unwrap())
        .await
        .unwrap()
        .expect("webhook endpoint");
    assert_eq!(endpoint.route_id.as_str(), route_id);
    assert!(!format!("{endpoint:?}").contains("top-secret-hmac"));
    let body_bytes = br#"{"deploy":"v1.2.3"}"#;
    let hmac_key = aws_lc_rs::hmac::Key::new(aws_lc_rs::hmac::HMAC_SHA256, b"top-secret-hmac");
    let tag = aws_lc_rs::hmac::sign(&hmac_key, body_bytes);
    let hex_sig = tag.as_ref().iter().fold(String::new(), |mut hex, b| {
        let _ = write!(hex, "{b:02x}");
        hex
    });

    let mut bad_headers = BTreeMap::new();
    bad_headers.insert(
        "x-sigo-signature-256".to_owned(),
        "sha256=0000000000000000000000000000000000000000000000000000000000000000".to_owned(),
    );
    let bad_box = seal_webhook_payload(
        &endpoint.ingress_public_key,
        &route_id.parse().unwrap(),
        &WebhookPlaintextEnvelope {
            method: "POST".to_owned(),
            path: "/wh/test".to_owned(),
            query: String::new(),
            headers: bad_headers,
            body_base64: BASE64_STD.encode(body_bytes),
            received_at: clock.now().0,
        },
    )
    .unwrap();
    let rejected = client
        .ingest_sealed_webhook(
            &IngestSealedWebhookRequest {
                delivery: Some(SealedWebhookDelivery {
                    delivery_id: Uuid::new_v4().to_string(),
                    route_id: route_id.clone(),
                    bot_id: bot_id.clone(),
                    received_at: clock.now().0,
                    r#box: Some(SealedWebhookBox {
                        version: bad_box.version,
                        epk: bad_box.epk,
                        ciphertext: bad_box.ciphertext,
                    }),
                }),
            },
            RpcCallOptions::default(),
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
        &endpoint.ingress_public_key,
        &route_id.parse().unwrap(),
        &WebhookPlaintextEnvelope {
            method: "POST".to_owned(),
            path: "/wh/test".to_owned(),
            query: String::new(),
            headers: good_headers.clone(),
            body_base64: BASE64_STD.encode(body_bytes),
            received_at: clock.now().0,
        },
    )
    .unwrap();
    let ingested = client
        .ingest_sealed_webhook(
            &IngestSealedWebhookRequest {
                delivery: Some(SealedWebhookDelivery {
                    delivery_id: Uuid::new_v4().to_string(),
                    route_id: route_id.clone(),
                    bot_id: bot_id.clone(),
                    received_at: clock.now().0,
                    r#box: Some(SealedWebhookBox {
                        version: good_box.version,
                        epk: good_box.epk.clone(),
                        ciphertext: good_box.ciphertext.clone(),
                    }),
                }),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert_eq!(ingested.outcome, "processed");
    assert!(ingested.ack);
    let detail2 = client
        .get_routine(
            &GetRoutineRequest {
                routine_id: wh_id.clone(),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert_eq!(detail2.outputs.len(), 2);

    // 4. Condition routine arms, version CAS rejects stale update, then fires when dirty.
    let created_cond = client
        .create_routine(
            &CreateRoutineRequest {
                bot_id: bot_id.clone(),
                name: "Dirty Watch".to_owned(),
                instructions: "Alert on dirty repo.".to_owned(),
                trigger: Some(RoutineTriggerInput {
                    trigger: Some(InputTrigger::Condition(ConditionTrigger {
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
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    let cond_id = created_cond.routine.unwrap().id;
    let arm = client
        .check_conditions(
            &CheckConditionsRequest {
                bot_id: String::new(),
                routine_id: cond_id.clone(),
                force: true,
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert_eq!(arm.checked.len(), 1);
    assert_eq!(arm.checked[0].state, "armed");
    assert!(!arm.checked[0].fired);

    let conflict = client
        .update_routine(
            &UpdateRoutineRequest {
                routine_id: cond_id.clone(),
                has_expected_version: true,
                expected_version: 99,
                has_name: true,
                name: "Stale Name".to_owned(),
                ..Default::default()
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap_err();
    let RpcError::Status {
        status,
        domain_code,
        message,
        details,
    } = conflict
    else {
        panic!("expected a version conflict");
    };
    assert_eq!(status, StatusCode::FailedPrecondition as i32);
    assert_eq!(domain_code, codes::VERSION_CONFLICT);
    assert_eq!(message, "Routine changed concurrently.");
    assert_eq!(details, HashMap::new());

    let muted = client
        .set_bot_routine_mute(
            &SetBotRoutineMuteRequest {
                bot_id: bot_id.clone(),
                muted: true,
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert!(muted.notifications_muted);
    let listed = client
        .list_routines(
            &ListRoutinesRequest {
                bot_id: bot_id.clone(),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert_eq!(listed.routines.len(), 2);
    assert!(listed.notifications_muted);
    assert!(listed.has_next_scheduled_wake_at);
    let claimed = client
        .claim_proposal_webhook_url(
            &ClaimProposalWebhookUrlRequest {
                card_id: "card-nonexistent".to_owned(),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert!(!claimed.has_one_time_webhook_url);

    // Advance fake clock past the condition poll interval and dirty the repo.
    fs::write(repo_dir.join("dirty.txt"), "dirty while stopped\n").unwrap();
    clock.advance(Duration::from_millis(1_500));
    state.tick_due_work().await;
    let cond_after = client
        .get_routine(
            &GetRoutineRequest {
                routine_id: cond_id.clone(),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert_eq!(
        cond_after.routine.unwrap().condition_state.unwrap().state,
        "triggered"
    );
    assert_eq!(cond_after.outputs.len(), 1);

    // 5. Reopen the service shell on the same SQLite database; dedup survives restart.
    drop(client);
    drop(state);
    let restarted = open_state(&state_dir, &clock, true).await;
    let client = rpc_client(&restarted);
    let replay_box = seal_webhook_payload(
        &endpoint.ingress_public_key,
        &route_id.parse().unwrap(),
        &WebhookPlaintextEnvelope {
            method: "POST".to_owned(),
            path: "/wh/test".to_owned(),
            query: String::new(),
            headers: good_headers,
            body_base64: BASE64_STD.encode(body_bytes),
            received_at: clock.now().0,
        },
    )
    .unwrap();
    let replayed = client
        .ingest_sealed_webhook(
            &IngestSealedWebhookRequest {
                delivery: Some(SealedWebhookDelivery {
                    delivery_id: Uuid::new_v4().to_string(),
                    route_id: route_id.clone(),
                    bot_id: bot_id.clone(),
                    received_at: clock.now().0,
                    r#box: Some(SealedWebhookBox {
                        version: replay_box.version,
                        epk: replay_box.epk,
                        ciphertext: replay_box.ciphertext,
                    }),
                }),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert_eq!(replayed.outcome, "duplicate");
    let wh_after = client
        .get_routine(
            &GetRoutineRequest {
                routine_id: wh_id.clone(),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert_eq!(wh_after.outputs.len(), 2);

    // 6. Toggle, delete, and missing get.
    let sched = client
        .create_routine(
            &CreateRoutineRequest {
                bot_id: bot_id.clone(),
                name: "Cron Check".to_owned(),
                instructions: "Run every 5 min.".to_owned(),
                trigger: Some(RoutineTriggerInput {
                    trigger: Some(InputTrigger::Schedule(ScheduleTrigger {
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
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    let sched_id = sched.routine.as_ref().unwrap().id.clone();
    assert!(sched.routine.as_ref().unwrap().has_next_run_at);
    let toggled = client
        .toggle_routine(
            &ToggleRoutineRequest {
                routine_id: sched_id.clone(),
                enabled: false,
                has_expected_version: true,
                expected_version: 1,
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert!(!toggled.routine.as_ref().unwrap().enabled);
    assert!(!toggled.routine.as_ref().unwrap().has_next_run_at);
    let deleted = client
        .delete_routine(
            &DeleteRoutineRequest {
                routine_id: sched_id.clone(),
                has_expected_version: true,
                expected_version: 2,
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert!(deleted.deleted);
    let missing = client
        .get_routine(
            &GetRoutineRequest {
                routine_id: sched_id,
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap_err();
    assert!(
        matches!(missing, RpcError::Status { domain_code, .. } if domain_code == codes::ROUTINE_NOT_FOUND)
    );

    let _ = fs::remove_dir_all(&root);
}

#[derive(Clone)]
struct TestCaller {
    revocation: watch::Receiver<bool>,
}

struct Capability {
    context: RpcContext,
    revocation: watch::Receiver<bool>,
}

impl RpcCapability for Capability {
    fn revalidate(&self) -> Result<(), Trailer> {
        if *self.revocation.borrow() {
            return Err(Trailer::error(
                StatusCode::Unauthenticated,
                "session_required",
                "Access was revoked.",
            ));
        }
        Ok(())
    }
}

impl sigo_rpc::WorkbenchCall for Capability {
    fn rpc_context(&self) -> &RpcContext {
        &self.context
    }
    fn record_activity(&self) {}
    fn session_id(&self) -> sigo_types::id::WorkbenchSession {
        sigo_types::id::WorkbenchSession::Local
    }
}

struct TestAuthorizer;

impl RpcAuthorizer for TestAuthorizer {
    type Caller = TestCaller;
    type PublicCtx = Capability;
    type LocalOwnerCtx = Capability;
    type RelayDeviceCtx = Capability;
    type TrustedRelayCtx = Capability;
    type WorkbenchCtx = Capability;
    type RuntimeInternalCtx = Capability;

    fn caller_kind(&self, _caller: &Self::Caller) -> &'static str {
        "test"
    }
    fn revocation_signal(&self, caller: &Self::Caller) -> Option<watch::Receiver<bool>> {
        Some(caller.revocation.clone())
    }
    fn authorize_public(
        &self,
        caller: &Self::Caller,
        context: RpcContext,
    ) -> Result<Self::PublicCtx, Trailer> {
        Ok(Capability {
            context,
            revocation: caller.revocation.clone(),
        })
    }
    fn authorize_local_owner(
        &self,
        caller: &Self::Caller,
        context: RpcContext,
    ) -> Result<Self::LocalOwnerCtx, Trailer> {
        self.authorize_public(caller, context)
    }
    fn authorize_relay_device(
        &self,
        caller: &Self::Caller,
        context: RpcContext,
    ) -> Result<Self::RelayDeviceCtx, Trailer> {
        self.authorize_public(caller, context)
    }
    fn authorize_trusted_relay(
        &self,
        caller: &Self::Caller,
        context: RpcContext,
    ) -> Result<Self::TrustedRelayCtx, Trailer> {
        self.authorize_public(caller, context)
    }
    fn authorize_workbench(
        &self,
        caller: &Self::Caller,
        context: RpcContext,
    ) -> Result<Self::WorkbenchCtx, Trailer> {
        self.authorize_public(caller, context)
    }
    fn authorize_runtime_internal(
        &self,
        caller: &Self::Caller,
        context: RpcContext,
    ) -> Result<Self::RuntimeInternalCtx, Trailer> {
        self.authorize_public(caller, context)
    }
    fn authorize_remote_write(&self, _caller: &Self::Caller) -> Result<(), Trailer> {
        Ok(())
    }
}

fn rpc_client(state: &RoutinesServiceState) -> RoutinesServiceClient {
    let (_revocation, revocation_rx) = watch::channel(false);
    let (client_carrier, server_carrier) = memory_carrier_pair(MAX_SECURE_CHANNEL_FRAME);
    let client_session = MuxSession::open_local(
        client_carrier,
        SessionRole::Initiator,
        SessionOptions::default(),
    );
    let server_session = MuxSession::open_local(
        server_carrier,
        SessionRole::Responder,
        SessionOptions::default(),
    );
    let router = Arc::new(
        RpcRouter::new(TestAuthorizer).with_service(RoutinesServiceServer::new(RoutinesRpc::new(
            Arc::new(state.clone()),
        ))),
    );
    router.spawn_dispatch(
        server_session,
        Arc::new(TestCaller {
            revocation: revocation_rx,
        }),
    );
    RoutinesServiceClient::new(RpcClient::new(client_session))
}

#[test]
fn trigger_json_round_trips_existing_rows_and_migration_bundles() {
    for raw in [
        r#"{"kind":"schedule","scheduleKind":"interval","intervalMs":60000}"#,
        r#"{"kind":"condition","source":{"sourceKind":"repository","repoPath":"/repo","metric":"dirty_files"},"operator":"gte","threshold":1.0,"rearmThreshold":0.0,"pollIntervalMs":60000}"#,
        r#"{"kind":"condition","source":{"sourceKind":"connector","connectionId":"conn_1","toolName":"read","args":{"limit":5},"metric":"open"},"operator":"changed","pollIntervalMs":300000}"#,
        r#"{"kind":"webhook","routeId":"route_1","maskedUrl":"https://hooks.example.test/wh/masked","hmacHeader":"x-test","hmacAlgorithm":"sha256","hasHmacSecret":true,"relayRegistered":false}"#,
    ] {
        let trigger: sigo_routines::RoutineTrigger = serde_json::from_str(raw).unwrap();
        assert_eq!(serde_json::to_string(&trigger).unwrap(), raw);
        assert_eq!(
            trigger.migration_json(),
            serde_json::from_str::<serde_json::Value>(raw).unwrap()
        );
    }
}

#[test]
fn rejection_keeps_sources_and_the_original_error_contract() {
    let rejected =
        AutomationError::Rejected(RoutineError::from(sigo_store::StoreError::ReaderClosed));
    let err = rejected
        .source()
        .unwrap()
        .downcast_ref::<RoutineError>()
        .unwrap();
    assert!(err.source().unwrap().is::<sigo_store::StoreError>());
    assert_eq!(rejected.to_string(), "store reader thread has closed");
    let err = RoutineError::from(sigo_store::StoreError::ReaderClosed);
    assert_eq!(
        err.into_domain_error(),
        DomainError::new(ErrorKind::Internal, "", rejected.to_string())
    );

    let upstream = DomainError::new(
        ErrorKind::Unavailable,
        "bot_directory",
        "Directory unavailable.",
    )
    .with_detail("retry", "yes");
    let err = RoutineError::from(upstream.clone());
    assert!(err.source().unwrap().is::<DomainError>());
    assert_eq!(err.into_domain_error(), upstream);
}

#[tokio::test]
async fn generated_routines_service_works_over_the_rpc_router() {
    let root = std::env::temp_dir().join(format!("sigo-routines-rpc-{}", Uuid::new_v4()));
    let state_dir = root.join("state");
    sigo_store::ensure_private_dir(&state_dir).unwrap();
    let clock = Arc::new(FakeClock::new(base_time()));
    let state = open_state(&state_dir, &clock, true).await;
    let client = rpc_client(&state);
    let malformed = state.deliver_relay_webhook_json("{").await.unwrap_err();
    assert!(malformed.source().unwrap().is::<serde_json::Error>());
    assert_eq!(
        malformed.into_domain_error(),
        DomainError::new(
            ErrorKind::InvalidArgument,
            codes::INVALID_REQUEST,
            "Invalid Relay webhook delivery JSON: EOF while parsing an object at line 1 column 1",
        )
    );
    let created = client
        .create_routine(
            &CreateRoutineRequest {
                bot_id: "bot_test1".to_owned(),
                name: "RPC Routine".to_owned(),
                instructions: "Run.".to_owned(),
                trigger: Some(RoutineTriggerInput {
                    trigger: Some(InputTrigger::Schedule(ScheduleTrigger {
                        schedule_kind: "interval".to_owned(),
                        has_interval_ms: true,
                        interval_ms: 60_000,
                        cron: String::new(),
                        timezone: String::new(),
                    })),
                }),
                model_slot: "routineCheap".to_owned(),
                has_enabled: true,
                enabled: true,
                has_cooldown_ms: false,
                cooldown_ms: 0,
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    let mut routine = created.routine.unwrap();
    assert_eq!(routine.name, "RPC Routine");
    // Normalize only the random ID. The remaining bytes were captured before the refactor.
    routine.id = "rtn_fixture".to_owned();
    assert_eq!(
        routine.encode_to_vec(),
        b"\x0a\x0brtn_fixture\x12$01234567-89ab-4cde-8012-3456789abcde\
        \x1a\x09bot_test1\x22\x0bRPC Routine*\x04Run.2\x12\x0a\x10\x0a\x08interval\
        \x10\x01\x18\xe0\xd4\x03:\x0croutineCheap@\x01H\xe0\xa7\x12p\x01x\xe0\xd4\xb6\xc1\x9c3\
        \x80\x01\x01\x90\x01\x80\x80\xb3\xc1\x9c3\x98\x01\x80\x80\xb3\xc1\x9c3"
    );
    let listed = client
        .list_routines(
            &ListRoutinesRequest {
                bot_id: "bot_test1".to_owned(),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert_eq!(listed.routines.len(), 1);
    let invalid_schedule = client
        .create_routine(
            &CreateRoutineRequest {
                bot_id: "bot_test1".to_owned(),
                name: "Check".to_owned(),
                instructions: "Verify".to_owned(),
                trigger: Some(RoutineTriggerInput {
                    trigger: Some(InputTrigger::Schedule(ScheduleTrigger {
                        schedule_kind: "interval".to_owned(),
                        interval_ms: 60_000,
                        ..Default::default()
                    })),
                }),
                ..Default::default()
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap_err();
    assert!(
        matches!(invalid_schedule, RpcError::Status { status, domain_code, message, details }
        if status == StatusCode::InvalidArgument as i32 && domain_code == codes::INVALID_SCHEDULE
            && message == "Interval schedules require intervalMs between 1000 and 2592000000."
            && details.is_empty())
    );

    let invalid = client
        .get_routine(
            &GetRoutineRequest {
                routine_id: String::new(),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap_err();
    assert!(
        matches!(invalid, RpcError::Status { status, domain_code, message, details }
        if status == StatusCode::InvalidArgument as i32 && domain_code == codes::INVALID_REQUEST
            && message == "Invalid routineId." && details.is_empty())
    );

    let err = client
        .get_routine(
            &GetRoutineRequest {
                routine_id: "rtn_missing".to_owned(),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap_err();
    match err {
        RpcError::Status {
            status,
            domain_code,
            message,
            details,
        } => {
            assert_eq!(status, StatusCode::NotFound as i32);
            assert_eq!(domain_code, codes::ROUTINE_NOT_FOUND);
            assert_eq!(message, "Routine not found.");
            assert_eq!(details, HashMap::new());
        }
        other => panic!("expected trailer, got {other:?}"),
    }
    drop(client);
    let _ = fs::remove_dir_all(&root);
}

/// Delivers `body` with an optional HMAC `secret` and returns the outcome.
async fn deliver(
    state: &RoutinesServiceState,
    routine_id: &str,
    received_at: i64,
    secret: Option<&str>,
) -> String {
    let endpoint = state
        .webhook_endpoint_for_routine(&routine_id.parse().unwrap())
        .await
        .unwrap()
        .unwrap();
    let body = br#"{"deploy":true}"#;
    let headers = secret
        .map(|secret| {
            let key = aws_lc_rs::hmac::Key::new(aws_lc_rs::hmac::HMAC_SHA256, secret.as_bytes());
            let tag = aws_lc_rs::hmac::sign(&key, body);
            let hex = tag.as_ref().iter().fold(String::new(), |mut hex, b| {
                let _ = write!(hex, "{b:02x}");
                hex
            });
            BTreeMap::from([("x-sigo-signature-256".to_owned(), format!("sha256={hex}"))])
        })
        .unwrap_or_default();
    let sealed = seal_webhook_payload(
        &endpoint.ingress_public_key,
        &endpoint.route_id,
        &WebhookPlaintextEnvelope {
            method: "POST".to_owned(),
            path: "/wh/test".to_owned(),
            query: String::new(),
            headers,
            body_base64: BASE64_STD.encode(body),
            received_at,
        },
    )
    .unwrap();
    rpc_client(state)
        .ingest_sealed_webhook(
            &IngestSealedWebhookRequest {
                delivery: Some(SealedWebhookDelivery {
                    delivery_id: Uuid::new_v4().to_string(),
                    route_id: endpoint.route_id.into_inner(),
                    bot_id: endpoint.bot_id.into_inner(),
                    received_at,
                    r#box: Some(SealedWebhookBox {
                        version: sealed.version,
                        epk: sealed.epk,
                        ciphertext: sealed.ciphertext,
                    }),
                }),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap()
        .outcome
}

#[tokio::test]
async fn a_moved_webhook_routine_rejects_deliveries_until_its_secret_is_entered_again() {
    let state_dir = std::env::temp_dir().join(format!("sigo-routines-moved-{}", Uuid::new_v4()));
    sigo_store::ensure_private_dir(&state_dir).unwrap();
    let clock = Arc::new(FakeClock::new(base_time()));
    let state = open_state(&state_dir, &clock, true).await;
    let now = clock.now().0;
    let route_id = Uuid::new_v4().to_string();
    let bundle: BotRoutinesMigrationBundle = serde_json::from_value(serde_json::json!({
        "version": 1,
        "botId": "bot_test1",
        "notificationsMuted": false,
        "routines": [{
            "id": "rtn_moved1",
            "name": "Deploy Hook",
            "instructions": "Check deploy payload.",
            "trigger": {
                "kind": "webhook",
                "routeId": route_id,
                "maskedUrl": "https://hooks.example.test/wh/masked",
                "hmacHeader": "x-sigo-signature-256",
                "hmacAlgorithm": "sha256",
                "hasHmacSecret": true,
                "relayRegistered": true,
            },
            "modelSlot": "routineCheap",
            "enabled": true,
            "cooldownMs": 0,
            "webhookRoute": {
                "routeId": route_id,
                "tokenHash": "a".repeat(64),
                "urlOrigin": "https://hooks.example.test",
                "hmacHeader": "x-sigo-signature-256",
                "hmacAlgorithm": "sha256",
            },
        }],
    }))
    .unwrap();
    let keys = generate_webhook_crypto_material().unwrap();
    let prepared = HashMap::from([(
        "rtn_moved1".parse().unwrap(),
        PreparedWebhookKeys {
            ingress_public_key: keys.ingress_public_key,
            ingress_private_key_pkcs8_b64: keys.ingress_private_key_pkcs8_b64,
        },
    )]);
    let conn = rusqlite::Connection::open(state_dir.join("bots.sqlite")).unwrap();
    state
        .import_migration_routines_tx(
            &conn,
            &"env".parse().unwrap(),
            &"bot_test1".parse().unwrap(),
            &bundle,
            &prepared,
            now,
        )
        .unwrap();
    drop(conn);

    assert_eq!(
        deliver(&state, "rtn_moved1", now, None).await,
        "rejected_hmac"
    );
    assert_eq!(
        deliver(&state, "rtn_moved1", now, Some("guessed")).await,
        "rejected_hmac"
    );

    let update = |hmac_secret: &str| UpdateRoutineRequest {
        routine_id: "rtn_moved1".to_owned(),
        trigger: Some(RoutineTriggerInput {
            trigger: Some(InputTrigger::Webhook(WebhookTriggerInput {
                hmac_header: String::new(),
                hmac_secret: hmac_secret.to_owned(),
                hmac_algorithm: "sha256".to_owned(),
                url_origin: String::new(),
            })),
        }),
        ..Default::default()
    };
    // Saving the routine without the secret does not turn verification off.
    let client = rpc_client(&state);
    client
        .update_routine(&update(""), RpcCallOptions::default())
        .await
        .unwrap();
    assert_eq!(
        deliver(&state, "rtn_moved1", now, None).await,
        "rejected_hmac"
    );

    client
        .update_routine(&update("entered-again"), RpcCallOptions::default())
        .await
        .unwrap();
    assert_eq!(
        deliver(&state, "rtn_moved1", now, None).await,
        "rejected_hmac"
    );
    let accepted = deliver(&state, "rtn_moved1", now, Some("entered-again")).await;
    assert!(
        !matches!(accepted.as_str(), "rejected_hmac" | "ignored" | "expired"),
        "{accepted}"
    );
    let _ = fs::remove_dir_all(&state_dir);
}
