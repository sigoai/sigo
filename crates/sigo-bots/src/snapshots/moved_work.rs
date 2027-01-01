//! The Local Tasks of a Bot that moves to another computer: their rows, and what becomes of work
//! whose agent and terminal stay behind.

use std::collections::BTreeMap;

use rusqlite::types::{Value as SqlValue, ValueRef};
use rusqlite::{Connection, params_from_iter};
use serde_json::{Map, Value};
use sigo_store::StoreError;
use sigo_types::error::IntoDomainError;
use sigo_types::id::{BotId, TaskId};

use crate::attempt_machine::{
    AttemptInput, AttemptTerminal, EventId, OwnerCommand, SupervisorCommand, SystemEvent,
};
use crate::attempts::{Attempts, AttemptsError};
use crate::local_tasks::LocalTaskWork;

/// Rows by table. Every row is an object with a value for each column that had one.
pub(crate) type MovedRows = BTreeMap<String, Vec<Map<String, Value>>>;

const OF_TASK: &str = "task_id IN (SELECT id FROM task_tasks WHERE assignee_bot = ?1)";
const OF_ATTEMPT: &str = "attempt_id IN (SELECT id FROM attempt_history
    WHERE task_id IN (SELECT id FROM task_tasks WHERE assignee_bot = ?1))";

const OF_ATTACHMENT: &str = "attachment_id IN (SELECT id FROM bot_attachments
    WHERE bot_id = ?1 AND item_id IS NOT NULL)
    OR task_id IN (SELECT id FROM task_tasks WHERE assignee_bot = ?1)";

/// The encrypted bundle names these collections after their original tables. Keep the wire
/// names stable across the ownership transfer. The local reviewer is always the computer owner.
fn local_table(wire_name: &str) -> &str {
    match wire_name {
        "bot_task_work" => "attempt_work",
        "bot_attempts" => "attempt_history",
        "bot_task_terminals" => "attempt_terminals",
        "bot_attempt_feedback" => "attempt_feedback",
        "bot_attempt_asked" => "attempt_asked",
        "bot_attempt_requests" => "attempt_requests",
        "bot_delivery_evidence" => "task_delivery_evidence",
        "bot_delivery_patches" => "task_delivery_patches",
        "bot_delivery_previews" => "task_delivery_previews",
        "bot_delivery_revisions" => "task_delivery_revisions",
        other => other,
    }
}

/// What moves, parents first. Left out is what only means something on the computer that has the
/// terminals and repositories: launches, report tokens, baselines, kept Worktrees, loans and effects.
const MOVES: [(&str, &str); 15] = [
    ("task_tasks", "assignee_bot = ?1"),
    ("task_requirements", OF_TASK),
    ("bot_task_work", OF_TASK),
    (
        "bot_proposal_lines",
        "card_id IN (SELECT id FROM bot_decision_cards WHERE scope_id = ?1)",
    ),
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
    // Also what a Workspace Task names, whose row is not on this computer.
    ("bot_task_attachments", OF_ATTACHMENT),
];

/// The agent of an unfinished Attempt is not on this computer, so only the owner can say how the
/// Task goes on. The machine lets a Bot restart what is lost first, so this is not its `TerminalLost`.
/// A terminal that was lent stays with its computer.
const LEAVE_AGENTS_BEHIND: &str = r#"
UPDATE attempt_history SET status = 'ended', ending = '{"lost":"terminal_gone"}', ended_at = ?2,
    failure_question = 'open', placed = 1, limit_resets_at = NULL, limit_since = NULL
WHERE ended_at IS NULL AND task_id IN (SELECT id FROM task_tasks WHERE assignee_bot = ?1);

UPDATE attempt_requests SET status = 'expired' WHERE status IN ('open', 'sending')
    AND task_id IN (SELECT id FROM task_tasks WHERE assignee_bot = ?1);

UPDATE attempt_terminals SET hold = 'let_go' WHERE json_extract(terminal, '$.lent') IS NOT NULL
    AND task_id IN (SELECT id FROM task_tasks WHERE assignee_bot = ?1);
"#;

pub(super) fn read_moved_rows(conn: &Connection, bot_id: &BotId) -> Result<MovedRows, StoreError> {
    let mut moved = MovedRows::new();
    for (wire_name, which) in MOVES {
        let table = local_table(wire_name);
        let query = if table == "attempt_work" {
            format!(
                "SELECT work.*, proposal.proposal_id FROM attempt_work work
                LEFT JOIN bot_task_proposals proposal USING (task_id)
                WHERE {which} ORDER BY work.rowid"
            )
        } else if table == "attempt_terminals" {
            format!("SELECT task_id, terminal, hold FROM {table} WHERE {which} ORDER BY rowid")
        } else {
            format!("SELECT * FROM {table} WHERE {which} ORDER BY rowid")
        };
        let mut statement = conn.prepare(&query)?;
        let columns: Vec<String> = statement.column_names().map(ToOwned::to_owned).collect();
        let rows = statement.query_map([bot_id.as_str()], |row| {
            let mut object = Map::new();
            // The bundle carries the assignee on its work record, independently of local storage.
            if table == "attempt_work" {
                object.insert("bot_id".to_owned(), Value::from(bot_id.as_str()));
            }
            for (at, column) in columns.iter().enumerate() {
                if (table == "task_tasks" && column == "assignee_bot")
                    || (table == "task_delivery_evidence" && column == "task_id")
                    || (table == "task_delivery_revisions" && column == "reviewer")
                {
                    continue;
                }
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
        moved.insert(wire_name.to_owned(), rows.collect::<Result<_, _>>()?);
    }
    Ok(moved)
}

/// Writes the rows of `bot_id`, which has none yet. A table or column that this build does not know
/// stops the move: something would be lost.
pub(super) fn write_moved_rows(
    conn: &Connection,
    bot_id: &BotId,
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
    for (wire_name, _) in MOVES {
        let table = local_table(wire_name);
        let known: Vec<String> = conn
            .prepare(&format!("SELECT * FROM {table} LIMIT 0"))?
            .column_names()
            .map(ToOwned::to_owned)
            .collect();
        for row in moved.get(wire_name).into_iter().flatten() {
            let mut row = row.clone();
            if table == "attempt_work"
                && row.remove("bot_id").as_ref().and_then(Value::as_str) != Some(bot_id.as_str())
            {
                return Err(unknown("Bot"));
            }
            if table == "attempt_history" {
                // A conversation stays on the computer that started its terminal.
                row.remove("conversation_id");
            }
            if table == "task_tasks" {
                row.insert("assignee_bot".to_owned(), Value::from(bot_id.as_str()));
            }
            if table == "attempt_work"
                && let Some(proposal) = row.remove("proposal_id")
            {
                let valid: bool = conn.query_row(
                    "SELECT EXISTS (SELECT 1 FROM bot_decision_cards WHERE id = ?1 AND scope_id = ?2
                       AND conversation_id IN (SELECT id FROM bot_conversations WHERE kind = 'outside') AND kind = 'question' AND status = 'answered'
                       AND json_extract(answer_json, '$.optionKey') = 'start'
                       AND json_extract(answer_json, '$.source.kind') = 'trusted_device'
                       AND json_extract(payload_json, '$.proposal') IS NOT NULL)",
                    [proposal.as_str().unwrap_or_default(), bot_id.as_str()], |r|r.get(0)
                )?;
                if !valid {
                    return Err(unknown("Task proposal"));
                }
                conn.execute(
                    "INSERT INTO bot_task_proposals (task_id, proposal_id) VALUES (?1, ?2)",
                    [
                        row.get("task_id").and_then(Value::as_str),
                        proposal.as_str(),
                    ],
                )?;
            }
            if let Some(column) = row.keys().find(|column| !known.contains(column)) {
                return Err(unknown(column));
            }
            if table == "bot_proposal_lines" {
                let valid: bool = conn.query_row(
                    "SELECT EXISTS (SELECT 1 FROM bot_decision_cards WHERE id = ?1 AND scope_id = ?2
                       AND conversation_id IN (SELECT id FROM bot_conversations WHERE kind = 'outside') AND json_extract(payload_json, '$.proposal') IS NOT NULL)",
                    [row.get("card_id").and_then(Value::as_str).unwrap_or_default(), bot_id.as_str()], |r|r.get(0)
                )?;
                if !valid {
                    return Err(unknown("proposal line"));
                }
            }
            if table == "bot_task_attachments" {
                // One whose conversation was deleted has no record any more, and moves as a name.
                let foreign: bool = conn.query_row(
                    "SELECT EXISTS (SELECT 1 FROM bot_attachments WHERE id = ?1 AND bot_id <> ?2)",
                    [
                        row.get("attachment_id").and_then(Value::as_str),
                        Some(bot_id.as_str()),
                    ],
                    |row| row.get(0),
                )?;
                if foreign {
                    return Err(unknown("Attachment of a Task"));
                }
            }
            if row
                .get("bot_id")
                .is_some_and(|owner| owner != bot_id.as_str())
            {
                return Err(unknown("Bot"));
            }
            if table == "attempt_asked"
                && row.contains_key("answer")
                && !row.contains_key("answered_by_bot")
            {
                let delegated: bool = conn.query_row(
                    "SELECT EXISTS (SELECT 1 FROM attempt_requests WHERE task_id = ?1 AND id = ?2 AND asked_of = 'supervisor')",
                    [row.get("task_id").and_then(Value::as_str), row.get("request_id").and_then(Value::as_str)],
                    |row| row.get(0))?;
                if delegated {
                    row.insert("answered_by_bot".to_owned(), Value::from(bot_id.as_str()));
                }
            }
            if table == "task_delivery_evidence" {
                let attempt = row
                    .get("attempt_id")
                    .and_then(Value::as_str)
                    .ok_or_else(|| unknown("Attempt"))?;
                let task: String = conn.query_row(
                    "SELECT task_id FROM attempt_history WHERE id = ?1
                     AND task_id IN (SELECT id FROM task_tasks WHERE assignee_bot = ?2)",
                    [attempt, bot_id.as_str()],
                    |row| row.get(0),
                )?;
                row.insert("task_id".to_owned(), Value::String(task));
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
            conn.execute(statement, rusqlite::params![bot_id.as_str(), now_ms])?;
        } else if !statement.trim().is_empty() {
            conn.execute(statement, [bot_id.as_str()])?;
        }
    }
    Ok(())
}

/// A Task whose agent is still at work.
#[derive(Debug)]
pub(super) struct RunningTask {
    pub(super) task: TaskId,
    pub(super) title: String,
}

/// The open work of a Bot, as its move sees it.
#[derive(Debug, Default)]
pub(super) struct WorkUnderWay {
    pub(super) active: Vec<RunningTask>,
    /// Tasks that wait for their owner. They move as they are.
    pub(super) for_owner: u32,
}

impl LocalTaskWork {
    /// Ends every unfinished Attempt of `bot`: stops the agents it started and gives back the
    /// terminals it was lent. The Tasks stay open. Returns those it touched.
    pub(super) async fn interrupt(&self, bot: &BotId) -> Result<Vec<TaskId>, AttemptsError> {
        let bot = bot.clone();
        let stop_all = move |attempts: &Attempts, tx: &rusqlite::Transaction<'_>, now_ms: i64| {
            let mut stopped = Vec::new();
            for task in LocalTaskWork::tasks_of(tx, &bot)? {
                let (work, _) = attempts.read_in(tx, &task)?;
                let Some(attempt) = work.unfinished_attempt() else {
                    continue;
                };
                let event = EventId::new(format!("bot-moves:{}", attempt.id.as_str()));
                let stop = match attempt.terminal().cloned() {
                    Some(AttemptTerminal::Bot(terminal)) => {
                        AttemptInput::Supervisor(SupervisorCommand::Stop { terminal })
                    }
                    Some(AttemptTerminal::Lent(terminal)) => {
                        AttemptInput::Owner(OwnerCommand::ReleaseTerminal { terminal })
                    }
                    // A Bot supervises none of these.
                    None => continue,
                };
                attempts.apply_in(tx, &task, event, stop, now_ms)?;
                // The Bot has no turn of its own before it is copied, so the owner is asked now.
                let left = AttemptInput::System(SystemEvent::SupervisorTurnOver {
                    attempt: attempt.id.clone(),
                });
                let event = EventId::new(format!("bot-moves:{}:left", attempt.id.as_str()));
                attempts.apply_in(tx, &task, event, left, now_ms)?;
                stopped.push(task);
            }
            Ok(stopped)
        };
        let stopped = self.attempts.transaction(stop_all).await?;
        for task in &stopped {
            self.attempts.at_rest(task).await;
        }
        Ok(stopped)
    }

    /// Reads every Task of a Bot that arrived, so that a damaged one stops the move.
    pub(super) fn read_all(&self, conn: &Connection, bot: &BotId) -> Result<(), StoreError> {
        let other = |error: &dyn std::fmt::Display| {
            StoreError::Io(std::io::Error::other(error.to_string()))
        };
        let read = || {
            let tasks = LocalTaskWork::tasks_of(conn, bot)?;
            tasks
                .iter()
                .try_for_each(|task| self.show(conn, task).map(drop))
        };
        read().map_err(|error: AttemptsError| other(&error.into_domain_error().message))
    }
}
