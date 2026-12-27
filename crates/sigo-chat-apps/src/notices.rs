use crate::{Context, Result, messages::Outbound, store::Connection};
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
        update: i64,
        message: &crate::messages::Inbound,
    ) -> Result<bool> {
        let Some(quoted) = message.reply_to else {
            return Ok(false);
        };
        let account = connection.id.clone();
        let owner = message.sender;
        let target = self
            .store
            .sqlite
            .read_async(move |db| {
                Ok(db
                    .query_row(
                        "SELECT source, card_id, version, EXISTS (
                    SELECT 1 FROM chatapp_notice_replies WHERE account_id = ?1 AND update_id = ?4
                ) FROM chatapp_decision_notices
                WHERE account_id = ?1 AND owner_id = ?2 AND message_id = ?3",
                        params![account, owner, quoted, update],
                        |row| {
                            Ok((
                                row.get::<_, String>(0)?,
                                sigo_store::row_id::<DecisionCardId>(row, 1)?,
                                row.get::<_, u32>(2)?,
                                row.get::<_, bool>(3)?,
                            ))
                        },
                    )
                    .optional()?)
            })
            .await?;
        let Some((source, card, version, seen)) = target else {
            return Ok(false);
        };
        if seen {
            return Ok(true);
        }
        let answered = source == NoticeSource::Decision.key()
            && !message.forwarded
            && self
                .host
                .answer(&connection.bot, &card, version, &message.text)
                .await?;
        if !answered {
            let text = self
                .host
                .decision_link(&connection.bot, &card)
                .await
                .unwrap_or_else(|| "Open Sigo to review this decision.".to_owned());
            self.telegram
                .send(
                    &connection.token,
                    Outbound {
                        recipient: owner,
                        text: &text,
                        entities: &[],
                    },
                )
                .await?;
        }
        let account = connection.id.clone();
        self.store
            .sqlite
            .write_async(move |db| {
                Ok(db.execute(
                    "INSERT INTO chatapp_notice_replies (account_id, update_id) VALUES (?1, ?2)",
                    params![account, update],
                )?)
            })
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
            let key = (notice.source.key(), notice.card.to_string(), notice.version);
            let pending = self.store.sqlite.write_async(move |db| {
                Ok(db.execute(
                    "INSERT INTO chatapp_decision_notices (account_id, owner_id, source, card_id, version)
                     VALUES (?1, ?2, ?3, ?4, ?5)
                     ON CONFLICT (account_id, owner_id, source, card_id, version)
                     DO UPDATE SET message_id = NULL WHERE message_id IS NULL",
                    params![account, owner, key.0, key.1, key.2],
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
            let message_id = self
                .telegram
                .send(
                    &connection.token,
                    Outbound {
                        recipient: owner,
                        text: &text,
                        entities: &[],
                    },
                )
                .await?;
            let account = connection.id.clone();
            self.store.sqlite.write_async(move |db| {
                Ok(db.execute(
                    "UPDATE chatapp_decision_notices SET message_id = ?6
                     WHERE account_id = ?1 AND owner_id = ?2 AND source = ?3 AND card_id = ?4 AND version = ?5",
                    params![account, owner, notice.source.key(), notice.card.as_str(), notice.version, message_id],
                )?)
            }).await?;
        }
        Ok(())
    }
}
