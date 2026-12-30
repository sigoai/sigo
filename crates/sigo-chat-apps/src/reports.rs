//! Every part of a reply that reached the direct chat is a return address: a message of the owner
//! that quotes it goes to the conversation that it came from (ADR-0116). The parts of a Routine
//! report were the first of them (ADR-0122).

use crate::{
    Connection, Context, DecisionNotice, Result, notices::is_used_last, platform::SendKey,
    store::Owner,
};
use rusqlite::{OptionalExtension, params};
use sigo_types::id::{BotId, ConversationId, TurnId};

#[derive(Clone, Default, PartialEq, Eq)]
pub struct Notices {
    pub decisions: Vec<DecisionNotice>,
    pub reports: Vec<RoutineNotice>,
}

#[derive(Clone, PartialEq, Eq)]
pub struct RoutineNotice {
    pub bot: BotId,
    pub conversation: ConversationId,
    pub turn: TurnId,
    pub name: String,
    pub created_at: i64,
    /// Failures have a reason and next step instead of a final assistant message.
    pub failure: Option<String>,
}

impl Context {
    /// The conversation that a quoted message of the Bot came from. `None` when the words quote
    /// nothing, or nothing that the Bot is known to have sent in a reply.
    pub(crate) async fn quoted_part(
        &self,
        connection: &Connection,
        owner: &Owner,
        words: &crate::inbox::Words,
    ) -> Result<Option<ConversationId>> {
        let Some(quote) = &words.quote else {
            return Ok(None);
        };
        if words.forwarded || !(quote.by_bot || connection.platform.has_unique_messages()) {
            return Ok(None);
        }
        let (account, person, message) = (
            connection.id.clone(),
            owner.person.clone(),
            quote.message.clone(),
        );
        let _recorded = connection.reporting.lock().await;
        Ok(self
            .store
            .sqlite
            .read_async(move |db| {
                Ok(db
                    .query_row(
                        "SELECT conversation_id FROM chatapp_sent_parts
                         WHERE account_id = ?1 AND owner = ?2 AND message = ?3",
                        params![account, person, message],
                        |row| sigo_store::row_id(row, 0),
                    )
                    .optional()?)
            })
            .await?)
    }

    pub(crate) async fn flush_reports(&self, connection: &Connection, owner: &Owner) -> Result<()> {
        let reports: Vec<_> = self
            .notices
            .borrow()
            .reports
            .iter()
            .filter(|notice| notice.bot == connection.bot && notice.created_at >= owner.since_ms)
            .cloned()
            .collect();
        if reports.is_empty() {
            return Ok(());
        }
        let _recording = connection.reporting.lock().await;
        let (account, bot) = (connection.id.clone(), connection.bot.clone());
        let host = std::sync::Arc::clone(&self.host);
        let pending = self
            .store
            .sqlite
            .read_async(move |db| {
                let mut pending = Vec::new();
                let latest = is_used_last(db, bot.as_str(), &account)?;
                // A partly delivered report stays with the app that split it.
                let mut query = db.prepare(
                    "SELECT count(*), coalesce(max(last_part), 0), min(r.account_id)
                     FROM chatapp_sent_parts r JOIN chatapp_accounts a
                       ON r.account_id = a.id AND r.owner = a.owner
                     WHERE a.bot_id = ?1 AND r.turn_id = ?2",
                )?;
                for notice in reports {
                    let (next, done, started): (i64, bool, Option<String>) = query
                        .query_row(params![bot.as_str(), notice.turn.as_str()], |row| {
                            Ok((row.get(0)?, row.get(1)?, row.get(2)?))
                        })?;
                    if !done && started.as_ref().map_or(latest, |id| id == &account) {
                        let body = match &notice.failure {
                            Some(reason) => reason.clone(),
                            None => host.routine_report(db, &notice)?,
                        };
                        pending.push((notice, body, next));
                    }
                }
                Ok(pending)
            })
            .await?;
        for (notice, body, next) in pending {
            let next = usize::try_from(next).map_err(|_| crate::Error::Storage)?;
            let parts = connection
                .platform
                .render(&format!("{}\n\n{body}", notice.name));
            for (index, part) in parts.iter().enumerate().skip(next) {
                if !self.notices.borrow().reports.contains(&notice) {
                    break;
                }
                let key = SendKey::reply(&notice.turn, index);
                let sent = self
                    .send_direct(connection, &owner.chat, None, part, &key)
                    .await?;
                let (account, person) = (connection.id.clone(), owner.person.clone());
                let (turn, conversation) = (notice.turn.clone(), notice.conversation.clone());
                let message = sent.id.clone();
                let last = index + 1 == parts.len();
                let index = i64::try_from(index).map_err(|_| crate::Error::Storage)?;
                self.store
                    .sqlite
                    .write_async(move |db| {
                        Ok(db.execute(
                            "INSERT INTO chatapp_sent_parts
                             (account_id, owner, turn_id, conversation_id, part, message, last_part)
                             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                            params![
                                account,
                                person,
                                turn.as_str(),
                                conversation.as_str(),
                                index,
                                message,
                                last
                            ],
                        )?)
                    })
                    .await?;
            }
        }
        Ok(())
    }
}
