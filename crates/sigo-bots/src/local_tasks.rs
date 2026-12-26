//! What a person reads and decides about the **Local Tasks** of a Bot (ADR-0103, ADR-0104).
//!
//! The Host daemon lets only a person reach the calls that change something.

use std::sync::Arc;

use rusqlite::Connection;
use sigo_protocol::bots::v1::{
    AcceptDeliveryRequest, AnswerTaskFailureRequest, AttemptReportOutcome, CancelLocalTaskRequest,
    DeliveryReviewState, EditLocalTaskRequest, LentTerminalRef, ListLocalTasksRequest,
    ListLocalTasksResponse, LocalTask, LocalTaskState, OpenTaskDecision, ReportAttemptRequest,
    RequestDeliveryChangesRequest, TaskAttempt, TaskAttemptState, TaskDeliveryRevision,
    open_task_decision::Decision,
};
use sigo_rpc::Trailer;
use sigo_store::{SqliteStore, StoreError};
use sigo_tasks::{
    LocalTaskError, LocalTasks, RequirementsVersion, TaskDescription, TaskTextError, TaskTitle,
};
use sigo_types::error::DomainError;
use sigo_types::id::{BotId, TaskId};
use sigo_types::report_command::ReportOutcome;
use sigo_types::time::Clock;
use uuid::Uuid;

use crate::agent_requests::show_requests;
use crate::attempt_machine::{
    Attempt, AttemptEnd, AttemptId, AttemptInput, AttemptStatus, AttemptTerminal, EventId,
    Feedback, LossReason, OwnerCommand, OwnerDecision, ReviewStatus, RevisionNumber, TaskDisplay,
    TaskOutcome,
};
use crate::attempts::{AttemptRecord, Attempts, AttemptsError};
use crate::bots_service::invalid_request;
use crate::foreman::Records;

pub(crate) const MAX_FEEDBACK_CHARS: usize = 20_000;
const MAX_REPORT_SUMMARY_CHARS: usize = 8_000;
const MAX_OPERATION_ID_CHARS: usize = 128;

/// The Local Tasks of this computer with the Attempts on them.
#[derive(Clone)]
pub struct LocalTaskWork {
    pub tasks: LocalTasks,
    pub attempts: Attempts,
}

impl LocalTaskWork {
    /// Opens the tables. Migration drift there fails the calls about Local Tasks and nothing else,
    /// so it is the inner error.
    pub(crate) fn open(
        sqlite: &SqliteStore,
        clock: Arc<dyn Clock>,
    ) -> Result<Result<Self, DomainError>, StoreError> {
        match LocalTasks::open(sqlite) {
            Ok(tasks) => Ok(Ok(Self {
                tasks,
                attempts: Attempts::new(sqlite.clone(), Arc::new(tasks), clock),
            })),
            Err(StoreError::MigrationDrift(drift)) => Ok(Err((*drift).into())),
            Err(error) => Err(error),
        }
    }

    pub(crate) fn list(
        &self,
        request: ListLocalTasksRequest,
    ) -> Result<ListLocalTasksResponse, Trailer> {
        let bot = BotId::try_from(request.bot_id)
            .map_err(|_| invalid_request("Choose the Bot whose Tasks to list."))?;
        let tasks = self
            .attempts
            .snapshot(|conn| {
                Attempts::tasks_of(conn, &bot)?
                    .iter()
                    .map(|task| self.show(conn, task))
                    .collect::<Result<_, _>>()
            })
            .map_err(trailer)?;
        Ok(ListLocalTasksResponse { tasks })
    }

    /// The open Local Tasks of every Bot.
    pub fn open_tasks(&self) -> Result<Vec<LocalTask>, AttemptsError> {
        self.attempts.snapshot(|conn| {
            let mut open = Attempts::open_tasks(conn)?
                .iter()
                .map(|task| self.show(conn, task))
                .collect::<Result<Vec<_>, _>>()?;
            open.retain(|task| {
                !matches!(
                    task.state(),
                    LocalTaskState::Done | LocalTaskState::Canceled
                )
            });
            Ok(open)
        })
    }

    pub(crate) fn edit(&self, request: EditLocalTaskRequest) -> Result<LocalTask, Trailer> {
        let task = task_id(request.task_id)?;
        let title = TaskTitle::try_from(request.title.as_str()).map_err(unusable_text)?;
        let description =
            TaskDescription::try_from(request.description.as_str()).map_err(unusable_text)?;
        let edited = RequirementsVersion(request.requirements_version);
        let work = self.clone();
        self.attempts
            .transaction(move |_, tx, now_ms| {
                work.tasks
                    .edit(tx, &task, edited, &title, &description, now_ms)
                    .map_err(of_task)?;
                work.show(tx, &task)
            })
            .map_err(trailer)
    }

    pub(crate) fn accept(&self, request: AcceptDeliveryRequest) -> Result<LocalTask, Trailer> {
        let command = OwnerCommand::Accept {
            revision: RevisionNumber(request.revision),
        };
        self.decide(
            task_id(request.task_id)?,
            &request.operation_id,
            command,
            |_, _| Ok(()),
        )
    }

    pub(crate) fn request_changes(
        &self,
        request: RequestDeliveryChangesRequest,
    ) -> Result<LocalTask, Trailer> {
        if request.feedback.chars().count() > MAX_FEEDBACK_CHARS {
            return Err(invalid_request(format!(
                "Feedback can have up to {MAX_FEEDBACK_CHARS} characters."
            )));
        }
        let command = OwnerCommand::RequestChanges {
            revision: RevisionNumber(request.revision),
            attempt: AttemptId::new(Uuid::new_v4().to_string()),
            feedback: Feedback::try_from(request.feedback)
                .map_err(|error| invalid_request(error.to_string()))?,
        };
        self.decide(
            task_id(request.task_id)?,
            &request.operation_id,
            command,
            |_, _| Ok(()),
        )
    }

    pub(crate) fn cancel(&self, request: CancelLocalTaskRequest) -> Result<LocalTask, Trailer> {
        self.decide(
            task_id(request.task_id)?,
            &request.operation_id,
            OwnerCommand::CancelTask,
            |_, _| Ok(()),
        )
    }

    pub(crate) fn answer_failure(
        &self,
        request: AnswerTaskFailureRequest,
    ) -> Result<LocalTask, Trailer> {
        let text = request.text.trim();
        if text.is_empty() || text.chars().count() > MAX_FEEDBACK_CHARS {
            return Err(invalid_request(format!(
                "Write an answer of 1 to {MAX_FEEDBACK_CHARS} characters."
            )));
        }
        let command = OwnerCommand::AnswerFailure {
            attempt: AttemptId::new(request.attempt_id),
            text: text.to_owned(),
        };
        self.decide(
            task_id(request.task_id)?,
            &request.operation_id,
            command,
            |_, _| Ok(()),
        )
    }

    /// Ends the work on every Task of a Bot. Returns the Tasks, whose terminals still have to be
    /// stopped.
    pub(crate) fn end_work_of(&self, bot: &BotId) -> Result<Vec<TaskId>, Trailer> {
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
            .map_err(trailer)
    }

    /// Deletes a Bot together with its Local Tasks, which nothing else shows or works. Refuses
    /// while a terminal it started may still run, since only the rows deleted here know of it.
    pub(crate) fn delete_bot(&self, bot: &BotId) -> Result<bool, Trailer> {
        let (tasks, bot) = (self.tasks, bot.clone());
        self.attempts
            .transaction(move |attempts, tx, _| {
                for task in Attempts::tasks_of(tx, &bot)? {
                    if attempts.has_bot_terminal(tx, &task)? {
                        return Err(AttemptsError::TerminalsLeft);
                    }
                    tasks.delete(tx, &task).map_err(of_task)?;
                }
                Ok(crate::store::delete_bot_in(tx, bot.as_str())?)
            })
            .map_err(trailer)
    }

    /// Ends an Attempt with what its agent says about it.
    pub(crate) fn report(&self, request: &ReportAttemptRequest) -> Result<(), Trailer> {
        let outcome = match request.outcome() {
            AttemptReportOutcome::Done => ReportOutcome::Done,
            AttemptReportOutcome::GaveUp => ReportOutcome::GaveUp,
            AttemptReportOutcome::Unspecified => {
                return Err(invalid_request("Say whether the work is done or given up."));
            }
        };
        let summary = request.summary.trim();
        if summary.is_empty() || summary.chars().count() > MAX_REPORT_SUMMARY_CHARS {
            return Err(invalid_request(format!(
                "Write a summary of 1 to {MAX_REPORT_SUMMARY_CHARS} characters."
            )));
        }
        self.attempts
            .report(&request.token, outcome, summary.to_owned())
            .map_err(trailer)
    }

    /// Applies `command` once, and `note` with it.
    pub(crate) fn decide(
        &self,
        task: TaskId,
        operation: &str,
        command: OwnerCommand,
        note: impl FnOnce(&Records<'_>, i64) -> Result<(), AttemptsError> + Send + 'static,
    ) -> Result<LocalTask, Trailer> {
        if operation.trim().is_empty() || operation.chars().count() > MAX_OPERATION_ID_CHARS {
            return Err(invalid_request("The operation ID is missing or too long."));
        }
        // The prefix keeps a client's ID apart from the ones Sigo makes up.
        let event = EventId::new(format!("owner:{operation}"));
        let work = self.clone();
        self.attempts
            .transaction(move |attempts, tx, now_ms| {
                if !attempts.read_in(tx, &task)?.0.applied.contains(&event) {
                    attempts.apply_in(tx, &task, event, AttemptInput::Owner(command), now_ms)?;
                    let records = Records {
                        conn: tx,
                        task: &task,
                    };
                    note(&records, now_ms)?;
                }
                work.show(tx, &task)
            })
            .map_err(trailer)
    }

    fn show(&self, conn: &Connection, id: &TaskId) -> Result<LocalTask, AttemptsError> {
        let task = self.tasks.read(conn, id).map_err(of_task)?;
        let (work, records) = self.attempts.read_in(conn, id)?;
        let requirements = task.requirements;
        Ok(LocalTask {
            id: id.to_string(),
            bot_id: Attempts::bot_of(conn, id)?.to_string(),
            title: requirements.title.as_str().to_owned(),
            checklist: requirements
                .description
                .checklist()
                .into_iter()
                .map(ToOwned::to_owned)
                .collect(),
            description: requirements.description.as_str().to_owned(),
            requirements_version: requirements.version.0,
            state: match work.display() {
                TaskDisplay::NeedsYou => LocalTaskState::NeedsYou,
                TaskDisplay::Working => LocalTaskState::Working,
                TaskDisplay::NobodyWorking => LocalTaskState::NobodyWorking,
                TaskDisplay::Done => LocalTaskState::Done,
                TaskDisplay::Canceled => LocalTaskState::Canceled,
            }
            .into(),
            accepted_revision: match work.outcome {
                TaskOutcome::Accepted(revision) => Some(revision.0),
                TaskOutcome::Open | TaskOutcome::Canceled => None,
            },
            attempts: work
                .attempts
                .iter()
                .zip(&records)
                .map(|(attempt, record)| show_attempt(attempt, record))
                .collect(),
            revisions: work
                .revisions
                .iter()
                .map(|revision| {
                    let mut attempts = work.attempts.iter();
                    let summary = match attempts
                        .find(|attempt| attempt.id == revision.attempt)
                        .map(|attempt| &attempt.status)
                    {
                        Some(AttemptStatus::Ended(AttemptEnd::Delivered(evidence))) => {
                            Attempts::summary_in(conn, evidence)?
                        }
                        _ => String::new(),
                    };
                    Ok(TaskDeliveryRevision {
                        number: revision.number.0,
                        attempt_id: revision.attempt.as_str().to_owned(),
                        review: match revision.review {
                            ReviewStatus::Open => DeliveryReviewState::Open,
                            ReviewStatus::Accepted => DeliveryReviewState::Accepted,
                            ReviewStatus::ChangesRequested => DeliveryReviewState::ChangesRequested,
                            ReviewStatus::Superseded { .. } => DeliveryReviewState::Superseded,
                            ReviewStatus::Expired => DeliveryReviewState::Expired,
                        }
                        .into(),
                        summary,
                    })
                })
                .collect::<Result<_, AttemptsError>>()?,
            open_decisions: work
                .open_decisions()
                .into_iter()
                .map(|decision| OpenTaskDecision {
                    decision: Some(match decision {
                        OwnerDecision::Question(request) => {
                            Decision::QuestionRequestId(request.as_str().to_owned())
                        }
                        OwnerDecision::Failure(attempt) => {
                            Decision::FailedAttemptId(attempt.as_str().to_owned())
                        }
                        OwnerDecision::Guardrail(request) => {
                            Decision::GuardrailRequestId(request.as_str().to_owned())
                        }
                        OwnerDecision::Review(revision) => Decision::ReviewRevision(revision.0),
                    }),
                })
                .collect(),
            agent_requests: show_requests(conn, id, &work)?,
        })
    }
}

fn show_attempt(attempt: &Attempt, record: &AttemptRecord) -> TaskAttempt {
    let (state, ending_note) = match &attempt.status {
        AttemptStatus::Queued => (TaskAttemptState::Queued, ""),
        AttemptStatus::Running => (TaskAttemptState::Running, ""),
        AttemptStatus::Ended(end) => match end {
            AttemptEnd::Delivered(_) => (TaskAttemptState::Delivered, ""),
            AttemptEnd::GaveUp { summary } => (TaskAttemptState::GaveUp, summary.as_str()),
            AttemptEnd::Lost(LossReason::StartFailed(reason)) => {
                (TaskAttemptState::Lost, reason.as_str())
            }
            AttemptEnd::Lost(LossReason::TerminalGone) => (TaskAttemptState::Lost, ""),
            AttemptEnd::Canceled => (TaskAttemptState::Canceled, ""),
        },
    };
    TaskAttempt {
        id: attempt.id.as_str().to_owned(),
        state: state.into(),
        ending_note: ending_note.to_owned(),
        lent_terminal: match &attempt.terminal {
            AttemptTerminal::Bot(_) => None,
            AttemptTerminal::Lent(lent) => Some(LentTerminalRef {
                core_id: lent.0.core_id.to_string(),
                terminal_id: lent.0.terminal_id.to_string(),
            }),
        },
        requirements_version: record.requirements.0,
        created_at: record.created_at_ms,
        started_at: record.started_at_ms,
        ended_at: record.ended_at_ms,
    }
}

pub(crate) fn task_id(id: String) -> Result<TaskId, Trailer> {
    TaskId::try_from(id).map_err(|_| invalid_request("The Task ID is not valid."))
}

fn unusable_text(error: TaskTextError) -> Trailer {
    invalid_request(error.to_string())
}

pub(crate) fn of_task(error: LocalTaskError) -> AttemptsError {
    AttemptsError::Task(error.into())
}

pub(crate) fn trailer(error: AttemptsError) -> Trailer {
    DomainError::from(error).into()
}
