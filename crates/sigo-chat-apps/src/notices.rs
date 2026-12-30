//! Decisions of the Bot in the direct chat of its owner (ADR-0109).
//!
//! A notice goes to the chat that the owner used last. Only a Question that can be typed is ever
//! answered from here, by a quoted reply or by a press, and Bots decides whether that counts.

use crate::{
    Answer, Connection, Context, Error, Result,
    ids::{EventId, MessageId, PersonId},
    inbox::{Quote, Words},
    platform::SendKey,
    store::Owner,
};
use rusqlite::{Connection as Db, OptionalExtension, Row, params};
use sigo_types::id::{BotId, DecisionCardId};
use std::collections::HashMap;

/// How a Question that can be typed is answered in a chat.
pub(crate) const REPLY: &str = "Reply to this message with your answer.";

/// How long words wait for the message of the notice that they may quote.
const LOST_MS: i64 = 60_000;
/// How often a card is changed to what counts before it says less. Lark also refuses a change while
/// somebody presses a button of the card, so the first refusals say little.
const IN_FULL: u32 = 4;
/// How often it is changed at all. After that it keeps its buttons, which settle nothing any more.
const IN_ALL: u32 = 6;

/// How often the chat app did not take the change of a message.
#[derive(Default)]
pub(crate) struct Refusals(HashMap<MessageId, u32>);

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum NoticeSource {
    Decision,
    Task,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NoticeKind {
    Proposal,
    Question,
    Guardrail,
    Review,
    Error,
}

/// A decision that waits for the owner.
#[derive(Clone, PartialEq, Eq)]
pub struct DecisionNotice {
    pub bot: BotId,
    pub bot_name: String,
    pub card: DecisionCardId,
    pub source: NoticeSource,
    pub version: u32,
    pub kind: NoticeKind,
    pub summary: String,
    /// The Bot is muted, so nobody is told.
    pub muted: bool,
}

/// A Question of the Bot as it stands now.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Question {
    /// The name of the Bot.
    pub bot: String,
    pub line: String,
    pub version: u32,
    pub kind: QuestionKind,
    pub state: QuestionState,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum QuestionKind {
    /// Answered by typing, wherever the owner speaks. Each choice is an answer to type.
    Typed {
        choices: Vec<String>,
    },
    TrustedDevice,
    /// Whether a proposed Task starts, which needs a Trusted device as well.
    ProposedTask,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum QuestionState {
    Open,
    /// The answer, wherever it was given.
    Answered(String),
    /// Over without an answer that can be shown.
    Closed,
}

/// What became of a press on a choice.
pub(crate) enum Chosen {
    /// The Question as it stands after the press.
    Now(Question),
    NotOwner,
    /// The message has no choices to press, whatever the button said.
    NoChoice,
}

/// A notice that was sent.
struct Sent {
    source: String,
    card: DecisionCardId,
    version: u32,
}

/// What a quote points to, as far as is saved.
enum Quoted {
    Notice(Sent),
    /// Nothing that is known, while of some notice it is not saved which message it is.
    PerhapsLost,
    Unknown,
}

impl NoticeSource {
    fn key(self) -> &'static str {
        match self {
            Self::Decision => "decision",
            Self::Task => "task",
        }
    }
}

impl NoticeKind {
    pub(crate) fn label(self) -> &'static str {
        match self {
            Self::Question => "Question",
            Self::Proposal => "Bot proposal",
            Self::Guardrail => "Guardrail",
            Self::Review => "Review",
            Self::Error => "Error",
        }
    }
}

impl Quote {
    /// Whether a message of the Bot begins like a notice, or does not show how it begins.
    fn may_be_a_notice(&self) -> bool {
        let kinds = [
            NoticeKind::Question,
            NoticeKind::Proposal,
            NoticeKind::Guardrail,
            NoticeKind::Review,
            NoticeKind::Error,
        ];
        self.text.as_deref().is_none_or(|text| {
            kinds.iter().any(|kind| {
                text.strip_prefix(kind.label())
                    .is_some_and(|rest| rest.starts_with(": "))
            })
        })
    }
}

impl Question {
    /// How it stands for a message that was sent for `version` of it.
    fn seen_from(self, version: u32) -> Self {
        if self.state == QuestionState::Open && self.version != version {
            // Another message asks what it is about now.
            return Self {
                state: QuestionState::Closed,
                ..self
            };
        }
        self
    }
}

impl Sent {
    fn read(row: &Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self {
            source: row.get(0)?,
            card: sigo_store::row_id(row, 1)?,
            version: row.get(2)?,
        })
    }

    fn is_decision(&self) -> bool {
        self.source == NoticeSource::Decision.key()
    }
}

/// Whether notices for the Bot's owner go through this account: the one used last, of those that can
/// work without the owner.
pub(crate) fn is_used_last(db: &Db, bot: &str, account: &str) -> rusqlite::Result<bool> {
    let used: Option<String> = db
        .query_row(
            "SELECT id FROM chatapp_accounts
             WHERE bot_id = ?1 AND owner IS NOT NULL AND credential_envelope IS NOT NULL
               AND connection_state IN ('connecting', 'connected')
             ORDER BY connection_problem IS NOT NULL, used_at_ms DESC, paired_at_ms DESC, id LIMIT 1",
            [bot],
            |row| row.get(0),
        )
        .optional()?;
    Ok(used.as_deref() == Some(account))
}

fn notice_in(
    db: &Db,
    account: &str,
    person: &PersonId,
    message: &MessageId,
) -> rusqlite::Result<Option<Sent>> {
    db.query_row(
        "SELECT source, card_id, version FROM chatapp_decision_notices
         WHERE account_id = ?1 AND owner = ?2 AND message = ?3",
        params![account, person, message],
        Sent::read,
    )
    .optional()
}

impl Context {
    async fn quoted(
        &self,
        connection: &Connection,
        person: &PersonId,
        message: &MessageId,
    ) -> Result<Quoted> {
        let (account, person, message) = (connection.id.clone(), person.clone(), message.clone());
        Ok(self
            .store
            .sqlite
            .read_async(move |db| {
                // Both reads see the same state. A notice whose message was saved between them would
                // be neither known nor lost, and the answer to it would become a word for the Bot.
                let db = db.unchecked_transaction()?;
                if let Some(sent) = notice_in(&db, &account, &person, &message)? {
                    return Ok(Quoted::Notice(sent));
                }
                let is_one_lost: bool = db.query_row(
                    "SELECT EXISTS (SELECT 1 FROM chatapp_decision_notices
                         WHERE account_id = ?1 AND owner = ?2 AND message IS NULL)",
                    params![account, person],
                    |row| row.get(0),
                )?;
                Ok(if is_one_lost {
                    Quoted::PerhapsLost
                } else {
                    Quoted::Unknown
                })
            })
            .await?)
    }

    /// Takes a reply that quotes a notice. `false` when it quotes something else, or nothing, and is
    /// for the Bot. So is a reply to an open Question that brings a picture, with or without words:
    /// typed words alone settle it, and the Bot can look at what came with them.
    pub(super) async fn reply_to_notice(
        &self,
        connection: &Connection,
        event: &EventId,
        words: &Words,
        owner: &Owner,
    ) -> Result<bool> {
        let Some(quote) = words.quote.as_ref().filter(|_| !words.text.is_empty()) else {
            return Ok(false);
        };
        let quoted = self
            .quoted(connection, &owner.person, &quote.message)
            .await?;
        let Quoted::Notice(sent) = quoted else {
            // A chat app can deliver a notice before its message ID is committed. An older copy
            // must never become a command, and its text alone cannot authorize an answer.
            let lost = if quote.by_bot {
                quote.may_be_a_notice()
            } else {
                matches!(quoted, Quoted::PerhapsLost)
                    && self
                        .quotes_a_lost_notice(connection, words, &quote.message)
                        .await?
            };
            if lost {
                self.point_to_sigo(connection, (event, words), owner, None)
                    .await?;
            }
            return Ok(lost);
        };
        let verified = quote.by_bot || connection.platform.has_unique_messages();
        if verified && !words.files.is_empty() && self.can_be_typed(connection, &sent).await? {
            return Ok(false);
        }
        let answer = if verified && sent.is_decision() && !words.forwarded {
            let (card, version) = (&sent.card, sent.version);
            self.host
                .answer(&connection.bot, connection.app, card, version, &words.text)
                .await?
        } else {
            Answer::Declined
        };
        match answer {
            // What the Bot says to the answer belongs here too.
            Answer::Taken { turn: Some(turn) } => {
                let topic = words.topic.as_ref();
                self.store.begun(&connection.id, event, turn, topic).await?;
            }
            Answer::Declined if verified => {
                let link = self.host.decision_link(&connection.bot, &sent.card).await;
                self.point_to_sigo(connection, (event, words), owner, link)
                    .await?;
            }
            Answer::Taken { turn: None } | Answer::Declined => {
                self.store.finish(&connection.id, event).await?;
            }
        }
        Ok(true)
    }

    /// Says where the decision is taken, in the place where the owner wrote.
    async fn point_to_sigo(
        &self,
        connection: &Connection,
        (event, words): (&EventId, &Words),
        owner: &Owner,
        link: Option<String>,
    ) -> Result<()> {
        let text = link.unwrap_or_else(|| "Open Sigo to review this decision.".to_owned());
        let part = connection.platform.plain(&text);
        let key = SendKey::line(event);
        let topic = words.topic.as_ref();
        let _sent = self
            .send_direct(connection, &owner.chat, topic, &part, &key)
            .await?;
        self.store.finish(&connection.id, event).await
    }

    /// Whether typed words would settle what this notice is about.
    async fn can_be_typed(&self, connection: &Connection, sent: &Sent) -> Result<bool> {
        if !sent.is_decision() {
            return Ok(false);
        }
        let question = self.host.question(&connection.bot, &sent.card).await?;
        let question = question.map(|question| question.seen_from(sent.version));
        Ok(question.is_some_and(|question| {
            question.state == QuestionState::Open
                && matches!(question.kind, QuestionKind::Typed { .. })
        }))
    }

    /// Whether the words quote a notice of which it was never saved which message it is, as after a
    /// crash. The notice is sent again with its key, which tells its message, so the words wait for
    /// that before they count as a quote of nothing that is known.
    async fn quotes_a_lost_notice(
        &self,
        connection: &Connection,
        words: &Words,
        quoted: &MessageId,
    ) -> Result<bool> {
        if connection.platform.wrote(quoted).await == Some(false) {
            return Ok(false);
        }
        let since_ms = words.sent_at_ms.max(connection.since_ms);
        if self.clock.now().0 < since_ms.saturating_add(LOST_MS) {
            return Err(Error::Unavailable);
        }
        self.forget_lost_notices(connection).await?;
        Ok(true)
    }

    /// Forgets the notices that will not be sent again, so that they cast doubt on one quote only.
    async fn forget_lost_notices(&self, connection: &Connection) -> Result<()> {
        let account = connection.id.clone();
        let active = self.active_notices(&connection.bot);
        let active: Vec<_> = active.into_iter().map(|notice| notice.card).collect();
        let active = serde_json::to_string(&active).map_err(|_| Error::Storage)?;
        self.store
            .sqlite
            .write_async(move |db| {
                Ok(db.execute(
                    "DELETE FROM chatapp_decision_notices
                     WHERE account_id = ?1 AND message IS NULL
                       AND card_id NOT IN (SELECT value FROM json_each(?2))",
                    params![account, active],
                )?)
            })
            .await?;
        Ok(())
    }

    /// Answers a Question with one of its choices, as if `person` had typed it. Only the paired owner
    /// can, and only what Bots takes as typed counts, once.
    pub(crate) async fn choose(
        &self,
        connection: &Connection,
        person: &PersonId,
        message: &MessageId,
        choice: usize,
    ) -> Result<Chosen> {
        let owner = self.store.owner(connection.id.clone()).await?;
        if owner.is_none_or(|owner| owner.person != *person) {
            return Ok(Chosen::NotOwner);
        }
        let quoted = self.quoted(connection, person, message).await?;
        let Quoted::Notice(sent) = quoted else {
            return Ok(Chosen::NoChoice);
        };
        if !sent.is_decision() {
            return Ok(Chosen::NoChoice);
        }
        let ask = || self.host.question(&connection.bot, &sent.card);
        let Some(question) = ask().await? else {
            return Ok(Chosen::NoChoice);
        };
        let QuestionKind::Typed { choices } = &question.kind else {
            return Ok(Chosen::NoChoice);
        };
        let now = question.clone().seen_from(sent.version);
        if now.state != QuestionState::Open {
            return Ok(Chosen::Now(now));
        }
        let Some(answer) = choices.get(choice) else {
            return Ok(Chosen::NoChoice);
        };
        // Whether it was still open is decided there. Either way the card shows what counts.
        let (card, version) = (&sent.card, sent.version);
        let answer = self
            .host
            .answer(&connection.bot, connection.app, card, version, answer)
            .await?;
        if let Answer::Taken { turn: Some(turn) } = answer {
            self.store.reply_here(&connection.id, turn).await?;
            connection.wake.notify_one();
            connection.began.notify_one();
        }
        self.store.use_chat(connection, self.clock.now().0).await?;
        match ask().await? {
            Some(question) => Ok(Chosen::Now(question.seen_from(sent.version))),
            None => Ok(Chosen::NoChoice),
        }
    }

    /// Sends what waits to the chat that was used last.
    pub(super) async fn flush_notices(
        &self,
        connection: &Connection,
        notices: Vec<DecisionNotice>,
    ) -> Result<()> {
        let Some(owner) = self.store.owner(connection.id.clone()).await? else {
            return Ok(());
        };
        for notice in notices.into_iter().filter(|notice| !notice.muted) {
            self.send_notice(connection, &owner, &notice).await?;
        }
        self.flush_reports(connection, &owner).await
    }

    async fn send_notice(
        &self,
        connection: &Connection,
        owner: &Owner,
        notice: &DecisionNotice,
    ) -> Result<()> {
        if self.is_told_by_a_reply(connection, notice).await?
            || !self.has_to_tell(connection, notice).await?
        {
            return Ok(());
        }
        let question = match (notice.source, notice.kind) {
            (NoticeSource::Decision, NoticeKind::Question) => {
                self.host.question(&connection.bot, &notice.card).await?
            }
            _ => None,
        };
        let question = question.map(|question| question.seen_from(notice.version));
        if question
            .as_ref()
            .is_some_and(|question| question.state != QuestionState::Open)
        {
            return Ok(());
        }
        let link = self.host.decision_link(&connection.bot, &notice.card).await;
        if !self.notices.borrow().decisions.contains(notice) {
            return Ok(());
        }
        let link = link.as_deref();
        let typed = question
            .as_ref()
            .is_some_and(|question| matches!(question.kind, QuestionKind::Typed { .. }));
        let card = question.and_then(|question| connection.platform.question(&question, link));
        let waits = card.is_some();
        let part = card.unwrap_or_else(|| connection.platform.notice(notice, typed, link));
        let key = SendKey::notice(notice.source.key(), &notice.card, notice.version);
        // From here on it can be in the chat, whether its message gets saved or not.
        self.begin_notice(connection, owner, notice).await?;
        let sent = self
            .send_direct(connection, &owner.chat, None, &part, &key)
            .await?;
        #[cfg(feature = "test-support")]
        connection
            .pause(crate::test_support::Boundary::NoticeSent)
            .await;
        let account = connection.id.clone();
        let person = owner.person.clone();
        let message = sent.id.clone();
        let (source, card, version) = (notice.source.key(), notice.card.clone(), notice.version);
        self.store
            .sqlite
            .write_async(move |db| {
                // Another account may have taken the notice since. What is in this chat can be
                // answered all the same.
                Ok(db.execute(
                    "INSERT INTO chatapp_decision_notices
                         (account_id, owner, source, card_id, version, message, waits)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
                     ON CONFLICT (account_id, owner, source, card_id, version)
                     DO UPDATE SET message = excluded.message, waits = excluded.waits",
                    params![
                        account,
                        person,
                        source,
                        card.as_str(),
                        version,
                        message,
                        waits
                    ],
                )?)
            })
            .await?;
        Ok(())
    }

    /// Whether this account has to send the notice: it is the one used last, and nobody was told yet.
    async fn has_to_tell(&self, connection: &Connection, notice: &DecisionNotice) -> Result<bool> {
        let (account, bot) = (connection.id.clone(), connection.bot.clone());
        let (source, card, version) = (notice.source.key(), notice.card.clone(), notice.version);
        Ok(self
            .store
            .sqlite
            .read_async(move |db| {
                if !is_used_last(db, bot.as_str(), &account)? {
                    return Ok(false);
                }
                let told: bool = db.query_row(
                    "SELECT EXISTS (SELECT 1 FROM chatapp_decision_notices n
                         JOIN chatapp_accounts a ON a.id = n.account_id
                         WHERE a.bot_id = ?1 AND n.source = ?2 AND n.card_id = ?3 AND n.version = ?4
                           AND n.message IS NOT NULL)",
                    params![bot.as_str(), source, card.as_str(), version],
                    |row| row.get(0),
                )?;
                Ok(!told)
            })
            .await?)
    }

    async fn begin_notice(
        &self,
        connection: &Connection,
        owner: &Owner,
        notice: &DecisionNotice,
    ) -> Result<()> {
        let (account, person) = (connection.id.clone(), owner.person.clone());
        let (source, card, version) = (notice.source.key(), notice.card.clone(), notice.version);
        self.store
            .sqlite
            .write_async(move |db| {
                Ok(db.execute(
                    "INSERT INTO chatapp_decision_notices (account_id, owner, source, card_id, version)
                     VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT DO NOTHING",
                    params![account, person, source, card.as_str(), version],
                )?)
            })
            .await?;
        Ok(())
    }

    /// Takes the buttons from every message whose Question is over, wherever it was answered. One
    /// that cannot be changed holds up no other.
    pub(super) async fn settle_questions(
        &self,
        connection: &Connection,
        Refusals(refused): &mut Refusals,
    ) -> Result<()> {
        let account = connection.id.clone();
        let waiting: Vec<(Sent, MessageId)> = self
            .store
            .sqlite
            .read_async(move |db| {
                let mut query = db.prepare(
                    "SELECT source, card_id, version, message FROM chatapp_decision_notices
                     WHERE account_id = ?1 AND waits = 1 ORDER BY rowid",
                )?;
                Ok(query
                    .query_map([account], |row| Ok((Sent::read(row)?, row.get(3)?)))?
                    .collect::<rusqlite::Result<_>>()?)
            })
            .await?;
        let mut result = Ok(());
        for (sent, message) in waiting {
            let question = self.host.question(&connection.bot, &sent.card).await?;
            let question = question.map(|question| question.seen_from(sent.version));
            if let Some(mut question) = question {
                if question.state == QuestionState::Open {
                    continue;
                }
                let times = refused.get(&message).copied().unwrap_or(0);
                if times >= IN_FULL {
                    // Without the owner's words, which can be what is not taken.
                    question.state = QuestionState::Closed;
                }
                if let Some(part) = connection.platform.question(&question, None) {
                    match self.change(connection, &message, &part).await {
                        // It is gone, or too old to be changed.
                        Ok(()) | Err(Error::Refused) => {}
                        Err(Error::NotTaken) if times + 1 >= IN_ALL => {}
                        Err(Error::NotTaken) => {
                            refused.insert(message, times + 1);
                            result = Err(Error::NotTaken);
                            continue;
                        }
                        Err(error @ (Error::Unavailable | Error::Http(_))) => {
                            result = Err(error);
                            continue;
                        }
                        Err(error) => return Err(error),
                    }
                }
            }
            refused.remove(&message);
            let account = connection.id.clone();
            self.store
                .sqlite
                .write_async(move |db| {
                    Ok(db.execute(
                        "UPDATE chatapp_decision_notices SET waits = 0
                         WHERE account_id = ?1 AND message = ?2",
                        params![account, message],
                    )?)
                })
                .await?;
        }
        result
    }
}
