//! The owner renames, archives and deletes a Side conversation (ADR-0116).

use sigo_types::id::{BotId, ConversationId};

use super::store::{NotSide, OwnerChange};
use super::{TurnCommandError, TurnEngine, bot_summary_to_json};
use crate::records::{BotConversationSummary, BotSummary};

/// What the owner asked of a conversation, as the refusal says it.
#[derive(Debug, Clone, Copy)]
enum Asked {
    Rename,
    Archive,
    Delete,
}

fn done<T>(asked: Asked, change: OwnerChange<T>) -> Result<T, TurnCommandError> {
    match change {
        OwnerChange::Done(done) => Ok(done),
        OwnerChange::Refused(why) => Err(TurnCommandError::NotSide {
            asked: match asked {
                Asked::Rename => "renamed",
                Asked::Archive => "archived",
                Asked::Delete => "deleted",
            },
            this_is: match why {
                NotSide::Main => "The Main conversation",
                NotSide::Task => "The conversation of a Task",
                NotSide::Routine => "A Routine conversation",
                NotSide::Outside => "An Outside conversation",
            },
        }),
        OwnerChange::Missing => Err(TurnCommandError::ConversationNotFound),
    }
}

impl TurnEngine {
    pub(super) async fn rename_side(
        &self,
        bot: &BotId,
        conversation: &ConversationId,
        title: &str,
    ) -> Result<BotConversationSummary, TurnCommandError> {
        let store = &self.core.turn_store;
        let renamed = store.rename_side(bot, conversation, title).await?;
        let summary = done(Asked::Rename, renamed)?;
        self.emit_conversation_updated(bot, conversation).await;
        Ok(summary)
    }

    pub(super) async fn archive_side(
        &self,
        bot: &BotId,
        conversation: &ConversationId,
    ) -> Result<(BotConversationSummary, BotSummary), TurnCommandError> {
        let store = &self.core.turn_store;
        let archived = store
            .archive_side(bot, conversation, self.core.now_ms())
            .await?;
        let archived = done(Asked::Archive, archived)?;
        // The Bot no longer counts what is unread there.
        self.emit_bots_updated().await;
        self.emit_conversation_updated(bot, conversation).await;
        Ok(archived)
    }

    /// `false` when the conversation was deleted before.
    pub(super) async fn delete_side(
        &self,
        bot: &BotId,
        conversation: &ConversationId,
    ) -> Result<(bool, BotSummary), TurnCommandError> {
        // No message is admitted and no turn begins to run there while it goes.
        let admission = self.admission(conversation).lock_owned().await;
        let store = &self.core.turn_store;
        let deleted = store
            .delete_side(bot, conversation, self.core.now_ms())
            .await?;
        let deleted = match deleted {
            // Deleted before, as by the same call from another device.
            OwnerChange::Missing => {
                let bot = self.core.bot_store.get_bot(bot).await?;
                return Ok((false, bot.ok_or(TurnCommandError::BotNotFound)?));
            }
            change => done(Asked::Delete, change)?,
        };
        // The rows of these turns are gone, so whatever a run still writes finds no turn and is
        // refused, and no restart finds a turn to begin again. Each run is told to end now and is
        // taken off the list of what the Bot works on.
        for turn in &deleted.unfinished {
            self.supervisor.cancel_matching(bot, turn).await;
            if let Some(ended) = self.supervisor.take_parked(bot, turn).await {
                ended.cancel();
            }
            self.overheard.forget(turn);
        }
        self.summaries.give_up(|_, one| one == conversation);
        drop(admission);
        // After their rows are gone: a crash between the two leaves files that nothing names, which
        // the next start deletes, and never a message without its file.
        self.core.forget_deleted_conversations().await;
        let rev = self.next_revision();
        self.emit_event(
            "conversation_deleted",
            rev,
            Some(bot),
            &serde_json::json!({
                "kind": "conversation_deleted",
                "revision": rev,
                "botId": bot,
                "conversationId": conversation,
                "bot": bot_summary_to_json(&deleted.bot),
            }),
        );
        self.emit_bots_updated().await;
        // A turn of another conversation may have waited for the slot of the deleted one.
        self.release_slot(bot, conversation).await;
        Ok((true, deleted.bot))
    }
}
