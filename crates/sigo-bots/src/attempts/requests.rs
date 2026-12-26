//! What the reader of agents' Requests needs to know of the stored Attempts.

use rusqlite::{Connection, OptionalExtension};
use sigo_types::id::{BotId, TaskId};
use sigo_types::report_command::ReportCommand;

use super::report::hash;
use super::{Attempts, AttemptsError, pending_effects};
use crate::attempt_machine::{AttemptEffect, AttemptId, AttemptTerminal, BotTerminal, RequestId};

/// A running Attempt in a terminal of its Bot.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct RunningAttempt {
    pub bot: BotId,
    pub task: TaskId,
    pub attempt: AttemptId,
    pub terminal: BotTerminal,
}

impl Attempts {
    pub(crate) fn running_in_bot_terminals(&self) -> Result<Vec<RunningAttempt>, AttemptsError> {
        let rows: Vec<(String, String, String, String)> = self.sqlite().read(|conn| {
            let mut statement = conn.prepare_cached(
                "SELECT work.bot_id, attempt.task_id, attempt.id, attempt.terminal
                 FROM bot_attempts attempt JOIN bot_task_work work ON work.task_id = attempt.task_id
                 WHERE attempt.status = 'running'",
            )?;
            let rows = statement.query_map([], |row| {
                Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
            })?;
            Ok(rows.collect::<Result<_, _>>()?)
        })?;
        let mut running = Vec::new();
        for (bot, task, attempt, terminal) in rows {
            let task = TaskId::try_from(task).map_err(|error| AttemptsError::Task(error.into()))?;
            let unreadable = |detail: String| AttemptsError::Unreadable {
                task: task.clone(),
                detail,
            };
            let terminal: AttemptTerminal = serde_json::from_str(&terminal)
                .map_err(|error| unreadable(format!("terminal: {error}")))?;
            let AttemptTerminal::Bot(terminal) = terminal else {
                continue;
            };
            running.push(RunningAttempt {
                bot: BotId::try_from(bot).map_err(|error| unreadable(error.to_string()))?,
                attempt: AttemptId::new(attempt),
                terminal,
                task,
            });
        }
        Ok(running)
    }

    /// Whether `command` is the report command that Sigo gave this Attempt, with its token.
    /// `ours` names the program and the state directory in it.
    pub(crate) fn is_report_of(
        conn: &Connection,
        attempt: &RunningAttempt,
        command: Option<&ReportCommand>,
        ours: &(String, String),
    ) -> Result<bool, AttemptsError> {
        let Some(command) = command else {
            return Ok(false);
        };
        if command.program != ours.0 || command.state_dir != ours.1 {
            return Ok(false);
        }
        let token: Option<String> = conn
            .query_row(
                "SELECT token_hash FROM bot_attempt_report_tokens WHERE attempt_id = ?1",
                [attempt.attempt.as_str()],
                |row| row.get(0),
            )
            .optional()?;
        Ok(token == Some(hash(&command.token)))
    }

    /// Whether the report command `request` is still to be let through.
    pub(crate) fn lets_report_through(
        conn: &Connection,
        task: &TaskId,
        request: &RequestId,
    ) -> Result<bool, AttemptsError> {
        Ok(pending_effects(conn, task)?.into_iter().any(|pending| {
            matches!(pending.effect, AttemptEffect::AllowReport { request: it, .. } if it == *request)
        }))
    }
}
