//! The shell around the Attempt state machine: what commits together, what a crash leaves behind,
//! and what the database refuses (ADR-0104).

use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::{Arc, Mutex};

use sigo_bots::{
    AttemptEffect as Effect, AttemptEnd as End, AttemptExecutor, AttemptId, AttemptInput as Input,
    AttemptRefused as Refused, AttemptStatus as Status, Attempts, AttemptsError, BotStore,
    EffectOutcome, EventId, EvidenceId, Feedback, LentTerminal, OwnerCommand as Owner,
    OwnerDecision, PendingEffect, RequestClass, RequestId, RevisionNumber,
    SupervisorCommand as Bot, SystemEvent as System, TaskOutcome, TaskWork, WorkDirectory,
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
    store: BotStore,
    tasks: LocalTasks,
    attempts: Attempts,
    clock: Arc<FakeClock>,
}

impl Bench {
    async fn open(dir: &Path) -> Self {
        let store = BotStore::open_in_state_dir(dir).await.unwrap();
        let tasks = LocalTasks::open(store.sqlite()).await.unwrap();
        let clock = Arc::new(FakeClock::new(UnixMs(1_000)));
        let attempts = Attempts::new(
            store.sqlite().clone(),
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
        bench.insert_bot("bot_a");
        bench.take_on("t1").await;
        bench.take_on("t2").await;
        bench
    }

    /// What a crash leaves: the process is gone, the file stays.
    async fn restart(self) -> Self {
        let dir = self.dir.clone();
        self.store.close().await;
        Self::open(&dir).await
    }

    fn sqlite(&self) -> &SqliteStore {
        self.store.sqlite()
    }

    fn insert_bot(&self, id: &str) {
        let id = id.to_owned();
        self.sqlite()
            .write(move |conn| {
                conn.execute(
                    "INSERT INTO bot_bots (id, environment_id, name, preset, avatar_seed,
                        avatar_tone, responsibility, runtime, agent_driver, status, created_at,
                        updated_at, last_activity_at, soul_updated_at,
                        soul_updated_by, memory_updated_at, memory_updated_by)
                     VALUES (?1, 'env', ?1, 'custom', 1, 1, '', 'local', 'pi', 'active',
                        1, 1, 1, 1, 'user', 1, 'user')",
                    [id],
                )?;
                Ok(())
            })
            .unwrap();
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
            .take_on(&bot(), &task(id), move |conn, now| {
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
        evidence: EvidenceId::new("evidence"),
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
            judge: sigo_bots::Judge::Supervisor,
        }),
        Input::System(System::Asked {
            attempt: attempt("a1"),
            request: RequestId::try_from("q2").unwrap(),
            class: RequestClass::Judgeable,
            judge: sigo_bots::Judge::Supervisor,
        }),
        Input::Supervisor(Bot::Answer {
            request: RequestId::try_from("q2").unwrap(),
            answer: sigo_bots::SupervisorAnswer::Reply(sigo_bots::AgentReply::Option(0)),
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
async fn assigning_a_task_to_a_bot_from_elsewhere_rolls_back_creation() {
    let bench = Bench::new().await;
    let tasks = bench.tasks;
    let new = NewLocalTask {
        id: task("t3"),
        title: TaskTitle::try_from("Fix the login page").unwrap(),
        description: TaskDescription::try_from("").unwrap(),
        created_by: TaskAuthor::Person,
    };
    let missing = "bot_elsewhere".parse().unwrap();
    let result = bench
        .attempts
        .take_on(&missing, &task("t3"), move |conn, now| {
            Ok(tasks.create(conn, &new, now)?)
        })
        .await;
    assert!(result.is_err());
    let missing = bench
        .sqlite()
        .read(move |conn| {
            Ok(matches!(
                tasks.read(conn, &task("t3")),
                Err(sigo_tasks::LocalTaskError::NotFound)
            ))
        })
        .unwrap();
    assert!(missing);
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
        "INSERT ON bot_attempt_inputs",
        "INSERT ON bot_attempt_effects",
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
            "UPDATE bot_attempts SET origin = '\"borrowed\"'",
            "UPDATE bot_attempts SET origin = '\"dispatched\"'",
        ),
        (
            "UPDATE bot_attempts SET ending = '{\"delivered\":7}'",
            "UPDATE bot_attempts SET ending = '{\"delivered\":\"evidence\"}'",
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
                    COALESCE(ending, '-') || ' ' || COALESCE(directory, '-') FROM bot_attempts ORDER BY id",
                "SELECT terminal || ' ' || hold FROM bot_task_terminals ORDER BY terminal",
                "SELECT number || ' ' || review FROM task_delivery_revisions",
                "SELECT effect FROM bot_attempt_effects ORDER BY id",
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
        Status::Ended(End::Delivered(EvidenceId::new("evidence")))
    );
}

#[tokio::test]
async fn a_store_error_reaches_the_client_as_one() {
    let bench = Bench::new().await;
    let missing = bench.attempts.read(&task("t9")).await.unwrap_err();
    assert_eq!(DomainError::from(missing).code, "task_not_found");
}

#[tokio::test]
async fn upgrading_keeps_the_working_bot_and_assigns_tasks_without_work() {
    let dir = std::env::temp_dir().join(format!("sigo-upgrade-{}", Uuid::new_v4()));
    sigo_store::ensure_private_dir(&dir).unwrap();
    let path = dir.join("bots.sqlite");
    let old = SqliteStore::open(path.clone(), None, Default::default()).unwrap();
    let mut tasks = sigo_tasks::schema_plan();
    tasks.migrations = &tasks.migrations[..2];
    let mut bots = sigo_bots::schema_plan();
    bots.migrations = &bots.migrations[..22];
    old.write(move |conn| {
        sigo_store::rehearse_and_apply(&path, conn, &tasks)?;
        sigo_store::rehearse_and_apply(&path, conn, &bots)?;
        conn.execute_batch(r#"
            INSERT INTO bot_bots (id, environment_id, name, preset, avatar_seed,
                avatar_tone, responsibility, runtime, agent_driver, status, created_at,
                updated_at, last_activity_at, soul_updated_at, soul_updated_by,
                memory_updated_at, memory_updated_by)
            VALUES ('bot_a', 'env', 'Ada', 'custom', 1, 1, '', 'local', 'pi', 'active',
                1, 1, 1, 1, 'user', 1, 'user'),
                ('bot_b', 'env', 'Bea', 'custom', 1, 1, '', 'local', 'pi', 'active',
                1, 1, 1, 1, 'user', 1, 'user');
            INSERT INTO task_tasks (id, created_by_bot, requirements_version, outcome, created_at, updated_at)
            VALUES ('active', 'bot_b', 1, 'open', 1, 1),
                   ('idle', 'bot_b', 1, 'open', 1, 1),
                   ('orphan', 'bot_gone', 1, 'open', 1, 1);
            INSERT INTO task_requirements (task_id, version, title, description, created_at)
            SELECT id, 1, 'Fix login', '', 1 FROM task_tasks;
            INSERT INTO bot_task_work (task_id, bot_id, created_at, updated_at)
            VALUES ('active', 'bot_a', 1, 1);
            INSERT INTO bot_attempts (id, task_id, position, terminal, origin,
                requirements_version, status, created_at, started_at, placed)
            VALUES ('a1', 'active', 0, '{"bot":"a1"}', '"dispatched"', 1, 'running', 1, 2, 1);
            INSERT INTO bot_task_terminals (task_id, terminal, hold)
            VALUES ('active', '{"bot":"a1"}', 'held');
        "#)?;
        Ok(())
    }).unwrap();
    old.close();

    let bench = Bench::open(&dir).await;
    let tasks = bench.tasks;
    for (id, assignee) in [
        ("active", LocalAssignee::Bot(bot())),
        ("idle", LocalAssignee::Bot("bot_b".parse().unwrap())),
        ("orphan", LocalAssignee::Person),
    ] {
        let actual = bench
            .sqlite()
            .read(move |conn| Ok(tasks.read(conn, &task(id)).unwrap()))
            .unwrap();
        assert_eq!(actual.assignee, assignee);
    }
    assert_eq!(
        bench.work("active").await.attempts[0].status,
        Status::Running
    );
    bench
        .apply("active", "report", reported("a1"))
        .await
        .unwrap();
    let executor = working_executor();
    bench.carry_out("active", &executor).await;
    {
        let effects = executor.seen.lock_unpoisoned();
        assert!(
            effects
                .iter()
                .any(|effect| matches!(effect.effect, Effect::WakeSupervisor(_)))
        );
        assert!(
            effects
                .iter()
                .all(|effect| effect.assignee == LocalAssignee::Bot(bot()))
        );
    }
    bench
        .store
        .delete_bot(&"bot_b".parse().unwrap())
        .await
        .unwrap();
    assert_eq!(bench.work("active").await.attempts.len(), 1);
    assert!(
        bench
            .sqlite()
            .read(move |conn| Ok(matches!(
                tasks.read(conn, &task("idle")),
                Err(sigo_tasks::LocalTaskError::NotFound)
            )))
            .unwrap()
    );
    bench.store.close().await;
    std::fs::remove_dir_all(dir).unwrap();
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
        terminal,
        conversation: "session".parse().unwrap(),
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
