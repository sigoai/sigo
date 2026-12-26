//! Host-daemon wiring and narrow Port adapters for the extracted `sigo-notifications` Layer 3
//! crate (ADR-0082 section 3).

use std::path::PathBuf;
use std::sync::Arc;

use herdr_client::types::TerminalReadParams;
use sigo_access::AccessManager;
use sigo_inbox::{
    AgentProjectionManager, DesktopHandoffTracker, HandoffTarget, InboxEntryIdentity,
    InboxMarksStore, PersistedMarkAction, ProjectedInbox, ProjectionOrigin, TerminalInbox,
    TerminalReference,
};
use sigo_notifications::{
    AccessEvent, DeviceAccessPort, DeviceObserveCallback, InboxPort, InboxPublishListener,
    LinkedEnvironment, LinkedEnvironmentPort, NotificationsManager, TerminalPort,
};
use sigo_types::BoxFuture;
use sigo_types::error::DomainError;
use sigo_types::id::{CoreId, DeviceId, TerminalId};
use tokio::sync::{broadcast, mpsc, watch};
use tokio_util::task::TaskTracker;

use crate::streams::TerminalStreamManager;

/// Inbox port backed by daemon-owned `sigo-inbox` handles.
pub(crate) struct DaemonInboxPort {
    agents: AgentProjectionManager,
    marks: InboxMarksStore,
    handoff: DesktopHandoffTracker,
}

impl DaemonInboxPort {
    pub(crate) fn new(
        agents: AgentProjectionManager,
        marks: InboxMarksStore,
        handoff: DesktopHandoffTracker,
    ) -> Self {
        Self {
            agents,
            marks,
            handoff,
        }
    }
}

impl InboxPort for DaemonInboxPort {
    fn current_with_origin(&self) -> Option<(ProjectedInbox, ProjectionOrigin)> {
        self.agents.current_with_origin()
    }

    fn add_publish_listener(&self, listener: InboxPublishListener) {
        self.agents.add_publish_listener(listener);
    }

    fn subscribe_projection(&self) -> watch::Receiver<u64> {
        self.agents.subscribe_version()
    }

    fn ensure_projected(&self) -> BoxFuture<'_, ()> {
        Box::pin(async move {
            self.agents.ensure_projected().await;
        })
    }

    fn subscribe_marks(&self) -> watch::Receiver<u64> {
        self.marks.subscribe()
    }

    fn subscribe_handoff(&self) -> watch::Receiver<u64> {
        self.handoff.subscribe()
    }

    fn decorate(&self, inbox: &TerminalInbox) -> TerminalInbox {
        self.marks.decorate(inbox)
    }

    fn mark(
        &self,
        action: PersistedMarkAction,
        identity: &InboxEntryIdentity,
    ) -> Result<(), DomainError> {
        self.marks.mark(action, identity)
    }

    fn read_inbox_fresh(&self) -> BoxFuture<'_, Option<ProjectedInbox>> {
        Box::pin(async move {
            self.agents
                .read_inbox_fresh()
                .await
                .map(|(projected, _)| projected)
        })
    }

    fn handoff_opened(&self, core_id: &CoreId, terminal_id: &TerminalId) {
        self.handoff.opened(core_id, terminal_id);
    }

    fn handoff_focus(&self, target: Option<HandoffTarget>, since: sigo_types::time::UnixMs) {
        self.handoff.focus(target, since);
    }

    fn handoff_presence(&self, away: bool, at: sigo_types::time::UnixMs) {
        self.handoff.presence(away, at);
    }

    fn is_away(&self) -> bool {
        self.handoff.is_away()
    }

    fn close_handoff(&self) {
        self.handoff.close();
    }
}

/// Terminal port backed by daemon-owned `TerminalStreamManager`.
pub(crate) struct DaemonTerminalPort {
    streams: TerminalStreamManager,
}

impl DaemonTerminalPort {
    pub(crate) fn new(streams: TerminalStreamManager) -> Self {
        Self { streams }
    }
}

impl TerminalPort for DaemonTerminalPort {
    fn read_tail<'a>(
        &'a self,
        reference: &'a TerminalReference,
        max_lines: usize,
    ) -> BoxFuture<'a, Vec<String>> {
        Box::pin(async move {
            let cores = self.streams.list_core_sessions().await;
            let Some((_, _, session)) = cores
                .into_iter()
                .find(|(id, _, _)| id.as_str() == reference.core_id.as_str())
            else {
                return Vec::new();
            };
            match session
                .terminal_read(TerminalReadParams {
                    caller: None,
                    lines: Some(0),
                    terminal: reference.address.as_str().to_owned(),
                })
                .await
            {
                Ok(res) => {
                    let mut lines: Vec<String> = res
                        .text
                        .split('\n')
                        .map(|line| line.trim_end().to_owned())
                        .filter(|line| !line.is_empty())
                        .collect();
                    if lines.len() > max_lines {
                        lines.drain(0..lines.len() - max_lines);
                    }
                    lines
                }
                _ => Vec::new(),
            }
        })
    }

    fn is_observed_by_device<'a>(
        &'a self,
        reference: &'a TerminalReference,
    ) -> BoxFuture<'a, bool> {
        Box::pin(async move {
            self.streams
                .is_observed_by_device(
                    &reference.environment_id,
                    &reference.core_id,
                    &reference.address,
                )
                .await
        })
    }

    fn set_on_device_observe(&self, callback: DeviceObserveCallback) {
        self.streams.set_on_device_observe(callback);
    }
}

/// Access port backed by `AccessManager` events and trusted device list.
pub(crate) struct DaemonDeviceAccessPort {
    access: AccessManager,
    tasks: TaskTracker,
    shutdown: watch::Receiver<bool>,
}

impl DaemonDeviceAccessPort {
    pub(crate) fn new(
        access: AccessManager,
        tasks: TaskTracker,
        shutdown: watch::Receiver<bool>,
    ) -> Self {
        Self {
            access,
            tasks,
            shutdown,
        }
    }
}

impl DeviceAccessPort for DaemonDeviceAccessPort {
    fn trusted_device_ids(&self) -> BoxFuture<'_, Vec<DeviceId>> {
        Box::pin(self.access.trusted_device_ids())
    }

    fn is_trusted<'a>(&'a self, device_id: &'a DeviceId) -> BoxFuture<'a, bool> {
        Box::pin(self.access.is_trusted_async(device_id))
    }

    fn subscribe_access_events(&self) -> mpsc::Receiver<AccessEvent> {
        // Preserve revocations. When this queue fills, the upstream broadcast
        // reports lag and the next event requests a full trust resync.
        let (tx, rx) = mpsc::channel(64);
        if *self.shutdown.borrow() {
            return rx;
        }
        let mut events = self.access.subscribe_events();
        let mut shutdown = self.shutdown.clone();
        self.tasks.spawn(async move {
            loop {
                let event = tokio::select! {
                    biased;
                    changed = shutdown.changed() => {
                        match changed {
                            Ok(()) => {
                                if *shutdown.borrow() {
                                    break;
                                }
                                continue;
                            }
                            Err(_) => break,
                        }
                    }
                    event = events.recv() => event,
                };
                let event = match event {
                    Ok(sigo_access::AccessEvent::DeviceRevoked(device)) => {
                        AccessEvent::DeviceRevoked(device)
                    }
                    Err(broadcast::error::RecvError::Lagged(_)) => AccessEvent::Resync,
                    Err(broadcast::error::RecvError::Closed) => break,
                };
                tokio::select! {
                    biased;
                    _ = shutdown.wait_for(|&v| v) => break,
                    result = tx.send(event) => if result.is_err() { break; },
                }
            }
        });
        rx
    }
}

/// Linked Environment identity port over `environment.sqlite`.
pub(crate) struct DaemonLinkedEnvironmentPort {
    state_dir: PathBuf,
}

impl DaemonLinkedEnvironmentPort {
    pub(crate) fn new(state_dir: PathBuf) -> Self {
        Self { state_dir }
    }
}

impl LinkedEnvironmentPort for DaemonLinkedEnvironmentPort {
    fn linked_environment(&self) -> BoxFuture<'_, Option<LinkedEnvironment>> {
        Box::pin(async move {
            let snapshot = sigo_environment_store::EnvironmentStore::new(&self.state_dir)
                .read_link_snapshot()
                .await
                .ok()??;

            Some(LinkedEnvironment {
                environment_id: snapshot.environment_id,
                service_origin: snapshot.service_origin,
                unlinked_at: snapshot
                    .ended
                    .map(|ended| sigo_types::time::UnixMs(ended.at)),
                identity_pkcs8: snapshot.identity_pkcs8,
            })
        })
    }
}

/// Builds the production notifications manager with daemon-backed narrow ports.
#[expect(
    clippy::too_many_arguments,
    reason = "parameter struct waits for a second use"
)]
pub(crate) fn build_notifications_manager(
    state_dir: &std::path::Path,
    tasks: TaskTracker,
    shutdown: watch::Receiver<bool>,
    agents: AgentProjectionManager,
    marks: InboxMarksStore,
    access: AccessManager,
    streams: TerminalStreamManager,
    handoff: DesktopHandoffTracker,
    bot_push: Option<sigo_notifications::BotPushFeed>,
) -> NotificationsManager {
    let mut config = sigo_notifications::Config::new(state_dir.to_path_buf(), tasks.clone());
    config.bot_push = bot_push;
    NotificationsManager::new(
        config,
        Arc::new(DaemonInboxPort::new(agents, marks, handoff)),
        Arc::new(DaemonDeviceAccessPort::new(access, tasks, shutdown)),
        Arc::new(DaemonTerminalPort::new(streams)),
        Arc::new(DaemonLinkedEnvironmentPort::new(state_dir.to_path_buf())),
    )
}
