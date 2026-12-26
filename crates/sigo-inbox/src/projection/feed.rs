//! Shared core event feed application and cache flushing for the Agent projection.

use sigo_types::id::CoreId;
use std::collections::{HashMap, HashSet};

use herdr_client::events::{CoreEventType, ForegroundChange};
use herdr_client::session::CoreSession;
use herdr_client::types::{MachineView, Terminal as CoreTerminal};
use sigo_types::sync::MutexExt;

use crate::cache::{build_local_agents_snapshot, write_local_agents_cache};
use crate::ports::{CoreFeedEvent, CoreFeedOrigin};
use tokio::sync::watch;

use super::fresh::read_placed_terminals;
use super::{
    AgentProjectionManager, DocInvalidatedEvent, DocInvalidationReason, HostCoreState,
    ProjectionOrigin, TrackedTerminal,
};

impl AgentProjectionManager {
    pub(super) fn flush_local_agent_cache(&self) {
        let Some(projected) = self.current() else {
            return;
        };
        let next = build_local_agents_snapshot(0, &projected.inbox.entries).agents;
        {
            let guard = self.inner.last_cached_agents.lock_unpoisoned();
            if guard.as_ref() == Some(&next) {
                return;
            }
        }
        if let Err(err) = write_local_agents_cache(
            &self.inner.config.state_dir,
            self.inner.config.now_ms(),
            &projected.inbox.entries,
        ) {
            tracing::debug!(error = %err, "failed to update local-agents.json cache");
            return;
        }
        *self.inner.last_cached_agents.lock_unpoisoned() = Some(next);
    }

    pub(super) async fn run_shared_feed(&self, mut shutdown: watch::Receiver<bool>) {
        let mut feed_rx = self
            .inner
            .core
            .subscribe_core_feed(self.local_environment_id().await, shutdown.clone())
            .await;

        loop {
            let next = tokio::select! {
                _ = shutdown.wait_for(|&v| v) => break,
                ev = feed_rx.recv() => ev,
            };
            let Some(event) = next else {
                break;
            };
            match event {
                CoreFeedEvent::Snapshot {
                    core_id,
                    core_name,
                    session,
                    seq,
                    terminals,
                    machines,
                    machine_ids,
                    origin,
                } => {
                    let placed = read_placed_terminals(&session).await;
                    let proj_origin = match origin {
                        CoreFeedOrigin::Initial => ProjectionOrigin::Snapshot,
                        CoreFeedOrigin::Missed => ProjectionOrigin::Missed,
                    };
                    let doc_reason = match origin {
                        CoreFeedOrigin::Initial => DocInvalidationReason::Reconnect,
                        CoreFeedOrigin::Missed => DocInvalidationReason::Missed,
                    };
                    self.replace_host_snapshot(
                        &core_id,
                        core_name,
                        seq,
                        terminals,
                        machines,
                        placed,
                        proj_origin,
                    )
                    .await;
                    let _ = self.inner.doc_tx.send(DocInvalidatedEvent {
                        core_id,
                        doc_name: herdr_client::layout::HERDR_APP_DOC_NAME.to_owned(),
                        version: None,
                        reason: doc_reason,
                    });
                    for machine_core_id in machine_ids {
                        let _ = self.inner.doc_tx.send(DocInvalidatedEvent {
                            core_id: machine_core_id,
                            doc_name: herdr_client::layout::HERDR_APP_DOC_NAME.to_owned(),
                            version: None,
                            reason: doc_reason,
                        });
                    }
                }
                CoreFeedEvent::Event {
                    core_id,
                    session,
                    seq,
                    event_type,
                    terminal,
                    prefetched,
                } => {
                    self.apply_event(
                        &session,
                        &core_id,
                        seq,
                        event_type,
                        terminal,
                        prefetched.map(|t| *t),
                    )
                    .await;
                }
                CoreFeedEvent::Removed { core_id } => {
                    self.remove_host(&core_id).await;
                }
            }
        }
    }

    #[expect(
        clippy::too_many_arguments,
        reason = "parameter struct waits for a second use"
    )]
    async fn replace_host_snapshot(
        &self,
        core_id: &CoreId,
        core_name: Option<String>,
        seq: u64,
        terminals: Vec<CoreTerminal>,
        machines: Vec<MachineView>,
        placed: Option<HashSet<String>>,
        origin: ProjectionOrigin,
    ) {
        let mut map = HashMap::with_capacity(terminals.len());
        for terminal in terminals {
            map.insert(terminal.address.clone(), TrackedTerminal { terminal, seq });
        }
        {
            let mut hosts = self.inner.hosts.lock_unpoisoned();
            hosts.insert(
                core_id.to_owned(),
                HostCoreState {
                    core_id: core_id.to_owned(),
                    core_name,
                    seq,
                    terminals: map,
                    deleted_seq: HashMap::new(),
                    machines,
                    placed,
                },
            );
        }
        self.reproject_and_publish(origin).await;
    }

    async fn remove_host(&self, core_id: &CoreId) {
        let removed = {
            let mut hosts = self.inner.hosts.lock_unpoisoned();
            hosts.remove(core_id).is_some()
        };
        if removed {
            self.reproject_and_publish(ProjectionOrigin::Snapshot).await;
        }
    }

    async fn apply_event(
        &self,
        session: &CoreSession,
        core_id: &CoreId,
        seq: u64,
        event_type: CoreEventType,
        address: String,
        prefetched: Option<CoreTerminal>,
    ) {
        if let CoreEventType::Doc {
            name: doc_name,
            version,
            machine,
        } = event_type
        {
            let target_machine_core_id = machine.as_deref().and_then(|machine_name| {
                let hosts = self.inner.hosts.lock_unpoisoned();
                hosts.get(core_id).and_then(|host| {
                    host.machines
                        .iter()
                        .find(|m| m.name == machine_name && !m.id.is_empty())
                        .and_then(|m| m.id.parse().ok())
                })
            });
            let _ = self.inner.doc_tx.send(DocInvalidatedEvent {
                core_id: target_machine_core_id.unwrap_or_else(|| core_id.to_owned()),
                doc_name: doc_name.clone(),
                version,
                reason: DocInvalidationReason::Event,
            });
            if doc_name == herdr_client::layout::HERDR_APP_DOC_NAME {
                let placed = read_placed_terminals(session).await;
                let changed = {
                    let mut hosts = self.inner.hosts.lock_unpoisoned();
                    if let Some(host) = hosts.get_mut(core_id) {
                        host.seq = host.seq.max(seq);
                        if host.placed == placed {
                            false
                        } else {
                            host.placed = placed;
                            true
                        }
                    } else {
                        false
                    }
                };
                if changed {
                    self.reproject_and_publish(ProjectionOrigin::Event).await;
                }
            }
            return;
        }
        if address.is_empty() {
            return;
        }
        match event_type {
            CoreEventType::Foreground(change) => {
                let parsed_fg = match change {
                    ForegroundChange::Clear => Some(None),
                    ForegroundChange::Set(fg) => Some(Some(fg)),
                    ForegroundChange::Backfill => None,
                };
                if let Some(fg_val) = parsed_fg {
                    let updated = {
                        let mut hosts = self.inner.hosts.lock_unpoisoned();
                        if let Some(host) = hosts.get_mut(core_id) {
                            host.seq = host.seq.max(seq);
                            if let Some(tracked) = host.terminals.get_mut(&address) {
                                tracked.terminal.foreground = fg_val;
                                tracked.seq = tracked.seq.max(seq);
                                true
                            } else {
                                false
                            }
                        } else {
                            false
                        }
                    };
                    if updated {
                        self.reproject_and_publish(ProjectionOrigin::Event).await;
                        return;
                    }
                }
            }
            CoreEventType::Exited | CoreEventType::Supplement => {
                // Fall through to `terminal.get` backfill for exited / supplement updates.
            }
            CoreEventType::Size | CoreEventType::Doc { .. } | CoreEventType::Unknown { .. } => {
                return;
            }
            CoreEventType::Removed => {
                let changed = {
                    let mut hosts = self.inner.hosts.lock_unpoisoned();
                    if let Some(host) = hosts.get_mut(core_id) {
                        host.seq = host.seq.max(seq);
                        host.deleted_seq.insert(address.clone(), seq);
                        host.terminals.remove(&address).is_some()
                    } else {
                        false
                    }
                };
                if changed {
                    self.reproject_and_publish(ProjectionOrigin::Event).await;
                }
                return;
            }
            CoreEventType::Title(title) => {
                if let Some(new_title) = title {
                    let updated = {
                        let mut hosts = self.inner.hosts.lock_unpoisoned();
                        if let Some(host) = hosts.get_mut(core_id) {
                            host.seq = host.seq.max(seq);
                            if let Some(tracked) = host.terminals.get_mut(&address) {
                                tracked.terminal.title = new_title;
                                tracked.seq = tracked.seq.max(seq);
                                true
                            } else {
                                false
                            }
                        } else {
                            false
                        }
                    };
                    if updated {
                        self.reproject_and_publish(ProjectionOrigin::Event).await;
                        return;
                    }
                }
            }
            CoreEventType::Created { terminal, .. } => {
                if let Some(mut parsed) = terminal {
                    if parsed.address.is_empty() {
                        parsed.address.clone_from(&address);
                    }
                    let inserted = {
                        let mut hosts = self.inner.hosts.lock_unpoisoned();
                        if let Some(host) = hosts.get_mut(core_id) {
                            host.seq = host.seq.max(seq);
                            if host
                                .deleted_seq
                                .get(&address)
                                .is_some_and(|&del_seq| del_seq >= seq)
                            {
                                false
                            } else {
                                host.terminals.insert(
                                    address.clone(),
                                    TrackedTerminal {
                                        terminal: *parsed,
                                        seq,
                                    },
                                );
                                true
                            }
                        } else {
                            false
                        }
                    };
                    if inserted {
                        self.reproject_and_publish(ProjectionOrigin::Event).await;
                        return;
                    }
                }
            }
            CoreEventType::Status
            | CoreEventType::Turn
            | CoreEventType::Labels
            | CoreEventType::Finished { .. }
            | CoreEventType::Keep
            | CoreEventType::Lost
            | CoreEventType::Restarted => {}
        }

        // Lazily backfill complete terminal facts (`status_ms`, `foreground`, `labels`, `turn`)
        // via `terminal.get` with tombstone and sequence guards, reusing any terminal already
        // fetched by `EnvironmentProjectionHub` to avoid duplicate RPCs on the shared connection.
        let backfill = match prefetched {
            Some(term) => Ok(term),
            None => session.terminal_get(&address).await,
        };
        match backfill {
            Ok(mut terminal) => {
                if terminal.address.is_empty() {
                    terminal.address.clone_from(&address);
                }
                let updated = {
                    let mut hosts = self.inner.hosts.lock_unpoisoned();
                    if let Some(host) = hosts.get_mut(core_id) {
                        host.seq = host.seq.max(seq);
                        if host
                            .deleted_seq
                            .get(&address)
                            .is_some_and(|&del_seq| del_seq > seq)
                            || host
                                .terminals
                                .get(&address)
                                .is_some_and(|existing| existing.seq > seq)
                        {
                            false
                        } else {
                            host.terminals
                                .insert(address, TrackedTerminal { terminal, seq });
                            true
                        }
                    } else {
                        false
                    }
                };
                if updated {
                    self.reproject_and_publish(ProjectionOrigin::Event).await;
                }
            }
            Err(herdr_client::error::CoreError::Rpc(rpc_err)) if rpc_err.is_not_found() => {
                let removed = {
                    let mut hosts = self.inner.hosts.lock_unpoisoned();
                    if let Some(host) = hosts.get_mut(core_id) {
                        host.terminals.remove(&address).is_some()
                    } else {
                        false
                    }
                };
                if removed {
                    self.reproject_and_publish(ProjectionOrigin::Event).await;
                }
            }
            Err(err) => {
                tracing::debug!(core_id = %core_id, address = %address, error = %err, "terminal.get backfill failed");
            }
        }
    }
}
