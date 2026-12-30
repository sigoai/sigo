//! What reaches the Bot from any chat app.
//!
//! [`Context::accept`] admits an event and stores it, after which the chat app may forget it.
//! [`work`] then gives it to the Bot, also after a restart. What is not admitted is never stored.

mod files;
pub(crate) mod store;
mod work;

pub(crate) use files::{Brought, Reader};

use serde::{Deserialize, Serialize};
use sigo_types::id::{ConversationId, DecisionCardId, OperationId};

#[cfg(feature = "test-support")]
use crate::test_support::Boundary;
use crate::{
    Connection, Context, Error, Result,
    groups::Refusal,
    ids::{ChatId, EventId, MessageId, PersonId, ThreadId},
    platform::PairingCode,
    store::Owner,
};

pub(crate) const PAUSED: &str = "This Bot is paused.";
pub(crate) const TOO_LONG: &str = "This message is too long. Send it in shorter parts.";

/// A message in a direct chat is answered for a day.
pub(crate) const DIRECT_AGE_MS: i64 = 86_400_000;
/// A group has moved on after half an hour.
const GROUP_AGE_MS: i64 = 1_800_000;

/// What a chat app's module makes of an event that concerns the Bot.
pub(crate) enum Incoming {
    Direct(DirectMessage),
    /// What a person said or sent in a group, whoever it is for.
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

/// From a person, never from another bot.
pub(crate) struct DirectMessage {
    pub sender: PersonId,
    pub chat: ChatId,
    /// The code, when the whole message is an attempt to pair.
    pub pairing_code: Option<PairingCode>,
    pub said: Said,
}

pub(crate) enum Said {
    Words(Words),
    /// A voice message, a video or anything else that the Bot cannot take, and no words.
    NotText {
        sent_at_ms: i64,
    },
}

impl From<Words> for Said {
    fn from(words: Words) -> Self {
        if words.text.trim().is_empty() && !words.files.iter().any(SentFile::is_taken) {
            Self::NotText {
                sent_at_ms: words.sent_at_ms,
            }
        } else {
            Self::Words(words)
        }
    }
}

impl Said {
    fn sent_at_ms(&self) -> i64 {
        match self {
            Self::Words(words) => words.sent_at_ms,
            Self::NotText { sent_at_ms } => *sent_at_ms,
        }
    }
}

/// A message of the owner in the direct chat: what they said, and the event that brought it.
#[derive(Clone, Copy)]
pub(crate) struct OwnerMessage<'a> {
    pub event: &'a EventId,
    pub words: &'a Words,
}

/// What somebody said in a direct chat. It is stored only when the owner said it.
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Words {
    /// Empty when the message is only a picture.
    pub text: String,
    pub sent_at_ms: i64,
    pub forwarded: bool,
    pub quote: Option<Quote>,
    /// In the order of the message.
    pub files: Vec<SentFile>,
    /// The topic that it was said in. Words that were stored before topics counted have none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub topic: Option<Topic>,
}

/// A topic of the direct chat: what the chat app itself keeps as a thread there (ADR-0116). A
/// quoted reply outside of one is no topic. Words in a topic that is under a message quote that
/// message, so a topic under a message of the Bot goes where that message came from.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Topic {
    pub thread: ThreadId,
    /// The message itself, which an answer in the topic goes under.
    pub message: MessageId,
}

/// A picture or a file of a message, as the chat app keeps it. The bytes are never stored here: this
/// is what it takes to ask for them, also after a restart (ADR-0124).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct SentFile {
    pub kind: SentFileKind,
    /// What the chat app calls the bytes. Never an address, which could hold a token.
    pub key: String,
    /// The message that holds it, which the chat app may want to know beside the key.
    pub message: MessageId,
    pub name: Option<String>,
    /// In bytes, where the message says it.
    pub size: Option<u64>,
}

/// What the message calls it. Whether a [`Self::File`] is a picture is known from its bytes.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum SentFileKind {
    Image,
    File,
    /// A voice message, a video or anything else that a Bot does not take. It is never asked for.
    NotAccepted,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Quote {
    pub message: MessageId,
    pub by_bot: bool,
    pub text: Option<String>,
    pub files: Vec<SentFile>,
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
    /// The message that this one quotes, where the chat app has to be asked for its words.
    pub quotes: Option<MessageId>,
    pub message: MessageId,
    /// Absent where the message does not say it, and the chat app has to be asked.
    pub speaker: Option<String>,
    /// Empty when the message is only a picture, with or without a mention of the Bot.
    pub text: String,
    pub forwarded: bool,
    pub quoted: Option<String>,
    /// In the order of the message.
    pub files: Vec<SentFile>,
    /// Of the message that this one quotes.
    pub quoted_files: Vec<SentFile>,
    pub sent_at_ms: i64,
}

/// What a stored event still asks for. It is saved, and it travels with the Bot, so its form is a
/// contract.
#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum Work {
    /// The owner spoke in the direct chat.
    Direct(Words),
    /// The owner sent something that the Bot cannot take, and is told so.
    #[serde(rename_all = "camelCase")]
    NotText { chat: ChatId },
    /// The code that the owner typed was right, and the answer shows that sending works too.
    #[serde(rename_all = "camelCase")]
    Paired { chat: ChatId },
    /// Somebody else wrote in a direct chat, and is told that the Bot is private.
    #[serde(rename_all = "camelCase")]
    Stranger { chat: ChatId },
    /// Somebody spoke to the Bot in an allowed group.
    #[serde(rename_all = "camelCase")]
    Group {
        group: String,
        message: GroupMessage,
        /// Who may stop the answer.
        from: PersonId,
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
    /// Somebody who spoke to the Bot in a group is told why there is no answer. The group's record
    /// says already that it was, so this is what makes it true.
    #[serde(rename_all = "camelCase")]
    NoAnswer {
        group: String,
        chat: ChatId,
        thread: Option<ThreadId>,
        message: MessageId,
        because: Refusal,
    },
    /// The owner has to say whether the Bot may answer in this group, or no longer has to.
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

impl SentFile {
    /// Whether a Bot takes such a thing, so that it is asked for.
    fn is_taken(&self) -> bool {
        self.kind != SentFileKind::NotAccepted
    }

    /// What stands for it in words, where nobody asks for its bytes.
    fn placeholder(&self) -> String {
        match (self.kind, &self.name) {
            (SentFileKind::Image, _) => "[Picture]".to_owned(),
            (SentFileKind::NotAccepted, Some(name)) => format!("[{name}]"),
            (SentFileKind::File | SentFileKind::NotAccepted, _) => "[File]".to_owned(),
        }
    }
}

impl GroupMessage {
    /// Whether the person said or sent anything that a turn could answer.
    pub(crate) fn has_something(&self) -> bool {
        !self.text.trim().is_empty() || self.files.iter().any(SentFile::is_taken)
    }

    /// Whether files are asked for with it, or may be.
    pub(crate) fn brings_files(&self) -> bool {
        let mut files = self.files.iter().chain(&self.quoted_files);
        self.quotes.is_some() || files.any(SentFile::is_taken)
    }

    /// The words of a message that is not for the Bot, with the names of what came with it. They
    /// stand first, where a long text does not push them out.
    pub(crate) fn beside(&self) -> String {
        let prompt = self.prompt();
        let files = self.files.iter().map(SentFile::placeholder);
        let words = (!prompt.trim().is_empty()).then_some(prompt);
        files.chain(words).collect::<Vec<_>>().join("\n")
    }

    /// The words for the model. What is not the speaker's own says so.
    pub(crate) fn prompt(&self) -> String {
        let mut prompt = if self.forwarded {
            format!("Forwarded message:\n{}", self.text)
        } else {
            self.text.clone()
        };
        if let Some(quoted) = &self.quoted {
            quote(&mut prompt, quoted);
        }
        prompt
    }
}

pub(crate) fn quote(prompt: &mut String, words: &str) {
    prompt.push_str("\n\nQuoted message:\n");
    prompt.push_str(words);
}

fn is_fresh(sent_at_ms: i64, age_ms: i64, now: i64) -> bool {
    sent_at_ms >= now.saturating_sub(age_ms)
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
    /// event that is known already changes nothing. Returns whether there is something new that
    /// the Bot is sure to answer in a turn.
    pub(crate) async fn accept(
        &self,
        connection: &Connection,
        event: EventId,
        incoming: Incoming,
    ) -> Result<bool> {
        let now = self.clock.now().0;
        let fresh = match &incoming {
            Incoming::Direct(message) => direct_is_fresh(message.said.sent_at_ms(), now),
            Incoming::Group { message, .. } => group_is_fresh(message.sent_at_ms, now),
            Incoming::Joined { .. } | Incoming::Left(_) => true,
        };
        if !fresh {
            return Ok(false);
        }
        let Some(owner) = self.store.owner(connection.id.clone()).await? else {
            // Until it is paired, the Bot answers nobody and is in no group.
            return match incoming {
                Incoming::Direct(message) => {
                    self.pair(connection, event, message, now).await?;
                    Ok(false)
                }
                _ => Ok(false),
            };
        };
        // It was written while the Bot answered nobody, however late it arrives.
        if matches!(&incoming, Incoming::Direct(message) if message.said.sent_at_ms() < owner.since_ms)
        {
            return Ok(false);
        }
        if self.store.seen(&connection.id, &event).await? {
            return Ok(false);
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
        let begins = match verdict {
            Verdict::Nothing => false,
            Verdict::Receipt => {
                self.store.receive(&connection.id, &event, None).await?;
                false
            }
            Verdict::Work(work) => {
                let turn = match &*work {
                    Work::Direct(_) => true,
                    Work::Group {
                        mentioned, message, ..
                    } => *mentioned && message.has_something(),
                    _ => false,
                };
                self.store
                    .receive(&connection.id, &event, Some(*work))
                    .await?
                    && turn
            }
        };
        connection.stored.notify_one();
        #[cfg(feature = "test-support")]
        connection.pause(Boundary::Stored).await;
        Ok(begins)
    }

    async fn pair(
        &self,
        connection: &Connection,
        event: EventId,
        message: DirectMessage,
        now: i64,
    ) -> Result<()> {
        let Some(code) = message.pairing_code else {
            return Ok(());
        };
        let owner = Owner {
            person: message.sender,
            chat: message.chat,
            since_ms: message.said.sent_at_ms(),
        };
        if self
            .store
            .pair(connection.id.clone(), event, code, owner, now)
            .await?
        {
            self.host.changed();
            connection.stored.notify_one();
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
        // A clock that is ahead must not keep the notices here.
        let used_at_ms = message.said.sent_at_ms().min(now);
        self.store.use_chat(connection, used_at_ms).await?;
        Ok(match (message.pairing_code, message.said) {
            (Some(PairingCode::Link(_)), _) => Verdict::Nothing,
            (_, Said::Words(words)) => Verdict::work(Work::Direct(words)),
            (_, Said::NotText { .. }) => Verdict::work(Work::NotText { chat: message.chat }),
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
