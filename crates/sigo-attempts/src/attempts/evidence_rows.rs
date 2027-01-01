//! The baselines, feedback and Worktrees kept with Attempts.

use std::path::{Path, PathBuf};

use rusqlite::types::Type;
use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::Serialize;
use serde::de::DeserializeOwned;
use sigo_types::id::TaskId;

use sigo_store::row_id;

use super::rows::json;
use super::{Attempts, AttemptsError};
use crate::agent_status::AgentConversation;
use crate::attempt_machine::{Attempt, AttemptId};
use crate::evidence::{Baseline, CapturedChanges, Changes};

/// A Worktree of an accepted Task that Sigo did not remove, because something in it is nowhere else.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KeptWorktree {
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
    /// Where the terminal that was started for `attempt` works. `None` also for work from before
    /// Local Tasks whose folder was not recorded.
    pub fn launch_directory(
        conn: &Connection,
        attempt: &AttemptId,
    ) -> Result<Option<PathBuf>, AttemptsError> {
        let directory: Option<String> = conn
            .query_row(
                "SELECT directory FROM attempt_launches WHERE attempt_id = ?1",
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
                "SELECT baseline FROM attempt_baselines WHERE attempt_id = ?1",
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
                "SELECT base.baseline FROM attempt_baselines base
                 JOIN attempt_launches launch ON launch.attempt_id = base.attempt_id
                 JOIN attempt_history attempt ON attempt.id = base.attempt_id
                 WHERE attempt.task_id = ?1 AND launch.directory = ?2
                 ORDER BY attempt.position LIMIT 1",
                params![task.as_str(), directory.to_string_lossy()],
                |row| parsed(row, 0),
            )
            .optional()?)
    }

    pub fn set_baseline(
        conn: &Connection,
        attempt: &AttemptId,
        baseline: &Baseline,
    ) -> Result<(), AttemptsError> {
        conn.execute(
            "INSERT INTO attempt_baselines (attempt_id, baseline) VALUES (?1, ?2)
             ON CONFLICT (attempt_id) DO UPDATE SET baseline = excluded.baseline",
            params![attempt.as_str(), text(baseline)?],
        )?;
        Ok(())
    }

    /// The agent's own conversation of `attempt`. `None` until Sigo saw it.
    pub fn conversation_in(
        conn: &Connection,
        attempt: &AttemptId,
    ) -> Result<Option<AgentConversation>, AttemptsError> {
        let noted: Option<(String, String)> = conn
            .query_row(
                "SELECT agent, conversation_id FROM attempt_conversations WHERE attempt_id = ?1",
                [attempt.as_str()],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;
        Ok(noted.and_then(|(agent, id)| {
            let id = id.parse().ok()?;
            Some(AgentConversation { agent, id })
        }))
    }

    /// Keeps the conversation the agent of `attempt` is in. After `/clear` that is the newer one.
    pub async fn note_conversation(
        &self,
        attempt: &AttemptId,
        AgentConversation { agent, id }: AgentConversation,
    ) -> Result<(), AttemptsError> {
        let attempt = attempt.clone();
        self.transaction(move |_, tx, _| {
            tx.execute(
                "INSERT INTO attempt_conversations (attempt_id, agent, conversation_id)
                 SELECT id, ?2, ?3 FROM attempt_history WHERE id = ?1
                 ON CONFLICT (attempt_id) DO UPDATE
                 SET agent = excluded.agent, conversation_id = excluded.conversation_id",
                (attempt.as_str(), &agent, id.as_str()),
            )?;
            Ok(())
        })
        .await
    }

    /// What the agent was asked to change when `attempt` began. `None` for a first Attempt.
    pub fn feedback_in(
        conn: &Connection,
        attempt: &AttemptId,
    ) -> Result<Option<String>, AttemptsError> {
        Ok(conn
            .query_row(
                "SELECT feedback FROM attempt_feedback WHERE attempt_id = ?1",
                [attempt.as_str()],
                |row| row.get(0),
            )
            .optional()?)
    }

    /// What `attempts` were asked to change, in their order.
    pub fn feedback_of<'a>(
        conn: &Connection,
        attempts: impl IntoIterator<Item = &'a Attempt>,
    ) -> Result<Vec<String>, AttemptsError> {
        attempts
            .into_iter()
            .filter_map(|it| Self::feedback_in(conn, &it.id).transpose())
            .collect()
    }

    /// The Worktrees of `task` that wait for the owner.
    pub fn kept_worktrees_in(
        conn: &Connection,
        task: &TaskId,
    ) -> Result<Vec<KeptWorktree>, AttemptsError> {
        let mut statement = conn.prepare_cached(
            "SELECT kept.attempt_id, kept.directory, kept.reason, kept.changes, kept.base,
                kept.content_token
             FROM attempt_kept_worktrees kept
             JOIN attempt_history attempt ON attempt.id = kept.attempt_id
             WHERE attempt.task_id = ?1 AND kept.follow_up_task IS NULL AND kept.holds_result = 0
             ORDER BY attempt.position",
        )?;
        let rows = statement.query_map([task.as_str()], |row| {
            let has_base = row.get::<_, Option<String>>(4)?.is_some();
            Ok(KeptWorktree {
                attempt: row_id(row, 0)?,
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
            "INSERT INTO attempt_kept_worktrees (attempt_id, directory, reason, base, changes,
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
            "INSERT INTO attempt_kept_worktrees (attempt_id, directory, reason, changes, kept_at,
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
    pub fn result_directory_in(
        conn: &Connection,
        task: &TaskId,
    ) -> Result<Option<(AttemptId, PathBuf)>, AttemptsError> {
        Ok(conn
            .query_row(
                "SELECT kept.attempt_id, kept.directory FROM attempt_kept_worktrees kept
                 JOIN attempt_history attempt ON attempt.id = kept.attempt_id
                 WHERE attempt.task_id = ?1 AND kept.holds_result = 1",
                [task.as_str()],
                |row| Ok((row_id(row, 0)?, row.get::<_, String>(1)?.into())),
            )
            .optional()?)
    }

    pub(super) fn forget_worktree(
        conn: &Connection,
        attempt: &AttemptId,
    ) -> Result<(), AttemptsError> {
        conn.execute(
            "DELETE FROM attempt_kept_worktrees WHERE attempt_id = ?1",
            [attempt.as_str()],
        )?;
        Ok(())
    }

    /// Settles the notice about the Worktree of `attempt`: `follow_up` goes on in it.
    pub fn hand_worktree_on(
        conn: &Connection,
        attempt: &AttemptId,
        follow_up: &TaskId,
    ) -> Result<(), AttemptsError> {
        conn.execute(
            "UPDATE attempt_kept_worktrees SET follow_up_task = ?2 WHERE attempt_id = ?1",
            params![attempt.as_str(), follow_up.as_str()],
        )?;
        Ok(())
    }

    /// The Task that goes on in the Worktree `attempt` of `task` left.
    pub fn follow_up_of(
        conn: &Connection,
        task: &TaskId,
        attempt: &AttemptId,
    ) -> Result<Option<TaskId>, AttemptsError> {
        let found: Option<String> = conn
            .query_row(
                "SELECT kept.follow_up_task FROM attempt_kept_worktrees kept
                 JOIN attempt_history attempt ON attempt.id = kept.attempt_id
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
            "SELECT EXISTS (SELECT 1 FROM attempt_kept_worktrees kept
                JOIN attempt_history attempt ON attempt.id = kept.attempt_id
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
                "SELECT DISTINCT attempt.task_id FROM attempt_launches launch
                 JOIN attempt_history attempt ON attempt.id = launch.attempt_id
                 WHERE launch.directory = ?1",
            )?
            .query_map([directory.to_string_lossy()], |row| row.get(0))?
            .collect::<Result<_, _>>()?;
        super::parse_tasks(ids)
    }

    /// The core and the ID of the terminal that was started for `attempt`.
    pub fn started_terminal_in(
        conn: &Connection,
        attempt: &AttemptId,
    ) -> Result<Option<(String, String)>, AttemptsError> {
        Ok(conn
            .query_row(
                "SELECT core_id, terminal_id FROM attempt_launches
                 WHERE attempt_id = ?1 AND terminal_id IS NOT NULL",
                [attempt.as_str()],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?)
    }
}
