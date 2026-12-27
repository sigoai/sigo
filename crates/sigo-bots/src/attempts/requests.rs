//! What the reader of agents' Requests needs to know of the stored Attempts.

use rusqlite::{Connection, OptionalExtension};
use sigo_types::id::{BotId, CliSessionId, TaskId};
use sigo_types::report_command::ReportCommand;

use super::loans::read_conversation;
use super::report::hash;
use super::{Attempts, AttemptsError, pending_effects};
use crate::attempt_machine::{AttemptEffect, AttemptId, AttemptTerminal, RequestId};

/// A running Attempt, in a Bot terminal or a Lent one.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct RunningAttempt {
    pub bot: BotId,
    pub task: TaskId,
    pub attempt: AttemptId,
    pub terminal: AttemptTerminal,
    /// The conversation that was lent with a Lent terminal.
    pub conversation: Option<CliSessionId>,
}

struct RunningRow {
    bot: String,
    task: String,
    attempt: String,
    terminal: String,
    conversation: Option<String>,
}

impl RunningRow {
    fn parse(self) -> Result<RunningAttempt, AttemptsError> {
        let task =
            TaskId::try_from(self.task).map_err(|error| AttemptsError::Task(error.into()))?;
        Ok(RunningAttempt {
            bot: BotId::try_from(self.bot)
                .map_err(|error| AttemptsError::unreadable(&task, "bot_id", error))?,
            attempt: AttemptId::try_from(self.attempt)
                .map_err(|error| AttemptsError::unreadable(&task, "attempt", error))?,
            terminal: serde_json::from_str(&self.terminal)
                .map_err(|error| AttemptsError::unreadable(&task, "terminal", error))?,
            conversation: read_conversation(&task, self.conversation)?,
            task,
        })
    }
}

impl Attempts {
    /// Every running Attempt that can be read. One that cannot does not keep the others from being
    /// watched.
    pub(crate) async fn running(&self) -> Result<Vec<RunningAttempt>, AttemptsError> {
        let rows: Vec<RunningRow> = self
            .sqlite()
            .read_async(|conn| {
                let mut statement = conn.prepare_cached(
                    "SELECT work.bot_id, attempt.task_id, attempt.id, attempt.terminal,
                    loan.conversation_id
                 FROM bot_attempts attempt JOIN bot_task_work work ON work.task_id = attempt.task_id
                 LEFT JOIN bot_terminal_loans loan
                    ON loan.task_id = attempt.task_id AND loan.terminal = attempt.terminal
                 WHERE attempt.status = 'running'",
                )?;
                let rows = statement.query_map([], |row| {
                    Ok(RunningRow {
                        bot: row.get(0)?,
                        task: row.get(1)?,
                        attempt: row.get(2)?,
                        terminal: row.get(3)?,
                        conversation: row.get(4)?,
                    })
                })?;
                Ok(rows.collect::<Result<_, _>>()?)
            })
            .await?;
        let mut running = Vec::with_capacity(rows.len());
        for row in rows {
            match row.parse() {
                Ok(attempt) => running.push(attempt),
                Err(error) => tracing::error!(%error, "A running Attempt is not watched"),
            }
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
