//! A Workspace Task is read by the Host from its replica. Only the requirements
//! actually given to the agent and the writes awaiting handoff live here.

use std::path::PathBuf;

use rusqlite::{Connection, OptionalExtension, params};
use sigo_tasks::{
    DeliveryRevision, LocalAssignee, LocalTaskError, RequirementsVersion, TaskOutcome,
    TaskRequirements,
};
use sigo_types::delivery::DELIVER_TASK_MUTATION;
use sigo_types::error::{DomainError, IntoDomainError};
use sigo_types::id::{AccountId, EnvironmentId, TaskId, WorkspaceId, WorkspaceMutationId};
use uuid::Uuid;

use super::rows::json;
use super::{Attempts, AttemptsError, ReportToken, TaskPort, new_attempt_id};
use crate::evidence::Baseline;
use crate::{
    Attempt, AttemptId, AttemptInput, AttemptPlace, AttemptTerminal, EventId, OwnerCommand,
    StartPlace, TaskWork,
};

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
    pub place: StartPlace,
    /// The work on the Task that the replica knows of on this computer.
    pub active_work: Option<AttemptId>,
    /// End work that another agent has on this computer first.
    pub take_over: bool,
}

pub struct WorkspaceStarted {
    pub requirements: TaskRequirements,
    pub token: String,
    /// A new Attempt whose directory nobody has recorded yet.
    pub unrecorded: Option<(AttemptId, PathBuf)>,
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
    pub work: AttemptId,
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
        _: &TaskId,
        _: &sigo_types::id::EvidenceId,
        attempt: &AttemptId,
        evidence: &crate::evidence::Evidence,
        _: i64,
    ) -> Result<(), DomainError> {
        let stored =
            |text: Result<String, AttemptsError>| text.map_err(IntoDomainError::into_domain_error);
        tx.execute(
            "INSERT INTO attempt_workspace_evidence (attempt_id, summary, changes, commands, published)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![
                attempt.as_str(),
                evidence.summary,
                stored(json(&evidence.changes))?,
                stored(json(&evidence.commands))?,
                evidence.published.as_ref().map(json).map(stored).transpose()?
            ],
        )
        .map_err(LocalTaskError::from)?;
        Ok(())
    }

    fn ended(
        &self,
        tx: &rusqlite::Transaction<'_>,
        task: &TaskId,
        attempt: &AttemptId,
        end: &crate::AttemptEnd,
    ) -> Result<(), AttemptsError> {
        let outcome = match end {
            crate::AttemptEnd::Delivered(_) => return queue_report(tx, task, attempt),
            crate::AttemptEnd::GaveUp { .. } => "abandoned",
            crate::AttemptEnd::Lost(_) => "lost",
            // The Service has already ended or refused this work.
            crate::AttemptEnd::Canceled => return Ok(()),
        };
        queue_end(tx, task, attempt, outcome)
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

/// Queues the result of `work`, which also ends it. The payload is what was recorded with the evidence.
fn queue_report(
    tx: &rusqlite::Transaction<'_>,
    task: &TaskId,
    work: &AttemptId,
) -> Result<(), AttemptsError> {
    let (remote, environment, mut payload): (
        String,
        String,
        serde_json::Map<String, serde_json::Value>,
    ) = tx.query_row(
        "SELECT remote_task_id, environment_id, published
         FROM attempt_workspace_tasks JOIN attempt_workspace_evidence ON attempt_id = ?2
         WHERE task_id = ?1",
        [task.as_str(), work.as_str()],
        |row| {
            Ok((
                row.get(0)?,
                row.get(1)?,
                super::evidence_rows::parsed(row, 2)?,
            ))
        },
    )?;
    payload.insert("taskId".to_owned(), remote.into());
    payload.insert("environmentId".to_owned(), environment.into());
    payload.insert("workId".to_owned(), work.as_str().into());
    queue(tx, task, DELIVER_TASK_MUTATION, &payload.into())
}

fn queue(
    tx: &rusqlite::Transaction<'_>,
    task: &TaskId,
    mutation: &str,
    payload: &serde_json::Value,
) -> Result<(), AttemptsError> {
    tx.execute(
        "INSERT INTO attempt_workspace_writes (task_id, mutation_id, mutation, payload, recovery_generation)
         SELECT ?1, ?2, ?3, ?4, recovery_generation FROM attempt_workspace_tasks WHERE task_id = ?1",
        params![task.as_str(), Uuid::new_v4().to_string(), mutation, payload.to_string()],
    )?;
    Ok(())
}

/// Queues the end of `work` without a result for the Service.
fn queue_end(
    tx: &rusqlite::Transaction<'_>,
    task: &TaskId,
    work: &AttemptId,
    outcome: &str,
) -> Result<(), AttemptsError> {
    let (remote, environment): (String, String) = tx.query_row(
        "SELECT remote_task_id, environment_id FROM attempt_workspace_tasks WHERE task_id = ?1",
        [task.as_str()],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    let payload = serde_json::json!({
        "taskId": remote, "environmentId": environment, "workId": work, "outcome": outcome
    });
    queue(tx, task, "tasks.endWork", &payload)
}

impl StartPlace {
    const fn directory(&self) -> &PathBuf {
        match self {
            Self::Terminal { directory, .. } | Self::Outside { directory } => directory,
        }
    }
}

impl WorkspaceStart {
    /// Whether the agent that asks is the one at `current`. Sigo recognizes one only by its terminal
    /// and its conversation. What an agent outside says of itself proves nothing.
    fn is_by_agent_of(
        &self,
        tx: &rusqlite::Transaction<'_>,
        task: &TaskId,
        current: &Attempt,
    ) -> Result<bool, AttemptsError> {
        let StartPlace::Terminal {
            terminal,
            conversation,
            ..
        } = &self.place
        else {
            return Ok(false);
        };
        let terminal = AttemptTerminal::Lent(terminal.clone());
        Ok(current.terminal() == Some(&terminal)
            && Attempts::lent_conversation(tx, task, &terminal)?.as_ref() == Some(conversation))
    }

    fn begin(
        self,
        attempts: &Attempts,
        tx: &rusqlite::Transaction<'_>,
        task: &TaskId,
        now: i64,
    ) -> Result<AttemptId, AttemptsError> {
        let attempt = new_attempt_id();
        tx.execute(
            "UPDATE attempt_workspace_tasks SET environment_id = ?2, recovery_generation = ?3 WHERE task_id = ?1",
            params![task.as_str(), self.environment.as_str(), self.recovery_generation],
        )?;
        tx.execute(
            "INSERT INTO attempt_workspace_requirements (task_id, version, title, description)
             SELECT ?1, COALESCE(MAX(version), 0) + 1, ?2, ?3
             FROM attempt_workspace_requirements WHERE task_id = ?1",
            params![task.as_str(), self.title, self.description],
        )?;
        let input = AttemptInput::Owner(OwnerCommand::Start {
            attempt: attempt.clone(),
            place: self.place,
        });
        attempts.apply_in(tx, task, EventId::new(attempt.as_str()), input, now)?;
        let payload = serde_json::json!({
            "taskId": self.task, "environmentId": self.environment,
            "agentName": self.agent, "startedAt": now
        });
        tx.execute(
            "INSERT INTO attempt_workspace_writes (task_id, mutation_id, mutation, payload, recovery_generation)
             VALUES (?1, ?2, 'tasks.startWork', ?3, ?4)",
            params![task.as_str(), attempt.as_str(), payload.to_string(), self.recovery_generation],
        )?;
        Ok(attempt)
    }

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
        reporting: Option<&AttemptId>,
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
        work: AttemptId,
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
                // started another Attempt since then. Its result still goes to the Service, which
                // refuses it with the reason, so that its person finds it among the unsent changes.
                tx.execute(
                    "UPDATE attempt_history SET ending = ?2 WHERE id = ?1 AND ended_at IS NOT NULL",
                    params![work.as_str(), json(&crate::AttemptEnd::Canceled)?],
                )?;
                tx.execute(
                    "DELETE FROM attempt_workspace_writes WHERE task_id = ?1
                     AND mutation = 'tasks.endWork' AND json_extract(payload, '$.workId') = ?2",
                    params![task.as_str(), work.as_str()],
                )?;
            } else if reason.is_some() {
                this.apply_in(
                    tx,
                    &task,
                    EventId::new(format!("workspace-canceled:{}", work.as_str())),
                    AttemptInput::Owner(OwnerCommand::EndWork { attempt: work.clone() }),
                    now,
                )?;
            }
            tx.execute("UPDATE attempt_workspace_requirements SET start_settled = 1, cancellation_reason = ?2
                WHERE task_id = ?1 AND version = (SELECT requirements_version FROM attempt_history WHERE id = ?3)",
                params![task.as_str(), reason, work.as_str()])?;
            Ok(())
        }).await
    }

    /// Starts Workspace work for the agent that asks, or gives it a new report token for the work it
    /// has already.
    ///
    /// A Workspace ID and Task ID are meaningful only in their Account's replica.
    /// Use a separate local key so even a colliding Local Task ID cannot take over its work.
    pub async fn start_workspace(
        &self,
        request: WorkspaceStart,
    ) -> Result<WorkspaceStarted, AttemptsError> {
        self.transaction(move |this, tx, now| {
            let task = request.local_key(tx, now)?;
            let (work, _) = this.read_in(tx, &task)?;
            // The state directory was reset since, so no agent here can report on it.
            let forgotten = request
                .active_work
                .as_ref()
                .filter(|active| work.attempt(active).is_none());
            if forgotten.is_some() && !request.take_over {
                return Err(AttemptsError::AlreadyWorked);
            }
            if let Some(forgotten) = forgotten {
                queue_end(tx, &task, forgotten, "lost")?;
            }
            let directory = request.place.directory().clone();
            let mut unrecorded = None;
            let attempt = match work.unfinished_attempt() {
                Some(current) if request.take_over => {
                    let taken = Self::recorded_place(tx, &task, &work, current)?;
                    let input = AttemptInput::Owner(OwnerCommand::TakeOver { attempt: current.id.clone() });
                    let event = EventId::new(format!("taken-over:{}", current.id.as_str()));
                    this.apply_in(tx, &task, event, input, now)?;
                    let attempt = request.begin(this, tx, &task, now)?;
                    // It goes on with what is there, and both are one piece of work to review.
                    match taken.filter(|(place, _)| *place == directory) {
                        Some((_, baseline)) => Self::set_baseline(tx, &attempt, &baseline)?,
                        None => unrecorded = Some((attempt.clone(), directory)),
                    }
                    attempt
                }
                Some(current) => {
                    let original: i64 = tx.query_row(
                        "SELECT recovery_generation FROM attempt_workspace_tasks WHERE task_id = ?1",
                        [task.as_str()],
                        |row| row.get(0),
                    )?;
                    if original != request.recovery_generation || !request.is_by_agent_of(tx, &task, current)? {
                        return Err(AttemptsError::AlreadyWorked);
                    }
                    current.id.clone()
                }
                None => {
                    let attempt = request.begin(this, tx, &task, now)?;
                    unrecorded = Some((attempt.clone(), directory));
                    attempt
                }
            };
            let token = ReportToken::new();
            token.give_to(tx, &attempt)?;
            Ok(WorkspaceStarted {
                requirements: this.requirements_in(tx, &task)?,
                token: token.as_str().to_owned(),
                unrecorded,
            })
        }).await
    }

    /// Where the agent of `attempt` works and what was there when it began.
    fn recorded_place(
        conn: &Connection,
        task: &TaskId,
        work: &TaskWork,
        attempt: &Attempt,
    ) -> Result<Option<(PathBuf, Baseline)>, AttemptsError> {
        let directory = match &attempt.place {
            AttemptPlace::Outside { directory } => Some(directory.clone()),
            AttemptPlace::Terminal(_) => {
                Self::lent_place(conn, task, work, &attempt.id)?.map(|(directory, _)| directory)
            }
        };
        Ok(directory.zip(Self::baseline_in(conn, &attempt.id)?))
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
