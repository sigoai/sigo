//! What every stream is told of the conversations that a list shows (ADR-0116).

use sigo_types::id::{BotId, ConversationId};

use super::adapters::prepare_codex;
use super::adapters::session::Launch;
use super::provider::ResolvedBrainTarget;
use super::{TurnContextError, TurnEngine};
use crate::ConversationKind;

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

    /// The owner opened a conversation, so a message may follow. Codex takes seconds to get ready and
    /// asks no model for it, so that happens now. Nobody waits for it.
    pub(crate) async fn prepare_conversation(&self, bot: &BotId, conversation: &ConversationId) {
        let (engine, bot, conversation) = (self.clone(), bot.clone(), conversation.clone());
        let preparing = async move {
            let prepared = Box::pin(engine.prepare_codex_session(&bot, &conversation));
            let prepared = engine.active_turns_token.run_until_cancelled(prepared);
            if let Some(Err(error)) = prepared.await {
                tracing::debug!(%bot, %conversation, %error, "A conversation is not prepared");
            }
        };
        let _ = self.supervisor.spawn_task(Box::pin(preparing)).await;
    }

    async fn prepare_codex_session(
        &self,
        bot: &BotId,
        conversation: &ConversationId,
    ) -> Result<(), TurnContextError> {
        // A turn that comes waits for this one. One that runs leaves its own session behind.
        let slots = super::shared_lock(&self.model_slots, bot);
        let Ok(_slot) = slots.try_write() else {
            return Ok(());
        };
        let store = &self.core.turn_store;
        let Some(state) = store.load_conversation_state(conversation).await? else {
            return Ok(());
        };
        // The turns of a Task take no slot, so nothing would keep one of them off the session. A turn
        // that ends has given back its slot and has not saved its session yet.
        let kind = state.conversation_kind;
        let is_owners = matches!(kind, ConversationKind::MAIN | ConversationKind::SIDE);
        if !state.bot_active || !is_owners || state.has_pending_durable_work() {
            return Ok(());
        }
        let Ok(ResolvedBrainTarget::SubscriptionCli {
            adapter,
            executable_path,
            model_id,
            effort,
            ..
        }) = self.resolve_turn_target(bot, kind).await
        else {
            return Ok(());
        };
        let pictures = self.core.attachments.pictures_seen();
        let (system_prompt, epoch, ..) = self.build_system_prompt(bot, conversation, kind).await?;
        let cursor = store.get_cli_cursor(conversation, &adapter, epoch).await?;
        let (resume, going_on) = cursor
            .and_then(|cursor| {
                let going_on = system_prompt.going_on(&cursor.memory, conversation)?;
                Some((cursor.cli_session_id, going_on))
            })
            .unzip();
        let launch = Launch {
            adapter,
            executable_path,
            model_id,
            effort,
            system_prompt: going_on
                .map_or_else(|| system_prompt.to_string(), |going_on| going_on.prompt),
            tools: self.owner_session_tools(kind),
            persists: true,
            state_dir: self.core.state_dir.clone(),
        };
        if !launch.is_codex() {
            return Ok(());
        }
        let sessions = self.core.sessions_of_turn(conversation, &pictures, true);
        prepare_codex(launch, resume.as_ref(), &sessions, &self.core.codex).await;
        Ok(())
    }
}
