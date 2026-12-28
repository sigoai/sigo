//! The **Local Tasks** of the Bots on this computer with the Attempts on them (ADR-0103, ADR-0104).

use std::sync::Arc;

use rusqlite::{Connection, OptionalExtension, Transaction};
use sigo_store::{SqliteStore, StoreError};
use sigo_tasks::{LocalAssignee, LocalTaskError, LocalTasks};
use sigo_types::error::DomainError;
use sigo_types::id::{BotId, TaskId};
use sigo_types::time::Clock;

use crate::attempt_machine::{AttemptId, AttemptInput, EventId, OwnerCommand, TaskOutcome};
use crate::attempts::{Attempts, AttemptsError};
use crate::evidence::Changes;

pub(crate) const MAX_FEEDBACK_CHARS: usize = 20_000;

/// The Local Tasks of this computer with the Attempts on them.
#[derive(Clone)]
pub struct LocalTaskWork {
    pub tasks: LocalTasks,
    pub attempts: Attempts,
}

struct BotProjections;

impl sigo_attempts::TransitionObserver for BotProjections {
    fn changed(
        &self,
        tx: &Transaction<'_>,
        task: &TaskId,
        previous: &LocalAssignee,
        assignee: &LocalAssignee,
        before: &crate::TaskWork,
        after: &crate::TaskWork,
    ) -> Result<(), AttemptsError> {
        crate::turns::record_proposal_lines(tx, task, before, after)?;
        if previous != assignee
            && let LocalAssignee::Bot(bot) = previous
        {
            crate::store::sync_bot_task_counts_tx(tx, bot)?;
        }
        if let LocalAssignee::Bot(bot) = assignee {
            crate::store::sync_bot_task_counts_tx(tx, bot)?;
        }
        Ok(())
    }
}

impl LocalTaskWork {
    /// The Tasks `bot` works, newest first.
    pub(crate) fn tasks_of(conn: &Connection, bot: &BotId) -> Result<Vec<TaskId>, AttemptsError> {
        let ids: Vec<String> = conn
            .prepare_cached(
                "SELECT task_id FROM attempt_work JOIN task_tasks ON id = task_id WHERE assignee_bot = ?1
                 ORDER BY attempt_work.created_at DESC, task_id",
            )?
            .query_map([bot.as_str()], |row| row.get(0))?
            .collect::<Result<_, _>>()?;
        ids.into_iter()
            .map(|id| TaskId::try_from(id).map_err(|error| AttemptsError::Task(error.into())))
            .collect()
    }

    /// Every Task that `bot` took on at `since_ms` or later, oldest first.
    pub(crate) fn tasks_since(
        conn: &Connection,
        bot: &BotId,
        since_ms: i64,
    ) -> Result<Vec<TaskId>, AttemptsError> {
        let ids: Vec<String> = conn
            .prepare_cached(
                "SELECT task_id FROM attempt_work JOIN task_tasks ON id = task_id WHERE assignee_bot = ?1 AND attempt_work.created_at >= ?2
                 ORDER BY attempt_work.created_at, task_id",
            )?
            .query_map((bot.as_str(), since_ms), |row| row.get(0))?
            .collect::<Result<_, _>>()?;
        ids.into_iter()
            .map(|id| TaskId::try_from(id).map_err(|error| AttemptsError::Task(error.into())))
            .collect()
    }

    pub(crate) fn bot_of(conn: &Connection, task: &TaskId) -> Result<BotId, AttemptsError> {
        match LocalTasks::assignee(conn, task)? {
            LocalAssignee::Bot(bot) => Ok(bot),
            LocalAssignee::Person => Err(AttemptsError::NotFound),
        }
    }

    /// The Bot that a terminal was lent to last.
    pub(crate) fn last_lent_to(conn: &Connection) -> Result<Option<BotId>, AttemptsError> {
        Ok(conn
            .query_row(
                "SELECT work.assignee_bot FROM attempt_terminals loan JOIN task_tasks work ON work.id = loan.task_id
                 WHERE loan.attached_at IS NOT NULL AND work.assignee_bot IS NOT NULL
                 ORDER BY attached_at DESC LIMIT 1",
                [],
                |row| sigo_store::row_id(row, 0),
            )
            .optional()?)
    }

    pub(crate) fn take_on_in(
        conn: &Connection,
        bot: &BotId,
        task: &TaskId,
        now_ms: i64,
    ) -> Result<(), AttemptsError> {
        LocalTasks::assign_to_bot(conn, task, bot)?;
        Attempts::register_in(conn, task, now_ms)
    }

    /// Opens the tables. Migration drift there fails the calls about Local Tasks and nothing else,
    /// so it is the inner error.
    pub(crate) async fn open(
        sqlite: &SqliteStore,
        clock: Arc<dyn Clock>,
    ) -> Result<Result<Self, DomainError>, StoreError> {
        match LocalTasks::open(sqlite).await {
            Ok(tasks) => Ok(Ok(Self {
                tasks,
                attempts: Attempts::new(sqlite.clone(), Arc::new(tasks), clock)
                    .with_observer(Arc::new(BotProjections)),
            })),
            Err(StoreError::MigrationDrift(drift)) => Ok(Err((*drift).into())),
            Err(error) => Err(error),
        }
    }

    /// Ends the work on every Task of a Bot. Returns the Tasks, whose terminals still have to be
    /// stopped.
    pub(crate) async fn end_work_of(&self, bot: &BotId) -> Result<Vec<TaskId>, AttemptsError> {
        let bot = bot.clone();
        self.attempts
            .transaction(move |attempts, tx, now_ms| {
                let tasks = LocalTaskWork::tasks_of(tx, &bot)?;
                for task in &tasks {
                    let (work, _) = attempts.read_in(tx, task)?;
                    if work.outcome == TaskOutcome::Open {
                        let event = EventId::new("bot-deleted");
                        let cancel = AttemptInput::Owner(OwnerCommand::CancelTask);
                        attempts.apply_in(tx, task, event, cancel, now_ms)?;
                    }
                }
                Ok(tasks)
            })
            .await
    }

    /// Deletes a Bot together with its Local Tasks, which nothing else shows or works. Refuses
    /// while a terminal it started may still run, since only the rows deleted here know of it.
    pub(crate) async fn delete_bot(
        &self,
        bot: &BotId,
        extensions: Option<Arc<dyn crate::MigrationPort>>,
    ) -> Result<bool, AttemptsError> {
        let bot = bot.clone();
        self.attempts
            .transaction(move |attempts, tx, _| {
                for task in LocalTaskWork::tasks_of(tx, &bot)? {
                    if attempts.has_bot_terminal(tx, &task)? {
                        return Err(AttemptsError::TerminalsLeft);
                    }
                }
                Ok(crate::store::delete_bot_in(
                    tx,
                    &bot,
                    extensions.as_deref(),
                )?)
            })
            .await
    }

    /// The changes in the result of `attempt`, and the patch of `path` when Sigo kept one. `None`
    /// without a result.
    pub(crate) async fn changes_of(
        &self,
        task: TaskId,
        attempt: AttemptId,
        path: String,
    ) -> Result<Option<(Changes, Option<String>)>, AttemptsError> {
        self.attempts
            .snapshot(move |attempts, conn| {
                let (work, _) = attempts.read_in(conn, &task)?;
                if work.attempt(&attempt).is_none() {
                    return Ok(None);
                }
                let Some(evidence) = LocalTasks::evidence(conn, &attempt)? else {
                    return Ok(None);
                };
                let kept = LocalTasks::kept_patch(conn, &attempt, &path)?;
                Ok(Some((evidence.changes, kept)))
            })
            .await
    }
}

pub(crate) fn of_task(error: LocalTaskError) -> AttemptsError {
    AttemptsError::Task(error.into())
}
