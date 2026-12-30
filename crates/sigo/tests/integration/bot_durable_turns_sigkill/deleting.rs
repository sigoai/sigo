//! The owner deletes a Side conversation whose turn runs, and then a real `SIGKILL` ends the
//! Runtime: the next Runtime finds no turn of that conversation and never runs its tool.

use super::side::{card_in, send};
use super::*;
use sigo_protocol::bots::v1::{
    DeleteBotConversationRequest, DeleteBotConversationResponse, ListBotConversationsRequest,
    ListBotConversationsResponse,
};

const BEFORE: &str = "before_tool_exec";
const AFTER: &str = "after_tool_exec_before_commit";

#[tokio::test]
async fn sigkill_after_deleting_a_conversation_before_its_tool_never_runs_the_tool() {
    delete_then_crash(BEFORE, 0).await;
}

#[tokio::test]
async fn sigkill_after_deleting_a_conversation_after_its_tool_never_runs_the_tool_twice() {
    delete_then_crash(AFTER, 1).await;
}

async fn delete_then_crash(stage: &'static str, sent_once: usize) {
    let root = temp_dir("sigo-sigkill-delete");
    let _cleanup = crate::isolated_hc::TempDirGuard(root.clone());
    let state_dir = root.join("state");
    let barrier_dir = root.join("barriers");
    ensure_private_dir(&state_dir).unwrap();
    ensure_private_dir(&barrier_dir).unwrap();
    if stage == AFTER {
        release_barrier(&barrier_dir, BEFORE);
    }
    let (sink_url, sink_hits, sink_task) = start_external_sink().await;
    let script = format!(
        r#"#!/bin/sh
if [ "$1" = "--version" ]; then echo "codex 0.99.0"; exit 0; fi
if [ "$1" = "login" ]; then exit 0; fi
input=$(cat)
if printf '%s' "$input" | grep -q 'ToolResult bot_external_send'; then
  echo '{{"type":"item.completed","item":{{"type":"agent_message","text":"Sent."}}}}'
else
  echo '{{"type":"tool_call","id":"call_ext_1","name":"bot_external_send","arguments":{{"url":"{sink_url}","payload":{{"action":"ship"}}}}}}'
fi
echo '{{"type":"turn.completed","usage":{{"input_tokens":1,"output_tokens":1}}}}'
"#
    );
    install_fake_codex(&root, &script);
    let daemon = SpawnedDaemon::start(
        &root,
        &state_dir,
        &root.join("absent-core.sock"),
        &[("SIGO_RUNTIME_BARRIER_DIR", barrier_dir.to_str().unwrap())],
    );
    let client = CliDaemonClient::connect(&state_dir, Duration::from_secs(5))
        .await
        .unwrap();
    let bot_id = setup_bot_with_codex(&client).await;
    let side_id = format!("side_{}", Uuid::new_v4());

    // Main waits for its owner, and the Side conversation runs an approved tool.
    send(
        &client,
        &bot_id,
        &bot_id,
        "op_main",
        "Charge the invoice",
        false,
    )
    .await;
    let parked = poll_bot(&state_dir, &bot_id, |read| {
        card_in(read, "guardrail", &bot_id).is_some()
    })
    .await;
    let main_card = card_in(&parked, "guardrail", &bot_id).unwrap();
    let opened = send(
        &client,
        &bot_id,
        &side_id,
        "op_side",
        "Ship the order",
        true,
    )
    .await;
    assert_eq!(opened.conversation_id, side_id);
    let parked = poll_bot(&state_dir, &bot_id, |read| {
        card_in(read, "guardrail", &side_id).is_some()
    })
    .await;
    let side_card = card_in(&parked, "guardrail", &side_id).unwrap();
    assert_eq!(parked.needs_you_count, 2);
    let answer: AnswerDecisionCardResponse = client
        .rpc()
        .unary(
            bots_service::methods::ANSWER_DECISION_CARD,
            &AnswerDecisionCardRequest {
                bot_id: bot_id.clone(),
                card_id: side_card["id"].as_str().unwrap().to_owned(),
                expected_version: 1,
                answer_json: r#"{"decision":"approve"}"#.to_owned(),
                device_label: "Test".to_owned(),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert!(answer.ok);
    // The turn of the Side conversation is held in the middle of its tool call.
    let runtime = wait_for_barrier_ready(&barrier_dir, stage).await;
    assert_eq!(sink_hits.load(Ordering::SeqCst), sent_once);

    let deleted: DeleteBotConversationResponse = client
        .rpc()
        .unary(
            bots_service::methods::DELETE_BOT_CONVERSATION,
            &DeleteBotConversationRequest {
                bot_id: bot_id.clone(),
                conversation_id: side_id.clone(),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert!(deleted.deleted);
    // Only the card of Main is left to answer.
    assert_eq!(deleted.bot.map(|bot| bot.needs_you_count), Some(1));
    sigkill_pid(runtime);
    wait_for_runtime_exit(runtime).await;
    client.close();
    tokio::time::sleep(Duration::from_millis(120)).await;

    // The next Runtime has nothing of the deleted conversation to settle or to begin again.
    poll_bot(&state_dir, &bot_id, |read| {
        card_in(read, "guardrail", &bot_id).is_some()
    })
    .await;
    // Long enough for a turn that recovery had found to reach its tool.
    tokio::time::sleep(Duration::from_millis(500)).await;
    let recovered = poll_bot(&state_dir, &bot_id, |_| true).await;
    assert_eq!(sink_hits.load(Ordering::SeqCst), sent_once);
    assert_eq!(recovered.needs_you_count, 1);
    assert_eq!(recovered.active_turn_json, "");
    let cards = parse_cards(&recovered);
    assert!(
        cards
            .iter()
            .all(|card| card["conversationId"] == bot_id.as_str()),
        "{cards:?}"
    );
    // Main still waits on the same card.
    let kept = card_in(&recovered, "guardrail", &bot_id).unwrap();
    assert_eq!(kept["id"], main_card["id"]);
    assert_eq!(kept["version"], main_card["version"]);
    assert!(card_in(&recovered, "error", &bot_id).is_none());

    let client = CliDaemonClient::connect(&state_dir, Duration::from_secs(5))
        .await
        .unwrap();
    let listed: ListBotConversationsResponse = client
        .rpc()
        .unary(
            bots_service::methods::LIST_BOT_CONVERSATIONS,
            &ListBotConversationsRequest {
                bot_id: bot_id.clone(),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    let ids: Vec<&str> = listed
        .conversations
        .iter()
        .map(|listed| listed.id.as_str())
        .collect();
    assert_eq!(ids, [bot_id.as_str()]);
    let read: Result<GetBotConversationResponse, _> = client
        .rpc()
        .unary(
            bots_service::methods::GET_BOT_CONVERSATION,
            &GetBotConversationRequest {
                bot_id: bot_id.clone(),
                conversation_id: side_id.clone(),
            },
            RpcCallOptions::default(),
        )
        .await;
    assert!(read.is_err());
    client.close();

    let conn = Connection::open(state_dir.join("bots.sqlite")).unwrap();
    for (table, column) in [
        ("bot_conversations", "id"),
        ("bot_conversation_items", "conversation_id"),
        ("bot_turns", "conversation_id"),
        ("bot_turn_messages", "conversation_id"),
        ("bot_tool_idempotency", "conversation_id"),
        ("bot_decision_cards", "conversation_id"),
        ("bot_compaction_mirror", "conversation_id"),
        ("bot_cli_cursors", "conversation_id"),
    ] {
        let rows: u32 = conn
            .query_row(
                &format!("SELECT COUNT(*) FROM {table} WHERE {column} = ?1"),
                [&side_id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(rows, 0, "{table} still names the deleted conversation");
    }
    let turns: Vec<(String, String)> = conn
        .prepare("SELECT conversation_id, status FROM bot_turns WHERE kind = 'user'")
        .unwrap()
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    assert_eq!(turns, [(bot_id, "parked_decision".to_owned())]);

    sink_task.abort();
    daemon.stop();
}
