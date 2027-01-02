//! The session of a CLI that a conversation goes on with, and how much of the conversation it has read.

use rusqlite::{OptionalExtension, params};
use sigo_store::row_id;
use sigo_types::id::{BotId, ConversationId};

use super::{
    BrainMessage, CliCursorRecord, CliCursorResolution, CliSessionBasis, StoreError, TurnStore,
    compute_cli_cursor_prefix_hash,
};
use crate::attachments::PicturesSeen;
use crate::memory::HeldMemory;

impl TurnStore {
    pub async fn get_cli_cursor(
        &self,
        conversation: &ConversationId,
        adapter: &str,
        compaction_epoch: u32,
    ) -> Result<Option<CliCursorRecord>, StoreError> {
        let conversation = conversation.clone();
        let adapter = adapter.to_owned();
        self.sqlite
            .read_async(move |conn| {
                conn.query_row(
                    "SELECT bot_id, adapter, compaction_epoch, cli_session_id,
                        synced_message_count, prefix_hash, updated_at, memory_begun_with,
                        memory_known, memory_told_through
                 FROM bot_cli_cursors
                 WHERE conversation_id = ?1 AND adapter = ?2 AND compaction_epoch = ?3",
                    params![conversation.as_str(), adapter, compaction_epoch],
                    |r| {
                        Ok(CliCursorRecord {
                            conversation_id: conversation.clone(),
                            bot_id: row_id(r, 0)?,
                            adapter: r.get(1)?,
                            compaction_epoch: r.get(2)?,
                            cli_session_id: row_id(r, 3)?,
                            synced_message_count: r.get(4)?,
                            prefix_hash: r.get(5)?,
                            updated_at: r.get(6)?,
                            memory: HeldMemory {
                                begun_with: r.get(7)?,
                                known: r.get(8)?,
                                told_through: r.get(9)?,
                            },
                        })
                    },
                )
                .optional()
                .map_err(StoreError::from)
            })
            .await
    }

    /// Resolves whether a durable SQLite CLI session cursor exists for `(conversation_id, adapter,
    /// compaction_epoch)` and matches `(basis, messages[..synced_message_count])`.
    /// Stale or mismatched cursors are deleted so the caller cleanly re-seeds a fresh session.
    pub(crate) async fn resolve_cli_cursor(
        &self,
        conversation: &ConversationId,
        compaction_epoch: u32,
        basis: CliSessionBasis<'_>,
        messages: &[BrainMessage],
    ) -> Result<CliCursorResolution, StoreError> {
        let Some(cursor) = self
            .get_cli_cursor(conversation, basis.adapter, compaction_epoch)
            .await?
        else {
            return Ok(CliCursorResolution::Seed);
        };
        let synced = cursor.synced_message_count as usize;
        if synced > 0
            && let Some(synced_messages) = messages.get(..synced)
        {
            let expected = compute_cli_cursor_prefix_hash(basis, synced_messages);
            if expected == cursor.prefix_hash {
                return Ok(CliCursorResolution::Resume {
                    cli_session_id: cursor.cli_session_id,
                    delta_start_index: synced,
                });
            }
        }
        // Model or tools changed, system prompt edited, or transcript rewound/diverged: purge stale cursor.
        self.delete_cli_cursor(conversation, basis.adapter).await?;
        Ok(CliCursorResolution::Seed)
    }

    /// Does nothing when a picture that the session may hold was removed meanwhile. The next turn
    /// then starts a new session.
    pub(crate) async fn upsert_cli_cursor(
        &self,
        cursor: CliCursorRecord,
        pictures: PicturesSeen,
    ) -> Result<(), StoreError> {
        self.sqlite
            .write_async(move |conn| {
                if !pictures.still_there() {
                    return Ok(());
                }
                let tx = conn.transaction()?;
                // Purge cursors belonging to other adapters or superseded compaction epochs for this conversation.
                tx.execute(
                    "DELETE FROM bot_cli_cursors
                 WHERE conversation_id = ?1 AND (adapter != ?2 OR compaction_epoch != ?3)",
                    params![
                        cursor.conversation_id.as_str(),
                        cursor.adapter,
                        cursor.compaction_epoch
                    ],
                )?;
                tx.execute(
                    "INSERT INTO bot_cli_cursors (
                    bot_id, conversation_id, adapter, compaction_epoch, cli_session_id,
                    synced_message_count, prefix_hash, updated_at, memory_begun_with,
                    memory_known, memory_told_through
                 ) VALUES (?1, ?8, ?2, ?3, ?4, ?5, ?6, ?7, ?9, ?10, ?11)
                 ON CONFLICT (conversation_id, adapter, compaction_epoch) DO UPDATE SET
                    cli_session_id = excluded.cli_session_id,
                    synced_message_count = excluded.synced_message_count,
                    prefix_hash = excluded.prefix_hash,
                    updated_at = excluded.updated_at,
                    memory_begun_with = excluded.memory_begun_with,
                    memory_known = excluded.memory_known,
                    memory_told_through = excluded.memory_told_through",
                    params![
                        cursor.bot_id.as_str(),
                        cursor.adapter,
                        cursor.compaction_epoch,
                        cursor.cli_session_id.as_str(),
                        cursor.synced_message_count,
                        cursor.prefix_hash,
                        cursor.updated_at,
                        cursor.conversation_id.as_str(),
                        cursor.memory.begun_with,
                        cursor.memory.known,
                        cursor.memory.told_through,
                    ],
                )?;
                tx.commit()?;
                Ok(())
            })
            .await
    }

    pub async fn delete_cli_cursor(
        &self,
        conversation: &ConversationId,
        adapter: &str,
    ) -> Result<(), StoreError> {
        let conversation = conversation.clone();
        let adapter = adapter.to_owned();
        self.sqlite
            .write_async(move |conn| {
                conn.execute(
                    "DELETE FROM bot_cli_cursors WHERE conversation_id = ?1 AND adapter = ?2",
                    params![conversation.as_str(), adapter],
                )?;
                Ok(())
            })
            .await
    }

    pub async fn delete_all_cli_cursors_for_bot(&self, bot_id: &BotId) -> Result<(), StoreError> {
        let bot_id = bot_id.to_owned();
        self.sqlite
            .write_async(move |conn| {
                conn.execute(
                    "DELETE FROM bot_cli_cursors WHERE bot_id = ?1",
                    params![bot_id.as_str()],
                )?;
                Ok(())
            })
            .await
    }
}
