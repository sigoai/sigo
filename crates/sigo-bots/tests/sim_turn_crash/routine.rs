use super::*;

#[tokio::test]
async fn sim_turn_crash_routine_replays_until_the_third_interruption() {
    for interruptions in 0..=3 {
        let mut driver = SimDriver::new().await;
        sigo_store::rehearse_and_apply(
            &driver.state_dir.join("bots.sqlite"),
            &mut driver.inspect,
            &sigo_routines::schema_plan(),
        )
        .unwrap();
        driver.inspect.execute(
            "INSERT INTO routine_routines (id, environment_id, bot_id, name, instructions, trigger_kind, trigger_json, created_at, updated_at)
             VALUES ('rtn_digest','env_sim', ?1,'Digest','Summarize','schedule','{}',?2,?2)",
            rusqlite::params![BOT_ID, BASE_NOW],
        ).unwrap();
        driver.inspect.execute(
            "INSERT INTO routine_hits (id, operation_id, routine_id, bot_id, turn_id, conversation_id, name, instructions, trigger_kind, trigger_summary, trigger_input, manual, scheduled_for, created_at, tainted, status)
             VALUES ('hit_digest','op_digest','rtn_digest',?1,'turn_digest','digest','Digest','Summarize','schedule','Digest','',0,?2,?2,1,'working')",
            rusqlite::params![BOT_ID, BASE_NOW],
        ).unwrap();
        driver.inspect.execute(
            "INSERT INTO bot_conversations (id, bot_id, kind, scope) VALUES ('digest', ?1, 'owner', 'routine')",
            [BOT_ID],
        ).unwrap();
        driver.inspect.execute(
            "INSERT INTO bot_turns (id, bot_id, conversation_id, operation_id, kind, status, tainted, started_at)
             VALUES ('turn_digest', ?1, 'digest', 'op_digest', 'routine', 'running', 1, ?2)",
            rusqlite::params![BOT_ID, BASE_NOW],
        ).unwrap();
        let conversation = "digest".parse().unwrap();
        let turn_id = "turn_digest".parse().unwrap();
        let store = &driver.turn_store;
        for attempt in 1..=interruptions {
            store
                .reconcile_on_startup(BASE_NOW + attempt, "Sim Mac")
                .await
                .unwrap();
            store
                .reconcile_on_startup(BASE_NOW + attempt, "Sim Mac")
                .await
                .unwrap();
            let state = store
                .load_conversation_state(&conversation)
                .await
                .unwrap()
                .unwrap();
            assert_eq!(state.cards, []);
            assert!(state.turn(&turn_id).unwrap().progress.tainted);
            if attempt < 3 {
                assert_eq!(
                    state.turn(&turn_id).unwrap().progress.status,
                    TurnStatus::Queued
                );
                driver
                    .inspect
                    .execute(
                        "UPDATE bot_turns SET status = 'running' WHERE id = 'turn_digest'",
                        [],
                    )
                    .unwrap();
            }
        }
        if interruptions < 3 {
            store
                .settle_turn_done(&driver.bot_id, &turn_id, "One report", &[], 4, BASE_NOW + 4)
                .await
                .unwrap()
                .unwrap();
        }
        store
            .reconcile_on_startup(BASE_NOW + 5, "Sim Mac")
            .await
            .unwrap();
        assert!(
            store
                .settle_turn_done(
                    &driver.bot_id,
                    &turn_id,
                    "Late report",
                    &[],
                    6,
                    BASE_NOW + 6
                )
                .await
                .unwrap()
                .is_none()
        );
        let (conversations, status, report): (i64, String, Option<String>) = driver.inspect.query_row(
            "SELECT (SELECT count(*) FROM bot_conversations WHERE scope='routine'), status, report FROM routine_hits WHERE id='hit_digest'",
            [], |row| Ok((row.get(0)?,row.get(1)?,row.get(2)?))
        ).unwrap();
        assert_eq!(conversations, 1);
        if interruptions == 3 {
            assert_eq!(status, "failed");
            assert!(report.is_none());
        } else {
            assert_eq!(status, "reported");
            assert_eq!(report.as_deref(), Some("One report"));
        }
        let state = store
            .load_conversation_state(&conversation)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(state.turns.len(), 1);
        assert_eq!(
            state.turn(&turn_id).unwrap().progress.status,
            if interruptions == 3 {
                TurnStatus::Failed
            } else {
                TurnStatus::Done
            }
        );
        assert_eq!(
            state
                .items
                .iter()
                .filter(|item| item.kind == "assistant_message")
                .count(),
            usize::from(interruptions < 3)
        );
        assert_eq!(
            driver
                .turn_store
                .load_bot_durable_state(&driver.bot_id)
                .await
                .unwrap()
                .unwrap()
                .items,
            driver.oracle.items
        );
    }
}
