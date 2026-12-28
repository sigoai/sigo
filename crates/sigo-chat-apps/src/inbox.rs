//! What reaches the Bot from any chat app: admission, repeats and pairing.

use sha2::{Digest, Sha256};
use sigo_types::{error::codes, id::OperationId};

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
    Group(GroupMessage),
    /// The Bot is in a group now. Without `by`, no person put it there.
    Joined {
        chat: ChatId,
        name: Option<String>,
        by: Option<PersonId>,
    },
    Left(ChatId),
}

/// Text from a person, never from another bot.
pub(crate) struct DirectMessage {
    pub sender: PersonId,
    pub chat: ChatId,
    pub text: String,
    pub sent_at_ms: i64,
    pub forwarded: bool,
    pub quote: Option<Quote>,
    /// The code, when the whole message is an attempt to pair.
    pub pairing_code: Option<String>,
}

pub(crate) struct Quote {
    pub message: MessageId,
    pub by_bot: bool,
    pub text: Option<String>,
}

/// Text that a person addressed to the Bot in a group.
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

impl GroupMessage {
    pub(crate) fn is_fresh(&self, now: i64) -> bool {
        is_fresh(self.sent_at_ms, GROUP_AGE_MS, now)
    }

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
    /// Takes one event. The chat app may forget it once this returns.
    pub(crate) async fn accept(
        &self,
        connection: &Connection,
        event: EventId,
        incoming: Incoming,
    ) -> Result<()> {
        let now = self.clock.now().0;
        let owner = self.store.owner(connection.id.clone()).await?;
        match (incoming, owner) {
            (Incoming::Direct(message), owner) => {
                if is_fresh(message.sent_at_ms, DIRECT_AGE_MS, now) {
                    self.accept_direct(connection, event, message, owner, now)
                        .await?;
                }
                return Ok(());
            }
            // Until it is paired, the Bot is in no group.
            (_, None) => return Ok(()),
            (Incoming::Group(message), Some(_)) => {
                self.accept_group(connection, event, message, now).await?;
            }
            (Incoming::Joined { chat, name, by }, Some(owner)) => {
                let by_owner = by.is_some_and(|person| person == owner.person);
                self.join_group(connection, event, &chat, name.as_deref(), by_owner, now)
                    .await?;
            }
            (Incoming::Left(chat), Some(_)) => {
                self.leave_group(connection, event, &chat, now).await?;
            }
        }
        connection.wake.notify_one();
        Ok(())
    }

    async fn accept_direct(
        &self,
        connection: &Connection,
        event: EventId,
        message: DirectMessage,
        owner: Option<Owner>,
        now: i64,
    ) -> Result<()> {
        let Some(owner) = owner else {
            if let Some(code) = &message.pairing_code
                && self
                    .store
                    .pair(
                        connection.id.clone(),
                        code_hash(code),
                        Owner {
                            person: message.sender,
                            chat: message.chat,
                        },
                        now,
                    )
                    .await?
            {
                self.host.changed();
                connection.wake.notify_one();
            }
            return Ok(());
        };
        if message.sender != owner.person {
            return self
                .private_notice(
                    connection,
                    message.sender,
                    &message.chat,
                    now,
                    "This Bot is private.",
                )
                .await;
        }
        if message.pairing_code.is_some()
            || self
                .store
                .seen(connection.id.clone(), event.clone())
                .await?
            || self
                .reply_to_notice(connection, &event, &message, &owner)
                .await?
        {
            return Ok(());
        }
        // The Bot records this operation ID with the message itself, including when
        // it steers an active turn. A crash before the receipt commits replays that turn.
        let sent = self
            .host
            .send(
                &connection.bot,
                connection.app,
                operation(connection, &event)?,
                &message.text,
                message.forwarded,
            )
            .await;
        let declined = match sent {
            Ok(turn) => {
                #[cfg(feature = "test-support")]
                connection.pause(Boundary::BotCommitted).await;
                self.store
                    .accepted(connection.id.clone(), event, turn)
                    .await?;
                connection.wake.notify_one();
                return Ok(());
            }
            Err(error) if error.code == codes::BOT_PAUSED => "This Bot is paused.",
            Err(error) if error.code == codes::MODEL_NOT_READY => {
                "This Bot needs a model. Check Models in Sigo and send your message again."
            }
            Err(error) => return Err(Error::Bot(error.kind)),
        };
        self.store.handled(connection.id.clone(), event).await?;
        self.private_notice(connection, owner.person, &owner.chat, now, declined)
            .await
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
