//! What the owner does with a Side conversation: a name, putting it away, and deleting it
//! (ADR-0116). No other conversation takes any of the three.

use rusqlite::{Connection, params};
use sigo_store::{StoreError, row_id};
use sigo_types::id::{BotId, ConversationId, TurnId};

use super::machine::kind_if_there;
use super::side::{TITLE_CHARS, summary_conn};
use crate::presets::truncate_preview;
use crate::records::{BotConversationSummary, BotSummary, TitleSource};
use crate::store::query_bot_by_id;
use crate::turn_machine::{ConversationKind, OwnerScope};

/// The conversations that take no name, no archive and no delete from the owner.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NotSide {
    Main,
    Task,
    Routine,
    Outside,
}

/// What became of a change that the owner asked for.
#[derive(Debug)]
pub enum OwnerChange<T> {
    Done(T),
    Refused(NotSide),
    /// The Bot has no such conversation.
    Missing,
}

/// What a deleted Side conversation left behind.
#[derive(Debug)]
pub struct DeletedSide {
    /// `needs_you_count` and `unread` no longer count the conversation.
    pub bot: BotSummary,
    /// The turns that had not ended. Their rows are gone, so none starts again after a restart;
    /// one that still runs in this process has to be told.
    pub unfinished: Vec<TurnId>,
}

/// Why the owner cannot change this conversation. `None` for a Side conversation of the Bot.
fn refusal<T>(
    conn: &Connection,
    bot: &BotId,
    conversation: &ConversationId,
) -> Result<Option<OwnerChange<T>>, StoreError> {
    Ok(match kind_if_there(conn, bot, conversation)? {
        None => Some(OwnerChange::Missing),
        Some(ConversationKind::Owner(OwnerScope::Side)) => None,
        Some(ConversationKind::Owner(OwnerScope::Main)) => {
            Some(OwnerChange::Refused(NotSide::Main))
        }
        Some(ConversationKind::Owner(OwnerScope::Task)) => {
            Some(OwnerChange::Refused(NotSide::Task))
        }
        Some(ConversationKind::Owner(OwnerScope::Routine) | ConversationKind::Webhook { .. }) => {
            Some(OwnerChange::Refused(NotSide::Routine))
        }
        Some(ConversationKind::Outside(_)) => Some(OwnerChange::Refused(NotSide::Outside)),
    })
}

fn listed(
    conn: &Connection,
    bot: &BotId,
    conversation: &ConversationId,
) -> Result<BotConversationSummary, StoreError> {
    Ok(summary_conn(conn, bot, conversation)?.ok_or(rusqlite::Error::QueryReturnedNoRows)?)
}

impl super::TurnStore {
    /// The owner names a Side conversation, and the Bot never replaces that name. A blank name
    /// keeps the one the conversation has, and whoever gave it.
    pub async fn rename_side(
        &self,
        bot: &BotId,
        conversation: &ConversationId,
        title: &str,
    ) -> Result<OwnerChange<BotConversationSummary>, StoreError> {
        let (bot, conversation) = (bot.clone(), conversation.clone());
        let title = truncate_preview(title, TITLE_CHARS);
        self.sqlite
            .write_async(move |conn| {
                let tx = conn.transaction()?;
                if let Some(refused) = refusal(&tx, &bot, &conversation)? {
                    return Ok(refused);
                }
                if !title.is_empty() {
                    tx.execute(
                        "UPDATE bot_conversations SET title = ?3, title_source = ?4
                         WHERE bot_id = ?1 AND id = ?2",
                        params![
                            bot.as_str(),
                            conversation.as_str(),
                            title,
                            TitleSource::Owner.as_str()
                        ],
                    )?;
                }
                let summary = listed(&tx, &bot, &conversation)?;
                tx.commit()?;
                Ok(OwnerChange::Done(summary))
            })
            .await
    }

    /// The owner puts a Side conversation away. It keeps the time of the first archive until a
    /// new message brings it back.
    pub async fn archive_side(
        &self,
        bot: &BotId,
        conversation: &ConversationId,
        now_ms: i64,
    ) -> Result<OwnerChange<(BotConversationSummary, BotSummary)>, StoreError> {
        let (bot, conversation) = (bot.clone(), conversation.clone());
        self.sqlite
            .write_async(move |conn| {
                let tx = conn.transaction()?;
                if let Some(refused) = refusal(&tx, &bot, &conversation)? {
                    return Ok(refused);
                }
                tx.execute(
                    "UPDATE bot_conversations SET archived_at = COALESCE(archived_at, ?3)
                     WHERE bot_id = ?1 AND id = ?2",
                    params![bot.as_str(), conversation.as_str(), now_ms],
                )?;
                let summary = listed(&tx, &bot, &conversation)?;
                let bot =
                    query_bot_by_id(&tx, &bot)?.ok_or(rusqlite::Error::QueryReturnedNoRows)?;
                tx.commit()?;
                Ok(OwnerChange::Done((summary, bot)))
            })
            .await
    }

    /// Deletes a Side conversation in one transaction: its row, and with it its items, turns,
    /// turn messages, tool records, cards, checkpoint and coding plan cursors. The Tasks that the
    /// Bot made there belong to the Bot and stay.
    pub async fn delete_side(
        &self,
        bot: &BotId,
        conversation: &ConversationId,
        now_ms: i64,
    ) -> Result<OwnerChange<DeletedSide>, StoreError> {
        let (bot, conversation) = (bot.clone(), conversation.clone());
        self.sqlite
            .write_async(move |conn| {
                let tx = conn.transaction()?;
                if let Some(refused) = refusal(&tx, &bot, &conversation)? {
                    return Ok(refused);
                }
                let unfinished = {
                    let mut stmt = tx.prepare(
                        "SELECT id FROM bot_turns WHERE bot_id = ?1 AND conversation_id = ?2
                           AND status IN ('running', 'compacting', 'queued', 'parked_decision')
                         ORDER BY rowid",
                    )?;
                    let rows = stmt.query_map([bot.as_str(), conversation.as_str()], |row| {
                        row_id(row, 0)
                    })?;
                    rows.collect::<rusqlite::Result<Vec<TurnId>>>()?
                };
                // A proposal names its card and nothing deletes it with the card. Its Task has a
                // row of its own and goes on without the link.
                tx.execute(
                    "DELETE FROM bot_task_proposals WHERE proposal_id IN
                        (SELECT id FROM bot_decision_cards WHERE scope_id = ?1 AND conversation_id = ?2)",
                    [bot.as_str(), conversation.as_str()],
                )?;
                tx.execute(
                    "INSERT INTO bot_deleted_sides (bot_id, conversation_id, opened_by_operation)
                     SELECT bot_id, id, opened_by_operation FROM bot_conversations
                     WHERE bot_id = ?1 AND id = ?2",
                    [bot.as_str(), conversation.as_str()],
                )?;
                tx.execute(
                    "DELETE FROM bot_conversations WHERE bot_id = ?1 AND id = ?2 AND scope = 'side'",
                    [bot.as_str(), conversation.as_str()],
                )?;
                super::recompute_needs_you_count_tx(&tx, &bot, now_ms)?;
                let bot = query_bot_by_id(&tx, &bot)?.ok_or(rusqlite::Error::QueryReturnedNoRows)?;
                tx.commit()?;
                Ok(OwnerChange::Done(DeletedSide { bot, unfinished }))
            })
            .await
    }
}
