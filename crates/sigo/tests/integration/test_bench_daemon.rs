//! The test bench of the Bots service (`crates/sigo-bots/tests/test_bench`) with a real `sigo daemon run`: the Host
//! daemon reads the fake agent's questions as it reads Claude Code's, and the Runtime finds the fake Bot brain.

#![cfg(unix)]

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use sigo_bots::{
    AttemptId, AttemptInput, Attempts, BotsStore, EventId, SupervisorCommand, WorkDirectory,
};
use sigo_cli::daemon_rpc::CliDaemonClient;
use sigo_protocol::bots::v1::{
    BotAvatar, CreateBotRequest, CreateBotResponse, GetBotConversationRequest,
    GetBotConversationResponse, ListLocalTasksRequest, ListLocalTasksResponse,
    SendBotMessageRequest, SendBotMessageResponse, TaskAttemptState,
    bots_service::methods as bots_methods,
};
use sigo_protocol::chat::v1::chat_service::methods as chat_methods;
use sigo_protocol::chat::v1::chat_service_watch_response::Update;
use sigo_protocol::chat::v1::chat_status::Phase;
use sigo_protocol::chat::v1::{
    ChatQuestionAnswer, ChatRequest, ChatRequestKind, ChatServiceAnswerRequest,
    ChatServiceAnswerResponse, ChatServiceWatchRequest, ChatServiceWatchResponse,
};
use sigo_protocol::tasks::v1::tasks_service::methods as tasks_methods;
use sigo_protocol::terminals::v1::{
    GetInboxRequest, GetInboxResponse, TerminalRef, inbox_service::methods as inbox_methods,
};
use sigo_rpc::{RpcCallOptions, RpcClient, ServerResponseStream};
use sigo_tasks::{LocalTasks, NewLocalTask, TaskAuthor, TaskDescription, TaskTitle};
use sigo_types::id::{BotId, TaskId};
use sigo_types::time::SystemClock;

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
            let local = CliDaemonClient::connect(&state_dir, Duration::from_secs(5));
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
        let local = CliDaemonClient::connect(&state_dir, Duration::from_secs(5));
        let local = local.await.unwrap();
        let bot_id = setup_bot_with_codex(&local).await;
        let message = SendBotMessageRequest {
            wanted_at: None,
            conversation_id: bot_id.clone(),
            bot_id: bot_id.clone(),
            text: "Are you there?".to_owned(),
            operation_id: "op-1".to_owned(),
            untrusted_source: String::new(),
            opens_conversation: false,
            attachment_ids: Vec::new(),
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
        // The Main conversation of a Bot has the ID of the Bot.
        let get = GetBotConversationRequest {
            conversation_id: bot_id.clone(),
            bot_id,
        };
        eventually("the reply", async || {
            let bot: GetBotConversationResponse = local
                .rpc()
                .unary(
                    bots_methods::GET_BOT_CONVERSATION,
                    &get,
                    RpcCallOptions::default(),
                )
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

/// Gives the Bot a Local Task and dispatches it, while no Runtime runs.
async fn dispatch(state_dir: &Path, bot: &BotId, repository: &Path) {
    let store = BotsStore::open_in_state_dir(state_dir).await.unwrap();
    let tasks = LocalTasks::open(store.sqlite()).await.unwrap();
    let attempts = Attempts::new(
        store.sqlite().clone(),
        Arc::new(tasks),
        Arc::new(SystemClock),
    );
    let task: TaskId = "t1".parse().unwrap();
    let new = NewLocalTask {
        id: task.clone(),
        title: TaskTitle::try_from("Fix the login page").unwrap(),
        description: TaskDescription::try_from("Safari shows nothing.").unwrap(),
        created_by: TaskAuthor::Bot(bot.clone()),
    };
    attempts
        .register(&task, move |conn, now| Ok(tasks.create(conn, &new, now)?))
        .await
        .unwrap();
    let dispatch = AttemptInput::Supervisor(SupervisorCommand::Dispatch {
        attempt: AttemptId::from_static("a1"),
        directory: WorkDirectory::NewWorktree {
            repository: repository.to_owned(),
        },
    });
    attempts
        .apply(&task, EventId::new("dispatch"), dispatch)
        .await
        .unwrap();
    store.close().await;
}

async fn list_tasks(client: &RpcClient, bot: &BotId) -> ListLocalTasksResponse {
    let request = ListLocalTasksRequest {
        bot_id: bot.to_string(),
    };
    let listed = client.unary(
        tasks_methods::LIST_LOCAL_TASKS,
        &request,
        RpcCallOptions::default(),
    );
    listed.await.unwrap()
}

#[test]
fn an_agent_reports_with_the_command_it_was_given() {
    isolated(
        an_agent_reports_with_the_command_it_was_given,
        async |bench| {
            let sigo = Path::new(SIGO);
            let state_dir = bench.state_dir();
            let daemon = bench.start_daemon(sigo);
            let local = CliDaemonClient::connect(&state_dir, Duration::from_secs(5));
            let local = local.await.unwrap();
            let create = CreateBotRequest {
                name: "Foreman".to_owned(),
                preset: "blank".to_owned(),
                avatar: Some(BotAvatar { seed: 1, tone: 1 }),
                agent_driver: "claude-code".to_owned(),
                ..CreateBotRequest::default()
            };
            let created: CreateBotResponse = local
                .rpc()
                .unary(bots_methods::CREATE_BOT, &create, RpcCallOptions::default())
                .await
                .unwrap();
            let bot: BotId = created.bot.unwrap().id.parse().unwrap();
            local.close();
            daemon.stop();

            let summary = "Fixed Safari's empty page; ran \"npm test\" && it's green, $5 saved";
            let agent = bench.next_agent([
                Step::edit("fix.txt", "fixed\n"),
                Step::report_done(summary),
                Step::report_gave_up("Second thoughts"),
                Step::Stop,
            ]);
            dispatch(&state_dir, &bot, &bench.repo("app")).await;
            // The call only starts the Runtime. The stored effect then starts the agent.
            let daemon = bench.start_daemon(sigo);
            let local = CliDaemonClient::connect(&state_dir, Duration::from_secs(5));
            let local = local.await.unwrap();
            list_tasks(local.rpc(), &bot).await;

            let first = agent.event("ran").await;
            assert_eq!(first["code"], 0, "{first}");
            assert_eq!(
                first["output"],
                "Sigo has your report. There is nothing more to do.\n"
            );
            let second = agent.nth_event("ran", 2).await;
            assert_ne!(second["code"], 0);
            let output = second["output"].as_str().unwrap();
            assert!(output.contains("Sigo has your report already."), "{output}");
            assert!(output.contains("Do not run the command again."), "{output}");

            let listed = list_tasks(local.rpc(), &bot).await;
            let attempt = &listed.tasks[0].attempts[0];
            assert_eq!(attempt.state(), TaskAttemptState::Delivered);
            local.close();
            daemon.stop();

            let store = BotsStore::open_in_state_dir(&state_dir).await.unwrap();
            let kept: String = store
                .sqlite()
                .read_async(|conn| {
                    Ok(
                        conn.query_row("SELECT summary FROM task_delivery_evidence", [], |row| {
                            row.get(0)
                        })?,
                    )
                })
                .await
                .unwrap();
            assert_eq!(kept, summary);
        },
    );
}
