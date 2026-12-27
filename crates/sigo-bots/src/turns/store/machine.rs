//! SQLite WAL adapter for the zero-I/O [`crate::turn_machine`] effects.
//!
//! Every [`TurnEffect`] is applied as one atomic SQLite transaction so a process crash can only
//! land between whole effects, matching the durable state machine specification.

use super::{
    StoreError, ToolIdempotencyRecord, TurnRecord, TurnStore, Value, map_tool_row, map_turn_row,
    query_compaction_mirror, recompute_needs_you_count_tx,
};
use crate::presets::truncate_preview;
use crate::store::query_bot_by_id;
use crate::turn_machine::{
    BotDurableState, CardStatus, CliCursorState, CompactionMirrorState, ConversationItemState,
    DecisionCardState, ToolCallState, ToolCallStatus, ToolExecutionResultState, TurnEffect,
    TurnError, TurnEvent, TurnMessageState, TurnOrigin, TurnProgress, TurnState, TurnStatus,
    decide_expire_card_effect, step,
};
use sigo_store::{row_id, row_optional_id};
use sigo_types::id::{BotId, DecisionCardId, TaskId, ToolCallId, TurnId};
use std::sync::Arc;

use rusqlite::{Connection, OptionalExtension, params};
use sigo_types::time::UnixMs;

fn json_string<T: serde::Serialize>(value: &T) -> Result<String, StoreError> {
    serde_json::to_string(value).map_err(|err| StoreError::Io(std::io::Error::other(err)))
}

fn turn_state_from_record(record: TurnRecord) -> TurnState {
    TurnState {
        origin: Arc::new(TurnOrigin {
            operation_id: record.operation_id,
            kind: record.kind,
            started_at: record.started_at,
            prompt_text: record.prompt_text,
        }),
        progress: TurnProgress {
            id: record.id,
            bot_id: record.bot_id,
            status: TurnStatus::from_str_lossy(&record.status),
            tainted: record.tainted,
            taint_source: record.taint_source,
            finished_at: record.finished_at,
            steering_count: record.steering_count,
            parked_card_id: record.parked_card_id,
            parked_call_id: record.parked_call_id,
            updated_at: record.updated_at,
        },
    }
}

fn tool_call_from_record(record: ToolIdempotencyRecord) -> ToolCallState {
    ToolCallState {
        bot_id: record.bot_id,
        call_id: record.pi_tool_call_id,
        turn_id: record.turn_id,
        tool_name: record.tool_name,
        effect: record.effect_class,
        args_json: record.args_json,
        args_hash: record.args_hash,
        status: ToolCallStatus::from_str_lossy(&record.status),
        result: record.result.map(|result| ToolExecutionResultState {
            text: result.text,
            is_error: result.is_error,
            details: result.details,
        }),
        task_id: record.task_id,
        signal_key: record.signal_key,
        card_id: record.card_id,
        tainted_at_call: record.tainted_at_call,
        updated_at: record.updated_at,
    }
}

fn load_cards_with_intent(
    conn: &Connection,
    bot_id: &BotId,
) -> Result<Vec<DecisionCardState>, StoreError> {
    let mut stmt = conn.prepare(
        "SELECT id, scope_id, kind, intent_hash, status, version, payload_json, answer_json,
                answered_by, superseded_by, stale_reason, created_at, updated_at, expires_at,
                settled_at
         FROM bot_decision_cards
         WHERE scope_id = ?1
         ORDER BY created_at ASC, id ASC",
    )?;
    let rows = stmt.query_map(params![bot_id.as_str()], |row| {
        let id: DecisionCardId = row_id(row, 0)?;
        let bot_id: BotId = row_id(row, 1)?;
        let kind: String = row.get(2)?;
        let intent_hash: String = row.get(3)?;
        let status: String = row.get(4)?;
        let version: u32 = row.get(5)?;
        let payload_raw: String = row.get(6)?;
        let answer_raw: Option<String> = row.get(7)?;
        Ok(DecisionCardState {
            id,
            bot_id,
            kind,
            intent_hash,
            status: CardStatus::from_str_lossy(&status),
            version,
            payload: serde_json::from_str(&payload_raw).unwrap_or(Value::Null),
            answer: answer_raw.and_then(|raw| serde_json::from_str(&raw).ok()),
            answered_by: row.get(8)?,
            superseded_by: row_optional_id(row, 9)?,
            stale_reason: row.get(10)?,
            created_at: row.get(11)?,
            updated_at: row.get(12)?,
            expires_at: row.get(13)?,
            settled_at: row.get(14)?,
        })
    })?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

fn load_mirror(
    conn: &Connection,
    bot_id: &BotId,
) -> Result<Option<CompactionMirrorState>, StoreError> {
    Ok(
        query_compaction_mirror(conn, bot_id)?.map(|record| CompactionMirrorState {
            bot_id: record.bot_id,
            compaction_epoch: record.compaction_epoch,
            summary: record.summary,
            constraints: record.constraints,
            compacted_through_seq: record.compacted_through_seq,
            tainted: record.tainted,
            updated_at: record.updated_at,
        }),
    )
}

fn load_cli_cursors(conn: &Connection, bot_id: &BotId) -> Result<Vec<CliCursorState>, StoreError> {
    let mut stmt = conn.prepare(
        "SELECT bot_id, adapter, compaction_epoch, cli_session_id, synced_message_count,
                prefix_hash, updated_at
         FROM bot_cli_cursors
         WHERE bot_id = ?1
         ORDER BY adapter ASC, compaction_epoch ASC",
    )?;
    let rows = stmt.query_map(params![bot_id.as_str()], |row| {
        Ok(CliCursorState {
            bot_id: row_id(row, 0)?,
            adapter: row.get(1)?,
            compaction_epoch: row.get(2)?,
            cli_session_id: row_id(row, 3)?,
            synced_message_count: row.get(4)?,
            prefix_hash: row.get(5)?,
            updated_at: row.get(6)?,
        })
    })?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

fn load_items(conn: &Connection, bot_id: &BotId) -> Result<Vec<ConversationItemState>, StoreError> {
    let mut stmt = conn.prepare(
        "SELECT id, bot_id, seq, kind, turn_id, payload_json, created_at
         FROM bot_conversation_items WHERE bot_id = ?1 ORDER BY seq ASC",
    )?;
    let rows = stmt.query_map(params![bot_id.as_str()], |row| {
        let payload: String = row.get(5)?;
        Ok(ConversationItemState {
            id: row_id(row, 0)?,
            bot_id: row_id(row, 1)?,
            seq: row.get(2)?,
            kind: row.get(3)?,
            turn_id: row_optional_id(row, 4)?,
            payload: serde_json::from_str(&payload).unwrap_or(Value::Null),
            created_at: row.get(6)?,
        })
    })?;
    Ok(rows.collect::<Result<_, _>>()?)
}

fn load_turn_messages(
    conn: &Connection,
    bot_id: &BotId,
) -> Result<Vec<TurnMessageState>, StoreError> {
    let mut stmt = conn.prepare(
        "SELECT id, bot_id, turn_id, seq, role, tool_name, tool_call_id, content, tainted,
                created_at
         FROM bot_turn_messages
         WHERE bot_id = ?1
         ORDER BY turn_id ASC, seq ASC",
    )?;
    let rows = stmt.query_map(params![bot_id.as_str()], |row| {
        Ok(TurnMessageState {
            id: row_id(row, 0)?,
            bot_id: row_id(row, 1)?,
            turn_id: row_id(row, 2)?,
            seq: row.get(3)?,
            role: row.get(4)?,
            tool_name: row.get(5)?,
            tool_call_id: row_optional_id(row, 6)?,
            content: row.get(7)?,
            tainted: row.get::<_, i32>(8)? != 0,
            created_at: row.get(9)?,
        })
    })?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

/// Loads one Bot's complete durable state from an open connection (for pure machine decisions).
pub(crate) fn load_bot_state_conn(
    conn: &Connection,
    bot_id: &BotId,
    computer_name: &str,
) -> Result<Option<BotDurableState>, StoreError> {
    let bot = query_bot_by_id(conn, bot_id)?;
    let Some(bot) = bot else {
        return Ok(None);
    };
    let bot_active = bot.status == "active";

    let mut stmt = conn.prepare(
        "SELECT id, bot_id, operation_id, kind, status, tainted, taint_source,
                started_at, finished_at, steering_count, parked_card_id,
                parked_call_id, prompt_text, updated_at
         FROM bot_turns WHERE bot_id = ?1 ORDER BY started_at ASC, id ASC",
    )?;
    let rows = stmt.query_map(params![bot_id.as_str()], map_turn_row)?;
    let mut turns = Vec::new();
    for row in rows {
        turns.push(turn_state_from_record(row?));
    }

    let mut stmt = conn.prepare(
        "SELECT bot_id, pi_tool_call_id, turn_id, tool_name, effect_class,
                args_json, args_hash, status, result_json, task_id,
                signal_key, card_id, tainted_at_call, updated_at
         FROM bot_tool_idempotency WHERE bot_id = ?1 ORDER BY updated_at ASC, pi_tool_call_id ASC",
    )?;
    let rows = stmt.query_map(params![bot_id.as_str()], map_tool_row)?;
    let mut tool_calls = Vec::new();
    for row in rows {
        tool_calls.push(tool_call_from_record(row?));
    }

    let cards = load_cards_with_intent(conn, bot_id)?;
    let items = load_items(conn, bot_id)?;
    let turn_messages = load_turn_messages(conn, bot_id)?;
    Ok(Some(BotDurableState {
        bot_id: bot_id.to_owned(),
        bot_name: bot.name,
        computer_name: computer_name.to_owned(),
        bot_active,
        turns,
        tool_calls,
        cards,
        compaction_mirror: load_mirror(conn, bot_id)?,
        cli_cursors: load_cli_cursors(conn, bot_id)?,
        items,
        turn_messages,
        needs_you_count: bot.needs_you_count,
    }))
}

fn insert_item_tx(
    conn: &Connection,
    item: &ConversationItemState,
    mark_read: bool,
) -> Result<(), StoreError> {
    let payload_json = json_string(&item.payload)?;
    conn.execute(
        "INSERT INTO bot_conversation_items (bot_id, seq, id, kind, turn_id, payload_json, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![
            item.bot_id.as_str(),
            item.seq,
            item.id.as_str(),
            item.kind,
            item.turn_id.as_ref().map(TurnId::as_str),
            payload_json,
            item.created_at,
        ],
    )?;
    if mark_read || item.kind == "user_message" {
        let preview_text = item
            .payload
            .get("text")
            .and_then(Value::as_str)
            .map(|text| truncate_preview(text, 160))
            .unwrap_or_default();
        conn.execute(
            "UPDATE bot_bots
             SET last_message_seq = MAX(last_message_seq, ?1),
                 read_seq = MAX(read_seq, ?1),
                 last_message_preview = ?2,
                 last_activity_at = MAX(last_activity_at, ?3),
                 updated_at = ?3
             WHERE id = ?4",
            params![
                item.seq,
                preview_text,
                item.created_at,
                item.bot_id.as_str()
            ],
        )?;
    } else {
        conn.execute(
            "UPDATE bot_bots
             SET last_activity_at = MAX(last_activity_at, ?1),
                 updated_at = ?1
             WHERE id = ?2",
            params![item.created_at, item.bot_id.as_str()],
        )?;
    }
    Ok(())
}

fn insert_turn_message_tx(conn: &Connection, message: &TurnMessageState) -> Result<(), StoreError> {
    conn.execute(
        "INSERT INTO bot_turn_messages (
            id, bot_id, turn_id, seq, role, tool_name, tool_call_id, content, tainted, created_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
        params![
            message.id.as_str(),
            message.bot_id.as_str(),
            message.turn_id.as_str(),
            message.seq,
            message.role,
            message.tool_name,
            message.tool_call_id.as_ref().map(ToolCallId::as_str),
            message.content,
            i32::from(message.tainted),
            message.created_at,
        ],
    )?;
    Ok(())
}

fn insert_turn_row_tx(conn: &Connection, turn: &TurnState) -> Result<(), StoreError> {
    conn.execute(
        "INSERT INTO bot_turns (
            id, bot_id, operation_id, kind, status, tainted, taint_source,
            started_at, finished_at, steering_count, parked_card_id, parked_call_id,
            prompt_text, updated_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)",
        params![
            turn.progress.id.as_str(),
            turn.progress.bot_id.as_str(),
            turn.origin.operation_id.as_str(),
            turn.origin.kind,
            turn.progress.status.as_str(),
            i32::from(turn.progress.tainted),
            turn.progress.taint_source,
            turn.origin.started_at,
            turn.progress.finished_at,
            turn.progress.steering_count,
            turn.progress
                .parked_card_id
                .as_ref()
                .map(DecisionCardId::as_str),
            turn.progress
                .parked_call_id
                .as_ref()
                .map(ToolCallId::as_str),
            turn.origin.prompt_text,
            turn.progress.updated_at,
        ],
    )?;
    Ok(())
}

fn update_turn_row_tx(conn: &Connection, turn: &TurnProgress) -> Result<(), StoreError> {
    conn.execute(
        "UPDATE bot_turns
         SET status = ?1,
             tainted = CASE WHEN bot_turns.tainted != 0 THEN 1 WHEN ?2 != 0 THEN 1 ELSE 0 END,
             taint_source = COALESCE(?3, taint_source),
             finished_at = ?4,
             steering_count = ?5,
             parked_card_id = ?6,
             parked_call_id = ?7,
             updated_at = ?8
         WHERE id = ?9",
        params![
            turn.status.as_str(),
            i32::from(turn.tainted),
            turn.taint_source,
            turn.finished_at,
            turn.steering_count,
            turn.parked_card_id.as_ref().map(DecisionCardId::as_str),
            turn.parked_call_id.as_ref().map(ToolCallId::as_str),
            turn.updated_at,
            turn.id.as_str(),
        ],
    )?;
    Ok(())
}

fn upsert_tool_call_tx(conn: &Connection, call: &ToolCallState) -> Result<(), StoreError> {
    let result_json = match call.result.as_ref() {
        Some(result) => Some(json_string(result)?),
        None => None,
    };
    conn.execute(
        "INSERT INTO bot_tool_idempotency (
            bot_id, pi_tool_call_id, turn_id, tool_name, effect_class,
            args_json, args_hash, status, result_json, task_id, signal_key, card_id,
            tainted_at_call, updated_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)
         ON CONFLICT (bot_id, pi_tool_call_id) DO UPDATE SET
            turn_id = excluded.turn_id,
            tool_name = excluded.tool_name,
            effect_class = excluded.effect_class,
            args_json = excluded.args_json,
            args_hash = excluded.args_hash,
            status = excluded.status,
            result_json = excluded.result_json,
            task_id = excluded.task_id,
            signal_key = excluded.signal_key,
            card_id = excluded.card_id,
            tainted_at_call = excluded.tainted_at_call,
            updated_at = excluded.updated_at",
        params![
            call.bot_id.as_str(),
            call.call_id.as_str(),
            call.turn_id.as_str(),
            call.tool_name,
            call.effect.as_str(),
            call.args_json,
            call.args_hash,
            call.status.as_str(),
            result_json,
            call.task_id.as_ref().map(TaskId::as_str),
            call.signal_key,
            call.card_id.as_ref().map(DecisionCardId::as_str),
            i32::from(call.tainted_at_call),
            call.updated_at,
        ],
    )?;
    Ok(())
}

fn insert_card_tx(conn: &Connection, card: &DecisionCardState) -> Result<(), StoreError> {
    let payload_json = json_string(&card.payload)?;
    let answer_json = match card.answer.as_ref() {
        Some(answer) => Some(json_string(answer)?),
        None => None,
    };
    conn.execute(
        "INSERT INTO bot_decision_cards (
            id, scope_id, kind, intent_hash, status, version, payload_json, answer_json,
            answered_by, superseded_by, stale_reason, created_at, updated_at, expires_at,
            settled_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)",
        params![
            card.id.as_str(),
            card.bot_id.as_str(),
            card.kind,
            card.intent_hash,
            card.status.as_str(),
            card.version,
            payload_json,
            answer_json,
            card.answered_by,
            card.superseded_by.as_ref().map(DecisionCardId::as_str),
            card.stale_reason,
            card.created_at,
            card.updated_at,
            card.expires_at,
            card.settled_at,
        ],
    )?;
    Ok(())
}

fn update_card_tx(conn: &Connection, card: &DecisionCardState) -> Result<(), StoreError> {
    let payload_json = json_string(&card.payload)?;
    let answer_json = match card.answer.as_ref() {
        Some(answer) => Some(json_string(answer)?),
        None => None,
    };
    conn.execute(
        "UPDATE bot_decision_cards
         SET status = ?1,
             version = ?2,
             payload_json = ?3,
             answer_json = ?4,
             answered_by = ?5,
             superseded_by = ?6,
             stale_reason = ?7,
             updated_at = ?8,
             expires_at = ?9,
             settled_at = ?10
         WHERE id = ?11",
        params![
            card.status.as_str(),
            card.version,
            payload_json,
            answer_json,
            card.answered_by,
            card.superseded_by.as_ref().map(DecisionCardId::as_str),
            card.stale_reason,
            card.updated_at,
            card.expires_at,
            card.settled_at,
            card.id.as_str(),
        ],
    )?;
    Ok(())
}

/// Expires a card that is overdue, and fails the turn that waits on it, as the start of the Runtime does.
pub(super) fn expire_card_tx(
    conn: &Connection,
    bot_id: &BotId,
    card_id: &DecisionCardId,
    now_ms: i64,
) -> Result<(), StoreError> {
    let Some(state) = load_bot_state_conn(conn, bot_id, "")? else {
        return Ok(());
    };
    let Some(card) = state.card(card_id) else {
        return Ok(());
    };
    apply_effect_tx(conn, &decide_expire_card_effect(&state, card, now_ms))
}

/// Applies one [`TurnEffect`] atomically inside an existing transaction/connection.
pub(crate) fn apply_effect_tx(conn: &Connection, effect: &TurnEffect) -> Result<(), StoreError> {
    match effect {
        TurnEffect::InsertUserTurn {
            turn,
            item,
            turn_message,
            steered_turn_id,
            steered_tainted,
            steered_taint_source,
            steered_at,
        } => {
            insert_turn_row_tx(conn, turn)?;
            if let Some(active_id) = steered_turn_id {
                conn.execute(
                    "UPDATE bot_turns
                     SET steering_count = steering_count + 1,
                         tainted = CASE WHEN ?1 != 0 THEN 1 ELSE tainted END,
                         taint_source = CASE WHEN ?1 != 0 AND taint_source IS NULL THEN ?2 ELSE taint_source END,
                         updated_at = ?3
                     WHERE id = ?4",
                    params![
                        i32::from(*steered_tainted),
                        steered_taint_source,
                        steered_at,
                        active_id.as_str(),
                    ],
                )?;
            }
            insert_item_tx(conn, item, true)?;
            insert_turn_message_tx(conn, turn_message)?;
        }
        TurnEffect::ParkTurn {
            card,
            card_created,
            card_item,
            tool_call,
            turn,
            now,
        } => {
            if *card_created {
                insert_card_tx(conn, card)?;
            }
            if let Some(item) = card_item {
                insert_item_tx(conn, item, false)?;
            }
            upsert_tool_call_tx(conn, tool_call)?;
            insert_turn_if_missing_update(conn, turn)?;
            recompute_needs_you_count_tx(conn, &card.bot_id, *now)?;
        }
        TurnEffect::RecordToolInFlight { tool_call } => {
            upsert_tool_call_tx(conn, tool_call)?;
        }
        TurnEffect::ExecuteTool { .. } | TurnEffect::ReplayToolResult { .. } => {}
        TurnEffect::CommitToolResult {
            tool_call,
            taint_source,
            message,
            tainted_result,
            now,
        } => {
            upsert_tool_call_tx(conn, tool_call)?;
            if *tainted_result {
                conn.execute(
                    "UPDATE bot_turns
                     SET tainted = 1, taint_source = COALESCE(?1, taint_source), updated_at = ?2
                     WHERE id = ?3",
                    params![taint_source, now, message.turn_id.as_str()],
                )?;
            }
            insert_turn_message_tx(conn, message)?;
        }
        TurnEffect::RecordToolOutcomeUnknown { tool_call, message } => {
            upsert_tool_call_tx(conn, tool_call)?;
            insert_turn_message_tx(conn, message)?;
        }
        TurnEffect::AnswerDecisionCard {
            card,
            parked_turn,
            reject_tool_call,
            tool_message,
            now,
        } => {
            update_card_tx(conn, card)?;
            if let Some(turn) = parked_turn {
                update_turn_row_tx(conn, turn)?;
            }
            if let Some(call) = reject_tool_call {
                upsert_tool_call_tx(conn, call)?;
            }
            if let Some(message) = tool_message {
                insert_turn_message_tx(conn, message)?;
            }
            recompute_needs_you_count_tx(conn, &card.bot_id, *now)?;
        }
        TurnEffect::ExpireDecisionCard {
            card,
            parked_turn,
            expired_tool_call,
            now,
        } => {
            update_card_tx(conn, card)?;
            if let Some(turn) = parked_turn {
                update_turn_row_tx(conn, turn)?;
            }
            if let Some(call) = expired_tool_call {
                upsert_tool_call_tx(conn, call)?;
            }
            recompute_needs_you_count_tx(conn, &card.bot_id, *now)?;
        }
        TurnEffect::SetTurnStatus { turn } => {
            update_turn_row_tx(conn, turn)?;
        }
        TurnEffect::CommitCompactionCheckpoint {
            record,
            active_turn,
            delete_cursors_before_epoch,
            now,
        } => {
            let constraints_json = json_string(&record.constraints)?;
            conn.execute(
                "INSERT INTO bot_compaction_mirror (
                    bot_id, compaction_epoch, summary, constraints_json,
                    compacted_through_seq, tainted, updated_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
                 ON CONFLICT (bot_id) DO UPDATE SET
                    compaction_epoch = excluded.compaction_epoch,
                    summary = excluded.summary,
                    constraints_json = excluded.constraints_json,
                    compacted_through_seq = excluded.compacted_through_seq,
                    tainted = CASE WHEN bot_compaction_mirror.tainted != 0 THEN 1 ELSE excluded.tainted END,
                    updated_at = excluded.updated_at",
                params![
                    record.bot_id.as_str(),
                    record.compaction_epoch,
                    record.summary,
                    constraints_json,
                    record.compacted_through_seq,
                    i32::from(record.tainted),
                    record.updated_at,
                ],
            )?;
            conn.execute(
                "DELETE FROM bot_cli_cursors WHERE bot_id = ?1 AND compaction_epoch < ?2",
                params![record.bot_id.as_str(), delete_cursors_before_epoch],
            )?;
            if let Some(turn) = active_turn {
                update_turn_row_tx(conn, turn)?;
            }
            let _ = now;
        }
        TurnEffect::StartCleanContext { record } => {
            // Unlike a compaction checkpoint, this one overwrites the taint latch.
            conn.execute(
                "INSERT INTO bot_compaction_mirror (
                    bot_id, compaction_epoch, summary, constraints_json,
                    compacted_through_seq, tainted, updated_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
                 ON CONFLICT (bot_id) DO UPDATE SET
                    compaction_epoch = excluded.compaction_epoch,
                    summary = excluded.summary,
                    constraints_json = excluded.constraints_json,
                    compacted_through_seq = excluded.compacted_through_seq,
                    tainted = excluded.tainted,
                    updated_at = excluded.updated_at",
                params![
                    record.bot_id.as_str(),
                    record.compaction_epoch,
                    record.summary,
                    json_string(&record.constraints)?,
                    record.compacted_through_seq,
                    i32::from(record.tainted),
                    record.updated_at,
                ],
            )?;
            conn.execute(
                "DELETE FROM bot_cli_cursors WHERE bot_id = ?1",
                params![record.bot_id.as_str()],
            )?;
        }
        TurnEffect::SettleTurnDone {
            turn,
            items,
            expired_cards,
            now,
        } => {
            update_turn_row_tx(conn, turn)?;
            for item in items {
                insert_item_tx(conn, item, false)?;
            }
            for card in expired_cards {
                update_card_tx(conn, card)?;
            }
            recompute_needs_you_count_tx(conn, &turn.bot_id, *now)?;
        }
        TurnEffect::SettleTurnAborted {
            turn,
            items,
            superseded_cards,
            now,
        } => {
            for card in superseded_cards {
                update_card_tx(conn, card)?;
            }
            update_turn_row_tx(conn, turn)?;
            for item in items {
                insert_item_tx(conn, item, false)?;
            }
            recompute_needs_you_count_tx(conn, &turn.bot_id, *now)?;
        }
        TurnEffect::SettleTurnFailed {
            turn,
            items,
            error_card,
            card_created,
            now,
        } => {
            update_turn_row_tx(conn, turn)?;
            for item in items {
                insert_item_tx(conn, item, false)?;
            }
            if *card_created && let Some(card) = error_card {
                insert_card_tx(conn, card)?;
            }
            recompute_needs_you_count_tx(conn, &turn.bot_id, *now)?;
        }
        TurnEffect::InterruptTurn {
            turn,
            uncertain_tool_calls,
            error_card,
            card_created,
            card_item,
            now,
        } => {
            update_turn_row_tx(conn, turn)?;
            for call in uncertain_tool_calls {
                upsert_tool_call_tx(conn, call)?;
            }
            if *card_created && let Some(card) = error_card {
                insert_card_tx(conn, card)?;
            }
            if let Some(item) = card_item {
                insert_item_tx(conn, item, false)?;
            }
            recompute_needs_you_count_tx(conn, &turn.bot_id, *now)?;
        }
        TurnEffect::RecomputeNeedsYou { bot_id, now } => {
            recompute_needs_you_count_tx(conn, bot_id, *now)?;
        }
    }
    Ok(())
}

fn insert_turn_if_missing_update(conn: &Connection, turn: &TurnState) -> Result<(), StoreError> {
    let exists: Option<String> = conn
        .query_row(
            "SELECT id FROM bot_turns WHERE id = ?1",
            params![turn.progress.id.as_str()],
            |row| row.get(0),
        )
        .optional()?;
    if exists.is_some() {
        update_turn_row_tx(conn, &turn.progress)
    } else {
        insert_turn_row_tx(conn, turn)
    }
}

impl TurnStore {
    /// Loads a Bot's durable state for pure state-machine decisions.
    pub async fn load_bot_durable_state(
        &self,
        bot_id: &BotId,
    ) -> Result<Option<BotDurableState>, StoreError> {
        let bot_id = bot_id.to_owned();
        self.sqlite
            .read_async(move |conn| load_bot_state_conn(conn, &bot_id, ""))
            .await
    }

    /// Runs [`TurnEvent::StartCleanContext`] in one transaction, so no turn can start between the
    /// check and the new checkpoint. Returns `None` for an unknown Bot.
    pub async fn start_clean_context(
        &self,
        bot_id: &BotId,
        now_ms: i64,
    ) -> Result<Option<Result<CompactionMirrorState, TurnError>>, StoreError> {
        let bot_id = bot_id.to_owned();
        self.sqlite
            .write_async(move |conn| {
                let tx = conn.transaction()?;
                let Some(state) = load_bot_state_conn(&tx, &bot_id, "")? else {
                    return Ok(None);
                };
                let effects = match step(state, TurnEvent::StartCleanContext, UnixMs(now_ms)) {
                    Ok((_, effects)) => effects,
                    Err(err) => return Ok(Some(Err(err))),
                };
                for effect in &effects {
                    apply_effect_tx(&tx, effect)?;
                }
                let checkpoint = load_mirror(&tx, &bot_id)?;
                tx.commit()?;
                Ok(checkpoint.map(Ok))
            })
            .await
    }

    /// Applies one [`TurnEffect`] atomically to `bots.sqlite`.
    pub async fn apply_turn_effect(&self, effect: &TurnEffect) -> Result<(), StoreError> {
        let effect = effect.clone();
        self.sqlite
            .write_async(move |conn| {
                let tx = conn.transaction()?;
                apply_effect_tx(&tx, &effect)?;
                tx.commit()?;
                Ok(())
            })
            .await
    }

    /// Persists a Coding plan CLI session cursor for the durable state machine.
    pub async fn upsert_cli_cursor_state(&self, cursor: &CliCursorState) -> Result<(), StoreError> {
        let cursor = cursor.clone();
        self.sqlite
            .write_async(move |conn| {
                conn.execute(
                    "INSERT INTO bot_cli_cursors (
                    bot_id, adapter, compaction_epoch, cli_session_id,
                    synced_message_count, prefix_hash, updated_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
                 ON CONFLICT (bot_id, adapter, compaction_epoch) DO UPDATE SET
                    cli_session_id = excluded.cli_session_id,
                    synced_message_count = excluded.synced_message_count,
                    prefix_hash = excluded.prefix_hash,
                    updated_at = excluded.updated_at",
                    params![
                        cursor.bot_id.as_str(),
                        cursor.adapter,
                        cursor.compaction_epoch,
                        cursor.cli_session_id.as_str(),
                        cursor.synced_message_count,
                        cursor.prefix_hash,
                        cursor.updated_at,
                    ],
                )?;
                Ok(())
            })
            .await
    }
}
