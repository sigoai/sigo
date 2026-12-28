use rusqlite::{Connection, Transaction};
use sigo_tasks::evidence::Evidence;
use sigo_tasks::{
    DeliveryRevision, LocalAssignee, LocalTaskError, LocalTasks, RequirementsVersion,
    RevisionNumber, TaskOutcome, TaskRequirements,
};
use sigo_types::BoxFuture;
use sigo_types::error::DomainError;
use sigo_types::id::{AttemptId, BotId, EvidenceId, TaskId};

use super::{Attempts, EffectOutcome, PendingEffect};
use crate::attempt_machine::{AttemptEffect, AttemptEnd, AttemptStatus, RequestId, SupervisorWake};

/// A supervisor makes decisions through Attempt commands. The effect ID identifies the
/// operation across retries. Only the current Bot assignee ever receives these calls.
pub trait Supervisor: Send + Sync {
    fn judge_request<'a>(
        &'a self,
        bot: &'a BotId,
        effect: &'a PendingEffect,
        request: &'a RequestId,
    ) -> BoxFuture<'a, EffectOutcome>;
    fn check_result<'a>(
        &'a self,
        bot: &'a BotId,
        effect: &'a PendingEffect,
        attempt: &'a AttemptId,
    ) -> BoxFuture<'a, EffectOutcome>;
    fn after_failure<'a>(
        &'a self,
        bot: &'a BotId,
        effect: &'a PendingEffect,
        attempt: &'a AttemptId,
    ) -> BoxFuture<'a, EffectOutcome>;
}

impl Attempts {
    /// Route the three decisions only after the machine has classified the request or ending.
    pub async fn supervise(
        &self,
        supervisor: &dyn Supervisor,
        effect: &PendingEffect,
    ) -> EffectOutcome {
        let Ok(bot) = effect.bot() else {
            return EffectOutcome::Done;
        };
        match &effect.effect {
            AttemptEffect::WakeSupervisor(SupervisorWake::Asked(request)) => {
                supervisor.judge_request(bot, effect, request).await
            }
            AttemptEffect::WakeSupervisor(SupervisorWake::AttemptEnded(attempt)) => {
                let Ok((work, _)) = self.read(&effect.task).await else {
                    return EffectOutcome::NotYet;
                };
                match work.attempt(attempt).map(|it| &it.status) {
                    Some(AttemptStatus::Ended(AttemptEnd::Delivered(_))) => {
                        supervisor.check_result(bot, effect, attempt).await
                    }
                    Some(AttemptStatus::Ended(AttemptEnd::Lost(_) | AttemptEnd::GaveUp { .. })) => {
                        supervisor.after_failure(bot, effect, attempt).await
                    }
                    _ => EffectOutcome::Done,
                }
            }
            _ => EffectOutcome::NotYet,
        }
    }
}

/// How Attempts reach a **Task**, wherever it is kept (ADR-0103 and ADR-0114).
///
/// Every call gets the open connection to `bots.sqlite`, and the ones that change something run
/// inside the transaction that stores the Attempt. A Task on this computer changes in that
/// transaction. A place elsewhere queues what it has to send in the same transaction and sends it
/// afterwards, and answers reads from what this computer last learned.
pub trait TaskPort: Send + Sync + 'static {
    /// Record a remote ending in the same transaction as the transition.
    fn ended(
        &self,
        _tx: &Transaction<'_>,
        _task: &TaskId,
        _attempt: &AttemptId,
        _end: &AttemptEnd,
    ) -> Result<(), super::AttemptsError> {
        Ok(())
    }

    /// Who supervises the Task when this decision commits.
    fn assignee(&self, conn: &Connection, task: &TaskId) -> Result<LocalAssignee, LocalTaskError>;

    /// Change the Task and its supervision in one commit.
    fn assign(
        &self,
        _conn: &Transaction<'_>,
        _task: &TaskId,
        _assignee: &LocalAssignee,
    ) -> Result<(), LocalTaskError> {
        Err(LocalTaskError::Closed)
    }

    /// An interrupted check uses the exact requirements given to the agent.
    fn mark_unverified(
        &self,
        _conn: &Transaction<'_>,
        _task: &TaskId,
        _attempt: &AttemptId,
        _version: RequirementsVersion,
    ) -> Result<(), DomainError> {
        Err(LocalTaskError::Closed.into())
    }

    /// What the Task asks for now.
    fn requirements(
        &self,
        conn: &Connection,
        task: &TaskId,
    ) -> Result<TaskRequirements, DomainError>;

    /// What the Task asked for when an Attempt was given `version`.
    fn requirements_at(
        &self,
        conn: &Connection,
        task: &TaskId,
        version: RequirementsVersion,
    ) -> Result<TaskRequirements, DomainError>;

    /// Records the evidence that a later presentation will reference by Attempt.
    fn record_evidence(
        &self,
        _conn: &Transaction<'_>,
        _task: &TaskId,
        _id: &EvidenceId,
        _attempt: &AttemptId,
        _evidence: &Evidence,
        _now_ms: i64,
    ) -> Result<(), DomainError> {
        Err(LocalTaskError::Closed.into())
    }

    /// The Task numbers the result, names its reviewer and closes an earlier open review.
    fn present(
        &self,
        _conn: &Transaction<'_>,
        _task: &TaskId,
        _attempt: &AttemptId,
        _now_ms: i64,
    ) -> Result<DeliveryRevision, DomainError> {
        Err(LocalTaskError::Closed.into())
    }

    /// The Task's Delivery revisions, including the decisions made on them.
    fn revisions(
        &self,
        conn: &Connection,
        task: &TaskId,
    ) -> Result<Vec<DeliveryRevision>, LocalTaskError>;

    fn request_changes(
        &self,
        _conn: &Transaction<'_>,
        _task: &TaskId,
        _revision: RevisionNumber,
        _now_ms: i64,
    ) -> Result<(), DomainError> {
        Err(LocalTaskError::Closed.into())
    }

    /// The decision on the Task, as far as the Attempts on it were told.
    fn decision(&self, conn: &Connection, task: &TaskId) -> Result<TaskOutcome, DomainError>;

    /// Closes the Task together with the work on it. On this computer that is the decision itself;
    /// elsewhere the decision was made there, and this records that the work here ended with it.
    fn close(
        &self,
        _conn: &Transaction<'_>,
        _task: &TaskId,
        _outcome: TaskOutcome,
        _now_ms: i64,
    ) -> Result<(), DomainError> {
        Err(LocalTaskError::Closed.into())
    }
}

impl TaskPort for LocalTasks {
    fn assignee(&self, conn: &Connection, task: &TaskId) -> Result<LocalAssignee, LocalTaskError> {
        LocalTasks::assignee(conn, task)
    }

    fn assign(
        &self,
        conn: &Transaction<'_>,
        task: &TaskId,
        assignee: &LocalAssignee,
    ) -> Result<(), LocalTaskError> {
        LocalTasks::assign(conn, task, assignee)
    }

    fn mark_unverified(
        &self,
        conn: &Transaction<'_>,
        task: &TaskId,
        attempt: &AttemptId,
        version: RequirementsVersion,
    ) -> Result<(), DomainError> {
        use sigo_tasks::evidence::{Finding, ItemCheck};
        let requirements = LocalTasks::requirements(self, conn, task, version)?;
        let checks: Vec<_> = requirements
            .description
            .checklist()
            .into_iter()
            .map(|item| ItemCheck {
                item: item.to_owned(),
                finding: Finding::NotVerified,
                note: String::new(),
            })
            .collect();
        Ok(LocalTasks::set_checks(conn, attempt, &checks)?)
    }

    fn requirements(
        &self,
        conn: &Connection,
        task: &TaskId,
    ) -> Result<TaskRequirements, DomainError> {
        Ok(self.read(conn, task)?.requirements)
    }

    fn requirements_at(
        &self,
        conn: &Connection,
        task: &TaskId,
        version: RequirementsVersion,
    ) -> Result<TaskRequirements, DomainError> {
        Ok(LocalTasks::requirements(self, conn, task, version)?)
    }

    fn record_evidence(
        &self,
        conn: &Transaction<'_>,
        task: &TaskId,
        id: &EvidenceId,
        attempt: &AttemptId,
        evidence: &Evidence,
        now_ms: i64,
    ) -> Result<(), DomainError> {
        Ok(LocalTasks::record_evidence(
            conn, task, id, attempt, evidence, now_ms,
        )?)
    }

    fn present(
        &self,
        conn: &Transaction<'_>,
        task: &TaskId,
        attempt: &AttemptId,
        now_ms: i64,
    ) -> Result<DeliveryRevision, DomainError> {
        Ok(LocalTasks::present(self, conn, task, attempt, now_ms)?)
    }

    fn revisions(
        &self,
        conn: &Connection,
        task: &TaskId,
    ) -> Result<Vec<DeliveryRevision>, LocalTaskError> {
        LocalTasks::revisions(self, conn, task)
    }

    fn request_changes(
        &self,
        conn: &Transaction<'_>,
        task: &TaskId,
        revision: RevisionNumber,
        now_ms: i64,
    ) -> Result<(), DomainError> {
        Ok(LocalTasks::request_changes(
            self, conn, task, revision, now_ms,
        )?)
    }

    fn decision(&self, conn: &Connection, task: &TaskId) -> Result<TaskOutcome, DomainError> {
        Ok(self.read(conn, task)?.outcome)
    }

    fn close(
        &self,
        conn: &Transaction<'_>,
        task: &TaskId,
        outcome: TaskOutcome,
        now_ms: i64,
    ) -> Result<(), DomainError> {
        Ok(self.settle(conn, task, outcome, now_ms)?)
    }
}
