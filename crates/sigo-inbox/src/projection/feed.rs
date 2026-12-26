//! Shared core event feed application and cache flushing for the Agent projection.

use std::collections::{HashMap, HashSet};

use herdr_client::events::CoreEventType;
use herdr_client::session::CoreSession;
use herdr_client::types::{Foreground, MachineView, Terminal as CoreTerminal};
use sigo_types::sync::MutexExt;

use crate::cache::{build_local_agents_snapshot, write_local_agents_cache};
use crate::ports::{CoreFeedEvent, CoreFeedOrigin};
use tokio::sync::watch;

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
                    data,
                    prefetched,
                } => {
                    self.apply_event(
                        &session,
                        &core_id,
                        seq,
                        event_type,
                        terminal,
                        data,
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
        core_id: &str,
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

    async fn remove_host(&self, core_id: &str) {
        let removed = {
            let mut hosts = self.inner.hosts.lock_unpoisoned();
            hosts.remove(core_id).is_some()
        };
        if removed {
            self.reproject_and_publish(ProjectionOrigin::Snapshot).await;
        }
    }

    #[expect(
        clippy::too_many_arguments,
        reason = "parameter struct waits for a second use"
    )]
    async fn apply_event(
        &self,
        session: &CoreSession,
        core_id: &str,
        seq: u64,
        event_type: CoreEventType,
        address: String,
        data: serde_json::Value,
        prefetched: Option<CoreTerminal>,
    ) {
        if matches!(event_type, CoreEventType::Doc) {
            let doc_name = data
                .get("name")
                .and_then(serde_json::Value::as_str)
                .unwrap_or(herdr_client::layout::HERDR_APP_DOC_NAME)
                .to_owned();
            let version = data.get("version").and_then(serde_json::Value::as_u64);
            let target_machine_core_id = data
                .get("on")
                .or_else(|| data.get("machine"))
                .and_then(serde_json::Value::as_str)
                .and_then(|machine_name| {
                    let hosts = self.inner.hosts.lock_unpoisoned();
                    hosts.get(core_id).and_then(|host| {
                        host.machines
                            .iter()
                            .find(|m| m.name == machine_name && !m.id.is_empty())
                            .map(|m| m.id.clone())
                    })
                });
            let _ = self.inner.doc_tx.send(DocInvalidatedEvent {
                core_id: target_machine_core_id.unwrap_or_else(|| core_id.to_owned()),
                doc_name: doc_name.clone(),
                version,
                reason: DocInvalidationReason::Event,
            });
            if doc_name == herdr_client::layout::HERDR_APP_DOC_NAME {
                let placed = super::fresh::read_placed_terminals(session).await;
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
            CoreEventType::Unknown(ref kind) if kind == "foreground" => {
                // `foreground` event may carry the Foreground object directly, nested under
                // `data.foreground`, or null when exited. If parsing a non-null payload fails,
                // fall through to `terminal.get` backfill instead of clearing `foreground`.
                let parsed_fg: Option<Option<Foreground>> = if data.is_null() {
                    Some(None)
                } else if let Ok(fg) = serde_json::from_value::<Foreground>(data.clone()) {
                    Some(Some(fg))
                } else if let Some(inner) = data.get("foreground") {
                    if inner.is_null() {
                        Some(None)
                    } else {
                        serde_json::from_value::<Foreground>(inner.clone())
                            .ok()
                            .map(Some)
                    }
                } else {
                    None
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
            CoreEventType::Unknown(ref kind) if kind == "exited" || kind == "supplement" => {
                // Fall through to `terminal.get` backfill for exited / supplement updates.
            }
            CoreEventType::Size | CoreEventType::Doc | CoreEventType::Unknown(_) => return,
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
            CoreEventType::Title => {
                if let Some(new_title) = data.get("title").and_then(serde_json::Value::as_str) {
                    let updated = {
                        let mut hosts = self.inner.hosts.lock_unpoisoned();
                        if let Some(host) = hosts.get_mut(core_id) {
                            host.seq = host.seq.max(seq);
                            if let Some(tracked) = host.terminals.get_mut(&address) {
                                new_title.clone_into(&mut tracked.terminal.title);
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
            CoreEventType::Created => {
                if let Ok(mut parsed) = serde_json::from_value::<CoreTerminal>(data.clone()) {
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
                                        terminal: parsed,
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
            | CoreEventType::Finished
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

/// Always returns `Some(set)` (empty when `herdr-app` is absent, null, or unreadable) so unplaced
/// background terminals are marked `detached: true` consistently with TS `AgentProjection`.
async fn read_placed_terminals(session: &CoreSession) -> Option<HashSet<String>> {
    let mut placed = HashSet::new();
    if let Ok(result) = session
        .doc_get(herdr_client::layout::HERDR_APP_DOC_NAME)
        .await
        && !result.value.is_null()
    {
        extract_placed_from_layout(&result.value, &mut placed);
    }
    Some(placed)
}

fn extract_placed_from_layout(doc: &serde_json::Value, into: &mut HashSet<String>) {
    let Some(spaces) = doc.get("spaces").and_then(serde_json::Value::as_array) else {
        return;
    };
    for space in spaces {
        let Some(tabs) = space.get("tabs").and_then(serde_json::Value::as_array) else {
            continue;
        };
        for tab in tabs {
            if let Some(root) = tab.get("root") {
                collect_node_terminals(root, into);
            }
        }
    }
}

fn collect_node_terminals(node: &serde_json::Value, into: &mut HashSet<String>) {
    let Some(obj) = node.as_object() else {
        return;
    };
    match obj.get("type").and_then(serde_json::Value::as_str) {
        Some("row" | "column") => {
            if let Some(children) = obj.get("children").and_then(serde_json::Value::as_array) {
                for child in children {
                    collect_node_terminals(child, into);
                }
            }
        }
        Some("block") => {
            if let Some(terminal) = obj
                .get("content")
                .and_then(|c| c.get("terminal"))
                .and_then(serde_json::Value::as_str)
                .filter(|s| !s.is_empty())
            {
                into.insert(terminal.to_owned());
            }
        }
        _ => {}
    }
}
