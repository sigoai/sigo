use super::{
    BotConversationItem, BotDelegatedAnswer, BotGuardrailRule, BotSummary, BotTask,
    CancelTaskOutcome, CorrectDelegatedOutcome, DecisionCardView, StoreError, TaskPatch, TaskStore,
    Value, append_item_tx, invalidate_task_pending_cards_tx, map_delegated_row, map_task_row,
    params, patch_delegated_in_activity_items_tx, query_bot_by_id, query_delegated_by_id,
    query_task_by_id, short_hex_12, truncate_preview, update_task_tx,
};
use sigo_types::patch::Patch;

impl TaskStore {
    pub fn list_tasks(&self, bot_id: Option<&str>) -> Result<Vec<BotTask>, StoreError> {
        let bot_id = bot_id.map(ToOwned::to_owned);
        let env_id = self.environment_id.clone();
        self.sqlite.read(move |conn| {
            if let Some(ref bid) = bot_id {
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
            } else {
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
                waiting_reason: Patch::Set(None),
                completed_at: Patch::Set(Some(now_ms)),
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
