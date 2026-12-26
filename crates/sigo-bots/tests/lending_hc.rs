//! A person lends the terminal of a running agent to a Bot and takes it back (ADR-0104). The Bot brain
//! is the one of the test bench; the test itself plays the Host daemon and the agent.

#![cfg(unix)]

mod common;
mod test_bench;

use std::sync::{Arc, Mutex};
use std::time::Duration;

use common::{open_state_with_terminals, start_rpc};
use serde_json::{Value, json};
use sigo_bots::{
    AttemptTerminalsPort, BotsServiceState, Patience, TerminalCallError, TerminalCallFuture,
};
use sigo_protocol::bots::v1::{
    AgentPermissionMode, AgentRequestState, BotAvatar, BotsServiceClient, CancelLocalTaskRequest,
    CannotLendReason, CheckLendableRequest, CheckLendableResponse, CreateBotRequest,
    DismissLendProposalRequest, EditLocalTaskRequest, LendProposal, LendProposalState,
    LendTerminalRequest, LentTerminalRef, ListLocalTasksRequest, ListLocalTasksResponse, LocalTask,
    LocalTaskState, RequirementsGiving as Giving, SendBotMessageRequest, TakeBackTerminalRequest,
    TaskAttemptState,
};
use sigo_protocol::chat::v1::chat_status::Phase;
use sigo_protocol::chat::v1::{
    ChatAnswered, ChatAsking, ChatIdle, ChatLimitGroup, ChatLimitWindow, ChatLimits, ChatOption,
    ChatQuestion, ChatQuestionAnswer, ChatRequest, ChatRequestKind, ChatStatus, ChatWorking,
};
use sigo_protocol::runtime::v1::{
    AgentTerminal, AttemptRecord, AttemptTerminal, ExamineTerminalResponse,
};
use sigo_rpc::{RpcCallOptions, RpcError};
use sigo_types::time::{Clock, FakeClock};
use test_bench::{Reply, TestBench, eventually, isolated};
use tokio::sync::{mpsc, watch};

/// The terminals of the owner. Only the one with the ID `term` has a conversation that a test plays.
struct Desk {
    status: watch::Sender<ChatStatus>,
    /// What was typed there, by a person or by Sigo.
    said: Mutex<Vec<String>>,
    /// The options of the answers that Sigo pressed.
    pressed: Mutex<Vec<Vec<String>>>,
    /// The terminals that Sigo named, to see that it knows a Lent one by its address only.
    named: Mutex<Vec<AttemptTerminal>>,
    /// The reason that the Host daemon has against a loan.
    reason: Mutex<Option<CannotLendReason>>,
    ended: watch::Sender<bool>,
}

impl Desk {
    fn new() -> Arc<Self> {
        Arc::new(Self {
            status: watch::Sender::new(ChatStatus::default()),
            said: Mutex::new(vec!["Add a dark mode, and test it on Safari.".to_owned()]),
            pressed: Mutex::default(),
            named: Mutex::default(),
            reason: Mutex::default(),
            ended: watch::Sender::new(false),
        })
    }

    fn phase(&self, phase: Phase) {
        self.status.send_replace(ChatStatus {
            phase: Some(phase),
            ..ChatStatus::default()
        });
    }

    fn works(&self) {
        self.phase(Phase::Working(ChatWorking::default()));
    }

    fn waits(&self, unsent_text: bool) {
        self.phase(Phase::Idle(ChatIdle {
            unsent_text,
            ..ChatIdle::default()
        }));
    }

    /// It stopped at its own limit, which resets at `resets_at`.
    fn at_limit(&self, resets_at: i64, unsent_text: bool) {
        let window = ChatLimitWindow {
            used_percent: Some(100),
            resets_at,
            ..ChatLimitWindow::default()
        };
        self.status.send_replace(ChatStatus {
            phase: Some(Phase::Idle(ChatIdle {
                unsent_text,
                ..ChatIdle::default()
            })),
            limits: Some(ChatLimits {
                groups: vec![ChatLimitGroup {
                    windows: vec![window],
                    ..ChatLimitGroup::default()
                }],
                used_up: true,
                own: true,
                ..ChatLimits::default()
            }),
            ..ChatStatus::default()
        });
    }

    fn asks(&self, id: &str, text: &str) {
        let options = ["Red", "Blue"]
            .iter()
            .zip(1..)
            .map(|(label, id)| ChatOption {
                id: id.to_string(),
                label: (*label).to_owned(),
                description: String::new(),
            });
        let request = ChatRequest {
            id: id.to_owned(),
            kind: ChatRequestKind::Question.into(),
            questions: vec![ChatQuestion {
                id: "1".to_owned(),
                text: text.to_owned(),
                several: false,
                options: options.collect(),
                own_words: true,
            }],
            ..ChatRequest::default()
        };
        self.phase(Phase::Asking(ChatAsking {
            request: Some(request),
        }));
    }

    /// What Sigo typed after the words of the owner.
    fn sent(&self) -> Vec<String> {
        self.said.lock().unwrap().iter().skip(1).cloned().collect()
    }

    fn reach(&self, terminal: AttemptTerminal) -> Result<(), TerminalCallError> {
        self.named.lock().unwrap().push(terminal);
        if *self.ended.borrow() {
            return Err(TerminalCallError::Gone);
        }
        Ok(())
    }

    fn facts(title: &str, reason: Option<CannotLendReason>) -> ExamineTerminalResponse {
        ExamineTerminalResponse {
            reason: reason.map(Into::into),
            title: title.to_owned(),
            agent_name: "Claude Code".to_owned(),
            directory: String::new(),
            machine_name: String::new(),
            permission_mode: AgentPermissionMode::DoesNotAsk.into(),
        }
    }
}

impl AttemptTerminalsPort for Desk {
    fn watch(
        &self,
        terminal: AttemptTerminal,
    ) -> TerminalCallFuture<'_, mpsc::Receiver<ChatStatus>> {
        let reached = self.reach(terminal);
        let mut status = self.status.subscribe();
        status.mark_changed();
        let mut ended = self.ended.subscribe();
        let (to, statuses) = mpsc::channel(8);
        tokio::spawn(async move {
            loop {
                tokio::select! {
                    _ = ended.changed() => return,
                    changed = status.changed() => {
                        let now = status.borrow_and_update().clone();
                        if changed.is_err() || to.send(now).await.is_err() {
                            return;
                        }
                    }
                }
            }
        });
        Box::pin(async { reached.map(|()| statuses) })
    }

    fn look(&self, terminal: AttemptTerminal) -> TerminalCallFuture<'_, ChatStatus> {
        let status = self.reach(terminal).map(|()| self.status.borrow().clone());
        Box::pin(async { status })
    }

    fn record(&self, terminal: AttemptTerminal, _: i64) -> TerminalCallFuture<'_, AttemptRecord> {
        let record = self.reach(terminal).map(|()| AttemptRecord {
            messages: self.said.lock().unwrap().clone(),
            last_words: "The colors are done.".to_owned(),
            ..AttemptRecord::default()
        });
        Box::pin(async { record })
    }

    fn send(
        &self,
        terminal: AttemptTerminal,
        _: String,
        text: String,
    ) -> TerminalCallFuture<'_, ()> {
        let sent = self.reach(terminal);
        if sent.is_ok() {
            self.said.lock().unwrap().push(text);
            // An agent that gets a message takes it up.
            self.works();
        }
        Box::pin(async { sent })
    }

    fn answer(
        &self,
        terminal: AttemptTerminal,
        request_id: String,
        answers: Vec<ChatQuestionAnswer>,
    ) -> TerminalCallFuture<'_, ()> {
        let device = terminal.bot_name.clone();
        let reached = self.reach(terminal);
        let options = answers.into_iter().flat_map(|answer| answer.option_ids);
        self.pressed.lock().unwrap().push(options.collect());
        self.status.send_replace(ChatStatus {
            phase: Some(Phase::Working(ChatWorking::default())),
            answered: Some(ChatAnswered {
                request_id,
                device,
                ..ChatAnswered::default()
            }),
            ..ChatStatus::default()
        });
        Box::pin(async { reached })
    }

    fn examine(&self, _: LentTerminalRef) -> TerminalCallFuture<'_, ExamineTerminalResponse> {
        let facts = Self::facts("Dark mode", *self.reason.lock().unwrap());
        Box::pin(async { Ok(facts) })
    }

    fn agents(&self) -> TerminalCallFuture<'_, Vec<AgentTerminal>> {
        let agent = |id: &str, facts| AgentTerminal {
            terminal: Some(terminal(id)),
            facts: Some(facts),
        };
        let away = ExamineTerminalResponse {
            machine_name: "build-box".to_owned(),
            ..Self::facts("Metrics API", Some(CannotLendReason::RemoteMachine))
        };
        let agents = vec![
            agent("term", Self::facts("Dark mode", None)),
            agent("far", away),
        ];
        Box::pin(async { Ok(agents) })
    }
}

fn terminal(id: &str) -> LentTerminalRef {
    LentTerminalRef {
        core_id: "core".to_owned(),
        terminal_id: id.to_owned(),
    }
}

fn options() -> RpcCallOptions {
    RpcCallOptions::default()
}

fn code(error: RpcError) -> String {
    match error {
        RpcError::Status { domain_code, .. } => domain_code,
        other => panic!("expected a status, got {other:?}"),
    }
}

/// Long enough for a second message or a second turn to show up.
async fn settle() {
    tokio::time::sleep(Duration::from_millis(1500)).await;
}

/// Writes the Task that the prompt names.
fn drafts() -> Reply {
    Reply::when("The owner lent you the terminal")
        .call(
            "bot_write_task",
            json!({
                "taskId": { "copy": r"for Task ([^:\s]+):" },
                "title": "Add a dark mode",
                "description": "The settings page has a switch.",
                "checklist": ["It is tested on Safari"],
            }),
        )
        .say("I look after the dark mode.")
}

struct Office {
    state: Arc<BotsServiceState>,
    client: BotsServiceClient,
    bot: String,
    desk: Arc<Desk>,
    clock: Arc<FakeClock>,
    _session: sigo_channel::session::MuxSession,
    _revocation: watch::Sender<bool>,
}

impl Office {
    async fn open(bench: &TestBench) -> Self {
        Self::open_with(bench, Patience::default()).await
    }

    async fn open_with(bench: &TestBench, patience: Patience) -> Self {
        let desk = Desk::new();
        let clock: Arc<FakeClock> = common::clock();
        let state = open_state_with_terminals(
            &bench.state_dir(),
            bench.brain_program(),
            Arc::<Desk>::clone(&desk),
            Arc::clone(&clock),
            patience,
        );
        let (client, session, revocation, _dispatch) = start_rpc(&state);
        let request = CreateBotRequest {
            name: "Iris".to_owned(),
            preset: "blank".to_owned(),
            avatar: Some(BotAvatar { seed: 5, tone: 2 }),
            agent_driver: "claude-code".to_owned(),
            ..CreateBotRequest::default()
        };
        let created = client.create_bot(&request, options()).await.unwrap();
        Self {
            state,
            client,
            bot: created.bot.unwrap().id,
            desk,
            clock,
            _session: session,
            _revocation: revocation,
        }
    }

    fn click(&self, operation: &str) -> LendTerminalRequest {
        LendTerminalRequest {
            terminal: Some(terminal("term")),
            bot_id: self.bot.clone(),
            task_id: None,
            proposal_id: None,
            device_label: "iPhone".to_owned(),
            operation_id: operation.to_owned(),
        }
    }

    async fn lend(&self, request: &LendTerminalRequest) -> Result<LocalTask, RpcError> {
        let lent = self.client.lend_terminal(request, options()).await;
        lent.map(|response| response.task.unwrap())
    }

    async fn take_back(&self, operation: &str) -> Option<LocalTask> {
        let request = TakeBackTerminalRequest {
            terminal: Some(terminal("term")),
            operation_id: operation.to_owned(),
        };
        let taken = self.client.take_back_terminal(&request, options()).await;
        taken.unwrap().task
    }

    async fn check(&self) -> CheckLendableResponse {
        let request = CheckLendableRequest {
            terminal: Some(terminal("term")),
        };
        let checked = self.client.check_lendable(&request, options()).await;
        checked.unwrap()
    }

    async fn list(&self) -> ListLocalTasksResponse {
        let request = ListLocalTasksRequest {
            bot_id: self.bot.clone(),
        };
        let listed = self.client.list_local_tasks(&request, options()).await;
        listed.unwrap()
    }

    async fn task(&self, id: &str) -> LocalTask {
        let tasks = self.list().await.tasks;
        tasks.into_iter().find(|task| task.id == id).unwrap()
    }

    async fn until_attempt(&self, id: &str, state: TaskAttemptState) {
        eventually(&format!("an Attempt in {state:?}"), async || {
            (self.task(id).await.attempts[0].state() == state).then_some(())
        })
        .await;
    }

    async fn giving(&self, id: &str, giving: Giving) -> LocalTask {
        eventually(&format!("the Task to be {giving:?}"), async || {
            let task = self.task(id).await;
            (task.lent.as_ref()?.giving() == giving).then_some(task)
        })
        .await
    }

    async fn says(&self, text: &str) {
        let request = SendBotMessageRequest {
            bot_id: self.bot.clone(),
            text: text.to_owned(),
            operation_id: format!("op-{text}"),
            untrusted_source: String::new(),
        };
        let sent = self.client.send_bot_message(&request, options()).await;
        sent.unwrap();
    }

    fn stop(&self) {
        self.state.shutdown();
        self.state.close();
    }
}

#[test]
fn the_agent_gets_its_task_at_the_next_empty_field() {
    isolated(
        the_agent_gets_its_task_at_the_next_empty_field,
        async |bench| {
            let office = Office::open(&bench).await;
            office.desk.works();
            let brain = bench.brain_replies(&drafts());
            let lent = office.lend(&office.click("click")).await.unwrap();
            let loan = lent.lent.clone().unwrap();
            assert_eq!(loan.giving(), Giving::Drafting);
            assert_eq!((loan.lent_on.as_str(), loan.in_use), ("iPhone", true));
            assert_eq!(loan.terminal_title, "Dark mode");

            // The Bot takes the Task from what the owner wrote there.
            let prompt = brain.event("prompted").await["prompt"].to_string();
            assert!(prompt.contains("test it on Safari"), "{prompt}");
            assert!(prompt.contains("The colors are done."), "{prompt}");
            let task = office.giving(&lent.id, Giving::WaitsForAgent).await;
            assert_eq!(task.title, "Add a dark mode");
            assert_eq!(task.checklist, ["It is tested on Safari"]);
            assert_eq!(task.state(), LocalTaskState::Working);

            // It is not interrupted, and words that somebody typed there stay.
            settle().await;
            office.desk.waits(true);
            office.giving(&lent.id, Giving::WaitsForField).await;
            settle().await;
            assert_eq!(office.desk.sent(), [""; 0]);

            office.desk.waits(false);
            let task = office.giving(&lent.id, Giving::Given).await;
            assert!(task.lent.unwrap().given_at.is_some());
            let sent = office.desk.sent();
            let [text] = sent.as_slice() else {
                panic!("{sent:?}")
            };
            for part in [
                "Add a dark mode",
                "- [ ] It is tested on Safari",
                "finished already",
                "report",
            ] {
                assert!(text.contains(part), "{text}");
            }
            // Every call named the terminal by its address, never by a label.
            let named = office.desk.named.lock().unwrap().clone();
            assert_ne!(named.len(), 0, "no call reached the terminal");
            assert!(
                named
                    .iter()
                    .all(|it| it.lent == Some(terminal("term")) && it.attempt_id.is_empty()),
                "{named:?}"
            );
            office.stop();
        },
    );
}

#[test]
fn an_edited_task_is_given_again() {
    isolated(an_edited_task_is_given_again, async |bench| {
        let office = Office::open(&bench).await;
        office.desk.waits(false);
        bench.brain_replies(&drafts());
        let lent = office.lend(&office.click("click")).await.unwrap();
        let task = office.giving(&lent.id, Giving::Given).await;
        office.desk.works();
        let edit = EditLocalTaskRequest {
            task_id: task.id,
            requirements_version: task.requirements_version,
            title: "Add a dark mode".to_owned(),
            description: "- [ ] It is tested on Chrome".to_owned(),
        };
        let edited = office.client.edit_local_task(&edit, options()).await;
        edited.unwrap();
        office.giving(&lent.id, Giving::WaitsForAgent).await;
        settle().await;
        assert_eq!(office.desk.sent().len(), 1);

        office.desk.waits(false);
        office.giving(&lent.id, Giving::Given).await;
        settle().await;
        let sent = office.desk.sent();
        assert_eq!(sent.len(), 2, "{sent:?}");
        assert!(sent[1].contains("It is tested on Chrome"), "{}", sent[1]);
        office.stop();
    });
}

#[test]
fn a_bot_answers_in_a_lent_terminal_until_it_is_taken_back() {
    isolated(
        a_bot_answers_in_a_lent_terminal_until_it_is_taken_back,
        async |bench| {
            let office = Office::open(&bench).await;
            // It asks already when it is lent.
            office.desk.asks("q1", "Which color?");
            bench.brain_replies(&drafts());
            bench.brain_replies(
                &Reply::when("Which color?")
                    .call(
                        "bot_answer_request",
                        json!({
                            "taskId": { "copy": r"on Task (\S+) waits for an answer" },
                            "requestId": { "copy": r"for the request ID (\S+)\." },
                            "option": 2,
                        }),
                    )
                    .say("Decided."),
            );
            let lent = office.lend(&office.click("click")).await.unwrap();
            eventually("the answer", async || {
                office.desk.pressed.lock().unwrap().first().cloned()
            })
            .await;
            assert_eq!(*office.desk.pressed.lock().unwrap(), [["2"]]);
            let loans = office.state.terminal_loans().unwrap();
            assert_eq!(loans.len(), 1);
            assert_eq!(
                (loans[0].bot_name.as_str(), loans[0].bot_answers),
                ("Iris", true)
            );

            // The words of a person there are no taking back.
            office.desk.said.lock().unwrap().push("Go on.".to_owned());
            office.desk.works();
            settle().await;
            assert!(office.task(&lent.id).await.lent.unwrap().in_use);
            let typed = office.desk.sent().len();

            let back = office.take_back("back").await.unwrap();
            assert_eq!(back.id, lent.id);
            assert!(!back.lent.unwrap().in_use);
            assert_eq!(back.attempts[0].state(), TaskAttemptState::Canceled);
            assert_eq!(office.state.terminal_loans().unwrap(), []);
            // No reply of the brain is scripted for what the agent asks or does now.
            office.desk.asks("q2", "Which size?");
            settle().await;
            office.desk.waits(false);
            settle().await;
            assert_eq!(office.desk.sent().len(), typed);
            assert_eq!(office.desk.pressed.lock().unwrap().len(), 1);
            // The same click again, and one after it, find nothing to do.
            assert_eq!(office.take_back("back").await.unwrap().id, lent.id);
            assert_eq!(office.take_back("again").await, None);

            // Its Task goes on when the owner lends the terminal for it again.
            let again = LendTerminalRequest {
                task_id: Some(lent.id.clone()),
                ..office.click("lend again")
            };
            let again = office.lend(&again).await.unwrap();
            assert_eq!(again.id, lent.id);
            assert!(again.lent.unwrap().in_use);
            office.stop();
        },
    );
}

#[test]
fn a_repeated_click_lends_once_and_a_refusal_leaves_nothing() {
    isolated(
        a_repeated_click_lends_once_and_a_refusal_leaves_nothing,
        async |bench| {
            let office = Office::open(&bench).await;
            office.desk.works();
            for reason in [
                CannotLendReason::NoConversation,
                CannotLendReason::ConversationUnknown,
                CannotLendReason::AgentTooNew,
                CannotLendReason::RemoteMachine,
                CannotLendReason::StartedByBot,
                CannotLendReason::NoAgent,
            ] {
                *office.desk.reason.lock().unwrap() = Some(reason);
                assert_eq!(office.check().await.reason(), reason);
                let click = office.click(&format!("{reason:?}"));
                office.lend(&click).await.unwrap_err();
                assert_eq!(office.list().await.tasks, [], "{reason:?} left a Task");
            }
            *office.desk.reason.lock().unwrap() = None;
            let known = office.check().await;
            assert_eq!(known.reason, None);
            assert_eq!(known.permission_mode(), AgentPermissionMode::DoesNotAsk);
            assert!(known.bots[0].model_ready);

            bench.brain_replies(&drafts());
            let lent = office.lend(&office.click("click")).await.unwrap();
            let again = office.lend(&office.click("click")).await.unwrap();
            assert_eq!(again.id, lent.id);
            let known = office.check().await;
            assert_eq!(known.reason(), CannotLendReason::AlreadyLent);
            let loan = known.loan.unwrap();
            assert_eq!(
                (loan.bot_name.as_str(), loan.lent_on.as_str()),
                ("Iris", "iPhone")
            );
            office.lend(&office.click("another")).await.unwrap_err();
            assert_eq!(office.list().await.tasks.len(), 1);

            let nobody = LendTerminalRequest {
                bot_id: "bot_nobody".to_owned(),
                ..office.click("nobody")
            };
            assert_eq!(
                code(office.lend(&nobody).await.unwrap_err()),
                "bot_not_found"
            );
            office.stop();
        },
    );
}

#[test]
fn without_a_ready_model_the_task_keeps_plain_words() {
    isolated(
        without_a_ready_model_the_task_keeps_plain_words,
        async |bench| {
            let office = Office::open(&bench).await;
            office.desk.waits(false);
            std::fs::remove_file(bench.brain_program()).unwrap();
            assert!(!office.check().await.bots[0].model_ready);
            let lent = office.lend(&office.click("click")).await.unwrap();
            let task = office.giving(&lent.id, Giving::Given).await;
            assert_eq!(task.title, "Look after Dark mode");
            assert!(office.desk.sent()[0].contains("Finish what you were asked to do"));

            // What it asks goes to the owner at once.
            office.desk.asks("q1", "Which color?");
            eventually("the request", async || {
                let request = office.task(&lent.id).await.agent_requests.pop()?;
                (request.state() == AgentRequestState::WaitsForOwner).then_some(())
            })
            .await;
            assert!(office.state.terminal_loans().unwrap()[0].asks_person);
            office.stop();
        },
    );
}

#[test]
fn a_canceled_task_returns_the_terminal_and_an_ended_one_is_lost() {
    isolated(
        a_canceled_task_returns_the_terminal_and_an_ended_one_is_lost,
        async |bench| {
            let office = Office::open(&bench).await;
            office.desk.works();
            bench.brain_replies(&drafts());
            let first = office.lend(&office.click("one")).await.unwrap();
            office.giving(&first.id, Giving::WaitsForAgent).await;
            let cancel = CancelLocalTaskRequest {
                task_id: first.id.clone(),
                operation_id: "cancel".to_owned(),
            };
            let canceled = office.client.cancel_local_task(&cancel, options()).await;
            assert!(!canceled.unwrap().task.unwrap().lent.unwrap().in_use);
            assert_eq!(office.state.terminal_loans().unwrap(), []);

            // It can be lent again at once, here for a new Task.
            bench.brain_replies(&drafts());
            let second = office.lend(&office.click("two")).await.unwrap();
            assert_ne!(second.id, first.id);
            office.giving(&second.id, Giving::WaitsForAgent).await;
            let brain = bench.brain_replies(&Reply::when("it was lost").say("It ended."));
            office.desk.ended.send_replace(true);
            brain.event("prompted").await;
            let task = office.task(&second.id).await;
            assert_eq!(task.attempts[0].state(), TaskAttemptState::Lost);
            assert!(!task.lent.unwrap().in_use);
            assert_eq!(office.desk.sent(), [""; 0]);
            office.stop();
        },
    );
}

/// Looks at the clock all the time and asks a quiet agent soon.
fn hasty() -> Patience {
    Patience {
        quiet_after: Duration::from_millis(100),
        look_every: Duration::from_millis(50),
        ..Patience::default()
    }
}

#[test]
fn a_lent_agent_goes_on_after_its_limit_and_unsent_words_stay() {
    isolated(
        a_lent_agent_goes_on_after_its_limit_and_unsent_words_stay,
        async |bench| {
            let office = Office::open_with(&bench, hasty()).await;
            office.desk.works();
            bench.brain_replies(&drafts());
            let lent = office.lend(&office.click("click")).await.unwrap();
            office.giving(&lent.id, Giving::WaitsForAgent).await;
            office.desk.waits(false);
            office.giving(&lent.id, Giving::Given).await;
            let typed = office.desk.sent().len();

            // A Bot turn would find no script here and fail the test.
            let hour = Duration::from_hours(1);
            let resets_at = office.clock.now().0 + 3_600_000;
            office.desk.at_limit(resets_at, false);
            office
                .until_attempt(&lent.id, TaskAttemptState::WaitingForLimit)
                .await;
            settle().await;
            assert_eq!(office.desk.sent().len(), typed);

            // The owner began to write meanwhile.
            office.desk.at_limit(resets_at, true);
            office.clock.advance(hour);
            office
                .until_attempt(&lent.id, TaskAttemptState::Running)
                .await;
            settle().await;
            assert_eq!(office.desk.sent().len(), typed);

            office.desk.waits(false);
            let sent = eventually("the message to go on", async || {
                office.desk.sent().get(typed).cloned()
            })
            .await;
            assert!(sent.contains("your usage limit has reset"), "{sent}");
            settle().await;
            assert_eq!(office.desk.sent().len(), typed + 1);
            office.stop();
        },
    );
}

#[test]
fn a_terminal_taken_back_at_the_limit_gets_no_message_at_the_reset() {
    isolated(
        a_terminal_taken_back_at_the_limit_gets_no_message_at_the_reset,
        async |bench| {
            let office = Office::open_with(&bench, hasty()).await;
            office.desk.works();
            bench.brain_replies(&drafts());
            let lent = office.lend(&office.click("click")).await.unwrap();
            office.giving(&lent.id, Giving::WaitsForAgent).await;
            office.desk.waits(false);
            office.giving(&lent.id, Giving::Given).await;
            let typed = office.desk.sent().len();
            let resets_at = office.clock.now().0 + 3_600_000;
            office.desk.at_limit(resets_at, false);
            office
                .until_attempt(&lent.id, TaskAttemptState::WaitingForLimit)
                .await;

            let back = office.take_back("back").await.unwrap();
            assert_eq!(back.attempts[0].state(), TaskAttemptState::Canceled);
            office.clock.advance(Duration::from_hours(1));
            settle().await;
            assert_eq!(office.desk.sent().len(), typed);
            office.stop();
        },
    );
}

#[test]
fn a_lent_agent_is_looked_at_only_when_it_changes() {
    isolated(
        a_lent_agent_is_looked_at_only_when_it_changes,
        async |bench| {
            let office = Office::open_with(&bench, hasty()).await;
            office.desk.works();
            bench.brain_replies(&drafts());
            let lent = office.lend(&office.click("click")).await.unwrap();
            office.giving(&lent.id, Giving::WaitsForAgent).await;
            office.desk.waits(false);
            office.giving(&lent.id, Giving::Given).await;
            let calls = || office.desk.named.lock().unwrap().len();

            settle().await;
            let working = calls();

            office.desk.waits(false);
            settle().await;
            let resting = calls();
            assert!(resting > working, "nobody read the turn that ended");
            settle().await;
            assert_eq!(calls(), resting, "something looked without a change");
            office.stop();
        },
    );
}

#[test]
fn a_lent_agent_without_progress_is_reported_and_not_stopped() {
    isolated(
        a_lent_agent_without_progress_is_reported_and_not_stopped,
        async |bench| {
            let patience = Patience {
                still_after: Duration::from_millis(100),
                ..hasty()
            };
            let office = Office::open_with(&bench, patience).await;
            bench.brain_replies(&drafts());
            let woken = bench.brain_replies(
                &Reply::when("has seen no progress for a long time").say("It seems stuck."),
            );
            office.desk.works();
            let lent = office.lend(&office.click("click")).await.unwrap();
            let prompt = woken.event("prompted").await["prompt"].to_string();
            assert!(prompt.contains("you cannot stop its agent"), "{prompt}");
            assert!(!prompt.contains("bot_stop_task"), "{prompt}");
            settle().await;
            assert!(office.task(&lent.id).await.lent.unwrap().in_use);
            assert_eq!(office.desk.sent(), [""; 0]);
            office.stop();
        },
    );
}

fn proposes(when: &str, terminals: &Value) -> Reply {
    Reply::when(when)
        .call("bot_read_terminals", json!({}))
        .call("bot_propose_terminals", json!({ "terminals": terminals }))
        .say("Choose one.")
}

#[test]
fn a_bot_only_proposes_and_the_owner_lends() {
    isolated(a_bot_only_proposes_and_the_owner_lends, async |bench| {
        let office = Office::open(&bench).await;
        office.desk.works();
        let brain = bench.brain_replies(&proposes(
            "Look after an agent",
            &json!(["core:term", "core:far"]),
        ));
        office.says("Look after an agent").await;
        let read = brain.event("called").await["reply"].to_string();
        assert!(read.contains("Terminal core:term"), "{read}");
        assert!(read.contains("cannot be lent"), "{read}");
        let open = proposal(&office, LendProposalState::Open).await;
        assert_eq!(open.candidates.len(), 1);
        assert_eq!(open.candidates[0].title, "Dark mode");
        assert_eq!(open.remote[0].machine_name, "build-box");
        // Nothing is lent by it.
        assert_eq!(office.list().await.tasks, []);
        assert_eq!(office.state.terminal_loans().unwrap(), []);

        let dismiss = DismissLendProposalRequest {
            bot_id: office.bot.clone(),
            proposal_id: open.id,
        };
        let dismissed = office.client.dismiss_lend_proposal(&dismiss, options());
        dismissed.await.unwrap();
        assert_eq!(office.list().await.lend_proposals, []);

        bench.brain_replies(&proposes("Show me again", &json!(["core:term"])));
        office.says("Show me again").await;
        let open = proposal(&office, LendProposalState::Open).await;
        bench.brain_replies(&drafts());
        let click = LendTerminalRequest {
            proposal_id: Some(open.id.clone()),
            ..office.click("click")
        };
        let lent = office.lend(&click).await.unwrap();
        let settled = proposal(&office, LendProposalState::Lent).await;
        assert_eq!((settled.id, settled.task_id), (open.id, lent.id));
        office.stop();
    });
}

async fn proposal(office: &Office, state: LendProposalState) -> LendProposal {
    eventually(&format!("a proposal that is {state:?}"), async || {
        let proposals = office.list().await.lend_proposals;
        proposals.into_iter().find(|it| it.state() == state)
    })
    .await
}
