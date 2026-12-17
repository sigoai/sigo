//! Single-owner `CoreConnectionPool` actor for `herdr-core` control and terminal sessions
//! (ADR-0082 section 4). Owns connections and heartbeat monitors; no async lock is held across
//! `CoreSession::connect().await`.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::slice;
use std::sync::Arc;
use std::time::Instant;

use herdr_client::handoff::{CoreConnectionHandoff, CoreHandoffMetadata};
use herdr_client::session::{CoreSession, CoreSessionOptions, HeartbeatOutcome};
#[cfg(unix)]
use sigo_platform::fd::InheritableFd;
use sigo_types::time::{Clock, SystemClock};
#[cfg(unix)]
use std::os::fd::OwnedFd;
use tokio::sync::{broadcast, mpsc, oneshot};
use tokio::task::AbortHandle;
use tokio_util::task::TaskTracker;

use crate::config::{CoreHostPort, core_session_timing};
use crate::events::{CoreStreamEvent, parse_core_id};
use crate::handoff::{HandoffCore, HandoffCredit};

#[cfg(unix)]
pub(crate) struct ExportedTerminalCores {
    pub cores: Vec<HandoffCore>,
    pub fds: Vec<InheritableFd>,
    pub ids: HashSet<String>,
}

pub(crate) struct CoreConnectionEntry {
    pub socket_path: PathBuf,
    pub session: CoreSession,
}

enum Command {
    LiveControl {
        reply: oneshot::Sender<Vec<(String, PathBuf, CoreSession)>>,
    },
    FindControl {
        core_id: String,
        reply: oneshot::Sender<Option<(PathBuf, CoreSession)>>,
    },
    TerminalSession {
        core_id: String,
        socket_path: PathBuf,
        reply: oneshot::Sender<Option<CoreSession>>,
    },
    InsertTerminal {
        core_id: String,
        socket_path: PathBuf,
        session: CoreSession,
        reply: oneshot::Sender<()>,
    },
    #[cfg(unix)]
    ExportTerminal {
        reply: oneshot::Sender<ExportedTerminalCores>,
    },
    CloseAll {
        reply: oneshot::Sender<()>,
    },
}

/// Handle to the single-owner core connection pool actor.
#[derive(Clone)]
pub(crate) struct CoreConnectionPool {
    tx: mpsc::Sender<Command>,
}

impl CoreConnectionPool {
    pub(crate) fn spawn(
        port: Arc<dyn CoreHostPort>,
        tasks: TaskTracker,
        events: broadcast::Sender<CoreStreamEvent>,
    ) -> Self {
        let (tx, rx) = mpsc::channel(32);
        let actor = CorePoolActor {
            port,
            tasks,
            events,
            control: HashMap::new(),
            terminal: HashMap::new(),
            heartbeats: tokio::task::JoinSet::new(),
            heartbeat_aborts: HashMap::new(),
        };
        actor.spawn_runner(rx);
        Self { tx }
    }

    async fn request<T>(&self, command: Command, rx: oneshot::Receiver<T>) -> Option<T> {
        self.tx.send(command).await.ok()?;
        rx.await.ok()
    }

    pub(crate) async fn live_control(&self) -> Vec<(String, PathBuf, CoreSession)> {
        let (reply, rx) = oneshot::channel();
        self.request(Command::LiveControl { reply }, rx)
            .await
            .unwrap_or_default()
    }

    pub(crate) async fn find_control(&self, core_id: &str) -> Option<(PathBuf, CoreSession)> {
        let (reply, rx) = oneshot::channel();
        self.request(
            Command::FindControl {
                core_id: core_id.to_owned(),
                reply,
            },
            rx,
        )
        .await
        .flatten()
    }

    pub(crate) async fn terminal_session(
        &self,
        core_id: &str,
        socket_path: &Path,
    ) -> Option<CoreSession> {
        let (reply, rx) = oneshot::channel();
        self.request(
            Command::TerminalSession {
                core_id: core_id.to_owned(),
                socket_path: socket_path.to_path_buf(),
                reply,
            },
            rx,
        )
        .await
        .flatten()
    }

    pub(crate) async fn insert_terminal(
        &self,
        core_id: String,
        socket_path: PathBuf,
        session: CoreSession,
    ) {
        let (reply, rx) = oneshot::channel();
        let _ = self
            .request(
                Command::InsertTerminal {
                    core_id,
                    socket_path,
                    session,
                    reply,
                },
                rx,
            )
            .await;
    }

    #[cfg(unix)]
    pub(crate) async fn export_terminal(&self) -> ExportedTerminalCores {
        let (reply, rx) = oneshot::channel();
        self.request(Command::ExportTerminal { reply }, rx)
            .await
            .unwrap_or(ExportedTerminalCores {
                cores: Vec::new(),
                fds: Vec::new(),
                ids: HashSet::new(),
            })
    }

    /// Closes every owned session and stops the actor loop.
    pub(crate) async fn close_all(&self) {
        let (reply, rx) = oneshot::channel();
        let _ = self.request(Command::CloseAll { reply }, rx).await;
    }
}

struct CorePoolActor {
    port: Arc<dyn CoreHostPort>,
    tasks: TaskTracker,
    events: broadcast::Sender<CoreStreamEvent>,
    control: HashMap<String, CoreConnectionEntry>,
    terminal: HashMap<String, CoreConnectionEntry>,
    heartbeats: tokio::task::JoinSet<()>,
    heartbeat_aborts: HashMap<String, AbortHandle>,
}

impl CorePoolActor {
    fn spawn_runner(self, mut rx: mpsc::Receiver<Command>) {
        let tasks = self.tasks.clone();
        tasks.spawn(async move {
            let mut actor = self;
            loop {
                tokio::select! {
                    command = rx.recv() => {
                        match command {
                            Some(command) => {
                                if actor.handle(command).await {
                                    break;
                                }
                            }
                            None => break,
                        }
                    }
                    Some(_) = actor.heartbeats.join_next(), if !actor.heartbeats.is_empty() => {}
                }
            }
        });
    }

    async fn handle(&mut self, command: Command) -> bool {
        match command {
            Command::LiveControl { reply } => {
                let live = self.refresh_control().await;
                let _ = reply.send(live);
                false
            }
            Command::FindControl { core_id, reply } => {
                let found = self.find_control(&core_id).await;
                let _ = reply.send(found);
                false
            }
            Command::TerminalSession {
                core_id,
                socket_path,
                reply,
            } => {
                let session = self.terminal_session(&core_id, &socket_path).await;
                let _ = reply.send(session);
                false
            }
            Command::InsertTerminal {
                core_id,
                socket_path,
                session,
                reply,
            } => {
                self.terminal.insert(
                    core_id,
                    CoreConnectionEntry {
                        socket_path,
                        session,
                    },
                );
                let _ = reply.send(());
                false
            }
            #[cfg(unix)]
            Command::ExportTerminal { reply } => {
                let exported = self.export_terminal().await;
                let _ = reply.send(exported);
                false
            }
            Command::CloseAll { reply } => {
                self.close_all();
                let _ = reply.send(());
                true
            }
        }
    }

    fn remove_heartbeat(&mut self, core_id: &str) {
        if let Some(handle) = self.heartbeat_aborts.remove(core_id) {
            handle.abort();
        }
    }

    fn spawn_heartbeat(&mut self, core_id: String, socket: PathBuf, session: &CoreSession) {
        let port = Arc::clone(&self.port);
        let events = self.events.clone();
        let mut hb_rx = session.subscribe_heartbeats();
        let mut power_rx = port.subscribe_power();
        let session = session.clone();
        let core_id_for_task = core_id.clone();
        let handle = self.heartbeats.spawn(async move {
            let mut last_suspended = power_rx.borrow().suspended;
            loop {
                if !session.is_open() {
                    break;
                }
                tokio::select! {
                    changed = power_rx.changed() => {
                        if changed.is_err() {
                            break;
                        }
                        let suspended = power_rx.borrow().suspended;
                        if suspended != last_suspended {
                            last_suspended = suspended;
                            if suspended {
                                session.pause_heartbeat();
                            } else {
                                let _ = session.resume_heartbeat(true).await;
                            }
                        }
                    }
                    ev = hb_rx.recv() => {
                        match ev {
                            Ok(hb) => {
                                let elapsed = hb.duration.as_millis().min(u128::from(u32::MAX)) as u32;
                                match hb.outcome {
                                    HeartbeatOutcome::Ok => {}
                                    HeartbeatOutcome::IdentityChanged => {
                                        if !port.is_suspended() {
                                            port.log_unreachable(
                                                slice::from_ref(&socket),
                                                "identity",
                                                "identity_changed",
                                                Some(elapsed),
                                            );
                                        }
                                        port.notify_core_lost("identity", "identity_changed");
                                        if let Some(id) = parse_core_id(&core_id_for_task) {
                                            let _ = events.send(CoreStreamEvent::CoreLost {
                                                core_id: id,
                                                stage: "identity".to_owned(),
                                                code: "identity_changed".to_owned(),
                                                at: SystemClock.now(),
                                            });
                                        }
                                        break;
                                    }
                                    HeartbeatOutcome::Failed(code) => {
                                        let code_str = format!("{code:?}").to_lowercase();
                                        if !port.is_suspended() {
                                            port.log_unreachable(
                                                slice::from_ref(&socket),
                                                "heartbeat",
                                                &code_str,
                                                Some(elapsed),
                                            );
                                        }
                                        port.notify_core_lost("heartbeat", &code_str);
                                        if let Some(id) = parse_core_id(&core_id_for_task) {
                                            let _ = events.send(CoreStreamEvent::CoreLost {
                                                core_id: id,
                                                stage: "heartbeat".to_owned(),
                                                code: code_str,
                                                at: SystemClock.now(),
                                            });
                                        }
                                        break;
                                    }
                                }
                            }
                            Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                            Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {}
                        }
                    }
                }
            }
        });
        self.heartbeat_aborts.insert(core_id, handle);
    }

    async fn refresh_control(&mut self) -> Vec<(String, PathBuf, CoreSession)> {
        let sockets = self.port.resolved_sockets();
        let keys_to_drop: Vec<String> = self
            .control
            .iter()
            .filter(|(_, entry)| !entry.session.is_open() || !sockets.contains(&entry.socket_path))
            .map(|(k, _)| k.clone())
            .collect();
        for key in keys_to_drop {
            self.remove_heartbeat(&key);
            if let Some(entry) = self.control.remove(&key)
                && entry.session.is_open()
            {
                entry.session.close("core selection changed");
            }
        }

        let started = Instant::now();
        let mut any_failed = false;
        for socket in &sockets {
            let already = self
                .control
                .values()
                .any(|entry| &entry.socket_path == socket && entry.session.is_open());
            if already {
                continue;
            }
            let (idle_heartbeat, probe_timeout) = core_session_timing();
            let opts = CoreSessionOptions {
                framed: true,
                idle_heartbeat: Some(idle_heartbeat),
                probe_timeout,
                ..Default::default()
            };
            match CoreSession::connect(socket, opts).await {
                Ok(session) => {
                    let core_id = session.core_id().to_owned();
                    if self.port.is_suspended() {
                        session.pause_heartbeat();
                    }
                    if let Some(old) = self.control.remove(&core_id) {
                        old.session.close("duplicate core connection");
                    }
                    self.remove_heartbeat(&core_id);
                    self.spawn_heartbeat(core_id.clone(), socket.clone(), &session);
                    if let Some(id) = parse_core_id(&core_id) {
                        let _ = self.events.send(CoreStreamEvent::CoreConnected {
                            core_id: id,
                            socket_path: socket.clone(),
                            at: SystemClock.now(),
                        });
                    }
                    self.control.insert(
                        core_id,
                        CoreConnectionEntry {
                            socket_path: socket.clone(),
                            session,
                        },
                    );
                }
                Err(_) => {
                    any_failed = true;
                }
            }
        }

        let live: Vec<(String, PathBuf, CoreSession)> = self
            .control
            .iter()
            .map(|(id, entry)| (id.clone(), entry.socket_path.clone(), entry.session.clone()))
            .collect();

        if !live.is_empty() {
            let live_sockets: Vec<PathBuf> = live.iter().map(|(_, p, _)| p.clone()).collect();
            self.port.log_connected(&live_sockets);
        } else if (any_failed || sockets.is_empty()) && !self.port.is_suspended() {
            let elapsed = started.elapsed().as_millis().min(u128::from(u32::MAX)) as u32;
            self.port.log_unreachable(
                &sockets,
                "connect",
                if sockets.is_empty() {
                    "no_socket"
                } else {
                    "connect_failed"
                },
                Some(elapsed),
            );
        }
        live
    }

    async fn find_control(&mut self, core_id: &str) -> Option<(PathBuf, CoreSession)> {
        if let Some(entry) = self.control.get(core_id)
            && entry.session.is_open()
        {
            return Some((entry.socket_path.clone(), entry.session.clone()));
        }
        let cores = self.refresh_control().await;
        cores
            .into_iter()
            .find(|(id, _, _)| id == core_id)
            .map(|(_, path, session)| (path, session))
    }

    async fn terminal_session(&mut self, core_id: &str, socket_path: &Path) -> Option<CoreSession> {
        if let Some(entry) = self.terminal.get(core_id)
            && entry.session.is_open()
            && entry.socket_path == socket_path
        {
            return Some(entry.session.clone());
        }
        let opts = CoreSessionOptions {
            framed: true,
            idle_heartbeat: None,
            ..Default::default()
        };
        let session = CoreSession::connect(socket_path, opts).await.ok()?;
        if let Some(existing) = self.terminal.get(core_id)
            && existing.session.is_open()
            && existing.socket_path == socket_path
        {
            session.close("duplicate terminal session");
            return Some(existing.session.clone());
        }
        self.terminal.insert(
            core_id.to_owned(),
            CoreConnectionEntry {
                socket_path: socket_path.to_path_buf(),
                session: session.clone(),
            },
        );
        Some(session)
    }

    #[cfg(unix)]
    async fn export_terminal(&mut self) -> ExportedTerminalCores {
        let sessions: Vec<(String, CoreConnectionEntry)> = self.terminal.drain().collect();
        let mut cores = Vec::new();
        let mut fds = Vec::new();
        let mut ids = HashSet::new();
        for (core_id, entry) in sessions {
            let Ok(exported) = entry.session.export_handoff().await else {
                continue;
            };
            let (fd, meta) = exported.into_fd_and_metadata();
            let Ok(fd) = InheritableFd::duplicate(&fd) else {
                continue;
            };
            ids.insert(core_id);
            cores.push(handoff_core_from_metadata(meta, fd.number().cast_signed()));
            fds.push(fd);
        }
        ExportedTerminalCores { cores, fds, ids }
    }

    #[cfg(not(unix))]
    async fn export_terminal(&mut self) -> ExportedTerminalCores {
        ExportedTerminalCores {
            cores: Vec::new(),
            fds: Vec::new(),
            ids: HashSet::new(),
        }
    }

    fn close_all(&mut self) {
        let aborts: Vec<AbortHandle> = self.heartbeat_aborts.drain().map(|(_, h)| h).collect();
        for handle in aborts {
            handle.abort();
        }
        for (_, entry) in self.terminal.drain() {
            entry.session.close("daemon shutting down");
        }
        for (_, entry) in self.control.drain() {
            entry.session.close("daemon shutting down");
        }
        self.heartbeats.abort_all();
    }
}

fn handoff_core_from_metadata(meta: CoreHandoffMetadata, fd: i32) -> HandoffCore {
    HandoffCore {
        socket_path: meta.socket_path.to_string_lossy().into_owned(),
        core_id: meta.core_id,
        has_core_name: meta.core_name.is_some(),
        core_name: meta.core_name.unwrap_or_default(),
        has_core_version: meta.core_version.is_some(),
        core_version: meta.core_version.unwrap_or_default(),
        framed: meta.framed,
        size_control: meta.size_control,
        features: meta.features,
        methods: meta.methods,
        next_rpc_id: meta.next_rpc_id,
        unparsed_inbound: meta.unparsed_inbound,
        outstanding_credit: meta
            .outstanding_credit
            .into_iter()
            .map(|(channel, owed_bytes)| HandoffCredit {
                channel,
                owed_bytes,
            })
            .collect(),
        fd,
    }
}

/// Builds a `CoreSessionOptions` for control connections during handoff adoption.
pub(crate) fn handoff_session_options(framed: bool) -> CoreSessionOptions {
    CoreSessionOptions {
        framed,
        idle_heartbeat: None,
        ..Default::default()
    }
}

/// Reconstructs the handoff metadata owned by a [`HandoffCore`] row.
pub(crate) fn handoff_metadata(core: &HandoffCore) -> CoreHandoffMetadata {
    let mut outstanding_credit = std::collections::BTreeMap::new();
    for credit in &core.outstanding_credit {
        outstanding_credit.insert(credit.channel, credit.owed_bytes);
    }
    CoreHandoffMetadata {
        socket_path: PathBuf::from(&core.socket_path),
        core_id: core.core_id.clone(),
        core_name: core.has_core_name.then(|| core.core_name.clone()),
        core_version: core.has_core_version.then(|| core.core_version.clone()),
        framed: core.framed,
        size_control: core.size_control,
        features: core.features.clone(),
        methods: core.methods.clone(),
        next_rpc_id: core.next_rpc_id,
        unparsed_inbound: core.unparsed_inbound.clone(),
        outstanding_credit,
    }
}

/// Rehydrates a `CoreConnectionHandoff` from an adopted file descriptor and metadata.
pub(crate) fn core_handoff_from_fd(
    fd: OwnedFd,
    metadata: CoreHandoffMetadata,
) -> CoreConnectionHandoff {
    CoreConnectionHandoff::from_fd_and_metadata(fd, metadata)
}
