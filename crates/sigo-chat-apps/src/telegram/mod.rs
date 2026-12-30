//! Telegram: long polling over the Bot API, plain text with entities, forum topics and replies.
//!
//! What only Telegram has stays here: numeric ids, a webhook or a second program that takes the
//! messages, and a group whose id changes when it becomes a supergroup.

mod album;
mod api;
mod files;
mod format;
mod inbound;
mod receive;

pub use api::Telegram;

use api::{Failure, Message};
use aws_lc_rs::rand::{SecureRandom, SystemRandom};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use serde_json::json;
use sigo_types::secret::SecretString;

use crate::{
    Error, Result,
    account::{Identity, Profile},
    ids::{AppAccountId, ChatId, MessageId, ThreadId},
    platform::{Outbound, PairingCode, PairingOffer, Part},
    store::Store,
};

/// Who else receives the messages of this bot.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Conflict {
    Webhook,
    Polling,
}

impl Conflict {
    pub(crate) fn key(self) -> &'static str {
        match self {
            Self::Webhook => "webhook",
            Self::Polling => "polling",
        }
    }

    pub(crate) fn from_key(key: &str) -> Option<Self> {
        match key {
            "webhook" => Some(Self::Webhook),
            "polling" => Some(Self::Polling),
            _ => None,
        }
    }
}

/// Every Telegram id is a number, and is text outside this module.
fn number(id: &impl AsRef<str>) -> Result<i64> {
    id.as_ref().parse().map_err(|_| Error::Storage)
}

/// A private chat has the id of the person in it, and a group one below zero.
fn is_private(chat: i64) -> bool {
    chat > 0
}

pub(crate) fn is_identity(id: &AppAccountId, username: &str) -> bool {
    number(id).is_ok_and(|id| id > 0)
        && !username.is_empty()
        && username
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_')
}

pub(crate) fn render(text: &str) -> Vec<Part> {
    format::render(text)
        .iter()
        .map(|part| Part::new(json!(part)))
        .collect()
}

pub(crate) fn plain(text: &str) -> Part {
    Part::new(json!({ "text": text }))
}

impl Telegram {
    pub(crate) async fn verify(&self, token: &SecretString) -> Result<Identity> {
        let bot = self.get_me(token).await?;
        Ok(Identity {
            id: AppAccountId::new(bot.id.to_string()),
            name: bot.first_name,
            profile: Profile::Telegram {
                username: bot.username,
            },
        })
    }
}

/// The client with the token of one bot.
pub(crate) struct Session {
    api: Telegram,
    token: SecretString,
    bot: i64,
    username: String,
}

impl Session {
    pub(crate) fn new(
        api: Telegram,
        token: SecretString,
        bot: &AppAccountId,
        username: String,
    ) -> Result<Self> {
        Ok(Self {
            api,
            token,
            bot: number(bot)?,
            username,
        })
    }

    /// Shows that the Bot works: in a topic of the chat, or in the chat itself.
    pub(crate) async fn typing(&self, chat: &ChatId, thread: Option<&ThreadId>) -> Result<()> {
        let topic = thread.map(number).transpose()?;
        Ok(self.api.typing(&self.token, number(chat)?, topic).await?)
    }

    pub(crate) async fn send(
        &self,
        store: &Store,
        account: &str,
        message: Outbound<'_>,
    ) -> Result<MessageId> {
        let part: format::Part = message.part.decode()?;
        let chat = number(message.chat)?;
        // In a private chat the topic alone says where a message goes. It follows what it answers
        // and shows no quote of it, in a topic as outside of one.
        let reply = message.reply.filter(|_| !is_private(chat));
        let mut target = Message {
            chat,
            topic: message.thread.map(number).transpose()?,
            reply: reply.map(number).transpose()?,
            text: &part.text,
            entities: &part.entities,
        };
        loop {
            match self.api.send(&self.token, target).await {
                Ok(id) => return Ok(MessageId::new(id.to_string())),
                Err(Failure::Upgraded(chat)) if chat != target.chat => {
                    store
                        .readdress_group(
                            account,
                            &ChatId::new(target.chat.to_string()),
                            &ChatId::new(chat.to_string()),
                        )
                        .await?;
                    // The new group knows neither the topics nor the messages of the old one.
                    target = Message {
                        chat,
                        topic: None,
                        reply: None,
                        ..target
                    };
                }
                // Only a known forum topic is a safe destination without its original reply anchor.
                Err(Failure::MissingReply) if target.topic.is_some() && target.reply.is_some() => {
                    target.reply = None;
                }
                Err(Failure::MissingReply | Failure::Refused(_)) => return Err(Error::Refused),
                Err(failure) => return Err(failure.into()),
            }
        }
    }

    /// The link opens the private chat, where `Start` sends the code.
    pub(crate) fn pairing_offer(&self) -> Result<PairingOffer> {
        let mut random = [0; 32];
        SystemRandom::new()
            .fill(&mut random)
            .map_err(|_| Error::Storage)?;
        let code = URL_SAFE_NO_PAD.encode(random);
        Ok(PairingOffer {
            url: format!("https://t.me/{}?start={code}", self.username),
            code: PairingCode::Link(code),
        })
    }

    pub(crate) async fn remove_webhook(&self) -> Result<()> {
        if self.api.has_webhook(&self.token).await? {
            self.api.delete_webhook(&self.token).await?;
        }
        Ok(())
    }

    #[cfg(feature = "test-support")]
    pub(crate) fn checkpoints(&self) -> &crate::test_support::Checkpoints {
        &self.api.checkpoints
    }
}
