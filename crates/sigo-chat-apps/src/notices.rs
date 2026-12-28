use crate::{
    Connection, Context, Result,
    ids::{EventId, MessageId},
    inbox::DirectMessage,
    store::Owner,
};
use rusqlite::{OptionalExtension, params};
use sigo_types::id::{BotId, DecisionCardId};

#[derive(Clone, PartialEq, Eq)]
pub enum NoticeSource {
    Decision,
    Task,
}

#[derive(Clone, PartialEq, Eq)]
pub struct DecisionNotice {
    pub bot: BotId,
    pub card: DecisionCardId,
    pub source: NoticeSource,
    pub version: u32,
    pub kind: &'static str,
    pub summary: String,
}

impl NoticeSource {
    fn key(&self) -> &'static str {
        match self {
            Self::Decision => "decision",
            Self::Task => "task",
        }
    }
}

impl Context {
    pub(super) async fn reply_to_notice(
        &self,
        connection: &Connection,
        event: &EventId,
        message: &DirectMessage,
        owner: &Owner,
    ) -> Result<bool> {
        let Some(quote) = &message.quote else {
            return Ok(false);
        };
        let quoted = quote.message.clone();
        let account = connection.id.clone();
        let person = owner.person.clone();
        let target = self
            .store
            .sqlite
            .read_async(move |db| {
                Ok(db
                    .query_row(
                        "SELECT source, card_id, version FROM chatapp_decision_notices
                WHERE account_id = ?1 AND owner = ?2 AND message = ?3",
                        params![account, person, quoted],
                        |row| {
                            Ok((
                                row.get::<_, String>(0)?,
                                sigo_store::row_id::<DecisionCardId>(row, 1)?,
                                row.get::<_, u32>(2)?,
                            ))
                        },
                    )
                    .optional()?)
            })
            .await?;
        let verified = quote.by_bot;
        // A chat app can deliver a notice before its message ID is committed. An older copy
        // must never become a command, and its text alone cannot authorize an answer.
        if target.is_none() {
            let possible_notice = quote.text.as_deref().is_none_or(|text| {
                ["Question: ", "Guardrail: ", "Review: ", "Error: "]
                    .iter()
                    .any(|prefix| text.starts_with(prefix))
            });
            if !verified || !possible_notice {
                return Ok(false);
            }
        }
        let answered = if let Some((source, card, version)) = &target {
            verified
                && source == NoticeSource::Decision.key()
                && !message.forwarded
                && self
                    .host
                    .answer(
                        &connection.bot,
                        connection.app,
                        card,
                        *version,
                        &message.text,
                    )
                    .await?
        } else {
            false
        };
        if !answered && verified {
            let link = match target {
                Some((_, card, _)) => self.host.decision_link(&connection.bot, &card).await,
                None => None,
            };
            let text = link.unwrap_or_else(|| "Open Sigo to review this decision.".to_owned());
            let part = connection.platform.plain(&text);
            self.send_direct(connection, &owner.chat, &part).await?;
        }
        self.store
            .handled(connection.id.clone(), event.clone())
            .await?;
        Ok(true)
    }

    pub(super) async fn flush_notices(
        &self,
        connection: &Connection,
        notices: Vec<DecisionNotice>,
    ) -> Result<()> {
        if notices.is_empty() {
            return Ok(());
        }
        let Some(owner) = self.store.owner(connection.id.clone()).await? else {
            return Ok(());
        };
        for notice in notices {
            let account = connection.id.clone();
            let person = owner.person.clone();
            let key = (notice.source.key(), notice.card.to_string(), notice.version);
            let pending = self.store.sqlite.write_async(move |db| {
                Ok(db.execute(
                    "INSERT INTO chatapp_decision_notices (account_id, owner, source, card_id, version)
                     VALUES (?1, ?2, ?3, ?4, ?5)
                     ON CONFLICT (account_id, owner, source, card_id, version)
                     DO UPDATE SET message = NULL WHERE message IS NULL",
                    params![account, person, key.0, key.1, key.2],
                )? == 1)
            }).await?;
            if !pending {
                continue;
            }
            let mut text = format!("{}: {}", notice.kind, notice.summary);
            if let Some(link) = self.host.decision_link(&connection.bot, &notice.card).await {
                text.push('\n');
                text.push_str(&link);
            }
            if !self.notices.borrow().contains(&notice) {
                continue;
            }
            let part = connection.platform.plain(&text);
            let message: MessageId = self.send_direct(connection, &owner.chat, &part).await?;
            #[cfg(feature = "test-support")]
            connection
                .pause(crate::test_support::Boundary::NoticeSent)
                .await;
            let account = connection.id.clone();
            let person = owner.person.clone();
            self.store.sqlite.write_async(move |db| {
                Ok(db.execute(
                    "UPDATE chatapp_decision_notices SET message = ?6
                     WHERE account_id = ?1 AND owner = ?2 AND source = ?3 AND card_id = ?4 AND version = ?5",
                    params![account, person, notice.source.key(), notice.card.as_str(), notice.version, message],
                )?)
            }).await?;
        }
        Ok(())
    }
}
