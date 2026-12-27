//! The Runtime owns the connections. Bots owns the turns.

#[cfg(feature = "test-support")]
pub mod test_support;

#[cfg(feature = "test-support")]
use test_support::Boundary;

mod format;
mod messages;
mod notices;
mod rpc;
mod store;
mod telegram;

pub use notices::{DecisionNotice, NoticeSource};
pub use telegram::Telegram;

use sigo_store::{Migration, SchemaPlan, SqliteStore};
use sigo_types::{
    BoxFuture,
    error::{DomainError, ErrorKind},
    id::{BotId, DecisionCardId, OperationId, TurnId},
    secret::SecretString,
    time::Clock,
};
use std::{collections::HashMap, path::Path, sync::Arc, time::Duration};
use store::{Connection, Store};
use tokio::{
    sync::{Mutex, Notify, watch},
    task::JoinHandle,
};
use tokio_util::{sync::CancellationToken, task::TaskTracker};

#[derive(Clone)]
struct Account {
    id: String,
    bot: BotId,
    name: String,
    username: String,
    paired: bool,
    has_token: bool,
}

struct PairingLink {
    url: String,
    expires_at_ms: i64,
}
pub trait Host: Send + Sync {
    fn bot_exists<'a>(&'a self, bot: &'a BotId) -> BoxFuture<'a, bool>;
    fn acquire_lease(&self) -> Box<dyn Send + Sync>;
    fn changed(&self);
    fn answer<'a>(
        &'a self,
        bot: &'a BotId,
        card: &'a DecisionCardId,
        version: u32,
        text: &'a str,
    ) -> BoxFuture<'a, Result<bool>>;
    fn decision_link<'a>(
        &'a self,
        bot: &'a BotId,
        card: &'a DecisionCardId,
    ) -> BoxFuture<'a, Option<String>>;
    fn send<'a>(
        &'a self,
        bot: &'a BotId,
        operation: OperationId,
        text: &'a str,
        forwarded: bool,
    ) -> BoxFuture<'a, std::result::Result<TurnId, DomainError>>;
    fn settled_reply<'a>(
        &'a self,
        bot: &'a BotId,
        turn: &'a TurnId,
    ) -> BoxFuture<'a, std::result::Result<Option<Option<String>>, DomainError>>;
}

#[derive(Debug)]
pub enum Error {
    Storage,
    Unavailable,
    RateLimited(Duration),
    Rejected,
    Privacy,
    Duplicate,
    Missing,
}

type Result<T> = std::result::Result<T, Error>;

impl From<sigo_store::StoreError> for Error {
    fn from(_: sigo_store::StoreError) -> Self {
        Self::Storage
    }
}

impl From<Error> for DomainError {
    fn from(error: Error) -> Self {
        let (kind, message) = match error {
            Error::Storage => (
                ErrorKind::Internal,
                "Check the computer's chat account storage.",
            ),
            Error::Unavailable | Error::RateLimited(_) => (
                ErrorKind::Unavailable,
                "Telegram is unavailable. Try again.",
            ),
            Error::Rejected => (
                ErrorKind::InvalidArgument,
                "Telegram rejected this token. Enter a token from BotFather.",
            ),
            Error::Privacy => (
                ErrorKind::FailedPrecondition,
                "Enable group privacy in BotFather and try again.",
            ),
            Error::Duplicate => (
                ErrorKind::AlreadyExists,
                "Remove the existing Telegram account first.",
            ),
            Error::Missing => (
                ErrorKind::FailedPrecondition,
                "Check the Bot and its pairing status.",
            ),
        };
        Self::new(kind, "", message)
    }
}

pub struct Lifecycle {
    pub notices: watch::Receiver<Vec<DecisionNotice>>,
    pub tracker: TaskTracker,
    pub stop: CancellationToken,
}

struct Worker {
    cancel: CancellationToken,
    task: JoinHandle<()>,
}

struct Context {
    store: Store,
    telegram: Telegram,
    clock: Arc<dyn Clock>,
    host: Arc<dyn Host>,
    notices: watch::Receiver<Vec<DecisionNotice>>,
    tracker: TaskTracker,
    stop: CancellationToken,
}

#[derive(Clone)]
pub struct ChatApps {
    context: Arc<Context>,
    workers: Arc<Mutex<HashMap<String, Worker>>>,
}

impl ChatApps {
    pub async fn open(
        sqlite: SqliteStore,
        dir: &Path,
        environment: String,
        telegram: Telegram,
        clock: Arc<dyn Clock>,
        host: Arc<dyn Host>,
        lifecycle: Lifecycle,
    ) -> std::result::Result<Self, DomainError> {
        let store = Store::open(sqlite, dir, environment).await?;
        let context = Arc::new(Context {
            store,
            telegram,
            clock,
            host,
            notices: lifecycle.notices,
            tracker: lifecycle.tracker,
            stop: lifecycle.stop,
        });
        let mut workers = HashMap::new();
        for connection in context.store.connections(context.clock.now().0).await? {
            workers.insert(connection.id.clone(), context.start(connection));
        }
        Ok(Self {
            context,
            workers: Arc::new(Mutex::new(workers)),
        })
    }

    async fn submit(&self, bot: BotId, token: SecretString) -> Result<Account> {
        if !self.context.host.bot_exists(&bot).await {
            return Err(Error::Missing);
        }
        let identity = self.context.telegram.verify(&token).await?;
        self.context.store.insert(bot, identity, token).await
    }

    async fn link(&self, id: String) -> Result<PairingLink> {
        let mut workers = self.workers.lock().await;
        let (link, connection) = self
            .context
            .store
            .link(id.clone(), self.context.clock.now().0)
            .await?;
        if let Some(worker) = workers.remove(&id) {
            worker.cancel.cancel();
            worker.task.await.map_err(|_| Error::Storage)?;
        }
        workers.insert(id, self.context.start(connection));
        self.context.host.changed();
        Ok(link)
    }

    async fn remove(&self, id: String) -> Result<()> {
        let mut workers = self.workers.lock().await;
        if let Some(worker) = workers.remove(&id) {
            worker.cancel.cancel();
            worker.task.await.map_err(|_| Error::Storage)?;
        }
        self.context.store.remove(id).await?;
        self.context.host.changed();
        Ok(())
    }
}

impl Context {
    fn start(self: &Arc<Self>, connection: Connection) -> Worker {
        let context = Arc::clone(self);
        let cancel = self.stop.child_token();
        let stop = cancel.clone();
        let lease = self.host.acquire_lease();
        let task = self.tracker.spawn(async move {
            let _lease = lease;
            tokio::select! {
                biased;
                () = stop.cancelled() => {}
                () = context.run(connection) => {}
            }
        });
        Worker { cancel, task }
    }

    async fn run(&self, connection: Connection) {
        let wake = Notify::new();
        let sender = self.deliver(&connection, &wake);
        let polls = self.poll(&connection, &wake);
        tokio::select! {
            () = sender => {}
            () = polls => {}
        }
    }

    async fn poll(&self, connection: &Connection, wake: &Notify) {
        let mut offset = None;
        loop {
            match self.receive(connection, offset, wake).await {
                Ok(next) => {
                    offset = next;
                    if next.is_none()
                        && self
                            .store
                            .expired(connection.id.clone(), self.clock.now().0)
                            .await
                            .unwrap_or(false)
                    {
                        self.host.changed();
                        return;
                    }
                    if !self.host.bot_exists(&connection.bot).await {
                        self.host.changed();
                        return;
                    }
                }
                Err(Error::RateLimited(delay)) => tokio::time::sleep(delay).await,
                Err(_) => tokio::time::sleep(Duration::from_secs(1)).await,
            }
        }
    }

    async fn receive(
        &self,
        connection: &Connection,
        offset: Option<i64>,
        wake: &Notify,
    ) -> Result<Option<i64>> {
        let updates = self.telegram.poll(&connection.token, offset).await?;
        // Only this batch's last update determines the next acknowledgement. A week
        // without updates can reset Telegram's sequence, so no high-water mark is stored.
        let next = updates.last().and_then(|u| u.update_id.checked_add(1));
        for update in updates {
            let now = self.clock.now().0;
            let Some(message) = update
                .message
                .and_then(|raw| messages::Inbound::direct(raw, now))
            else {
                continue;
            };
            let Some(owner) = self.store.owner(connection.id.clone()).await? else {
                if let Some(hash) = message.pairing_hash()
                    && self
                        .store
                        .pair(connection.id.clone(), hash, message.sender, now)
                        .await?
                {
                    self.host.changed();
                    wake.notify_one();
                }
                continue;
            };
            if message.sender != owner {
                if self
                    .store
                    .allow_notice(connection.id.clone(), message.sender, now)
                    .await?
                {
                    let _ = self
                        .telegram
                        .send(
                            &connection.token,
                            messages::Outbound {
                                recipient: message.sender,
                                text: "This Bot is private.",
                                entities: &[],
                            },
                        )
                        .await;
                }
                continue;
            }
            if message.text.starts_with("/start ")
                || self
                    .store
                    .seen(connection.id.clone(), update.update_id)
                    .await?
            {
                continue;
            }
            if self
                .reply_to_notice(connection, update.update_id, &message)
                .await?
            {
                continue;
            }
            // The Bot records this operation ID with the message itself, including when
            // it steers an active turn. A crash before the receipt commits replays that turn.
            let operation = format!("telegram:{}:{}", connection.id, update.update_id)
                .parse()
                .map_err(|_| Error::Storage)?;
            let turn = self
                .host
                .send(&connection.bot, operation, &message.text, message.forwarded)
                .await
                .map_err(|_| Error::Unavailable)?;
            #[cfg(feature = "test-support")]
            self.telegram
                .checkpoints
                .pause(Boundary::BotCommitted)
                .await;
            self.store
                .accepted(connection.id.clone(), update.update_id, turn)
                .await?;
            wake.notify_one();
        }
        Ok(next)
    }
    async fn deliver(&self, connection: &Connection, wake: &Notify) {
        let mut next_typing = tokio::time::Instant::now();
        let mut notices = self.notices.clone();
        let mut check_notices = true;
        loop {
            if check_notices || notices.has_changed().unwrap_or(false) {
                check_notices = false;
                let active = notices
                    .borrow_and_update()
                    .iter()
                    .filter(|notice| notice.bot == connection.bot)
                    .cloned()
                    .collect::<Vec<_>>();
                if let Err(error) = self.flush_notices(connection, active).await {
                    check_notices = true;
                    let delay = match error {
                        Error::RateLimited(delay) => delay,
                        _ => Duration::from_millis(500),
                    };
                    tokio::time::sleep(delay).await;
                    continue;
                }
            }
            match self.flush(connection, &mut next_typing).await {
                Ok(false) => {
                    next_typing = tokio::time::Instant::now();
                    tokio::select! {
                        () = wake.notified() => check_notices = true,
                        changed = notices.changed() => {
                            if changed.is_err() {
                                return;
                            }
                            check_notices = true;
                        }
                    }
                }
                Err(Error::RateLimited(delay)) => tokio::time::sleep(delay).await,
                Ok(true) | Err(_) => tokio::time::sleep(Duration::from_millis(500)).await,
            }
        }
    }

    async fn flush(
        &self,
        connection: &Connection,
        next_typing: &mut tokio::time::Instant,
    ) -> Result<bool> {
        let mut waiting = false;
        for pending in self.store.pending(connection.id.clone()).await? {
            let turn = pending.turn;
            let parts = if let Some(parts) = pending.parts {
                parts
            } else {
                let text = if let Some(text) = pending.reply {
                    text
                } else {
                    let Some(reply) = self
                        .host
                        .settled_reply(&connection.bot, &turn)
                        .await
                        .map_err(|_| Error::Storage)?
                    else {
                        waiting = true;
                        continue;
                    };
                    reply.unwrap_or_default()
                };
                let parts = format::render(&text);
                #[cfg(feature = "test-support")]
                self.telegram
                    .checkpoints
                    .pause(Boundary::BeforeEnqueue)
                    .await;
                self.store
                    .enqueue(connection.id.clone(), turn.clone(), &parts)
                    .await?;
                #[cfg(feature = "test-support")]
                self.telegram.checkpoints.pause(Boundary::Enqueued).await;
                parts
            };
            let recipient = self
                .store
                .owner(connection.id.clone())
                .await?
                .ok_or(Error::Missing)?;
            for (index, part) in parts.iter().enumerate().skip(pending.next_part) {
                self.telegram
                    .send(
                        &connection.token,
                        messages::Outbound {
                            recipient,
                            text: &part.text,
                            entities: &part.entities,
                        },
                    )
                    .await?;
                #[cfg(feature = "test-support")]
                self.telegram.checkpoints.pause(Boundary::Sent(index)).await;
                self.store
                    .confirm(
                        connection.id.clone(),
                        turn.clone(),
                        index,
                        index + 1 == parts.len(),
                    )
                    .await?;
                #[cfg(feature = "test-support")]
                self.telegram
                    .checkpoints
                    .pause(Boundary::Confirmed(index))
                    .await;
            }
        }
        if waiting && tokio::time::Instant::now() >= *next_typing {
            let recipient = self
                .store
                .owner(connection.id.clone())
                .await?
                .ok_or(Error::Missing)?;
            *next_typing = tokio::time::Instant::now() + Duration::from_secs(4);
            // A failed indicator must never hold up a completed reply.
            if let Ok(Err(Error::RateLimited(delay))) = tokio::time::timeout(
                Duration::from_secs(1),
                self.telegram.typing(&connection.token, recipient),
            )
            .await
            {
                *next_typing = tokio::time::Instant::now() + delay;
            }
        }
        Ok(waiting)
    }
}

/// A Runtime snapshot needs only account identity and the time of pairing.
pub struct AccountPresence {
    pub id: String,
    pub bot: BotId,
    pub paired_at_ms: Option<i64>,
    pub pairing_expires_ms: Option<i64>,
}

pub async fn presence(
    sqlite: &SqliteStore,
) -> std::result::Result<Vec<AccountPresence>, sigo_store::StoreError> {
    sqlite.read_async(|db| {
        let mut query = db.prepare("SELECT id, bot_id, paired_at_ms, pairing_expires_ms FROM chatapp_accounts WHERE token_envelope IS NOT NULL ORDER BY id")?;
        Ok(query.query_map([], |row| Ok(AccountPresence { id: row.get(0)?, bot: sigo_store::row_id(row, 1)?, paired_at_ms: row.get(2)?, pairing_expires_ms: row.get(3)? }))?
            .collect::<rusqlite::Result<Vec<_>>>()?)
    }).await
}

pub fn schema_plan() -> SchemaPlan {
    SchemaPlan {
        namespace: "chat-apps",
        migrations: &[
            Migration {
                version: 1,
                name: "telegram_direct_chat",
                sql: include_str!("schema.sql"),
            },
            Migration {
                version: 2,
                name: "telegram_reply_parts",
                sql: include_str!("outbox.sql"),
            },
            Migration {
                version: 3,
                name: "telegram_decision_notices",
                sql: include_str!("notices.sql"),
            },
        ],
    }
}
