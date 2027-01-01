//! Preserve the public Bots service contract while passing typed data to the aggregate.

use sigo_protocol::bots::v1::{
    CreateBotRequest, CreateBotResponse, DeleteBotRequest, DeleteBotResponse,
    GetBotConversationRequest, GetBotConversationResponse, GetBotDocumentRequest,
    GetBotDocumentResponse, GetBotRequest, GetBotResponse, ListBotConversationsRequest,
    ListBotConversationsResponse, ListBotsResponse, SaveBotDocumentRequest,
    SaveBotDocumentResponse, UndoBotMemoryChangeRequest, UndoBotMemoryChangeResponse,
    UpdateBotRequest, UpdateBotResponse,
};
use sigo_rpc::Trailer;
use sigo_types::error::IntoDomainError;
use sigo_types::id::BotId;

use crate::BOT_CONVERSATION_PROTOCOL_VERSION;
use crate::bots_service::{BotDraft, BotsServiceState, ImportedDocuments};
use crate::error::BotError;

pub(super) fn trailer(error: BotError) -> Trailer {
    error.into_domain_error().into()
}

pub(super) fn parse_bot_id(value: &str, message: &'static str) -> Result<BotId, Trailer> {
    value
        .parse()
        .map_err(|source| trailer(BotError::InvalidId { message, source }))
}

impl BotsServiceState {
    pub async fn list_bots(&self) -> Result<ListBotsResponse, Trailer> {
        let bots = self
            .summaries()
            .await
            .map_err(BotError::from)
            .map_err(trailer)?;
        Ok(ListBotsResponse {
            environment_id: self.core.environment_id.to_string(),
            revision: self.current_revision(),
            bots: bots.into_iter().map(Into::into).collect(),
        })
    }

    pub async fn create_bot(
        &self,
        request: CreateBotRequest,
    ) -> Result<CreateBotResponse, Trailer> {
        let draft = BotDraft {
            name: request.name,
            preset: request.preset,
            avatar: request.avatar.map(Into::into),
            responsibility: request.responsibility,
            runtime: request.runtime,
            agent_driver: request.agent_driver,
            imports: request.imports.map(|imports| ImportedDocuments {
                soul: imports.soul,
                memory: imports.memory,
                agents: imports.agents,
            }),
        };
        let overview = self.create(draft).await.map_err(trailer)?;
        Ok(CreateBotResponse {
            bot: Some(overview.bot.into()),
            items: overview.items.into_iter().map(Into::into).collect(),
            documents: overview.documents.into_iter().map(Into::into).collect(),
            model_readiness_json: overview.model_readiness_json,
        })
    }

    pub async fn get_bot(&self, request: &GetBotRequest) -> Result<GetBotResponse, Trailer> {
        let bot_id = parse_bot_id(&request.bot_id, "Invalid botId.")?;
        if request.protocol_version != BOT_CONVERSATION_PROTOCOL_VERSION {
            return Err(trailer(BotError::ProtocolVersion));
        }
        let details = self.details(&bot_id).await.map_err(trailer)?;
        Ok(GetBotResponse {
            protocol_version: BOT_CONVERSATION_PROTOCOL_VERSION,
            bot: Some(details.bot.into()),
            documents: details.documents.into_iter().map(Into::into).collect(),
            outside_conversations: self
                .core
                .bot_store
                .outside_conversations(&bot_id)
                .await
                .map_err(BotError::from)
                .map_err(trailer)?
                .into_iter()
                .map(Into::into)
                .collect(),
            decision_cards_json: details.decision_cards_json,
            model_readiness_json: details.model_readiness_json,
        })
    }

    /// Reads one conversation of the Bot, whatever its kind.
    pub async fn get_bot_conversation(
        &self,
        request: &GetBotConversationRequest,
    ) -> Result<GetBotConversationResponse, Trailer> {
        let bot_id = parse_bot_id(&request.bot_id, "Invalid botId.")?;
        let conversation_id = request.conversation_id.parse().map_err(|source| {
            trailer(BotError::InvalidId {
                message: "Invalid conversationId.",
                source,
            })
        })?;
        // An Outside conversation that nobody wrote in for long starts fresh before it is read.
        if let Some(marker) = self
            .core
            .turn_store
            .expire_idle_outside(&bot_id, &conversation_id, self.core.now_ms())
            .await
            .map_err(BotError::from)
            .map_err(trailer)?
        {
            self.turns.emit_reset_marker(&marker);
        }
        let (items, compacted_through_seq) = self
            .core
            .bot_store
            .transcript(&bot_id, &conversation_id)
            .await
            .map_err(BotError::from)
            .map_err(trailer)?
            .ok_or_else(|| trailer(BotError::ConversationNotFound))?;
        let waits = self
            .core
            .turn_store
            .message_waits(&conversation_id)
            .await
            .map_err(BotError::from)
            .map_err(trailer)?;
        self.turns
            .prepare_conversation(&bot_id, &conversation_id)
            .await;
        Ok(GetBotConversationResponse {
            waits: waits.into_iter().map(Into::into).collect(),
            items: items.into_iter().map(Into::into).collect(),
            compacted_through_seq,
            active_turn_json: self
                .turns
                .active_conversation_json(&bot_id, &conversation_id),
        })
    }

    /// Lists the conversations of the Bot with its owner: Main and the Side conversations.
    pub async fn list_bot_conversations(
        &self,
        request: &ListBotConversationsRequest,
    ) -> Result<ListBotConversationsResponse, Trailer> {
        let bot_id = parse_bot_id(&request.bot_id, "Invalid botId.")?;
        let conversations = self
            .core
            .turn_store
            .owner_conversations(&bot_id)
            .await
            .map_err(BotError::from)
            .map_err(trailer)?;
        if conversations.is_empty() {
            return Err(trailer(BotError::NotFound));
        }
        Ok(ListBotConversationsResponse {
            conversations: conversations.into_iter().map(Into::into).collect(),
        })
    }

    pub async fn update_bot(
        &self,
        request: &UpdateBotRequest,
    ) -> Result<UpdateBotResponse, Trailer> {
        let bot_id = parse_bot_id(&request.bot_id, "Invalid botId.")?;
        let bot = self
            .update(
                &bot_id,
                &request.action,
                &request.name,
                request.avatar.map(Into::into),
            )
            .await
            .map_err(trailer)?;
        Ok(UpdateBotResponse {
            bot: Some(bot.into()),
        })
    }

    pub async fn delete_bot(
        &self,
        request: DeleteBotRequest,
    ) -> Result<DeleteBotResponse, Trailer> {
        let bot_id = parse_bot_id(&request.bot_id, "Invalid botId.")?;
        self.delete(&bot_id).await.map_err(super::trailer)?;
        Ok(DeleteBotResponse {
            deleted: true,
            bot_id: request.bot_id,
        })
    }

    pub async fn get_document(
        &self,
        request: &GetBotDocumentRequest,
    ) -> Result<GetBotDocumentResponse, Trailer> {
        let bot_id = parse_bot_id(&request.bot_id, "Invalid botId or document kind.")?;
        let document = self
            .document(&bot_id, &request.kind)
            .await
            .map_err(trailer)?;
        Ok(GetBotDocumentResponse {
            document: Some(document.into()),
        })
    }

    pub async fn save_document(
        &self,
        request: SaveBotDocumentRequest,
    ) -> Result<SaveBotDocumentResponse, Trailer> {
        let bot_id = parse_bot_id(&request.bot_id, "Invalid botId or document kind.")?;
        let (document, bot) = self
            .write_document(&bot_id, request.kind, request.content)
            .await
            .map_err(trailer)?;
        Ok(SaveBotDocumentResponse {
            document: Some(document.into()),
            bot: Some(bot.into()),
        })
    }
    pub async fn undo_memory(
        &self,
        request: UndoBotMemoryChangeRequest,
    ) -> Result<UndoBotMemoryChangeResponse, Trailer> {
        let bot_id = parse_bot_id(&request.bot_id, "Invalid botId.")?;
        let (document, bot) = self
            .undo_memory_change(&bot_id, &request.change_id)
            .await
            .map_err(trailer)?;
        Ok(UndoBotMemoryChangeResponse {
            document: Some(document.into()),
            bot: Some(bot.into()),
        })
    }
}
