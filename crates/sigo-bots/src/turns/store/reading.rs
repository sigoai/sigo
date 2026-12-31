//! What a conversation of a Bot with its owner shows to another one of them (ADR-0116). The tool
//! that reads a conversation works on these paths. An Outside conversation is never among them.

use rusqlite::{Connection, OptionalExtension, params};
use serde_json::Value;
use sigo_store::{StoreError, row_id};
use sigo_types::id::{BotId, ConversationId};

use crate::store::map_item_row;
use crate::turn_machine::OwnerScope;

/// How many messages one read looks at before it counts their characters.
const PART_ROWS: u32 = 200;

/// One message as another conversation reads it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ReadMessage {
    pub seq: u32,
    pub from_owner: bool,
    pub text: String,
    pub created_at: i64,
    /// Its turn held text from outside, or is not known, so what was said in it is data and no instruction.
    pub untrusted: bool,
}

/// A part of one conversation, oldest message first.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ConversationPart {
    pub scope: OwnerScope,
    /// Empty for Main and for a Routine conversation.
    pub title: String,
    pub archived: bool,
    pub messages: Vec<ReadMessage>,
    /// How many messages come before the first of `messages`.
    pub earlier: u32,
}

/// The newest messages before the item `before` that fit into `chars` characters. The newest of
/// them is always there, cut to `chars` when it is longer. `None` when the Bot has no such
/// conversation with its owner.
pub(crate) fn read_part_conn(
    conn: &Connection,
    bot: &BotId,
    conversation: &ConversationId,
    before: Option<u32>,
    chars: usize,
) -> Result<Option<ConversationPart>, StoreError> {
    let found = conn
        .query_row(
            "SELECT scope, title, archived_at IS NOT NULL FROM bot_conversations
             WHERE bot_id = ?1 AND id = ?2 AND kind = 'owner'",
            [bot.as_str(), conversation.as_str()],
            |row| {
                Ok((
                    OwnerScope::parse(&row.get::<_, String>(0)?)
                        .ok_or(rusqlite::Error::InvalidQuery)?,
                    row.get::<_, Option<String>>(1)?.unwrap_or_default(),
                    row.get::<_, bool>(2)?,
                ))
            },
        )
        .optional()?;
    let Some((scope, title, archived)) = found else {
        return Ok(None);
    };
    // The column without a value is what came with the message: an Attachment is seen in its own
    // conversation only (ADR-0124), so another one reads neither its name nor its id.
    // A message of a turn that is not here, because the Bot moved, is untrusted: only the turn says
    // what it was based on. Sigo writes messages of no turn itself, and the greeting, which is the
    // second item of Main and names a turn that never was.
    let mut stmt = conn.prepare(
        "SELECT i.id, i.bot_id, i.seq, i.kind, i.turn_id, i.payload_json, i.created_at,
                i.conversation_id, NULL,
                COALESCE((SELECT t.tainted FROM bot_turns t WHERE t.id = i.turn_id),
                    i.turn_id IS NOT NULL
                        AND NOT (?4 AND i.seq = 2 AND i.kind = 'assistant_message'))
         FROM bot_conversation_items i
         WHERE i.conversation_id = ?1 AND i.kind IN ('user_message', 'assistant_message')
           AND (?2 IS NULL OR i.seq < ?2)
         ORDER BY i.seq DESC LIMIT ?3",
    )?;
    let mut rows = stmt.query(params![
        conversation.as_str(),
        before,
        PART_ROWS,
        scope == OwnerScope::Main
    ])?;
    let mut messages = Vec::new();
    let mut left = chars;
    while let Some(row) = rows.next()? {
        let item = map_item_row(row)?;
        let from_owner = item.kind == "user_message";
        let mut text = if from_owner {
            let quote = serde_json::from_str::<Value>(&item.payload_json)
                .ok()
                .and_then(|payload| Some(payload.get("quote")?.as_str()?.to_owned()));
            match quote {
                Some(quote) => format!("{}\n(quoting: {quote})", item.text),
                None => item.text,
            }
        } else {
            let said = item.parts.iter().filter(|part| part.kind == "text");
            said.map(|part| part.text.as_str())
                .collect::<Vec<_>>()
                .join("\n")
        };
        if text.trim().is_empty() {
            continue;
        }
        let untrusted = matches!(scope, OwnerScope::Routine | OwnerScope::Task) || row.get(9)?;
        let length = text.chars().count();
        if length > left {
            if !messages.is_empty() {
                break;
            }
            text = text.chars().take(left).collect();
            text.push_str("\n[The rest of this message is cut.]");
        }
        left = left.saturating_sub(length);
        messages.push(ReadMessage {
            seq: item.seq,
            from_owner,
            text,
            created_at: item.created_at,
            untrusted,
        });
    }
    let earlier = match messages.last() {
        Some(oldest) => conn.query_row(
            "SELECT COUNT(*) FROM bot_conversation_items
             WHERE conversation_id = ?1 AND kind IN ('user_message', 'assistant_message')
               AND seq < ?2",
            params![conversation.as_str(), oldest.seq],
            |row| row.get(0),
        )?,
        None => 0,
    };
    messages.reverse();
    Ok(Some(ConversationPart {
        scope,
        title,
        archived,
        messages,
        earlier,
    }))
}

impl super::TurnStore {
    /// A part of one conversation of the Bot with its owner. See [`read_part_conn`].
    pub(crate) async fn read_part(
        &self,
        bot: &BotId,
        conversation: &ConversationId,
        before: Option<u32>,
        chars: usize,
    ) -> Result<Option<ConversationPart>, StoreError> {
        let (bot, conversation) = (bot.clone(), conversation.clone());
        self.sqlite
            .read_async(move |conn| read_part_conn(conn, &bot, &conversation, before, chars))
            .await
    }

    /// The Routine conversations of the Bot that exist.
    pub(crate) async fn routine_conversations(
        &self,
        bot: &BotId,
    ) -> Result<Vec<ConversationId>, StoreError> {
        let bot = bot.clone();
        self.sqlite
            .read_async(move |conn| {
                let mut stmt = conn.prepare(
                    "SELECT id FROM bot_conversations WHERE bot_id = ?1 AND scope = 'routine'",
                )?;
                let rows = stmt.query_map([bot.as_str()], |row| row_id(row, 0))?;
                Ok(rows.collect::<rusqlite::Result<_>>()?)
            })
            .await
    }
}
