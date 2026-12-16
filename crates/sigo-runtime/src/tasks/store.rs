//! SQLite WAL persistence for Bot Tasks, Runs, DelegatedAnswers, Bot Policy,
//! and Bot Inbox projection (parity with `contexts/bots/src/infrastructure/bot-task-store*.ts`).

use std::collections::HashMap;

use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sigo_protocol::bots::v1::{BotConversationItem, BotGuardrailRule, BotSummary};
use sigo_store::{SqliteStore, StoreError};
use uuid::Uuid;

use crate::presets::truncate_preview;
use crate::store::{map_item_row, query_bot_by_id};
use crate::turns::store::{DecisionCardView, format_worked_duration};
use crate::turns::taint::compute_intent_hash;

/// Terminal reference targeting a Bot-managed coding terminal (`BotTerminalRef`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BotTerminalRef {
    pub environment_id: String,
    pub core_id: String,
    pub address: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub space_id: Option<String>,
}

/// Acceptance criterion attached to a BotTask (`BotTaskCriterion`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BotTaskCriterion {
    pub id: String,
    pub text: String,
    pub status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

/// Numbered BotTask (`#1`, `#2`, ...) matching `@sigo/bots/contract` `BotTask`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BotTask {
    pub id: String,
    pub bot_id: String,
    pub number: u32,
    pub title: String,
    pub source: String,
    pub acceptance_criteria: Vec<BotTaskCriterion>,
    pub status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub waiting_reason: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_terminal: Option<BotTerminalRef>,
    pub attempt_count: u32,
    pub retry_count: u32,
    pub max_retries: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pr_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pr_label: Option<String>,
    pub read: bool,
    pub created_at: i64,
    pub updated_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub completed_at: Option<i64>,
}

/// Internal durable run record in `bot_runs`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BotRunRow {
    pub id: String,
    pub task_id: String,
    pub bot_id: String,
    pub attempt: u32,
    pub status: String,
    pub core_id: String,
    pub terminal_address: String,
    pub space_id: Option<String>,
    pub worktree_path: Option<String>,
    pub repo_root: Option<String>,
    pub branch: Option<String>,
    pub command: Option<String>,
    pub started_at: i64,
    pub finished_at: Option<i64>,
    pub exit_summary: Option<String>,
    pub last_prompt_key: Option<String>,
}

/// Logged delegated answer matching `@sigo/bots/contract` `BotDelegatedAnswer`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BotDelegatedAnswer {
    pub id: String,
    pub bot_id: String,
    pub task_id: String,
    pub task_number: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub run_id: Option<String>,
    pub question: String,
    pub answer: String,
    pub policy_reason: String,
    pub corrected: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub correction_text: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub corrected_at: Option<i64>,
    pub created_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BotInboxAvatar {
    pub seed: u32,
    pub tone: u32,
}

/// Single-row BotTask Inbox projection matching `@sigo/bots/contract` `BotTaskInboxEntry`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BotTaskInboxEntry {
    pub kind: String,
    pub environment_id: String,
    pub bot_id: String,
    pub bot_name: String,
    pub bot_avatar: BotInboxAvatar,
    pub task_id: String,
    pub task_number: u32,
    pub title: String,
    pub status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub waiting_reason: Option<String>,
    pub inbox_group: String,
    pub unread: bool,
    pub since: i64,
    pub updated_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pending_card: Option<DecisionCardView>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub terminal_ref: Option<BotTerminalRef>,
}

#[derive(Debug, Clone)]
pub struct CreateTaskInput {
    pub bot_id: String,
    pub title: String,
    pub source: String,
    pub acceptance_criteria: Vec<BotTaskCriterion>,
    pub status: String,
    pub max_retries: u32,
    pub now_ms: i64,
}

#[derive(Debug, Clone, Default)]
pub struct TaskPatch {
    pub status: Option<String>,
    pub waiting_reason: Option<Option<String>>,
    pub active_terminal: Option<Option<BotTerminalRef>>,
    pub attempt_count: Option<u32>,
    pub retry_count: Option<u32>,
    pub read: Option<bool>,
    pub pr_url: Option<Option<String>>,
    pub pr_label: Option<Option<String>>,
    pub acceptance_criteria: Option<Vec<BotTaskCriterion>>,
    pub completed_at: Option<Option<i64>>,
    pub updated_at: i64,
}

#[derive(Debug, Clone)]
pub struct InsertRunInput {
    pub id: String,
    pub task_id: String,
    pub bot_id: String,
    pub attempt: u32,
    pub core_id: String,
    pub terminal_address: String,
    pub space_id: Option<String>,
    pub worktree_path: Option<String>,
    pub repo_root: Option<String>,
    pub branch: Option<String>,
    pub command: Option<String>,
    pub started_at: i64,
}

#[derive(Debug, Clone, Default)]
pub struct RunPatch {
    pub status: Option<String>,
    pub finished_at: Option<Option<i64>>,
    pub exit_summary: Option<Option<String>>,
    pub last_prompt_key: Option<Option<String>>,
}

#[derive(Debug, Clone)]
pub struct InsertDelegatedInput {
    pub bot_id: String,
    pub task_id: String,
    pub task_number: u32,
    pub run_id: Option<String>,
    pub question: String,
    pub answer: String,
    pub policy_reason: String,
    pub created_at: i64,
}

#[derive(Debug, Clone)]
pub struct OpenTaskCardOutcome {
    pub created: bool,
    pub card: DecisionCardView,
    pub item: Option<BotConversationItem>,
    pub task: Option<BotTask>,
    pub bot: BotSummary,
}

#[derive(Debug, Clone)]
pub struct CorrectDelegatedOutcome {
    pub delegated_answer: BotDelegatedAnswer,
    pub updated_item: Option<BotConversationItem>,
    pub bot: BotSummary,
}

#[derive(Debug, Clone)]
pub struct CancelTaskOutcome {
    pub task: BotTask,
    pub bot: BotSummary,
    pub expired_cards: Vec<DecisionCardView>,
}

/// Thread-safe Bot Tasks / Runs / DelegatedAnswers store sharing `BotStore`'s `SqliteStore`.
#[derive(Clone)]
pub struct TaskStore {
    sqlite: SqliteStore,
    environment_id: String,
}

impl TaskStore {
    pub fn new(sqlite: SqliteStore, environment_id: String) -> Self {
        Self {
            sqlite,
            environment_id,
        }
    }

    pub fn list_tasks(&self, bot_id: Option<&str>) -> Result<Vec<BotTask>, StoreError> {
        let bot_id = bot_id.map(ToOwned::to_owned);
        let env_id = self.environment_id.clone();
        self.sqlite.read(move |conn| match bot_id {
            Some(ref bid) => {
                let mut stmt = conn.prepare(
                    "SELECT id, bot_id, number, title, source, acceptance_criteria_json,
                            status, waiting_reason, attempt_count, retry_count, max_retries,
                            active_core_id, active_terminal_address, active_space_id,
                            pr_url, pr_label, read, created_at, updated_at, completed_at
                     FROM bot_tasks
                     WHERE bot_id = ?1
                     ORDER BY number DESC",
                )?;
                let rows = stmt.query_map(params![bid], |r| map_task_row(r, &env_id))?;
                rows.collect::<Result<Vec<_>, _>>()
                    .map_err(StoreError::from)
            }
            None => {
                let mut stmt = conn.prepare(
                    "SELECT id, bot_id, number, title, source, acceptance_criteria_json,
                            status, waiting_reason, attempt_count, retry_count, max_retries,
                            active_core_id, active_terminal_address, active_space_id,
                            pr_url, pr_label, read, created_at, updated_at, completed_at
                     FROM bot_tasks
                     ORDER BY updated_at DESC, number DESC",
                )?;
                let rows = stmt.query_map([], |r| map_task_row(r, &env_id))?;
                rows.collect::<Result<Vec<_>, _>>()
                    .map_err(StoreError::from)
            }
        })
    }

    pub fn get_task(&self, task_id: &str) -> Result<Option<BotTask>, StoreError> {
        let task_id = task_id.to_owned();
        let env_id = self.environment_id.clone();
        self.sqlite
            .read(move |conn| query_task_by_id(conn, &task_id, &env_id))
    }

    pub fn create_task(
        &self,
        input: CreateTaskInput,
    ) -> Result<Option<(BotTask, BotSummary)>, StoreError> {
        let env_id = self.environment_id.clone();
        self.sqlite.write(move |conn| {
            let tx = conn.transaction()?;
            let next_num: Option<u32> = tx
                .query_row(
                    "SELECT next_task_number FROM bot_bots WHERE id = ?1",
                    params![input.bot_id],
                    |r| r.get(0),
                )
                .optional()?;
            let Some(raw_num) = next_num else {
                return Ok(None);
            };
            let number = raw_num.max(1);
            tx.execute(
                "UPDATE bot_bots SET next_task_number = ?1, updated_at = ?2 WHERE id = ?3",
                params![number + 1, input.now_ms, input.bot_id],
            )?;
            let task_id = format!("task_{}", short_hex_12());
            let criteria_json = serde_json::to_string(&input.acceptance_criteria)
                .map_err(|e| StoreError::Io(std::io::Error::other(e)))?;
            tx.execute(
                "INSERT INTO bot_tasks (
                    id, bot_id, number, title, source, acceptance_criteria_json,
                    status, waiting_reason, attempt_count, retry_count, max_retries,
                    active_core_id, active_terminal_address, active_space_id,
                    pr_url, pr_label, read, created_at, updated_at, completed_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, NULL, 0, 0, ?8, NULL, NULL, NULL, NULL, NULL, 0, ?9, ?9, NULL)",
                params![
                    task_id,
                    input.bot_id,
                    number,
                    input.title,
                    input.source,
                    criteria_json,
                    input.status,
                    input.max_retries,
                    input.now_ms,
                ],
            )?;
            sync_bot_task_counts_tx(&tx, &input.bot_id)?;
            let task = query_task_by_id(&tx, &task_id, &env_id)?
                .ok_or_else(|| StoreError::Io(std::io::Error::other("created task missing")))?;
            let bot = query_bot_by_id(&tx, &input.bot_id)?
                .ok_or_else(|| StoreError::Io(std::io::Error::other("bot missing")))?;
            tx.commit()?;
            Ok(Some((task, bot)))
        })
    }

    pub fn update_task(
        &self,
        task_id: &str,
        patch: TaskPatch,
    ) -> Result<Option<(BotTask, BotSummary)>, StoreError> {
        let task_id = task_id.to_owned();
        let env_id = self.environment_id.clone();
        self.sqlite.write(move |conn| {
            let tx = conn.transaction()?;
            let Some(updated) = update_task_tx(&tx, &task_id, &patch, &env_id)? else {
                return Ok(None);
            };
            let bot = query_bot_by_id(&tx, &updated.bot_id)?
                .ok_or_else(|| StoreError::Io(std::io::Error::other("bot missing")))?;
            tx.commit()?;
            Ok(Some((updated, bot)))
        })
    }

    /// Atomically inserts a newly spawned run and attaches its terminal to the task.
    pub fn attach_spawned_run(
        &self,
        run_input: InsertRunInput,
        terminal_ref: BotTerminalRef,
    ) -> Result<(BotTask, BotRunRow, BotSummary), StoreError> {
        let env_id = self.environment_id.clone();
        self.sqlite.write(move |conn| {
            let tx = conn.transaction()?;
            tx.execute(
                "INSERT INTO bot_runs (
                    id, task_id, bot_id, attempt, status, core_id, terminal_address,
                    space_id, worktree_path, repo_root, branch, command,
                    started_at, finished_at, exit_summary, last_prompt_key
                 ) VALUES (?1, ?2, ?3, ?4, 'running', ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, NULL, NULL, NULL)",
                params![
                    run_input.id,
                    run_input.task_id,
                    run_input.bot_id,
                    run_input.attempt,
                    run_input.core_id,
                    run_input.terminal_address,
                    run_input.space_id,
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
                waiting_reason: Some(None),
                active_terminal: Some(Some(terminal_ref)),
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
        })
    }

    pub fn get_run(&self, run_id: &str) -> Result<Option<BotRunRow>, StoreError> {
        let run_id = run_id.to_owned();
        self.sqlite.read(move |conn| query_run_by_id(conn, &run_id))
    }

    pub fn list_runs_for_task(&self, task_id: &str) -> Result<Vec<BotRunRow>, StoreError> {
        let task_id = task_id.to_owned();
        self.sqlite.read(move |conn| {
            let mut stmt = conn.prepare(
                "SELECT id, task_id, bot_id, attempt, status, core_id, terminal_address,
                        space_id, worktree_path, repo_root, branch, command,
                        started_at, finished_at, exit_summary, last_prompt_key
                 FROM bot_runs
                 WHERE task_id = ?1
                 ORDER BY attempt ASC",
            )?;
            let rows = stmt.query_map(params![task_id], map_run_row)?;
            rows.collect::<Result<Vec<_>, _>>()
                .map_err(StoreError::from)
        })
    }

    pub fn list_active_runs(&self) -> Result<Vec<BotRunRow>, StoreError> {
        self.sqlite.read(|conn| {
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
    }

    pub fn list_active_runs_for_bot(&self, bot_id: &str) -> Result<Vec<BotRunRow>, StoreError> {
        let bot_id = bot_id.to_owned();
        self.sqlite.read(move |conn| {
            let mut stmt = conn.prepare(
                "SELECT id, task_id, bot_id, attempt, status, core_id, terminal_address,
                        space_id, worktree_path, repo_root, branch, command,
                        started_at, finished_at, exit_summary, last_prompt_key
                 FROM bot_runs
                 WHERE bot_id = ?1 AND status IN ('running', 'blocked')
                 ORDER BY started_at ASC",
            )?;
            let rows = stmt.query_map(params![bot_id], map_run_row)?;
            rows.collect::<Result<Vec<_>, _>>()
                .map_err(StoreError::from)
        })
    }

    pub fn find_run_by_terminal(
        &self,
        core_id: &str,
        terminal_address: &str,
    ) -> Result<Option<BotRunRow>, StoreError> {
        let core_id = core_id.to_owned();
        let terminal_address = terminal_address.to_owned();
        self.sqlite.read(move |conn| {
            conn.query_row(
                "SELECT id, task_id, bot_id, attempt, status, core_id, terminal_address,
                        space_id, worktree_path, repo_root, branch, command,
                        started_at, finished_at, exit_summary, last_prompt_key
                 FROM bot_runs
                 WHERE core_id = ?1 AND terminal_address = ?2
                 ORDER BY started_at DESC
                 LIMIT 1",
                params![core_id, terminal_address],
                map_run_row,
            )
            .optional()
            .map_err(StoreError::from)
        })
    }

    pub fn update_run(
        &self,
        run_id: &str,
        patch: RunPatch,
    ) -> Result<Option<BotRunRow>, StoreError> {
        let run_id = run_id.to_owned();
        self.sqlite.write(move |conn| {
            if let Some(ref status) = patch.status {
                conn.execute(
                    "UPDATE bot_runs SET status = ?1 WHERE id = ?2",
                    params![status, run_id],
                )?;
            }
            if let Some(finished_at) = patch.finished_at {
                conn.execute(
                    "UPDATE bot_runs SET finished_at = ?1 WHERE id = ?2",
                    params![finished_at, run_id],
                )?;
            }
            if let Some(ref summary) = patch.exit_summary {
                conn.execute(
                    "UPDATE bot_runs SET exit_summary = ?1 WHERE id = ?2",
                    params![summary, run_id],
                )?;
            }
            if let Some(ref prompt_key) = patch.last_prompt_key {
                conn.execute(
                    "UPDATE bot_runs SET last_prompt_key = ?1 WHERE id = ?2",
                    params![prompt_key, run_id],
                )?;
            }
            query_run_by_id(conn, &run_id)
        })
    }

    /// Atomically marks a run succeeded and transitions its task to unread `done`.
    pub fn mark_run_and_task_succeeded(
        &self,
        run_id: &str,
        summary: Option<&str>,
        now_ms: i64,
    ) -> Result<Option<(BotTask, BotSummary)>, StoreError> {
        let run_id = run_id.to_owned();
        let summary = summary.map(ToOwned::to_owned);
        let env_id = self.environment_id.clone();
        self.sqlite.write(move |conn| {
            let tx = conn.transaction()?;
            let Some(run) = query_run_by_id(&tx, &run_id)? else {
                return Ok(None);
            };
            if matches!(run.status.as_str(), "succeeded" | "canceled") {
                return Ok(None);
            }
            tx.execute(
                "UPDATE bot_runs SET status = 'succeeded', finished_at = ?1, exit_summary = COALESCE(?2, exit_summary) WHERE id = ?3",
                params![now_ms, summary, run_id],
            )?;
            let patch = TaskPatch {
                status: Some("done".to_owned()),
                waiting_reason: Some(None),
                read: Some(false),
                completed_at: Some(Some(now_ms)),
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
        })
    }

    /// Atomically cancels a task, marks its active runs canceled, and supersedes its pending cards.
    pub fn cancel_task(
        &self,
        bot_id: &str,
        task_id: &str,
        now_ms: i64,
    ) -> Result<Option<CancelTaskOutcome>, StoreError> {
        let bot_id = bot_id.to_owned();
        let task_id = task_id.to_owned();
        let env_id = self.environment_id.clone();
        self.sqlite.write(move |conn| {
            let tx = conn.transaction()?;
            let Some(existing) = query_task_by_id(&tx, &task_id, &env_id)? else {
                return Ok(None);
            };
            if existing.bot_id != bot_id {
                return Ok(None);
            }
            tx.execute(
                "UPDATE bot_runs
                 SET status = 'canceled', finished_at = ?1, exit_summary = 'Canceled by user'
                 WHERE task_id = ?2 AND status IN ('running', 'blocked')",
                params![now_ms, task_id],
            )?;
            let stale_reason = format!("Expired · task #{} was canceled by you", existing.number);
            let expired_cards =
                invalidate_task_pending_cards_tx(&tx, &bot_id, &task_id, &stale_reason, now_ms)?;
            let patch = TaskPatch {
                status: Some("canceled".to_owned()),
                waiting_reason: Some(None),
                completed_at: Some(Some(now_ms)),
                updated_at: now_ms,
                ..Default::default()
            };
            let task = update_task_tx(&tx, &task_id, &patch, &env_id)?
                .ok_or_else(|| StoreError::Io(std::io::Error::other("task missing on cancel")))?;
            let bot = query_bot_by_id(&tx, &bot_id)?
                .ok_or_else(|| StoreError::Io(std::io::Error::other("bot missing")))?;
            tx.commit()?;
            Ok(Some(CancelTaskOutcome {
                task,
                bot,
                expired_cards,
            }))
        })
    }

    /// Inserts a delegated answer record and appends its collapsed `activity_summary` item.
    pub fn record_delegated_answer(
        &self,
        input: InsertDelegatedInput,
        duration_ms: i64,
    ) -> Result<Option<(BotDelegatedAnswer, BotConversationItem, BotSummary)>, StoreError> {
        self.sqlite.write(move |conn| {
            let tx = conn.transaction()?;
            if query_bot_by_id(&tx, &input.bot_id)?.is_none() {
                return Ok(None);
            }
            let del_id = format!("del_{}", short_hex_12());
            tx.execute(
                "INSERT INTO bot_delegated_answers (
                    id, bot_id, task_id, task_number, run_id, question, answer, policy_reason,
                    corrected, correction_text, corrected_at, created_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 0, NULL, NULL, ?9)",
                params![
                    del_id,
                    input.bot_id,
                    input.task_id,
                    input.task_number,
                    input.run_id,
                    input.question,
                    input.answer,
                    input.policy_reason,
                    input.created_at,
                ],
            )?;
            let delegated = query_delegated_by_id(&tx, &del_id)?
                .ok_or_else(|| StoreError::Io(std::io::Error::other("delegated missing")))?;

            let turn_id = format!("run_{}", input.run_id.as_deref().unwrap_or(&input.task_id));
            let entry = serde_json::json!({
                "kind": "delegated_answer",
                "id": format!("act_{}", short_hex_12()),
                "delegatedAnswerId": delegated.id,
                "taskId": delegated.task_id,
                "taskNumber": delegated.task_number,
                "question": delegated.question,
                "answer": delegated.answer,
                "policyReason": delegated.policy_reason,
                "createdAt": input.created_at,
            });
            let duration = duration_ms.max(1000);
            let item_payload = serde_json::json!({
                "kind": "activity_summary",
                "turnId": turn_id,
                "label": format_worked_duration(duration),
                "durationMs": duration,
                "entries": [entry],
            });
            let (item, bot) = append_item_tx(
                &tx,
                &input.bot_id,
                "activity_summary",
                Some(&turn_id),
                &item_payload,
                input.created_at,
                None,
                false,
            )?;
            tx.commit()?;
            Ok(Some((delegated, item, bot)))
        })
    }

    /// Appends a standalone `activity_summary` item with a single activity entry (e.g. `task_event`).
    pub fn append_activity_entry(
        &self,
        bot_id: &str,
        turn_id: &str,
        entry: Value,
        duration_ms: i64,
        now_ms: i64,
    ) -> Result<Option<(BotConversationItem, BotSummary)>, StoreError> {
        let bot_id = bot_id.to_owned();
        let turn_id = turn_id.to_owned();
        self.sqlite.write(move |conn| {
            let tx = conn.transaction()?;
            if query_bot_by_id(&tx, &bot_id)?.is_none() {
                return Ok(None);
            }
            let duration = duration_ms.max(1000);
            let item_payload = serde_json::json!({
                "kind": "activity_summary",
                "turnId": turn_id,
                "label": format_worked_duration(duration),
                "durationMs": duration,
                "entries": [entry],
            });
            let pair = append_item_tx(
                &tx,
                &bot_id,
                "activity_summary",
                Some(&turn_id),
                &item_payload,
                now_ms,
                None,
                false,
            )?;
            tx.commit()?;
            Ok(Some(pair))
        })
    }

    pub fn list_delegated_answers(
        &self,
        bot_id: &str,
    ) -> Result<Vec<BotDelegatedAnswer>, StoreError> {
        let bot_id = bot_id.to_owned();
        self.sqlite.read(move |conn| {
            let mut stmt = conn.prepare(
                "SELECT id, bot_id, task_id, task_number, run_id, question, answer,
                        policy_reason, corrected, correction_text, corrected_at, created_at
                 FROM bot_delegated_answers
                 WHERE bot_id = ?1
                 ORDER BY created_at DESC",
            )?;
            let rows = stmt.query_map(params![bot_id], map_delegated_row)?;
            rows.collect::<Result<Vec<_>, _>>()
                .map_err(StoreError::from)
        })
    }

    pub fn get_delegated_answer(
        &self,
        delegated_answer_id: &str,
    ) -> Result<Option<BotDelegatedAnswer>, StoreError> {
        let id = delegated_answer_id.to_owned();
        self.sqlite
            .read(move |conn| query_delegated_by_id(conn, &id))
    }

    /// Marks a delegated answer corrected and patches its embedded `activity_summary` item.
    pub fn correct_delegated_answer(
        &self,
        bot_id: &str,
        delegated_answer_id: &str,
        correction_text: &str,
        now_ms: i64,
    ) -> Result<Option<CorrectDelegatedOutcome>, StoreError> {
        let bot_id = bot_id.to_owned();
        let delegated_answer_id = delegated_answer_id.to_owned();
        let correction_text = correction_text.to_owned();
        self.sqlite.write(move |conn| {
            let tx = conn.transaction()?;
            let Some(existing) = query_delegated_by_id(&tx, &delegated_answer_id)? else {
                return Ok(None);
            };
            if existing.bot_id != bot_id {
                return Ok(None);
            }
            tx.execute(
                "UPDATE bot_delegated_answers
                 SET corrected = 1, correction_text = ?1, corrected_at = ?2
                 WHERE id = ?3",
                params![correction_text, now_ms, delegated_answer_id],
            )?;
            let updated = query_delegated_by_id(&tx, &delegated_answer_id)?
                .ok_or_else(|| StoreError::Io(std::io::Error::other("delegated missing")))?;
            let updated_item = patch_delegated_in_activity_items_tx(
                &tx,
                &bot_id,
                &delegated_answer_id,
                &correction_text,
            )?;
            let bot = query_bot_by_id(&tx, &bot_id)?
                .ok_or_else(|| StoreError::Io(std::io::Error::other("bot missing")))?;
            tx.commit()?;
            Ok(Some(CorrectDelegatedOutcome {
                delegated_answer: updated,
                updated_item,
                bot,
            }))
        })
    }

    /// Updates a Bot's `autonomy_level` and/or `guardrails_json`.
    pub fn update_bot_policy(
        &self,
        bot_id: &str,
        autonomy_level: Option<&str>,
        guardrails: Option<&[BotGuardrailRule]>,
        now_ms: i64,
    ) -> Result<Option<BotSummary>, StoreError> {
        let bot_id = bot_id.to_owned();
        let autonomy_level = autonomy_level.map(ToOwned::to_owned);
        let guardrails_json = match guardrails {
            Some(rules) => {
                let stored: Vec<Value> = rules
                    .iter()
                    .map(|r| {
                        let mut obj = serde_json::json!({
                            "id": r.id,
                            "label": r.label,
                            "description": r.description,
                            "enabled": r.enabled,
                            "nonDelegable": true,
                        });
                        if r.has_max_duration_ms
                            && r.max_duration_ms > 0
                            && let Some(m) = obj.as_object_mut()
                        {
                            m.insert("maxDurationMs".to_owned(), Value::from(r.max_duration_ms));
                        }
                        if !r.pattern.is_empty()
                            && let Some(m) = obj.as_object_mut()
                        {
                            m.insert("pattern".to_owned(), Value::String(r.pattern.clone()));
                        }
                        obj
                    })
                    .collect();
                Some(
                    serde_json::to_string(&stored)
                        .map_err(|e| StoreError::Io(std::io::Error::other(e)))?,
                )
            }
            None => None,
        };
        self.sqlite.write(move |conn| {
            let tx = conn.transaction()?;
            if query_bot_by_id(&tx, &bot_id)?.is_none() {
                return Ok(None);
            }
            tx.execute(
                "UPDATE bot_bots
                 SET autonomy_level = COALESCE(?1, autonomy_level),
                     guardrails_json = COALESCE(?2, guardrails_json),
                     updated_at = ?3
                 WHERE id = ?4",
                params![autonomy_level, guardrails_json, now_ms, bot_id],
            )?;
            let bot = query_bot_by_id(&tx, &bot_id)?;
            tx.commit()?;
            Ok(bot)
        })
    }

    /// Opens (or dedupes) a task-linked DecisionCard (`question`, `guardrail`, `error`, `delivery`),
    /// transitions its task to `needs_you`, appends a `decision_card` conversation item, and
    /// recomputes Bot task counts atomically.
    pub fn open_task_decision_card(
        &self,
        bot_id: &str,
        kind: &str,
        intent_key: &str,
        payload: Value,
        expires_at: Option<i64>,
        now_ms: i64,
    ) -> Result<Option<OpenTaskCardOutcome>, StoreError> {
        let bot_id = bot_id.to_owned();
        let kind = kind.to_owned();
        let intent_hash = compute_intent_hash(&serde_json::json!({
            "kind": kind,
            "intentKey": intent_key,
        }));
        let env_id = self.environment_id.clone();

        self.sqlite.write(move |conn| {
            let tx = conn.transaction()?;
            if query_bot_by_id(&tx, &bot_id)?.is_none() {
                return Ok(None);
            }
            let (created, card) = create_or_dedupe_task_card_tx(
                &tx,
                &bot_id,
                &kind,
                &intent_hash,
                &payload,
                expires_at,
                now_ms,
            )?;

            let mut item = None;
            let mut updated_task = None;
            if created {
                let task_id = payload
                    .get("taskId")
                    .and_then(Value::as_str)
                    .map(ToOwned::to_owned);
                let task_number = payload
                    .get("taskNumber")
                    .and_then(Value::as_u64)
                    .map(|n| n as u32);
                if let Some(ref tid) = task_id {
                    updated_task = update_task_tx(
                        &tx,
                        tid,
                        &TaskPatch {
                            status: Some("needs_you".to_owned()),
                            waiting_reason: Some(None),
                            updated_at: now_ms,
                            ..Default::default()
                        },
                        &env_id,
                    )?;
                }
                let mut item_payload = serde_json::json!({
                    "kind": "decision_card",
                    "cardId": card.id,
                });
                if let Some(obj) = item_payload.as_object_mut() {
                    if let Some(ref tid) = task_id {
                        obj.insert("taskId".to_owned(), Value::String(tid.clone()));
                    }
                    if let Some(tnum) = task_number {
                        obj.insert("taskNumber".to_owned(), Value::from(tnum));
                    }
                }
                let title = payload
                    .get("title")
                    .and_then(Value::as_str)
                    .unwrap_or("Decision");
                let preview = truncate_preview(&format!("{kind}: {title}"), 160);
                let (appended, _) = append_item_tx(
                    &tx,
                    &bot_id,
                    "decision_card",
                    None,
                    &item_payload,
                    now_ms,
                    Some(&preview),
                    false,
                )?;
                item = Some(appended);
                sync_bot_task_counts_tx(&tx, &bot_id)?;
            }

            let bot = query_bot_by_id(&tx, &bot_id)?
                .ok_or_else(|| StoreError::Io(std::io::Error::other("bot missing")))?;
            tx.commit()?;
            Ok(Some(OpenTaskCardOutcome {
                created,
                card,
                item,
                task: updated_task,
                bot,
            }))
        })
    }

    /// Appends a quoted reply `user_message` item for a DecisionCard without starting a brain turn.
    pub fn append_decision_reply_item(
        &self,
        bot_id: &str,
        card: &DecisionCardView,
        text: &str,
        now_ms: i64,
    ) -> Result<Option<(BotConversationItem, BotSummary)>, StoreError> {
        let bot_id = bot_id.to_owned();
        let card_id = card.id.clone();
        let task_number = card.task_number;
        let title = card
            .payload
            .get("title")
            .and_then(Value::as_str)
            .unwrap_or("Decision")
            .to_owned();
        let text = text.to_owned();
        self.sqlite.write(move |conn| {
            let tx = conn.transaction()?;
            if query_bot_by_id(&tx, &bot_id)?.is_none() {
                return Ok(None);
            }
            let turn_id = format!("turn_{}", short_hex_12());
            let mut payload = serde_json::json!({
                "kind": "user_message",
                "turnId": turn_id,
                "text": text,
                "replyToCardId": card_id,
                "replyToTitle": title,
            });
            if let Some(tnum) = task_number
                && let Some(obj) = payload.as_object_mut()
            {
                obj.insert("replyToTaskNumber".to_owned(), Value::from(tnum));
            }
            let preview = truncate_preview(&text, 160);
            let pair = append_item_tx(
                &tx,
                &bot_id,
                "user_message",
                Some(&turn_id),
                &payload,
                now_ms,
                Some(&preview),
                true,
            )?;
            tx.commit()?;
            Ok(Some(pair))
        })
    }
}

/// Projects active BotTasks into single-row Inbox entries in canonical group order
/// (`attention` -> `active` -> `done`), matching `projectBotTasksToInbox` in `@sigo/bots/contract`.
pub fn project_bot_tasks_to_inbox(
    bots: &[BotSummary],
    tasks: &[BotTask],
    pending_cards: &[DecisionCardView],
) -> Vec<BotTaskInboxEntry> {
    let bot_by_id: HashMap<&str, &BotSummary> =
        bots.iter().map(|bot| (bot.id.as_str(), bot)).collect();
    let mut card_by_task_id: HashMap<&str, &DecisionCardView> = HashMap::new();
    for card in pending_cards {
        if card.status == "pending"
            && let Some(ref tid) = card.task_id
        {
            card_by_task_id.entry(tid.as_str()).or_insert(card);
        }
    }

    let mut entries = Vec::new();
    for task in tasks {
        let Some(group) = bot_task_inbox_group(&task.status, task.read) else {
            continue;
        };
        let Some(bot) = bot_by_id.get(task.bot_id.as_str()) else {
            continue;
        };
        let avatar = bot.avatar.as_ref();
        let pending_card = card_by_task_id.get(task.id.as_str()).copied().cloned();
        let since = pending_card
            .as_ref()
            .map_or(task.updated_at, |card| card.created_at);
        entries.push(BotTaskInboxEntry {
            kind: "bot_task".to_owned(),
            environment_id: bot.environment_id.clone(),
            bot_id: bot.id.clone(),
            bot_name: bot.name.clone(),
            bot_avatar: BotInboxAvatar {
                seed: avatar.map_or(1, |a| a.seed),
                tone: avatar.map_or(1, |a| a.tone),
            },
            task_id: task.id.clone(),
            task_number: task.number,
            title: task.title.clone(),
            status: task.status.clone(),
            waiting_reason: task.waiting_reason.clone(),
            inbox_group: group.to_owned(),
            unread: !task.read || group == "attention",
            since,
            updated_at: task.updated_at,
            pending_card,
            terminal_ref: task.active_terminal.clone(),
        });
    }

    entries.sort_by(|a, b| {
        inbox_group_order(&a.inbox_group)
            .cmp(&inbox_group_order(&b.inbox_group))
            .then_with(|| b.updated_at.cmp(&a.updated_at))
            .then_with(|| b.task_number.cmp(&a.task_number))
    });
    entries
}

pub fn bot_task_inbox_group(status: &str, read: bool) -> Option<&'static str> {
    match status {
        "needs_you" => Some("attention"),
        "in_progress" | "waiting" => Some("active"),
        "done" => (!read).then_some("done"),
        _ => None,
    }
}

fn inbox_group_order(group: &str) -> u8 {
    match group {
        "attention" => 0,
        "active" => 1,
        "done" => 2,
        _ => 3,
    }
}

/// Recomputes `bot_bots.needs_you_count` and `in_progress_count` inside an existing transaction.
pub(crate) fn sync_bot_task_counts_tx(conn: &Connection, bot_id: &str) -> Result<(), StoreError> {
    let task_needs: u32 = conn
        .query_row(
            "SELECT COUNT(*) FROM bot_tasks WHERE bot_id = ?1 AND status = 'needs_you'",
            params![bot_id],
            |r| r.get(0),
        )
        .unwrap_or(0);
    let card_needs: u32 = conn.query_row(
        "SELECT COUNT(*) FROM bot_decision_cards
         WHERE scope_id = ?1 AND status = 'pending' AND kind != 'setting'",
        params![bot_id],
        |r| r.get(0),
    )?;
    let in_progress: u32 = conn
        .query_row(
            "SELECT COUNT(*) FROM bot_tasks WHERE bot_id = ?1 AND status IN ('in_progress', 'waiting')",
            params![bot_id],
            |r| r.get(0),
        )
        .unwrap_or(0);
    let needs_you = task_needs.max(card_needs);
    conn.execute(
        "UPDATE bot_bots SET needs_you_count = ?1, in_progress_count = ?2 WHERE id = ?3",
        params![needs_you, in_progress, bot_id],
    )?;
    Ok(())
}

/// Applies the task state transition triggered by settling a task-linked DecisionCard inside
/// the caller's CAS transaction.
pub(crate) fn apply_decision_answer_to_task_tx(
    conn: &Connection,
    environment_id: &str,
    card: &DecisionCardView,
    now_ms: i64,
) -> Result<Option<BotTask>, StoreError> {
    let Some(ref task_id) = card.task_id else {
        return Ok(None);
    };
    let decision = card
        .answer
        .as_ref()
        .and_then(|a| a.get("decision"))
        .and_then(Value::as_str);

    let patch = if card.kind == "error" && decision == Some("cancel_task") {
        conn.execute(
            "UPDATE bot_runs
             SET status = 'canceled', finished_at = ?1, exit_summary = 'Canceled by user'
             WHERE task_id = ?2 AND status IN ('running', 'blocked')",
            params![now_ms, task_id],
        )?;
        TaskPatch {
            status: Some("canceled".to_owned()),
            waiting_reason: Some(None),
            completed_at: Some(Some(now_ms)),
            updated_at: now_ms,
            ..Default::default()
        }
    } else if card.kind == "guardrail" && decision == Some("reject") {
        TaskPatch {
            status: Some("in_progress".to_owned()),
            updated_at: now_ms,
            ..Default::default()
        }
    } else if card.kind == "delivery" && decision == Some("approve_merge") {
        TaskPatch {
            status: Some("done".to_owned()),
            read: Some(true),
            completed_at: Some(Some(now_ms)),
            updated_at: now_ms,
            ..Default::default()
        }
    } else {
        TaskPatch {
            status: Some("in_progress".to_owned()),
            waiting_reason: Some(None),
            updated_at: now_ms,
            ..Default::default()
        }
    };

    update_task_tx(conn, task_id, &patch, environment_id)
}

fn update_task_tx(
    conn: &Connection,
    task_id: &str,
    patch: &TaskPatch,
    environment_id: &str,
) -> Result<Option<BotTask>, StoreError> {
    let Some(existing) = query_task_by_id(conn, task_id, environment_id)? else {
        return Ok(None);
    };
    conn.execute(
        "UPDATE bot_tasks SET updated_at = ?1 WHERE id = ?2",
        params![patch.updated_at, task_id],
    )?;
    if let Some(ref status) = patch.status {
        conn.execute(
            "UPDATE bot_tasks SET status = ?1 WHERE id = ?2",
            params![status, task_id],
        )?;
    }
    if let Some(ref waiting) = patch.waiting_reason {
        conn.execute(
            "UPDATE bot_tasks SET waiting_reason = ?1 WHERE id = ?2",
            params![waiting, task_id],
        )?;
    }
    if let Some(ref term_opt) = patch.active_terminal {
        let (core_id, address, space_id) = match term_opt {
            Some(t) => (
                Some(t.core_id.as_str()),
                Some(t.address.as_str()),
                t.space_id.as_deref(),
            ),
            None => (None, None, None),
        };
        conn.execute(
            "UPDATE bot_tasks
             SET active_core_id = ?1, active_terminal_address = ?2, active_space_id = ?3
             WHERE id = ?4",
            params![core_id, address, space_id, task_id],
        )?;
    }
    if let Some(attempt_count) = patch.attempt_count {
        conn.execute(
            "UPDATE bot_tasks SET attempt_count = ?1 WHERE id = ?2",
            params![attempt_count, task_id],
        )?;
    }
    if let Some(retry_count) = patch.retry_count {
        conn.execute(
            "UPDATE bot_tasks SET retry_count = ?1 WHERE id = ?2",
            params![retry_count, task_id],
        )?;
    }
    if let Some(read) = patch.read {
        conn.execute(
            "UPDATE bot_tasks SET read = ?1 WHERE id = ?2",
            params![i32::from(read), task_id],
        )?;
    }
    if let Some(ref pr_url) = patch.pr_url {
        conn.execute(
            "UPDATE bot_tasks SET pr_url = ?1 WHERE id = ?2",
            params![pr_url, task_id],
        )?;
    }
    if let Some(ref pr_label) = patch.pr_label {
        conn.execute(
            "UPDATE bot_tasks SET pr_label = ?1 WHERE id = ?2",
            params![pr_label, task_id],
        )?;
    }
    if let Some(ref criteria) = patch.acceptance_criteria {
        let json = serde_json::to_string(criteria)
            .map_err(|e| StoreError::Io(std::io::Error::other(e)))?;
        conn.execute(
            "UPDATE bot_tasks SET acceptance_criteria_json = ?1 WHERE id = ?2",
            params![json, task_id],
        )?;
    }
    if let Some(completed_at) = patch.completed_at {
        conn.execute(
            "UPDATE bot_tasks SET completed_at = ?1 WHERE id = ?2",
            params![completed_at, task_id],
        )?;
    }

    sync_bot_task_counts_tx(conn, &existing.bot_id)?;
    query_task_by_id(conn, task_id, environment_id)
}

fn invalidate_task_pending_cards_tx(
    conn: &Connection,
    bot_id: &str,
    task_id: &str,
    stale_reason: &str,
    now_ms: i64,
) -> Result<Vec<DecisionCardView>, StoreError> {
    let mut stmt = conn.prepare(
        "SELECT id, scope_id, kind, status, version, payload_json, answer_json,
                answered_by, stale_reason, created_at, updated_at, expires_at, settled_at
         FROM bot_decision_cards
         WHERE scope_id = ?1 AND status = 'pending'",
    )?;
    let cards: Vec<DecisionCardView> = stmt
        .query_map(params![bot_id], map_card_row_local)?
        .collect::<Result<Vec<_>, _>>()?;
    drop(stmt);

    let mut expired = Vec::new();
    for card in cards {
        if card.task_id.as_deref() != Some(task_id) {
            continue;
        }
        let changed = conn.execute(
            "UPDATE bot_decision_cards
             SET status = 'superseded', version = version + 1,
                 superseded_by = ?1, stale_reason = ?1,
                 updated_at = ?2, settled_at = ?2
             WHERE id = ?3 AND status = 'pending' AND version = ?4",
            params![stale_reason, now_ms, card.id, card.version],
        )?;
        if changed == 1
            && let Some(updated) = query_card_by_id_local(conn, &card.id)?
        {
            expired.push(updated);
        }
    }
    sync_bot_task_counts_tx(conn, bot_id)?;
    Ok(expired)
}

fn create_or_dedupe_task_card_tx(
    conn: &Connection,
    bot_id: &str,
    kind: &str,
    intent_hash: &str,
    payload: &Value,
    expires_at: Option<i64>,
    now_ms: i64,
) -> Result<(bool, DecisionCardView), StoreError> {
    let existing = conn
        .query_row(
            "SELECT id, scope_id, kind, status, version, payload_json, answer_json,
                    answered_by, stale_reason, created_at, updated_at, expires_at, settled_at
             FROM bot_decision_cards
             WHERE scope_id = ?1 AND intent_hash = ?2 AND status = 'pending'",
            params![bot_id, intent_hash],
            map_card_row_local,
        )
        .optional()?;
    if let Some(card) = existing {
        if card.expires_at.is_some_and(|exp| now_ms >= exp) {
            conn.execute(
                "UPDATE bot_decision_cards
                 SET status = 'expired', version = version + 1, updated_at = ?1, settled_at = ?1
                 WHERE id = ?2 AND status = 'pending' AND version = ?3",
                params![now_ms, card.id, card.version],
            )?;
        } else {
            return Ok((false, card));
        }
    }

    let id = format!("card_{}", short_hex_12());
    let payload_json =
        serde_json::to_string(payload).map_err(|e| StoreError::Io(std::io::Error::other(e)))?;
    conn.execute(
        "INSERT INTO bot_decision_cards (
            id, scope_id, kind, intent_hash, status, version, payload_json,
            created_at, updated_at, expires_at
         ) VALUES (?1, ?2, ?3, ?4, 'pending', 1, ?5, ?6, ?6, ?7)",
        params![
            id,
            bot_id,
            kind,
            intent_hash,
            payload_json,
            now_ms,
            expires_at
        ],
    )?;
    let created = query_card_by_id_local(conn, &id)?
        .ok_or_else(|| StoreError::Io(std::io::Error::other("card missing after insert")))?;
    Ok((true, created))
}

fn patch_delegated_in_activity_items_tx(
    conn: &Connection,
    bot_id: &str,
    delegated_answer_id: &str,
    correction_text: &str,
) -> Result<Option<BotConversationItem>, StoreError> {
    let mut stmt = conn.prepare(
        "SELECT seq, payload_json FROM bot_conversation_items
         WHERE bot_id = ?1 AND kind = 'activity_summary'
         ORDER BY seq DESC",
    )?;
    let rows: Vec<(u32, String)> = stmt
        .query_map(params![bot_id], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<Result<Vec<_>, _>>()?;
    drop(stmt);

    for (seq, raw_payload) in rows {
        let Ok(mut payload) = serde_json::from_str::<Value>(&raw_payload) else {
            continue;
        };
        let mut changed = false;
        if let Some(entries) = payload.get_mut("entries").and_then(Value::as_array_mut) {
            for entry in entries {
                if entry.get("kind").and_then(Value::as_str) == Some("delegated_answer")
                    && entry.get("delegatedAnswerId").and_then(Value::as_str)
                        == Some(delegated_answer_id)
                    && let Some(obj) = entry.as_object_mut()
                {
                    obj.insert("corrected".to_owned(), Value::Bool(true));
                    obj.insert(
                        "correctionText".to_owned(),
                        Value::String(correction_text.to_owned()),
                    );
                    changed = true;
                }
            }
        }
        if !changed {
            continue;
        }
        let updated_json = serde_json::to_string(&payload)
            .map_err(|e| StoreError::Io(std::io::Error::other(e)))?;
        conn.execute(
            "UPDATE bot_conversation_items SET payload_json = ?1 WHERE bot_id = ?2 AND seq = ?3",
            params![updated_json, bot_id, seq],
        )?;
        let item = conn.query_row(
            "SELECT id, bot_id, seq, kind, turn_id, payload_json, created_at
             FROM bot_conversation_items
             WHERE bot_id = ?1 AND seq = ?2",
            params![bot_id, seq],
            map_item_row,
        )?;
        return Ok(Some(item));
    }
    Ok(None)
}

#[allow(clippy::too_many_arguments)]
fn append_item_tx(
    conn: &Connection,
    bot_id: &str,
    kind: &str,
    turn_id: Option<&str>,
    payload: &Value,
    created_at: i64,
    preview: Option<&str>,
    mark_read: bool,
) -> Result<(BotConversationItem, BotSummary), StoreError> {
    let next_seq: u32 = conn.query_row(
        "SELECT COALESCE(MAX(seq), 0) + 1 FROM bot_conversation_items WHERE bot_id = ?1",
        params![bot_id],
        |r| r.get(0),
    )?;
    let item_id = format!("item_{}", short_hex_12());
    let payload_json =
        serde_json::to_string(payload).map_err(|e| StoreError::Io(std::io::Error::other(e)))?;

    conn.execute(
        "INSERT INTO bot_conversation_items (bot_id, seq, id, kind, turn_id, payload_json, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![bot_id, next_seq, item_id, kind, turn_id, payload_json, created_at],
    )?;

    if let Some(preview_text) = preview {
        if mark_read {
            conn.execute(
                "UPDATE bot_bots
                 SET last_message_seq = ?1,
                     read_seq = MAX(read_seq, ?1),
                     last_message_preview = ?2,
                     last_activity_at = MAX(last_activity_at, ?3),
                     updated_at = ?3
                 WHERE id = ?4",
                params![next_seq, preview_text, created_at, bot_id],
            )?;
        } else {
            conn.execute(
                "UPDATE bot_bots
                 SET last_message_seq = ?1,
                     last_message_preview = ?2,
                     last_activity_at = MAX(last_activity_at, ?3),
                     updated_at = ?3
                 WHERE id = ?4",
                params![next_seq, preview_text, created_at, bot_id],
            )?;
        }
    } else if mark_read {
        conn.execute(
            "UPDATE bot_bots
             SET last_message_seq = ?1,
                 read_seq = MAX(read_seq, ?1),
                 last_activity_at = MAX(last_activity_at, ?2),
                 updated_at = ?2
             WHERE id = ?3",
            params![next_seq, created_at, bot_id],
        )?;
    } else {
        conn.execute(
            "UPDATE bot_bots
             SET last_message_seq = ?1,
                 last_activity_at = MAX(last_activity_at, ?2),
                 updated_at = ?2
             WHERE id = ?3",
            params![next_seq, created_at, bot_id],
        )?;
    }

    let item = conn.query_row(
        "SELECT id, bot_id, seq, kind, turn_id, payload_json, created_at
         FROM bot_conversation_items
         WHERE bot_id = ?1 AND seq = ?2",
        params![bot_id, next_seq],
        map_item_row,
    )?;
    let bot = query_bot_by_id(conn, bot_id)?
        .ok_or_else(|| StoreError::Io(std::io::Error::other("bot missing after append")))?;
    Ok((item, bot))
}

fn query_task_by_id(
    conn: &Connection,
    task_id: &str,
    environment_id: &str,
) -> Result<Option<BotTask>, StoreError> {
    conn.query_row(
        "SELECT id, bot_id, number, title, source, acceptance_criteria_json,
                status, waiting_reason, attempt_count, retry_count, max_retries,
                active_core_id, active_terminal_address, active_space_id,
                pr_url, pr_label, read, created_at, updated_at, completed_at
         FROM bot_tasks
         WHERE id = ?1",
        params![task_id],
        |r| map_task_row(r, environment_id),
    )
    .optional()
    .map_err(StoreError::from)
}

fn query_run_by_id(conn: &Connection, run_id: &str) -> Result<Option<BotRunRow>, StoreError> {
    conn.query_row(
        "SELECT id, task_id, bot_id, attempt, status, core_id, terminal_address,
                space_id, worktree_path, repo_root, branch, command,
                started_at, finished_at, exit_summary, last_prompt_key
         FROM bot_runs
         WHERE id = ?1",
        params![run_id],
        map_run_row,
    )
    .optional()
    .map_err(StoreError::from)
}

fn query_delegated_by_id(
    conn: &Connection,
    id: &str,
) -> Result<Option<BotDelegatedAnswer>, StoreError> {
    conn.query_row(
        "SELECT id, bot_id, task_id, task_number, run_id, question, answer,
                policy_reason, corrected, correction_text, corrected_at, created_at
         FROM bot_delegated_answers
         WHERE id = ?1",
        params![id],
        map_delegated_row,
    )
    .optional()
    .map_err(StoreError::from)
}

fn query_card_by_id_local(
    conn: &Connection,
    card_id: &str,
) -> Result<Option<DecisionCardView>, StoreError> {
    conn.query_row(
        "SELECT id, scope_id, kind, status, version, payload_json, answer_json,
                answered_by, stale_reason, created_at, updated_at, expires_at, settled_at
         FROM bot_decision_cards
         WHERE id = ?1",
        params![card_id],
        map_card_row_local,
    )
    .optional()
    .map_err(StoreError::from)
}

fn map_task_row(row: &Row<'_>, environment_id: &str) -> rusqlite::Result<BotTask> {
    let criteria_raw: String = row.get(5)?;
    let acceptance_criteria: Vec<BotTaskCriterion> =
        serde_json::from_str(&criteria_raw).unwrap_or_default();
    let core_id: Option<String> = row.get(11)?;
    let address: Option<String> = row.get(12)?;
    let space_id: Option<String> = row.get(13)?;
    let active_terminal = match (core_id, address) {
        (Some(c), Some(a)) if !c.is_empty() && !a.is_empty() => Some(BotTerminalRef {
            environment_id: environment_id.to_owned(),
            core_id: c,
            address: a,
            space_id: space_id.filter(|s| !s.is_empty()),
        }),
        _ => None,
    };
    Ok(BotTask {
        id: row.get(0)?,
        bot_id: row.get(1)?,
        number: row.get(2)?,
        title: row.get(3)?,
        source: row.get(4)?,
        acceptance_criteria,
        status: row.get(6)?,
        waiting_reason: row.get(7)?,
        active_terminal,
        attempt_count: row.get(8)?,
        retry_count: row.get(9)?,
        max_retries: row.get(10)?,
        pr_url: row.get(14)?,
        pr_label: row.get(15)?,
        read: row.get::<_, i32>(16)? != 0,
        created_at: row.get(17)?,
        updated_at: row.get(18)?,
        completed_at: row.get(19)?,
    })
}

fn map_run_row(row: &Row<'_>) -> rusqlite::Result<BotRunRow> {
    Ok(BotRunRow {
        id: row.get(0)?,
        task_id: row.get(1)?,
        bot_id: row.get(2)?,
        attempt: row.get(3)?,
        status: row.get(4)?,
        core_id: row.get(5)?,
        terminal_address: row.get(6)?,
        space_id: row.get(7)?,
        worktree_path: row.get(8)?,
        repo_root: row.get(9)?,
        branch: row.get(10)?,
        command: row.get(11)?,
        started_at: row.get(12)?,
        finished_at: row.get(13)?,
        exit_summary: row.get(14)?,
        last_prompt_key: row.get(15)?,
    })
}

fn map_delegated_row(row: &Row<'_>) -> rusqlite::Result<BotDelegatedAnswer> {
    Ok(BotDelegatedAnswer {
        id: row.get(0)?,
        bot_id: row.get(1)?,
        task_id: row.get(2)?,
        task_number: row.get(3)?,
        run_id: row.get(4)?,
        question: row.get(5)?,
        answer: row.get(6)?,
        policy_reason: row.get(7)?,
        corrected: row.get::<_, i32>(8)? != 0,
        correction_text: row.get(9)?,
        corrected_at: row.get(10)?,
        created_at: row.get(11)?,
    })
}

fn map_card_row_local(row: &Row<'_>) -> rusqlite::Result<DecisionCardView> {
    let payload_raw: String = row.get(5)?;
    let payload: Value = serde_json::from_str(&payload_raw).unwrap_or(Value::Null);
    let answer_raw: Option<String> = row.get(6)?;
    let answer = answer_raw.and_then(|s| serde_json::from_str::<Value>(&s).ok());
    let task_id = payload
        .get("taskId")
        .and_then(Value::as_str)
        .map(ToOwned::to_owned);
    let task_number = payload
        .get("taskNumber")
        .and_then(Value::as_u64)
        .map(|n| n as u32);
    Ok(DecisionCardView {
        id: row.get(0)?,
        bot_id: row.get(1)?,
        task_id,
        task_number,
        kind: row.get(2)?,
        status: row.get(3)?,
        version: row.get(4)?,
        payload,
        answer,
        answered_by: row.get(7)?,
        stale_reason: row.get(8)?,
        created_at: row.get(9)?,
        updated_at: row.get(10)?,
        expires_at: row.get(11)?,
        settled_at: row.get(12)?,
    })
}

fn short_hex_12() -> String {
    let mut buf = Uuid::encode_buffer();
    let hex = Uuid::new_v4().simple().encode_lower(&mut buf);
    hex[..12].to_owned()
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;
    use crate::store::{BotStore, InsertBotRecord};

    fn seed_bot(store: &BotStore, bot_id: &str) -> BotSummary {
        store
            .insert_bot_with_opening(InsertBotRecord {
                id: bot_id.to_owned(),
                environment_id: "env-1".to_owned(),
                name: "Iris".to_owned(),
                preset: "issue-to-pr".to_owned(),
                avatar_seed: 1,
                avatar_tone: 1,
                responsibility: "Ship fixes".to_owned(),
                runtime: "local".to_owned(),
                agent_driver: "claude-code".to_owned(),
                now_ms: 1_000,
                memory_note_count: 0,
                notice_item_id: "item_n1".to_owned(),
                created_notice_text: "Created".to_owned(),
                greeting_item_id: "item_g1".to_owned(),
                opening_turn_id: "turn_0".to_owned(),
                opening_text: "Hello".to_owned(),
                opening_preview: "Hello".to_owned(),
            })
            .unwrap()
            .0
    }

    #[test]
    fn task_numbering_runs_delegation_correction_and_inbox_projection_work() {
        let dir = std::env::temp_dir().join(format!("sigo-task-store-{}", Uuid::new_v4()));
        let bot_store = BotStore::open_in_state_dir(&dir).unwrap();
        let bot = seed_bot(&bot_store, "bot_alpha00001");
        let ts = TaskStore::new(bot_store.sqlite().clone(), "env-1".to_owned());

        // Create #1 and #2
        let (t1, b1) = ts
            .create_task(CreateTaskInput {
                bot_id: bot.id.clone(),
                title: "Fix Safari click".to_owned(),
                source: "conversation".to_owned(),
                acceptance_criteria: vec![BotTaskCriterion {
                    id: "ac_1".to_owned(),
                    text: "Click works".to_owned(),
                    status: "pending".to_owned(),
                    note: None,
                }],
                status: "in_progress".to_owned(),
                max_retries: 2,
                now_ms: 2_000,
            })
            .unwrap()
            .unwrap();
        assert_eq!(t1.number, 1);
        assert_eq!(b1.in_progress_count, 1);

        let (t2, b2) = ts
            .create_task(CreateTaskInput {
                bot_id: bot.id.clone(),
                title: "Upgrade Vite".to_owned(),
                source: "conversation".to_owned(),
                acceptance_criteria: vec![],
                status: "planned".to_owned(),
                max_retries: 2,
                now_ms: 3_000,
            })
            .unwrap()
            .unwrap();
        assert_eq!(t2.number, 2);
        assert_eq!(b2.in_progress_count, 1);

        // Attach run to #1 -> durable work becomes true
        let term = BotTerminalRef {
            environment_id: "env-1".to_owned(),
            core_id: "core-1".to_owned(),
            address: "t1".to_owned(),
            space_id: None,
        };
        let (t1_running, run1, _) = ts
            .attach_spawned_run(
                InsertRunInput {
                    id: "run_001".to_owned(),
                    task_id: t1.id.clone(),
                    bot_id: bot.id.clone(),
                    attempt: 1,
                    core_id: "core-1".to_owned(),
                    terminal_address: "t1".to_owned(),
                    space_id: None,
                    worktree_path: Some("/tmp/wt".to_owned()),
                    repo_root: None,
                    branch: None,
                    command: Some("echo hi".to_owned()),
                    started_at: 2_500,
                },
                term.clone(),
            )
            .unwrap();
        assert_eq!(t1_running.attempt_count, 1);
        assert_eq!(run1.status, "running");
        assert!(bot_store.has_pending_durable_work().unwrap());

        // Record delegated answer and correct it
        let (del, _item, _) = ts
            .record_delegated_answer(
                InsertDelegatedInput {
                    bot_id: bot.id.clone(),
                    task_id: t1.id.clone(),
                    task_number: 1,
                    run_id: Some(run1.id.clone()),
                    question: "Install vitest? (y/n)".to_owned(),
                    answer: "yes".to_owned(),
                    policy_reason: "Routine".to_owned(),
                    created_at: 2_600,
                },
                1_500,
            )
            .unwrap()
            .unwrap();
        let corrected = ts
            .correct_delegated_answer(&bot.id, &del.id, "Use workspace vitest", 2_700)
            .unwrap()
            .unwrap();
        assert!(corrected.delegated_answer.corrected);
        assert_eq!(
            corrected.delegated_answer.correction_text.as_deref(),
            Some("Use workspace vitest")
        );
        let patched_item = corrected.updated_item.expect("activity item patched");
        assert!(patched_item.payload_json.contains("Use workspace vitest"));

        // Open question card on #1 -> status becomes needs_you, Inbox projects attention group
        let opened = ts
            .open_task_decision_card(
                &bot.id,
                "question",
                "run_001:q1",
                serde_json::json!({
                    "taskId": t1.id,
                    "taskNumber": 1,
                    "title": t1.title,
                    "prompt": "Safari only or both?",
                    "options": [{ "key": "1", "label": "Safari only" }],
                    "terminalRef": term,
                    "runId": run1.id,
                }),
                None,
                2_800,
            )
            .unwrap()
            .unwrap();
        assert!(opened.created);
        assert_eq!(opened.bot.needs_you_count, 1);

        let bots = bot_store.list_bots().unwrap();
        let tasks = ts.list_tasks(None).unwrap();
        let inbox = project_bot_tasks_to_inbox(&bots, &tasks, std::slice::from_ref(&opened.card));
        assert_eq!(inbox.len(), 1);
        assert_eq!(inbox[0].inbox_group, "attention");
        assert_eq!(inbox[0].task_number, 1);
        assert!(inbox[0].pending_card.is_some());

        // Cancel #1 -> pending card superseded, active run canceled, omitted from Inbox
        let canceled = ts.cancel_task(&bot.id, &t1.id, 3_500).unwrap().unwrap();
        assert_eq!(canceled.task.status, "canceled");
        assert_eq!(canceled.expired_cards.len(), 1);
        assert_eq!(canceled.expired_cards[0].status, "superseded");
        assert!(!bot_store.has_pending_durable_work().unwrap());

        bot_store.close();
        let _ = fs::remove_dir_all(&dir);
    }
}
