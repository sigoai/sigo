//! Bot terminals on a real `herdr-core` (`test_bench/mod.rs`): how an Attempt starts, what its
//! agent is told and can report, and when its terminal stops.

#![cfg(unix)]

mod common;
mod test_bench;

use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Arc;
use std::time::Duration;

use common::{FakeActivity, open_state_with_brain, start_rpc};
use serde_json::Value;
use sigo_bots::{
    AttemptId, AttemptInput as Input, BotsServiceState, EventId, SupervisorCommand as Bot,
    WorkDirectory,
};
use sigo_platform::process::{Signal, signal_process};
use sigo_protocol::bots::v1::{
    AcceptDeliveryRequest, AttemptReportOutcome, BotAvatar, BotsServiceClient,
    CancelLocalTaskRequest, CreateBotRequest, DeleteBotRequest, ListLocalTasksRequest, LocalTask,
    LocalTaskState, ReportAttemptRequest, TaskAttemptFailure, TaskAttemptState, UpdateBotRequest,
};
use sigo_rpc::{RpcCallOptions, RpcError};
use sigo_tasks::{NewLocalTask, TaskAuthor, TaskDescription, TaskTitle};
use sigo_types::id::{BotId, TaskId};
use test_bench::{CoreAway, Step, TestBench, eventually, isolated};
use uuid::Uuid;

/// A Bots service on the bench, with one Bot that has one Local Task.
struct Foreman {
    state: Arc<BotsServiceState>,
    client: BotsServiceClient,
    tasks: sigo_protocol::tasks::v1::TasksServiceClient,
    bot: BotId,
    _session: sigo_channel::session::MuxSession,
    _revocation: tokio::sync::watch::Sender<bool>,
}

fn task() -> TaskId {
    "t1".parse().unwrap()
}

async fn serve(bench: &TestBench) -> Arc<BotsServiceState> {
    open_state_with_brain(
        &bench.state_dir(),
        &FakeActivity::new(),
        bench.brain_program(),
        common::SavedSocket(None),
    )
    .await
}

impl Foreman {
    async fn new(bench: &TestBench) -> Self {
        Self::with_driver(bench, "claude-code").await
    }

    async fn with_driver(bench: &TestBench, driver: &str) -> Self {
        let state = serve(bench).await;
        let (client, task_rpc, session, revocation, _dispatch) = start_rpc(&state);
        let request = CreateBotRequest {
            name: "Foreman".to_owned(),
            preset: "blank".to_owned(),
            avatar: Some(BotAvatar { seed: 5, tone: 2 }),
            agent_driver: driver.to_owned(),
            ..CreateBotRequest::default()
        };
        let created = client.create_bot(&request, RpcCallOptions::default()).await;
        let bot: BotId = created.unwrap().bot.unwrap().id.parse().unwrap();
        // Nobody plays its brain here, so it must not be woken.
        let pause = UpdateBotRequest {
            bot_id: bot.to_string(),
            action: "pause".to_owned(),
            ..UpdateBotRequest::default()
        };
        let paused = client.update_bot(&pause, RpcCallOptions::default()).await;
        paused.unwrap();
        let new = NewLocalTask {
            id: task(),
            title: TaskTitle::try_from("Fix the owner's login page").unwrap(),
            description: TaskDescription::try_from(
                "It shows $HOME instead of a name.\n\n- [ ] Safari works\n- [ ] A test covers it",
            )
            .unwrap(),
            created_by: TaskAuthor::Bot(bot.clone()),
        };
        let work = state.local_tasks().unwrap();
        let tasks = work.tasks;
        work.attempts
            .register(&task(), move |conn, now| Ok(tasks.create(conn, &new, now)?))
            .await
            .unwrap();
        Self {
            state,
            client,
            tasks: task_rpc,
            bot,
            _session: session,
            _revocation: revocation,
        }
    }

    /// Ends this service and starts another one on the same state, as a restart does.
    async fn restart(self, bench: &TestBench, between: impl FnOnce()) -> Self {
        self.stop().await;
        // Its background work ends with the token, and nothing reports that to a test.
        tokio::time::sleep(Duration::from_millis(200)).await;
        between();
        let state = serve(bench).await;
        let (client, task_rpc, session, revocation, _dispatch) = start_rpc(&state);
        Self {
            state,
            client,
            tasks: task_rpc,
            bot: self.bot,
            _session: session,
            _revocation: revocation,
        }
    }

    async fn stop(&self) {
        self.state.shutdown();
        self.state.close().await;
    }

    async fn apply(&self, input: Input) {
        let event = EventId::new(Uuid::new_v4().to_string());
        let work = self.state.local_tasks().unwrap();
        work.attempts.apply(&task(), event, input).await.unwrap();
    }

    async fn dispatch(&self, attempt: &str, directory: WorkDirectory) {
        self.apply(Input::Supervisor(Bot::Dispatch {
            attempt: AttemptId::try_from(attempt).unwrap(),
            directory,
        }))
        .await;
    }

    async fn show(&self) -> LocalTask {
        let request = ListLocalTasksRequest {
            bot_id: self.bot.to_string(),
        };
        let listed = self
            .tasks
            .list_local_tasks(&request, RpcCallOptions::default());
        listed.await.unwrap().tasks.remove(0)
    }

    async fn personal_task(&self) -> LocalTask {
        let mut tasks = self
            .tasks
            .list_local_tasks(&ListLocalTasksRequest::default(), RpcCallOptions::default())
            .await
            .unwrap()
            .tasks;
        assert_eq!(tasks.len(), 1);
        let task = tasks.remove(0);
        assert_eq!(task.bot_id, "");
        task
    }

    /// The Task once its last Attempt is in `state`.
    async fn until(&self, state: TaskAttemptState) -> LocalTask {
        eventually(&format!("an Attempt in {state:?}"), async || {
            let shown = self.show().await;
            let reached = shown.attempts.last()?.state() == state;
            reached.then_some(shown)
        })
        .await
    }

    /// The Task once its Attempt `count`, the last one, is lost with its terminal.
    async fn until_lost(&self, count: usize) -> LocalTask {
        let shown = self.until(TaskAttemptState::Lost).await;
        assert_eq!(shown.attempts.len(), count);
        let last = &shown.attempts[count - 1];
        assert_eq!(last.failure(), TaskAttemptFailure::TerminalGone);
        shown
    }

    /// The Task once it shows whether its core is reached.
    async fn until_core(&self, reached: bool) -> LocalTask {
        eventually(&format!("a core reached: {reached}"), async || {
            let shown = self.show().await;
            (shown.core_unreachable != reached).then_some(shown)
        })
        .await
    }

    /// The Bot starts the lost work again in the same directory.
    async fn restart_work(&self, attempt: &str) {
        let work = self.state.local_tasks().unwrap();
        let (_, records) = work.attempts.read(&task()).await.unwrap();
        self.apply(Input::Supervisor(Bot::Restart {
            attempt: AttemptId::try_from(attempt).unwrap(),
            directory: records.last().unwrap().directory.clone().unwrap(),
        }))
        .await;
    }

    async fn report(
        &self,
        token: &str,
        outcome: AttemptReportOutcome,
        summary: &str,
    ) -> Result<(), RpcError> {
        let request = ReportAttemptRequest {
            token: token.to_owned(),
            outcome: outcome.into(),
            summary: summary.to_owned(),
            details: None,
        };
        let reported = self
            .tasks
            .report_attempt(&request, RpcCallOptions::default());
        reported.await.map(|_| ())
    }

    async fn cancel(&self) -> LocalTask {
        let request = CancelLocalTaskRequest {
            task_id: task().to_string(),
            operation_id: "cancel".to_owned(),
        };
        let canceled = self
            .tasks
            .cancel_local_task(&request, RpcCallOptions::default());
        canceled.await.unwrap().task.unwrap()
    }

    async fn delete_bot(&self) -> Result<(), RpcError> {
        let request = DeleteBotRequest {
            bot_id: self.bot.to_string(),
        };
        let deleted = self
            .client
            .delete_bot(&request, RpcCallOptions::default())
            .await;
        deleted.map(|_| ())
    }
}

fn terminal_of(bench: &TestBench, attempt: &str) -> Value {
    let mut found = bench.terminals();
    found.retain(|terminal| terminal["labels"]["sigo.bot_attempt"] == attempt);
    assert_eq!(found.len(), 1, "terminals of {attempt}: {found:?}");
    found.remove(0)
}

async fn until_finished(bench: &TestBench, attempt: &str) {
    eventually("the terminal to stop", async || {
        (terminal_of(bench, attempt)["state"] == "finished").then_some(())
    })
    .await;
}

fn git(repo: &Path, args: &[&str]) -> String {
    let ran = Command::new("git")
        .args(args)
        .current_dir(repo)
        .output()
        .unwrap();
    assert!(ran.status.success(), "{ran:?}");
    String::from_utf8(ran.stdout).unwrap()
}

/// Everything of a checkout that its owner could see change.
fn checkout(repo: &Path) -> (String, String, String, Vec<PathBuf>) {
    let mut files: Vec<_> = std::fs::read_dir(repo)
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .collect();
    files.sort();
    (
        git(repo, &["status", "--porcelain=v2", "--branch"]),
        // Sigo keeps its snapshots under `refs/sigo`. Git before 2.42 cannot leave them out itself.
        git(repo, &["for-each-ref"])
            .lines()
            .filter(|line| !line.contains("\trefs/sigo/"))
            .collect::<Vec<_>>()
            .join("\n"),
        git(repo, &["reflog"]),
        files,
    )
}

fn code(result: Result<(), RpcError>) -> String {
    match result.unwrap_err() {
        RpcError::Status { domain_code, .. } => domain_code,
        other => panic!("{other:?}"),
    }
}

#[test]
fn an_agent_starts_in_a_new_worktree_with_the_requirements() {
    isolated(
        an_agent_starts_in_a_new_worktree_with_the_requirements,
        async |bench| {
            let foreman = Foreman::new(&bench).await;
            let repo = bench.repo("app");
            let before = checkout(&repo);
            let agent = bench.next_agent([Step::edit("fix.txt", "fixed\n"), Step::Stop]);
            foreman
                .dispatch(
                    "a1",
                    WorkDirectory::NewWorktree {
                        repository: repo.clone(),
                    },
                )
                .await;

            let started = agent.event("started").await;
            let cwd = PathBuf::from(started["cwd"].as_str().unwrap());
            let state_dir = bench.state_dir().canonicalize().unwrap();
            assert_eq!(cwd, state_dir.join("attempt-worktrees/a1/app"));
            assert_eq!(
                git(&cwd, &["rev-parse", "HEAD"]),
                git(&repo, &["rev-parse", "HEAD"])
            );

            let prompt = started["prompt"].as_str().unwrap();
            for part in [
                "Fix the owner's login page",
                "It shows $HOME instead of a name.",
                "- [ ] Safari works",
                "- [ ] A test covers it",
            ] {
                assert!(prompt.contains(part), "{part} is not in {prompt}");
            }
            assert!(!prompt.contains("only once"));
            let args = started["args"].as_array().unwrap();
            assert!(args.contains(&"--permission-mode=default".into()));
            assert!(agent.report_token().await.starts_with("sgr_"));

            agent.event("stopped").await;
            let terminal = terminal_of(&bench, "a1");
            assert_eq!(terminal["labels"]["sigo.bot"], foreman.bot.as_str());
            assert_eq!(
                foreman.until(TaskAttemptState::Running).await.state(),
                LocalTaskState::Working
            );
            assert!(cwd.join("fix.txt").exists());
            assert_eq!(checkout(&repo), before);
            foreman.stop().await;
        },
    );
}

#[test]
fn an_agent_starts_in_the_directory_the_owner_named() {
    isolated(
        an_agent_starts_in_the_directory_the_owner_named,
        async |bench| {
            let foreman = Foreman::new(&bench).await;
            let folder = bench.root().join("repos/plain");
            std::fs::create_dir(&folder).unwrap();
            let agent = bench.next_agent([Step::Stop]);
            foreman
                .dispatch("a1", WorkDirectory::Named(folder.clone()))
                .await;
            let started = agent.event("started").await;
            assert_eq!(
                Path::new(started["cwd"].as_str().unwrap()),
                folder.canonicalize().unwrap()
            );
            foreman.stop().await;
        },
    );
}

#[test]
fn a_directory_that_cannot_be_used_is_a_lost_attempt_that_says_what_to_do() {
    isolated(
        a_directory_that_cannot_be_used_is_a_lost_attempt_that_says_what_to_do,
        async |bench| {
            let mut foreman = Foreman::new(&bench).await;
            let home = PathBuf::from(std::env::var_os("HOME").unwrap());
            let empty = bench.root().join("repos/empty");
            std::fs::create_dir(&empty).unwrap();
            git(&empty, &["init", "-q"]);
            let plain = bench.root().join("repos/plain");
            std::fs::create_dir(&plain).unwrap();
            let blocked = bench.repo("blocked");
            // Git keeps its list of Worktrees here.
            std::fs::write(blocked.join(".git/worktrees"), "").unwrap();
            let before = checkout(&blocked);
            let new = |repository: &Path| WorkDirectory::NewWorktree {
                repository: repository.to_owned(),
            };

            for (directory, reason) in [
                (WorkDirectory::Named(home.clone()), "home directory"),
                (WorkDirectory::Named("app".into()), "not a full path"),
                (WorkDirectory::Named("/no/such".into()), "no directory at"),
                (new(&home), "home directory"),
                (new(&plain), "not in a Git repository"),
                (new(&empty), "no commits yet"),
                (new(&blocked), "Nothing in your checkout changed"),
            ] {
                foreman.dispatch("a1", directory.clone()).await;
                let lost = foreman.until(TaskAttemptState::Lost).await;
                let note = &lost.attempts[0].ending_note;
                assert!(note.contains(reason), "{directory:?}: {note}");
                assert!(note.contains("start the Task again") || note.contains("place to work in"));
                assert_ne!(lost.state(), LocalTaskState::Working);
                assert_eq!(bench.terminals(), Vec::<Value>::new());

                let db = bench.state_dir().join("bots.sqlite");
                foreman = foreman
                    .restart(&bench, || {
                        let db = rusqlite::Connection::open(db).unwrap();
                        db.execute_batch(
                            "DELETE FROM attempt_history; DELETE FROM attempt_terminals;
                             DELETE FROM attempt_effects;",
                        )
                        .unwrap();
                    })
                    .await;
            }
            assert_eq!(checkout(&blocked), before);
            foreman.stop().await;
        },
    );
}

#[test]
fn an_effect_that_is_handed_out_again_starts_no_second_agent() {
    isolated(
        an_effect_that_is_handed_out_again_starts_no_second_agent,
        async |bench| {
            let foreman = Foreman::new(&bench).await;
            // A second agent would find no script and fail the test.
            let agent = bench.next_agent([Step::Stop]);
            let directory = WorkDirectory::NewWorktree {
                repository: bench.repo("app"),
            };
            foreman.dispatch("a1", directory.clone()).await;
            let token = agent.report_token().await;
            foreman.until(TaskAttemptState::Running).await;

            // What the store holds when Sigo dies between the start and the note that it happened.
            let db = bench.state_dir().join("bots.sqlite");
            let foreman = foreman
                .restart(&bench, || {
                    let effect = serde_json::json!({
                        "start_terminal": { "terminal": "a1", "directory": directory, "dispatch": "assignee" }
                    });
                    let db = rusqlite::Connection::open(db).unwrap();
                    db.execute_batch(
                        "UPDATE attempt_history SET status = 'queued', started_at = NULL",
                    )
                    .unwrap();
                    db.execute(
                        "INSERT INTO attempt_effects (task_id, effect, created_at)
                         VALUES ('t1', ?1, 0)",
                        [effect.to_string()],
                    )
                    .unwrap();
                })
                .await;
            foreman.until(TaskAttemptState::Running).await;
            assert_eq!(bench.terminals().len(), 1);
            // The agent that runs still has the token that works.
            foreman
                .report(&token, AttemptReportOutcome::Done, "Fixed it")
                .await
                .unwrap();
            foreman.stop().await;
        },
    );
}

#[test]
fn an_agent_that_does_not_start_leaves_nobody_working() {
    isolated(
        an_agent_that_does_not_start_leaves_nobody_working,
        async |bench| {
            std::fs::remove_file(bench.root().join("bin/claude")).unwrap();
            let foreman = Foreman::new(&bench).await;
            foreman
                .dispatch("a1", WorkDirectory::Named(bench.repo("app")))
                .await;
            let lost = foreman.until(TaskAttemptState::Lost).await;
            let note = &lost.attempts[0].ending_note;
            assert!(note.contains("`claude` was not found"), "{note}");
            assert_ne!(lost.state(), LocalTaskState::Working);
            // The effect that tells the Bot stays until something carries it out.
            let left = foreman.state.local_tasks().unwrap();
            assert_eq!(left.attempts.tasks_with_effects().await.unwrap(), [task()]);

            bench.stub_command("claude", 3);
            foreman
                .apply(Input::Supervisor(Bot::Restart {
                    attempt: AttemptId::from_static("a2"),
                    directory: WorkDirectory::Named(bench.root().join("repos/app")),
                }))
                .await;
            let lost = eventually("the second start to fail", async || {
                Some(foreman.show().await)
                    .filter(|it| it.attempts.len() == 2 && it.attempts[1].ended_at.is_some())
            })
            .await;
            let note = &lost.attempts[1].ending_note;
            assert!(note.contains("exit code 3"), "{note}");
            foreman.stop().await;
        },
    );
}

#[test]
fn a_bot_with_another_agent_is_told_which_ones_work() {
    isolated(
        a_bot_with_another_agent_is_told_which_ones_work,
        async |bench| {
            let foreman = Foreman::with_driver(&bench, "opencode").await;
            foreman
                .dispatch("a1", WorkDirectory::Named(bench.repo("app")))
                .await;
            let lost = foreman.until(TaskAttemptState::Lost).await;
            let note = &lost.attempts[0].ending_note;
            assert!(note.contains("Claude Code or Codex"), "{note}");
            foreman.stop().await;
        },
    );
}

#[test]
fn an_agent_that_stops_does_not_end_its_attempt() {
    isolated(
        an_agent_that_stops_does_not_end_its_attempt,
        async |bench| {
            let foreman = Foreman::new(&bench).await;
            let agent = bench.next_agent([Step::Idle, Step::Stop]);
            foreman
                .dispatch("a1", WorkDirectory::Named(bench.repo("app")))
                .await;
            agent.event("stopped").await;
            foreman.until(TaskAttemptState::Running).await;
            let address = terminal_of(&bench, "a1")["address"].clone();
            let until_agent = async |state: &str| {
                eventually(state, async || {
                    (terminal_of(&bench, "a1")["status"]["state"] == state).then_some(())
                })
                .await;
            };
            until_agent("idle").await;
            let unchanged = async |foreman: &Foreman| {
                // Longer than Sigo looks at a start.
                tokio::time::sleep(Duration::from_secs(2)).await;
                let shown = foreman.show().await;
                assert_eq!(shown.attempts[0].state(), TaskAttemptState::Running);
                assert_eq!(shown.open_decisions, []);
                assert_eq!(shown.revisions, []);
            };
            unchanged(&foreman).await;

            bench.hc(&["send", address.as_str().unwrap(), "Go on"]);
            agent.nth_event("stopped", 2).await;
            until_agent("done").await;
            unchanged(&foreman).await;
            foreman.stop().await;
        },
    );
}

/// The terminal of a Bot ends with its program, and nobody can go on in it.
#[test]
fn an_attempt_is_lost_when_its_terminal_ends() {
    isolated(an_attempt_is_lost_when_its_terminal_ends, async |bench| {
        let foreman = Foreman::new(&bench).await;
        let leaves = bench.next_agent([Step::Exit(0)]);
        foreman
            .dispatch("a1", WorkDirectory::Named(bench.repo("app")))
            .await;
        leaves.event("exited").await;
        foreman.until_lost(1).await;

        // One that is killed gets no empty shell in its place.
        let killed = bench.next_agent([Step::Stop]);
        foreman.restart_work("a2").await;
        let pid = killed.event("started").await["pid"].as_u64().unwrap();
        foreman.until(TaskAttemptState::Running).await;
        signal_process(u32::try_from(pid).unwrap(), Signal::Kill).unwrap();
        let shown = foreman.until_lost(2).await;
        assert_eq!(terminal_of(&bench, "a2")["state"], "finished");
        // The Bot had its restart, so the owner is asked.
        assert_eq!(shown.open_decisions.len(), 1);
        assert_eq!(shown.revisions, []);
        foreman.stop().await;
    });
}

#[test]
fn a_terminal_that_ended_while_sigo_was_away_is_noticed() {
    isolated(
        a_terminal_that_ended_while_sigo_was_away_is_noticed,
        async |bench| {
            let foreman = Foreman::new(&bench).await;
            let agent = bench.next_agent([Step::Stop]);
            foreman
                .dispatch("a1", WorkDirectory::Named(bench.repo("app")))
                .await;
            agent.event("stopped").await;
            foreman.until(TaskAttemptState::Running).await;
            let address = terminal_of(&bench, "a1")["address"].clone();
            let foreman = foreman
                .restart(&bench, || {
                    // Core forgets it, so there is nothing left to find.
                    let address = address.as_str().unwrap();
                    bench.hc(&["kill", address]);
                    bench.hc(&["rm", address]);
                })
                .await;
            foreman.until_lost(1).await;
            foreman.stop().await;
        },
    );
}

#[test]
fn a_report_ends_the_attempt_once_and_accepting_stops_the_terminal() {
    isolated(
        a_report_ends_the_attempt_once_and_accepting_stops_the_terminal,
        async |bench| {
            let foreman = Foreman::new(&bench).await;
            let agent = bench.next_agent([Step::Stop]);
            foreman
                .dispatch("a1", WorkDirectory::Named(bench.repo("app")))
                .await;
            let token = agent.report_token().await;
            let done = AttemptReportOutcome::Done;

            assert_eq!(
                code(foreman.report("sgr_other", done, "Fixed").await),
                "attempt_report_unknown"
            );
            assert_eq!(
                code(foreman.report(&token, done, " \n").await),
                "invalid_request"
            );
            // Also before Sigo saw the agent start.
            foreman.report(&token, done, "Fixed it").await.unwrap();
            let shown = foreman.show().await;
            assert_eq!(shown.attempts[0].state(), TaskAttemptState::Delivered);
            assert_eq!(shown.revisions, [], "a report is a claim, not a result");
            for outcome in [done, AttemptReportOutcome::GaveUp] {
                assert_eq!(
                    code(foreman.report(&token, outcome, "Again").await),
                    "attempt_report_closed"
                );
            }

            foreman
                .apply(Input::Supervisor(Bot::Present {
                    result: AttemptId::from_static("a1"),
                }))
                .await;
            assert_eq!(terminal_of(&bench, "a1")["state"], "live");
            let request = AcceptDeliveryRequest {
                task_id: task().to_string(),
                revision: 1,
                operation_id: "accept".to_owned(),
            };
            let accepted = foreman
                .tasks
                .accept_delivery(&request, RpcCallOptions::default())
                .await
                .unwrap();
            assert_eq!(accepted.task.unwrap().state(), LocalTaskState::Done);
            until_finished(&bench, "a1").await;
            foreman.stop().await;
        },
    );
}

#[test]
fn an_agent_that_gives_up_says_why() {
    isolated(an_agent_that_gives_up_says_why, async |bench| {
        let foreman = Foreman::new(&bench).await;
        let agent = bench.next_agent([Step::Stop]);
        foreman
            .dispatch("a1", WorkDirectory::Named(bench.repo("app")))
            .await;
        let token = agent.report_token().await;
        foreman
            .report(&token, AttemptReportOutcome::GaveUp, "No access")
            .await
            .unwrap();
        let shown = foreman.show().await;
        assert_eq!(shown.attempts[0].state(), TaskAttemptState::GaveUp);
        assert_eq!(shown.attempts[0].ending_note, "No access");
        foreman.stop().await;
    });
}

#[test]
fn canceling_a_task_stops_its_terminal_and_closes_the_token() {
    isolated(
        canceling_a_task_stops_its_terminal_and_closes_the_token,
        async |bench| {
            let foreman = Foreman::new(&bench).await;
            let agent = bench.next_agent([Step::Quiet]);
            let by_hand = bench.next_agent([Step::Quiet]);
            foreman
                .dispatch("a1", WorkDirectory::Named(bench.repo("app")))
                .await;
            let token = agent.report_token().await;
            let address = bench.start_agent_by_hand(bench.root(), "Mine");
            by_hand.event("quiet").await;

            assert_eq!(foreman.cancel().await.state(), LocalTaskState::Canceled);
            until_finished(&bench, "a1").await;
            assert_eq!(bench.terminal(&address)["state"], "live");
            assert_eq!(
                code(
                    foreman
                        .report(&token, AttemptReportOutcome::Done, "Late")
                        .await
                ),
                "attempt_report_closed"
            );
            foreman.stop().await;
        },
    );
}

#[test]
fn a_terminal_that_an_older_sigo_started_stops_with_its_task() {
    isolated(
        a_terminal_that_an_older_sigo_started_stops_with_its_task,
        async |bench| {
            let foreman = Foreman::new(&bench).await;
            let agent = bench.next_agent([Step::Quiet]);
            foreman
                .dispatch("a1", WorkDirectory::Named(bench.repo("app")))
                .await;
            agent.event("quiet").await;
            foreman.until(TaskAttemptState::Running).await;
            let address = terminal_of(&bench, "a1")["address"].clone();
            let address = address.as_str().unwrap();
            // The labels of work from before Attempts, whose ID the Attempt kept.
            bench.hc(&["label", address, "sigo.bot_run=a1", "sigo.bot_attempt="]);

            assert_eq!(foreman.cancel().await.state(), LocalTaskState::Canceled);
            eventually("the terminal to stop", async || {
                (bench.terminal(address)["state"] == "finished").then_some(())
            })
            .await;
            foreman.stop().await;
        },
    );
}

#[test]
fn deleting_the_last_bot_while_the_core_is_away_leaves_the_terminal_running() {
    isolated(
        deleting_the_last_bot_while_the_core_is_away_leaves_the_terminal_running,
        async |bench| {
            let foreman = Foreman::new(&bench).await;
            let agent = bench.next_agent([Step::Quiet]);
            foreman
                .dispatch("a1", WorkDirectory::Named(bench.repo("app")))
                .await;
            agent.event("quiet").await;
            foreman.until(TaskAttemptState::Running).await;
            let mut away = None;
            let foreman = foreman
                .restart(&bench, || away = Some(CoreAway::new()))
                .await;
            foreman.delete_bot().await.unwrap();
            drop(away);
            let foreman = foreman.restart(&bench, || {}).await;
            let personal = foreman.personal_task().await;
            assert_eq!(personal.attempts[0].id, "a1");
            assert_eq!(personal.attempts[0].state(), TaskAttemptState::Running);
            assert_eq!(terminal_of(&bench, "a1")["state"], "live");
            assert_eq!(foreman.cancel().await.state(), LocalTaskState::Canceled);
            until_finished(&bench, "a1").await;
            foreman.stop().await;
        },
    );
}

#[test]
fn a_queued_attempt_starts_after_its_bot_is_deleted() {
    isolated(
        a_queued_attempt_starts_after_its_bot_is_deleted,
        async |bench| {
            let away = CoreAway::new();
            let foreman = Foreman::new(&bench).await;
            let agent = bench.next_agent([Step::Stop]);
            foreman
                .dispatch("a1", WorkDirectory::Named(bench.repo("app")))
                .await;
            assert_eq!(
                foreman.until_core(false).await.attempts[0].state(),
                TaskAttemptState::Queued
            );
            foreman.delete_bot().await.unwrap();
            let foreman = foreman.restart(&bench, || drop(away)).await;
            agent.event("started").await;
            let personal = foreman.personal_task().await;
            assert_eq!(personal.attempts[0].id, "a1");
            foreman.cancel().await;
            until_finished(&bench, "a1").await;
            foreman.stop().await;
        },
    );
}

#[test]
fn a_dispatch_waits_for_a_core_that_is_away() {
    isolated(a_dispatch_waits_for_a_core_that_is_away, async |bench| {
        let away = CoreAway::new();
        let foreman = Foreman::new(&bench).await;
        let agent = bench.next_agent([Step::Stop]);
        foreman
            .dispatch(
                "a1",
                WorkDirectory::NewWorktree {
                    repository: bench.repo("app"),
                },
            )
            .await;
        let shown = foreman.until_core(false).await;
        assert_eq!(shown.attempts[0].state(), TaskAttemptState::Queued);

        drop(away);
        agent.event("started").await;
        foreman.until(TaskAttemptState::Running).await;
        foreman.until_core(true).await;
        foreman.stop().await;
    });
}

#[test]
fn an_attempt_goes_on_when_its_core_comes_back() {
    isolated(an_attempt_goes_on_when_its_core_comes_back, async |bench| {
        let foreman = Foreman::new(&bench).await;
        let agent = bench.next_agent([Step::Stop]);
        foreman
            .dispatch("a1", WorkDirectory::Named(bench.repo("app")))
            .await;
        let token = agent.report_token().await;
        foreman.until(TaskAttemptState::Running).await;

        let mut away = None;
        let foreman = foreman
            .restart(&bench, || away = Some(CoreAway::new()))
            .await;
        // Out of reach proves nothing about the agent.
        let shown = foreman.until_core(false).await;
        assert_eq!(shown.attempts[0].state(), TaskAttemptState::Running);
        drop(away);
        let shown = foreman.until_core(true).await;
        assert_eq!(shown.attempts[0].state(), TaskAttemptState::Running);

        // An update of core keeps the programs, and Sigo follows them on the new connection.
        bench.hc(&["server", "restart"]);
        tokio::time::sleep(Duration::from_secs(2)).await;
        let shown = foreman.until_core(true).await;
        assert_eq!(shown.attempts[0].state(), TaskAttemptState::Running);
        foreman
            .report(&token, AttemptReportOutcome::GaveUp, "No access")
            .await
            .unwrap();
        foreman.until(TaskAttemptState::GaveUp).await;
        foreman.stop().await;
    });
}

/// Core ends every program when it is stopped.
#[test]
fn an_attempt_is_lost_when_its_core_was_stopped() {
    isolated(
        an_attempt_is_lost_when_its_core_was_stopped,
        async |bench| {
            let foreman = Foreman::new(&bench).await;
            let agent = bench.next_agent([Step::Stop]);
            foreman
                .dispatch("a1", WorkDirectory::Named(bench.repo("app")))
                .await;
            agent.event("stopped").await;
            foreman.until(TaskAttemptState::Running).await;
            bench.hc(&["server", "stop"]);
            bench.hc(&["server", "start"]);
            foreman.until_lost(1).await;
            foreman.stop().await;
        },
    );
}
