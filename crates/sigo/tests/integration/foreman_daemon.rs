//! A Bot as a foreman with a real `sigo daemon run`, a real `herdr-core` and the fakes of the test bench.

use std::path::Path;
use std::time::Duration;

use serde_json::json;
use sigo_cli::daemon_rpc::CliDaemonClient;
use sigo_protocol::bots::v1::{
    AcceptDeliveryRequest, AcceptDeliveryResponse, AgentRequestState, BotAvatar,
    CheckLendableRequest, CheckLendableResponse, CreateBotRequest, CreateBotResponse,
    DeleteBotRequest, DeleteBotResponse, LendTerminalRequest, LendTerminalResponse,
    LentTerminalRef, ListLocalTasksRequest, ListLocalTasksResponse, LocalTask, LocalTaskState,
    NewBotAttachment, OpenTaskDecision, PutBotAttachmentRequest, PutBotAttachmentResponse,
    RequirementsGiving, SendBotMessageRequest, SendBotMessageResponse, TakeBackTerminalRequest,
    TakeBackTerminalResponse, TaskAttemptState, bots_service::methods as bots_methods,
    open_task_decision::Decision, put_bot_attachment_request::Target as Put,
};
use sigo_protocol::chat::v1::chat_status::Phase;
use sigo_protocol::chat::v1::{
    ChatQuestionAnswer, ChatRefusalCode, ChatRequest, ChatRequestKind, ChatStatus,
};
use sigo_protocol::model_access::v1::{
    DetectCliAgentsRequest, DetectCliAgentsResponse, model_access_service::methods as model_methods,
};
use sigo_protocol::runtime::v1::{
    AnswerAttemptRequest, AttemptTerminal, AttemptTerminalServiceClient, LookAtAttemptRequest,
    SendToAttemptRequest, WatchAttemptRequest, WatchAttemptResponse, attempt_terminal::Place,
};
use sigo_protocol::tasks::v1::tasks_service::methods as tasks_methods;
use sigo_protocol::terminals::v1::{
    AgentRequest, AgentState, GetInboxRequest, GetInboxResponse, InboxControlHolderKind,
    InboxEntry, PreviewInboxRequest, PreviewInboxResponse, TerminalRef,
    inbox_service::methods as inbox_methods,
};
use sigo_protocol::terminals::v1::{
    AssigneeBot, ComputerOwner, LocalTaskAssignee, local_task_assignee::Target,
};
use sigo_rpc::{RpcCallOptions, RpcError, ServerResponseStream, StatusCode};

use crate::bot_durable_turns_sigkill::{
    runtime_child_pids, sigkill_pid, use_codex_brain, wait_for_runtime_exit,
};
use crate::foreman_requests::owner_picks;
use crate::test_bench::{Reply, Script, Step, TestBench, eventually, isolated, write_program};

pub(crate) const SIGO: &str = env!("CARGO_BIN_EXE_sigo");
pub(crate) const TASK: &str = r"on Task (\S+) has ended";
pub(crate) const ATTEMPT: &str = r"Attempt (\S+) on Task \S+ has ended";

pub(crate) async fn connect(state_dir: &Path) -> CliDaemonClient {
    CliDaemonClient::connect(state_dir, Duration::from_secs(5))
        .await
        .unwrap()
}

/// A Bot that thinks with the fake brain and hands work to the fake agent.
pub(crate) async fn create_bot(local: &CliDaemonClient) -> String {
    let create = CreateBotRequest {
        name: "Iris".to_owned(),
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
    let bot = created.bot.unwrap().id;
    use_codex_brain(local, &bot).await;
    bot
}

/// Has Sigo look for the brain now. Until something does, the model of a Bot is not `Ready`, so the Bot
/// judges no request and writes no Task.
async fn detect_brain(local: &CliDaemonClient) {
    let _: DetectCliAgentsResponse = local
        .rpc()
        .unary(
            model_methods::DETECT_CLI_AGENTS,
            &DetectCliAgentsRequest {},
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
}

pub(crate) async fn say(local: &CliDaemonClient, bot: &str, text: &str) {
    let message = SendBotMessageRequest {
        wanted_at: None,
        conversation_id: bot.to_owned(),
        bot_id: bot.to_owned(),
        text: text.to_owned(),
        operation_id: format!("op-{text}"),
        untrusted_source: String::new(),
        opens_conversation: false,
        attachment_ids: Vec::new(),
    };
    let method = bots_methods::SEND_BOT_MESSAGE;
    let _: SendBotMessageResponse = local
        .rpc()
        .unary(method, &message, RpcCallOptions::default())
        .await
        .unwrap();
}

/// The only Task of the Bot, once it `fits`.
pub(crate) async fn task(
    local: &CliDaemonClient,
    bot: &str,
    what: &str,
    fits: impl Fn(&LocalTask) -> bool,
) -> LocalTask {
    let request = ListLocalTasksRequest {
        bot_id: bot.to_owned(),
    };
    eventually(what, async || {
        let method = tasks_methods::LIST_LOCAL_TASKS;
        let mut listed: ListLocalTasksResponse = local
            .rpc()
            .unary(method, &request, RpcCallOptions::default())
            .await
            .unwrap();
        assert!(listed.tasks.len() <= 1, "{listed:?}");
        listed.tasks.pop().filter(|task| fits(task))
    })
    .await
}

fn creates(repository: &Path) -> Reply {
    Reply::when("the login page")
        .call(
            "bot_create_task",
            json!({ "title": "Fix the login page", "repository": repository }),
        )
        .say("On it.")
}

#[test]
fn deleting_the_last_bot_hands_the_live_question_to_the_owner_across_restart() {
    isolated(
        deleting_the_last_bot_hands_the_live_question_to_the_owner_across_restart,
        async |bench| {
            let state_dir = bench.state_dir();
            let daemon = bench.start_daemon(Path::new(SIGO));
            let local = connect(&state_dir).await;
            detect_brain(&local).await;
            let bot = create_bot(&local).await;
            let agent = bench.next_agent([
                Step::ask("Which browser?", &["Firefox", "Safari"]),
                Step::report_done("Tested Safari"),
                Step::Stop,
            ]);
            bench.brain_replies(&creates(&bench.repo("app")));
            let judge = bench.brain_replies(&Reply::when("Which browser?").hang());
            say(&local, &bot, "Fix the login page").await;
            agent.event("asked").await;
            judge.event("prompted").await;
            let working = task(&local, &bot, "the agent at work", |task| {
                task.attempts[0].state() == TaskAttemptState::Running
                    && task
                        .agent_requests
                        .iter()
                        .any(|request| request.state() == AgentRequestState::WithBot)
            })
            .await;
            let [original] = working.agent_requests.as_slice() else {
                panic!(
                    "Expected one question for the Bot: {:?}",
                    working.agent_requests
                );
            };
            let address = bench.terminals()[0]["address"].as_str().unwrap().to_owned();
            let deleted: DeleteBotResponse = local
                .rpc()
                .unary(
                    bots_methods::DELETE_BOT,
                    &DeleteBotRequest { bot_id: bot },
                    RpcCallOptions::default(),
                )
                .await
                .unwrap();
            assert!(deleted.deleted);
            local.close();
            daemon.stop();

            let daemon = bench.start_daemon(Path::new(SIGO));
            let local = connect(&state_dir).await;
            let mut personal = task(&local, "", "work without a Bot", |task| {
                task.attempts[0].state() == TaskAttemptState::Running
            })
            .await;
            assert_eq!(personal.id, working.id);
            assert_eq!(personal.attempts[0].id, working.attempts[0].id);
            assert_eq!(personal.bot_id, "");
            assert_eq!(personal.state(), LocalTaskState::NeedsYou);
            assert_eq!(personal.agent_requests.len(), 1);
            let question = personal.agent_requests.pop().unwrap();
            assert_eq!(question.state(), AgentRequestState::WaitsForOwner);
            assert_eq!(question.id, original.id);
            assert_eq!(question.attempt_id, working.attempts[0].id);
            assert_eq!(question.questions, original.questions);
            assert_eq!(question.questions.len(), 1);
            assert_eq!(question.questions[0].text, "Which browser?");
            assert_eq!(question.questions[0].options[1].label, "Safari");
            assert_eq!(
                personal.open_decisions,
                [OpenTaskDecision {
                    decision: Some(Decision::QuestionRequestId(question.id.clone())),
                }]
            );
            assert_eq!(bench.terminal(&address)["state"], "live");
            owner_picks(&local, personal, question, 1).await;
            assert_eq!(agent.event("answered").await["label"], "Safari");
            let shown = task(&local, "", "the owner's Review", |task| {
                task.state() == LocalTaskState::NeedsYou && !task.revisions.is_empty()
            })
            .await;
            assert_eq!(shown.agent_requests, []);
            assert_eq!(
                shown.open_decisions,
                [OpenTaskDecision {
                    decision: Some(Decision::ReviewRevision(1)),
                }]
            );
            assert_eq!(shown.revisions.len(), 1);
            assert_eq!(shown.revisions[0].summary, "Tested Safari");
            let accepted: AcceptDeliveryResponse = local
                .rpc()
                .unary(
                    tasks_methods::ACCEPT_DELIVERY,
                    &AcceptDeliveryRequest {
                        task_id: shown.id,
                        revision: 1,
                        operation_id: "by-owner".to_owned(),
                    },
                    RpcCallOptions::default(),
                )
                .await
                .unwrap();
            assert_eq!(accepted.task.unwrap().state(), LocalTaskState::Done);
            eventually("the Bot terminal to stop", async || {
                (bench.terminal(&address)["state"] == "finished").then_some(())
            })
            .await;
            local.close();
            daemon.stop();
        },
    );
}

#[test]
fn the_owner_asks_a_bot_and_accepts_its_result() {
    isolated(the_owner_asks_a_bot_and_accepts_its_result, async |bench| {
        let state_dir = bench.state_dir();
        let daemon = bench.start_daemon(Path::new(SIGO));
        let local = connect(&state_dir).await;
        assert!(
            local
                .local_account_link(Duration::from_secs(5))
                .await
                .unwrap()
                .is_none()
        );
        detect_brain(&local).await;
        let bot = create_bot(&local).await;

        let accept = bench.root().join("accept.json");
        let accept_by_agent = format!(
            "'{SIGO}' --json api --yes sigo.tasks.v1.TasksService/AcceptDelivery < '{}'",
            accept.display()
        );
        let agent = bench.next_agent([
            Step::ask("Which browser?", &["Firefox", "Safari"]),
            Step::edit("login.txt", "fixed\n"),
            Step::Quiet,
            Step::run(&accept_by_agent),
            Step::report_done("Fixed it"),
            Step::Stop,
        ]);
        let repository = bench.repo("app");
        bench.brain_replies(&creates(&repository));
        let judged = bench.brain_replies(
            &Reply::when("waits for an answer. Give it with")
                .call(
                    "bot_answer_request",
                    json!({
                        "taskId": { "copy": r"on Task (\S+) waits for an answer" },
                        "requestId": { "copy": r"for the request ID (\S+)\." },
                        "reason": "The Task settles it.",
                        "passToOwner": true,
                    }),
                )
                .say("The owner decides."),
        );
        let asked = bench.brain_replies(
            &Reply::when("How far is it")
                .call("bot_read_tasks", json!({}))
                .say("It has a question."),
        );
        bench.brain_replies(
            &Reply::when("its agent reported it done")
                .call(
                    "bot_present_result",
                    json!({ "conclusion": "The page works in Safari.", "taskId": { "copy": TASK }, "attemptId": { "copy": ATTEMPT } }),
                )
                .say("Have a look."),
        );
        say(&local, &bot, "Fix the login page").await;
        agent.event("asked").await;
        // The Bot is woken for the question before anything else happens, on a slow computer too.
        judged.event("replied").await;

        // The Bot sees through the Host daemon what its agent does.
        say(&local, &bot, "How far is it?").await;
        let read = asked.event("called").await["reply"].to_string();
        assert!(
            read.contains("waits for an answer: Which browser?"),
            "{read}"
        );
        let terminals = bench.terminals();
        assert_eq!(terminals.len(), 1);
        bench.hc(&["keys", terminals[0]["address"].as_str().unwrap(), "1"]);

        // The agent is not a person, so it cannot accept its own result.
        agent.event("quiet").await;
        // It needs the owner until Sigo has seen that the question is gone.
        let works = |task: &LocalTask| task.state() == LocalTaskState::Working;
        let working = task(&local, &bot, "the Task at work", works).await;
        let request = json!({ "taskId": working.id, "revision": 1, "operationId": "by-agent" });
        std::fs::write(&accept, request.to_string()).unwrap();
        agent.wake();
        let refused = agent.event("ran").await;
        assert_ne!(refused["code"], 0, "{refused}");
        let output = refused["output"].as_str().unwrap();
        assert!(output.contains("Only a person can do this."), "{output}");

        let waits = |task: &LocalTask| task.state() == LocalTaskState::NeedsYou;
        let presented = task(&local, &bot, "r1", waits).await;
        assert_eq!(presented.revisions.len(), 1);
        assert_eq!(presented.revisions[0].summary, "Fixed it");
        let request = AcceptDeliveryRequest {
            task_id: presented.id,
            revision: presented.revisions[0].number,
            operation_id: "by-owner".to_owned(),
        };
        let method = tasks_methods::ACCEPT_DELIVERY;
        let accepted: AcceptDeliveryResponse = local
            .rpc()
            .unary(method, &request, RpcCallOptions::default())
            .await
            .unwrap();
        let accepted = accepted.task.unwrap();
        assert_eq!(accepted.state(), LocalTaskState::Done);
        assert_eq!(accepted.accepted_revision, Some(1));
        eventually("the terminal to be closed", async || {
            (bench.terminals()[0]["state"] == "finished").then_some(())
        })
        .await;
        assert!(!repository.join("login.txt").exists());
        assert!(
            local
                .local_account_link(Duration::from_secs(5))
                .await
                .unwrap()
                .is_none()
        );
        local.close();
        daemon.stop();
    });
}

/// Runs the real Runtime below a process that the Host daemon takes for the Runtime. What connects to `daemon.sock`
/// in the folder `stand-in` reaches the daemon from that process.
const STAND_IN: &str = r#"#!/usr/bin/env python3
import os, socket, subprocess, sys, threading

folder = os.environ["SIGO_TEST_BENCH_ROOT"]
channel = int(sys.argv[sys.argv.index("--fd") + 1])
address = os.path.join(folder, "stand-in", "daemon.sock")
listener = socket.socket(socket.AF_UNIX)
listener.bind(address)
os.chmod(address, 0o600)
listener.listen()
runtime = subprocess.Popen(["@SIGO@", *sys.argv[1:]], pass_fds=[channel])
os.close(channel)


def pump(source, target):
    while data := source.recv(65536):
        target.sendall(data)
    target.shutdown(socket.SHUT_WR)


def serve():
    while True:
        near, _ = listener.accept()
        far = socket.socket(socket.AF_UNIX)
        far.connect(os.path.join(folder, "state", "daemon.sock"))
        for pair in ((near, far), (far, near)):
            threading.Thread(target=pump, args=pair, daemon=True).start()


threading.Thread(target=serve, daemon=True).start()
sys.exit(runtime.wait())
"#;

/// A Host daemon whose Runtime this test can speak for.
pub(crate) async fn as_runtime(bench: &TestBench) -> (crate::test_bench::Daemon, CliDaemonClient) {
    use std::os::unix::fs::DirBuilderExt as _;

    let folder = bench.root().join("stand-in");
    std::fs::DirBuilder::new()
        .mode(0o700)
        .create(&folder)
        .unwrap();
    let program = bench.root().join("stand-in-runtime");
    write_program(&program, &STAND_IN.replace("@SIGO@", SIGO));
    let env = [("SIGO_RUNTIME_EXECUTABLE", program.as_path())];
    let daemon = bench.start_daemon_with(Path::new(SIGO), &env);
    (daemon, connect(&bench.state_dir()).await)
}

pub(crate) struct Attempt<'a> {
    pub(crate) service: &'a AttemptTerminalServiceClient,
    pub(crate) terminal: AttemptTerminal,
}

impl Attempt<'_> {
    pub(crate) async fn look(&self) -> Result<ChatStatus, RpcError> {
        let request = LookAtAttemptRequest {
            terminal: Some(self.terminal.clone()),
        };
        let looked = self
            .service
            .look_at_attempt(&request, RpcCallOptions::default());
        Ok(looked.await?.status.unwrap())
    }

    async fn watch(&self) -> ServerResponseStream<WatchAttemptResponse> {
        let request = WatchAttemptRequest {
            terminal: Some(self.terminal.clone()),
        };
        let watch = self
            .service
            .watch_attempt(&request, RpcCallOptions::default());
        watch.await.unwrap()
    }

    pub(crate) async fn send(&self, text: &str) -> Option<ChatRefusalCode> {
        let request = SendToAttemptRequest {
            terminal: Some(self.terminal.clone()),
            send_id: format!("send-{text}"),
            text: text.to_owned(),
        };
        let sent = self
            .service
            .send_to_attempt(&request, RpcCallOptions::default());
        sent.await.unwrap().refusal.map(|refusal| refusal.code())
    }

    async fn answer(&self, request: &ChatRequest, option: usize) -> Option<ChatRefusalCode> {
        let question = &request.questions[0];
        let request = AnswerAttemptRequest {
            terminal: Some(self.terminal.clone()),
            request_id: request.id.clone(),
            answers: vec![ChatQuestionAnswer {
                question_id: question.id.clone(),
                option_ids: vec![question.options[option].id.clone()],
                text: String::new(),
            }],
        };
        let answered = self
            .service
            .answer_attempt(&request, RpcCallOptions::default());
        let refusal = answered.await.unwrap().refusal;
        refusal.map(|refusal| refusal.code())
    }
}

/// The first status in the watch that `fits`.
async fn seen<T>(
    watch: &mut ServerResponseStream<WatchAttemptResponse>,
    fits: impl Fn(ChatStatus) -> Option<T>,
) -> T {
    let next = async {
        loop {
            let status = watch.recv().await.unwrap().expect("the watch goes on");
            if let Some(found) = fits(status.status.unwrap()) {
                return found;
            }
        }
    };
    tokio::time::timeout(Duration::from_secs(20), next)
        .await
        .expect("the status never came")
}

/// What the Inbox calls the request that the only terminal waits on. It lists no terminal of a Bot, so this names it
/// from what core says.
async fn inbox_request(bench: &TestBench, local: &CliDaemonClient) -> PreviewInboxRequest {
    let store = rusqlite::Connection::open(bench.state_dir().join("bots.sqlite")).unwrap();
    let core_id = store
        .query_row("SELECT core_id FROM attempt_launches", [], |row| row.get(0))
        .unwrap();
    let computer = local.local_computer_identity(Duration::from_secs(5)).await;
    let terminal = bench.terminals().remove(0);
    PreviewInboxRequest {
        request: Some(AgentRequest {
            reference: Some(TerminalRef {
                environment_id: computer.unwrap().id.into_inner(),
                core_id,
                terminal_id: terminal["address"].as_str().unwrap().to_owned(),
            }),
            created_at: terminal["created_ms"].as_u64().unwrap(),
            turn: terminal["turn"].as_u64().unwrap(),
            blocked_at: terminal["status_ms"].as_u64().unwrap(),
        }),
    }
}

fn request_in(status: ChatStatus) -> Option<ChatRequest> {
    match status.phase {
        Some(Phase::Asking(asking)) => asking.request,
        _ => None,
    }
}

pub(crate) fn status_code(error: &RpcError) -> i32 {
    match error {
        RpcError::Status { status, .. } => *status,
        other => panic!("expected a status, got {other:?}"),
    }
}

/// Starts an agent with `steps` for a new Task, and names its terminal.
pub(crate) async fn dispatch(
    bench: &TestBench,
    local: &CliDaemonClient,
    steps: impl IntoIterator<Item = Step>,
) -> (Script, AttemptTerminal) {
    let bot = create_bot(local).await;
    let agent = bench.next_agent(steps);
    bench.brain_replies(&creates(&bench.repo("app")));
    say(local, &bot, "Fix the login page").await;
    agent.event("started").await;
    let task = task(local, &bot, "the Task", |_| true).await;
    let terminal = AttemptTerminal {
        assignee: Some(LocalTaskAssignee::bot(bot, "Iris".to_owned())),
        place: Some(Place::AttemptId(task.attempts[0].id.clone())),
    };
    (agent, terminal)
}

#[test]
fn a_bot_watches_answers_and_writes_to_its_agent() {
    isolated(
        a_bot_watches_answers_and_writes_to_its_agent,
        async |bench| {
            let (daemon, local) = as_runtime(&bench).await;
            let steps = [
                Step::ask("Which browser?", &["Firefox", "Safari"]),
                Step::Stop,
                Step::Exit(0),
            ];
            let (agent, terminal) = dispatch(&bench, &local, steps).await;
            // The agent leaves at the end, and the Bot may hear of it before the test is over.
            bench.brain_replies(&Reply::when(" has ended: it was lost.").say("It left."));
            let runtime = connect(&bench.root().join("stand-in")).await;
            let service = AttemptTerminalServiceClient::new(runtime.rpc().clone());
            let attempt = Attempt {
                service: &service,
                terminal: terminal.clone(),
            };

            let mut watch = attempt.watch().await;
            // Chat reads the screen first, and knows a question once it has found the conversation.
            let is_question = |request: &ChatRequest| request.kind() == ChatRequestKind::Question;
            let request = seen(&mut watch, |status| request_in(status).filter(is_question)).await;
            assert_eq!(request.questions[0].text, "Which browser?");
            assert_eq!(
                request_in(attempt.look().await.unwrap()),
                Some(request.clone())
            );
            let request_in_inbox = inbox_request(&bench, &local).await;
            assert_eq!(attempt.answer(&request, 1).await, None);
            assert_eq!(agent.event("answered").await["label"], "Safari");
            assert_eq!(
                attempt.answer(&request, 0).await,
                Some(ChatRefusalCode::Stale)
            );
            // People see who answered, in Chat and in the Inbox.
            let answered = seen(&mut watch, |status| status.answered).await;
            assert_eq!(answered.device, "Iris");
            let holder = eventually("the Bot in the Inbox", async || {
                let got: PreviewInboxResponse = local
                    .rpc()
                    .unary(
                        inbox_methods::PREVIEW_INBOX,
                        &request_in_inbox,
                        RpcCallOptions::default(),
                    )
                    .await
                    .unwrap();
                got.handler?.holder
            })
            .await;
            assert_eq!(holder.kind(), InboxControlHolderKind::Bot);
            assert_eq!(holder.name, "Iris");

            // It never replaces what a person has typed.
            agent.event("stopped").await;
            let address = bench.terminals()[0]["address"].as_str().unwrap().to_owned();
            bench.hc(&["keys", &address, "W", "a", "i", "t"]);
            eventually("the draft to be seen", async || {
                (attempt.send("Add a test.").await == Some(ChatRefusalCode::Draft)).then_some(())
            })
            .await;
            bench.hc(&["keys", &address, "ctrl+u"]);
            eventually("the message to be sent", async || {
                (attempt.send("Add a test.").await.is_none()).then_some(())
            })
            .await;
            assert_eq!(agent.event("message").await["text"], "Add a test.");

            agent.event("exited").await;
            let ended = async { while let Ok(Some(_)) = watch.recv().await {} };
            tokio::time::timeout(Duration::from_secs(20), ended)
                .await
                .expect("the watch ends with the terminal");
            let gone = attempt.look().await.unwrap_err();
            assert_eq!(status_code(&gone), StatusCode::NotFound as i32);
            runtime.close();
            local.close();
            daemon.stop();
        },
    );
}

/// The owner writes in a small window and closes it. The terminal is large again, so the agent draws
/// itself new and the core sends its screen in several pieces.
#[test]
fn text_of_the_owner_stays_alone_while_the_terminal_changes_its_size() {
    isolated(
        text_of_the_owner_stays_alone_while_the_terminal_changes_its_size,
        async |bench| {
            let (daemon, local) = as_runtime(&bench).await;
            let steps = [Step::FillScreen, Step::Stop, Step::Quiet];
            let (agent, terminal) = dispatch(&bench, &local, steps).await;
            let runtime = connect(&bench.root().join("stand-in")).await;
            let service = AttemptTerminalServiceClient::new(runtime.rpc().clone());
            let attempt = Attempt {
                service: &service,
                terminal,
            };
            agent.event("stopped").await;
            let address = bench.terminals()[0]["address"].as_str().unwrap().to_owned();
            let columns = async |wanted: u64| {
                eventually("the new size", async || {
                    let shown = bench.terminal(&address);
                    (shown["cols"].as_u64() == Some(wanted)).then_some(())
                })
                .await;
            };

            let small = bench.attach(&address, 60, 16);
            columns(60).await;
            bench.hc(&["keys", &address, "W", "a", "i", "t"]);
            eventually("the text to be seen", async || {
                (attempt.send("Add a test.").await == Some(ChatRefusalCode::Draft)).then_some(())
            })
            .await;
            drop(small);
            let _large = bench.attach(&address, 200, 100);
            let mut last = None;
            for _ in 0..30 {
                last = attempt.send("Add a test.").await;
                assert!(
                    matches!(
                        last,
                        Some(ChatRefusalCode::Draft | ChatRefusalCode::FieldNotReadable)
                    ),
                    "{last:?}"
                );
            }
            columns(200).await;
            assert_eq!(last, Some(ChatRefusalCode::Draft));

            bench.hc(&["keys", &address, "ctrl+u"]);
            eventually("the message to be sent", async || {
                (attempt.send("Add a test.").await.is_none()).then_some(())
            })
            .await;
            assert_eq!(agent.event("message").await["text"], "Add a test.");
            runtime.close();
            local.close();
            daemon.stop();
        },
    );
}

#[test]
fn only_the_runtime_reaches_the_terminals_of_attempts() {
    isolated(
        only_the_runtime_reaches_the_terminals_of_attempts,
        async |bench| {
            let (daemon, local) = as_runtime(&bench).await;
            let (agent, terminal) = dispatch(&bench, &local, [Step::Stop, Step::Stop]).await;
            agent.event("stopped").await;
            let runtime = connect(&bench.root().join("stand-in")).await;
            let look = async |client: &CliDaemonClient, terminal: &AttemptTerminal| {
                let service = AttemptTerminalServiceClient::new(client.rpc().clone());
                let attempt = Attempt {
                    service: &service,
                    terminal: terminal.clone(),
                };
                attempt.look().await
            };
            look(&runtime, &terminal).await.unwrap();
            let refused = look(&local, &terminal).await.unwrap_err();
            assert_eq!(status_code(&refused), StatusCode::PermissionDenied as i32);
            // The terminal stays with its Attempt after supervision passes to the owner.
            let personal = AttemptTerminal {
                assignee: Some(LocalTaskAssignee {
                    target: Some(Target::Person(ComputerOwner::default())),
                }),
                ..terminal.clone()
            };
            look(&runtime, &personal).await.unwrap();
            let service = AttemptTerminalServiceClient::new(runtime.rpc().clone());
            let attempt = Attempt {
                service: &service,
                terminal: personal,
            };
            assert_eq!(attempt.send("Use blue.").await, None);
            assert_eq!(agent.event("message").await["text"], "Use blue.");
            let unassigned = AttemptTerminal {
                assignee: None,
                ..terminal.clone()
            };
            let refused = look(&runtime, &unassigned).await.unwrap_err();
            assert_eq!(status_code(&refused), StatusCode::InvalidArgument as i32);
            // Another Bot does not reach it either.
            let other = AttemptTerminal {
                assignee: Some(LocalTaskAssignee::bot(
                    "bot_000000000000".to_owned(),
                    "Other".to_owned(),
                )),
                ..terminal
            };
            let refused = look(&runtime, &other).await.unwrap_err();
            assert_eq!(status_code(&refused), StatusCode::NotFound as i32);
            runtime.close();
            local.close();
            daemon.stop();
        },
    );
}

/// The only agent in `Agents`, once it `fits`.
pub(crate) async fn listed(
    local: &CliDaemonClient,
    what: &str,
    fits: impl Fn(&InboxEntry) -> bool,
) -> InboxEntry {
    eventually(what, async || {
        let got: GetInboxResponse = local
            .rpc()
            .unary(
                inbox_methods::GET_INBOX,
                &GetInboxRequest {},
                RpcCallOptions::default(),
            )
            .await
            .unwrap();
        got.inbox?.entries.into_iter().find(&fits)
    })
    .await
}

/// A person started this agent. Its Bot answers it and takes its result, and it runs on afterwards.
#[test]
fn a_lent_agent_works_for_its_bot_until_it_is_taken_back() {
    isolated(
        a_lent_agent_works_for_its_bot_until_it_is_taken_back,
        async |bench| {
            let daemon = bench.start_daemon(Path::new(SIGO));
            let local = connect(&bench.state_dir()).await;
            detect_brain(&local).await;
            let bot = create_bot(&local).await;
            let lend = bench.root().join("lend.json");
            let lend_by_agent = format!(
                "'{SIGO}' --json api --yes sigo.tasks.v1.TasksService/LendTerminal < '{}'",
                lend.display()
            );
            let agent = bench.next_agent([
                Step::Quiet,
                Step::run(&lend_by_agent),
                Step::Stop,
                Step::ask("Which browser?", &["Firefox", "Safari"]),
                Step::Stop,
                Step::report_done("Tested Safari"),
                Step::Stop,
            ]);
            let repository = bench.repo("app");
            let address = bench.start_agent_by_hand(&repository, "Test it on every browser");
            agent.event("quiet").await;
            let entry = listed(&local, "the agent", |entry| entry.reference.is_some()).await;
            let reference = entry.reference.unwrap();
            assert_eq!(reference.terminal_id, address);
            let terminal = LentTerminalRef {
                core_id: reference.core_id,
                terminal_id: reference.terminal_id,
            };

            // The agent is not a person, so it cannot lend itself.
            let click = LendTerminalRequest {
                terminal: Some(terminal.clone()),
                bot_id: bot.clone(),
                task_id: None,
                proposal_id: None,
                device_label: "Bench Mac".to_owned(),
                operation_id: "click".to_owned(),
            };
            let by_agent = json!({
                "terminal": { "coreId": terminal.core_id, "terminalId": terminal.terminal_id },
                "botId": bot,
                "operationId": "by-agent",
            });
            std::fs::write(&lend, by_agent.to_string()).unwrap();
            agent.wake();
            let refused = agent.event("ran").await;
            let output = refused["output"].as_str().unwrap();
            assert!(output.contains("Only a person can do this."), "{output}");
            agent.event("stopped").await;

            let checked: CheckLendableResponse = local
                .rpc()
                .unary(
                    tasks_methods::CHECK_LENDABLE,
                    &CheckLendableRequest {
                        terminal: Some(terminal.clone()),
                    },
                    RpcCallOptions::default(),
                )
                .await
                .unwrap();
            assert_eq!(checked.reason, None, "{checked:?}");
            assert_eq!(checked.agent_name, "Claude Code");
            assert!(checked.bots[0].model_ready, "{checked:?}");

            bench.brain_replies(
                &Reply::when("The owner lent you the terminal")
                    .call(
                        "bot_write_task",
                        json!({
                            "taskId": { "copy": r"for Task ([^:\s]+):" },
                            "title": "Test every browser",
                            "checklist": ["Safari is tested"],
                        }),
                    )
                    .say("I look after it."),
            );
            bench.brain_replies(
                &Reply::when("Which browser?")
                    .call(
                        "bot_answer_request",
                        json!({
                            "taskId": { "copy": r"on Task (\S+) waits for an answer" },
                            "requestId": { "copy": r"for the request ID (\S+)\." },
                            "reason": "The Task settles it.",
                            "option": 2,
                        }),
                    )
                    .say("Decided."),
            );
            let lent: LendTerminalResponse = local
                .rpc()
                .unary(
                    tasks_methods::LEND_TERMINAL,
                    &click,
                    RpcCallOptions::default(),
                )
                .await
                .unwrap();
            let lent = lent.task.unwrap();
            // The first message of the loan wakes the agent, which asks, and the Bot answers.
            let told = agent.event("message").await["text"].to_string();
            assert!(told.contains("Safari is tested"), "{told}");
            assert_eq!(agent.event("answered").await["label"], "Safari");
            let given = |task: &LocalTask| {
                task.lent
                    .as_ref()
                    .is_some_and(|loan| loan.giving() == RequirementsGiving::Given)
            };
            task(&local, &bot, "the Task with its agent", given).await;
            let entry = listed(&local, "the loan in Agents", |entry| entry.loan.is_some()).await;
            assert_eq!(
                entry.loan.unwrap().assignee.unwrap().target,
                Some(Target::Bot(AssigneeBot {
                    id: bot.clone(),
                    name: "Iris".to_owned()
                }))
            );

            let back: TakeBackTerminalResponse = local
                .rpc()
                .unary(
                    tasks_methods::TAKE_BACK_TERMINAL,
                    &TakeBackTerminalRequest {
                        terminal: Some(terminal),
                        operation_id: "back".to_owned(),
                    },
                    RpcCallOptions::default(),
                )
                .await
                .unwrap();
            let back = back.task.unwrap();
            assert_eq!(back.id, lent.id);
            assert_eq!(back.bot_id, "");
            assert_eq!(back.attempts[0].id, lent.attempts[0].id);
            assert_eq!(back.attempts[0].state(), TaskAttemptState::Running);
            let entry = listed(&local, "the end of the loan", |entry| entry.loan.is_none()).await;
            assert_ne!(entry.state(), AgentState::NeedsYou);
            // The terminal, its agent and the repository are as they were.
            assert_eq!(bench.terminal(&address)["state"], "live");
            assert!(repository.join("README.md").exists());
            bench.hc(&["send", &address, "Go on"]);
            assert_eq!(agent.nth_event("message", 2).await["text"], "Go on");
            let review = eventually("the owner's Review", async || {
                let inbox: sigo_protocol::bots::v1::GetBotInboxResponse = local
                    .rpc()
                    .unary(
                        tasks_methods::GET_BOT_INBOX,
                        &sigo_protocol::bots::v1::GetBotInboxRequest::default(),
                        RpcCallOptions::default(),
                    )
                    .await
                    .unwrap();
                inbox
                    .local_tasks?
                    .entries
                    .into_iter()
                    .find(|it| it.task_id == lent.id)
            })
            .await;
            assert_eq!(
                review.waits_for(),
                sigo_protocol::bots::v1::LocalTaskWait::Review
            );
            local.close();
            daemon.stop();
        },
    );
}

/// The Runtime is killed while the agent works with its files, and later the same agent goes on in a
/// second Attempt (ADR-0124).
#[test]
fn the_files_of_an_agent_outlive_a_kill_of_the_runtime_and_not_its_attempt() {
    isolated(
        the_files_of_an_agent_outlive_a_kill_of_the_runtime_and_not_its_attempt,
        async |bench| {
            let state_dir = bench.state_dir();
            let daemon = bench.start_daemon(Path::new(SIGO));
            let local = connect(&state_dir).await;
            detect_brain(&local).await;
            let bot = create_bot(&local).await;
            let mut picture = std::io::Cursor::new(Vec::new());
            image::RgbImage::new(3, 2)
                .write_to(&mut picture, image::ImageFormat::Png)
                .unwrap();
            let put = PutBotAttachmentRequest {
                bot_id: bot.clone(),
                target: Some(Put::New(NewBotAttachment {
                    conversation_id: bot.clone(),
                    operation_id: "up".to_owned(),
                    name: "shot.png".to_owned(),
                })),
                data: picture.into_inner(),
            };
            let put: PutBotAttachmentResponse = local
                .rpc()
                .unary(
                    bots_methods::PUT_BOT_ATTACHMENT,
                    &put,
                    RpcCallOptions::default(),
                )
                .await
                .unwrap();
            let picture = put.attachment.unwrap().id;
            let agent = bench.next_agent([
                Step::ReadFiles,
                Step::Quiet,
                Step::report_done("Fixed it"),
                Step::Stop,
                Step::ReadFiles,
                Step::report_done("Fixed it again"),
                Step::Stop,
            ]);
            bench.brain_replies(
                &Reply::when("the login page")
                    .call(
                        "bot_create_task",
                        json!({
                            "title": "Fix the login page",
                            "repository": bench.repo("app"),
                            "attachments": [picture],
                        }),
                    )
                    .say("On it."),
            );
            let ends = |tool: &str, more: serde_json::Value| {
                let mut args = json!({
                    "taskId": { "copy": TASK }, "attemptId": { "copy": ATTEMPT }, "checks": [],
                });
                args.as_object_mut()
                    .unwrap()
                    .extend(more.as_object().unwrap().clone());
                Reply::when("its agent reported it done").call(tool, args)
            };
            let feedback = json!({ "feedback": "The button is still gray." });
            bench.brain_replies(&ends("bot_send_back", feedback).say("Not yet."));
            bench.brain_replies(
                &ends(
                    "bot_present_result",
                    json!({ "conclusion": "The page works in Safari." }),
                )
                .say("Have a look."),
            );
            let message = SendBotMessageRequest {
                wanted_at: None,
                conversation_id: bot.clone(),
                bot_id: bot.clone(),
                text: "Fix the login page".to_owned(),
                operation_id: "op".to_owned(),
                untrusted_source: String::new(),
                attachment_ids: vec![picture],
                opens_conversation: false,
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

            let read = async |count: usize| {
                let files = agent.nth_event("read", count).await["files"].clone();
                assert_eq!(files.as_array().unwrap().len(), 1, "{files}");
                std::path::PathBuf::from(files[0]["path"].as_str().unwrap())
            };
            let first = read(1).await;
            agent.event("quiet").await;
            task(&local, &bot, "the agent at work", |task| {
                task.attempts[0].state() == TaskAttemptState::Running
            })
            .await;
            let runtime = runtime_child_pids(daemon.pid())[0];
            sigkill_pid(runtime);
            wait_for_runtime_exit(runtime).await;
            eventually("another Runtime", async || {
                (!runtime_child_pids(daemon.pid()).is_empty()).then_some(())
            })
            .await;
            assert!(first.exists());

            // Its report ends the first Attempt. The Bot sends it back, with copies of its own.
            agent.wake();
            let second = read(2).await;
            assert_ne!(first, second);
            let told = agent.event("message").await["text"].to_string();
            assert!(told.contains("earlier paths"), "{told}");
            task(&local, &bot, "r1", |task| !task.revisions.is_empty()).await;
            eventually("no copy to be left", async || {
                (!first.exists() && !second.exists() && !second.parent().unwrap().exists())
                    .then_some(())
            })
            .await;
            local.close();
            daemon.stop();
        },
    );
}
