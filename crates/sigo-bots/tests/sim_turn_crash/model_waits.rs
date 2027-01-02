//! Invariant 13: turns that wait for a model (SIGO-1582).

use super::*;
use sigo_bots::WaitReason;

const HOUR: i64 = 60 * 60 * 1000;
const TURNS: [&str; 2] = ["turn_a", "turn_b"];

fn limit() -> WaitReason {
    WaitReason::Limit {
        coding_plan: Some("codex".to_owned()),
        resets_at: None,
    }
}

impl SimDriver {
    /// A message in a Side conversation of its own, whose turn starts when it can.
    fn seed_message(&self, conversation: &str, turn: &str) {
        self.seed_running_turn(conversation, turn, true);
        self.inspect
            .execute(
                "UPDATE bot_turns SET status = 'queued' WHERE id = ?1",
                [turn],
            )
            .unwrap();
        self.inspect
            .execute(
                "INSERT INTO bot_turn_messages
                     (id, bot_id, conversation_id, turn_id, seq, role, content, tainted, created_at, item_id)
                 VALUES (?1, ?2, ?3, ?4, 1, 'user', 'Hello', 0, ?5, ?6)",
                rusqlite::params![
                    format!("tmsg_{turn}"),
                    BOT_ID,
                    conversation,
                    turn,
                    BASE_NOW,
                    format!("item_{turn}")
                ],
            )
            .unwrap();
    }

    async fn settle(&self, blocker: Option<WaitReason>, now: i64) {
        self.turn_store
            .settle_waits(&self.bot_id, blocker, now)
            .await
            .unwrap();
    }

    async fn claim(&self, now: i64) -> Vec<String> {
        let claimed = self.turn_store.claim_waiting(&self.bot_id, now).await;
        claimed
            .unwrap()
            .iter()
            .map(|turn| turn.id.to_string())
            .collect()
    }

    /// A model is asked from here on.
    async fn ask_model(&self, turn: &str) {
        let turn = turn.parse().unwrap();
        self.turn_store
            .record_model_step(&turn, false)
            .await
            .unwrap();
    }

    async fn crash(&self, now: i64) {
        self.turn_store
            .reconcile_on_startup(now, "Sim Mac")
            .await
            .unwrap();
    }

    fn status(&self, turn: &str) -> String {
        self.inspect
            .query_row(
                "SELECT status FROM bot_turns WHERE id = ?1",
                [turn],
                |row| row.get(0),
            )
            .unwrap()
    }

    fn prompt(&self, turn: &str) -> Vec<(String, String)> {
        self.inspect
            .prepare("SELECT role, content FROM bot_turn_messages WHERE turn_id = ?1 ORDER BY seq")
            .unwrap()
            .query_map([turn], |row| Ok((row.get(0)?, row.get(1)?)))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap()
    }

    fn error_cards(&self) -> u32 {
        self.inspect
            .query_row(
                "SELECT COUNT(*) FROM bot_decision_cards WHERE kind = 'error'",
                [],
                |row| row.get(0),
            )
            .unwrap()
    }
}

/// The process dies at each point between the end of the wait and the first request to the model.
#[tokio::test]
async fn a_crash_while_a_message_goes_on_undoes_its_start_until_a_model_was_asked() {
    let driver = SimDriver::new().await;
    driver.seed_message("side_a", "turn_a");
    driver.settle(Some(limit()), BASE_NOW).await;
    assert_eq!(driver.claim(BASE_NOW).await, Vec::<String>::new());
    driver.crash(BASE_NOW + 1).await;
    assert_eq!(driver.claim(BASE_NOW + 1).await, Vec::<String>::new());

    // The wait is over, and nothing started.
    driver.settle(None, BASE_NOW + 2).await;
    driver.crash(BASE_NOW + 3).await;
    assert_eq!(driver.status("turn_a"), "queued");
    assert_eq!(driver.claim(BASE_NOW + 3).await, ["turn_a"]);
    assert_eq!(driver.claim(BASE_NOW + 3).await, Vec::<String>::new());

    // It started, and no model knows of it. The limit can be there again.
    driver.crash(BASE_NOW + 4).await;
    assert_eq!(driver.status("turn_a"), "queued");
    assert_eq!(driver.error_cards(), 0, "nobody has to decide anything");
    driver.settle(Some(limit()), BASE_NOW + 5).await;
    assert_eq!(driver.claim(BASE_NOW + 5).await, Vec::<String>::new());
    driver.settle(None, BASE_NOW + 6).await;
    assert_eq!(driver.claim(BASE_NOW + 6).await, ["turn_a"]);

    // A model was asked, so its work can have begun. The owner decides, as after any other crash.
    driver.ask_model("turn_a").await;
    driver.crash(BASE_NOW + 7).await;
    assert_eq!(driver.status("turn_a"), "interrupted");
    assert_eq!(driver.error_cards(), 1);
    driver.settle(None, BASE_NOW + 8).await;
    assert_eq!(driver.claim(BASE_NOW + 8).await, Vec::<String>::new());
}

/// What the owner says about a Routine report waits and goes on like any other message.
#[tokio::test]
async fn a_message_about_a_routine_report_waits_too() {
    let driver = SimDriver::new().await;
    driver.seed_message("hit_a", "turn_a");
    driver
        .inspect
        .execute_batch(
            "UPDATE bot_conversations SET scope = 'routine', title = NULL, title_source = NULL,
                 opened_by_operation = NULL WHERE id = 'hit_a'",
        )
        .unwrap();
    driver.settle(Some(limit()), BASE_NOW).await;
    assert_eq!(driver.claim(BASE_NOW).await, Vec::<String>::new());
    driver.settle(None, BASE_NOW + 1).await;
    assert_eq!(driver.claim(BASE_NOW + 1).await, ["turn_a"]);
    let turn = "turn_a".parse().unwrap();
    let held = driver.turn_store.hold_turn(&turn, limit(), BASE_NOW + 2);
    assert!(held.await.unwrap().is_some());
}

/// A sign-in, a timer and a start tell of the same end at the same time.
#[tokio::test(flavor = "multi_thread")]
async fn ends_that_are_told_together_start_a_turn_once() {
    let driver = SimDriver::new().await;
    for round in 0..20 {
        let (conversation, turn) = (format!("side_{round}"), format!("turn_{round}"));
        driver.seed_message(&conversation, &turn);
        driver.settle(Some(limit()), BASE_NOW).await;
        let told = (0..6).map(|_| {
            let (store, bot) = (driver.turn_store.clone(), driver.bot_id.clone());
            tokio::spawn(async move {
                store.settle_waits(&bot, None, BASE_NOW + 1).await.unwrap();
                store.claim_waiting(&bot, BASE_NOW + 1).await.unwrap().len()
            })
        });
        let told: Vec<_> = told.collect();
        let mut started = 0;
        for one in told {
            started += one.await.unwrap();
        }
        assert_eq!(started, 1, "{turn}");
        let id: TurnId = turn.parse().unwrap();
        let settled =
            driver
                .turn_store
                .settle_turn_aborted(&driver.bot_id, &id, "", &[], 0, BASE_NOW + 2);
        settled.await.unwrap().unwrap();
    }
}

/// The model stops while a tool runs, after the owner has read a part of the answer.
#[tokio::test]
async fn a_limit_halfway_keeps_the_text_and_never_runs_a_call_again() {
    let driver = SimDriver::new().await;
    driver.seed_message("side_a", "turn_a");
    let turn: TurnId = "turn_a".parse().unwrap();
    assert_eq!(driver.claim(BASE_NOW).await, ["turn_a"]);
    driver.ask_model("turn_a").await;
    driver
        .inspect
        .execute(
            "INSERT INTO bot_tool_idempotency (bot_id, conversation_id, pi_tool_call_id, turn_id,
                 tool_name, effect_class, args_json, args_hash, status, updated_at)
             VALUES (?1, 'side_a', 'call_1', 'turn_a', 'bot_external_send', 'external_send', '{}', 'h',
                 'in_flight', ?2)",
            rusqlite::params![BOT_ID, BASE_NOW],
        )
        .unwrap();
    let shown = "I sent the first one.".to_owned();
    let shown = driver.turn_store.append_shown_text(&turn, shown);
    shown.await.unwrap();
    let held = driver
        .turn_store
        .hold_turn(&turn, limit(), BASE_NOW + 1)
        .await
        .unwrap();
    assert_eq!(held.unwrap().0.len(), 1, "the text stays for the owner");
    // A second report of the same end changes nothing.
    let again = driver
        .turn_store
        .hold_turn(&turn, limit(), BASE_NOW + 1)
        .await
        .unwrap();
    assert_eq!(again, None);

    driver.crash(BASE_NOW + 2).await;
    let prompt = driver.prompt("turn_a");
    let roles: Vec<&str> = prompt.iter().map(|(role, _)| role.as_str()).collect();
    assert_eq!(roles, ["user", "toolResult", "assistant", "user"]);
    assert!(prompt[1].1.contains("outcome_unknown"));
    assert_eq!(prompt[2].1, "I sent the first one.");
    let status: String = driver
        .inspect
        .query_row("SELECT status FROM bot_tool_idempotency", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(status, "uncertain");

    // A try that meets the limit at once adds nothing to what the model reads.
    driver.settle(None, BASE_NOW + 3).await;
    assert_eq!(driver.claim(BASE_NOW + 3).await, ["turn_a"]);
    driver.ask_model("turn_a").await;
    driver
        .turn_store
        .hold_turn(&turn, limit(), BASE_NOW + 4)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(driver.prompt("turn_a"), prompt);
}

#[derive(Debug, Clone, Copy)]
enum WaitOp {
    /// What holds the Bot back is looked at: a limit, or nothing.
    Settle {
        blocked: bool,
    },
    Claim,
    AskModel {
        turn: usize,
    },
    MeetLimit {
        turn: usize,
    },
    Answer {
        turn: usize,
    },
    Crash,
    HoursPass(i64),
}

/// Where a turn is, as far as the owner can tell.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Place {
    Waits,
    MayStart,
    Started,
    /// A model has it.
    Asked,
    Over,
}

fn wait_ops() -> impl Strategy<Value = Vec<WaitOp>> {
    let turn = 0..TURNS.len();
    prop::collection::vec(
        prop_oneof![
            3 => any::<bool>().prop_map(|blocked| WaitOp::Settle { blocked }),
            3 => Just(WaitOp::Claim),
            3 => turn.clone().prop_map(|turn| WaitOp::AskModel { turn }),
            3 => turn.clone().prop_map(|turn| WaitOp::MeetLimit { turn }),
            1 => turn.prop_map(|turn| WaitOp::Answer { turn }),
            2 => Just(WaitOp::Crash),
            1 => (1..5i64).prop_map(WaitOp::HoursPass),
        ],
        1..40,
    )
}

proptest! {
    #![proptest_config(sigo_types::proptest_config!(PropTier::Sim))]
    #[test]
    fn a_wait_ends_in_one_request_whatever_crashes(ops in wait_ops()) {
        let runtime = tokio::runtime::Builder::new_current_thread().build().unwrap();
        runtime.block_on(async {
            let driver = SimDriver::new().await;
            let mut places = [Place::Waits; 2];
            let mut now = BASE_NOW;
            // Since when each waits, without the time that it was worked on, and when that began.
            let (mut since, mut started) = ([BASE_NOW; 2], [BASE_NOW; 2]);
            for (index, turn) in TURNS.iter().enumerate() {
                driver.seed_message(&format!("side_{index}"), turn);
            }
            driver.settle(Some(limit()), now).await;
            for op in ops {
                match op {
                    WaitOp::Settle { blocked } => {
                        driver.settle(blocked.then(limit), now).await;
                        for (place, since) in places.iter_mut().zip(since) {
                            if matches!(place, Place::Waits | Place::MayStart) {
                                // Nobody answers the question after six hours here.
                                let goes = !blocked && now - since < 6 * HOUR;
                                *place = if goes { Place::MayStart } else { Place::Waits };
                            }
                        }
                    }
                    WaitOp::Claim => {
                        let claimed = driver.claim(now).await;
                        for (index, turn) in TURNS.iter().enumerate() {
                            let starts = claimed.iter().any(|one| one == turn);
                            assert_eq!(starts, places[index] == Place::MayStart, "{turn}");
                            if starts {
                                places[index] = Place::Started;
                                started[index] = now;
                            }
                        }
                    }
                    WaitOp::AskModel { turn } if places[turn] == Place::Started => {
                        driver.ask_model(TURNS[turn]).await;
                        places[turn] = Place::Asked;
                    }
                    WaitOp::MeetLimit { turn } => {
                        let held = driver
                            .turn_store
                            .hold_turn(&TURNS[turn].parse().unwrap(), limit(), now)
                            .await
                            .unwrap();
                        let runs = matches!(places[turn], Place::Started | Place::Asked);
                        assert_eq!(held.is_some(), runs);
                        if runs {
                            places[turn] = Place::Waits;
                            since[turn] += now - started[turn];
                        }
                    }
                    WaitOp::Answer { turn } if places[turn] == Place::Asked => {
                        let id = TURNS[turn].parse().unwrap();
                        let done = driver
                            .turn_store
                            .settle_turn_done(&driver.bot_id, &id, "Hi", &[], 0, now);
                        assert!(done.await.unwrap().is_some());
                        places[turn] = Place::Over;
                    }
                    WaitOp::Crash => {
                        driver.crash(now).await;
                        for place in &mut places {
                            *place = match *place {
                                Place::Started => Place::MayStart,
                                Place::Asked => Place::Over,
                                kept => kept,
                            };
                        }
                    }
                    WaitOp::HoursPass(hours) => now += hours * HOUR,
                    WaitOp::AskModel { .. } | WaitOp::Answer { .. } => {}
                }
                for (place, turn) in places.iter().zip(TURNS) {
                    let status = driver.status(turn);
                    let expected: &[&str] = match place {
                        Place::Waits | Place::MayStart => &["queued"],
                        Place::Started | Place::Asked => &["running"],
                        Place::Over => &["done", "interrupted"],
                    };
                    assert!(expected.contains(&status.as_str()), "{turn} {place:?} {status}");
                }
            }
        });
    }
}
