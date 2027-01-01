//! Random work on Local Tasks with a crash at the boundaries of its effects (ADR-0104).
//!
//! The Attempt runner stores and hands out the effects, and after each crash it starts again as
//! the Runtime does. A model in memory takes the same inputs, and a small world with terminals,
//! typed messages and questions shows what really happened.

mod common;

use std::collections::{BTreeMap, BTreeSet};
use std::path::PathBuf;
use std::pin::Pin;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use proptest::prelude::*;
use sigo_attempts::{
    AgentReply, AttemptEffect as Effect, AttemptExecutor, AttemptId, AttemptInput as Input,
    AttemptStatus as Status, AttemptTerminal, BotTerminal, EffectOutcome, EventId, EvidenceId,
    Feedback, GuardrailDecision, Judge, LentTerminal, OwnerCommand as Owner, PendingEffect,
    RequestClass, RequestId, RequestStatus, RevisionNumber, StartPlace, SupervisorAnswer,
    SupervisorCommand as Bot, SystemEvent as System, TaskOutcome, TaskWork, WorkDirectory,
    step_attempt,
};
use sigo_tasks::{NewLocalTask, TaskAuthor, TaskDescription, TaskTitle};
use sigo_types::id::{BotId, TaskId, TerminalRef};
use sigo_types::sync::MutexExt;
use sigo_types::test_support::PropTier;
use uuid::Uuid;

/// Where a crash hits an effect.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Boundary {
    /// It was handed out, and nothing happened yet.
    Before,
    /// It happened, and nobody noted it.
    After,
}

#[derive(Debug, Clone, Copy)]
enum Op {
    Dispatch,
    Lend,
    Asked,
    Answer,
    OwnerAnswers,
    Correct,
    Quiet,
    Limit,
    LimitReset,
    Delivered,
    GaveUp,
    /// The terminal ends, and Sigo sees it.
    Lost,
    SendBack,
    Restart,
    Present,
    RequestChanges,
    AnswerFailure,
    ReleaseTerminal,
    Accept,
    Cancel,
}

#[derive(Debug, Clone, Copy)]
struct Step {
    op: Op,
    detail: u8,
    /// Hits the next effect.
    crash: Option<Boundary>,
    /// The step still arrives while the effect that the last crash hits is under way.
    during_crash: bool,
}

fn trace() -> impl Strategy<Value = Vec<Step>> {
    let op = prop_oneof![
        6 => Just(Op::Dispatch),
        1 => Just(Op::Lend),
        5 => Just(Op::Asked),
        5 => Just(Op::Answer),
        3 => Just(Op::OwnerAnswers),
        1 => Just(Op::Correct),
        1 => Just(Op::Quiet),
        1 => Just(Op::Limit),
        2 => Just(Op::LimitReset),
        5 => Just(Op::Delivered),
        1 => Just(Op::GaveUp),
        2 => Just(Op::Lost),
        3 => Just(Op::SendBack),
        3 => Just(Op::Restart),
        3 => Just(Op::Present),
        3 => Just(Op::RequestChanges),
        2 => Just(Op::AnswerFailure),
        1 => Just(Op::ReleaseTerminal),
        1 => Just(Op::Accept),
        1 => Just(Op::Cancel),
    ];
    let crash = prop_oneof![
        2 => Just(None),
        1 => Just(Some(Boundary::Before)),
        2 => Just(Some(Boundary::After)),
    ];
    let step = (op, any::<u8>(), crash, any::<bool>());
    let step = step.prop_map(|(op, detail, crash, during_crash)| Step {
        op,
        detail,
        crash,
        during_crash,
    });
    prop::collection::vec(step, 1..=60)
}

#[derive(Default)]
struct World {
    /// Bot terminals by the Attempt in their label, and whether they run.
    terminals: BTreeMap<AttemptId, bool>,
    /// What was typed, woken or shown, by the effect that asked for it.
    traces: BTreeSet<i64>,
    /// Questions an agent took an answer to.
    answered: BTreeSet<RequestId>,
    /// Effects whose outcome was handed back, so that they must not come again.
    finished: BTreeSet<i64>,
    /// Effects in the order in which they were taken up, with what Sigo saw once they were over.
    log: Vec<Logged>,
    crash: Option<Boundary>,
    /// The Bot does nothing in its turn, and a crash hits not its wake-up but what comes after it.
    bot_is_idle: bool,
    /// An effect hangs at its boundary, as in a process that is about to die.
    hangs: bool,
    /// Boundaries at which a crash hit, by the kind of effect.
    hit: BTreeSet<String>,
}

enum Logged {
    TakenUp(Effect),
    Over(PendingEffect, EffectOutcome),
}

impl World {
    /// Changes the world unless a look shows that it was changed already.
    fn act(&mut self, pending: &PendingEffect) -> EffectOutcome {
        match &pending.effect {
            Effect::StartTerminal { terminal, .. } => {
                let attempt = terminal.label().clone();
                self.terminals.entry(attempt.clone()).or_insert(true);
                return EffectOutcome::Saw(System::Started { attempt });
            }
            Effect::StopTerminal(terminal) => {
                self.terminals.insert(terminal.label().clone(), false);
            }
            Effect::SendReply { request, .. } | Effect::SendGuardrailDecision { request, .. } => {
                self.answered.insert(request.clone());
                let request = request.clone();
                return EffectOutcome::Saw(System::ReplySent { request });
            }
            Effect::AfterSupervisorTurn { attempt } if self.bot_is_idle => {
                let attempt = attempt.clone();
                return EffectOutcome::Saw(System::SupervisorTurnOver { attempt });
            }
            _ => {
                self.traces.insert(pending.id);
            }
        }
        EffectOutcome::Done
    }

    fn hang(&mut self, at: Boundary, effect: &Effect) -> bool {
        let is_passed_over = self.bot_is_idle && matches!(effect, Effect::WakeSupervisor(_));
        if self.crash != Some(at) || is_passed_over {
            return false;
        }
        self.crash = None;
        self.hangs = true;
        self.hit.insert(format!("{at:?} {}", kind(effect)));
        true
    }
}

fn kind(effect: &Effect) -> String {
    // It has the Bot write a Task instead of looking at one.
    if matches!(
        effect,
        Effect::WakeSupervisor(sigo_attempts::SupervisorWake::Lent(_))
    ) {
        return "HaveDrafted".to_owned();
    }
    let name = format!("{effect:?}");
    name.split([' ', '(']).next().unwrap_or_default().to_owned()
}

struct Hands(Arc<Mutex<World>>);

impl AttemptExecutor for Hands {
    fn carry_out<'a>(
        &'a self,
        pending: &'a PendingEffect,
    ) -> Pin<Box<dyn Future<Output = EffectOutcome> + Send + 'a>> {
        Box::pin(async move {
            let dies = {
                let mut world = self.0.lock_unpoisoned();
                assert!(
                    !world.finished.contains(&pending.id),
                    "{pending:?} came again after it was over"
                );
                world.log.push(Logged::TakenUp(pending.effect.clone()));
                world.hang(Boundary::Before, &pending.effect)
            };
            if dies {
                std::future::pending::<()>().await;
            }
            let outcome = {
                let mut world = self.0.lock_unpoisoned();
                let outcome = world.act(pending);
                if world.hang(Boundary::After, &pending.effect) {
                    None
                } else {
                    world.finished.insert(pending.id);
                    let over = Logged::Over(pending.clone(), outcome.clone());
                    world.log.push(over);
                    Some(outcome)
                }
            };
            match outcome {
                Some(outcome) => outcome,
                None => std::future::pending().await,
            }
        })
    }
}

/// What must be stored, from the same inputs.
#[derive(Default)]
struct Model {
    personal: bool,
    work: TaskWork,
    /// Effects that nobody has carried out yet.
    owed: Vec<Effect>,
}

impl Model {
    /// Whether the machine took it.
    fn take(&mut self, id: EventId, input: Input) -> bool {
        let supervision = if self.personal {
            sigo_attempts::Supervision::Person
        } else {
            sigo_attempts::Supervision::Automated
        };
        let Ok((work, effects)) = step_attempt(&self.work, id, input, supervision) else {
            return false;
        };
        self.work = work;
        self.owed.extend(effects);
        true
    }

    /// Whether nobody needs `effect` any more.
    fn is_moot(&self, effect: &Effect) -> bool {
        let ended = |id: &AttemptId| {
            let attempt = self.work.attempt(id).unwrap();
            matches!(attempt.status, Status::Ended(_))
        };
        let status = |id: &RequestId| self.work.requests.iter().find(|it| it.id == *id);
        match effect {
            Effect::StartTerminal { terminal, .. } => ended(terminal.label()),
            Effect::GiveRequirements { attempt }
            | Effect::SendFeedback { attempt, .. }
            | Effect::Nudge { attempt }
            | Effect::Continue { attempt, .. }
            | Effect::AllowReport { attempt, .. }
            | Effect::SendCorrection { attempt, .. }
            | Effect::WakeSupervisor(sigo_attempts::SupervisorWake::Lent(attempt)) => {
                ended(attempt)
            }
            Effect::SendReply { request, .. } | Effect::SendGuardrailDecision { request, .. } => {
                status(request).unwrap().status != RequestStatus::Sending
            }
            Effect::AfterSupervisorTurn { attempt } => {
                self.work.outcome != TaskOutcome::Open
                    || self.work.attempts.last().unwrap().id != *attempt
            }
            Effect::WakeSupervisor(sigo_attempts::SupervisorWake::Asked(request)) => {
                status(request).unwrap().status != RequestStatus::Open
            }
            _ => false,
        }
    }
}

struct Runtime {
    attempts: sigo_attempts::Attempts,
    tasks: sigo_tasks::LocalTasks,
    stop: tokio_util::sync::CancellationToken,
    runner: tokio::task::JoinHandle<()>,
}

struct Activity;
impl sigo_attempts::ActivityPort for Activity {
    fn acquire_lease(&self) -> sigo_attempts::ActivityLease {
        Box::new(())
    }
}

impl Runtime {
    async fn open(dir: &std::path::Path, executor: Arc<dyn AttemptExecutor>) -> Self {
        let store = common::open(dir).await;
        let tasks = sigo_tasks::LocalTasks::open(&store).await.unwrap();
        let attempts = sigo_attempts::Attempts::new(
            store,
            Arc::new(tasks),
            Arc::new(sigo_types::time::SystemClock),
        );
        let stop = tokio_util::sync::CancellationToken::new();
        let runner = sigo_attempts::EffectRunner {
            attempts: attempts.clone(),
            executor,
            activity: Arc::new(Activity),
        };
        let runner = tokio::spawn(runner.run(stop.clone()));
        Self {
            attempts,
            tasks,
            stop,
            runner,
        }
    }

    fn shutdown(&self) {
        self.stop.cancel();
    }

    async fn close(&mut self) {
        (&mut self.runner).await.unwrap();
        self.attempts.sqlite().clone().close_async().await;
    }
}

struct Sim {
    dir: PathBuf,
    state: Runtime,
    world: Arc<Mutex<World>>,
    model: Model,
    tasks: u32,
    events: u32,
    names: u32,
}

impl Drop for Sim {
    fn drop(&mut self) {
        self.state.shutdown();
        // A failure to clean up is no failure of the test.
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

fn bot() -> BotId {
    "bot_a".parse().unwrap()
}

fn worktree() -> WorkDirectory {
    WorkDirectory::NewWorktree {
        repository: "/repo".into(),
    }
}

fn feedback() -> Feedback {
    Feedback::try_from("Add a test.".to_owned()).unwrap()
}

impl Sim {
    async fn new() -> Self {
        Self::open(false).await
    }

    async fn open(personal: bool) -> Self {
        let dir = std::env::temp_dir().join(format!("sigo-sim-attempts-{}", Uuid::new_v4()));
        sigo_store::ensure_private_dir(&dir).unwrap();
        let world = Arc::<Mutex<World>>::default();
        let hands = Arc::new(Hands(Arc::clone(&world)));
        let mut sim = Self {
            state: Runtime::open(&dir, hands).await,
            dir,
            world,
            model: Model::default(),
            tasks: 0,
            events: 0,
            names: 0,
        };
        if personal {
            sim.model.personal = true;
            sim.next_task().await;
            return sim;
        }
        sim.next_task().await;
        sim
    }

    fn task(&self) -> TaskId {
        format!("t{}", self.tasks).parse().unwrap()
    }

    async fn next_task(&mut self) {
        self.tasks += 1;
        self.model = Model {
            personal: self.model.personal,
            ..Model::default()
        };
        let new = NewLocalTask {
            id: self.task(),
            title: TaskTitle::try_from("Fix the login page").unwrap(),
            description: TaskDescription::try_from("- [ ] Safari works").unwrap(),
            created_by: if self.model.personal {
                TaskAuthor::Person
            } else {
                TaskAuthor::Bot(bot())
            },
        };
        let work = &self.state;
        let tasks = work.tasks;
        if self.model.personal {
            work.attempts
                .sqlite()
                .write(move |conn| {
                    tasks.create(conn, &new, 1_000).unwrap();
                    Ok(())
                })
                .unwrap();
            self.apply(Op::Lend, 0).await;
            return;
        }
        let task = self.task();
        let taken = work
            .attempts
            .register(&task, move |conn, now| Ok(tasks.create(conn, &new, now)?));
        taken.await.unwrap();
    }

    fn fresh(&mut self, prefix: &str) -> String {
        self.names += 1;
        format!("{prefix}{}", self.names)
    }

    fn input(&mut self, op: Op, detail: u8) -> Input {
        let work = &self.model.work;
        let last = work.attempts.last();
        let last = last.map_or(AttemptId::from_static("none"), |attempt| attempt.id.clone());
        let find = |status: RequestStatus| {
            let found = work.requests.iter().rev().find(|it| it.status == status);
            found.map_or(RequestId::try_from("none").unwrap(), |it| it.id.clone())
        };
        let (open, answered) = (find(RequestStatus::Open), find(RequestStatus::Answered));
        let guarded = work.open_decisions().into_iter().any(|decision| {
            matches!(decision, sigo_attempts::OwnerDecision::Guardrail(request) if request == open)
        });
        let revision = work
            .revisions
            .last()
            .map_or(RevisionNumber(0), |it| it.number);
        let terminal = || {
            LentTerminal(TerminalRef {
                core_id: "core".parse().unwrap(),
                terminal_id: "lent".parse().unwrap(),
            })
        };
        let reply = AgentReply::Option(usize::from(detail % 3));
        let personal = self.model.personal;
        let mut new = || AttemptId::try_from(self.fresh("a")).unwrap();
        match op {
            Op::Dispatch => Input::Supervisor(Bot::Dispatch {
                attempt: new(),
                directory: worktree(),
            }),
            Op::Lend if personal => Input::Owner(Owner::Start {
                attempt: new(),
                place: if detail.is_multiple_of(2) {
                    StartPlace::Terminal {
                        terminal: terminal(),
                        conversation: "session".parse().unwrap(),
                        directory: "/repo".into(),
                    }
                } else {
                    StartPlace::Outside {
                        directory: "/repo".into(),
                    }
                },
            }),
            Op::Lend => Input::Owner(Owner::Lend {
                attempt: new(),
                terminal: terminal(),
                lendable: Ok(()),
                needs_draft: detail.is_multiple_of(2),
            }),
            Op::Asked => Input::System(System::Asked {
                attempt: last,
                request: RequestId::try_from(self.fresh("q")).unwrap(),
                class: match detail % 6 {
                    0 => RequestClass::ReportCommand,
                    1 => RequestClass::Guardrail,
                    2 => RequestClass::SeveralQuestions,
                    _ => RequestClass::Judgeable,
                },
                judge: Judge::Supervisor,
            }),
            Op::Answer => Input::Supervisor(Bot::Answer {
                request: open,
                answer: SupervisorAnswer::Reply(reply),
            }),
            Op::OwnerAnswers if guarded => Input::Owner(Owner::DecideGuardrail {
                request: open,
                decision: GuardrailDecision::Approve,
            }),
            Op::OwnerAnswers => Input::Owner(Owner::AnswerQuestion {
                request: open,
                reply,
            }),
            Op::Correct => Input::Owner(Owner::CorrectAnswer {
                request: answered,
                text: "Use Redis.".to_owned(),
            }),
            Op::Quiet => Input::System(System::WentQuiet { attempt: last }),
            Op::Limit => Input::System(System::LimitReached {
                attempt: last,
                resets_at_ms: i64::from(detail),
            }),
            Op::LimitReset => Input::System(System::LimitReset { attempt: last }),
            Op::Delivered => Input::System(System::ReportedDone {
                evidence: EvidenceId::try_from(last.as_str()).unwrap(),
                attempt: last,
            }),
            Op::GaveUp => Input::System(System::ReportedGaveUp {
                attempt: last,
                summary: "No access.".to_owned(),
            }),
            Op::Lost => Input::System(System::TerminalLost { attempt: last }),
            Op::SendBack => Input::Supervisor(Bot::SendBack {
                result: last,
                attempt: new(),
                feedback: feedback(),
            }),
            Op::Restart => Input::Supervisor(Bot::Restart {
                attempt: new(),
                directory: worktree(),
            }),
            Op::Present => Input::Supervisor(Bot::Present { result: last }),
            Op::RequestChanges => Input::Owner(Owner::RequestChanges {
                revision,
                attempt: new(),
                feedback: feedback(),
            }),
            Op::AnswerFailure => Input::Owner(Owner::AnswerFailure {
                attempt: last,
                text: "Try again.".to_owned(),
            }),
            Op::ReleaseTerminal => Input::Owner(Owner::ReleaseTerminal {
                terminal: terminal(),
            }),
            Op::Accept => Input::Owner(Owner::Accept { revision }),
            Op::Cancel => Input::Owner(Owner::CancelTask),
        }
    }

    /// Gives the same input to the service and to the model.
    async fn apply(&mut self, op: Op, detail: u8) {
        let input = self.input(op, detail);
        self.events += 1;
        let id = EventId::new(format!("e{}", self.events));
        let work = &self.state;
        let stored = work
            .attempts
            .apply(&self.task(), id.clone(), input.clone())
            .await;
        let taken = self.model.take(id, input);
        assert_eq!(stored.is_ok(), taken, "{op:?}: {stored:?}");
        if taken && matches!(op, Op::Lost) {
            let last = self.model.work.attempts.last().unwrap().terminal();
            if let Some(AttemptTerminal::Bot(terminal)) = last {
                let mut world = self.world.lock_unpoisoned();
                world.terminals.insert(terminal.label().clone(), false);
            }
        }
    }

    /// Lets the model see what the service saw in the world.
    fn catch_up(&mut self) {
        let log = std::mem::take(&mut self.world.lock_unpoisoned().log);
        for entry in log {
            match entry {
                Logged::TakenUp(effect) => {
                    let moot = self.model.is_moot(&effect);
                    assert!(!moot, "{effect:?} was taken up for nobody");
                    // An agent that goes on in its terminal starts when it gets its place.
                    if let Effect::SendFeedback { attempt, .. } = effect
                        && self.model.work.attempt(&attempt).unwrap().status == Status::Queued
                    {
                        let id = EventId::new(format!("place:{}", attempt.as_str()));
                        self.model
                            .take(id, Input::System(System::Started { attempt }));
                    }
                }
                Logged::Over(pending, outcome) => {
                    let owed = &mut self.model.owed;
                    let place = owed.iter().position(|it| *it == pending.effect);
                    owed.remove(place.expect("nobody asked for this effect"));
                    if let EffectOutcome::Saw(event) = outcome {
                        let id = EventId::new(format!("effect:{}", pending.id));
                        self.model.take(id, Input::System(event));
                    }
                }
            }
        }
    }

    /// Waits until all effects are carried out or one of them hangs. Says whether one does.
    async fn settle(&mut self) -> bool {
        let settled = async {
            loop {
                if self.world.lock_unpoisoned().hangs {
                    return true;
                }
                let work = &self.state;
                if work.attempts.tasks_with_effects().await.unwrap().is_empty() {
                    return false;
                }
                tokio::time::sleep(Duration::from_micros(200)).await;
            }
        };
        let hangs = tokio::time::timeout(Duration::from_secs(20), settled)
            .await
            .expect("an effect was never carried out");
        self.catch_up();
        hangs
    }

    /// The process dies, and the Runtime starts again. `crash` hits an effect after that.
    async fn restart(&mut self, crash: Option<Boundary>) {
        self.state.shutdown();
        self.state.close().await;
        // Whatever was under way goes with its process.
        tokio::task::yield_now().await;
        {
            let mut world = self.world.lock_unpoisoned();
            world.log.clear();
            world.hangs = false;
            world.crash = crash;
        }
        let hands = Arc::new(Hands(Arc::clone(&self.world)));
        self.state = Runtime::open(&self.dir, hands).await;
    }

    async fn play(&mut self, trace: Vec<Step>) {
        let mut trace = trace.into_iter().peekable();
        while let Some(step) = trace.next() {
            {
                let mut world = self.world.lock_unpoisoned();
                world.crash = step.crash;
                world.bot_is_idle = step.detail % 2 == 1;
            }
            self.apply(step.op, step.detail).await;
            while self.settle().await {
                let next = trace.next_if(|next| next.during_crash);
                if let Some(next) = next {
                    self.apply(next.op, next.detail).await;
                }
                self.restart(next.and_then(|next| next.crash)).await;
            }
            self.check().await;
            if self.model.work.outcome != TaskOutcome::Open {
                self.next_task().await;
            }
        }
        self.restart(None).await;
        assert!(!self.settle().await);
        self.check().await;
    }

    /// What holds whenever nothing is under way.
    async fn check(&self) {
        let work = &self.state;
        let (stored, _) = work.attempts.read(&self.task()).await.unwrap();
        let model = &self.model;
        assert_eq!(stored, model.work, "memory and SQLite differ");

        let lost: Vec<_> = model.owed.iter().filter(|it| !model.is_moot(it)).collect();
        assert!(lost.is_empty(), "never carried out: {lost:?}");

        let world = self.world.lock_unpoisoned();
        let runs = |terminal: &BotTerminal| world.terminals.get(terminal.label()) == Some(&true);
        let mut held = BTreeSet::new();
        for attempt in &model.work.attempts {
            let Some(at @ AttemptTerminal::Bot(terminal)) = attempt.terminal() else {
                continue;
            };
            if model.work.holds(at) {
                held.insert(terminal.label());
            }
            if attempt.status == Status::Running {
                assert!(runs(terminal), "{attempt:?} has no agent");
            }
        }
        let running = world.terminals.iter().filter(|(_, runs)| **runs);
        for (label, _) in running {
            assert!(held.contains(label), "{label:?} is an orphan");
        }
        for request in &model.work.requests {
            if request.status == RequestStatus::Answered {
                let took = world.answered.contains(&request.id);
                assert!(took, "{request:?} was never answered");
            }
        }
    }
}

fn run(trace: Vec<Step>) -> BTreeSet<String> {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    runtime.block_on(async {
        let mut sim = Sim::new().await;
        sim.play(trace).await;
        std::mem::take(&mut sim.world.lock_unpoisoned().hit)
    })
}

proptest! {
    #![proptest_config(sigo_types::proptest_config!(PropTier::Sim))]
    #[test]
    fn sim_attempt_crash_loses_nothing_and_repeats_nothing(trace in trace()) {
        run(trace);
    }
}

#[tokio::test]
async fn a_personal_attempt_survives_crashes_at_each_review_boundary() {
    for boundary in [Boundary::Before, Boundary::After] {
        let mut sim = Sim::open(true).await;
        sim.apply(Op::Asked, 1).await;
        sim.apply(Op::Asked, 3).await;
        sim.restart(None).await;
        sim.check().await;
        sim.play(vec![Step {
            op: Op::Delivered,
            detail: 0,
            crash: Some(boundary),
            during_crash: false,
        }])
        .await;
        assert_eq!(sim.model.work.revisions.len(), 1);
        assert_eq!(sim.model.work.requests, []);
        assert_eq!(sim.world.lock_unpoisoned().traces.len(), 1);
        assert_eq!(sim.world.lock_unpoisoned().hit.len(), 1);
    }
    for end in [Op::GaveUp, Op::Lost] {
        let mut sim = Sim::open(true).await;
        sim.apply(end, 0).await;
        sim.restart(None).await;
        sim.check().await;
        assert!(sim.model.work.unfinished_attempt().is_none());
        assert_eq!(sim.model.work.open_decisions(), []);
        assert!(sim.world.lock_unpoisoned().traces.is_empty());
    }
}

/// The guard of the terminals on a core is stopped as soon as no Attempt needs it, which the loss that
/// it stores brings about itself. The wake-up of the Bot must not depend on who waits for the commit.
#[tokio::test]
async fn effects_follow_a_commit_that_nobody_waits_for_any_more() {
    let mut sim = Sim::new().await;
    sim.apply(Op::Dispatch, 0).await;
    assert!(!sim.settle().await);

    let lost = sim.input(Op::Lost, 0);
    let (id, task) = (EventId::new("lost"), sim.task());
    let work = &sim.state;
    let sqlite = work.attempts.sqlite();
    // Keeps the writer busy until nobody waits for the loss.
    let (go_on, busy) = std::sync::mpsc::channel::<()>();
    let mut first = Box::pin(sqlite.write_async(move |_| {
        busy.recv().unwrap();
        Ok(())
    }));
    let mut storing = Box::pin(work.attempts.apply(&task, id.clone(), lost.clone()));
    std::future::poll_fn(|context| {
        assert!(first.as_mut().poll(context).is_pending());
        assert!(storing.as_mut().poll(context).is_pending());
        std::task::Poll::Ready(())
    })
    .await;
    drop(storing);
    go_on.send(()).unwrap();
    first.await.unwrap();
    while work
        .attempts
        .read(&task)
        .await
        .unwrap()
        .0
        .unfinished_attempt()
        .is_some()
    {
        tokio::time::sleep(Duration::from_millis(1)).await;
    }

    assert!(sim.model.take(id, lost));
    assert!(!sim.settle().await);
    let owed = &sim.model.owed;
    assert!(owed.is_empty(), "never carried out: {owed:?}");
}

/// One way through the work that reaches every effect, with the crash at each boundary in turn,
/// also when the next step arrives before Sigo is back.
#[test]
fn sim_attempt_crash_hits_every_effect_at_both_boundaries() {
    use Op::{
        Accept, Answer, AnswerFailure, Asked, Cancel, Correct, Delivered, Dispatch, GaveUp, Lend,
        Limit, LimitReset, Lost, OwnerAnswers, Present, Quiet, ReleaseTerminal, RequestChanges,
        Restart, SendBack,
    };
    let whole = [
        (Dispatch, 0),
        // Judged by the Bot, corrected by the owner.
        (Asked, 3),
        (Answer, 0),
        (Correct, 0),
        // A guardrail, a report command and several questions.
        (Asked, 1),
        (OwnerAnswers, 0),
        (Asked, 0),
        (Asked, 2),
        (OwnerAnswers, 0),
        (Quiet, 0),
        (Limit, 9),
        (LimitReset, 0),
        (Delivered, 0),
        (SendBack, 0),
        (Delivered, 0),
        (Present, 0),
        (RequestChanges, 0),
        (Lost, 0),
        (Restart, 0),
        (GaveUp, 0),
        (AnswerFailure, 0),
        (Restart, 0),
        (Delivered, 0),
        (Present, 0),
        (Accept, 0),
    ];
    // In a terminal of the owner, which is lost once and then taken back.
    let lent = [
        (Lend, 1),
        (Asked, 3),
        (Answer, 0),
        (Correct, 0),
        (Asked, 1),
        (OwnerAnswers, 0),
        (Quiet, 0),
        (Limit, 9),
        (LimitReset, 0),
        (Delivered, 0),
        (SendBack, 0),
        (Lost, 0),
        (Lend, 0),
        (Quiet, 0),
        (ReleaseTerminal, 0),
        (Cancel, 0),
    ];
    // The terminal is being started when nobody wants it any more.
    let canceled = [(Dispatch, 0), (Cancel, 0)];
    // The first terminal is still to be stopped then.
    let restarted = [(Dispatch, 0), (GaveUp, 1), (Restart, 0), (Cancel, 0)];
    let mut hit = BTreeSet::new();
    for steps in [&whole[..], &lent, &canceled, &restarted] {
        for at in 0..steps.len() {
            for crash in [Boundary::Before, Boundary::After] {
                for during_crash in [false, true] {
                    let trace = steps.iter().enumerate().map(|(index, (op, detail))| Step {
                        op: *op,
                        detail: *detail,
                        crash: (index == at).then_some(crash),
                        during_crash,
                    });
                    hit.extend(run(trace.collect()));
                }
            }
        }
    }
    let kinds = [
        "StartTerminal",
        "GiveRequirements",
        "SendFeedback",
        "Nudge",
        "Continue",
        "AllowReport",
        "SendReply",
        "SendGuardrailDecision",
        "SendCorrection",
        "KeepResult",
        "StopTerminal",
        "ReturnTerminal",
        "WakeSupervisor",
        "AfterSupervisorTurn",
        "HaveDrafted",
        "AskOwner",
    ];
    for kind in kinds {
        for at in ["Before", "After"] {
            assert!(
                hit.contains(&format!("{at} {kind}")),
                "{at} {kind}: {hit:?}"
            );
        }
    }
}
