//! Messages that came while a turn of their conversation ran. Each waits in a turn of its own. Either
//! the turn that runs takes it in, or its own turn starts when that one is over.
use rusqlite::{Connection, OptionalExtension, params};
use sigo_store::{StoreError, row_id};
use sigo_types::id::{BotId, ConversationId, ConversationItemId, TurnId};

use super::turns::message_id;
use super::waits::held;
use super::{TurnMessageRecord, TurnStore, query_turn_by_id};
use crate::records::BotConversationItem;
use crate::store::{item_columns, map_item_row};

/// Messages that wait in the conversation of the turn `?1`, over `bot_turns t`. A turn that waits for
/// another reason has no message that could go anywhere else.
const WAITS: &str = concat!(
    "t.conversation_id = (SELECT conversation_id FROM bot_turns WHERE id = ?1)
    AND t.status = 'queued' AND t.during_turn_id IS NOT NULL AND t.joined IS NULL
    AND NOT ",
    held!("t"),
    " AND EXISTS (SELECT 1 FROM bot_turns r WHERE r.id = ?1 AND r.status = 'running')"
);

fn first_waiting(conn: &Connection, turn: &TurnId) -> Result<Option<TurnId>, StoreError> {
    Ok(conn
        .query_row(
            &format!("SELECT t.id FROM bot_turns t WHERE {WAITS} ORDER BY t.rowid LIMIT 1"),
            [turn.as_str()],
            |row| row_id(row, 0),
        )
        .optional()?)
}

/// Moves the messages that waited in `from` into `turn`, behind everything that it read. `is_read`: the
/// model of `turn` has them or gets them now, so they can change no more. `steering_count` grows by those
/// that are there now, because one that joined `from` can be taken back again.
fn take_tx(
    conn: &Connection,
    turn: &TurnId,
    from: &TurnId,
    is_read: bool,
    now: i64,
) -> Result<(), StoreError> {
    let (Some(running), Some(waiting)) =
        (query_turn_by_id(conn, turn)?, query_turn_by_id(conn, from)?)
    else {
        return Ok(());
    };
    if waiting.status != "queued" {
        return Ok(());
    }
    let taken = messages_conn(conn, from)?.len();
    let (turn, from) = (turn.as_str(), from.as_str());
    conn.execute(
        "UPDATE bot_turn_messages SET turn_id = ?1, seq = seq +
             (SELECT COALESCE(MAX(seq), 0) FROM bot_turn_messages WHERE turn_id = ?1),
             is_read = ?3, editing_until = CASE WHEN ?3 THEN NULL ELSE editing_until END
         WHERE turn_id = ?2",
        params![turn, from, is_read],
    )?;
    conn.execute(
        "UPDATE bot_conversation_items SET turn_id = ?1,
             payload_json = json_set(payload_json, '$.turnId', ?1, '$.steered', json('true'))
         WHERE turn_id = ?2",
        [turn, from],
    )?;
    conn.execute(
        "UPDATE bot_turns SET steering_count = steering_count + ?2, tainted = MAX(tainted, ?3),
             taint_source = COALESCE(taint_source, ?4), reply = ?5, updated_at = ?6
         WHERE id = ?1",
        params![
            turn,
            u32::try_from(taken).unwrap_or(u32::MAX),
            waiting.tainted,
            waiting.taint_source,
            running.reply.joined_by(waiting.reply),
            now,
        ],
    )?;
    conn.execute(
        "UPDATE bot_turns SET status = 'done', joined = 'taken', during_turn_id = ?1,
             finished_at = ?3, updated_at = ?3
         WHERE id = ?2",
        params![turn, from, now],
    )?;
    Ok(())
}

/// A turn that was cut off may have read what was sent into it, so that is never sent again. The next
/// turn finds it in the conversation.
pub(super) fn keep_sent_in_cut_off_turns_tx(conn: &Connection, now: i64) -> Result<(), StoreError> {
    let mut stmt = conn.prepare(
        "SELECT r.id, w.id FROM bot_turns w JOIN bot_turns r ON r.id = w.during_turn_id
         WHERE w.status = 'queued' AND w.joined = 'sent' AND r.status IN ('running', 'compacting')
         ORDER BY w.rowid",
    )?;
    let sent: Vec<(TurnId, TurnId)> = stmt
        .query_map([], |row| Ok((row_id(row, 0)?, row_id(row, 1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    for (turn, from) in sent {
        take_tx(conn, &turn, &from, true, now)?;
    }
    Ok(())
}

/// The turns of the messages that came while `turn` ran, in order.
fn came_during(conn: &Connection, turn: &TurnId, sent: bool) -> Result<Vec<TurnId>, StoreError> {
    let mut stmt = conn.prepare(
        "SELECT id FROM bot_turns
         WHERE conversation_id = (SELECT conversation_id FROM bot_turns WHERE id = ?1)
           AND status = 'queued' AND during_turn_id IS NOT NULL AND (joined IS 'sent') = ?2
           AND id <> ?1
         ORDER BY rowid",
    )?;
    let turns = stmt.query_map(params![turn.as_str(), sent], |row| row_id(row, 0))?;
    Ok(turns.collect::<rusqlite::Result<_>>()?)
}

/// Puts the messages that no model has read below what `turn` wrote before it has to wait.
pub(super) fn place_unread_last_tx(conn: &Connection, turn: &TurnId) -> Result<(), StoreError> {
    for from in came_during(conn, turn, false)? {
        place_last_tx(conn, &from)?;
    }
    Ok(())
}

/// The same where the next turn can have begun: a turn that asks its owner gives way while its model still
/// writes its last words. Returns what has another place now.
pub(super) fn place_later_last_tx(
    conn: &Connection,
    turn: &TurnId,
) -> Result<Vec<BotConversationItem>, StoreError> {
    let mut stmt = conn.prepare(
        "SELECT n.id FROM bot_turns n JOIN bot_turns t
             ON t.id = ?1 AND n.conversation_id = t.conversation_id AND n.rowid > t.rowid
         WHERE n.joined IS NULL AND n.status IN ('queued', 'running') ORDER BY n.rowid",
    )?;
    let turns = stmt.query_map([turn.as_str()], |row| row_id(row, 0))?;
    let mut items = Vec::new();
    for from in turns.collect::<rusqlite::Result<Vec<TurnId>>>()? {
        place_last_tx(conn, &from)?;
        items.extend(messages_conn(conn, &from)?);
    }
    Ok(items)
}

/// Takes the messages that came while `turn` ran into it, now that it waits. Those that its model may have
/// read (`joined = 'sent'`) go first, and the others can still change. Returns all of them.
pub(super) fn take_along_waiting_tx(
    conn: &Connection,
    turn: &TurnId,
    sent: bool,
    now: i64,
) -> Result<Vec<BotConversationItem>, StoreError> {
    let mut ids = Vec::new();
    for from in came_during(conn, turn, sent)? {
        ids.extend(messages_conn(conn, &from)?.into_iter().map(|item| item.id));
        take_tx(conn, turn, &from, sent, now)?;
    }
    taken_conn(conn, turn, &ids)
}

fn messages_conn(conn: &Connection, turn: &TurnId) -> Result<Vec<BotConversationItem>, StoreError> {
    let mut stmt = conn.prepare(&format!(
        "SELECT {} FROM bot_conversation_items
         WHERE conversation_id = (SELECT conversation_id FROM bot_turns WHERE id = ?1)
           AND turn_id = ?1 AND kind = 'user_message' ORDER BY seq",
        item_columns()
    ))?;
    let items = stmt.query_map([turn.as_str()], map_item_row)?;
    Ok(items.collect::<rusqlite::Result<_>>()?)
}

/// Puts the messages of a turn that starts now below the answer that was written while they waited.
pub(super) fn place_last_tx(conn: &Connection, turn: &TurnId) -> Result<(), StoreError> {
    let messages = messages_conn(conn, turn)?;
    let Some(first) = messages.first() else {
        return Ok(());
    };
    // What the Bot wrote already stays below the messages that it wrote it for.
    let has_begun: bool = conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM bot_turn_messages WHERE turn_id = ?1 AND role <> 'user')",
        [turn.as_str()],
        |row| row.get(0),
    )?;
    if has_begun {
        return Ok(());
    }
    let conversation = first.conversation_id.as_str();
    let (last, is_behind): (u32, bool) = conn.query_row(
        "SELECT MAX(seq), COALESCE(MAX(seq) FILTER (WHERE turn_id IS NOT ?3), 0) > ?2
         FROM bot_conversation_items WHERE conversation_id = ?1",
        params![conversation, first.seq, turn.as_str()],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    if !is_behind {
        return Ok(());
    }
    place_below_tx(conn, &first.conversation_id, &messages, last)
}

/// Moves `items` below `last`, the newest item of their conversation, in their order.
fn place_below_tx(
    conn: &Connection,
    conversation: &ConversationId,
    items: &[BotConversationItem],
    last: u32,
) -> Result<(), StoreError> {
    let conversation = conversation.as_str();
    let mut end = last;
    for item in items {
        end += 1;
        conn.execute(
            "UPDATE bot_conversation_items SET seq = ?3 WHERE conversation_id = ?1 AND id = ?2",
            params![conversation, item.id.as_str(), end],
        )?;
    }
    conn.execute(
        "UPDATE bot_conversations SET
             read_seq = CASE WHEN read_seq >= last_message_seq THEN ?2 ELSE read_seq END,
             last_message_seq = ?2
         WHERE id = ?1",
        params![conversation, end],
    )?;
    Ok(())
}

/// Moves the messages of `joined`, and all that came after the first of them, below `kept`: the owner read
/// that before they sent any. Returns what has another place now.
pub(super) fn place_below_kept_tx(
    conn: &Connection,
    kept: &BotConversationItem,
    joined: &[ConversationItemId],
) -> Result<Vec<BotConversationItem>, StoreError> {
    let newer = |from: u32| -> Result<Vec<BotConversationItem>, StoreError> {
        let mut stmt = conn.prepare(&format!(
            "SELECT {} FROM bot_conversation_items
             WHERE conversation_id = ?1 AND seq >= ?2 AND id <> ?3 ORDER BY seq",
            item_columns()
        ))?;
        let of = params![kept.conversation_id.as_str(), from, kept.id.as_str()];
        let items = stmt.query_map(of, map_item_row)?;
        Ok(items.collect::<rusqlite::Result<_>>()?)
    };
    let ids = serde_json::json!(joined).to_string();
    let first: Option<u32> = conn.query_row(
        "SELECT MIN(seq) FROM bot_conversation_items
         WHERE conversation_id = ?1 AND id IN (SELECT value FROM json_each(?2))",
        params![kept.conversation_id.as_str(), ids],
        |row| row.get(0),
    )?;
    let Some(first) = first else {
        return Ok(Vec::new());
    };
    let moved = newer(first)?;
    place_below_tx(conn, &kept.conversation_id, &moved, kept.seq)?;
    newer(kept.seq)
}

impl TurnStore {
    /// The messages that waited longest in the conversation of `turn`. They are recorded as sent into
    /// it, and from then on the turn counts as tainted by them.
    pub async fn send_waiting(
        &self,
        conversation: &ConversationId,
        turn: &TurnId,
        now: i64,
    ) -> Result<Option<(TurnId, Vec<TurnMessageRecord>)>, StoreError> {
        let running = turn.clone();
        let sent = self
            .sqlite
            .write_async(move |conn| {
                let tx = conn.transaction()?;
                let Some(from) = first_waiting(&tx, &running)? else {
                    return Ok(None);
                };
                tx.execute(
                    "UPDATE bot_turns SET joined = 'sent', during_turn_id = ?1, updated_at = ?3
                     WHERE id = ?2",
                    params![running.as_str(), from.as_str(), now],
                )?;
                tx.execute(
                    "UPDATE bot_turns AS r SET tainted = MAX(r.tainted, w.tainted),
                         taint_source = COALESCE(r.taint_source, w.taint_source), updated_at = ?3
                     FROM bot_turns w WHERE r.id = ?1 AND w.id = ?2",
                    params![running.as_str(), from.as_str(), now],
                )?;
                tx.commit()?;
                Ok(Some(from))
            })
            .await?;
        let Some(from) = sent else {
            return Ok(None);
        };
        let messages = self.list_turn_messages(conversation, &from).await?;
        Ok(Some((from, messages)))
    }

    /// The model of `turn` reads what was sent into it from `from`.
    pub async fn take_sent(
        &self,
        turn: &TurnId,
        from: &TurnId,
        now: i64,
    ) -> Result<Vec<BotConversationItem>, StoreError> {
        let (turn, from) = (turn.clone(), from.clone());
        self.sqlite
            .write_async(move |conn| {
                let tx = conn.transaction()?;
                let ids: Vec<_> = messages_conn(&tx, &from)?
                    .into_iter()
                    .map(|item| item.id)
                    .collect();
                take_tx(&tx, &turn, &from, true, now)?;
                let items = taken_conn(&tx, &turn, &ids)?;
                tx.commit()?;
                Ok(items)
            })
            .await
    }

    /// Takes everything that waits into `turn`, whose model is asked again now.
    pub async fn take_waiting(
        &self,
        turn: &TurnId,
        now: i64,
    ) -> Result<Vec<BotConversationItem>, StoreError> {
        let turn = turn.clone();
        self.sqlite
            .write_async(move |conn| {
                let tx = conn.transaction()?;
                let mut ids = Vec::new();
                while let Some(from) = first_waiting(&tx, &turn)? {
                    ids.extend(messages_conn(&tx, &from)?.into_iter().map(|item| item.id));
                    take_tx(&tx, &turn, &from, true, now)?;
                }
                let items = taken_conn(&tx, &turn, &ids)?;
                tx.commit()?;
                Ok(items)
            })
            .await
    }

    /// The messages of the owner that a turn answers, in order.
    pub(crate) async fn messages_of(
        &self,
        turn: &TurnId,
    ) -> Result<Vec<BotConversationItem>, StoreError> {
        let turn = turn.clone();
        self.sqlite
            .read_async(move |conn| messages_conn(conn, &turn))
            .await
    }

    /// Whether the turn that took the message of `from` in also answers an earlier one from the same chat
    /// app, which gets the reply.
    pub(crate) async fn reply_goes_to_earlier_message(
        &self,
        from: &TurnId,
    ) -> Result<bool, StoreError> {
        let from = from.clone();
        self.sqlite
            .read_async(move |conn| {
                let Some(waited) = query_turn_by_id(conn, &from)? else {
                    return Ok(false);
                };
                let message = message_id(&waited.conversation_id, &waited.operation_id)?;
                Ok(conn.query_row(
                    "SELECT EXISTS (SELECT 1 FROM bot_conversation_items m
                         JOIN bot_conversation_items e ON e.conversation_id = m.conversation_id
                          AND e.turn_id = m.turn_id AND e.kind = 'user_message' AND e.seq < m.seq
                          AND json_extract(e.payload_json, '$.source.kind') = 'chat_account'
                          AND json_extract(e.payload_json, '$.source') =
                              json_extract(m.payload_json, '$.source')
                         WHERE m.id = ?1)",
                    [message.as_str()],
                    |row| row.get(0),
                )?)
            })
            .await
    }

    /// The turn that took the messages of `turn` in, or `turn` itself.
    pub(crate) async fn turn_that_answers(
        &self,
        bot: &BotId,
        turn: &TurnId,
    ) -> Result<TurnId, StoreError> {
        let (bot, turn) = (bot.clone(), turn.clone());
        self.sqlite
            .read_async(move |conn| {
                let other = conn
                    .query_row(
                        "SELECT during_turn_id FROM bot_turns
                         WHERE id = ?1 AND bot_id = ?2 AND joined = 'taken'",
                        [turn.as_str(), bot.as_str()],
                        |row| row_id(row, 0),
                    )
                    .optional()?;
                Ok(other.unwrap_or(turn))
            })
            .await
    }
}

fn taken_conn(
    conn: &Connection,
    turn: &TurnId,
    ids: &[ConversationItemId],
) -> Result<Vec<BotConversationItem>, StoreError> {
    let mut items = messages_conn(conn, turn)?;
    items.retain(|item| ids.contains(&item.id));
    Ok(items)
}
