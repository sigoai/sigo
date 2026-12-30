//! A Side conversation across a real `SIGKILL`: its turn is settled where it ran, Main keeps
//! what it waited for, and the first message sent again finds the conversation that it created.

use super::*;
use sigo_protocol::bots::v1::{
    ListBotConversationsRequest, ListBotConversationsResponse, StartCleanBotContextRequest,
    StartCleanBotContextResponse,
};

const BEFORE: &str = "before_tool_exec";
const AFTER: &str = "after_tool_exec_before_commit";

#[tokio::test]
async fn sigkill_before_a_tool_of_a_side_conversation_leaves_main_and_never_runs_it() {
    crash_side_turn(BEFORE, 0).await;
}

#[tokio::test]
async fn sigkill_after_a_tool_of_a_side_conversation_leaves_main_and_never_runs_it_twice() {
    crash_side_turn(AFTER, 1).await;
}

pub(super) async fn send(
    client: &CliDaemonClient,
    bot: &str,
    conversation: &str,
    operation: &str,
    text: &str,
    opens: bool,
) -> SendBotMessageResponse {
    client
        .rpc()
        .unary(
            bots_service::methods::SEND_BOT_MESSAGE,
            &SendBotMessageRequest {
                conversation_id: conversation.to_owned(),
                bot_id: bot.to_owned(),
                text: text.to_owned(),
                operation_id: operation.to_owned(),
                untrusted_source: String::new(),
                opens_conversation: opens,
                attachment_ids: Vec::new(),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap()
}

/// The card of `kind` that waits in `conversation`.
pub(super) fn card_in(read: &BotRead, kind: &str, conversation: &str) -> Option<Value> {
    parse_cards(read).into_iter().find(|card| {
        card["kind"] == kind
            && card["status"] == "pending"
            && card["conversationId"] == conversation
    })
}

async fn crash_side_turn(stage: &'static str, sent_once: usize) {
    let root = temp_dir("sigo-sigkill-side");
    let _cleanup = crate::isolated_hc::TempDirGuard(root.clone());
    let state_dir = root.join("state");
    let barrier_dir = root.join("barriers");
    ensure_private_dir(&state_dir).unwrap();
    ensure_private_dir(&barrier_dir).unwrap();
    if stage == AFTER {
        release_barrier(&barrier_dir, BEFORE);
    }
    let (sink_url, sink_hits, sink_task) = start_external_sink().await;
    // Both conversations ask for the same tool under the same call ID.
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

    // Main waits for its owner, and the Side conversation opens with a turn of its own.
    let main_turn = send(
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
    assert!(!opened.steered);
    let parked = poll_bot(&state_dir, &bot_id, |read| {
        card_in(read, "guardrail", &side_id).is_some()
    })
    .await;
    let side_card = card_in(&parked, "guardrail", &side_id).unwrap();
    assert_eq!(sink_hits.load(Ordering::SeqCst), 0);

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
    let runtime = wait_for_barrier_ready(&barrier_dir, stage).await;
    assert_eq!(sink_hits.load(Ordering::SeqCst), sent_once);
    sigkill_pid(runtime);
    wait_for_runtime_exit(runtime).await;
    client.close();
    tokio::time::sleep(Duration::from_millis(120)).await;

    // The next Runtime settles the turn in the Side conversation and asks there.
    let recovered = poll_bot(&state_dir, &bot_id, |read| {
        card_in(read, "error", &side_id).is_some()
    })
    .await;
    assert_eq!(sink_hits.load(Ordering::SeqCst), sent_once);
    let asked = card_in(&recovered, "error", &side_id).unwrap();
    assert_eq!(asked["payload"]["cause"], "interrupted");
    assert_eq!(asked["turnId"], opened.turn_id.as_str());
    assert!(card_in(&recovered, "error", &bot_id).is_none());
    // Main still waits on the same card, and shows nothing of the other conversation.
    let kept = card_in(&recovered, "guardrail", &bot_id).unwrap();
    assert_eq!(kept["id"], main_card["id"]);
    assert_eq!(kept["version"], main_card["version"]);
    let shown = |items: &[BotConversationItem]| -> Vec<String> {
        items
            .iter()
            .filter(|item| item.kind == "decision_card")
            .filter_map(|item| {
                let payload: Value = serde_json::from_str(&item.payload_json).ok()?;
                Some(payload["cardId"].as_str()?.to_owned())
            })
            .collect()
    };
    assert_eq!(shown(&recovered.items), [main_card["id"].as_str().unwrap()]);

    let client = CliDaemonClient::connect(&state_dir, Duration::from_secs(5))
        .await
        .unwrap();
    let side: GetBotConversationResponse = client
        .rpc()
        .unary(
            bots_service::methods::GET_BOT_CONVERSATION,
            &GetBotConversationRequest {
                bot_id: bot_id.clone(),
                conversation_id: side_id.clone(),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert_eq!(
        shown(&side.items),
        [
            side_card["id"].as_str().unwrap(),
            asked["id"].as_str().unwrap()
        ]
    );

    // The first message arrives again, under an ID that the client made anew.
    let again = send(
        &client,
        &bot_id,
        &format!("side_{}", Uuid::new_v4()),
        "op_side",
        "Ship the order",
        true,
    )
    .await;
    assert_eq!(again.conversation_id, side_id);
    assert_eq!(again.turn_id, opened.turn_id);
    assert_eq!(
        again.user_item.map(|item| item.id),
        opened.user_item.map(|item| item.id)
    );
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
    assert_eq!(ids, [bot_id.as_str(), side_id.as_str()]);
    client.close();

    let conn = Connection::open(state_dir.join("bots.sqlite")).unwrap();
    let rows = |sql: &str| -> Vec<(String, String)> {
        conn.prepare(sql)
            .unwrap()
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap()
    };
    assert_eq!(
        rows(
            "SELECT conversation_id, status FROM bot_turns WHERE kind = 'user' ORDER BY started_at"
        ),
        [
            (bot_id.clone(), "parked_decision".to_owned()),
            (side_id.clone(), "interrupted".to_owned())
        ]
    );
    assert_eq!(main_turn.conversation_id, bot_id);
    // Each conversation has its own call under the shared ID.
    assert_eq!(
        rows(
            "SELECT conversation_id, status FROM bot_tool_idempotency
             WHERE pi_tool_call_id = 'call_ext_1' ORDER BY conversation_id = (SELECT id FROM bot_bots) DESC"
        ),
        [
            (bot_id.clone(), "parked".to_owned()),
            (side_id.clone(), "uncertain".to_owned())
        ]
    );
    // A conversation has at most one turn that runs, and an operation created one conversation.
    assert_eq!(
        rows(
            "SELECT conversation_id, COUNT(*) || '' FROM bot_turns
             WHERE status IN ('running', 'compacting')
             GROUP BY conversation_id HAVING COUNT(*) > 1"
        ),
        []
    );
    assert_eq!(
        rows("SELECT id, opened_by_operation FROM bot_conversations WHERE scope = 'side'"),
        [(side_id, "op_side".to_owned())]
    );

    sink_task.abort();
    daemon.stop();
}

/// Waits until `conversation` holds `count` replies of the Bot.
pub(super) async fn replies(state_dir: &Path, bot: &str, conversation: &str, count: usize) {
    let deadline = Instant::now() + Duration::from_secs(20);
    loop {
        if let Ok(client) = CliDaemonClient::connect(state_dir, Duration::from_secs(2)).await {
            let read: Result<GetBotConversationResponse, _> = client
                .rpc()
                .unary(
                    bots_service::methods::GET_BOT_CONVERSATION,
                    &GetBotConversationRequest {
                        bot_id: bot.to_owned(),
                        conversation_id: conversation.to_owned(),
                    },
                    RpcCallOptions::default(),
                )
                .await;
            client.close();
            let answered = |item: &&BotConversationItem| item.kind == "assistant_message";
            if read.is_ok_and(|read| read.items.iter().filter(answered).count() >= count) {
                return;
            }
        }
        assert!(
            Instant::now() < deadline,
            "{conversation} has no reply {count}"
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

/// Under a coding plan each conversation goes on with the session that it began, also after the
/// Runtime was killed, and `Start fresh` in the Side conversation leaves the session of Main.
#[tokio::test]
async fn each_conversation_resumes_its_own_coding_plan_session_across_sigkill() {
    let root = temp_dir("sigo-sigkill-side-session");
    let _cleanup = crate::isolated_hc::TempDirGuard(root.clone());
    let state_dir = root.join("state");
    ensure_private_dir(&state_dir).unwrap();
    let trace = root.join("codex.trace");
    // A session is named after the conversation that began it: only the prompt of the Side
    // conversation holds its first message, and a resumed call names its session.
    let script = format!(
        r#"#!/bin/sh
if [ "$1" = "--version" ]; then echo "codex 0.99.0"; exit 0; fi
if [ "$1" = "login" ]; then exit 0; fi
input=$(cat)
case "$*$input" in
  *thread_week*|*"Plan the week"*) thread=thread_week ;;
  *) thread=thread_main ;;
esac
printf 'CALL %s ARGS:%s\n' "$thread" "$*" >> "{trace}"
echo '{{"type":"thread.started","thread_id":"'"$thread"'"}}'
echo '{{"type":"item.completed","item":{{"type":"agent_message","text":"Reply in '"$thread"'"}}}}'
echo '{{"type":"turn.completed","usage":{{"input_tokens":1,"output_tokens":1}}}}'
"#,
        trace = trace.display()
    );
    install_fake_codex(&root, &script);
    let daemon = SpawnedDaemon::start(&root, &state_dir, &root.join("absent-core.sock"), &[]);
    let client = CliDaemonClient::connect(&state_dir, Duration::from_secs(5))
        .await
        .unwrap();
    let bot_id = setup_bot_with_codex(&client).await;
    let side_id = format!("side_{}", Uuid::new_v4());

    let sessions = || -> Vec<(String, String)> {
        Connection::open(state_dir.join("bots.sqlite"))
            .unwrap()
            .prepare(
                "SELECT conversation_id, cli_session_id FROM bot_cli_cursors
                 ORDER BY conversation_id = bot_id DESC",
            )
            .unwrap()
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap()
    };
    // A reply is visible before the runtime persists its session cursor. The crash
    // must happen after both cursors are durable, just as it would after turn_finished.
    let wait_for_sessions = || async {
        let expected = [
            (bot_id.clone(), "thread_main".to_owned()),
            (side_id.clone(), "thread_week".to_owned()),
        ];
        let deadline = Instant::now() + Duration::from_secs(20);
        loop {
            let actual = sessions();
            if actual == expected {
                return;
            }
            assert!(
                Instant::now() < deadline,
                "Expected both session cursors {expected:?}, found {actual:?}"
            );
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    };

    // Main begins with the greeting of the Bot, so its first reply is its second.
    send(
        &client,
        &bot_id,
        &bot_id,
        "op_main_1",
        "Water the plants",
        false,
    )
    .await;
    replies(&state_dir, &bot_id, &bot_id, 2).await;
    send(
        &client,
        &bot_id,
        &side_id,
        "op_side_1",
        "Plan the week",
        true,
    )
    .await;
    replies(&state_dir, &bot_id, &side_id, 1).await;
    wait_for_sessions().await;
    client.close();

    let runtime = runtime_child_pids(daemon.pid)[0];
    sigkill_pid(runtime);
    wait_for_runtime_exit(runtime).await;
    tokio::time::sleep(Duration::from_millis(120)).await;

    let client = CliDaemonClient::connect(&state_dir, Duration::from_secs(5))
        .await
        .unwrap();
    send(
        &client,
        &bot_id,
        &bot_id,
        "op_main_2",
        "And the garden",
        false,
    )
    .await;
    replies(&state_dir, &bot_id, &bot_id, 3).await;
    send(
        &client,
        &bot_id,
        &side_id,
        "op_side_2",
        "And the weekend",
        false,
    )
    .await;
    replies(&state_dir, &bot_id, &side_id, 2).await;

    wait_for_sessions().await;
    let calls = || -> Vec<(String, bool)> {
        fs::read_to_string(&trace)
            .unwrap()
            .lines()
            .map(|call| {
                let thread = call.split_whitespace().nth(1).unwrap().to_owned();
                let resumed = call.contains(&format!("{thread} -"));
                (thread, resumed)
            })
            .collect()
    };
    // Each first call begins a session, and each second call resumes the session of its own
    // conversation.
    assert_eq!(
        calls(),
        [
            ("thread_main".to_owned(), false),
            ("thread_week".to_owned(), false),
            ("thread_main".to_owned(), true),
            ("thread_week".to_owned(), true)
        ]
    );

    let _: StartCleanBotContextResponse = client
        .rpc()
        .unary(
            bots_service::methods::START_CLEAN_BOT_CONTEXT,
            &StartCleanBotContextRequest {
                bot_id: bot_id.clone(),
                conversation_id: side_id.clone(),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert_eq!(sessions(), [(bot_id.clone(), "thread_main".to_owned())]);
    send(
        &client,
        &bot_id,
        &bot_id,
        "op_main_3",
        "And the lawn",
        false,
    )
    .await;
    replies(&state_dir, &bot_id, &bot_id, 4).await;
    assert_eq!(calls().len(), 5);
    assert_eq!(calls().last(), Some(&("thread_main".to_owned(), true)));
    client.close();
    daemon.stop();
}
