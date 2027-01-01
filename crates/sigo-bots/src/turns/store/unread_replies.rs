//! The answers that nobody has looked at, for a notification.

use rusqlite::params;
use sigo_store::{row_id, row_optional_id};
use sigo_types::id::{BotId, ConversationId, TaskId, TurnId};

use super::{StoreError, TurnStore};
use crate::presets::truncate_preview;
use crate::turn_machine::OwnerScope;

/// As much of an answer as a phone shows.
const MAX_REPLY_CHARS: usize = 300;
const MAX_REPLIES: u32 = 50;

/// An answer to a message that the owner wrote in Sigo. No device has shown it to them yet.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UnreadReply {
    pub bot_id: BotId,
    pub turn_id: TurnId,
    pub conversation_id: ConversationId,
    pub scope: OwnerScope,
    /// What the conversation is called. Main has no title.
    pub title: Option<String>,
    /// The Task that a Task conversation is about.
    pub task_id: Option<TaskId>,
    pub text: String,
    pub finished_at: i64,
}

impl TurnStore {
    /// The answers that came after `since`, oldest first, one for each turn. The chat app of a message
    /// from there shows its answer itself, and what the Bot says unasked has notices of its own.
    pub(crate) async fn unread_replies(&self, since: i64) -> Result<Vec<UnreadReply>, StoreError> {
        self.sqlite
            .read_async(move |conn| {
                let mut stmt = conn.prepare(
                    "SELECT t.bot_id, t.id, c.id, c.scope, c.title, c.task_id,
                            json_extract(i.payload_json, '$.parts[0].text'), t.finished_at,
                            MAX(i.seq)
                     FROM bot_turns t
                     JOIN bot_conversations c ON c.id = t.conversation_id AND c.kind = 'owner'
                     JOIN bot_conversation_items i
                       ON i.turn_id = t.id AND i.conversation_id = c.id
                      AND i.kind = 'assistant_message' AND i.seq > c.read_seq
                     WHERE t.status = 'done' AND t.finished_at > ?1
                       AND EXISTS (SELECT 1 FROM bot_conversation_items m
                                    WHERE m.turn_id = t.id AND m.kind = 'user_message')
                       AND NOT EXISTS (SELECT 1 FROM bot_conversation_items m
                                        WHERE m.turn_id = t.id AND m.kind = 'user_message'
                                          AND json_extract(m.payload_json, '$.source.kind')
                                              IS NOT 'trusted_device')
                     GROUP BY t.id ORDER BY t.finished_at DESC LIMIT ?2",
                )?;
                let rows = stmt.query_map(params![since, MAX_REPLIES], |row| {
                    let scope: String = row.get(3)?;
                    let title: Option<String> = row.get(4)?;
                    let text: Option<String> = row.get(6)?;
                    Ok(UnreadReply {
                        bot_id: row_id(row, 0)?,
                        turn_id: row_id(row, 1)?,
                        conversation_id: row_id(row, 2)?,
                        scope: OwnerScope::parse(&scope).unwrap_or(OwnerScope::Main),
                        title: title.filter(|title| !title.is_empty()),
                        task_id: row_optional_id(row, 5)?,
                        text: truncate_preview(&text.unwrap_or_default(), MAX_REPLY_CHARS),
                        finished_at: row.get(7)?,
                    })
                })?;
                let mut replies = rows.collect::<rusqlite::Result<Vec<_>>>()?;
                replies.retain(|reply| !reply.text.is_empty());
                replies.reverse();
                Ok(replies)
            })
            .await
    }
}
