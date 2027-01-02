//! Black-box contract tests for the `sigo-bots` public facade: Bot CRUD/materials with
//! `FakeClock`, turn error cards, schema plan, and active-turn cancellation at durable checkpoints.

mod common;

use std::sync::Arc;
use std::time::Duration;

use common::{FakeActivity, clock, open_state};
use sigo_bots::{BOT_CONVERSATION_PROTOCOL_VERSION, BotsServiceState, BotsStore, Config};
use sigo_protocol::bots::v1::{
    BotAvatar, BotConversationItem, CreateBotRequest, DeleteBotRequest, GetBotConversationRequest,
    GetBotRequest, MarkBotReadRequest, NewBotAttachment, OutsideConversation,
    PutBotAttachmentRequest, RenameBotConversationRequest, SaveBotDocumentRequest,
    SendBotMessageRequest, UpdateBotRequest, put_bot_attachment_request::Target,
};
use sigo_rpc::{StatusCode, Trailer};
use sigo_types::id::BotId;
use sigo_types::time::Clock;
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;
use uuid::Uuid;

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

/// What the stream snapshot says of one Bot.
async fn stream_snapshot(state: &BotsServiceState, bot_id: &str) -> serde_json::Value {
    let bot: BotId = bot_id.parse().unwrap();
    let event = state.turns.build_snapshot_event(Some(&bot)).await;
    let event: serde_json::Value = serde_json::from_str(&event.unwrap().event_json).unwrap();
    event["conversation"].clone()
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
    assert_eq!(bot.owner_conversation_id, bot_id);
    assert_eq!(bot.owner_conversation_scope.as_deref(), Some("main"));
    assert_eq!(
        fetched.outside_conversations,
        Vec::<OutsideConversation>::new()
    );
    let main = state
        .get_bot_conversation(&GetBotConversationRequest {
            bot_id: bot_id.clone(),
            conversation_id: bot.owner_conversation_id.clone(),
        })
        .await
        .unwrap();
    assert_ne!(main.items, Vec::<BotConversationItem>::new());
    assert!(main.items.iter().all(|item| item.conversation_id == bot_id));
    assert_eq!(main.active_turn_json, "");
    // The stream snapshot leaves the content of every conversation to that read.
    let snapshot = stream_snapshot(&state, &bot_id).await;
    assert_eq!(snapshot["bot"]["id"], bot_id.as_str());
    assert_eq!(snapshot["activeTurns"], serde_json::json!([]));
    assert!(snapshot.get("items").is_none() && snapshot.get("activeTurn").is_none());
    let unknown = state
        .get_bot_conversation(&GetBotConversationRequest {
            bot_id: bot_id.clone(),
            conversation_id: "no_such_conversation".to_owned(),
        })
        .await
        .unwrap_err();
    let is_not_there = |error: &Trailer| {
        assert_eq!(error.status_code(), StatusCode::NotFound);
        assert_eq!(error.domain_code, "bot_conversation_not_found");
        assert_eq!(
            error.message,
            "This conversation was deleted. Write in the Main conversation or start a new one."
        );
    };
    is_not_there(&unknown);
    let renamed = state
        .turns
        .rename_conversation(&RenameBotConversationRequest {
            bot_id: bot_id.clone(),
            conversation_id: "no_such_conversation".to_owned(),
            title: "Plan".to_owned(),
        })
        .await;
    is_not_there(&renamed.unwrap_err());
    let refused = state
        .turns
        .rename_conversation(&RenameBotConversationRequest {
            bot_id: bot_id.clone(),
            conversation_id: bot.owner_conversation_id.clone(),
            title: "Plan".to_owned(),
        })
        .await
        .unwrap_err();
    assert_eq!(refused.domain_code, "bot_conversation_not_side");
    assert_eq!(
        refused.message,
        "The Main conversation cannot be renamed. Choose a Side conversation."
    );
    let other = create_blank_bot(&state, "Other").await;
    for conversation_id in [String::new(), other] {
        let malformed = conversation_id.is_empty();
        let error = state
            .turns
            .send_message(SendBotMessageRequest {
                wanted_at: None,
                bot_id: bot_id.clone(),
                conversation_id,
                text: "Wrong conversation".to_owned(),
                operation_id: "op_wrong_conversation".to_owned(),
                untrusted_source: String::new(),
                opens_conversation: false,
                attachment_ids: Vec::new(),
            })
            .await
            .unwrap_err();
        if malformed {
            assert_eq!(error.status_code(), StatusCode::InvalidArgument);
        } else {
            is_not_there(&error);
        }
    }
    assert_eq!(bot.created_at, base);
    assert_eq!(bot.updated_at, base);
    assert_eq!(bot.status, "active");

    let read = state
        .turns
        .mark_read(&MarkBotReadRequest {
            bot_id: bot_id.clone(),
            conversation_id: bot.owner_conversation_id,
            read_seq: bot.last_message_seq,
        })
        .await
        .unwrap()
        .bot
        .unwrap();
    assert_eq!(read.read_seq, bot.last_message_seq);
    assert!(!read.unread);

    // The picture changes to one that can be drawn, and to nothing else.
    let picture = |avatar| UpdateBotRequest {
        bot_id: bot_id.clone(),
        action: "change_avatar".to_owned(),
        avatar,
        ..Default::default()
    };
    let changed = BotAvatar { seed: 41, tone: 5 };
    let updated = state.update_bot(&picture(Some(changed))).await.unwrap();
    assert_eq!(updated.bot.unwrap().avatar, Some(changed));
    for avatar in [
        None,
        Some(BotAvatar { seed: 0, tone: 1 }),
        Some(BotAvatar { seed: 1, tone: 6 }),
    ] {
        let error = state.update_bot(&picture(avatar)).await.unwrap_err();
        assert_eq!(error.status_code(), StatusCode::InvalidArgument);
    }
    let kept = state
        .get_bot(&GetBotRequest {
            bot_id: bot_id.clone(),
            protocol_version: BOT_CONVERSATION_PROTOCOL_VERSION,
        })
        .await
        .unwrap();
    assert_eq!(kept.bot.unwrap().avatar, Some(changed));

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
            wanted_at: None,
            conversation_id: bot_id.clone(),
            bot_id: bot_id.clone(),
            text: "Hello".to_owned(),
            operation_id: "op_contract_turn_error".to_owned(),
            untrusted_source: String::new(),
            opens_conversation: false,
            attachment_ids: Vec::new(),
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
            assert_eq!(card["conversationId"], bot_id);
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
async fn a_message_names_the_operation_that_sent_it_and_a_repeat_adds_nothing() {
    let root = std::env::temp_dir().join(format!("sigo-bots-operation-{}", Uuid::new_v4()));
    let state_dir = root.join("state");
    sigo_store::ensure_private_dir(&state_dir).unwrap();
    let activity = FakeActivity::new();
    let state = open_state(
        &state_dir,
        "env-operation",
        Some("Op Mac"),
        &activity,
        Some(clock()),
        common::SavedSocket(None),
    )
    .await;
    let bot_id = create_blank_bot(&state, "OperationBot").await;
    let message = |operation: &str| SendBotMessageRequest {
        wanted_at: None,
        conversation_id: bot_id.clone(),
        bot_id: bot_id.clone(),
        text: "Hello".to_owned(),
        operation_id: operation.to_owned(),
        untrusted_source: String::new(),
        opens_conversation: false,
        attachment_ids: Vec::new(),
    };

    let first = state.turns.send_message(message("op_first")).await.unwrap();
    let again = state.turns.send_message(message("op_first")).await.unwrap();
    assert_eq!(again.user_item, first.user_item);
    assert_eq!(again.turn_id, first.turn_id);
    state
        .turns
        .send_message(message("op_second"))
        .await
        .unwrap();

    let read = state
        .get_bot_conversation(&GetBotConversationRequest {
            bot_id: bot_id.clone(),
            conversation_id: bot_id.clone(),
        })
        .await
        .unwrap();
    let operations: Vec<serde_json::Value> = read
        .items
        .iter()
        .filter(|item| item.kind == "user_message")
        .map(|item| {
            serde_json::from_str::<serde_json::Value>(&item.payload_json).unwrap()["operationId"]
                .clone()
        })
        .collect();
    assert_eq!(operations, ["op_first", "op_second"]);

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
    .with_model_access(Arc::new(common::HttpModelAccess {
        protocol: "openai-completions",
        base_url: format!("http://{addr}"),
    }));
    let state = Arc::new(BotsServiceState::open(config).await.unwrap());
    let bot_id = create_blank_bot(&state, "SlowBot").await;
    let mut running = state.turns.watch_running();
    assert!(!*running.borrow_and_update());

    state
        .turns
        .send_message(SendBotMessageRequest {
            wanted_at: None,
            conversation_id: bot_id.clone(),
            bot_id: bot_id.clone(),
            text: "Start a slow turn".to_owned(),
            operation_id: "op_contract_drain".to_owned(),
            untrusted_source: String::new(),
            opens_conversation: false,
            attachment_ids: Vec::new(),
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
    // The stream snapshot names the running turn with its conversation.
    let turns = stream_snapshot(&state, &bot_id).await["activeTurns"].clone();
    assert_eq!(turns.as_array().unwrap().len(), 1);
    assert_eq!(turns[0]["conversationId"], bot_id.as_str());

    // Drain cancels active turns through active_turns_token; the turn settles at its durable
    // checkpoint with the Stopped notice instead of leaking an active session.
    active_turns_token.cancel();
    let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
    let mut stopped = false;
    while tokio::time::Instant::now() < deadline {
        let fetched = state
            .get_bot_conversation(&GetBotConversationRequest {
                bot_id: bot_id.clone(),
                conversation_id: bot_id.clone(),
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

#[tokio::test]
async fn an_attachment_that_is_never_sent_is_gone_after_a_day() {
    let root = std::env::temp_dir().join(format!("sigo-bots-staged-{}", Uuid::new_v4()));
    let state_dir = root.join("state");
    sigo_store::ensure_private_dir(&state_dir).unwrap();
    let clock = clock();
    let start = async || {
        open_state(
            &state_dir,
            "env-staged",
            None,
            &FakeActivity::new(),
            Some(Arc::clone(&clock)),
            common::SavedSocket(None),
        )
        .await
    };
    let state = start().await;
    let bot = create_blank_bot(&state, "Ada").await;
    let mut picture = std::io::Cursor::new(Vec::new());
    image::RgbImage::new(3, 2)
        .write_to(&mut picture, image::ImageFormat::Png)
        .unwrap();
    let put = |operation: &str| PutBotAttachmentRequest {
        bot_id: bot.clone(),
        target: Some(Target::New(NewBotAttachment {
            conversation_id: bot.clone(),
            operation_id: operation.to_owned(),
            name: String::new(),
        })),
        data: picture.get_ref().clone(),
    };
    let first = state.put_attachment(put("first")).await.unwrap();
    let first = first.attachment.unwrap();
    assert_eq!(first.name, "image.png");
    clock.advance(Duration::from_secs(86_399));
    let second = state.put_attachment(put("second")).await.unwrap();
    let second = second.attachment.unwrap().id;
    let files = || {
        let dir = state_dir.join("bots").join(&bot).join("attachments");
        let mut names: Vec<_> = std::fs::read_dir(dir)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .filter(|name| !name.contains('.'))
            .collect();
        names.sort();
        names
    };
    assert_eq!(files().len(), 2);
    clock.advance(Duration::from_secs(1));
    // The next upload clears it, and so does a start.
    let third = state.put_attachment(put("third")).await.unwrap();
    let mut left = vec![second, third.attachment.unwrap().id];
    left.sort();
    assert_eq!(files(), left);
    state.close().await;
    clock.advance(Duration::from_hours(24));
    let state = start().await;
    assert_eq!(files(), Vec::<String>::new());
    state.close().await;
    std::fs::remove_dir_all(root).unwrap();
}
