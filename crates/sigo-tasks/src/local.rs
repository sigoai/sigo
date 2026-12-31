use rusqlite::{Connection, OptionalExtension, Row, Transaction, params};
use sigo_store::{Migration, SchemaPlan, SqliteStore, StoreError, rehearse_and_apply};
use sigo_types::error::{DomainError, ErrorKind, IntoDomainError, codes};
use sigo_types::id::{AttemptId, BotId, TaskId};
use thiserror::Error;

use crate::delivery::{DeliveryRevision, ReviewStatus};
use crate::task::{
    Kept, LocalAssignee, RequirementsVersion, RevisionNumber, Task, TaskAuthor, TaskDescription,
    TaskOutcome, TaskRequirements, TaskTextError, TaskTitle,
};

const CREATE_LOCAL_TASKS: &str = "
CREATE TABLE task_tasks (
    id TEXT PRIMARY KEY,
    created_by_bot TEXT,
    requirements_version INTEGER NOT NULL,
    presented_revision INTEGER,
    outcome TEXT NOT NULL CHECK (outcome IN ('open', 'accepted', 'canceled')),
    accepted_revision INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    closed_at INTEGER,
    CHECK ((outcome = 'accepted') = (accepted_revision IS NOT NULL)),
    CHECK ((outcome = 'open') = (closed_at IS NULL))
);

CREATE TABLE task_requirements (
    task_id TEXT NOT NULL REFERENCES task_tasks(id) ON DELETE CASCADE,
    version INTEGER NOT NULL,
    title TEXT NOT NULL,
    description TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (task_id, version)
);
";

const MIGRATIONS: &[Migration] = &[
    Migration {
        version: 1,
        name: "create_local_tasks",
        sql: CREATE_LOCAL_TASKS,
    },
    Migration {
        version: 2,
        name: "local_task_deliveries",
        sql: include_str!("delivery.sql"),
    },
    Migration {
        version: 3,
        name: "local_task_assignee",
        sql: "ALTER TABLE task_tasks ADD COLUMN assignee_bot TEXT CHECK (assignee_bot != '');
              UPDATE task_tasks SET assignee_bot = created_by_bot;",
    },
    Migration {
        version: 4,
        name: "delivery_conclusion",
        sql: "ALTER TABLE task_delivery_evidence ADD COLUMN conclusion TEXT NOT NULL DEFAULT '';",
    },
];

const PLAN: SchemaPlan = SchemaPlan {
    namespace: "tasks",
    migrations: MIGRATIONS,
};

/// Copy-rehearsed schema migration plan for the `tasks` namespace inside `bots.sqlite`.
pub const fn schema_plan() -> SchemaPlan {
    PLAN
}

/// Why a Local Task was not read or changed. Nothing changed in either case.
#[derive(Debug, Error)]
pub enum LocalTaskError {
    #[error("This Task no longer exists.")]
    NotFound,
    #[error("This Task is closed.")]
    Closed,
    #[error("This Task was edited meanwhile. Read it again, then repeat your change.")]
    StaleRequirements { current: RequirementsVersion },
    /// Only the latest presented revision can be accepted.
    #[error("r{} is not the current result of this Task. Review the current one.", .asked.0)]
    StaleRevision {
        asked: RevisionNumber,
        current: Option<RevisionNumber>,
    },
    #[error(transparent)]
    Text(#[from] TaskTextError),
    /// Never read as a default: the caller must not act on a Task it cannot read.
    /// `what` names the stored value.
    #[error("Task {task} cannot be read: {what}: {source}")]
    Unreadable {
        task: TaskId,
        what: &'static str,
        source: Box<dyn std::error::Error + Send + Sync>,
    },
    #[error(transparent)]
    Store(#[from] StoreError),
}

impl From<rusqlite::Error> for LocalTaskError {
    fn from(error: rusqlite::Error) -> Self {
        Self::Store(error.into())
    }
}

impl IntoDomainError for LocalTaskError {
    fn into_domain_error(self) -> DomainError {
        let (kind, code) = match self {
            Self::NotFound => (ErrorKind::NotFound, codes::TASK_NOT_FOUND),
            Self::Closed => (ErrorKind::FailedPrecondition, codes::TASK_CLOSED),
            Self::StaleRequirements { .. } | Self::StaleRevision { .. } => {
                (ErrorKind::Conflict, codes::VERSION_CONFLICT)
            }
            Self::Text(_) => (ErrorKind::InvalidArgument, codes::INVALID_REQUEST),
            Self::Unreadable { .. } => (ErrorKind::Internal, codes::INTERNAL_ERROR),
            Self::Store(error) => return error.into_domain_error(),
        };
        DomainError::new(kind, code, self.to_string())
    }
}

#[derive(Debug, Clone)]
pub struct NewLocalTask {
    pub id: TaskId,
    pub title: TaskTitle,
    pub description: TaskDescription,
    pub created_by: TaskAuthor,
}

/// The **Local Tasks** of this computer. A value exists only when their tables do.
///
/// Every call takes the caller's connection, so a change can commit in one transaction with what
/// belongs to it elsewhere in `bots.sqlite`. Call the ones that write inside a transaction.
#[derive(Debug, Clone, Copy)]
pub struct LocalTasks(());

struct TaskRow {
    created_by_bot: Option<String>,
    assignee_bot: Option<String>,
    version: u32,
    presented: Option<u32>,
    outcome: String,
    accepted: Option<u32>,
}

impl TaskRow {
    fn read(row: &Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self {
            created_by_bot: row.get(0)?,
            assignee_bot: row.get(5)?,
            version: row.get(1)?,
            presented: row.get(2)?,
            outcome: row.get(3)?,
            accepted: row.get(4)?,
        })
    }

    fn assignee(&self, id: &TaskId) -> Result<LocalAssignee, LocalTaskError> {
        match &self.assignee_bot {
            None => Ok(LocalAssignee::Person),
            Some(bot) => BotId::try_from(bot.clone())
                .map(LocalAssignee::Bot)
                .map_err(|error| unreadable(id, "assignee_bot", error)),
        }
    }

    fn outcome(&self, id: &TaskId) -> Result<TaskOutcome, LocalTaskError> {
        match (self.outcome.as_str(), self.accepted) {
            ("open", None) => Ok(TaskOutcome::Open),
            ("canceled", None) => Ok(TaskOutcome::Canceled),
            ("accepted", Some(revision)) => Ok(TaskOutcome::Accepted(RevisionNumber(revision))),
            (outcome, revision) => Err(unreadable(
                id,
                "outcome",
                format!("{outcome:?} with accepted revision {revision:?}"),
            )),
        }
    }
}

fn unreadable(
    task: &TaskId,
    what: &'static str,
    source: impl Into<Box<dyn std::error::Error + Send + Sync>>,
) -> LocalTaskError {
    LocalTaskError::Unreadable {
        task: task.clone(),
        what,
        source: source.into(),
    }
}

impl LocalTasks {
    /// Brings the `task_` tables of `store` to this build.
    pub async fn open(store: &SqliteStore) -> Result<Self, StoreError> {
        let path = store.path().to_path_buf();
        store
            .write_async(move |conn| rehearse_and_apply(&path, conn, &PLAN))
            .await?;
        Ok(Self(()))
    }

    pub fn create(
        &self,
        conn: &Connection,
        new: &NewLocalTask,
        now_ms: i64,
    ) -> Result<(), LocalTaskError> {
        let created_by_bot = match &new.created_by {
            TaskAuthor::Person => None,
            TaskAuthor::Bot(bot) => Some(bot.as_str()),
        };
        conn.execute(
            "INSERT INTO task_tasks (id, created_by_bot, assignee_bot, requirements_version, outcome,
                created_at, updated_at)
             VALUES (?1, ?2, ?2, 1, 'open', ?3, ?3)",
            params![new.id.as_str(), created_by_bot, now_ms],
        )?;
        let first = TaskRequirements {
            version: RequirementsVersion(1),
            title: new.title.clone(),
            description: new.description.clone(),
        };
        insert_requirements(conn, &new.id, &first, now_ms)
    }

    pub fn read(&self, conn: &Connection, id: &TaskId) -> Result<Task, LocalTaskError> {
        let row = row(conn, id)?;
        let created_by = match &row.created_by_bot {
            None => TaskAuthor::Person,
            Some(bot) => TaskAuthor::Bot(
                BotId::try_from(bot.clone())
                    .map_err(|error| unreadable(id, "created_by_bot", error))?,
            ),
        };
        Ok(Task {
            id: id.clone(),
            kept: Kept::OnComputer,
            requirements: self.requirements(conn, id, RequirementsVersion(row.version))?,
            outcome: row.outcome(id)?,
            created_by,
            assignee: row.assignee(id)?,
        })
    }

    /// Who supervises work on this Task now.
    pub fn assignee(conn: &Connection, id: &TaskId) -> Result<LocalAssignee, LocalTaskError> {
        row(conn, id)?.assignee(id)
    }

    /// Assigns the Task in the same transaction that starts its work.
    pub fn assign_to_bot(
        conn: &Connection,
        id: &TaskId,
        bot: &BotId,
    ) -> Result<(), LocalTaskError> {
        Self::assign(conn, id, &LocalAssignee::Bot(bot.clone()))
    }

    pub fn assign(
        conn: &Connection,
        id: &TaskId,
        assignee: &LocalAssignee,
    ) -> Result<(), LocalTaskError> {
        open_row(conn, id)?;
        let bot = match assignee {
            LocalAssignee::Bot(bot) => Some(bot.as_str()),
            LocalAssignee::Person => None,
        };
        conn.execute(
            "UPDATE task_tasks SET assignee_bot = ?2 WHERE id = ?1",
            params![id.as_str(), bot],
        )?;
        Ok(())
    }

    /// Release the remaining Tasks of a deleted Bot, including closed Tasks and those
    /// without work. Open work must first go through the Attempt handover.
    pub fn release_bot(conn: &Connection, bot: &BotId) -> Result<(), LocalTaskError> {
        conn.execute(
            "UPDATE task_tasks SET assignee_bot = NULL WHERE assignee_bot = ?1",
            [bot.as_str()],
        )?;
        Ok(())
    }

    /// What the Task asked for at `version`, also after later edits.
    pub fn requirements(
        &self,
        conn: &Connection,
        id: &TaskId,
        version: RequirementsVersion,
    ) -> Result<TaskRequirements, LocalTaskError> {
        let (title, description): (String, String) = conn
            .query_row(
                "SELECT title, description FROM task_requirements
                 WHERE task_id = ?1 AND version = ?2",
                params![id.as_str(), version.0],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?
            .ok_or_else(|| {
                unreadable(
                    id,
                    "requirements",
                    format!("version {} is missing", version.0),
                )
            })?;
        Ok(TaskRequirements {
            version,
            title: TaskTitle::try_from(title.as_str())
                .map_err(|error| unreadable(id, "title", error))?,
            description: TaskDescription::try_from(description.as_str())
                .map_err(|error| unreadable(id, "description", error))?,
        })
    }

    /// Replaces the title and description that the caller read as version `edited`. The same text
    /// makes no version, so a repeated edit changes nothing.
    pub fn edit(
        &self,
        conn: &Connection,
        id: &TaskId,
        edited: RequirementsVersion,
        title: &TaskTitle,
        description: &TaskDescription,
        now_ms: i64,
    ) -> Result<TaskRequirements, LocalTaskError> {
        let current = RequirementsVersion(open_row(conn, id)?.version);
        let before = self.requirements(conn, id, current)?;
        if before.title == *title && before.description == *description {
            return Ok(before);
        }
        if current != edited {
            return Err(LocalTaskError::StaleRequirements { current });
        }
        let next = TaskRequirements {
            version: RequirementsVersion(current.0 + 1),
            title: title.clone(),
            description: description.clone(),
        };
        insert_requirements(conn, id, &next, now_ms)?;
        conn.execute(
            "UPDATE task_tasks SET requirements_version = ?2, updated_at = ?3 WHERE id = ?1",
            params![id.as_str(), next.version.0, now_ms],
        )?;
        Ok(next)
    }

    /// Presents a result to the computer's owner. Only the newest review can stay open.
    pub fn present(
        &self,
        conn: &Transaction<'_>,
        id: &TaskId,
        attempt: &AttemptId,
        now_ms: i64,
    ) -> Result<DeliveryRevision, LocalTaskError> {
        let current = open_row(conn, id)?.presented;
        if current == Some(u32::MAX) {
            return Err(unreadable(
                id,
                "presented_revision",
                "No further revision number is available.",
            ));
        }
        let revision = DeliveryRevision::next(current.map(RevisionNumber), attempt.clone());
        if let Some(current) = current {
            close_review(
                conn,
                id,
                RevisionNumber(current),
                ReviewStatus::Superseded {
                    by: revision.number,
                },
                None,
            )?;
        }
        let review = serde_json::to_string(&revision.review)
            .map_err(|error| unreadable(id, "review", error))?;
        conn.execute(
            "INSERT INTO task_delivery_revisions (task_id, number, attempt_id, review, presented_at)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![id.as_str(), revision.number.0, attempt.as_str(), review, now_ms],
        )?;
        conn.execute(
            "UPDATE task_tasks SET presented_revision = ?2, updated_at = ?3 WHERE id = ?1",
            params![id.as_str(), revision.number.0, now_ms],
        )?;
        Ok(revision)
    }

    /// All revisions of this Task, oldest first.
    pub fn revisions(
        &self,
        conn: &Connection,
        id: &TaskId,
    ) -> Result<Vec<DeliveryRevision>, LocalTaskError> {
        let mut query = conn.prepare_cached(
            "SELECT number, attempt_id, review, reviewer FROM task_delivery_revisions
             WHERE task_id = ?1 ORDER BY number",
        )?;
        let mut rows = query.query([id.as_str()])?;
        let mut revisions = Vec::new();
        while let Some(row) = rows.next()? {
            let reviewer: String = row.get(3)?;
            if reviewer != "computer_owner" {
                return Err(unreadable(id, "reviewer", reviewer));
            }
            revisions.push(DeliveryRevision {
                number: RevisionNumber(row.get(0)?),
                attempt: AttemptId::try_from(row.get::<_, String>(1)?)
                    .map_err(|error| unreadable(id, "attempt", error))?,
                review: serde_json::from_str(&row.get::<_, String>(2)?)
                    .map_err(|error| unreadable(id, "review", error))?,
                reviewer: crate::Reviewer::ComputerOwner,
            });
        }
        Ok(revisions)
    }

    /// Answers the current Review request and leaves the Task open for another result.
    pub fn request_changes(
        &self,
        conn: &Transaction<'_>,
        id: &TaskId,
        revision: RevisionNumber,
        now_ms: i64,
    ) -> Result<(), LocalTaskError> {
        let current = open_row(conn, id)?.presented.map(RevisionNumber);
        answer_review(
            conn,
            id,
            current,
            revision,
            ReviewStatus::ChangesRequested,
            now_ms,
        )?;
        conn.execute(
            "UPDATE task_tasks SET updated_at = ?2 WHERE id = ?1",
            params![id.as_str(), now_ms],
        )?;
        Ok(())
    }

    /// Removes the Task and every version of its requirements.
    pub fn delete(&self, conn: &Connection, id: &TaskId) -> Result<(), LocalTaskError> {
        conn.execute("DELETE FROM task_tasks WHERE id = ?1", [id.as_str()])?;
        Ok(())
    }

    /// Closes the Task for good. `Open` changes nothing.
    pub fn settle(
        &self,
        conn: &Transaction<'_>,
        id: &TaskId,
        outcome: TaskOutcome,
        now_ms: i64,
    ) -> Result<(), LocalTaskError> {
        let row = open_row(conn, id)?;
        let (outcome, accepted) = match outcome {
            TaskOutcome::Open => return Ok(()),
            TaskOutcome::Canceled => {
                if let Some(current) = row.presented {
                    close_review(
                        conn,
                        id,
                        RevisionNumber(current),
                        ReviewStatus::Expired,
                        None,
                    )?;
                }
                ("canceled", None)
            }
            TaskOutcome::Accepted(revision) => {
                answer_review(
                    conn,
                    id,
                    row.presented.map(RevisionNumber),
                    revision,
                    ReviewStatus::Accepted,
                    now_ms,
                )?;
                ("accepted", Some(revision.0))
            }
        };
        conn.execute(
            "UPDATE task_tasks SET outcome = ?2, accepted_revision = ?3, closed_at = ?4,
                updated_at = ?4
             WHERE id = ?1",
            params![id.as_str(), outcome, accepted, now_ms],
        )?;
        Ok(())
    }
}

fn answer_review(
    conn: &Connection,
    id: &TaskId,
    current: Option<RevisionNumber>,
    revision: RevisionNumber,
    status: ReviewStatus,
    now_ms: i64,
) -> Result<(), LocalTaskError> {
    if current != Some(revision) || !close_review(conn, id, revision, status, Some(now_ms))? {
        return Err(LocalTaskError::StaleRevision {
            asked: revision,
            current,
        });
    }
    Ok(())
}

fn close_review(
    conn: &Connection,
    id: &TaskId,
    revision: RevisionNumber,
    status: ReviewStatus,
    answered_at: Option<i64>,
) -> Result<bool, LocalTaskError> {
    let review = serde_json::to_string(&status).map_err(|error| unreadable(id, "review", error))?;
    Ok(conn.execute(
        "UPDATE task_delivery_revisions SET review = ?3, answered_at = ?4
         WHERE task_id = ?1 AND number = ?2 AND review = '\"open\"'",
        params![id.as_str(), revision.0, review, answered_at],
    )? == 1)
}

fn row(conn: &Connection, id: &TaskId) -> Result<TaskRow, LocalTaskError> {
    conn.query_row(
        "SELECT created_by_bot, requirements_version, presented_revision, outcome,
            accepted_revision, assignee_bot
         FROM task_tasks WHERE id = ?1",
        [id.as_str()],
        TaskRow::read,
    )
    .optional()?
    .ok_or(LocalTaskError::NotFound)
}

fn open_row(conn: &Connection, id: &TaskId) -> Result<TaskRow, LocalTaskError> {
    let row = row(conn, id)?;
    match row.outcome(id)? {
        TaskOutcome::Open => Ok(row),
        TaskOutcome::Accepted(_) | TaskOutcome::Canceled => Err(LocalTaskError::Closed),
    }
}

fn insert_requirements(
    conn: &Connection,
    id: &TaskId,
    requirements: &TaskRequirements,
    now_ms: i64,
) -> Result<(), LocalTaskError> {
    conn.execute(
        "INSERT INTO task_requirements (task_id, version, title, description, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5)",
        params![
            id.as_str(),
            requirements.version.0,
            requirements.title.as_str(),
            requirements.description.as_str(),
            now_ms
        ],
    )?;
    Ok(())
}
