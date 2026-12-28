use std::path::Path;

use crate::{Account, PairingLink, Status, format::Part};
use aws_lc_rs::rand::{SecureRandom, SystemRandom};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use rusqlite::{OptionalExtension, params};
use sha2::{Digest, Sha256};
use sigo_store::{SqliteStore, envelope};
use sigo_types::{
    id::{BotId, TurnId},
    secret::{SecretKey32, SecretString},
};
use uuid::Uuid;

use crate::{Error, Result, telegram::Identity};

pub(crate) struct Store {
    pub sqlite: SqliteStore,
    key: SecretKey32,
    environment: String,
}

pub(crate) struct Pending {
    pub turn: TurnId,
    pub reply: Option<String>,
    pub parts: Option<Vec<Part>>,
    pub next_part: usize,
}

pub(crate) struct Connection {
    pub id: String,
    pub bot: BotId,
    pub token: SecretString,
    pub telegram_id: i64,
    pub username: String,
    sealed: String,
    pub send_after: tokio::sync::Mutex<tokio::time::Instant>,
}

impl Connection {
    fn new(
        id: String,
        bot: BotId,
        token: SecretString,
        telegram_id: i64,
        sealed: String,
        username: String,
    ) -> Self {
        Self {
            id,
            bot,
            token,
            telegram_id,
            username,
            sealed,
            send_after: tokio::sync::Mutex::new(tokio::time::Instant::now()),
        }
    }
}

impl Store {
    pub(crate) async fn open(sqlite: SqliteStore, dir: &Path, environment: String) -> Result<Self> {
        let dir = dir.to_path_buf();
        let key = sigo_store::run_sqlite_async(move || {
            envelope::load_or_create_master_key(&dir, "chat-apps.key")
        })
        .await
        .map_err(|_| Error::Storage)?
        .map_err(|_| Error::Storage)?;
        Ok(Self {
            sqlite,
            key,
            environment,
        })
    }

    fn aad(&self, id: &str, bot: &BotId) -> String {
        format!("sigo:telegram:v1:{}:{id}:{bot}", self.environment)
    }

    pub(crate) async fn connections(&self, now: i64) -> Result<Vec<Connection>> {
        let rows = self.sqlite.read_async(move |db| {
            let mut query = db.prepare("SELECT id, bot_id, token_envelope, telegram_id, username FROM chatapp_accounts WHERE token_envelope IS NOT NULL AND connection_state NOT IN ('rejected', 'webhook') AND (owner_id IS NOT NULL OR pairing_expires_ms > ?1)")?;
            Ok(query.query_map([now], |row| Ok((row.get::<_, String>(0)?, sigo_store::row_id(row, 1)?, row.get::<_, String>(2)?, row.get::<_, i64>(3)?, row.get::<_,String>(4)?)))?
                .collect::<rusqlite::Result<Vec<_>>>()?)
        }).await?;
        rows.into_iter()
            .map(|(id, bot, sealed, telegram_id, username)| {
                let token = envelope::open_envelope(&sealed, &self.key, &self.aad(&id, &bot))
                    .map_err(|_| Error::Storage)?;
                Ok(Connection::new(
                    id,
                    bot,
                    token,
                    telegram_id,
                    sealed,
                    username,
                ))
            })
            .collect()
    }

    pub(crate) async fn current(&self, connection: &Connection) -> Result<Option<i64>> {
        let id = connection.id.clone();
        let bot = connection.bot.clone();
        let sealed = connection.sealed.clone();
        let telegram_id = connection.telegram_id;
        self.sqlite
            .read_async(move |db| {
                Ok(db.query_row(
                "SELECT pairing_expires_ms FROM chatapp_accounts WHERE id = ?1 AND bot_id = ?2
                   AND token_envelope = ?3 AND telegram_id = ?4",
                params![id, bot.as_str(), sealed, telegram_id], |row| row.get(0),
            ).optional()?)
            })
            .await?
            .ok_or(Error::Missing)
    }

    pub(crate) async fn list(&self, bot: BotId) -> Result<Vec<Account>> {
        Ok(self.sqlite.read_async(move |db| {
            let mut query = db.prepare("SELECT id, name, username, owner_id, token_envelope IS NULL, connection_state FROM chatapp_accounts WHERE bot_id = ?1")?;
            Ok(query.query_map([bot.as_str()], |row| {
                let paired = row.get::<_, Option<i64>>(3)?.is_some();
                let status = match (row.get::<_, bool>(4)?, row.get::<_, String>(5)?.as_str()) {
                    (true, _) => Status::TokenNeeded,
                    (_, "rejected") => Status::TokenRejected,
                    (_, "webhook") => Status::UsedElsewhereWebhook,
                    (_, "polling") => Status::UsedElsewherePolling,
                    _ if !paired => Status::NotPaired,
                    (_, "connected") => Status::Connected,
                    _ => Status::Connecting,
                };
                Ok(Account { id: row.get(0)?, bot: bot.clone(), name: row.get(1)?, username: row.get(2)?, paired, status })
            })?.collect::<rusqlite::Result<Vec<_>>>()?)
        }).await?)
    }

    pub(crate) async fn save(
        &self,
        bot: BotId,
        identity: Identity,
        token: SecretString,
    ) -> Result<(Account, Connection)> {
        let id = self
            .list(bot.clone())
            .await?
            .pop()
            .map_or_else(|| Uuid::new_v4().to_string(), |a| a.id);
        let sealed =
            envelope::seal_envelope(token.expose_secret(), &self.key, &self.aad(&id, &bot))
                .map_err(|_| Error::Storage)?;
        let row_id = id.clone();
        let row_sealed = sealed.clone();
        let row_bot = bot.clone();
        let (paired, name, username) = self.sqlite.write_async(move |db| Ok(db.query_row(
            "INSERT INTO chatapp_accounts (id, bot_id, telegram_id, name, username, token_envelope)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT DO UPDATE SET token_envelope = excluded.token_envelope, name = excluded.name,
                 username = excluded.username, connection_state = 'connecting', pairing_hash = NULL, pairing_expires_ms = NULL
             WHERE id = excluded.id AND bot_id = excluded.bot_id AND telegram_id = excluded.telegram_id
             RETURNING owner_id IS NOT NULL, name, username",
            params![row_id, row_bot.as_str(), identity.id, identity.first_name, identity.username, row_sealed],
            |row| Ok((row.get::<_, bool>(0)?, row.get(1)?, row.get::<_,String>(2)?)),
        ).optional()?)).await?.ok_or(Error::Duplicate)?;
        let status = if paired {
            Status::Connecting
        } else {
            Status::NotPaired
        };
        Ok((
            Account {
                id: id.clone(),
                bot: bot.clone(),
                name,
                username: username.clone(),
                paired,
                status,
            },
            Connection::new(id, bot, token, identity.id, sealed, username),
        ))
    }

    pub(crate) async fn webhook(&self, id: String) -> Result<Connection> {
        let account = id.clone();
        let (bot, sealed, telegram_id, username): (BotId, String, i64, String) = self
            .sqlite
            .read_async(move |db| {
                Ok(db
                    .query_row(
                        "SELECT bot_id, token_envelope, telegram_id,username FROM chatapp_accounts
             WHERE id = ?1 AND connection_state = 'webhook' AND token_envelope IS NOT NULL",
                        [account],
                        |row| {
                            Ok((
                                sigo_store::row_id(row, 0)?,
                                row.get(1)?,
                                row.get(2)?,
                                row.get(3)?,
                            ))
                        },
                    )
                    .optional()?)
            })
            .await?
            .ok_or(Error::Missing)?;
        let token = envelope::open_envelope(&sealed, &self.key, &self.aad(&id, &bot))
            .map_err(|_| Error::Storage)?;
        Ok(Connection::new(
            id,
            bot,
            token,
            telegram_id,
            sealed,
            username,
        ))
    }

    pub(crate) async fn state(&self, connection: &Connection, state: &'static str) -> Result<()> {
        let id = connection.id.clone();
        let sealed = connection.sealed.clone();
        self.sqlite.write_async(move |db| Ok(db.execute(
            "UPDATE chatapp_accounts SET connection_state = ?2 WHERE id = ?1 AND token_envelope = ?3",
            params![id, state, sealed]
        )?)).await?;
        Ok(())
    }

    pub(crate) async fn link(&self, id: String, now: i64) -> Result<(PairingLink, Connection)> {
        let mut random = [0; 32];
        SystemRandom::new()
            .fill(&mut random)
            .map_err(|_| Error::Storage)?;
        let value = URL_SAFE_NO_PAD.encode(random);
        let hash = Sha256::digest(value.as_bytes()).to_vec();
        let expires_at_ms = now.saturating_add(600_000);
        let account = id.clone();
        let (username, bot, sealed, telegram_id): (String, BotId, String, i64) = self.sqlite.write_async(move |db| Ok(db.query_row(
            "UPDATE chatapp_accounts SET pairing_hash = ?1, pairing_expires_ms = ?2 WHERE id = ?3 AND owner_id IS NULL AND token_envelope IS NOT NULL AND connection_state != 'rejected' RETURNING username, bot_id, token_envelope, telegram_id",
            params![hash, expires_at_ms, account], |row| Ok((row.get(0)?, sigo_store::row_id(row,1)?, row.get(2)?, row.get(3)?)),
        ).optional()?)).await?.ok_or(Error::Missing)?;
        let token = envelope::open_envelope(&sealed, &self.key, &self.aad(&id, &bot))
            .map_err(|_| Error::Storage)?;
        Ok((
            PairingLink {
                url: format!("https://t.me/{username}?start={value}"),
                expires_at_ms,
            },
            Connection::new(id, bot, token, telegram_id, sealed, username),
        ))
    }

    pub(crate) async fn pair(
        &self,
        id: String,
        hash: Vec<u8>,
        sender: i64,
        now: i64,
    ) -> Result<bool> {
        Ok(self.sqlite.write_async(move |db| Ok(db.execute(
            "UPDATE chatapp_accounts SET owner_id = ?1, paired_at_ms = ?2, pairing_hash = NULL, pairing_expires_ms = NULL
            WHERE id = ?3 AND owner_id IS NULL AND pairing_hash = ?4 AND pairing_expires_ms > ?2",
            params![sender, now, id, hash],
        )? == 1)).await?)
    }

    pub(crate) async fn remove(&self, id: String) -> Result<()> {
        self.sqlite
            .write_async(move |db| {
                Ok(db.execute("DELETE FROM chatapp_accounts WHERE id = ?1", [id])?)
            })
            .await?;
        Ok(())
    }

    pub(crate) async fn seen(&self, id: String, update: i64) -> Result<bool> {
        Ok(self.sqlite.read_async(move |db| Ok(db.query_row(
            "SELECT EXISTS (SELECT 1 FROM chatapp_updates WHERE account_id = ?1 AND update_id = ?2)
                 OR EXISTS (SELECT 1 FROM chatapp_notice_replies WHERE account_id = ?1 AND update_id = ?2)",
            params![id, update], |row| row.get(0)
        )?)).await?)
    }

    pub(crate) async fn handled(&self, id: String, update: i64) -> Result<()> {
        self.sqlite
            .write_async(move |db| {
                Ok(db.execute(
                    "INSERT INTO chatapp_notice_replies (account_id, update_id) VALUES (?1, ?2)",
                    params![id, update],
                )?)
            })
            .await?;
        Ok(())
    }

    pub(crate) async fn accepted(&self, id: String, update: i64, turn: TurnId) -> Result<()> {
        self.sqlite.write_async(move |db| {
            let tx = db.transaction()?;
            tx.execute("INSERT INTO chatapp_updates (account_id, update_id, turn_id) VALUES (?1, ?2, ?3)",
                params![id, update, turn.as_str()])?;
            tx.execute("INSERT INTO chatapp_replies (account_id, turn_id) VALUES (?1, ?2) ON CONFLICT DO NOTHING",
                params![id, turn.as_str()])?;
            tx.commit()?;
            Ok(())
        }).await?;
        Ok(())
    }

    pub(crate) async fn pending(&self, id: String) -> Result<Vec<Pending>> {
        let rows = self.sqlite.read_async(move |db| {
            let mut query = db.prepare("SELECT turn_id, reply, parts, next_part FROM chatapp_replies WHERE account_id = ?1 AND sent = 0 ORDER BY rowid")?;
            Ok(query.query_map([id], |row| Ok((
                sigo_store::row_id(row, 0)?,
                row.get::<_, Option<String>>(1)?,
                row.get::<_, Option<String>>(2)?,
                row.get::<_, i64>(3)?,
            )))?.collect::<rusqlite::Result<Vec<_>>>()?)
        }).await?;
        rows.into_iter()
            .map(|(turn, reply, parts, next_part)| {
                let parts = parts
                    .map(|json| serde_json::from_str(&json))
                    .transpose()
                    .map_err(|_| Error::Storage)?;
                let next_part = usize::try_from(next_part).map_err(|_| Error::Storage)?;
                Ok(Pending {
                    turn,
                    reply,
                    parts,
                    next_part,
                })
            })
            .collect()
    }

    pub(crate) async fn enqueue(&self, id: String, turn: TurnId, parts: &[Part]) -> Result<()> {
        let payload = serde_json::to_string(parts).map_err(|_| Error::Storage)?;
        let empty = parts.is_empty();
        let saved = self
            .sqlite
            .write_async(move |db| {
                Ok(db.execute(
                    "UPDATE chatapp_replies SET parts = ?3, reply = NULL, sent = ?4
             WHERE account_id = ?1 AND turn_id = ?2 AND sent = 0 AND parts IS NULL",
                    params![id, turn.as_str(), (!empty).then_some(payload), empty],
                )?)
            })
            .await?;
        if saved != 1 {
            return Err(Error::Storage);
        }
        Ok(())
    }

    pub(crate) async fn confirm(
        &self,
        id: String,
        turn: TurnId,
        index: usize,
        last: bool,
    ) -> Result<()> {
        let index = i64::try_from(index).map_err(|_| Error::Storage)?;
        let saved = self
            .sqlite
            .write_async(move |db| {
                Ok(db.execute(
                    "UPDATE chatapp_replies SET
                next_part = CASE WHEN ?4 THEN 0 ELSE next_part + 1 END,
                parts = CASE WHEN ?4 THEN NULL ELSE parts END, sent = ?4
             WHERE account_id = ?1 AND turn_id = ?2 AND sent = 0 AND next_part = ?3",
                    params![id, turn.as_str(), index, last],
                )?)
            })
            .await?;
        if saved != 1 {
            return Err(Error::Storage);
        }
        Ok(())
    }

    pub(crate) async fn allow_notice(&self, id: String, sender: i64, now: i64) -> Result<bool> {
        Ok(self.sqlite.write_async(move |db| Ok(db.execute(
            "INSERT INTO chatapp_private_notices (account_id, sender_id, sent_at_ms) VALUES (?1, ?2, ?3)
             ON CONFLICT (account_id, sender_id) DO UPDATE SET sent_at_ms = excluded.sent_at_ms
             WHERE sent_at_ms <= ?4",
            params![id, sender, now, now.saturating_sub(3_600_000)]
        )? == 1)).await?)
    }

    pub(crate) async fn expired(&self, id: String, now: i64) -> Result<bool> {
        Ok(self.sqlite.read_async(move |db| Ok(db.query_row(
            "SELECT token_envelope IS NULL OR (owner_id IS NULL AND (pairing_expires_ms IS NULL OR pairing_expires_ms <= ?2)) FROM chatapp_accounts WHERE id = ?1",
            params![id, now], |row| row.get(0)
        )?)).await?)
    }

    pub(crate) async fn expire_pairing(&self, connection: &Connection, now: i64) -> Result<bool> {
        let id = connection.id.clone();
        let sealed = connection.sealed.clone();
        Ok(self
            .sqlite
            .write_async(move |db| {
                Ok(db.execute(
                    "UPDATE chatapp_accounts SET pairing_hash = NULL, pairing_expires_ms = NULL
             WHERE id = ?1 AND token_envelope = ?2 AND pairing_expires_ms <= ?3",
                    params![id, sealed, now],
                )? == 1)
            })
            .await?)
    }

    pub(crate) async fn owner(&self, id: String) -> Result<Option<i64>> {
        Ok(self
            .sqlite
            .read_async(move |db| {
                Ok(db.query_row(
                    "SELECT owner_id FROM chatapp_accounts WHERE id = ?1",
                    [id],
                    |row| row.get(0),
                )?)
            })
            .await?)
    }
}
