//! Preserve the public Bots service contract while passing typed data to the aggregate.

use sigo_protocol::bots::v1::{
    CreateBotRequest, CreateBotResponse, DeleteBotRequest, DeleteBotResponse,
    GetBotDocumentRequest, GetBotDocumentResponse, GetBotRequest, GetBotResponse, ListBotsResponse,
    SaveBotDocumentRequest, SaveBotDocumentResponse, UpdateBotRequest, UpdateBotResponse,
};
use sigo_rpc::Trailer;
use sigo_types::error::IntoDomainError;
use sigo_types::id::BotId;

use crate::bots_service::{BotDraft, BotsServiceState, ImportedDocuments};
use crate::error::BotError;
use crate::presets::BOT_CONVERSATION_PROTOCOL_VERSION;
use crate::records::BotAvatar;

fn trailer(error: BotError) -> Trailer {
    error.into_domain_error().into()
}

fn parse_bot_id(value: &str, message: &'static str) -> Result<BotId, Trailer> {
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
            avatar: request.avatar.map(|avatar| BotAvatar {
                seed: avatar.seed,
                tone: avatar.tone,
            }),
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
        let overview = details.overview;
        Ok(GetBotResponse {
            protocol_version: BOT_CONVERSATION_PROTOCOL_VERSION,
            bot: Some(overview.bot.into()),
            items: overview.items.into_iter().map(Into::into).collect(),
            documents: overview.documents.into_iter().map(Into::into).collect(),
            decision_cards_json: details.decision_cards_json,
            active_turn_json: details.active_turn_json,
            model_readiness_json: overview.model_readiness_json,
            tasks_json: details.tasks_json,
            delegated_answers_json: details.delegated_answers_json,
            proofs_json: details.proofs_json,
        })
    }

    pub async fn update_bot(
        &self,
        request: &UpdateBotRequest,
    ) -> Result<UpdateBotResponse, Trailer> {
        let bot_id = parse_bot_id(&request.bot_id, "Invalid botId.")?;
        let bot = self
            .update(&bot_id, &request.action, &request.name)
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
        self.delete(&bot_id).await.map_err(trailer)?;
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
}
