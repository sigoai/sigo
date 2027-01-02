//! `bot_memory_changes` in `bots.sqlite`. Rows are only added, and go with their Bot.

use rusqlite::{Connection, params};
use sigo_store::{StoreError, row_id, row_optional_id};
use sigo_types::id::{BotId, ConversationId, TurnId};

use super::Saved;
use super::log::MemoryChange;
use crate::records::BotSummary;
use crate::store::{BotStore, query_bot_by_id};
use crate::turns::MessageSource;

fn collect(
    conn: &Connection,
    filter: &str,
    values: impl rusqlite::Params,
) -> Result<Vec<MemoryChange>, StoreError> {
    let mut stmt = conn.prepare(&format!(
        "SELECT id, note_id, before_words, after_words, removed_lines, below_line,
                conversation_id, turn_id, undoes, created_at
         FROM bot_memory_changes WHERE {filter} ORDER BY seq"
    ))?;
    let rows = stmt.query_map(values, |row| {
        // The words of older receipts are as they were written.
        let words = |text: Option<String>| text.map(|text| super::notes::words(&text));
        Ok(MemoryChange {
            id: row.get(0)?,
            note_id: row_id(row, 1)?,
            before: words(row.get(2)?),
            after: words(row.get(3)?),
            removed_lines: row.get(4)?,
            below_line: row.get(5)?,
            conversation_id: row_optional_id(row, 6)?,
            turn_id: row_optional_id(row, 7)?,
            undoes: row.get(8)?,
            created_at: row.get(9)?,
        })
    })?;
    Ok(rows.collect::<Result<_, _>>()?)
}

/// Every change of the memory of a Bot, oldest first.
pub(crate) fn read_changes(
    conn: &Connection,
    bot: &BotId,
) -> Result<Vec<MemoryChange>, StoreError> {
    collect(conn, "bot_id = ?1", [bot.as_str()])
}

/// What a turn changed in the memory.
pub(crate) fn changes_of_turn(
    conn: &Connection,
    bot: &BotId,
    turn: &TurnId,
) -> Result<Vec<MemoryChange>, StoreError> {
    collect(
        conn,
        "bot_id = ?1 AND turn_id = ?2",
        [bot.as_str(), turn.as_str()],
    )
}

pub(crate) fn insert_changes(
    conn: &Connection,
    bot: &BotId,
    changes: &[MemoryChange],
) -> Result<(), StoreError> {
    let mut stmt = conn.prepare(
        "INSERT INTO bot_memory_changes
            (bot_id, id, note_id, before_words, after_words, removed_lines, below_line,
             conversation_id, turn_id, undoes, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
    )?;
    for change in changes {
        stmt.execute(params![
            bot.as_str(),
            change.id,
            change.note_id.as_str(),
            change.before,
            change.after,
            change.removed_lines,
            change.below_line,
            change.conversation_id.as_ref().map(ConversationId::as_str),
            change.turn_id.as_ref().map(TurnId::as_str),
            change.undoes,
            change.created_at,
        ])?;
    }
    Ok(())
}

impl BotStore {
    pub(super) async fn memory_changes(
        &self,
        bot: &BotId,
    ) -> Result<Vec<MemoryChange>, StoreError> {
        let bot = bot.clone();
        self.sqlite()
            .read_async(move |conn| read_changes(conn, &bot))
            .await
    }

    /// Adds changes, and says on the row of the Bot who saved its memory. `None` when it is gone.
    pub(super) async fn record_memory(
        &self,
        bot: &BotId,
        changes: Vec<MemoryChange>,
        saved: Option<Saved>,
    ) -> Result<Option<BotSummary>, StoreError> {
        let bot = bot.clone();
        self.sqlite()
            .write_async(move |conn| {
                let tx = conn.transaction()?;
                insert_changes(&tx, &bot, &changes)?;
                if let Some(saved) = saved {
                    tx.execute(
                        "UPDATE bot_bots
                         SET memory_updated_at = ?1, memory_updated_by = ?2,
                             memory_note_count = ?3, updated_at = ?1
                         WHERE id = ?4",
                        params![saved.at, saved.by, saved.note_count, bot.as_str()],
                    )?;
                }
                let bot = query_bot_by_id(&tx, &bot)?;
                tx.commit()?;
                Ok(bot)
            })
            .await
    }

    /// What the owner themself wrote in a turn after `since`. What they quoted or forwarded is text
    /// of others.
    pub(super) async fn owner_wrote_since(
        &self,
        turn: &TurnId,
        since: i64,
    ) -> Result<String, StoreError> {
        let turn = turn.clone();
        self.sqlite()
            .read_async(move |conn| {
                let mut stmt = conn.prepare(
                    "SELECT json_extract(payload_json, '$.text'),
                            json_extract(payload_json, '$.source')
                     FROM bot_conversation_items
                     WHERE turn_id = ?1 AND kind = 'user_message' AND created_at > ?2
                     ORDER BY seq",
                )?;
                let rows = stmt.query_map(params![turn.as_str(), since], |row| {
                    Ok((
                        row.get::<_, Option<String>>(0)?,
                        row.get::<_, Option<String>>(1)?,
                    ))
                })?;
                let mut wrote = Vec::new();
                for row in rows {
                    let (text, source) = row?;
                    let source = source.and_then(|it| serde_json::from_str(&it).ok());
                    let own = matches!(
                        source,
                        Some(MessageSource::TrustedDevice | MessageSource::ChatAccount { .. })
                    );
                    wrote.extend(text.filter(|_| own));
                }
                Ok(wrote.join("\n"))
            })
            .await
    }
}
