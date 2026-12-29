//! The name of a Side conversation under a coding plan. A coding plan reads its tools once for a
//! session, so every turn of a Side conversation has the tool that names it, and the call decides
//! (ADR-0116).

use super::side::{replies, send};
use super::*;
use sigo_protocol::bots::v1::{ListBotConversationsRequest, ListBotConversationsResponse};

#[tokio::test]
async fn a_coding_plan_names_a_side_conversation_after_its_first_turn_and_only_once() {
    let root = temp_dir("sigo-coding-plan-name");
    let _cleanup = crate::isolated_hc::TempDirGuard(root.clone());
    let state_dir = root.join("state");
    ensure_private_dir(&state_dir).unwrap();
    // The first turn names nothing. The second and the third each ask for a name.
    let script = r#"#!/bin/sh
if [ "$1" = "--version" ]; then echo "codex 0.99.0"; exit 0; fi
if [ "$1" = "login" ]; then exit 0; fi
input=$(cat)
say() { echo '{"type":"item.completed","item":{"type":"agent_message","text":"'"$1"'"}}'; }
name() { echo '{"type":"tool_call","id":"'"$1"'","name":"bot_name_conversation","arguments":{"title":"'"$2"'"}}'; }
case "$input" in
  *"ToolResult bot_name_conversation"*) say "Named." ;;
  *"And the month"*) name call_name_2 "Month plan" ;;
  *"And the weekend"*) name call_name_1 "Week plan" ;;
  *) say "Planned." ;;
esac
echo '{"type":"turn.completed","usage":{"input_tokens":1,"output_tokens":1}}'
"#;
    install_fake_codex(&root, script);
    let daemon = SpawnedDaemon::start(&root, &state_dir, &root.join("absent-core.sock"), &[]);
    let client = CliDaemonClient::connect(&state_dir, Duration::from_secs(5))
        .await
        .unwrap();
    let bot_id = setup_bot_with_codex(&client).await;
    let side_id = format!("side_{}", Uuid::new_v4());
    let title = async || -> (String, String) {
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
        let side = listed
            .conversations
            .into_iter()
            .find(|listed| listed.id == side_id)
            .unwrap();
        (side.title, side.title_source)
    };

    send(&client, &bot_id, &side_id, "op_1", "Plan the week", true).await;
    replies(&state_dir, &bot_id, &side_id, 1).await;
    assert_eq!(
        title().await,
        ("Plan the week".to_owned(), "first_words".to_owned())
    );

    // A call for a tool that the turn does not have fails the turn, so an answer here shows that
    // the second turn still has the tool.
    send(&client, &bot_id, &side_id, "op_2", "And the weekend", false).await;
    replies(&state_dir, &bot_id, &side_id, 2).await;
    assert_eq!(title().await, ("Week plan".to_owned(), "bot".to_owned()));

    send(&client, &bot_id, &side_id, "op_3", "And the month", false).await;
    replies(&state_dir, &bot_id, &side_id, 3).await;
    assert_eq!(title().await, ("Week plan".to_owned(), "bot".to_owned()));

    client.close();
    daemon.stop();
}
