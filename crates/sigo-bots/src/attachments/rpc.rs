use sigo_protocol::bots::v1 as wire;
use sigo_protocol::bots::v1::put_bot_attachment_request::Target;
use sigo_protocol::bots::v1::remove_bot_attachment_request;
use sigo_rpc::{StatusCode, Trailer};
use sigo_types::error::{IntoDomainError, codes};
use sigo_types::id::{AttachmentId, BotId, ConversationId, IdError};

use super::{
    Attachment, AttachmentBytes, AttachmentError, AttachmentKind, RemovedReason, SkippedAttachment,
    SkippedReason, StageAttachment,
};
use crate::bots_service::BotsServiceState;
use crate::files::AttachmentForm;

fn invalid(message: &'static str) -> Trailer {
    Trailer::error(StatusCode::InvalidArgument, codes::INVALID_REQUEST, message)
}

fn trailer(error: AttachmentError) -> Trailer {
    match &error {
        AttachmentError::NoRoom(source) | AttachmentError::NotSaved(source) => {
            tracing::warn!(error = %source, "An attachment could not be saved");
        }
        AttachmentError::NotDeleted(source) => {
            tracing::warn!(error = %source, "A removed attachment could not be deleted");
        }
        _ => {}
    }
    error.into_domain_error().into()
}

fn id<T: for<'a> TryFrom<&'a str, Error = IdError>>(value: &str) -> Result<T, Trailer> {
    T::try_from(value).map_err(|error| error.into_domain_error().into())
}

fn not_yet(message: &'static str) -> Trailer {
    Trailer::error(StatusCode::Unimplemented, codes::UNSUPPORTED, message)
}

impl BotsServiceState {
    pub async fn put_attachment(
        &self,
        request: wire::PutBotAttachmentRequest,
    ) -> Result<wire::PutBotAttachmentResponse, Trailer> {
        let bot: BotId = id(&request.bot_id)?;
        let new = match request.target {
            Some(Target::New(new)) => new,
            Some(Target::Awaited(_)) => {
                return Err(not_yet("Sigo cannot carry over attachments yet."));
            }
            None => return Err(invalid("Say which attachment this is.")),
        };
        let conversation: ConversationId = id(&new.conversation_id)?;
        let staged = StageAttachment {
            operation: &id(&new.operation_id)?,
            position: 0,
            name: &new.name,
            bytes: request.data,
            quoted: false,
        };
        let attachment = self
            .core
            .stage_attachment(&bot, &conversation, staged)
            .await
            .map_err(trailer)?;
        Ok(wire::PutBotAttachmentResponse {
            attachment: Some(attachment.into()),
        })
    }

    pub async fn read_attachment(
        &self,
        request: wire::ReadBotAttachmentRequest,
    ) -> Result<wire::ReadBotAttachmentResponse, Trailer> {
        let form = match request.form() {
            wire::BotAttachmentForm::Preview => AttachmentForm::Preview,
            wire::BotAttachmentForm::Original => AttachmentForm::Original,
            wire::BotAttachmentForm::Unspecified => {
                return Err(invalid("Say which form of the attachment to read."));
            }
        };
        let which = request
            .attachment
            .ok_or_else(|| invalid("Say which attachment to read."))?;
        let (data, media_type) = self
            .core
            .attachments
            .read(
                &id(&request.bot_id)?,
                &id(&which.conversation_id)?,
                &id(&which.attachment_id)?,
                form,
            )
            .await
            .map_err(trailer)?;
        Ok(wire::ReadBotAttachmentResponse { data, media_type })
    }

    /// SIGO-1512 ends a move.
    pub async fn remove_attachment(
        &self,
        request: wire::RemoveBotAttachmentRequest,
    ) -> Result<wire::RemoveBotAttachmentResponse, Trailer> {
        let one = match request.target {
            Some(remove_bot_attachment_request::Target::One(one)) => one,
            Some(remove_bot_attachment_request::Target::RestOfMove(_)) => {
                return Err(not_yet("Sigo cannot carry over attachments yet."));
            }
            None => return Err(invalid("Say which attachment to remove.")),
        };
        let (bot, id): (BotId, AttachmentId) = (id(&request.bot_id)?, id(&one.attachment_id)?);
        let conversation = self::id(&one.conversation_id)?;
        let removed = self.core.remove_attachment(&bot, &conversation, &id).await;
        let (item, copies) = removed.map_err(trailer)?;
        let Some(item) = item else {
            return Ok(wire::RemoveBotAttachmentResponse::default());
        };
        self.core
            .emit_changed_items(std::slice::from_ref(&item))
            .await;
        // An agent may have waited for it.
        if let Ok(work) = self.local_tasks() {
            work.attempts.look_again();
        }
        let record = item.attachments.into_iter().find(|one| one.id == id);
        Ok(wire::RemoveBotAttachmentResponse {
            attachments: record.into_iter().map(Into::into).collect(),
            copies_may_remain_in: copies.into_iter().map(ToOwned::to_owned).collect(),
        })
    }
}

impl From<Attachment> for wire::BotAttachment {
    fn from(value: Attachment) -> Self {
        use wire::bot_attachment::{Bytes, Kind};
        Self {
            id: value.id.into_inner(),
            name: value.name,
            media_type: value.media_type,
            size: value.size,
            kind: Some(match value.kind {
                AttachmentKind::Image { width, height } => {
                    Kind::Image(wire::BotImage { width, height })
                }
                AttachmentKind::File => Kind::File(wire::BotFile {}),
            }),
            bytes: Some(match value.bytes {
                AttachmentBytes::Kept => Bytes::Kept(wire::BotAttachmentKept {}),
                AttachmentBytes::Awaited {
                    environment_id,
                    computer_name,
                } => Bytes::Awaited(wire::BotAttachmentAwaited {
                    environment_id: environment_id.into_inner(),
                    computer_name,
                }),
                AttachmentBytes::Removed { reason } => Bytes::Removed(wire::BotAttachmentRemoved {
                    reason: wire::BotAttachmentRemovedReason::from(reason).into(),
                }),
            }),
            quoted: value.quoted,
        }
    }
}

impl From<RemovedReason> for wire::BotAttachmentRemovedReason {
    fn from(value: RemovedReason) -> Self {
        match value {
            RemovedReason::ByOwner => Self::ByOwner,
            RemovedReason::NoRoom => Self::NoRoom,
            RemovedReason::NotMoved => Self::NotMoved,
        }
    }
}

impl From<SkippedAttachment> for wire::SkippedBotAttachment {
    fn from(value: SkippedAttachment) -> Self {
        use wire::SkippedBotAttachmentReason as Reason;
        let reason = match value.reason {
            SkippedReason::NotAccepted => Reason::NotAccepted,
            SkippedReason::TooLarge => Reason::TooLarge,
            SkippedReason::TooMany => Reason::TooMany,
            SkippedReason::NotDownloaded => Reason::NotDownloaded,
            SkippedReason::NotPermitted => Reason::NotPermitted,
            SkippedReason::NotReadable => Reason::NotReadable,
            SkippedReason::NotSaved => Reason::NotSaved,
        };
        Self {
            name: value.name,
            reason: reason.into(),
        }
    }
}
