//! Black-box contract tests for the `sigo-bots` public facade: Bot CRUD/materials with
//! `FakeClock`, turn error cards, schema plan, and active-turn cancellation at durable checkpoints.
use sigo_types::id::{BotId, CredentialId};

mod common;

use std::sync::Arc;
use std::time::Duration;

use common::{FakeActivity, clock, open_state};
use sigo_bots::{
    BOT_CONVERSATION_PROTOCOL_VERSION, BotsServiceState, BotsStore, Config, ModelAccessPort,
};
use sigo_model_access::ModelReadiness;
use sigo_model_access::{ModelTargetError, ResolvedModelTarget};
use sigo_protocol::bots::v1::{
    BotAvatar, CreateBotRequest, DeleteBotRequest, GetBotRequest, SaveBotDocumentRequest,
    SendBotMessageRequest,
};
use sigo_rpc::{StatusCode, Trailer};
use sigo_types::BoxFuture;
use sigo_types::secret::SecretString;
use sigo_types::time::{Clock, UnixMs};
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;
use uuid::Uuid;

struct SlowModelAccess {
    base_url: String,
}

impl ModelAccessPort for SlowModelAccess {
    fn auto_assign_ready_coding_plan<'a>(&'a self, _bot_id: &'a BotId) -> BoxFuture<'a, ()> {
        Box::pin(async move {})
    }

    fn model_readiness<'a>(&'a self, _bot_id: &'a BotId) -> BoxFuture<'a, ModelReadiness> {
        Box::pin(async move {
            ModelReadiness {
                state: "ready".to_owned(),
                ..Default::default()
            }
        })
    }

    fn resolve_model_target<'a>(
        &'a self,
        _bot_id: &'a BotId,
    ) -> BoxFuture<'a, Result<ResolvedModelTarget, ModelTargetError>> {
        Box::pin(async move {
            Ok(ResolvedModelTarget::HttpApi {
                credential_id: "cred_1".parse().unwrap(),
                provider: "openai".to_owned(),
                protocol: "openai-completions".to_owned(),
                base_url: self.base_url.clone(),
                api_key: SecretString::new("test-key".to_owned()),
                model_id: "test-model".parse().unwrap(),
            })
        })
    }

    fn report_cli_quota_exhausted<'a>(
        &'a self,
        _cli_kind: &'a str,
        _summary: &'a str,
        _resets_at: Option<UnixMs>,
        _affected_bot_ids: Vec<BotId>,
    ) -> BoxFuture<'a, ()> {
        Box::pin(async move {})
    }

    fn report_credential_runtime_failure<'a>(
        &'a self,
        _credential_id: &'a CredentialId,
        _status: &'a str,
    ) -> BoxFuture<'a, ()> {
        Box::pin(async move {})
    }

    fn refresh_host_runtimes(&self, _fresh: bool) -> BoxFuture<'_, ()> {
        Box::pin(async {})
    }
}

async fn create_blank_bot(state: &BotsServiceState, name: &str) -> String {
    let created = state
        .create_bot(CreateBotRequest {
            name: name.to_owned(),
            preset: "blank".to_owned(),
            avatar: Some(BotAvatar { seed: 3, tone: 2 }),
            responsibility: "Keep the build green.".to_owned(),
            runtime: "local".to_owned(),
            agent_driver: "claude-code".to_owned(),
            imports: None,
        })
        .await
        .unwrap();
    created.bot.expect("created bot").id
}

#[test]
fn bots_schema_plan_owns_its_bots_sqlite_tables() {
    let plan = sigo_bots::schema_plan();
    assert_eq!(plan.namespace, "bots");
    let names: Vec<&str> = plan.migrations.iter().map(|m| m.name).collect();
    assert!(names.contains(&"create_bot_core_tables"));
    assert!(names.contains(&"create_bot_durable_turn_tables"));
    assert!(names.contains(&"create_bot_tasks_runs_and_delegated_tables"));
    assert!(names.contains(&"create_bot_delivery_proofs_table"));
    assert!(names.contains(&"latch_bot_context_taint"));
}

#[tokio::test]
async fn bots_facade_crud_materials_protocol_and_fake_clock_work_without_runtime() {
    let root = std::env::temp_dir().join(format!("sigo-bots-contract-{}", Uuid::new_v4()));
    let state_dir = root.join("state");
    sigo_store::ensure_private_dir(&state_dir).unwrap();
    let fake_clock = clock();
    let base = fake_clock.now().0;
    let activity = FakeActivity::new();
    let state = open_state(
        &state_dir,
        "env-contract",
        Some("Contract Mac"),
        &activity,
        Some(Arc::clone(&fake_clock)),
        common::SavedSocket(None),
    )
    .await;

    // 1. Create uses the injected FakeClock timestamp.
    let bot_id = create_blank_bot(&state, "Sentinel").await;
    let fetched = state
        .get_bot(&GetBotRequest {
            bot_id: bot_id.clone(),
            protocol_version: BOT_CONVERSATION_PROTOCOL_VERSION,
        })
        .await
        .unwrap();
    let bot = fetched.bot.expect("bot");
    assert_eq!(bot.created_at, base);
    assert_eq!(bot.updated_at, base);
    assert_eq!(bot.status, "active");

    // 2. Protocol mismatch carries the stable domain code.
    let mismatch = state
        .get_bot(&GetBotRequest {
            bot_id: bot_id.clone(),
            protocol_version: 99,
        })
        .await
        .unwrap_err();
    let trailer: Trailer = mismatch;
    assert_eq!(trailer.status, StatusCode::FailedPrecondition as i32);
    assert_eq!(
        trailer.domain_code,
        sigo_types::error::codes::BOT_CONVERSATION_VERSION_MISMATCH
    );

    // 3. Materials save advances with FakeClock and updates memory note count.
    fake_clock.advance(Duration::from_secs(5));
    let saved = state
        .save_document(SaveBotDocumentRequest {
            bot_id: bot_id.clone(),
            kind: "memory".to_owned(),
            content: "# Memory\n\n- One\n- Two\n".to_owned(),
        })
        .await
        .unwrap();
    let saved_bot = saved.bot.expect("saved bot");
    assert_eq!(saved_bot.memory_note_count, 2);
    assert_eq!(saved_bot.memory_updated_at, base + 5_000);
    assert_eq!(
        saved.document.expect("document").content,
        "# Memory\n\n- One\n- Two\n"
    );

    // 4. Directory handle reflects existence/active state, delete removes DB row and files.
    let directory = BotsStore::open_in_state_dir(&state_dir).await.unwrap();
    let parsed_id = BotId::try_from(bot_id.clone()).unwrap();
    assert!(directory.bot_exists(&parsed_id).await.unwrap());
    assert!(directory.is_bot_active(&parsed_id).await.unwrap());
    let deleted = state
        .delete_bot(DeleteBotRequest {
            bot_id: bot_id.clone(),
        })
        .await
        .unwrap();
    assert!(deleted.deleted);
    assert!(!directory.bot_exists(&parsed_id).await.unwrap());
    assert!(!state_dir.join("bots").join(&bot_id).exists());

    state.close().await;
    let _ = std::fs::remove_dir_all(&root);
}

#[tokio::test]
async fn turn_error_without_model_access_opens_error_decision_card() {
    let root = std::env::temp_dir().join(format!("sigo-bots-turn-err-{}", Uuid::new_v4()));
    let state_dir = root.join("state");
    sigo_store::ensure_private_dir(&state_dir).unwrap();
    let activity = FakeActivity::new();
    let state = open_state(
        &state_dir,
        "env-turn-err",
        Some("Err Mac"),
        &activity,
        Some(clock()),
        common::SavedSocket(None),
    )
    .await;
    let bot_id = create_blank_bot(&state, "ErrorBot").await;

    state
        .turns
        .send_message(SendBotMessageRequest {
            bot_id: bot_id.clone(),
            text: "Hello".to_owned(),
            operation_id: "op_contract_turn_error".to_owned(),
            untrusted_source: String::new(),
        })
        .await
        .unwrap();

    let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
    let mut found = false;
    while tokio::time::Instant::now() < deadline {
        let fetched = state
            .get_bot(&GetBotRequest {
                bot_id: bot_id.clone(),
                protocol_version: BOT_CONVERSATION_PROTOCOL_VERSION,
            })
            .await
            .unwrap();
        for raw in &fetched.decision_cards_json {
            let card: serde_json::Value = serde_json::from_str(raw).unwrap();
            if card["kind"] == "error"
                && card["status"] == "pending"
                && card["payload"]["failureCode"] == "model_access"
            {
                found = true;
                break;
            }
        }
        if found {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(
        found,
        "expected a pending error decision card with failureCode=model_access"
    );

    state.shutdown();
    state.close().await;
    let _ = std::fs::remove_dir_all(&root);
}

#[tokio::test]
async fn active_turns_token_cancels_in_flight_turn_at_durable_checkpoint() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let hold = tokio::spawn(async move {
        let mut held = Vec::new();
        while let Ok((stream, _)) = listener.accept().await {
            held.push(stream);
            tokio::time::sleep(Duration::from_secs(30)).await;
        }
    });

    let root = std::env::temp_dir().join(format!("sigo-bots-drain-{}", Uuid::new_v4()));
    let state_dir = root.join("state");
    sigo_store::ensure_private_dir(&state_dir).unwrap();
    let activity = FakeActivity::new();
    let active_turns_token = CancellationToken::new();
    let store = BotsStore::open_in_state_dir(&state_dir).await.unwrap();
    let config = Config::new(
        &state_dir,
        "env-drain".parse().unwrap(),
        Some("Drain Mac".to_owned()),
        store,
        Arc::new(activity.clone()),
        active_turns_token.clone(),
        CancellationToken::new(),
        TaskTracker::new(),
        Arc::new(common::SavedSocket(None)),
    )
    .with_clock(clock())
    .with_model_access(Arc::new(SlowModelAccess {
        base_url: format!("http://{addr}"),
    }));
    let state = Arc::new(BotsServiceState::open(config).await.unwrap());
    let bot_id = create_blank_bot(&state, "SlowBot").await;
    let mut running = state.turns.watch_running();
    assert!(!*running.borrow_and_update());

    state
        .turns
        .send_message(SendBotMessageRequest {
            bot_id: bot_id.clone(),
            text: "Start a slow turn".to_owned(),
            operation_id: "op_contract_drain".to_owned(),
            untrusted_source: String::new(),
        })
        .await
        .unwrap();

    let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
    while state
        .turns
        .active_turn_json(&bot_id.parse().unwrap())
        .is_empty()
    {
        assert!(
            tokio::time::Instant::now() < deadline,
            "turn never became active"
        );
        tokio::time::sleep(Duration::from_millis(10)).await;
    }

    assert!(running.has_changed().unwrap());
    assert!(*running.borrow_and_update());

    // Drain cancels active turns through active_turns_token; the turn settles at its durable
    // checkpoint with the Stopped notice instead of leaking an active session.
    active_turns_token.cancel();
    let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
    let mut stopped = false;
    while tokio::time::Instant::now() < deadline {
        let fetched = state
            .get_bot(&GetBotRequest {
                bot_id: bot_id.clone(),
                protocol_version: BOT_CONVERSATION_PROTOCOL_VERSION,
            })
            .await
            .unwrap();
        if fetched.active_turn_json.is_empty()
            && fetched
                .items
                .iter()
                .any(|item| item.kind == "system_notice" && item.text.contains("Stopped"))
        {
            stopped = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(
        stopped,
        "turn did not settle to a durable Stopped checkpoint"
    );
    assert!(!*running.borrow_and_update());

    state.shutdown();
    state.close().await;
    hold.abort();
    let _ = std::fs::remove_dir_all(&root);
}
