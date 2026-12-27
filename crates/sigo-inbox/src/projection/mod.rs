//! Live `herdr-core` event-driven agent projection and owner-scope `AgentService` RPC handlers.
//!
//! Subscribes to the shared core event feed with zero steady-state polling, backfills missing event
//! fields via `terminal.get` with stale-overwrite and tombstone guards, coalesces local agent
//! completion cache writes (`cli-cache/local-agents.json`), and serves Agent/Inbox projections.

mod agent_rpc;
mod feed;
mod fresh;

#[cfg(test)]
use sigo_types::id::TerminalId;
use sigo_types::id::{CoreId, EnvironmentId};
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex as StdMutex, RwLock as StdRwLock};
use std::time::Duration;
use tokio_util::sync::CancellationToken;

use herdr_client::types::{MachineState, MachineView, Terminal as CoreTerminal};
use sigo_types::sync::{MutexExt, RwLockExt};
use tokio::sync::{Mutex, Notify, broadcast, watch};

use crate::cache::CachedLocalAgent;
use crate::config::{Config, InboxEvent};
use crate::inbox::{
    CoreMachineInfo, CoreTerminals, HeldTerminal, ProjectedInbox, project_lent_inbox,
};
use crate::ports::TerminalCorePort;

pub use self::agent_rpc::AgentRpcService;
pub use self::agent_rpc::{
    ANSWER_KEY_PAUSE_MS, MAX_AGENT_WAIT_MS, MAX_QUICK_REPLY_TEXT, QUICK_REPLY_KEYS,
    QUICK_REPLY_MAX_KEYS, QUICK_REPLY_SEQUENCE_KEYS, is_valid_quick_reply_key,
    is_valid_quick_reply_keys, is_valid_quick_reply_text,
};
pub use self::agent_rpc::{AgentEvent, AgentReplyResult, AgentStopResult};

const CACHE_COALESCE_DELAY: Duration = Duration::from_millis(50);

struct TrackedTerminal {
    terminal: CoreTerminal,
    seq: u64,
}

/// Reason a shared core document was invalidated on the `events.subscribe` stream.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DocInvalidationReason {
    Event,
    Missed,
    Reconnect,
}

/// Origin of an Agent projection publication (SIGO-261): initial/reconnect/missed snapshots
/// establish known history that must never be pushed as new alerts, while live `Event` updates
/// represent new transitions eligible for push delivery.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ProjectionOrigin {
    Snapshot,
    Missed,
    Event,
}

type PublishListener = Arc<dyn Fn(&ProjectedInbox, ProjectionOrigin) + Send + Sync>;

/// Document invalidation event fanned out from the shared per-core `events.subscribe` stream.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DocInvalidatedEvent {
    pub core_id: CoreId,
    pub doc_name: String,
    pub version: Option<u64>,
    pub reason: DocInvalidationReason,
}

struct HostCoreState {
    core_id: CoreId,
    core_name: Option<String>,
    seq: u64,
    terminals: HashMap<String, TrackedTerminal>,
    deleted_seq: HashMap<String, u64>,
    machines: Vec<MachineView>,
    placed: Option<HashSet<String>>,
}

/// Live agent projection and `AgentService` RPC implementation owned by `sigo-daemon`.
#[derive(Clone)]
pub struct AgentProjectionManager {
    inner: Arc<AgentProjectionInner>,
}

struct AgentProjectionInner {
    config: Config,
    core: Arc<dyn TerminalCorePort>,
    hosts: StdMutex<HashMap<CoreId, HostCoreState>>,
    projected: StdRwLock<Option<(ProjectedInbox, ProjectionOrigin)>>,
    held: StdRwLock<Vec<HeldTerminal>>,
    publish_listeners: StdMutex<Vec<PublishListener>>,
    version_tx: watch::Sender<u64>,
    doc_tx: broadcast::Sender<DocInvalidatedEvent>,
    cache_dirty: Notify,
    last_cached_agents: StdMutex<Option<Vec<CachedLocalAgent>>>,
    in_flight_replies: Mutex<HashSet<String>>,
    handlers: StdMutex<HashMap<String, u64>>,
    feed_started: AtomicBool,
    feed_shutdown: StdMutex<Option<CancellationToken>>,
}

impl AgentProjectionManager {
    pub fn new(config: Config, core: Arc<dyn TerminalCorePort>) -> Self {
        let (version_tx, _) = watch::channel(0u64);
        let (doc_tx, _) = broadcast::channel(64);
        Self {
            inner: Arc::new(AgentProjectionInner {
                config,
                core,
                hosts: StdMutex::new(HashMap::new()),
                projected: StdRwLock::new(None),
                held: StdRwLock::new(Vec::new()),
                publish_listeners: StdMutex::new(Vec::new()),
                version_tx,
                doc_tx,
                cache_dirty: Notify::new(),
                last_cached_agents: StdMutex::new(None),
                in_flight_replies: Mutex::new(HashSet::new()),
                handlers: StdMutex::new(HashMap::new()),
                feed_started: AtomicBool::new(false),
                feed_shutdown: StdMutex::new(None),
            }),
        }
    }

    /// Returns the latest projected Inbox snapshot, if any core has connected.
    pub fn current(&self) -> Option<ProjectedInbox> {
        self.inner
            .projected
            .read_unpoisoned()
            .as_ref()
            .map(|(projected, _)| projected.clone())
    }

    /// Returns the latest projected Inbox snapshot together with its publication origin.
    pub fn current_with_origin(&self) -> Option<(ProjectedInbox, ProjectionOrigin)> {
        self.inner.projected.read_unpoisoned().clone()
    }

    /// Registers a synchronous listener invoked on every projection publication (preserving exact
    /// `Snapshot`/`Missed` vs `Event` ordering before async tasks wake, SIGO-261).
    pub fn add_publish_listener(&self, listener: PublishListener) {
        self.inner
            .publish_listeners
            .lock_unpoisoned()
            .push(listener);
    }

    /// Subscribes to monotonic projection version ticks (zero polling).
    pub fn subscribe_version(&self) -> watch::Receiver<u64> {
        self.inner.version_tx.subscribe()
    }

    /// Returns the local Environment ID for this daemon.
    pub async fn local_environment_id(&self) -> EnvironmentId {
        self.inner.core.local_environment_id().await
    }

    /// Subscribes to shared document invalidation events from the per-core `events.subscribe` stream.
    pub fn subscribe_doc_invalidations(&self) -> broadcast::Receiver<DocInvalidatedEvent> {
        self.inner.doc_tx.subscribe()
    }

    /// Returns known terminal `cwd` values for `core_id` (preferring foreground cwd when present).
    /// Supports both local host cores and connected `hc machine` target `core_id`s.
    pub fn terminal_cwds(&self, core_id: &CoreId) -> HashMap<String, String> {
        let hosts = self.inner.hosts.lock_unpoisoned();
        let extract_cwd = |tracked: &TrackedTerminal| -> Option<String> {
            tracked
                .terminal
                .foreground
                .as_ref()
                .map(|fg| fg.cwd.as_str())
                .filter(|s| !s.trim().is_empty())
                .or_else(|| {
                    let c = tracked.terminal.cwd.trim();
                    (!c.is_empty()).then_some(c)
                })
                .map(ToOwned::to_owned)
        };
        if let Some(host) = hosts.get(core_id) {
            return host
                .terminals
                .iter()
                .filter(|(address, _)| !address.contains('/'))
                .filter_map(|(address, tracked)| Some((address.clone(), extract_cwd(tracked)?)))
                .collect();
        }
        // Check connected machine targets whose permanent ID matches `core_id`.
        for host in hosts.values() {
            if let Some(machine) = host
                .machines
                .iter()
                .find(|m| m.id == core_id.as_str() && !m.name.is_empty())
            {
                let prefix = format!("{}/", machine.name);
                return host
                    .terminals
                    .iter()
                    .filter_map(|(address, tracked)| {
                        let stripped = address.strip_prefix(&prefix)?;
                        Some((stripped.to_owned(), extract_cwd(tracked)?))
                    })
                    .collect();
            }
        }
        HashMap::new()
    }

    /// Spawns the coalesced cache writer and stores the shutdown signal for on-demand feed
    /// startup. The `herdr-core` event subscription is NOT opened here; it starts on first
    /// demand via [`Self::ensure_started`] so an unlinked/no-client Host daemon stays dormant
    /// with zero core-heartbeat wakeups.
    pub fn spawn(&self, shutdown: CancellationToken) {
        *self.inner.feed_shutdown.lock_unpoisoned() = Some(shutdown.clone());
        let mgr = self.clone();
        let shutdown_cache = shutdown;
        self.inner.config.tasks.spawn(async move {
            loop {
                tokio::select! {
                    () = mgr.inner.cache_dirty.notified() => {}
                    () = shutdown_cache.cancelled() => break,
                }
                // Coalesce bursts of core events before writing atomically; cancel cleanly
                // on shutdown (matching `apps/host-daemon/src/cli-agent-cache.ts`) so the
                // offline overview retains the last live observation timestamp.
                tokio::select! {
                    () = tokio::time::sleep(CACHE_COALESCE_DELAY) => {}
                    () = shutdown_cache.cancelled() => break,
                }
                mgr.flush_local_agent_cache();
            }
        });
    }

    /// Starts the shared single-connection `herdr-core` event-feed consumer on first demand.
    ///
    /// Reuses `TerminalStreamManager`'s single `CoreSession` and `EnvironmentProjectionHub`'s
    /// single `events.subscribe` channel per core. Idempotent; does nothing until [`Self::spawn`]
    /// has supplied the daemon shutdown receiver.
    pub fn ensure_started(&self) {
        let Some(shutdown) = self.inner.feed_shutdown.lock_unpoisoned().clone() else {
            return;
        };
        if self.inner.feed_started.swap(true, Ordering::AcqRel) {
            return;
        }
        let mgr = self.clone();
        self.inner.config.tasks.spawn(async move {
            mgr.run_shared_feed(shutdown).await;
        });
    }

    /// Returns the injected narrow terminal-core port.
    pub(crate) fn core(&self) -> &Arc<dyn TerminalCorePort> {
        &self.inner.core
    }

    fn build_core_terminals(&self) -> Vec<CoreTerminals> {
        struct MachineCandidate {
            order: usize,
            source_core_id: CoreId,
            machine: MachineView,
            id: CoreId,
            terminals: Vec<CoreTerminal>,
        }

        let hosts = self.inner.hosts.lock_unpoisoned();
        let mut seen_ids: HashSet<CoreId> = HashSet::new();
        let mut targets: Vec<CoreTerminals> = Vec::new();

        for host in hosts.values() {
            if !seen_ids.insert(host.core_id.clone()) {
                continue;
            }
            let local_terminals: Vec<CoreTerminal> = host
                .terminals
                .values()
                .filter(|t| !t.terminal.address.contains('/'))
                .map(|t| t.terminal.clone())
                .collect();
            targets.push(CoreTerminals {
                core_id: host.core_id.clone(),
                core_name: host.core_name.clone(),
                terminals: local_terminals,
                placed: host.placed.clone(),
                machine: None,
            });
        }

        // Also project any connected machine targets prefixed with `<machine.name>/`.
        let mut candidates = Vec::new();
        let mut order = 0usize;
        for host in hosts.values() {
            for machine in &host.machines {
                if machine.name.is_empty() || machine.name.contains('/') {
                    continue;
                }
                let prefix = format!("{}/", machine.name);
                let mut m_terms = Vec::new();
                for tracked in host.terminals.values() {
                    if let Some(stripped) = tracked.terminal.address.strip_prefix(&prefix) {
                        let mut cloned = tracked.terminal.clone();
                        stripped.clone_into(&mut cloned.address);
                        m_terms.push(cloned);
                    }
                }
                let Ok(id) = machine.id.parse() else { continue };
                candidates.push(MachineCandidate {
                    id,
                    order,
                    source_core_id: host.core_id.clone(),
                    machine: machine.clone(),
                    terminals: m_terms,
                });
                order += 1;
            }
        }
        let rank = |c: &MachineCandidate| {
            let conn = if c.machine.state == MachineState::Connected {
                0
            } else {
                2
            };
            let empty = i32::from(c.terminals.is_empty());
            conn + empty
        };
        let mut chosen: HashMap<CoreId, MachineCandidate> = HashMap::new();
        for c in candidates {
            let replace = chosen.get(&c.id).is_none_or(|cur| rank(&c) < rank(cur));
            if replace {
                chosen.insert(c.id.clone(), c);
            }
        }
        let mut chosen_list: Vec<MachineCandidate> = chosen.into_values().collect();
        chosen_list.sort_by_key(|c| c.order);

        for c in chosen_list {
            if !seen_ids.insert(c.id.clone()) {
                continue;
            }
            targets.push(CoreTerminals {
                core_id: c.id,
                core_name: None,
                terminals: c.terminals,
                placed: None,
                machine: Some(CoreMachineInfo {
                    name: c.machine.name,
                    host: c.machine.host,
                    source_core_id: c.source_core_id,
                }),
            });
        }

        targets
    }

    fn project(&self, environment_id: &EnvironmentId, targets: &[CoreTerminals]) -> ProjectedInbox {
        project_lent_inbox(environment_id, targets, &self.inner.held.read_unpoisoned())
    }

    /// Takes the Lent terminals of this computer. A request that its Bot passes on is new to the
    /// person. What a loan leaves behind when it ends is not: the person has just ended it.
    pub async fn set_held_terminals(&self, held: Vec<HeldTerminal>) {
        let origin = {
            let mut known = self.inner.held.write_unpoisoned();
            if *known == held {
                return;
            }
            let passed_on = held.iter().any(|it| !known.contains(it));
            *known = held;
            if passed_on {
                ProjectionOrigin::Event
            } else {
                ProjectionOrigin::Missed
            }
        };
        self.reproject_and_publish(origin).await;
    }

    async fn reproject_and_publish(&self, origin: ProjectionOrigin) {
        let targets = self.build_core_terminals();
        let env_id = self.inner.core.local_environment_id().await;
        let next = if targets.is_empty() {
            None
        } else {
            Some(self.project(&env_id, &targets))
        };
        let listeners = if next.is_some() {
            self.inner.publish_listeners.lock_unpoisoned().clone()
        } else {
            Vec::new()
        };
        let has_snapshot = next.is_some();
        {
            let mut guard = self.inner.projected.write_unpoisoned();
            *guard = next.as_ref().map(|p| (p.clone(), origin));
        }
        if let Some(ref projected) = next {
            for listener in &listeners {
                listener(projected, origin);
            }
        }
        let next_ver = self.inner.version_tx.borrow().wrapping_add(1);
        let _ = self.inner.version_tx.send(next_ver);
        if has_snapshot {
            self.inner.cache_dirty.notify_one();
        }
        self.inner
            .config
            .publish_event(InboxEvent::ProjectionPublished { origin });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn validates_quick_reply_inputs() {
        assert!(is_valid_quick_reply_key("1"));
        assert!(is_valid_quick_reply_key("9"));
        assert!(is_valid_quick_reply_key("enter"));
        assert!(is_valid_quick_reply_key("esc"));
        assert!(!is_valid_quick_reply_key("0"));
        assert!(!is_valid_quick_reply_key("ctrl+c"));
        assert!(!is_valid_quick_reply_key("tab"));

        assert!(is_valid_quick_reply_keys(&[
            "1".to_owned(),
            "tab".to_owned(),
            "enter".to_owned(),
        ]));
        assert!(!is_valid_quick_reply_keys(&[]));
        assert!(!is_valid_quick_reply_keys(&vec!["1".to_owned(); 49]));
        assert!(!is_valid_quick_reply_keys(&["shift+left".to_owned()]));

        assert!(is_valid_quick_reply_text("approved"));
        assert!(is_valid_quick_reply_text("继续执行 🚀"));
        assert!(!is_valid_quick_reply_text(""));
        assert!(!is_valid_quick_reply_text("   "));
        assert!(!is_valid_quick_reply_text("line1\nline2"));
        assert!(!is_valid_quick_reply_text("bad\x1b[31m"));
        assert!(!is_valid_quick_reply_text("bidi\u{202e}spoof"));
        assert!(!is_valid_quick_reply_text(&"a".repeat(1001)));
    }
}

#[cfg(test)]
mod lazy_feed_tests {
    use super::*;
    use crate::ports::{CoreFeedEvent, CoreSessionRef, TerminalCorePort};
    use sigo_types::BoxFuture;
    use std::sync::atomic::AtomicUsize;
    use tokio::sync::mpsc;
    use tokio_util::task::TaskTracker;

    struct CountingCorePort {
        subscriptions: AtomicUsize,
    }

    impl TerminalCorePort for CountingCorePort {
        fn local_environment_id(&self) -> BoxFuture<'_, EnvironmentId> {
            Box::pin(async move { "env-test".parse().unwrap() })
        }
        fn list_core_sessions(&self) -> BoxFuture<'_, Vec<CoreSessionRef>> {
            Box::pin(async { Vec::new() })
        }
        fn live_core_sessions(&self) -> BoxFuture<'_, Vec<CoreSessionRef>> {
            Box::pin(async { Vec::new() })
        }
        fn is_core_running(&self) -> BoxFuture<'_, bool> {
            Box::pin(async { false })
        }
        fn find_core_session<'a>(
            &'a self,
            _core_id: &'a CoreId,
        ) -> BoxFuture<'a, Option<CoreSessionRef>> {
            Box::pin(async { None })
        }
        fn subscribe_core_feed(
            &self,
            _environment_id: EnvironmentId,
            _shutdown: CancellationToken,
        ) -> BoxFuture<'_, mpsc::Receiver<CoreFeedEvent>> {
            self.subscriptions.fetch_add(1, Ordering::SeqCst);
            let (_tx, rx) = mpsc::channel(64);
            Box::pin(async move { rx })
        }
        fn is_machine_target<'a>(
            &'a self,
            _core_id: &'a CoreId,
            _terminal_id: &'a TerminalId,
        ) -> BoxFuture<'a, bool> {
            Box::pin(async { false })
        }
    }

    #[tokio::test]
    async fn core_feed_starts_only_on_demand_and_is_idempotent() {
        let dir =
            std::env::temp_dir().join(format!("sigo-inbox-lazy-feed-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let port = Arc::new(CountingCorePort {
            subscriptions: AtomicUsize::new(0),
        });
        let config = Config::new("env-test".parse().unwrap(), &dir, TaskTracker::new());
        let agents =
            AgentProjectionManager::new(config.clone(), Arc::<CountingCorePort>::clone(&port));
        let stop_tx = CancellationToken::new();
        let stop_rx = stop_tx.clone();
        agents.spawn(stop_rx);
        tokio::task::yield_now().await;
        assert_eq!(
            port.subscriptions.load(Ordering::SeqCst),
            0,
            "spawn must not open a core event subscription at boot"
        );

        agents.ensure_started();
        tokio::task::yield_now().await;
        tokio::task::yield_now().await;
        assert_eq!(port.subscriptions.load(Ordering::SeqCst), 1);

        agents.ensure_started();
        agents.ensure_started();
        tokio::task::yield_now().await;
        assert_eq!(
            port.subscriptions.load(Ordering::SeqCst),
            1,
            "ensure_started must start the shared feed at most once"
        );

        stop_tx.cancel();
        config.tasks.close();
        let _ = tokio::time::timeout(Duration::from_secs(1), config.tasks.wait()).await;
        let _ = std::fs::remove_dir_all(&dir);
    }
}
