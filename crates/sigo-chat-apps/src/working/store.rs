use rusqlite::{OptionalExtension, Row, params};
use sigo_types::id::{ConversationId, TurnId};

use super::{Card, Place, Turn};
use crate::{
    Result,
    ids::{MessageId, PersonId, ThreadId},
    inbox::Topic,
    store::Store,
};

/// What a press of `Stop` came to.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Stop {
    /// Saved. The turn is stopped beside this, also after a restart.
    Asked,
    /// The person neither owns the Bot nor asked for this turn.
    NotAllowed,
    /// Nothing is at work there.
    Over,
}

/// A row of `turn, chat, thread, chat_thread, answers, message, begun_ms`.
fn turn(row: &Row<'_>) -> rusqlite::Result<Turn> {
    let thread: Option<ConversationId> = sigo_store::row_optional_id(row, 2)?;
    let begun_ms: Option<i64> = row.get(6)?;
    let message = row.get(5)?;
    Ok(Turn {
        id: sigo_store::row_id(row, 0)?,
        chat: row.get(1)?,
        place: match thread {
            None => {
                let thread: Option<ThreadId> = row.get(3)?;
                let message: Option<MessageId> = row.get(4)?;
                let topic = thread.zip(message);
                Place::Direct {
                    topic: topic.map(|(thread, message)| Topic { thread, message }),
                }
            }
            Some(conversation) => Place::Group {
                conversation,
                chat_thread: row.get(3)?,
                answers: row.get(4)?,
            },
        },
        card: begun_ms.map(|begun_ms| Card { message, begun_ms }),
    })
}

impl Store {
    /// The turns whose reply is not there yet, and those whose card does not say how they ended.
    pub(super) async fn working(&self, account: &str) -> Result<Vec<Turn>> {
        let account = account.to_owned();
        Ok(self
            .sqlite
            .read_async(move |db| {
                let mut query = db.prepare(
                    "WITH turns (turn, chat, thread, chat_thread, answers) AS (
                         SELECT r.turn_id, a.owner_chat, NULL, r.chat_thread, r.answers
                           FROM chatapp_replies r JOIN chatapp_accounts a ON a.id = r.account_id
                          WHERE a.id = ?1 AND a.owner IS NOT NULL AND r.sent = 0
                            AND r.parts IS NULL AND r.reply IS NULL
                         UNION ALL
                         SELECT t.turn, g.chat, s.id, s.chat_thread,
                                CASE WHEN t.original_chat = g.chat THEN t.message END
                           FROM chatapp_groups g JOIN chatapp_threads s ON s.group_id = g.id
                           JOIN chatapp_group_turns t ON t.thread = s.id
                          WHERE g.account_id = ?1 AND g.state = 'allowed' AND t.sent = 0
                            AND t.parts IS NULL AND t.reply IS NULL
                     )
                     SELECT t.turn, t.chat, t.thread, t.chat_thread, t.answers, c.message, c.begun_ms
                       FROM turns t LEFT JOIN chatapp_working_cards c
                         ON c.account_id = ?1 AND c.turn = t.turn
                     UNION ALL
                     SELECT c.turn, c.chat, c.thread, s.chat_thread, t.message, c.message, c.begun_ms
                       FROM chatapp_working_cards c
                       LEFT JOIN chatapp_threads s ON s.id = c.thread
                       LEFT JOIN chatapp_group_turns t ON t.thread = c.thread AND t.turn = c.turn
                      WHERE c.account_id = ?1 AND c.turn NOT IN (SELECT turn FROM turns)",
                )?;
                Ok(query
                    .query_map([account], turn)?
                    .collect::<rusqlite::Result<_>>()?)
            })
            .await?)
    }

    pub(super) async fn begin_card(&self, account: &str, turn: &Turn, now: i64) -> Result<()> {
        let account = account.to_owned();
        let (id, chat) = (turn.id.clone(), turn.chat.clone());
        let thread = match &turn.place {
            Place::Direct { .. } => None,
            Place::Group { conversation, .. } => Some(conversation.clone()),
        };
        self.sqlite
            .write_async(move |db| {
                Ok(db.execute(
                    "INSERT INTO chatapp_working_cards (account_id, turn, thread, chat, begun_ms)
                     VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT DO NOTHING",
                    params![
                        account,
                        id.as_str(),
                        thread.as_ref().map(ConversationId::as_str),
                        chat,
                        now
                    ],
                )?)
            })
            .await?;
        Ok(())
    }

    pub(super) async fn card_sent(
        &self,
        account: &str,
        turn: &TurnId,
        message: &MessageId,
    ) -> Result<()> {
        let (account, turn, message) = (account.to_owned(), turn.clone(), message.clone());
        self.sqlite
            .write_async(move |db| {
                Ok(db.execute(
                    "UPDATE chatapp_working_cards SET message = ?3 WHERE account_id = ?1 AND turn = ?2",
                    params![account, turn.as_str(), message],
                )?)
            })
            .await?;
        Ok(())
    }

    /// The card is settled, or there is none.
    pub(super) async fn forget_card(&self, account: &str, turn: &TurnId) -> Result<()> {
        let (account, turn) = (account.to_owned(), turn.clone());
        self.sqlite
            .write_async(move |db| {
                Ok(db.execute(
                    "DELETE FROM chatapp_working_cards WHERE account_id = ?1 AND turn = ?2",
                    params![account, turn.as_str()],
                )?)
            })
            .await?;
        Ok(())
    }

    /// Who pressed `Stop`, and whether that is the owner.
    pub(super) async fn stopped_by(
        &self,
        account: &str,
        turn: &TurnId,
    ) -> Result<Option<(PersonId, bool)>> {
        let (account, turn) = (account.to_owned(), turn.clone());
        Ok(self
            .sqlite
            .read_async(move |db| {
                Ok(db
                    .query_row(
                        "SELECT c.stopped_by, c.stopped_by IS a.owner FROM chatapp_working_cards c
                         JOIN chatapp_accounts a ON a.id = c.account_id
                         WHERE c.account_id = ?1 AND c.turn = ?2 AND c.stopped_by IS NOT NULL",
                        params![account, turn.as_str()],
                        |row| Ok((row.get(0)?, row.get(1)?)),
                    )
                    .optional()?)
            })
            .await?)
    }

    /// Saves that this person stops the turn, if they may. The turn comes out of the button, so it
    /// only says which card is meant. Who may stop it is in what was saved when it was asked for.
    pub(super) async fn ask_to_stop(
        &self,
        account: &str,
        turn: &TurnId,
        message: &MessageId,
        person: &PersonId,
    ) -> Result<Stop> {
        let account = account.to_owned();
        let (turn, message, person) = (turn.clone(), message.clone(), person.clone());
        Ok(self
            .sqlite
            .write_async(move |db| {
                let tx = db.transaction()?;
                let allowed: Option<bool> = tx
                    .query_row(
                        "SELECT a.owner IS ?4 OR EXISTS (
                             SELECT 1 FROM chatapp_turn_askers p
                              WHERE p.thread = c.thread AND p.turn = c.turn AND p.person = ?4)
                         FROM chatapp_working_cards c JOIN chatapp_accounts a ON a.id = c.account_id
                         WHERE c.account_id = ?1 AND c.turn = ?2
                           AND (c.message IS NULL OR c.message = ?3)",
                        params![account, turn.as_str(), message, person],
                        |row| row.get(0),
                    )
                    .optional()?;
                let stop = match allowed {
                    None => Stop::Over,
                    Some(false) => Stop::NotAllowed,
                    Some(true) => {
                        tx.execute(
                            "UPDATE chatapp_working_cards SET stopped_by = ?3
                             WHERE account_id = ?1 AND turn = ?2 AND stopped_by IS NULL",
                            params![account, turn.as_str(), person],
                        )?;
                        Stop::Asked
                    }
                };
                tx.commit()?;
                Ok(stop)
            })
            .await?)
    }

    /// Whether the reply of this turn goes to the direct chat of the account.
    pub(crate) async fn replies_to(&self, account: &str, turn: &TurnId) -> Result<bool> {
        let (account, turn) = (account.to_owned(), turn.clone());
        Ok(self
            .sqlite
            .read_async(move |db| {
                Ok(db.query_row(
                    "SELECT EXISTS (SELECT 1 FROM chatapp_replies WHERE account_id = ?1 AND turn_id = ?2)",
                    params![account, turn.as_str()],
                    |row| row.get(0),
                )?)
            })
            .await?)
    }
}
