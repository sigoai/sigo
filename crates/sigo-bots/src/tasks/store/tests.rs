use super::*;
use crate::store::{BotStore, InsertBotRecord};
use std::fs;

fn seed_bot(store: &BotStore, bot_id: &str) -> BotSummary {
    store
        .insert_bot_with_opening(InsertBotRecord {
            id: bot_id.to_owned(),
            environment_id: "env-1".to_owned(),
            name: "Iris".to_owned(),
            preset: "issue-to-pr".to_owned(),
            avatar_seed: 1,
            avatar_tone: 1,
            responsibility: "Ship fixes".to_owned(),
            runtime: "local".to_owned(),
            agent_driver: "claude-code".to_owned(),
            now_ms: 1_000,
            memory_note_count: 0,
            notice_item_id: "item_n1".to_owned(),
            created_notice_text: "Created".to_owned(),
            greeting_item_id: "item_g1".to_owned(),
            opening_turn_id: "turn_0".to_owned(),
            opening_text: "Hello".to_owned(),
            opening_preview: "Hello".to_owned(),
        })
        .unwrap()
        .0
}

#[test]
fn tasks_from_before_local_tasks_can_be_read_corrected_and_canceled() {
    let dir = std::env::temp_dir().join(format!("sigo-task-store-{}", Uuid::new_v4()));
    let bot_store = BotStore::open_in_state_dir(&dir).unwrap();
    let bot = seed_bot(&bot_store, "bot_alpha00001");
    let ts = TaskStore::new(bot_store.sqlite().clone(), "env-1".to_owned());
    bot_store
        .sqlite()
        .write(|conn| {
            conn.execute_batch(
                r#"
                INSERT INTO bot_tasks
                    (id, bot_id, number, title, source, acceptance_criteria_json, status,
                     attempt_count, retry_count, max_retries, read, created_at, updated_at)
                VALUES ('t1', 'bot_alpha00001', 1, 'Fix Safari click', 'conversation', '[]',
                        'needs_you', 1, 0, 2, 0, 2000, 2000);
                INSERT INTO bot_delegated_answers
                    (id, bot_id, task_id, task_number, question, answer, policy_reason, corrected,
                     created_at)
                VALUES ('d1', 'bot_alpha00001', 't1', 1, 'Install vitest?', 'yes', 'Routine', 0,
                        2600);
                INSERT INTO bot_decision_cards
                    (id, scope_id, kind, intent_hash, status, payload_json, created_at, updated_at)
                VALUES ('c1', 'bot_alpha00001', 'question', 'q1', 'pending',
                        '{"taskId":"t1","taskNumber":1,"title":"Fix Safari click"}', 2800, 2800);
                "#,
            )?;
            Ok(())
        })
        .unwrap();

    let corrected = ts
        .correct_delegated_answer(&bot.id, "d1", "Use workspace vitest", 2_700)
        .unwrap()
        .unwrap();
    assert_eq!(
        corrected.delegated_answer.correction_text.as_deref(),
        Some("Use workspace vitest")
    );

    let bots = bot_store.list_bots().unwrap();
    let tasks = ts.list_tasks(None).unwrap();
    let inbox = project_bot_tasks_to_inbox(&bots, &tasks, &[]);
    assert_eq!(inbox.len(), 1);
    assert_eq!(inbox[0].inbox_group, "attention");

    // Nothing starts an agent for it any more, so only its card waits.
    let canceled = ts.cancel_task(&bot.id, "t1", 3_500).unwrap().unwrap();
    assert_eq!(canceled.task.status, "canceled");
    assert_eq!(canceled.expired_cards[0].status, "superseded");
    assert_eq!(canceled.bot.needs_you_count, 0);

    bot_store.close();
    let _ = fs::remove_dir_all(&dir);
}
