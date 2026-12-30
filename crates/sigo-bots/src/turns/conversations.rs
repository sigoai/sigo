//! What every stream is told of the conversations that a list shows (ADR-0116).

use sigo_types::id::{BotId, ConversationId};

use super::TurnEngine;

impl TurnEngine {
    /// Tells the streams what the list of the owner's conversations now shows of one of them:
    /// its title, its last message, and whether it holds something unread. A Routine or an
    /// Outside conversation is in no such list, so nothing is said of it.
    pub(super) async fn emit_conversation_updated(
        &self,
        bot_id: &BotId,
        conversation_id: &ConversationId,
    ) {
        let summary = match self
            .core
            .turn_store
            .owner_conversation(bot_id, conversation_id)
            .await
        {
            Ok(Some(summary)) => summary,
            Ok(None) => return,
            Err(error) => {
                tracing::warn!(%bot_id, %conversation_id, %error, "A conversation could not be read for the streams");
                return;
            }
        };
        let rev = self.next_revision();
        self.emit_event(
            "conversation_updated",
            rev,
            Some(bot_id),
            &serde_json::json!({
                "kind": "conversation_updated",
                "revision": rev,
                "botId": bot_id,
                "conversation": summary,
            }),
        );
    }
}
