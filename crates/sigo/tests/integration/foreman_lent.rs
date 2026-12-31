//! The words of a Bot for a lent agent, with a real `sigo daemon run`, a real `herdr-core` and the fakes of the test
//! bench. The agent was lent and not its terminal, so another conversation or a shell there gets nothing (ADR-0104).

use std::path::Path;
use std::time::Duration;

use serde_json::json;
use sigo_cli::daemon_rpc::CliDaemonClient;
use sigo_protocol::bots::v1::{
    CheckLendableRequest, CheckLendableResponse, LendTerminalRequest, LendTerminalResponse,
    LentTerminalRef, LocalTask, LocalTaskState, RequestDeliveryChangesRequest,
    RequestDeliveryChangesResponse, TaskAttemptState,
};
use sigo_protocol::chat::v1::chat_status::Phase;
use sigo_protocol::chat::v1::{ChatRefusalCode, ChatUnavailableReason};
use sigo_protocol::model_access::v1::{
    DetectCliAgentsRequest, DetectCliAgentsResponse, model_access_service::methods as model_methods,
};
use sigo_protocol::runtime::v1::{
    AttemptTerminal, AttemptTerminalServiceClient, ExamineTerminalRequest, LentAgent,
    attempt_terminal::Place,
};
use sigo_protocol::tasks::v1::tasks_service::methods as tasks_methods;
use sigo_rpc::{RpcCallOptions, StatusCode};

use crate::foreman_daemon::{
    ATTEMPT, Attempt, SIGO, TASK, as_runtime, connect, create_bot, listed, status_code, task,
};
use crate::test_bench::{Reply, Script, Step, TestBench, eventually, isolated};

/// Longer than Sigo waits for an agent that left its lent terminal.
const LOST_WITHIN: Duration = Duration::from_secs(80);

/// A terminal of the owner in which agents come and go.
struct Shell<'a> {
    bench: &'a TestBench,
    address: String,
}

impl<'a> Shell<'a> {
    fn open(bench: &'a TestBench, cwd: &Path) -> Self {
        let cwd = cwd.to_str().unwrap();
        let started = bench.hc(&[
            "--json",
            "run",
            "--bg",
            "--no-parent",
            "--cwd",
            cwd,
            "/bin/sh",
        ]);
        let started: serde_json::Value = serde_json::from_str(&started).unwrap();
        let address = started["address"].as_str().unwrap().to_owned();
        Self { bench, address }
    }

    fn types(&self, line: &str) {
        self.bench.hc(&["send", &self.address, line]);
    }

    /// Starts an agent with `steps` in it, as the owner does.
    async fn agent(&self, prompt: &str, steps: impl IntoIterator<Item = Step>) -> Script {
        let agent = self.bench.next_agent(steps);
        // The fake agent leaves the terminal as it used it, which the real one does not.
        self.types(&format!(
            r"claude '{prompt}'; stty sane; printf '\033[?2004l'"
        ));
        agent.event("started").await;
        agent
    }

    /// Waits until the shell itself takes a line again.
    async fn is_back(&self) {
        let marker = self.bench.root().join("shell-is-back");
        self.types(&format!("touch '{}'", marker.display()));
        eventually("the shell", async || marker.exists().then_some(())).await;
        std::fs::remove_file(marker).unwrap();
    }
}

fn messages(agent: &Script) -> Vec<String> {
    let events = agent.events().into_iter();
    events
        .filter(|event| event["event"] == "message")
        .map(|event| event["text"].as_str().unwrap().to_owned())
        .collect()
}

#[test]
fn a_bot_writes_to_the_lent_conversation_and_to_nothing_else_there() {
    isolated(
        a_bot_writes_to_the_lent_conversation_and_to_nothing_else_there,
        async |bench| {
            let (daemon, local) = as_runtime(&bench).await;
            create_bot(&local).await;
            let shell = Shell::open(&bench, &bench.repo("app"));
            let first = shell
                .agent(
                    "Fix the login page",
                    [Step::Stop, Step::Stop, Step::Exit(0)],
                )
                .await;
            first.event("stopped").await;
            let entry = listed(&local, "the agent", |entry| entry.reference.is_some()).await;
            let reference = entry.reference.unwrap();
            let lent = LentTerminalRef {
                core_id: reference.core_id,
                terminal_id: reference.terminal_id,
            };
            let runtime = connect(&bench.root().join("stand-in")).await;
            let service = AttemptTerminalServiceClient::new(runtime.rpc().clone());
            let conversation = async || {
                let request = ExamineTerminalRequest {
                    terminal: Some(lent.clone()),
                };
                let facts = service
                    .examine_terminal(&request, RpcCallOptions::default())
                    .await
                    .unwrap();
                (!facts.conversation_id.is_empty()).then_some(facts.conversation_id)
            };
            let in_conversation = |conversation_id: &str| Attempt {
                service: &service,
                terminal: AttemptTerminal {
                    assignee: Some(sigo_protocol::terminals::v1::LocalTaskAssignee::bot(
                        "bot-1".to_owned(),
                        "Iris".to_owned(),
                    )),
                    place: Some(Place::Lent(LentAgent {
                        terminal: Some(lent.clone()),
                        conversation_id: conversation_id.to_owned(),
                    })),
                },
            };
            let is_away = async |attempt: &Attempt<'_>| match attempt.look().await.unwrap().phase {
                Some(Phase::Unavailable(why)) => why.reason() == ChatUnavailableReason::NoAgent,
                _ => false,
            };
            let was_lent = eventually("the conversation", conversation).await;
            let attempt = in_conversation(&was_lent);
            assert!(!is_away(&attempt).await);
            assert_eq!(attempt.send("Add a test.").await, None);
            assert_eq!(first.event("message").await["text"], "Add a test.");
            // A loan that does not say what was lent reaches nobody.
            let unnamed = in_conversation("").look().await.unwrap_err();
            assert_eq!(status_code(&unnamed), StatusCode::NotFound as i32);

            // The agent leaves, and its shell stays.
            first.nth_event("stopped", 2).await;
            shell.types("Bye");
            first.event("exited").await;
            shell.is_back().await;
            let file = bench.root().join("typed-in-a-shell");
            let command = format!("touch '{}'", file.display());
            eventually("the end of the agent to be seen", async || {
                is_away(&attempt).await.then_some(())
            })
            .await;
            assert!(attempt.send(&command).await.is_some());

            // The owner starts another one there.
            let second = shell
                .agent("Something else", [Step::Stop, Step::Stop])
                .await;
            second.event("stopped").await;
            let other = eventually("another conversation", async || {
                conversation().await.filter(|now| *now != was_lent)
            })
            .await;
            assert!(is_away(&attempt).await);
            assert_eq!(attempt.send(&command).await, Some(ChatRefusalCode::Stale));
            assert_eq!(in_conversation(&other).send("Hello").await, None);
            second.event("message").await;
            assert_eq!(messages(&second), ["Hello"]);
            assert!(!file.exists(), "a shell ran the words of a Bot");
            runtime.close();
            local.close();
            daemon.stop();
        },
    );
}

/// Writes the Task of a loan down.
fn drafts() -> Reply {
    Reply::when("The owner lent you the terminal")
        .call(
            "bot_write_task",
            json!({
                "taskId": { "copy": r"for Task ([^:\s]+):" },
                "title": "Test every browser",
                "checklist": ["Safari is tested"],
            }),
        )
        .say("I look after it.")
}

/// Shows the result to the owner.
fn presents() -> Reply {
    Reply::when("its agent reported it done")
        .call(
            "bot_present_result",
            json!({ "conclusion": "The page works in Safari.",
                "taskId": { "copy": TASK },
                "attemptId": { "copy": ATTEMPT },
                "checks": [{ "item": 1, "finding": "not_verified", "note": "No browser here." }],
            }),
        )
        .say("Have a look.")
}

async fn lend(
    local: &CliDaemonClient,
    bot: &str,
    terminal: &LentTerminalRef,
    task: Option<&str>,
    click: &str,
) -> LocalTask {
    let request = LendTerminalRequest {
        terminal: Some(terminal.clone()),
        bot_id: bot.to_owned(),
        task_id: task.map(ToOwned::to_owned),
        proposal_id: None,
        device_label: "Bench Mac".to_owned(),
        operation_id: click.to_owned(),
    };
    // Core needs a moment to name the process of an agent that just started.
    let check = CheckLendableRequest {
        terminal: Some(terminal.clone()),
    };
    eventually("a terminal that can be lent", async || {
        let checked: CheckLendableResponse = local
            .rpc()
            .unary(
                tasks_methods::CHECK_LENDABLE,
                &check,
                RpcCallOptions::default(),
            )
            .await
            .unwrap();
        checked.reason.is_none().then_some(())
    })
    .await;
    let method = tasks_methods::LEND_TERMINAL;
    let lent: LendTerminalResponse = local
        .rpc()
        .unary(method, &request, RpcCallOptions::default())
        .await
        .unwrap();
    lent.task.unwrap()
}

async fn ask_for_changes(local: &CliDaemonClient, task: &LocalTask, feedback: &str) {
    let request = RequestDeliveryChangesRequest {
        task_id: task.id.clone(),
        revision: 1,
        feedback: feedback.to_owned(),
        operation_id: "changes".to_owned(),
    };
    let method = tasks_methods::REQUEST_DELIVERY_CHANGES;
    let _: RequestDeliveryChangesResponse = local
        .rpc()
        .unary(method, &request, RpcCallOptions::default())
        .await
        .unwrap();
}

/// Lends the agent in `shell`, which reports at once, and waits for the Review.
async fn until_review(
    local: &CliDaemonClient,
    bot: &str,
    shell: &Shell<'_>,
) -> (LentTerminalRef, LocalTask) {
    let entry = listed(local, "the agent", |entry| entry.reference.is_some()).await;
    let reference = entry.reference.unwrap();
    let terminal = LentTerminalRef {
        core_id: reference.core_id,
        terminal_id: reference.terminal_id,
    };
    shell.bench.brain_replies(&drafts());
    shell.bench.brain_replies(&presents());
    lend(local, bot, &terminal, None, "click").await;
    let shown = task(local, bot, "the Review", |task| {
        task.state() == LocalTaskState::NeedsYou
    })
    .await;
    (terminal, shown)
}

async fn detect(local: &CliDaemonClient) {
    // Without this nobody has looked for the brain yet, and the Bot could write no Task.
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

#[test]
fn feedback_reaches_the_lent_agent_also_after_a_restart() {
    isolated(
        feedback_reaches_the_lent_agent_also_after_a_restart,
        async |bench| {
            let daemon = bench.start_daemon(Path::new(SIGO));
            let local = connect(&bench.state_dir()).await;
            detect(&local).await;
            let bot = create_bot(&local).await;
            let shell = Shell::open(&bench, &bench.repo("app"));
            let agent = shell
                .agent(
                    "Test it on every browser",
                    [
                        // It takes several rows, and the message field is below it.
                        Step::Say("A long line. ".repeat(60)),
                        Step::Stop,
                        Step::report_done("Tested"),
                        Step::Stop,
                        Step::Stop,
                    ],
                )
                .await;
            agent.event("stopped").await;
            let (_, shown) = until_review(&local, &bot, &shell).await;
            local.close();
            daemon.stop();

            let daemon = bench.start_daemon(Path::new(SIGO));
            let local = connect(&bench.state_dir()).await;
            ask_for_changes(&local, &shown, "Cover Safari 18 too.").await;
            let told = agent.nth_event("message", 2).await["text"].to_string();
            assert!(told.contains("Cover Safari 18 too."), "{told}");
            local.close();
            daemon.stop();
        },
    );
}

/// Nobody watches the terminal while the owner looks at the result.
#[test]
fn feedback_for_a_lent_agent_that_left_goes_to_nobody_else_and_waits_for_the_next() {
    isolated(
        feedback_for_a_lent_agent_that_left_goes_to_nobody_else_and_waits_for_the_next,
        async |bench| {
            let daemon = bench.start_daemon(Path::new(SIGO));
            let local = connect(&bench.state_dir()).await;
            detect(&local).await;
            let bot = create_bot(&local).await;
            let shell = Shell::open(&bench, &bench.repo("app"));
            let agent = shell
                .agent(
                    "Test it on every browser",
                    [
                        Step::Stop,
                        Step::report_done("Tested"),
                        Step::Stop,
                        Step::Exit(0),
                    ],
                )
                .await;
            agent.event("stopped").await;
            let (terminal, shown) = until_review(&local, &bot, &shell).await;
            local.close();
            daemon.stop();

            // Sigo is away while the owner ends the agent and starts another one there.
            shell.types("Bye");
            agent.event("exited").await;
            shell.is_back().await;
            let other = shell
                .agent("Something else", [Step::Stop, Step::Stop])
                .await;
            other.event("stopped").await;

            let daemon = bench.start_daemon(Path::new(SIGO));
            let local = connect(&bench.state_dir()).await;
            bench.brain_replies(&Reply::when("it was lost").say("Your agent left."));
            ask_for_changes(&local, &shown, "Cover Safari 18 too.").await;
            let lost = tokio::time::timeout(LOST_WITHIN, async {
                loop {
                    let now = task(&local, &bot, "the Task", |_| true).await;
                    if now.attempts[1].state() == TaskAttemptState::Lost {
                        return now;
                    }
                    tokio::time::sleep(Duration::from_millis(500)).await;
                }
            })
            .await
            .expect("the Attempt is lost");
            assert_eq!(lost.attempts[1].feedback, "Cover Safari 18 too.");
            assert!(!lost.lent.as_ref().unwrap().in_use);
            assert_eq!(messages(&other), [""; 0]);

            // The owner lends what is there now, and that agent gets the feedback with the Task.
            lend(&local, &bot, &terminal, Some(&lost.id), "again").await;
            let told = other.event("message").await["text"].to_string();
            assert!(told.contains("Safari is tested"), "{told}");
            assert!(told.contains("Cover Safari 18 too."), "{told}");
            local.close();
            daemon.stop();
        },
    );
}
