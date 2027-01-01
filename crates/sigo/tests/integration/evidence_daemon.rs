//! What Sigo captures of an agent's work and how a Bot checks it, with a real `sigo daemon run`, a real `herdr-core`
//! and the fakes of the test bench.

use std::path::Path;
use std::process::Command;

use serde_json::{Value, json};
use sigo_cli::daemon_rpc::CliDaemonClient;
use sigo_protocol::bots::v1::{
    AcceptDeliveryRequest, AcceptDeliveryResponse, ChecklistCheck, ChecklistFinding,
    LocalTaskState, ReadAttemptWorkDetailRequest, ReadAttemptWorkDetailResponse,
    ReadAttemptWorkRequest, ReadAttemptWorkResponse, ReadDeliveryChangeRequest,
    ReadDeliveryChangeResponse, RequestDeliveryChangesRequest, RequestDeliveryChangesResponse,
    TaskAttempt, TaskAttemptOrigin, TaskAttemptState, checklist_check::Basis,
    delivery_evidence::Changes, local_task::Branch,
    read_delivery_change_response::Result as Change,
};
use sigo_protocol::tasks::v1::tasks_service::methods as tasks_methods;
use sigo_rpc::{RpcCallOptions, RpcError, StatusCode};

use crate::foreman_daemon::{ATTEMPT, SIGO, TASK, connect, create_bot, say, task};
use crate::test_bench::{Reply, Script, Step, eventually, isolated, token_in};

fn creates(place: &Path, named: bool) -> Reply {
    let mut arguments = json!({
        "title": "Fix the login page",
        "checklist": ["Works in Firefox", "A test covers it"],
    });
    arguments[if named { "directory" } else { "repository" }] = json!(place);
    Reply::when("the login page")
        .call("bot_create_task", arguments)
        .say("On it.")
}

fn ids(mut rest: Value) -> Value {
    rest["taskId"] = json!({ "copy": TASK });
    rest["attemptId"] = json!({ "copy": ATTEMPT });
    rest
}

/// A reply to the wake-up for a result.
fn checks() -> Reply {
    Reply::when("its agent reported it done")
}

fn text_of(called: &Value) -> String {
    let result = &called["reply"]["result"];
    result["content"][0]["text"].as_str().unwrap().to_owned()
}

async fn refusal(brain: &Script, count: usize) -> String {
    let called = brain.nth_event("called", count).await;
    assert_eq!(called["reply"]["result"]["isError"], true, "{called}");
    text_of(&called)
}

async fn patch(local: &CliDaemonClient, task: &str, attempt: &str, path: &str) -> String {
    let request = ReadDeliveryChangeRequest {
        task_id: task.to_owned(),
        attempt_id: attempt.to_owned(),
        path: path.to_owned(),
    };
    let read: ReadDeliveryChangeResponse = local
        .rpc()
        .unary(
            tasks_methods::READ_DELIVERY_CHANGE,
            &request,
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    match read.result.unwrap() {
        Change::Patch(patch) => patch,
        Change::NoPatch(why) => panic!("no patch: {why}"),
    }
}

/// What the agent of an Attempt did.
async fn work(
    local: &CliDaemonClient,
    task: &str,
    attempt: &str,
) -> Result<ReadAttemptWorkResponse, RpcError> {
    let request = ReadAttemptWorkRequest {
        task_id: task.to_owned(),
        attempt_id: attempt.to_owned(),
        before: String::new(),
        rows: 100,
    };
    let method = tasks_methods::READ_ATTEMPT_WORK;
    local
        .rpc()
        .unary(method, &request, RpcCallOptions::default())
        .await
}

/// What the agent did is read from what it wrote down, so it needs neither its terminal nor its Worktree.
async fn sees_what_it_did(local: &CliDaemonClient, task: &str, attempt: &TaskAttempt) {
    assert_eq!(attempt.work_agent, "claude-code");
    let did = work(local, task, &attempt.id).await.unwrap();
    let mut opened = Vec::new();
    for row in did.rows.iter().filter(|row| row.opens) {
        let request = ReadAttemptWorkDetailRequest {
            task_id: task.to_owned(),
            attempt_id: attempt.id.clone(),
            id: row.id.clone(),
        };
        let method = tasks_methods::READ_ATTEMPT_WORK_DETAIL;
        let read: ReadAttemptWorkDetailResponse = local
            .rpc()
            .unary(method, &request, RpcCallOptions::default())
            .await
            .unwrap();
        opened.push(format!("{read:?}"));
    }
    assert!(
        opened.concat().contains("echo 3 tests passed"),
        "{did:?} {opened:?}"
    );
    // An Attempt of another Task names nothing that can be read.
    let other = work(local, task, "another-attempt").await;
    assert!(
        matches!(&other, Err(RpcError::Status { status, .. }) if *status == StatusCode::NotFound as i32),
        "{other:?}"
    );
}

fn files(attempt: &TaskAttempt) -> Vec<&str> {
    match attempt.evidence.as_ref().unwrap().changes.as_ref().unwrap() {
        Changes::Captured(changes) => changes.files.iter().map(|it| it.path.as_str()).collect(),
        other => panic!("{other:?}"),
    }
}

fn findings(attempt: &TaskAttempt) -> Vec<ChecklistFinding> {
    let checks = &attempt.evidence.as_ref().unwrap().checks;
    checks.iter().map(ChecklistCheck::finding).collect()
}

fn git(repo: &Path, args: &[&str]) -> String {
    let ran = Command::new("git").args(args).current_dir(repo).output();
    let ran = ran.unwrap();
    assert!(ran.status.success(), "{ran:?}");
    String::from_utf8(ran.stdout).unwrap()
}

#[test]
fn a_result_is_checked_sent_back_twice_and_changed_on_request() {
    isolated(
        a_result_is_checked_sent_back_twice_and_changed_on_request,
        async |bench| {
            let daemon = bench.start_daemon(Path::new(SIGO));
            let local = connect(&bench.state_dir()).await;
            let bot = create_bot(&local).await;
            let repository = bench.repo("app");
            let checkout = git(&repository, &["status", "--porcelain=v2", "--branch"]);
            let agent = bench.next_agent([
                Step::edit("login.txt", "fixed\n"),
                // What the agent commits by itself is part of the change.
                Step::commit("Fix it"),
                Step::edit("notes.txt", "not committed\n"),
                Step::run("echo 2 tests failed; exit 1"),
                Step::report_done("Everything passes"),
                Step::Stop,
                Step::edit("login.test.txt", "a test\n"),
                Step::run("echo 2 tests passed"),
                Step::report_done("Added a test"),
                Step::Stop,
                Step::report_done("There is nothing more to do"),
                Step::Stop,
                Step::edit("login.txt", "fixed for Safari too\n"),
                Step::run("echo 3 tests passed"),
                Step::report_done("Safari works"),
                Step::Stop,
            ]);
            bench.brain_replies(&creates(&repository, false));
            let first = bench.brain_replies(
                &checks()
                    .call("bot_read_result", ids(json!({})))
                    .call("bot_read_result", ids(json!({ "file": "login.txt" })))
                    // The agent's word is no evidence, and neither is a check that failed.
                    .call(
                        "bot_present_result",
                        ids(
                            json!({ "conclusion": "The page works in Safari.", "checks": [
                            { "item": 1, "finding": "met", "note": "The agent says so." },
                        ] }),
                        ),
                    )
                    .call(
                        "bot_present_result",
                        ids(
                            json!({ "conclusion": "The page works in Safari.", "checks": [
                            { "item": 1, "finding": "met", "command": "c2" },
                        ] }),
                        ),
                    )
                    .call(
                        "bot_present_result",
                        ids(
                            json!({ "conclusion": "The page works in Safari.", "checks": [
                            { "item": 1, "finding": "met", "file": "login.txt" },
                            { "item": 2, "finding": "not_met", "note": "There is no test." },
                        ] }),
                        ),
                    )
                    .call(
                        "bot_send_back",
                        ids(json!({
                            "feedback": "Add a test for the login page.",
                            "checks": [
                                { "item": 1, "finding": "met", "file": "login.txt" },
                                { "item": 2, "finding": "not_met", "note": "There is no test." },
                            ],
                        })),
                    )
                    .say("Sent back."),
            );
            say(&local, &bot, "Fix the login page").await;
            let overview = text_of(&first.nth_event("called", 1).await);
            for part in [
                "1. Works in Firefox",
                "login.txt (added, +1 -0)",
                "notes.txt (added, +1 -0)",
                "c2 failed",
                "2 tests failed",
                "untrusted_content",
            ] {
                assert!(overview.contains(part), "{part} is not in {overview}");
            }
            assert!(!overview.contains("sgr_"), "{overview}");
            let change = text_of(&first.nth_event("called", 2).await);
            assert!(change.contains("+fixed"), "{change}");
            assert!(refusal(&first, 3).await.contains("without something"));
            assert!(refusal(&first, 4).await.contains("c2 failed"));
            assert!(refusal(&first, 5).await.contains("bot_send_back"));

            // The same terminal and the same conversation, with a new token.
            let message = agent.event("message").await;
            let message = message["text"].as_str().unwrap();
            assert!(message.contains("Add a test for the login page."));
            let old = agent.report_token().await;
            assert_ne!(token_in(message), old);
            let second = bench.brain_replies(
                &checks()
                    .call(
                        "bot_send_back",
                        ids(json!({ "feedback": "Cover Safari.", "checks": [] })),
                    )
                    .say("Once more."),
            );
            second.event("replied").await;
            let third = bench.brain_replies(
                &checks()
                    .call(
                        "bot_send_back",
                        ids(json!({ "feedback": "Again.", "checks": [] })),
                    )
                    .call(
                        "bot_present_result",
                        ids(
                            json!({ "conclusion": "The page works in Safari.", "checks": [
                            { "item": 1, "finding": "met", "file": "login.test.txt" },
                        ] }),
                        ),
                    )
                    .say("Have a look."),
            );
            assert!(
                refusal(&third, 1)
                    .await
                    .contains("already sent work back 2")
            );

            let r1 = task(&local, &bot, "r1", |task| {
                task.state() == LocalTaskState::NeedsYou
            })
            .await;
            assert_eq!(r1.attempts.len(), 3);
            assert_eq!(r1.revisions.len(), 1);
            assert_eq!(r1.revisions[0].number, 1);
            assert_eq!(r1.revisions[0].attempt_id, r1.attempts[2].id);
            assert_eq!(files(&r1.attempts[0]), ["login.txt", "notes.txt"]);
            assert_eq!(
                findings(&r1.attempts[0]),
                [ChecklistFinding::Met, ChecklistFinding::NotMet]
            );
            assert_eq!(r1.attempts[1].origin(), TaskAttemptOrigin::SentBack);
            assert_eq!(r1.attempts[1].feedback, "Add a test for the login page.");
            assert_eq!(
                findings(&r1.attempts[2]),
                [ChecklistFinding::Met, ChecklistFinding::NotVerified]
            );
            // The whole change since the start, not only what came after the last message.
            let all = ["login.test.txt", "login.txt", "notes.txt"];
            assert_eq!(files(&r1.attempts[2]), all);
            let shown = patch(&local, &r1.id, &r1.attempts[2].id, "login.txt").await;
            assert!(shown.contains("+fixed"), "{shown}");

            let request = RequestDeliveryChangesRequest {
                task_id: r1.id.clone(),
                revision: 1,
                feedback: "It must work in Safari too.".to_owned(),
                operation_id: "changes".to_owned(),
            };
            let changed = bench.brain_replies(
                &checks()
                    .call(
                        "bot_present_result",
                        ids(
                            json!({ "conclusion": "The page works in Safari.", "checks": [
                            { "item": 1, "finding": "met", "command": "c1" },
                        ] }),
                        ),
                    )
                    .say("Better now."),
            );
            let _: RequestDeliveryChangesResponse = local
                .rpc()
                .unary(
                    tasks_methods::REQUEST_DELIVERY_CHANGES,
                    &request,
                    RpcCallOptions::default(),
                )
                .await
                .unwrap();
            changed.event("replied").await;
            let r2 = task(&local, &bot, "r2", |task| task.revisions.len() == 2).await;
            let last = r2.attempts.last().unwrap();
            assert_eq!(last.origin(), TaskAttemptOrigin::ChangesRequested);
            match last.evidence.as_ref().unwrap().checks[0].basis.as_ref() {
                Some(Basis::Command(ran)) => {
                    assert_eq!(ran.command, "echo 3 tests passed");
                    assert!(ran.output.contains("3 tests passed"));
                }
                other => panic!("{other:?}"),
            }
            assert_eq!(
                agent
                    .events()
                    .iter()
                    .filter(|it| it["event"] == "started")
                    .count(),
                1
            );
            let terminals = bench.terminals();
            assert_eq!(terminals.len(), 1);
            let shown = last.bot_terminal.as_ref().unwrap();
            assert_eq!(terminals[0]["address"], shown.terminal_id);
            assert!(shown.in_use);

            let worktree = agent.event("started").await["cwd"].clone();
            let worktree = Path::new(worktree.as_str().unwrap()).to_owned();
            assert!(worktree.exists());
            let request = AcceptDeliveryRequest {
                task_id: r2.id.clone(),
                revision: 2,
                operation_id: "accept".to_owned(),
            };
            let _: AcceptDeliveryResponse = local
                .rpc()
                .unary(
                    tasks_methods::ACCEPT_DELIVERY,
                    &request,
                    RpcCallOptions::default(),
                )
                .await
                .unwrap();
            // The uncommitted result is on a branch now, so nothing needs the Worktree any more.
            let done = task(&local, &bot, "the branch of the result", |task| {
                matches!(task.branch, Some(Branch::ResultBranch(_)))
            })
            .await;
            eventually("the Worktree to go", async || {
                (!worktree.exists()).then_some(())
            })
            .await;
            sees_what_it_did(&local, &done.id, done.attempts.last().unwrap()).await;
            let Some(Branch::ResultBranch(branch)) = &done.branch else {
                panic!("{done:?}");
            };
            let accepted = format!("{branch}:login.txt");
            assert_eq!(
                git(&repository, &["show", &accepted]),
                "fixed for Safari too\n"
            );
            assert_eq!(done.result_directory, None);
            assert_eq!(done.kept_worktrees, []);
            // The accepted change can still be read, and the owner's checkout never moved.
            let shown = patch(&local, &r2.id, &last.id, "login.txt").await;
            assert!(shown.contains("+fixed for Safari too"), "{shown}");
            assert_eq!(
                git(&repository, &["status", "--porcelain=v2", "--branch"]),
                checkout
            );
            local.close();
            daemon.stop();
        },
    );
}

#[test]
fn a_quiet_agent_is_asked_once_and_then_the_bot_looks() {
    isolated(
        a_quiet_agent_is_asked_once_and_then_the_bot_looks,
        async |bench| {
            let daemon = bench.start_daemon(Path::new(SIGO));
            let local = connect(&bench.state_dir()).await;
            let bot = create_bot(&local).await;
            let folder = bench.root().join("repos/plain");
            std::fs::create_dir(&folder).unwrap();
            let agent = bench.next_agent([
                Step::Stop,
                Step::Say("I am still thinking.".to_owned()),
                Step::Stop,
                Step::run("echo looked"),
                Step::report_done("Done now"),
                Step::Stop,
            ]);
            bench.brain_replies(&creates(&folder, true));
            let looked = bench.brain_replies(
                &Reply::when("stopped again without a report").say("It is not finished."),
            );
            let asked = format!("Fix the login page in {}", folder.display());
            say(&local, &bot, &asked).await;

            let nudge = agent.event("message").await;
            let nudge = nudge["text"].as_str().unwrap();
            assert!(nudge.contains("you stopped without a report"), "{nudge}");
            assert_ne!(token_in(nudge), agent.report_token().await);
            looked.event("replied").await;
            // The Bot decided nothing, so the owner reads what the agent said last. An agent that only
            // stopped has no result, so there is no Review.
            let waiting = task(&local, &bot, "the last words", |task| {
                task.state() == LocalTaskState::NeedsYou
            })
            .await;
            let request = &waiting.agent_requests[0];
            assert_eq!(
                request.questions[0].text,
                "The agent stopped without a report. How should it go on?"
            );
            assert_eq!(request.about, "I am still thinking.");
            assert_eq!(waiting.attempts[0].state(), TaskAttemptState::Running);
            assert_eq!(
                (waiting.revisions.len(), waiting.agent_requests.len()),
                (0, 1)
            );

            bench.brain_replies(
                &checks()
                    .call(
                        "bot_present_result",
                        ids(
                            json!({ "conclusion": "The page works in Safari.", "checks": [
                            { "item": 1, "finding": "met", "command": "c1" },
                        ] }),
                        ),
                    )
                    .say("Have a look."),
            );
            let address = bench.terminals()[0]["address"].as_str().unwrap().to_owned();
            bench.hc(&["keys", &address, "G", "o", "enter"]);
            let shown = task(&local, &bot, "r1", |task| !task.revisions.is_empty()).await;
            let evidence = shown.attempts[0].evidence.as_ref().unwrap();
            assert_eq!(evidence.changes, Some(Changes::NoRepository(true)));
            let messages = agent.events();
            let messages = messages.iter().filter(|it| it["event"] == "message");
            assert_eq!(messages.count(), 2, "the agent was asked more than once");
            local.close();
            daemon.stop();
        },
    );
}
