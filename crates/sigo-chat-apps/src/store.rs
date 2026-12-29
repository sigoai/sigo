use std::path::Path;

use rusqlite::{OptionalExtension, Row, params};
use sigo_store::{SqliteStore, envelope};
use sigo_types::{
    id::{BotId, ConversationId, TurnId},
    secret::{SecretKey32, SecretString},
};
use uuid::Uuid;

use crate::{
    Connection, Error, Result,
    account::{Account, App, ConnectionState, Identity, Status},
    ids::{AppAccountId, ChatId, EventId, MessageId, PersonId, ThreadId},
    inbox::{Topic, Work, store::receive},
    platform::{PairingCode, Part},
};

const PAIRING_MS: i64 = 600_000;
/// Wrong codes before a person is ignored until there is a new code. The owner can mistype it.
const GUESSES_PER_SENDER: i64 = 5;
/// Wrong codes from everybody before the code itself is worth nothing: 50 of a million.
const GUESSES_PER_CODE: i64 = 50;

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
    /// The topic that the reply goes into. Without one it is a message of the direct chat.
    pub topic: Option<Topic>,
}

/// A part of a reply as the chat app has it, and the conversation that it came from. A message
/// of the owner that quotes it goes there.
pub(crate) struct ReturnAddress {
    pub owner: PersonId,
    pub conversation: ConversationId,
    pub message: MessageId,
}

/// The person paired with the account, and the direct chat where everything for them goes.
pub(crate) struct Owner {
    pub person: PersonId,
    pub chat: ChatId,
    /// When they sent the code, by the clock of the chat app. The Bot answers nothing from before.
    pub since_ms: i64,
}

/// An account with its credential, ready to be connected.
pub(crate) struct SavedAccount {
    pub id: String,
    pub bot: BotId,
    pub identity: Identity,
    pub credential: SecretString,
    pub sealed: String,
}

/// A row of `id, bot_id, credential_envelope` and [`Identity::COLUMNS`].
type SealedRow = (String, BotId, String, Identity);

fn sealed_row(row: &Row<'_>) -> rusqlite::Result<SealedRow> {
    Ok((
        row.get(0)?,
        sigo_store::row_id(row, 1)?,
        row.get(2)?,
        Identity::read(row, 3)?,
    ))
}

fn account_query() -> String {
    format!(
        "SELECT id, bot_id, owner IS NOT NULL, credential_envelope IS NOT NULL,
             connection_state, connection_problem, {} FROM chatapp_accounts",
        Identity::COLUMNS
    )
}

/// A row of [`account_query`].
fn account_row(row: &Row<'_>) -> rusqlite::Result<Account> {
    let identity = Identity::read(row, 6)?;
    let paired = row.get(2)?;
    let state = ConnectionState::read(row, 4, identity.app())?;
    Ok(Account {
        id: row.get(0)?,
        bot: sigo_store::row_id(row, 1)?,
        status: Status::of(identity.app(), row.get(3)?, state, paired),
        identity,
        paired,
    })
}

/// Whether this person may still try the code that the account offers now.
fn may_guess(
    db: &rusqlite::Connection,
    account: &str,
    sender: &PersonId,
) -> rusqlite::Result<bool> {
    db.query_row(
        "SELECT COALESCE(SUM(guesses) FILTER (WHERE sender = ?2), 0) < ?3
             AND COALESCE(SUM(guesses), 0) < ?4
         FROM chatapp_pairing_guesses WHERE account_id = ?1",
        params![account, sender, GUESSES_PER_SENDER, GUESSES_PER_CODE],
        |row| row.get(0),
    )
}

fn forget_guesses(db: &rusqlite::Connection, account: &str) -> rusqlite::Result<()> {
    db.execute(
        "DELETE FROM chatapp_pairing_guesses WHERE account_id = ?1",
        [account],
    )?;
    Ok(())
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

    fn aad(&self, app: App, id: &str, bot: &BotId) -> String {
        format!("sigo:{}:v1:{}:{id}:{bot}", app.key(), self.environment)
    }

    fn unseal(&self, (id, bot, sealed, identity): SealedRow) -> Result<SavedAccount> {
        let aad = self.aad(identity.app(), &id, &bot);
        let credential =
            envelope::open_envelope(&sealed, &self.key, &aad).map_err(|_| Error::Storage)?;
        Ok(SavedAccount {
            id,
            bot,
            identity,
            credential,
            sealed,
        })
    }

    /// Accounts that should be connected: paired ones, those with an open pairing link, and all of
    /// them on a chat app where an account connects before it is paired.
    pub(crate) async fn active(&self, now: i64) -> Result<Vec<SavedAccount>> {
        let rows = self
            .sqlite
            .read_async(move |db| {
                let mut query = db.prepare(&format!(
                    "SELECT id, bot_id, credential_envelope, {},
                         owner IS NOT NULL OR COALESCE(pairing_expires_ms > ?1, 0)
                     FROM chatapp_accounts
                     WHERE credential_envelope IS NOT NULL
                       AND connection_state IN ('connecting', 'connected')",
                    Identity::COLUMNS
                ))?;
                Ok(query
                    .query_map([now], |row| Ok((sealed_row(row)?, row.get::<_, bool>(8)?)))?
                    .collect::<rusqlite::Result<Vec<_>>>()?)
            })
            .await?;
        rows.into_iter()
            .filter(|((_, _, _, identity), paired)| *paired || identity.app().connects_unpaired())
            .map(|(row, _)| self.unseal(row))
            .collect()
    }

    /// An account that waits for the owner to act on its problem.
    pub(crate) async fn stopped(&self, id: String) -> Result<SavedAccount> {
        self.saved(id, "connection_state = 'stopped'").await
    }

    /// An account that can still be paired.
    pub(crate) async fn unpaired(&self, id: String) -> Result<SavedAccount> {
        self.saved(id, "owner IS NULL AND connection_state != 'rejected'")
            .await
    }

    async fn saved(&self, id: String, condition: &'static str) -> Result<SavedAccount> {
        let row = self
            .sqlite
            .read_async(move |db| {
                Ok(db
                    .query_row(
                        &format!(
                            "SELECT id, bot_id, credential_envelope, {} FROM chatapp_accounts
                             WHERE id = ?1 AND credential_envelope IS NOT NULL AND {condition}",
                            Identity::COLUMNS
                        ),
                        [id],
                        sealed_row,
                    )
                    .optional()?)
            })
            .await?
            .ok_or(Error::Missing)?;
        self.unseal(row)
    }

    /// When the pairing link expires, or [`Error::Missing`] once the account is gone or has
    /// another credential.
    pub(crate) async fn current(&self, connection: &Connection) -> Result<Option<i64>> {
        let id = connection.id.clone();
        let bot = connection.bot.clone();
        let sealed = connection.sealed.clone();
        self.sqlite
            .read_async(move |db| {
                Ok(db
                    .query_row(
                        "SELECT pairing_expires_ms FROM chatapp_accounts
                         WHERE id = ?1 AND bot_id = ?2 AND credential_envelope = ?3",
                        params![id, bot.as_str(), sealed],
                        |row| row.get(0),
                    )
                    .optional()?)
            })
            .await?
            .ok_or(Error::Missing)
    }

    pub(crate) async fn list(&self, bot: BotId) -> Result<Vec<Account>> {
        Ok(self
            .sqlite
            .read_async(move |db| {
                let mut query = db.prepare(&format!(
                    "{} WHERE bot_id = ?1 ORDER BY CASE app WHEN 'telegram' THEN 0 ELSE 1 END",
                    account_query()
                ))?;
                Ok(query
                    .query_map([bot.as_str()], account_row)?
                    .collect::<rusqlite::Result<Vec<_>>>()?)
            })
            .await?)
    }

    pub(crate) async fn account(&self, id: String) -> Result<Account> {
        self.sqlite
            .read_async(move |db| {
                let query = format!("{} WHERE id = ?1", account_query());
                Ok(db.query_row(&query, [id], account_row).optional()?)
            })
            .await?
            .ok_or(Error::Missing)
    }

    /// Whether this account is free, or is the one that the Bot has.
    pub(crate) async fn may_connect(
        &self,
        bot: BotId,
        app: App,
        account: AppAccountId,
    ) -> Result<()> {
        let own = self
            .sqlite
            .read_async(move |db| {
                Ok(db
                    .query_row(
                        "SELECT bot_id = ?2 FROM chatapp_accounts
                         WHERE app = ?1 AND (bot_id = ?2) != (app_account = ?3)
                         ORDER BY bot_id = ?2 DESC",
                        params![app.key(), bot.as_str(), account],
                        |row| row.get::<_, bool>(0),
                    )
                    .optional()?)
            })
            .await?;
        match own {
            None => Ok(()),
            Some(true) => Err(Error::OtherAccount),
            Some(false) => Err(Error::Duplicate),
        }
    }

    /// Adds the account, or replaces the credential of the same account.
    pub(crate) async fn save(
        &self,
        bot: BotId,
        identity: Identity,
        credential: SecretString,
    ) -> Result<(Account, SavedAccount)> {
        let app = identity.app();
        let id = self
            .list(bot.clone())
            .await?
            .into_iter()
            .find(|account| account.identity.app() == app)
            .map_or_else(|| Uuid::new_v4().to_string(), |account| account.id);
        let sealed = envelope::seal_envelope(
            credential.expose_secret(),
            &self.key,
            &self.aad(app, &id, &bot),
        )
        .map_err(|_| Error::Storage)?;
        let row = (id.clone(), bot.clone(), sealed.clone(), identity.clone());
        let paired = self
            .sqlite
            .write_async(move |db| {
                let (id, bot, sealed, identity) = row;
                Ok(db
                    .query_row(
                        "INSERT INTO chatapp_accounts
                             (id, bot_id, app, app_account, name, username, region, credential_envelope)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
                         ON CONFLICT DO UPDATE SET credential_envelope = excluded.credential_envelope,
                             name = excluded.name, username = excluded.username, region = excluded.region,
                             connection_state = 'connecting', connection_problem = NULL,
                             pairing_hash = NULL, pairing_expires_ms = NULL
                         WHERE id = excluded.id AND bot_id = excluded.bot_id AND app = excluded.app
                             AND app_account = excluded.app_account
                         RETURNING owner IS NOT NULL",
                        params![
                            id,
                            bot.as_str(),
                            app.key(),
                            identity.id,
                            identity.name,
                            identity.profile.username(),
                            identity.profile.region(),
                            sealed
                        ],
                        |row| row.get::<_, bool>(0),
                    )
                    .optional()?)
            })
            .await?;
        let Some(paired) = paired else {
            let account = identity.id.clone();
            self.may_connect(bot, app, account).await?;
            return Err(Error::Duplicate);
        };
        Ok((
            Account {
                id: id.clone(),
                bot: bot.clone(),
                identity: identity.clone(),
                paired,
                status: Status::of(app, true, ConnectionState::Connecting(None), paired),
            },
            SavedAccount {
                id,
                bot,
                identity,
                credential,
                sealed,
            },
        ))
    }

    /// The account's name on the chat app, once that is known.
    pub(crate) async fn rename_account(&self, connection: &Connection, name: String) -> Result<()> {
        let id = connection.id.clone();
        let sealed = connection.sealed.clone();
        self.sqlite
            .write_async(move |db| {
                Ok(db.execute(
                    "UPDATE chatapp_accounts SET name = ?2 WHERE id = ?1 AND credential_envelope = ?3",
                    params![id, name, sealed],
                )?)
            })
            .await?;
        Ok(())
    }

    pub(crate) async fn state(
        &self,
        connection: &Connection,
        state: ConnectionState,
    ) -> Result<()> {
        let id = connection.id.clone();
        let sealed = connection.sealed.clone();
        let (state, problem) = state.columns();
        self.sqlite
            .write_async(move |db| {
                Ok(db.execute(
                    "UPDATE chatapp_accounts SET connection_state = ?2, connection_problem = ?3
                     WHERE id = ?1 AND credential_envelope = ?4",
                    params![id, state, problem, sealed],
                )?)
            })
            .await?;
        Ok(())
    }

    /// Replaces the earlier code, if any. Returns when this one expires.
    pub(crate) async fn offer_pairing(
        &self,
        connection: &Connection,
        code_hash: Vec<u8>,
        now: i64,
    ) -> Result<i64> {
        let id = connection.id.clone();
        let sealed = connection.sealed.clone();
        let expires_at_ms = now.saturating_add(PAIRING_MS);
        let offered = self
            .sqlite
            .write_async(move |db| {
                let tx = db.transaction()?;
                let offered = tx.execute(
                    "UPDATE chatapp_accounts SET pairing_hash = ?1, pairing_expires_ms = ?2
                     WHERE id = ?3 AND credential_envelope = ?4 AND owner IS NULL
                       AND connection_state != 'rejected'",
                    params![code_hash, expires_at_ms, id, sealed],
                )?;
                if offered == 1 {
                    forget_guesses(&tx, &id)?;
                }
                tx.commit()?;
                Ok(offered)
            })
            .await?;
        if offered != 1 {
            return Err(Error::Missing);
        }
        Ok(expires_at_ms)
    }

    pub(crate) async fn pair(
        &self,
        id: String,
        event: EventId,
        code: PairingCode,
        owner: Owner,
        now: i64,
    ) -> Result<bool> {
        Ok(self
            .sqlite
            .write_async(move |db| {
                let tx = db.transaction()?;
                let typed = code.typed().is_some();
                if typed && !may_guess(&tx, &id, &owner.person)? {
                    return Ok(false);
                }
                let paired = tx.execute(
                    "UPDATE chatapp_accounts SET owner = ?1, owner_chat = ?2, paired_at_ms = ?6, used_at_ms = ?6,
                         pairing_hash = NULL, pairing_expires_ms = NULL
                     WHERE id = ?4 AND owner IS NULL AND pairing_hash = ?5 AND pairing_expires_ms > ?3",
                    params![owner.person, owner.chat, now, id, code.hash(), owner.since_ms],
                )? == 1;
                if paired && typed {
                    // Without its receipt, a repeat of this message would be words for the Bot.
                    receive(&tx, &id, &event, Some(&Work::Paired { chat: owner.chat }))?;
                    forget_guesses(&tx, &id)?;
                } else if typed {
                    tx.execute(
                        "INSERT INTO chatapp_pairing_guesses (account_id, sender, guesses)
                         SELECT id, ?2, 1 FROM chatapp_accounts WHERE id = ?1 AND pairing_expires_ms > ?3
                         ON CONFLICT (account_id, sender) DO UPDATE SET guesses = guesses + 1",
                        params![id, owner.person, now],
                    )?;
                }
                tx.commit()?;
                Ok(paired)
            })
            .await?)
    }

    /// The owner spoke to the Bot through this account.
    pub(crate) async fn use_chat(&self, connection: &Connection, at_ms: i64) -> Result<()> {
        let id = connection.id.clone();
        self.sqlite
            .write_async(move |db| {
                Ok(db.execute(
                    "UPDATE chatapp_accounts SET used_at_ms = MAX(used_at_ms, ?2) WHERE id = ?1",
                    params![id, at_ms],
                )?)
            })
            .await?;
        Ok(())
    }

    pub(crate) async fn remove(&self, id: String) -> Result<()> {
        self.sqlite
            .write_async(move |db| {
                Ok(db.execute("DELETE FROM chatapp_accounts WHERE id = ?1", [id])?)
            })
            .await?;
        Ok(())
    }

    pub(crate) async fn pending(&self, id: String) -> Result<Vec<Pending>> {
        let rows = self
            .sqlite
            .read_async(move |db| {
                let mut query = db.prepare(
                "SELECT turn_id, reply, parts, next_part, chat_thread, answers FROM chatapp_replies
                 WHERE account_id = ?1 AND sent = 0 ORDER BY rowid",
            )?;
                Ok(query
                    .query_map([id], |row| {
                        let thread: Option<ThreadId> = row.get(4)?;
                        let message: Option<MessageId> = row.get(5)?;
                        let topic = thread.zip(message);
                        Ok((
                            sigo_store::row_id(row, 0)?,
                            row.get::<_, Option<String>>(1)?,
                            row.get::<_, Option<String>>(2)?,
                            row.get::<_, i64>(3)?,
                            topic.map(|(thread, message)| Topic { thread, message }),
                        ))
                    })?
                    .collect::<rusqlite::Result<Vec<_>>>()?)
            })
            .await?;
        rows.into_iter()
            .map(|(turn, reply, parts, next_part, topic)| {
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
                    topic,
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

    /// A part is out, or will never be. With the message that the chat app made of it, the part
    /// is a return address from the same moment on.
    pub(crate) async fn confirm(
        &self,
        id: String,
        turn: TurnId,
        index: usize,
        last: bool,
        address: Option<ReturnAddress>,
    ) -> Result<()> {
        let index = i64::try_from(index).map_err(|_| Error::Storage)?;
        let saved = self
            .sqlite
            .write_async(move |db| {
                let tx = db.transaction()?;
                let saved = tx.execute(
                    "UPDATE chatapp_replies SET
                next_part = CASE WHEN ?4 THEN 0 ELSE next_part + 1 END,
                parts = CASE WHEN ?4 THEN NULL ELSE parts END, sent = ?4
             WHERE account_id = ?1 AND turn_id = ?2 AND sent = 0 AND next_part = ?3",
                    params![id, turn.as_str(), index, last],
                )?;
                // A chat app that shows one send twice names the same message both times.
                if let Some(address) = address.filter(|_| saved == 1) {
                    tx.execute(
                        "INSERT INTO chatapp_sent_parts
                         (account_id, owner, turn_id, conversation_id, part, message, last_part)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7) ON CONFLICT DO NOTHING",
                        params![
                            id,
                            address.owner,
                            turn.as_str(),
                            address.conversation.as_str(),
                            index,
                            address.message,
                            last
                        ],
                    )?;
                }
                tx.commit()?;
                Ok(saved)
            })
            .await?;
        if saved != 1 {
            return Err(Error::Storage);
        }
        Ok(())
    }

    pub(crate) async fn allow_notice(
        &self,
        id: String,
        sender: PersonId,
        now: i64,
    ) -> Result<bool> {
        Ok(self.sqlite.write_async(move |db| Ok(db.execute(
            "INSERT INTO chatapp_private_notices (account_id, sender, sent_at_ms) VALUES (?1, ?2, ?3)
             ON CONFLICT (account_id, sender) DO UPDATE SET sent_at_ms = excluded.sent_at_ms
             WHERE sent_at_ms <= ?4",
            params![id, sender, now, now.saturating_sub(3_600_000)]
        )? == 1)).await?)
    }

    pub(crate) async fn expired(&self, id: String, now: i64) -> Result<bool> {
        Ok(self.sqlite.read_async(move |db| Ok(db.query_row(
            "SELECT credential_envelope IS NULL OR (owner IS NULL AND (pairing_expires_ms IS NULL OR pairing_expires_ms <= ?2)) FROM chatapp_accounts WHERE id = ?1",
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
             WHERE id = ?1 AND credential_envelope = ?2 AND pairing_expires_ms <= ?3",
                    params![id, sealed, now],
                )? == 1)
            })
            .await?)
    }

    pub(crate) async fn owner(&self, id: String) -> Result<Option<Owner>> {
        Ok(self
            .sqlite
            .read_async(move |db| {
                Ok(db
                    .query_row(
                        "SELECT owner, owner_chat, paired_at_ms FROM chatapp_accounts WHERE id = ?1 AND owner IS NOT NULL",
                        [id],
                        |row| {
                            Ok(Owner {
                                person: row.get(0)?,
                                chat: row.get(1)?,
                                since_ms: row.get(2)?,
                            })
                        },
                    )
                    .optional()?)
            })
            .await?)
    }
}
