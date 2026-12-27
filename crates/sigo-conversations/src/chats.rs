//! The Chat views that are open (ADR-0102): everybody who watches a terminal shares one reader, which looks when
//! something changed and sleeps otherwise.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use crate::ChatTerminal;
use sigo_platform::fs_watch::{
    FsEvent, FsEventSink, FsWatch, FsWatcherBackend as _, SystemFsWatcher, WatchScope,
};
use tokio::sync::{Notify, mpsc, watch};
use tokio::time::sleep;
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

use crate::adapter::{AdapterPaths, TerminalFacts};
use crate::lists::Lists;
use crate::ports::{AccessPort, CallerContextPort, InboxPort, TerminalPort};
use crate::query::Queries;
use crate::session::{Host, Late, Sends, Session};
use crate::updates::Snapshot;

/// Changes that come together are one look.
const TOGETHER: Duration = Duration::from_millis(30);
/// How long to wait before asking a core for reports again that stopped sending them.
const ASK_AGAIN: Duration = Duration::from_secs(5);
/// The terminals whose sent messages are kept while nobody watches.
const MOST_LEFT: usize = 64;

/// The Chat state of every terminal on this computer.
#[derive(Clone)]
pub struct Chats {
    pub(crate) host: Arc<Host>,
    pub(crate) inbox: Arc<dyn InboxPort>,
    pub(crate) access: Arc<dyn AccessPort>,
    pub(crate) context: Arc<dyn CallerContextPort>,
    open: Arc<Mutex<Open>>,
    tasks: TaskTracker,
    stops: CancellationToken,
}

type Shown = Option<Arc<Snapshot>>;
/// The core and the terminal.
type Address = (sigo_types::id::CoreId, sigo_types::id::TerminalId);

pub(crate) struct Chat {
    terminal: ChatTerminal,
    /// Held during an action, so nobody sees a state from the middle of it.
    session: tokio::sync::Mutex<Session>,
    shown: watch::Sender<Shown>,
    wake: Arc<Notify>,
    /// The Chat views with rows: its receivers are the open ones, its value counts all that were opened.
    views: watch::Sender<u64>,
}

#[derive(Default)]
struct Open {
    chats: HashMap<Address, Arc<Chat>>,
    /// What was sent to terminals that nobody watches now.
    left: HashMap<Address, Sends>,
}

/// Keeps the reader of a terminal running.
pub(crate) struct Lease {
    chat: Arc<Chat>,
    pub(crate) shown: watch::Receiver<Shown>,
}

/// A device that watches a terminal.
pub(crate) struct View {
    pub(crate) shown: watch::Receiver<Shown>,
    /// None for one that only wants the status, as the Inbox does.
    _with_rows: Option<watch::Receiver<u64>>,
}

/// When one of these changes, the agent's commands and skills may be others: a view was opened, another agent or folder,
/// and a turn began or ended.
#[derive(PartialEq, Eq)]
struct ListedFor {
    opened: u64,
    agent: Option<String>,
    folder: PathBuf,
    working: bool,
}

impl Lease {
    /// Reads or acts on the terminal, then shows the result to everybody.
    pub(crate) async fn with<T>(&self, act: impl AsyncFnOnce(&mut Session) -> T) -> T {
        let mut session = self.chat.session.lock().await;
        let result = act(&mut session).await;
        self.chat.publish(&session);
        drop(session);
        self.chat.wake.notify_one();
        result
    }
}

impl Chat {
    fn publish(&self, session: &Session) {
        let now = session.snapshot();
        self.shown.send_if_modified(|shown| {
            let same = shown.as_deref() == Some(&now);
            if !same {
                *shown = Some(Arc::new(now));
            }
            !same
        });
    }
}

impl Chats {
    /// The Host daemon cancels `stops` and then waits for `tasks` when it ends.
    pub fn new(
        port: Arc<dyn TerminalPort>,
        inbox: Arc<dyn InboxPort>,
        access: Arc<dyn AccessPort>,
        context: Arc<dyn CallerContextPort>,
        paths: AdapterPaths,
        tasks: TaskTracker,
        stops: CancellationToken,
    ) -> Self {
        Self {
            host: Arc::new(Host {
                port,
                paths,
                queries: Queries::new(tasks.clone(), stops.clone()),
                lists: Lists::new(tasks.clone(), stops.clone()),
                readers: crate::worker::Readers::new(tasks.clone(), stops.clone()),
            }),
            inbox,
            access,
            context,
            open: Arc::default(),
            tasks,
            stops,
        }
    }

    pub(crate) fn lease(&self, terminal: &ChatTerminal) -> Lease {
        let key = (terminal.core_id.clone(), terminal.terminal_id.clone());
        let mut open = self.open.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(chat) = open.chats.get(&key) {
            return Lease {
                shown: chat.shown.subscribe(),
                chat: Arc::clone(chat),
            };
        }
        let sends = open.left.remove(&key).unwrap_or_default();
        let (shown, receiver) = watch::channel(None);
        let chat = Arc::new(Chat {
            terminal: terminal.clone(),
            session: tokio::sync::Mutex::new(Session::new(
                Arc::clone(&self.host),
                terminal.clone(),
                sends,
            )),
            shown,
            wake: Arc::default(),
            views: watch::Sender::new(0),
        });
        open.chats.insert(key.clone(), Arc::clone(&chat));
        drop(open);
        self.tasks.spawn(self.clone().read(key, Arc::clone(&chat)));
        Lease {
            chat,
            shown: receiver,
        }
    }

    pub(crate) fn view(&self, terminal: &ChatTerminal, rows: u32) -> View {
        let Lease { chat, shown } = self.lease(terminal);
        let with_rows = (rows > 0).then(|| {
            let open = chat.views.subscribe();
            chat.views.send_modify(|opened| *opened += 1);
            chat.wake.notify_one();
            open
        });
        View {
            shown,
            _with_rows: with_rows,
        }
    }

    /// Reads the list of commands and skills ahead, so that it is there when somebody types `/`.
    fn read_list_ahead(&self, chat: &Chat, facts: &TerminalFacts, last: &mut Option<ListedFor>) {
        if chat.views.receiver_count() == 0 {
            return;
        }
        let now = Some(ListedFor {
            opened: *chat.views.borrow(),
            agent: facts.app.clone(),
            folder: facts.cwd.clone(),
            working: facts.working(),
        });
        if *last == now {
            return;
        }
        *last = now;
        let (host, facts) = (Arc::clone(&self.host), facts.clone());
        self.tasks.spawn(async move {
            let _ = host.commands_of(facts).await;
        });
    }

    /// Forgets a terminal that nobody watches. A lease is taken under the same lock.
    fn leave(&self, key: &Address, chat: &Chat) -> bool {
        let mut open = self.open.lock().unwrap_or_else(PoisonError::into_inner);
        if chat.shown.receiver_count() > 0 {
            return false;
        }
        open.chats.remove(key);
        // Free, because an action holds a lease.
        if let Ok(mut session) = chat.session.try_lock() {
            let sends = session.take_sends();
            if !sends.is_empty() {
                if open.left.len() >= MOST_LEFT {
                    open.left.clear();
                }
                open.left.insert(key.clone(), sends);
            }
        }
        true
    }

    /// Looks whenever something changed, for as long as anybody watches.
    async fn read(self, key: Address, chat: Arc<Chat>) {
        // A burst of completed reads waits outside the session lock. Closing the reader
        // releases blocked senders, and only an enqueued result wakes the reader.
        let (done, mut late) = mpsc::channel::<Late>(8);
        let mut files = Files::default();
        let mut listed_for = None;
        let mut reports = self.host.port.changes(&chat.terminal).await;
        let mut reporting = true;
        loop {
            let (again, work, waits) = {
                let mut session = chat.session.lock().await;
                while let Ok(late) = late.try_recv() {
                    session.take_late(late);
                }
                session.refresh().await;
                session.apply_waiting().await;
                chat.publish(&session);
                files.follow(session.watched(), &chat.wake);
                self.read_list_ahead(&chat, session.facts(), &mut listed_for);
                (
                    session.look_again(),
                    session.take_work(),
                    session.has_waiting(),
                )
            };
            for work in work {
                let (done, host, wake) =
                    (done.clone(), Arc::clone(&self.host), Arc::clone(&chat.wake));
                self.tasks.spawn(async move {
                    let readers = host.readers.clone();
                    let result = readers
                        .read(move |stops| work.run(&host.paths, stops))
                        .await;
                    // The reader is gone when nobody watches any more.
                    if let Some(late) = result
                        && done.send(late).await.is_ok()
                    {
                        wake.notify_one();
                    }
                });
            }
            let timer = async {
                match again {
                    Some(after) => sleep(after).await,
                    None => std::future::pending().await,
                }
            };
            tokio::select! {
                () = self.stops.cancelled() => return,
                // A change that waits for the turn to end is still made when nobody watches.
                () = chat.shown.closed(), if !waits => {
                    if self.leave(&key, &chat) {
                        return;
                    }
                }
                () = chat.wake.notified() => {}
                report = reports.recv(), if reporting => reporting = report.is_some(),
                () = sleep(ASK_AGAIN), if !reporting => {
                    reports = self.host.port.changes(&chat.terminal).await;
                    reporting = true;
                }
                () = timer => {}
            }
            sleep(TOGETHER).await;
            while reports.try_recv().is_ok() {}
            // What woke it during the pause is part of this look.
            tokio::select! {
                biased;
                () = chat.wake.notified() => {}
                () = std::future::ready(()) => {}
            }
        }
    }
}

/// Reports from the system about files that say something about the conversation.
#[derive(Default)]
struct Files {
    of: Vec<PathBuf>,
    watches: Vec<FsWatch>,
}

impl Files {
    fn follow(&mut self, paths: &[PathBuf], wake: &Arc<Notify>) {
        if self.of == paths {
            return;
        }
        self.of = paths.to_vec();
        self.watches = paths.iter().filter_map(|path| follow(path, wake)).collect();
    }
}

/// A folder is watched itself, a file through its folder. Without a watch the look once a second still finds changes.
fn follow(path: &Path, wake: &Arc<Notify>) -> Option<FsWatch> {
    let (root, path) = match path.canonicalize() {
        Ok(path) if path.is_dir() => (path.clone(), path),
        _ => {
            let folder = path.parent()?.canonicalize().ok()?;
            (folder.clone(), folder.join(path.file_name()?))
        }
    };
    let wake = Arc::clone(wake);
    let sink: FsEventSink = Arc::new(move |event| {
        let counts = match &event {
            FsEvent::Changed { path: changed, .. } => changed.starts_with(&path),
            FsEvent::Overflow => true,
        };
        if counts {
            wake.notify_one();
        }
    });
    let scope = WatchScope {
        root,
        excluded: Vec::new(),
    };
    SystemFsWatcher.watch(&scope, sink).ok()
}
