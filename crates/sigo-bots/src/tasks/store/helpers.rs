use super::{
    BotConversationItem, BotDelegatedAnswer, BotInboxAvatar, BotRunRow, BotSummary, BotTask,
    BotTaskCriterion, BotTaskInboxEntry, BotTerminalRef, Connection, DecisionCardView, HashMap,
    OptionalExtension, Row, StoreError, TaskPatch, Uuid, Value, map_item_row, params,
    query_bot_by_id,
};
use sigo_store::{row_id, row_optional_id};
use sigo_types::id::{
    BotId, ConversationItemId, CoreId, DecisionCardId, DelegatedAnswerId, EnvironmentId, RunId,
    SpaceId, TaskId, TurnId,
};
use sigo_types::patch::Patch;

/// Projects active BotTasks into single-row Inbox entries in canonical group order
/// (`attention` -> `active` -> `done`), matching `projectBotTasksToInbox` in `@sigo/bots/contract`.
pub(crate) fn project_bot_tasks_to_inbox(
    bots: &[BotSummary],
    tasks: &[BotTask],
    pending_cards: &[DecisionCardView],
) -> Vec<BotTaskInboxEntry> {
    let bot_by_id: HashMap<&str, &BotSummary> =
        bots.iter().map(|bot| (bot.id.as_str(), bot)).collect();
    let mut card_by_task_id: HashMap<&TaskId, &DecisionCardView> = HashMap::new();
    for card in pending_cards {
        if card.status == "pending"
            && let Some(ref tid) = card.task_id
        {
            card_by_task_id.entry(tid).or_insert(card);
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
        let Ok(environment_id) = bot.environment_id.parse() else {
            continue;
        };
        let avatar = bot.avatar.as_ref();
        let pending_card = card_by_task_id.get(&task.id).copied().cloned();
        let since = pending_card
            .as_ref()
            .map_or(task.updated_at, |card| card.created_at);
        entries.push(BotTaskInboxEntry {
            kind: "bot_task".to_owned(),
            environment_id,
            bot_id: task.bot_id.clone(),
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

pub(crate) fn bot_task_inbox_group(status: &str, read: bool) -> Option<&'static str> {
    match status {
        "needs_you" => Some("attention"),
        "in_progress" | "waiting" => Some("active"),
        "done" => (!read).then_some("done"),
        _ => None,
    }
}

pub(crate) fn inbox_group_order(group: &str) -> u8 {
    match group {
        "attention" => 0,
        "active" => 1,
        "done" => 2,
        _ => 3,
    }
}

/// Recomputes `bot_bots.needs_you_count` and `in_progress_count` inside an existing transaction.
pub(crate) fn sync_bot_task_counts_tx(conn: &Connection, bot_id: &BotId) -> Result<(), StoreError> {
    let task_needs: u32 = conn
        .query_row(
            "SELECT COUNT(*) FROM bot_tasks WHERE bot_id = ?1 AND status = 'needs_you'",
            params![bot_id.as_str()],
            |r| r.get(0),
        )
        .unwrap_or(0);
    let card_needs: u32 = conn.query_row(
        "SELECT COUNT(*) FROM bot_decision_cards
         WHERE scope_id = ?1 AND status = 'pending' AND kind != 'setting'",
        params![bot_id.as_str()],
        |r| r.get(0),
    )?;
    let in_progress: u32 = conn
        .query_row(
            "SELECT COUNT(*) FROM bot_tasks WHERE bot_id = ?1 AND status IN ('in_progress', 'waiting')",
            params![bot_id.as_str()],
            |r| r.get(0),
        )
        .unwrap_or(0);
    let needs_you = task_needs.max(card_needs);
    conn.execute(
        "UPDATE bot_bots SET needs_you_count = ?1, in_progress_count = ?2 WHERE id = ?3",
        params![needs_you, in_progress, bot_id.as_str()],
    )?;
    Ok(())
}

/// Applies the task state transition triggered by settling a task-linked DecisionCard inside
/// the caller's CAS transaction.
pub(crate) fn apply_decision_answer_to_task_tx(
    conn: &Connection,
    environment_id: &EnvironmentId,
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
            params![now_ms, task_id.as_str()],
        )?;
        TaskPatch {
            status: Some("canceled".to_owned()),
            waiting_reason: Patch::Set(None),
            completed_at: Patch::Set(Some(now_ms)),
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
            completed_at: Patch::Set(Some(now_ms)),
            updated_at: now_ms,
            ..Default::default()
        }
    } else {
        TaskPatch {
            status: Some("in_progress".to_owned()),
            waiting_reason: Patch::Set(None),
            updated_at: now_ms,
            ..Default::default()
        }
    };

    update_task_tx(conn, task_id, &patch, environment_id)
}

pub(crate) fn update_task_tx(
    conn: &Connection,
    task_id: &TaskId,
    patch: &TaskPatch,
    environment_id: &EnvironmentId,
) -> Result<Option<BotTask>, StoreError> {
    let Some(existing) = query_task_by_id(conn, task_id, environment_id)? else {
        return Ok(None);
    };
    conn.execute(
        "UPDATE bot_tasks SET updated_at = ?1 WHERE id = ?2",
        params![patch.updated_at, task_id.as_str()],
    )?;
    if let Some(ref status) = patch.status {
        conn.execute(
            "UPDATE bot_tasks SET status = ?1 WHERE id = ?2",
            params![status, task_id.as_str()],
        )?;
    }
    if let Patch::Set(ref waiting) = patch.waiting_reason {
        conn.execute(
            "UPDATE bot_tasks SET waiting_reason = ?1 WHERE id = ?2",
            params![waiting, task_id.as_str()],
        )?;
    }
    if let Patch::Set(ref term_opt) = patch.active_terminal {
        let (core_id, address, space_id) = match term_opt {
            Some(t) => (
                Some(t.core_id.as_str()),
                Some(t.address.as_str()),
                t.space_id.as_ref(),
            ),
            None => (None, None, None),
        };
        conn.execute(
            "UPDATE bot_tasks
             SET active_core_id = ?1, active_terminal_address = ?2, active_space_id = ?3
             WHERE id = ?4",
            params![
                core_id,
                address,
                space_id.map(SpaceId::as_str),
                task_id.as_str()
            ],
        )?;
    }
    if let Some(attempt_count) = patch.attempt_count {
        conn.execute(
            "UPDATE bot_tasks SET attempt_count = ?1 WHERE id = ?2",
            params![attempt_count, task_id.as_str()],
        )?;
    }
    if let Some(retry_count) = patch.retry_count {
        conn.execute(
            "UPDATE bot_tasks SET retry_count = ?1 WHERE id = ?2",
            params![retry_count, task_id.as_str()],
        )?;
    }
    if let Some(read) = patch.read {
        conn.execute(
            "UPDATE bot_tasks SET read = ?1 WHERE id = ?2",
            params![i32::from(read), task_id.as_str()],
        )?;
    }
    if let Patch::Set(ref pr_url) = patch.pr_url {
        conn.execute(
            "UPDATE bot_tasks SET pr_url = ?1 WHERE id = ?2",
            params![pr_url, task_id.as_str()],
        )?;
    }
    if let Patch::Set(ref pr_label) = patch.pr_label {
        conn.execute(
            "UPDATE bot_tasks SET pr_label = ?1 WHERE id = ?2",
            params![pr_label, task_id.as_str()],
        )?;
    }
    if let Some(ref criteria) = patch.acceptance_criteria {
        let json = serde_json::to_string(criteria)
            .map_err(|e| StoreError::Io(std::io::Error::other(e)))?;
        conn.execute(
            "UPDATE bot_tasks SET acceptance_criteria_json = ?1 WHERE id = ?2",
            params![json, task_id.as_str()],
        )?;
    }
    if let Patch::Set(completed_at) = patch.completed_at {
        conn.execute(
            "UPDATE bot_tasks SET completed_at = ?1 WHERE id = ?2",
            params![completed_at, task_id.as_str()],
        )?;
    }

    sync_bot_task_counts_tx(conn, &existing.bot_id)?;
    query_task_by_id(conn, task_id, environment_id)
}

pub(crate) fn invalidate_task_pending_cards_tx(
    conn: &Connection,
    bot_id: &BotId,
    task_id: &TaskId,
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
        .query_map(params![bot_id.as_str()], map_card_row_local)?
        .collect::<Result<Vec<_>, _>>()?;
    drop(stmt);

    let mut expired = Vec::new();
    for card in cards {
        if card.task_id.as_ref() != Some(task_id) {
            continue;
        }
        let changed = conn.execute(
            "UPDATE bot_decision_cards
             SET status = 'superseded', version = version + 1,
                 superseded_by = ?1, stale_reason = ?1,
                 updated_at = ?2, settled_at = ?2
             WHERE id = ?3 AND status = 'pending' AND version = ?4",
            params![stale_reason, now_ms, card.id.as_str(), card.version],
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

pub(crate) fn create_or_dedupe_task_card_tx(
    conn: &Connection,
    bot_id: &BotId,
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
            params![bot_id.as_str(), intent_hash],
            map_card_row_local,
        )
        .optional()?;
    if let Some(card) = existing {
        if card.expires_at.is_some_and(|exp| now_ms >= exp) {
            conn.execute(
                "UPDATE bot_decision_cards
                 SET status = 'expired', version = version + 1, updated_at = ?1, settled_at = ?1
                 WHERE id = ?2 AND status = 'pending' AND version = ?3",
                params![now_ms, card.id.as_str(), card.version],
            )?;
        } else {
            return Ok((false, card));
        }
    }

    let id: DecisionCardId = format!("card_{}", short_hex_12())
        .parse()
        .map_err(std::io::Error::other)?;
    let payload_json =
        serde_json::to_string(payload).map_err(|e| StoreError::Io(std::io::Error::other(e)))?;
    conn.execute(
        "INSERT INTO bot_decision_cards (
            id, scope_id, kind, intent_hash, status, version, payload_json,
            created_at, updated_at, expires_at
         ) VALUES (?1, ?2, ?3, ?4, 'pending', 1, ?5, ?6, ?6, ?7)",
        params![
            id.as_str(),
            bot_id.as_str(),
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

pub(crate) fn patch_delegated_in_activity_items_tx(
    conn: &Connection,
    bot_id: &BotId,
    delegated_answer_id: &DelegatedAnswerId,
    correction_text: &str,
) -> Result<Option<BotConversationItem>, StoreError> {
    let mut stmt = conn.prepare(
        "SELECT seq, payload_json FROM bot_conversation_items
         WHERE bot_id = ?1 AND kind = 'activity_summary'
         ORDER BY seq DESC",
    )?;
    let rows: Vec<(u32, String)> = stmt
        .query_map(params![bot_id.as_str()], |r| Ok((r.get(0)?, r.get(1)?)))?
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
                        == Some(delegated_answer_id.as_str())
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
            params![updated_json, bot_id.as_str(), seq],
        )?;
        let item = conn.query_row(
            "SELECT id, bot_id, seq, kind, turn_id, payload_json, created_at
             FROM bot_conversation_items
             WHERE bot_id = ?1 AND seq = ?2",
            params![bot_id.as_str(), seq],
            map_item_row,
        )?;
        return Ok(Some(item));
    }
    Ok(None)
}

#[expect(
    clippy::too_many_arguments,
    reason = "parameter struct waits for a second use"
)]
pub(crate) fn append_item_tx(
    conn: &Connection,
    bot_id: &BotId,
    kind: &str,
    turn_id: Option<&TurnId>,
    payload: &Value,
    created_at: i64,
    preview: Option<&str>,
    mark_read: bool,
) -> Result<(BotConversationItem, BotSummary), StoreError> {
    let next_seq: u32 = conn.query_row(
        "SELECT COALESCE(MAX(seq), 0) + 1 FROM bot_conversation_items WHERE bot_id = ?1",
        params![bot_id.as_str()],
        |r| r.get(0),
    )?;
    let item_id: ConversationItemId = format!("item_{}", short_hex_12())
        .parse()
        .map_err(std::io::Error::other)?;
    let payload_json =
        serde_json::to_string(payload).map_err(|e| StoreError::Io(std::io::Error::other(e)))?;

    conn.execute(
        "INSERT INTO bot_conversation_items (bot_id, seq, id, kind, turn_id, payload_json, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![bot_id.as_str(), next_seq, item_id.as_str(), kind, turn_id.as_ref().map(|id| id.as_str()), payload_json, created_at],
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
                params![next_seq, preview_text, created_at, bot_id.as_str()],
            )?;
        } else {
            conn.execute(
                "UPDATE bot_bots
                 SET last_message_seq = ?1,
                     last_message_preview = ?2,
                     last_activity_at = MAX(last_activity_at, ?3),
                     updated_at = ?3
                 WHERE id = ?4",
                params![next_seq, preview_text, created_at, bot_id.as_str()],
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
            params![next_seq, created_at, bot_id.as_str()],
        )?;
    } else {
        conn.execute(
            "UPDATE bot_bots
             SET last_message_seq = ?1,
                 last_activity_at = MAX(last_activity_at, ?2),
                 updated_at = ?2
             WHERE id = ?3",
            params![next_seq, created_at, bot_id.as_str()],
        )?;
    }

    let item = conn.query_row(
        "SELECT id, bot_id, seq, kind, turn_id, payload_json, created_at
         FROM bot_conversation_items
         WHERE bot_id = ?1 AND seq = ?2",
        params![bot_id.as_str(), next_seq],
        map_item_row,
    )?;
    let bot = query_bot_by_id(conn, bot_id)?
        .ok_or_else(|| StoreError::Io(std::io::Error::other("bot missing after append")))?;
    Ok((item, bot))
}

pub(crate) fn query_task_by_id(
    conn: &Connection,
    task_id: &TaskId,
    environment_id: &EnvironmentId,
) -> Result<Option<BotTask>, StoreError> {
    conn.query_row(
        "SELECT id, bot_id, number, title, source, acceptance_criteria_json,
                status, waiting_reason, attempt_count, retry_count, max_retries,
                active_core_id, active_terminal_address, active_space_id,
                pr_url, pr_label, read, created_at, updated_at, completed_at
         FROM bot_tasks
         WHERE id = ?1",
        params![task_id.as_str()],
        |r| map_task_row(r, environment_id),
    )
    .optional()
    .map_err(StoreError::from)
}

pub(crate) fn query_run_by_id(
    conn: &Connection,
    run_id: &RunId,
) -> Result<Option<BotRunRow>, StoreError> {
    conn.query_row(
        "SELECT id, task_id, bot_id, attempt, status, core_id, terminal_address,
                space_id, worktree_path, repo_root, branch, command,
                started_at, finished_at, exit_summary, last_prompt_key
         FROM bot_runs
         WHERE id = ?1",
        params![run_id.as_str()],
        map_run_row,
    )
    .optional()
    .map_err(StoreError::from)
}

pub(crate) fn query_delegated_by_id(
    conn: &Connection,
    id: &DelegatedAnswerId,
) -> Result<Option<BotDelegatedAnswer>, StoreError> {
    conn.query_row(
        "SELECT id, bot_id, task_id, task_number, run_id, question, answer,
                policy_reason, corrected, correction_text, corrected_at, created_at
         FROM bot_delegated_answers
         WHERE id = ?1",
        params![id.as_str()],
        map_delegated_row,
    )
    .optional()
    .map_err(StoreError::from)
}

pub(crate) fn query_card_by_id_local(
    conn: &Connection,
    card_id: &DecisionCardId,
) -> Result<Option<DecisionCardView>, StoreError> {
    conn.query_row(
        "SELECT id, scope_id, kind, status, version, payload_json, answer_json,
                answered_by, stale_reason, created_at, updated_at, expires_at, settled_at
         FROM bot_decision_cards
         WHERE id = ?1",
        params![card_id.as_str()],
        map_card_row_local,
    )
    .optional()
    .map_err(StoreError::from)
}

pub(crate) fn map_task_row(
    row: &Row<'_>,
    environment_id: &EnvironmentId,
) -> rusqlite::Result<BotTask> {
    let criteria_raw: String = row.get(5)?;
    let acceptance_criteria: Vec<BotTaskCriterion> =
        serde_json::from_str(&criteria_raw).unwrap_or_default();
    let core_id = row_optional_id::<CoreId>(row, 11)?;
    let address: Option<String> = row.get(12)?;
    let space_id = row_optional_id::<SpaceId>(row, 13)?;
    let active_terminal = match (core_id, address) {
        (Some(c), Some(a)) if !a.is_empty() => Some(BotTerminalRef {
            environment_id: environment_id.to_owned(),
            core_id: c,
            address: a,
            space_id,
        }),
        _ => None,
    };
    Ok(BotTask {
        id: row_id::<TaskId>(row, 0)?,
        bot_id: row_id(row, 1)?,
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

pub(crate) fn map_run_row(row: &Row<'_>) -> rusqlite::Result<BotRunRow> {
    Ok(BotRunRow {
        id: row_id::<RunId>(row, 0)?,
        task_id: row_id(row, 1)?,
        bot_id: row_id(row, 2)?,
        attempt: row.get(3)?,
        status: row.get(4)?,
        core_id: row_id(row, 5)?,
        terminal_address: row.get(6)?,
        space_id: row_optional_id(row, 7)?,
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

pub(crate) fn map_delegated_row(row: &Row<'_>) -> rusqlite::Result<BotDelegatedAnswer> {
    Ok(BotDelegatedAnswer {
        id: row_id::<DelegatedAnswerId>(row, 0)?,
        bot_id: row_id(row, 1)?,
        task_id: row_id(row, 2)?,
        task_number: row.get(3)?,
        run_id: row_optional_id(row, 4)?,
        question: row.get(5)?,
        answer: row.get(6)?,
        policy_reason: row.get(7)?,
        corrected: row.get::<_, i32>(8)? != 0,
        correction_text: row.get(9)?,
        corrected_at: row.get(10)?,
        created_at: row.get(11)?,
    })
}

pub(crate) fn map_card_row_local(row: &Row<'_>) -> rusqlite::Result<DecisionCardView> {
    let payload_raw: String = row.get(5)?;
    let payload: Value = serde_json::from_str(&payload_raw).unwrap_or(Value::Null);
    let answer_raw: Option<String> = row.get(6)?;
    let answer = answer_raw.and_then(|s| serde_json::from_str::<Value>(&s).ok());
    let task_id = payload
        .get("taskId")
        .and_then(Value::as_str)
        .and_then(|id| id.parse().ok());
    let task_number = payload
        .get("taskNumber")
        .and_then(Value::as_u64)
        .and_then(|n| u32::try_from(n).ok());
    Ok(DecisionCardView {
        id: row_id::<DecisionCardId>(row, 0)?,
        bot_id: row_id(row, 1)?,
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

pub(crate) fn short_hex_12() -> String {
    let mut buf = Uuid::encode_buffer();
    let hex = Uuid::new_v4().simple().encode_lower(&mut buf);
    hex[..12].to_owned()
}
