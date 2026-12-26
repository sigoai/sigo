use super::*;
use crate::store::{BotStore, InsertBotRecord};
use crate::turn_machine::{
    CardStatus, ToolCallStatus, TurnEffect, TurnError, TurnEvent, TurnStatus, step,
};
use crate::turns::provider::BrainMessage;
use sigo_store::ensure_private_dir;
use sigo_types::time::UnixMs;
use uuid::Uuid;

fn test_msg(role: &str, text: &str) -> BrainMessage {
    BrainMessage {
        role: role.to_owned(),
        text: text.to_owned(),
        tool_name: None,
        tool_call_id: None,
    }
}

fn seed_test_bot(store: &BotStore, bot_id: &str) {
    let _ = store
        .insert_bot_with_opening(InsertBotRecord {
            id: bot_id.to_owned(),
            environment_id: "env_test".to_owned(),
            name: "CursorBot".to_owned(),
            preset: "blank".to_owned(),
            avatar_seed: 1,
            avatar_tone: 1,
            responsibility: "Testing durable CLI cursors".to_owned(),
            runtime: "local".to_owned(),
            agent_driver: "claude-code".to_owned(),
            now_ms: 1_000,
            memory_note_count: 0,
            notice_item_id: format!("item_n_{bot_id}"),
            created_notice_text: "Created".to_owned(),
            greeting_item_id: format!("item_g_{bot_id}"),
            opening_turn_id: format!("turn_g_{bot_id}"),
            opening_text: "Hello!".to_owned(),
            opening_preview: "Hello!".to_owned(),
        })
        .unwrap();
}

#[test]
fn cli_cursor_persists_across_reopen_and_invalidates_on_tuple_change() {
    let dir = std::env::temp_dir().join(format!("sigo-cursor-test-{}", Uuid::new_v4()));
    ensure_private_dir(&dir).unwrap();

    let messages_turn1 = vec![
        test_msg("assistant", "Hello!"),
        test_msg("user", "Turn 1"),
        test_msg("assistant", "Reply 1"),
    ];
    let sys_v1 = "<soul>\nBe concise.\n</soul>";

    {
        let bot_store = BotStore::open_in_state_dir(&dir).unwrap();
        seed_test_bot(&bot_store, "bot_1");
        let turn_store = TurnStore::new(bot_store.sqlite().clone());

        let prefix_hash = compute_cli_cursor_prefix_hash(
            "claude-agent-sdk",
            "claude-sonnet-4-5",
            sys_v1,
            &messages_turn1,
        );
        turn_store
            .upsert_cli_cursor(CliCursorRecord {
                bot_id: "bot_1".to_owned(),
                adapter: "claude-agent-sdk".to_owned(),
                compaction_epoch: 0,
                cli_session_id: "sess_alpha".to_owned(),
                synced_message_count: u32::try_from(messages_turn1.len()).unwrap(),
                prefix_hash,
                updated_at: 2_000,
            })
            .unwrap();
        bot_store.close();
    }

    // Reopen SQLite store to simulate Runtime process restart.
    let bot_store = BotStore::open_in_state_dir(&dir).unwrap();
    let turn_store = TurnStore::new(bot_store.sqlite().clone());

    let mut messages_turn2 = messages_turn1.clone();
    messages_turn2.push(test_msg("user", "Turn 2"));

    // 1. Exact 4-tuple match -> Resume at delta_start_index = 3.
    let res = turn_store
        .resolve_cli_cursor(
            "bot_1",
            "claude-agent-sdk",
            "claude-sonnet-4-5",
            0,
            sys_v1,
            &messages_turn2,
        )
        .unwrap();
    assert_eq!(
        res,
        CliCursorResolution::Resume {
            cli_session_id: "sess_alpha".to_owned(),
            delta_start_index: 3,
        }
    );

    // 2. Switching model_id invalidates & deletes cursor -> Seed.
    let model_changed = turn_store
        .resolve_cli_cursor(
            "bot_1",
            "claude-agent-sdk",
            "claude-opus-4-5",
            0,
            sys_v1,
            &messages_turn2,
        )
        .unwrap();
    assert_eq!(model_changed, CliCursorResolution::Seed);
    assert!(
        turn_store
            .get_cli_cursor("bot_1", "claude-agent-sdk", 0)
            .unwrap()
            .is_none()
    );

    // Re-save cursor to test prompt-change invalidation.
    let prefix_hash = compute_cli_cursor_prefix_hash(
        "claude-agent-sdk",
        "claude-sonnet-4-5",
        sys_v1,
        &messages_turn1,
    );
    turn_store
        .upsert_cli_cursor(CliCursorRecord {
            bot_id: "bot_1".to_owned(),
            adapter: "claude-agent-sdk".to_owned(),
            compaction_epoch: 0,
            cli_session_id: "sess_beta".to_owned(),
            synced_message_count: u32::try_from(messages_turn1.len()).unwrap(),
            prefix_hash,
            updated_at: 3_000,
        })
        .unwrap();

    // 3. System prompt changed -> Seed & deleted.
    let prompt_changed = turn_store
        .resolve_cli_cursor(
            "bot_1",
            "claude-agent-sdk",
            "claude-sonnet-4-5",
            0,
            "<soul>\nUpdated soul.\n</soul>",
            &messages_turn2,
        )
        .unwrap();
    assert_eq!(prompt_changed, CliCursorResolution::Seed);

    // 4. Compaction epoch bump deletes prior epoch cursors atomically.
    let prefix_hash =
        compute_cli_cursor_prefix_hash("codex-app-server", "gpt-5-codex", sys_v1, &messages_turn1);
    turn_store
        .upsert_cli_cursor(CliCursorRecord {
            bot_id: "bot_1".to_owned(),
            adapter: "codex-app-server".to_owned(),
            compaction_epoch: 0,
            cli_session_id: "thread_1".to_owned(),
            synced_message_count: u32::try_from(messages_turn1.len()).unwrap(),
            prefix_hash,
            updated_at: 4_000,
        })
        .unwrap();
    let checkpoint = turn_store
        .start_clean_context("bot_1", 5_000)
        .unwrap()
        .unwrap()
        .unwrap();
    assert_eq!(checkpoint.compaction_epoch, 1);
    assert!(
        turn_store
            .get_cli_cursor("bot_1", "codex-app-server", 0)
            .unwrap()
            .is_none()
    );

    bot_store.close();
    let _ = std::fs::remove_dir_all(&dir);
}

fn insert_turn(store: &TurnStore, turn_id: &str, tainted: bool, now_ms: i64) {
    store
        .insert_user_turn_and_message(InsertUserTurnInput {
            bot_id: "bot_1".to_owned(),
            turn_id: turn_id.to_owned(),
            operation_id: format!("op_{turn_id}"),
            display_text: "Look at this".to_owned(),
            prompt_text: "Look at this".to_owned(),
            steered_turn_id: None,
            tainted,
            taint_source: None,
            reply_to_card_id: None,
            reply_to_title: None,
            now_ms,
        })
        .unwrap()
        .unwrap();
}

/// Effects of an unapproved `bot_create_task` call without a command.
fn create_task_effects(store: &TurnStore, turn_id: &str) -> Vec<TurnEffect> {
    let state = store.load_bot_durable_state("bot_1").unwrap().unwrap();
    let event = TurnEvent::ToolCall {
        turn_id: turn_id.to_owned(),
        call_id: format!("call_{turn_id}"),
        tool_name: "bot_create_task".to_owned(),
        effect: ToolEffect::OwnWrite,
        args: serde_json::json!({ "title": "Injected" }),
        approved_for_call: false,
        expires_at: None,
    };
    step(state, event, UnixMs(9_000)).unwrap().1
}

#[test]
fn a_settled_tainted_turn_parks_the_next_turns_own_write_until_a_clean_start() {
    let dir = std::env::temp_dir().join(format!("sigo-context-taint-{}", Uuid::new_v4()));
    ensure_private_dir(&dir).unwrap();
    let bot_store = BotStore::open_in_state_dir(&dir).unwrap();
    seed_test_bot(&bot_store, "bot_1");
    let store = TurnStore::new(bot_store.sqlite().clone());

    insert_turn(&store, "turn_a", true, 2_000);
    store
        .settle_turn_done("bot_1", "turn_a", "Read it.", &[], 10, 2_010)
        .unwrap()
        .unwrap();
    insert_turn(&store, "turn_b", false, 3_000);
    assert!(matches!(
        create_task_effects(&store, "turn_b").as_slice(),
        [TurnEffect::ParkTurn { .. }]
    ));

    // The turn itself blocks a clean start until it ends.
    assert!(matches!(
        store.start_clean_context("bot_1", 3_005).unwrap(),
        Some(Err(TurnError::TurnNotSettled { .. }))
    ));
    store
        .settle_turn_done("bot_1", "turn_b", "Done.", &[], 10, 3_010)
        .unwrap()
        .unwrap();
    store
        .start_clean_context("bot_1", 4_000)
        .unwrap()
        .unwrap()
        .unwrap();
    insert_turn(&store, "turn_c", false, 5_000);
    assert!(matches!(
        create_task_effects(&store, "turn_c").as_slice(),
        [
            TurnEffect::RecordToolInFlight { .. },
            TurnEffect::ExecuteTool { tainted: false, .. }
        ]
    ));

    bot_store.close();
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn an_open_run_approval_of_an_older_version_can_no_longer_be_approved() {
    let dir = std::env::temp_dir().join(format!("sigo-old-run-card-{}", Uuid::new_v4()));
    ensure_private_dir(&dir).unwrap();
    let bot_store = BotStore::open_in_state_dir(&dir).unwrap();
    seed_test_bot(&bot_store, "bot_1");
    let store = TurnStore::new(bot_store.sqlite().clone());
    // The card names the words of the agent; the command it wants to run was not stored.
    let payload = serde_json::json!({
        "title": "Ship", "ruleId": "merge_main", "ruleLabel": "No merge", "runId": "run_1",
        "actionCommand": "Run tests", "approveKeys": ["1"], "declineKeys": ["esc"],
    });
    bot_store
        .sqlite()
        .write(move |conn| {
            conn.execute(
                "INSERT INTO bot_decision_cards
                    (id, scope_id, kind, intent_hash, status, payload_json, created_at, updated_at)
                 VALUES ('card_1', 'bot_1', 'guardrail', 'i1', 'pending', ?1, 1, 1)",
                rusqlite::params![payload.to_string()],
            )?;
            Ok(())
        })
        .unwrap();

    store.reconcile_on_startup(2_000, "Mac").unwrap();

    let state = store.load_bot_durable_state("bot_1").unwrap().unwrap();
    let card = state.cards.iter().find(|card| card.id == "card_1").unwrap();
    assert_eq!(card.version, 2);
    let approve = serde_json::json!({ "decision": "approve", "fullTextOpened": true });
    assert!(validate_card_answer("guardrail", &card.payload, &approve).is_err());
    let decline = serde_json::json!({ "decision": "reject" });
    assert!(validate_card_answer("guardrail", &card.payload, &decline).is_ok());

    bot_store.close();
    let _ = std::fs::remove_dir_all(&dir);
}

/// A turn that waits on a card which expires at `10_000`, in a store of its own.
fn parked_until_10_000(name: &str) -> (std::path::PathBuf, BotStore, TurnStore, String) {
    let dir = std::env::temp_dir().join(format!("sigo-{name}-{}", Uuid::new_v4()));
    ensure_private_dir(&dir).unwrap();
    let bot_store = BotStore::open_in_state_dir(&dir).unwrap();
    seed_test_bot(&bot_store, "bot_1");
    let store = TurnStore::new(bot_store.sqlite().clone());
    insert_turn(&store, "turn_a", true, 2_000);
    let state = store.load_bot_durable_state("bot_1").unwrap().unwrap();
    let event = TurnEvent::ToolCall {
        turn_id: "turn_a".to_owned(),
        call_id: "call_a".to_owned(),
        tool_name: "bot_update_memory".to_owned(),
        effect: ToolEffect::OwnWrite,
        args: serde_json::json!({ "content": "x" }),
        approved_for_call: false,
        expires_at: Some(10_000),
    };
    let effects = step(state, event, UnixMs(3_000)).unwrap().1;
    store
        .sqlite
        .write(move |conn| {
            for effect in &effects {
                machine::apply_effect_tx(conn, effect)?;
            }
            Ok(())
        })
        .unwrap();
    let state = store.load_bot_durable_state("bot_1").unwrap().unwrap();
    let card = state.cards[0].id.clone();
    (dir, bot_store, store, card)
}

#[test]
fn an_expired_card_ends_its_turn_alike_when_answered_and_at_startup() {
    let (dir, bots, answered, card) = parked_until_10_000("expired-answered");
    let approve = serde_json::json!({ "decision": "approve" });
    let outcome = answered
        .answer_decision_card("env", "bot_1", &card, 1, &approve, "Mac", 11_000)
        .unwrap();
    assert!(matches!(
        outcome,
        AnswerCardOutcome::Rejected {
            reason: "expired",
            ..
        }
    ));
    let (other_dir, other_bots, restarted, _) = parked_until_10_000("expired-startup");
    restarted.reconcile_on_startup(11_000, "Mac").unwrap();

    for store in [&answered, &restarted] {
        let state = store.load_bot_durable_state("bot_1").unwrap().unwrap();
        assert_eq!(state.cards[0].status, CardStatus::Expired);
        assert_eq!(state.turns[0].status, TurnStatus::Failed);
        assert_eq!(state.turns[0].finished_at, Some(11_000));
        assert_eq!(state.tool_calls[0].status, ToolCallStatus::Committed);
        assert!(state.tool_calls[0].result.as_ref().unwrap().is_error);
    }
    bots.close();
    other_bots.close();
    let _ = std::fs::remove_dir_all(&dir);
    let _ = std::fs::remove_dir_all(&other_dir);
}
