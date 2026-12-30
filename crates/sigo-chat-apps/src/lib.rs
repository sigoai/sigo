//! The Runtime owns the connections. Bots owns the turns.
//!
//! One core keeps accounts, pairing, admission, groups, threads and deliveries for every chat app
//! (ADR-0119). The module of a chat app has its connection, its API calls, its parsing and its
//! formatting, and `platform.rs` is where the two meet.

#[cfg(feature = "test-support")]
pub mod test_support;

mod account;
mod backoff;
mod error;
mod groups;
mod host;
mod http;
mod ids;
mod inbox;
mod lark;
pub mod migration;
mod moving;
mod notices;
mod reports;
pub use reports::{Notices, RoutineNotice};
mod outbox;
mod platform;
mod rpc;
mod schema;
mod store;
mod telegram;
mod working;

pub use account::App;
pub use error::Error;
pub use groups::Overheard;
pub use host::{
    Admission, Answer, ArrivedFile, Attached, DirectMessage, DirectReply, DirectSource,
    FailureCause, GroupAccess, GroupHost, GroupReply, GroupRequest, GroupTurn, Host,
    NothingArrived, Proposal, SkipReason, Skipped, TurnFailure, Withdrawn,
};
pub use lark::Lark;
pub use moving::Held;
pub use notices::{
    DecisionNotice, NoticeKind, NoticeSource, Question, QuestionKind, QuestionState,
};
pub use platform::Clients;
pub use schema::schema_plan;
pub use telegram::Telegram;

use account::{Account, ConnectionState, Status};
use error::Result;
use ids::MessageId;
use platform::{Credential, Platform, Setup, Verified};
use sigo_store::SqliteStore;
use sigo_types::{error::DomainError, id::BotId, time::Clock};
use std::{
    collections::HashMap,
    path::Path,
    sync::{Arc, Weak},
    time::Duration,
};
use store::{SavedAccount, Store};
use tokio::{
    sync::{Mutex, Notify, RwLock, RwLockReadGuard, watch},
    task::JoinHandle,
    time::Instant,
};
use tokio_util::{sync::CancellationToken, task::TaskTracker};

/// How long a worker that stops waits for the answer to a send.
const LAST_SEND: Duration = Duration::from_secs(2);

struct PairingLink {
    url: String,
    /// What the owner sends there, on a chat app whose link cannot carry it.
    code: Option<String>,
    expires_at_ms: i64,
}

pub struct Lifecycle {
    pub notices: watch::Receiver<Notices>,
    pub accounts_changed: watch::Receiver<()>,
    pub tracker: TaskTracker,
    pub stop: CancellationToken,
}

struct Worker {
    connection: Arc<Connection>,
    cancel: CancellationToken,
    task: JoinHandle<()>,
}

/// A running account: its saved row, opened with its credential.
struct Connection {
    id: String,
    bot: BotId,
    app: App,
    platform: Platform,
    /// The sealed credential. Work stops once the account has another one.
    sealed: String,
    /// When this computer began to work for the account.
    since_ms: i64,
    /// An event is stored for the Bot.
    stored: Notify,
    /// Something is there to deliver.
    wake: Notify,
    /// A turn has begun, of which something may have to show.
    began: Notify,
    /// Somebody pressed a button of a working card, or the chat app can be reached again.
    news: Notify,
    /// A reply can arrive before the report message ID has been recorded.
    reporting: Arc<Mutex<()>>,
    send_after: Mutex<Instant>,
    /// Held from a send until it is recorded, and while the Bot takes a message. A worker that stops
    /// lets those that began end, since one without its record is done again.
    sending: RwLock<()>,
}

/// A message that the chat app took. Keep it until that is recorded.
struct Delivered<'a> {
    id: MessageId,
    _sending: RwLockReadGuard<'a, ()>,
}

#[cfg(feature = "test-support")]
impl Connection {
    async fn pause(&self, boundary: test_support::Boundary) {
        self.platform.checkpoints().pause(boundary).await;
    }
}

struct Context {
    store: Store,
    groups: Mutex<()>,
    overheard: groups::Buffer,
    /// What the last check of each account found, as long as it is connected here.
    setups: std::sync::Mutex<HashMap<String, Setup>>,
    clients: Clients,
    clock: Arc<dyn Clock>,
    host: Arc<dyn Host>,
    notices: watch::Receiver<Notices>,
    accounts_changed: watch::Receiver<()>,
    /// Another account may have to take the notices now.
    moved: watch::Sender<()>,
    tracker: TaskTracker,
    stop: CancellationToken,
}

#[derive(Clone)]
pub struct ChatApps {
    context: Arc<Context>,
    workers: Arc<Mutex<HashMap<String, Worker>>>,
    /// The Bots whose accounts stand still for a move, each with what ends the wait for it.
    held: Arc<std::sync::Mutex<HashMap<BotId, CancellationToken>>>,
}

/// The same, without keeping it alive.
pub struct WeakChatApps {
    context: Weak<Context>,
    workers: Weak<Mutex<HashMap<String, Worker>>>,
    held: Weak<std::sync::Mutex<HashMap<BotId, CancellationToken>>>,
}

impl WeakChatApps {
    pub fn upgrade(&self) -> Option<ChatApps> {
        Some(ChatApps {
            context: self.context.upgrade()?,
            workers: self.workers.upgrade()?,
            held: self.held.upgrade()?,
        })
    }
}

impl ChatApps {
    pub fn downgrade(&self) -> WeakChatApps {
        WeakChatApps {
            context: Arc::downgrade(&self.context),
            workers: Arc::downgrade(&self.workers),
            held: Arc::downgrade(&self.held),
        }
    }

    pub async fn open(
        sqlite: SqliteStore,
        dir: &Path,
        environment: String,
        clients: Clients,
        clock: Arc<dyn Clock>,
        host: Arc<dyn Host>,
        lifecycle: Lifecycle,
    ) -> std::result::Result<Self, DomainError> {
        let store = Store::open(sqlite, dir, environment).await?;
        let context = Arc::new(Context {
            store,
            groups: Mutex::new(()),
            overheard: groups::Buffer::default(),
            setups: std::sync::Mutex::default(),
            clients,
            clock,
            host,
            notices: lifecycle.notices,
            accounts_changed: lifecycle.accounts_changed,
            moved: watch::channel(()).0,
            tracker: lifecycle.tracker,
            stop: lifecycle.stop,
        });
        let mut workers = HashMap::new();
        for saved in context.store.active(context.clock.now().0).await? {
            let connection = context.connect(saved, &workers)?;
            workers.insert(connection.id.clone(), context.start(connection));
        }
        Ok(Self {
            context,
            workers: Arc::new(Mutex::new(workers)),
            held: Arc::default(),
        })
    }

    /// Returns the connection that the worker had.
    async fn stop_worker(
        &self,
        workers: &mut HashMap<String, Worker>,
        id: &str,
    ) -> Result<Option<Arc<Connection>>> {
        let mut connection = None;
        if let Some(worker) = workers.remove(id) {
            worker.cancel.cancel();
            worker.task.await.map_err(|_| Error::Storage)?;
            connection = Some(worker.connection);
        }
        self.context.keep_setup(id, None);
        Ok(connection)
    }

    async fn connect(&self, bot: BotId, credential: Credential) -> Result<Account> {
        if !self.context.host.bot_exists(&bot).await? {
            return Err(Error::Missing);
        }
        if let Some((app, account)) = credential.names() {
            // A second connection of an app takes messages from the first.
            self.context
                .store
                .may_connect(bot.clone(), app, account)
                .await?;
        }
        let Verified {
            identity,
            secret,
            socket,
        } = credential.verify(&self.context.clients).await?;
        let connects = identity.app().connects_unpaired();
        let mut workers = self.workers.lock().await;
        let (mut account, saved) = self.context.store.save(bot, identity, secret).await?;
        self.stop_worker(&mut workers, &account.id).await?;
        if account.paired || connects {
            let connection = self.context.connect(saved, &workers)?;
            if let Some(socket) = socket {
                connection.platform.adopt(socket).await;
                let state = ConnectionState::Connected;
                self.context.set_state(&connection, state).await?;
                account.status = Status::of(connection.app, true, state, account.paired);
            }
            workers.insert(account.id.clone(), self.context.start(connection));
        }
        self.context.host.changed();
        Ok(account)
    }

    async fn use_here(&self, id: uuid::Uuid) -> Result<()> {
        let id = id.to_string();
        let mut workers = self.workers.lock().await;
        let saved = self.context.store.stopped(id.clone()).await?;
        let connection = self.context.connect(saved, &workers)?;
        if !self.context.host.bot_exists(&connection.bot).await? {
            return Err(Error::Missing);
        }
        self.stop_worker(&mut workers, &id).await?;
        if let Err(error) = connection.platform.take_over().await {
            if matches!(error, Error::Rejected) {
                self.context
                    .set_state(&connection, ConnectionState::Rejected)
                    .await?;
            }
            return Err(error);
        }
        self.context
            .set_state(&connection, ConnectionState::Connecting(None))
            .await?;
        if !self
            .context
            .store
            .expired(id.clone(), self.context.clock.now().0)
            .await?
        {
            workers.insert(id, self.context.start(connection));
        }
        Ok(())
    }

    async fn link(&self, id: uuid::Uuid) -> Result<PairingLink> {
        let id = id.to_string();
        let mut workers = self.workers.lock().await;
        let saved = self.context.store.unpaired(id.clone()).await?;
        let connection = self.context.connect(saved, &workers)?;
        let offer = connection.platform.pairing_offer()?;
        let expires_at_ms = self
            .context
            .store
            .offer_pairing(&connection, offer.code.hash(), self.context.clock.now().0)
            .await?;
        // The connection of an account that has one before it is paired serves every code.
        let connected = connection.app.connects_unpaired()
            && workers
                .get(&id)
                .is_some_and(|worker| !worker.task.is_finished());
        if !connected {
            self.stop_worker(&mut workers, &id).await?;
            workers.insert(id, self.context.start(connection));
        }
        self.context.host.changed();
        Ok(PairingLink {
            url: offer.url,
            code: offer.code.typed().map(str::to_owned),
            expires_at_ms,
        })
    }

    /// Reads the setup of an account again, if it is connected.
    async fn check_account_setup(&self, id: uuid::Uuid) -> Result<Account> {
        let id = id.to_string();
        let connection = {
            let workers = self.workers.lock().await;
            let running = workers.get(&id).filter(|worker| !worker.task.is_finished());
            running.map(|worker| Arc::clone(&worker.connection))
        };
        if let Some(connection) = connection {
            self.context.check_setup(&connection).await?;
        }
        self.context.store.account(id).await
    }

    async fn remove(&self, id: uuid::Uuid) -> Result<()> {
        let id = id.to_string();
        let mut workers = self.workers.lock().await;
        let connection = self.stop_worker(&mut workers, &id).await?;
        self.context.end_groups(&id).await?;
        if let Some(connection) = connection {
            // Nobody can change a card without the credential.
            self.context.settle_cards(&connection).await;
        }
        self.context.store.remove(id).await?;
        self.context.moved.send_replace(());
        self.context.host.changed();
        Ok(())
    }
}

impl Context {
    fn connect(
        &self,
        saved: SavedAccount,
        workers: &HashMap<String, Worker>,
    ) -> Result<Connection> {
        let app = saved.identity.app();
        let platform = Platform::open(&self.clients, &saved.identity, saved.credential)?;
        // All accounts of a Bot serialize recipient selection and delivery receipts.
        let reporting = workers
            .values()
            .find(|worker| worker.connection.bot == saved.bot)
            .map(|worker| Arc::clone(&worker.connection.reporting))
            .unwrap_or_default();
        Ok(Connection {
            id: saved.id,
            bot: saved.bot,
            app,
            platform,
            sealed: saved.sealed,
            since_ms: self.clock.now().0,
            stored: Notify::new(),
            wake: Notify::new(),
            began: Notify::new(),
            news: Notify::new(),
            send_after: Mutex::new(Instant::now()),
            reporting,
            sending: RwLock::new(()),
        })
    }

    fn setup(&self, account: &str) -> Option<Setup> {
        self.setups.lock().ok()?.get(account).cloned()
    }

    /// Whether this is other than before.
    fn keep_setup(&self, account: &str, setup: Option<Setup>) -> bool {
        let Ok(mut setups) = self.setups.lock() else {
            return false;
        };
        match setup {
            Some(setup) => {
                setups.insert(account.to_owned(), setup.clone()).as_ref() != Some(&setup)
            }
            None => setups.remove(account).is_some(),
        }
    }

    async fn check_setup(&self, connection: &Connection) -> Result<()> {
        let (setup, name) = connection
            .platform
            .check_setup()
            .await
            .ok_or(Error::Missing)?;
        // The account can be gone by now, or have another credential.
        self.store.current(connection).await?;
        let mut changed = self.keep_setup(&connection.id, Some(setup));
        if let Some(name) = name {
            self.store.rename_account(connection, name).await?;
            changed = true;
        }
        if changed {
            self.host.changed();
        }
        Ok(())
    }

    fn start(self: &Arc<Self>, connection: Connection) -> Worker {
        let connection = Arc::new(connection);
        let running = Arc::clone(&connection);
        let context = Arc::clone(self);
        let cancel = self.stop.child_token();
        let stop = cancel.clone();
        let lease = self.host.acquire_lease();
        let task = self.tracker.spawn(async move {
            let _lease = lease;
            let mut run = std::pin::pin!(context.run(&running));
            tokio::select! {
                biased;
                () = stop.cancelled() => {}
                () = &mut run => return,
            }
            // Whoever waits to write lets nobody else begin.
            tokio::select! {
                biased;
                _ = running.sending.write() => {}
                () = &mut run => {}
                () = tokio::time::sleep(LAST_SEND) => {}
            }
        });
        Worker {
            connection,
            cancel,
            task,
        }
    }

    async fn run(&self, connection: &Connection) {
        let result = tokio::select! {
            biased;
            result = self.watch_account(connection) => result,
            result = self.work(connection) => result,
            result = self.deliver(connection) => result,
            result = self.show_work(connection) => result,
            result = connection.platform.receive(self, connection) => result,
        };
        if matches!(result, Err(Error::Rejected)) {
            let _ = self.set_state(connection, ConnectionState::Rejected).await;
        }
        self.host.changed();
    }

    async fn watch_account(&self, connection: &Connection) -> Result<()> {
        let mut changed = self.accounts_changed.clone();
        loop {
            let deadline = self.store.current(connection).await?;
            tokio::select! {
                result = changed.changed() => if result.is_err() { return Ok(()); },
                () = self.wait_for_expiry(deadline) => {
                    if self.store.expire_pairing(connection, self.clock.now().0).await?
                        && !connection.app.connects_unpaired()
                    {
                        return Ok(());
                    }
                }
            }
        }
    }

    async fn wait_for_expiry(&self, deadline: Option<i64>) {
        let Some(deadline) = deadline else {
            return std::future::pending().await;
        };
        while self.clock.now().0 < deadline {
            tokio::time::sleep(Duration::from_secs(1)).await;
        }
    }

    /// Whether the Bot was deleted, which ends the connection for good. When that cannot be read, the
    /// connection goes on, and whoever asks finds out later.
    async fn is_gone(&self, bot: &BotId) -> bool {
        matches!(self.host.bot_exists(bot).await, Ok(false))
    }

    async fn set_state(&self, connection: &Connection, state: ConnectionState) -> Result<()> {
        self.store.state(connection, state).await?;
        self.moved.send_replace(());
        if state == ConnectionState::Connected {
            // What failed without a network can go now.
            connection.news.notify_waiters();
            connection.wake.notify_one();
            connection.stored.notify_one();
        }
        self.host.changed();
        Ok(())
    }
}

/// A Runtime snapshot needs only account identity and the time of pairing.
pub struct AccountPresence {
    pub id: String,
    pub bot: BotId,
    pub app: App,
    pub paired_at_ms: Option<i64>,
    pairing_expires_ms: Option<i64>,
    active: bool,
}

impl AccountPresence {
    /// Whether the account has a connection to keep, which takes a running Runtime.
    pub fn needs_connection(&self, now_ms: i64) -> bool {
        self.active
            && (self.app.connects_unpaired()
                || self.paired_at_ms.is_some()
                || self
                    .pairing_expires_ms
                    .is_some_and(|expiry| expiry > now_ms))
    }
}

pub async fn presence(
    sqlite: &SqliteStore,
) -> std::result::Result<Vec<AccountPresence>, sigo_store::StoreError> {
    sqlite.read_async(|db| {
        let mut query = db.prepare("SELECT id, bot_id, paired_at_ms, pairing_expires_ms, credential_envelope IS NOT NULL AND connection_state IN ('connecting', 'connected'), app FROM chatapp_accounts ORDER BY id")?;
        Ok(query.query_map([], |row| Ok(AccountPresence { id: row.get(0)?, bot: sigo_store::row_id(row, 1)?, paired_at_ms: row.get(2)?, pairing_expires_ms: row.get(3)?, active: row.get(4)?, app: App::read(row, 5)? }))?
            .collect::<rusqlite::Result<Vec<_>>>()?)
    }).await
}
