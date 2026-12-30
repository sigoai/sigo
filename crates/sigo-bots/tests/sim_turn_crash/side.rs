use super::*;

impl SimDriver {
    /// Invariant 9: a conversation has at most one turn that runs.
    pub(super) fn assert_one_running_turn_in_each_conversation(&self) {
        let crowded: Vec<(String, u32)> = self
            .inspect
            .prepare(
                "SELECT conversation_id, COUNT(*) FROM bot_turns
                 WHERE status IN ('running', 'compacting')
                 GROUP BY conversation_id HAVING COUNT(*) > 1",
            )
            .unwrap()
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        assert_eq!(crowded, [], "conversations with more than one running turn");
    }

    /// Invariant 10: one operation creates at most one conversation.
    pub(super) fn assert_one_conversation_for_each_operation(&self) {
        let repeated: Vec<(String, u32)> = self
            .inspect
            .prepare(
                "SELECT opened_by_operation, COUNT(*) FROM bot_conversations
                 WHERE opened_by_operation IS NOT NULL
                 GROUP BY bot_id, opened_by_operation HAVING COUNT(*) > 1",
            )
            .unwrap()
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        assert_eq!(
            repeated,
            [],
            "operations that created more than one conversation"
        );
    }

    /// A conversation with a message of the owner and the turn that answers it, as the first
    /// message of a Side conversation leaves them in one transaction.
    pub(super) fn seed_running_turn(&self, conversation: &str, turn: &str, side: bool) {
        if side {
            self.inspect
                .execute(
                    "INSERT INTO bot_conversations
                        (id, bot_id, kind, scope, title, title_source, opened_by_operation)
                     VALUES (?1, ?2, 'owner', 'side', 'Plan the week', 'first_words', ?3)",
                    [conversation, BOT_ID, &format!("op_{turn}")],
                )
                .unwrap();
        }
        self.inspect
            .execute(
                "INSERT INTO bot_turns (id, bot_id, conversation_id, operation_id, kind, status,
                    tainted, started_at)
                 VALUES (?1, ?2, ?3, ?4, 'user', 'running', 0, ?5)",
                rusqlite::params![turn, BOT_ID, conversation, format!("op_{turn}"), BASE_NOW],
            )
            .unwrap();
        self.inspect
            .execute(
                "INSERT INTO bot_conversation_items
                    (bot_id, conversation_id, seq, id, kind, turn_id, payload_json, created_at)
                 SELECT ?1, ?2, COALESCE(MAX(seq), 0) + 1, ?3, 'user_message', ?4, ?5, ?6
                 FROM bot_conversation_items WHERE conversation_id = ?2",
                rusqlite::params![
                    BOT_ID,
                    conversation,
                    format!("item_{turn}"),
                    turn,
                    serde_json::json!({
                        "text": format!("About {conversation}"),
                        "source": { "kind": "trusted_device" },
                    })
                    .to_string(),
                    BASE_NOW
                ],
            )
            .unwrap();
    }
}

/// A turn of a Side conversation crashes at each boundary while Main and a second Side
/// conversation have turns of their own, and all three use the same call ID.
#[tokio::test]
async fn side_crash_boundaries_reconcile_each_conversation_alone() {
    for boundary in 0..=3 {
        let driver = SimDriver::new().await;
        let main = driver.oracle.conversation_id.to_string();
        let turns = [
            (main.as_str(), "turn_main", false, 1),
            ("side_week", "turn_week", true, boundary),
            ("side_trip", "turn_trip", true, 2),
        ];
        for (conversation, turn, side, end) in turns {
            driver.seed_running_turn(conversation, turn, side);
            let mut state = driver
                .turn_store
                .load_conversation_state(&conversation.parse().unwrap())
                .await
                .unwrap()
                .unwrap();
            let events = [
                TurnEvent::ToolCall {
                    turn_id: turn.parse().unwrap(),
                    call_id: "call_0".parse().unwrap(),
                    tool_name: "bot_read_tasks".into(),
                    effect: ToolEffect::Read,
                    args: serde_json::json!({}),
                    approved_for_call: false,
                    expires_at: None,
                },
                TurnEvent::ToolCallCommitted {
                    turn_id: turn.parse().unwrap(),
                    call_id: "call_0".parse().unwrap(),
                    tool_name: "bot_read_tasks".into(),
                    result: ToolExecutionResultState {
                        text: conversation.into(),
                        is_error: false,
                        details: None,
                    },
                    tainted_output: false,
                },
                TurnEvent::ModelCompleted {
                    turn_id: turn.parse().unwrap(),
                    reply_text: format!("Answer in {conversation}"),
                },
            ];
            for event in events.into_iter().take(end) {
                let (next, effects) = step(state, event, driver.clock.now()).unwrap();
                for effect in effects {
                    driver.turn_store.apply_turn_effect(&effect).await.unwrap();
                }
                state = next;
            }
        }
        driver.assert_one_running_turn_in_each_conversation();

        let report = driver
            .turn_store
            .reconcile_on_startup(BASE_NOW + 1, "Sim Mac")
            .await
            .unwrap();
        let unfinished = turns.iter().filter(|(.., end)| *end < 3).count();
        assert_eq!(report.interrupted_turns.len(), unfinished);
        for (conversation, turn, _, end) in turns {
            let state = driver
                .turn_store
                .load_conversation_state(&conversation.parse().unwrap())
                .await
                .unwrap()
                .unwrap();
            let turn_id = turn.parse().unwrap();
            assert_eq!(
                state.turn(&turn_id).unwrap().progress.status,
                if end == 3 {
                    TurnStatus::Done
                } else {
                    TurnStatus::Interrupted
                },
                "{conversation} at {end}"
            );
            // Each conversation has its own call under the shared ID, and no other's answer.
            let calls: Vec<_> = state
                .tool_calls
                .iter()
                .filter(|call| call.turn_id == turn_id)
                .collect();
            assert_eq!(calls.len(), usize::from(end > 0), "{conversation}");
            if end == 1 {
                assert_eq!(calls[0].status, ToolCallStatus::Uncertain);
            }
            if end >= 2 {
                assert_eq!(calls[0].result.as_ref().unwrap().text, conversation);
            }
            let answers: Vec<_> = state
                .items
                .iter()
                .filter(|item| item.kind == "assistant_message")
                .filter_map(|item| item.payload.pointer("/parts/0/text")?.as_str())
                .filter(|text| text.starts_with("Answer in "))
                .collect();
            assert_eq!(
                answers,
                if end == 3 {
                    vec![format!("Answer in {conversation}")]
                } else {
                    Vec::new()
                }
            );
            // The owner is asked to send the message again where it was interrupted.
            let asked: Vec<_> = state
                .cards
                .iter()
                .filter(|card| card.kind == "error" && card.status == CardStatus::Pending)
                .collect();
            assert_eq!(asked.len(), usize::from(end < 3), "{conversation}");
            if let [card] = asked.as_slice() {
                assert_eq!(card.payload["turnId"], turn);
                assert_eq!(card.payload["retryItemId"], format!("item_{turn}"));
                let shown = state.items.iter().any(|item| {
                    item.kind == "decision_card" && item.payload["cardId"] == card.id.as_str()
                });
                assert!(shown, "{conversation} shows its card");
            }
        }
        driver.assert_one_running_turn_in_each_conversation();
        driver.assert_one_conversation_for_each_operation();
        // The store refuses a second conversation for an operation that already created one.
        let second = driver.inspect.execute(
            "INSERT INTO bot_conversations
                (id, bot_id, kind, scope, title, title_source, opened_by_operation)
             VALUES ('side_again', ?1, 'owner', 'side', 'Plan the week', 'first_words', 'op_turn_week')",
            [BOT_ID],
        );
        assert_eq!(
            second.unwrap_err().sqlite_error_code(),
            Some(rusqlite::ErrorCode::ConstraintViolation)
        );
        let again = driver
            .turn_store
            .reconcile_on_startup(BASE_NOW + 2, "Sim Mac")
            .await
            .unwrap();
        assert!(again.interrupted_turns.is_empty() && again.uncertain_tools.is_empty());
    }
}

impl SimDriver {
    /// How many rows of each table that hangs on a conversation still name `conversation`.
    fn rows_naming(&self, conversation: &str) -> Vec<(&'static str, u32)> {
        [
            ("bot_conversations", "id"),
            ("bot_conversation_items", "conversation_id"),
            ("bot_turns", "conversation_id"),
            ("bot_turn_messages", "conversation_id"),
            ("bot_tool_idempotency", "conversation_id"),
            ("bot_decision_cards", "conversation_id"),
            ("bot_compaction_mirror", "conversation_id"),
            ("bot_cli_cursors", "conversation_id"),
        ]
        .into_iter()
        .map(|(table, column)| {
            let count = self
                .inspect
                .query_row(
                    &format!("SELECT COUNT(*) FROM {table} WHERE {column} = ?1"),
                    [conversation],
                    |row| row.get(0),
                )
                .unwrap();
            (table, count)
        })
        .filter(|(_, count)| *count > 0)
        .collect()
    }

    fn needs_you(&self) -> u32 {
        self.inspect
            .query_row(
                "SELECT needs_you_count FROM bot_bots WHERE id = ?1",
                [BOT_ID],
                |row| row.get(0),
            )
            .unwrap()
    }
}

/// The owner deletes a Side conversation at each boundary of its turn, up to the one where the
/// turn waits at a card, while Main and a second Side conversation have turns of their own. The
/// run of the deleted turn goes on writing what it had begun, and then the process dies.
#[tokio::test]
async fn deleting_a_conversation_whose_turn_runs_leaves_nothing_to_begin_again() {
    let events_of = |turn: &str, conversation: &str| {
        [
            TurnEvent::ToolCall {
                turn_id: turn.parse().unwrap(),
                call_id: "call_0".parse().unwrap(),
                tool_name: "bot_read_tasks".into(),
                effect: ToolEffect::Read,
                args: serde_json::json!({}),
                approved_for_call: false,
                expires_at: None,
            },
            TurnEvent::ToolCallCommitted {
                turn_id: turn.parse().unwrap(),
                call_id: "call_0".parse().unwrap(),
                tool_name: "bot_read_tasks".into(),
                result: ToolExecutionResultState {
                    text: conversation.into(),
                    is_error: false,
                    details: None,
                },
                tainted_output: false,
            },
            // An external send waits for the owner: the turn parks at a card of its conversation.
            TurnEvent::ToolCall {
                turn_id: turn.parse().unwrap(),
                call_id: "call_1".parse().unwrap(),
                tool_name: "sim_external_send".into(),
                effect: ToolEffect::ExternalSend,
                args: serde_json::json!({ "to": conversation }),
                approved_for_call: false,
                expires_at: None,
            },
        ]
    };
    for boundary in 0..=3 {
        let driver = SimDriver::new().await;
        let bot: BotId = BOT_ID.parse().unwrap();
        let main = driver.oracle.conversation_id.to_string();
        let turns = [
            (main.as_str(), "turn_main", false, 1),
            ("side_gone", "turn_gone", true, boundary),
            ("side_trip", "turn_trip", true, 3),
        ];
        let mut late = Vec::new();
        for (conversation, turn, side, end) in turns {
            driver.seed_running_turn(conversation, turn, side);
            let mut state = driver
                .turn_store
                .load_conversation_state(&conversation.parse().unwrap())
                .await
                .unwrap()
                .unwrap();
            for (at, event) in events_of(turn, conversation).into_iter().enumerate() {
                let (next, effects) = step(state.clone(), event, driver.clock.now()).unwrap();
                state = next;
                if at >= end {
                    // What the run of the turn would still write after this boundary.
                    if conversation == "side_gone" {
                        late.extend(effects);
                    }
                    continue;
                }
                for effect in effects {
                    driver.turn_store.apply_turn_effect(&effect).await.unwrap();
                }
            }
        }
        // Each conversation that reached its card counts for `Needs you`.
        let waiting = 1 + u32::from(boundary == 3);
        assert_eq!(
            driver.needs_you(),
            waiting,
            "before the delete at {boundary}"
        );
        let kept_before = driver.rows_naming("side_trip");
        let main_before = driver.rows_naming(&main);

        let deleted = driver
            .turn_store
            .delete_side(&bot, &"side_gone".parse().unwrap(), BASE_NOW + 1)
            .await
            .unwrap();
        let OwnerChange::Done(deleted) = deleted else {
            panic!("the conversation was not deleted at {boundary}: {deleted:?}");
        };
        assert_eq!(deleted.unfinished, ["turn_gone".parse().unwrap()]);
        assert_eq!(
            deleted.bot.needs_you_count, 1,
            "after the delete at {boundary}"
        );
        assert_eq!(driver.rows_naming("side_gone"), [], "at {boundary}");

        // The run of the deleted turn had not heard of it yet. Whatever it writes is refused or
        // changes nothing: no row names the conversation again, and nothing lands elsewhere.
        for effect in &late {
            let _refused = driver.turn_store.apply_turn_effect(effect).await;
        }
        assert_eq!(driver.rows_naming("side_gone"), [], "late at {boundary}");
        assert_eq!(driver.rows_naming("side_trip"), kept_before);
        assert_eq!(driver.rows_naming(&main), main_before);
        assert_eq!(driver.needs_you(), 1, "late at {boundary}");

        // The process dies and starts again: only the turns of the other conversations are found.
        let report = driver
            .turn_store
            .reconcile_on_startup(BASE_NOW + 2, "Sim Mac")
            .await
            .unwrap();
        let found: Vec<&str> = report
            .interrupted_turns
            .iter()
            .map(TurnId::as_str)
            .collect();
        assert_eq!(found, ["turn_main"], "at {boundary}");
        assert_eq!(driver.rows_naming("side_gone"), [], "restart at {boundary}");
        // The turn that waits at its card in the other Side conversation still waits there.
        let trip = driver
            .turn_store
            .load_conversation_state(&"side_trip".parse().unwrap())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(
            trip.turn(&"turn_trip".parse().unwrap())
                .unwrap()
                .progress
                .status,
            TurnStatus::ParkedDecision
        );
        // Its card, and the card that asks to send the interrupted message of Main again.
        assert_eq!(driver.needs_you(), 2, "restart at {boundary}");
        driver.assert_one_running_turn_in_each_conversation();
        driver.assert_one_conversation_for_each_operation();
        let again = driver
            .turn_store
            .reconcile_on_startup(BASE_NOW + 3, "Sim Mac")
            .await
            .unwrap();
        assert!(again.interrupted_turns.is_empty() && again.uncertain_tools.is_empty());
        assert!(matches!(
            driver
                .turn_store
                .delete_side(&bot, &"side_gone".parse().unwrap(), BASE_NOW + 4)
                .await
                .unwrap(),
            OwnerChange::Missing
        ));
    }
}
