//! Messages that are so old that their owner is asked first whether they still want an answer, whatever they
//! waited for (decision 0277).
use rusqlite::{Connection, OptionalExtension, params};
use sigo_store::{StoreError, row_id};
use sigo_types::id::{BotId, ConversationId, ConversationItemId, TurnId};

use super::TurnStore;
use super::waits::json;
use crate::records::WaitReason;

/// From when the owner is asked whether a message is still wanted.
const ASKS_AFTER_MS: i64 = 6 * 60 * 60 * 1000;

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

/// The owner says that they want a message whose turn is over.
pub(super) fn want_tx(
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

impl TurnStore {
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
}
