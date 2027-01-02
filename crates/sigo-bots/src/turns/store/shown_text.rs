//! The text of a turn that a device may have shown and that is not in the conversation yet. It is saved
//! before any device gets it, so what the owner read survives the end of the Runtime (ADR-0061).
use rusqlite::{Connection, OptionalExtension, params};
use sigo_store::StoreError;
use sigo_types::id::{BotId, ConversationItemId, TurnId};

use super::append_conversation_item_tx;
use crate::presets::truncate_preview;
use crate::records::{BotConversationItem, REPLY_TEXT, REPLY_WITHDRAWN};

/// Moves the shown text of a turn into the conversation, with the kind that its part gets there. `None`
/// when nothing was shown.
pub(super) fn keep_tx(
    conn: &Connection,
    bot: &BotId,
    turn: &TurnId,
    kind: &str,
    now_ms: i64,
) -> Result<Option<BotConversationItem>, StoreError> {
    let shown: Option<String> = conn
        .query_row(
            "SELECT shown_text FROM bot_turns WHERE id = ?1",
            [turn.as_str()],
            |row| row.get(0),
        )
        .optional()?;
    clear_tx(conn, turn)?;
    append_tx(conn, bot, turn, (&shown.unwrap_or_default(), kind), now_ms)
}

/// Adds what a turn wrote to the conversation. `None` when it is nothing.
pub(super) fn append_tx(
    conn: &Connection,
    bot: &BotId,
    turn: &TurnId,
    (text, kind): (&str, &str),
    now_ms: i64,
) -> Result<Option<BotConversationItem>, StoreError> {
    let text = text.trim();
    if text.is_empty() {
        return Ok(None);
    }
    let payload = serde_json::json!({
        "kind": "assistant_message",
        "turnId": turn,
        "parts": [{ "id": "reply", "kind": kind, "text": text }],
    });
    // The lists show no words that do not count.
    let preview = (kind == REPLY_TEXT).then(|| truncate_preview(text, 160));
    let (item, _) = append_conversation_item_tx(
        conn,
        bot,
        "assistant_message",
        Some(turn),
        &payload,
        now_ms,
        preview.as_deref(),
        false,
    )?;
    Ok(Some(item))
}

pub(super) fn clear_tx(conn: &Connection, turn: &TurnId) -> Result<(), StoreError> {
    conn.execute(
        "UPDATE bot_turns SET shown_text = '' WHERE id = ?1 AND shown_text <> ''",
        [turn.as_str()],
    )?;
    Ok(())
}

/// What a turn showed before the Runtime ended stays in the conversation, also when the turn runs again.
pub(super) fn keep_all_tx(conn: &Connection, now_ms: i64) -> Result<(), StoreError> {
    let turns: Vec<(BotId, TurnId)> = {
        let mut stmt = conn.prepare(
            "SELECT bot_id, id FROM bot_turns WHERE shown_text <> '' AND finished_at IS NULL
             ORDER BY started_at ASC, id ASC",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok((sigo_store::row_id(row, 0)?, sigo_store::row_id(row, 1)?))
        })?;
        rows.collect::<Result<_, _>>()?
    };
    for (bot, turn) in turns {
        keep_tx(conn, &bot, &turn, REPLY_TEXT, now_ms)?;
    }
    Ok(())
}

impl super::TurnStore {
    pub async fn append_shown_text(&self, turn: &TurnId, text: String) -> Result<(), StoreError> {
        let turn = turn.clone();
        self.sqlite
            .write_async(move |conn| {
                conn.execute(
                    "UPDATE bot_turns SET shown_text = shown_text || ?1
                     WHERE id = ?2 AND finished_at IS NULL",
                    params![text, turn.as_str()],
                )?;
                Ok(())
            })
            .await
    }

    /// For a turn that goes on later, so that the text it showed does not vanish meanwhile. Messages that came
    /// after it began, and have no answer yet, stay below. Returns all that is new or has another place.
    pub(in crate::turns) async fn keep_shown_text(
        &self,
        bot: &BotId,
        turn: &TurnId,
        now_ms: i64,
    ) -> Result<Vec<BotConversationItem>, StoreError> {
        let (bot, turn) = (bot.clone(), turn.clone());
        self.sqlite
            .write_async(move |conn| {
                let tx = conn.transaction()?;
                let Some(kept) = keep_tx(&tx, &bot, &turn, REPLY_TEXT, now_ms)? else {
                    return Ok(Vec::new());
                };
                let mut items = super::joining::place_later_last_tx(&tx, &turn)?;
                items.push(kept);
                tx.commit()?;
                Ok(items)
            })
            .await
    }

    /// Keeps the text that the turn showed above the messages `joined`, which its model has now. What comes
    /// next answers them too. Returns all that is new or has another place.
    pub(in crate::turns) async fn keep_above_joined(
        &self,
        bot: &BotId,
        turn: &TurnId,
        joined: &[ConversationItemId],
        now_ms: i64,
    ) -> Result<Vec<BotConversationItem>, StoreError> {
        let (bot, turn, joined) = (bot.clone(), turn.clone(), joined.to_vec());
        self.sqlite
            .write_async(move |conn| {
                let tx = conn.transaction()?;
                let Some(kept) = keep_tx(&tx, &bot, &turn, REPLY_TEXT, now_ms)? else {
                    return Ok(Vec::new());
                };
                let moved = super::joining::place_below_kept_tx(&tx, &kept, &joined)?;
                tx.commit()?;
                Ok(moved.into_iter().chain([kept]).collect())
            })
            .await
    }
}

/// What a turn said before messages joined it. Its answer is this and the text that it ended with.
pub(in crate::turns) fn said_before_joined(
    conn: &Connection,
    turn: &TurnId,
) -> Result<Vec<String>, StoreError> {
    let mut stmt = conn.prepare(
        "SELECT json_extract(i.payload_json, '$.parts[0].text') FROM bot_conversation_items i
         WHERE i.turn_id = ?1 AND i.kind = 'assistant_message'
           AND json_extract(i.payload_json, '$.parts[0].kind') = 'text'
           AND EXISTS (SELECT 1 FROM bot_conversation_items m
                        WHERE m.turn_id = i.turn_id AND m.kind = 'user_message' AND m.seq > i.seq)
         ORDER BY i.seq",
    )?;
    let texts = stmt.query_map([turn.as_str()], |row| row.get(0))?;
    Ok(texts.collect::<rusqlite::Result<_>>()?)
}

/// The kind of the part that the text of a failed turn becomes.
pub(super) fn kind_after_failure(withdrawn: bool) -> &'static str {
    if withdrawn {
        REPLY_WITHDRAWN
    } else {
        REPLY_TEXT
    }
}
