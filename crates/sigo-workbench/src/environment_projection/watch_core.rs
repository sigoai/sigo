use super::{
    CachedHostFeedSnapshot, Clock, CoreEventNotification, CoreEventType, CoreSession, CoreTerminal,
    DirectoryFreshness, Duration, EnvironmentDelta, EnvironmentEvent, EnvironmentProjectionHub,
    EnvironmentSnapshotReason, EventsSubscribeParams, HashMap, HostProjectionState,
    MachineTargetConnectionState, MachineView, MutexExt, ProjectedTerminal, SharedCoreFeedEvent,
    SharedFeedOrigin, SystemClock, TerminalListParams, TerminalStreams, project_core_terminal,
    reconcile_host_machines,
};
use sigo_types::id::{CoreId, EnvironmentId, TerminalId};
use tokio_util::sync::CancellationToken;

impl EnvironmentProjectionHub {
    pub(super) async fn watch_core(
        &self,
        streams: TerminalStreams,
        core_id: CoreId,
        socket_path: std::path::PathBuf,
        session: CoreSession,
        environment_id: EnvironmentId,
        shutdown: CancellationToken,
    ) {
        let core_name = crate::terminal_directory::core_display_name(&socket_path);
        let core_name_opt = (!core_name.is_empty()).then(|| core_name.clone());
        let mut is_resync = false;
        while session.is_open() && !shutdown.is_cancelled() {
            let machines = session
                .machine_list()
                .await
                .map(|r| r.machines)
                .unwrap_or_default();

            let Ok(mut sub) = session
                .subscribe_events(
                    EventsSubscribeParams::default(),
                    Some(Duration::from_secs(3)),
                )
                .await
            else {
                // Fallback for minimal cores lacking `events.subscribe`: one initial `terminal.list`.
                if let Ok(list) = session
                    .terminal_list(TerminalListParams {
                        all: Some(true),
                        labels: None,
                    })
                    .await
                {
                    self.apply_full_host_sync(
                        &streams,
                        &core_id,
                        &core_name,
                        core_name_opt.clone(),
                        &session,
                        0,
                        &list.terminals,
                        &machines,
                        &environment_id,
                        if is_resync {
                            EnvironmentSnapshotReason::Resync
                        } else {
                            EnvironmentSnapshotReason::Initial
                        },
                    )
                    .await;
                }
                while session.is_open() {
                    tokio::select! {
                        () = shutdown.cancelled() => return,
                        () = tokio::time::sleep(Duration::from_secs(1)) => {}
                    }
                }
                self.notify_core_lost("stream", "closed");
                break;
            };

            let initial = sub.initial().clone();
            if is_resync {
                match tokio::time::timeout(
                    Duration::from_secs(3),
                    session.terminal_list(TerminalListParams {
                        all: Some(true),
                        labels: None,
                    }),
                )
                .await
                {
                    Ok(Ok(list)) => {
                        self.apply_full_host_sync(
                            &streams,
                            &core_id,
                            &core_name,
                            core_name_opt.clone(),
                            &session,
                            initial.seq,
                            &list.terminals,
                            &machines,
                            &environment_id,
                            EnvironmentSnapshotReason::Resync,
                        )
                        .await;
                    }
                    Ok(Err(_)) | Err(_) => {
                        self.set_host_syncing(&core_id);
                    }
                }
            } else {
                self.apply_full_host_sync(
                    &streams,
                    &core_id,
                    &core_name,
                    core_name_opt.clone(),
                    &session,
                    initial.seq,
                    &initial.terminals,
                    &machines,
                    &environment_id,
                    EnvironmentSnapshotReason::Initial,
                )
                .await;
            }

            loop {
                let next = tokio::select! {
                    () = shutdown.cancelled() => {
                        sub.close();
                        return;
                    }
                    ev = sub.next_event() => ev,
                };
                let Some(res) = next else {
                    break;
                };
                match res {
                    Ok(CoreEventNotification::Heartbeat) => {
                        self.check_machines(
                            &streams,
                            &core_id,
                            &core_name,
                            &session,
                            &environment_id,
                        )
                        .await;
                    }
                    Ok(CoreEventNotification::Unknown { method, .. }) => {
                        tracing::debug!(core_id = %core_id, method = %method, "ignoring unknown core notification");
                    }
                    Ok(CoreEventNotification::Missed { seq, terminals }) => {
                        let latest_machines = session
                            .machine_list()
                            .await
                            .map(|r| r.machines)
                            .unwrap_or_default();
                        self.apply_full_host_sync(
                            &streams,
                            &core_id,
                            &core_name,
                            core_name_opt.clone(),
                            &session,
                            seq,
                            &terminals,
                            &latest_machines,
                            &environment_id,
                            EnvironmentSnapshotReason::Missed,
                        )
                        .await;
                        let hub = self.clone();
                        let backfill_session = session.clone();
                        let backfill_core_id = core_id.clone();
                        self.inner.tasks.spawn(async move {
                            if let Ok(Ok(list)) = tokio::time::timeout(
                                Duration::from_secs(3),
                                backfill_session.terminal_list(TerminalListParams {
                                    all: Some(true),
                                    labels: None,
                                }),
                            )
                            .await
                            {
                                hub.merge_backfill(&backfill_core_id, seq, &list.terminals);
                            }
                        });
                    }
                    Ok(CoreEventNotification::Event {
                        seq,
                        event_type,
                        terminal,
                    }) => {
                        if let CoreEventType::Title(Some(title)) = &event_type
                            && self.absorb_title_frame(&core_id, &terminal, seq, title)
                        {
                            continue;
                        }
                        let prefetched = self
                            .apply_terminal_event(
                                &session,
                                &core_id,
                                seq,
                                event_type.clone(),
                                &terminal,
                            )
                            .await;
                        // Keep the recovery snapshot current even between full core syncs.
                        if let Some(snapshot) = self
                            .inner
                            .state
                            .lock_unpoisoned()
                            .hosts
                            .get_mut(&core_id)
                            .and_then(|host| host.last_feed_snapshot.as_mut())
                        {
                            snapshot.seq = seq;
                            if matches!(event_type, CoreEventType::Removed) {
                                snapshot.terminals.retain(|item| item.address != terminal);
                            } else if let Some(item) = &prefetched {
                                if let Some(old) = snapshot
                                    .terminals
                                    .iter_mut()
                                    .find(|old| old.address == terminal)
                                {
                                    *old = item.clone();
                                } else {
                                    snapshot.terminals.push(item.clone());
                                }
                            } else if let CoreEventType::Title(title) = &event_type
                                && let Some(old) = snapshot
                                    .terminals
                                    .iter_mut()
                                    .find(|old| old.address == terminal)
                            {
                                old.title = title.clone().unwrap_or_default();
                            }
                        }
                        self.emit_feed_event(&SharedCoreFeedEvent::Event {
                            core_id: core_id.clone(),
                            session: session.clone(),
                            seq,
                            event_type,
                            terminal,
                            prefetched: prefetched.map(Box::new),
                        });
                    }
                    Err(_) => break,
                }
            }
            sub.close();
            if session.is_open() && !shutdown.is_cancelled() {
                is_resync = true;
                continue;
            }
            self.notify_core_lost("stream", "closed");
            break;
        }
        self.inner.watcher_exited.notify_one();
    }

    /// The core sends no event when a machine comes, goes or is renamed. Its heartbeat is a moment
    /// to look that needs no timer here.
    async fn check_machines(
        &self,
        streams: &TerminalStreams,
        core_id: &CoreId,
        core_name: &str,
        session: &CoreSession,
        environment_id: &EnvironmentId,
    ) {
        let Ok(machines) = session.machine_list().await.map(|list| list.machines) else {
            return;
        };
        let changed = self
            .inner
            .state
            .lock_unpoisoned()
            .hosts
            .get(core_id)
            .and_then(|host| host.last_feed_snapshot.as_ref())
            .is_some_and(|known| {
                !known
                    .machines
                    .iter()
                    .map(|m| (&m.id, &m.name, &m.state))
                    .eq(machines.iter().map(|m| (&m.id, &m.name, &m.state)))
            });
        if !changed {
            return;
        }
        let all = TerminalListParams {
            all: Some(true),
            labels: None,
        };
        if let Ok(list) = session.terminal_list(all).await {
            self.apply_manual_refresh(
                streams,
                core_id,
                core_name,
                session,
                &list.terminals,
                &machines,
                environment_id,
            )
            .await;
        }
    }

    #[expect(
        clippy::too_many_arguments,
        reason = "parameter struct waits for a second use"
    )]
    pub(super) async fn apply_full_host_sync(
        &self,
        streams: &TerminalStreams,
        core_id: &CoreId,
        core_name: &str,
        core_name_opt: Option<String>,
        session: &CoreSession,
        seq: u64,
        terminals: &[CoreTerminal],
        machines: &[MachineView],
        environment_id: &EnvironmentId,
        reason: EnvironmentSnapshotReason,
    ) {
        let now = SystemClock.now().0;
        let name = self.inner.environment_scope.local_environment().await.name;
        let (blocked_names, snapshot, machine_ids) = {
            let mut g = self.inner.state.lock_unpoisoned();
            let host = g.hosts.entry(core_id.to_owned()).or_insert_with(|| {
                HostProjectionState::new(core_id.to_owned(), core_name.to_owned())
            });
            core_name.clone_into(&mut host.core_name);
            host.freshness = DirectoryFreshness::Fresh;
            host.terminal_event_seqs.retain(|_, &mut s| s > seq);
            host.removed_event_seqs.retain(|_, &mut s| s > seq);

            let mut local_terms = Vec::new();
            let mut machine_terms_by_name: HashMap<String, Vec<ProjectedTerminal>> = HashMap::new();
            for term in terminals {
                if let Some((m_name, stripped_addr)) = term.address.split_once('/') {
                    if !m_name.is_empty() && !stripped_addr.is_empty() {
                        let mut cloned = term.clone();
                        stripped_addr.clone_into(&mut cloned.address);
                        if let Some(projected) = project_core_terminal(&cloned) {
                            machine_terms_by_name
                                .entry(m_name.to_owned())
                                .or_default()
                                .push(projected);
                        }
                    }
                } else if let Some(projected) = project_core_terminal(term) {
                    local_terms.push(projected);
                }
            }
            host.local_terminals = local_terms;
            reconcile_host_machines(host, machines, &mut machine_terms_by_name, now);
            let blocked = host.blocked_names.clone();
            let connected_machine_ids: Vec<CoreId> = host
                .tracked_machines
                .values()
                .filter(|m| {
                    !m.identity_locked && m.state == MachineTargetConnectionState::Connected
                })
                .map(|m| m.id.clone())
                .collect();
            host.last_feed_snapshot = Some(CachedHostFeedSnapshot {
                core_id: core_id.to_owned(),
                core_name: core_name_opt.clone(),
                session: session.clone(),
                seq,
                terminals: terminals.to_vec(),
                machines: machines.to_vec(),
                machine_ids: connected_machine_ids.clone(),
            });

            g.synced_at_ms = now;
            g.revision = g.revision.saturating_add(1);
            let rev = g.revision;
            g.ready = true;
            g.had_connected = true;
            g.reconnect_attempt = 0;
            g.last_error_stage = None;
            g.last_error_code = None;
            let snap = g.build_snapshot(environment_id, &name, reason);
            g.last_snapshot = Some(snap.clone());
            g.record_history(rev, EnvironmentEvent::Snapshot(snap.clone()));
            (blocked, snap, connected_machine_ids)
        };

        streams.set_blocked_machines(core_id, blocked_names);
        self.inner.ready_tx.send_replace(true);
        let _ = self.inner.tx.send(EnvironmentEvent::Snapshot(snapshot));
        self.emit_feed_event(&SharedCoreFeedEvent::Snapshot {
            core_id: core_id.to_owned(),
            core_name: core_name_opt,
            session: session.clone(),
            seq,
            terminals: terminals.to_vec(),
            machines: machines.to_vec(),
            machine_ids,
            origin: match reason {
                EnvironmentSnapshotReason::Missed => SharedFeedOrigin::Missed,
                _ => SharedFeedOrigin::Initial,
            },
        });
    }

    /// Keep the raw recovery snapshot and backfill fence current, but do not wake the
    /// directory, Inbox or Chat for an animation frame of the same title. Labels and
    /// status have their own events and always take the normal path.
    fn absorb_title_frame(&self, core_id: &CoreId, terminal: &str, seq: u64, title: &str) -> bool {
        use herdr_client::tab_label::shown_title;

        let mut state = self.inner.state.lock_unpoisoned();
        let Some(host) = state.hosts.get_mut(core_id) else {
            return false;
        };
        let Some(snapshot) = &mut host.last_feed_snapshot else {
            return false;
        };
        let Some(old) = snapshot
            .terminals
            .iter_mut()
            .find(|t| t.address == terminal)
        else {
            return false;
        };
        if old.title != title && shown_title(&old.title) != shown_title(title) {
            return false;
        }
        let Ok(id) = terminal.parse() else {
            return false;
        };
        title.clone_into(&mut old.title);
        snapshot.seq = seq;
        host.terminal_event_seqs.insert(id, seq);
        true
    }

    pub(super) async fn apply_terminal_event(
        &self,
        session: &CoreSession,
        host_core_id: &CoreId,
        seq: u64,
        event_type: CoreEventType,
        terminal: &str,
    ) -> Option<CoreTerminal> {
        let terminal_id: TerminalId = terminal.parse().ok()?;
        // An agent says which one it is in its status, which can come after its title. The Inbox
        // reads the terminal on each status anyway and takes the one read here instead.
        let target_is_interesting = matches!(
            &event_type,
            CoreEventType::Removed
                | CoreEventType::Created { .. }
                | CoreEventType::Finished { .. }
                | CoreEventType::Restarted
                | CoreEventType::Keep
                | CoreEventType::Status
                | CoreEventType::Title(_)
                | CoreEventType::Labels
                | CoreEventType::Lost
                | CoreEventType::Foreground(_)
                | CoreEventType::Exited
                | CoreEventType::Supplement
        );
        if !target_is_interesting {
            return None;
        }

        // Resolve target core_id & stripped address, dropping events for blocked/mismatched machines.
        let (target_core_id, stripped_addr, is_machine) =
            if let Some((machine_name, addr)) = terminal.split_once('/') {
                if machine_name.is_empty() || addr.is_empty() {
                    return None;
                }
                let resolved = {
                    let g = self.inner.state.lock_unpoisoned();
                    let host = g.hosts.get(host_core_id)?;
                    if host.blocked_names.contains(machine_name) {
                        return None;
                    }
                    host.name_bindings.get(machine_name).cloned()
                };
                let machine_id = resolved?;
                (machine_id, addr.to_owned(), true)
            } else {
                (host_core_id.to_owned(), terminal.to_owned(), false)
            };

        if matches!(event_type, CoreEventType::Removed) {
            let delta = {
                let mut g = self.inner.state.lock_unpoisoned();
                if let Some(host) = g.hosts.get_mut(host_core_id) {
                    host.removed_event_seqs.insert(terminal_id.clone(), seq);
                    host.terminal_event_seqs.insert(terminal_id.clone(), seq);
                    if is_machine {
                        if let Some(list) = host.machine_terminals.get_mut(&target_core_id) {
                            list.retain(|t| t.terminal_id.as_str() != stripped_addr);
                        }
                    } else {
                        host.local_terminals
                            .retain(|t| t.terminal_id.as_str() != stripped_addr);
                    }
                }
                g.revision = g.revision.saturating_add(1);
                let rev = g.revision;
                let delta = EnvironmentDelta {
                    revision: rev,
                    generation: g.generation,
                    core_id: target_core_id.clone(),
                    upserts: Vec::new(),
                    removes: vec![stripped_addr],
                    core: None,
                    remove_core: false,
                    freshness: DirectoryFreshness::Fresh,
                };
                g.record_history(rev, EnvironmentEvent::Delta(delta.clone()));
                delta
            };
            let _ = self.inner.tx.send(EnvironmentEvent::Delta(delta));
            return None;
        }

        // The event has no labels or status, so an unnamed session (or one carrying a
        // status.title) is read again below so its status title or first prompt stays intact.
        if let CoreEventType::Title(Some(title)) = &event_type
            && let cleaned = crate::terminal_directory::shown_title(title)
            && !herdr_client::tab_label::is_unnamed_session(&cleaned)
        {
            let delta = {
                let mut g = self.inner.state.lock_unpoisoned();
                let host = g.hosts.get_mut(host_core_id)?;
                let has_status_title = host
                    .last_feed_snapshot
                    .as_ref()
                    .and_then(|snap| snap.terminals.iter().find(|t| t.address == terminal))
                    .and_then(|t| t.status.as_ref())
                    .and_then(|s| s.title.as_deref())
                    .map(crate::terminal_directory::shown_title)
                    .is_some_and(|t| !herdr_client::tab_label::is_unnamed_session(&t));
                if has_status_title {
                    None
                } else {
                    host.terminal_event_seqs.insert(terminal_id.clone(), seq);
                    let list = if is_machine {
                        host.machine_terminals
                            .entry(target_core_id.clone())
                            .or_default()
                    } else {
                        &mut host.local_terminals
                    };
                    let existing = list
                        .iter_mut()
                        .find(|t| t.terminal_id.as_str() == stripped_addr);
                    if let Some(term) = existing {
                        term.title = cleaned;
                        let mut proj = term.clone();
                        proj.shell_completion = None;
                        g.revision = g.revision.saturating_add(1);
                        let rev = g.revision;
                        let delta = EnvironmentDelta {
                            revision: rev,
                            generation: g.generation,
                            core_id: target_core_id.clone(),
                            upserts: vec![proj],
                            removes: Vec::new(),
                            core: None,
                            remove_core: false,
                            freshness: DirectoryFreshness::Fresh,
                        };
                        g.record_history(rev, EnvironmentEvent::Delta(delta.clone()));
                        Some(delta)
                    } else {
                        None
                    }
                }
            };
            if let Some(delta) = delta {
                let _ = self.inner.tx.send(EnvironmentEvent::Delta(delta));
                return None;
            }
        }

        // Prefer event payload for `Created` only when it carries `labels` (zero extra RPCs);
        // otherwise backfill via `terminal.get` so labels such as `sigo.scratch` are preserved
        // (NEVER `terminal.list`, preserving zero steady-state full-catalog reads).
        let successful_finish_ms = match &event_type {
            CoreEventType::Finished {
                successful_finish_ms,
            } => *successful_finish_ms,
            _ => None,
        };
        let (fetched, raw_terminal) = if let CoreEventType::Created {
            terminal: Some(mut parsed),
            has_labels: true,
        } = event_type
        {
            let mut raw = (*parsed).clone();
            terminal.clone_into(&mut raw.address);
            parsed.address.clone_from(&stripped_addr);
            (project_core_terminal(&parsed), Some(raw))
        } else {
            match session.terminal_get(terminal).await {
                Ok(mut term) => {
                    let mut raw = term.clone();
                    terminal.clone_into(&mut raw.address);
                    term.address.clone_from(&stripped_addr);
                    let mut projected = project_core_terminal(&term)?;
                    if successful_finish_ms.is_some()
                        && term.finished_ms == successful_finish_ms
                        && let Some(pane_id) =
                            crate::shell_completion::completed_interactive_shell_pane(&term)
                        && let Ok(pane_id) = pane_id.parse()
                    {
                        projected.shell_completion = Some(super::ProjectedShellCompletion {
                            pane_id,
                            created_ms: term.created_ms,
                        });
                    }
                    (Some(projected), Some(raw))
                }
                Err(herdr_client::error::CoreError::Rpc(rpc)) if rpc.is_not_found() => (None, None),
                Err(_) => return None,
            }
        };

        let delta = {
            let mut g = self.inner.state.lock_unpoisoned();
            let Some(host) = g.hosts.get_mut(host_core_id) else {
                return raw_terminal;
            };
            host.terminal_event_seqs.insert(terminal_id.clone(), seq);
            let list = if is_machine {
                host.machine_terminals
                    .entry(target_core_id.clone())
                    .or_default()
            } else {
                &mut host.local_terminals
            };

            let (upserts, removes) = if let Some(mut proj) = fetched {
                if let Some(existing) = list
                    .iter_mut()
                    .find(|t| t.terminal_id.as_str() == stripped_addr)
                {
                    let previous_completion = existing
                        .shell_completion
                        .take()
                        .filter(|_| existing.finished_at_ms == proj.finished_at_ms);
                    *existing = proj.clone();
                    if proj.shell_completion == previous_completion {
                        proj.shell_completion = None;
                    }
                    if existing.shell_completion.is_none() {
                        existing.shell_completion = previous_completion;
                    }
                } else {
                    list.push(proj.clone());
                }
                (vec![proj], Vec::new())
            } else {
                list.retain(|t| t.terminal_id.as_str() != stripped_addr);
                (Vec::new(), vec![stripped_addr])
            };

            g.revision = g.revision.saturating_add(1);
            let rev = g.revision;
            let delta = EnvironmentDelta {
                revision: rev,
                generation: g.generation,
                core_id: target_core_id.clone(),
                upserts,
                removes,
                core: None,
                remove_core: false,
                freshness: DirectoryFreshness::Fresh,
            };
            g.record_history(rev, EnvironmentEvent::Delta(delta.clone()));
            delta
        };

        let _ = self.inner.tx.send(EnvironmentEvent::Delta(delta));
        raw_terminal
    }
}
