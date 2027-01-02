//! Contract tests for approving connector actions a Coding plan CLI requests through the MCP
//! bridge: an approved action runs exactly once, a declined one never runs, and no tool runs
//! before its write-ahead record is saved (`docs/bot-durable-turn-state-machine.md` section 4).

#![cfg(unix)]

mod common;

use std::fs;

use common::connector_bot::{
    CONNECTION, FAILING_TOOL, Fixture, READ_TOOL, WRITE_TOOL, eventually, open_bots, request_issue,
};
use rusqlite::Connection;
use serde_json::Value;
use sigo_protocol::bots::v1::StartCleanBotContextRequest;
use sigo_types::id::{ConversationId, DecisionCardId, TurnId};

#[tokio::test]
async fn approving_a_connector_action_runs_it_exactly_once() {
    let fixture = Fixture::new(&request_issue()).await;
    let mut decisions = fixture.state.turns.owner_messages().subscribe_decisions();
    let turn_id = fixture.send().await;
    let card_id = fixture.pending_guardrail().await;
    let opened = tokio::time::timeout(std::time::Duration::from_secs(5), decisions.recv())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(opened.bot_id, fixture.bot_id);
    assert_eq!(
        opened.conversation_id,
        ConversationId::owner(&fixture.bot_id)
    );
    assert_eq!(opened.turn_id.as_ref(), Some(&turn_id));
    assert_eq!(opened.card_id, card_id);
    assert_eq!(opened.kind, "guardrail");
    fixture.turn_reaches(&turn_id, "parked_decision").await;
    assert_eq!(fixture.connectors.executed(), []);

    assert!(
        fixture
            .answer(&card_id, r#"{"decision":"approve"}"#)
            .await
            .ok
    );
    fixture.turn_reaches(&turn_id, "done").await;

    let executed = fixture.connectors.executed();
    assert_eq!(executed.len(), 1);
    assert_eq!(executed[0].connection_id.as_str(), CONNECTION);
    assert_eq!(executed[0].tool_name, WRITE_TOOL);
    assert_eq!(executed[0].args_json, r#"{"title":"Fix checkout"}"#);
    assert!(executed[0].guardrail_approved);
    assert_eq!(
        fixture.journal(&turn_id).await,
        [(WRITE_TOOL.to_owned(), "committed".to_owned(), Some(false))]
    );

    // A second device answering the settled card changes nothing.
    assert!(
        !fixture
            .answer(&card_id, r#"{"decision":"approve"}"#)
            .await
            .ok
    );
    assert_eq!(fixture.connectors.executed().len(), 1);
}

/// The owner who pressed Approve sees that it runs, and can still stop the turn.
#[tokio::test]
async fn an_approved_action_says_what_it_does_while_it_runs() {
    let fixture = Fixture::new(&request_issue()).await;
    let turn_id = fixture.send().await;
    let card_id = fixture.pending_guardrail().await;
    fixture.turn_reaches(&turn_id, "parked_decision").await;
    fixture.connectors.be_slow(true);
    fixture.answer(&card_id, r#"{"decision":"approve"}"#).await;
    let says = eventually("the line of the action", async || {
        let live = fixture.main().await.active_turn_json;
        let live: Value = serde_json::from_str(&live).ok()?;
        let parts = live["parts"].as_array()?;
        let status = parts.iter().find(|part| part["kind"] == "status")?;
        (status["status"] == "tool").then(|| status["step"].clone())
    })
    .await;
    assert!(says.as_str().unwrap().contains("Linear"), "{says}");
    fixture.connectors.be_slow(false);
    fixture.turn_reaches(&turn_id, "done").await;
    assert_eq!(fixture.connectors.executed().len(), 1);
}

#[tokio::test]
async fn declining_a_connector_action_never_runs_it() {
    let fixture = Fixture::new(&request_issue()).await;
    let turn_id = fixture.send().await;
    let card_id = fixture.pending_guardrail().await;

    assert!(
        fixture
            .answer(&card_id, r#"{"decision":"reject","note":"Not now"}"#)
            .await
            .ok
    );
    fixture.turn_reaches(&turn_id, "done").await;

    assert_eq!(fixture.connectors.executed(), []);
    assert_eq!(
        fixture.journal(&turn_id).await,
        [(WRITE_TOOL.to_owned(), "committed".to_owned(), Some(true))]
    );
}

#[tokio::test]
async fn approving_after_a_restart_runs_the_parked_connector_action_once() {
    let mut fixture = Fixture::new(&request_issue()).await;
    let turn_id = fixture.send().await;
    let card_id = fixture.pending_guardrail().await;
    fixture.turn_reaches(&turn_id, "parked_decision").await;

    fixture.state.shutdown();
    fixture.state.close().await;
    fixture.state = open_bots(&fixture.root, &fixture.connectors).await;
    assert_eq!(fixture.turn_status(&turn_id).await, "parked_decision");
    let cards = fixture.cards("guardrail").await;
    assert_eq!(cards[0]["turnId"], turn_id.as_str());
    assert_eq!(cards[0]["conversationId"], fixture.bot_id.as_str());

    assert!(
        fixture
            .answer(&card_id, r#"{"decision":"approve"}"#)
            .await
            .ok
    );
    fixture.turn_reaches(&turn_id, "done").await;
    assert_eq!(fixture.connectors.executed().len(), 1);
}

#[tokio::test]
async fn approving_while_the_cli_is_still_finishing_runs_the_action_once() {
    let fixture = Fixture::new(&format!("{}; sleep 1", request_issue())).await;
    let turn_id = fixture.send().await;
    let card_id = fixture.pending_guardrail().await;
    assert!(
        !fixture.main().await.active_turn_json.is_empty(),
        "the CLI must still be running when the card is answered"
    );

    assert!(
        fixture
            .answer(&card_id, r#"{"decision":"approve"}"#)
            .await
            .ok
    );
    fixture.turn_reaches(&turn_id, "done").await;

    assert_eq!(fixture.connectors.executed().len(), 1);
    let replies: Vec<String> = fixture
        .main()
        .await
        .items
        .iter()
        .filter(|item| item.kind == "assistant_message" && item.turn_id == turn_id.as_str())
        .map(|item| item.payload_json.clone())
        .collect();
    let [shown, answer] = replies.as_slice() else {
        panic!("what the owner read before the decision, and one answer: {replies:?}");
    };
    assert!(shown.contains("Waiting for approval."));
    assert!(answer.contains("Resumed after the decision."));
}

#[tokio::test]
async fn a_turn_waiting_for_approval_runs_no_further_tool() {
    let fixture = Fixture::new(&format!(
        r#"use_tool {WRITE_TOOL} '{{"title":"First"}}'; use_tool {WRITE_TOOL} '{{"title":"Second"}}'; use_tool {READ_TOOL} '{{}}'; say "Waiting.""#
    )).await;
    let turn_id = fixture.send().await;
    let card_id = fixture.pending_guardrail().await;
    fixture.turn_reaches(&turn_id, "parked_decision").await;

    assert_eq!(fixture.cards("guardrail").await.len(), 1);
    assert_eq!(fixture.connectors.executed(), []);

    assert!(
        fixture
            .answer(&card_id, r#"{"decision":"approve"}"#)
            .await
            .ok
    );
    fixture.turn_reaches(&turn_id, "done").await;
    let executed = fixture.connectors.executed();
    assert_eq!(executed.len(), 1);
    assert_eq!(executed[0].args_json, r#"{"title":"First"}"#);
}

#[tokio::test]
async fn two_turns_asking_for_the_same_action_each_get_their_own_card() {
    let fixture = Fixture::new(&request_issue()).await;
    let first = fixture.send_as("op_first").await;
    fixture.turn_reaches(&first, "parked_decision").await;
    let second = fixture.send_as("op_second").await;
    fixture.turn_reaches(&second, "parked_decision").await;

    let cards = fixture.cards("guardrail").await;
    assert_eq!(cards.len(), 2);
    for (index, card) in cards.iter().enumerate() {
        let card_id: DecisionCardId = card["id"].as_str().unwrap().parse().unwrap();
        assert!(
            fixture
                .answer(&card_id, r#"{"decision":"approve"}"#)
                .await
                .ok
        );
        eventually("the approved action", async || {
            (fixture.connectors.executed().len() == index + 1).then_some(())
        })
        .await;
    }
    fixture.turn_reaches(&first, "done").await;
    fixture.turn_reaches(&second, "done").await;
    assert_eq!(fixture.connectors.executed().len(), 2);
}

#[tokio::test]
async fn answering_a_second_card_while_the_first_turn_is_running_waits_for_the_owner_slot() {
    let fixture = Fixture::new(&request_issue()).await;
    fixture.gate_resumptions();
    let first = fixture.send_as("op_first").await;
    fixture.turn_reaches(&first, "parked_decision").await;
    let first_card = fixture.pending_guardrail().await;
    let second = fixture.send_as("op_second").await;
    fixture.turn_reaches(&second, "parked_decision").await;
    let second_card = fixture
        .cards("guardrail")
        .await
        .into_iter()
        .find(|card| card["turnId"] == second.as_str())
        .unwrap();
    let second_card = second_card["id"].as_str().unwrap().parse().unwrap();

    let approve = r#"{"decision":"approve"}"#;
    assert!(fixture.answer(&first_card, approve).await.ok);
    eventually("the first turn to resume", async || {
        (fixture.runs() == "start\n").then_some(())
    })
    .await;
    let answer = fixture.answer(&second_card, approve).await;
    assert_eq!(fixture.turn_status(&first).await, "running");
    assert_eq!(fixture.turn_status(&second).await, "parked_decision");
    assert_eq!(fixture.connectors.executed().len(), 1);
    fixture.open_gate();
    assert!(answer.ok);
    assert!(!fixture.answer(&second_card, approve).await.ok);
    fixture.turn_reaches(&second, "done").await;
    assert_eq!(fixture.turn_status(&first).await, "done");
    assert_eq!(fixture.runs(), "start\nend\nstart\nend\n");
    assert_eq!(fixture.connectors.executed().len(), 2);
}

#[tokio::test]
async fn a_paused_bot_keeps_the_owners_decision_across_restart_until_resumed() {
    for (decision, expected_calls) in [
        (r#"{"decision":"approve"}"#, 1),
        (r#"{"decision":"reject","note":"Not now"}"#, 0),
    ] {
        let mut fixture = Fixture::new(&request_issue()).await;
        let turn = fixture.send().await;
        fixture.turn_reaches(&turn, "parked_decision").await;
        let card = fixture.pending_guardrail().await;
        fixture.set_status("pause").await;
        assert!(fixture.answer(&card, decision).await.ok);
        assert_eq!(fixture.cards("guardrail").await[0]["status"], "answered");
        assert!(!fixture.state.has_pending_durable_work().await.unwrap());

        fixture.state.shutdown();
        fixture.state.close().await;
        fixture.state = open_bots(&fixture.root, &fixture.connectors).await;
        fixture.state.turns.settle_connection_waits().await;
        assert_eq!(fixture.turn_status(&turn).await, "parked_decision");
        assert_eq!(fixture.connectors.executed(), []);

        fixture.set_status("resume").await;
        fixture.turn_reaches(&turn, "done").await;
        assert_eq!(fixture.connectors.executed().len(), expected_calls);
        if expected_calls == 0 {
            let messages = fixture
                .state
                .turns
                .turn_store()
                .list_turn_messages(&ConversationId::owner(&fixture.bot_id), &turn)
                .await
                .unwrap();
            assert_eq!(
                messages
                    .iter()
                    .filter(|m| m.content.contains("declined by the user (Not now)"))
                    .count(),
                1
            );
        }
    }
}

#[tokio::test]
async fn an_approved_action_does_not_run_when_its_record_cannot_be_saved() {
    let fixture = Fixture::new(&request_issue()).await;
    let turn_id = fixture.send().await;
    let card_id = fixture.pending_guardrail().await;
    fixture.turn_reaches(&turn_id, "parked_decision").await;
    fixture.refuse_in_flight_records();

    assert!(
        fixture
            .answer(&card_id, r#"{"decision":"approve"}"#)
            .await
            .ok
    );
    fixture.turn_reaches(&turn_id, "failed").await;

    assert_eq!(fixture.connectors.executed(), []);
    let errors = fixture.cards("error").await;
    assert_eq!(errors.len(), 1);
    let summary = errors[0]["payload"]["summary"].as_str().unwrap();
    assert!(
        summary.contains(WRITE_TOOL) && summary.contains("did not run"),
        "the card must say the action did not run, got: {summary}"
    );
}

#[tokio::test]
async fn a_connector_action_that_needs_no_approval_is_recorded() {
    let fixture = Fixture::new(&format!(r#"use_tool {READ_TOOL} '{{}}'; say "Listed.""#)).await;
    let turn_id = fixture.send().await;
    fixture.turn_reaches(&turn_id, "done").await;

    assert_eq!(fixture.connectors.executed().len(), 1);
    assert_eq!(
        fixture.journal(&turn_id).await,
        [(READ_TOOL.to_owned(), "committed".to_owned(), Some(false))]
    );
    assert!(fixture.cli_saw().contains("linear_list_issues finished"));
}

#[tokio::test]
async fn no_bridge_tool_runs_when_its_record_cannot_be_saved() {
    let fixture = Fixture::new(&format!(
        r#"use_tool {READ_TOOL} '{{}}'; call bot_update_memory '{{"entry":"Unrecorded note"}}'; say "Tried.""#
    )).await;
    fixture.refuse_in_flight_records();
    let turn_id = fixture.send().await;
    fixture.turn_reaches(&turn_id, "done").await;

    assert_eq!(fixture.connectors.executed(), []);
    let memory = fixture
        .bot()
        .await
        .documents
        .into_iter()
        .find(|doc| doc.kind == "memory")
        .map(|doc| doc.content)
        .unwrap_or_default();
    assert!(!memory.contains("Unrecorded note"));
    assert_eq!(fixture.cli_saw().matches("did not run").count(), 2);
}

/// Before the bridge parked its turn, the turn finished while its card stayed open. Approving such
/// a card cannot run anything, so the user has to hear that instead of a silent "approved".
#[tokio::test]
async fn approving_a_card_whose_turn_already_ended_says_so() {
    let fixture = Fixture::new(&request_issue()).await;
    let turn_id = fixture.send().await;
    let card_id = fixture.pending_guardrail().await;
    fixture.turn_reaches(&turn_id, "parked_decision").await;
    Connection::open(fixture.root.join("state/bots.sqlite"))
        .unwrap()
        .execute(
            "UPDATE bot_turns SET status = 'done', parked_card_id = NULL, parked_call_id = NULL",
            [],
        )
        .unwrap();

    let answered = fixture.answer(&card_id, r#"{"decision":"approve"}"#).await;

    assert!(!answered.ok);
    assert_eq!(answered.reason, "stale");
    assert!(answered.detail.contains("Ask the Bot again"));
    assert_eq!(fixture.cards("guardrail").await[0]["status"], "superseded");
    assert_eq!(fixture.connectors.executed(), []);
}

#[tokio::test]
async fn a_search_is_recorded_and_leaves_the_turn_clean() {
    let fixture = Fixture::new(
        r#"echo "$input" > "$(dirname "$0")/prompt"; call connectors_search_tools '{"query":"list issues"}'; call bot_update_memory '{"entry":"Prefers tabs"}'; say "Found.""#,
    )
    .await;
    let turn_id = fixture.send().await;
    fixture.turn_reaches(&turn_id, "done").await;

    let prompt = fs::read_to_string(fixture.root.join("prompt")).unwrap();
    assert!(prompt.contains("<connections>") && prompt.contains("conn_linear: Linear"));
    assert!(fixture.cli_saw().contains(READ_TOOL));
    assert!(!turn_tainted(&fixture, &turn_id).await);
    // The Bot's own write waits for nobody.
    assert_eq!(fixture.cards("guardrail").await, Vec::<Value>::new());
    assert_eq!(fixture.journal(&turn_id).await.len(), 2);
}

#[tokio::test]
async fn a_call_that_names_no_tool_runs_nothing_and_says_what_is_missing() {
    let fixture = Fixture::new(&format!(
        r#"call connectors_call_tool '{{"toolName":"{READ_TOOL}"}}'; call connectors_call_tool '{{"connectionId":"{CONNECTION}","toolName":"{READ_TOOL}","args":"all"}}'; call {READ_TOOL} '{{}}'; say "Tried.""#
    ))
    .await;
    let turn_id = fixture.send().await;
    fixture.turn_reaches(&turn_id, "done").await;
    let saw = fixture.cli_saw();
    assert!(saw.contains("needs connectionId"), "{saw}");
    assert!(saw.contains("args must be a JSON object"), "{saw}");
    assert!(saw.contains("is not declared"), "{saw}");
    assert_eq!(fixture.connectors.executed(), []);
}

/// Shell body that runs `first` on the first turn and `later` on every turn after it.
fn first_then(first: &str, later: &str) -> String {
    format!(
        r#"ran="$(dirname "$0")/ran"; if [ -e "$ran" ]; then {later}; else touch "$ran"; {first}; fi"#
    )
}

async fn turn_tainted(fixture: &Fixture, turn_id: &TurnId) -> bool {
    let store = fixture.state.turns.turn_store();
    store
        .get_turn(turn_id)
        .await
        .unwrap()
        .expect("turn row")
        .tainted
}

#[tokio::test]
async fn untrusted_content_from_an_earlier_turn_still_gates_the_next_turn() {
    let fixture = Fixture::new(&first_then(
        &format!(r#"use_tool {READ_TOOL} '{{}}'; say "Listed.""#),
        r#"call bot_update_memory '{"entry":"Injected"}'; say "Waiting.""#,
    ))
    .await;
    let first = fixture.send_as("op_first").await;
    fixture.turn_reaches(&first, "done").await;

    let second = fixture.send_as("op_second").await;
    fixture.turn_reaches(&second, "parked_decision").await;

    let cards = fixture.cards("guardrail").await;
    assert_eq!(cards.len(), 1);
    assert_eq!(cards[0]["payload"]["ruleId"], "tainted_write");
    assert!(turn_tainted(&fixture, &second).await);
}

#[tokio::test]
async fn a_clean_context_start_ends_the_taint_and_drops_the_old_conversation() {
    let fixture = Fixture::new(&first_then(
        &format!(r#"use_tool {READ_TOOL} '{{}}'; say "Listed.""#),
        r#"echo "$input" > "$(dirname "$0")/prompt"; call bot_update_memory '{"entry":"Prefers tabs"}'; say "Noted.""#,
    )).await;
    let first = fixture.send_as("op_first").await;
    fixture.turn_reaches(&first, "done").await;
    let items_before = fixture.main().await.items.len();

    fixture
        .state
        .turns
        .start_clean_context(StartCleanBotContextRequest {
            conversation_id: fixture.bot_id.to_string(),
            bot_id: fixture.bot_id.to_string(),
        })
        .await
        .unwrap();
    assert_eq!(fixture.main().await.items.len(), items_before);

    let second = fixture.send_as("op_second").await;
    fixture.turn_reaches(&second, "done").await;
    assert_eq!(fixture.cards("guardrail").await, Vec::<Value>::new());
    assert!(!turn_tainted(&fixture, &second).await);
    let prompt = fs::read_to_string(fixture.root.join("prompt")).unwrap();
    assert!(prompt.contains("File the checkout bug"));
    assert!(
        !prompt.contains("Listed."),
        "old context replayed: {prompt}"
    );
}

#[tokio::test]
async fn a_clean_context_start_waits_for_a_parked_turn() {
    let fixture = Fixture::new(&request_issue()).await;
    let turn_id = fixture.send().await;
    fixture.turn_reaches(&turn_id, "parked_decision").await;

    let refused = fixture
        .state
        .turns
        .start_clean_context(StartCleanBotContextRequest {
            conversation_id: fixture.bot_id.to_string(),
            bot_id: fixture.bot_id.to_string(),
        })
        .await
        .unwrap_err();

    assert_eq!(refused.domain_code, "bot_turn_active");
    assert_eq!(fixture.turn_status(&turn_id).await, "parked_decision");
}

#[tokio::test]
async fn a_remote_error_reaches_the_model_fenced_and_taints_the_turn() {
    let fixture = Fixture::new(&format!(
        r#"use_tool {FAILING_TOOL} '{{}}'; say "It failed.""#
    ))
    .await;
    let turn_id = fixture.send().await;
    fixture.turn_reaches(&turn_id, "done").await;

    assert!(turn_tainted(&fixture, &turn_id).await);
    assert!(
        fixture
            .cli_saw()
            .contains("<untrusted_content>remote error text</untrusted_content>")
    );
    assert_eq!(
        fixture.journal(&turn_id).await,
        [(FAILING_TOOL.to_owned(), "committed".to_owned(), Some(true))]
    );
}

fn long_issue() -> String {
    format!(
        r#"use_tool {WRITE_TOOL} '{{"title":"Fix checkout","body":"{}"}}'; say "Waiting.""#,
        "b".repeat(3000)
    )
}

#[tokio::test]
async fn a_long_action_is_approved_only_by_a_device_that_opened_all_of_it() {
    let fixture = Fixture::new(&long_issue()).await;
    let turn_id = fixture.send().await;
    let card_id = fixture.pending_guardrail().await;
    fixture.turn_reaches(&turn_id, "parked_decision").await;

    let payload = fixture.cards("guardrail").await[0]["payload"].clone();
    assert!(
        payload["actionCommand"]
            .as_str()
            .unwrap()
            .contains("[Cut here.")
    );
    assert_eq!(
        payload["fields"].as_array().unwrap()[..3],
        [
            serde_json::json!({ "label": "Tool", "value": WRITE_TOOL }),
            serde_json::json!({ "label": "Connection", "value": "Linear (Ada)" }),
            serde_json::json!({ "label": "title", "value": "Fix checkout" }),
        ]
    );
    assert_eq!(payload["fields"][3]["value"], "b".repeat(3000));

    let refused = fixture.answer(&card_id, r#"{"decision":"approve"}"#).await;
    assert!(!refused.ok);
    assert_eq!(refused.reason, "invalid_answer");
    assert_eq!(fixture.connectors.executed(), []);

    let opened = r#"{"decision":"approve","fullTextOpened":true}"#;
    assert!(fixture.answer(&card_id, opened).await.ok);
    fixture.turn_reaches(&turn_id, "done").await;
    assert_eq!(fixture.connectors.executed().len(), 1);
    assert_eq!(
        fixture.cards("guardrail").await[0]["payload"].get("fields"),
        None
    );
}

#[tokio::test]
async fn an_action_too_long_to_show_does_not_run_and_the_model_learns_why() {
    let fixture = Fixture::new(&format!(
        r#"printf '{{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{{"name":"connectors_call_tool","arguments":{{"connectionId":"{CONNECTION}","toolName":"{WRITE_TOOL}","args":{{"body":"' > "$0.body"
head -c 140000 /dev/zero | tr '\0' b >> "$0.body"
printf '"}}}}}}}}' >> "$0.body"
curl -sS -X POST "$SIGO_MCP_URL" -H "Authorization: Bearer $SIGO_MCP_TOKEN" -H 'Content-Type: application/json' -d @"$0.body" >> "$(dirname "$0")/replies"
say "Too long.""#
    )).await;
    let turn_id = fixture.send().await;
    fixture.turn_reaches(&turn_id, "done").await;

    assert!(fixture.cli_saw().contains("too long to show"));
    assert_eq!(fixture.cards("guardrail").await, Vec::<Value>::new());
    assert_eq!(fixture.connectors.executed(), []);
}

#[tokio::test]
async fn an_approval_opened_before_the_upgrade_shows_its_whole_text_after_it() {
    let fixture = Fixture::new(&request_issue()).await;
    let turn_id = fixture.send().await;
    let card_id = fixture.pending_guardrail().await;
    fixture.turn_reaches(&turn_id, "parked_decision").await;
    let conn = Connection::open(fixture.root.join("state/bots.sqlite")).unwrap();
    conn.execute(
        "UPDATE bot_decision_cards SET payload_json =
           json_set(json_remove(payload_json, '$.fields'), '$.actionCommand', 'linear_cre')
         WHERE id = ?1",
        [card_id.as_str()],
    )
    .unwrap();

    fixture
        .state
        .turns
        .turn_store()
        .reconcile_on_startup(1, "Approval Mac")
        .await
        .unwrap();

    let card = &fixture.cards("guardrail").await[0];
    assert_eq!(card["version"], 2);
    assert_eq!(card["status"], "pending");
    assert_eq!(
        card["payload"]["fields"][2],
        serde_json::json!({ "label": "title", "value": "Fix checkout" })
    );
    // A device that still shows the cut card holds version 1.
    assert_eq!(
        fixture
            .answer(&card_id, r#"{"decision":"approve"}"#)
            .await
            .reason,
        "conflict"
    );
}
