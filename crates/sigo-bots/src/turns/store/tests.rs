use super::*;
use crate::attachments::PicturesSeen;
use crate::memory::HeldMemory;
use crate::store::{BotStore, InsertBotRecord};
use crate::turn_machine::{
    CardStatus, ToolCallStatus, TurnEffect, TurnError, TurnEvent, TurnStatus, step,
};
use crate::turns::provider::BrainMessage;
use sigo_store::ensure_private_dir;
use sigo_types::id::{DecisionCardId, TurnId};
use sigo_types::time::UnixMs;
use uuid::Uuid;

fn test_msg(role: &str, text: &str) -> BrainMessage {
    BrainMessage::new(role, text.to_owned())
}

async fn seed_test_bot(store: &BotStore, bot_id: &str) {
    let _ = store
        .insert_bot_with_opening(InsertBotRecord {
            id: bot_id.parse().unwrap(),
            environment_id: "env_test".parse().unwrap(),
            name: "CursorBot".to_owned(),
            preset: "blank".to_owned(),
            avatar_seed: 1,
            avatar_tone: 1,
            responsibility: "Testing durable CLI cursors".to_owned(),
            runtime: "local".to_owned(),
            agent_driver: "claude-code".to_owned(),
            now_ms: 1_000,
            memory_note_count: 0,
            notice_item_id: format!("item_n_{bot_id}").parse().unwrap(),
            created_notice_text: "Created".to_owned(),
            greeting_item_id: format!("item_g_{bot_id}").parse().unwrap(),
            opening_turn_id: format!("turn_g_{bot_id}").parse().unwrap(),
            opening_text: "Hello!".to_owned(),
            opening_preview: "Hello!".to_owned(),
        })
        .await
        .unwrap();
}

#[test]
fn a_cursor_covers_the_attachments_that_the_session_has_seen() {
    use crate::attachments::{Attachment, AttachmentBytes, AttachmentKind, RemovedReason, Sight};
    let hash = |id: &'static str, bytes: AttachmentBytes, sight: Sight| {
        let image = Attachment {
            id: id.parse().unwrap(),
            name: "a.png".to_owned(),
            media_type: "image/png".to_owned(),
            size: 9,
            kind: AttachmentKind::Image {
                width: 2,
                height: 1,
            },
            bytes,
            quoted: false,
        };
        let message = BrainMessage {
            attachments: vec![image],
            sight,
            ..test_msg("user", "Look")
        };
        let model = "claude-sonnet-4-5".parse().unwrap();
        compute_cli_cursor_prefix_hash(basis("claude-agent-sdk", &model, ""), &[message])
    };
    let sees = |id: &str| Sight::Sees(vec![id.parse().unwrap()]);
    let removed = AttachmentBytes::Removed {
        reason: RemovedReason::ByOwner,
    };
    let seen = hash("att_1", AttachmentBytes::Kept, sees("att_1"));
    assert_eq!(seen, hash("att_1", AttachmentBytes::Kept, sees("att_1")));
    for other in [
        hash("att_2", AttachmentBytes::Kept, sees("att_2")),
        // Pushed out by newer ones, not seen by the model of before, or removed.
        hash("att_1", AttachmentBytes::Kept, Sight::Sees(Vec::new())),
        hash("att_1", AttachmentBytes::Kept, Sight::Blind),
        hash("att_1", removed, Sight::Sees(Vec::new())),
    ] {
        assert_ne!(seen, other);
    }
}

fn basis<'a>(
    adapter: &'a str,
    model_id: &'a ModelId,
    system_prompt: &'a str,
) -> CliSessionBasis<'a> {
    CliSessionBasis {
        adapter,
        model_id,
        system_prompt,
        tools: &[],
    }
}

/// A session has the calls of its tools in it, and a CLI reads the tools once.
#[test]
fn a_session_does_not_go_on_with_other_tools() {
    let tool = |name: &str, description: &str| BrainToolSpec {
        name: name.to_owned(),
        description: description.to_owned(),
        parameters: serde_json::json!({"type": "object"}),
    };
    let model = "default".parse().unwrap();
    let hash = |tools: &[_]| {
        let basis = CliSessionBasis {
            tools,
            ..basis("claude-agent-sdk", &model, "")
        };
        compute_cli_cursor_prefix_hash(basis, &[])
    };
    let both = [tool("read", "Reads"), tool("write", "Writes")];
    assert_eq!(hash(&both), hash(&both.clone()));
    assert_ne!(hash(&both), hash(&both[..1]));
    assert_ne!(
        hash(&both[..1]),
        hash(&[tool("read", "Reads what you name")])
    );
}

#[tokio::test]
async fn cli_cursor_persists_across_reopen_and_invalidates_on_tuple_change() {
    let dir = std::env::temp_dir().join(format!("sigo-cursor-test-{}", Uuid::new_v4()));
    ensure_private_dir(&dir).unwrap();

    let messages_turn1 = vec![
        test_msg("assistant", "Hello!"),
        test_msg("user", "Turn 1"),
        test_msg("assistant", "Reply 1"),
    ];
    let sys_v1 = "<soul>\nBe concise.\n</soul>";

    {
        let bot_store = BotStore::open_in_state_dir(&dir).await.unwrap();
        seed_test_bot(&bot_store, "bot_1").await;
        let turn_store = TurnStore::new(bot_store.sqlite().clone());

        let prefix_hash = compute_cli_cursor_prefix_hash(
            basis(
                "claude-agent-sdk",
                &"claude-sonnet-4-5".parse().unwrap(),
                sys_v1,
            ),
            &messages_turn1,
        );
        turn_store
            .upsert_cli_cursor(
                CliCursorRecord {
                    conversation_id: "bot_1".parse().unwrap(),
                    bot_id: "bot_1".parse().unwrap(),
                    adapter: "claude-agent-sdk".to_owned(),
                    compaction_epoch: 0,
                    cli_session_id: "sess_alpha".parse().unwrap(),
                    synced_message_count: u32::try_from(messages_turn1.len()).unwrap(),
                    prefix_hash,
                    updated_at: 2_000,
                    memory: HeldMemory::default(),
                },
                PicturesSeen::default(),
            )
            .await
            .unwrap();
        bot_store.close().await;
    }

    // Reopen SQLite store to simulate Runtime process restart.
    let bot_store = BotStore::open_in_state_dir(&dir).await.unwrap();
    let turn_store = TurnStore::new(bot_store.sqlite().clone());

    let mut messages_turn2 = messages_turn1.clone();
    messages_turn2.push(test_msg("user", "Turn 2"));

    // 1. Exact 4-tuple match -> Resume at delta_start_index = 3.
    let res = turn_store
        .resolve_cli_cursor(
            &"bot_1".parse().unwrap(),
            0,
            basis(
                "claude-agent-sdk",
                &"claude-sonnet-4-5".parse().unwrap(),
                sys_v1,
            ),
            &messages_turn2,
        )
        .await
        .unwrap();
    assert_eq!(
        res,
        CliCursorResolution::Resume {
            cli_session_id: "sess_alpha".parse().unwrap(),
            delta_start_index: 3,
        }
    );

    // 2. Switching model_id invalidates & deletes cursor -> Seed.
    let model_changed = turn_store
        .resolve_cli_cursor(
            &"bot_1".parse().unwrap(),
            0,
            basis(
                "claude-agent-sdk",
                &"claude-opus-4-5".parse().unwrap(),
                sys_v1,
            ),
            &messages_turn2,
        )
        .await
        .unwrap();
    assert_eq!(model_changed, CliCursorResolution::Seed);
    assert!(
        turn_store
            .get_cli_cursor(&"bot_1".parse().unwrap(), "claude-agent-sdk", 0)
            .await
            .unwrap()
            .is_none()
    );

    // Re-save cursor to test prompt-change invalidation.
    let prefix_hash = compute_cli_cursor_prefix_hash(
        basis(
            "claude-agent-sdk",
            &"claude-sonnet-4-5".parse().unwrap(),
            sys_v1,
        ),
        &messages_turn1,
    );
    turn_store
        .upsert_cli_cursor(
            CliCursorRecord {
                conversation_id: "bot_1".parse().unwrap(),
                bot_id: "bot_1".parse().unwrap(),
                adapter: "claude-agent-sdk".to_owned(),
                compaction_epoch: 0,
                cli_session_id: "sess_beta".parse().unwrap(),
                synced_message_count: u32::try_from(messages_turn1.len()).unwrap(),
                prefix_hash,
                updated_at: 3_000,
                memory: HeldMemory::default(),
            },
            PicturesSeen::default(),
        )
        .await
        .unwrap();

    // 3. System prompt changed -> Seed & deleted.
    let prompt_changed = turn_store
        .resolve_cli_cursor(
            &"bot_1".parse().unwrap(),
            0,
            basis(
                "claude-agent-sdk",
                &"claude-sonnet-4-5".parse().unwrap(),
                "<soul>\nUpdated soul.\n</soul>",
            ),
            &messages_turn2,
        )
        .await
        .unwrap();
    assert_eq!(prompt_changed, CliCursorResolution::Seed);

    // 4. Compaction epoch bump deletes prior epoch cursors atomically.
    let prefix_hash = compute_cli_cursor_prefix_hash(
        basis("codex-app-server", &"gpt-5-codex".parse().unwrap(), sys_v1),
        &messages_turn1,
    );
    turn_store
        .upsert_cli_cursor(
            CliCursorRecord {
                conversation_id: "bot_1".parse().unwrap(),
                bot_id: "bot_1".parse().unwrap(),
                adapter: "codex-app-server".to_owned(),
                compaction_epoch: 0,
                cli_session_id: "thread_1".parse().unwrap(),
                synced_message_count: u32::try_from(messages_turn1.len()).unwrap(),
                prefix_hash,
                updated_at: 4_000,
                memory: HeldMemory::default(),
            },
            PicturesSeen::default(),
        )
        .await
        .unwrap();
    let started = turn_store
        .start_clean_context(&"bot_1".parse().unwrap(), &"bot_1".parse().unwrap(), 5_000)
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    assert_eq!(started.checkpoint.compaction_epoch, 1);
    assert!(
        turn_store
            .get_cli_cursor(&"bot_1".parse().unwrap(), "codex-app-server", 0)
            .await
            .unwrap()
            .is_none()
    );

    bot_store.close().await;
    let _ = std::fs::remove_dir_all(&dir);
}

async fn insert_turn(store: &TurnStore, turn_id: &str, tainted: bool, now_ms: i64) {
    store
        .insert_user_turn_and_message(InsertUserTurnInput {
            unanswerable: Unanswerable::Refuse,
            wanted_at: None,
            opens: None,
            conversation_id: sigo_types::id::ConversationId::owner(&"bot_1".parse().unwrap()),
            speaker: None,
            bot_id: "bot_1".parse().unwrap(),
            turn_id: turn_id.parse().unwrap(),
            operation_id: format!("op_{turn_id}").parse().unwrap(),
            display_text: "Look at this".to_owned(),
            source: crate::MessageSource::TrustedDevice,
            quote: None,
            attachments: crate::MessageAttachments::default(),
            staged_in: None,
            prompt_text: "Look at this".to_owned(),
            tainted,
            taint_source: None,
            reply_to_card_id: None,
            reply_to_title: None,
            reply: crate::turns::TurnReply::Always,
            now_ms,
        })
        .await
        .unwrap()
        .accepted()
        .unwrap();
}

/// Effects of an unapproved `bot_create_task` call without a command.
async fn create_task_effects(store: &TurnStore, turn_id: &str) -> Vec<TurnEffect> {
    let state = store
        .load_bot_durable_state(&"bot_1".parse().unwrap())
        .await
        .unwrap()
        .unwrap();
    let event = TurnEvent::ToolCall {
        turn_id: turn_id.parse().unwrap(),
        call_id: format!("call_{turn_id}").parse().unwrap(),
        tool_name: "bot_create_task".to_owned(),
        effect: ToolEffect::OwnWrite,
        args: serde_json::json!({ "title": "Injected" }),
        approved_for_call: false,
        expires_at: None,
    };
    step(state, event, UnixMs(9_000)).unwrap().1
}

#[tokio::test]
async fn a_settled_tainted_turn_parks_the_next_turns_own_write_until_a_clean_start() {
    let dir = std::env::temp_dir().join(format!("sigo-context-taint-{}", Uuid::new_v4()));
    ensure_private_dir(&dir).unwrap();
    let bot_store = BotStore::open_in_state_dir(&dir).await.unwrap();
    seed_test_bot(&bot_store, "bot_1").await;
    let store = TurnStore::new(bot_store.sqlite().clone());

    insert_turn(&store, "turn_a", true, 2_000).await;
    store
        .settle_turn_done(
            &"bot_1".parse().unwrap(),
            &"turn_a".parse().unwrap(),
            "Read it.",
            &[],
            10,
            2_010,
        )
        .await
        .unwrap()
        .unwrap();
    insert_turn(&store, "turn_b", false, 3_000).await;
    assert!(matches!(
        create_task_effects(&store, "turn_b").await.as_slice(),
        [TurnEffect::ParkTurn { .. }]
    ));

    // The turn itself blocks a clean start until it ends.
    assert!(matches!(
        store
            .start_clean_context(&"bot_1".parse().unwrap(), &"bot_1".parse().unwrap(), 3_005)
            .await
            .unwrap(),
        Some(Err(TurnError::TurnNotSettled { .. }))
    ));
    store
        .settle_turn_done(
            &"bot_1".parse().unwrap(),
            &"turn_b".parse().unwrap(),
            "Done.",
            &[],
            10,
            3_010,
        )
        .await
        .unwrap()
        .unwrap();
    store
        .start_clean_context(&"bot_1".parse().unwrap(), &"bot_1".parse().unwrap(), 4_000)
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    insert_turn(&store, "turn_c", false, 5_000).await;
    assert!(matches!(
        create_task_effects(&store, "turn_c").await.as_slice(),
        [
            TurnEffect::RecordToolInFlight { .. },
            TurnEffect::ExecuteTool { tainted: false, .. }
        ]
    ));

    bot_store.close().await;
    let _ = std::fs::remove_dir_all(&dir);
}

/// A turn that waits on a card which expires at `10_000`, in a store of its own.
async fn parked_until_10_000(
    name: &str,
) -> (std::path::PathBuf, BotStore, TurnStore, DecisionCardId) {
    let dir = std::env::temp_dir().join(format!("sigo-{name}-{}", Uuid::new_v4()));
    ensure_private_dir(&dir).unwrap();
    let bot_store = BotStore::open_in_state_dir(&dir).await.unwrap();
    seed_test_bot(&bot_store, "bot_1").await;
    let store = TurnStore::new(bot_store.sqlite().clone());
    insert_turn(&store, "turn_a", true, 2_000).await;
    let state = store
        .load_bot_durable_state(&"bot_1".parse().unwrap())
        .await
        .unwrap()
        .unwrap();
    let event = TurnEvent::ToolCall {
        turn_id: "turn_a".parse().unwrap(),
        call_id: "call_a".parse().unwrap(),
        tool_name: "bot_update_memory".to_owned(),
        effect: ToolEffect::OwnWrite,
        args: serde_json::json!({ "content": "x" }),
        approved_for_call: false,
        expires_at: Some(10_000),
    };
    let effects = step(state, event, UnixMs(3_000)).unwrap().1;
    store
        .sqlite
        .write_async(move |conn| {
            for effect in &effects {
                machine::apply_effect_tx(conn, effect)?;
            }
            Ok(())
        })
        .await
        .unwrap();
    let state = store
        .load_bot_durable_state(&"bot_1".parse().unwrap())
        .await
        .unwrap()
        .unwrap();
    let card = state.cards[0].id.clone();
    (dir, bot_store, store, card)
}

#[tokio::test]
async fn an_expired_card_ends_its_turn_alike_when_answered_and_at_startup() {
    let (dir, bots, answered, card) = parked_until_10_000("expired-answered").await;
    let approve = serde_json::json!({ "decision": "approve" });
    let outcome = answered
        .answer_decision_card(
            &"bot_1".parse().unwrap(),
            &card,
            1,
            &approve,
            "Mac",
            11_000,
            None,
        )
        .await
        .unwrap();
    assert!(matches!(
        outcome,
        AnswerCardOutcome::Rejected {
            reason: "expired",
            ..
        }
    ));
    let (other_dir, other_bots, restarted, _) = parked_until_10_000("expired-startup").await;
    restarted.reconcile_on_startup(11_000, "Mac").await.unwrap();

    for store in [&answered, &restarted] {
        let state = store
            .load_bot_durable_state(&"bot_1".parse().unwrap())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(state.cards[0].status, CardStatus::Expired);
        assert_eq!(state.turns[0].progress.status, TurnStatus::Failed);
        assert_eq!(state.turns[0].progress.finished_at, Some(11_000));
        assert_eq!(state.tool_calls[0].status, ToolCallStatus::Committed);
        assert!(state.tool_calls[0].result.as_ref().unwrap().is_error);
    }
    bots.close().await;
    other_bots.close().await;
    let _ = std::fs::remove_dir_all(&dir);
    let _ = std::fs::remove_dir_all(&other_dir);
}

#[tokio::test]
async fn legacy_turn_and_card_ids_round_trip_without_changing_their_bytes() {
    let dir = std::env::temp_dir().join(format!("sigo-turn-ids-{}", Uuid::new_v4()));
    ensure_private_dir(&dir).unwrap();
    let bot_store = BotStore::open_in_state_dir(&dir).await.unwrap();
    seed_test_bot(&bot_store, "bot_1").await;
    let store = TurnStore::new(bot_store.sqlite().clone());
    let sql = "INSERT INTO bot_turns
        (id, bot_id, conversation_id, operation_id, kind, status, tainted, started_at, prompt_text, updated_at)
        VALUES ('turn:7', 'bot_1', 'bot_1', 'op:旧/7', 'user', 'running', 0, 1, 'Hello', 1)";
    store
        .sqlite()
        .write_async(move |conn| {
            conn.execute(sql, [])?;
            conn.execute(
                "INSERT INTO bot_decision_cards
                (id, scope_id, conversation_id, kind, intent_hash, status, payload_json, created_at, updated_at)
             VALUES ('card:旧/7', 'bot_1', 'bot_1', 'question', 'i7', 'pending', ?1, 2, 3)",
                [r#"{"taskId":"task:旧/7"}"#],
            )?;
            Ok(())
        })
        .await
        .unwrap();

    let card = store
        .get_decision_card(&"card:旧/7".parse().unwrap())
        .await
        .unwrap()
        .unwrap();
    let bytes = serde_json::to_string(&card).unwrap();
    assert_eq!(
        bytes,
        r#"{"id":"card:旧/7","conversationId":"bot_1","botId":"bot_1","taskId":"task:旧/7","kind":"question","status":"pending","version":1,"payload":{"taskId":"task:旧/7"},"createdAt":2,"updatedAt":3}"#
    );
    assert_eq!(
        serde_json::from_str::<DecisionCardView>(&bytes).unwrap(),
        card
    );

    let state = store
        .load_bot_durable_state(&"bot_1".parse().unwrap())
        .await
        .unwrap()
        .unwrap();
    let (next, effects) = step(
        state,
        TurnEvent::CompactionRequired {
            turn_id: "turn:7".parse().unwrap(),
        },
        UnixMs(4),
    )
    .unwrap();
    for effect in &effects {
        store.apply_turn_effect(effect).await.unwrap();
    }
    let reopened = store
        .load_bot_durable_state(&"bot_1".parse().unwrap())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(reopened, next);
    let turn = store
        .get_turn_by_operation_id(&"bot_1".parse().unwrap(), &"op:旧/7".parse().unwrap())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(turn.id.as_str(), "turn:7");
    assert_eq!(turn.prompt_text.as_deref(), Some("Hello"));

    bot_store.close().await;
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn session_cursors_survive_another_conversations_reset() {
    let dir = std::env::temp_dir().join(format!("sigo-cursor-test-{}", Uuid::new_v4()));
    ensure_private_dir(&dir).unwrap();
    let bot_store = BotStore::open_in_state_dir(&dir).await.unwrap();
    seed_test_bot(&bot_store, "bot_1").await;
    let store = TurnStore::new(bot_store.sqlite().clone());
    let bot = "bot_1".parse().unwrap();
    let group = "group".parse().unwrap();
    let owner = sigo_types::id::ConversationId::owner(&bot);
    store
        .open_outside(
            &bot,
            &group,
            "Group".into(),
            "Source".into(),
            crate::OutsideAccess::AnswerOnly,
            1_000,
        )
        .await
        .unwrap();
    for (conversation, session) in [(&owner, "one"), (&group, "two")] {
        store
            .upsert_cli_cursor(
                CliCursorRecord {
                    conversation_id: conversation.clone(),
                    bot_id: bot.clone(),
                    adapter: "codex".into(),
                    compaction_epoch: 0,
                    cli_session_id: session.parse().unwrap(),
                    synced_message_count: 1,
                    prefix_hash: "hash".into(),
                    updated_at: 2_000,
                    memory: HeldMemory::default(),
                },
                PicturesSeen::default(),
            )
            .await
            .unwrap();
    }
    assert_eq!(
        store
            .get_cli_cursor(&group, "codex", 0)
            .await
            .unwrap()
            .unwrap()
            .cli_session_id
            .as_str(),
        "two"
    );
    store
        .start_clean_context(&bot, &group, 3_000)
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    assert!(
        store
            .get_cli_cursor(&group, "codex", 0)
            .await
            .unwrap()
            .is_none()
    );
    assert_eq!(
        store
            .get_cli_cursor(&owner, "codex", 0)
            .await
            .unwrap()
            .unwrap()
            .cli_session_id
            .as_str(),
        "one"
    );
    bot_store.close().await;
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn a_settled_place_question_survives_a_restart_before_the_engine_starts_the_wake() {
    let (intent, payload) = crate::foreman::place_question(&"task_a".parse().unwrap(), "Fix login");
    let prompt = answer_after_restart(&intent, &payload, "/project").await;
    assert!(prompt.contains("Task task_a"));
    assert!(prompt.contains("/project"));
}

#[tokio::test]
async fn a_settled_owner_question_survives_a_restart_before_the_engine_starts_the_wake() {
    let payload = serde_json::json!({
        "turnId": "turn_g_bot_1", "title": "Which branch?", "prompt": "Which branch?",
        "options": [{"key": "1", "label": "Main"}], "answerableOn": "typing", "allowFreeText": true
    });
    let prompt = answer_after_restart("branch", &payload, "Preview").await;
    assert!(prompt.contains("Which branch?"));
    assert!(prompt.contains("Preview"));
}

async fn answer_after_restart(intent: &str, payload: &Value, text: &str) -> String {
    let dir = std::env::temp_dir().join(format!("sigo-place-answer-{}", Uuid::new_v4()));
    ensure_private_dir(&dir).unwrap();
    let bot = "bot_1".parse().unwrap();
    let bots = BotStore::open_in_state_dir(&dir).await.unwrap();
    seed_test_bot(&bots, "bot_1").await;
    let store = TurnStore::new(bots.sqlite().clone());
    let card = store
        .open_decision_card((&bot, None), "question", intent, payload, None, 2_000)
        .await
        .unwrap()
        .unwrap()
        .card;
    let answer = serde_json::json!({"kind":"text","text":text});
    let settle = || store.answer_decision_card(&bot, &card.id, 1, &answer, "Mac", 3_000, None);
    assert!(matches!(
        settle().await.unwrap(),
        AnswerCardOutcome::Answered { .. }
    ));
    assert!(matches!(
        settle().await.unwrap(),
        AnswerCardOutcome::Rejected { .. }
    ));
    bots.close().await;

    let bots = BotStore::open_in_state_dir(&dir).await.unwrap();
    let store = TurnStore::new(bots.sqlite().clone());
    store.reconcile_on_startup(4_000, "Mac").await.unwrap();
    let turns = store.claim_waiting(&bot, 4_000).await.unwrap();
    assert_eq!(turns.len(), 1);
    assert_eq!(turns[0].conversation_id, card.conversation_id);
    let prompt = turns[0].prompt_text.clone().unwrap();
    bots.close().await;
    std::fs::remove_dir_all(&dir).unwrap();
    prompt
}

#[tokio::test]
async fn typed_words_that_answer_a_question_are_kept_as_a_message_in_the_main_conversation() {
    let dir = std::env::temp_dir().join(format!("sigo-typed-answer-{}", Uuid::new_v4()));
    ensure_private_dir(&dir).unwrap();
    let bot = "bot_1".parse().unwrap();
    let bots = BotStore::open_in_state_dir(&dir).await.unwrap();
    seed_test_bot(&bots, "bot_1").await;
    let store = TurnStore::new(bots.sqlite().clone());
    let (intent, payload) = crate::foreman::place_question(&"task_a".parse().unwrap(), "Fix login");
    let card = store
        .open_decision_card((&bot, None), "question", &intent, &payload, None, 2_000)
        .await
        .unwrap()
        .unwrap()
        .card;

    let (item, summary) = store
        .append_decision_reply_item(&bot, &card, "/project", 3_000)
        .await
        .unwrap()
        .unwrap();

    assert_eq!(item.conversation_id, summary.owner_conversation_id);
    assert_eq!(item.text, "/project");
    let payload: Value = serde_json::from_str(&item.payload_json).unwrap();
    assert_eq!(payload["replyToCardId"], card.id.as_str());
    bots.close().await;
    std::fs::remove_dir_all(&dir).unwrap();
}

#[tokio::test]
async fn a_settled_connection_wait_cannot_overtake_an_owner_turn_claimed_before_registration() {
    use crate::turn_machine::{ConnectionWait, ConnectionWaitEnd, ConnectionWaitKind};
    let dir = std::env::temp_dir().join(format!("sigo-owner-slot-{}", Uuid::new_v4()));
    ensure_private_dir(&dir).unwrap();
    let bot = "bot_1".parse().unwrap();
    let bots = BotStore::open_in_state_dir(&dir).await.unwrap();
    seed_test_bot(&bots, "bot_1").await;
    let store = TurnStore::new(bots.sqlite().clone());
    insert_turn(&store, "turn_a", false, 2_000).await;
    let wait = ConnectionWait {
        turn_id: "turn_a".parse().unwrap(),
        call_id: "call_a".parse().unwrap(),
        tool_name: "connectors_request_connection".to_owned(),
        effect: ToolEffect::Read,
        args: serde_json::json!({}),
        kind: ConnectionWaitKind::Request,
        intent_hash: "linear".to_owned(),
        card_payload: serde_json::json!({"service":"Linear"}),
    };
    store
        .wait_for_connection(&bot, wait, 3_000)
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    let card = store.open_connector_cards().await.unwrap().remove(0);
    bots.set_status(&bot, "paused", 4_000).await.unwrap();
    store
        .end_connection_wait(
            &bot,
            &card.id,
            card.version,
            ConnectionWaitEnd::Granted,
            5_000,
        )
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    let (intent, payload) = crate::foreman::place_question(&"task_a".parse().unwrap(), "Fix login");
    let question = store
        .open_decision_card((&bot, None), "question", &intent, &payload, None, 6_000)
        .await
        .unwrap()
        .unwrap()
        .card;
    let answer = serde_json::json!({"kind":"text","text":"/project"});
    store
        .answer_decision_card(&bot, &question.id, 1, &answer, "Mac", 7_000, None)
        .await
        .unwrap();
    bots.set_status(&bot, "active", 8_000).await.unwrap();
    let wake = store.claim_waiting(&bot, 8_001).await.unwrap().remove(0);
    assert!(
        store
            .next_turn_goes_on(&bot, 8_002)
            .await
            .unwrap()
            .is_none()
    );
    store
        .settle_turn_done(&bot, &wake.id, "Done.", &[], 10, 8_003)
        .await
        .unwrap()
        .unwrap();
    let (resumed, _) = store.next_turn_goes_on(&bot, 8_004).await.unwrap().unwrap();
    assert_eq!(resumed.id.as_str(), "turn_a");
    bots.close().await;
    std::fs::remove_dir_all(&dir).unwrap();
}

#[tokio::test]
async fn startup_stops_work_left_in_closed_outside_conversations_once() {
    let dir = std::env::temp_dir().join(format!("sigo-ended-{}", Uuid::new_v4()));
    ensure_private_dir(&dir).unwrap();
    let bot = "bot_1".parse().unwrap();
    let bots = BotStore::open_in_state_dir(&dir).await.unwrap();
    seed_test_bot(&bots, "bot_1").await;
    let store = TurnStore::new(bots.sqlite().clone());
    let mut closed = Vec::new();
    for n in 1..=4 {
        let group = format!("group_{n}").parse().unwrap();
        store
            .open_outside(
                &bot,
                &group,
                "Group".to_owned(),
                "Source".to_owned(),
                crate::OutsideAccess::AnswerOnly,
                2_000,
            )
            .await
            .unwrap();
        let turn = store
            .insert_user_turn_and_message(InsertUserTurnInput {
                unanswerable: Unanswerable::Refuse,
                wanted_at: None,
                opens: None,
                conversation_id: group.clone(),
                speaker: Some("Mei".to_owned()),
                bot_id: bot.clone(),
                turn_id: format!("turn_{n}").parse().unwrap(),
                operation_id: "op".parse().unwrap(),
                display_text: "Hello".to_owned(),
                source: crate::MessageSource::Untrusted {
                    label: "Source".to_owned(),
                },
                quote: None,
                attachments: crate::MessageAttachments::default(),
                staged_in: None,
                prompt_text: "Hello".to_owned(),
                tainted: true,
                taint_source: None,
                reply_to_card_id: None,
                reply_to_title: None,
                reply: crate::turns::TurnReply::Always,
                now_ms: 2_001,
            })
            .await
            .unwrap()
            .accepted()
            .unwrap()
            .turn;
        assert_eq!(turn.status, if n == 4 { "queued" } else { "running" });
        closed.push((group, turn.id));
    }
    for (group, turn) in &closed {
        assert_eq!(
            store.end_outside(&bot, group).await.unwrap(),
            Some(Some(turn.clone()))
        );
    }
    bots.close().await;
    let bots = BotStore::open_in_state_dir(&dir).await.unwrap();
    let store = TurnStore::new(bots.sqlite().clone());
    for now in [3_000, 4_000] {
        store.reconcile_on_startup(now, "Mac").await.unwrap();
        for (group, turn) in &closed {
            assert_eq!(
                store.get_turn(turn).await.unwrap().unwrap().status,
                "aborted"
            );
            let state = store.load_conversation_state(group).await.unwrap().unwrap();
            assert_eq!(
                state
                    .items
                    .iter()
                    .filter(|i| i.payload["code"] == "stopped")
                    .count(),
                1
            );
        }
        assert_eq!(store.waiting_turns(&bot).await.unwrap(), []);
    }
    bots.close().await;
    std::fs::remove_dir_all(&dir).unwrap();
}

#[tokio::test]
async fn a_chat_message_goes_on_once_after_a_restart_unless_a_cli_began_it() {
    for (step, after_restart) in [
        (None, "queued"),
        (Some(true), "queued"),
        (Some(false), "interrupted"),
    ] {
        let dir = std::env::temp_dir().join(format!("sigo-chat-turn-{}", Uuid::new_v4()));
        ensure_private_dir(&dir).unwrap();
        let bot = "bot_1".parse().unwrap();
        let bots = BotStore::open_in_state_dir(&dir).await.unwrap();
        seed_test_bot(&bots, "bot_1").await;
        let store = TurnStore::new(bots.sqlite().clone());
        let turn = store
            .insert_user_turn_and_message(InsertUserTurnInput {
                unanswerable: Unanswerable::Refuse,
                wanted_at: None,
                opens: None,
                conversation_id: sigo_types::id::ConversationId::owner(&bot),
                speaker: None,
                bot_id: bot.clone(),
                turn_id: "turn_1".parse().unwrap(),
                operation_id: "op".parse().unwrap(),
                display_text: "Hello".to_owned(),
                source: crate::MessageSource::ChatAccount {
                    label: "Telegram".to_owned(),
                },
                quote: None,
                attachments: crate::MessageAttachments::default(),
                staged_in: None,
                prompt_text: "Hello".to_owned(),
                tainted: false,
                taint_source: None,
                reply_to_card_id: None,
                reply_to_title: None,
                reply: crate::turns::TurnReply::Always,
                now_ms: 2_000,
            })
            .await
            .unwrap()
            .accepted()
            .unwrap()
            .turn;
        if let Some(http) = step {
            store.record_model_step(&turn.id, http).await.unwrap();
        }
        store.reconcile_on_startup(3_000, "Mac").await.unwrap();
        let status = store.get_turn(&turn.id).await.unwrap().unwrap().status;
        assert_eq!(status, after_restart, "{step:?}");
        if status == "queued" {
            assert_eq!(store.claim_waiting(&bot, 4_000).await.unwrap().len(), 1);
            store.reconcile_on_startup(5_000, "Mac").await.unwrap();
            let status = store.get_turn(&turn.id).await.unwrap().unwrap().status;
            assert_eq!(status, "interrupted", "{step:?}");
        }
        bots.close().await;
        std::fs::remove_dir_all(&dir).unwrap();
    }
}

#[tokio::test]
async fn routine_decisions_release_shared_capacity_and_stay_out_of_main() {
    let dir = std::env::temp_dir().join(format!("sigo-routine-{}", Uuid::new_v4()));
    ensure_private_dir(&dir).unwrap();
    let bots = BotStore::open_in_state_dir(&dir).await.unwrap();
    seed_test_bot(&bots, "bot_1").await;
    let bot = "bot_1".parse().unwrap();
    let store = TurnStore::new(bots.sqlite().clone());
    let path = dir.join("bots.sqlite");
    store.sqlite().write_async(move |conn| {
        sigo_store::rehearse_and_apply(&path,conn,&sigo_routines::schema_plan())?;
        for i in 1..=4 {
            conn.execute("INSERT INTO routine_routines (id,environment_id,bot_id,name,instructions,trigger_kind,trigger_json,created_at,updated_at)
             VALUES (?1,'env_test','bot_1','Digest','Check','schedule','{}',1000,1000)", [format!("rtn_{i}")])?;
        }
        for i in 1..=4 {
            conn.execute("INSERT INTO routine_hits (id,operation_id,routine_id,bot_id,turn_id,conversation_id,name,instructions,trigger_kind,trigger_summary,trigger_input,manual,scheduled_for,created_at,tainted,status)
              VALUES (?1,?1,?2,'bot_1',?1,?1,'Digest','Check','schedule','Digest','',0,1000,1000,0,'waiting')", [format!("turn_{i}"),format!("rtn_{i}")])?;
        }
        Ok(())
    }).await.unwrap();
    let hit = |i| InsertUserTurnInput {
        unanswerable: Unanswerable::Refuse,
        wanted_at: None,
        opens: Some(OpenedConversation::Routine(RoutineContext {
            text: "Check".into(),
            webhook_verified: (i == 6).then_some(false),
        })),
        conversation_id: format!("turn_{i}").parse().unwrap(),
        speaker: None,
        bot_id: "bot_1".parse().unwrap(),
        turn_id: format!("turn_{i}").parse().unwrap(),
        operation_id: format!("turn_{i}").parse().unwrap(),
        display_text: "Check".into(),
        source: crate::MessageSource::TrustedDevice,
        quote: None,
        attachments: crate::MessageAttachments::default(),
        staged_in: None,
        prompt_text: "Check".into(),
        tainted: false,
        taint_source: None,
        reply_to_card_id: None,
        reply_to_title: None,
        reply: crate::turns::TurnReply::Always,
        now_ms: 2000,
    };
    for i in 1..=3 {
        store
            .insert_user_turn_and_message(hit(i))
            .await
            .unwrap()
            .accepted()
            .unwrap();
    }
    insert_turn(&store, "turn_main", false, 2000).await;
    assert_eq!(
        store
            .get_turn(&"turn_main".parse().unwrap())
            .await
            .unwrap()
            .unwrap()
            .status,
        "running"
    );
    assert!(matches!(
        store.insert_user_turn_and_message(hit(4)).await.unwrap(),
        UserTurnAdmission::AtCapacity
    ));
    store
        .settle_turn_done(&bot, &hit(1).turn_id, "Done", &[], 10, 2010)
        .await
        .unwrap()
        .unwrap();
    store
        .insert_user_turn_and_message(hit(4))
        .await
        .unwrap()
        .accepted()
        .unwrap();
    let state = store
        .load_conversation_state(&hit(4).conversation_id)
        .await
        .unwrap()
        .unwrap();
    let (_, effects) = step(
        state,
        TurnEvent::ToolCall {
            turn_id: hit(4).turn_id,
            call_id: "call_send".parse().unwrap(),
            tool_name: "send".into(),
            effect: ToolEffect::ExternalSend,
            args: serde_json::json!({}),
            approved_for_call: false,
            expires_at: None,
        },
        UnixMs(2020),
    )
    .unwrap();
    for effect in effects {
        store.apply_turn_effect(&effect).await.unwrap();
    }
    let parked = store
        .load_conversation_state(&hit(4).conversation_id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(parked.cards.len(), 1);
    assert_eq!(
        bots.get_bot(&bot).await.unwrap().unwrap().needs_you_count,
        1
    );
    store.sqlite().write_async(|conn| {
        conn.execute("INSERT INTO routine_hits (id,operation_id,routine_id,bot_id,turn_id,conversation_id,name,instructions,trigger_kind,trigger_summary,trigger_input,manual,scheduled_for,created_at,tainted,status)
              VALUES ('turn_5','turn_5','rtn_4','bot_1','turn_5','turn_5','Digest','Check','schedule','Digest','',0,2020,2020,0,'waiting')", [])?;
        Ok(())
    }).await.unwrap();
    store
        .insert_user_turn_and_message(hit(5))
        .await
        .unwrap()
        .accepted()
        .unwrap();
    assert_eq!(
        store
            .get_decision_card(&parked.cards[0].id)
            .await
            .unwrap()
            .unwrap()
            .status,
        "superseded"
    );
    assert_eq!(
        bots.get_bot(&bot).await.unwrap().unwrap().needs_you_count,
        0
    );
    let card = store
        .park_turn_for_decision(ParkTurnDecisionInput {
            bot_id: bot.clone(),
            turn_id: hit(5).turn_id,
            call_id: "call_next".parse().unwrap(),
            tool_name: "send".into(),
            effect: ToolEffect::ExternalSend,
            args_json: "{}".into(),
            args_hash: "hash".into(),
            tainted_at_call: false,
            signal_key: "gate:turn_5".into(),
            intent_hash: "send".into(),
            card_payload: serde_json::json!({}),
            expires_at: None,
            now_ms: 2030,
        })
        .await
        .unwrap()
        .unwrap()
        .card;
    // Changing to a webhook keeps the earlier pending decision independent.
    store.sqlite().write_async(|conn| {
        conn.execute("INSERT INTO routine_hits (id,operation_id,routine_id,bot_id,turn_id,conversation_id,name,instructions,trigger_kind,trigger_summary,trigger_input,manual,scheduled_for,created_at,tainted,status)
              VALUES ('turn_6','turn_6','rtn_4','bot_1','turn_6','turn_6','Digest','Check','webhook','Digest','',0,2031,2031,1,'waiting')", [])?;
        Ok(())
    }).await.unwrap();
    store
        .insert_user_turn_and_message(hit(6))
        .await
        .unwrap()
        .accepted()
        .unwrap();
    store
        .settle_turn_done(&bot, &hit(2).turn_id, "Done", &[], 10, 2035)
        .await
        .unwrap()
        .unwrap();
    let mut reply = hit(7);
    reply.opens = None;
    reply.conversation_id = hit(2).conversation_id;
    store
        .insert_user_turn_and_message(reply)
        .await
        .unwrap()
        .accepted()
        .unwrap();
    store
        .settle_turn_done(&bot, &hit(7).turn_id, "Thanks", &[], 10, 2039)
        .await
        .unwrap()
        .unwrap();
    store
        .sqlite()
        .write_async(move |conn| {
            let tx = conn.transaction()?;
            assert!(TurnStore::remove_routine_conversation_tx(
                &tx,
                &hit(1).conversation_id,
                false
            )?);
            assert!(!TurnStore::remove_routine_conversation_tx(
                &tx,
                &hit(2).conversation_id,
                false
            )?);
            assert!(!TurnStore::remove_routine_conversation_tx(
                &tx,
                &hit(5).conversation_id,
                false
            )?);
            tx.commit()?;
            Ok(())
        })
        .await
        .unwrap();
    assert!(
        store
            .load_conversation_state(&hit(1).conversation_id)
            .await
            .unwrap()
            .is_none()
    );
    let answer = serde_json::json!({"decision":"reject"});
    assert!(matches!(
        store
            .answer_decision_card(&bot, &card.id, 1, &answer, "Mac", 2040, None)
            .await
            .unwrap(),
        AnswerCardOutcome::Answered {
            resume_parked: true,
            ..
        }
    ));
    assert!(store.next_turn_goes_on(&bot, 2045).await.unwrap().is_none());
    store
        .settle_turn_done(&bot, &hit(6).turn_id, "Done", &[], 10, 2048)
        .await
        .unwrap()
        .unwrap();
    let (resumed, _) = store.next_turn_goes_on(&bot, 2050).await.unwrap().unwrap();
    assert_eq!(resumed.id, hit(5).turn_id);
    assert_eq!(resumed.conversation_id, hit(5).conversation_id);
    let mut owner_reply = hit(8);
    owner_reply.opens = None;
    owner_reply.conversation_id = hit(6).conversation_id;
    let accepted = store
        .insert_user_turn_and_message(owner_reply)
        .await
        .unwrap()
        .accepted()
        .unwrap();
    assert!(accepted.turn.tainted);
    let state = store
        .load_conversation_state(&accepted.turn.conversation_id)
        .await
        .unwrap()
        .unwrap();
    assert!(state.conversation_kind.is_routine());
    assert!(state.conversation_kind.read_or_propose());
    assert!(state.context_tainted());
    bots.close().await;
    std::fs::remove_dir_all(dir).unwrap();
}

/// The owner reads every change of the memory, also after a turn that has nothing else to say.
#[tokio::test]
async fn a_turn_that_ends_with_a_decision_still_tells_what_it_changed_in_the_memory() {
    let dir = std::env::temp_dir().join(format!("sigo-quiet-memory-{}", Uuid::new_v4()));
    ensure_private_dir(&dir).unwrap();
    let bot: sigo_types::id::BotId = "bot_1".parse().unwrap();
    let bots = BotStore::open_in_state_dir(&dir).await.unwrap();
    seed_test_bot(&bots, "bot_1").await;
    let store = TurnStore::new(bots.sqlite().clone());
    for (name, note) in [("turn_quiet", None), ("turn_noted", Some("Ada is away"))] {
        let turn: TurnId = name.parse().unwrap();
        let quiet = InsertQuietTurnInput {
            bot_id: bot.clone(),
            place: QuietPlace::Main,
            turn_id: turn.clone(),
            operation_id: name.parse().unwrap(),
            kind: WAKE_TURN_KIND.to_owned(),
            prompt_text: "The owner answered.".to_owned(),
            item: None,
            attachments: crate::MessageAttachments::default(),
            tainted: false,
            reply: crate::turns::TurnReply::Always,
            only_when_idle: false,
            now_ms: 2_000,
        };
        store.insert_quiet_turn(quiet).await.unwrap();
        if let Some(note) = note {
            let change = crate::memory::MemoryChange {
                id: "change_1".to_owned(),
                note_id: "note_1".parse().unwrap(),
                before: None,
                after: Some(note.to_owned()),
                removed_lines: None,
                below_line: None,
                conversation_id: None,
                turn_id: Some(turn.clone()),
                undoes: None,
                created_at: 2_500,
            };
            let bot = bot.clone();
            let insert = move |conn: &mut _| crate::memory::insert_changes(conn, &bot, &[change]);
            bots.sqlite().write_async(insert).await.unwrap();
        }
        assert!(store.end_with_decision(&turn).await.unwrap());
        let (items, ..) = store
            .settle_turn_done(&bot, &turn, "", &[], 1_000, 3_000)
            .await
            .unwrap()
            .unwrap();
        let told: Vec<Value> = items
            .iter()
            .map(|item| serde_json::from_str(&item.payload_json).unwrap())
            .collect();
        match note {
            None => assert_eq!(told.len(), 0),
            Some(note) => {
                assert_eq!(told.len(), 1);
                assert_eq!(told[0]["entries"][0]["after"], note);
            }
        }
    }
    bots.close().await;
    std::fs::remove_dir_all(&dir).unwrap();
}
