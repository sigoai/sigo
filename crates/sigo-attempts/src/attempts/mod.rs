//! The shell around the Attempt state machine (ADR-0104): it stores what the machine decides and
//! hands out the effects.
//!
//! An input, the transition it causes, the effects and the change of the Task commit in one
//! transaction. Effects are carried out afterwards, so a crash at any point leaves either nothing or
//! a stored effect that is handed out again.

mod bot_terminals;
mod chat_hook;
mod cleanup;
mod earlier_work;
mod evidence_rows;
mod files;
pub mod guardrails;
mod launcher;
mod loans;
mod message_waits;
mod places;
mod port;
mod report;
mod requests;
mod requirements;
mod result_branch;
mod rows;
mod runner;
mod workspace;
mod worktree;
pub use workspace::{
    ActiveWorkspaceWork, WorkspaceStart, WorkspaceStarted, WorkspaceWorkObserver,
    WorkspaceWorkStatus, WorkspaceWrite,
};

use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::{Arc, Mutex};

use rusqlite::{Connection, Transaction};
use sigo_store::{SqliteStore, StoreError};
use sigo_tasks::{LocalAssignee, LocalTaskError, RequirementsVersion, TaskRequirements};
use sigo_types::BoxFuture;
use sigo_types::error::{DomainError, ErrorKind, IntoDomainError, codes};
use sigo_types::id::{BotId, TaskId};
use sigo_types::sync::MutexExt;
use sigo_types::time::Clock;
use thiserror::Error;
use tokio::sync::watch;

pub use self::bot_terminals::TerminalGuard;
pub use self::cleanup::{Discarded, discard, is_sigos, others_work_in, was_made_by_sigo};
pub use self::earlier_work::EarlierWork;
pub use self::evidence_rows::KeptWorktree;
pub use self::files::{AttemptFiles, FileBytes, Handed, NotHanded, TaskFile, TaskFiles};
pub use self::launcher::AttemptLauncher;
pub use self::loans::{AgentIs, Giving, HeldLoan, Loan, NewLoan};
pub use self::message_waits::MessageWait;
pub use self::places::MAX_PLACES;
pub use self::port::{Supervisor, TaskPort};
pub(crate) use self::report::ReportToken;
pub use self::report::{Reporting, redact_report_tokens};
pub use self::requests::RunningAttempt;
pub use self::requirements::{
    CONTINUE_OPENING, FEEDBACK_OPENING, NUDGE_OPENING, continue_text, correction_text,
    feedback_text, lent_opening, lent_text, nudge_text,
};
pub use self::result_branch::ResultBranch;
use self::rows::Rows;
pub use self::runner::EffectRunner;
pub use self::worktree::check_directory;
use uuid::Uuid;

use crate::attempt_machine::{
    AttemptEffect, AttemptId, AttemptInput, AttemptRefused, EventId, OwnerCommand, RequestId,
    RequestStatus, StartPlace, Supervision, SupervisorWake, SystemEvent, TaskOutcome, TaskWork,
    WorkDirectory, step_attempt,
};

#[expect(
    clippy::expect_used,
    reason = "a UUID is a valid opaque Attempt identifier"
)]
pub fn new_attempt_id() -> AttemptId {
    Uuid::new_v4()
        .to_string()
        .parse()
        .expect("a UUID names an Attempt")
}

/// Why an input was not applied. Nothing changed.
#[derive(Debug, Error)]
pub enum AttemptsError {
    #[error("No work was found on this Task.")]
    NotFound,
    #[error(transparent)]
    Refused(#[from] AttemptRefused),
    /// Another Task's unfinished Attempt works in it.
    #[error("Another Task is being worked on in this terminal. Finish or cancel that work first.")]
    TerminalBusy,
    #[error("Sigo has your report already. There is nothing more to do.")]
    AlreadyReported,
    #[error("Sigo does not wait for this report any more: the work was canceled or started again.")]
    ReportTooLate,
    #[error("Another agent took this Task over, so Sigo does not take this report.")]
    ReportTakenOver,
    /// An agent of the same person has the Task on this computer.
    #[error("This Task is already being worked on this computer.")]
    AlreadyWorked,
    /// The report cannot stand as it is. Its token still works.
    #[error(transparent)]
    ReportRefused(sigo_types::delivery::ReportRefused),
    #[error("This Task takes only a summary. Leave out --from.")]
    ReportTakesSummaryOnly,
    #[error("Sigo does not know this token.")]
    ReportUnknown,
    /// The place that keeps the Task refused.
    #[error("{}", .0.message)]
    Task(DomainError),
    /// `what` names the stored value.
    #[error("The work on Task {task} cannot be read: {what}: {source}")]
    Unreadable {
        task: TaskId,
        what: &'static str,
        source: Box<dyn std::error::Error + Send + Sync>,
    },
    #[error(transparent)]
    Store(#[from] StoreError),
}

impl From<LocalTaskError> for AttemptsError {
    fn from(error: LocalTaskError) -> Self {
        match error {
            LocalTaskError::NotFound => Self::NotFound,
            LocalTaskError::Unreadable { task, what, source } => {
                Self::Unreadable { task, what, source }
            }
            other => Self::Task(other.into()),
        }
    }
}

impl From<DomainError> for AttemptsError {
    fn from(error: DomainError) -> Self {
        Self::Task(error)
    }
}

impl From<rusqlite::Error> for AttemptsError {
    fn from(error: rusqlite::Error) -> Self {
        Self::Store(error.into())
    }
}

impl From<std::io::Error> for AttemptsError {
    fn from(error: std::io::Error) -> Self {
        Self::Store(error.into())
    }
}

impl IntoDomainError for AttemptsError {
    fn into_domain_error(self) -> DomainError {
        let next = self.next_step();
        let (kind, code) = match self {
            Self::Task(error) => return error,
            Self::Store(error) => return error.into_domain_error(),
            Self::AlreadyReported | Self::ReportTooLate | Self::ReportTakenOver => {
                (ErrorKind::FailedPrecondition, codes::ATTEMPT_REPORT_CLOSED)
            }
            Self::ReportRefused(_) | Self::ReportTakesSummaryOnly => {
                (ErrorKind::InvalidArgument, codes::INVALID_REQUEST)
            }
            Self::ReportUnknown => (ErrorKind::NotFound, codes::ATTEMPT_REPORT_UNKNOWN),
            Self::NotFound => (ErrorKind::NotFound, codes::TASK_NOT_FOUND),
            Self::AlreadyWorked => (ErrorKind::Conflict, codes::TASK_ALREADY_WORKED),
            Self::TerminalBusy => (ErrorKind::FailedPrecondition, codes::TERMINAL_UNAVAILABLE),
            Self::Unreadable { .. } => (ErrorKind::Internal, codes::INTERNAL_ERROR),
            Self::Refused(ref refused) => match refused {
                AttemptRefused::TaskClosed => (ErrorKind::FailedPrecondition, codes::TASK_CLOSED),
                AttemptRefused::NotFound { .. } => (ErrorKind::NotFound, codes::DECISION_NOT_FOUND),
                AttemptRefused::DecisionClosed | AttemptRefused::NotLatestResult { .. } => {
                    (ErrorKind::Conflict, codes::VERSION_CONFLICT)
                }
                _ => (ErrorKind::FailedPrecondition, codes::INVALID_REQUEST),
            },
        };
        let error = DomainError::new(kind, code, self.to_string());
        match next {
            Some(next) => error.with_detail("next", next),
            None => error,
        }
    }
}

impl AttemptsError {
    pub(crate) fn unreadable(
        task: &TaskId,
        what: &'static str,
        source: impl Into<Box<dyn std::error::Error + Send + Sync>>,
    ) -> Self {
        Self::Unreadable {
            task: task.clone(),
            what,
            source: source.into(),
        }
    }

    /// What the agent that ran the report command should do now.
    const fn next_step(&self) -> Option<&'static str> {
        match self {
            Self::AlreadyReported => Some("Stop here. Do not run the command again."),
            Self::ReportTooLate | Self::ReportTakenOver => {
                Some("Stop working on this task and do not run the command again.")
            }
            Self::ReportUnknown => Some(
                "Copy the whole command from the latest message Sigo gave you, with its token, and \
                 run it again.",
            ),
            _ => None,
        }
    }
}

/// What the store knows of an Attempt beside its state.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AttemptRecord {
    pub id: AttemptId,
    /// The version of the Task's requirements this Attempt was given.
    pub requirements: RequirementsVersion,
    /// Where the agent was asked to work. `None` for a Lent terminal.
    pub directory: Option<WorkDirectory>,
    pub created_at_ms: i64,
    /// When the agent started. `None` while the Attempt is `Queued`.
    pub started_at_ms: Option<i64>,
    pub ended_at_ms: Option<i64>,
    /// How long it waited for its agent's limit, without a wait that is not over.
    pub limit_waited_ms: i64,
}

/// An effect to carry out.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PendingEffect {
    /// Stays the same when the effect is handed out again.
    pub id: i64,
    pub task: TaskId,
    pub assignee: LocalAssignee,
    pub effect: AttemptEffect,
}

impl PendingEffect {
    pub fn bot(&self) -> Result<&BotId, AttemptsError> {
        bot_assignee(&self.assignee)
    }
}

/// What came of an effect.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EffectOutcome {
    Done,
    /// It is done, and this is what Sigo saw: `Started`, `NoDirectory` or `StartFailed`. The event
    /// is stored in the transaction that removes the effect.
    Saw(SystemEvent),
    /// It cannot happen yet, as while core cannot be reached or the agent's input holds text. The
    /// effect stays and does not hold up the ones after it.
    NotYet,
}

/// Carries out effects in the world.
///
/// An effect may be handed out again after a crash, so look before acting: a started terminal
/// carries the Attempt's ID as a label, keys are pressed only after a look, and a message shows in
/// the Conversation. There is no outcome for "it may have happened".
pub trait AttemptExecutor: Send + Sync {
    fn carry_out<'a>(&'a self, effect: &'a PendingEffect) -> BoxFuture<'a, EffectOutcome>;

    /// Whether trying `effect` makes sense now. One that waits for a person, or that nothing here
    /// can carry out, stays stored without being tried and does not keep the Runtime awake.
    fn takes<'a>(&'a self, _effect: &'a PendingEffect) -> BoxFuture<'a, bool> {
        Box::pin(async { true })
    }
}

/// Updates projections in the same transaction as the input, transition and effects.
pub trait TransitionObserver: Send + Sync {
    fn changed(
        &self,
        tx: &Transaction<'_>,
        task: &TaskId,
        previous: &LocalAssignee,
        assignee: &LocalAssignee,
        before: &TaskWork,
        after: &TaskWork,
    ) -> Result<(), AttemptsError>;
}

/// The Attempts on this computer.
#[derive(Clone)]
pub struct Attempts {
    sqlite: SqliteStore,
    tasks: Arc<dyn TaskPort>,
    observer: Option<Arc<dyn TransitionObserver>>,
    clock: Arc<dyn Clock>,
    /// Effects of one Task are carried out one at a time and in order: a terminal must not be
    /// stopped while it is being started.
    lanes: Arc<Mutex<HashMap<TaskId, Arc<tokio::sync::Mutex<()>>>>>,
    /// Told after every change that can have added effects.
    changed: watch::Sender<()>,
    /// Told after every commit, also of what happens while effects are carried out.
    stored: watch::Sender<()>,
    /// Attempts whose agents are handing in a report now, and how many times.
    reports: Arc<Mutex<HashMap<AttemptId, usize>>>,
    /// Attempts that cannot go on because their core cannot be reached now.
    waiting_for_core: Arc<Mutex<HashSet<AttemptId>>>,
}

impl Attempts {
    pub fn new(sqlite: SqliteStore, tasks: Arc<dyn TaskPort>, clock: Arc<dyn Clock>) -> Self {
        Self {
            sqlite,
            tasks,
            observer: None,
            clock,
            lanes: Arc::default(),
            changed: watch::Sender::default(),
            stored: watch::Sender::default(),
            reports: Arc::default(),
            waiting_for_core: Arc::default(),
        }
    }

    pub fn with_observer(mut self, observer: Arc<dyn TransitionObserver>) -> Self {
        self.observer = Some(observer);
        self
    }

    pub fn now_ms(&self) -> i64 {
        self.clock.now().0
    }

    /// The database that holds the Attempts and the Local Tasks.
    pub fn sqlite(&self) -> &SqliteStore {
        &self.sqlite
    }

    /// Where Sigo keeps its state, with the database in it.
    fn state_dir(&self) -> &Path {
        self.sqlite.path().parent().unwrap_or(Path::new(""))
    }

    /// Runs `change` in one write transaction, then has its effects carried out. An error rolls
    /// all of it back.
    pub async fn transaction<T: Send + 'static>(
        &self,
        change: impl FnOnce(&Self, &Transaction<'_>, i64) -> Result<T, AttemptsError> + Send + 'static,
    ) -> Result<T, AttemptsError> {
        self.commit(change, |this| {
            this.changed.send_replace(());
        })
        .await
    }

    /// Sees every change from now on that can have added effects.
    pub fn watch_changes(&self) -> watch::Receiver<()> {
        self.changed.subscribe()
    }

    /// Sees every change from now on that a client can show.
    pub fn watch_stored(&self) -> watch::Receiver<()> {
        self.stored.subscribe()
    }

    pub fn notify_stored(&self) {
        self.stored.send_replace(());
    }

    /// Has the pending effects tried again now, as when a Bot is free again.
    pub fn look_again(&self) {
        self.changed.send_replace(());
    }

    /// [`Self::transaction`] for what happens while effects are carried out, which goes on by
    /// itself.
    async fn store<T: Send + 'static>(
        &self,
        change: impl FnOnce(&Self, &Transaction<'_>, i64) -> Result<T, AttemptsError> + Send + 'static,
    ) -> Result<T, AttemptsError> {
        self.commit(change, |_| {}).await
    }

    /// Runs `change` and then `tell` where the commit is made: it stands even when nobody waits for
    /// it any more. The very news of it can stop the one who asked for it.
    async fn commit<T: Send + 'static>(
        &self,
        change: impl FnOnce(&Self, &Transaction<'_>, i64) -> Result<T, AttemptsError> + Send + 'static,
        tell: impl FnOnce(&Self) + Send + 'static,
    ) -> Result<T, AttemptsError> {
        let this = self.clone();
        self.sqlite
            .write_async(move |conn| {
                let tx = conn.transaction()?;
                let now_ms = this.clock.now().0;
                let changed = change(&this, &tx, now_ms);
                if changed.is_ok() {
                    let unfinished = needs_recovery(&tx, this.state_dir())?;
                    if unfinished {
                        this.set_recovery_hint(true)?;
                    }
                    tx.commit()?;
                    if !unfinished && let Err(error) = this.set_recovery_hint(false) {
                        tracing::warn!(%error, "Cannot clear the Attempt recovery hint");
                    }
                    tell(&this);
                    this.stored.send_replace(());
                }
                Ok(changed)
            })
            .await?
    }

    fn set_recovery_hint(&self, unfinished: bool) -> Result<(), StoreError> {
        let path = self.sqlite.path();
        if let Some(dir) = path.parent() {
            sigo_host_state::set_unfinished_attempts(dir, unfinished)?;
        }
        Ok(())
    }

    /// Runs `read` on one snapshot of the database.
    pub async fn snapshot<T: Send + 'static>(
        &self,
        read: impl FnOnce(&Self, &Connection) -> Result<T, AttemptsError> + Send + 'static,
    ) -> Result<T, AttemptsError> {
        let this = self.clone();
        self.sqlite
            .read_async(move |conn| {
                let tx = conn.unchecked_transaction()?;
                Ok(read(&this, &tx))
            })
            .await?
    }

    /// Register a Task and its work together, before the first Attempt.
    pub async fn register(
        &self,
        task: &TaskId,
        create: impl FnOnce(&Connection, i64) -> Result<(), DomainError> + Send + 'static,
    ) -> Result<(), AttemptsError> {
        let task = task.clone();
        self.transaction(move |_, tx, now_ms| {
            create(tx, now_ms)?;
            Self::register_in(tx, &task, now_ms)
        })
        .await
    }

    pub fn register_in(conn: &Connection, task: &TaskId, now_ms: i64) -> Result<(), AttemptsError> {
        conn.execute(
            "INSERT INTO attempt_work (task_id, created_at, updated_at) VALUES (?1, ?2, ?2)",
            (task.as_str(), now_ms),
        )?;
        Ok(())
    }

    /// Every Task with work, also the closed ones.
    pub fn all_tasks(conn: &Connection) -> Result<Vec<TaskId>, AttemptsError> {
        let ids: Vec<String> = conn
            .prepare_cached("SELECT task_id FROM attempt_work ORDER BY created_at, task_id")?
            .query_map([], |row| row.get(0))?
            .collect::<Result<_, _>>()?;
        parse_tasks(ids)
    }

    pub fn open_tasks(&self, conn: &Connection) -> Result<Vec<TaskId>, AttemptsError> {
        let mut open = Vec::new();
        for task in Self::all_tasks(conn)? {
            if self.task_port(conn, &task)?.decision(conn, &task)? == TaskOutcome::Open {
                open.push(task);
            }
        }
        Ok(open)
    }

    pub fn supervisor(
        &self,
        conn: &Connection,
        task: &TaskId,
    ) -> Result<LocalAssignee, AttemptsError> {
        Ok(self.task_port(conn, task)?.assignee(conn, task)?)
    }

    pub async fn supervisor_for(&self, task: &TaskId) -> Result<LocalAssignee, AttemptsError> {
        let task = task.clone();
        self.snapshot(move |this, conn| this.supervisor(conn, &task))
            .await
    }

    fn task_port(&self, conn: &Connection, task: &TaskId) -> Result<&dyn TaskPort, AttemptsError> {
        if workspace::keeps(conn, task)? {
            return Ok(&workspace::WorkspaceTasks);
        }
        Ok(self.tasks.as_ref())
    }

    /// Everything stored about the work on `task`.
    pub fn read_in(
        &self,
        conn: &Connection,
        task: &TaskId,
    ) -> Result<(TaskWork, Vec<AttemptRecord>), AttemptsError> {
        let rows = Rows { conn, task };
        if !rows.exists()? {
            return Err(AttemptsError::NotFound);
        }
        let tasks = self.task_port(conn, task)?;
        let (mut work, records) = rows.load(tasks.decision(conn, task)?)?;
        work.revisions = tasks.revisions(conn, task)?;
        Ok((work, records))
    }

    /// The work on `task` as it is stored now.
    pub async fn read(
        &self,
        task: &TaskId,
    ) -> Result<(TaskWork, Vec<AttemptRecord>), AttemptsError> {
        let task = task.clone();
        self.snapshot(move |this, conn| this.read_in(conn, &task))
            .await
    }

    /// What `task` asks for now.
    pub fn requirements_in(
        &self,
        conn: &Connection,
        task: &TaskId,
    ) -> Result<TaskRequirements, AttemptsError> {
        Ok(self.task_port(conn, task)?.requirements(conn, task)?)
    }

    /// What `task` asked for in `version`.
    pub fn requirements_at(
        &self,
        conn: &Connection,
        task: &TaskId,
        version: RequirementsVersion,
    ) -> Result<TaskRequirements, AttemptsError> {
        Ok(self
            .task_port(conn, task)?
            .requirements_at(conn, task, version)?)
    }

    /// What the agent working `attempt` was asked to do, also after the Task was edited.
    pub async fn requirements_of(
        &self,
        task: &TaskId,
        attempt: &AttemptId,
    ) -> Result<TaskRequirements, AttemptsError> {
        let (task, attempt) = (task.clone(), attempt.clone());
        self.snapshot(move |this, conn| {
            let (_, records) = this.read_in(conn, &task)?;
            let given = records
                .iter()
                .find(|record| record.id == attempt)
                .ok_or_else(|| AttemptRefused::NotFound {
                    id: attempt.as_str().to_owned(),
                })?;
            this.requirements_at(conn, &task, given.requirements)
        })
        .await
    }

    /// Applies `input` once: a repeated `id` changes nothing. The effects follow by themselves in a
    /// running Bots service, and with [`Self::carry_out`] elsewhere.
    pub async fn apply(
        &self,
        task: &TaskId,
        id: EventId,
        input: AttemptInput,
    ) -> Result<TaskWork, AttemptsError> {
        let task = task.clone();
        self.transaction(move |this, tx, now_ms| this.apply_in(tx, &task, id, input, now_ms))
            .await
    }

    pub fn apply_in(
        &self,
        conn: &Transaction<'_>,
        task: &TaskId,
        id: EventId,
        input: AttemptInput,
        now_ms: i64,
    ) -> Result<TaskWork, AttemptsError> {
        let rows = Rows { conn, task };
        if matches!(&input, AttemptInput::Owner(OwnerCommand::Start { .. })) {
            conn.execute(
                "INSERT INTO attempt_work (task_id, created_at, updated_at)
                          VALUES (?1, ?2, ?2) ON CONFLICT(task_id) DO NOTHING",
                (task.as_str(), now_ms),
            )?;
        }
        let (before, records) = self.read_in(conn, task)?;
        let changes = match &input {
            AttemptInput::Owner(OwnerCommand::RequestChanges { revision, .. }) => Some(*revision),
            _ => None,
        };
        let tasks = self.task_port(conn, task)?;
        let previous = tasks.assignee(conn, task)?;
        let assignee = match &input {
            AttemptInput::Owner(OwnerCommand::Assign { assignee }) => assignee.clone(),
            _ => previous.clone(),
        };
        let supervision = match &previous {
            LocalAssignee::Person if workspace::keeps(conn, task)? => Supervision::WorkspaceMember,
            LocalAssignee::Person => Supervision::Person,
            LocalAssignee::Bot(_) => Supervision::Automated,
        };
        let started = match &input {
            AttemptInput::Owner(OwnerCommand::Start {
                attempt,
                place:
                    StartPlace::Terminal {
                        conversation,
                        directory,
                        ..
                    },
            }) => Some((attempt.clone(), conversation.clone(), directory.clone())),
            _ => None,
        };
        let (after, effects) = step_attempt(&before, id, input, supervision)?;
        if after == before {
            return Ok(after);
        }
        if let Some(active) = before.unfinished_attempt()
            && let Some(ended) = after.attempt(&active.id)
            && let crate::AttemptStatus::Ended(end) = &ended.status
        {
            tasks.ended(conn, task, &active.id, end)?;
        }
        if previous != assignee {
            tasks.assign(conn, task, &assignee)?;
        }
        if let Some(revision) = after.revisions.get(before.revisions.len()) {
            if previous != assignee && assignee == LocalAssignee::Person {
                let record = records
                    .iter()
                    .find(|it| it.id == revision.attempt)
                    .ok_or(AttemptsError::NotFound)?;
                tasks.mark_unverified(conn, task, &revision.attempt, record.requirements)?;
            }
            let presented = tasks.present(conn, task, &revision.attempt, now_ms)?;
            if presented != *revision {
                return Err(AttemptsError::unreadable(
                    task,
                    "review",
                    "Task and Attempt disagree about the presented result",
                ));
            }
        }
        if let Some(revision) = changes {
            tasks.request_changes(conn, task, revision, now_ms)?;
        }
        if after.outcome != before.outcome {
            tasks.close(conn, task, after.outcome, now_ms)?;
        }
        rows.save(
            &before,
            &after,
            || Ok(tasks.requirements(conn, task)?.version),
            now_ms,
        )?;
        if let Some((attempt, conversation, directory)) = started {
            conn.execute(
                "UPDATE attempt_terminals SET conversation_id = ?2, attached_at = ?3,
                    title = '', directory = ?4, device_label = '', drafted = 1, agent = 'busy',
                    given_version = (SELECT requirements_version FROM attempt_history WHERE id = ?1),
                    given_at = ?3, released_at = NULL
                 WHERE (task_id, terminal) = (SELECT task_id, terminal FROM attempt_history WHERE id = ?1)",
                (
                    attempt.as_str(),
                    conversation.as_str(),
                    now_ms,
                    directory.to_string_lossy(),
                ),
            )?;
        }
        for (effect, pending) in rows.effects()? {
            let delegated = matches!(
                pending,
                AttemptEffect::WakeSupervisor(_)
                    | AttemptEffect::AfterSupervisorTurn { .. }
                    | AttemptEffect::Nudge { .. }
                    | AttemptEffect::Continue { .. }
                    | AttemptEffect::AllowReport { .. }
                    | AttemptEffect::GiveRequirements { .. }
            );
            if is_moot(&pending, &after)
                || (delegated && (previous != assignee || assignee == LocalAssignee::Person))
            {
                rows.remove_effect(effect)?;
            }
        }
        rows.add_effects(&effects, now_ms)?;
        if let Some(observer) = &self.observer {
            observer.changed(conn, task, &previous, &assignee, &before, &after)?;
        }
        Ok(after)
    }

    /// A queued launch still needs the original agent and terminal label after deletion.
    /// Keep them with the effect until it settles, independently of the live Assignee.
    pub fn preserve_dispatch(
        tx: &Transaction<'_>,
        task: &TaskId,
        bot: &BotId,
        agent_driver: String,
    ) -> Result<(), AttemptsError> {
        for (id, mut effect) in (Rows { conn: tx, task }).effects()? {
            if let AttemptEffect::StartTerminal { dispatch, .. } = &mut effect {
                *dispatch = crate::DispatchSource::Original {
                    bot: bot.clone(),
                    agent_driver,
                };
                tx.execute(
                    "UPDATE attempt_effects SET effect = ?2 WHERE id = ?1",
                    (id, rows::json(&effect)?),
                )?;
                break;
            }
        }
        Ok(())
    }

    /// Whether an unfinished Attempt, or an effect that `executor` takes, still needs the Runtime.
    pub async fn has_unfinished_work(
        &self,
        executor: &dyn AttemptExecutor,
    ) -> Result<bool, AttemptsError> {
        let state_dir = self.state_dir().to_owned();
        let unfinished = self
            .sqlite
            .read_async(move |conn| needs_recovery(conn, &state_dir))
            .await?;
        if unfinished {
            return Ok(true);
        }
        for task in self.tasks_with_effects().await? {
            let pending = self
                .snapshot(move |this, conn| this.pending_effects(conn, &task))
                .await?;
            for effect in &pending {
                if executor.takes(effect).await {
                    return Ok(true);
                }
            }
        }
        Ok(false)
    }

    /// Whether Sigo still has to type something for `attempt`.
    pub fn has_words_for(
        conn: &Connection,
        task: &TaskId,
        attempt: &AttemptId,
    ) -> Result<bool, AttemptsError> {
        let pending = Rows { conn, task }.effects()?;
        Ok(pending.iter().any(|(_, effect)| {
            let types = !matches!(
                effect,
                AttemptEffect::StartTerminal { .. } | AttemptEffect::AllowReport { .. }
            );
            types && effect.attempt() == Some(attempt)
        }))
    }

    /// Whether the Bot still has to be woken to look at the agent of `attempt`.
    pub fn has_wake_for(
        conn: &Connection,
        task: &TaskId,
        attempt: &AttemptId,
    ) -> Result<bool, AttemptsError> {
        let pending = Rows { conn, task }.effects()?;
        Ok(pending.iter().any(|(_, effect)| {
            matches!(
                effect,
                AttemptEffect::WakeSupervisor(
                    SupervisorWake::StoodStill(it) | SupervisorWake::RanLong(it)
                ) if it == attempt
            )
        }))
    }

    /// The Tasks with effects to carry out: at start, the ones a crash left behind.
    pub async fn tasks_with_effects(&self) -> Result<Vec<TaskId>, AttemptsError> {
        let ids: Vec<String> = self
            .sqlite
            .read_async(|conn| {
                let mut statement =
                    conn.prepare_cached("SELECT DISTINCT task_id FROM attempt_effects")?;
                let ids = statement
                    .query_map([], |row| row.get(0))?
                    .collect::<Result<_, _>>()?;
                Ok(ids)
            })
            .await?;
        parse_tasks(ids)
    }

    /// Hands every pending effect of `task` to `executor` once, also the ones that come up on the
    /// way, except those it does not take. Returns how many it could not carry out yet.
    pub async fn carry_out(
        &self,
        task: &TaskId,
        executor: &dyn AttemptExecutor,
    ) -> Result<usize, AttemptsError> {
        let lane = self.lane(task);
        let left = {
            let _turn = lane.lock().await;
            self.carry_out_in_order(task, executor).await
        };
        drop(lane);
        self.forget_idle_lanes();
        left
    }

    fn lane(&self, task: &TaskId) -> Arc<tokio::sync::Mutex<()>> {
        Arc::clone(
            self.lanes
                .lock_unpoisoned()
                .entry(task.clone())
                .or_default(),
        )
    }

    fn forget_idle_lanes(&self) {
        self.lanes
            .lock_unpoisoned()
            .retain(|_, lane| Arc::strong_count(lane) > 1);
    }

    async fn carry_out_in_order(
        &self,
        task: &TaskId,
        executor: &dyn AttemptExecutor,
    ) -> Result<usize, AttemptsError> {
        let mut tried = i64::MIN;
        let mut left = 0;
        // An agent that may still run. Two must never work one Task, so the next one waits.
        let mut may_run = false;
        while let Some(effect) = self.next_effect(task, tried).await? {
            tried = effect.id;
            if !executor.takes(&effect).await {
                continue;
            }
            if may_run && matches!(effect.effect, AttemptEffect::StartTerminal { .. }) {
                left += 1;
                continue;
            }
            if !self.has_place(&effect).await? {
                left += 1;
                continue;
            }
            match executor.carry_out(&effect).await {
                EffectOutcome::Done => self.settle_effect(&effect, None).await?,
                EffectOutcome::Saw(event) => self.settle_effect(&effect, Some(event)).await?,
                EffectOutcome::NotYet => {
                    may_run |= matches!(effect.effect, AttemptEffect::StopTerminal(_));
                    left += 1;
                }
            }
        }
        Ok(left)
    }

    async fn next_effect(
        &self,
        task: &TaskId,
        after: i64,
    ) -> Result<Option<PendingEffect>, AttemptsError> {
        let task = task.clone();
        self.snapshot(move |this, conn| {
            let pending = this.pending_effects(conn, &task)?;
            Ok(pending.into_iter().find(|effect| effect.id > after))
        })
        .await
    }

    async fn settle_effect(
        &self,
        effect: &PendingEffect,
        saw: Option<SystemEvent>,
    ) -> Result<(), AttemptsError> {
        let (id, task) = (effect.id, effect.task.clone());
        let ends = matches!(
            saw,
            Some(SystemEvent::StartFailed { .. } | SystemEvent::NoDirectory { .. })
        );
        let settle = move |this: &Self, tx: &Transaction<'_>, now_ms: i64| {
            let rows = Rows {
                conn: tx,
                task: &task,
            };
            if !rows.remove_effect(id)? {
                // A handover removed this effect while the previous supervisor was deciding.
                return Ok(());
            }
            let Some(event) = saw else {
                return Ok(());
            };
            let event_id = EventId::new(format!("effect:{id}"));
            match this.apply_in(tx, &task, event_id, AttemptInput::System(event), now_ms) {
                Ok(_) => Ok(()),
                // The Attempt ended while its effect was being carried out. The transition that
                // ended it stored what cleans up.
                Err(AttemptsError::Refused(refused)) => {
                    tracing::debug!(%task, %refused, "An effect finished after its Attempt");
                    Ok(())
                }
                Err(error) => Err(error),
            }
        };
        self.commit(settle, move |this| {
            if ends {
                // Its place is free for an Attempt on another Task.
                this.look_again();
            }
        })
        .await
    }

    /// The effects of `task` still to be carried out, oldest first.
    fn pending_effects(
        &self,
        conn: &Connection,
        task: &TaskId,
    ) -> Result<Vec<PendingEffect>, AttemptsError> {
        let rows = Rows { conn, task };
        let effects = rows.effects()?;
        if effects.is_empty() {
            return Ok(Vec::new());
        }
        let assignee = self.supervisor(conn, task)?;
        Ok(effects
            .into_iter()
            .map(|(id, effect)| PendingEffect {
                id,
                task: task.clone(),
                assignee: assignee.clone(),
                effect,
            })
            .collect())
    }
}

/// Whether something is left that only a running Runtime can carry on, or clean up. An agent outside
/// of a terminal needs none until it reports: nothing about it can be watched.
pub fn needs_recovery(conn: &Connection, state_dir: &Path) -> Result<bool, StoreError> {
    Ok(has_unfinished_attempts(conn)?
        || workspace::has_pending_work(conn)?
        || files::has_copies(state_dir))
}

pub fn has_unfinished_attempts(conn: &Connection) -> Result<bool, StoreError> {
    Ok(conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM attempt_history WHERE ended_at IS NULL AND terminal IS NOT NULL)",
        [],
        |row| row.get(0),
    )?)
}

fn bot_assignee(assignee: &LocalAssignee) -> Result<&BotId, AttemptsError> {
    match assignee {
        LocalAssignee::Bot(bot) => Ok(bot),
        LocalAssignee::Person => Err(AttemptsError::NotFound),
    }
}

pub fn pending_effects(
    conn: &Connection,
    task: &TaskId,
) -> Result<Vec<AttemptEffect>, AttemptsError> {
    Ok(Rows { conn, task }
        .effects()?
        .into_iter()
        .map(|(_, effect)| effect)
        .collect())
}

fn parse_tasks(ids: Vec<String>) -> Result<Vec<TaskId>, AttemptsError> {
    ids.into_iter()
        .map(|id| TaskId::try_from(id).map_err(|error| AttemptsError::Task(error.into())))
        .collect()
}

/// Whether `effect` starts or types something for an Attempt that has ended, or for a Request that
/// nobody has to answer any more. Stopping, returning and telling the Bot or the owner of an ending
/// still have to happen.
fn is_moot(effect: &AttemptEffect, work: &TaskWork) -> bool {
    let has_status = |id: &RequestId, status: RequestStatus| {
        work.request(id).is_some_and(|it| it.status == status)
    };
    let has_ended = |id: &AttemptId| work.attempt(id).is_none_or(|it| !it.is_unfinished());
    match effect {
        AttemptEffect::WakeSupervisor(SupervisorWake::Asked(request)) => {
            !has_status(request, RequestStatus::Open)
                || work
                    .request(request)
                    .is_some_and(|it| it.asked_of != crate::AskedOf::Supervisor)
        }
        AttemptEffect::WakeSupervisor(SupervisorWake::Lent(attempt)) => has_ended(attempt),
        // Somebody went on after it, or the owner closed the Task.
        AttemptEffect::AfterSupervisorTurn { attempt } => {
            work.outcome != TaskOutcome::Open
                || work.attempts.last().is_none_or(|last| last.id != *attempt)
        }
        AttemptEffect::SendReply { request, .. }
        | AttemptEffect::SendGuardrailDecision { request, .. }
            if !has_status(request, RequestStatus::Sending) =>
        {
            true
        }
        _ => effect.attempt().is_some_and(has_ended),
    }
}
