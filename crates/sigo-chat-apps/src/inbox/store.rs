use rusqlite::{
    params,
    types::{Assign, FromSql, FromSqlError, FromSqlResult, ToSql, ValueRef},
};
use sigo_types::id::TurnId;

use super::Work;
use crate::{Result, ids::EventId, store::Store};

impl ToSql for Work {
    fn to_sql(&self, target: Assign<'_>) -> rusqlite::Result<()> {
        serde_json::to_string(self)
            .map_err(|error| rusqlite::Error::ToSqlConversionFailure(error.into()))?
            .to_sql(target)
    }
}

impl FromSql for Work {
    fn column_result(value: ValueRef<'_>) -> FromSqlResult<Self> {
        serde_json::from_str(value.as_str()?).map_err(|error| FromSqlError::Other(error.into()))
    }
}

/// Saves an event, or finds that it is known. Whichever way a message arrives, the first wins.
pub(crate) fn receive(
    db: &rusqlite::Connection,
    account: &str,
    event: &EventId,
    work: Option<&Work>,
) -> rusqlite::Result<bool> {
    Ok(db.execute(
        "INSERT INTO chatapp_events (account_id, event, work) VALUES (?1, ?2, ?3)
         ON CONFLICT (account_id, event) DO NOTHING",
        params![account, event, work],
    )? == 1)
}

/// The event is dealt with. Without a turn it starts none, however often it comes again.
pub(crate) fn finish(
    db: &rusqlite::Connection,
    account: &str,
    event: &EventId,
    turn: Option<&TurnId>,
) -> rusqlite::Result<()> {
    db.execute(
        "UPDATE chatapp_events SET work = NULL, turn_id = ?3 WHERE account_id = ?1 AND event = ?2",
        params![account, event, turn.map(TurnId::as_str)],
    )?;
    Ok(())
}

/// The event asks for something else now.
pub(crate) fn replace(
    db: &rusqlite::Connection,
    account: &str,
    event: &EventId,
    work: &Work,
) -> rusqlite::Result<()> {
    db.execute(
        "UPDATE chatapp_events SET work = ?3 WHERE account_id = ?1 AND event = ?2",
        params![account, event, work],
    )?;
    Ok(())
}

fn expect_reply(db: &rusqlite::Connection, account: &str, turn: &TurnId) -> rusqlite::Result<()> {
    db.execute(
        "INSERT INTO chatapp_replies (account_id, turn_id) VALUES (?1, ?2) ON CONFLICT DO NOTHING",
        params![account, turn.as_str()],
    )?;
    Ok(())
}

impl Store {
    pub(crate) async fn seen(&self, account: &str, event: &EventId) -> Result<bool> {
        let (account, event) = (account.to_owned(), event.clone());
        Ok(self
            .sqlite
            .read_async(move |db| {
                Ok(db.query_row(
                    "SELECT EXISTS (SELECT 1 FROM chatapp_events WHERE account_id = ?1 AND event = ?2)",
                    params![account, event],
                    |row| row.get(0),
                )?)
            })
            .await?)
    }

    pub(super) async fn receive(
        &self,
        account: &str,
        event: &EventId,
        work: Option<Work>,
    ) -> Result<bool> {
        let (account, event) = (account.to_owned(), event.clone());
        Ok(self
            .sqlite
            .write_async(move |db| Ok(receive(db, &account, &event, work.as_ref())?))
            .await?)
    }

    /// What the Bot has not begun or refused yet, in the order in which it came.
    pub(super) async fn waiting(&self, account: &str) -> Result<Vec<(EventId, Work)>> {
        let account = account.to_owned();
        Ok(self
            .sqlite
            .read_async(move |db| {
                let mut query = db.prepare(
                    "SELECT event, work FROM chatapp_events
                     WHERE account_id = ?1 AND work IS NOT NULL ORDER BY rowid",
                )?;
                Ok(query
                    .query_map([account], |row| Ok((row.get(0)?, row.get(1)?)))?
                    .collect::<rusqlite::Result<_>>()?)
            })
            .await?)
    }

    pub(crate) async fn finish(&self, account: &str, event: &EventId) -> Result<()> {
        let (account, event) = (account.to_owned(), event.clone());
        self.sqlite
            .write_async(move |db| Ok(finish(db, &account, &event, None)?))
            .await?;
        Ok(())
    }

    /// The message has its turn, whose reply goes to the direct chat.
    pub(crate) async fn begun(&self, account: &str, event: &EventId, turn: TurnId) -> Result<()> {
        let (account, event) = (account.to_owned(), event.clone());
        self.sqlite
            .write_async(move |db| {
                let tx = db.transaction()?;
                finish(&tx, &account, &event, Some(&turn))?;
                expect_reply(&tx, &account, &turn)?;
                tx.commit()?;
                Ok(())
            })
            .await?;
        Ok(())
    }

    /// The reply of this turn goes to the direct chat too, without a message there that began it.
    pub(crate) async fn reply_here(&self, account: &str, turn: TurnId) -> Result<()> {
        let account = account.to_owned();
        self.sqlite
            .write_async(move |db| Ok(expect_reply(db, &account, &turn)?))
            .await?;
        Ok(())
    }
}
