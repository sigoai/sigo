//! Side conversations: the conversations that the owner opens for a topic (ADR-0116). The first
//! message creates one, in the transaction that stores the message, so none is ever empty.

use std::collections::HashSet;

use rusqlite::{Connection, OptionalExtension, Row, params};
use sigo_store::{StoreError, row_id};
use sigo_types::id::{BotId, ConversationId, OperationId, TurnId};

use crate::presets::truncate_preview;
use crate::records::{BotConversationSummary, TitleSource};
use crate::turn_machine::OwnerScope;

/// How long the title of a Side conversation is at most, from the first message or from the Bot.
pub(crate) const TITLE_CHARS: usize = 60;

/// The title of a Side conversation until the Bot or the owner names it.
pub(crate) fn first_words(message: &str) -> String {
    let title = truncate_preview(message, TITLE_CHARS);
    if title.is_empty() {
        "New conversation".to_owned()
    } else {
        title
    }
}

/// The Side conversation that the message of `operation` created, whatever ID it named then.
pub(super) fn opened_by(
    conn: &Connection,
    bot: &BotId,
    operation: &OperationId,
) -> Result<Option<ConversationId>, StoreError> {
    Ok(conn
        .query_row(
            "SELECT id FROM bot_conversations WHERE bot_id = ?1 AND opened_by_operation = ?2",
            [bot.as_str(), operation.as_str()],
            |row| row_id(row, 0),
        )
        .optional()?)
}

/// Whether the owner deleted the conversation that `operation` opened or that it names.
pub(super) fn was_deleted(
    conn: &Connection,
    bot: &BotId,
    named: &ConversationId,
    operation: &OperationId,
) -> Result<bool, StoreError> {
    Ok(conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM bot_deleted_sides
             WHERE bot_id = ?1 AND (conversation_id = ?2 OR opened_by_operation = ?3))",
        [bot.as_str(), named.as_str(), operation.as_str()],
        |row| row.get(0),
    )?)
}

/// Finds the Side conversation that a first message names, or creates it. `None` when the ID
/// belongs to another Bot or to a conversation of another kind. Every turn of the Bot can read the
/// title, so `message` is `None` for one with text from outside, which names nothing.
pub(super) fn open_tx(
    tx: &Connection,
    bot: &BotId,
    named: &ConversationId,
    operation: &OperationId,
    message: Option<&str>,
    now: i64,
) -> Result<Option<ConversationId>, StoreError> {
    if let Some(earlier) = opened_by(tx, bot, operation)? {
        return Ok(Some(earlier));
    }
    let taken = tx
        .query_row(
            "SELECT bot_id = ?2 AND scope IS 'side' FROM bot_conversations WHERE id = ?1",
            [named.as_str(), bot.as_str()],
            |row| row.get::<_, bool>(0),
        )
        .optional()?;
    if let Some(side_of_this_bot) = taken {
        return Ok(side_of_this_bot.then(|| named.clone()));
    }
    tx.execute(
        "INSERT INTO bot_conversations
            (id, bot_id, kind, scope, title, title_source, opened_by_operation, last_activity_at)
         VALUES (?1, ?2, 'owner', 'side', ?3, ?4, ?5, ?6)",
        params![
            named.as_str(),
            bot.as_str(),
            first_words(message.unwrap_or_default()),
            TitleSource::FirstWords.as_str(),
            operation.as_str(),
            now
        ],
    )?;
    Ok(Some(named.clone()))
}

const SUMMARY_COLUMNS: &str = "id, scope, title, title_source, last_message_preview, \
     last_message_seq, read_seq, last_activity_at, archived_at, summary_failed_at IS NOT NULL";

fn map_summary(row: &Row<'_>) -> rusqlite::Result<BotConversationSummary> {
    let invalid = || rusqlite::Error::InvalidQuery;
    let scope = OwnerScope::parse(&row.get::<_, String>(1)?).ok_or_else(invalid)?;
    let title_source = row
        .get::<_, Option<String>>(3)?
        .map(|source| TitleSource::parse(&source).ok_or_else(invalid))
        .transpose()?;
    let last_message_seq: u32 = row.get(5)?;
    let read_seq: u32 = row.get(6)?;
    Ok(BotConversationSummary {
        id: row_id(row, 0)?,
        scope,
        title: row.get::<_, Option<String>>(2)?.unwrap_or_default(),
        title_source,
        last_message_preview: row.get(4)?,
        last_message_seq,
        read_seq,
        unread: last_message_seq > read_seq,
        last_activity_at: row.get(7)?,
        archived_at: row.get(8)?,
        waiting_turn: None,
        summary_failed: row.get(9)?,
    })
}

/// Main first, then the Side conversations by their last message, the archived ones at the end.
pub(crate) fn list_conn(
    conn: &Connection,
    bot: &BotId,
) -> Result<Vec<BotConversationSummary>, StoreError> {
    let mut stmt = conn.prepare(&format!(
        "SELECT {SUMMARY_COLUMNS} FROM bot_conversations
         WHERE bot_id = ?1 AND kind = 'owner' AND scope IN ('main', 'side')
         ORDER BY scope = 'side', archived_at IS NOT NULL, last_activity_at DESC, id"
    ))?;
    let rows = stmt.query_map([bot.as_str()], map_summary)?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// One listed conversation: Main or a Side conversation.
pub(super) fn summary_conn(
    conn: &Connection,
    bot: &BotId,
    conversation: &ConversationId,
) -> Result<Option<BotConversationSummary>, StoreError> {
    let mut listed = conn
        .query_row(
            &format!(
                "SELECT {SUMMARY_COLUMNS} FROM bot_conversations
                 WHERE bot_id = ?1 AND id = ?2 AND kind = 'owner' AND scope IN ('main', 'side')"
            ),
            [bot.as_str(), conversation.as_str()],
            map_summary,
        )
        .optional()?;
    super::slots::add_waits(conn, bot, listed.as_mut_slice())?;
    Ok(listed)
}

impl super::TurnStore {
    /// The Side conversations of every Bot.
    pub(crate) async fn side_conversations(&self) -> Result<HashSet<ConversationId>, StoreError> {
        self.sqlite
            .read_async(move |conn| {
                let mut stmt = conn.prepare(
                    "SELECT id FROM bot_conversations WHERE kind = 'owner' AND scope = 'side'",
                )?;
                let rows = stmt.query_map([], |row| row_id(row, 0))?;
                Ok(rows.collect::<rusqlite::Result<_>>()?)
            })
            .await
    }

    /// The conversations of the Bot with its owner that a list shows.
    pub(crate) async fn owner_conversations(
        &self,
        bot: &BotId,
    ) -> Result<Vec<BotConversationSummary>, StoreError> {
        let bot = bot.clone();
        self.sqlite
            .read_async(move |conn| {
                let mut listed = list_conn(conn, &bot)?;
                super::slots::add_waits(conn, &bot, &mut listed)?;
                Ok(listed)
            })
            .await
    }

    /// One listed conversation. `None` for a Routine or an Outside conversation, which no list of
    /// the owner's conversations shows.
    pub(crate) async fn owner_conversation(
        &self,
        bot: &BotId,
        conversation: &ConversationId,
    ) -> Result<Option<BotConversationSummary>, StoreError> {
        let (bot, conversation) = (bot.clone(), conversation.clone());
        self.sqlite
            .read_async(move |conn| summary_conn(conn, &bot, &conversation))
            .await
    }

    /// The Bot names a Side conversation. Only a title that is still the beginning of the first
    /// message is replaced, so the Bot names a conversation once at most and never over the owner.
    pub(crate) async fn name_side_by_bot(
        &self,
        bot: &BotId,
        conversation: &ConversationId,
        title: String,
    ) -> Result<bool, StoreError> {
        let (bot, conversation) = (bot.clone(), conversation.clone());
        self.sqlite
            .write_async(move |conn| {
                let named = conn.execute(
                    "UPDATE bot_conversations SET title = ?3, title_source = ?4
                     WHERE bot_id = ?1 AND id = ?2 AND scope = 'side' AND title_source = ?5",
                    params![
                        bot.as_str(),
                        conversation.as_str(),
                        title,
                        TitleSource::Bot.as_str(),
                        TitleSource::FirstWords.as_str()
                    ],
                )?;
                Ok(named == 1)
            })
            .await
    }

    /// Whether `turn` is the first of its conversation that the Bot answers: no turn before it
    /// ended with an answer.
    pub(crate) async fn answers_first(
        &self,
        conversation: &ConversationId,
        turn: &TurnId,
    ) -> Result<bool, StoreError> {
        let (conversation, turn) = (conversation.clone(), turn.clone());
        self.sqlite
            .read_async(move |conn| {
                Ok(conn.query_row(
                    "SELECT NOT EXISTS (SELECT 1 FROM bot_turns
                     WHERE conversation_id = ?1 AND id <> ?2 AND status = 'done')",
                    [conversation.as_str(), turn.as_str()],
                    |row| row.get(0),
                )?)
            })
            .await
    }

    /// The Side conversation that the message of `operation` created earlier.
    pub(crate) async fn side_opened_by(
        &self,
        bot: &BotId,
        operation: &OperationId,
    ) -> Result<Option<ConversationId>, StoreError> {
        let (bot, operation) = (bot.clone(), operation.clone());
        self.sqlite
            .read_async(move |conn| opened_by(conn, &bot, &operation))
            .await
    }
}

#[cfg(test)]
mod tests {
    use super::first_words;

    #[test]
    fn a_title_is_the_beginning_of_the_first_message_on_one_line() {
        assert_eq!(first_words("  Plan the\n release  "), "Plan the release");
        let long = "word ".repeat(40);
        let title = first_words(&long);
        assert_eq!(title.chars().count(), 60);
        assert!(title.ends_with('\u{2026}'));
        assert_eq!(first_words(" \n "), "New conversation");
    }
}
