//! What the reader of agents' Requests needs to know of the stored Attempts.

use rusqlite::Connection;
use sigo_types::id::{CliSessionId, TaskId};
use sigo_types::report_command::ReportCommand;

use super::loans::read_conversation;
use super::report::{hash, valid_tokens};
use super::{Attempts, AttemptsError, pending_effects};
use crate::attempt_machine::{AttemptEffect, AttemptId, AttemptTerminal, RequestId};

/// A running Attempt whose agent Sigo can watch, in a Bot terminal or a Lent one.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RunningAttempt {
    pub task: TaskId,
    pub attempt: AttemptId,
    pub terminal: AttemptTerminal,
    /// The conversation that was lent with a Lent terminal.
    pub conversation: Option<CliSessionId>,
}

struct RunningRow {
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
    /// All running Attempts in a terminal, including Workspace work.
    pub async fn running(&self) -> Result<Vec<RunningAttempt>, AttemptsError> {
        self.running_attempts(true).await
    }

    /// Workspace work follows the terminal itself through TerminalGuard,
    /// even if the agent leaves its conversation.
    pub(crate) async fn watched_agents(&self) -> Result<Vec<RunningAttempt>, AttemptsError> {
        self.running_attempts(false).await
    }

    async fn running_attempts(
        &self,
        include_workspace: bool,
    ) -> Result<Vec<RunningAttempt>, AttemptsError> {
        let rows: Vec<RunningRow> = self
            .sqlite()
            .read_async(move |conn| {
                let mut statement = conn.prepare_cached(
                    "SELECT attempt.task_id, attempt.id, attempt.terminal,
                    terminal.conversation_id
                 FROM attempt_history attempt
                 LEFT JOIN attempt_terminals terminal
                    ON terminal.task_id = attempt.task_id AND terminal.terminal = attempt.terminal
                 WHERE attempt.status = 'running' AND attempt.terminal IS NOT NULL AND (?1 OR NOT EXISTS (
                    SELECT 1 FROM attempt_workspace_tasks WHERE task_id = attempt.task_id
                 ))",
                )?;
                let rows = statement.query_map([include_workspace], |row| {
                    Ok(RunningRow {
                        task: row.get(0)?,
                        attempt: row.get(1)?,
                        terminal: row.get(2)?,
                        conversation: row.get(3)?,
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
    pub fn is_report_of(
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
        Ok(valid_tokens(conn, &attempt.attempt)?.contains(&hash(&command.token)))
    }

    /// Whether the report command `request` is still to be let through.
    pub fn lets_report_through(
        conn: &Connection,
        task: &TaskId,
        request: &RequestId,
    ) -> Result<bool, AttemptsError> {
        Ok(pending_effects(conn, task)?.into_iter().any(|pending| {
            matches!(pending, AttemptEffect::AllowReport { request: it, .. } if it == *request)
        }))
    }
}
