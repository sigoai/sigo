//! The **Local Tasks** of the Bots on this computer with the Attempts on them (ADR-0103, ADR-0104).

use std::sync::Arc;

use sigo_store::{SqliteStore, StoreError};
use sigo_tasks::{LocalTaskError, LocalTasks};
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

impl LocalTaskWork {
    /// Opens the tables. Migration drift there fails the calls about Local Tasks and nothing else,
    /// so it is the inner error.
    pub(crate) async fn open(
        sqlite: &SqliteStore,
        clock: Arc<dyn Clock>,
    ) -> Result<Result<Self, DomainError>, StoreError> {
        match LocalTasks::open(sqlite).await {
            Ok(tasks) => Ok(Ok(Self {
                tasks,
                attempts: Attempts::new(sqlite.clone(), Arc::new(tasks), clock),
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
                let tasks = Attempts::tasks_of(tx, &bot)?;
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
        let (tasks, bot) = (self.tasks, bot.clone());
        self.attempts
            .transaction(move |attempts, tx, _| {
                for task in Attempts::tasks_of(tx, &bot)? {
                    if attempts.has_bot_terminal(tx, &task)? {
                        return Err(AttemptsError::TerminalsLeft);
                    }
                    tasks.delete(tx, &task).map_err(of_task)?;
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
                let Some(evidence) = Attempts::evidence_in(conn, &attempt)? else {
                    return Ok(None);
                };
                let kept = Attempts::kept_patch_in(conn, &attempt, &path)?;
                Ok(Some((evidence.changes, kept)))
            })
            .await
    }
}

pub(crate) fn of_task(error: LocalTaskError) -> AttemptsError {
    AttemptsError::Task(error.into())
}
