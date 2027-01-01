//! Starting the turns that wait for a slot, and telling the streams which conversations still
//! wait (ADR-0116).

use sigo_types::id::{BotId, ConversationId};

use super::TurnEngine;

impl TurnEngine {
    /// Starts the waiting turns that have a slot now, in the order of the store.
    pub(crate) fn start_waiting<'a>(&'a self, bot_id: &'a BotId) -> sigo_types::BoxFuture<'a, ()> {
        Box::pin(async move {
            if self.active_turns_token.is_cancelled() {
                return;
            }
            match self
                .core
                .turn_store
                .claim_waiting(bot_id, self.core.now_ms())
                .await
            {
                Ok(turns) => {
                    let mut started = Vec::new();
                    for turn in turns {
                        started.push(turn.conversation_id.clone());
                        match self.core.turn_store.messages_of(&turn.id).await {
                            Ok(items) => self.core.emit_changed_items(&items).await,
                            Err(error) => {
                                tracing::warn!(%error, "Messages that started could not be read");
                            }
                        }
                        self.spawn_turn(turn, None).await;
                    }
                    self.tell_who_waits(bot_id, started).await;
                }
                Err(error) => tracing::error!(%bot_id, %error, "Could not start waiting turns"),
            }
        })
    }

    /// A slot changed hands. The list of the owner's conversations says which turn waits and
    /// what for, so it is told again of each conversation whose turn started and of each that
    /// still waits, where the turns that hold the slots may be other ones now.
    async fn tell_who_waits(&self, bot_id: &BotId, started: Vec<ConversationId>) {
        let main = ConversationId::owner(bot_id);
        let mut changed: Vec<_> = started.into_iter().filter(|id| *id != main).collect();
        match self
            .core
            .turn_store
            .side_conversations_in_line(bot_id)
            .await
        {
            Ok(waiting) => changed.extend(waiting),
            Err(error) => {
                tracing::warn!(%bot_id, %error, "The conversations that wait could not be read");
            }
        }
        for conversation in changed {
            self.emit_conversation_updated(bot_id, &conversation).await;
        }
    }
}
