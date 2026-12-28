//! What reaches the Bot from any chat app.
//!
//! [`Context::accept`] admits an event and stores it, after which the chat app may forget it.
//! [`work`] then gives it to the Bot, also after a restart. What is not admitted is never stored.

pub(crate) mod store;
mod work;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sigo_types::id::{ConversationId, DecisionCardId, OperationId};

#[cfg(feature = "test-support")]
use crate::test_support::Boundary;
use crate::{
    Connection, Context, Error, Result,
    ids::{ChatId, EventId, MessageId, PersonId, ThreadId},
    store::Owner,
};

/// A message in a direct chat is answered for a day.
const DIRECT_AGE_MS: i64 = 86_400_000;
/// A group has moved on after half an hour.
const GROUP_AGE_MS: i64 = 1_800_000;

/// What a chat app's module makes of an event that concerns the Bot.
pub(crate) enum Incoming {
    Direct(DirectMessage),
    /// Text from a person in a group, whoever it is for.
    Group {
        from: PersonId,
        to: Addressee,
        message: GroupMessage,
    },
    /// The Bot is in a group now. Without `by`, no person put it there.
    Joined {
        chat: ChatId,
        name: Option<String>,
        by: Option<PersonId>,
    },
    Left(ChatId),
}

/// Whom a group message is for, as far as the message itself shows it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Addressee {
    /// It mentions the Bot, or replies to it.
    Bot,
    /// It mentions somebody, and not the Bot.
    SomebodyElse,
    Nobody,
}

/// Text from a person, never from another bot.
pub(crate) struct DirectMessage {
    pub sender: PersonId,
    pub chat: ChatId,
    /// The code, when the whole message is an attempt to pair.
    pub pairing_code: Option<String>,
    pub words: Words,
}

/// What somebody said in a direct chat. It is stored only when the owner said it.
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Words {
    pub text: String,
    pub sent_at_ms: i64,
    pub forwarded: bool,
    pub quote: Option<Quote>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Quote {
    pub message: MessageId,
    pub by_bot: bool,
    pub text: Option<String>,
}

/// What a person said in a group. It is stored only when the core admits it as said to the Bot.
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct GroupMessage {
    pub chat: ChatId,
    pub name: Option<String>,
    pub thread: Option<ThreadId>,
    /// The message of the Bot that this one replies to.
    pub reply: Option<MessageId>,
    pub message: MessageId,
    pub speaker: String,
    pub text: String,
    pub forwarded: bool,
    pub quoted: Option<String>,
    pub sent_at_ms: i64,
}

/// What a stored event still asks for. It is saved, and it travels with the Bot, so its form is a
/// contract.
#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum Work {
    /// The owner spoke in the direct chat.
    Direct(Words),
    /// Somebody else wrote in a direct chat, and is told that the Bot is private.
    #[serde(rename_all = "camelCase")]
    Stranger { chat: ChatId },
    /// Somebody spoke to the Bot in an allowed group.
    #[serde(rename_all = "camelCase")]
    Group {
        group: String,
        message: GroupMessage,
        /// Whether it was surely for the Bot. If not, the Bot may stay silent.
        mentioned: bool,
    },
    /// Somebody spoke to the Bot in a group that is not allowed, and is told so.
    #[serde(rename_all = "camelCase")]
    NotAllowed {
        group: String,
        chat: ChatId,
        thread: Option<ThreadId>,
        message: MessageId,
        sent_at_ms: i64,
    },
    /// The owner has to say whether the Bot may answer in this group.
    #[serde(rename_all = "camelCase")]
    AskOwner { group: String },
    /// The Bot left the group, and nothing of it goes on.
    #[serde(rename_all = "camelCase")]
    Left {
        group: String,
        threads: Vec<ConversationId>,
        question: Option<DecisionCardId>,
    },
}

/// What to keep of an event.
pub(crate) enum Verdict {
    /// Not even that it came.
    Nothing,
    /// That it came, so that a repeat is recognized.
    Receipt,
    Work(Box<Work>),
}

impl Verdict {
    pub(crate) fn work(work: Work) -> Self {
        Self::Work(Box::new(work))
    }
}

fn direct_is_fresh(sent_at_ms: i64, now: i64) -> bool {
    is_fresh(sent_at_ms, DIRECT_AGE_MS, now)
}

pub(crate) fn group_is_fresh(sent_at_ms: i64, now: i64) -> bool {
    is_fresh(sent_at_ms, GROUP_AGE_MS, now)
}

impl GroupMessage {
    /// The words for the model. What is not the speaker's own says so.
    pub(crate) fn prompt(&self) -> String {
        let mut prompt = if self.forwarded {
            format!("Forwarded message:\n{}", self.text)
        } else {
            self.text.clone()
        };
        if let Some(quoted) = &self.quoted {
            prompt.push_str("\n\nQuoted message:\n");
            prompt.push_str(quoted);
        }
        prompt
    }
}

fn is_fresh(sent_at_ms: i64, age_ms: i64, now: i64) -> bool {
    sent_at_ms >= now.saturating_sub(age_ms)
}

pub(crate) fn code_hash(code: &str) -> Vec<u8> {
    Sha256::digest(code.as_bytes()).to_vec()
}

/// The Bot records this with the message, so a repeat finds the turn it already began.
pub(crate) fn operation(connection: &Connection, event: &EventId) -> Result<OperationId> {
    format!(
        "{}:{}:{}",
        connection.app.key(),
        connection.id,
        event.as_ref()
    )
    .parse()
    .map_err(|_| Error::Storage)
}

impl Context {
    /// Admits one event and stores it. The chat app may forget it once this returns, so nothing
    /// here waits for the Bot or for the chat app.
    ///
    /// `event` is the key by which the chat app repeats a message, whatever way it arrives. An
    /// event that is known already changes nothing.
    pub(crate) async fn accept(
        &self,
        connection: &Connection,
        event: EventId,
        incoming: Incoming,
    ) -> Result<()> {
        let now = self.clock.now().0;
        let fresh = match &incoming {
            Incoming::Direct(message) => direct_is_fresh(message.words.sent_at_ms, now),
            Incoming::Group { message, .. } => group_is_fresh(message.sent_at_ms, now),
            Incoming::Joined { .. } | Incoming::Left(_) => true,
        };
        if !fresh {
            return Ok(());
        }
        let Some(owner) = self.store.owner(connection.id.clone()).await? else {
            // Until it is paired, the Bot answers nobody and is in no group.
            return match incoming {
                Incoming::Direct(message) => self.pair(connection, message, now).await,
                _ => Ok(()),
            };
        };
        if self.store.seen(&connection.id, &event).await? {
            return Ok(());
        }
        let verdict = match incoming {
            Incoming::Direct(message) => {
                self.admit_direct(connection, message, &owner, now).await?
            }
            Incoming::Group { from, to, message } => {
                self.admit_group(connection, &from, to, message, now)
                    .await?
            }
            Incoming::Joined { chat, name, by } => {
                let by_owner = by.is_some_and(|person| person == owner.person);
                self.join_group(connection, &chat, name.as_deref(), by_owner, now)
                    .await?
            }
            Incoming::Left(chat) => {
                self.store.leave(&connection.id, &event, &chat).await?;
                self.host.changed();
                Verdict::Nothing
            }
        };
        #[cfg(feature = "test-support")]
        connection.pause(Boundary::BeforeStored).await;
        match verdict {
            Verdict::Nothing => {}
            Verdict::Receipt => self.store.receive(&connection.id, &event, None).await?,
            Verdict::Work(work) => {
                self.store
                    .receive(&connection.id, &event, Some(*work))
                    .await?;
            }
        }
        connection.stored.notify_one();
        #[cfg(feature = "test-support")]
        connection.pause(Boundary::Stored).await;
        Ok(())
    }

    async fn pair(&self, connection: &Connection, message: DirectMessage, now: i64) -> Result<()> {
        let Some(code) = &message.pairing_code else {
            return Ok(());
        };
        let owner = Owner {
            person: message.sender,
            chat: message.chat,
        };
        if self
            .store
            .pair(connection.id.clone(), code_hash(code), owner, now)
            .await?
        {
            self.host.changed();
            connection.wake.notify_one();
        }
        Ok(())
    }

    async fn admit_direct(
        &self,
        connection: &Connection,
        message: DirectMessage,
        owner: &Owner,
        now: i64,
    ) -> Result<Verdict> {
        if message.sender != owner.person {
            let told = !self
                .store
                .allow_notice(connection.id.clone(), message.sender, now)
                .await?;
            return Ok(if told {
                Verdict::Nothing
            } else {
                Verdict::work(Work::Stranger { chat: message.chat })
            });
        }
        Ok(if message.pairing_code.is_some() {
            Verdict::Nothing
        } else {
            Verdict::work(Work::Direct(message.words))
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_group_message_is_answered_for_exactly_half_an_hour() {
        assert!(is_fresh(200_000, GROUP_AGE_MS, 2_000_000));
        assert!(!is_fresh(199_000, GROUP_AGE_MS, 2_000_000));
    }
}
