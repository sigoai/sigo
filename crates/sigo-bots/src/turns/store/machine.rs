//! SQLite WAL adapter for the zero-I/O [`crate::turn_machine`] effects.
//!
//! Every [`TurnEffect`] is applied as one atomic SQLite transaction so a process crash can only
//! land between whole effects, matching the durable state machine specification.

use super::{
    StoreError, ToolIdempotencyRecord, TurnRecord, TurnStore, Value, map_tool_row, map_turn_row,
    query_compaction_mirror, recompute_needs_you_count_tx,
};
use crate::presets::truncate_preview;
use crate::turn_machine::{
    BotDurableState, CardStatus, CliCursorState, CompactionMirrorState, ConversationItemState,
    ConversationKind, DecisionCardState, OutsideAccess, OwnerScope, ToolCallState, ToolCallStatus,
    ToolExecutionResultState, TurnEffect, TurnMessageState, TurnOrigin, TurnProgress, TurnState,
    TurnStatus, decide_expire_card_effect,
};
use sigo_store::{row_id, row_optional_id};
use sigo_types::BoxFuture;
use sigo_types::id::{BotId, ConversationId, DecisionCardId, TaskId, ToolCallId, TurnId};
use std::sync::Arc;

use rusqlite::{Connection, OptionalExtension, params};

fn json_string<T: serde::Serialize>(value: &T) -> Result<String, StoreError> {
    serde_json::to_string(value).map_err(|err| StoreError::Io(std::io::Error::other(err)))
}

fn turn_state_from_record(
    record: TurnRecord,
    model_retry: Option<bool>,
    routine_interruptions: u8,
) -> TurnState {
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
            model_retry,
            routine_interruptions,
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
    conversation_id: &ConversationId,
) -> Result<Vec<DecisionCardState>, StoreError> {
    let mut stmt = conn.prepare(
        "SELECT id, scope_id, kind, intent_hash, status, version, payload_json, answer_json,
                answered_by, superseded_by, stale_reason, created_at, updated_at, expires_at,
                settled_at
         FROM bot_decision_cards
         WHERE conversation_id = ?1
         ORDER BY created_at ASC, id ASC",
    )?;
    let rows = stmt.query_map(params![conversation_id.as_str()], |row| {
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

pub(super) fn load_mirror(
    conn: &Connection,
    conversation_id: &ConversationId,
) -> Result<Option<CompactionMirrorState>, StoreError> {
    Ok(
        query_compaction_mirror(conn, conversation_id)?.map(|record| CompactionMirrorState {
            conversation_id: conversation_id.clone(),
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

fn load_cli_cursors(
    conn: &Connection,
    conversation_id: &ConversationId,
) -> Result<Vec<CliCursorState>, StoreError> {
    let mut stmt = conn.prepare(
        "SELECT bot_id, adapter, compaction_epoch, cli_session_id, synced_message_count,
                prefix_hash, updated_at
         FROM bot_cli_cursors
         WHERE conversation_id = ?1
         ORDER BY adapter ASC, compaction_epoch ASC",
    )?;
    let rows = stmt.query_map(params![conversation_id.as_str()], |row| {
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

fn load_items(
    conn: &Connection,
    conversation_id: &ConversationId,
) -> Result<Vec<ConversationItemState>, StoreError> {
    let mut stmt = conn.prepare(&format!(
        "SELECT {} FROM bot_conversation_items WHERE conversation_id = ?1 ORDER BY seq ASC",
        crate::store::item_columns()
    ))?;
    let rows = stmt.query_map(params![conversation_id.as_str()], |row| {
        let payload: String = row.get(5)?;
        Ok(ConversationItemState {
            id: row_id(row, 0)?,
            bot_id: row_id(row, 1)?,
            seq: row.get(2)?,
            kind: row.get(3)?,
            turn_id: row_optional_id(row, 4)?,
            payload: serde_json::from_str(&payload).unwrap_or(Value::Null),
            attachments: crate::attachments::read_attachments_column(&row.get::<_, String>(8)?)?,
            created_at: row.get(6)?,
        })
    })?;
    Ok(rows.collect::<Result<_, _>>()?)
}

fn load_turn_messages(
    conn: &Connection,
    conversation_id: &ConversationId,
) -> Result<Vec<TurnMessageState>, StoreError> {
    let mut stmt = conn.prepare(
        "SELECT id, bot_id, turn_id, seq, role, tool_name, tool_call_id, content, tainted,
                created_at
         FROM bot_turn_messages
         WHERE conversation_id = ?1
         ORDER BY turn_id ASC, seq ASC",
    )?;
    let rows = stmt.query_map(params![conversation_id.as_str()], |row| {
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

pub(super) fn conversation_kind(
    row: &rusqlite::Row<'_>,
    column: usize,
) -> rusqlite::Result<ConversationKind> {
    match (
        row.get::<_, String>(column)?.as_str(),
        row.get::<_, Option<String>>(column + 1)?.as_deref(),
        row.get::<_, Option<String>>(column + 2)?.as_deref(),
    ) {
        ("owner", None, Some(scope)) => {
            let scope = OwnerScope::parse(scope).ok_or(rusqlite::Error::InvalidQuery)?;
            let webhook = match scope {
                OwnerScope::Routine => row.get::<_, Option<bool>>(column + 3)?,
                OwnerScope::Main | OwnerScope::Side | OwnerScope::Task => None,
            };
            Ok(webhook.map_or(ConversationKind::Owner(scope), |verified| {
                ConversationKind::Webhook { verified }
            }))
        }
        ("outside", Some("answer_only"), None) => {
            Ok(ConversationKind::Outside(OutsideAccess::AnswerOnly))
        }
        ("outside", Some("read"), None) => Ok(ConversationKind::Outside(OutsideAccess::Read)),
        _ => Err(rusqlite::Error::InvalidQuery),
    }
}

/// The kind of a conversation of the Bot, whether it has ended or not.
pub(super) fn kind_if_there(
    conn: &Connection,
    bot: &BotId,
    conversation: &ConversationId,
) -> Result<Option<ConversationKind>, StoreError> {
    Ok(conn
        .query_row(
            "SELECT kind, access_level, scope, webhook_verified FROM bot_conversations
             WHERE bot_id = ?1 AND id = ?2",
            [bot.as_str(), conversation.as_str()],
            |row| conversation_kind(row, 0),
        )
        .optional()?)
}

pub(super) fn kind_for(
    conn: &Connection,
    bot: &BotId,
    conversation: &ConversationId,
) -> Result<ConversationKind, StoreError> {
    Ok(conn.query_row(
        "SELECT kind, access_level, scope, webhook_verified FROM bot_conversations WHERE bot_id = ?1 AND id = ?2",
        [bot.as_str(), conversation.as_str()],
        |row| conversation_kind(row, 0),
    )?)
}

pub(super) fn load_main_state(
    conn: &Connection,
    bot: &BotId,
) -> Result<Option<BotDurableState>, StoreError> {
    let Some(main) = crate::store::main_conversation(conn, bot).optional()? else {
        return Ok(None);
    };
    load_conversation_state_conn(conn, &main, "")
}

/// Loads one conversation's complete durable state from an open connection (for pure machine decisions).
pub(crate) fn load_conversation_state_conn(
    conn: &Connection,
    conversation_id: &ConversationId,
    computer_name: &str,
) -> Result<Option<BotDurableState>, StoreError> {
    let conversation = conn
        .query_row(
            "SELECT b.id, b.name, b.status, b.needs_you_count, c.kind, c.access_level, c.scope, c.webhook_verified,
                    c.summary_failed_at
         FROM bot_conversations c JOIN bot_bots b ON b.id = c.bot_id
         WHERE c.id = ?1",
            [conversation_id.as_str()],
            |row| {
                let kind = conversation_kind(row, 4)?;
                Ok((
                    row_id::<BotId>(row, 0)?,
                    row.get(1)?,
                    row.get::<_, String>(2)? == "active",
                    row.get(3)?,
                    kind,
                    row.get(8)?,
                ))
            },
        )
        .optional()?;
    let Some((bot_id, bot_name, bot_active, needs_you_count, conversation_kind, summary_failed_at)) =
        conversation
    else {
        return Ok(None);
    };

    let mut stmt = conn.prepare(
        "SELECT id, bot_id, operation_id, kind, status, tainted, taint_source,
                started_at, finished_at, steering_count, parked_card_id,
                parked_call_id, prompt_text, updated_at, conversation_id, reply, during_turn_id,
                model_retry, routine_interruptions
         FROM bot_turns WHERE conversation_id = ?1 ORDER BY started_at ASC, id ASC",
    )?;
    let rows = stmt.query_map(params![conversation_id.as_str()], |row| {
        Ok(turn_state_from_record(
            map_turn_row(row)?,
            row.get(17)?,
            row.get(18)?,
        ))
    })?;
    let mut turns = Vec::new();
    for row in rows {
        turns.push(row?);
    }

    let mut stmt = conn.prepare(
        "SELECT bot_id, pi_tool_call_id, turn_id, tool_name, effect_class,
                args_json, args_hash, status, result_json, task_id,
                signal_key, card_id, tainted_at_call, updated_at
         FROM bot_tool_idempotency WHERE conversation_id = ?1 ORDER BY updated_at ASC, pi_tool_call_id ASC",
    )?;
    let rows = stmt.query_map(params![conversation_id.as_str()], map_tool_row)?;
    let mut tool_calls = Vec::new();
    for row in rows {
        tool_calls.push(tool_call_from_record(row?));
    }

    let cards = load_cards_with_intent(conn, conversation_id)?;
    let items = load_items(conn, conversation_id)?;
    let turn_messages = load_turn_messages(conn, conversation_id)?;
    Ok(Some(BotDurableState {
        conversation_id: conversation_id.clone(),
        conversation_kind,
        bot_id,
        bot_name,
        computer_name: computer_name.to_owned(),
        bot_active,
        turns,
        tool_calls,
        cards,
        compaction_mirror: load_mirror(conn, conversation_id)?,
        summary_failed_at,
        cli_cursors: load_cli_cursors(conn, conversation_id)?,
        items,
        turn_messages,
        needs_you_count,
    }))
}

fn insert_item_tx(
    conn: &Connection,
    item: &ConversationItemState,
    mark_read: bool,
) -> Result<(), StoreError> {
    let conversation = match &item.turn_id {
        Some(turn) => super::turn_conversation(conn, &item.bot_id, turn)?,
        None => crate::store::main_conversation(conn, &item.bot_id)?,
    };
    let payload_json = json_string(&item.payload)?;
    conn.execute(
        "INSERT INTO bot_conversation_items (bot_id, conversation_id, seq, id, kind, turn_id, payload_json, created_at)
         VALUES (?1, ?8, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![
            item.bot_id.as_str(),
            item.seq,
            item.id.as_str(),
            item.kind,
            item.turn_id.as_ref().map(TurnId::as_str),
            payload_json,
            item.created_at,
            conversation.as_str(),
        ],
    )?;
    let mark_read = mark_read || item.kind == "user_message";
    let preview = mark_read.then(|| {
        item.payload
            .get("text")
            .and_then(Value::as_str)
            .map(|text| truncate_preview(text, 160))
            .unwrap_or_default()
    });
    super::update_conversation_activity(
        conn,
        &item.bot_id,
        &conversation,
        item.seq,
        preview.as_deref(),
        mark_read,
        item.created_at,
    )?;
    Ok(())
}

fn insert_turn_message_tx(conn: &Connection, message: &TurnMessageState) -> Result<(), StoreError> {
    let conversation = super::turn_conversation(conn, &message.bot_id, &message.turn_id)?;
    conn.execute(
        "INSERT INTO bot_turn_messages (
            id, bot_id, conversation_id, turn_id, seq, role, tool_name, tool_call_id, content, tainted, created_at
         ) VALUES (?1, ?2, ?11, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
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
            conversation.as_str(),
        ],
    )?;
    Ok(())
}

fn insert_turn_row_tx(conn: &Connection, turn: &TurnState) -> Result<(), StoreError> {
    conn.execute(
        "INSERT INTO bot_turns (
            id, bot_id, conversation_id, operation_id, kind, status, tainted, taint_source,
            started_at, finished_at, steering_count, parked_card_id, parked_call_id,
            prompt_text, updated_at
         ) VALUES (?1, ?2, (SELECT id FROM bot_conversations WHERE bot_id = ?2 AND scope = 'main'), ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)",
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
             steering_count = MAX(steering_count, ?5),
             parked_card_id = ?6,
             parked_call_id = ?7,
             updated_at = ?8,
             model_retry = ?10, routine_interruptions = ?11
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
            turn.model_retry,
            turn.routine_interruptions,
        ],
    )?;
    Ok(())
}

fn upsert_tool_call_tx(conn: &Connection, call: &ToolCallState) -> Result<(), StoreError> {
    let conversation = super::turn_conversation(conn, &call.bot_id, &call.turn_id)?;
    let result_json = match call.result.as_ref() {
        Some(result) => Some(json_string(result)?),
        None => None,
    };
    conn.execute(
        "INSERT INTO bot_tool_idempotency (
            bot_id, conversation_id, pi_tool_call_id, turn_id, tool_name, effect_class,
            args_json, args_hash, status, result_json, task_id, signal_key, card_id,
            tainted_at_call, updated_at
         ) VALUES (?1, ?15, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)
         ON CONFLICT (conversation_id, pi_tool_call_id) DO UPDATE SET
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
            conversation.as_str(),
        ],
    )?;
    Ok(())
}

fn insert_card_tx(
    conn: &Connection,
    card: &DecisionCardState,
    turn: &TurnId,
) -> Result<(), StoreError> {
    let payload_json = json_string(&card.payload)?;
    let answer_json = match card.answer.as_ref() {
        Some(answer) => Some(json_string(answer)?),
        None => None,
    };
    conn.execute(
        "INSERT INTO bot_decision_cards (
            id, scope_id, conversation_id, kind, intent_hash, status, version, payload_json, answer_json,
            answered_by, superseded_by, stale_reason, created_at, updated_at, expires_at,
            settled_at
         ) VALUES (?1, ?2, ?16, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)",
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
            super::turn_conversation(conn,&card.bot_id,turn)?.as_str(),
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
    let Some(conversation) = super::query_card_by_id(conn, card_id)?
        .filter(|card| card.bot_id == *bot_id)
        .map(|card| card.conversation_id)
    else {
        return Ok(());
    };
    let Some(state) = load_conversation_state_conn(conn, &conversation, "")? else {
        return Ok(());
    };
    let Some(card) = state.card(card_id) else {
        return Ok(());
    };
    apply_effect_tx(conn, &decide_expire_card_effect(&state, card, now_ms))
}

fn settle_card_tx(conn: &Connection, card: &DecisionCardState, now: i64) -> Result<(), StoreError> {
    update_card_tx(conn, card)?;
    recompute_needs_you_count_tx(conn, &card.bot_id, now)
}

fn go_on_tx(
    conn: &Connection,
    turn: &TurnProgress,
    answered: Option<&(ToolCallState, TurnMessageState)>,
) -> Result<(), StoreError> {
    update_turn_row_tx(conn, turn)?;
    if let Some((call, message)) = answered {
        upsert_tool_call_tx(conn, call)?;
        insert_turn_message_tx(conn, message)?;
    }
    Ok(())
}

/// Compaction preserves existing taint and keeps cursors from the current epoch.
/// A clean start replaces the latch and discards every cursor in this conversation.
fn store_checkpoint(
    conn: &Connection,
    record: &CompactionMirrorState,
    keep_from_epoch: Option<u32>,
) -> Result<(), StoreError> {
    let conversation = &record.conversation_id;
    conn.execute(
        "INSERT INTO bot_compaction_mirror (
            bot_id, conversation_id, compaction_epoch, summary, constraints_json,
            compacted_through_seq, tainted, updated_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
         ON CONFLICT (conversation_id) DO UPDATE SET
            compaction_epoch = excluded.compaction_epoch,
            summary = excluded.summary,
            constraints_json = excluded.constraints_json,
            compacted_through_seq = excluded.compacted_through_seq,
            tainted = CASE WHEN ?9 AND bot_compaction_mirror.tainted != 0 THEN 1 ELSE excluded.tainted END,
            updated_at = excluded.updated_at",
        params![
            record.bot_id.as_str(),
            conversation.as_str(),
            record.compaction_epoch,
            record.summary,
            json_string(&record.constraints)?,
            record.compacted_through_seq,
            record.tainted,
            record.updated_at,
            keep_from_epoch.is_some(),
        ],
    )?;
    conn.execute(
        "DELETE FROM bot_cli_cursors WHERE conversation_id = ?1 AND (?2 IS NULL OR compaction_epoch < ?2)",
        params![conversation.as_str(), keep_from_epoch],
    )?;
    note_summary_failure(conn, conversation, None)
}

fn note_summary_failure(
    conn: &Connection,
    conversation: &ConversationId,
    failed_at: Option<i64>,
) -> Result<(), StoreError> {
    conn.execute(
        "UPDATE bot_conversations SET summary_failed_at = ?2 WHERE id = ?1",
        params![conversation.as_str(), failed_at],
    )?;
    Ok(())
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
                insert_card_tx(conn, card, &turn.progress.id)?;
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
            if let Some(result) = &tool_call.result {
                let (turn, call, tool) =
                    (&tool_call.turn_id, &tool_call.call_id, &tool_call.tool_name);
                super::searching::save_summary_tx(conn, turn, call, tool, &result.text, *now)?;
            }
            insert_turn_message_tx(conn, message)?;
        }
        TurnEffect::RecordToolOutcomeUnknown { tool_call, message } => {
            upsert_tool_call_tx(conn, tool_call)?;
            insert_turn_message_tx(conn, message)?;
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
        TurnEffect::AnswerDecisionCard { card, now }
        | TurnEffect::EndConnectionWait { card, now } => {
            settle_card_tx(conn, card, *now)?;
        }
        TurnEffect::GoOn { turn, answered } => go_on_tx(conn, turn, answered.as_ref())?,
        TurnEffect::SetTurnStatus { turn } => {
            update_turn_row_tx(conn, turn)?;
        }
        TurnEffect::CommitCompactionCheckpoint {
            record,
            active_turn,
            delete_cursors_before_epoch,
            ..
        } => {
            store_checkpoint(conn, record, Some(*delete_cursors_before_epoch))?;
            if let Some(turn) = active_turn {
                update_turn_row_tx(conn, turn)?;
            }
        }
        TurnEffect::RecordSummaryFailure {
            conversation_id,
            now,
        } => note_summary_failure(conn, conversation_id, Some(*now))?,
        TurnEffect::StartCleanContext { record } => store_checkpoint(conn, record, None)?,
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
                insert_card_tx(conn, card, &turn.id)?;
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
            if turn.status == TurnStatus::Failed {
                sigo_routines::fail_turn_tx(
                    conn,
                    &turn.bot_id,
                    &turn.id,
                    "The Routine was interrupted three times.",
                    "Check whether any actions completed, then choose Start now.",
                    *now,
                )?;
            }
            for call in uncertain_tool_calls {
                upsert_tool_call_tx(conn, call)?;
            }
            if *card_created && let Some(card) = error_card {
                insert_card_tx(conn, card, &turn.id)?;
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
    pub(crate) async fn routine_context(
        &self,
        conversation: &ConversationId,
    ) -> Result<String, StoreError> {
        let id = conversation.clone();
        self.sqlite.read_async(move |conn| {
            Ok(conn.query_row("SELECT routine_context FROM bot_conversations WHERE id = ?1 AND scope = 'routine'",
              [id.as_str()], |row| row.get(0))?)
        }).await
    }

    pub(crate) async fn conversation_kind(
        &self,
        bot: &BotId,
        conversation: &ConversationId,
    ) -> Result<Option<ConversationKind>, StoreError> {
        let bot = bot.clone();
        let conversation = conversation.clone();
        self.sqlite
            .read_async(move |conn| {
                Ok(conn
                    .query_row(
                        "SELECT kind, access_level, scope, webhook_verified FROM bot_conversations WHERE id = ?1 AND bot_id = ?2 AND ended = 0",
                        [conversation.as_str(), bot.as_str()],
                        |row| conversation_kind(row, 0),
                    )
                    .optional()?)
            })
            .await
    }

    /// The kind of a conversation that the Bot has, also of an Outside one that has ended. `None`
    /// only when it is not there.
    pub(crate) async fn kind_even_if_ended(
        &self,
        bot: &BotId,
        conversation: &ConversationId,
    ) -> Result<Option<ConversationKind>, StoreError> {
        let (bot, conversation) = (bot.clone(), conversation.clone());
        self.sqlite
            .read_async(move |conn| kind_if_there(conn, &bot, &conversation))
            .await
    }

    /// Loads a Bot's durable state for pure state-machine decisions.
    pub async fn load_bot_durable_state(
        &self,
        bot_id: &BotId,
    ) -> Result<Option<BotDurableState>, StoreError> {
        let bot = bot_id.clone();
        self.sqlite
            .read_async(move |conn| load_main_state(conn, &bot))
            .await
    }

    pub async fn load_conversation_state(
        &self,
        conversation: &ConversationId,
    ) -> Result<Option<BotDurableState>, StoreError> {
        let conversation = conversation.clone();
        self.sqlite
            .read_async(move |conn| load_conversation_state_conn(conn, &conversation, ""))
            .await
    }

    /// Applies one [`TurnEffect`] atomically to `bots.sqlite`.
    pub fn apply_turn_effect<'a>(
        &'a self,
        effect: &'a TurnEffect,
    ) -> BoxFuture<'a, Result<(), StoreError>> {
        Box::pin(async move {
            let effect = effect.clone();
            self.sqlite
                .write_async(move |conn| {
                    let tx = conn.transaction()?;
                    apply_effect_tx(&tx, &effect)?;
                    tx.commit()?;
                    Ok(())
                })
                .await
        })
    }

    /// Persists a Coding plan CLI session cursor for the durable state machine.
    pub async fn upsert_cli_cursor_state(&self, cursor: &CliCursorState) -> Result<(), StoreError> {
        let cursor = cursor.clone();
        self.sqlite
            .write_async(move |conn| {
                conn.execute(
                    "INSERT INTO bot_cli_cursors (
                    bot_id, conversation_id, adapter, compaction_epoch, cli_session_id,
                    synced_message_count, prefix_hash, updated_at
                 ) VALUES (?1, (SELECT id FROM bot_conversations WHERE bot_id = ?1 AND scope = 'main'), ?2, ?3, ?4, ?5, ?6, ?7)
                 ON CONFLICT (conversation_id, adapter, compaction_epoch) DO UPDATE SET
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
