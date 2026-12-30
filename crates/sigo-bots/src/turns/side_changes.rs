//! The owner renames, archives and deletes a Side conversation (ADR-0116).

use sigo_protocol::bots::v1::{
    ArchiveBotConversationRequest, ArchiveBotConversationResponse, DeleteBotConversationRequest,
    DeleteBotConversationResponse, RenameBotConversationRequest, RenameBotConversationResponse,
};
use sigo_rpc::Trailer;
use sigo_types::error::IntoDomainError;
use sigo_types::id::{BotId, ConversationId};

use super::store::{NotSide, OwnerChange};
use super::{TurnCommandError, TurnEngine, bot_summary_to_json};

/// What the owner asked of a conversation, as the refusal says it.
#[derive(Debug, Clone, Copy)]
enum Asked {
    Rename,
    Archive,
    Delete,
}

fn parse<T: std::str::FromStr>(value: &str, what: &'static str) -> Result<T, Trailer> {
    value
        .trim()
        .parse()
        .map_err(|_| super::rpc::invalid_request(what))
}

fn trailer(error: impl Into<TurnCommandError>) -> Trailer {
    error.into().into_domain_error().into()
}

fn done<T>(asked: Asked, change: OwnerChange<T>) -> Result<T, Trailer> {
    match change {
        OwnerChange::Done(done) => Ok(done),
        OwnerChange::Refused(why) => Err(trailer(TurnCommandError::NotSide {
            asked: match asked {
                Asked::Rename => "renamed",
                Asked::Archive => "archived",
                Asked::Delete => "deleted",
            },
            this_is: match why {
                NotSide::Main => "the Main conversation",
                NotSide::Routine => "a Routine conversation",
                NotSide::Outside => "an Outside conversation",
            },
        })),
        OwnerChange::Missing => Err(trailer(TurnCommandError::ConversationNotFound)),
    }
}

impl TurnEngine {
    pub async fn rename_conversation(
        &self,
        request: &RenameBotConversationRequest,
    ) -> Result<RenameBotConversationResponse, Trailer> {
        let bot: BotId = parse(&request.bot_id, "Invalid botId.")?;
        let conversation: ConversationId =
            parse(&request.conversation_id, "Invalid conversationId.")?;
        let store = &self.core.turn_store;
        let renamed = store.rename_side(&bot, &conversation, &request.title).await;
        let summary = done(Asked::Rename, renamed.map_err(trailer)?)?;
        self.emit_conversation_updated(&bot, &conversation).await;
        Ok(RenameBotConversationResponse {
            conversation: Some(summary.into()),
        })
    }

    pub async fn archive_conversation(
        &self,
        request: &ArchiveBotConversationRequest,
    ) -> Result<ArchiveBotConversationResponse, Trailer> {
        let bot_id: BotId = parse(&request.bot_id, "Invalid botId.")?;
        let conversation: ConversationId =
            parse(&request.conversation_id, "Invalid conversationId.")?;
        let store = &self.core.turn_store;
        let archived = store
            .archive_side(&bot_id, &conversation, self.core.now_ms())
            .await;
        let (summary, bot) = done(Asked::Archive, archived.map_err(trailer)?)?;
        // The Bot no longer counts what is unread there.
        self.emit_bots_updated().await;
        self.emit_conversation_updated(&bot_id, &conversation).await;
        Ok(ArchiveBotConversationResponse {
            conversation: Some(summary.into()),
            bot: Some(bot.into()),
        })
    }

    pub async fn delete_conversation(
        &self,
        request: &DeleteBotConversationRequest,
    ) -> Result<DeleteBotConversationResponse, Trailer> {
        let bot_id: BotId = parse(&request.bot_id, "Invalid botId.")?;
        let conversation: ConversationId =
            parse(&request.conversation_id, "Invalid conversationId.")?;
        // No message is admitted and no turn begins to run there while it goes.
        let admission = self.admission(&conversation).lock_owned().await;
        let store = &self.core.turn_store;
        let deleted = store
            .delete_side(&bot_id, &conversation, self.core.now_ms())
            .await
            .map_err(trailer)?;
        let deleted = match deleted {
            // Deleted before, as by the same call from another device.
            OwnerChange::Missing => {
                let bot = self
                    .core
                    .bot_store
                    .get_bot(&bot_id)
                    .await
                    .map_err(trailer)?;
                let bot = bot.ok_or_else(|| trailer(TurnCommandError::BotNotFound))?;
                return Ok(DeleteBotConversationResponse {
                    deleted: false,
                    bot: Some(bot.into()),
                });
            }
            change => done(Asked::Delete, change)?,
        };
        // The rows of these turns are gone, so whatever a run still writes finds no turn and is
        // refused, and no restart finds a turn to begin again. Each run is told to end now and is
        // taken off the list of what the Bot works on.
        for turn in &deleted.unfinished {
            self.supervisor.cancel_matching(&bot_id, turn).await;
            if let Some(ended) = self.supervisor.take_parked(&bot_id, turn).await {
                ended.cancel();
            }
            self.overheard.forget(turn);
        }
        drop(admission);
        // The files of its messages (SIGO-1475) are removed here, after their rows are gone: a
        // crash between the two leaves files that nothing names, never a message without its file.
        let rev = self.next_revision();
        self.emit_event(
            "conversation_deleted",
            rev,
            Some(&bot_id),
            &serde_json::json!({
                "kind": "conversation_deleted",
                "revision": rev,
                "botId": bot_id,
                "conversationId": conversation,
                "bot": bot_summary_to_json(&deleted.bot),
            }),
        );
        self.emit_bots_updated().await;
        // A turn of another conversation may have waited for the slot of the deleted one.
        self.release_slot(&bot_id, &conversation).await;
        Ok(DeleteBotConversationResponse {
            deleted: true,
            bot: Some(deleted.bot.into()),
        })
    }
}
