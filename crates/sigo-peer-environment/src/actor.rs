//! Single-owner actor loop and cache state machine for `PeerEnvironmentPool`.

use std::collections::{HashMap, VecDeque};
use std::sync::Arc;
use std::time::Duration;

use sigo_protocol::environment::v1::PeerEnvironmentTarget;
use tokio::sync::{mpsc, oneshot};
use tokio::task::JoinSet;

use crate::config::Config;
use crate::peer::{CachedRemotePeer, MAX_CACHED_PEERS, PeerLockKey, PeerScopeKey, PrepareOutcome};
use crate::ports::PeerIdentityPort;
use crate::prepare::run_prepare;

pub(crate) enum PoolCommand {
    Prepare {
        target: PeerEnvironmentTarget,
        timeout: Duration,
        reply: oneshot::Sender<PrepareOutcome>,
    },
    CacheGet {
        scope: PeerScopeKey,
        reply: oneshot::Sender<Option<Arc<CachedRemotePeer>>>,
    },
    CacheInsert {
        scope: PeerScopeKey,
        peer: Arc<CachedRemotePeer>,
        reply: oneshot::Sender<bool>,
    },
    CacheEvict {
        scope: PeerScopeKey,
        peer: Arc<CachedRemotePeer>,
    },
    /// Evicts `peer` when it no longer answers at all.
    CheckAlive {
        scope: PeerScopeKey,
        peer: Arc<CachedRemotePeer>,
    },
    PeerClosed {
        scope: PeerScopeKey,
        peer: Arc<CachedRemotePeer>,
    },
    Shutdown {
        reply: oneshot::Sender<()>,
    },
}

enum ActorTask {
    Prepared {
        key: PeerLockKey,
        outcome: PrepareOutcome,
    },
    Detached,
}

struct WaitEntry {
    target: PeerEnvironmentTarget,
    timeout: Duration,
    reply: oneshot::Sender<PrepareOutcome>,
}

impl WaitEntry {
    fn new(
        target: PeerEnvironmentTarget,
        timeout: Duration,
        reply: oneshot::Sender<PrepareOutcome>,
    ) -> Self {
        Self {
            target,
            timeout,
            reply,
        }
    }
}

struct InFlight {
    active: WaitEntry,
    waiting: VecDeque<WaitEntry>,
}

pub(crate) struct Actor {
    config: Config,
    identity: Arc<dyn PeerIdentityPort>,
    tx: mpsc::Sender<PoolCommand>,
    rx: mpsc::Receiver<PoolCommand>,
    peers: HashMap<PeerScopeKey, Arc<CachedRemotePeer>>,
    in_flight: HashMap<PeerLockKey, InFlight>,
    jobs: JoinSet<ActorTask>,
}

impl Actor {
    pub(crate) fn new(
        config: Config,
        identity: Arc<dyn PeerIdentityPort>,
        tx: mpsc::Sender<PoolCommand>,
        rx: mpsc::Receiver<PoolCommand>,
    ) -> Self {
        Self {
            config,
            identity,
            tx,
            rx,
            peers: HashMap::new(),
            in_flight: HashMap::new(),
            jobs: JoinSet::new(),
        }
    }

    pub(crate) async fn run(mut self) {
        loop {
            tokio::select! {
                biased;
                () = self.config.shutdown.cancelled() => {
                    self.shutdown().await;
                    break;
                }
                cmd = self.rx.recv() => match cmd {
                    Some(PoolCommand::Shutdown { reply }) => {
                        self.shutdown().await;
                        let _ = reply.send(());
                        break;
                    }
                    Some(cmd) => self.handle_command(cmd),
                    None => {
                        self.shutdown().await;
                        break;
                    }
                },
                Some(result) = self.jobs.join_next(), if !self.jobs.is_empty() => {
                    if let Ok(task) = result {
                        self.handle_task(task);
                    }
                }
            }
        }
    }

    fn handle_command(&mut self, cmd: PoolCommand) {
        match cmd {
            PoolCommand::Prepare {
                target,
                timeout,
                reply,
            } => {
                let Ok(environment) = target.environment_id.parse() else {
                    let _ = reply.send(PrepareOutcome::Error("failed"));
                    return;
                };
                let key: PeerLockKey = (target.service_origin.clone(), environment);
                let entry = WaitEntry::new(target.clone(), timeout, reply);
                if let Some(in_flight) = self.in_flight.get_mut(&key) {
                    in_flight.waiting.push_back(entry);
                    return;
                }
                self.spawn_prepare(key.clone(), target, timeout);
                self.in_flight.insert(
                    key,
                    InFlight {
                        active: entry,
                        waiting: VecDeque::new(),
                    },
                );
            }
            PoolCommand::CacheGet { scope, reply } => {
                let found = match self.peers.get(&scope) {
                    Some(peer) if !peer.is_closed() => Some(Arc::clone(peer)),
                    Some(_) => {
                        self.peers.remove(&scope);
                        None
                    }
                    None => None,
                };
                let _ = reply.send(found);
            }
            PoolCommand::CacheInsert { scope, peer, reply } => {
                if !self.peers.contains_key(&scope) && self.peers.len() >= MAX_CACHED_PEERS {
                    let _ = reply.send(false);
                    return;
                }
                self.peers.insert(scope.clone(), Arc::clone(&peer));
                let tx = self.tx.clone();
                let watch_peer = Arc::clone(&peer);
                let watch_scope = scope;
                self.jobs.spawn(async move {
                    watch_peer.session.closed().await;
                    watch_peer.mark_closed();
                    let _ = tx
                        .send(PoolCommand::PeerClosed {
                            scope: watch_scope,
                            peer: watch_peer,
                        })
                        .await;
                    ActorTask::Detached
                });
                let _ = reply.send(true);
            }
            PoolCommand::CacheEvict { scope, peer } => {
                peer.close("evicted");
                if let Some(existing) = self.peers.get(&scope)
                    && Arc::ptr_eq(existing, &peer)
                {
                    self.peers.remove(&scope);
                }
            }
            PoolCommand::CheckAlive { scope, peer } => {
                let tx = self.tx.clone();
                self.jobs.spawn(async move {
                    if !peer.answers().await {
                        let _ = tx.send(PoolCommand::CacheEvict { scope, peer }).await;
                    }
                    ActorTask::Detached
                });
            }
            PoolCommand::PeerClosed { scope, peer } => {
                peer.mark_closed();
                if let Some(existing) = self.peers.get(&scope)
                    && Arc::ptr_eq(existing, &peer)
                {
                    self.peers.remove(&scope);
                }
            }
            PoolCommand::Shutdown { reply } => {
                let _ = reply.send(());
            }
        }
    }

    fn spawn_prepare(
        &mut self,
        key: PeerLockKey,
        target: PeerEnvironmentTarget,
        timeout: Duration,
    ) {
        let config = self.config.clone();
        let identity = Arc::clone(&self.identity);
        let tx = self.tx.clone();
        self.jobs.spawn(async move {
            let outcome = run_prepare(config, identity, tx, key.clone(), target, timeout).await;
            ActorTask::Prepared { key, outcome }
        });
    }

    fn handle_task(&mut self, task: ActorTask) {
        match task {
            ActorTask::Prepared { key, outcome } => {
                let Some(in_flight) = self.in_flight.remove(&key) else {
                    return;
                };
                let InFlight {
                    active,
                    mut waiting,
                } = in_flight;
                let _ = active.reply.send(outcome);
                if let Some(next) = waiting.pop_front() {
                    let (target, timeout) = (next.target.clone(), next.timeout);
                    self.spawn_prepare(key.clone(), target, timeout);
                    self.in_flight.insert(
                        key,
                        InFlight {
                            active: next,
                            waiting,
                        },
                    );
                }
            }
            ActorTask::Detached => {}
        }
    }

    async fn shutdown(&mut self) {
        let peers = std::mem::take(&mut self.peers);
        for peer in peers.values() {
            peer.close("daemon shutting down");
        }
        self.in_flight.clear();
        self.jobs.abort_all();
        while self.jobs.join_next().await.is_some() {}
    }
}
