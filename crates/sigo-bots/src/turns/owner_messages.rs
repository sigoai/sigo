//! In-process port for owner messages and Outside conversations. The caller owns routing and
//! authentication. A display label is never a device credential.

use serde::{Deserialize, Serialize};
use sigo_types::error::{DomainError, ErrorKind, IntoDomainError, codes};
use sigo_types::id::{BotId, ConversationId, DecisionCardId, OperationId, TurnId};
use tokio::sync::broadcast;

use super::messaging::Said;
use super::store::UnansweredMessage;
use super::{Overheard, TurnEngine};
use super::{TurnCommandError, messaging::MessageTarget};
use crate::OutsideAccess;
use crate::attachments::{Attachment, MessageAttachments, SkippedAttachment, StageAttachment};

#[derive(Debug, thiserror::Error)]
pub enum OutsideError {
    #[error(
        "Choose an API model for this Bot. The current model is not verified for Outside conversations."
    )]
    ModelNotIsolated,
    #[error("{0}")]
    Rejected(#[from] DomainError),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum MessageSource {
    TrustedDevice,
    ChatAccount { label: String },
    Untrusted { label: String },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum QuestionAccess {
    Typing,
    TrustedDevice,
}

#[derive(Clone)]
pub struct OwnerMessages(pub(super) TurnEngine);

#[derive(Debug, Clone)]
pub struct FinishedTurn {
    pub conversation_id: ConversationId,
    pub bot_id: BotId,
    pub turn_id: TurnId,
    pub reply: String,
}

/// The conversation that a message of the owner from a chat app is for.
#[derive(Clone, Copy)]
pub enum ChatTarget<'a> {
    /// The Main conversation.
    Main,
    /// A conversation that is there: the one of a message that they quoted, such as a Routine
    /// report, or the one of a topic.
    Known(&'a ConversationId),
    /// The Side conversation that this message opens, unless it did so before.
    Opens(&'a ConversationId),
}

/// Something that the owner wrote in a chat app.
pub struct ChatMessage<'a> {
    /// The chat app, as the owner reads it.
    pub label: &'a str,
    pub text: &'a str,
    /// Somebody else's words that they passed on, which any of their conversations takes.
    pub quote: Option<&'a str>,
    pub attachments: MessageAttachments,
}

impl<'a> ChatMessage<'a> {
    /// The owner's own words alone.
    pub fn new(label: &'a str, text: &'a str) -> Self {
        Self {
            label,
            text,
            quote: None,
            attachments: MessageAttachments::default(),
        }
    }
}

/// Something said in an Outside conversation.
#[derive(Clone, Copy)]
pub struct OutsideMessage<'a> {
    pub speaker: &'a str,
    pub text: &'a str,
    /// Whether it was surely for the Bot. The turn of any other message may end without a reply.
    pub mentioned: bool,
    /// What others wrote there since the last turn. The model reads it as untrusted content, and it is
    /// never saved.
    pub overheard: &'a [Overheard],
    pub attachments: &'a MessageAttachments,
}

static NO_ATTACHMENTS: MessageAttachments = MessageAttachments {
    ids: Vec::new(),
    skipped: Vec::new(),
};

impl<'a> OutsideMessage<'a> {
    /// Words that somebody addressed to the Bot.
    pub fn to_bot(speaker: &'a str, text: &'a str) -> Self {
        Self {
            speaker,
            text,
            mentioned: true,
            overheard: &[],
            attachments: &NO_ATTACHMENTS,
        }
    }
}

/// How far the reply of an Outside turn is.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum OutsideReply {
    /// At work, and may still end without a word. Nothing may show in the conversation.
    Undecided,
    /// At work, and known to reply.
    Replying,
    Replied(String),
    /// Over, with nothing to say: the model chose so, or a notice said it all.
    Silent,
    /// Somebody stopped it, so what the model had written by then is no answer.
    Stopped,
    /// Over without the reply that it owed.
    Unfinished,
}

/// A new decision for the owner. Only its identity and scope cross the port.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DecisionOpened {
    pub bot_id: BotId,
    pub conversation_id: ConversationId,
    pub turn_id: Option<TurnId>,
    #[serde(rename = "id")]
    pub card_id: DecisionCardId,
    pub kind: String,
}

pub struct DecisionEvents(broadcast::Receiver<super::StreamEventEnvelope>);

impl DecisionEvents {
    /// Read only newly opened cards. Lag and closure propagate to the subscriber.
    pub async fn recv(&mut self) -> Result<DecisionOpened, broadcast::error::RecvError> {
        loop {
            let event = self.0.recv().await?;
            if event.kind != "decision_card_updated" {
                continue;
            }
            let Ok(mut payload) = serde_json::from_str::<serde_json::Value>(&event.event_json)
            else {
                continue;
            };
            let Some(card) = payload.get_mut("card") else {
                continue;
            };
            if card.get("status").and_then(serde_json::Value::as_str) == Some("pending")
                && card.get("version").and_then(serde_json::Value::as_u64) == Some(1)
                && let Ok(opened) = serde_json::from_value(card.take())
            {
                return Ok(opened);
            }
        }
    }
}

/// One pending line for the opener of an Outside conversation. Its ID survives restarts and moves.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProposalLine {
    pub turn_id: TurnId,
    pub id: String,
    pub conversation_id: ConversationId,
    pub text: String,
}

impl TurnEngine {
    pub fn owner_messages(&self) -> OwnerMessages {
        OwnerMessages(self.clone())
    }
}

impl OwnerMessages {
    /// Subscribe before sending. Only completed replies are delivered, never streaming parts.
    pub fn subscribe(&self) -> broadcast::Receiver<FinishedTurn> {
        self.0.finished.subscribe()
    }

    /// Subscribe before sending. These notifications are for the owner only.
    pub fn subscribe_decisions(&self) -> DecisionEvents {
        DecisionEvents(self.0.subscribe())
    }

    /// Subscribe before reading pending lines. A notification means to read again, also after
    /// coalesced changes. Only the opener of the conversation sends or acknowledges the lines.
    pub fn subscribe_proposals(&self) -> Result<tokio::sync::watch::Receiver<()>, OutsideError> {
        let work = self.0.ports.local_tasks.as_ref().map_err(Clone::clone)?;
        Ok(work.attempts.watch_stored())
    }

    pub async fn proposal_lines(
        &self,
        bot: &BotId,
        conversation: &ConversationId,
    ) -> Result<Vec<ProposalLine>, OutsideError> {
        self.0
            .core
            .turn_store
            .proposal_lines(bot, conversation)
            .await
            .map_err(TurnCommandError::from)
            .map_err(IntoDomainError::into_domain_error)
            .map_err(Into::into)
    }

    pub async fn acknowledge_proposal_line(
        &self,
        bot: &BotId,
        conversation: &ConversationId,
        id: &str,
    ) -> Result<bool, OutsideError> {
        self.0
            .core
            .turn_store
            .acknowledge_proposal_line(bot, conversation, id)
            .await
            .map_err(TurnCommandError::from)
            .map_err(IntoDomainError::into_domain_error)
            .map_err(Into::into)
    }

    pub async fn isolated_for_outside(&self, bot: &BotId) -> bool {
        self.0
            .resolve_brain_target(bot)
            .await
            .is_ok_and(|target| target.isolated_for_outside())
    }

    pub async fn open_outside(
        &self,
        bot_id: &BotId,
        title: &str,
        source_label: &str,
        access: OutsideAccess,
    ) -> Result<ConversationId, OutsideError> {
        let title = display_label(title)?.to_owned();
        let source = display_label(source_label)?.to_owned();
        let id = new_outside_id()?;
        let created = self
            .0
            .core
            .turn_store
            .open_outside(bot_id, &id, title, source, access, self.0.core.now_ms())
            .await
            .map_err(TurnCommandError::from)
            .map_err(IntoDomainError::into_domain_error)?;
        if !created {
            return Err(TurnCommandError::BotNotFound.into_domain_error().into());
        }
        self.outside_opened().await;
        Ok(id)
    }

    /// The same as [`Self::open_outside`], inside the transaction in which the caller saves what the
    /// conversation is for, so that neither is there without the other. Once that is committed,
    /// [`Self::outside_opened`] tells the clients.
    pub fn open_outside_in(
        &self,
        tx: &rusqlite::Transaction<'_>,
        bot: &BotId,
        title: &str,
        source_label: &str,
        access: OutsideAccess,
    ) -> Result<ConversationId, OutsideError> {
        let title = display_label(title)?;
        let source = display_label(source_label)?;
        let id = new_outside_id()?;
        let now = self.0.core.now_ms();
        let created = super::store::open_outside_tx(tx, bot, &id, title, source, access, now)
            .map_err(TurnCommandError::from)
            .map_err(IntoDomainError::into_domain_error)?;
        if !created {
            return Err(TurnCommandError::BotNotFound.into_domain_error().into());
        }
        Ok(id)
    }

    pub async fn outside_opened(&self) {
        self.0.emit_bots_updated().await;
    }

    pub fn set_outside_access(
        tx: &rusqlite::Transaction<'_>,
        bot: &BotId,
        conversation: &ConversationId,
        access: OutsideAccess,
    ) -> Result<(), sigo_store::StoreError> {
        let level = match access {
            OutsideAccess::AnswerOnly => "answer_only",
            OutsideAccess::Read => "read",
        };
        let changed=tx.execute("UPDATE bot_conversations SET access_level=?1 WHERE bot_id=?2 AND id=?3 AND kind='outside' AND ended=0",
            rusqlite::params![level,bot.as_str(),conversation.as_str()])?;
        if changed != 1 {
            return Err(rusqlite::Error::InvalidQuery.into());
        }
        Ok(())
    }

    /// The same as [`Self::outside_reply`], inside the transaction in which a Bot leaves.
    pub fn read_outside_reply(
        conn: &rusqlite::Connection,
        bot: &BotId,
        conversation: &ConversationId,
        turn: &TurnId,
    ) -> Result<OutsideReply, sigo_store::StoreError> {
        super::store::outside_reply(conn, bot, conversation, turn)
    }

    /// Close admission and keep the transcript available. An active reply is stopped.
    pub async fn end_outside(
        &self,
        bot_id: &BotId,
        conversation_id: &ConversationId,
    ) -> Result<(), OutsideError> {
        let active = self
            .0
            .core
            .turn_store
            .end_outside(bot_id, conversation_id)
            .await
            .map_err(TurnCommandError::from)
            .map_err(IntoDomainError::into_domain_error)?
            .ok_or_else(outside_missing)?;
        if let Some(turn) = active {
            self.0
                .stop_bot_turn(bot_id.clone(), turn)
                .await
                .map_err(IntoDomainError::into_domain_error)?;
        }
        self.0.emit_bots_updated().await;
        Ok(())
    }

    pub async fn recover_turn(
        &self,
        bot: &BotId,
        thread: Option<&ConversationId>,
        operation: &OperationId,
    ) -> Result<Option<TurnId>, DomainError> {
        let Some(summary) = self
            .0
            .core
            .bot_store
            .get_bot(bot)
            .await
            .map_err(TurnCommandError::from)
            .map_err(IntoDomainError::into_domain_error)?
        else {
            return Ok(None);
        };
        let conversation = thread.unwrap_or(&summary.owner_conversation_id).clone();
        self.0
            .turn_store()
            .replay_message(summary, &conversation, operation)
            .await
            .map(|outcome| outcome.map(|o| o.turn.id))
            .map_err(TurnCommandError::from)
            .map_err(IntoDomainError::into_domain_error)
    }

    pub async fn send_outside(
        &self,
        bot_id: &BotId,
        conversation_id: &ConversationId,
        operation_id: OperationId,
        message: OutsideMessage<'_>,
    ) -> Result<TurnId, OutsideError> {
        let text = message.text.trim();
        let message = OutsideMessage {
            speaker: display_label(message.speaker)?,
            ..message
        };
        validate_message(text, None, 32_000, message.attachments)?;
        let label = self
            .0
            .core
            .turn_store
            .outside_source(bot_id, conversation_id)
            .await
            .map_err(TurnCommandError::from)
            .map_err(IntoDomainError::into_domain_error)?
            .ok_or_else(outside_missing)?;
        self.0
            .submit_message(
                bot_id.clone(),
                operation_id,
                Said {
                    text,
                    source: MessageSource::Untrusted { label },
                    attachments: message.attachments.clone(),
                    quote: None,
                    wanted_at: None,
                },
                MessageTarget::Outside(conversation_id, &message),
            )
            .await
            .map(|sent| sent.turn_id)
            .map_err(|error| match error {
                TurnCommandError::ModelNotIsolated => OutsideError::ModelNotIsolated,
                other => OutsideError::Rejected(other.into_domain_error()),
            })
    }

    /// Answers a Question that can be typed. Returns the turn in which the Bot goes on with it, if
    /// there is one.
    pub async fn answer(
        &self,
        bot_id: BotId,
        card_id: DecisionCardId,
        expected_version: u32,
        label: &str,
        text: &str,
    ) -> Result<Option<TurnId>, DomainError> {
        let label = label.trim();
        let text = text.trim();
        let source = chat_source(label, text, None, 4_000, &NO_ATTACHMENTS)?;
        let answer = serde_json::json!({"kind": "text", "text": sigo_routines::scrub_webhook_tokens(text).0});
        match Box::pin(self.0.settle_decision(
            bot_id,
            card_id,
            expected_version,
            answer,
            label,
            source,
        ))
        .await
        .map_err(IntoDomainError::into_domain_error)?
        {
            super::decisions::CardAnswer::Answered { turn, .. } => Ok(turn),
            super::decisions::CardAnswer::Rejected { reason, detail, .. } => Err(DomainError::new(
                ErrorKind::FailedPrecondition,
                reason,
                detail.unwrap_or_else(|| "Read the current question in Sigo.".to_owned()),
            )),
        }
    }

    pub async fn outside_reply(
        &self,
        bot: &BotId,
        conversation: &ConversationId,
        turn: &TurnId,
    ) -> Result<OutsideReply, DomainError> {
        self.0
            .turn_store()
            .outside_reply(bot, conversation, turn)
            .await
            .map_err(TurnCommandError::from)
            .map_err(IntoDomainError::into_domain_error)
    }

    /// Stores what a chat app delivered for a message that is sent after it. For a message of the owner
    /// `conversation` is Main, and the message takes it along to the conversation it goes to. The message names it by
    /// its id. A repeat after a crash returns the same one.
    pub async fn stage_attachment(
        &self,
        bot: &BotId,
        conversation: &ConversationId,
        new: StageAttachment<'_>,
    ) -> Result<Attachment, DomainError> {
        self.0
            .core
            .stage_attachment(bot, conversation, new)
            .await
            .map_err(IntoDomainError::into_domain_error)
    }

    /// Shows the owner a message of which nothing arrived, with the reasons. The Bot is not asked
    /// anything, and reads of it with the next message. Without `conversation` it is the Main one.
    /// `speaker` is who sent it to an Outside conversation, and `app` the name of the chat app.
    pub async fn show_nothing_arrived(
        &self,
        bot: &BotId,
        conversation: Option<&ConversationId>,
        operation: &OperationId,
        app: &str,
        speaker: Option<&str>,
        skipped: Vec<SkippedAttachment>,
    ) -> Result<(), DomainError> {
        let shown = async {
            let core = &self.0.core;
            let summary = core.bot_store.get_bot(bot).await?;
            let summary = summary.ok_or(TurnCommandError::BotNotFound)?;
            let conversation = conversation.unwrap_or(&summary.owner_conversation_id);
            let label = match speaker {
                Some(_) => core.turn_store.outside_source(bot, conversation).await?,
                None => None,
            };
            let source = match label {
                Some(label) => MessageSource::Untrusted { label },
                None => MessageSource::ChatAccount {
                    label: app.to_owned(),
                },
            };
            let message = UnansweredMessage {
                bot: bot.clone(),
                conversation: conversation.clone(),
                // The operation itself stays free: a turn that is found by it owes a reply.
                operation: format!("{operation}:nothing-arrived").parse()?,
                turn: format!("turn_{}", super::short_hex_12()).parse()?,
                source,
                speaker: speaker.map(ToOwned::to_owned),
                skipped,
                now_ms: core.now_ms(),
            };
            let item = core.turn_store.insert_unanswered_message(message).await?;
            if let Some(item) = item {
                core.emit_changed_items(&[item]).await;
            }
            Ok(())
        };
        shown
            .await
            .map_err(|error: TurnCommandError| error.into_domain_error())
    }

    /// The owner wrote in a chat app. This is an owner message with chat provenance, never another
    /// Routine turn.
    pub async fn send(
        &self,
        bot: BotId,
        operation: OperationId,
        message: ChatMessage<'_>,
        target: ChatTarget<'_>,
    ) -> Result<TurnId, DomainError> {
        let ChatMessage {
            label,
            text,
            quote,
            attachments,
        } = message;
        let text = text.trim();
        let source = chat_source(label.trim(), text, quote, 32_000, &attachments)?;
        let target = match target {
            ChatTarget::Main => MessageTarget::Main,
            ChatTarget::Known(conversation) => MessageTarget::Owner(conversation.as_str()),
            ChatTarget::Opens(conversation) => MessageTarget::NewSide(conversation.as_str()),
        };
        let said = Said {
            text,
            source,
            attachments,
            quote,
            wanted_at: None,
        };
        self.0
            .submit_message(bot, operation, said, target)
            .await
            .map(|sent| sent.turn_id)
            .map_err(IntoDomainError::into_domain_error)
    }
}

fn outside_missing() -> DomainError {
    DomainError::new(
        ErrorKind::NotFound,
        codes::INVALID_REQUEST,
        "Open an Outside conversation first.",
    )
}

fn chat_source(
    label: &str,
    text: &str,
    quote: Option<&str>,
    limit: usize,
    attachments: &MessageAttachments,
) -> Result<MessageSource, DomainError> {
    display_label(label)?;
    validate_message(text, quote, limit, attachments)?;
    Ok(MessageSource::ChatAccount {
        label: label.to_owned(),
    })
}

fn new_outside_id() -> Result<ConversationId, DomainError> {
    format!("group_{}", uuid::Uuid::new_v4())
        .parse()
        .map_err(TurnCommandError::from)
        .map_err(IntoDomainError::into_domain_error)
}

fn display_label(label: &str) -> Result<&str, DomainError> {
    let label = label.trim();
    if label.is_empty()
        || label.encode_utf16().count() > 160
        || label.contains(['\u{2066}', '\u{2067}', '\u{2068}', '\u{2069}'])
    {
        return Err(DomainError::new(
            ErrorKind::InvalidArgument,
            codes::INVALID_REQUEST,
            "Give a display label of up to 160 characters.",
        ));
    }
    Ok(label)
}

fn validate_message(
    text: &str,
    quote: Option<&str>,
    limit: usize,
    attachments: &MessageAttachments,
) -> Result<(), DomainError> {
    if (text.is_empty() && !attachments.carry_a_message())
        || text.encode_utf16().count() + quote.map_or(0, |q| q.encode_utf16().count()) > limit
    {
        return Err(DomainError::new(
            ErrorKind::InvalidArgument,
            codes::INVALID_REQUEST,
            format!("Give a message of up to {limit} characters."),
        ));
    }
    Ok(())
}
