//! Outside conversations belong to the Bot. Ending one closes admission and keeps its transcript.

use super::machine::{apply_effect_tx, load_conversation_state_conn};
use super::{BotConversationItem, StoreError, TurnStore, map_item_row, short_hex_12};
use crate::OutsideAccess;
use crate::turn_machine::{TurnEvent, step};
use rusqlite::Connection;
use rusqlite::{OptionalExtension, params};
use sigo_types::id::{BotId, ConversationId, TurnId};
use sigo_types::time::UnixMs;

const OUTSIDE_IDLE_MS: i64 = 30 * 24 * 60 * 60 * 1000;

/// The latest message, not a later status update, starts the idle interval. A clean
/// checkpoint already covering that message makes the reset idempotent.
pub(super) fn expire_idle_tx(
    conn: &Connection,
    bot: &BotId,
    conversation: &ConversationId,
    now: i64,
) -> Result<Option<BotConversationItem>, StoreError> {
    let expired = conn.query_row(
        "SELECT EXISTS (
            SELECT 1 FROM bot_conversations c
            JOIN bot_conversation_items i ON i.conversation_id = c.id
            WHERE c.bot_id = ?1 AND c.id = ?2 AND c.kind = 'outside' AND c.ended = 0
                AND i.kind IN ('user_message', 'assistant_message')
                AND i.seq > COALESCE((SELECT MAX(seq) FROM bot_conversation_items
                    WHERE conversation_id = c.id AND kind = 'system_notice'
                      AND json_extract(payload_json, '$.code') = 'context_reset'), 0)
                AND NOT EXISTS (SELECT 1 FROM bot_turns WHERE conversation_id = c.id
                    AND status IN ('running','compacting','parked_decision','queued'))
            GROUP BY c.id HAVING MAX(i.created_at) <= ?3)",
        params![
            bot.as_str(),
            conversation.as_str(),
            now.saturating_sub(OUTSIDE_IDLE_MS)
        ],
        |row| row.get::<_, bool>(0),
    )?;
    if !expired {
        return Ok(None);
    }
    let Some(state) = load_conversation_state_conn(conn, conversation, "")? else {
        return Ok(None);
    };
    let (_, effects) =
        step(state, TurnEvent::StartCleanContext, UnixMs(now)).map_err(std::io::Error::other)?;
    for effect in &effects {
        apply_effect_tx(conn, effect)?;
    }
    Ok(Some(reset_marker(conn, bot, conversation, now)?))
}

pub(super) fn reset_marker(
    conn: &Connection,
    bot: &BotId,
    conversation: &ConversationId,
    now: i64,
) -> Result<BotConversationItem, StoreError> {
    let payload = serde_json::json!({"kind": "system_notice", "code": "context_reset", "text": "The Bot starts fresh here."});
    let id = format!("item_{}", short_hex_12());
    Ok(conn.query_row(
        "INSERT INTO bot_conversation_items (bot_id, conversation_id, seq, id, kind, payload_json, created_at)
         VALUES (?1, ?2, (SELECT COALESCE(MAX(seq), 0) + 1 FROM bot_conversation_items WHERE conversation_id = ?2),
                 ?3, 'system_notice', ?4, ?5)
         RETURNING id, bot_id, seq, kind, turn_id, payload_json, created_at, conversation_id",
        params![bot.as_str(), conversation.as_str(), id, payload.to_string(), now], map_item_row,
    )?)
}

impl TurnStore {
    pub(crate) async fn expire_idle_outside(
        &self,
        bot: &BotId,
        conversation: &ConversationId,
        now: i64,
    ) -> Result<Option<BotConversationItem>, StoreError> {
        let (bot, conversation) = (bot.clone(), conversation.clone());
        self.sqlite
            .write_async(move |conn| {
                let tx = conn.transaction()?;
                let marker = expire_idle_tx(&tx, &bot, &conversation, now)?;
                tx.commit()?;
                Ok(marker)
            })
            .await
    }

    pub(crate) async fn open_outside(
        &self,
        bot: &BotId,
        conversation: &ConversationId,
        title: String,
        source: String,
        access: OutsideAccess,
        now: i64,
    ) -> Result<bool, StoreError> {
        let access = match access {
            OutsideAccess::AnswerOnly => "answer_only",
            OutsideAccess::Read => "read",
        };
        let bot = bot.clone();
        let conversation = conversation.clone();
        self.sqlite.write_async(move |conn| {
            Ok(conn.execute(
                "INSERT INTO bot_conversations (id, bot_id, kind, access_level, title, source_label, last_activity_at)
                 SELECT ?1, id, 'outside', ?2, ?3, ?4, ?5 FROM bot_bots WHERE id = ?6",
                params![conversation.as_str(), access, title, source, now, bot.as_str()],
            )? != 0)
        }).await
    }

    pub(crate) async fn outside_source(
        &self,
        bot: &BotId,
        conversation: &ConversationId,
    ) -> Result<Option<String>, StoreError> {
        let bot = bot.clone();
        let conversation = conversation.clone();
        self.sqlite
            .read_async(move |conn| {
                Ok(conn
                    .query_row(
                        "SELECT source_label FROM bot_conversations
                 WHERE id = ?1 AND bot_id = ?2 AND kind = 'outside' AND ended = 0",
                        [conversation.as_str(), bot.as_str()],
                        |row| row.get(0),
                    )
                    .optional()?)
            })
            .await
    }

    pub(crate) async fn end_outside(
        &self,
        bot: &BotId,
        conversation: &ConversationId,
    ) -> Result<Option<Option<TurnId>>, StoreError> {
        let bot = bot.clone();
        let conversation = conversation.clone();
        self.sqlite.write_async(move |conn| {
            let tx = conn.transaction()?;
            let changed = tx.execute(
                "UPDATE bot_conversations SET ended = 1 WHERE id = ?1 AND bot_id = ?2 AND kind = 'outside'",
                [conversation.as_str(), bot.as_str()],
            )?;
            if changed == 0 {
                return Ok(None);
            }
            let active = tx.query_row(
                "SELECT id FROM bot_turns WHERE conversation_id = ?1 AND status IN ('running', 'compacting', 'parked_decision', 'queued')",
                [conversation.as_str()], |row| sigo_store::row_id(row, 0)
            ).optional()?;
            tx.commit()?;
            Ok(Some(active))
        }).await
    }
}
