//! Only account identity, pairing and delivery records travel. Credentials, pairing
//! links and connection state belong to the source Environment.

mod groups;

use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use sigo_store::StoreError;
use sigo_types::id::{BotId, DecisionCardId, TurnId};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TelegramAccount {
    id: String,
    telegram_id: i64,
    name: String,
    username: String,
    owner_id: Option<i64>,
    paired_at_ms: Option<i64>,
    updates: Vec<(i64, TurnId)>,
    replies: Vec<Delivery>,
    notices: Vec<Notice>,
    notice_replies: Vec<i64>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    groups: Vec<groups::SavedGroup>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Notice {
    source: String,
    card: DecisionCardId,
    version: u32,
    message: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Delivery {
    turn_id: TurnId,
    reply: Option<String>,
    sent: bool,
    parts: Option<String>,
    next_part: i64,
}

pub fn export(conn: &Connection, bot: &BotId) -> Result<Option<TelegramAccount>, StoreError> {
    let account = conn
        .query_row(
            "SELECT id, telegram_id, name, username, owner_id, paired_at_ms
         FROM chatapp_accounts WHERE bot_id = ?1",
            [bot.as_str()],
            |row| {
                Ok(TelegramAccount {
                    id: row.get(0)?,
                    telegram_id: row.get(1)?,
                    name: row.get(2)?,
                    username: row.get(3)?,
                    owner_id: row.get(4)?,
                    paired_at_ms: row.get(5)?,
                    updates: Vec::new(),
                    replies: Vec::new(),
                    notices: Vec::new(),
                    notice_replies: Vec::new(),
                    groups: Vec::new(),
                })
            },
        )
        .optional()?;
    let Some(mut account) = account else {
        return Ok(None);
    };
    let mut updates = conn.prepare(
        "SELECT update_id, turn_id FROM chatapp_updates WHERE account_id = ?1 ORDER BY update_id",
    )?;
    account.updates = updates
        .query_map([&account.id], |row| {
            Ok((row.get(0)?, sigo_store::row_id(row, 1)?))
        })?
        .collect::<rusqlite::Result<_>>()?;
    let mut replies = conn.prepare("SELECT turn_id, reply, sent, parts, next_part FROM chatapp_replies WHERE account_id = ?1 ORDER BY rowid")?;
    account.replies = replies
        .query_map([&account.id], |row| {
            Ok(Delivery {
                turn_id: sigo_store::row_id(row, 0)?,
                reply: row.get(1)?,
                sent: row.get(2)?,
                parts: row.get(3)?,
                next_part: row.get(4)?,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    // Only confirmed notices travel. Pending ones are recomputed with the destination link.
    let mut notices = conn.prepare(
        "SELECT source, card_id, version, message_id FROM chatapp_decision_notices
         WHERE account_id = ?1 AND owner_id = ?2 AND message_id IS NOT NULL ORDER BY message_id",
    )?;
    account.notices = notices
        .query_map(params![account.id, account.owner_id], |row| {
            Ok(Notice {
                source: row.get(0)?,
                card: sigo_store::row_id(row, 1)?,
                version: row.get(2)?,
                message: row.get(3)?,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    let mut quoted = conn.prepare(
        "SELECT update_id FROM chatapp_notice_replies WHERE account_id = ?1 ORDER BY update_id",
    )?;
    account.notice_replies = quoted
        .query_map([&account.id], |row| row.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    account.groups = groups::export(conn, &account.id)?;
    Ok(Some(account))
}

pub fn import(
    conn: &Connection,
    bot: &BotId,
    account: Option<&TelegramAccount>,
) -> Result<(), StoreError> {
    conn.execute(
        "DELETE FROM chatapp_accounts WHERE bot_id = ?1",
        [bot.as_str()],
    )?;
    let Some(account) = account else {
        return Ok(());
    };
    if uuid::Uuid::parse_str(&account.id).is_err()
        || account.telegram_id <= 0
        || account.owner_id.is_some_and(|id| id <= 0)
        || account.name.trim().is_empty()
        || account.username.is_empty()
        || !account
            .username
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_')
    {
        return Err(rusqlite::Error::InvalidQuery.into());
    }
    conn.execute(
        "INSERT INTO chatapp_accounts (id, bot_id, telegram_id, name, username, owner_id, paired_at_ms)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![account.id, bot.as_str(), account.telegram_id, account.name, account.username, account.owner_id, account.paired_at_ms],
    )?;
    groups::import(conn, &account.id, &account.groups)?;
    for notice in &account.notices {
        conn.execute(
            "INSERT INTO chatapp_decision_notices (account_id, owner_id, source, card_id, version, message_id)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![account.id, account.owner_id, notice.source, notice.card.as_str(), notice.version, notice.message],
        )?;
    }
    for update in &account.notice_replies {
        conn.execute(
            "INSERT INTO chatapp_notice_replies (account_id, update_id) VALUES (?1, ?2)",
            params![account.id, update],
        )?;
    }
    for (update, turn) in &account.updates {
        conn.execute(
            "INSERT INTO chatapp_updates (account_id, update_id, turn_id) VALUES (?1, ?2, ?3)",
            params![account.id, update, turn.as_str()],
        )?;
    }
    for reply in &account.replies {
        conn.execute(
            "INSERT INTO chatapp_replies (account_id, turn_id, reply, sent, parts, next_part)
                      VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                account.id,
                reply.turn_id.as_str(),
                reply.reply,
                reply.sent,
                reply.parts,
                reply.next_part
            ],
        )?;
    }
    Ok(())
}
