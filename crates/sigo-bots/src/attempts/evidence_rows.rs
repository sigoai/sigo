//! The stored **Delivery evidence** of Attempts, and what else came with checking their work.

use std::path::{Path, PathBuf};

use rusqlite::types::Type;
use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::Serialize;
use serde::de::DeserializeOwned;
use sigo_types::id::TaskId;

use super::rows::json;
use super::{Attempts, AttemptsError};
use crate::attempt_machine::{Attempt, AttemptId, EvidenceId, RevisionNumber};
use crate::evidence::{Baseline, CapturedChanges, Changes, Evidence, ItemCheck};

/// Migration 7 of the `bots` namespace.
///
/// A row in `bot_kept_worktrees` with a
/// `follow_up_task` is settled: that Task goes on in the Worktree. One with `holds_result` is no
/// question to the owner: it says where the accepted result is.
///
/// `baseline`, `base`, `changes`, `commands` and `checks` hold JSON of the types in `evidence`. The defaults
/// are for results that were reported before Sigo captured anything.
pub(crate) const CAPTURE_EVIDENCE: &str = r#"
ALTER TABLE bot_attempts ADD COLUMN nudged INTEGER NOT NULL DEFAULT 0 CHECK (nudged IN (0, 1));

ALTER TABLE bot_delivery_evidence ADD COLUMN changes TEXT NOT NULL
    DEFAULT '{"not_captured":{"why":"This was reported before Sigo captured changes."}}';
ALTER TABLE bot_delivery_evidence ADD COLUMN commands TEXT NOT NULL
    DEFAULT '{"not_read":{"why":"This was reported before Sigo read commands."}}';
ALTER TABLE bot_delivery_evidence ADD COLUMN checks TEXT NOT NULL DEFAULT '[]';

CREATE TABLE bot_attempt_baselines (
    attempt_id TEXT PRIMARY KEY REFERENCES bot_attempts(id) ON DELETE CASCADE,
    baseline TEXT NOT NULL
);

CREATE TABLE bot_attempt_feedback (
    attempt_id TEXT PRIMARY KEY REFERENCES bot_attempts(id) ON DELETE CASCADE,
    feedback TEXT NOT NULL
);

ALTER TABLE bot_attempt_launches ADD COLUMN terminal_id TEXT;

ALTER TABLE bot_delivery_revisions ADD COLUMN answered_at INTEGER;

CREATE TABLE bot_kept_worktrees (
    attempt_id TEXT PRIMARY KEY REFERENCES bot_attempts(id) ON DELETE CASCADE,
    directory TEXT NOT NULL,
    reason TEXT NOT NULL,
    base TEXT,
    changes TEXT NOT NULL,
    content_token TEXT,
    kept_at INTEGER NOT NULL,
    follow_up_task TEXT,
    holds_result INTEGER NOT NULL DEFAULT 0 CHECK (holds_result IN (0, 1))
);
"#;

/// A Worktree of an accepted Task that Sigo did not remove, because something in it is nowhere else.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct KeptWorktree {
    pub attempt: AttemptId,
    pub directory: PathBuf,
    /// One sentence.
    pub reason: String,
    /// The accepted state that `changes` are counted from.
    pub base: Option<Baseline>,
    pub changes: Changes,
    /// Names all of its content. `None` when Sigo cannot see all of it.
    pub token: Option<String>,
}

pub(super) fn parsed<T: DeserializeOwned>(row: &Row<'_>, column: usize) -> rusqlite::Result<T> {
    let text: String = row.get(column)?;
    serde_json::from_str(&text).map_err(|error| {
        rusqlite::Error::FromSqlConversionFailure(column, Type::Text, error.into())
    })
}

fn text(value: &impl Serialize) -> Result<String, AttemptsError> {
    json(value)
}

impl Attempts {
    pub(super) fn add_evidence(
        conn: &Connection,
        id: &EvidenceId,
        attempt: &AttemptId,
        evidence: &Evidence,
        now_ms: i64,
    ) -> Result<(), AttemptsError> {
        conn.execute(
            "INSERT INTO bot_delivery_evidence (id, attempt_id, summary, captured_at, changes,
                commands, checks)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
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

    /// The evidence of the result that `attempt` delivered.
    pub(crate) fn evidence_in(
        conn: &Connection,
        attempt: &AttemptId,
    ) -> Result<Option<Evidence>, AttemptsError> {
        Ok(conn
            .query_row(
                "SELECT summary, changes, commands, checks FROM bot_delivery_evidence
                 WHERE attempt_id = ?1",
                [attempt.as_str()],
                |row| {
                    Ok(Evidence {
                        summary: row.get(0)?,
                        changes: parsed(row, 1)?,
                        commands: parsed(row, 2)?,
                        checks: parsed(row, 3)?,
                    })
                },
            )
            .optional()?)
    }

    /// The change of `path` that Sigo keeps as text, for a result whose repository has no snapshot.
    pub(crate) fn kept_patch_in(
        conn: &Connection,
        attempt: &AttemptId,
        path: &str,
    ) -> Result<Option<String>, AttemptsError> {
        Ok(conn
            .query_row(
                "SELECT patch FROM bot_delivery_patches WHERE attempt_id = ?1 AND path = ?2",
                [attempt.as_str(), path],
                |row| row.get(0),
            )
            .optional()?)
    }

    pub(crate) fn set_checks(
        conn: &Connection,
        attempt: &AttemptId,
        checks: &[ItemCheck],
    ) -> Result<(), AttemptsError> {
        conn.execute(
            "UPDATE bot_delivery_evidence SET checks = ?2 WHERE attempt_id = ?1",
            params![attempt.as_str(), text(&checks)?],
        )?;
        Ok(())
    }

    /// Where the terminal that was started for `attempt` works. `None` also for work from before
    /// Local Tasks whose folder was not recorded.
    pub(crate) fn launch_directory(
        conn: &Connection,
        attempt: &AttemptId,
    ) -> Result<Option<PathBuf>, AttemptsError> {
        let directory: Option<String> = conn
            .query_row(
                "SELECT directory FROM bot_attempt_launches WHERE attempt_id = ?1",
                [attempt.as_str()],
                |row| row.get(0),
            )
            .optional()?;
        Ok(directory.filter(|it| !it.is_empty()).map(Into::into))
    }

    /// The start of the work in the terminal that was started for `attempt`.
    pub(super) fn baseline_in(
        conn: &Connection,
        attempt: &AttemptId,
    ) -> Result<Option<Baseline>, AttemptsError> {
        Ok(conn
            .query_row(
                "SELECT baseline FROM bot_attempt_baselines WHERE attempt_id = ?1",
                [attempt.as_str()],
                |row| parsed(row, 0),
            )
            .optional()?)
    }

    /// The first start that Sigo recorded of the work on `task` in `directory`. A new agent in the
    /// same place goes on with what is there, and the owner reviews all of it.
    pub(super) fn first_baseline_in(
        conn: &Connection,
        task: &TaskId,
        directory: &Path,
    ) -> Result<Option<Baseline>, AttemptsError> {
        Ok(conn
            .query_row(
                "SELECT base.baseline FROM bot_attempt_baselines base
                 JOIN bot_attempt_launches launch ON launch.attempt_id = base.attempt_id
                 JOIN bot_attempts attempt ON attempt.id = base.attempt_id
                 WHERE attempt.task_id = ?1 AND launch.directory = ?2
                 ORDER BY attempt.position LIMIT 1",
                params![task.as_str(), directory.to_string_lossy()],
                |row| parsed(row, 0),
            )
            .optional()?)
    }

    pub(crate) fn set_baseline(
        conn: &Connection,
        attempt: &AttemptId,
        baseline: &Baseline,
    ) -> Result<(), AttemptsError> {
        conn.execute(
            "INSERT INTO bot_attempt_baselines (attempt_id, baseline) VALUES (?1, ?2)
             ON CONFLICT (attempt_id) DO UPDATE SET baseline = excluded.baseline",
            params![attempt.as_str(), text(baseline)?],
        )?;
        Ok(())
    }

    /// What the agent was asked to change when `attempt` began. `None` for a first Attempt.
    pub(crate) fn feedback_in(
        conn: &Connection,
        attempt: &AttemptId,
    ) -> Result<Option<String>, AttemptsError> {
        Ok(conn
            .query_row(
                "SELECT feedback FROM bot_attempt_feedback WHERE attempt_id = ?1",
                [attempt.as_str()],
                |row| row.get(0),
            )
            .optional()?)
    }

    /// What `attempts` were asked to change, in their order.
    pub(crate) fn feedback_of<'a>(
        conn: &Connection,
        attempts: impl IntoIterator<Item = &'a Attempt>,
    ) -> Result<Vec<String>, AttemptsError> {
        attempts
            .into_iter()
            .filter_map(|it| Self::feedback_in(conn, &it.id).transpose())
            .collect()
    }

    /// The Worktrees of `task` that wait for the owner.
    pub(crate) fn kept_worktrees_in(
        conn: &Connection,
        task: &TaskId,
    ) -> Result<Vec<KeptWorktree>, AttemptsError> {
        let mut statement = conn.prepare_cached(
            "SELECT kept.attempt_id, kept.directory, kept.reason, kept.changes, kept.base,
                kept.content_token
             FROM bot_kept_worktrees kept
             JOIN bot_attempts attempt ON attempt.id = kept.attempt_id
             WHERE attempt.task_id = ?1 AND kept.follow_up_task IS NULL AND kept.holds_result = 0
             ORDER BY attempt.position",
        )?;
        let rows = statement.query_map([task.as_str()], |row| {
            let has_base = row.get::<_, Option<String>>(4)?.is_some();
            Ok(KeptWorktree {
                attempt: AttemptId::new(row.get::<_, String>(0)?),
                directory: row.get::<_, String>(1)?.into(),
                reason: row.get(2)?,
                changes: parsed(row, 3)?,
                base: has_base.then(|| parsed(row, 4)).transpose()?,
                token: row.get(5)?,
            })
        })?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    pub(super) fn keep_worktree(
        conn: &Connection,
        kept: &KeptWorktree,
        now_ms: i64,
    ) -> Result<(), AttemptsError> {
        conn.execute(
            "INSERT INTO bot_kept_worktrees (attempt_id, directory, reason, base, changes,
                content_token, kept_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT (attempt_id) DO UPDATE SET reason = excluded.reason,
                changes = excluded.changes, content_token = excluded.content_token",
            params![
                kept.attempt.as_str(),
                kept.directory.to_string_lossy(),
                kept.reason,
                kept.base.as_ref().map(text).transpose()?,
                text(&kept.changes)?,
                kept.token,
                now_ms
            ],
        )?;
        Ok(())
    }

    /// Notes that `directory` holds exactly the accepted result, which is on no branch.
    pub(super) fn name_result(
        conn: &Connection,
        attempt: &AttemptId,
        directory: &Path,
        now_ms: i64,
    ) -> Result<(), AttemptsError> {
        conn.execute(
            "INSERT INTO bot_kept_worktrees (attempt_id, directory, reason, changes, kept_at,
                holds_result)
             VALUES (?1, ?2, 'It holds the accepted result.', ?3, ?4, 1)
             ON CONFLICT (attempt_id) DO NOTHING",
            params![
                attempt.as_str(),
                directory.to_string_lossy(),
                text(&Changes::Captured(CapturedChanges::default()))?,
                now_ms
            ],
        )?;
        Ok(())
    }

    /// The Worktree that holds exactly the accepted result of `task`, with its Attempt.
    pub(crate) fn result_directory_in(
        conn: &Connection,
        task: &TaskId,
    ) -> Result<Option<(AttemptId, PathBuf)>, AttemptsError> {
        Ok(conn
            .query_row(
                "SELECT kept.attempt_id, kept.directory FROM bot_kept_worktrees kept
                 JOIN bot_attempts attempt ON attempt.id = kept.attempt_id
                 WHERE attempt.task_id = ?1 AND kept.holds_result = 1",
                [task.as_str()],
                |row| {
                    let attempt = AttemptId::new(row.get::<_, String>(0)?);
                    Ok((attempt, row.get::<_, String>(1)?.into()))
                },
            )
            .optional()?)
    }

    pub(super) fn forget_worktree(
        conn: &Connection,
        attempt: &AttemptId,
    ) -> Result<(), AttemptsError> {
        conn.execute(
            "DELETE FROM bot_kept_worktrees WHERE attempt_id = ?1",
            [attempt.as_str()],
        )?;
        Ok(())
    }

    /// Settles the notice about the Worktree of `attempt`: `follow_up` goes on in it.
    pub(crate) fn hand_worktree_on(
        conn: &Connection,
        attempt: &AttemptId,
        follow_up: &TaskId,
    ) -> Result<(), AttemptsError> {
        conn.execute(
            "UPDATE bot_kept_worktrees SET follow_up_task = ?2 WHERE attempt_id = ?1",
            params![attempt.as_str(), follow_up.as_str()],
        )?;
        Ok(())
    }

    /// The Task that goes on in the Worktree `attempt` of `task` left.
    pub(crate) fn follow_up_of(
        conn: &Connection,
        task: &TaskId,
        attempt: &AttemptId,
    ) -> Result<Option<TaskId>, AttemptsError> {
        let found: Option<String> = conn
            .query_row(
                "SELECT kept.follow_up_task FROM bot_kept_worktrees kept
                 JOIN bot_attempts attempt ON attempt.id = kept.attempt_id
                 WHERE kept.attempt_id = ?1 AND attempt.task_id = ?2
                    AND kept.follow_up_task IS NOT NULL",
                params![attempt.as_str(), task.as_str()],
                |row| row.get(0),
            )
            .optional()?;
        Ok(super::parse_tasks(found.into_iter().collect())?.pop())
    }

    /// Whether the owner of another Task still has to decide about `directory`.
    pub(super) fn is_kept_for_another(
        conn: &Connection,
        task: &TaskId,
        directory: &Path,
    ) -> Result<bool, AttemptsError> {
        Ok(conn.query_row(
            "SELECT EXISTS (SELECT 1 FROM bot_kept_worktrees kept
                JOIN bot_attempts attempt ON attempt.id = kept.attempt_id
                WHERE kept.directory = ?1 AND kept.follow_up_task IS NULL
                    AND attempt.task_id != ?2)",
            params![directory.to_string_lossy(), task.as_str()],
            |row| row.get(0),
        )?)
    }

    /// The Tasks that had an agent in `directory`.
    pub(super) fn tasks_in(
        conn: &Connection,
        directory: &Path,
    ) -> Result<Vec<TaskId>, AttemptsError> {
        let ids: Vec<String> = conn
            .prepare_cached(
                "SELECT DISTINCT attempt.task_id FROM bot_attempt_launches launch
                 JOIN bot_attempts attempt ON attempt.id = launch.attempt_id
                 WHERE launch.directory = ?1",
            )?
            .query_map([directory.to_string_lossy()], |row| row.get(0))?
            .collect::<Result<_, _>>()?;
        super::parse_tasks(ids)
    }

    /// The core and the ID of the terminal that was started for `attempt`.
    pub(crate) fn started_terminal_in(
        conn: &Connection,
        attempt: &AttemptId,
    ) -> Result<Option<(String, String)>, AttemptsError> {
        Ok(conn
            .query_row(
                "SELECT core_id, terminal_id FROM bot_attempt_launches
                 WHERE attempt_id = ?1 AND terminal_id IS NOT NULL",
                [attempt.as_str()],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?)
    }

    /// Notes where a person answered the Review of `revision`. A repeated answer changes nothing.
    pub(crate) fn note_answer(
        conn: &Connection,
        task: &TaskId,
        revision: RevisionNumber,
        now_ms: i64,
    ) -> Result<(), AttemptsError> {
        conn.execute(
            "UPDATE bot_delivery_revisions SET answered_at = ?3
             WHERE task_id = ?1 AND number = ?2 AND answered_at IS NULL",
            params![task.as_str(), revision.0, now_ms],
        )?;
        Ok(())
    }

    /// When `revision` was presented, and when a person answered it.
    pub(crate) fn review_times_in(
        conn: &Connection,
        task: &TaskId,
        revision: RevisionNumber,
    ) -> Result<(i64, Option<i64>), AttemptsError> {
        Ok(conn.query_row(
            "SELECT presented_at, answered_at FROM bot_delivery_revisions
             WHERE task_id = ?1 AND number = ?2",
            params![task.as_str(), revision.0],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?)
    }
}
