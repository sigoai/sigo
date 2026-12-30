//! Reads a message that somebody quotes. An event of Lark has only its id.

use std::time::Duration;

use serde::Deserialize;
use serde_json::Value;

use super::{
    Session,
    api::{self, Failure},
    inbound,
    message::{MESSAGES, is_gone},
    setup::READ_MESSAGES,
};
use crate::{
    Error, Result, SkipReason,
    ids::{ChatId, MessageId},
    platform::QuotedFiles,
};

/// How long the message may take before the turn begins without it.
const PATIENCE: Duration = Duration::from_secs(5);

impl Session {
    /// `None` when Lark does not give them, or the message is of another chat.
    pub(crate) async fn words_of(&self, chat: &ChatId, message: &MessageId) -> Option<String> {
        inbound::read_words(self.message(message).await.ok()??, chat)
    }

    /// The pictures and files of a message of this chat.
    pub(crate) async fn files_of(&self, chat: &ChatId, message: &MessageId) -> Result<QuotedFiles> {
        match self.message(message).await {
            Ok(Some(message)) => Ok(Ok(inbound::read_files(message, chat))),
            // It was taken back, as everybody there can see.
            Ok(None) => Ok(Ok(Vec::new())),
            Err(failure) if is_gone(&failure) => Ok(Ok(Vec::new())),
            Err(Failure::NotPermitted) => Ok(Err(SkipReason::QuoteNotPermitted {
                permission: READ_MESSAGES,
            })),
            Err(Failure::Refused(_)) => Ok(Err(SkipReason::NotDownloaded)),
            Err(failure) => Err(failure.into()),
        }
    }

    /// Whether this app sent the message. `None` when Lark does not say.
    pub(crate) async fn wrote(&self, message: &MessageId) -> Option<bool> {
        let message = self.message(message).await.ok()??;
        Some(message.pointer("/sender/id")?.as_str()? == self.app)
    }

    /// A message as Lark gives it when it is asked for by its id.
    async fn message(&self, message: &MessageId) -> std::result::Result<Option<Value>, Failure> {
        #[derive(Deserialize)]
        struct Found {
            #[serde(default)]
            items: Vec<Value>,
        }
        let path = format!("{MESSAGES}/{}", message.as_ref());
        let read = tokio::time::timeout(PATIENCE, self.get(&path, &[]));
        let bytes = read.await.map_err(|_| Error::Unavailable)??;
        let found: Found = api::data(&bytes)?;
        // A message that holds others comes with them.
        let mut items = found.items.into_iter();
        Ok(items.find(|item| {
            item.get("message_id")
                .is_some_and(|id| *id == *message.as_ref())
        }))
    }
}
