use super::*;

/// How far a message came that was sent while another turn ran, when the process dies.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Came {
    Waits,
    /// Written to the program, which has not confirmed it.
    Sent,
    /// The program confirmed it.
    Taken,
    /// The turn it was sent into ended without a word about it.
    LeftOver,
}

impl SimDriver {
    /// A message of the owner that came while `during` ran, as admission leaves it.
    fn seed_message_during(&self, during: &str, turn: &str, tainted: bool) {
        let conversation = self.oracle.conversation_id.to_string();
        self.seed_running_turn(&conversation, turn, false);
        self.inspect
            .execute(
                "UPDATE bot_turns SET status = 'queued', during_turn_id = ?2, tainted = ?3
                 WHERE id = ?1",
                rusqlite::params![turn, during, tainted],
            )
            .unwrap();
        self.inspect
            .execute(
                "INSERT INTO bot_turn_messages
                    (id, bot_id, conversation_id, turn_id, seq, role, content, tainted, created_at)
                 VALUES (?1, ?2, ?3, ?4, 1, 'user', ?4, ?5, ?6)",
                rusqlite::params![
                    format!("tmsg_{turn}"),
                    BOT_ID,
                    conversation,
                    turn,
                    tainted,
                    BASE_NOW
                ],
            )
            .unwrap();
    }

    fn strings(&self, sql: &str) -> Vec<String> {
        self.inspect
            .prepare(sql)
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap()
    }
}

/// Invariant 12. The process dies with one message at each point and another one behind it.
#[tokio::test]
async fn a_message_sent_into_a_turn_is_neither_lost_nor_sent_twice() {
    for came in [Came::Waits, Came::Sent, Came::Taken, Came::LeftOver] {
        let driver = SimDriver::new().await;
        let conversation = driver.oracle.conversation_id.clone();
        let running: TurnId = "turn_runs".parse().unwrap();
        let store = &driver.turn_store;
        driver.seed_running_turn(conversation.as_str(), "turn_runs", false);
        driver.seed_message_during("turn_runs", "turn_first", true);
        driver.seed_message_during("turn_runs", "turn_second", false);
        if came != Came::Waits {
            let (from, messages) = store
                .send_waiting(&conversation, &running, BASE_NOW)
                .await
                .unwrap()
                .unwrap();
            assert_eq!(from.as_str(), "turn_first");
            assert_eq!(messages.len(), 1);
            // What the program reads taints its turn before it can act on it.
            let turn = store.get_turn(&running).await.unwrap().unwrap();
            assert!(turn.tainted);
            if came == Came::Taken {
                let taken = store.take_sent(&running, &from, BASE_NOW).await.unwrap();
                assert_eq!(taken.len(), 1);
            }
        }
        if came == Came::LeftOver {
            let answer = TurnEvent::ModelCompleted {
                turn_id: running.clone(),
                reply_text: "Answer".to_owned(),
            };
            let state = store.load_conversation_state(&conversation).await.unwrap();
            let (_, effects) = step(state.unwrap(), answer, driver.clock.now()).unwrap();
            for effect in effects {
                store.apply_turn_effect(&effect).await.unwrap();
            }
        }

        let report = store
            .reconcile_on_startup(BASE_NOW + 1, "Sim Mac")
            .await
            .unwrap();
        let cut_off = usize::from(came != Came::LeftOver);
        assert_eq!(report.interrupted_turns.len(), cut_off, "{came:?}");
        // What a program may have read stays in the turn that was cut off, where the next one finds
        // it. Everything else still gets its own answer.
        let unknown = matches!(came, Came::Sent | Came::Taken);
        let waiting: &[&str] = if unknown {
            &["turn_second"]
        } else {
            &["turn_first", "turn_second"]
        };
        assert_eq!(driver.turns_with("queued"), waiting, "{came:?}");
        let mut started = Vec::new();
        while let [turn] = &driver.start_waiting().await[..] {
            driver.assert_one_running_turn_in_each_conversation();
            started.push(turn.clone());
            driver
                .inspect
                .execute("UPDATE bot_turns SET status = 'done' WHERE id = ?1", [turn])
                .unwrap();
        }
        assert_eq!(started, waiting, "{came:?}");

        // Each is there once, in the order in which the owner sent them.
        let messages = driver.strings("SELECT content FROM bot_turn_messages ORDER BY rowid");
        assert_eq!(messages, ["turn_first", "turn_second"], "{came:?}");
        let items = driver.strings(
            "SELECT COALESCE(id, '') FROM bot_conversation_items
             WHERE kind = 'user_message' ORDER BY seq",
        );
        assert_eq!(
            items,
            ["item_turn_runs", "item_turn_first", "item_turn_second"],
            "{came:?}"
        );
        let first_in =
            driver.strings("SELECT turn_id FROM bot_turn_messages WHERE content = 'turn_first'");
        let expected = if unknown { "turn_runs" } else { "turn_first" };
        assert_eq!(first_in, [expected], "{came:?}");
        if came == Came::LeftOver {
            let last = driver.strings(
                "SELECT kind FROM bot_conversation_items WHERE conversation_id =
                   (SELECT conversation_id FROM bot_turns WHERE id = 'turn_runs') ORDER BY seq",
            );
            assert_eq!(last[last.len() - 2..], ["user_message", "user_message"]);
        }
    }
}
