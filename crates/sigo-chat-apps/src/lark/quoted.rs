//! Reads a message that somebody quotes. An event of Lark has only its id.

use std::time::Duration;

use serde::Deserialize;
use serde_json::Value;

use super::{Session, api, inbound, message::MESSAGES};
use crate::ids::{ChatId, MessageId};

/// How long the words may take before the turn begins without them.
const PATIENCE: Duration = Duration::from_secs(5);

impl Session {
    /// `None` when Lark does not give them, or the message is of another chat.
    pub(crate) async fn words_of(&self, chat: &ChatId, message: &MessageId) -> Option<String> {
        #[derive(Deserialize)]
        struct Found {
            #[serde(default)]
            items: Vec<Value>,
        }
        let path = format!("{MESSAGES}/{}", message.as_ref());
        let read = tokio::time::timeout(PATIENCE, self.get(&path, &[]));
        let found: Found = api::data(&read.await.ok()?.ok()?).ok()?;
        // A message that holds others comes with them.
        let mut items = found.items.into_iter();
        let item = items.find(|item| {
            item.get("message_id")
                .is_some_and(|id| *id == *message.as_ref())
        })?;
        inbound::read_words(item, chat)
    }
}
