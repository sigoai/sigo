//! Task conversations in a Bot migration bundle: each moves whole, with the Task that it is about and
//! where the owner asked for that Task.
use std::collections::HashSet;

use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sigo_store::StoreError;
use sigo_types::id::{BotId, ConversationId, TaskId};

use super::migration::{BotMigrationBundle, ContextMigrationData, MigrationError};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskConversationMigrationData {
    pub id: ConversationId,
    pub task_id: TaskId,
    pub asked_in: Option<ConversationId>,
    pub last_activity_at: i64,
    pub last_message_preview: String,
    pub read_seq: u32,
    pub items: Vec<Value>,
    pub context: ContextMigrationData,
}

impl TaskConversationMigrationData {
    pub(super) fn read_all(conn: &Connection, bot: &BotId) -> Result<Vec<Self>, StoreError> {
        let mut stmt = conn.prepare(
            "SELECT id, task_id, asked_in, last_activity_at, last_message_preview, read_seq
             FROM bot_conversations WHERE bot_id = ?1 AND scope = 'task' ORDER BY rowid",
        )?;
        let mut rows = stmt.query([bot.as_str()])?;
        let mut all = Vec::new();
        while let Some(row) = rows.next()? {
            let id: ConversationId = sigo_store::row_id(row, 0)?;
            let items = crate::store::query_items_by_conversation(conn, &id)?;
            all.push(Self {
                task_id: sigo_store::row_id(row, 1)?,
                asked_in: sigo_store::row_optional_id(row, 2)?,
                last_activity_at: row.get(3)?,
                last_message_preview: row.get(4)?,
                read_seq: row.get(5)?,
                items: items.iter().map(super::migration::bundled_item).collect(),
                context: ContextMigrationData::read(conn, &id, true)?,
                id,
            });
        }
        Ok(all)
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
            "INSERT INTO bot_conversations (id, bot_id, kind, scope, task_id, asked_in,
                last_activity_at, last_message_preview, read_seq, last_message_seq)
             VALUES (?1, ?2, 'owner', 'task', ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                self.id.as_str(),
                bot.as_str(),
                self.task_id.as_str(),
                self.asked_in.as_ref().map(ConversationId::as_str),
                self.last_activity_at,
                self.last_message_preview,
                self.read_seq,
                last_seq
            ],
        )?;
        Ok(last_seq)
    }
}

/// A Task conversation has an ID and a Task of its own, and items that are all its own, in order.
pub(super) fn validate(
    bundle: &BotMigrationBundle,
    bot: &BotId,
    ids: &mut HashSet<ConversationId>,
) -> Result<(), MigrationError> {
    let mut tasks = HashSet::new();
    for conversation in &bundle.core.task_conversations {
        if !ids.insert(conversation.id.clone()) || !tasks.insert(&conversation.task_id) {
            return Err(MigrationError::BundleMismatch);
        }
        super::moved_side::validate_items(&conversation.items, bot, &conversation.id)?;
    }
    Ok(())
}
