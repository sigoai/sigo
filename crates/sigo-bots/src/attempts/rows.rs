//! The stored form of [`TaskWork`]. It is parsed here and nowhere else, and a row that does not
//! parse is an error: acting on a guessed state could stop a terminal or accept a result.

use std::collections::{BTreeMap, BTreeSet};

use rusqlite::{Connection, ErrorCode, OptionalExtension, ffi, params};
use serde::Serialize;
use serde::de::DeserializeOwned;
use sigo_tasks::RequirementsVersion;
use sigo_types::id::{BotId, TaskId};

use super::{AttemptRecord, AttemptsError};
use crate::attempt_machine::{
    AgentRequest, Attempt, AttemptEffect, AttemptEnd, AttemptId, AttemptRefused, AttemptStatus,
    AttemptTerminal, DeliveryRevision, EventId, FailureQuestion, RequestId, RevisionNumber,
    TaskOutcome, TaskWork, TerminalHold,
};

/// Migration 6 of the `bots` namespace. The Task itself is in the `task_` tables of `sigo-tasks`.
///
/// `terminal`, `origin`, `directory`, `ending`, `review` and `effect` hold JSON of the machine's types.
pub(crate) const CREATE_ATTEMPTS: &str = "
CREATE TABLE bot_task_work (
    task_id TEXT PRIMARY KEY,
    bot_id TEXT NOT NULL REFERENCES bot_bots(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE INDEX bot_task_work_bot_idx ON bot_task_work (bot_id, created_at DESC);

CREATE TABLE bot_attempts (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL REFERENCES bot_task_work(task_id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    terminal TEXT NOT NULL,
    origin TEXT NOT NULL,
    requirements_version INTEGER NOT NULL,
    directory TEXT,
    status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'ended')),
    ending TEXT,
    failure_question TEXT CHECK (failure_question IN ('open', 'answered', 'expired')),
    created_at INTEGER NOT NULL,
    started_at INTEGER,
    ended_at INTEGER,
    UNIQUE (task_id, position),
    CHECK ((status = 'ended') = (ending IS NOT NULL)),
    CHECK ((status = 'ended') = (ended_at IS NOT NULL))
);

CREATE UNIQUE INDEX bot_attempts_unfinished_terminal_idx
    ON bot_attempts (terminal) WHERE ended_at IS NULL;

CREATE TABLE bot_task_terminals (
    task_id TEXT NOT NULL REFERENCES bot_task_work(task_id) ON DELETE CASCADE,
    terminal TEXT NOT NULL,
    hold TEXT NOT NULL CHECK (hold IN ('held', 'let_go')),
    PRIMARY KEY (task_id, terminal)
);

CREATE TABLE bot_attempt_requests (
    task_id TEXT NOT NULL REFERENCES bot_task_work(task_id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    position INTEGER NOT NULL,
    attempt_id TEXT NOT NULL REFERENCES bot_attempts(id) ON DELETE CASCADE,
    asked_of TEXT NOT NULL CHECK (asked_of IN ('bot', 'owner_question', 'owner_guardrail')),
    status TEXT NOT NULL CHECK (status IN ('open', 'answered', 'expired')),
    created_at INTEGER NOT NULL,
    PRIMARY KEY (task_id, id)
);

CREATE TABLE bot_delivery_revisions (
    task_id TEXT NOT NULL REFERENCES bot_task_work(task_id) ON DELETE CASCADE,
    number INTEGER NOT NULL,
    attempt_id TEXT NOT NULL REFERENCES bot_attempts(id) ON DELETE CASCADE,
    review TEXT NOT NULL,
    presented_at INTEGER NOT NULL,
    PRIMARY KEY (task_id, number)
);

CREATE TABLE bot_attempt_inputs (
    task_id TEXT NOT NULL REFERENCES bot_task_work(task_id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    applied_at INTEGER NOT NULL,
    PRIMARY KEY (task_id, id)
);

CREATE TABLE bot_attempt_effects (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id TEXT NOT NULL REFERENCES bot_task_work(task_id) ON DELETE CASCADE,
    effect TEXT NOT NULL,
    created_at INTEGER NOT NULL
);

CREATE INDEX bot_attempt_effects_task_idx ON bot_attempt_effects (task_id, id);

CREATE TABLE bot_attempt_launches (
    attempt_id TEXT PRIMARY KEY REFERENCES bot_attempts(id) ON DELETE CASCADE,
    core_id TEXT NOT NULL,
    directory TEXT NOT NULL
);

CREATE TABLE bot_attempt_report_tokens (
    attempt_id TEXT PRIMARY KEY REFERENCES bot_attempts(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE
);

CREATE TABLE bot_delivery_evidence (
    id TEXT PRIMARY KEY,
    attempt_id TEXT NOT NULL UNIQUE REFERENCES bot_attempts(id) ON DELETE CASCADE,
    summary TEXT NOT NULL,
    captured_at INTEGER NOT NULL
);
";

/// Migration 8 of the `bots` namespace: more ways a Request can end, and what each one asked.
///
/// `asked` holds JSON of `foreman::requests::Asked`. A report token never gets into it.
pub(crate) const RECORD_REQUESTS: &str = "
CREATE TABLE bot_attempt_requests_new (
    task_id TEXT NOT NULL REFERENCES bot_task_work(task_id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    position INTEGER NOT NULL,
    attempt_id TEXT NOT NULL REFERENCES bot_attempts(id) ON DELETE CASCADE,
    asked_of TEXT NOT NULL CHECK (asked_of IN ('bot', 'owner_question', 'owner_guardrail')),
    status TEXT NOT NULL CHECK (
        status IN ('open', 'sending', 'answered', 'corrected', 'gone', 'expired')
    ),
    created_at INTEGER NOT NULL,
    PRIMARY KEY (task_id, id)
);

INSERT INTO bot_attempt_requests_new
    SELECT task_id, id, position, attempt_id, asked_of, status, created_at
    FROM bot_attempt_requests;

DROP TABLE bot_attempt_requests;

ALTER TABLE bot_attempt_requests_new RENAME TO bot_attempt_requests;

CREATE TABLE bot_attempt_asked (
    task_id TEXT NOT NULL REFERENCES bot_task_work(task_id) ON DELETE CASCADE,
    request_id TEXT NOT NULL,
    attempt_id TEXT NOT NULL REFERENCES bot_attempts(id) ON DELETE CASCADE,
    chat_id TEXT NOT NULL,
    asked TEXT NOT NULL,
    guardrail TEXT,
    answer TEXT,
    answered_at INTEGER,
    correction TEXT,
    corrected_at INTEGER,
    asked_at INTEGER NOT NULL,
    PRIMARY KEY (task_id, request_id)
);

CREATE INDEX bot_attempt_asked_attempt_idx ON bot_attempt_asked (attempt_id, chat_id);
";

/// Migration 9 of the `bots` namespace: how many Attempts run at once, and Agent limits.
///
/// `placed` is set once a computer has made room for the Attempt. `limit_resets_at` is set while a
/// running Attempt waits for its agent's limit, since `limit_since`. `limit_waited_ms` adds up the
/// waits that are over. An Attempt that was being started has its place.
pub(crate) const LIMIT_ATTEMPTS: &str = "
ALTER TABLE bot_attempts ADD COLUMN placed INTEGER NOT NULL DEFAULT 0 CHECK (placed IN (0, 1));
ALTER TABLE bot_attempts ADD COLUMN limit_resets_at INTEGER;
ALTER TABLE bot_attempts ADD COLUMN limit_since INTEGER;
ALTER TABLE bot_attempts ADD COLUMN limit_waited_ms INTEGER NOT NULL DEFAULT 0;

UPDATE bot_attempts SET placed = 1 WHERE id IN (SELECT attempt_id FROM bot_attempt_launches);
";

/// Reads and writes the rows of one Task.
pub(super) struct Rows<'a> {
    pub conn: &'a Connection,
    pub task: &'a TaskId,
}

impl Rows<'_> {
    fn unreadable(
        &self,
        what: &'static str,
        source: impl Into<Box<dyn std::error::Error + Send + Sync>>,
    ) -> AttemptsError {
        AttemptsError::unreadable(self.task, what, source)
    }

    fn json<T: DeserializeOwned>(
        &self,
        column: &'static str,
        text: &str,
    ) -> Result<T, AttemptsError> {
        serde_json::from_str(text).map_err(|error| self.unreadable(column, error))
    }

    /// Parses an enum without payload, stored as its bare name.
    pub(super) fn word<T: DeserializeOwned>(
        &self,
        column: &'static str,
        text: String,
    ) -> Result<T, AttemptsError> {
        serde_json::from_value(text.into()).map_err(|error| self.unreadable(column, error))
    }

    /// Reads all rows of a query whose only parameter is the Task.
    fn query<R>(
        &self,
        sql: &str,
        read: impl FnMut(&rusqlite::Row<'_>) -> rusqlite::Result<R>,
    ) -> Result<Vec<R>, AttemptsError> {
        let mut statement = self.conn.prepare_cached(sql)?;
        let rows = statement.query_map([self.task.as_str()], read)?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    pub(super) fn bot(&self) -> Result<BotId, AttemptsError> {
        let bot: String = self
            .conn
            .query_row(
                "SELECT bot_id FROM bot_task_work WHERE task_id = ?1",
                [self.task.as_str()],
                |row| row.get(0),
            )
            .optional()?
            .ok_or(AttemptsError::NotFound)?;
        BotId::try_from(bot).map_err(|error| self.unreadable("bot_id", error))
    }

    /// Reads the work on a Task whose decision is `outcome`, with what only the store knows of
    /// each Attempt.
    pub(super) fn load(
        &self,
        outcome: TaskOutcome,
    ) -> Result<(TaskWork, Vec<AttemptRecord>), AttemptsError> {
        let mut work = TaskWork {
            outcome,
            terminals: self.terminals()?,
            applied: self.applied()?,
            ..TaskWork::default()
        };
        let mut records = Vec::new();
        for row in self.attempts()? {
            let id =
                AttemptId::try_from(row.id).map_err(|error| self.unreadable("attempt", error))?;
            let ending = row
                .ending
                .map(|ending| self.json::<AttemptEnd>("ending", &ending))
                .transpose()?;
            let status = match (row.status.as_str(), ending, row.limit_resets_at) {
                ("queued", None, None) => AttemptStatus::Queued,
                ("running", None, None) => AttemptStatus::Running,
                ("running", None, Some(resets_at_ms)) => {
                    AttemptStatus::WaitingForLimit { resets_at_ms }
                }
                ("ended", Some(ending), None) => AttemptStatus::Ended(ending),
                (status, ending, _) => {
                    return Err(self.unreadable("status", format!("{status:?} with {ending:?}")));
                }
            };
            if let Some(status) = row.failure_question {
                work.failure_questions.push(FailureQuestion {
                    attempt: id.clone(),
                    status: self.word("failure_question", status)?,
                });
            }
            records.push(AttemptRecord {
                id: id.clone(),
                requirements: RequirementsVersion(row.requirements_version),
                directory: row
                    .directory
                    .map(|directory| self.json("directory", &directory))
                    .transpose()?,
                created_at_ms: row.created_at,
                started_at_ms: row.started_at,
                ended_at_ms: row.ended_at,
                limit_waited_ms: row.limit_waited_ms,
            });
            if row.nudged {
                work.nudged.insert(id.clone());
            }
            work.attempts.push(Attempt {
                id,
                terminal: self.json("terminal", &row.terminal)?,
                origin: self.json("origin", &row.origin)?,
                status,
            });
        }
        work.requests = self.requests()?;
        work.revisions = self.revisions()?;
        Ok((work, records))
    }

    fn attempts(&self) -> Result<Vec<AttemptRow>, AttemptsError> {
        self.query(
            "SELECT id, terminal, origin, requirements_version, status, ending,
                failure_question, created_at, started_at, ended_at, directory, nudged,
                limit_resets_at, limit_waited_ms
             FROM bot_attempts WHERE task_id = ?1 ORDER BY position",
            |row| {
                Ok(AttemptRow {
                    id: row.get(0)?,
                    terminal: row.get(1)?,
                    origin: row.get(2)?,
                    requirements_version: row.get(3)?,
                    status: row.get(4)?,
                    ending: row.get(5)?,
                    failure_question: row.get(6)?,
                    created_at: row.get(7)?,
                    started_at: row.get(8)?,
                    ended_at: row.get(9)?,
                    directory: row.get(10)?,
                    nudged: row.get(11)?,
                    limit_resets_at: row.get(12)?,
                    limit_waited_ms: row.get(13)?,
                })
            },
        )
    }

    fn terminals(&self) -> Result<BTreeMap<AttemptTerminal, TerminalHold>, AttemptsError> {
        self.query(
            "SELECT terminal, hold FROM bot_task_terminals WHERE task_id = ?1",
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
        )?
        .into_iter()
        .map(|(terminal, hold)| Ok((self.json("terminal", &terminal)?, self.word("hold", hold)?)))
        .collect()
    }

    fn requests(&self) -> Result<Vec<AgentRequest>, AttemptsError> {
        self.query(
            "SELECT id, attempt_id, asked_of, status FROM bot_attempt_requests
             WHERE task_id = ?1 ORDER BY position",
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                ))
            },
        )?
        .into_iter()
        .map(|(id, attempt, asked_of, status)| {
            Ok(AgentRequest {
                id: RequestId::try_from(id).map_err(|error| self.unreadable("request", error))?,
                attempt: AttemptId::try_from(attempt)
                    .map_err(|error| self.unreadable("attempt", error))?,
                asked_of: self.word("asked_of", asked_of)?,
                status: self.word("status", status)?,
            })
        })
        .collect()
    }

    fn revisions(&self) -> Result<Vec<DeliveryRevision>, AttemptsError> {
        self.query(
            "SELECT number, attempt_id, review FROM bot_delivery_revisions
             WHERE task_id = ?1 ORDER BY number",
            |row| {
                Ok((
                    row.get::<_, u32>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                ))
            },
        )?
        .into_iter()
        .map(|(number, attempt, review)| {
            Ok(DeliveryRevision {
                number: RevisionNumber(number),
                attempt: AttemptId::try_from(attempt)
                    .map_err(|error| self.unreadable("attempt", error))?,
                review: self.json("review", &review)?,
            })
        })
        .collect()
    }

    fn applied(&self) -> Result<BTreeSet<EventId>, AttemptsError> {
        let ids = self.query(
            "SELECT id FROM bot_attempt_inputs WHERE task_id = ?1",
            |row| row.get::<_, String>(0),
        )?;
        Ok(ids.into_iter().map(EventId::new).collect())
    }

    /// Writes what `after` changed. The machine only adds entries and changes them in place.
    pub(super) fn save(
        &self,
        before: &TaskWork,
        after: &TaskWork,
        requirements: impl Fn() -> Result<RequirementsVersion, AttemptsError>,
        now_ms: i64,
    ) -> Result<(), AttemptsError> {
        let task = self.task.as_str();
        // Endings first: a new Attempt may take over the terminal of one that ends here.
        for (index, attempt) in after.attempts.iter().enumerate() {
            let old = before.attempts.get(index);
            let question = failure_question(after, &attempt.id)?;
            if old == Some(attempt) && question == failure_question(before, &attempt.id)? {
                continue;
            }
            let (status, ending, resets_at) = match &attempt.status {
                AttemptStatus::Queued => ("queued", None, None),
                AttemptStatus::Running => ("running", None, None),
                AttemptStatus::WaitingForLimit { resets_at_ms } => {
                    ("running", None, Some(*resets_at_ms))
                }
                AttemptStatus::Ended(ending) => ("ended", Some(json(ending)?), None),
            };
            if old.is_some() {
                self.conn.execute(
                    "UPDATE bot_attempts SET status = ?2, ending = ?3, failure_question = ?4,
                        started_at = CASE WHEN ?2 = 'running'
                            THEN COALESCE(started_at, ?5) ELSE started_at END,
                        ended_at = CASE WHEN ?2 = 'ended' THEN COALESCE(ended_at, ?5) END,
                        limit_resets_at = ?6,
                        limit_since = CASE WHEN ?6 IS NOT NULL
                            THEN COALESCE(limit_since, ?5) END,
                        limit_waited_ms = limit_waited_ms + CASE
                            WHEN ?6 IS NULL AND limit_since IS NOT NULL
                            THEN MAX(0, ?5 - limit_since) ELSE 0 END
                     WHERE id = ?1",
                    params![
                        attempt.id.as_str(),
                        status,
                        ending,
                        question,
                        now_ms,
                        resets_at
                    ],
                )?;
                continue;
            }
            let started_at = (attempt.status == AttemptStatus::Running).then_some(now_ms);
            self.conn
                .execute(
                    "INSERT INTO bot_attempts (id, task_id, position, terminal, origin,
                        requirements_version, status, created_at, started_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                    params![
                        attempt.id.as_str(),
                        task,
                        position(index)?,
                        json(&attempt.terminal)?,
                        json(&attempt.origin)?,
                        requirements()?.0,
                        status,
                        now_ms,
                        started_at
                    ],
                )
                .map_err(|error| taken(error, &attempt.id))?;
        }
        for attempt in after.nudged.difference(&before.nudged) {
            self.conn.execute(
                "UPDATE bot_attempts SET nudged = 1 WHERE id = ?1",
                [attempt.as_str()],
            )?;
        }
        for (terminal, hold) in &after.terminals {
            if before.terminals.get(terminal) != Some(hold) {
                self.conn.execute(
                    "INSERT INTO bot_task_terminals (task_id, terminal, hold) VALUES (?1, ?2, ?3)
                     ON CONFLICT (task_id, terminal) DO UPDATE SET hold = excluded.hold",
                    params![task, json(terminal)?, word(hold)?],
                )?;
                if *hold == TerminalHold::LetGo {
                    self.conn.execute(
                        "UPDATE bot_terminal_loans SET ended_at = COALESCE(ended_at, ?3)
                         WHERE task_id = ?1 AND terminal = ?2",
                        params![task, json(terminal)?, now_ms],
                    )?;
                }
            }
        }
        for (index, request) in after.requests.iter().enumerate() {
            if before.requests.get(index) != Some(request) {
                self.conn.execute(
                    "INSERT INTO bot_attempt_requests (task_id, id, position, attempt_id,
                        asked_of, status, created_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
                     ON CONFLICT (task_id, id) DO UPDATE
                        SET asked_of = excluded.asked_of, status = excluded.status",
                    params![
                        task,
                        request.id.as_str(),
                        position(index)?,
                        request.attempt.as_str(),
                        word(&request.asked_of)?,
                        word(&request.status)?,
                        now_ms
                    ],
                )?;
            }
        }
        for (index, revision) in after.revisions.iter().enumerate() {
            if before.revisions.get(index) != Some(revision) {
                self.conn.execute(
                    "INSERT INTO bot_delivery_revisions (task_id, number, attempt_id, review,
                        presented_at)
                     VALUES (?1, ?2, ?3, ?4, ?5)
                     ON CONFLICT (task_id, number) DO UPDATE SET review = excluded.review",
                    params![
                        task,
                        revision.number.0,
                        revision.attempt.as_str(),
                        json(&revision.review)?,
                        now_ms
                    ],
                )?;
            }
        }
        for id in after.applied.difference(&before.applied) {
            self.conn.execute(
                "INSERT INTO bot_attempt_inputs (task_id, id, applied_at) VALUES (?1, ?2, ?3)",
                params![task, id.as_str(), now_ms],
            )?;
        }
        self.conn.execute(
            "UPDATE bot_task_work SET updated_at = ?2 WHERE task_id = ?1",
            params![task, now_ms],
        )?;
        Ok(())
    }

    pub(super) fn add_effects(
        &self,
        effects: &[AttemptEffect],
        now_ms: i64,
    ) -> Result<(), AttemptsError> {
        for effect in effects {
            if let AttemptEffect::StartTerminal {
                terminal,
                directory,
            } = effect
            {
                self.conn.execute(
                    "UPDATE bot_attempts SET directory = ?2 WHERE id = ?1",
                    params![terminal.label().as_str(), json(directory)?],
                )?;
            }
            // The effect goes once the agent has it; the Bot and the owner read it later.
            if let AttemptEffect::SendFeedback { attempt, feedback } = effect {
                self.conn.execute(
                    "INSERT INTO bot_attempt_feedback (attempt_id, feedback) VALUES (?1, ?2)",
                    params![attempt.as_str(), feedback.as_str()],
                )?;
            }
            self.conn.execute(
                "INSERT INTO bot_attempt_effects (task_id, effect, created_at)
                 VALUES (?1, ?2, ?3)",
                params![self.task.as_str(), json(effect)?, now_ms],
            )?;
        }
        Ok(())
    }

    /// The effects still to be carried out, oldest first.
    pub(super) fn effects(&self) -> Result<Vec<(i64, AttemptEffect)>, AttemptsError> {
        self.query(
            "SELECT id, effect FROM bot_attempt_effects WHERE task_id = ?1 ORDER BY id",
            |row| Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?)),
        )?
        .into_iter()
        .map(|(id, effect)| Ok((id, self.json("effect", &effect)?)))
        .collect()
    }

    pub(super) fn remove_effect(&self, id: i64) -> Result<(), AttemptsError> {
        self.conn
            .execute("DELETE FROM bot_attempt_effects WHERE id = ?1", [id])?;
        Ok(())
    }
}

/// An agent that stops for the second time is a Request now, which the watcher makes when it looks.
pub(crate) const DROP_QUIET_WAKES: &str = r#"
DELETE FROM bot_attempt_effects WHERE effect LIKE '{"wake_bot":{"went_quiet":%';
"#;

struct AttemptRow {
    id: String,
    terminal: String,
    origin: String,
    requirements_version: u32,
    directory: Option<String>,
    status: String,
    ending: Option<String>,
    failure_question: Option<String>,
    created_at: i64,
    started_at: Option<i64>,
    ended_at: Option<i64>,
    nudged: bool,
    limit_resets_at: Option<i64>,
    limit_waited_ms: i64,
}

fn failure_question(work: &TaskWork, attempt: &AttemptId) -> Result<Option<String>, AttemptsError> {
    work.failure_questions
        .iter()
        .find(|question| question.attempt == *attempt)
        .map(|question| word(&question.status))
        .transpose()
}

/// Names the constraint a new Attempt broke. Everything else stays a store error.
fn taken(error: rusqlite::Error, attempt: &AttemptId) -> AttemptsError {
    match &error {
        rusqlite::Error::SqliteFailure(failure, _)
            if failure.code == ErrorCode::ConstraintViolation =>
        {
            match failure.extended_code.get() {
                ffi::SQLITE_CONSTRAINT_UNIQUE => AttemptsError::TerminalBusy,
                ffi::SQLITE_CONSTRAINT_PRIMARYKEY => AttemptRefused::IdTaken {
                    id: attempt.as_str().to_owned(),
                }
                .into(),
                _ => error.into(),
            }
        }
        _ => error.into(),
    }
}

fn position(index: usize) -> Result<i64, AttemptsError> {
    i64::try_from(index).map_err(unwritable)
}

fn unwritable(error: impl std::error::Error + Send + Sync + 'static) -> AttemptsError {
    AttemptsError::Store(std::io::Error::other(error).into())
}

pub(super) fn json(value: &impl Serialize) -> Result<String, AttemptsError> {
    serde_json::to_string(value).map_err(unwritable)
}

/// The bare name of an enum value without payload.
pub(super) fn word(value: &impl Serialize) -> Result<String, AttemptsError> {
    Ok(json(value)?.trim_matches('"').to_owned())
}
