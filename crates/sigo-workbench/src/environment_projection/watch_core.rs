use super::{
    CachedHostFeedSnapshot, Clock, CoreEventNotification, CoreEventType, CoreSession, CoreTerminal,
    DirectoryFreshness, Duration, EnvironmentDelta, EnvironmentProjectionHub,
    EnvironmentSnapshotReason, EventsSubscribeParams, HashMap, HostProjectionState,
    MachineTargetConnectionState, MachineView, MutexExt, ProjectedTerminal, SharedCoreFeedEvent,
    SharedFeedOrigin, StreamEnvironmentResponse, SystemClock, TerminalListParams, TerminalStreams,
    project_core_terminal, reconcile_host_machines, stream_environment_response, watch,
};

impl EnvironmentProjectionHub {
    pub(super) async fn watch_core(
        &self,
        streams: TerminalStreams,
        core_id: String,
        socket_path: std::path::PathBuf,
        session: CoreSession,
        environment_id: String,
        mut shutdown: watch::Receiver<bool>,
    ) {
        let core_name = crate::terminal_directory::core_display_name(&socket_path);
        let core_name_opt = (!core_name.is_empty()).then(|| core_name.clone());
        let mut is_resync = false;
        while session.is_open() && !*shutdown.borrow() {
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
                        _ = shutdown.wait_for(|&v| v) => return,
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
                    _ = shutdown.wait_for(|&v| v) => {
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
                        data,
                    }) => {
                        let prefetched = self
                            .apply_terminal_event(
                                &session,
                                &core_id,
                                seq,
                                event_type.clone(),
                                terminal.clone(),
                                data.clone(),
                            )
                            .await;
                        self.emit_feed_event(&SharedCoreFeedEvent::Event {
                            core_id: core_id.clone(),
                            session: session.clone(),
                            seq,
                            event_type,
                            terminal,
                            data,
                            prefetched: prefetched.map(Box::new),
                        });
                    }
                    Err(_) => break,
                }
            }
            sub.close();
            if session.is_open() && !*shutdown.borrow() {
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
        core_id: &str,
        core_name: &str,
        session: &CoreSession,
        environment_id: &str,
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
        core_id: &str,
        core_name: &str,
        core_name_opt: Option<String>,
        session: &CoreSession,
        seq: u64,
        terminals: &[CoreTerminal],
        machines: &[MachineView],
        environment_id: &str,
        reason: EnvironmentSnapshotReason,
    ) {
        let now = SystemClock.now().0;
        let name = self.inner.environment_scope.local_environment().await.name;
        let (blocked_names, snapshot, machine_ids) = {
            let mut g = self.inner.state.lock_unpoisoned();
            let host = g
                .hosts
                .entry(core_id.to_owned())
                .or_insert_with(|| HostProjectionState {
                    core_id: core_id.to_owned(),
                    core_name: core_name.to_owned(),
                    freshness: DirectoryFreshness::Fresh,
                    ..Default::default()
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
                        machine_terms_by_name
                            .entry(m_name.to_owned())
                            .or_default()
                            .push(project_core_terminal(&cloned));
                    }
                } else {
                    local_terms.push(project_core_terminal(term));
                }
            }
            host.local_terminals = local_terms;
            reconcile_host_machines(host, machines, &mut machine_terms_by_name, now);
            let blocked = host.blocked_names.clone();
            let connected_machine_ids: Vec<String> = host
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
            g.record_history(
                rev,
                StreamEnvironmentResponse {
                    event: Some(stream_environment_response::Event::Snapshot(snap.clone())),
                },
            );
            (blocked, snap, connected_machine_ids)
        };

        streams.set_blocked_machines(core_id, blocked_names);
        self.inner.ready_tx.send_replace(true);
        let _ = self.inner.tx.send(StreamEnvironmentResponse {
            event: Some(stream_environment_response::Event::Snapshot(snapshot)),
        });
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

    pub(super) async fn apply_terminal_event(
        &self,
        session: &CoreSession,
        host_core_id: &str,
        seq: u64,
        event_type: CoreEventType,
        terminal: String,
        data: serde_json::Value,
    ) -> Option<CoreTerminal> {
        if terminal.is_empty() {
            return None;
        }
        // An agent says which one it is in its status, which can come after its title. The Inbox
        // reads the terminal on each status anyway and takes the one read here instead.
        let target_is_interesting = match &event_type {
            CoreEventType::Removed
            | CoreEventType::Created
            | CoreEventType::Finished
            | CoreEventType::Restarted
            | CoreEventType::Keep
            | CoreEventType::Status
            | CoreEventType::Title
            | CoreEventType::Labels
            | CoreEventType::Lost => true,
            CoreEventType::Unknown(kind)
                if kind == "foreground" || kind == "exited" || kind == "supplement" =>
            {
                true
            }
            _ => false,
        };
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
                (host_core_id.to_owned(), terminal.clone(), false)
            };

        if matches!(event_type, CoreEventType::Removed) {
            let delta = {
                let mut g = self.inner.state.lock_unpoisoned();
                if let Some(host) = g.hosts.get_mut(host_core_id) {
                    host.removed_event_seqs.insert(terminal.clone(), seq);
                    host.terminal_event_seqs.insert(terminal.clone(), seq);
                    if is_machine {
                        if let Some(list) = host.machine_terminals.get_mut(&target_core_id) {
                            list.retain(|t| t.terminal_id != stripped_addr);
                        }
                    } else {
                        host.local_terminals
                            .retain(|t| t.terminal_id != stripped_addr);
                    }
                }
                g.revision = g.revision.saturating_add(1);
                let rev = g.revision;
                let delta = EnvironmentDelta {
                    revision: rev,
                    generation: g.generation,
                    core_id: target_core_id,
                    upserts: Vec::new(),
                    removes: vec![stripped_addr],
                    core: None,
                    remove_core: false,
                    freshness: DirectoryFreshness::Fresh as i32,
                };
                g.record_history(
                    rev,
                    StreamEnvironmentResponse {
                        event: Some(stream_environment_response::Event::Delta(delta.clone())),
                    },
                );
                delta
            };
            let _ = self.inner.tx.send(StreamEnvironmentResponse {
                event: Some(stream_environment_response::Event::Delta(delta)),
            });
            return None;
        }

        // The event has no labels, so an unnamed session is read again below for its first prompt.
        // shortcut: one `terminal.get` per spinner frame of such a session, keep the labels beside
        // the projected terminals if that ever shows up in a profile.
        if matches!(event_type, CoreEventType::Title)
            && let Some(cleaned) = data
                .get("title")
                .and_then(|v| v.as_str())
                .map(crate::terminal_directory::shown_title)
                .filter(|title| !herdr_client::tab_label::is_unnamed_session(title))
        {
            let delta = {
                let mut g = self.inner.state.lock_unpoisoned();
                let host = g.hosts.get_mut(host_core_id)?;
                host.terminal_event_seqs.insert(terminal.clone(), seq);
                let list = if is_machine {
                    host.machine_terminals
                        .entry(target_core_id.clone())
                        .or_default()
                } else {
                    &mut host.local_terminals
                };
                let existing = list.iter_mut().find(|t| t.terminal_id == stripped_addr);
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
                        freshness: DirectoryFreshness::Fresh as i32,
                    };
                    g.record_history(
                        rev,
                        StreamEnvironmentResponse {
                            event: Some(stream_environment_response::Event::Delta(delta.clone())),
                        },
                    );
                    Some(delta)
                } else {
                    None
                }
            };
            if let Some(delta) = delta {
                let _ = self.inner.tx.send(StreamEnvironmentResponse {
                    event: Some(stream_environment_response::Event::Delta(delta)),
                });
                return None;
            }
        }

        // Prefer event payload for `Created` only when it carries `labels` (zero extra RPCs);
        // otherwise backfill via `terminal.get` so labels such as `sigo.scratch` are preserved
        // (NEVER `terminal.list`, preserving zero steady-state full-catalog reads).
        let successful_finish_ms = if matches!(event_type, CoreEventType::Finished)
            && data.get("reason").and_then(serde_json::Value::as_str) == Some("exited")
            && data.get("exit_code").and_then(serde_json::Value::as_i64) == Some(0)
            && data.get("signal").is_some_and(serde_json::Value::is_null)
        {
            data.get("finished_ms").and_then(serde_json::Value::as_u64)
        } else {
            None
        };
        let (fetched, raw_terminal) = if matches!(event_type, CoreEventType::Created)
            && data.get("labels").is_some()
            && let Ok(mut parsed) = serde_json::from_value::<CoreTerminal>(data)
        {
            let mut raw = parsed.clone();
            raw.address.clone_from(&terminal);
            parsed.address.clone_from(&stripped_addr);
            (Some(project_core_terminal(&parsed)), Some(raw))
        } else {
            match session.terminal_get(&terminal).await {
                Ok(mut term) => {
                    let mut raw = term.clone();
                    raw.address.clone_from(&terminal);
                    term.address.clone_from(&stripped_addr);
                    let mut projected = project_core_terminal(&term);
                    if successful_finish_ms.is_some()
                        && term.finished_ms == successful_finish_ms
                        && let Some(pane_id) =
                            crate::shell_completion::completed_interactive_shell_pane(&term)
                    {
                        projected.shell_completion =
                            Some(sigo_protocol::terminals::v1::ProjectedShellCompletion {
                                pane_id: pane_id.to_owned(),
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
            host.terminal_event_seqs.insert(terminal.clone(), seq);
            let list = if is_machine {
                host.machine_terminals
                    .entry(target_core_id.clone())
                    .or_default()
            } else {
                &mut host.local_terminals
            };

            let (upserts, removes) = if let Some(mut proj) = fetched {
                if let Some(existing) = list.iter_mut().find(|t| t.terminal_id == stripped_addr) {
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
                list.retain(|t| t.terminal_id != stripped_addr);
                (Vec::new(), vec![stripped_addr])
            };

            g.revision = g.revision.saturating_add(1);
            let rev = g.revision;
            let delta = EnvironmentDelta {
                revision: rev,
                generation: g.generation,
                core_id: target_core_id,
                upserts,
                removes,
                core: None,
                remove_core: false,
                freshness: DirectoryFreshness::Fresh as i32,
            };
            g.record_history(
                rev,
                StreamEnvironmentResponse {
                    event: Some(stream_environment_response::Event::Delta(delta.clone())),
                },
            );
            delta
        };

        let _ = self.inner.tx.send(StreamEnvironmentResponse {
            event: Some(stream_environment_response::Event::Delta(delta)),
        });
        raw_terminal
    }
}
