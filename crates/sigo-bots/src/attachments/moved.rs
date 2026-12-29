//! The records of Attachments in the migration bundle of a Bot. The bytes stay on the computer that
//! the Bot leaves (ADR-0124).

use std::collections::HashMap;

use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use sigo_store::{StoreError, row_id};
use sigo_types::id::{AttachmentId, BotId, ConversationId, ConversationItemId};

use super::storage::{RECORD, read_records};
use super::{Attachment, AttachmentBytes, AttachmentKind, RemovedReason};

/// An Attachment of a message, with all that a computer needs to take its bytes later. `record` says
/// where they are for the computer that wrote the bundle.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MovedAttachment {
    pub conversation_id: ConversationId,
    pub item_id: ConversationItemId,
    pub position: u32,
    /// Of the original.
    pub sha256: String,
    pub created_at: i64,
    pub record: Attachment,
}

/// The bytes that this computer has of a Bot, from before it left: their hash, and what they take.
pub(crate) struct BytesHere(HashMap<AttachmentId, (String, i64)>);

impl BytesHere {
    /// Read it before the Bot is replaced.
    pub(crate) fn read(conn: &Connection, bot: &BotId) -> Result<Self, StoreError> {
        let mut stmt = conn.prepare(
            "SELECT id, sha256, stored_size FROM bot_attachments
             WHERE bot_id = ?1 AND bytes = 'kept' AND item_id IS NOT NULL",
        )?;
        let rows = stmt.query_map([bot.as_str()], |row| {
            Ok((row_id(row, 0)?, (row.get(1)?, row.get(2)?)))
        })?;
        Ok(Self(rows.collect::<rusqlite::Result<_>>()?))
    }

    fn size_of(&self, moved: &MovedAttachment) -> Option<i64> {
        let (sha256, stored_size) = self.0.get(&moved.record.id)?;
        (*sha256 == moved.sha256).then_some(*stored_size)
    }
}

impl MovedAttachment {
    /// Every one that was sent. What is still staged stays behind with its composer.
    pub(crate) fn read_all(conn: &Connection, bot: &BotId) -> Result<Vec<Self>, StoreError> {
        let mut stmt = conn.prepare(&format!(
            "SELECT conversation_id, item_id, position, sha256, created_at,
                 json_array(json({RECORD}))
             FROM bot_attachments WHERE bot_id = ?1 AND item_id IS NOT NULL ORDER BY rowid"
        ))?;
        let mut rows = stmt.query([bot.as_str()])?;
        let mut all = Vec::new();
        while let Some(row) = rows.next()? {
            let record = read_records(&row.get::<_, String>(5)?)?.pop();
            all.push(Self {
                conversation_id: row_id(row, 0)?,
                item_id: row_id(row, 1)?,
                position: row.get(2)?,
                sha256: row.get(3)?,
                created_at: row.get(4)?,
                record: record.ok_or(rusqlite::Error::QueryReturnedNoRows)?,
            });
        }
        Ok(all)
    }

    /// Adds the record to its message, which is stored. Nothing carries bytes from one computer to
    /// the other yet, so they did not move, unless the Bot comes back to a computer that has them.
    pub(crate) fn restore(
        &self,
        conn: &Connection,
        bot: &BotId,
        here: &BytesHere,
    ) -> Result<(), StoreError> {
        let not_moved = RemovedReason::NotMoved;
        let (removed, stored_size) = match self.record.bytes {
            AttachmentBytes::Removed { reason } if reason != not_moved => (Some(reason), 0),
            _ => match here.size_of(self) {
                Some(stored_size) => (None, stored_size),
                None => (Some(not_moved), 0),
            },
        };
        let (width, height) = match self.record.kind {
            AttachmentKind::Image { width, height } => (Some(width), Some(height)),
            AttachmentKind::File => (None, None),
        };
        conn.execute(
            "INSERT INTO bot_attachments (id, bot_id, conversation_id, item_id, position, name,
                 media_type, size, sha256, width, height, quoted, bytes, removed_reason,
                 stored_size, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)",
            params![
                self.record.id.as_str(),
                bot.as_str(),
                self.conversation_id.as_str(),
                self.item_id.as_str(),
                self.position,
                self.record.name,
                self.record.media_type,
                i64::try_from(self.record.size).map_err(std::io::Error::other)?,
                self.sha256,
                width,
                height,
                self.record.quoted,
                if removed.is_some() { "removed" } else { "kept" },
                removed.map(RemovedReason::as_str),
                stored_size,
                self.created_at,
            ],
        )?;
        Ok(())
    }
}
