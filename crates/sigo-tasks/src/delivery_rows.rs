use rusqlite::types::Type;
use rusqlite::{Connection, OptionalExtension, Row, Transaction, params};
use serde::Serialize;
use serde::de::DeserializeOwned;
use sigo_types::id::{AttemptId, EvidenceId, TaskId};

use crate::evidence::{Evidence, ItemCheck};
use crate::{LocalTaskError, LocalTasks, RevisionNumber};

fn parsed<T: DeserializeOwned>(row: &Row<'_>, column: usize) -> rusqlite::Result<T> {
    let text: String = row.get(column)?;
    serde_json::from_str(&text).map_err(|error| {
        rusqlite::Error::FromSqlConversionFailure(column, Type::Text, error.into())
    })
}

fn text(value: &impl Serialize) -> Result<String, LocalTaskError> {
    serde_json::to_string(value).map_err(|error| {
        LocalTaskError::Store(sigo_store::StoreError::Io(std::io::Error::other(error)))
    })
}

impl LocalTasks {
    /// Keeps the result reported by an Attempt before the Bot checks it.
    pub fn record_evidence(
        conn: &Transaction<'_>,
        task: &TaskId,
        id: &EvidenceId,
        attempt: &AttemptId,
        evidence: &Evidence,
        now_ms: i64,
    ) -> Result<(), LocalTaskError> {
        conn.execute(
            "INSERT INTO task_delivery_evidence (task_id, id, attempt_id, summary, captured_at, changes,
                commands, checks)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                task.as_str(),
                id.as_str(),
                attempt.as_str(),
                evidence.summary,
                now_ms,
                text(&evidence.changes)?,
                text(&evidence.commands)?,
                text(&evidence.checks)?,
            ],
        )?;
        Ok(())
    }

    /// What the agent reported, without reading the captured changes and commands.
    pub fn summary(
        conn: &Connection,
        evidence_id: &EvidenceId,
    ) -> Result<Option<String>, LocalTaskError> {
        Ok(conn
            .query_row(
                "SELECT summary FROM task_delivery_evidence WHERE id = ?1",
                [evidence_id.as_str()],
                |row| row.get(0),
            )
            .optional()?)
    }

    /// The evidence of the result that `attempt` delivered.
    pub fn evidence(
        conn: &Connection,
        attempt: &AttemptId,
    ) -> Result<Option<Evidence>, LocalTaskError> {
        Ok(conn
            .query_row(
                "SELECT summary, changes, commands, checks, conclusion FROM task_delivery_evidence
                 WHERE attempt_id = ?1",
                [attempt.as_str()],
                |row| {
                    Ok(Evidence {
                        summary: row.get(0)?,
                        changes: parsed(row, 1)?,
                        commands: parsed(row, 2)?,
                        checks: parsed(row, 3)?,
                        conclusion: row.get(4)?,
                        published: None,
                    })
                },
            )
            .optional()?)
    }

    /// The change of `path` that Sigo keeps as text, for a result whose repository has no snapshot.
    pub fn kept_patch(
        conn: &Connection,
        attempt: &AttemptId,
        path: &str,
    ) -> Result<Option<String>, LocalTaskError> {
        Ok(conn
            .query_row(
                "SELECT patch FROM task_delivery_patches WHERE attempt_id = ?1 AND path = ?2",
                [attempt.as_str(), path],
                |row| row.get(0),
            )
            .optional()?)
    }

    /// Keeps what the Bot tells the owner about the result.
    pub fn set_conclusion(
        conn: &Connection,
        attempt: &AttemptId,
        conclusion: &str,
    ) -> Result<(), LocalTaskError> {
        conn.execute(
            "UPDATE task_delivery_evidence SET conclusion = ?2 WHERE attempt_id = ?1",
            [attempt.as_str(), conclusion],
        )?;
        Ok(())
    }

    /// Keeps the checklist findings with the result.
    pub fn set_checks(
        conn: &Connection,
        attempt: &AttemptId,
        checks: &[ItemCheck],
    ) -> Result<(), LocalTaskError> {
        conn.execute(
            "UPDATE task_delivery_evidence SET checks = ?2 WHERE attempt_id = ?1",
            params![attempt.as_str(), text(&checks)?],
        )?;
        Ok(())
    }

    /// When `revision` was presented, and when a person answered it.
    pub fn review_times(
        conn: &Connection,
        task: &TaskId,
        revision: RevisionNumber,
    ) -> Result<(i64, Option<i64>), LocalTaskError> {
        Ok(conn.query_row(
            "SELECT presented_at, answered_at FROM task_delivery_revisions
             WHERE task_id = ?1 AND number = ?2",
            params![task.as_str(), revision.0],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?)
    }
}
