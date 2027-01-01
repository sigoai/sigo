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
    AgentLimits, AgentPhase, AgentRecord, AgentRefusal, AgentStatus, AgentTerminal,
    AnsweredRequest, AttemptTerminal, AttemptTerminalsPort, BotsServiceState, BotsTerminal,
    LendObstacle, LimitWindow, Patience, PermissionMode, RefusalCode, RequestAnswer, RequestOption,
    RequestQuestion, ShownRequest, ShownRequestKind, TerminalCallError, TerminalFacts,
};
use sigo_protocol::bots::v1::{
    AgentPermissionMode, AgentRequestState, AttemptReportOutcome, BotAvatar, BotsServiceClient,
    CancelLocalTaskRequest, CannotLendReason, CheckLendableRequest, CheckLendableResponse,
    ChecklistFinding, CorrectAgentAnswerRequest, CreateBotRequest, DeleteBotRequest,
    DismissLendProposalRequest, EditLocalTaskRequest, GetBotInboxRequest, LendProposal,
    LendProposalState, LendTerminalRequest, LentTerminalRef, ListLocalTasksRequest,
    ListLocalTasksResponse, LocalTask, LocalTaskInboxEntry, LocalTaskState, LocalTaskWait,
    MessageWaitReason, NewBotAttachment, PutBotAttachmentRequest, ReportAttemptRequest,
    RequirementsGiving as Giving, SendBotMessageRequest, TakeBackTerminalRequest, TaskAttemptState,
    put_bot_attachment_request::Target as Put,
};
use sigo_rpc::{RpcCallOptions, RpcError};
use sigo_types::BoxFuture;
use sigo_types::id::{ChatRequestId, ChatSendId, TerminalRef};
use sigo_types::time::{Clock, FakeClock};
use test_bench::{CoreAway, Reply, TestBench, eventually, isolated, token_in};
use tokio::sync::{mpsc, watch};

/// The conversation in the terminal `term`.
const CONVERSATION: &str = "conversation-1";

/// The terminals of the owner. Only the one with the ID `term` has a conversation that a test plays.
struct Desk {
    status: watch::Sender<AgentStatus>,
    /// What was typed there, by a person or by Sigo.
    said: Mutex<Vec<String>>,
    /// The options of the answers that Sigo pressed.
    pressed: Mutex<Vec<Vec<usize>>>,
    /// The terminals that Sigo named, to see that it knows a Lent one by its address only.
    named: Mutex<Vec<BotsTerminal>>,
    /// The reason that the Host daemon has against a loan.
    obstacle: Mutex<Option<LendObstacle>>,
    /// Nobody can tell what the message field holds.
    hides_field: watch::Sender<bool>,
    ended: watch::Sender<bool>,
    /// Its core or the Host daemon is away.
    away: watch::Sender<bool>,
    /// Where Sigo dies in the next message that it types.
    dies: Mutex<Option<Dies>>,
    /// While this is so, reading the conversation takes for ever.
    reads_slowly: watch::Sender<bool>,
}

/// A point at which nobody has noted yet what happened in the terminal.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Dies {
    BeforeTyping,
    AfterTyping,
}

impl Desk {
    fn new() -> Arc<Self> {
        Arc::new(Self {
            status: watch::Sender::default(),
            said: Mutex::new(vec!["Add a dark mode, and test it on Safari.".to_owned()]),
            pressed: Mutex::default(),
            named: Mutex::default(),
            obstacle: Mutex::default(),
            hides_field: watch::Sender::new(false),
            ended: watch::Sender::new(false),
            away: watch::Sender::new(false),
            dies: Mutex::default(),
            reads_slowly: watch::Sender::new(false),
        })
    }

    fn phase(&self, phase: AgentPhase) {
        self.status.send_replace(status(phase));
    }

    fn works(&self) {
        self.phase(working());
    }

    fn waits(&self, unsent_text: bool) {
        self.phase(idle(unsent_text));
    }

    /// It stopped at its own limit, which resets at `resets_at`.
    fn at_limit(&self, resets_at: i64, unsent_text: bool) {
        let window = LimitWindow {
            used_percent: Some(100),
            resets_at,
        };
        self.status.send_replace(AgentStatus {
            limits: Some(AgentLimits {
                groups: vec![vec![window]],
                line: String::new(),
                used_up: true,
                own: true,
            }),
            ..status(idle(unsent_text))
        });
    }

    fn asks(&self, id: &str, text: &str) {
        let options = ["Red", "Blue"].map(|label| RequestOption {
            label: label.to_owned(),
            description: String::new(),
        });
        self.phase(AgentPhase::Asking(ShownRequest {
            request: id.parse().unwrap(),
            kind: ShownRequestKind::Question,
            about: String::new(),
            command: String::new(),
            files: Vec::new(),
            questions: vec![RequestQuestion {
                question: "1".parse().unwrap(),
                text: text.to_owned(),
                several: false,
                options: options.into(),
                own_words: true,
            }],
        }));
    }

    /// It exited, and its shell stays.
    fn agent_exits(&self) {
        self.phase(AgentPhase::Unavailable {
            no_agent: true,
            text: "Regular terminals have no chat history".to_owned(),
        });
    }

    /// Hangs in a call that Sigo does not survive.
    async fn may_die(&self, at: Dies) {
        let dies = self.dies.lock().unwrap().take_if(|it| *it == at).is_some();
        if dies {
            std::future::pending::<()>().await;
        }
    }

    /// Waits until Sigo hangs in the call that it does not survive.
    async fn dead(&self) {
        let reached = async || self.dies.lock().unwrap().is_none().then_some(());
        eventually("Sigo to type", reached).await;
    }

    /// What Sigo typed after the words of the owner.
    fn sent(&self) -> Vec<String> {
        self.said.lock().unwrap().iter().skip(1).cloned().collect()
    }

    fn reach(&self, terminal: BotsTerminal) -> Result<(), TerminalCallError> {
        self.named.lock().unwrap().push(terminal);
        if *self.away.borrow() {
            return Err(TerminalCallError::Unavailable("no core".to_owned()));
        }
        if *self.ended.borrow() {
            return Err(TerminalCallError::Gone);
        }
        Ok(())
    }

    fn facts(title: &str, obstacle: Option<LendObstacle>) -> TerminalFacts {
        TerminalFacts {
            obstacle,
            title: title.to_owned(),
            agent_name: "Claude Code".to_owned(),
            directory: String::new(),
            machine_name: String::new(),
            permission_mode: PermissionMode::DoesNotAsk,
            conversation: Some(CONVERSATION.parse().unwrap()),
        }
    }
}

impl AttemptTerminalsPort for Desk {
    fn watch(
        &self,
        terminal: BotsTerminal,
    ) -> BoxFuture<'_, Result<mpsc::Receiver<AgentStatus>, TerminalCallError>> {
        let reached = self.reach(terminal);
        let mut status = self.status.subscribe();
        status.mark_changed();
        let (mut ended, mut away) = (self.ended.subscribe(), self.away.subscribe());
        let (to, statuses) = mpsc::channel(8);
        tokio::spawn(async move {
            loop {
                tokio::select! {
                    _ = ended.changed() => return,
                    _ = away.changed() => return,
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

    fn look(
        &self,
        terminal: BotsTerminal,
    ) -> BoxFuture<'_, Result<AgentStatus, TerminalCallError>> {
        let status = self.reach(terminal).map(|()| self.status.borrow().clone());
        Box::pin(async { status })
    }

    fn record(
        &self,
        terminal: BotsTerminal,
        _: i64,
    ) -> BoxFuture<'_, Result<AgentRecord, TerminalCallError>> {
        let record = self.reach(terminal).map(|()| AgentRecord {
            messages: self.said.lock().unwrap().clone(),
            last_words: "The colors are done.".to_owned(),
            ..AgentRecord::default()
        });
        let mut slow = self.reads_slowly.subscribe();
        Box::pin(async move {
            slow.wait_for(|slow| !slow).await.unwrap();
            record
        })
    }

    fn send(
        &self,
        terminal: BotsTerminal,
        _: ChatSendId,
        text: String,
    ) -> BoxFuture<'_, Result<(), TerminalCallError>> {
        Box::pin(async move {
            self.may_die(Dies::BeforeTyping).await;
            self.reach(terminal)?;
            if *self.hides_field.borrow() {
                return Err(TerminalCallError::Refused(AgentRefusal {
                    code: RefusalCode::FieldNotReadable,
                    text: String::new(),
                }));
            }
            self.said.lock().unwrap().push(text);
            // An agent that gets a message takes it up.
            self.works();
            self.may_die(Dies::AfterTyping).await;
            Ok(())
        })
    }

    fn answer(
        &self,
        terminal: BotsTerminal,
        request: ChatRequestId,
        answers: Vec<RequestAnswer>,
    ) -> BoxFuture<'_, Result<(), TerminalCallError>> {
        let device = terminal.bot_name().unwrap().to_owned();
        let reached = self.reach(terminal);
        let options = answers.into_iter().flat_map(|answer| answer.options);
        self.pressed.lock().unwrap().push(options.collect());
        self.status.send_replace(AgentStatus {
            answered: Some(AnsweredRequest { request, device }),
            ..status(working())
        });
        Box::pin(async { reached })
    }

    fn examine(&self, _: TerminalRef) -> BoxFuture<'_, Result<TerminalFacts, TerminalCallError>> {
        let facts = Self::facts("Dark mode", *self.obstacle.lock().unwrap());
        Box::pin(async { Ok(facts) })
    }

    fn agents(&self) -> BoxFuture<'_, Result<Vec<AgentTerminal>, TerminalCallError>> {
        let agent = |id: &str, facts| AgentTerminal {
            terminal: address(id),
            facts,
        };
        let away = TerminalFacts {
            machine_name: "build-box".to_owned(),
            ..Self::facts("Metrics API", Some(LendObstacle::RemoteMachine))
        };
        let agents = vec![
            agent("term", Self::facts("Dark mode", None)),
            agent("far", away),
        ];
        Box::pin(async { Ok(agents) })
    }
}

/// The status of an agent that is in `phase`.
fn status(phase: AgentPhase) -> AgentStatus {
    AgentStatus {
        everything_else: format!("{phase:?}").into_bytes(),
        phase,
        ..AgentStatus::default()
    }
}

fn idle(unsent_text: bool) -> AgentPhase {
    AgentPhase::Idle { unsent_text }
}

fn working() -> AgentPhase {
    AgentPhase::Working {
        line: String::new(),
    }
}

fn address(id: &str) -> TerminalRef {
    TerminalRef {
        core_id: "core".parse().unwrap(),
        terminal_id: id.parse().unwrap(),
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
    tasks: sigo_protocol::tasks::v1::TasksServiceClient,
    bot: String,
    desk: Arc<Desk>,
    clock: Arc<FakeClock>,
    patience: Patience,
    _session: sigo_channel::session::MuxSession,
    _revocation: watch::Sender<bool>,
}

impl Office {
    async fn open(bench: &TestBench) -> Self {
        Self::open_with(bench, Patience::default()).await
    }

    async fn open_with(bench: &TestBench, patience: Patience) -> Self {
        let mut office =
            Self::serve(bench, String::new(), Desk::new(), common::clock(), patience).await;
        let request = CreateBotRequest {
            name: "Iris".to_owned(),
            preset: "blank".to_owned(),
            avatar: Some(BotAvatar { seed: 5, tone: 2 }),
            agent_driver: "claude-code".to_owned(),
            ..CreateBotRequest::default()
        };
        let created = office.client.create_bot(&request, options()).await;
        office.bot = created.unwrap().bot.unwrap().id;
        office
    }

    async fn serve(
        bench: &TestBench,
        bot: String,
        desk: Arc<Desk>,
        clock: Arc<FakeClock>,
        patience: Patience,
    ) -> Self {
        let state = open_state_with_terminals(
            &bench.state_dir(),
            bench.brain_program(),
            Arc::<Desk>::clone(&desk),
            Arc::<FakeClock>::clone(&clock),
            patience,
            common::SavedSocket(None),
        )
        .await;
        let (client, tasks, session, revocation, _dispatch) = start_rpc(&state);
        Self {
            state,
            client,
            tasks,
            bot,
            desk,
            clock,
            patience,
            _session: session,
            _revocation: revocation,
        }
    }

    /// Sigo dies and starts again, with `between` meanwhile.
    async fn restart(self, bench: &TestBench, between: impl FnOnce(&Desk)) -> Self {
        self.stop().await;
        tokio::time::sleep(Duration::from_millis(200)).await;
        between(&self.desk);
        Self::serve(bench, self.bot, self.desk, self.clock, self.patience).await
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
        let lent = self.tasks.lend_terminal(request, options()).await;
        lent.map(|response| response.task.unwrap())
    }

    async fn take_back(&self, operation: &str) -> Option<LocalTask> {
        let request = TakeBackTerminalRequest {
            terminal: Some(terminal("term")),
            operation_id: operation.to_owned(),
        };
        let taken = self.tasks.take_back_terminal(&request, options()).await;
        taken.unwrap().task
    }

    async fn check(&self) -> CheckLendableResponse {
        let request = CheckLendableRequest {
            terminal: Some(terminal("term")),
        };
        let checked = self.tasks.check_lendable(&request, options()).await;
        checked.unwrap()
    }

    async fn list(&self) -> ListLocalTasksResponse {
        let request = ListLocalTasksRequest {
            bot_id: self.bot.clone(),
        };
        let listed = self.tasks.list_local_tasks(&request, options()).await;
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
            wanted_at: None,
            conversation_id: self.bot.clone(),
            bot_id: self.bot.clone(),
            text: text.to_owned(),
            operation_id: format!("op-{text}"),
            untrusted_source: String::new(),
            opens_conversation: false,
            attachment_ids: Vec::new(),
        };
        let sent = self.client.send_bot_message(&request, options()).await;
        sent.unwrap();
    }

    /// What the owner is asked under `Needs you`, besides the terminals themselves.
    async fn waiting(&self) -> Vec<LocalTaskWait> {
        let inbox = self
            .tasks
            .get_bot_inbox(&GetBotInboxRequest::default(), options())
            .await;
        let tasks = inbox.unwrap().local_tasks.unwrap_or_default();
        tasks
            .entries
            .iter()
            .map(LocalTaskInboxEntry::waits_for)
            .collect()
    }

    async fn stop(&self) {
        self.state.shutdown();
        self.state.close().await;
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
            let task = office.giving(&lent.id, Giving::WaitsForField).await;
            assert_eq!(
                task.attempts[0].message_waits(),
                MessageWaitReason::UnsentText
            );
            settle().await;
            assert_eq!(office.desk.sent(), [""; 0]);

            office.desk.waits(false);
            let task = office.giving(&lent.id, Giving::Given).await;
            assert_eq!(task.attempts[0].message_waits, None);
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
            // Every call named the terminal by its address, never by a label, and what was lent there.
            let named = office.desk.named.lock().unwrap().clone();
            assert_ne!(named.len(), 0, "no call reached the terminal");
            assert!(
                named
                    .iter()
                    .all(|it| matches!(&it.terminal, AttemptTerminal::Lent(lent) if lent.0 == address("term"))
                        && it.conversation == Some(CONVERSATION.parse().unwrap())),
                "{named:?}"
            );
            office.stop().await;
        },
    );
}

/// The paths are typed with the Task. Nothing else is granted: an agent of the owner asks as always.
#[test]
fn a_lent_agent_is_told_where_the_files_of_its_task_are() {
    isolated(
        a_lent_agent_is_told_where_the_files_of_its_task_are,
        async |bench| {
            let office = Office::open(&bench).await;
            let mut picture = std::io::Cursor::new(Vec::new());
            image::RgbImage::new(3, 2)
                .write_to(&mut picture, image::ImageFormat::Png)
                .unwrap();
            let picture = picture.into_inner();
            let put = PutBotAttachmentRequest {
                bot_id: office.bot.clone(),
                target: Some(Put::New(NewBotAttachment {
                    conversation_id: office.bot.clone(),
                    operation_id: "up".to_owned(),
                    name: "shot.png".to_owned(),
                })),
                data: picture.clone(),
            };
            let put = office.client.put_bot_attachment(&put, options()).await;
            let id = put.unwrap().attachment.unwrap().id;
            let seen = bench.brain_replies(&Reply::when("Look at this").say("Seen."));
            let message = SendBotMessageRequest {
                wanted_at: None,
                conversation_id: office.bot.clone(),
                bot_id: office.bot.clone(),
                text: "Look at this".to_owned(),
                operation_id: "op".to_owned(),
                untrusted_source: String::new(),
                attachment_ids: vec![id.clone()],
                opens_conversation: false,
            };
            let sent = office.client.send_bot_message(&message, options()).await;
            sent.unwrap();
            seen.event("replied").await;

            office.desk.waits(false);
            bench.brain_replies(
                &Reply::when("The owner lent you the terminal")
                    .call(
                        "bot_write_task",
                        json!({
                            "taskId": { "copy": r"for Task ([^:\s]+):" },
                            "title": "Add a dark mode",
                            "checklist": [],
                            "attachments": [id],
                        }),
                    )
                    .say("I look after the dark mode."),
            );
            let lent = office.lend(&office.click("click")).await.unwrap();
            office.giving(&lent.id, Giving::Given).await;
            let sent = office.desk.sent();
            let [text] = sent.as_slice() else {
                panic!("{sent:?}")
            };
            let paths: Vec<_> = text
                .lines()
                .filter_map(|line| line.strip_prefix("- /"))
                .map(|path| std::path::Path::new("/").join(path))
                .collect();
            let [path] = paths.as_slice() else {
                panic!("{text}")
            };
            assert!(path.ends_with("1-shot.png"), "{path:?}");
            assert_eq!(std::fs::read(path).unwrap(), picture);
            assert_eq!(*office.desk.pressed.lock().unwrap(), [[0; 0]; 0]);

            // The owner takes the terminal back, and the Attempt goes on with its copy.
            office.take_back("back").await.unwrap();
            settle().await;
            assert!(path.exists());
            office.desk.ended.send_replace(true);
            eventually("the copy to go", async || (!path.exists()).then_some(())).await;
            office.stop().await;
        },
    );
}

/// Without a word the owner would wait for an agent that Sigo never tells anything.
#[test]
fn a_lent_terminal_that_cannot_be_read_is_not_waited_for_in_silence() {
    isolated(
        a_lent_terminal_that_cannot_be_read_is_not_waited_for_in_silence,
        async |bench| {
            let office = Office::open(&bench).await;
            office.desk.hides_field.send_replace(true);
            office.desk.phase(AgentPhase::Unavailable {
                no_agent: false,
                text: "Sigo cannot read this terminal's whole screen.".to_owned(),
            });
            bench.brain_replies(&drafts());
            let lent = office.lend(&office.click("click")).await.unwrap();
            let task = office.giving(&lent.id, Giving::WaitsForAgent).await;
            settle().await;
            assert_eq!(task.attempts[0].message_waits, None);
            office.clock.advance(Duration::from_mins(2));
            eventually("the reason", async || {
                let attempt = office.task(&lent.id).await.attempts.pop()?;
                (attempt.message_waits() == MessageWaitReason::FieldNotReadable).then_some(())
            })
            .await;
            assert_eq!(office.desk.sent(), [""; 0]);

            office.desk.hides_field.send_replace(false);
            office.desk.waits(false);
            let task = office.giving(&lent.id, Giving::Given).await;
            assert_eq!(task.attempts[0].message_waits, None);
            office.stop().await;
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
        let edited = office.tasks.edit_local_task(&edit, options()).await;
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
        office.stop().await;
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
                            "reason": "The Task settles it.",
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
            assert_eq!(*office.desk.pressed.lock().unwrap(), [[1]]);
            let loans = office.state.terminal_loans().await.unwrap();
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
            assert_eq!(back.bot_id, "");
            let personal = office
                .tasks
                .list_local_tasks(&ListLocalTasksRequest::default(), options())
                .await
                .unwrap();
            assert_eq!(personal.tasks.len(), 1);
            assert_eq!(personal.tasks[0].id, lent.id);
            assert_eq!(personal.tasks[0].bot_id, "");
            assert_eq!(office.task(&lent.id).await.id, lent.id);
            assert_eq!(back.attempts[0].state(), TaskAttemptState::Running);
            assert_eq!(back.attempts[0].id, lent.attempts[0].id);
            assert_eq!(office.state.terminal_loans().await.unwrap(), []);
            let correct = CorrectAgentAnswerRequest {
                task_id: back.id.clone(),
                request_id: back.agent_requests[0].id.clone(),
                text: "Use blue.".to_owned(),
                operation_id: "correct".to_owned(),
            };
            office
                .tasks
                .correct_agent_answer(&correct, options())
                .await
                .unwrap();
            eventually("the correction", async || {
                office
                    .desk
                    .sent()
                    .iter()
                    .any(|it| it.contains("Use blue."))
                    .then_some(())
            })
            .await;
            let typed = typed + 1;
            // No reply of the brain is scripted for what the agent asks or does now.
            office.desk.asks("q2", "Which size?");
            settle().await;
            assert_eq!(office.desk.sent().len(), typed);
            assert_eq!(office.desk.pressed.lock().unwrap().len(), 1);
            // The same click again, and one after it, find nothing to do.
            assert_eq!(office.take_back("back").await.unwrap().id, lent.id);
            assert_eq!(office.take_back("again").await, None);

            // Its Task goes on when the owner lends the terminal for it again.
            bench.brain_replies(
                &Reply::when("Which size?")
                    .call(
                        "bot_answer_request",
                        json!({
                            "taskId": lent.id,
                            "requestId": { "copy": r"for the request ID (\S+)\." },
                            "reason": "The Task settles it.",
                            "option": 1,
                        }),
                    )
                    .say("Decided."),
            );
            let again = office.lend(&office.click("lend again")).await.unwrap();
            assert_eq!(again.attempts.len(), 1);
            assert_eq!(again.attempts[0].id, lent.attempts[0].id);
            assert_eq!(again.bot_id, office.bot);
            assert_eq!(again.agent_requests.len(), 1);
            assert!(again.agent_requests[0].answered_by_bot);
            assert_eq!(again.id, lent.id);
            assert!(again.lent.unwrap().in_use);
            eventually("the new judgment", async || {
                (office.desk.pressed.lock().unwrap().len() == 2).then_some(())
            })
            .await;
            assert_eq!(office.take_back("back").await.unwrap().bot_id, office.bot);
            assert_eq!(office.desk.sent().len(), typed);
            office.stop().await;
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
            for (obstacle, reason) in [
                (
                    LendObstacle::NoConversation,
                    CannotLendReason::NoConversation,
                ),
                (
                    LendObstacle::ConversationUnknown,
                    CannotLendReason::ConversationUnknown,
                ),
                (LendObstacle::AgentTooNew, CannotLendReason::AgentTooNew),
                (LendObstacle::RemoteMachine, CannotLendReason::RemoteMachine),
                (LendObstacle::StartedByBot, CannotLendReason::StartedByBot),
                (LendObstacle::NoAgent, CannotLendReason::NoAgent),
            ] {
                *office.desk.obstacle.lock().unwrap() = Some(obstacle);
                assert_eq!(office.check().await.reason(), reason);
                let click = office.click(&format!("{reason:?}"));
                office.lend(&click).await.unwrap_err();
                assert_eq!(office.list().await.tasks, [], "{reason:?} left a Task");
            }
            *office.desk.obstacle.lock().unwrap() = None;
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
                (
                    loan.assignee.unwrap().into_bot().unwrap().name.as_str(),
                    loan.lent_on.as_str()
                ),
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
            office.stop().await;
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
            assert!(office.state.terminal_loans().await.unwrap()[0].asks_person);
            // The row of the terminal shows it, so the Task is not a second one.
            assert_eq!(office.waiting().await, []);

            office.stop().await;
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
            let canceled = office.tasks.cancel_local_task(&cancel, options()).await;
            assert!(!canceled.unwrap().task.unwrap().lent.unwrap().in_use);
            assert_eq!(office.state.terminal_loans().await.unwrap(), []);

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
            office.stop().await;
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
            office.stop().await;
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
            assert_eq!(back.attempts[0].state(), TaskAttemptState::WaitingForLimit);
            office.clock.advance(Duration::from_hours(1));
            settle().await;
            assert_eq!(office.desk.sent().len(), typed);
            office.stop().await;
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
            office.stop().await;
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
            office.stop().await;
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
        assert_eq!(office.state.terminal_loans().await.unwrap(), []);

        let dismiss = DismissLendProposalRequest {
            bot_id: office.bot.clone(),
            proposal_id: open.id,
        };
        let dismissed = office.tasks.dismiss_lend_proposal(&dismiss, options());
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
        office.stop().await;
    });
}

async fn proposal(office: &Office, state: LendProposalState) -> LendProposal {
    eventually(&format!("a proposal that is {state:?}"), async || {
        let proposals = office.list().await.lend_proposals;
        proposals.into_iter().find(|it| it.state() == state)
    })
    .await
}

#[test]
fn a_lent_agent_gets_its_task_once_although_sigo_dies_while_it_types() {
    isolated(
        a_lent_agent_gets_its_task_once_although_sigo_dies_while_it_types,
        async |bench| {
            let mut office = Office::open(&bench).await;
            for (click, dies) in [("one", Dies::BeforeTyping), ("two", Dies::AfterTyping)] {
                let before = office.desk.sent().len();
                office.desk.works();
                bench.brain_replies(&drafts());
                let lent = office.lend(&office.click(click)).await.unwrap();
                office.giving(&lent.id, Giving::WaitsForAgent).await;
                *office.desk.dies.lock().unwrap() = Some(dies);
                office.desk.waits(false);
                office.desk.dead().await;
                let shown = office.task(&lent.id).await.lent.unwrap();
                assert_ne!(shown.giving(), Giving::Given, "{dies:?}");

                office = office.restart(&bench, |desk| desk.waits(false)).await;
                office.giving(&lent.id, Giving::Given).await;
                settle().await;
                let sent = office.desk.sent();
                assert_eq!(sent.len(), before + 1, "{dies:?}: {sent:?}");
                assert!(office.take_back(&format!("back-{click}")).await.is_some());
                let cancel = CancelLocalTaskRequest {
                    task_id: lent.id,
                    operation_id: format!("cancel-{click}"),
                };
                office
                    .tasks
                    .cancel_local_task(&cancel, options())
                    .await
                    .unwrap();
            }
            office.stop().await;
        },
    );
}

#[test]
fn a_draft_that_a_restart_cut_off_is_written_after_it() {
    isolated(
        a_draft_that_a_restart_cut_off_is_written_after_it,
        async |bench| {
            let office = Office::open(&bench).await;
            office.desk.works();
            let cut = bench.brain_replies(&Reply::when("The owner lent you the terminal").hang());
            let lent = office.lend(&office.click("click")).await.unwrap();
            cut.event("prompted").await;
            let office = office.restart(&bench, |_| ()).await;
            bench.brain_replies(&drafts());
            let task = office.giving(&lent.id, Giving::WaitsForAgent).await;
            assert_eq!(task.title, "Add a dark mode");
            office.stop().await;
        },
    );
}

#[test]
fn a_loan_outlives_a_lost_core_and_ends_with_its_terminal() {
    isolated(
        a_loan_outlives_a_lost_core_and_ends_with_its_terminal,
        async |bench| {
            let office = Office::open(&bench).await;
            office.desk.works();
            bench.brain_replies(&drafts());
            let lent = office.lend(&office.click("click")).await.unwrap();
            office.giving(&lent.id, Giving::WaitsForAgent).await;

            // Out of reach proves nothing, also when Sigo starts then.
            office.desk.away.send_replace(true);
            settle().await;
            let office = office.restart(&bench, |_| ()).await;
            settle().await;
            let task = office.task(&lent.id).await;
            assert_eq!(task.attempts[0].state(), TaskAttemptState::Running);
            assert!(task.lent.unwrap().in_use);

            // It goes on by itself when the core is back.
            office.desk.waits(false);
            office.desk.away.send_replace(false);
            office.giving(&lent.id, Giving::Given).await;

            // The terminal ends while no Sigo runs.
            let brain = bench.brain_replies(&Reply::when("it was lost").say("It ended."));
            let ends = |desk: &Desk| {
                desk.ended.send_replace(true);
            };
            let office = office.restart(&bench, ends).await;
            brain.event("prompted").await;
            let task = office.task(&lent.id).await;
            assert_eq!(task.attempts[0].state(), TaskAttemptState::Lost);
            assert!(!task.lent.unwrap().in_use);
            office.stop().await;
        },
    );
}

#[test]
fn a_loan_shows_that_its_core_cannot_be_reached() {
    isolated(
        a_loan_shows_that_its_core_cannot_be_reached,
        async |bench| {
            let office = Office::open(&bench).await;
            office.desk.works();
            let brain = bench.brain_replies(&drafts());
            let status: Value = serde_json::from_str(&bench.hc(&["server", "status"])).unwrap();
            let mut click = office.click("click");
            click.terminal.as_mut().unwrap().core_id =
                status["core"]["id"].as_str().unwrap().to_owned();
            let lent = office.lend(&click).await.unwrap();
            let until = async |office: &Office, away: bool| {
                eventually(&format!("a core away: {away}"), async || {
                    let task = office.task(&lent.id).await;
                    (task.core_unreachable == away).then_some(task)
                })
                .await
            };
            // A restart in the middle of its turn makes the Bot write the draft again.
            brain.event("replied").await;
            settle().await;
            until(&office, false).await;

            let mut away = None;
            let office = office
                .restart(&bench, |_| away = Some(CoreAway::new()))
                .await;
            let task = until(&office, true).await;
            assert_eq!(task.attempts[0].state(), TaskAttemptState::Running);
            drop(away);
            until(&office, false).await;
            office.stop().await;
        },
    );
}

/// The owner closes the terminal right after the agent said that it is done.
#[test]
fn a_report_from_a_lent_terminal_counts_although_it_ends_meanwhile() {
    isolated(
        a_report_from_a_lent_terminal_counts_although_it_ends_meanwhile,
        async |bench| {
            let office = Office::open(&bench).await;
            office.desk.works();
            bench.brain_replies(&drafts());
            let lent = office.lend(&office.click("click")).await.unwrap();
            office.giving(&lent.id, Giving::WaitsForAgent).await;
            office.desk.waits(false);
            office.giving(&lent.id, Giving::Given).await;
            bench.brain_replies(&Reply::when("its agent reported it done").say("Good."));
            let request = ReportAttemptRequest {
                token: token_in(&office.desk.sent()[0]),
                outcome: AttemptReportOutcome::Done.into(),
                summary: "Added it".to_owned(),
                details: None,
            };
            office.desk.reads_slowly.send_replace(true);
            let report = office.tasks.report_attempt(&request, options());
            let ending = async {
                let read = async || (office.desk.reads_slowly.receiver_count() > 0).then_some(());
                eventually("the evidence to be read", read).await;
                office.desk.ended.send_replace(true);
                settle().await;
                office
                    .until_attempt(&lent.id, TaskAttemptState::Running)
                    .await;
                office.desk.reads_slowly.send_replace(false);
            };
            let (reported, ()) = tokio::join!(report, ending);
            reported.unwrap();
            office
                .until_attempt(&lent.id, TaskAttemptState::Delivered)
                .await;
            office.stop().await;
        },
    );
}

#[test]
fn the_original_report_still_counts_after_take_back() {
    isolated(
        the_original_report_still_counts_after_take_back,
        async |bench| {
            let office = Office::open(&bench).await;
            office.desk.works();
            bench.brain_replies(&drafts());
            let lent = office.lend(&office.click("click")).await.unwrap();
            office.giving(&lent.id, Giving::WaitsForAgent).await;
            office.desk.waits(false);
            office.giving(&lent.id, Giving::Given).await;
            let request = ReportAttemptRequest {
                token: token_in(&office.desk.sent()[0]),
                outcome: AttemptReportOutcome::Done.into(),
                summary: "Added it".to_owned(),
                details: None,
            };
            let back = office.take_back("back").await.unwrap();
            assert_eq!(back.attempts[0].id, lent.attempts[0].id);
            office
                .tasks
                .report_attempt(&request, options())
                .await
                .unwrap();
            assert_eq!(office.waiting().await, [LocalTaskWait::Review]);
            office.stop().await;
        },
    );
}

#[test]
fn deleting_a_bot_during_a_check_presents_the_result_to_the_owner() {
    isolated(
        deleting_a_bot_during_a_check_presents_the_result_to_the_owner,
        async |bench| {
            let office = Office::open(&bench).await;
            office.desk.works();
            bench.brain_replies(&drafts());
            let lent = office.lend(&office.click("click")).await.unwrap();
            office.giving(&lent.id, Giving::WaitsForAgent).await;
            office.desk.waits(false);
            office.giving(&lent.id, Giving::Given).await;
            let checking = bench.brain_replies(&Reply::when("its agent reported it done").hang());
            let request = ReportAttemptRequest {
                token: token_in(&office.desk.sent()[0]),
                outcome: AttemptReportOutcome::Done.into(),
                summary: "Added it".to_owned(),
                details: None,
            };
            office
                .tasks
                .report_attempt(&request, options())
                .await
                .unwrap();
            checking.event("prompted").await;
            office
                .client
                .delete_bot(
                    &DeleteBotRequest {
                        bot_id: office.bot.clone(),
                    },
                    options(),
                )
                .await
                .unwrap();
            let personal = office
                .tasks
                .list_local_tasks(&ListLocalTasksRequest::default(), options())
                .await
                .unwrap();
            let task = &personal.tasks[0];
            assert_eq!(task.id, lent.id);
            assert_eq!(task.bot_id, "");
            assert_eq!(task.revisions.len(), 1);
            let checks = &task.attempts[0].evidence.as_ref().unwrap().checks;
            assert_eq!(checks[0].item, "It is tested on Safari");
            assert_eq!(checks[0].finding(), ChecklistFinding::NotVerified);
            assert_eq!(office.waiting().await, [LocalTaskWait::Review]);
            office.stop().await;
        },
    );
}

#[test]
fn taking_back_during_a_check_presents_the_unverified_result_once() {
    isolated(
        taking_back_during_a_check_presents_the_unverified_result_once,
        async |bench| {
            let office = Office::open(&bench).await;
            office.desk.works();
            bench.brain_replies(&drafts());
            let lent = office.lend(&office.click("click")).await.unwrap();
            office.giving(&lent.id, Giving::WaitsForAgent).await;
            office.desk.waits(false);
            office.giving(&lent.id, Giving::Given).await;
            let checking = bench.brain_replies(&Reply::when("its agent reported it done").hang());
            let request = ReportAttemptRequest {
                token: token_in(&office.desk.sent()[0]),
                outcome: AttemptReportOutcome::Done.into(),
                summary: "Added it".to_owned(),
                details: None,
            };
            office
                .tasks
                .report_attempt(&request, options())
                .await
                .unwrap();
            checking.event("prompted").await;
            let back = office.take_back("back").await.unwrap();
            assert_eq!(back.revisions.len(), 1);
            let checks = &back.attempts[0].evidence.as_ref().unwrap().checks;
            assert_eq!(checks.len(), 1);
            assert_eq!(checks[0].finding(), ChecklistFinding::NotVerified);
            assert_eq!(checks[0].item, "It is tested on Safari");
            assert_eq!(office.take_back("back").await.unwrap().revisions.len(), 1);
            assert_eq!(office.waiting().await, [LocalTaskWait::Review]);
            office.stop().await;
        },
    );
}

/// The row of a Lent terminal does not show the result, so the Task itself stays under `Needs you`.
#[test]
fn a_review_of_work_in_a_lent_terminal_waits_once_in_the_inbox() {
    isolated(
        a_review_of_work_in_a_lent_terminal_waits_once_in_the_inbox,
        async |bench| {
            let office = Office::open(&bench).await;
            office.desk.works();
            bench.brain_replies(&drafts());
            let lent = office.lend(&office.click("click")).await.unwrap();
            office.giving(&lent.id, Giving::WaitsForAgent).await;
            assert_eq!(office.waiting().await, []);
            office.desk.waits(false);
            office.giving(&lent.id, Giving::Given).await;
            let presents = json!({
                "conclusion": "The page works in Safari.",
                "taskId": { "copy": r"on Task (\S+) has ended" },
                "attemptId": { "copy": r"Attempt (\S+) on Task \S+ has ended" },
            });
            bench.brain_replies(
                &Reply::when("its agent reported it done")
                    .call("bot_present_result", presents)
                    .say("Have a look."),
            );
            let request = ReportAttemptRequest {
                token: token_in(&office.desk.sent()[0]),
                outcome: AttemptReportOutcome::Done.into(),
                summary: "Added it".to_owned(),
                details: None,
            };
            let reported = office.tasks.report_attempt(&request, options()).await;
            reported.unwrap();
            eventually("the Review", async || {
                let revisions = office.task(&lent.id).await.revisions;
                (!revisions.is_empty()).then_some(())
            })
            .await;
            assert_eq!(office.waiting().await, [LocalTaskWait::Review]);
            office.stop().await;
        },
    );
}

/// An agent was lent, not a shell.
#[test]
fn a_loan_ends_when_its_agent_stays_away_from_the_terminal() {
    isolated(
        a_loan_ends_when_its_agent_stays_away_from_the_terminal,
        async |bench| {
            let patience = Patience {
                away_after: Duration::from_secs(3),
                ..hasty()
            };
            let office = Office::open_with(&bench, patience).await;
            office.desk.works();
            bench.brain_replies(&drafts());
            let lent = office.lend(&office.click("click")).await.unwrap();
            office.giving(&lent.id, Giving::WaitsForAgent).await;

            // Core starts the agent of a kept terminal again, which takes a moment.
            office.desk.agent_exits();
            settle().await;
            assert_eq!(office.desk.sent(), [""; 0]);
            office.desk.waits(false);
            office.giving(&lent.id, Giving::Given).await;
            tokio::time::sleep(patience.away_after).await;
            assert!(office.task(&lent.id).await.lent.unwrap().in_use);

            let typed = office.desk.sent();
            let brain = bench.brain_replies(&Reply::when("it was lost").say("Your agent left."));
            office.desk.agent_exits();
            let prompt = brain.event("prompted").await["prompt"].to_string();
            assert!(prompt.contains("Start no agent by yourself"), "{prompt}");
            let task = office.task(&lent.id).await;
            assert_eq!(task.attempts[0].state(), TaskAttemptState::Lost);
            assert!(!task.lent.unwrap().in_use);
            assert_eq!(office.state.terminal_loans().await.unwrap(), []);

            // Another agent that starts there is not the one that was lent.
            office.desk.waits(false);
            settle().await;
            assert_eq!(office.desk.sent(), typed);
            office.stop().await;
        },
    );
}
