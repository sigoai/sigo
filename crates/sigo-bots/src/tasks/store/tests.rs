use super::*;
use crate::store::{BotStore, InsertBotRecord};
use std::fs;

async fn seed_bot(store: &BotStore, bot_id: &str) -> BotSummary {
    store
        .insert_bot_with_opening(InsertBotRecord {
            id: bot_id.parse().unwrap(),
            environment_id: "env-1".parse().unwrap(),
            name: "Iris".to_owned(),
            preset: "issue-to-pr".to_owned(),
            avatar_seed: 1,
            avatar_tone: 1,
            responsibility: "Ship fixes".to_owned(),
            runtime: "local".to_owned(),
            agent_driver: "claude-code".to_owned(),
            now_ms: 1_000,
            memory_note_count: 0,
            notice_item_id: "item_n1".parse().unwrap(),
            created_notice_text: "Created".to_owned(),
            greeting_item_id: "item_g1".parse().unwrap(),
            opening_turn_id: "turn_0".parse().unwrap(),
            opening_text: "Hello".to_owned(),
            opening_preview: "Hello".to_owned(),
        })
        .await
        .unwrap()
        .0
}

#[tokio::test]
async fn task_numbering_runs_delegation_correction_and_inbox_projection_work() {
    let dir = std::env::temp_dir().join(format!("sigo-task-store-{}", Uuid::new_v4()));
    let bot_store = BotStore::open_in_state_dir(&dir).unwrap();
    let bot = seed_bot(&bot_store, "bot_alpha00001").await;
    let ts = TaskStore::new(bot_store.sqlite().clone(), "env-1".parse().unwrap());

    // Create #1 and #2
    let (t1, b1) = ts
        .create_task(CreateTaskInput {
            bot_id: bot.id.parse().unwrap(),
            title: "Fix Safari click".to_owned(),
            source: "conversation".to_owned(),
            acceptance_criteria: vec![BotTaskCriterion {
                id: "ac_1".parse().unwrap(),
                text: "Click works".to_owned(),
                status: "pending".to_owned(),
                note: None,
            }],
            status: "in_progress".to_owned(),
            max_retries: 2,
            now_ms: 2_000,
        })
        .await
        .unwrap()
        .unwrap();
    assert_eq!(t1.number, 1);
    assert_eq!(b1.in_progress_count, 1);

    let (t2, b2) = ts
        .create_task(CreateTaskInput {
            bot_id: bot.id.parse().unwrap(),
            title: "Upgrade Vite".to_owned(),
            source: "conversation".to_owned(),
            acceptance_criteria: vec![],
            status: "planned".to_owned(),
            max_retries: 2,
            now_ms: 3_000,
        })
        .await
        .unwrap()
        .unwrap();
    assert_eq!(t2.number, 2);
    assert_eq!(b2.in_progress_count, 1);

    // Attach run to #1 -> durable work becomes true
    let term = BotTerminalRef {
        environment_id: "env-1".parse().unwrap(),
        core_id: "core-1".parse().unwrap(),
        address: "t1".to_owned(),
        space_id: None,
    };
    let (t1_running, run1, _) = ts
        .attach_spawned_run(
            InsertRunInput {
                id: "run_001".parse().unwrap(),
                task_id: t1.id.clone(),
                bot_id: bot.id.parse().unwrap(),
                attempt: 1,
                core_id: "core-1".parse().unwrap(),
                terminal_address: "t1".to_owned(),
                space_id: None,
                worktree_path: Some("/tmp/wt".to_owned()),
                repo_root: None,
                branch: None,
                command: Some("echo hi".to_owned()),
                started_at: 2_500,
            },
            term.clone(),
        )
        .await
        .unwrap();
    assert_eq!(t1_running.attempt_count, 1);
    assert_eq!(run1.status, "running");
    assert!(bot_store.has_pending_durable_work().await.unwrap());

    // Record delegated answer and correct it
    let (del, _item, _) = ts
        .record_delegated_answer(
            InsertDelegatedInput {
                bot_id: bot.id.parse().unwrap(),
                task_id: t1.id.clone(),
                task_number: 1,
                run_id: Some(run1.id.clone()),
                question: "Install vitest? (y/n)".to_owned(),
                answer: "yes".to_owned(),
                policy_reason: "Routine".to_owned(),
                created_at: 2_600,
            },
            1_500,
        )
        .await
        .unwrap()
        .unwrap();
    let corrected = ts
        .correct_delegated_answer(
            &bot.id.parse().unwrap(),
            &del.id,
            "Use workspace vitest",
            2_700,
        )
        .await
        .unwrap()
        .unwrap();
    assert!(corrected.delegated_answer.corrected);
    assert_eq!(
        corrected.delegated_answer.correction_text.as_deref(),
        Some("Use workspace vitest")
    );
    let patched_item = corrected.updated_item.expect("activity item patched");
    assert!(patched_item.payload_json.contains("Use workspace vitest"));

    // Open question card on #1 -> status becomes needs_you, Inbox projects attention group
    let opened = ts
        .open_task_decision_card(
            &bot.id.parse().unwrap(),
            "question",
            "run_001:q1",
            serde_json::json!({
                "taskId": t1.id,
                "taskNumber": 1,
                "title": t1.title,
                "prompt": "Safari only or both?",
                "options": [{ "key": "1", "label": "Safari only" }],
                "terminalRef": term,
                "runId": run1.id,
            }),
            None,
            2_800,
        )
        .await
        .unwrap()
        .unwrap();
    assert!(opened.created);
    assert_eq!(opened.bot.needs_you_count, 1);

    let bots = bot_store.list_bots().await.unwrap();
    let tasks = ts.list_tasks(None).await.unwrap();
    let inbox = project_bot_tasks_to_inbox(&bots, &tasks, std::slice::from_ref(&opened.card));
    assert_eq!(inbox.len(), 1);
    assert_eq!(inbox[0].inbox_group, "attention");
    assert_eq!(inbox[0].task_number, 1);
    assert!(inbox[0].pending_card.is_some());

    // Cancel #1 -> pending card superseded, active run canceled, omitted from Inbox
    let canceled = ts
        .cancel_task(&bot.id.parse().unwrap(), &t1.id, 3_500)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(canceled.task.status, "canceled");
    assert_eq!(canceled.expired_cards.len(), 1);
    assert_eq!(canceled.expired_cards[0].status, "superseded");
    assert!(!bot_store.has_pending_durable_work().await.unwrap());

    bot_store.close();
    let _ = fs::remove_dir_all(&dir);
}
