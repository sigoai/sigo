//! The test bench of the Bots service (`crates/sigo-bots/tests/test_bench`) with a real `sigo daemon run`: the Host
//! daemon reads the fake agent's questions as it reads Claude Code's, and the Runtime finds the fake Bot brain.

#![cfg(unix)]

use std::path::Path;
use std::time::Duration;

use sigo_host_core::LocalDaemonClient;
use sigo_protocol::bots::v1::{
    GetBotRequest, GetBotResponse, SendBotMessageRequest, SendBotMessageResponse,
    bots_service::methods as bots_methods,
};
use sigo_protocol::chat::v1::chat_service::methods as chat_methods;
use sigo_protocol::chat::v1::chat_service_watch_response::Update;
use sigo_protocol::chat::v1::chat_status::Phase;
use sigo_protocol::chat::v1::{
    ChatQuestionAnswer, ChatRequest, ChatRequestKind, ChatServiceAnswerRequest,
    ChatServiceAnswerResponse, ChatServiceWatchRequest, ChatServiceWatchResponse,
};
use sigo_protocol::terminals::v1::{
    GetInboxRequest, GetInboxResponse, TerminalRef, inbox_service::methods as inbox_methods,
};
use sigo_rpc::{RpcCallOptions, RpcClient, ServerResponseStream};

use crate::bot_durable_turns_sigkill::setup_bot_with_codex;
use crate::test_bench::{Reply, Step, eventually, isolated};

const SIGO: &str = env!("CARGO_BIN_EXE_sigo");

/// The terminal at `address`, once it needs the person.
async fn blocked_terminal(client: &RpcClient, address: &str) -> TerminalRef {
    eventually("the request in the Inbox", async || {
        let got: GetInboxResponse = client
            .unary(
                inbox_methods::GET_INBOX,
                &GetInboxRequest {},
                RpcCallOptions::default(),
            )
            .await
            .ok()?;
        let entries = got.inbox?.entries.into_iter();
        entries
            .filter(|entry| entry.request.is_some())
            .filter_map(|entry| entry.reference)
            .find(|reference| reference.terminal_id == address)
    })
    .await
}

/// The next request of this kind that the chat shows.
async fn asked(
    chat: &mut ServerResponseStream<ChatServiceWatchResponse>,
    kind: ChatRequestKind,
) -> ChatRequest {
    let next = async {
        loop {
            let status = match chat.recv().await.unwrap().expect("the chat goes on").update {
                Some(Update::Full(full)) => full.status,
                Some(Update::Changed(changed)) => changed.status,
                None => None,
            };
            if let Some(Phase::Asking(asking)) = status.and_then(|status| status.phase)
                && let Some(request) = asking.request
                && request.kind() == kind
            {
                return request;
            }
        }
    };
    let next = tokio::time::timeout(Duration::from_secs(20), next).await;
    next.unwrap_or_else(|_| panic!("the chat never showed a {kind:?}"))
}

async fn answer(client: &RpcClient, terminal: &TerminalRef, request: &ChatRequest, option: usize) {
    let question = &request.questions[0];
    let answered: ChatServiceAnswerResponse = client
        .unary(
            chat_methods::ANSWER,
            &ChatServiceAnswerRequest {
                terminal: Some(terminal.clone()),
                request_id: request.id.clone(),
                answers: vec![ChatQuestionAnswer {
                    question_id: question.id.clone(),
                    option_ids: vec![question.options[option].id.clone()],
                    text: String::new(),
                }],
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert_eq!(answered.refusal, None);
}

fn labels(request: &ChatRequest) -> Vec<&str> {
    let options = request.questions[0].options.iter();
    options.map(|option| option.label.as_str()).collect()
}

#[test]
fn the_daemon_reads_and_answers_what_the_fake_agent_asks() {
    isolated(
        the_daemon_reads_and_answers_what_the_fake_agent_asks,
        async |bench| {
            let agent = bench.next_agent([
                Step::ask("Which size?", &["Small", "Large"]),
                Step::permission("git push origin main", "Publish the fix"),
                Step::Stop,
            ]);
            let daemon = bench.start_daemon(Path::new(SIGO));
            let state_dir = bench.state_dir();
            let local = LocalDaemonClient::connect(&state_dir, Duration::from_secs(5));
            let local = local.await.unwrap();
            let client = local.rpc();
            let address = bench.start_agent_by_hand(&bench.repo("app"), "Resize it");
            let terminal = blocked_terminal(client, &address).await;
            let watch = ChatServiceWatchRequest {
                terminal: Some(terminal.clone()),
                rows: 30,
            };
            let mut chat = client
                .server_stream(chat_methods::WATCH, &watch, RpcCallOptions::default())
                .await
                .unwrap();

            let question = asked(&mut chat, ChatRequestKind::Question).await;
            assert_eq!(question.questions[0].text, "Which size?");
            assert_eq!(labels(&question), ["Small", "Large"]);
            answer(client, &terminal, &question, 1).await;
            assert_eq!(agent.event("answered").await["label"], "Large");

            let permission = asked(&mut chat, ChatRequestKind::Permission).await;
            assert_eq!(permission.command, "git push origin main");
            assert_eq!(
                labels(&permission),
                [
                    "Yes",
                    "Yes, and always allow access to app from this project",
                    "Yes, and switch to auto mode",
                    "No"
                ]
            );
            answer(client, &terminal, &permission, 3).await;
            assert_eq!(agent.nth_event("answered", 2).await["label"], "No");
            agent.event("stopped").await;

            chat.cancel();
            local.close();
            daemon.stop();
        },
    );
}

#[test]
fn the_runtime_finds_the_fake_brain() {
    isolated(the_runtime_finds_the_fake_brain, async |bench| {
        bench.brain_replies(&Reply::when("Are you there?").say("Always."));
        let daemon = bench.start_daemon(Path::new(SIGO));
        let state_dir = bench.state_dir();
        let local = LocalDaemonClient::connect(&state_dir, Duration::from_secs(5));
        let local = local.await.unwrap();
        let bot_id = setup_bot_with_codex(&local).await;
        let message = SendBotMessageRequest {
            bot_id: bot_id.clone(),
            text: "Are you there?".to_owned(),
            operation_id: "op-1".to_owned(),
            untrusted_source: String::new(),
        };
        let _: SendBotMessageResponse = local
            .rpc()
            .unary(
                bots_methods::SEND_BOT_MESSAGE,
                &message,
                RpcCallOptions::default(),
            )
            .await
            .unwrap();
        let get = GetBotRequest {
            bot_id,
            protocol_version: 2,
        };
        eventually("the reply", async || {
            let bot: GetBotResponse = local
                .rpc()
                .unary(bots_methods::GET_BOT, &get, RpcCallOptions::default())
                .await
                .ok()?;
            let mut items = bot.items.iter();
            items
                .any(|item| {
                    item.kind == "assistant_message" && item.payload_json.contains("Always.")
                })
                .then_some(())
        })
        .await;
        local.close();
        daemon.stop();
    });
}
