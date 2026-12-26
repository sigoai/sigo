//! What a person reads and decides about the **Local Tasks** of a Bot (ADR-0103, ADR-0104).
//!
//! The Host daemon lets only a person reach the calls that change something.

use std::sync::Arc;

use rusqlite::{Connection, Transaction};
use sigo_protocol::bots::v1::{
    AcceptDeliveryRequest, AnswerTaskFailureRequest, AttemptReportOutcome, BotTerminalRef,
    CancelLocalTaskRequest, CapturedChanges, ChangedFile, ChangedFileKind, CheckedCommand,
    ChecklistCheck, ChecklistFinding, DeliveryEvidence, DeliveryPreview as ShownPreview,
    DeliveryReviewState, EditLocalTaskRequest, KeptWorktree, LeftOutPath, LeftOutReason,
    LentTerminalRef, ListLocalTasksRequest, ListLocalTasksResponse, LocalTask, LocalTaskState,
    OpenTaskDecision, ReportAttemptRequest, RequestDeliveryChangesRequest, ReviewAnswer,
    TaskAttempt, TaskAttemptFailure, TaskAttemptOrigin, TaskAttemptState, TaskDeliveryRevision,
    checklist_check::Basis as ShownBasis, delivery_evidence::Changes as ShownChanges,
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
    Attempt, AttemptEnd, AttemptId, AttemptInput, AttemptOrigin, AttemptStatus, AttemptTerminal,
    EventId, Feedback, LossReason, OwnerCommand, OwnerDecision, ReviewStatus, RevisionNumber,
    TaskDisplay, TaskOutcome, TaskWork, WorkDirectory,
};
use crate::attempts::{AttemptRecord, Attempts, AttemptsError};
use crate::bots_service::invalid_request;
use crate::evidence::{self, Basis, ChangeKind, Changes, Commands, Evidence, Finding, ItemCheck};
use crate::lending::show_loan;
use crate::live_preview::{PreviewState, preview_in};

pub(crate) const MAX_FEEDBACK_CHARS: usize = 20_000;
const MAX_REPORT_SUMMARY_CHARS: usize = 8_000;
/// Enough to see the result of a command on a card.
const MAX_SHOWN_OUTPUT_CHARS: usize = 2_000;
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
        self.attempts
            .snapshot(|conn| {
                Ok(ListLocalTasksResponse {
                    tasks: Attempts::tasks_of(conn, &bot)?
                        .iter()
                        .map(|task| self.show(conn, task))
                        .collect::<Result<_, _>>()?,
                    lend_proposals: Self::proposals_in(conn, &bot)?,
                })
            })
            .map_err(trailer)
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
                Attempts::words_changed(tx, &task, now_ms)?;
                work.show(tx, &task)
            })
            .map_err(trailer)
    }

    pub(crate) fn accept(&self, request: AcceptDeliveryRequest) -> Result<LocalTask, Trailer> {
        let revision = RevisionNumber(request.revision);
        let command = OwnerCommand::Accept { revision };
        self.decide(
            task_id(request.task_id)?,
            &request.operation_id,
            command,
            move |tx, task, now_ms| Attempts::note_answer(tx, task, revision, now_ms),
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
        let revision = RevisionNumber(request.revision);
        let command = OwnerCommand::RequestChanges {
            revision,
            attempt: AttemptId::new(Uuid::new_v4().to_string()),
            feedback: Feedback::try_from(request.feedback)
                .map_err(|error| invalid_request(error.to_string()))?,
        };
        self.decide(
            task_id(request.task_id)?,
            &request.operation_id,
            command,
            move |tx, task, now_ms| Attempts::note_answer(tx, task, revision, now_ms),
        )
    }

    pub(crate) fn cancel(&self, request: CancelLocalTaskRequest) -> Result<LocalTask, Trailer> {
        self.decide(
            task_id(request.task_id)?,
            &request.operation_id,
            OwnerCommand::CancelTask,
            |_, _, _| Ok(()),
        )
    }

    pub(crate) fn answer_failure(
        &self,
        request: AnswerTaskFailureRequest,
    ) -> Result<LocalTask, Trailer> {
        let failed = AttemptId::new(request.attempt_id);
        let text = request.text.trim();
        let command = if request.restart {
            if !text.is_empty() {
                return Err(invalid_request(
                    "Start the work again or write to the Bot, not both.",
                ));
            }
            OwnerCommand::RestartFailed {
                directory: self.place_of(&request.task_id, &failed)?,
                failed,
                attempt: AttemptId::new(Uuid::new_v4().to_string()),
            }
        } else if text.is_empty() || text.chars().count() > MAX_FEEDBACK_CHARS {
            return Err(invalid_request(format!(
                "Write an answer of 1 to {MAX_FEEDBACK_CHARS} characters."
            )));
        } else {
            OwnerCommand::AnswerFailure {
                attempt: failed,
                text: text.to_owned(),
            }
        };
        self.decide(
            task_id(request.task_id)?,
            &request.operation_id,
            command,
            |_, _, _| Ok(()),
        )
    }

    /// Where the agent of `attempt` was asked to work.
    fn place_of(&self, task: &str, attempt: &AttemptId) -> Result<WorkDirectory, Trailer> {
        let task = task_id(task.to_owned())?;
        let (_, records) = self.attempts.read(&task).map_err(trailer)?;
        records
            .into_iter()
            .find(|record| record.id == *attempt)
            .and_then(|record| record.directory)
            .ok_or_else(|| {
                invalid_request(
                    "Sigo does not know where this agent worked. Write to the Bot what it should do.",
                )
            })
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

    /// The evidence of the result of `attempt`, whose change of one file a person reads.
    pub(crate) fn changes_of(&self, task: String, attempt: String) -> Result<Changes, Trailer> {
        let (task, attempt) = (task_id(task)?, AttemptId::new(attempt));
        let found = self.attempts.snapshot(|conn| {
            let (work, _) = self.attempts.read_in(conn, &task)?;
            match work.attempt(&attempt) {
                Some(_) => Attempts::evidence_in(conn, &attempt),
                None => Ok(None),
            }
        });
        found
            .map_err(trailer)?
            .map(|evidence| evidence.changes)
            .ok_or_else(|| invalid_request("This Attempt has no result."))
    }

    /// Applies `command` once, and `note` with it.
    pub(crate) fn decide(
        &self,
        task: TaskId,
        operation: &str,
        command: OwnerCommand,
        note: impl FnOnce(&Transaction<'_>, &TaskId, i64) -> Result<(), AttemptsError> + Send + 'static,
    ) -> Result<LocalTask, Trailer> {
        let event = operation_event(operation)?;
        let work = self.clone();
        self.attempts
            .transaction(move |attempts, tx, now_ms| {
                if !attempts.read_in(tx, &task)?.0.applied.contains(&event) {
                    attempts.apply_in(tx, &task, event, AttemptInput::Owner(command), now_ms)?;
                    note(tx, &task, now_ms)?;
                }
                work.show(tx, &task)
            })
            .map_err(trailer)
    }

    pub(crate) fn show(&self, conn: &Connection, id: &TaskId) -> Result<LocalTask, AttemptsError> {
        let task = self.tasks.read(conn, id).map_err(of_task)?;
        let (work, records) = self.attempts.read_in(conn, id)?;
        let requirements = &task.requirements;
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
                .map(|(attempt, record)| {
                    show_attempt(conn, &work, attempt, record, requirements.title.as_str())
                })
                .collect::<Result<_, _>>()?,
            revisions: work
                .revisions
                .iter()
                .map(|revision| {
                    let summary = Attempts::evidence_in(conn, &revision.attempt)?
                        .map_or_else(String::new, |evidence| evidence.summary);
                    let (presented_at, answered_at) =
                        Attempts::review_times_in(conn, id, revision.number)?;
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
                        presented_at,
                        superseded_by: match revision.review {
                            ReviewStatus::Superseded { by } => Some(by.0),
                            _ => None,
                        },
                        answer: answered_at.map(|answered_at| ReviewAnswer { answered_at }),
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
            core_unreachable: work
                .unfinished_attempt()
                .is_some_and(|it| self.attempts.waits_for_core(&it.id)),
            lent: Attempts::loan_for(conn, id)?
                .map(|loan| show_loan(loan, task.requirements.version, work.outcome)),
            // The owner may have removed it since.
            result_directory: Attempts::result_directory_in(conn, id)?
                .filter(|(_, directory)| directory.is_dir())
                .map(|(_, directory)| directory.to_string_lossy().into_owned()),
            kept_worktrees: Attempts::kept_worktrees_in(conn, id)?
                .into_iter()
                .map(|kept| KeptWorktree {
                    attempt_id: kept.attempt.as_str().to_owned(),
                    directory: kept.directory.to_string_lossy().into_owned(),
                    reason: kept.reason,
                    changes: match kept.changes {
                        Changes::Captured(changes) => Some(show_changes(changes)),
                        Changes::NoRepository | Changes::NotCaptured { .. } => None,
                    },
                    discard_token: kept.token,
                })
                .collect(),
        })
    }
}

/// The outcome and the trimmed summary of a report.
pub(crate) fn read_report(
    request: &ReportAttemptRequest,
) -> Result<(ReportOutcome, String), Trailer> {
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
    Ok((outcome, summary.to_owned()))
}

fn show_attempt(
    conn: &Connection,
    work: &TaskWork,
    attempt: &Attempt,
    record: &AttemptRecord,
    task_title: &str,
) -> Result<TaskAttempt, AttemptsError> {
    let mut failure = None;
    let mut ending_note = "";
    let state = match &attempt.status {
        AttemptStatus::Queued => TaskAttemptState::Queued,
        AttemptStatus::Running => TaskAttemptState::Running,
        AttemptStatus::WaitingForLimit { .. } => TaskAttemptState::WaitingForLimit,
        AttemptStatus::Ended(AttemptEnd::Delivered(_)) => TaskAttemptState::Delivered,
        AttemptStatus::Ended(AttemptEnd::Canceled) => TaskAttemptState::Canceled,
        AttemptStatus::Ended(AttemptEnd::GaveUp { summary }) => {
            failure = Some(TaskAttemptFailure::GaveUp);
            ending_note = summary;
            TaskAttemptState::GaveUp
        }
        AttemptStatus::Ended(AttemptEnd::Lost(reason)) => {
            failure = Some(match reason {
                LossReason::NoDirectory(why) => {
                    ending_note = why;
                    TaskAttemptFailure::NoDirectory
                }
                LossReason::StartFailed(why) => {
                    ending_note = why;
                    TaskAttemptFailure::NotStarted
                }
                LossReason::TerminalGone => TaskAttemptFailure::TerminalGone,
            });
            TaskAttemptState::Lost
        }
    };
    let bot_terminal = match &attempt.terminal {
        AttemptTerminal::Lent(_) => None,
        AttemptTerminal::Bot(terminal) => Attempts::started_terminal_in(conn, terminal.label())?
            .map(|(core_id, terminal_id)| BotTerminalRef {
                core_id,
                terminal_id,
                in_use: work.holds(&attempt.terminal),
            }),
    };
    Ok(TaskAttempt {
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
        limit_resets_at: match attempt.status {
            AttemptStatus::WaitingForLimit { resets_at_ms } => Some(resets_at_ms),
            _ => None,
        },
        evidence: match Attempts::evidence_in(conn, &attempt.id)? {
            Some(evidence) => Some(DeliveryEvidence {
                preview: shown_preview(conn, attempt.id.as_str(), task_title)?,
                ..show_evidence(evidence)
            }),
            None => None,
        },
        feedback: Attempts::feedback_in(conn, &attempt.id)?.unwrap_or_default(),
        failure: failure.map(Into::into),
        origin: match attempt.origin {
            AttemptOrigin::Dispatched => TaskAttemptOrigin::Dispatched,
            AttemptOrigin::Lent => TaskAttemptOrigin::Lent,
            AttemptOrigin::SentBack(_) => TaskAttemptOrigin::SentBack,
            AttemptOrigin::ChangesRequested(_) => TaskAttemptOrigin::ChangesRequested,
            AttemptOrigin::Restarted => TaskAttemptOrigin::Restarted,
        }
        .into(),
        bot_terminal,
    })
}

fn show_evidence(evidence: Evidence) -> DeliveryEvidence {
    let checks = evidence
        .checks
        .iter()
        .map(|check| show_check(check, &evidence.commands))
        .collect();
    DeliveryEvidence {
        changes: Some(match evidence.changes {
            Changes::Captured(changes) => ShownChanges::Captured(show_changes(changes)),
            Changes::NoRepository => ShownChanges::NoRepository(true),
            Changes::NotCaptured { why } => ShownChanges::NotCaptured(why),
        }),
        checks,
        preview: None,
    }
}

/// The preview of a result, when it can be opened.
fn shown_preview(
    conn: &Connection,
    attempt: &str,
    task_title: &str,
) -> Result<Option<ShownPreview>, AttemptsError> {
    let preview = preview_in(conn, attempt)?;
    Ok(preview
        .filter(|preview| preview.state != PreviewState::Unavailable)
        .map(|preview| ShownPreview {
            title: preview.title.unwrap_or_else(|| task_title.to_owned()),
            asleep: preview.state == PreviewState::Asleep,
        }))
}

fn show_changes(changes: evidence::CapturedChanges) -> CapturedChanges {
    CapturedChanges {
        total_files: u32::try_from(changes.total_files).unwrap_or(u32::MAX),
        added_lines: changes.added,
        removed_lines: changes.removed,
        left_out: changes
            .end
            .left_out
            .into_iter()
            .map(|path| LeftOutPath {
                // Git lists a repository inside as a folder, and everything else as files.
                reason: if path.ends_with('/') {
                    LeftOutReason::NestedRepository
                } else {
                    LeftOutReason::TooLarge
                }
                .into(),
                path,
            })
            .collect(),
        files: changes.files.into_iter().map(show_file).collect(),
    }
}

fn show_file(file: evidence::ChangedFile) -> ChangedFile {
    let kind = match file.kind {
        ChangeKind::Added => ChangedFileKind::Added,
        ChangeKind::Modified => ChangedFileKind::Modified,
        ChangeKind::Deleted => ChangedFileKind::Deleted,
        ChangeKind::Renamed => ChangedFileKind::Renamed,
    };
    ChangedFile {
        path: file.path,
        previous_path: file.previous_path,
        kind: kind.into(),
        added_lines: file.lines.map(|(added, _)| added),
        removed_lines: file.lines.map(|(_, removed)| removed),
    }
}

fn show_check(check: &ItemCheck, commands: &Commands) -> ChecklistCheck {
    let (finding, basis) = match &check.finding {
        Finding::Met { basis } => (ChecklistFinding::Met, Some(basis)),
        Finding::NotMet { basis } => (ChecklistFinding::NotMet, basis.as_ref()),
        Finding::NotVerified => (ChecklistFinding::NotVerified, None),
    };
    let basis = basis.and_then(|basis| match basis {
        Basis::File(path) => Some(ShownBasis::File(path.clone())),
        Basis::Command(number) => commands.numbered(*number).map(|ran| {
            let skipped = ran
                .output
                .chars()
                .count()
                .saturating_sub(MAX_SHOWN_OUTPUT_CHARS);
            ShownBasis::Command(CheckedCommand {
                command: ran.command.clone(),
                ending: ran.ending(),
                output: ran.output.chars().skip(skipped).collect(),
            })
        }),
    });
    ChecklistCheck {
        item: check.item.clone(),
        finding: finding.into(),
        note: check.note.clone(),
        basis,
    }
}

pub(crate) fn task_id(id: String) -> Result<TaskId, Trailer> {
    TaskId::try_from(id).map_err(|_| invalid_request("The Task ID is not valid."))
}

pub(crate) fn unusable_text(error: TaskTextError) -> Trailer {
    invalid_request(error.to_string())
}

pub(crate) fn of_task(error: LocalTaskError) -> AttemptsError {
    AttemptsError::Task(error.into())
}

/// The event of something a person did. The prefix keeps a client's ID apart from the ones Sigo
/// makes up.
pub(crate) fn operation_event(operation: &str) -> Result<EventId, Trailer> {
    if operation.trim().is_empty() || operation.chars().count() > MAX_OPERATION_ID_CHARS {
        return Err(invalid_request("The operation ID is missing or too long."));
    }
    Ok(EventId::new(format!("owner:{operation}")))
}

pub(crate) fn trailer(error: AttemptsError) -> Trailer {
    DomainError::from(error).into()
}
