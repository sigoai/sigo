//! Side conversations in a Bot migration bundle: each moves whole, with its title, its place in
//! the list and the operation that created it, so its first message is not accepted twice.
use std::collections::HashSet;

use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sigo_store::StoreError;
use sigo_types::id::{BotId, ConversationId, OperationId};

use super::migration::{BotMigrationBundle, ContextMigrationData, MigrationError};
use crate::records::TitleSource;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SideMigrationData {
    pub id: ConversationId,
    pub title: String,
    pub title_source: TitleSource,
    pub archived_at: Option<i64>,
    pub opened_by_operation: OperationId,
    pub last_activity_at: i64,
    pub last_message_preview: String,
    pub read_seq: u32,
    pub items: Vec<Value>,
    pub context: ContextMigrationData,
}

impl SideMigrationData {
    pub(super) fn read_all(conn: &Connection, bot: &BotId) -> Result<Vec<Self>, StoreError> {
        let mut stmt = conn.prepare(
            "SELECT id, title, title_source, archived_at, opened_by_operation, last_activity_at,
                last_message_preview, read_seq
             FROM bot_conversations WHERE bot_id = ?1 AND scope = 'side' ORDER BY rowid",
        )?;
        let mut rows = stmt.query([bot.as_str()])?;
        let mut sides = Vec::new();
        while let Some(row) = rows.next()? {
            let id: ConversationId = sigo_store::row_id(row, 0)?;
            let title_source = TitleSource::parse(&row.get::<_, String>(2)?)
                .ok_or(rusqlite::Error::InvalidQuery)?;
            let tainted = crate::turns::store::load_conversation_state_conn(conn, &id, "")?
                .is_some_and(|state| state.context_tainted());
            let items = crate::store::query_items_by_conversation(conn, &id)?;
            sides.push(Self {
                title: row.get(1)?,
                title_source,
                archived_at: row.get(3)?,
                opened_by_operation: sigo_store::row_id(row, 4)?,
                last_activity_at: row.get(5)?,
                last_message_preview: row.get(6)?,
                read_seq: row.get(7)?,
                items: items.iter().map(super::migration::bundled_item).collect(),
                context: ContextMigrationData::read(conn, &id, tainted)?,
                id,
            });
        }
        Ok(sides)
    }

    /// Writes the conversation row. The caller adds the items and the context, as it does for
    /// every conversation.
    pub(super) fn restore(&self, tx: &Connection, bot: &BotId) -> Result<i64, StoreError> {
        let last_seq = self
            .items
            .last()
            .and_then(|item| item["seq"].as_i64())
            .unwrap_or(0);
        tx.execute(
            "INSERT INTO bot_conversations (id, bot_id, kind, scope, title, title_source,
                archived_at, opened_by_operation, last_activity_at, last_message_preview,
                read_seq, last_message_seq)
             VALUES (?1, ?2, 'owner', 'side', ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![
                self.id.as_str(),
                bot.as_str(),
                self.title,
                self.title_source.as_str(),
                self.archived_at,
                self.opened_by_operation.as_str(),
                self.last_activity_at,
                self.last_message_preview,
                self.read_seq,
                last_seq
            ],
        )?;
        Ok(last_seq)
    }
}

/// A Side conversation has an ID of its own, a title, the operation that only it was created by,
/// and items that are all its own, in order.
pub(super) fn validate(
    bundle: &BotMigrationBundle,
    bot: &BotId,
    ids: &mut HashSet<ConversationId>,
) -> Result<(), MigrationError> {
    let mut operations = HashSet::new();
    for side in &bundle.core.side_conversations {
        if !ids.insert(side.id.clone())
            || side.title.trim().is_empty()
            || !operations.insert(&side.opened_by_operation)
        {
            return Err(MigrationError::BundleMismatch);
        }
        validate_items(&side.items, bot, &side.id)?;
    }
    Ok(())
}

/// The items are of this conversation of the Bot, in order.
pub(super) fn validate_items(
    items: &[Value],
    bot: &BotId,
    conversation: &ConversationId,
) -> Result<(), MigrationError> {
    let mut seq = 0;
    for item in items {
        let next = item["seq"].as_u64().ok_or(MigrationError::BundleMismatch)?;
        if next <= seq
            || item["botId"] != bot.as_str()
            || item["conversationId"] != conversation.as_str()
        {
            return Err(MigrationError::BundleMismatch);
        }
        seq = next;
    }
    Ok(())
}
