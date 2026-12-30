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
    pub recovery_generation: i64,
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
    pub recovery_generation: i64,
    pub first_attempt_at: i64,
    pub service: String,
    pub account: AccountId,
    pub workspace: WorkspaceId,
    pub id: WorkspaceMutationId,
    pub mutation: String,
    pub payload: serde_json::Value,
}

pub(super) struct WorkspaceTasks;

pub enum WorkspaceWorkStatus {
    Pending,
    Active,
    Rejected(String),
    Ended(String),
}

pub trait WorkspaceWorkObserver: Send + Sync {
    fn check<'a>(
        &'a self,
        work: &'a ActiveWorkspaceWork,
    ) -> sigo_types::BoxFuture<'a, WorkspaceWorkStatus>;
}

pub struct ActiveWorkspaceWork {
    pub service: String,
    pub account: AccountId,
    pub workspace: WorkspaceId,
    pub task: TaskId,
    pub work: crate::AttemptId,
    settled: bool,
}

pub(super) fn keeps(conn: &Connection, task: &TaskId) -> rusqlite::Result<bool> {
    conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM attempt_workspace_tasks WHERE task_id = ?1)",
        [task.as_str()],
        |row| row.get(0),
    )
}

pub(super) fn has_pending_work(conn: &Connection) -> rusqlite::Result<bool> {
    conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM attempt_workspace_writes)
           OR EXISTS (SELECT 1 FROM attempt_workspace_requirements WHERE start_settled = 0)",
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
            "INSERT INTO attempt_workspace_writes (task_id, mutation_id, mutation, payload, recovery_generation)
            SELECT ?1, ?2, 'tasks.endWork', ?3, recovery_generation FROM attempt_workspace_tasks WHERE task_id = ?1",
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
            match observer.check(item).await {
                WorkspaceWorkStatus::Pending => (),
                WorkspaceWorkStatus::Active if item.settled => (),
                status => {
                    self.settle_workspace_work(item.work.clone(), status)
                        .await?;
                }
            }
        }
        Ok(!active.is_empty())
    }

    /// A report releases the terminal immediately. Keep watching its start until
    /// the Service decides it, including when both writes have left this store.
    async fn active_workspace_work(&self) -> Result<Vec<ActiveWorkspaceWork>, AttemptsError> {
        self.snapshot(|_, conn| {
            let mut query = conn.prepare_cached(
                "SELECT service, account_id, workspace_id, remote_task_id, a.id, r.start_settled
                 FROM attempt_history a JOIN attempt_workspace_tasks USING (task_id)
                 JOIN attempt_workspace_requirements r ON r.task_id = a.task_id AND r.version = a.requirements_version
                 WHERE (a.ended_at IS NULL OR r.start_settled = 0) AND NOT EXISTS (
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
                    settled: row.get(5)?,
                })
            })?;
            Ok(rows.collect::<Result<_, _>>()?)
        })
        .await
    }

    async fn settle_workspace_work(
        &self,
        work: crate::AttemptId,
        status: WorkspaceWorkStatus,
    ) -> Result<(), AttemptsError> {
        self.transaction(move |this, tx, now| {
            let (task, ended, settled): (TaskId, bool, bool) = tx.query_row(
                "SELECT a.task_id, a.ended_at IS NOT NULL, r.start_settled
                 FROM attempt_history a JOIN attempt_workspace_requirements r
                   ON r.task_id = a.task_id AND r.version = a.requirements_version
                 WHERE a.id = ?1",
                [work.as_str()], |row| Ok((sigo_store::row_id(row, 0)?, row.get(1)?, row.get(2)?)),
            )?;
            if ended && settled {
                return Ok(());
            }
            let reason = match status {
                WorkspaceWorkStatus::Pending => return Ok(()),
                WorkspaceWorkStatus::Active => None,
                WorkspaceWorkStatus::Ended(_) if ended => None,
                WorkspaceWorkStatus::Ended(reason) | WorkspaceWorkStatus::Rejected(reason) => Some(reason),
            };
            if reason.is_some() && ended {
                // Correct only the provisional report, even if the terminal has
                // started another Attempt since then.
                tx.execute(
                    "UPDATE attempt_history SET ending = ?2 WHERE id = ?1 AND ended_at IS NOT NULL",
                    params![work.as_str(), super::rows::json(&crate::AttemptEnd::Canceled)?],
                )?;
                tx.execute(
                    "DELETE FROM attempt_workspace_writes WHERE task_id = ?1
                     AND mutation = 'tasks.endWork' AND json_extract(payload, '$.workId') = ?2",
                    params![task.as_str(), work.as_str()],
                )?;
            } else if reason.is_some() {
                let (state, _) = this.read_in(tx, &task)?;
                let Some(AttemptTerminal::Lent(terminal)) = state.attempt(&work).map(|a| &a.terminal) else {
                    return Err(AttemptsError::NotFound);
                };
                this.apply_in(
                    tx,
                    &task,
                    EventId::new(format!("workspace-canceled:{}", work.as_str())),
                    AttemptInput::Owner(OwnerCommand::ReleaseTerminal { terminal: terminal.clone() }),
                    now,
                )?;
            }
            tx.execute("UPDATE attempt_workspace_requirements SET start_settled = 1, cancellation_reason = ?2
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
                let original: i64 = tx.query_row(
                    "SELECT recovery_generation FROM attempt_workspace_tasks WHERE task_id = ?1",
                    [task.as_str()],
                    |row| row.get(0),
                )?;
                if original != request.recovery_generation {
                    return Err(conflict());
                }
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
                    "UPDATE attempt_workspace_tasks SET environment_id = ?2, recovery_generation = ?3 WHERE task_id = ?1",
                    params![task.as_str(), request.environment.as_str(), request.recovery_generation],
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
                tx.execute("INSERT INTO attempt_workspace_writes (task_id, mutation_id, mutation, payload, recovery_generation)
                    VALUES (?1, ?2, 'tasks.startWork', ?3, ?4)",
                    params![task.as_str(), attempt.as_str(), payload.to_string(), request.recovery_generation])?;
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

    /// Each linked Account and Workspace has its own FIFO. A failed handoff
    /// stays at the head of its scope across restarts.
    pub async fn pending_workspace_writes(&self) -> Result<Vec<WorkspaceWrite>, AttemptsError> {
        // Commit the first handoff time before the Runtime can lose a Host reply.
        self.store(|_, conn, now| {
            const HEADS: &str = "SELECT MIN(position) FROM attempt_workspace_writes
                    JOIN attempt_workspace_tasks USING (task_id)
                    GROUP BY service, account_id, workspace_id";
            conn.execute(
                &format!(
                    "UPDATE attempt_workspace_writes SET first_attempt_at=?1
                WHERE first_attempt_at IS NULL AND position IN ({HEADS})"
                ),
                [now],
            )?;
            let mut query = conn.prepare_cached(&format!(
                "SELECT service, account_id, workspace_id, mutation_id, mutation, payload,
                        attempt_workspace_writes.recovery_generation, first_attempt_at
                 FROM attempt_workspace_writes JOIN attempt_workspace_tasks USING (task_id)
                 WHERE position IN ({HEADS}) ORDER BY position"
            ))?;
            let rows = query.query_map([], |row| {
                Ok(WorkspaceWrite {
                    service: row.get(0)?,
                    account: sigo_store::row_id(row, 1)?,
                    workspace: sigo_store::row_id(row, 2)?,
                    id: sigo_store::row_id(row, 3)?,
                    mutation: row.get(4)?,
                    payload: super::evidence_rows::parsed(row, 5)?,
                    recovery_generation: row.get(6)?,
                    first_attempt_at: row.get(7)?,
                })
            })?;
            Ok(rows.collect::<Result<_, _>>()?)
        })
        .await
    }

    pub async fn ack_workspace_write(&self, id: WorkspaceMutationId) -> Result<(), AttemptsError> {
        self.transaction(move |_, tx, _| {
            tx.execute(
                "DELETE FROM attempt_workspace_writes WHERE mutation_id = ?1",
                [id.as_str()],
            )?;
            Ok(())
        })
        .await
    }
}
