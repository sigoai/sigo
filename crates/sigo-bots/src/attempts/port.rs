use rusqlite::{Connection, Transaction};
use sigo_tasks::evidence::Evidence;
use sigo_tasks::{
    DeliveryRevision, LocalAssignee, LocalTaskError, LocalTasks, RequirementsVersion,
    RevisionNumber, TaskOutcome, TaskRequirements,
};
use sigo_types::error::DomainError;
use sigo_types::id::{AttemptId, TaskId};

/// How Attempts reach a **Task**, wherever it is kept (ADR-0103 and ADR-0114).
///
/// Every call gets the open connection to `bots.sqlite`, and the ones that change something run
/// inside the transaction that stores the Attempt. A Task on this computer changes in that
/// transaction. A place elsewhere queues what it has to send in the same transaction and sends it
/// afterwards, and answers reads from what this computer last learned.
pub trait TaskPort: Send + Sync + 'static {
    /// Who supervises the Task at the time of dispatch.
    fn assignee(&self, conn: &Connection, task: &TaskId) -> Result<LocalAssignee, LocalTaskError>;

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
        conn: &Transaction<'_>,
        task: &TaskId,
        id: &str,
        attempt: &AttemptId,
        evidence: &Evidence,
        now_ms: i64,
    ) -> Result<(), DomainError>;

    /// The Task numbers the result, names its reviewer and closes an earlier open review.
    fn present(
        &self,
        conn: &Transaction<'_>,
        task: &TaskId,
        attempt: &AttemptId,
        now_ms: i64,
    ) -> Result<DeliveryRevision, DomainError>;

    /// The Task's Delivery revisions, including the decisions made on them.
    fn revisions(
        &self,
        conn: &Connection,
        task: &TaskId,
    ) -> Result<Vec<DeliveryRevision>, LocalTaskError>;

    fn request_changes(
        &self,
        conn: &Transaction<'_>,
        task: &TaskId,
        revision: RevisionNumber,
        now_ms: i64,
    ) -> Result<(), DomainError>;

    /// The decision on the Task, as far as the Attempts on it were told.
    fn decision(&self, conn: &Connection, task: &TaskId) -> Result<TaskOutcome, DomainError>;

    /// Closes the Task together with the work on it. On this computer that is the decision itself;
    /// elsewhere the decision was made there, and this records that the work here ended with it.
    fn close(
        &self,
        conn: &Transaction<'_>,
        task: &TaskId,
        outcome: TaskOutcome,
        now_ms: i64,
    ) -> Result<(), DomainError>;
}

impl TaskPort for LocalTasks {
    fn assignee(&self, conn: &Connection, task: &TaskId) -> Result<LocalAssignee, LocalTaskError> {
        LocalTasks::assignee(conn, task)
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
        id: &str,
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
