//! Durable SQLite WAL state-machine store for Bot turns, write-ahead tool idempotency,
//! CAS-versioned Decision cards, compaction checkpoints, CLI session cursors, and startup
//! crash recovery (see `docs/bot-durable-turn-state-machine.md`).
use super::types::{DecisionCardView, ToolExecutionResult, ToolIdempotencyRecord, TurnRecord};
use crate::approval_text::{FULL_TEXT_NOT_OPENED, approval_saw_full_text};
use crate::attachments::{MessageAttachments, card_attachments_column, read_attachments_column};
use crate::memory::changes_of_turn;
use crate::records::{BotConversationItem, BotSummary};
use crate::store::{map_item_row, query_bot_by_id, sync_bot_task_counts_tx};
use crate::turns::compaction::{CompactionMirrorRecord, ConstraintLedgerEntry};
use crate::turns::memory_tool::receipt;
use crate::turns::taint::ToolEffect;
use rusqlite::{Connection, OptionalExtension, Row, params};
use serde_json::Value;
use sigo_store::{StoreError, row_id, row_optional_id};
use sigo_types::id::{
    AttachmentId, BotId, ConversationId, ConversationItemId, DecisionCardId, OperationId,
    ToolCallId, TurnId, TurnMessageId,
};
use thiserror::Error;
use uuid::Uuid;

// ---- Transaction helpers ----

pub(crate) fn short_hex_12() -> String {
    let mut buf = Uuid::encode_buffer();
    let hex = Uuid::new_v4().simple().encode_lower(&mut buf);
    hex[..12].to_owned()
}

pub(crate) fn format_worked_duration(duration_ms: i64) -> String {
    let total_secs = u64::try_from(duration_ms / 1000).unwrap_or(0);
    if total_secs < 60 {
        format!("Worked for {}s", total_secs.max(1))
    } else {
        let mins = total_secs / 60;
        let secs = total_secs % 60;
        if secs == 0 {
            format!("Worked for {mins}m")
        } else {
            format!("Worked for {mins}m {secs}s")
        }
    }
}

/// What a turn leaves in the conversation beside its text. What it changed in the memory comes from
/// the record of those changes, because a turn that waited for its owner or was cut off has lost
/// what it held in RAM.
pub(super) fn activity_of_turn(
    conn: &Connection,
    bot_id: &BotId,
    turn_id: &TurnId,
    live: &[Value],
    duration_ms: i64,
) -> Result<Value, StoreError> {
    let changes = changes_of_turn(conn, bot_id, turn_id)?;
    let mut entries: Vec<Value> = changes.iter().map(receipt).collect();
    let others = live.iter().filter(|it| it["kind"] != "memory_receipt");
    entries.extend(others.cloned());
    Ok(serde_json::json!({
        "kind": "activity_summary",
        "turnId": turn_id,
        "label": format_worked_duration(duration_ms),
        "durationMs": duration_ms.max(0),
        "entries": entries,
    }))
}

/// Only a visible message advances the unread position, and with it the time by which the owner's
/// conversations are listed. Activity alone still updates the Bot.
pub(super) fn update_conversation_activity(
    conn: &Connection,
    bot_id: &BotId,
    conversation: &ConversationId,
    seq: u32,
    preview: Option<&str>,
    mark_read: bool,
    now: i64,
) -> Result<(), StoreError> {
    if super::machine::kind_for(conn, bot_id, conversation)?.is_outside() {
        conn.execute(
             "UPDATE bot_conversations SET last_activity_at = MAX(last_activity_at, ?1) WHERE id = ?2",
             params![now, conversation.as_str()],
        )?;
        return Ok(());
    }
    if preview.is_some() || mark_read {
        conn.execute(
            "UPDATE bot_conversations
             SET last_message_seq = ?1,
                 read_seq = CASE WHEN ?2 THEN MAX(read_seq, ?1) ELSE read_seq END,
                 last_message_preview = COALESCE(?3, last_message_preview),
                 last_activity_at = MAX(last_activity_at, ?5)
             WHERE id = ?4",
            params![seq, mark_read, preview, conversation.as_str(), now],
        )?;
    }
    conn.execute(
        "UPDATE bot_bots SET last_activity_at = MAX(last_activity_at, ?1), updated_at = ?1
         WHERE id = ?2",
        params![now, bot_id.as_str()],
    )?;
    Ok(())
}

#[expect(
    clippy::too_many_arguments,
    reason = "parameter struct waits for a second use"
)]
pub(crate) fn append_conversation_item_tx(
    conn: &Connection,
    bot_id: &BotId,
    kind: &str,
    turn_id: Option<&TurnId>,
    payload: &Value,
    created_at: i64,
    preview: Option<&str>,
    mark_read: bool,
) -> Result<(BotConversationItem, BotSummary), StoreError> {
    let item_id = ConversationItemId::try_from(format!("item_{}", short_hex_12()))
        .map_err(std::io::Error::other)?;
    append_item_with_id_tx(
        conn, bot_id, kind, turn_id, payload, created_at, preview, mark_read, &item_id,
    )
}

#[expect(
    clippy::too_many_arguments,
    reason = "the caller supplies the stable ID for a message operation"
)]
pub(super) fn append_item_with_id_tx(
    conn: &Connection,
    bot_id: &BotId,
    kind: &str,
    turn_id: Option<&TurnId>,
    payload: &Value,
    created_at: i64,
    preview: Option<&str>,
    mark_read: bool,
    item_id: &ConversationItemId,
) -> Result<(BotConversationItem, BotSummary), StoreError> {
    let conversation = match turn_id {
        Some(turn) => turn_conversation(conn, bot_id, turn)?,
        None => crate::store::main_conversation(conn, bot_id)?,
    };
    append_item_in_tx(
        conn,
        bot_id,
        &conversation,
        kind,
        turn_id,
        payload,
        created_at,
        preview,
        mark_read,
        item_id,
    )
}

/// The kind of the item that says what a result says.
const TASK_RESULT: &str = "task_result";

/// Tells the owner what the result of `task` says, where they asked for it. It belongs to no turn there, and
/// no model reads it there: an agent had a part in the words.
pub(crate) fn tell_result_tx(
    tx: &Connection,
    bot: &BotId,
    task: &sigo_types::id::TaskId,
    title: &str,
    revision: u32,
    conclusion: &str,
    now_ms: i64,
) -> Result<BotConversationItem, StoreError> {
    let asked_in = super::task_conversation(tx, bot, task)?.and_then(|it| it.asked_in);
    let conversation = match asked_in {
        Some(conversation) => conversation,
        None => crate::store::main_conversation(tx, bot)?,
    };
    let item_id = ConversationItemId::try_from(format!("item_{}", short_hex_12()))
        .map_err(std::io::Error::other)?;
    let payload = serde_json::json!({
        "kind": TASK_RESULT,
        "taskId": task,
        "title": title,
        "revision": revision,
        "text": conclusion,
    });
    let preview = crate::presets::truncate_preview(conclusion, 160);
    let (item, _) = append_item_in_tx(
        tx,
        bot,
        &conversation,
        TASK_RESULT,
        None,
        &payload,
        now_ms,
        Some(&preview),
        false,
        &item_id,
    )?;
    Ok(item)
}

#[expect(
    clippy::too_many_arguments,
    reason = "the columns of one item and where it goes"
)]
fn append_item_in_tx(
    conn: &Connection,
    bot_id: &BotId,
    conversation: &ConversationId,
    kind: &str,
    turn_id: Option<&TurnId>,
    payload: &Value,
    created_at: i64,
    preview: Option<&str>,
    mark_read: bool,
    item_id: &ConversationItemId,
) -> Result<(BotConversationItem, BotSummary), StoreError> {
    let next_seq: u32 = conn.query_row(
        "SELECT COALESCE(MAX(seq), 0) + 1 FROM bot_conversation_items WHERE conversation_id = ?1",
        params![conversation.as_str()],
        |r| r.get(0),
    )?;
    let payload_json =
        serde_json::to_string(payload).map_err(|e| StoreError::Io(std::io::Error::other(e)))?;

    conn.execute(
        "INSERT INTO bot_conversation_items (bot_id, conversation_id, seq, id, kind, turn_id, payload_json, created_at)
         VALUES (?1, ?8, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![
            bot_id.as_str(),
            next_seq,
            item_id.as_str(),
            kind,
            turn_id.map(TurnId::as_str),
            payload_json,
            created_at,
            conversation.as_str(),
        ],
    )?;

    update_conversation_activity(
        conn,
        bot_id,
        conversation,
        next_seq,
        preview,
        mark_read,
        created_at,
    )?;

    let item = conn.query_row(
        &format!(
            "SELECT {} FROM bot_conversation_items
         WHERE conversation_id = ?1 AND seq = ?2",
            crate::store::item_columns()
        ),
        params![conversation.as_str(), next_seq],
        map_item_row,
    )?;
    let bot = query_bot_by_id(conn, bot_id)?
        .ok_or_else(|| StoreError::Io(std::io::Error::other("bot missing after append")))?;
    Ok((item, bot))
}

#[expect(
    clippy::too_many_arguments,
    reason = "parameter struct waits for a second use"
)]
pub(crate) fn append_turn_message_tx(
    conn: &Connection,
    bot_id: &BotId,
    turn_id: &TurnId,
    role: &str,
    tool_name: Option<&str>,
    tool_call_id: Option<&ToolCallId>,
    content: &str,
    tainted: bool,
    created_at: i64,
) -> Result<(), StoreError> {
    let conversation = turn_conversation(conn, bot_id, turn_id)?;
    let next_seq: u32 = conn.query_row(
        "SELECT COALESCE(MAX(seq), 0) + 1 FROM bot_turn_messages WHERE conversation_id = ?1 AND turn_id = ?2",
        params![conversation.as_str(), turn_id.as_str()],
        |r| r.get(0),
    )?;
    let id = TurnMessageId::try_from(format!("tmsg_{}", short_hex_12()))
        .map_err(std::io::Error::other)?;
    conn.execute(
        "INSERT INTO bot_turn_messages (
            id, bot_id, conversation_id, turn_id, seq, role, tool_name, tool_call_id, content, tainted, created_at
         ) VALUES (?1, ?2, ?11, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
        params![
            id.as_str(),
            bot_id.as_str(),
            turn_id.as_str(),
            next_seq,
            role,
            tool_name,
            tool_call_id.map(ToolCallId::as_str),
            content,
            i32::from(tainted),
            created_at,
            conversation.as_str(),
        ],
    )?;
    Ok(())
}

/// Writes beside the newest message of `turn` what came with it.
pub(super) fn name_attachments_tx(
    conn: &Connection,
    turn_id: &TurnId,
    named: &MessageAttachments,
) -> Result<(), StoreError> {
    if *named == MessageAttachments::default() {
        return Ok(());
    }
    let ids: Vec<_> = named.ids.iter().map(AttachmentId::as_str).collect();
    conn.execute(
        "UPDATE bot_turn_messages SET attachment_ids = ?2, skipped_attachments = ?3
         WHERE turn_id = ?1
           AND seq = (SELECT MAX(seq) FROM bot_turn_messages WHERE turn_id = ?1)",
        params![
            turn_id.as_str(),
            serde_json::json!(ids).to_string(),
            serde_json::json!(named.skipped).to_string(),
        ],
    )?;
    Ok(())
}

#[expect(
    clippy::too_many_arguments,
    reason = "standalone decisions share the card and conversation transaction"
)]
pub(crate) fn open_card_tx(
    conn: &Connection,
    bot_id: &BotId,
    conversation: &ConversationId,
    kind: &str,
    intent: &str,
    payload: &Value,
    expires_at: Option<i64>,
    now: i64,
) -> Result<super::OpenDecisionCardOutcome, StoreError> {
    let (created, card) = create_or_dedupe_card_tx(
        conn,
        bot_id,
        conversation,
        kind,
        intent,
        payload,
        expires_at,
        now,
    )?;
    let card_item = if created {
        let item = serde_json::json!({"kind":"decision_card","cardId":card.id});
        Some(
            append_conversation_item_tx(
                conn,
                bot_id,
                "decision_card",
                None,
                &item,
                now,
                None,
                false,
            )?
            .0,
        )
    } else {
        None
    };
    recompute_needs_you_count_tx(conn, bot_id, now)?;
    let bot = query_bot_by_id(conn, bot_id)?
        .ok_or_else(|| StoreError::Io(std::io::Error::other("bot disappeared")))?;
    Ok(super::OpenDecisionCardOutcome {
        created,
        card,
        card_item,
        bot,
    })
}

#[expect(
    clippy::too_many_arguments,
    reason = "the card's Bot and conversation are separate"
)]
pub(crate) fn create_or_dedupe_card_tx(
    conn: &Connection,
    bot_id: &BotId,
    conversation: &ConversationId,
    kind: &str,
    intent_hash: &str,
    payload: &Value,
    expires_at: Option<i64>,
    now_ms: i64,
) -> Result<(bool, DecisionCardView), StoreError> {
    let existing = conn
        .query_row(
            &format!(
                "SELECT {} FROM bot_decision_cards
             WHERE conversation_id = ?1 AND intent_hash = ?2 AND status = 'pending'",
                card_columns()
            ),
            params![conversation.as_str(), intent_hash],
            map_card_row,
        )
        .optional()?;
    if let Some(card) = existing {
        if card.expires_at.is_some_and(|exp| now_ms >= exp) {
            super::machine::expire_card_tx(conn, bot_id, &card.id, now_ms)?;
        } else {
            return Ok((false, card));
        }
    }

    let id = DecisionCardId::try_from(format!("card_{}", short_hex_12()))
        .map_err(std::io::Error::other)?;
    let mut payload = payload.clone();
    if kind == "question" {
        if payload.is_null() {
            payload = serde_json::json!({});
        }
        let fields = payload.as_object_mut().ok_or_else(|| {
            StoreError::Io(std::io::Error::other("Question payload must be an object"))
        })?;
        fields
            .entry("answerableOn")
            .or_insert_with(|| serde_json::json!(crate::QuestionAccess::Typing));
    }
    let payload_json =
        serde_json::to_string(&payload).map_err(|e| StoreError::Io(std::io::Error::other(e)))?;
    conn.execute(
        "INSERT INTO bot_decision_cards (
            id, scope_id, conversation_id, kind, intent_hash, status, version, payload_json,
            created_at, updated_at, expires_at
         ) VALUES (?1, ?2, ?8, ?3, ?4, 'pending', 1, ?5, ?6, ?6, ?7)",
        params![
            id.as_str(),
            bot_id.as_str(),
            kind,
            intent_hash,
            payload_json,
            now_ms,
            expires_at,
            conversation.as_str()
        ],
    )?;
    let created = query_card_by_id(conn, &id)?
        .ok_or_else(|| StoreError::Io(std::io::Error::other("card missing after insert")))?;
    Ok((true, created))
}

pub(crate) fn expire_stale_turn_error_cards_tx(
    conn: &Connection,
    bot_id: &BotId,
    answered_turn_id: &TurnId,
    now_ms: i64,
) -> Result<Vec<DecisionCardView>, StoreError> {
    let cards =
        query_cards_by_conversation(conn, &turn_conversation(conn, bot_id, answered_turn_id)?)?;
    let mut expired = Vec::new();
    for card in cards {
        if card.status != "pending" || card.kind != "error" {
            continue;
        }
        let cause = card.payload.get("cause").and_then(Value::as_str);
        if !matches!(cause, Some("model" | "interrupted" | "context_full")) {
            continue;
        }
        // Another message does not make up for a wake-up that failed: its Task still waits.
        if card.turn_id.as_ref() == Some(answered_turn_id)
            || card.payload.get("retryTurnId").is_some()
        {
            continue;
        }
        let changed = conn.execute(
            "UPDATE bot_decision_cards
             SET status = 'expired', version = version + 1,
                 stale_reason = 'A newer message already went through',
                 updated_at = ?1, settled_at = ?1
             WHERE id = ?2 AND status = 'pending' AND version = ?3",
            params![now_ms, card.id.as_str(), card.version],
        )?;
        if changed == 1
            && let Some(updated) = query_card_by_id(conn, &card.id)?
        {
            expired.push(updated);
        }
    }
    Ok(expired)
}

pub(crate) fn recompute_needs_you_count_tx(
    conn: &Connection,
    bot_id: &BotId,
    now_ms: i64,
) -> Result<(), StoreError> {
    sync_bot_task_counts_tx(conn, bot_id)?;
    conn.execute(
        "UPDATE bot_bots SET updated_at = ?1 WHERE id = ?2",
        params![now_ms, bot_id.as_str()],
    )?;
    Ok(())
}

/// Reason an answer does not fit its Decision card. The text is returned to the client.
#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub(crate) enum CardAnswerError {
    #[error("{0}")]
    Invalid(&'static str),
    #[error("Unknown option key \"{0}\".")]
    UnknownOption(String),
    #[error("Unknown DecisionCard kind: {0}")]
    UnknownKind(String),
}

/// These limits match reviewFields on the device. Each checklist item is shown separately.
fn proposal_needs_full_text(payload: &Value) -> bool {
    let draft = &payload["proposal"];
    let cut = |value: &Value| {
        value
            .as_str()
            .is_none_or(|text| text.chars().count() > 600 || text.split('\n').count() > 12)
    };
    cut(&draft["description"])
        || draft["checklist"]
            .as_array()
            .is_none_or(|items| items.iter().any(cut))
}

pub(crate) fn validate_card_answer(
    kind: &str,
    payload: &Value,
    answer: &Value,
) -> Result<(), CardAnswerError> {
    let Some(obj) = answer.as_object() else {
        return Err(CardAnswerError::Invalid(
            "Decision card answer must be an object.",
        ));
    };
    match kind {
        "guardrail" => match obj.get("decision").and_then(Value::as_str) {
            Some("approve") if !approval_saw_full_text(payload, answer) => {
                Err(CardAnswerError::Invalid(FULL_TEXT_NOT_OPENED))
            }
            Some("approve" | "reject") => Ok(()),
            _ => Err(CardAnswerError::Invalid(
                "Guardrail answer decision must be 'approve' or 'reject'.",
            )),
        },
        "error" => match obj.get("decision").and_then(Value::as_str) {
            Some("retry" | "dismiss") => Ok(()),
            _ => Err(CardAnswerError::Invalid("Invalid error decision answer.")),
        },
        "question" if payload.get("proposal").is_some() => {
            if answer.pointer("/source/kind").and_then(Value::as_str) != Some("trusted_device")
                || obj.get("kind").and_then(Value::as_str) != Some("option")
            {
                return Err(CardAnswerError::Invalid(
                    "Choose Start or Don't start on a trusted device.",
                ));
            }
            match answer["optionKey"].as_str() {
                Some("start")
                    if answer["fullTextOpened"] != true && proposal_needs_full_text(payload) =>
                {
                    Err(CardAnswerError::Invalid(FULL_TEXT_NOT_OPENED))
                }
                Some("start" | "decline") => Ok(()),
                _ => Err(CardAnswerError::Invalid("Choose Start or Don't start.")),
            }
        }
        "question" => match obj.get("kind").and_then(Value::as_str) {
            Some("option") => {
                let option_key = obj.get("optionKey").and_then(Value::as_str).unwrap_or("");
                if let Some(options) = payload.get("options").and_then(Value::as_array) {
                    let valid = options
                        .iter()
                        .any(|opt| opt.get("key").and_then(Value::as_str) == Some(option_key));
                    if !valid {
                        return Err(CardAnswerError::UnknownOption(option_key.to_owned()));
                    }
                }
                Ok(())
            }
            Some("text") => {
                let text = obj
                    .get("text")
                    .and_then(Value::as_str)
                    .map_or("", str::trim);
                if text.is_empty() {
                    Err(CardAnswerError::Invalid(
                        "Question text answer must be non-empty.",
                    ))
                } else {
                    Ok(())
                }
            }
            Some("picks") => {
                let Some(questions) = payload.get("questions").and_then(Value::as_array) else {
                    return Err(CardAnswerError::Invalid(
                        "Picks do not answer every question.",
                    ));
                };
                let Some(picks) = obj.get("picks").and_then(Value::as_array) else {
                    return Err(CardAnswerError::Invalid(
                        "Picks do not answer every question.",
                    ));
                };
                if questions.is_empty() || picks.len() != questions.len() {
                    return Err(CardAnswerError::Invalid(
                        "Picks do not answer every question.",
                    ));
                }
                for (index, question) in questions.iter().enumerate() {
                    let Some(picked) = picks.get(index).and_then(Value::as_array) else {
                        return Err(CardAnswerError::Invalid(
                            "Picks do not answer every question.",
                        ));
                    };
                    let multiple = question.get("multiple").and_then(Value::as_bool) == Some(true);
                    if picked.is_empty() || (!multiple && picked.len() != 1) {
                        return Err(CardAnswerError::Invalid(
                            "Picks do not answer every question.",
                        ));
                    }
                    let valid_keys: std::collections::HashSet<&str> = question
                        .get("options")
                        .and_then(Value::as_array)
                        .map(|opts| {
                            opts.iter()
                                .filter(|o| o.get("typed").and_then(Value::as_bool) != Some(true))
                                .filter_map(|o| o.get("key").and_then(Value::as_str))
                                .collect()
                        })
                        .unwrap_or_default();
                    if !picked
                        .iter()
                        .all(|k| k.as_str().is_some_and(|s| valid_keys.contains(s)))
                    {
                        return Err(CardAnswerError::Invalid(
                            "Picks do not answer every question.",
                        ));
                    }
                }
                Ok(())
            }
            _ => Err(CardAnswerError::Invalid(
                "Question answer kind must be 'option', 'text', or 'picks'.",
            )),
        },
        "setting" => match obj.get("decision").and_then(Value::as_str) {
            Some("confirm" | "later") => Ok(()),
            _ => Err(CardAnswerError::Invalid(
                "Setting answer decision must be 'confirm' or 'later'.",
            )),
        },
        _ => Err(CardAnswerError::UnknownKind(kind.to_owned())),
    }
}

/// Turn IDs are globally unique. The current RPC addresses only owner turns.
pub(super) fn turn_conversation(
    conn: &Connection,
    bot: &BotId,
    turn: &TurnId,
) -> Result<ConversationId, StoreError> {
    Ok(conn.query_row(
        "SELECT conversation_id FROM bot_turns WHERE bot_id = ?1 AND id = ?2",
        [bot.as_str(), turn.as_str()],
        |row| row_id(row, 0),
    )?)
}

pub(crate) fn query_turn_by_id(
    conn: &Connection,
    turn_id: &TurnId,
) -> Result<Option<TurnRecord>, StoreError> {
    conn.query_row(
        "SELECT id, bot_id, operation_id, kind, status, tainted, taint_source,
                started_at, finished_at, steering_count, parked_card_id,
                parked_call_id, prompt_text, updated_at, conversation_id, reply, during_turn_id
         FROM bot_turns WHERE id = ?1",
        params![turn_id.as_str()],
        map_turn_row,
    )
    .optional()
    .map_err(StoreError::from)
}

pub(crate) fn query_turn_by_op(
    conn: &Connection,
    conversation_id: &ConversationId,
    op_id: &OperationId,
) -> Result<Option<TurnRecord>, StoreError> {
    conn.query_row(
        "SELECT id, bot_id, operation_id, kind, status, tainted, taint_source,
                started_at, finished_at, steering_count, parked_card_id,
                parked_call_id, prompt_text, updated_at, conversation_id, reply, during_turn_id
         FROM bot_turns WHERE conversation_id = ?1 AND operation_id = ?2",
        params![conversation_id.as_str(), op_id.as_str()],
        map_turn_row,
    )
    .optional()
    .map_err(StoreError::from)
}

pub(crate) fn query_tool_call(
    conn: &Connection,
    conversation_id: &ConversationId,
    call_id: &ToolCallId,
) -> Result<Option<ToolIdempotencyRecord>, StoreError> {
    conn.query_row(
        "SELECT bot_id, pi_tool_call_id, turn_id, tool_name, effect_class,
                args_json, args_hash, status, result_json, task_id,
                signal_key, card_id, tainted_at_call, updated_at
         FROM bot_tool_idempotency
         WHERE conversation_id = ?1 AND pi_tool_call_id = ?2",
        params![conversation_id.as_str(), call_id.as_str()],
        map_tool_row,
    )
    .optional()
    .map_err(StoreError::from)
}

/// The decision RPC validates the Bot and the answer against the stored card.
pub(crate) fn query_card_by_id(
    conn: &Connection,
    card_id: &DecisionCardId,
) -> Result<Option<DecisionCardView>, StoreError> {
    conn.query_row(
        &format!(
            "SELECT {} FROM bot_decision_cards WHERE id = ?1",
            card_columns()
        ),
        params![card_id.as_str()],
        map_card_row,
    )
    .optional()
    .map_err(StoreError::from)
}

pub(crate) fn query_bot_cards(
    conn: &Connection,
    bot_id: &BotId,
) -> Result<Vec<DecisionCardView>, StoreError> {
    let mut stmt = conn.prepare(&format!(
        "SELECT {} FROM bot_decision_cards WHERE scope_id = ?1 ORDER BY created_at, json_extract(payload_json, '$.proposalOrder'), id",
        card_columns()
    ))?;
    let rows = stmt.query_map([bot_id.as_str()], map_card_row)?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

pub(crate) fn query_cards_by_conversation(
    conn: &Connection,
    conversation_id: &ConversationId,
) -> Result<Vec<DecisionCardView>, StoreError> {
    let mut stmt = conn.prepare(&format!(
        "SELECT {} FROM bot_decision_cards
         WHERE conversation_id = ?1
         ORDER BY created_at, json_extract(payload_json, '$.proposalOrder'), id",
        card_columns()
    ))?;
    let rows = stmt.query_map(params![conversation_id.as_str()], map_card_row)?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r?);
    }
    Ok(out)
}

pub(crate) fn query_compaction_mirror(
    conn: &Connection,
    conversation_id: &ConversationId,
) -> Result<Option<CompactionMirrorRecord>, StoreError> {
    let mut mirror = conn
        .query_row(
            "SELECT bot_id, compaction_epoch, summary, constraints_json,
                compacted_through_seq, tainted, updated_at
         FROM bot_compaction_mirror
         WHERE conversation_id = ?1",
            params![conversation_id.as_str()],
            |r| {
                let constraints_raw: String = r.get(3)?;
                let constraints: Vec<ConstraintLedgerEntry> =
                    serde_json::from_str(&constraints_raw).unwrap_or_default();
                Ok(CompactionMirrorRecord {
                    bot_id: row_id(r, 0)?,
                    compaction_epoch: r.get(1)?,
                    summary: r.get(2)?,
                    constraints,
                    compacted_through_seq: r.get(4)?,
                    tainted: r.get::<_, i32>(5)? != 0,
                    updated_at: r.get(6)?,
                })
            },
        )
        .optional()?;
    // Earlier checkpoints stripped directive prefixes and accepted non-owner messages.
    // Rebuild their deterministic ledger from the append-only history on first use.
    if let Some(record) = &mut mirror
        && record
            .constraints
            .iter()
            .any(|entry| !entry.id.as_str().starts_with("owner_constraint_"))
    {
        use crate::turns::compaction::{
            extract_constraint_candidates, owner_text, verify_constraint_candidates,
        };
        record.constraints.clear();
        if super::machine::kind_for(conn, &record.bot_id, conversation_id)?.owner_talks() {
            let mut stmt = conn.prepare(
                "SELECT payload_json FROM bot_conversation_items
                WHERE conversation_id=?1 AND seq<=?2 AND kind='user_message'",
            )?;
            let rows = stmt.query_map(
                params![conversation_id.as_str(), record.compacted_through_seq],
                |row| row.get::<_, String>(0),
            )?;
            let mut messages = Vec::new();
            for row in rows {
                if let Ok(payload) = serde_json::from_str(&row?)
                    && let Some(text) = owner_text(&payload)
                {
                    messages.push(text.to_owned());
                }
            }
            let owner: Vec<_> = messages.iter().map(String::as_str).collect();
            let candidates: Vec<_> = owner
                .iter()
                .flat_map(|text| extract_constraint_candidates(text))
                .collect();
            record.constraints =
                verify_constraint_candidates(&candidates, &owner, record.updated_at, &[]);
        }
    }
    Ok(mirror)
}

pub(crate) fn map_turn_row(row: &Row<'_>) -> rusqlite::Result<TurnRecord> {
    Ok(TurnRecord {
        id: row_id(row, 0)?,
        bot_id: row_id(row, 1)?,
        conversation_id: row_id(row, 14)?,
        operation_id: row_id(row, 2)?,
        kind: row.get(3)?,
        status: row.get(4)?,
        tainted: row.get::<_, i32>(5)? != 0,
        taint_source: row.get(6)?,
        started_at: row.get(7)?,
        finished_at: row.get(8)?,
        steering_count: row.get(9)?,
        parked_card_id: row_optional_id(row, 10)?,
        parked_call_id: row_optional_id(row, 11)?,
        prompt_text: row.get(12)?,
        updated_at: row.get(13)?,
        reply: row.get(15)?,
        during_turn_id: row_optional_id(row, 16)?,
    })
}

pub(crate) fn map_tool_row(row: &Row<'_>) -> rusqlite::Result<ToolIdempotencyRecord> {
    let effect_raw: String = row.get(4)?;
    let result_raw: Option<String> = row.get(8)?;
    let result = result_raw.and_then(|raw| serde_json::from_str::<ToolExecutionResult>(&raw).ok());
    Ok(ToolIdempotencyRecord {
        bot_id: row_id(row, 0)?,
        pi_tool_call_id: row_id(row, 1)?,
        turn_id: row_id(row, 2)?,
        tool_name: row.get(3)?,
        effect_class: ToolEffect::from_str_lossy(&effect_raw),
        args_json: row.get(5)?,
        args_hash: row.get(6)?,
        status: row.get(7)?,
        result,
        task_id: row_optional_id(row, 9)?,
        signal_key: row.get(10)?,
        card_id: row_optional_id(row, 11)?,
        tainted_at_call: row.get::<_, i32>(12)? != 0,
        updated_at: row.get(13)?,
    })
}

/// What [`map_card_row`] reads, in a query over `bot_decision_cards`.
pub(crate) fn card_columns() -> String {
    format!(
        "id, scope_id, kind, status, version, payload_json, answer_json, answered_by, stale_reason,
         created_at, updated_at, expires_at, settled_at, conversation_id, {},
         EXISTS (SELECT 1 FROM bot_conversations c
                 WHERE c.id = bot_decision_cards.conversation_id AND c.scope = 'task')",
        card_attachments_column()
    )
}

pub(crate) fn map_card_row(row: &Row<'_>) -> rusqlite::Result<DecisionCardView> {
    let payload_raw: String = row.get(5)?;
    let mut payload: Value = serde_json::from_str(&payload_raw).unwrap_or(Value::Null);
    let status: String = row.get(3)?;
    // An answered card is one line, so its approval text stays out of every later snapshot.
    if status == "answered"
        && let Some(card) = payload.as_object_mut()
    {
        card.remove("fields");
    }
    let answer_raw: Option<String> = row.get(6)?;
    let answer = answer_raw.and_then(|s| serde_json::from_str::<Value>(&s).ok());
    let task_id = payload
        .get("taskId")
        .and_then(Value::as_str)
        .map(sigo_types::id::TaskId::try_from)
        .transpose()
        .map_err(|err| {
            rusqlite::Error::FromSqlConversionFailure(5, rusqlite::types::Type::Text, Box::new(err))
        })?;
    let task_number = payload
        .get("taskNumber")
        .and_then(Value::as_u64)
        .and_then(|n| u32::try_from(n).ok());
    let origin = payload
        .as_object_mut()
        .and_then(|fields| fields.remove("origin"))
        .map(serde_json::from_value)
        .transpose()
        .map_err(|err| {
            rusqlite::Error::FromSqlConversionFailure(5, rusqlite::types::Type::Text, Box::new(err))
        })?;
    let turn_id = payload
        .as_object_mut()
        .and_then(|fields| fields.remove("turnId"))
        .map(serde_json::from_value)
        .transpose()
        .map_err(|err| {
            rusqlite::Error::FromSqlConversionFailure(5, rusqlite::types::Type::Text, Box::new(err))
        })?;
    Ok(DecisionCardView {
        origin,
        turn_id,
        id: row_id(row, 0)?,
        bot_id: row_id(row, 1)?,
        conversation_id: row_id(row, 13)?,
        task_id,
        task_number,
        kind: row.get(2)?,
        status,
        version: row.get(4)?,
        payload,
        answer,
        answered_by: row.get(7)?,
        stale_reason: row.get(8)?,
        created_at: row.get(9)?,
        updated_at: row.get(10)?,
        expires_at: row.get(11)?,
        settled_at: row.get(12)?,
        attachments: read_attachments_column(&row.get::<_, String>(14)?)?,
        in_task_conversation: row.get(15)?,
    })
}
