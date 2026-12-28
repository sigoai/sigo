//! Decisions of the Bot in the direct chat of its owner (ADR-0109).
//!
//! A notice goes to the chat that the owner used last. Only a Question that can be typed is ever
//! answered from here, by a quoted reply or by a press, and Bots decides whether that counts.

use crate::{
    App, Connection, Context, Error, Result,
    ids::{EventId, MessageId, PersonId},
    inbox::Words,
    platform::SendKey,
    store::Owner,
};
use rusqlite::{Connection as Db, OptionalExtension, Row, params};
use sigo_types::id::{BotId, DecisionCardId};

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum NoticeSource {
    Decision,
    Task,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NoticeKind {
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
            Self::Guardrail => "Guardrail",
            Self::Review => "Review",
            Self::Error => "Error",
        }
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
fn is_used_last(db: &Db, bot: &str, account: &str) -> rusqlite::Result<bool> {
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

impl Context {
    async fn notice_in(
        &self,
        connection: &Connection,
        person: &PersonId,
        message: &MessageId,
    ) -> Result<Option<Sent>> {
        let (account, person, message) = (connection.id.clone(), person.clone(), message.clone());
        Ok(self
            .store
            .sqlite
            .read_async(move |db| {
                Ok(db
                    .query_row(
                        "SELECT source, card_id, version FROM chatapp_decision_notices
                         WHERE account_id = ?1 AND owner = ?2 AND message = ?3",
                        params![account, person, message],
                        Sent::read,
                    )
                    .optional()?)
            })
            .await?)
    }

    pub(super) async fn reply_to_notice(
        &self,
        connection: &Connection,
        event: &EventId,
        words: &Words,
        owner: &Owner,
    ) -> Result<bool> {
        let Some(quote) = &words.quote else {
            return Ok(false);
        };
        let target = self
            .notice_in(connection, &owner.person, &quote.message)
            .await?;
        // On Lark a message id is one of a kind, so one that is saved here is a notice of the Bot.
        let verified = quote.by_bot || (connection.app == App::Lark && target.is_some());
        // A chat app can deliver a notice before its message ID is committed. An older copy
        // must never become a command, and its text alone cannot authorize an answer.
        if target.is_none() {
            let possible_notice = quote.text.as_deref().is_none_or(|text| {
                [
                    NoticeKind::Question,
                    NoticeKind::Guardrail,
                    NoticeKind::Review,
                    NoticeKind::Error,
                ]
                .iter()
                .any(|kind| {
                    text.strip_prefix(kind.label())
                        .is_some_and(|rest| rest.starts_with(": "))
                })
            });
            if !verified || !possible_notice {
                return Ok(false);
            }
        }
        let answered = if let Some(sent) = &target {
            verified
                && sent.is_decision()
                && !words.forwarded
                && self
                    .host
                    .answer(
                        &connection.bot,
                        connection.app,
                        &sent.card,
                        sent.version,
                        &words.text,
                    )
                    .await?
        } else {
            false
        };
        if !answered && verified {
            let link = match target {
                Some(sent) => self.host.decision_link(&connection.bot, &sent.card).await,
                None => None,
            };
            let text = link.unwrap_or_else(|| "Open Sigo to review this decision.".to_owned());
            let part = connection.platform.plain(&text);
            let key = SendKey::line(event);
            let _sent = self
                .send_direct(connection, &owner.chat, &part, &key)
                .await?;
            self.store.finish(&connection.id, event).await?;
            return Ok(true);
        }
        self.store.finish(&connection.id, event).await?;
        Ok(true)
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
        let sent = self.notice_in(connection, person, message).await?;
        let Some(sent) = sent.filter(Sent::is_decision) else {
            return Ok(Chosen::NoChoice);
        };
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
        self.host
            .answer(
                &connection.bot,
                connection.app,
                &sent.card,
                sent.version,
                answer,
            )
            .await?;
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
        Ok(())
    }

    async fn send_notice(
        &self,
        connection: &Connection,
        owner: &Owner,
        notice: &DecisionNotice,
    ) -> Result<()> {
        if self.is_told_by_a_reply(connection, notice).await?
            || !self.claim_notice(connection, owner, notice).await?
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
        if !self.notices.borrow().contains(notice) {
            return Ok(());
        }
        let link = link.as_deref();
        let card = question.and_then(|question| connection.platform.question(&question, link));
        let waits = card.is_some();
        let part = card.unwrap_or_else(|| connection.platform.notice(notice, link));
        let key = SendKey::notice(notice.source.key(), &notice.card, notice.version);
        let sent = self
            .send_direct(connection, &owner.chat, &part, &key)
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
    async fn claim_notice(
        &self,
        connection: &Connection,
        owner: &Owner,
        notice: &DecisionNotice,
    ) -> Result<bool> {
        let account = connection.id.clone();
        let bot = connection.bot.clone();
        let person = owner.person.clone();
        let (source, card, version) = (notice.source.key(), notice.card.clone(), notice.version);
        Ok(self
            .store
            .sqlite
            .write_async(move |db| {
                let tx = db.transaction()?;
                if !is_used_last(&tx, bot.as_str(), &account)? {
                    return Ok(false);
                }
                let told: bool = tx.query_row(
                    "SELECT EXISTS (SELECT 1 FROM chatapp_decision_notices n
                         JOIN chatapp_accounts a ON a.id = n.account_id
                         WHERE a.bot_id = ?1 AND n.source = ?2 AND n.card_id = ?3 AND n.version = ?4
                           AND n.message IS NOT NULL)",
                    params![bot.as_str(), source, card.as_str(), version],
                    |row| row.get(0),
                )?;
                if told {
                    return Ok(false);
                }
                tx.execute(
                    "INSERT INTO chatapp_decision_notices (account_id, owner, source, card_id, version)
                     VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT DO NOTHING",
                    params![account, person, source, card.as_str(), version],
                )?;
                tx.commit()?;
                Ok(true)
            })
            .await?)
    }

    /// Takes the buttons from every message whose Question is over, wherever it was answered.
    pub(super) async fn settle_questions(&self, connection: &Connection) -> Result<()> {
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
        for (sent, message) in waiting {
            let question = self.host.question(&connection.bot, &sent.card).await?;
            let question = question.map(|question| question.seen_from(sent.version));
            if let Some(question) = question {
                if question.state == QuestionState::Open {
                    continue;
                }
                if let Some(part) = connection.platform.question(&question, None) {
                    match self.change(connection, &message, &part).await {
                        // It is gone, or too old to be changed.
                        Ok(()) | Err(Error::Refused) => {}
                        Err(error) => return Err(error),
                    }
                }
            }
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
        Ok(())
    }
}
