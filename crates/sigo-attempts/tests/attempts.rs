//! The shell around the Attempt state machine: what commits together, what a crash leaves behind,
//! and what the database refuses (ADR-0104).

mod common;

use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::{Arc, Mutex};

use sigo_attempts::{
    AttemptEffect as Effect, AttemptEnd as End, AttemptExecutor, AttemptId, AttemptInput as Input,
    AttemptRefused as Refused, AttemptStatus as Status, Attempts, AttemptsError, EffectOutcome,
    EventId, EvidenceId, Feedback, LentTerminal, LossReason, OwnerCommand as Owner, OwnerDecision,
    PendingEffect, RequestClass, RequestId, RevisionNumber, StartPlace, SupervisorCommand as Bot,
    SystemEvent as System, TaskOutcome, TaskWork, WorkDirectory,
};
use sigo_store::{SqliteStore, StoreError};
use sigo_tasks::{
    LocalAssignee, LocalTasks, NewLocalTask, RequirementsVersion, TaskAuthor, TaskDescription,
    TaskTitle,
};
use sigo_types::error::DomainError;
use sigo_types::id::{BotId, TaskId, TerminalRef};
use sigo_types::sync::MutexExt;
use sigo_types::time::{FakeClock, UnixMs};
use uuid::Uuid;

struct Bench {
    dir: PathBuf,
    store: SqliteStore,
    tasks: LocalTasks,
    attempts: Attempts,
    clock: Arc<FakeClock>,
}

impl Bench {
    async fn open(dir: &Path) -> Self {
        let store = common::open(dir).await;
        let tasks = LocalTasks::open(&store).await.unwrap();
        let clock = Arc::new(FakeClock::new(UnixMs(1_000)));
        let attempts = Attempts::new(
            store.clone(),
            Arc::new(tasks),
            Arc::<FakeClock>::clone(&clock),
        );
        Self {
            dir: dir.to_owned(),
            store,
            tasks,
            attempts,
            clock,
        }
    }

    /// A fresh database with a Bot that has taken on the Tasks `t1` and `t2`.
    async fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("sigo-attempts-{}", Uuid::new_v4()));
        sigo_store::ensure_private_dir(&dir).unwrap();
        let bench = Self::open(&dir).await;
        bench.take_on("t1").await;
        bench.take_on("t2").await;
        bench
    }

    /// What a crash leaves: the process is gone, the file stays.
    async fn restart(self) -> Self {
        let dir = self.dir.clone();
        self.store.close_async().await;
        Self::open(&dir).await
    }

    fn sqlite(&self) -> &SqliteStore {
        &self.store
    }

    async fn take_on(&self, id: &str) {
        let tasks = self.tasks;
        let new = NewLocalTask {
            id: task(id),
            title: TaskTitle::try_from("Fix the login page").unwrap(),
            description: TaskDescription::try_from("- [ ] Safari works").unwrap(),
            created_by: TaskAuthor::Bot(bot()),
        };
        self.attempts
            .register(&task(id), move |conn, now| {
                Ok(tasks.create(conn, &new, now)?)
            })
            .await
            .unwrap();
    }

    async fn apply(&self, id: &str, event: &str, input: Input) -> Result<TaskWork, AttemptsError> {
        self.attempts
            .apply(&task(id), EventId::new(event), input)
            .await
    }

    /// How many effects of the Task have to wait.
    async fn carry_out(&self, id: &str, executor: &dyn AttemptExecutor) -> usize {
        self.attempts.carry_out(&task(id), executor).await.unwrap()
    }

    async fn work(&self, id: &str) -> TaskWork {
        self.attempts.read(&task(id)).await.unwrap().0
    }

    fn outcome(&self, id: &str) -> TaskOutcome {
        let id = task(id);
        self.sqlite()
            .read(|conn| Ok(self.tasks.read(conn, &id).unwrap().outcome))
            .unwrap()
    }

    /// A Task whose first Attempt delivered and whose result `r1` waits for the owner.
    async fn presented(&self) {
        self.apply("t1", "e1", dispatch("a1")).await.unwrap();
        self.apply("t1", "e2", started("a1")).await.unwrap();
        self.apply("t1", "e3", reported("a1")).await.unwrap();
        self.apply("t1", "e4", present("a1")).await.unwrap();
    }

    fn sql(&self, sql: impl Into<String>) -> Result<(), StoreError> {
        let sql = sql.into();
        self.sqlite()
            .write(move |conn| Ok(conn.execute_batch(&sql)?))
    }
}

fn bot() -> BotId {
    "bot_a".parse().unwrap()
}

fn task(id: &str) -> TaskId {
    id.parse().unwrap()
}

fn attempt(id: &str) -> AttemptId {
    AttemptId::try_from(id).unwrap()
}

fn worktree() -> WorkDirectory {
    WorkDirectory::NewWorktree {
        repository: "/repo".into(),
    }
}

fn dispatch(id: &str) -> Input {
    Input::Supervisor(Bot::Dispatch {
        attempt: attempt(id),
        directory: worktree(),
    })
}

fn lend(id: &str) -> Input {
    Input::Owner(Owner::Lend {
        attempt: attempt(id),
        terminal: LentTerminal(TerminalRef {
            core_id: "core".parse().unwrap(),
            terminal_id: "term".parse().unwrap(),
        }),
        lendable: Ok(()),
        needs_draft: false,
    })
}

fn started(id: &str) -> Input {
    Input::System(System::Started {
        attempt: attempt(id),
    })
}

fn limit_reached(id: &str, resets_at_ms: i64) -> Input {
    Input::System(System::LimitReached {
        attempt: attempt(id),
        resets_at_ms,
    })
}

fn reported(id: &str) -> Input {
    Input::System(System::ReportedDone {
        attempt: attempt(id),
        evidence: EvidenceId::from_static("evidence"),
    })
}

fn present(id: &str) -> Input {
    Input::Supervisor(Bot::Present {
        result: attempt(id),
    })
}

fn accept(revision: u32) -> Input {
    Input::Owner(Owner::Accept {
        revision: RevisionNumber(revision),
    })
}

fn request_changes(revision: u32, id: &str) -> Input {
    Input::Owner(Owner::RequestChanges {
        revision: RevisionNumber(revision),
        attempt: attempt(id),
        feedback: Feedback::try_from("Add a test.".to_owned()).unwrap(),
    })
}

/// Notes every effect and answers each with what `outcome` says.
struct FakeExecutor<F> {
    seen: Mutex<Vec<PendingEffect>>,
    outcome: F,
}

impl<F: Fn(&Effect) -> EffectOutcome + Send + Sync> FakeExecutor<F> {
    fn new(outcome: F) -> Self {
        Self {
            seen: Mutex::default(),
            outcome,
        }
    }

    fn effects(&self) -> Vec<Effect> {
        self.seen
            .lock_unpoisoned()
            .iter()
            .map(|pending| pending.effect.clone())
            .collect()
    }

    fn ids(&self) -> Vec<i64> {
        self.seen.lock_unpoisoned().iter().map(|e| e.id).collect()
    }
}

impl<F: Fn(&Effect) -> EffectOutcome + Send + Sync> AttemptExecutor for FakeExecutor<F> {
    fn carry_out<'a>(
        &'a self,
        effect: &'a PendingEffect,
    ) -> Pin<Box<dyn Future<Output = EffectOutcome> + Send + 'a>> {
        Box::pin(async move {
            self.seen.lock_unpoisoned().push(effect.clone());
            tokio::task::yield_now().await;
            (self.outcome)(&effect.effect)
        })
    }
}

/// Starts terminals and does everything else at once.
fn working_executor() -> FakeExecutor<impl Fn(&Effect) -> EffectOutcome + Send + Sync> {
    FakeExecutor::new(|effect| match effect {
        Effect::StartTerminal { terminal, .. } => EffectOutcome::Saw(System::Started {
            attempt: terminal.label().clone(),
        }),
        _ => EffectOutcome::Done,
    })
}

#[tokio::test]
async fn supervision_survives_restart_and_a_stale_answer_cannot_be_sent() {
    let bench = Bench::new().await;
    bench.apply("t1", "start", lend("a1")).await.unwrap();
    let request = RequestId::try_from("q1".to_owned()).unwrap();
    bench
        .apply(
            "t1",
            "ask",
            Input::System(System::Asked {
                attempt: attempt("a1"),
                request: request.clone(),
                class: RequestClass::Judgeable,
                judge: sigo_attempts::Judge::Supervisor,
            }),
        )
        .await
        .unwrap();
    let answer = Input::Supervisor(Bot::Answer {
        request: request.clone(),
        answer: sigo_attempts::SupervisorAnswer::Reply(sigo_attempts::AgentReply::Option(0)),
    });
    bench.apply("t1", "answer", answer.clone()).await.unwrap();
    let back = Input::Owner(Owner::Assign {
        assignee: LocalAssignee::Person,
    });
    bench.apply("t1", "back", back.clone()).await.unwrap();
    let bench = bench.restart().await;
    let executor = working_executor();
    bench.carry_out("t1", &executor).await;
    assert_eq!(
        executor.effects(),
        [Effect::AskOwner(OwnerDecision::Question(request.clone()))]
    );
    assert_eq!(
        bench.work("t1").await.open_decisions(),
        [OwnerDecision::Question(request)]
    );
    assert_eq!(
        bench.attempts.supervisor_for(&task("t1")).await.unwrap(),
        LocalAssignee::Person
    );
    let bot = LocalAssignee::Bot(bot());
    bench
        .apply(
            "t1",
            "again",
            Input::Owner(Owner::Assign {
                assignee: bot.clone(),
            }),
        )
        .await
        .unwrap();
    bench.apply("t1", "back", back).await.unwrap();
    assert_eq!(
        bench.attempts.supervisor_for(&task("t1")).await.unwrap(),
        bot
    );
    assert!(matches!(
        bench.apply("t1", "late", answer).await,
        Err(AttemptsError::Refused(Refused::NotAskedOfYou))
    ));
    assert_eq!(
        bench.work("t1").await.unfinished_attempt().unwrap().id,
        attempt("a1")
    );
}

#[tokio::test]
async fn everything_the_machine_decided_reads_back_after_a_restart() {
    let bench = Bench::new().await;
    let steps = [
        dispatch("a1"),
        started("a1"),
        limit_reached("a1", 9_000),
        Input::System(System::LimitReset {
            attempt: attempt("a1"),
        }),
        Input::System(System::Asked {
            attempt: attempt("a1"),
            request: RequestId::try_from("q1").unwrap(),
            class: RequestClass::Guardrail,
            judge: sigo_attempts::Judge::Supervisor,
        }),
        Input::System(System::Asked {
            attempt: attempt("a1"),
            request: RequestId::try_from("q2").unwrap(),
            class: RequestClass::Judgeable,
            judge: sigo_attempts::Judge::Supervisor,
        }),
        Input::Supervisor(Bot::Answer {
            request: RequestId::try_from("q2").unwrap(),
            answer: sigo_attempts::SupervisorAnswer::Reply(sigo_attempts::AgentReply::Option(0)),
        }),
        Input::System(System::ReplySent {
            request: RequestId::try_from("q2").unwrap(),
        }),
        Input::Owner(Owner::CorrectAnswer {
            request: RequestId::try_from("q2").unwrap(),
            text: "Use Redis.".to_owned(),
        }),
        reported("a1"),
        present("a1"),
        request_changes(1, "a2"),
        Input::System(System::TerminalLost {
            attempt: attempt("a2"),
        }),
        Input::Supervisor(Bot::Restart {
            attempt: attempt("a3"),
            directory: worktree(),
        }),
        Input::System(System::StartFailed {
            attempt: attempt("a3"),
            reason: "No disk space.".to_owned(),
        }),
    ];
    let mut last = TaskWork::default();
    for (index, input) in steps.into_iter().enumerate() {
        last = bench
            .apply("t1", &format!("e{index}"), input)
            .await
            .unwrap();
        assert_eq!(bench.work("t1").await, last, "after step {index}");
    }
    assert_eq!(last.failure_questions.len(), 1);
    assert_eq!(bench.restart().await.work("t1").await, last);
}

#[tokio::test]
async fn a_repeated_input_changes_nothing_and_has_no_second_effect() {
    let bench = Bench::new().await;
    let first = bench.apply("t1", "e1", dispatch("a1")).await.unwrap();
    let again = bench.apply("t1", "e1", dispatch("a1")).await.unwrap();
    assert_eq!(again, first);

    let bench = bench.restart().await;
    assert_eq!(
        bench.apply("t1", "e1", dispatch("a1")).await.unwrap(),
        first
    );
    let executor = working_executor();
    bench
        .attempts
        .carry_out(&task("t1"), &executor)
        .await
        .unwrap();
    assert_eq!(executor.effects().len(), 1);
}

#[tokio::test]
async fn an_effect_survives_a_crash_and_is_handed_out_again_under_the_same_id() {
    let bench = Bench::new().await;
    bench.apply("t1", "e1", dispatch("a1")).await.unwrap();

    // Crash one: the transition is stored and nothing was carried out.
    let bench = bench.restart().await;
    assert_eq!(
        bench.attempts.tasks_with_effects().await.unwrap(),
        [task("t1")]
    );

    // Crash two: the terminal was started, but the process died before that was stored.
    let dies = FakeExecutor::new(|_: &Effect| panic!("the process dies"));
    let attempts = bench.attempts.clone();
    let dies = Arc::new(dies);
    let died = {
        let dies = Arc::clone(&dies);
        tokio::task::LocalSet::new()
            .run_until(async move {
                tokio::task::spawn_local(async move {
                    attempts.carry_out(&task("t1"), dies.as_ref()).await
                })
                .await
            })
            .await
    };
    assert!(died.unwrap_err().is_panic());

    let bench = bench.restart().await;
    let executor = working_executor();
    let left = bench.attempts.carry_out(&task("t1"), &executor).await;
    assert_eq!(left.unwrap(), 0);
    assert_eq!(executor.ids(), dies.ids());
    assert_eq!(bench.work("t1").await.attempts[0].status, Status::Running);
    assert_eq!(
        bench.attempts.tasks_with_effects().await.unwrap(),
        Vec::new()
    );
}

#[tokio::test]
async fn an_effect_that_must_wait_stays_and_holds_up_nothing() {
    let bench = Bench::new().await;
    bench.presented().await;
    let busy = FakeExecutor::new(|effect: &Effect| match effect {
        Effect::AskOwner(_) => EffectOutcome::NotYet,
        _ => EffectOutcome::Done,
    });
    let task = task("t1");
    assert_eq!(bench.attempts.carry_out(&task, &busy).await.unwrap(), 1);
    assert_eq!(
        bench.attempts.tasks_with_effects().await.unwrap(),
        vec![task.clone()]
    );

    let ready = working_executor();
    assert_eq!(bench.attempts.carry_out(&task, &ready).await.unwrap(), 0);
    assert_eq!(
        ready.effects(),
        [Effect::AskOwner(OwnerDecision::Review(RevisionNumber(1)))]
    );
}

#[tokio::test]
async fn a_new_agent_waits_until_the_old_one_has_ended() {
    let bench = Bench::new().await;
    bench.apply("t1", "e1", dispatch("a1")).await.unwrap();
    bench.apply("t1", "e2", started("a1")).await.unwrap();
    bench
        .attempts
        .carry_out(&task("t1"), &working_executor())
        .await
        .unwrap();
    let gave_up = System::ReportedGaveUp {
        attempt: attempt("a1"),
        summary: "No access".to_owned(),
    };
    bench
        .apply("t1", "e3", Input::System(gave_up))
        .await
        .unwrap();
    let restart = Bot::Restart {
        attempt: attempt("a2"),
        directory: worktree(),
    };
    bench
        .apply("t1", "e4", Input::Supervisor(restart))
        .await
        .unwrap();

    let runs_on = FakeExecutor::new(|effect: &Effect| match effect {
        Effect::StopTerminal(_) => EffectOutcome::NotYet,
        Effect::StartTerminal { .. } => panic!("two agents work one Task"),
        _ => EffectOutcome::Done,
    });
    let task = task("t1");
    assert_eq!(bench.attempts.carry_out(&task, &runs_on).await.unwrap(), 2);
    let ended = working_executor();
    assert_eq!(bench.attempts.carry_out(&task, &ended).await.unwrap(), 0);
    assert!(matches!(
        ended.effects()[..],
        [Effect::StopTerminal(_), Effect::StartTerminal { .. }]
    ));
}

/// Three Attempts that run in Bot terminals, on `t1` to `t3`, and the Tasks `t4` and `t5`.
async fn three_at_work() -> Bench {
    let bench = Bench::new().await;
    for id in ["t3", "t4", "t5"] {
        bench.take_on(id).await;
    }
    for (id, name) in [("t1", "a1"), ("t2", "a2"), ("t3", "a3")] {
        bench.apply(id, "e1", dispatch(name)).await.unwrap();
        assert_eq!(bench.carry_out(id, &working_executor()).await, 0);
        assert_eq!(bench.work(id).await.attempts[0].status, Status::Running);
    }
    bench
}

#[tokio::test]
async fn the_fourth_attempt_waits_for_a_place_and_the_oldest_goes_first() {
    let bench = three_at_work().await;
    bench.apply("t4", "e1", dispatch("a4")).await.unwrap();
    bench.apply("t5", "e1", dispatch("a5")).await.unwrap();
    let executor = working_executor();
    for id in ["t4", "t5"] {
        assert_eq!(bench.carry_out(id, &executor).await, 1);
        assert_eq!(bench.work(id).await.attempts[0].status, Status::Queued);
    }
    assert_eq!(executor.effects(), []);

    // One that waits for its limit is not over.
    bench
        .apply("t2", "limit", limit_reached("a2", 9_000))
        .await
        .unwrap();
    assert_eq!(bench.carry_out("t4", &executor).await, 1);

    bench.apply("t1", "e3", reported("a1")).await.unwrap();
    assert_eq!(bench.carry_out("t5", &executor).await, 1, "it came later");
    assert_eq!(bench.carry_out("t4", &executor).await, 0);
    assert_eq!(bench.work("t4").await.attempts[0].status, Status::Running);
    assert_eq!(bench.carry_out("t5", &executor).await, 1);

    // A place that nobody waits for any more is not held.
    let bench = bench.restart().await;
    bench
        .apply("t2", "stop", Input::Owner(Owner::CancelTask))
        .await
        .unwrap();
    assert_eq!(bench.carry_out("t5", &executor).await, 0);
    assert_eq!(bench.work("t5").await.attempts[0].status, Status::Running);
}

#[tokio::test]
async fn an_attempt_that_is_being_started_has_its_place() {
    let bench = Bench::new().await;
    for id in ["t3", "t4"] {
        bench.take_on(id).await;
    }
    let core_is_away = FakeExecutor::new(|_: &Effect| EffectOutcome::NotYet);
    for (id, name) in [("t1", "a1"), ("t2", "a2"), ("t3", "a3"), ("t4", "a4")] {
        bench.apply(id, "e1", dispatch(name)).await.unwrap();
        assert_eq!(bench.carry_out(id, &core_is_away).await, 1);
    }
    assert_eq!(core_is_away.effects().len(), 3);
    let fails = FakeExecutor::new(|effect: &Effect| match effect {
        Effect::StartTerminal { terminal, .. } => EffectOutcome::Saw(System::StartFailed {
            attempt: terminal.label().clone(),
            reason: "No disk space.".to_owned(),
        }),
        _ => EffectOutcome::Done,
    });
    assert_eq!(bench.carry_out("t1", &fails).await, 0);
    assert_eq!(bench.carry_out("t4", &working_executor()).await, 0);
    assert_eq!(bench.work("t4").await.attempts[0].status, Status::Running);
}

#[tokio::test]
async fn a_lent_terminal_needs_no_place_and_takes_none() {
    let bench = three_at_work().await;
    bench.apply("t4", "e1", lend("b1")).await.unwrap();
    assert_eq!(bench.work("t4").await.attempts[0].status, Status::Running);
    assert_eq!(bench.carry_out("t4", &working_executor()).await, 0);

    let bench = Bench::new().await;
    for id in ["t3", "t4"] {
        bench.take_on(id).await;
    }
    bench.apply("t1", "e1", lend("b1")).await.unwrap();
    for (id, name) in [("t2", "a2"), ("t3", "a3"), ("t4", "a4")] {
        bench.apply(id, "e1", dispatch(name)).await.unwrap();
        assert_eq!(bench.carry_out(id, &working_executor()).await, 0, "{id}");
    }
}

#[tokio::test]
async fn work_that_goes_on_waits_for_a_place_and_then_gets_its_feedback() {
    let bench = Bench::new().await;
    for id in ["t3", "t4"] {
        bench.take_on(id).await;
    }
    bench.presented().await;
    assert_eq!(bench.carry_out("t1", &working_executor()).await, 0);
    for (id, name) in [("t2", "b1"), ("t3", "b2"), ("t4", "b3")] {
        bench.apply(id, "e1", dispatch(name)).await.unwrap();
        assert_eq!(bench.carry_out(id, &working_executor()).await, 0);
    }
    bench
        .apply("t1", "changes", request_changes(1, "a2"))
        .await
        .unwrap();
    let executor = working_executor();
    assert_eq!(bench.carry_out("t1", &executor).await, 1);
    assert_eq!(executor.effects(), []);
    assert_eq!(bench.work("t1").await.attempts[1].status, Status::Queued);

    bench.apply("t2", "e3", reported("b1")).await.unwrap();
    assert_eq!(bench.carry_out("t1", &executor).await, 0);
    assert!(matches!(
        executor.effects()[..],
        [Effect::SendFeedback { .. }]
    ));
    let (work, records) = bench.attempts.read(&task("t1")).await.unwrap();
    assert_eq!(work.attempts[1].status, Status::Running);
    assert_eq!(records[1].started_at_ms, Some(1_000));
}

#[tokio::test]
async fn time_spent_waiting_for_a_limit_is_kept_apart() {
    let bench = Bench::new().await;
    bench.apply("t1", "e1", dispatch("a1")).await.unwrap();
    bench.apply("t1", "e2", started("a1")).await.unwrap();
    let waited =
        async |bench: &Bench| bench.attempts.read(&task("t1")).await.unwrap().1[0].limit_waited_ms;
    let reset = || {
        Input::System(System::LimitReset {
            attempt: attempt("a1"),
        })
    };
    let second = std::time::Duration::from_secs(1);

    bench.clock.advance(second);
    bench
        .apply("t1", "e3", limit_reached("a1", 5_000))
        .await
        .unwrap();
    bench.clock.advance(second);
    // The same wait, with a reset that moved.
    bench
        .apply("t1", "e4", limit_reached("a1", 6_000))
        .await
        .unwrap();
    bench.clock.advance(second);
    assert_eq!(waited(&bench).await, 0);
    bench.apply("t1", "e5", reset()).await.unwrap();
    assert_eq!(waited(&bench).await, 2_000);

    bench.clock.advance(second);
    bench
        .apply("t1", "e6", limit_reached("a1", 9_000))
        .await
        .unwrap();
    bench.clock.advance(second);
    bench.apply("t1", "e7", reset()).await.unwrap();
    assert_eq!(waited(&bench).await, 3_000);
}

#[tokio::test]
async fn two_callers_never_carry_out_one_effect_twice() {
    let bench = Bench::new().await;
    bench.apply("t1", "e1", dispatch("a1")).await.unwrap();
    let executor = working_executor();
    let task = task("t1");
    let (one, two) = tokio::join!(
        bench.attempts.carry_out(&task, &executor),
        bench.attempts.carry_out(&task, &executor)
    );
    assert_eq!((one.unwrap(), two.unwrap()), (0, 0));
    assert_eq!(executor.effects().len(), 1);
}

#[tokio::test]
async fn an_agent_is_not_started_for_an_attempt_that_ended_meanwhile() {
    let bench = Bench::new().await;
    bench.apply("t1", "e1", dispatch("a1")).await.unwrap();
    bench
        .apply("t1", "e2", Input::Owner(Owner::CancelTask))
        .await
        .unwrap();
    let executor = working_executor();
    bench
        .attempts
        .carry_out(&task("t1"), &executor)
        .await
        .unwrap();
    assert!(
        !executor
            .effects()
            .iter()
            .any(|effect| matches!(effect, Effect::StartTerminal { .. })),
        "{:?}",
        executor.effects()
    );
}

#[tokio::test]
async fn a_second_terminal_cannot_start_work_on_the_same_task() {
    let bench = Bench::new().await;
    let first = bench.apply("t1", "e1", dispatch("a1")).await.unwrap();
    let refused = bench.apply("t1", "e2", lend("a2")).await.unwrap_err();
    assert!(matches!(
        refused,
        AttemptsError::Refused(Refused::AttemptUnfinished { attempt: active }) if active == attempt("a1")
    ));
    assert_eq!(bench.work("t1").await, first);
}

#[tokio::test]
async fn one_terminal_has_one_unfinished_attempt_across_tasks() {
    let bench = Bench::new().await;
    bench.apply("t1", "e1", lend("a1")).await.unwrap();
    let before = bench.work("t2").await;
    let busy = bench.apply("t2", "e1", lend("a2")).await.unwrap_err();
    assert!(matches!(busy, AttemptsError::TerminalBusy), "{busy:?}");
    assert_eq!(
        bench.work("t2").await,
        before,
        "a refused loan left something"
    );

    bench
        .apply("t1", "e2", Input::Owner(Owner::CancelTask))
        .await
        .unwrap();
    bench.apply("t2", "e2", lend("a2")).await.unwrap();
}

#[tokio::test]
async fn an_attempt_id_is_taken_on_every_task() {
    let bench = Bench::new().await;
    bench.apply("t1", "e1", dispatch("a1")).await.unwrap();
    let taken = bench.apply("t2", "e1", lend("a1")).await.unwrap_err();
    assert!(
        matches!(taken, AttemptsError::Refused(Refused::IdTaken { .. })),
        "{taken:?}"
    );
}

#[tokio::test]
async fn accepting_closes_the_task_in_the_same_commit() {
    let bench = Bench::new().await;
    bench.presented().await;
    bench.apply("t1", "ok", accept(1)).await.unwrap();
    assert_eq!(
        bench.outcome("t1"),
        TaskOutcome::Accepted(RevisionNumber(1))
    );
    assert_eq!(bench.outcome("t2"), TaskOutcome::Open);
}

#[tokio::test]
async fn an_older_revision_cannot_be_accepted() {
    let bench = Bench::new().await;
    bench.presented().await;
    bench
        .apply("t1", "changes", request_changes(1, "a2"))
        .await
        .unwrap();
    bench.apply("t1", "go", started("a2")).await.unwrap();
    bench.apply("t1", "e5", reported("a2")).await.unwrap();
    bench.apply("t1", "e6", present("a2")).await.unwrap();

    let stale = bench.apply("t1", "stale", accept(1)).await.unwrap_err();
    assert!(
        matches!(stale, AttemptsError::Refused(Refused::DecisionClosed)),
        "{stale:?}"
    );
    assert_eq!(bench.outcome("t1"), TaskOutcome::Open);
    bench.apply("t1", "ok", accept(2)).await.unwrap();
}

/// The Task, the state, the input ID and the effects are four writes and one commit.
#[tokio::test]
async fn a_failure_at_any_write_stores_nothing() {
    for write in [
        "UPDATE ON task_tasks",
        "INSERT ON task_delivery_revisions",
        "INSERT ON attempt_inputs",
        "INSERT ON attempt_effects",
    ] {
        let bench = Bench::new().await;
        bench.apply("t1", "e1", dispatch("a1")).await.unwrap();
        bench.apply("t1", "e2", started("a1")).await.unwrap();
        bench.apply("t1", "e3", reported("a1")).await.unwrap();
        let before = bench.work("t1").await;
        bench
            .sql(format!(
                "CREATE TRIGGER fail BEFORE {write} BEGIN SELECT RAISE(ABORT, 'disk'); END"
            ))
            .unwrap();
        bench.apply("t1", "e4", present("a1")).await.unwrap_err();
        bench.sql("DROP TRIGGER fail").unwrap();
        assert_eq!(bench.work("t1").await, before, "{write}");
        // The Task takes `r1` now, so it did not keep it from the failed try either.
        bench.apply("t1", "e4", present("a1")).await.unwrap();
    }
}

#[tokio::test]
async fn an_attempt_keeps_the_requirements_it_was_given() {
    let bench = Bench::new().await;
    bench.apply("t1", "e1", dispatch("a1")).await.unwrap();
    let (tasks, id) = (bench.tasks, task("t1"));
    bench
        .sqlite()
        .write(move |conn| {
            tasks
                .edit(
                    conn,
                    &id,
                    RequirementsVersion(1),
                    &TaskTitle::try_from("Fix the sign-up page").unwrap(),
                    &TaskDescription::try_from("").unwrap(),
                    2_000,
                )
                .unwrap();
            Ok(())
        })
        .unwrap();
    let given = bench
        .attempts
        .requirements_of(&task("t1"), &attempt("a1"))
        .await
        .unwrap();
    assert_eq!(given.title.as_str(), "Fix the login page");
}

#[tokio::test]
async fn unfinished_work_and_waiting_effects_keep_the_runtime_awake() {
    struct TakesNothing;
    impl AttemptExecutor for TakesNothing {
        fn carry_out<'a>(
            &'a self,
            _effect: &'a PendingEffect,
        ) -> Pin<Box<dyn Future<Output = EffectOutcome> + Send + 'a>> {
            unreachable!("it takes nothing")
        }

        fn takes<'a>(
            &'a self,
            _effect: &'a PendingEffect,
        ) -> Pin<Box<dyn Future<Output = bool> + Send + 'a>> {
            Box::pin(std::future::ready(false))
        }
    }

    let bench = Bench::new().await;
    let executor = working_executor();
    let unfinished = async |executor: &dyn AttemptExecutor| {
        bench.attempts.has_unfinished_work(executor).await.unwrap()
    };
    assert!(!unfinished(&executor).await);
    bench.apply("t1", "e1", dispatch("a1")).await.unwrap();
    assert!(unfinished(&executor).await && unfinished(&TakesNothing).await);

    let bench = Bench::new().await;
    bench.presented().await;
    let unfinished = async |executor: &dyn AttemptExecutor| {
        bench.attempts.has_unfinished_work(executor).await.unwrap()
    };
    assert!(unfinished(&executor).await);
    // The Attempt has ended, and nobody here can carry out what is left.
    assert!(!unfinished(&TakesNothing).await);
}

#[tokio::test]
async fn an_effect_nobody_takes_stays_and_holds_nothing_back() {
    struct TakesNoWake(FakeExecutor<fn(&Effect) -> EffectOutcome>);
    impl AttemptExecutor for TakesNoWake {
        fn carry_out<'a>(
            &'a self,
            effect: &'a PendingEffect,
        ) -> Pin<Box<dyn Future<Output = EffectOutcome> + Send + 'a>> {
            self.0.carry_out(effect)
        }

        fn takes<'a>(
            &'a self,
            effect: &'a PendingEffect,
        ) -> Pin<Box<dyn Future<Output = bool> + Send + 'a>> {
            Box::pin(std::future::ready(!matches!(
                effect.effect,
                Effect::WakeSupervisor(_)
            )))
        }
    }

    let bench = Bench::new().await;
    bench.presented().await;
    let executor = TakesNoWake(FakeExecutor::new(|_| EffectOutcome::Done));
    bench
        .attempts
        .carry_out(&task("t1"), &executor)
        .await
        .unwrap();
    assert!(matches!(
        executor.0.effects().as_slice(),
        [Effect::AfterSupervisorTurn { .. }, Effect::AskOwner(_)]
    ));
    assert_eq!(
        bench.attempts.tasks_with_effects().await.unwrap(),
        [task("t1")]
    );
}

#[tokio::test]
async fn an_unreadable_row_is_an_error_and_never_a_default() {
    let bench = Bench::new().await;
    bench.presented().await;
    for (damage, repair) in [
        (
            "UPDATE attempt_history SET origin = '\"borrowed\"'",
            "UPDATE attempt_history SET origin = '\"dispatched\"'",
        ),
        (
            "UPDATE attempt_history SET ending = '{\"delivered\":7}'",
            "UPDATE attempt_history SET ending = '{\"delivered\":\"evidence\"}'",
        ),
        (
            "UPDATE task_delivery_revisions SET review = '\"pending\"'",
            "UPDATE task_delivery_revisions SET review = '\"open\"'",
        ),
    ] {
        bench.sql(damage).unwrap();
        let error = bench.attempts.read(&task("t1")).await.unwrap_err();
        assert!(
            matches!(error, AttemptsError::Unreadable { .. }),
            "{damage}: {error:?}"
        );
        let cause = std::error::Error::source(&error);
        assert!(
            cause
                .and_then(|it| it.downcast_ref::<serde_json::Error>())
                .is_some(),
            "{damage}: {cause:?}"
        );
        bench.apply("t1", "ok", accept(1)).await.unwrap_err();
        assert_eq!(bench.outcome("t1"), TaskOutcome::Open, "{damage}");
        bench.sql(repair).unwrap();
    }
    bench.apply("t1", "ok", accept(1)).await.unwrap();
}

/// The stored text is a contract (ADR-0090): changing it needs a migration.
#[tokio::test]
async fn the_stored_form_is_pinned() {
    let bench = Bench::new().await;
    bench.presented().await;
    bench
        .apply("t1", "changes", request_changes(1, "a2"))
        .await
        .unwrap();
    let Input::Owner(Owner::Lend {
        attempt, terminal, ..
    }) = lend("b1")
    else {
        unreachable!("lend makes this input");
    };
    let loan = Owner::Lend {
        attempt,
        terminal,
        lendable: Ok(()),
        needs_draft: true,
    };
    bench.apply("t2", "e1", Input::Owner(loan)).await.unwrap();
    let rows: Vec<String> = bench
        .sqlite()
        .read(|conn| {
            let mut found = Vec::new();
            for sql in [
                "SELECT id || ' ' || terminal || ' ' || origin || ' ' || status || ' ' ||
                    COALESCE(ending, '-') || ' ' || COALESCE(directory, '-') FROM attempt_history ORDER BY id",
                "SELECT terminal || ' ' || hold FROM attempt_terminals ORDER BY terminal",
                "SELECT number || ' ' || review FROM task_delivery_revisions",
                "SELECT effect FROM attempt_effects ORDER BY id",
            ] {
                let mut statement = conn.prepare(sql)?;
                let rows = statement.query_map([], |row| row.get::<_, String>(0))?;
                found.extend(rows.collect::<Result<Vec<_>, _>>()?);
            }
            Ok(found)
        })
        .unwrap();
    assert_eq!(
        rows,
        [
            r#"a1 {"bot":"a1"} "dispatched" ended {"delivered":"evidence"} {"new_worktree":{"repository":"/repo"}}"#,
            r#"a2 {"bot":"a1"} {"changes_requested":1} queued - -"#,
            r#"b1 {"lent":{"coreId":"core","terminalId":"term"}} "lent" running - -"#,
            r#"{"bot":"a1"} held"#,
            r#"{"lent":{"coreId":"core","terminalId":"term"}} held"#,
            r#"1 "changes_requested""#,
            r#"{"wake_supervisor":{"attempt_ended":"a1"}}"#,
            r#"{"ask_owner":{"review":1}}"#,
            r#"{"send_feedback":{"attempt":"a2","feedback":"Add a test."}}"#,
            r#"{"wake_supervisor":{"lent":"b1"}}"#,
            r#"{"give_requirements":{"attempt":"b1"}}"#,
        ]
    );
    assert_eq!(
        bench.work("t1").await.attempts[0].status,
        Status::Ended(End::Delivered(EvidenceId::from_static("evidence")))
    );
}

#[tokio::test]
async fn a_store_error_reaches_the_client_as_one() {
    let bench = Bench::new().await;
    let missing = bench.attempts.read(&task("t9")).await.unwrap_err();
    assert_eq!(DomainError::from(missing).code, "task_not_found");
}

#[tokio::test]
async fn personal_work_recovers_without_a_bot_or_a_published_snapshot() {
    let dir = std::env::temp_dir().join(format!("sigo-attempts-{}", Uuid::new_v4()));
    sigo_store::ensure_private_dir(&dir).unwrap();
    let bench = Bench::open(&dir).await;
    let tasks = bench.tasks;
    let new = NewLocalTask {
        id: task("t1"),
        title: TaskTitle::try_from("Fix the login page").unwrap(),
        description: TaskDescription::try_from("- [ ] Safari works").unwrap(),
        created_by: TaskAuthor::Person,
    };
    bench
        .sqlite()
        .write(move |conn| {
            tasks.create(conn, &new, 1_000).unwrap();
            Ok(())
        })
        .unwrap();
    let Input::Owner(Owner::Lend { terminal, .. }) = lend("a1") else {
        unreachable!()
    };
    let start = Input::Owner(Owner::Start {
        attempt: attempt("a1"),
        place: StartPlace::Terminal {
            terminal,
            conversation: "session".parse().unwrap(),
            directory: "/repo".into(),
        },
    });
    let running = bench.apply("t1", "start", start).await.unwrap();
    let bench = bench.restart().await;
    assert!(sigo_host_state::has_unfinished_attempts(&dir));
    assert_eq!(bench.work("t1").await, running);
    let executor = working_executor();
    assert!(bench.attempts.has_unfinished_work(&executor).await.unwrap());
    let ended = bench.apply("t1", "done", reported("a1")).await.unwrap();
    assert_eq!(
        ended.open_decisions(),
        [OwnerDecision::Review(RevisionNumber(1))]
    );
    assert_eq!(
        bench.apply("t1", "done", reported("a1")).await.unwrap(),
        ended
    );
    let bench = bench.restart().await;
    assert_eq!(bench.carry_out("t1", &executor).await, 0);
    assert_eq!(
        executor.effects(),
        [Effect::AskOwner(OwnerDecision::Review(RevisionNumber(1)))]
    );
    assert_eq!(bench.work("t1").await, ended);
    assert!(!bench.attempts.has_unfinished_work(&executor).await.unwrap());
    assert!(!sigo_host_state::has_unfinished_attempts(&dir));
}

fn in_terminal(terminal: &str, conversation: &str) -> StartPlace {
    StartPlace::Terminal {
        terminal: LentTerminal(TerminalRef {
            core_id: "core".parse().unwrap(),
            terminal_id: terminal.parse().unwrap(),
        }),
        conversation: conversation.parse().unwrap(),
        directory: "/repo".into(),
    }
}

fn workspace_request() -> sigo_attempts::WorkspaceStart {
    sigo_attempts::WorkspaceStart {
        recovery_generation: 7,
        service: "https://example.test".into(),
        account: "account".parse().unwrap(),
        workspace: "pay".parse().unwrap(),
        task: task("t1"),
        environment: "computer".parse().unwrap(),
        agent: "Claude Code".into(),
        title: "Original".into(),
        description: "Fix the bug".into(),
        place: in_terminal("term", "conversation"),
        active_work: None,
        take_over: false,
    }
}

#[tokio::test]
async fn workspace_start_survives_restart_and_reissues_only_the_original_work() {
    let bench = Bench::new().await;
    let mut request = workspace_request();
    request.title = "A".repeat(500);
    request.description = format!("    Code block\n{}\n", "x".repeat(20_001));
    let first = bench
        .attempts
        .start_workspace(request.clone())
        .await
        .unwrap();
    assert_eq!(first.requirements.title.as_str(), request.title);
    assert_eq!(first.requirements.description.as_str(), request.description);
    let queued = bench
        .attempts
        .pending_workspace_writes()
        .await
        .unwrap()
        .into_iter()
        .next()
        .unwrap();
    assert_eq!(queued.mutation, "tasks.startWork");
    assert_eq!(queued.recovery_generation, 7);
    assert_eq!(queued.first_attempt_at, 1000);
    assert_eq!(
        queued.payload,
        serde_json::json!({
            "taskId": "t1", "environmentId": "computer", "agentName": "Claude Code", "startedAt": 1000
        })
    );
    let bench = bench.restart().await;
    request.title = "Edited".into();
    request.description = "New words".into();
    let again = bench
        .attempts
        .start_workspace(request.clone())
        .await
        .unwrap();
    assert_eq!(again.requirements, first.requirements);
    assert_ne!(again.token, first.token);
    assert!(matches!(
        bench.attempts.reporting(&first.token).await,
        Err(AttemptsError::ReportUnknown)
    ));
    let reporting = bench.attempts.reporting(&again.token).await.unwrap();
    assert_eq!(reporting.assignee, LocalAssignee::Person);
    let at = reporting.terminal.unwrap();
    assert_eq!(at.conversation, Some("conversation".parse().unwrap()));
    assert_eq!(reporting.directory, Some("/repo".into()));
    let mut other_conversation = request.clone();
    other_conversation.place = in_terminal("term", "other");
    assert!(matches!(
        bench.attempts.start_workspace(other_conversation).await,
        Err(AttemptsError::AlreadyWorked)
    ));
    request.task = task("t2");
    assert!(matches!(
        bench.attempts.start_workspace(request).await,
        Err(AttemptsError::TerminalBusy)
    ));
    assert_eq!(
        bench
            .attempts
            .pending_workspace_writes()
            .await
            .unwrap()
            .into_iter()
            .next()
            .unwrap(),
        queued
    );
    bench.attempts.ack_workspace_write(queued.id).await.unwrap();
    assert_eq!(bench.attempts.pending_workspace_writes().await.unwrap(), []);
}

#[tokio::test]
async fn losing_workspace_work_records_only_one_end_and_no_decision() {
    let bench = Bench::new().await;
    let started = bench
        .attempts
        .start_workspace(workspace_request())
        .await
        .unwrap();
    let work = bench.attempts.running().await.unwrap().pop().unwrap();
    let start = bench
        .attempts
        .pending_workspace_writes()
        .await
        .unwrap()
        .into_iter()
        .next()
        .unwrap();
    bench
        .attempts
        .ack_workspace_write(start.id.clone())
        .await
        .unwrap();
    assert!(bench.attempts.lose(&work.task, &work.attempt).await);
    let bench = bench.restart().await;
    assert!(bench.attempts.lose(&work.task, &work.attempt).await);
    let (state, _) = bench.attempts.read(&work.task).await.unwrap();
    assert!(state.unfinished_attempt().is_none());
    assert!(matches!(
        state.attempts[0].status,
        Status::Ended(End::Lost(_))
    ));
    assert_eq!(state.failure_questions, []);
    assert_eq!(bench.attempts.tasks_with_effects().await.unwrap(), []);
    assert!(matches!(
        bench.attempts.reporting(&started.token).await,
        Err(AttemptsError::ReportTooLate)
    ));
    let end = bench
        .attempts
        .pending_workspace_writes()
        .await
        .unwrap()
        .into_iter()
        .next()
        .unwrap();
    assert_eq!(end.mutation, "tasks.endWork");
    assert_eq!(end.payload["workId"], start.id.as_str());
    assert_eq!(end.payload["outcome"], "lost");
    bench.attempts.ack_workspace_write(end.id).await.unwrap();
    assert_eq!(bench.attempts.pending_workspace_writes().await.unwrap(), []);
}

#[tokio::test]
async fn workspace_reports_follow_the_start_after_restart_without_publishing_private_data() {
    for outcome in ["completed", "abandoned"] {
        let bench = Bench::new().await;
        let started = bench
            .attempts
            .start_workspace(workspace_request())
            .await
            .unwrap();
        let summary = "What the agent says";
        let published = sigo_types::delivery::Report {
            summary: summary.into(),
            findings: Vec::new(),
            checks: Vec::new(),
            pull_request: None,
            files: Vec::new(),
            source: sigo_types::delivery::Source::NotRecorded,
        };
        let evidence = (outcome == "completed").then(|| sigo_attempts::evidence::Evidence {
            summary: summary.into(),
            changes: sigo_attempts::evidence::Changes::NotCaptured {
                why: "Private".into(),
            },
            commands: sigo_attempts::evidence::Commands::NotRead {
                why: "Private".into(),
            },
            checks: Vec::new(),
            conclusion: String::new(),
            published: Some(published),
        });
        let work = bench.attempts.running().await.unwrap().pop().unwrap();
        bench
            .attempts
            .report(&started.token, summary.into(), evidence)
            .await
            .unwrap();
        let bench = bench.restart().await;
        let (state, _) = bench.attempts.read(&work.task).await.unwrap();
        assert!(state.unfinished_attempt().is_none());
        assert_eq!(state.revisions, []);
        assert!(sigo_host_state::has_unfinished_attempts(&bench.dir));
        assert_eq!(bench.attempts.tasks_with_effects().await.unwrap(), []);
        let start = bench
            .attempts
            .pending_workspace_writes()
            .await
            .unwrap()
            .into_iter()
            .next()
            .unwrap();
        bench
            .attempts
            .ack_workspace_write(start.id.clone())
            .await
            .unwrap();
        let end = bench
            .attempts
            .pending_workspace_writes()
            .await
            .unwrap()
            .into_iter()
            .next()
            .unwrap();
        assert_ne!(start.id, end.id);
        let (mutation, payload) = if outcome == "completed" {
            let payload = serde_json::json!({
                "taskId": "t1", "environmentId": "computer", "workId": start.id,
                "summary": summary, "findings": [], "checks": [], "pullRequest": null, "files": [],
                "source": { "kind": "not_recorded" }
            });
            ("tasks.deliver", payload)
        } else {
            let payload = serde_json::json!({
                "taskId": "t1", "environmentId": "computer", "workId": start.id, "outcome": outcome
            });
            ("tasks.endWork", payload)
        };
        assert_eq!(end.mutation, mutation);
        assert_eq!(end.payload, payload);
        let bench = bench.restart().await;
        assert_eq!(
            bench
                .attempts
                .pending_workspace_writes()
                .await
                .unwrap()
                .into_iter()
                .next()
                .unwrap(),
            end
        );
        bench.attempts.ack_workspace_write(end.id).await.unwrap();
        assert!(sigo_host_state::has_unfinished_attempts(&bench.dir));
        bench
            .attempts
            .reconcile_workspace_work(&AcceptedStart, None)
            .await
            .unwrap();
        assert_eq!(bench.attempts.read(&work.task).await.unwrap().0, state);
        assert!(!sigo_host_state::has_unfinished_attempts(&bench.dir));
        assert_eq!(bench.attempts.pending_workspace_writes().await.unwrap(), []);
    }
}

struct AcceptedStart;
impl sigo_attempts::WorkspaceWorkObserver for AcceptedStart {
    fn check<'a>(
        &'a self,
        _: &'a sigo_attempts::ActiveWorkspaceWork,
    ) -> sigo_types::BoxFuture<'a, sigo_attempts::WorkspaceWorkStatus> {
        Box::pin(async { sigo_attempts::WorkspaceWorkStatus::Ended("The work finished.".into()) })
    }
}

struct RefusedStart;

impl sigo_attempts::WorkspaceWorkObserver for RefusedStart {
    fn check<'a>(
        &'a self,
        _: &'a sigo_attempts::ActiveWorkspaceWork,
    ) -> sigo_types::BoxFuture<'a, sigo_attempts::WorkspaceWorkStatus> {
        Box::pin(async {
            sigo_attempts::WorkspaceWorkStatus::Rejected(
                "This Task is already being worked on Office PC.".into(),
            )
        })
    }
}

#[tokio::test]
async fn a_refused_offline_start_supersedes_a_report_even_after_restart() {
    let bench = Bench::new().await;
    let started = bench
        .attempts
        .start_workspace(workspace_request())
        .await
        .unwrap();
    let work = bench.attempts.running().await.unwrap().pop().unwrap();
    bench
        .attempts
        .report(&started.token, "Blocked".into(), None)
        .await
        .unwrap();
    let start = bench
        .attempts
        .pending_workspace_writes()
        .await
        .unwrap()
        .into_iter()
        .next()
        .unwrap();
    bench.attempts.ack_workspace_write(start.id).await.unwrap();
    let end = bench
        .attempts
        .pending_workspace_writes()
        .await
        .unwrap()
        .into_iter()
        .next()
        .unwrap();
    bench.attempts.ack_workspace_write(end.id).await.unwrap();
    let bench = bench.restart().await;
    bench
        .attempts
        .reconcile_workspace_work(&RefusedStart, None)
        .await
        .unwrap();
    let (state, _) = bench.attempts.read(&work.task).await.unwrap();
    assert_eq!(state.attempts[0].status, Status::Ended(End::Canceled));
    let error = bench
        .attempts
        .reporting(&started.token)
        .await
        .err()
        .unwrap();
    assert!(error.to_string().contains("Office PC"), "{error}");
    assert!(!sigo_host_state::has_unfinished_attempts(&bench.dir));
}

#[tokio::test]
async fn a_blocked_scope_keeps_its_order_without_hiding_other_starts_after_restart() {
    let bench = Bench::new().await;
    let first = bench
        .attempts
        .start_workspace(workspace_request())
        .await
        .unwrap();
    bench
        .attempts
        .report(&first.token, "Offline".into(), None)
        .await
        .unwrap();
    let mut other = workspace_request();
    other.workspace = "ops".parse().unwrap();
    bench.attempts.start_workspace(other).await.unwrap();
    let mut relinked = workspace_request();
    relinked.account = "new-account".parse().unwrap();
    relinked.place = in_terminal("another", "conversation");
    bench.attempts.start_workspace(relinked).await.unwrap();
    let bench = bench.restart().await;
    let writes = bench.attempts.pending_workspace_writes().await.unwrap();
    assert_eq!(writes.len(), 3);
    assert!(
        writes
            .iter()
            .all(|write| write.mutation == "tasks.startWork")
    );
    assert_eq!(writes[1].workspace.as_str(), "ops");
    assert_eq!(writes[2].account.as_str(), "new-account");
    bench
        .attempts
        .ack_workspace_write(writes[1].id.clone())
        .await
        .unwrap();
    bench
        .attempts
        .reconcile_workspace_work(&RefusedStart, None)
        .await
        .unwrap();
    assert_eq!(bench.attempts.running().await.unwrap().len(), 1);
    let writes = bench.attempts.pending_workspace_writes().await.unwrap();
    assert_eq!(writes.len(), 2);
    bench
        .attempts
        .ack_workspace_write(writes[0].id.clone())
        .await
        .unwrap();
    assert_eq!(
        bench.attempts.pending_workspace_writes().await.unwrap()[0].mutation,
        "tasks.endWork"
    );
}

fn outside(directory: &Path) -> StartPlace {
    StartPlace::Outside {
        directory: directory.into(),
    }
}

/// Settles the starts as told, by the order in which the Attempts are asked about.
struct Says(Mutex<std::collections::HashMap<AttemptId, &'static str>>);

impl Says {
    fn refuses(refused: &AttemptId, reason: &'static str) -> Self {
        Self(
            [(refused.clone(), reason)]
                .into_iter()
                .collect::<std::collections::HashMap<_, _>>()
                .into(),
        )
    }
}

impl sigo_attempts::WorkspaceWorkObserver for Says {
    fn check<'a>(
        &'a self,
        work: &'a sigo_attempts::ActiveWorkspaceWork,
    ) -> sigo_types::BoxFuture<'a, sigo_attempts::WorkspaceWorkStatus> {
        let refused = self.0.lock_unpoisoned().get(&work.work).copied();
        Box::pin(async move {
            refused.map_or(sigo_attempts::WorkspaceWorkStatus::Active, |reason| {
                sigo_attempts::WorkspaceWorkStatus::Rejected(reason.into())
            })
        })
    }
}

impl Bench {
    /// Hands every write to the Service, and tells what they were: the mutation, the work it is
    /// about, and how that ended.
    async fn sent(&self) -> Vec<(String, String, String)> {
        let mut sent = Vec::new();
        while let Some(write) = self
            .attempts
            .pending_workspace_writes()
            .await
            .unwrap()
            .into_iter()
            .next()
        {
            let text = |key: &str| write.payload[key].as_str().unwrap_or_default().to_owned();
            sent.push(match write.mutation.as_str() {
                "tasks.startWork" => ("start".to_owned(), write.id.to_string(), String::new()),
                _ => ("end".to_owned(), text("workId"), text("outcome")),
            });
            self.attempts.ack_workspace_write(write.id).await.unwrap();
        }
        sent
    }

    async fn workspace_work(&self) -> TaskWork {
        let tasks = self.attempts.snapshot(|_, conn| {
            Ok(conn
                .query_row("SELECT task_id FROM attempt_workspace_tasks", [], |row| {
                    row.get::<_, String>(0)
                })
                .unwrap())
        });
        self.work(&tasks.await.unwrap()).await
    }
}

fn outside_request(directory: &Path) -> sigo_attempts::WorkspaceStart {
    sigo_attempts::WorkspaceStart {
        place: outside(directory),
        ..workspace_request()
    }
}

/// The agents of a desktop app often share one directory.
#[tokio::test]
async fn agents_outside_share_a_directory_but_not_a_task() {
    let bench = Bench::new().await;
    let request = outside_request("/repo".as_ref());
    let first = bench
        .attempts
        .start_workspace(request.clone())
        .await
        .unwrap();
    let (work, directory) = first.unrecorded.unwrap();
    assert_eq!(directory, Path::new("/repo"));
    assert!(matches!(
        bench.attempts.start_workspace(request.clone()).await,
        Err(AttemptsError::AlreadyWorked)
    ));
    let mut other = request.clone();
    other.task = task("t2");
    bench.attempts.start_workspace(other).await.unwrap();
    assert_eq!(bench.attempts.running().await.unwrap(), []);

    // The start has to reach the Service. After that nothing here can be watched.
    assert!(sigo_host_state::has_unfinished_attempts(&bench.dir));
    assert_eq!(bench.sent().await.len(), 2);
    let accepted = Says::refuses(&attempt("nobody"), "");
    bench
        .attempts
        .reconcile_workspace_work(&accepted, None)
        .await
        .unwrap();
    assert!(!sigo_host_state::has_unfinished_attempts(&bench.dir));

    let bench = bench.restart().await;
    let reporting = bench.attempts.reporting(&first.token).await.unwrap();
    assert_eq!(reporting.attempt, work);
    assert!(reporting.terminal.is_none());
    bench
        .attempts
        .report(&first.token, "No".into(), None)
        .await
        .unwrap();
    assert_eq!(
        bench.sent().await,
        [("end".to_owned(), work.to_string(), "abandoned".to_owned())]
    );
}

#[tokio::test]
async fn taking_over_ends_the_former_work_first_and_refuses_its_report() {
    for from in [
        in_terminal("term", "conversation"),
        outside("/repo".as_ref()),
    ] {
        let bench = Bench::new().await;
        let mut request = workspace_request();
        request.place = from;
        let old = bench
            .attempts
            .start_workspace(request.clone())
            .await
            .unwrap();
        let (old_work, _) = old.unrecorded.unwrap();
        request.place = outside("/other".as_ref());
        request.active_work = Some(old_work.clone());
        request.take_over = true;
        request.title = "Edited".into();
        let new = bench
            .attempts
            .start_workspace(request.clone())
            .await
            .unwrap();
        let (new_work, _) = new.unrecorded.unwrap();
        // The new agent gets the Task as it reads now.
        assert_eq!(new.requirements.title.as_str(), "Edited");
        assert_eq!(
            bench.sent().await,
            [
                ("start".to_owned(), old_work.to_string(), String::new()),
                ("end".to_owned(), old_work.to_string(), "lost".to_owned()),
                ("start".to_owned(), new_work.to_string(), String::new()),
            ]
        );
        for refused in [
            bench.attempts.reporting(&old.token).await.map(|_| ()),
            bench.attempts.report(&old.token, "Late".into(), None).await,
        ] {
            assert!(
                matches!(refused, Err(AttemptsError::ReportTakenOver)),
                "{refused:?}"
            );
        }
        let work = bench.workspace_work().await;
        assert_eq!(
            work.attempts[0].status,
            Status::Ended(End::Lost(LossReason::TakenOver))
        );
        assert_eq!(work.attempts[1].status, Status::Running);
        bench
            .attempts
            .report(&new.token, "Done".into(), None)
            .await
            .unwrap();
    }
}

/// Another computer, a blocker or another Assignee can come first. Then nobody has the Task, and both
/// agents are told what is so.
#[tokio::test]
async fn a_refused_take_over_leaves_the_task_to_nobody() {
    let bench = Bench::new().await;
    let mut request = outside_request("/repo".as_ref());
    let old = bench
        .attempts
        .start_workspace(request.clone())
        .await
        .unwrap();
    request.take_over = true;
    let new = bench.attempts.start_workspace(request).await.unwrap();
    let (new_work, _) = new.unrecorded.unwrap();
    bench.sent().await;
    let refused = Says::refuses(&new_work, "This Task is waiting on SIGO-8.");
    bench
        .attempts
        .reconcile_workspace_work(&refused, None)
        .await
        .unwrap();
    assert!(bench.workspace_work().await.unfinished_attempt().is_none());
    assert_eq!(bench.sent().await, []);
    let late = bench.attempts.reporting(&old.token).await.err().unwrap();
    assert!(matches!(late, AttemptsError::ReportTakenOver), "{late}");
    let error = bench.attempts.reporting(&new.token).await.err().unwrap();
    assert_eq!(
        error.to_string(),
        "This work was canceled. This Task is waiting on SIGO-8."
    );
}

/// The state directory can be reset or restored while the Workspace still names the work.
#[tokio::test]
async fn work_that_this_computer_forgot_is_ended_only_by_taking_over() {
    let bench = Bench::new().await;
    let mut request = outside_request("/repo".as_ref());
    request.active_work = Some(attempt("forgotten"));
    assert!(matches!(
        bench.attempts.start_workspace(request.clone()).await,
        Err(AttemptsError::AlreadyWorked)
    ));
    assert_eq!(bench.sent().await, []);
    request.take_over = true;
    let started = bench.attempts.start_workspace(request).await.unwrap();
    let (work, _) = started.unrecorded.unwrap();
    assert_eq!(
        bench.sent().await,
        [
            ("end".to_owned(), "forgotten".to_owned(), "lost".to_owned()),
            ("start".to_owned(), work.to_string(), String::new()),
        ]
    );
}

struct NoProfiles;

impl sigo_attempts::SupervisorProfile for NoProfiles {
    fn profile<'a>(
        &'a self,
        _: &'a BotId,
    ) -> sigo_types::BoxFuture<'a, Result<Option<sigo_attempts::Profile>, StoreError>> {
        Box::pin(async { Ok(None) })
    }
}

fn git(directory: &Path, args: &[&str]) {
    let done = std::process::Command::new("git")
        .current_dir(directory)
        .args(["-c", "user.name=Ada", "-c", "user.email=ada@example.test"])
        .args(args)
        .output()
        .unwrap();
    assert!(done.status.success(), "{done:?}");
}

/// The result of an agent outside is what changed in its directory, counted from the first agent when
/// another one went on there.
#[tokio::test]
async fn a_result_outside_is_what_changed_in_its_directory() {
    use sigo_attempts::evidence::Changes;

    for (is_repository, takes_over) in [(true, false), (true, true), (false, false)] {
        let bench = Bench::new().await;
        let directory = bench.dir.join("project");
        std::fs::create_dir(&directory).unwrap();
        if is_repository {
            git(&directory, &["init", "-q"]);
            std::fs::write(directory.join("kept.txt"), "kept\n").unwrap();
            git(&directory, &["add", "."]);
            git(&directory, &["commit", "-qm", "Start"]);
        }
        let capture = sigo_attempts::evidence::EvidenceCapture {
            attempts: bench.attempts.clone(),
            profiles: Arc::new(NoProfiles),
            state_dir: bench.dir.clone(),
            terminals: None,
            workspace_work: None,
        };
        let mut request = outside_request(&directory);
        let mut started = capture.start_workspace(request.clone()).await.unwrap();
        std::fs::write(directory.join("first.txt"), "one\n").unwrap();
        if takes_over {
            request.take_over = true;
            started = capture.start_workspace(request).await.unwrap();
            assert_eq!(started.unrecorded, None);
            std::fs::write(directory.join("second.txt"), "two\n").unwrap();
        }
        let done = sigo_types::report_command::ReportOutcome::Done;
        capture
            .report(started.token, done, "Fixed it".into(), None)
            .await
            .unwrap();
        let (summary, changes): (String, String) = bench
            .sqlite()
            .read(|conn| {
                Ok(conn.query_row(
                    "SELECT summary, changes FROM attempt_workspace_evidence",
                    [],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )?)
            })
            .unwrap();
        assert_eq!(summary, "Fixed it");
        let changes: Changes = serde_json::from_str(&changes).unwrap();
        if !is_repository {
            assert_eq!(changes, Changes::NoRepository);
            continue;
        }
        let Changes::Captured(changes) = changes else {
            panic!("{changes:?}");
        };
        let files: Vec<_> = changes
            .files
            .iter()
            .map(|file| file.path.as_str())
            .collect();
        let expected: &[&str] = if takes_over {
            &["first.txt", "second.txt"]
        } else {
            &["first.txt"]
        };
        assert_eq!(files, expected);
    }
}

/// A report that does not answer the checklist ends nothing, and its token works for the next try.
#[tokio::test]
async fn a_report_answers_every_item_or_is_refused_with_the_same_token() {
    use sigo_attempts::evidence::{Handed, HandedFile};
    use sigo_types::delivery::{Claims, Finding, ItemFinding, ReportRefused, Source};
    use sigo_types::report_command::ReportOutcome;

    let bench = Bench::new().await;
    let directory = bench.dir.join("project");
    std::fs::create_dir(&directory).unwrap();
    git(&directory, &["init", "-q", "-b", "fix/pay"]);
    std::fs::write(directory.join("pay.txt"), "one\n").unwrap();
    git(&directory, &["add", "."]);
    git(&directory, &["commit", "-qm", "Start"]);
    let capture = sigo_attempts::evidence::EvidenceCapture {
        attempts: bench.attempts.clone(),
        profiles: Arc::new(NoProfiles),
        state_dir: bench.dir.clone(),
        terminals: None,
        workspace_work: None,
    };
    let mut request = outside_request(&directory);
    request.description = "Fix it.\n\n- [ ] It works\n- [ ] A test covers it\n".into();
    let token = capture.start_workspace(request).await.unwrap().token;
    std::fs::write(directory.join("pay.txt"), "two\n").unwrap();
    git(&directory, &["commit", "-qam", "Fix"]);

    let said = |item: &str, finding, note: &str| ItemFinding {
        item: item.into(),
        finding,
        note: note.into(),
    };
    let report = async |findings: Vec<ItemFinding>| {
        let handed = Handed {
            claims: Claims {
                findings,
                ..Claims::default()
            },
            files: vec![HandedFile {
                name: "shot.png".into(),
                content_type: "image/png".into(),
                content: vec![7; 9],
            }],
        };
        let summary = "Fixed it".to_owned();
        let done = ReportOutcome::Done;
        capture
            .report(token.clone(), done, summary, Some(handed))
            .await
    };
    let refused = report(vec![said("It works", Finding::Met, "")]).await;
    assert!(
        matches!(&refused, Err(AttemptsError::ReportRefused(ReportRefused::Missing(items))) if items == &["A test covers it"]),
        "{refused:?}"
    );
    assert!(!bench.dir.join("report-files").exists());
    assert!(bench.attempts.reporting(&token).await.is_ok());

    let reported = report(vec![
        said("A test covers it", Finding::NotVerified, "No runner here."),
        said("It works", Finding::Met, ""),
    ])
    .await
    .unwrap();
    assert!(reported.workspace);
    assert!(matches!(
        report(Vec::new()).await,
        Err(AttemptsError::AlreadyReported)
    ));

    let start = bench.attempts.pending_workspace_writes().await.unwrap();
    let id = start.into_iter().next().unwrap().id;
    bench.attempts.ack_workspace_write(id).await.unwrap();
    let queued = bench.attempts.pending_workspace_writes().await.unwrap();
    let queued = queued.into_iter().next().unwrap();
    assert_eq!(queued.mutation, "tasks.deliver");
    let sent: sigo_types::delivery::Report = serde_json::from_value(queued.payload).unwrap();
    assert_eq!(sent.findings[1].item, "A test covers it");
    let waiting = bench.dir.join("report-files").join(&sent.files[0].id);
    assert_eq!(std::fs::read(waiting).unwrap(), [7; 9]);
    let Source::Recorded {
        branch,
        commit,
        uncommitted,
        total_files,
        ..
    } = sent.source
    else {
        panic!("{:?}", sent.source);
    };
    assert_eq!(branch.as_deref(), Some("fix/pay"));
    assert_eq!(commit.map(|it| it.len()), Some(40));
    assert_eq!((uncommitted, total_files), (false, 1));
}
