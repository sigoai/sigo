use super::{
    BotRunRow, BotSummary, BotTask, BotTerminalRef, InsertRunInput, OptionalExtension, RunPatch,
    StoreError, TaskPatch, TaskStore, map_run_row, params, query_bot_by_id, query_run_by_id,
    update_task_tx,
};
use sigo_types::id::{BotId, CoreId, RunId, SpaceId, TaskId};
use sigo_types::patch::Patch;

impl TaskStore {
    /// Atomically inserts a newly spawned run and attaches its terminal to the task.
    pub async fn attach_spawned_run(
        &self,
        run_input: InsertRunInput,
        terminal_ref: BotTerminalRef,
    ) -> Result<(BotTask, BotRunRow, BotSummary), StoreError> {
        let env_id = self.environment_id.clone();
        self.sqlite.write_async(move |conn| {
            let tx = conn.transaction()?;
            tx.execute(
                "INSERT INTO bot_runs (
                    id, task_id, bot_id, attempt, status, core_id, terminal_address,
                    space_id, worktree_path, repo_root, branch, command,
                    started_at, finished_at, exit_summary, last_prompt_key
                 ) VALUES (?1, ?2, ?3, ?4, 'running', ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, NULL, NULL, NULL)",
                params![
                    run_input.id.as_str(),
                    run_input.task_id.as_str(),
                    run_input.bot_id.as_str(),
                    run_input.attempt,
                    run_input.core_id.as_str(),
                    run_input.terminal_address,
                    run_input.space_id.as_ref().map(SpaceId::as_str),
                    run_input.worktree_path,
                    run_input.repo_root,
                    run_input.branch,
                    run_input.command,
                    run_input.started_at,
                ],
            )?;
            let run = query_run_by_id(&tx, &run_input.id)?
                .ok_or_else(|| StoreError::Io(std::io::Error::other("inserted run missing")))?;
            let patch = TaskPatch {
                status: Some("in_progress".to_owned()),
                waiting_reason: Patch::Set(None),
                active_terminal: Patch::Set(Some(terminal_ref)),
                attempt_count: Some(run_input.attempt),
                updated_at: run_input.started_at,
                ..Default::default()
            };
            let task = update_task_tx(&tx, &run_input.task_id, &patch, &env_id)?
                .ok_or_else(|| StoreError::Io(std::io::Error::other("task missing on run attach")))?;
            let bot = query_bot_by_id(&tx, &run_input.bot_id)?
                .ok_or_else(|| StoreError::Io(std::io::Error::other("bot missing")))?;
            tx.commit()?;
            Ok((task, run, bot))
        }).await
    }

    pub async fn get_run(&self, run_id: &RunId) -> Result<Option<BotRunRow>, StoreError> {
        let run_id = run_id.to_owned();
        self.sqlite
            .read_async(move |conn| query_run_by_id(conn, &run_id))
            .await
    }

    pub async fn list_runs_for_task(&self, task_id: &TaskId) -> Result<Vec<BotRunRow>, StoreError> {
        let task_id = task_id.to_owned();
        self.sqlite
            .read_async(move |conn| {
                let mut stmt = conn.prepare(
                    "SELECT id, task_id, bot_id, attempt, status, core_id, terminal_address,
                        space_id, worktree_path, repo_root, branch, command,
                        started_at, finished_at, exit_summary, last_prompt_key
                 FROM bot_runs
                 WHERE task_id = ?1
                 ORDER BY attempt ASC",
                )?;
                let rows = stmt.query_map(params![task_id.as_str()], map_run_row)?;
                rows.collect::<Result<Vec<_>, _>>()
                    .map_err(StoreError::from)
            })
            .await
    }

    pub async fn list_active_runs(&self) -> Result<Vec<BotRunRow>, StoreError> {
        self.sqlite
            .read_async(move |conn| {
                let mut stmt = conn.prepare(
                    "SELECT id, task_id, bot_id, attempt, status, core_id, terminal_address,
                        space_id, worktree_path, repo_root, branch, command,
                        started_at, finished_at, exit_summary, last_prompt_key
                 FROM bot_runs
                 WHERE status IN ('running', 'blocked')
                 ORDER BY started_at ASC",
                )?;
                let rows = stmt.query_map([], map_run_row)?;
                rows.collect::<Result<Vec<_>, _>>()
                    .map_err(StoreError::from)
            })
            .await
    }

    pub async fn list_active_runs_for_bot(
        &self,
        bot_id: &BotId,
    ) -> Result<Vec<BotRunRow>, StoreError> {
        let bot_id = bot_id.to_owned();
        self.sqlite
            .read_async(move |conn| {
                let mut stmt = conn.prepare(
                    "SELECT id, task_id, bot_id, attempt, status, core_id, terminal_address,
                        space_id, worktree_path, repo_root, branch, command,
                        started_at, finished_at, exit_summary, last_prompt_key
                 FROM bot_runs
                 WHERE bot_id = ?1 AND status IN ('running', 'blocked')
                 ORDER BY started_at ASC",
                )?;
                let rows = stmt.query_map(params![bot_id.as_str()], map_run_row)?;
                rows.collect::<Result<Vec<_>, _>>()
                    .map_err(StoreError::from)
            })
            .await
    }

    pub async fn find_run_by_terminal(
        &self,
        core_id: &CoreId,
        terminal_address: &str,
    ) -> Result<Option<BotRunRow>, StoreError> {
        let core_id = core_id.to_owned();
        let terminal_address = terminal_address.to_owned();
        self.sqlite
            .read_async(move |conn| {
                conn.query_row(
                    "SELECT id, task_id, bot_id, attempt, status, core_id, terminal_address,
                        space_id, worktree_path, repo_root, branch, command,
                        started_at, finished_at, exit_summary, last_prompt_key
                 FROM bot_runs
                 WHERE core_id = ?1 AND terminal_address = ?2
                 ORDER BY started_at DESC
                 LIMIT 1",
                    params![core_id.as_str(), terminal_address],
                    map_run_row,
                )
                .optional()
                .map_err(StoreError::from)
            })
            .await
    }

    pub async fn update_run(
        &self,
        run_id: &RunId,
        patch: RunPatch,
    ) -> Result<Option<BotRunRow>, StoreError> {
        let run_id = run_id.to_owned();
        self.sqlite
            .write_async(move |conn| {
                if let Some(ref status) = patch.status {
                    conn.execute(
                        "UPDATE bot_runs SET status = ?1 WHERE id = ?2",
                        params![status, run_id.as_str()],
                    )?;
                }
                if let Patch::Set(finished_at) = patch.finished_at {
                    conn.execute(
                        "UPDATE bot_runs SET finished_at = ?1 WHERE id = ?2",
                        params![finished_at, run_id.as_str()],
                    )?;
                }
                if let Patch::Set(ref summary) = patch.exit_summary {
                    conn.execute(
                        "UPDATE bot_runs SET exit_summary = ?1 WHERE id = ?2",
                        params![summary, run_id.as_str()],
                    )?;
                }
                if let Patch::Set(ref prompt_key) = patch.last_prompt_key {
                    conn.execute(
                        "UPDATE bot_runs SET last_prompt_key = ?1 WHERE id = ?2",
                        params![prompt_key, run_id.as_str()],
                    )?;
                }
                query_run_by_id(conn, &run_id)
            })
            .await
    }

    /// Atomically marks a run succeeded and transitions its task to unread `done`.
    pub async fn mark_run_and_task_succeeded(
        &self,
        run_id: &RunId,
        summary: Option<&str>,
        now_ms: i64,
    ) -> Result<Option<(BotTask, BotSummary)>, StoreError> {
        let run_id = run_id.to_owned();
        let summary = summary.map(ToOwned::to_owned);
        let env_id = self.environment_id.clone();
        self.sqlite.write_async(move |conn| {
            let tx = conn.transaction()?;
            let Some(run) = query_run_by_id(&tx, &run_id)? else {
                return Ok(None);
            };
            if matches!(run.status.as_str(), "succeeded" | "canceled") {
                return Ok(None);
            }
            tx.execute(
                "UPDATE bot_runs SET status = 'succeeded', finished_at = ?1, exit_summary = COALESCE(?2, exit_summary) WHERE id = ?3",
                params![now_ms, summary, run_id.as_str()],
            )?;
            let patch = TaskPatch {
                status: Some("done".to_owned()),
                waiting_reason: Patch::Set(None),
                read: Some(false),
                completed_at: Patch::Set(Some(now_ms)),
                updated_at: now_ms,
                ..Default::default()
            };
            let Some(task) = update_task_tx(&tx, &run.task_id, &patch, &env_id)? else {
                return Ok(None);
            };
            let bot = query_bot_by_id(&tx, &task.bot_id)?
                .ok_or_else(|| StoreError::Io(std::io::Error::other("bot missing")))?;
            tx.commit()?;
            Ok(Some((task, bot)))
        }).await
    }
}
