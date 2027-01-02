//! The turns of the owner that no model can answer now (ADR-0133). Such a turn stays `queued`, and
//! `bot_turn_waits` says what it waits for. [`TurnStore::settle_waits`] is the one place that lets it go,
//! [`TurnStore::claim_waiting`] the one that starts it, and each is a single transaction. So a sign-in,
//! a timer and a restart that come together start it once.

use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sigo_store::{StoreError, row_id};
use sigo_types::id::{
    BotId, ConversationId, ConversationItemId, DecisionCardId, TurnId, TurnMessageId,
};

use super::helpers::{append_turn_message_tx, name_attachments_tx};
use super::{BotConversationItem, BotSummary, DecisionCardView, TurnStore, query_bot_by_id};
use crate::attachments::MessageAttachments;
use crate::records::{MessageWait, WaitReason, WaitingMessage};
use crate::store::{item_columns, map_item_row};
use crate::turns::reply::TurnReply;
use crate::turns::state_machine::CONTEXT_FULL;

/// From when the owner is asked whether a message is still wanted.
const ASKS_AFTER_MS: i64 = 6 * 60 * 60 * 1000;

/// Whether a turn may not start, over `bot_turns` under the given name: it waits for the end of a
/// reason or for the owner, or a device changes its words.
macro_rules! held {
    ($turn:literal) => {
        concat!(
            "(EXISTS (SELECT 1 FROM bot_turn_waits w WHERE w.turn_id = ",
            $turn,
            ".id AND w.state IN ('blocked', 'asks')) OR EXISTS (SELECT 1 FROM bot_turn_messages m \
             WHERE m.turn_id = ",
            $turn,
            ".id AND m.editing_until IS NOT NULL))"
        )
    };
}
pub(super) use held;

/// The turns that can wait for a model: the owner said something, and no model answers it yet. The first
/// turn of a Routine hit is of another kind, and what the owner says about it is one of these.
const OF_OWNER: &str = "bot_turns t JOIN bot_conversations c ON c.id = t.conversation_id \
     WHERE t.status = 'queued' AND t.kind = 'user' AND c.kind = 'owner' \
       AND c.ended = 0 AND t.joined IS NOT 'sent'";

/// A message of the owner that is no longer wanted. It is no `user_message`, so nothing reads it as
/// something that was said.
pub(crate) const CANCELED_MESSAGE: &str = "canceled_message";

/// What the model reads in place of the rest of its work, when it goes on after a limit.
const WENT_ON: &str = "[Message from Sigo. The owner does not see it.]\nYou were cut off here because your model could not go on. Everything above is done: the tools ran, and the owner has read what you wrote. Go on from there. Do not repeat any of it.";

/// A change of messages that no model has yet.
pub(in crate::turns) enum WaitingChange {
    /// The words are being changed, so they do not go before `until`.
    StartEdit {
        until: i64,
    },
    EndEdit,
    Edit {
        text: String,
        prompt: PreparedPrompt,
    },
    Cancel,
    UndoCancel {
        prompt: PreparedPrompt,
    },
    /// They are old, and the owner wants them answered all the same.
    StillWanted,
}

/// A message as a model reads it.
pub(in crate::turns) struct PreparedPrompt {
    pub content: String,
    pub tainted: bool,
    pub taint_source: Option<String>,
}

pub(in crate::turns) struct WaitingChanged {
    /// The items that changed, with what a turn left behind that ended with its message.
    pub items: Vec<BotConversationItem>,
    /// The cards that are over, because their message was taken back.
    pub cards: Vec<DecisionCardView>,
    pub bot: BotSummary,
}

/// When something has to be looked at again that nobody tells about.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(in crate::turns) struct NextLook {
    pub edit_ends: Option<i64>,
    /// A sign-in or an installation outside of Sigo.
    pub at_programs: bool,
}

/// What a message waited for when it was canceled: a model, or the end of another turn.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CanceledWait {
    reason: Option<Value>,
    during: Option<TurnId>,
    since: i64,
    wanted_at: i64,
}

/// A turn of the owner that did not start, with the state and the reason of its wait.
struct Unstarted {
    turn: TurnId,
    conversation: ConversationId,
    wait: Option<(String, String)>,
    wanted_at: i64,
    editing: bool,
}

fn json(reason: &WaitReason) -> Result<String, StoreError> {
    Ok(serde_json::to_string(reason).map_err(std::io::Error::other)?)
}

/// Makes a queued turn wait. What it waited since is kept over each try.
pub(super) fn wait_tx(
    conn: &Connection,
    turn: &TurnId,
    reason: &WaitReason,
    now: i64,
) -> Result<(), StoreError> {
    conn.execute(
        "INSERT INTO bot_turn_waits (turn_id, state, reason, since) VALUES (?1, 'blocked', ?2, ?3)
         ON CONFLICT (turn_id) DO UPDATE SET state = 'blocked', reason = excluded.reason",
        params![turn.as_str(), json(reason)?, now],
    )?;
    conn.execute(
        "UPDATE bot_turn_messages SET wanted_at = ?2
         WHERE turn_id = ?1 AND item_id IS NOT NULL AND wanted_at IS NULL",
        params![turn.as_str(), now],
    )?;
    Ok(())
}

/// Whether the owner is asked first whether they still want what they last wanted at `wanted_at`.
pub(super) const fn is_old(wanted_at: i64, now: i64) -> bool {
    now.saturating_sub(wanted_at) >= ASKS_AFTER_MS
}

/// Makes a queued turn ask its owner first. A turn that waited for something before says so.
pub(super) fn ask_tx(
    conn: &Connection,
    turn: &TurnId,
    reason: &WaitReason,
    since: i64,
) -> Result<(), StoreError> {
    conn.execute(
        "INSERT INTO bot_turn_waits (turn_id, state, reason, since) VALUES (?1, 'asks', ?2, ?3)
         ON CONFLICT (turn_id) DO UPDATE SET state = 'asks'",
        params![turn.as_str(), json(reason)?, since],
    )?;
    Ok(())
}

/// Names the item of the newest message of `turn`, and when its owner last said that they want it.
pub(super) fn name_item_tx(
    conn: &Connection,
    turn: &TurnId,
    item: &ConversationItemId,
    wanted_at: i64,
) -> Result<(), StoreError> {
    conn.execute(
        "UPDATE bot_turn_messages
         SET item_id = ?2, wanted_at = ?3
         WHERE turn_id = ?1 AND seq = (SELECT MAX(seq) FROM bot_turn_messages WHERE turn_id = ?1)",
        params![turn.as_str(), item.as_str(), wanted_at],
    )?;
    Ok(())
}

/// A turn that a crash cut off between its start and its first model request has done nothing, so it
/// waits again.
pub(super) fn take_back_unasked_tx(conn: &Connection, now: i64) -> Result<(), StoreError> {
    conn.execute(
        "UPDATE bot_turns SET status = 'queued', updated_at = ?1
         WHERE status IN ('running', 'compacting')
           AND id IN (SELECT turn_id FROM bot_turn_waits WHERE state = 'released')",
        [now],
    )?;
    Ok(())
}

pub(super) fn mark_asked_tx(conn: &Connection, turn: &TurnId) -> Result<(), StoreError> {
    conn.execute(
        "UPDATE bot_turn_waits SET state = 'started' WHERE turn_id = ?1",
        [turn.as_str()],
    )?;
    Ok(())
}

pub(super) fn waits_conn(
    conn: &Connection,
    conversation: &ConversationId,
) -> Result<Vec<MessageWait>, StoreError> {
    let mut stmt = conn.prepare(
        "SELECT t.id, w.reason, w.state = 'asks', w.since FROM bot_turn_waits w
         JOIN bot_turns t ON t.id = w.turn_id
         WHERE t.conversation_id = ?1 AND t.status = 'queued' AND w.state IN ('blocked', 'asks')
         ORDER BY t.rowid",
    )?;
    let rows = stmt.query_map([conversation.as_str()], |row| {
        Ok((
            row_id::<TurnId>(row, 0)?,
            row.get::<_, String>(1)?,
            row.get(2)?,
            row.get(3)?,
        ))
    })?;
    let rows: Vec<(TurnId, String, bool, i64)> = rows.collect::<rusqlite::Result<_>>()?;
    let mut waits = Vec::new();
    for (turn_id, reason, asks, since) in rows {
        let mut stmt = conn.prepare(
            "SELECT m.item_id, m.wanted_at,
                 json_extract(i.payload_json, '$.source.kind') IS 'trusted_device'
                 AND NOT EXISTS (SELECT 1 FROM bot_turn_messages later
                     WHERE later.turn_id = m.turn_id AND later.seq > m.seq AND later.role <> 'user'),
                 m.is_read
             FROM bot_turn_messages m
             JOIN bot_conversation_items i ON i.conversation_id = m.conversation_id AND i.id = m.item_id
             WHERE m.turn_id = ?1 ORDER BY i.seq",
        )?;
        let messages = stmt.query_map([turn_id.as_str()], |row| {
            let message = WaitingMessage {
                id: row_id(row, 0)?,
                can_edit: row.get::<_, bool>(2)? && !row.get::<_, bool>(3)?,
                can_cancel: !row.get::<_, bool>(3)?,
            };
            Ok((message, row.get::<_, Option<i64>>(1)?))
        })?;
        let (messages, wanted): (Vec<_>, Vec<_>) = messages
            .collect::<rusqlite::Result<Vec<_>>>()?
            .into_iter()
            .unzip();
        waits.push(MessageWait {
            turn_id,
            reason: serde_json::from_str(&reason).map_err(std::io::Error::other)?,
            asks,
            since: wanted.into_iter().flatten().min().unwrap_or(since),
            messages,
        });
    }
    Ok(waits)
}

/// A message in a turn that did not start.
struct Waiting {
    message: TurnMessageId,
    turn: TurnId,
    taken: bool,
    /// It came while the turn worked, and its model has it.
    is_read: bool,
}

fn find_waiting(
    conn: &Connection,
    bot: &BotId,
    conversation: &ConversationId,
    item: &ConversationItemId,
) -> Result<Option<Waiting>, StoreError> {
    Ok(conn
        .query_row(
            "SELECT m.id, m.turn_id, EXISTS (SELECT 1 FROM bot_turn_messages later
                 WHERE later.turn_id = m.turn_id AND later.seq > m.seq AND later.role <> 'user'),
                 m.is_read
             FROM bot_turn_messages m JOIN bot_turns t ON t.id = m.turn_id
             WHERE m.conversation_id = ?2 AND m.item_id = ?1 AND t.bot_id = ?3
               AND t.status = 'queued' AND t.kind = 'user' AND t.joined IS NOT 'sent'",
            [item.as_str(), conversation.as_str(), bot.as_str()],
            |row| {
                Ok(Waiting {
                    message: row_id(row, 0)?,
                    turn: row_id(row, 1)?,
                    taken: row.get(2)?,
                    is_read: row.get(3)?,
                })
            },
        )
        .optional()?)
}

fn read_item(
    conn: &Connection,
    conversation: &ConversationId,
    item: &ConversationItemId,
) -> Result<BotConversationItem, StoreError> {
    Ok(conn.query_row(
        &format!(
            "SELECT {} FROM bot_conversation_items WHERE conversation_id = ?1 AND id = ?2",
            item_columns()
        ),
        [conversation.as_str(), item.as_str()],
        map_item_row,
    )?)
}

fn write_payload(
    conn: &Connection,
    item: &BotConversationItem,
    kind: &str,
    turn: Option<&TurnId>,
    now: i64,
    change: impl FnOnce(&mut serde_json::Map<String, Value>),
) -> Result<(), StoreError> {
    let mut payload: Value =
        serde_json::from_str(&item.payload_json).map_err(std::io::Error::other)?;
    if let Some(fields) = payload.as_object_mut() {
        fields.insert("kind".to_owned(), kind.into());
        // A client can hold a copy from before, and keeps the later one.
        fields.insert("changedAt".to_owned(), now.into());
        if let Some(turn) = turn {
            fields.insert("turnId".to_owned(), turn.as_str().into());
        }
        change(fields);
    }
    conn.execute(
        "UPDATE bot_conversation_items
         SET kind = ?3, payload_json = ?4, turn_id = COALESCE(?5, turn_id)
         WHERE conversation_id = ?1 AND id = ?2",
        params![
            item.conversation_id.as_str(),
            item.id.as_str(),
            kind,
            payload.to_string(),
            turn.map(TurnId::as_str)
        ],
    )?;
    Ok(())
}

/// The turn that takes a message up again: one that waits in the conversation already, as it takes a new
/// message, or a new one.
fn turn_to_join(
    conn: &Connection,
    item: &BotConversationItem,
    prompt: &PreparedPrompt,
    wait: Option<&CanceledWait>,
    now: i64,
) -> Result<TurnId, StoreError> {
    let waiting = conn
        .query_row(
            "SELECT t.id FROM bot_turns t LEFT JOIN bot_turn_waits w ON w.turn_id = t.id
             WHERE t.conversation_id = ?1 AND t.status = 'queued' AND t.joined IS NOT 'sent'
               AND (w.state IN ('blocked', 'asks') OR t.during_turn_id IS NOT NULL
                 OR NOT EXISTS (SELECT 1 FROM bot_turns r WHERE r.conversation_id = ?1
                     AND r.status IN ('running', 'compacting')))
             ORDER BY t.rowid LIMIT 1",
            [item.conversation_id.as_str()],
            |row| row_id(row, 0),
        )
        .optional()?;
    if let Some(turn) = waiting {
        conn.execute(
            "UPDATE bot_turns SET tainted = MAX(tainted, ?2),
                 taint_source = COALESCE(taint_source, ?3), updated_at = ?4 WHERE id = ?1",
            params![
                TurnId::as_str(&turn),
                prompt.tainted,
                prompt.taint_source,
                now
            ],
        )?;
        return Ok(turn);
    }
    let turn = super::new_turn_id()?;
    conn.execute(
        "INSERT INTO bot_turns (id, bot_id, conversation_id, operation_id, kind, status, tainted,
             taint_source, started_at, steering_count, prompt_text, updated_at, reply, during_turn_id)
         VALUES (?1, ?2, ?3, ?4, 'user', 'queued', ?5, ?6, ?7, 0, ?8, ?7, ?9, COALESCE(
             (SELECT id FROM bot_turns WHERE conversation_id = ?3
                AND status IN ('running', 'compacting') ORDER BY rowid LIMIT 1), ?10))",
        params![
            turn.as_str(),
            item.bot_id.as_str(),
            item.conversation_id.as_str(),
            format!("again:{turn}"),
            prompt.tainted,
            prompt.taint_source,
            now,
            prompt.content,
            TurnReply::Always,
            wait.and_then(|wait| wait.during.as_ref())
                .map(TurnId::as_str),
        ],
    )?;
    if let Some((wait, reason)) = wait.and_then(|wait| Some((wait, wait.reason.as_ref()?))) {
        conn.execute(
            "INSERT INTO bot_turn_waits (turn_id, state, reason, since) VALUES (?1, 'blocked', ?2, ?3)",
            params![turn.as_str(), reason.to_string(), wait.since],
        )?;
    }
    Ok(turn)
}

fn wait_of(
    conn: &Connection,
    turn: &TurnId,
    message: &TurnMessageId,
) -> Result<Option<CanceledWait>, StoreError> {
    let row = conn
        .query_row(
            "SELECT w.reason, COALESCE(w.since, m.created_at),
                 COALESCE(m.wanted_at, w.since, m.created_at), t.during_turn_id
             FROM bot_turn_messages m JOIN bot_turns t ON t.id = m.turn_id
             LEFT JOIN bot_turn_waits w ON w.turn_id = t.id
             WHERE t.id = ?1 AND m.id = ?2",
            [turn.as_str(), message.as_str()],
            |row| {
                Ok((
                    row.get::<_, Option<String>>(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    sigo_store::row_optional_id(row, 3)?,
                ))
            },
        )
        .optional()?;
    row.map(|(reason, since, wanted_at, during)| {
        let reason = reason.map(|reason| serde_json::from_str(&reason));
        Ok(CanceledWait {
            reason: reason.transpose().map_err(std::io::Error::other)?,
            during,
            since,
            wanted_at,
        })
    })
    .transpose()
}

/// Takes `item` out of its turn. A turn that began its work ends here and keeps what it did. What the
/// owner wrote since then waits on in a turn of its own.
fn cancel_tx(
    conn: &Connection,
    bot: &BotId,
    item: &BotConversationItem,
    waiting: &Waiting,
    now: i64,
) -> Result<Vec<BotConversationItem>, StoreError> {
    let (turn, conversation) = (&waiting.turn, &item.conversation_id);
    if waiting.taken {
        let mut stmt = conn.prepare(
            "SELECT m.id, m.item_id, m.content, m.tainted FROM bot_turn_messages m
             WHERE m.turn_id = ?1 AND m.item_id IS NOT NULL AND m.seq > (
                 SELECT MAX(seq) FROM bot_turn_messages WHERE turn_id = ?1 AND role <> 'user')
             ORDER BY m.seq",
        )?;
        let later = stmt.query_map([turn.as_str()], |row| {
            let prompt = PreparedPrompt {
                content: row.get(2)?,
                tainted: row.get(3)?,
                taint_source: None,
            };
            Ok((
                row_id::<TurnMessageId>(row, 0)?,
                row_id::<ConversationItemId>(row, 1)?,
                prompt,
            ))
        })?;
        let later: Vec<_> = later.collect::<rusqlite::Result<_>>()?;
        let mut kept = Vec::new();
        for (message, item, prompt) in later {
            kept.push((wait_of(conn, turn, &message)?, message, item, prompt));
        }
        let (mut items, _) = super::cards::abort_turn_tx(conn, bot, turn, "", &[], 0, now)?;
        for (wait, message, item, prompt) in kept {
            conn.execute(
                "DELETE FROM bot_turn_messages WHERE id = ?1",
                [message.as_str()],
            )?;
            let item = read_item(conn, conversation, &item)?;
            items.push(take_up_tx(conn, &item, &prompt, wait.as_ref(), now)?);
        }
        return Ok(items);
    }
    let wait = wait_of(conn, turn, &waiting.message)?;
    conn.execute(
        "DELETE FROM bot_turn_messages WHERE id = ?1",
        [waiting.message.as_str()],
    )?;
    conn.execute(
        "UPDATE bot_turns SET status = 'aborted', finished_at = ?2, updated_at = ?2
         WHERE id = ?1 AND NOT EXISTS (SELECT 1 FROM bot_turn_messages WHERE turn_id = ?1)",
        params![turn.as_str(), now],
    )?;
    write_payload(conn, item, CANCELED_MESSAGE, None, now, |fields| {
        fields.insert("canceled".to_owned(), serde_json::json!(wait));
    })?;
    Ok(vec![read_item(conn, conversation, &item.id)?])
}

/// Puts a message that is in no turn back into one, at its old place in the conversation.
fn take_up_tx(
    conn: &Connection,
    item: &BotConversationItem,
    prompt: &PreparedPrompt,
    wait: Option<&CanceledWait>,
    now: i64,
) -> Result<BotConversationItem, StoreError> {
    let (tainted, taint_source) = super::turns::taint_with_context(
        conn,
        &item.conversation_id,
        (prompt.tainted, prompt.taint_source.clone()),
        &item.attachments,
    )?;
    let prompt = &PreparedPrompt {
        content: prompt.content.clone(),
        tainted,
        taint_source,
    };
    let turn = turn_to_join(conn, item, prompt, wait, now)?;
    append_turn_message_tx(
        conn,
        &item.bot_id,
        &turn,
        "user",
        None,
        None,
        &prompt.content,
        prompt.tainted,
        now,
    )?;
    let named = MessageAttachments {
        ids: item.attachments.iter().map(|one| one.id.clone()).collect(),
        skipped: item.skipped_attachments.clone(),
    };
    name_attachments_tx(conn, &turn, &named)?;
    name_item_tx(
        conn,
        &turn,
        &item.id,
        wait.map_or(now, |wait| wait.wanted_at),
    )?;
    write_payload(conn, item, "user_message", Some(&turn), now, |fields| {
        fields.remove("canceled");
        fields.remove("steered");
    })?;
    read_item(conn, &item.conversation_id, &item.id)
}

/// The items and the cards that changed with one message.
type ChangedOne = (Vec<BotConversationItem>, Vec<DecisionCardView>);

/// A message that had no room in its conversation. Its turn is over, and its card sends it again from its
/// item, so other words are all that a change needs.
fn change_without_room_tx(
    tx: &Connection,
    bot: &BotId,
    item: &BotConversationItem,
    change: &WaitingChange,
    now: i64,
) -> Result<Option<ChangedOne>, StoreError> {
    let card: Option<DecisionCardId> = tx
        .query_row(
            "SELECT id FROM bot_decision_cards
             WHERE scope_id = ?1 AND conversation_id = ?2 AND kind = 'error' AND status = 'pending'
               AND json_extract(payload_json, '$.cause') = ?3
               AND json_extract(payload_json, '$.retryItemId') = ?4",
            [
                bot.as_str(),
                item.conversation_id.as_str(),
                CONTEXT_FULL,
                item.id.as_str(),
            ],
            |row| row_id(row, 0),
        )
        .optional()?;
    let Some(card) = card else {
        return Ok(None);
    };
    match change {
        WaitingChange::Edit { text, .. } => {
            want_tx(tx, &item.conversation_id, &item.id, now)?;
            edit_item_tx(tx, item, text, now)?;
            let item = read_item(tx, &item.conversation_id, &item.id)?;
            Ok(Some((vec![item], Vec::new())))
        }
        WaitingChange::Cancel => {
            tx.execute(
                "UPDATE bot_decision_cards SET status = 'superseded', version = version + 1,
                     stale_reason = 'The message was canceled', updated_at = ?2, settled_at = ?2
                 WHERE id = ?1",
                params![card.as_str(), now],
            )?;
            super::recompute_needs_you_count_tx(tx, bot, now)?;
            write_payload(tx, item, CANCELED_MESSAGE, None, now, |fields| {
                fields.insert("canceled".to_owned(), Value::Null);
            })?;
            let item = read_item(tx, &item.conversation_id, &item.id)?;
            let cards = super::query_card_by_id(tx, &card)?.into_iter().collect();
            Ok(Some((vec![item], cards)))
        }
        // Nothing sends it by itself.
        _ => Ok(Some((Vec::new(), Vec::new()))),
    }
}

/// The owner says that they want a message whose turn is over.
fn want_tx(
    conn: &Connection,
    conversation: &ConversationId,
    item: &ConversationItemId,
    now: i64,
) -> Result<(), StoreError> {
    conn.execute(
        "UPDATE bot_turn_messages SET wanted_at = ?3 WHERE conversation_id = ?1 AND item_id = ?2",
        params![conversation.as_str(), item.as_str(), now],
    )?;
    Ok(())
}

/// Puts other words in the place of those that the owner reads.
fn edit_item_tx(
    tx: &Connection,
    item: &BotConversationItem,
    text: &str,
    now: i64,
) -> Result<(), StoreError> {
    write_payload(tx, item, "user_message", None, now, |fields| {
        fields.insert("text".to_owned(), text.into());
    })?;
    if !text.is_empty() {
        tx.execute(
            "UPDATE bot_conversations SET last_message_preview = ?3
             WHERE id = ?1 AND last_message_seq = ?2",
            params![
                item.conversation_id.as_str(),
                item.seq,
                super::truncate_preview(text, 160)
            ],
        )?;
    }
    Ok(())
}

fn change_one_tx(
    tx: &Connection,
    bot: &BotId,
    conversation: &ConversationId,
    item: &ConversationItemId,
    change: &WaitingChange,
    now: i64,
) -> Result<Option<ChangedOne>, StoreError> {
    if let WaitingChange::UndoCancel { prompt } = change {
        let canceled = tx
            .query_row(
                &format!(
                    "SELECT {} FROM bot_conversation_items
                     WHERE conversation_id = ?1 AND id = ?2 AND bot_id = ?3 AND kind = ?4",
                    item_columns()
                ),
                [
                    conversation.as_str(),
                    item.as_str(),
                    bot.as_str(),
                    CANCELED_MESSAGE,
                ],
                map_item_row,
            )
            .optional()?;
        let Some(item) = canceled else {
            return Ok(None);
        };
        let payload: Value =
            serde_json::from_str(&item.payload_json).map_err(std::io::Error::other)?;
        let wait: Option<CanceledWait> = payload
            .get("canceled")
            .filter(|wait| !wait.is_null())
            .map(CanceledWait::deserialize)
            .transpose()
            .map_err(std::io::Error::other)?;
        let item = take_up_tx(tx, &item, prompt, wait.as_ref(), now)?;
        return Ok(Some((vec![item], Vec::new())));
    }
    let Some(waiting) = find_waiting(tx, bot, conversation, item)? else {
        let stored = read_item(tx, conversation, item).map(Some);
        let stored = stored.or_else(|error| match error {
            StoreError::Sqlite(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
            error => Err(error),
        })?;
        return match stored {
            Some(stored) => change_without_room_tx(tx, bot, &stored, change, now),
            None => Ok(None),
        };
    };
    let stored = read_item(tx, conversation, item)?;
    let message = waiting.message.as_str();
    let edits = matches!(
        change,
        WaitingChange::StartEdit { .. } | WaitingChange::Edit { .. }
    );
    let is_cancel = matches!(change, WaitingChange::Cancel);
    if edits && (waiting.taken || waiting.is_read) || is_cancel && waiting.is_read {
        return Ok(None);
    }
    match change {
        WaitingChange::StartEdit { until } => {
            tx.execute(
                "UPDATE bot_turn_messages SET editing_until = ?2 WHERE id = ?1",
                params![message, until],
            )?;
        }
        WaitingChange::EndEdit => {
            tx.execute(
                "UPDATE bot_turn_messages SET editing_until = NULL WHERE id = ?1",
                [message],
            )?;
        }
        WaitingChange::StillWanted => {
            tx.execute(
                "UPDATE bot_turn_messages SET wanted_at = ?2 WHERE id = ?1",
                params![message, now],
            )?;
        }
        WaitingChange::Edit { text, prompt } => {
            tx.execute(
                "UPDATE bot_turn_messages SET content = ?2, tainted = MAX(tainted, ?3),
                     wanted_at = ?4, editing_until = NULL WHERE id = ?1",
                params![message, prompt.content, prompt.tainted, now],
            )?;
            tx.execute(
                "UPDATE bot_turns SET tainted = MAX(tainted, ?2),
                     taint_source = COALESCE(taint_source, ?3) WHERE id = ?1",
                params![waiting.turn.as_str(), prompt.tainted, prompt.taint_source],
            )?;
            edit_item_tx(tx, &stored, text, now)?;
            let item = read_item(tx, conversation, item)?;
            return Ok(Some((vec![item], Vec::new())));
        }
        WaitingChange::Cancel => {
            let items = cancel_tx(tx, bot, &stored, &waiting, now)?;
            return Ok(Some((items, Vec::new())));
        }
        WaitingChange::UndoCancel { .. } => {}
    }
    Ok(Some((Vec::new(), Vec::new())))
}

/// The messages that `turn` did some work for.
fn worked_on(conn: &Connection, turn: &TurnId) -> Result<Vec<ConversationItemId>, StoreError> {
    let mut stmt = conn.prepare(
        "SELECT item_id FROM bot_turn_messages WHERE turn_id = ?1 AND item_id IS NOT NULL AND seq < (
             SELECT MAX(seq) FROM bot_turn_messages WHERE turn_id = ?1 AND role <> 'user')",
    )?;
    let items = stmt.query_map([turn.as_str()], |row| row_id(row, 0))?;
    Ok(items.collect::<rusqlite::Result<_>>()?)
}

impl TurnStore {
    pub(crate) async fn message_waits(
        &self,
        conversation: &ConversationId,
    ) -> Result<Vec<MessageWait>, StoreError> {
        let conversation = conversation.clone();
        self.sqlite
            .read_async(move |conn| waits_conn(conn, &conversation))
            .await
    }

    /// Brings every turn of the owner that did not start in line with what holds the Bot back now, if
    /// anything does. Returns the conversations in which a wait changed.
    pub async fn settle_waits(
        &self,
        bot: &BotId,
        blocker: Option<WaitReason>,
        now: i64,
    ) -> Result<Vec<ConversationId>, StoreError> {
        let bot = bot.clone();
        self.sqlite
            .write_async(move |conn| {
                let tx = conn.transaction()?;
                tx.execute(
                    "DELETE FROM bot_turn_waits WHERE turn_id IN (
                         SELECT id FROM bot_turns WHERE bot_id = ?1 AND finished_at IS NOT NULL)",
                    [bot.as_str()],
                )?;
                let mut changed: Vec<ConversationId> = {
                    let mut stmt = tx.prepare(
                        "UPDATE bot_turn_messages SET editing_until = NULL
                         WHERE bot_id = ?1 AND editing_until <= ?2 RETURNING conversation_id",
                    )?;
                    let ended = stmt.query_map(params![bot.as_str(), now], |row| row_id(row, 0))?;
                    ended.collect::<rusqlite::Result<_>>()?
                };
                let active: Option<bool> = tx
                    .query_row(
                        "SELECT status = 'active' FROM bot_bots WHERE id = ?1",
                        [bot.as_str()],
                        |row| row.get(0),
                    )
                    .optional()?;
                let Some(active) = active else {
                    return Ok(Vec::new());
                };
                let blocker = if active {
                    blocker
                } else {
                    Some(WaitReason::Paused)
                };
                let reason = blocker.as_ref().map(json).transpose()?;
                let turns: Vec<Unstarted> = {
                    let mut stmt = tx.prepare(&format!(
                        "SELECT t.id, t.conversation_id,
                             (SELECT state FROM bot_turn_waits WHERE turn_id = t.id),
                             (SELECT reason FROM bot_turn_waits WHERE turn_id = t.id),
                             COALESCE(
                                 (SELECT MIN(wanted_at) FROM bot_turn_messages WHERE turn_id = t.id),
                                 (SELECT since FROM bot_turn_waits WHERE turn_id = t.id), ?2),
                             EXISTS (SELECT 1 FROM bot_turn_messages
                                 WHERE turn_id = t.id AND editing_until IS NOT NULL)
                         FROM {OF_OWNER} AND t.bot_id = ?1 ORDER BY t.rowid"
                    ))?;
                    let rows = stmt.query_map(params![bot.as_str(), now], |row| {
                        let state: Option<String> = row.get(2)?;
                        let reason: Option<String> = row.get(3)?;
                        Ok(Unstarted {
                            turn: row_id(row, 0)?,
                            conversation: row_id(row, 1)?,
                            wait: state.zip(reason),
                            wanted_at: row.get(4)?,
                            editing: row.get(5)?,
                        })
                    })?;
                    rows.collect::<rusqlite::Result<_>>()?
                };
                for Unstarted {
                    turn,
                    conversation,
                    wait,
                    wanted_at,
                    editing,
                } in turns
                {
                    let next = match (&reason, &wait) {
                        (Some(reason), Some((state, held)))
                            if state == "blocked" && held == reason =>
                        {
                            continue;
                        }
                        (Some(_), _) => {
                            if let Some(blocker) = &blocker {
                                wait_tx(&tx, &turn, blocker, now)?;
                            }
                            changed.push(conversation);
                            continue;
                        }
                        // The line says what it waited for until its words are settled.
                        (None, None) => continue,
                        (None, Some(_)) if editing => continue,
                        (None, Some(_)) if is_old(wanted_at, now) => "asks",
                        (None, Some(_)) => "released",
                    };
                    let moved = tx.execute(
                        "UPDATE bot_turn_waits SET state = ?2 WHERE turn_id = ?1 AND state <> ?2",
                        [turn.as_str(), next],
                    )?;
                    if moved == 1 {
                        changed.push(conversation);
                    }
                }
                tx.commit()?;
                changed.dedup();
                Ok(changed)
            })
            .await
    }

    /// Makes the turns that could start now, and whose messages are old, ask their owner first. Returns
    /// their conversations.
    pub(in crate::turns) async fn ask_about_old(
        &self,
        bot: &BotId,
        now: i64,
    ) -> Result<Vec<ConversationId>, StoreError> {
        let bot = bot.clone();
        self.sqlite
            .write_async(move |conn| {
                let tx = conn.transaction()?;
                let mut asked = Vec::new();
                // One that asks lets the next one go.
                loop {
                    let mut old = Vec::new();
                    for turn in super::slots::next_turns(&tx, &bot)? {
                        let row: Option<(ConversationId, i64)> = tx
                            .query_row(
                                "SELECT t.conversation_id, MIN(m.wanted_at) FROM bot_turns t
                                 JOIN bot_conversations c ON c.id = t.conversation_id
                                 JOIN bot_turn_messages m ON m.conversation_id = t.conversation_id
                                  AND m.turn_id = t.id AND m.wanted_at IS NOT NULL
                                 WHERE t.id = ?1 AND t.kind = 'user' AND c.kind = 'owner'
                                 GROUP BY t.id",
                                [turn.as_str()],
                                |row| Ok((row_id(row, 0)?, row.get(1)?)),
                            )
                            .optional()?;
                        if let Some((conversation, since)) = row
                            && is_old(since, now)
                        {
                            ask_tx(&tx, &turn, &WaitReason::ItsTurn, since)?;
                            old.push(conversation);
                        }
                    }
                    if old.is_empty() {
                        break;
                    }
                    asked.extend(old);
                }
                tx.commit()?;
                Ok(asked)
            })
            .await
    }

    /// The owner says that they want a message whose turn failed.
    pub(in crate::turns) async fn want_again(
        &self,
        conversation: &ConversationId,
        item: &ConversationItemId,
        now: i64,
    ) -> Result<(), StoreError> {
        let (conversation, item) = (conversation.clone(), item.clone());
        self.sqlite
            .write_async(move |conn| want_tx(conn, &conversation, &item, now))
            .await
    }

    /// When the owner last said that they want the message `item`.
    pub(in crate::turns) async fn wanted_at(
        &self,
        conversation: &ConversationId,
        item: &ConversationItemId,
    ) -> Result<Option<i64>, StoreError> {
        let (conversation, item) = (conversation.clone(), item.clone());
        self.sqlite
            .read_async(move |conn| {
                Ok(conn.query_row(
                    "SELECT MAX(wanted_at) FROM bot_turn_messages
                     WHERE conversation_id = ?1 AND item_id = ?2",
                    [conversation.as_str(), item.as_str()],
                    |row| row.get(0),
                )?)
            })
            .await
    }

    /// The model gave up on a turn of the owner for a reason that ends. The turn keeps what it did and
    /// waits. `None` when it is no turn that waits, so that it fails.
    pub async fn hold_turn(
        &self,
        turn: &TurnId,
        reason: WaitReason,
        shown_text: &str,
        now: i64,
    ) -> Result<Option<(Vec<BotConversationItem>, BotSummary)>, StoreError> {
        let (turn, shown_text) = (turn.clone(), shown_text.to_owned());
        self.sqlite
            .write_async(move |conn| {
                let tx = conn.transaction()?;
                let Some(record) = super::query_turn_by_id(&tx, &turn)? else {
                    return Ok(None);
                };
                let (bot, conversation) = (&record.bot_id, &record.conversation_id);
                let waits = record.kind == "user"
                    && matches!(record.status.as_str(), "running" | "compacting")
                    && !super::machine::kind_for(&tx, bot, conversation)?.is_outside();
                if !waits {
                    return Ok(None);
                }
                super::tools::give_up_calls_tx(&tx, &record, now)?;
                // The time that a model worked on it is not time that it waited.
                tx.execute(
                    "UPDATE bot_turn_messages SET wanted_at = MIN(?2, wanted_at + MAX(0, ?2 - ?3))
                     WHERE turn_id = ?1 AND wanted_at IS NOT NULL",
                    params![turn.as_str(), now, record.started_at],
                )?;
                // One wait holds all that is said in the conversation, and it ends once.
                let mut items = super::joining::take_along_waiting_tx(&tx, &turn, true, now)?;
                super::shown_text::clear_tx(&tx, &turn)?;
                let text = shown_text.trim();
                if !text.is_empty() {
                    let payload = serde_json::json!({
                        "kind": "assistant_message",
                        "turnId": turn,
                        "parts": [{ "id": "reply", "kind": "text", "text": text }],
                    });
                    let preview = super::truncate_preview(text, 160);
                    let (item, _) = super::append_conversation_item_tx(
                        &tx,
                        bot,
                        "assistant_message",
                        Some(&turn),
                        &payload,
                        now,
                        Some(&preview),
                        false,
                    )?;
                    items.push(item);
                    let say = |role, content: &str| {
                        append_turn_message_tx(
                            &tx, bot, &turn, role, None, None, content, false, now,
                        )
                    };
                    say("assistant", text)?;
                    super::joining::place_unread_last_tx(&tx, &turn)?;
                }
                let has_news: bool = tx.query_row(
                    "SELECT COALESCE(MAX(CASE WHEN role <> 'user' THEN seq END), 0)
                          > COALESCE(MAX(CASE WHEN content = ?2 THEN seq END), 0)
                     FROM bot_turn_messages WHERE turn_id = ?1",
                    [turn.as_str(), WENT_ON],
                    |row| row.get(0),
                )?;
                if has_news {
                    append_turn_message_tx(
                        &tx, bot, &turn, "user", None, None, WENT_ON, false, now,
                    )?;
                }
                tx.execute(
                    "UPDATE bot_turns SET status = 'queued', updated_at = ?2 WHERE id = ?1",
                    params![turn.as_str(), now],
                )?;
                items.extend(super::joining::take_along_waiting_tx(
                    &tx, &turn, false, now,
                )?);
                wait_tx(&tx, &turn, &reason, now)?;
                let summary = query_bot_by_id(&tx, bot)?
                    .ok_or_else(|| StoreError::Io(std::io::Error::other("bot missing")))?;
                tx.commit()?;
                Ok(Some((items, summary)))
            })
            .await
    }

    /// Changes messages that no model has, all of them or none. `None` when one of them is not such a
    /// message any more.
    pub(in crate::turns) async fn change_waiting(
        &self,
        bot: &BotId,
        conversation: &ConversationId,
        items: Vec<ConversationItemId>,
        change: WaitingChange,
        now: i64,
    ) -> Result<Option<WaitingChanged>, StoreError> {
        let (bot, conversation) = (bot.clone(), conversation.clone());
        self.sqlite
            .write_async(move |conn| {
                let tx = conn.transaction()?;
                let (mut changed, mut cards) = (Vec::new(), Vec::new());
                let is_cancel = matches!(change, WaitingChange::Cancel);
                let mut ended = std::collections::HashSet::new();
                for item in &items {
                    // Canceling begun work ends its turn, and with it every message that it worked on.
                    if is_cancel
                        && let Some(waiting) = find_waiting(&tx, &bot, &conversation, item)?
                    {
                        if waiting.taken && !waiting.is_read {
                            ended.extend(worked_on(&tx, &waiting.turn)?);
                        }
                    } else if ended.contains(item) {
                        continue;
                    }
                    match change_one_tx(&tx, &bot, &conversation, item, &change, now)? {
                        Some((items, over)) => {
                            changed.extend(items);
                            cards.extend(over);
                        }
                        None => return Ok(None),
                    }
                }
                let Some(bot) = query_bot_by_id(&tx, &bot)? else {
                    return Ok(None);
                };
                tx.commit()?;
                Ok(Some(WaitingChanged {
                    items: changed,
                    cards,
                    bot,
                }))
            })
            .await
    }

    /// The item of a message that waits or was canceled.
    pub(in crate::turns) async fn owner_message(
        &self,
        bot: &BotId,
        conversation: &ConversationId,
        item: &ConversationItemId,
    ) -> Result<Option<BotConversationItem>, StoreError> {
        let (bot, conversation, item) = (bot.clone(), conversation.clone(), item.clone());
        self.sqlite
            .read_async(move |conn| {
                Ok(read_item(conn, &conversation, &item)
                    .map(Some)
                    .or_else(|error| match error {
                        StoreError::Sqlite(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
                        error => Err(error),
                    })?
                    .filter(|item| {
                        item.bot_id == bot
                            && matches!(item.kind.as_str(), "user_message" | CANCELED_MESSAGE)
                    }))
            })
            .await
    }

    /// The items that a model must not read as part of the conversation yet: the messages of turns that
    /// did not start, but for those of `turn`.
    pub(in crate::turns) async fn unanswered_items(
        &self,
        conversation: &ConversationId,
        turn: Option<&TurnId>,
    ) -> Result<std::collections::HashSet<ConversationItemId>, StoreError> {
        let (conversation, turn) = (conversation.clone(), turn.cloned());
        self.sqlite
            .read_async(move |conn| {
                let mut stmt = conn.prepare(concat!(
                    "SELECT m.item_id FROM bot_turn_messages m JOIN bot_turns t ON t.id = m.turn_id
                     WHERE t.conversation_id = ?1 AND t.status = 'queued' AND m.item_id IS NOT NULL
                       AND t.id IS NOT ?2 AND ",
                    held!("t")
                ))?;
                let rows = stmt.query_map(
                    params![conversation.as_str(), turn.as_ref().map(TurnId::as_str)],
                    |row| row_id(row, 0),
                )?;
                Ok(rows.collect::<rusqlite::Result<_>>()?)
            })
            .await
    }

    /// A model is asked about a turn, so its work can have begun, and a crash no longer undoes its start.
    pub(in crate::turns) async fn mark_asked(&self, turn: &TurnId) -> Result<(), StoreError> {
        let turn = turn.clone();
        self.sqlite
            .write_async(move |conn| mark_asked_tx(conn, &turn))
            .await
    }

    pub(in crate::turns) async fn next_look(&self) -> Result<NextLook, StoreError> {
        self.sqlite
            .read_async(|conn| {
                Ok(conn.query_row(
                    "SELECT (SELECT MIN(editing_until) FROM bot_turn_messages WHERE editing_until IS NOT NULL),
                         EXISTS (SELECT 1 FROM bot_turn_waits WHERE state = 'blocked'
                             AND json_extract(reason, '$.kind') IN ('sign_in', 'not_installed'))",
                    [],
                    |row| {
                        Ok(NextLook {
                            edit_ends: row.get(0)?,
                            at_programs: row.get(1)?,
                        })
                    },
                )?)
            })
            .await
    }
}
