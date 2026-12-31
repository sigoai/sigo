//! What a person reads and decides about the **Local Tasks** of a Bot (ADR-0103, ADR-0104).
//!
//! The Host daemon lets only a person reach the calls that change something.

use rusqlite::{Connection, OptionalExtension, Transaction};
use sigo_protocol::bots::v1::{
    AcceptDeliveryRequest, AnswerTaskFailureRequest, AttemptReportOutcome, BotTerminalRef,
    CancelLocalTaskRequest, CapturedChanges, ChangedFile, ChangedFileKind, CheckedCommand,
    ChecklistCheck, ChecklistFinding, DeliveryEvidence, DeliveryPreview as ShownPreview,
    DeliveryReviewState, EditLocalTaskRequest, KeptWorktree, LeftOutPath, LeftOutReason,
    LentTerminalRef, ListLocalTasksRequest, ListLocalTasksResponse, LocalTask, LocalTaskState,
    MessageWaitReason, OpenTaskDecision, ReportAttemptRequest, RequestDeliveryChangesRequest,
    ReviewAnswer, TaskAttempt, TaskAttemptFailure, TaskAttemptOrigin, TaskAttemptState,
    TaskDeliveryRevision, checklist_check::Basis as ShownBasis,
    delivery_evidence::Changes as ShownChanges, local_task::Branch, open_task_decision::Decision,
};
use sigo_rpc::Trailer;
use sigo_tasks::{RequirementsVersion, TaskDescription, TaskTextError, TaskTitle};
use sigo_types::error::DomainError;
use sigo_types::id::{BotId, TaskId};
use sigo_types::report_command::ReportOutcome;

use super::agent_requests::show_requests;
use super::lending::{proposals_in, show_loan};
use super::{invalid_request, trailer};
use crate::attachments::{Named, named_by_task};
use crate::attempt_machine::{
    Attempt, AttemptEnd, AttemptId, AttemptInput, AttemptOrigin, AttemptStatus, AttemptTerminal,
    EventId, Feedback, LossReason, OwnerCommand, OwnerDecision, RequestId, ReviewStatus,
    RevisionNumber, TaskDisplay, TaskOutcome, TaskWork, WorkDirectory,
};
use crate::attempts::{
    AttemptRecord, Attempts, AttemptsError, MessageWait, ResultBranch, new_attempt_id,
};
use crate::bots_service::BotsServiceState;
use crate::evidence::{self, Basis, ChangeKind, Changes, Commands, Evidence, Finding, ItemCheck};
use crate::live_preview::{PreviewState, preview_in};
use crate::local_tasks::{LocalTaskWork, MAX_FEEDBACK_CHARS, of_task};

const MAX_REPORT_SUMMARY_CHARS: usize = 8_000;
/// Enough to see the result of a command on a card.
const MAX_SHOWN_OUTPUT_CHARS: usize = 2_000;
const MAX_OPERATION_ID_CHARS: usize = 128;

impl BotsServiceState {
    /// The open Local Tasks of every Bot. None with migration drift in their tables.
    pub async fn open_local_tasks(&self) -> Result<Vec<LocalTask>, DomainError> {
        match self.local_tasks() {
            Ok(work) => Ok(work.open_tasks().await?),
            Err(_) => Ok(Vec::new()),
        }
    }
}

impl LocalTaskWork {
    pub(crate) async fn list(
        &self,
        request: ListLocalTasksRequest,
    ) -> Result<ListLocalTasksResponse, Trailer> {
        let bot = (!request.bot_id.is_empty())
            .then(|| BotId::try_from(request.bot_id))
            .transpose()
            .map_err(|_| invalid_request("Choose the Bot whose Tasks to list."))?;
        let work = self.clone();
        self.attempts
            .snapshot(move |_, conn| {
                // The owner's list serves personal Reviews. The original lending card
                // remains in its conversation so the owner can lend again or cancel.
                let mut tasks = Vec::new();
                let mut proposals = Vec::new();
                if let Some(bot) = &bot {
                    tasks = LocalTaskWork::tasks_of(conn, bot)?;
                    proposals = proposals_in(conn, bot)?;
                }
                let personal = conn.prepare_cached(
                    "SELECT task.id FROM task_tasks task JOIN attempt_work work ON work.task_id = task.id
                     WHERE task.assignee_bot IS NULL AND (?1 IS NULL OR (
                         task.created_by_bot = ?1 AND EXISTS (
                             SELECT 1 FROM attempt_terminals terminal
                             WHERE terminal.task_id = task.id AND terminal.attached_at IS NOT NULL
                         )
                     )) ORDER BY work.created_at DESC, task.id"
                )?.query_map([bot.as_ref().map(BotId::as_str)], |row| row.get::<_, String>(0))?
                    .collect::<Result<Vec<_>, _>>()?;
                for id in personal {
                    tasks.push(TaskId::try_from(id).map_err(|error| AttemptsError::Task(error.into()))?);
                }
                Ok(ListLocalTasksResponse {
                    tasks: tasks.iter().map(|task| work.show(conn, task)).collect::<Result<_, _>>()?,
                    lend_proposals: proposals,
                })
            })
            .await
            .map_err(trailer)
    }

    /// The open Local Tasks of every Bot.
    pub(crate) async fn open_tasks(&self) -> Result<Vec<LocalTask>, AttemptsError> {
        let work = self.clone();
        let read = self.attempts.snapshot(move |_, conn| {
            let mut open = Vec::new();
            for id in Self::local_ids(conn)? {
                if work.tasks.read(conn, &id)?.outcome == TaskOutcome::Open {
                    open.push(work.show(conn, &id)?);
                }
            }
            Ok(open)
        });
        read.await
    }

    pub(crate) async fn edit(&self, request: EditLocalTaskRequest) -> Result<LocalTask, Trailer> {
        let task = task_id(request.task_id)?;
        let title = TaskTitle::try_from(request.title.as_str()).map_err(unusable_text)?;
        let description =
            TaskDescription::try_from(request.description.as_str()).map_err(unusable_text)?;
        let edited = RequirementsVersion(request.requirements_version);
        let work = self.clone();
        self.attempts
            .transaction(move |attempts, tx, now_ms| {
                work.tasks
                    .edit(tx, &task, edited, &title, &description, now_ms)
                    .map_err(of_task)?;
                attempts.words_changed(tx, &task, now_ms)?;
                work.show(tx, &task)
            })
            .await
            .map_err(trailer)
    }

    pub(crate) async fn accept(
        &self,
        request: AcceptDeliveryRequest,
    ) -> Result<LocalTask, Trailer> {
        let revision = RevisionNumber(request.revision);
        let command = OwnerCommand::Accept { revision };
        self.decide(
            task_id(request.task_id)?,
            &request.operation_id,
            command,
            |_, _, _| Ok(()),
        )
        .await
    }

    pub(crate) async fn request_changes(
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
            attempt: new_attempt_id(),
            feedback: Feedback::try_from(request.feedback)
                .map_err(|error| invalid_request(error.to_string()))?,
        };
        self.decide(
            task_id(request.task_id)?,
            &request.operation_id,
            command,
            |_, _, _| Ok(()),
        )
        .await
    }

    pub(crate) async fn cancel(
        &self,
        request: CancelLocalTaskRequest,
    ) -> Result<LocalTask, Trailer> {
        self.decide(
            task_id(request.task_id)?,
            &request.operation_id,
            OwnerCommand::CancelTask,
            |_, _, _| Ok(()),
        )
        .await
    }

    pub(crate) async fn answer_failure(
        &self,
        request: AnswerTaskFailureRequest,
    ) -> Result<LocalTask, Trailer> {
        let task = task_id(request.task_id)?;
        let failed = attempt_id(&request.attempt_id)?;
        let text = request.text.trim();
        let command = if request.restart {
            if !text.is_empty() {
                return Err(invalid_request(
                    "Start the work again or write to the Bot, not both.",
                ));
            }
            OwnerCommand::RestartFailed {
                directory: self.place_of(&task, &failed).await?,
                failed,
                attempt: new_attempt_id(),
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
        self.decide(task, &request.operation_id, command, |_, _, _| Ok(()))
            .await
    }

    /// Where the agent of `attempt` was asked to work.
    async fn place_of(&self, task: &TaskId, attempt: &AttemptId) -> Result<WorkDirectory, Trailer> {
        let (_, records) = self.attempts.read(task).await.map_err(trailer)?;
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

    /// Applies `command` once, and `note` with it.
    pub(crate) async fn decide(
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
            .await
            .map_err(trailer)
    }

    pub(crate) fn show(&self, conn: &Connection, id: &TaskId) -> Result<LocalTask, AttemptsError> {
        let task = self.tasks.read(conn, id).map_err(of_task)?;
        let (work, records) = self.attempts.read_in(conn, id)?;
        let requirements = &task.requirements;
        let conversation = match &task.assignee {
            sigo_tasks::LocalAssignee::Bot(bot) => {
                crate::turns::store::task_conversation(conn, bot, id)?
            }
            sigo_tasks::LocalAssignee::Person => None,
        };
        let branch = Attempts::result_branch_in(conn, id)?.map(|branch| match branch {
            ResultBranch::Made(branch) => Branch::ResultBranch(branch),
            ResultBranch::Missing(problem) => Branch::ResultBranchProblem(problem),
        });
        Ok(LocalTask {
            attachments: named_by_task(conn, id)?
                .into_iter()
                .filter_map(|named| match named {
                    Named::Known {
                        conversation,
                        attachment,
                        ..
                    } => Some(sigo_protocol::bots::v1::TaskAttachment {
                        conversation_id: conversation.into_inner(),
                        attachment: Some(attachment.into()),
                    }),
                    // The owner deleted its conversation, and there is nothing to show of it.
                    Named::Forgotten { .. } => None,
                })
                .collect(),
            id: id.to_string(),
            conversation_id: conversation.as_ref().map(|it| it.id.to_string()),
            asked_in: conversation
                .and_then(|it| it.asked_in)
                .map(|it| it.to_string()),
            outside_origin: conn
                .query_row(
                    "SELECT json_extract(c.payload_json, '$.origin') FROM bot_task_proposals w
                 JOIN bot_decision_cards c ON c.id = w.proposal_id WHERE w.task_id = ?1",
                    [id.as_str()],
                    |row| row.get::<_, String>(0),
                )
                .optional()?
                .map(|raw| {
                    let origin: crate::turns::store::DecisionOrigin = serde_json::from_str(&raw)
                        .map_err(|e| sigo_store::StoreError::Io(std::io::Error::other(e)))?;
                    Ok::<_, AttemptsError>(sigo_protocol::bots::v1::OutsideOrigin {
                        conversation_id: origin.conversation_id.to_string(),
                        speaker: origin.speaker,
                        title: origin.title,
                        source_label: origin.source_label,
                    })
                })
                .transpose()?,
            bot_id: match &task.assignee {
                sigo_tasks::LocalAssignee::Person => String::new(),
                sigo_tasks::LocalAssignee::Bot(bot) => bot.to_string(),
            },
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
                    Ok(TaskAttempt {
                        message_waits: message_waits(conn, id, attempt)?,
                        ..show_attempt(conn, &work, attempt, record, requirements.title.as_str())?
                    })
                })
                .collect::<Result<_, AttemptsError>>()?,
            revisions: work
                .revisions
                .iter()
                .map(|revision| {
                    let (summary, conclusion) =
                        sigo_tasks::LocalTasks::evidence(conn, &revision.attempt)?
                            .map(|evidence| (evidence.summary, evidence.conclusion))
                            .unwrap_or_default();
                    let (presented_at, answered_at) =
                        sigo_tasks::LocalTasks::review_times(conn, id, revision.number)?;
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
                        conclusion,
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
            lent: Attempts::loan_for(conn, id)?.map(|loan| {
                show_loan(
                    loan,
                    task.requirements.version,
                    work.outcome,
                    &task.assignee,
                )
            }),
            // The owner may have removed it since.
            result_directory: Attempts::result_directory_in(conn, id)?
                .filter(|(_, directory)| directory.is_dir())
                .map(|(_, directory)| directory.to_string_lossy().into_owned()),
            branch,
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

fn message_waits(
    conn: &Connection,
    task: &TaskId,
    attempt: &Attempt,
) -> Result<Option<i32>, AttemptsError> {
    let Some(terminal) = attempt.terminal() else {
        return Ok(None);
    };
    let wait = Attempts::message_wait_in(conn, task, &attempt.id, terminal)?;
    Ok(wait.map(|wait| match wait {
        MessageWait::UnsentText => MessageWaitReason::UnsentText.into(),
        MessageWait::FieldNotReadable => MessageWaitReason::FieldNotReadable.into(),
    }))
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
                // Only Workspace work is taken over, and that is not shown here.
                LossReason::TerminalGone | LossReason::TakenOver => {
                    TaskAttemptFailure::TerminalGone
                }
            });
            TaskAttemptState::Lost
        }
    };
    let bot_terminal = match attempt.terminal() {
        Some(AttemptTerminal::Lent(_)) | None => None,
        Some(at @ AttemptTerminal::Bot(terminal)) => {
            Attempts::started_terminal_in(conn, terminal.label())?.map(|(core_id, terminal_id)| {
                BotTerminalRef {
                    core_id,
                    terminal_id,
                    in_use: work.holds(at),
                }
            })
        }
    };
    Ok(TaskAttempt {
        message_waits: None,
        id: attempt.id.as_str().to_owned(),
        state: state.into(),
        ending_note: ending_note.to_owned(),
        lent_terminal: match attempt.terminal() {
            Some(AttemptTerminal::Bot(_)) | None => None,
            Some(AttemptTerminal::Lent(lent)) => Some(LentTerminalRef {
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
        evidence: match sigo_tasks::LocalTasks::evidence(conn, &attempt.id)? {
            Some(evidence) => Some(DeliveryEvidence {
                preview: shown_preview(conn, &attempt.id, task_title)?,
                ..show_evidence(evidence)
            }),
            None => None,
        },
        feedback: Attempts::feedback_in(conn, &attempt.id)?.unwrap_or_default(),
        failure: failure.map(Into::into),
        origin: match attempt.origin {
            AttemptOrigin::Dispatched => TaskAttemptOrigin::Dispatched,
            AttemptOrigin::Lent | AttemptOrigin::Started => TaskAttemptOrigin::Lent,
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
    attempt: &AttemptId,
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

pub(crate) fn attempt_id(id: &str) -> Result<AttemptId, Trailer> {
    id.parse()
        .map_err(|_| invalid_request("The Attempt ID is not valid."))
}

pub(crate) fn request_id(id: &str) -> Result<RequestId, Trailer> {
    RequestId::try_from(id).map_err(|_| invalid_request("The Request ID is not valid."))
}

pub(crate) fn unusable_text(error: TaskTextError) -> Trailer {
    invalid_request(error.to_string())
}

/// The event of something a person did. The prefix keeps a client's ID apart from the ones Sigo
/// makes up.
pub(crate) fn operation_event(operation: &str) -> Result<EventId, Trailer> {
    if operation.trim().is_empty() || operation.chars().count() > MAX_OPERATION_ID_CHARS {
        return Err(invalid_request("The operation ID is missing or too long."));
    }
    Ok(EventId::new(format!("owner:{operation}")))
}
