use super::{
    BotConversationItem, BotDelegatedAnswer, BotGuardrailRule, BotSummary, BotTask,
    CancelTaskOutcome, CorrectDelegatedOutcome, CreateTaskInput, DecisionCardView,
    InsertDelegatedInput, OpenTaskCardOutcome, OptionalExtension, StoreError, TaskPatch, TaskStore,
    Value, append_item_tx, compute_intent_hash, create_or_dedupe_task_card_tx,
    format_worked_duration, invalidate_task_pending_cards_tx, map_delegated_row, map_task_row,
    params, patch_delegated_in_activity_items_tx, query_bot_by_id, query_delegated_by_id,
    query_task_by_id, short_hex_12, sync_bot_task_counts_tx, truncate_preview, update_task_tx,
};
use sigo_types::id::{BotId, DelegatedAnswerId, RunId, TaskId, TurnId};
use sigo_types::patch::Patch;

impl TaskStore {
    pub async fn list_tasks(&self, bot_id: Option<&BotId>) -> Result<Vec<BotTask>, StoreError> {
        let bot_id = bot_id.map(ToOwned::to_owned);
        let env_id = self.environment_id.clone();
        self.sqlite
            .read_async(move |conn| {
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
                    let rows =
                        stmt.query_map(params![bid.as_str()], |r| map_task_row(r, &env_id))?;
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
            .await
    }

    pub async fn get_task(&self, task_id: &TaskId) -> Result<Option<BotTask>, StoreError> {
        let task_id = task_id.to_owned();
        let env_id = self.environment_id.clone();
        self.sqlite
            .read_async(move |conn| query_task_by_id(conn, &task_id, &env_id))
            .await
    }

    pub async fn create_task(
        &self,
        input: CreateTaskInput,
    ) -> Result<Option<(BotTask, BotSummary)>, StoreError> {
        let env_id = self.environment_id.clone();
        self.sqlite.write_async(move |conn| {
            let tx = conn.transaction()?;
            let next_num: Option<u32> = tx
                .query_row(
                    "SELECT next_task_number FROM bot_bots WHERE id = ?1",
                    params![input.bot_id.as_str()],
                    |r| r.get(0),
                )
                .optional()?;
            let Some(raw_num) = next_num else {
                return Ok(None);
            };
            let number = raw_num.max(1);
            tx.execute(
                "UPDATE bot_bots SET next_task_number = ?1, updated_at = ?2 WHERE id = ?3",
                params![number + 1, input.now_ms, input.bot_id.as_str()],
            )?;
            let task_id: TaskId = format!("task_{}", short_hex_12()).parse().map_err(std::io::Error::other)?;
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
                    task_id.as_str(),
                    input.bot_id.as_str(),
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
        }).await
    }

    pub async fn update_task(
        &self,
        task_id: &TaskId,
        patch: TaskPatch,
    ) -> Result<Option<(BotTask, BotSummary)>, StoreError> {
        let task_id = task_id.to_owned();
        let env_id = self.environment_id.clone();
        self.sqlite
            .write_async(move |conn| {
                let tx = conn.transaction()?;
                let Some(updated) = update_task_tx(&tx, &task_id, &patch, &env_id)? else {
                    return Ok(None);
                };
                let bot = query_bot_by_id(&tx, &updated.bot_id)?
                    .ok_or_else(|| StoreError::Io(std::io::Error::other("bot missing")))?;
                tx.commit()?;
                Ok(Some((updated, bot)))
            })
            .await
    }

    /// Atomically cancels a task, marks its active runs canceled, and supersedes its pending cards.
    pub async fn cancel_task(
        &self,
        bot_id: &BotId,
        task_id: &TaskId,
        now_ms: i64,
    ) -> Result<Option<CancelTaskOutcome>, StoreError> {
        let bot_id = bot_id.to_owned();
        let task_id = task_id.to_owned();
        let env_id = self.environment_id.clone();
        self.sqlite
            .write_async(move |conn| {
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
                    params![now_ms, task_id.as_str()],
                )?;
                let stale_reason =
                    format!("Expired · task #{} was canceled by you", existing.number);
                let expired_cards = invalidate_task_pending_cards_tx(
                    &tx,
                    &bot_id,
                    &task_id,
                    &stale_reason,
                    now_ms,
                )?;
                let patch = TaskPatch {
                    status: Some("canceled".to_owned()),
                    waiting_reason: Patch::Set(None),
                    completed_at: Patch::Set(Some(now_ms)),
                    updated_at: now_ms,
                    ..Default::default()
                };
                let task = update_task_tx(&tx, &task_id, &patch, &env_id)?.ok_or_else(|| {
                    StoreError::Io(std::io::Error::other("task missing on cancel"))
                })?;
                let bot = query_bot_by_id(&tx, &bot_id)?
                    .ok_or_else(|| StoreError::Io(std::io::Error::other("bot missing")))?;
                tx.commit()?;
                Ok(Some(CancelTaskOutcome {
                    task,
                    bot,
                    expired_cards,
                }))
            })
            .await
    }

    /// Inserts a delegated answer record and appends its collapsed `activity_summary` item.
    pub async fn record_delegated_answer(
        &self,
        input: InsertDelegatedInput,
        duration_ms: i64,
    ) -> Result<Option<(BotDelegatedAnswer, BotConversationItem, BotSummary)>, StoreError> {
        self.sqlite
            .write_async(move |conn| {
                let tx = conn.transaction()?;
                if query_bot_by_id(&tx, &input.bot_id)?.is_none() {
                    return Ok(None);
                }
                let del_id: DelegatedAnswerId = format!("del_{}", short_hex_12())
                    .parse()
                    .map_err(std::io::Error::other)?;
                tx.execute(
                    "INSERT INTO bot_delegated_answers (
                    id, bot_id, task_id, task_number, run_id, question, answer, policy_reason,
                    corrected, correction_text, corrected_at, created_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 0, NULL, NULL, ?9)",
                    params![
                        del_id.as_str(),
                        input.bot_id.as_str(),
                        input.task_id.as_str(),
                        input.task_number,
                        input.run_id.as_ref().map(RunId::as_str),
                        input.question,
                        input.answer,
                        input.policy_reason,
                        input.created_at,
                    ],
                )?;
                let delegated = query_delegated_by_id(&tx, &del_id)?
                    .ok_or_else(|| StoreError::Io(std::io::Error::other("delegated missing")))?;

                let turn_id: TurnId = format!(
                    "run_{}",
                    input
                        .run_id
                        .as_ref()
                        .map_or(input.task_id.as_str(), |id| id.as_str())
                )
                .parse()
                .map_err(std::io::Error::other)?;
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
            .await
    }

    /// Appends a standalone `activity_summary` item with a single activity entry (e.g. `task_event`).
    pub async fn append_activity_entry(
        &self,
        bot_id: &BotId,
        turn_id: &TurnId,
        entry: Value,
        duration_ms: i64,
        now_ms: i64,
    ) -> Result<Option<(BotConversationItem, BotSummary)>, StoreError> {
        let bot_id = bot_id.to_owned();
        let turn_id = turn_id.to_owned();
        self.sqlite
            .write_async(move |conn| {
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
            .await
    }

    pub async fn list_delegated_answers(
        &self,
        bot_id: &BotId,
    ) -> Result<Vec<BotDelegatedAnswer>, StoreError> {
        let bot_id = bot_id.to_owned();
        self.sqlite
            .read_async(move |conn| {
                let mut stmt = conn.prepare(
                    "SELECT id, bot_id, task_id, task_number, run_id, question, answer,
                        policy_reason, corrected, correction_text, corrected_at, created_at
                 FROM bot_delegated_answers
                 WHERE bot_id = ?1
                 ORDER BY created_at DESC",
                )?;
                let rows = stmt.query_map(params![bot_id.as_str()], map_delegated_row)?;
                rows.collect::<Result<Vec<_>, _>>()
                    .map_err(StoreError::from)
            })
            .await
    }

    pub async fn get_delegated_answer(
        &self,
        delegated_answer_id: &DelegatedAnswerId,
    ) -> Result<Option<BotDelegatedAnswer>, StoreError> {
        let id = delegated_answer_id.to_owned();
        self.sqlite
            .read_async(move |conn| query_delegated_by_id(conn, &id))
            .await
    }

    /// Marks a delegated answer corrected and patches its embedded `activity_summary` item.
    pub async fn correct_delegated_answer(
        &self,
        bot_id: &BotId,
        delegated_answer_id: &DelegatedAnswerId,
        correction_text: &str,
        now_ms: i64,
    ) -> Result<Option<CorrectDelegatedOutcome>, StoreError> {
        let bot_id = bot_id.to_owned();
        let delegated_answer_id = delegated_answer_id.to_owned();
        let correction_text = correction_text.to_owned();
        self.sqlite
            .write_async(move |conn| {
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
                    params![correction_text, now_ms, delegated_answer_id.as_str()],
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
            .await
    }

    /// Updates a Bot's `autonomy_level` and/or `guardrails_json`.
    pub async fn update_bot_policy(
        &self,
        bot_id: &BotId,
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
        self.sqlite
            .write_async(move |conn| {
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
                    params![autonomy_level, guardrails_json, now_ms, bot_id.as_str()],
                )?;
                let bot = query_bot_by_id(&tx, &bot_id)?;
                tx.commit()?;
                Ok(bot)
            })
            .await
    }

    /// Opens (or dedupes) a task-linked DecisionCard (`question`, `guardrail`, `error`, `delivery`),
    /// transitions its task to `needs_you`, appends a `decision_card` conversation item, and
    /// recomputes Bot task counts atomically.
    pub async fn open_task_decision_card(
        &self,
        bot_id: &BotId,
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

        self.sqlite
            .write_async(move |conn| {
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
                        .and_then(|n| u32::try_from(n).ok());
                    if let Some(ref tid) = task_id {
                        updated_task = update_task_tx(
                            &tx,
                            &tid.parse().map_err(std::io::Error::other)?,
                            &TaskPatch {
                                status: Some("needs_you".to_owned()),
                                waiting_reason: Patch::Set(None),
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
            .await
    }

    /// Appends a quoted reply `user_message` item for a DecisionCard without starting a brain turn.
    pub async fn append_decision_reply_item(
        &self,
        bot_id: &BotId,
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
        self.sqlite
            .write_async(move |conn| {
                let tx = conn.transaction()?;
                if query_bot_by_id(&tx, &bot_id)?.is_none() {
                    return Ok(None);
                }
                let turn_id: TurnId = format!("turn_{}", short_hex_12())
                    .parse()
                    .map_err(std::io::Error::other)?;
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
            .await
    }
}
