//! Outside conversations belong to the Bot. Ending one closes admission and keeps its transcript.

use super::{StoreError, TurnStore};
use crate::OutsideAccess;
use rusqlite::{OptionalExtension, params};
use sigo_types::id::{BotId, ConversationId, TurnId};

impl TurnStore {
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
                "SELECT id FROM bot_turns WHERE conversation_id = ?1 AND status IN ('running', 'compacting', 'parked_decision')",
                [conversation.as_str()], |row| sigo_store::row_id(row, 0)
            ).optional()?;
            tx.commit()?;
            Ok(Some(active))
        }).await
    }
}
