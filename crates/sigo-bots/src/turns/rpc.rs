use serde_json::Value;
use sigo_protocol::bots::v1::{
    AnswerDecisionCardRequest, AnswerDecisionCardResponse, ArchiveBotConversationRequest,
    ArchiveBotConversationResponse, ChangeWaitingMessagesRequest, ChangeWaitingMessagesResponse,
    CompactBotContextRequest, CompactBotContextResponse, DeleteBotConversationRequest,
    DeleteBotConversationResponse, MarkBotReadRequest, MarkBotReadResponse,
    RenameBotConversationRequest, RenameBotConversationResponse, ReplyDecisionCardRequest,
    ReplyDecisionCardResponse, SendBotMessageRequest, SendBotMessageResponse,
    StartCleanBotContextRequest, StartCleanBotContextResponse, StopBotTurnRequest,
    StopBotTurnResponse, change_waiting_messages_request::Change,
};
use sigo_rpc::{StatusCode, Trailer};
use sigo_types::error::{IntoDomainError, codes};
use sigo_types::id::{
    BotId, ConversationId, ConversationItemId, DecisionCardId, OperationId, TurnId,
};

use super::{
    TurnEngine,
    decisions::CardAnswer,
    messaging::{Said, StopOutcome},
    waiting::WaitingMessageChange,
};
use crate::attachments::MessageAttachments;

/// More than a person sends while they wait.
const MAX_CHANGED_MESSAGES: usize = 200;

pub(super) fn invalid_request(message: &'static str) -> Trailer {
    Trailer::error(StatusCode::InvalidArgument, codes::INVALID_REQUEST, message)
}

/// The Side conversation that a request names, with its Bot.
fn conversation_of(bot: &str, conversation: &str) -> Result<(BotId, ConversationId), Trailer> {
    let bot = bot.trim().parse();
    let conversation = conversation.trim().parse();
    Ok((
        bot.map_err(|_| invalid_request("Invalid botId."))?,
        conversation.map_err(|_| invalid_request("Invalid conversationId."))?,
    ))
}

impl TurnEngine {
    pub async fn send_message(
        &self,
        req: SendBotMessageRequest,
    ) -> Result<SendBotMessageResponse, Trailer> {
        let bot_id: BotId = req
            .bot_id
            .trim()
            .parse()
            .map_err(|_| invalid_request("Invalid SendBotMessageRequest."))?;
        let text = req.text.trim();
        let op_id: OperationId = req
            .operation_id
            .trim()
            .parse()
            .map_err(|_| invalid_request("Invalid SendBotMessageRequest."))?;
        let attachments = MessageAttachments {
            ids: req
                .attachment_ids
                .iter()
                .map(|id| id.parse())
                .collect::<Result<_, _>>()
                .map_err(|_| invalid_request("Invalid SendBotMessageRequest."))?,
            skipped: Vec::new(),
        };
        let says_something = !text.is_empty() || attachments.carry_a_message();
        if !says_something || text.chars().count() > 32_000 {
            return Err(invalid_request("Invalid SendBotMessageRequest."));
        }

        let untrusted_source = req.untrusted_source.trim();
        if untrusted_source.len() > 160 {
            return Err(invalid_request("untrustedSource exceeds 160 characters."));
        }
        let sent = self
            .submit_message(
                bot_id,
                op_id,
                Said {
                    text,
                    source: if untrusted_source.is_empty() {
                        super::MessageSource::TrustedDevice
                    } else {
                        super::MessageSource::Untrusted {
                            label: untrusted_source.to_owned(),
                        }
                    },
                    attachments,
                    quote: None,
                    wanted_at: req.wanted_at,
                },
                if req.opens_conversation {
                    super::messaging::MessageTarget::NewSide(&req.conversation_id)
                } else {
                    super::messaging::MessageTarget::Owner(&req.conversation_id)
                },
            )
            .await
            .map_err(|error| Trailer::from(error.into_domain_error()))?;
        Ok(SendBotMessageResponse {
            bot: Some(sent.bot.into()),
            conversation_id: sent.user_item.conversation_id.to_string(),
            turn_id: sent.turn_id.into_inner(),
            user_item: Some(sent.user_item.into()),
            steered: sent.steered,
        })
    }

    pub async fn change_waiting(
        &self,
        req: ChangeWaitingMessagesRequest,
    ) -> Result<ChangeWaitingMessagesResponse, Trailer> {
        let invalid = || invalid_request("Invalid ChangeWaitingMessagesRequest.");
        let (bot, conversation) = conversation_of(&req.bot_id, &req.conversation_id)?;
        let items: Vec<ConversationItemId> = req
            .item_ids
            .iter()
            .map(|id| id.parse())
            .collect::<Result<_, _>>()
            .map_err(|_| invalid())?;
        if items.is_empty() || items.len() > MAX_CHANGED_MESSAGES {
            return Err(invalid());
        }
        let change = match req.change.ok_or_else(invalid)? {
            Change::StartEdit(_) => WaitingMessageChange::StartEdit,
            Change::EndEdit(_) => WaitingMessageChange::EndEdit,
            Change::Edit(edit) => {
                let text = edit.text.trim();
                if text.chars().count() > 32_000 {
                    return Err(invalid());
                }
                WaitingMessageChange::Edit(text.to_owned())
            }
            Change::Cancel(_) => WaitingMessageChange::Cancel,
            Change::UndoCancel(_) => WaitingMessageChange::UndoCancel,
            Change::StillWanted(_) => WaitingMessageChange::StillWanted,
        };
        let changed = self
            .change_waiting_messages(&bot, &conversation, items, change)
            .await
            .map_err(|error| Trailer::from(error.into_domain_error()))?;
        Ok(ChangeWaitingMessagesResponse {
            applied: changed.applied,
            items: changed.items.into_iter().map(Into::into).collect(),
            waits: changed.waits.into_iter().map(Into::into).collect(),
        })
    }

    pub async fn stop_turn(&self, req: StopBotTurnRequest) -> Result<StopBotTurnResponse, Trailer> {
        let bot_id: BotId = req
            .bot_id
            .trim()
            .parse()
            .map_err(|_| invalid_request("Invalid StopBotTurnRequest."))?;
        let turn_id: TurnId = req
            .turn_id
            .trim()
            .parse()
            .map_err(|_| invalid_request("Invalid StopBotTurnRequest."))?;
        if let Some(turn) = self
            .core
            .turn_store
            .get_turn(&turn_id)
            .await
            .map_err(super::TurnCommandError::from)
            .map_err(|error| Trailer::from(error.into_domain_error()))?
            && (turn.bot_id != bot_id || turn.conversation_id.as_str() != req.conversation_id)
        {
            return Err(invalid_request("The turn belongs to another conversation."));
        }
        let outcome = self
            .stop_bot_turn(bot_id, turn_id)
            .await
            .map_err(|error| Trailer::from(error.into_domain_error()))?;
        let (status, reason) = match outcome {
            StopOutcome::StillWorking => ("failed", "still_working"),
            StopOutcome::Finished => ("failed", "finished"),
            StopOutcome::Stopped => ("stopped", ""),
            StopOutcome::Noop => ("noop", ""),
        };
        Ok(StopBotTurnResponse {
            status: status.to_owned(),
            reason: reason.to_owned(),
        })
    }

    pub async fn mark_read(
        &self,
        req: &MarkBotReadRequest,
    ) -> Result<MarkBotReadResponse, Trailer> {
        let bot_id: BotId = req
            .bot_id
            .trim()
            .parse()
            .map_err(|_| invalid_request("Invalid botId."))?;
        let conversation_id = req
            .conversation_id
            .parse()
            .map_err(|_| invalid_request("Invalid conversationId."))?;
        let bot = self
            .mark_conversation_read(bot_id, &conversation_id, req.read_seq)
            .await
            .map_err(|error| Trailer::from(error.into_domain_error()))?;
        Ok(MarkBotReadResponse {
            bot: Some(bot.into()),
        })
    }

    pub async fn answer_decision(
        &self,
        req: AnswerDecisionCardRequest,
    ) -> Result<AnswerDecisionCardResponse, Trailer> {
        let bot_id: BotId = req
            .bot_id
            .trim()
            .parse()
            .map_err(|_| invalid_request("Invalid AnswerDecisionCardRequest."))?;
        let card_id: DecisionCardId = req
            .card_id
            .trim()
            .parse()
            .map_err(|_| invalid_request("Invalid AnswerDecisionCardRequest."))?;
        if req.expected_version == 0 {
            return Err(invalid_request("Invalid AnswerDecisionCardRequest."));
        }

        let answer: Value = serde_json::from_str(&req.answer_json)
            .map_err(|_| invalid_request("answer_json must be valid JSON."))?;
        let outcome = Box::pin(self.settle_decision(
            bot_id,
            card_id,
            req.expected_version,
            answer,
            &req.device_label,
            crate::MessageSource::TrustedDevice,
        ))
        .await
        .map_err(|error| Trailer::from(error.into_domain_error()))?;
        match outcome {
            CardAnswer::Rejected {
                reason,
                detail,
                card,
            } => Ok(AnswerDecisionCardResponse {
                ok: false,
                reason: reason.to_owned(),
                detail: detail.unwrap_or_default(),
                card_json: card
                    .as_ref()
                    .and_then(|c| serde_json::to_string(c).ok())
                    .unwrap_or_default(),
                bot: None,
            }),
            CardAnswer::Answered { bot, card, .. } => Ok(AnswerDecisionCardResponse {
                ok: true,
                reason: String::new(),
                detail: String::new(),
                card_json: serde_json::to_string(&card)
                    .map_err(|error| Trailer::error(StatusCode::Internal, "", error.to_string()))?,
                bot: Some((*bot).into()),
            }),
        }
    }

    pub async fn reply_decision(
        &self,
        req: ReplyDecisionCardRequest,
    ) -> Result<ReplyDecisionCardResponse, Trailer> {
        let bot_id: BotId = req
            .bot_id
            .trim()
            .parse()
            .map_err(|_| invalid_request("Invalid ReplyDecisionCardRequest."))?;
        let card_id: DecisionCardId = req
            .card_id
            .trim()
            .parse()
            .map_err(|_| invalid_request("Invalid ReplyDecisionCardRequest."))?;
        let text = req.text.trim();
        let op_id: OperationId = req
            .operation_id
            .trim()
            .parse()
            .map_err(|_| invalid_request("Invalid ReplyDecisionCardRequest."))?;
        if text.is_empty() {
            return Err(invalid_request("Invalid ReplyDecisionCardRequest."));
        }
        let reply = self
            .post_decision_reply(bot_id, card_id, op_id, text, &req.device_label)
            .await
            .map_err(|error| Trailer::from(error.into_domain_error()))?;
        Ok(ReplyDecisionCardResponse {
            bot: Some(reply.bot.into()),
            user_item: Some(reply.user_item.into()),
        })
    }

    /// Clears only the named conversation's model context. Outside conversations stay tainted.
    pub async fn start_clean_context(
        &self,
        req: StartCleanBotContextRequest,
    ) -> Result<StartCleanBotContextResponse, Trailer> {
        let bot_id: BotId = req
            .bot_id
            .trim()
            .parse()
            .map_err(|_| invalid_request("Invalid botId."))?;
        let conversation_id = req
            .conversation_id
            .parse()
            .map_err(|_| invalid_request("Invalid conversationId."))?;
        let checkpoint = self
            .reset_context(&bot_id, &conversation_id)
            .await
            .map_err(|error| Trailer::from(error.into_domain_error()))?;
        Ok(StartCleanBotContextResponse {
            compaction_epoch: checkpoint.compaction_epoch,
            compacted_through_seq: checkpoint.compacted_through_seq,
        })
    }

    /// Runs an atomic context compaction checkpoint for `bot_id`, preserving all
    /// `bot_conversation_items`, verbatim-verifying constraints, and latching `tainted`.
    pub async fn compact_context(
        &self,
        req: CompactBotContextRequest,
    ) -> Result<CompactBotContextResponse, Trailer> {
        let bot_id: BotId = req
            .bot_id
            .trim()
            .parse()
            .map_err(|_| invalid_request("Invalid botId."))?;

        let conversation_id = req
            .conversation_id
            .parse()
            .map_err(|_| invalid_request("Invalid conversationId."))?;
        let instructions = (!req.instructions.trim().is_empty()).then_some(req.instructions.trim());
        let mirror = self
            .compact_bot_context(&bot_id, &conversation_id, instructions)
            .await
            .map_err(|error| Trailer::from(error.into_domain_error()))?;
        Ok(CompactBotContextResponse {
            compaction_epoch: mirror.compaction_epoch,
            compacted_through_seq: mirror.compacted_through_seq,
            tainted: mirror.tainted,
            constraint_count: u32::try_from(mirror.constraints.len()).unwrap_or(u32::MAX),
            summary: mirror.summary,
        })
    }

    pub async fn rename_conversation(
        &self,
        req: &RenameBotConversationRequest,
    ) -> Result<RenameBotConversationResponse, Trailer> {
        let (bot, conversation) = conversation_of(&req.bot_id, &req.conversation_id)?;
        let summary = self
            .rename_side(&bot, &conversation, &req.title)
            .await
            .map_err(|error| Trailer::from(error.into_domain_error()))?;
        Ok(RenameBotConversationResponse {
            conversation: Some(summary.into()),
        })
    }

    pub async fn archive_conversation(
        &self,
        req: &ArchiveBotConversationRequest,
    ) -> Result<ArchiveBotConversationResponse, Trailer> {
        let (bot, conversation) = conversation_of(&req.bot_id, &req.conversation_id)?;
        let (summary, bot) = self
            .archive_side(&bot, &conversation)
            .await
            .map_err(|error| Trailer::from(error.into_domain_error()))?;
        Ok(ArchiveBotConversationResponse {
            conversation: Some(summary.into()),
            bot: Some(bot.into()),
        })
    }

    pub async fn delete_conversation(
        &self,
        req: &DeleteBotConversationRequest,
    ) -> Result<DeleteBotConversationResponse, Trailer> {
        let (bot, conversation) = conversation_of(&req.bot_id, &req.conversation_id)?;
        let (deleted, bot) = self
            .delete_side(&bot, &conversation)
            .await
            .map_err(|error| Trailer::from(error.into_domain_error()))?;
        Ok(DeleteBotConversationResponse {
            deleted,
            bot: Some(bot.into()),
        })
    }
}

#[cfg(test)]
mod tests {
    use std::error::Error;

    use sigo_model_access::{ModelReadiness, ModelReadinessFix};

    use super::*;
    use crate::turns::{ModelNotReady, TurnCommandError, TurnSnapshotError};

    #[test]
    fn model_refusal_keeps_the_recovery_action_and_http_status() {
        let error = ModelNotReady {
            name: "Ada".to_owned(),
            readiness: Box::new(ModelReadiness {
                state: "no_model".to_owned(),
                fix: Some(ModelReadinessFix::OpenModelSettings),
                ..Default::default()
            }),
        };
        let trailer = Trailer::from(TurnCommandError::from(error).into_domain_error());
        assert_eq!(trailer.status_code(), StatusCode::FailedPrecondition);
        assert_eq!(trailer.domain_code, "model_not_ready");
        assert_eq!(
            trailer.message,
            "Ada cannot answer until its model is ready."
        );
        assert_eq!(trailer.details.len(), 2);
        assert_eq!(trailer.details["http_status"], "412");
        assert_eq!(
            trailer.details["model_readiness"],
            r#"{"state":"no_model","fix":{"kind":"open_model_settings"},"checkedAt":null}"#
        );
    }

    #[test]
    fn active_turn_keeps_the_reset_refusal_and_cause() {
        use crate::turn_machine::TurnError;
        let error = TurnCommandError::TurnActive(TurnError::TurnNotSettled {
            turn_id: "turn_1".parse().unwrap(),
        });
        assert!(error.source().unwrap().is::<TurnError>());
        let trailer = Trailer::from(error.into_domain_error());
        assert_eq!(trailer.status_code(), StatusCode::FailedPrecondition);
        assert_eq!(trailer.domain_code, "bot_turn_active");
        assert_eq!(
            trailer.message,
            "The Bot is still answering or waiting for a decision. Stop the turn or answer the card first."
        );
        assert!(trailer.details.is_empty());
    }

    #[test]
    fn snapshot_errors_keep_their_source_and_wire_contract() {
        let missing = Trailer::from(TurnSnapshotError::BotNotFound.into_domain_error());
        assert_eq!(missing.status_code(), StatusCode::NotFound);
        assert_eq!(missing.domain_code, "bot_not_found");
        assert_eq!(missing.message, "Bot not found.");
        assert!(missing.details.is_empty());

        let error = TurnSnapshotError::from(std::io::Error::other("cannot read SOUL.md"));
        assert!(error.source().unwrap().is::<std::io::Error>());
        let trailer = Trailer::from(error.into_domain_error());
        assert_eq!(trailer.status_code(), StatusCode::Internal);
        assert_eq!(trailer.domain_code, "");
        assert_eq!(trailer.message, "cannot read SOUL.md");
        assert!(trailer.details.is_empty());
    }
}
