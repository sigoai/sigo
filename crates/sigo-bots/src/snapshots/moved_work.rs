//! The Local Tasks of a Bot that moves to another computer: their rows, and what becomes of work
//! whose agent and terminal stay behind.

use std::collections::BTreeMap;

use rusqlite::types::{Value as SqlValue, ValueRef};
use rusqlite::{Connection, params_from_iter};
use serde_json::{Map, Value};
use sigo_protocol::bots::v1::{LocalTaskState, RunningLocalTask, TaskAttemptState};
use sigo_rpc::Trailer;
use sigo_store::StoreError;
use sigo_types::error::IntoDomainError;
use sigo_types::id::BotId;

use super::migration_helpers::{internal_err, invalid_request};
use crate::attempt_machine::{AttemptInput, AttemptTerminal, BotCommand, EventId, OwnerCommand};
use crate::attempts::Attempts;
use crate::local_tasks::{LocalTaskWork, trailer};

/// Rows by table. Every row is an object with a value for each column that had one.
pub(crate) type MovedRows = BTreeMap<String, Vec<Map<String, Value>>>;

const OF_TASK: &str = "task_id IN (SELECT task_id FROM bot_task_work WHERE bot_id = ?1)";
const OF_ATTEMPT: &str = "attempt_id IN (SELECT id FROM bot_attempts JOIN bot_task_work
    USING (task_id) WHERE bot_id = ?1)";

/// What moves, parents first. Left out is what only means something on the computer that has the
/// terminals and repositories: launches, report tokens, baselines, kept Worktrees, loans and effects.
const MOVES: [(&str, &str); 13] = [
    (
        "task_tasks",
        "id IN (SELECT task_id FROM bot_task_work WHERE bot_id = ?1)",
    ),
    ("task_requirements", OF_TASK),
    ("bot_task_work", "bot_id = ?1"),
    ("bot_attempts", OF_TASK),
    ("bot_task_terminals", OF_TASK),
    ("bot_attempt_requests", OF_TASK),
    ("bot_attempt_asked", OF_TASK),
    ("bot_attempt_feedback", OF_ATTEMPT),
    ("bot_delivery_evidence", OF_ATTEMPT),
    ("bot_delivery_patches", OF_ATTEMPT),
    ("bot_delivery_previews", OF_ATTEMPT),
    ("bot_delivery_revisions", OF_TASK),
    ("bot_earlier_records", "bot_id = ?1"),
];

/// The agent of an unfinished Attempt is not on this computer, so only the owner can say how the
/// Task goes on. A terminal that was lent stays with its computer.
const LEAVE_AGENTS_BEHIND: &str = r#"
UPDATE bot_attempts SET status = 'ended', ending = '{"lost":"terminal_gone"}', ended_at = ?2,
    failure_question = 'open', placed = 1, limit_resets_at = NULL, limit_since = NULL
WHERE ended_at IS NULL AND task_id IN (SELECT task_id FROM bot_task_work WHERE bot_id = ?1);

UPDATE bot_attempt_requests SET status = 'expired' WHERE status IN ('open', 'sending')
    AND task_id IN (SELECT task_id FROM bot_task_work WHERE bot_id = ?1);

UPDATE bot_task_terminals SET hold = 'let_go' WHERE json_extract(terminal, '$.lent') IS NOT NULL
    AND task_id IN (SELECT task_id FROM bot_task_work WHERE bot_id = ?1);
"#;

pub(super) fn read_moved_rows(conn: &Connection, bot_id: &str) -> Result<MovedRows, StoreError> {
    let mut moved = MovedRows::new();
    for (table, which) in MOVES {
        let mut statement = conn.prepare(&format!(
            "SELECT * FROM {table} WHERE {which} ORDER BY rowid"
        ))?;
        let columns: Vec<String> = statement.column_names().map(ToOwned::to_owned).collect();
        let rows = statement.query_map([bot_id], |row| {
            let mut object = Map::new();
            for (at, column) in columns.iter().enumerate() {
                let value = match row.get_ref(at)? {
                    ValueRef::Null => continue,
                    ValueRef::Integer(number) => Value::from(number),
                    ValueRef::Real(number) => Value::from(number),
                    ValueRef::Text(text) | ValueRef::Blob(text) => {
                        Value::from(String::from_utf8_lossy(text))
                    }
                };
                object.insert(column.clone(), value);
            }
            Ok(object)
        })?;
        moved.insert(table.to_owned(), rows.collect::<Result<_, _>>()?);
    }
    Ok(moved)
}

/// Writes the rows of `bot_id`, which has none yet. A table or column that this build does not know
/// stops the move: something would be lost.
pub(super) fn write_moved_rows(
    conn: &Connection,
    bot_id: &str,
    moved: &MovedRows,
    now_ms: i64,
) -> Result<(), StoreError> {
    let unknown = |what: &str| StoreError::Io(std::io::Error::other(format!("Unknown {what}")));
    if let Some(table) = moved
        .keys()
        .find(|table| !MOVES.iter().any(|(known, _)| known == table))
    {
        return Err(unknown(table));
    }
    for (table, _) in MOVES {
        let known: Vec<String> = conn
            .prepare(&format!("SELECT * FROM {table} LIMIT 0"))?
            .column_names()
            .map(ToOwned::to_owned)
            .collect();
        for row in moved.get(table).into_iter().flatten() {
            if let Some(column) = row.keys().find(|column| !known.contains(column)) {
                return Err(unknown(column));
            }
            if row.get("bot_id").is_some_and(|owner| owner != bot_id) {
                return Err(unknown("Bot"));
            }
            let columns: Vec<&str> = row.keys().map(String::as_str).collect();
            let places = vec!["?"; columns.len()].join(", ");
            let values = row.values().map(|value| match value {
                Value::Null => SqlValue::Null,
                Value::Bool(flag) => SqlValue::from(*flag),
                Value::Number(number) => number
                    .as_i64()
                    .map(SqlValue::from)
                    .or_else(|| number.as_f64().map(SqlValue::from))
                    .unwrap_or(SqlValue::Null),
                Value::String(text) => SqlValue::from(text.clone()),
                Value::Array(_) | Value::Object(_) => SqlValue::from(value.to_string()),
            });
            conn.execute(
                &format!(
                    "INSERT INTO {table} ({}) VALUES ({places})",
                    columns.join(", ")
                ),
                params_from_iter(values),
            )?;
        }
    }
    for statement in LEAVE_AGENTS_BEHIND.split_inclusive(";\n") {
        if statement.contains("?2") {
            conn.execute(statement, rusqlite::params![bot_id, now_ms])?;
        } else if !statement.trim().is_empty() {
            conn.execute(statement, [bot_id])?;
        }
    }
    Ok(())
}

/// The open work of a Bot, as its move sees it.
#[derive(Debug, Default)]
pub(super) struct WorkUnderWay {
    pub(super) active: Vec<RunningLocalTask>,
    /// Tasks that wait for their owner. They move as they are.
    pub(super) for_owner: u32,
}

fn bot_id(id: &str) -> Result<BotId, Trailer> {
    BotId::try_from(id.to_owned()).map_err(|_| invalid_request("Invalid botId."))
}

impl LocalTaskWork {
    pub(super) fn under_way(&self, bot: &str) -> Result<WorkUnderWay, Trailer> {
        let bot = bot_id(bot)?;
        let tasks = self.attempts.snapshot(|conn| {
            let tasks = Attempts::tasks_of(conn, &bot)?;
            tasks.iter().map(|task| self.show(conn, task)).collect()
        });
        let mut under_way = WorkUnderWay::default();
        let tasks: Vec<sigo_protocol::bots::v1::LocalTask> = tasks.map_err(trailer)?;
        for task in tasks {
            under_way.for_owner += u32::from(task.state() == LocalTaskState::NeedsYou);
            let unfinished =
                |state| matches!(state, TaskAttemptState::Queued | TaskAttemptState::Running);
            if task
                .attempts
                .iter()
                .any(|attempt| unfinished(attempt.state()))
            {
                under_way.active.push(RunningLocalTask {
                    task_id: task.id,
                    title: task.title,
                });
            }
        }
        Ok(under_way)
    }

    /// Ends every unfinished Attempt of `bot`: stops the agents it started and gives back the
    /// terminals it was lent. The Tasks stay open. Returns those it touched.
    pub(super) async fn interrupt(&self, bot: &str) -> Result<Vec<String>, Trailer> {
        let (bot, attempts) = (bot_id(bot)?, self.attempts.clone());
        let stopped = tokio::task::spawn_blocking(move || {
            attempts.transaction(move |attempts, tx, now_ms| {
                let mut stopped = Vec::new();
                for task in Attempts::tasks_of(tx, &bot)? {
                    let (work, _) = attempts.read_in(tx, &task)?;
                    let Some(attempt) = work.unfinished_attempt() else {
                        continue;
                    };
                    let event = EventId::new(format!("bot-moves:{}", attempt.id.as_str()));
                    let stop = match attempt.terminal.clone() {
                        AttemptTerminal::Bot(terminal) => {
                            AttemptInput::Bot(BotCommand::Stop { terminal })
                        }
                        AttemptTerminal::Lent(terminal) => {
                            AttemptInput::Owner(OwnerCommand::TakeBack { terminal })
                        }
                    };
                    attempts.apply_in(tx, &task, event, stop, now_ms)?;
                    stopped.push(task);
                }
                Ok(stopped)
            })
        });
        let stopped = stopped.await.map_err(internal_err)?.map_err(trailer)?;
        for task in &stopped {
            self.attempts.at_rest(task).await;
        }
        Ok(stopped.iter().map(ToString::to_string).collect())
    }

    /// Reads every Task of a Bot that arrived, so that a damaged one stops the move.
    pub(super) fn read_all(&self, conn: &Connection, bot: &str) -> Result<(), StoreError> {
        let other = |error: &dyn std::fmt::Display| {
            StoreError::Io(std::io::Error::other(error.to_string()))
        };
        let bot = BotId::try_from(bot.to_owned()).map_err(|error| other(&error))?;
        let read = || {
            let tasks = Attempts::tasks_of(conn, &bot)?;
            tasks
                .iter()
                .try_for_each(|task| self.show(conn, task).map(drop))
        };
        read().map_err(|error: crate::attempts::AttemptsError| {
            other(&error.into_domain_error().message)
        })
    }
}
