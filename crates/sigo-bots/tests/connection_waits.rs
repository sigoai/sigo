//! Contract tests for asking the owner once for a connection that a turn needs
//! (`docs/bot-durable-turn-state-machine.md` section 3.4).

#![cfg(unix)]

mod common;

use std::time::Duration;

use common::connector_bot::{
    CONNECTION, Fixture, Linear, READ_TOOL, WRITE_TOOL, eventually, open_bots, request_issue,
};
use serde_json::{Value, json};
use sigo_protocol::bots::v1::{
    DeleteBotRequest, SendBotMessageRequest, StartCleanBotContextRequest, StopBotTurnRequest,
};
use sigo_types::id::{DecisionCardId, TurnId};

const NOT_NOW: &str = r#"{"decision":"not_now"}"#;

fn list_issues() -> String {
    format!(r#"use_tool {READ_TOOL} '{{}}'; say "Waiting.""#)
}

fn ask_for_linear() -> String {
    r#"call connectors_request_connection '{"connectorId":"linear","why":"to read the issue you linked."}'; say "Waiting.""#
        .to_owned()
}

impl Fixture {
    /// The owner or the service changes the connection, and the Runtime tells the Bots.
    async fn linear_becomes(&self, linear: Linear) {
        self.connectors.set(linear);
        self.state.turns.settle_connection_waits().await;
    }

    /// The owner opens a Side conversation with the same request as [`Fixture::send`].
    async fn open_side(&self, operation_id: &str) -> TurnId {
        let first = SendBotMessageRequest {
            conversation_id: format!("side_{operation_id}"),
            bot_id: self.bot_id.to_string(),
            text: "File the checkout bug".to_owned(),
            operation_id: operation_id.to_owned(),
            opens_conversation: true,
            ..Default::default()
        };
        let sent = self.state.turns.send_message(first).await.unwrap();
        sent.turn_id.parse().unwrap()
    }

    async fn needs_you(&self) -> u32 {
        self.bot().await.bot.unwrap().needs_you_count
    }

    /// The only card about a connection.
    async fn connector_card(&self) -> Value {
        let mut cards = self.cards("connector").await;
        assert_eq!(cards.len(), 1, "{cards:?}");
        cards.remove(0)
    }

    async fn waits(&self, turn_id: &TurnId) -> DecisionCardId {
        self.turn_reaches(turn_id, "parked_decision").await;
        self.connector_card().await["id"]
            .as_str()
            .unwrap()
            .parse()
            .unwrap()
    }

    /// What the model read as the result of the first call of the turn.
    async fn result(&self, turn_id: &TurnId) -> String {
        let store = self.state.turns.turn_store();
        let calls = store.list_tool_calls_for_turn(&self.bot_id, turn_id).await;
        calls.unwrap()[0].result.clone().unwrap().text
    }

    async fn is_tainted(&self, turn_id: &TurnId) -> bool {
        let store = self.state.turns.turn_store();
        store.get_turn(turn_id).await.unwrap().unwrap().tainted
    }
}

/// A Bot whose sign-in to Linear ended.
async fn signed_out(first_run: &str) -> Fixture {
    let fixture = Fixture::new(first_run).await;
    fixture.connectors.set(Linear::SignInEnded);
    fixture
}

fn committed(tool: &str, is_error: bool) -> Vec<(String, String, Option<bool>)> {
    vec![(tool.to_owned(), "committed".to_owned(), Some(is_error))]
}

#[tokio::test]
async fn an_unattended_turn_fails_when_the_service_ends_its_sign_in() {
    let fixture = signed_out(&list_issues()).await;
    let sqlite = fixture.state.turns.turn_store().sqlite();
    let path = sqlite.path().to_owned();
    let bot = fixture.bot_id.clone();
    sqlite
        .write_async(move |conn| {
            sigo_store::rehearse_and_apply(&path, conn, &sigo_routines::schema_plan())?;
            conn.execute(
                "INSERT INTO routine_routines (id,environment_id,bot_id,name,instructions,trigger_kind,trigger_json,created_at,updated_at)
                 VALUES ('rtn_linear','env_test',?1,'Digest','Check','schedule','{}',1000,1000)",
                [bot.as_str()],
            )?;
            conn.execute(
                "INSERT INTO routine_hits (id,operation_id,routine_id,bot_id,turn_id,conversation_id,name,instructions,trigger_kind,trigger_summary,trigger_input,manual,scheduled_for,created_at,tainted,status)
                 VALUES ('hit_linear','rtn_linear','rtn_linear',?1,'turn_linear','conv_linear','Digest','Check','schedule','Digest','',0,1000,1000,0,'waiting')",
                [bot.as_str()],
            )?;
            Ok(())
        })
        .await
        .unwrap();

    let turn: TurnId = "turn_linear".parse().unwrap();
    fixture
        .state
        .turns
        .start_routine_turn(sigo_routines::RoutineTurn {
            bot_id: fixture.bot_id.clone(),
            turn_id: turn.clone(),
            conversation_id: "conv_linear".parse().unwrap(),
            operation_id: "rtn_linear".parse().unwrap(),
            instructions: "Review the latest issues.".to_owned(),
            context: "Scheduled digest.".to_owned(),
            webhook: None,
        })
        .await
        .unwrap();
    fixture.turn_reaches(&turn, "failed").await;
    assert_eq!(fixture.cards("connector").await, Vec::<Value>::new());
    assert_eq!(fixture.journal(&turn).await, committed(READ_TOOL, true));
    assert_eq!(fixture.connectors.executed(), []);
}

#[tokio::test]
async fn three_calls_to_a_broken_connection_open_one_card_and_the_turn_goes_on_after_it() {
    let call = format!("use_tool {READ_TOOL} '{{}}'");
    let fixture = signed_out(&format!(r#"{call}; {call}; {call}; say "Waiting.""#)).await;
    let turn = fixture.send().await;
    fixture.waits(&turn).await;

    let card = fixture.connector_card().await;
    assert_eq!(card["turnId"], turn.as_str());
    assert_eq!(
        card["payload"],
        json!({
            "title": "Linear needs you to sign in again",
            "ask": "reconnect",
            "connectorId": "linear",
            "service": "Linear",
            "connectionId": CONNECTION,
            "account": "Ada",
        })
    );
    assert_eq!(fixture.needs_you().await, 1);
    assert_eq!(fixture.connectors.executed(), []);

    // Nothing is settled while the sign-in is gone.
    fixture.state.turns.settle_connection_waits().await;
    assert_eq!(fixture.connector_card().await["status"], "pending");

    fixture.linear_becomes(Linear::Works).await;
    fixture.turn_reaches(&turn, "done").await;
    let card = fixture.connector_card().await;
    assert_eq!(card["status"], "answered");
    assert_eq!(card["answer"], json!({ "decision": "done" }));
    assert_eq!(card.get("answeredBy"), None);
    assert_eq!(fixture.needs_you().await, 0);
    assert_eq!(fixture.connectors.executed().len(), 1);
    assert_eq!(fixture.journal(&turn).await, committed(READ_TOOL, false));
}

#[tokio::test]
async fn the_wait_survives_a_restart() {
    let mut fixture = signed_out(&list_issues()).await;
    let turn = fixture.send().await;
    fixture.waits(&turn).await;

    fixture.state.shutdown();
    fixture.state.close().await;
    // The owner signed in, and the Runtime ended before it could say so.
    fixture.connectors.set(Linear::Works);
    fixture.state = open_bots(&fixture.root, &fixture.connectors).await;
    assert_eq!(fixture.turn_status(&turn).await, "parked_decision");
    assert_eq!(fixture.connector_card().await["status"], "pending");

    fixture.state.turns.settle_connection_waits().await;
    fixture.turn_reaches(&turn, "done").await;
    assert_eq!(fixture.connectors.executed().len(), 1);
}

#[tokio::test]
async fn a_connection_that_works_again_while_the_cli_still_ends_is_noticed() {
    let fixture = signed_out(&format!("{}; sleep 1", list_issues())).await;
    let turn = fixture.send().await;
    eventually("the card", async || {
        (fixture.cards("connector").await.len() == 1).then_some(())
    })
    .await;
    fixture.linear_becomes(Linear::Works).await;
    fixture.turn_reaches(&turn, "done").await;
    assert_eq!(fixture.connectors.executed().len(), 1);
}

#[tokio::test]
async fn not_now_lets_the_turn_go_on_without_the_service() {
    let fixture = signed_out(&list_issues()).await;
    let turn = fixture.send().await;
    let card = fixture.waits(&turn).await;

    // Only the computer can say that the sign-in works.
    let done = fixture.answer(&card, r#"{"decision":"done"}"#).await;
    assert!(!done.ok);
    assert_eq!(done.reason, "invalid_answer");

    assert!(fixture.answer(&card, NOT_NOW).await.ok);
    fixture.turn_reaches(&turn, "done").await;
    let card_now = fixture.connector_card().await;
    assert_eq!(card_now["answer"], json!({ "decision": "not_now" }));
    assert_eq!(card_now["answeredBy"], "Test");
    assert_eq!(fixture.connectors.executed(), []);
    assert_eq!(fixture.journal(&turn).await, committed(READ_TOOL, true));
    assert!(fixture.result(&turn).await.contains("does not want"));

    let again = fixture.answer(&card, NOT_NOW).await;
    assert_eq!(again.reason, "already_settled");
}

#[tokio::test]
async fn disconnecting_ends_the_wait() {
    let fixture = signed_out(&list_issues()).await;
    let turn = fixture.send().await;
    fixture.waits(&turn).await;
    fixture.linear_becomes(Linear::NotConnected).await;
    fixture.turn_reaches(&turn, "done").await;
    let card = fixture.connector_card().await;
    assert_eq!(card["status"], "superseded");
    assert_eq!(card["staleReason"], "Linear was disconnected.");
    assert!(
        fixture
            .result(&turn)
            .await
            .contains("Linear was disconnected.")
    );
}

#[tokio::test]
async fn deleting_the_bot_ends_the_wait() {
    let fixture = signed_out(&list_issues()).await;
    let turn = fixture.send().await;
    fixture.waits(&turn).await;
    fixture
        .state
        .delete_bot(DeleteBotRequest {
            bot_id: fixture.bot_id.to_string(),
        })
        .await
        .unwrap();
    fixture.linear_becomes(Linear::Works).await;
    fixture.state.wait_for_active_turns().await;
    assert_eq!(fixture.connectors.executed(), []);
}

#[tokio::test]
async fn a_fresh_start_ends_the_wait() {
    let fixture = signed_out(&list_issues()).await;
    let turn = fixture.send().await;
    fixture.waits(&turn).await;
    let mut events = fixture.state.subscribe_events();
    fixture
        .state
        .turns
        .start_clean_context(StartCleanBotContextRequest {
            conversation_id: fixture.bot_id.to_string(),
            bot_id: fixture.bot_id.to_string(),
        })
        .await
        .unwrap();
    assert_eq!(fixture.turn_status(&turn).await, "aborted");
    let card = fixture.connector_card().await;
    assert_eq!(card["status"], "superseded");
    assert_eq!(card["staleReason"], "The Bot started fresh");
    assert_eq!(fixture.needs_you().await, 0);
    let mut told = Vec::new();
    while let Ok(event) = events.try_recv() {
        told.push(event.kind);
    }
    assert!(
        told.contains(&"conversation_item".to_owned())
            && told.contains(&"decision_card_updated".to_owned()),
        "{told:?}"
    );

    fixture.linear_becomes(Linear::Works).await;
    fixture.state.wait_for_active_turns().await;
    assert_eq!(fixture.connectors.executed(), []);
}

#[tokio::test]
async fn a_bot_asks_for_a_service_and_goes_on_when_it_is_connected() {
    let fixture = Fixture::new(&ask_for_linear()).await;
    fixture.connectors.set(Linear::NotConnected);
    let turn = fixture.send().await;
    fixture.waits(&turn).await;
    assert_eq!(
        fixture.connector_card().await["payload"],
        json!({
            "title": "Connect Linear for Approver?",
            "ask": "connect",
            "connectorId": "linear",
            "service": "Linear",
            "why": "to read the issue you linked",
        })
    );
    assert_eq!(fixture.needs_you().await, 1);

    fixture.linear_becomes(Linear::Works).await;
    fixture.turn_reaches(&turn, "done").await;
    assert_eq!(
        fixture.journal(&turn).await,
        committed("connectors_request_connection", false)
    );
    assert!(fixture.result(&turn).await.contains("connected Linear"));
}

#[tokio::test]
async fn asking_for_a_service_that_works_or_is_unknown_opens_no_card() {
    let fixture = Fixture::new(&format!(
        r#"{}; call connectors_request_connection '{{"connectorId":"nowhere","why":"to try"}}'"#,
        ask_for_linear()
    ))
    .await;
    let turn = fixture.send().await;
    fixture.turn_reaches(&turn, "done").await;
    assert_eq!(fixture.cards("connector").await, Vec::<Value>::new());
    let saw = fixture.cli_saw();
    assert!(saw.contains("may use linear already"), "{saw}");
    assert!(saw.contains("connectorId has to be one of"), "{saw}");
}

#[tokio::test]
async fn a_call_to_a_service_that_is_turned_off_waits_for_the_owner_to_turn_it_on() {
    let fixture = Fixture::new(&list_issues()).await;
    fixture.connectors.set(Linear::TurnedOff);
    let turn = fixture.send().await;
    fixture.waits(&turn).await;
    let card = fixture.connector_card().await;
    assert_eq!(card["payload"]["ask"], "turn_on");
    assert_eq!(card["payload"]["title"], "Turn on Linear for Approver?");

    fixture.linear_becomes(Linear::Works).await;
    fixture.turn_reaches(&turn, "done").await;
    assert_eq!(fixture.connectors.executed().len(), 1);
}

#[tokio::test]
async fn a_call_that_needs_approval_still_asks_after_the_sign_in() {
    let fixture = signed_out(&request_issue()).await;
    let turn = fixture.send().await;
    fixture.waits(&turn).await;
    // Waiting read nothing of the service.
    assert!(!fixture.is_tainted(&turn).await);

    fixture.linear_becomes(Linear::Works).await;
    let approval = fixture.pending_guardrail().await;
    fixture.turn_reaches(&turn, "parked_decision").await;
    assert_eq!(fixture.connectors.executed(), []);
    fixture.answer(&approval, r#"{"decision":"approve"}"#).await;
    fixture.turn_reaches(&turn, "done").await;
    let executed = fixture.connectors.executed();
    assert_eq!(executed.len(), 1);
    assert_eq!(executed[0].tool_name, WRITE_TOOL);
}

#[tokio::test]
async fn an_approved_call_that_meets_a_broken_connection_is_not_approved_twice() {
    let fixture = Fixture::new(&request_issue()).await;
    let turn = fixture.send().await;
    let approval = fixture.pending_guardrail().await;
    fixture.turn_reaches(&turn, "parked_decision").await;
    fixture.connectors.set(Linear::SignInEnded);
    fixture.answer(&approval, r#"{"decision":"approve"}"#).await;
    eventually("the card about the sign-in", async || {
        (fixture.cards("connector").await.len() == 1).then_some(())
    })
    .await;
    assert_eq!(fixture.turn_status(&turn).await, "parked_decision");

    fixture.linear_becomes(Linear::Works).await;
    fixture.turn_reaches(&turn, "done").await;
    assert_eq!(fixture.cards("guardrail").await.len(), 1);
    let executed = fixture.connectors.executed();
    assert_eq!(executed.len(), 1);
    assert!(executed[0].guardrail_approved);
}

#[tokio::test]
async fn two_messages_that_need_the_same_connection_wait_on_one_card() {
    let fixture = signed_out(&list_issues()).await;
    let first = fixture.send_as("op_first").await;
    fixture.waits(&first).await;
    let second = fixture.send_as("op_second").await;
    fixture.waits(&second).await;
    assert_eq!(fixture.needs_you().await, 1);

    fixture.linear_becomes(Linear::Works).await;
    fixture.turn_reaches(&first, "done").await;
    fixture.turn_reaches(&second, "done").await;
    assert_eq!(fixture.connectors.executed().len(), 2);
}

/// The first turn calls Linear and the second asks for Notion, so each has a card of its own. What
/// runs after a wait writes to `runs` and goes on once `gate` is there.
async fn two_waits() -> (Fixture, TurnId, TurnId) {
    let fixture = asks_for_two_services().await;
    let first = fixture.send_as("op_first").await;
    let second = second_wait(&fixture, &first).await;
    (fixture, first, second)
}

async fn asks_for_two_services() -> Fixture {
    let fixture = signed_out(&format!(
        r#"asked="$(dirname "$0")/asked"
        if [ -e "$asked" ]; then
          call connectors_request_connection '{{"connectorId":"notion","why":"to read"}}'
        else touch "$asked"; use_tool {READ_TOOL} '{{}}'; fi; say "Waiting.""#
    ))
    .await;
    fixture.gate_resumptions();
    fixture
}

/// The turn that Main begins once `first` waits. It waits for the other service.
async fn second_wait(fixture: &Fixture, first: &TurnId) -> TurnId {
    fixture.turn_reaches(first, "parked_decision").await;
    let second = fixture.send_as("op_second").await;
    fixture.turn_reaches(&second, "parked_decision").await;
    assert_eq!(fixture.cards("connector").await.len(), 2);
    second
}

impl Fixture {
    /// Waits until one of the two turns goes on. Returns it, and the one that still waits for its turn.
    /// They began in the same moment of the test clock, so either may be first.
    async fn one_run_starts(&self, turns: [TurnId; 2]) -> (TurnId, TurnId) {
        eventually("a run after a wait", async || {
            (self.runs() == "start\n").then_some(())
        })
        .await;
        let [a, b] = turns;
        let (runs, waits) = if self.turn_status(&a).await == "running" {
            (a, b)
        } else {
            (b, a)
        };
        assert_eq!(self.turn_status(&runs).await, "running");
        assert_eq!(self.turn_status(&waits).await, "parked_decision");
        (runs, waits)
    }
}

#[tokio::test]
async fn turns_of_two_cards_that_settle_together_run_one_after_the_other() {
    let (fixture, first, second) = two_waits().await;
    fixture.connectors.connect_notion();
    fixture.linear_becomes(Linear::Works).await;

    let (first, second) = fixture.one_run_starts([first, second]).await;
    for card in fixture.cards("connector").await {
        assert_eq!(card["status"], "answered");
    }
    // Its work is not lost if the Runtime ends now.
    assert!(fixture.state.has_pending_durable_work().await.unwrap());

    fixture.open_gate();
    fixture.turn_reaches(&second, "done").await;
    assert_eq!(fixture.turn_status(&first).await, "done");
    assert_eq!(fixture.runs(), "start\nend\nstart\nend\n");
}

/// A turn in another conversation is not waited for, whatever it waited on itself (SIGO-1584).
#[tokio::test]
async fn turns_of_two_conversations_go_on_at_the_same_time() {
    let fixture = asks_for_two_services().await;
    let side = fixture.open_side("op_side").await;
    let main = second_wait(&fixture, &side).await;
    fixture.connectors.connect_notion();
    fixture.linear_becomes(Linear::Works).await;
    eventually("both runs", async || {
        (fixture.runs() == "start\nstart\n").then_some(())
    })
    .await;
    fixture.open_gate();
    for turn in [&side, &main] {
        fixture.turn_reaches(turn, "done").await;
    }
}

/// Each conversation asks where its work waits, also in the same millisecond, and one sign-in answers
/// them all.
#[tokio::test]
async fn two_conversations_that_need_the_same_connection_go_on_with_one_sign_in() {
    for apart in [Duration::ZERO, Duration::from_secs(1)] {
        let fixture = signed_out(&list_issues()).await;
        let side = fixture.open_side("op_side").await;
        fixture.turn_reaches(&side, "parked_decision").await;
        fixture.clock.advance(apart);
        let main = fixture.send_as("op_main").await;
        fixture.turn_reaches(&main, "parked_decision").await;
        let mut asked: Vec<_> = fixture
            .cards("connector")
            .await
            .iter()
            .map(|card| card["conversationId"].as_str().unwrap().to_owned())
            .collect();
        asked.sort();
        let mut both = [fixture.bot_id.to_string(), "side_op_side".to_owned()];
        both.sort();
        assert_eq!(asked, both);

        fixture.linear_becomes(Linear::Works).await;
        for turn in [&side, &main] {
            fixture.turn_reaches(turn, "done").await;
        }
        assert_eq!(fixture.connectors.executed().len(), 2);
        assert_eq!(fixture.needs_you().await, 0);
    }
}

#[tokio::test]
async fn a_turn_that_is_not_its_turn_yet_can_be_stopped() {
    let (fixture, first, second) = two_waits().await;
    fixture.connectors.connect_notion();
    fixture.linear_becomes(Linear::Works).await;
    let (first, second) = fixture.one_run_starts([first, second]).await;
    let stopped = fixture
        .state
        .turns
        .stop_turn(StopBotTurnRequest {
            conversation_id: fixture.bot_id.to_string(),
            bot_id: fixture.bot_id.to_string(),
            turn_id: second.to_string(),
        })
        .await
        .unwrap();
    assert_eq!(stopped.status, "stopped");
    fixture.open_gate();
    fixture.turn_reaches(&first, "done").await;
    fixture.state.turns.settle_connection_waits().await;
    fixture.state.wait_for_active_turns().await;
    assert_eq!(fixture.turn_status(&second).await, "aborted");
    assert_eq!(fixture.runs(), "start\nend\n");
}

#[tokio::test]
async fn a_paused_bot_goes_on_when_it_is_resumed_also_after_a_restart() {
    let mut fixture = signed_out(&list_issues()).await;
    let turn = fixture.send().await;
    fixture.waits(&turn).await;
    fixture.set_status("pause").await;
    fixture.linear_becomes(Linear::Works).await;
    assert_eq!(fixture.connector_card().await["status"], "answered");
    assert_eq!(fixture.turn_status(&turn).await, "parked_decision");
    // Nothing for a Runtime to do until then.
    assert!(!fixture.state.has_pending_durable_work().await.unwrap());

    fixture.state.shutdown();
    fixture.state.close().await;
    fixture.state = open_bots(&fixture.root, &fixture.connectors).await;
    fixture.state.turns.settle_connection_waits().await;
    assert_eq!(fixture.turn_status(&turn).await, "parked_decision");
    assert_eq!(fixture.connectors.executed(), []);

    fixture.set_status("resume").await;
    fixture.turn_reaches(&turn, "done").await;
    assert_eq!(fixture.connectors.executed().len(), 1);
}
