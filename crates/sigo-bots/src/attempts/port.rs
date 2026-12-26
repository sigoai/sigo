use rusqlite::Connection;
use sigo_tasks::{LocalTasks, RequirementsVersion, RevisionNumber, TaskOutcome, TaskRequirements};
use sigo_types::error::DomainError;
use sigo_types::id::TaskId;

/// How Bots reach a **Task**, wherever it is kept (ADR-0103). Bots hold no copy of one.
///
/// Every call gets the open connection to `bots.sqlite`, and the ones that change something run
/// inside the transaction that stores the Attempt. A Task on this computer changes in that
/// transaction. A place elsewhere queues what it has to send in the same transaction and sends it
/// afterwards, and answers reads from what this computer last learned.
pub trait TaskPort: Send + Sync + 'static {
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

    /// Hands in `revision` and opens its **Review request**, which closes an earlier one. Fails on
    /// a Task that takes no more revisions.
    fn present(
        &self,
        conn: &Connection,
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
        conn: &Connection,
        task: &TaskId,
        outcome: TaskOutcome,
        now_ms: i64,
    ) -> Result<(), DomainError>;
}

impl TaskPort for LocalTasks {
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

    fn present(
        &self,
        conn: &Connection,
        task: &TaskId,
        revision: RevisionNumber,
        now_ms: i64,
    ) -> Result<(), DomainError> {
        Ok(LocalTasks::present(self, conn, task, revision, now_ms)?)
    }

    fn decision(&self, conn: &Connection, task: &TaskId) -> Result<TaskOutcome, DomainError> {
        Ok(self.read(conn, task)?.outcome)
    }

    fn close(
        &self,
        conn: &Connection,
        task: &TaskId,
        outcome: TaskOutcome,
        now_ms: i64,
    ) -> Result<(), DomainError> {
        Ok(self.settle(conn, task, outcome, now_ms)?)
    }
}
