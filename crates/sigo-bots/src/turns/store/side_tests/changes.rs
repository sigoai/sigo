//! What the store promises when the owner renames, archives or deletes a Side conversation.

use super::*;
use crate::records::TitleSource;

/// The rows that name `conversation`, table by table.
async fn rows_of(bench: &Bench, conversation: &'static str) -> Vec<(&'static str, u32)> {
    const TABLES: [(&str, &str); 10] = [
        ("bot_conversations", "id = ?1"),
        ("bot_conversation_items", "conversation_id = ?1"),
        ("bot_turns", "conversation_id = ?1"),
        ("bot_turn_messages", "conversation_id = ?1"),
        ("bot_tool_idempotency", "conversation_id = ?1"),
        ("bot_tool_summaries", "conversation_id = ?1"),
        ("bot_decision_cards", "conversation_id = ?1"),
        ("bot_compaction_mirror", "conversation_id = ?1"),
        ("bot_cli_cursors", "conversation_id = ?1"),
        ("bot_proposal_lines", "card_id = 'card_' || ?1"),
    ];
    bench
        .store
        .sqlite()
        .read_async(move |conn| {
            let mut counted = Vec::new();
            for (table, named) in TABLES {
                let count = conn.query_row(
                    &format!("SELECT COUNT(*) FROM {table} WHERE {named}"),
                    [conversation],
                    |row| row.get(0),
                )?;
                counted.push((table, count));
            }
            Ok(counted)
        })
        .await
        .unwrap()
}

/// Gives `conversation` a row in every table that hangs on a conversation, a card that waits for
/// the owner, and a Task that the card proposed.
async fn fill(bench: &Bench, conversation: &'static str) {
    bench
        .store
        .sqlite()
        .write_async(move |conn| {
            let card = format!("card_{conversation}");
            let turn = format!("turn_{conversation}");
            let task = format!("task_{conversation}");
            conn.execute(
                "INSERT INTO bot_turn_messages (id, bot_id, conversation_id, turn_id, seq, role,
                    content, created_at)
                 VALUES ('msg_' || ?1, 'bot_1', ?1, ?2, 1, 'user', 'Hello', 1)",
                [conversation, turn.as_str()],
            )?;
            conn.execute(
                "INSERT INTO bot_decision_cards (id, scope_id, conversation_id, kind, intent_hash,
                    status, payload_json, created_at, updated_at)
                 VALUES (?2, 'bot_1', ?1, 'question', 'intent', 'pending', '{}', 1, 1)",
                [conversation, card.as_str()],
            )?;
            conn.execute(
                "INSERT INTO bot_tool_idempotency (bot_id, conversation_id, pi_tool_call_id,
                    turn_id, tool_name, effect_class, args_json, args_hash, status, card_id,
                    updated_at)
                 VALUES ('bot_1', ?1, 'call_1', ?2, 'bot_external_send', 'external', '{}', 'hash',
                    'parked', ?3, 1)",
                [conversation, turn.as_str(), card.as_str()],
            )?;
            conn.execute(
                "INSERT INTO bot_tool_summaries
                 VALUES ('bot_1', ?1, 'call_1', ?2, 'bot_external_send', 'Sent.', 1)",
                [conversation, turn.as_str()],
            )?;
            conn.execute(
                "INSERT INTO bot_compaction_mirror (bot_id, conversation_id, compaction_epoch,
                    summary, constraints_json, compacted_through_seq, updated_at)
                 VALUES ('bot_1', ?1, 1, 'They talked', '[]', 1, 1)",
                [conversation],
            )?;
            conn.execute(
                "INSERT INTO bot_cli_cursors (bot_id, conversation_id, adapter, compaction_epoch,
                    cli_session_id, synced_message_count, prefix_hash, updated_at)
                 VALUES ('bot_1', ?1, 'codex', 1, 'session_1', 1, 'hash', 1)",
                [conversation],
            )?;
            conn.execute(
                "INSERT INTO bot_proposal_lines (card_id, position, kind) VALUES (?1, 1, 'asked')",
                [card.as_str()],
            )?;
            conn.execute(
                "INSERT INTO task_tasks (id, created_by_bot, requirements_version, outcome,
                    created_at, updated_at)
                 VALUES (?1, 'bot_1', 1, 'open', 1, 1)",
                [task.as_str()],
            )?;
            conn.execute(
                "INSERT INTO bot_task_proposals (task_id, proposal_id) VALUES (?1, ?2)",
                [task.as_str(), card.as_str()],
            )?;
            conn.execute(
                "UPDATE bot_turns SET status = 'parked_decision', parked_card_id = ?2,
                    parked_call_id = 'call_1' WHERE id = ?1",
                [turn.as_str(), card.as_str()],
            )?;
            recompute_needs_you_count_tx(conn, &"bot_1".parse().unwrap(), 1)?;
            Ok(())
        })
        .await
        .unwrap();
}

fn done<T: std::fmt::Debug>(change: OwnerChange<T>) -> T {
    match change {
        OwnerChange::Done(done) => done,
        other => panic!("the change was not made: {other:?}"),
    }
}

#[tokio::test]
async fn a_name_by_the_owner_stays_and_a_blank_one_changes_nothing() {
    let bench = Bench::new().await;
    bench.talk("side_a", "turn_a", true, 2_000).await;
    let side: ConversationId = "side_a".parse().unwrap();

    // A blank name keeps the title, and the Bot may still name the conversation.
    let kept = done(
        bench
            .store
            .rename_side(&bench.bot, &side, " \n ")
            .await
            .unwrap(),
    );
    assert_eq!(
        (kept.title.as_str(), kept.title_source),
        ("About side_a", Some(TitleSource::FirstWords))
    );

    let named = bench
        .store
        .rename_side(&bench.bot, &side, "  Refunds\n after capture ");
    let named = done(named.await.unwrap());
    assert_eq!(
        (named.title.as_str(), named.title_source),
        ("Refunds after capture", Some(TitleSource::Owner))
    );
    let by_bot = bench
        .store
        .name_side_by_bot(&bench.bot, &side, "Money back".to_owned());
    assert!(!by_bot.await.unwrap());
    let kept = done(
        bench
            .store
            .rename_side(&bench.bot, &side, "")
            .await
            .unwrap(),
    );
    assert_eq!(
        (kept.title.as_str(), kept.title_source),
        ("Refunds after capture", Some(TitleSource::Owner))
    );
    bench.close().await;
}

#[tokio::test]
async fn an_archived_conversation_is_still_listed_and_no_longer_makes_the_bot_unread() {
    let bench = Bench::new().await;
    bench.talk("side_a", "turn_a", true, 2_000).await;
    let side: ConversationId = "side_a".parse().unwrap();
    let main = bench.main();
    bench
        .store
        .mark_bot_read(&bench.bot, &main, u32::MAX, 2_100)
        .await
        .unwrap();
    assert!(
        bench
            .bots
            .get_bot(&bench.bot)
            .await
            .unwrap()
            .unwrap()
            .unread
    );

    let (archived, bot) = done(
        bench
            .store
            .archive_side(&bench.bot, &side, 3_000)
            .await
            .unwrap(),
    );
    assert_eq!(archived.archived_at, Some(3_000));
    // What it holds is still unread for whoever opens it; only the Bot stops counting it.
    assert!(archived.unread);
    assert!(!bot.unread);
    assert_eq!(
        bench.listed().await,
        [("bot_1".to_owned(), false), ("side_a".to_owned(), true)]
    );
    // Archived again, it keeps the time of the first archive.
    let (again, _) = done(
        bench
            .store
            .archive_side(&bench.bot, &side, 4_000)
            .await
            .unwrap(),
    );
    assert_eq!(again.archived_at, Some(3_000));

    // The next message brings it back.
    bench.talk("side_a", "turn_a2", false, 5_000).await;
    assert_eq!(
        bench.listed().await,
        [("bot_1".to_owned(), false), ("side_a".to_owned(), false)]
    );
    bench.close().await;
}

#[tokio::test]
async fn only_a_side_conversation_takes_a_name_the_archive_or_a_delete() {
    let bench = Bench::new().await;
    bench.talk("side_a", "turn_a", true, 2_000).await;
    bench
        .store
        .sqlite()
        .write_async(|conn| {
            conn.execute_batch(
                "INSERT INTO bot_conversations (id, bot_id, kind, scope)
                    VALUES ('routine_1', 'bot_1', 'owner', 'routine');
                 INSERT INTO bot_conversations (id, bot_id, kind, access_level, title)
                    VALUES ('outside_1', 'bot_1', 'outside', 'read', 'Vendors');",
            )?;
            Ok(())
        })
        .await
        .unwrap();
    let before = bench.store.owner_conversations(&bench.bot).await.unwrap();
    let store = &bench.store;
    for (conversation, kept) in [
        ("bot_1", NotSide::Main),
        ("routine_1", NotSide::Routine),
        ("outside_1", NotSide::Outside),
    ] {
        let id: ConversationId = conversation.parse().unwrap();
        let renamed = store.rename_side(&bench.bot, &id, "Mine").await.unwrap();
        assert!(
            matches!(renamed, OwnerChange::Refused(why) if why == kept),
            "{renamed:?}"
        );
        let archived = store.archive_side(&bench.bot, &id, 3_000).await.unwrap();
        assert!(
            matches!(archived, OwnerChange::Refused(why) if why == kept),
            "{archived:?}"
        );
        let deleted = store.delete_side(&bench.bot, &id, 3_000).await.unwrap();
        assert!(
            matches!(deleted, OwnerChange::Refused(why) if why == kept),
            "{deleted:?}"
        );
    }
    // The conversation of another Bot, and one that never was, are unknown to the Bot that asks.
    let other: BotId = "bot_2".parse().unwrap();
    for (bot, conversation) in [(&other, "side_a"), (&bench.bot, "side_none")] {
        let id: ConversationId = conversation.parse().unwrap();
        assert!(matches!(
            store.rename_side(bot, &id, "Mine").await.unwrap(),
            OwnerChange::Missing
        ));
        assert!(matches!(
            store.archive_side(bot, &id, 3_000).await.unwrap(),
            OwnerChange::Missing
        ));
        assert!(matches!(
            store.delete_side(bot, &id, 3_000).await.unwrap(),
            OwnerChange::Missing
        ));
    }
    assert_eq!(store.owner_conversations(&bench.bot).await.unwrap(), before);
    assert_eq!(
        rows_of(&bench, "routine_1").await[0],
        ("bot_conversations", 1)
    );
    assert_eq!(
        rows_of(&bench, "outside_1").await[0],
        ("bot_conversations", 1)
    );
    bench.close().await;
}

#[tokio::test]
async fn a_delete_takes_everything_of_the_conversation_and_leaves_its_tasks_and_the_others() {
    let bench = Bench::new().await;
    bench.talk("side_kept", "turn_kept_done", true, 2_000).await;
    bench
        .send(bench.message("side_kept", "turn_side_kept", false, 2_100))
        .await;
    bench.talk("side_gone", "turn_gone_done", true, 3_000).await;
    bench
        .send(bench.message("side_gone", "turn_side_gone", false, 3_100))
        .await;
    fill(&bench, "side_kept").await;
    fill(&bench, "side_gone").await;
    for conversation in ["side_kept", "side_gone"] {
        for (table, count) in rows_of(&bench, conversation).await {
            assert!(count > 0, "{conversation} has no row in {table}");
        }
    }
    let bot = || async { bench.bots.get_bot(&bench.bot).await.unwrap().unwrap() };
    assert_eq!(bot().await.needs_you_count, 2);
    let main_before = bench.bots.list_items(&bench.bot).await.unwrap();

    let gone: ConversationId = "side_gone".parse().unwrap();
    let deleted = done(
        bench
            .store
            .delete_side(&bench.bot, &gone, 4_000)
            .await
            .unwrap(),
    );
    // The turn that had not ended is named, so that whoever runs it can be told.
    assert_eq!(deleted.unfinished, ["turn_side_gone".parse().unwrap()]);
    assert_eq!(deleted.bot.needs_you_count, 1);
    for (table, count) in rows_of(&bench, "side_gone").await {
        assert_eq!(count, 0, "{table} still names the deleted conversation");
    }
    for (table, count) in rows_of(&bench, "side_kept").await {
        assert!(count > 0, "the other conversation lost its row in {table}");
    }
    assert_eq!(bench.listed().await.len(), 2);
    assert_eq!(
        bench.bots.list_items(&bench.bot).await.unwrap(),
        main_before
    );

    // Its Task is still there, and no longer says which card proposed it.
    let (tasks, links): (u32, u32) = bench
        .store
        .sqlite()
        .read_async(|conn| {
            Ok((
                conn.query_row(
                    "SELECT COUNT(*) FROM task_tasks WHERE id IN ('task_side_gone', 'task_side_kept')",
                    [],
                    |row| row.get(0),
                )?,
                conn.query_row("SELECT COUNT(*) FROM bot_task_proposals", [], |row| row.get(0))?,
            ))
        })
        .await
        .unwrap();
    assert_eq!((tasks, links), (2, 1));

    // What its turn still writes finds no turn: nothing is stored, and nothing lands in Main.
    let turn = "turn_side_gone".parse().unwrap();
    let late = bench
        .store
        .settle_turn_aborted(&bench.bot, &turn, "Half an answer", &[], 5, 4_100);
    assert!(late.await.unwrap().is_none());
    let late = bench
        .store
        .settle_turn_done(&bench.bot, &turn, "An answer", &[], 5, 4_200);
    assert!(!matches!(late.await, Ok(Some(_))));
    assert_eq!(
        bench.bots.list_items(&bench.bot).await.unwrap(),
        main_before
    );
    assert_eq!(bot().await.needs_you_count, 1);

    // The conversation is gone for a message too, and its ID opens a new one only as a first
    // message would.
    let refused = bench.store.insert_user_turn_and_message(bench.message(
        "side_gone",
        "turn_after",
        false,
        5_000,
    ));
    assert!(!matches!(
        refused.await.unwrap(),
        UserTurnAdmission::Accepted(_)
    ));
    // Deleted twice, it is only missing.
    assert!(matches!(
        bench
            .store
            .delete_side(&bench.bot, &gone, 6_000)
            .await
            .unwrap(),
        OwnerChange::Missing
    ));
    bench.close().await;
}
