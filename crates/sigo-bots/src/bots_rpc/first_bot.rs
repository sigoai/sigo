//! The Bot that the first message makes (ADR-0118).

use sigo_coding_plans::StoredModelFacts;
use sigo_protocol::bots::v1::{
    FirstBot, SendBotMessageRequest, SendFirstBotMessageRequest, SendFirstBotMessageResponse,
};
use sigo_protocol::first_bot;
use sigo_rpc::Trailer;
use sigo_types::error::IntoDomainError;
use sigo_types::id::{BotId, ConversationId, OperationId};

use crate::bots_service::{BotDraft, BotsServiceState};
use crate::error::BotError;
use crate::records::{BotAvatar, BotSummary};
use crate::turns::{ModelNotReady, parse_message};

fn trailer(error: BotError) -> Trailer {
    error.into_domain_error().into()
}

impl BotsServiceState {
    pub(crate) async fn describe_first_bot(&self, bots: &[BotSummary]) -> Option<FirstBot> {
        if !bots.is_empty() {
            return None;
        }
        Some(first_bot::message(
            self.core.first_bot_readiness().await.as_ref(),
        ))
    }

    /// What the Host daemon needs to describe the first Bot while no Runtime runs.
    pub async fn stored_model_facts(&self) -> StoredModelFacts {
        match &self.core.model_access {
            Some(models) => models.stored_model_facts().await,
            None => StoredModelFacts::default(),
        }
    }

    /// Gives the message to the first Bot, which this makes when the computer has none.
    pub async fn send_first_message(
        &self,
        request: SendFirstBotMessageRequest,
    ) -> Result<SendFirstBotMessageResponse, Trailer> {
        let (text, operation) = parse_message(&request.text, &request.operation_id)?;
        let _one_at_a_time = self.first_bot.lock().await;
        let bots = self
            .summaries()
            .await
            .map_err(|error| trailer(error.into()))?;
        let oldest = bots.into_iter().min_by_key(|bot| bot.created_at);
        if let Some(bot) = oldest {
            return self.send_to(&bot.id, text, &operation).await;
        }
        self.require_first_bot_model().await?;
        let draft = BotDraft {
            name: first_bot::NAME.to_owned(),
            preset: "blank".to_owned(),
            avatar: Some(BotAvatar {
                seed: first_bot::AVATAR.seed,
                tone: first_bot::AVATAR.tone,
            }),
            responsibility: String::new(),
            runtime: String::new(),
            agent_driver: String::new(),
            imports: None,
        };
        let (bot, _) = self.make(draft).await.map_err(trailer)?;
        if let Some(models) = &self.core.model_access {
            models.assign_first_bot_model(&bot.id).await;
        }
        let sent = self.send_to(&bot.id, text, &operation).await;
        if sent.is_err()
            && let Err(error) = self.delete(&bot.id).await
        {
            tracing::warn!(bot_id = %bot.id, %error, "A first Bot without a message stays");
        }
        sent
    }

    async fn send_to(
        &self,
        bot: &BotId,
        text: &str,
        operation: &OperationId,
    ) -> Result<SendFirstBotMessageResponse, Trailer> {
        let sent = self
            .turns
            .send_message(SendBotMessageRequest {
                bot_id: bot.to_string(),
                conversation_id: ConversationId::owner(bot).to_string(),
                text: text.to_owned(),
                operation_id: operation.to_string(),
                untrusted_source: String::new(),
            })
            .await?;
        Ok(SendFirstBotMessageResponse {
            bot: sent.bot,
            turn_id: sent.turn_id,
            user_item: sent.user_item,
        })
    }

    /// Asked before the Bot is made, so that a missing model leaves nothing behind.
    async fn require_first_bot_model(&self) -> Result<(), Trailer> {
        let Some(models) = &self.core.model_access else {
            return Ok(());
        };
        let known = models.first_bot_model().await;
        if known.is_some_and(|known| known.state == "ready") {
            return Ok(());
        }
        models.refresh_host_runtimes(false).await;
        let readiness = models.first_bot_model().await.unwrap_or_default();
        if readiness.state == "ready" {
            return Ok(());
        }
        // Open clients show what is missing.
        self.core.emit_bots_updated().await;
        let refused = ModelNotReady {
            name: first_bot::NAME.to_owned(),
            readiness: Box::new(readiness),
        };
        Err(refused.into_domain_error().into())
    }
}
