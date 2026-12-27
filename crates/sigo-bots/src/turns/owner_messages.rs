//! The Bot conversation's in-process port for a paired owner. The caller owns routing and
//! authentication. A display label is never a device credential.

use serde::{Deserialize, Serialize};
use sigo_types::error::{DomainError, ErrorKind, IntoDomainError, codes};
use sigo_types::id::{BotId, DecisionCardId, OperationId, TurnId};
use tokio::sync::broadcast;

use super::TurnEngine;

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
pub struct OwnerMessages(TurnEngine);

#[derive(Debug, Clone)]
pub struct FinishedTurn {
    pub bot_id: BotId,
    pub turn_id: TurnId,
    pub reply: String,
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

    pub async fn answer(
        &self,
        bot_id: BotId,
        card_id: DecisionCardId,
        expected_version: u32,
        label: &str,
        text: &str,
    ) -> Result<(), DomainError> {
        let label = label.trim();
        let text = text.trim();
        let source = chat_source(label, text, None, 4_000)?;
        let answer = serde_json::json!({"kind": "text", "text": sigo_routines::scrub_webhook_tokens(text).0});
        match self
            .0
            .settle_decision(bot_id, card_id, expected_version, answer, label, source)
            .await
            .map_err(IntoDomainError::into_domain_error)?
        {
            super::decisions::CardAnswer::Answered { .. } => Ok(()),
            super::decisions::CardAnswer::Rejected { reason, .. } => Err(DomainError::new(
                ErrorKind::FailedPrecondition,
                reason,
                "Read the current question in Sigo.",
            )),
        }
    }

    pub async fn send(
        &self,
        bot_id: BotId,
        operation_id: OperationId,
        label: &str,
        text: &str,
        quote: Option<&str>,
    ) -> Result<TurnId, DomainError> {
        let text = text.trim();
        let source = chat_source(label.trim(), text, quote, 32_000)?;
        self.0
            .submit_message(bot_id, operation_id, text, source, quote)
            .await
            .map(|sent| sent.turn_id)
            .map_err(IntoDomainError::into_domain_error)
    }
}

fn chat_source(
    label: &str,
    text: &str,
    quote: Option<&str>,
    limit: usize,
) -> Result<MessageSource, DomainError> {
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
    if text.is_empty()
        || text.encode_utf16().count() + quote.map_or(0, |q| q.encode_utf16().count()) > limit
    {
        return Err(DomainError::new(
            ErrorKind::InvalidArgument,
            codes::INVALID_REQUEST,
            format!("Give a message of up to {limit} characters."),
        ));
    }
    Ok(MessageSource::ChatAccount {
        label: label.to_owned(),
    })
}
