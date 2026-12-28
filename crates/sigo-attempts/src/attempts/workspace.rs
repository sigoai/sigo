//! A Workspace Task is read by the Host from its replica. Only the requirements
//! actually given to the agent and the writes awaiting handoff live here.

use rusqlite::{Connection, OptionalExtension, params};
use sigo_tasks::{
    DeliveryRevision, LocalAssignee, LocalTaskError, RequirementsVersion, TaskOutcome,
    TaskRequirements,
};
use sigo_types::error::DomainError;
use sigo_types::id::{
    AccountId, CliSessionId, EnvironmentId, TaskId, WorkspaceId, WorkspaceMutationId,
};
use uuid::Uuid;

use super::{Attempts, AttemptsError, ReportToken, TaskPort, new_attempt_id};
use crate::{AttemptInput, AttemptTerminal, EventId, LentTerminal, OwnerCommand};

#[derive(Clone)]
pub struct WorkspaceStart {
    pub service: String,
    pub account: AccountId,
    pub workspace: WorkspaceId,
    pub task: TaskId,
    pub environment: EnvironmentId,
    pub agent: String,
    pub title: String,
    pub description: String,
    pub terminal: LentTerminal,
    pub conversation: CliSessionId,
    pub active_work: Option<crate::AttemptId>,
}

pub struct WorkspaceStarted {
    pub requirements: TaskRequirements,
    pub token: String,
}

#[derive(Debug, PartialEq, Eq)]
pub struct WorkspaceWrite {
    pub service: String,
    pub account: AccountId,
    pub workspace: WorkspaceId,
    pub id: WorkspaceMutationId,
    pub mutation: String,
    pub payload: serde_json::Value,
}

pub(super) struct WorkspaceTasks;

pub trait WorkspaceWorkObserver: Send + Sync {
    fn cancellation<'a>(
        &'a self,
        work: &'a ActiveWorkspaceWork,
    ) -> sigo_types::BoxFuture<'a, Option<String>>;
}

pub struct ActiveWorkspaceWork {
    pub service: String,
    pub account: AccountId,
    pub workspace: WorkspaceId,
    pub task: TaskId,
    pub work: crate::AttemptId,
}

pub(super) fn keeps(conn: &Connection, task: &TaskId) -> rusqlite::Result<bool> {
    conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM attempt_workspace_tasks WHERE task_id = ?1)",
        [task.as_str()],
        |row| row.get(0),
    )
}

pub(super) fn has_writes(conn: &Connection) -> rusqlite::Result<bool> {
    conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM attempt_workspace_writes)",
        [],
        |row| row.get(0),
    )
}

impl TaskPort for WorkspaceTasks {
    fn assignee(&self, _: &Connection, _: &TaskId) -> Result<LocalAssignee, LocalTaskError> {
        Ok(LocalAssignee::Person)
    }

    fn requirements(
        &self,
        conn: &Connection,
        task: &TaskId,
    ) -> Result<TaskRequirements, DomainError> {
        let version = conn
            .query_row(
                "SELECT MAX(version) FROM attempt_workspace_requirements WHERE task_id = ?1",
                [task.as_str()],
                |row| row.get(0),
            )
            .map_err(LocalTaskError::from)?;
        self.requirements_at(conn, task, RequirementsVersion(version))
    }

    fn requirements_at(
        &self,
        conn: &Connection,
        task: &TaskId,
        version: RequirementsVersion,
    ) -> Result<TaskRequirements, DomainError> {
        let (title, description): (String, String) = conn.query_row(
            "SELECT title, description FROM attempt_workspace_requirements WHERE task_id = ?1 AND version = ?2",
            params![task.as_str(), version.0], |row| Ok((row.get(0)?, row.get(1)?))
        ).map_err(LocalTaskError::from)?;
        Ok(
            TaskRequirements::from_workspace(version, title, description)
                .map_err(LocalTaskError::from)?,
        )
    }

    fn record_evidence(
        &self,
        tx: &rusqlite::Transaction<'_>,
        task: &TaskId,
        _: &sigo_types::id::EvidenceId,
        attempt: &crate::AttemptId,
        evidence: &crate::evidence::Evidence,
        _: i64,
    ) -> Result<(), DomainError> {
        tx.execute("UPDATE attempt_workspace_requirements SET summary = ?3
            WHERE task_id = ?1 AND version = (SELECT requirements_version FROM attempt_history WHERE id = ?2)",
            params![task.as_str(), attempt.as_str(), evidence.summary]).map_err(LocalTaskError::from)?;
        Ok(())
    }

    fn ended(
        &self,
        tx: &rusqlite::Transaction<'_>,
        task: &TaskId,
        attempt: &crate::AttemptId,
        end: &crate::AttemptEnd,
    ) -> Result<(), AttemptsError> {
        let outcome = match end {
            crate::AttemptEnd::Delivered(_) => "completed",
            crate::AttemptEnd::GaveUp { .. } => "abandoned",
            crate::AttemptEnd::Lost(_) => "lost",
            // The Service has already ended or refused this work.
            crate::AttemptEnd::Canceled => return Ok(()),
        };
        let (remote, environment): (String, String) = tx.query_row(
            "SELECT remote_task_id, environment_id FROM attempt_workspace_tasks WHERE task_id = ?1",
            [task.as_str()],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        let payload = serde_json::json!({
            "taskId": remote, "environmentId": environment, "workId": attempt, "outcome": outcome
        });
        tx.execute(
            "INSERT INTO attempt_workspace_writes (task_id, mutation_id, mutation, payload)
            VALUES (?1, ?2, 'tasks.endWork', ?3)",
            params![
                task.as_str(),
                Uuid::new_v4().to_string(),
                payload.to_string()
            ],
        )?;
        Ok(())
    }

    fn revisions(
        &self,
        _: &Connection,
        _: &TaskId,
    ) -> Result<Vec<DeliveryRevision>, LocalTaskError> {
        Ok(Vec::new())
    }

    fn decision(&self, _: &Connection, _: &TaskId) -> Result<TaskOutcome, DomainError> {
        Ok(TaskOutcome::Open)
    }
}

impl WorkspaceStart {
    fn local_key(&self, tx: &rusqlite::Transaction<'_>, now: i64) -> Result<TaskId, AttemptsError> {
        let key = tx
            .query_row(
                "SELECT task_id FROM attempt_workspace_tasks
             WHERE service = ?1 AND account_id = ?2 AND workspace_id = ?3 AND remote_task_id = ?4",
                params![
                    self.service,
                    self.account.as_str(),
                    self.workspace.as_str(),
                    self.task.as_str()
                ],
                |row| sigo_store::row_id(row, 0),
            )
            .optional()?;
        if let Some(task) = key {
            return Ok(task);
        }
        let task = TaskId::try_from(Uuid::new_v4().to_string())
            .map_err(|err| AttemptsError::Task(err.into()))?;
        Attempts::register_in(tx, &task, now)?;
        tx.execute(
            "INSERT INTO attempt_workspace_tasks (task_id, service, account_id, workspace_id, remote_task_id, environment_id)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![task.as_str(), self.service, self.account.as_str(), self.workspace.as_str(),
                self.task.as_str(), self.environment.as_str()],
        )?;
        Ok(task)
    }
}

impl Attempts {
    /// Check the replica again before accepting a report, even between background checks.
    pub async fn reconcile_workspace_work(
        &self,
        observer: &dyn WorkspaceWorkObserver,
        reporting: Option<&crate::AttemptId>,
    ) -> Result<bool, AttemptsError> {
        let active = self.active_workspace_work().await?;
        for item in &active {
            if reporting.is_some_and(|id| *id != item.work) {
                continue;
            }
            if let Some(reason) = observer.cancellation(item).await {
                self.cancel_workspace_work(item.work.clone(), reason)
                    .await?;
            }
        }
        Ok(!active.is_empty())
    }

    /// The durable Attempt is the watch list. Wait for the Host to own the
    /// start before interpreting an absent work record as a cancellation.
    async fn active_workspace_work(&self) -> Result<Vec<ActiveWorkspaceWork>, AttemptsError> {
        self.snapshot(|_, conn| {
            let mut query = conn.prepare_cached(
                "SELECT service, account_id, workspace_id, remote_task_id, a.id
                 FROM attempt_history a JOIN attempt_workspace_tasks USING (task_id)
                 WHERE a.ended_at IS NULL AND NOT EXISTS (
                    SELECT 1 FROM attempt_workspace_writes WHERE mutation_id = a.id
                 )",
            )?;
            let rows = query.query_map([], |row| {
                Ok(ActiveWorkspaceWork {
                    service: row.get(0)?,
                    account: sigo_store::row_id(row, 1)?,
                    workspace: sigo_store::row_id(row, 2)?,
                    task: sigo_store::row_id(row, 3)?,
                    work: sigo_store::row_id(row, 4)?,
                })
            })?;
            Ok(rows.collect::<Result<_, _>>()?)
        })
        .await
    }

    async fn cancel_workspace_work(
        &self,
        work: crate::AttemptId,
        reason: String,
    ) -> Result<(), AttemptsError> {
        self.transaction(move |this, tx, now| {
            let task: Option<TaskId> = tx.query_row(
                "SELECT task_id FROM attempt_history JOIN attempt_workspace_tasks USING (task_id)
                 WHERE id = ?1 AND ended_at IS NULL",
                [work.as_str()], |row| sigo_store::row_id(row, 0),
            ).optional()?;
            let Some(task) = task else { return Ok(()) };
            let (state, _) = this.read_in(tx, &task)?;
            let Some(AttemptTerminal::Lent(terminal)) = state.attempt(&work).map(|a| &a.terminal) else {
                return Err(AttemptsError::NotFound);
            };
            this.apply_in(tx, &task, EventId::new(format!("workspace-canceled:{}", work.as_str())),
                AttemptInput::Owner(OwnerCommand::ReleaseTerminal {terminal: terminal.clone()}), now)?;
            tx.execute("UPDATE attempt_workspace_requirements SET cancellation_reason = ?2
                WHERE task_id = ?1 AND version = (SELECT requirements_version FROM attempt_history WHERE id = ?3)",
                params![task.as_str(), reason, work.as_str()])?;
            Ok(())
        }).await
    }

    /// A Workspace ID and Task ID are meaningful only in their Account's replica.
    /// Use a separate local key so even a colliding Local Task ID cannot take over its work.
    pub async fn start_workspace(
        &self,
        request: WorkspaceStart,
    ) -> Result<WorkspaceStarted, AttemptsError> {
        self.transaction(move |this, tx, now| {
            let task = request.local_key(tx, now)?;
            let (work, _) = this.read_in(tx, &task)?;
            let conflict = || AttemptsError::Task(DomainError::new(
                sigo_types::error::ErrorKind::Conflict,
                sigo_types::error::codes::TERMINAL_UNAVAILABLE,
                "This Task is already being worked on this computer.",
            ).with_detail("next", "Return to the original agent terminal or wait for it to finish."));
            if let Some(active) = &request.active_work
                && work.unfinished_attempt().is_none_or(|current| &current.id != active) {
                return Err(conflict());
            }
            let attempt = if let Some(current) = work.unfinished_attempt() {
                let conversation = Self::lent_conversation(tx, &task, &current.terminal)?;
                if current.terminal != AttemptTerminal::Lent(request.terminal)
                    || conversation.as_ref() != Some(&request.conversation)
                {
                    return Err(if request.active_work.is_some() { conflict() } else { AttemptsError::TerminalBusy });
                }
                current.id.clone()
            } else {
                let attempt = new_attempt_id();
                tx.execute(
                    "UPDATE attempt_workspace_tasks SET environment_id = ?2 WHERE task_id = ?1",
                    params![task.as_str(), request.environment.as_str()],
                )?;
                tx.execute("INSERT INTO attempt_workspace_requirements (task_id, version, title, description)
                    SELECT ?1, COALESCE(MAX(version), 0) + 1, ?2, ?3
                    FROM attempt_workspace_requirements WHERE task_id = ?1",
                    params![task.as_str(), request.title, request.description])?;
                let input = AttemptInput::Owner(OwnerCommand::Start {
                    attempt: attempt.clone(),
                    terminal: request.terminal,
                    conversation: request.conversation,
                });
                this.apply_in(tx, &task, EventId::new(attempt.as_str()), input, now)?;
                let payload = serde_json::json!({
                    "taskId": request.task, "environmentId": request.environment,
                    "agentName": request.agent, "startedAt": now
                });
                tx.execute("INSERT INTO attempt_workspace_writes (task_id, mutation_id, mutation, payload)
                    VALUES (?1, ?2, 'tasks.startWork', ?3)",
                    params![task.as_str(), attempt.as_str(), payload.to_string()])?;
                attempt
            };
            let token = ReportToken::new();
            token.give_to(tx, &attempt)?;
            Ok(WorkspaceStarted {
                requirements: this.requirements_in(tx, &task)?,
                token: token.as_str().to_owned(),
            })
        }).await
    }

    pub async fn next_workspace_write(&self) -> Result<Option<WorkspaceWrite>, AttemptsError> {
        self.snapshot(|_, conn| {
            let row = conn
                .query_row(
                    "SELECT service, account_id, workspace_id, mutation_id, mutation, payload
                 FROM attempt_workspace_writes JOIN attempt_workspace_tasks USING (task_id)
                 ORDER BY position LIMIT 1",
                    [],
                    |row| {
                        Ok(WorkspaceWrite {
                            service: row.get(0)?,
                            account: sigo_store::row_id(row, 1)?,
                            workspace: sigo_store::row_id(row, 2)?,
                            id: sigo_store::row_id(row, 3)?,
                            mutation: row.get(4)?,
                            payload: super::evidence_rows::parsed(row, 5)?,
                        })
                    },
                )
                .optional()?;
            Ok(row)
        })
        .await
    }

    pub async fn ack_workspace_write(&self, id: WorkspaceMutationId) -> Result<(), AttemptsError> {
        self.store(move |_, tx, _| {
            tx.execute(
                "DELETE FROM attempt_workspace_writes WHERE mutation_id = ?1",
                [id.as_str()],
            )?;
            Ok(())
        })
        .await
    }
}
