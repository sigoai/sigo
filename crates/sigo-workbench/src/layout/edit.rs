mod create;
use create::launch_outcome_unknown;

use super::{
    Arc, AtomicUsize, BTreeMap, CLOSE_TIMEOUT, CloseMode, Config, CoreError, CoreErrorKind,
    CoreLayoutFeed, CoreSession, CreateBinding, CreateProgress, CreateTerminalPlacement,
    DocInvalidationReason, DomainError, Duration, ErrorKind, FeedSubscription, HERDR_APP_DOC_NAME,
    HERDR_SEEN_LABEL, HERDR_SPACE_LABEL, HERDR_TAB_LABEL, HashMap, HashSet, LayoutEditOutcome,
    LayoutEditSettled, LayoutIntent, LayoutManager, LayoutRestored, LayoutResult,
    LayoutTopicCursor, LayoutTopicReplay, MAX_TOPIC_REPLAY_KEYS, MachineState, MutexExt, Ordering,
    PLACE_ATTEMPTS, ParsedAgentPreset, ParsedCreateTerminal, ParsedIntent, ParsedRestoreClosed,
    ParsedTerminalLaunch, Path, RestoreClosed, RestoreOutcome, SCRATCH_LABEL, StartedTerminal,
    StdMutex, TERMINAL_NAME_LABEL, TerminalListParams, TerminalState, TerminalStreams, Uuid, Value,
    VersionedSnapshot, WATCH_MACHINE_REFRESH, WATCH_RETRY_MAX, WATCH_RETRY_MIN, already_placed,
    broadcast, closing_terminals, codes, conflict_response, created_terminal_position,
    edit_layout_document, home_dir, invalid_req, is_existing_dir, layout_ids,
    layout_shows_terminal, login_shell, map_layout_core_error, nothing_runs_in, read_layout_doc,
    read_remote_terminal_cwd, read_terminal_cwd, reclaim_terminal, rejected_response,
    release_closed_terminals, remote_is_existing_dir, resolve_placement_target, restore_closed,
    route_terminal_address, run_session_terminal, select_machine_by_id, settled_response,
    strip_machine_address, terminal_created_response, watch, write_layout_doc,
};
use crate::worktree::RepositoryReads;
use sigo_types::id::{CoreId, LayoutIntentId, TerminalId};

impl LayoutManager {
    pub fn new(config: Config, streams: TerminalStreams) -> Self {
        Self {
            config,
            streams,
            feeds: Arc::new(StdMutex::new(HashMap::new())),
            topic_replays: Arc::new(StdMutex::new(HashMap::new())),
            creates: Arc::new(StdMutex::new(HashMap::new())),
            repositories: RepositoryReads::default(),
        }
    }

    pub fn config(&self) -> &Config {
        &self.config
    }

    pub(super) fn checkpoint_topic(
        &self,
        key: &[CoreId],
        views: &BTreeMap<CoreId, Value>,
        resume: Option<&LayoutTopicCursor>,
    ) -> (LayoutTopicCursor, Option<BTreeMap<CoreId, Value>>) {
        let mut guard = self.topic_replays.lock_unpoisoned();
        if !guard.contains_key(key)
            && guard.len() >= MAX_TOPIC_REPLAY_KEYS
            && let Some(evict_key) = guard.keys().next().cloned()
        {
            guard.remove(&evict_key);
        }
        let replay = guard
            .entry(key.to_vec())
            .or_insert_with(LayoutTopicReplay::new);
        let resumed = resume.and_then(|c| replay.find(c));
        let cursor = replay.checkpoint(views);
        (cursor, resumed)
    }

    /// Push a freshly committed snapshot into any active watch feed for `core_id`.
    pub fn notify(&self, core_id: &CoreId, snapshot: VersionedSnapshot) {
        let feed = self.feeds.lock_unpoisoned().get(core_id).cloned();
        if let Some(feed) = feed {
            feed.publish(snapshot);
        }
    }

    pub(super) fn subscribe_core(
        &self,
        core_id: &CoreId,
        fresh: VersionedSnapshot,
        machine_target: bool,
    ) -> FeedSubscription {
        let mut map = self.feeds.lock_unpoisoned();
        if let Some(existing) = map.get(core_id)
            && !*existing.stop_tx.borrow()
        {
            existing.subscribers.fetch_add(1, Ordering::AcqRel);
            existing.publish(fresh);
            let rx = existing.latest.subscribe();
            return FeedSubscription {
                manager: self.clone(),
                feed: Arc::clone(existing),
                rx,
            };
        }

        let (latest_tx, rx) = watch::channel(fresh);
        let (stop_tx, stop_rx) = watch::channel(false);
        let feed = Arc::new(CoreLayoutFeed {
            core_id: core_id.to_owned(),
            latest: latest_tx,
            subscribers: AtomicUsize::new(1),
            stop_tx,
        });
        map.insert(core_id.to_owned(), Arc::clone(&feed));
        drop(map);

        let mgr = self.clone();
        let feed_task = Arc::clone(&feed);
        self.config.tasks.spawn(async move {
            mgr.run_core_watch_feed(feed_task, stop_rx, machine_target)
                .await;
        });

        FeedSubscription {
            manager: self.clone(),
            feed,
            rx,
        }
    }

    pub(super) async fn run_core_watch_feed(
        &self,
        feed: Arc<CoreLayoutFeed>,
        mut stop_rx: watch::Receiver<bool>,
        machine_target: bool,
    ) {
        // A Machine's own doc.set can commit without a doc event on the front core's stream.
        // Share one read per watched Machine target to catch independent writes and reconnects.
        let mut machine_refresh = tokio::time::interval(WATCH_MACHINE_REFRESH);
        machine_refresh.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        machine_refresh.tick().await;
        let mut invalidations = self.config.agent_projection.subscribe_doc_invalidations();
        let mut retry_delay = WATCH_RETRY_MIN;

        loop {
            let need_read = tokio::select! {
                _ = stop_rx.wait_for(|&v| v) => return,
                _ = machine_refresh.tick(), if machine_target => true,
                ev = invalidations.recv() => match ev {
                    Ok(ev) => {
                        ev.core_id == feed.core_id
                            && ev.doc_name == HERDR_APP_DOC_NAME
                            && !(ev.reason == DocInvalidationReason::Event
                                && ev.version.is_some_and(|v| v <= feed.latest.borrow().version))
                    }
                    Err(broadcast::error::RecvError::Lagged(_)) => true,
                    Err(broadcast::error::RecvError::Closed) => return,
                },
            };

            if !need_read {
                continue;
            }

            loop {
                if *stop_rx.borrow() {
                    return;
                }
                if let Ok(snapshot) = self.read_core_layout_snapshot(&feed.core_id).await {
                    retry_delay = WATCH_RETRY_MIN;
                    feed.publish(snapshot);
                    break;
                }
                let wait = retry_delay;
                retry_delay = (retry_delay * 2).min(WATCH_RETRY_MAX);
                tokio::select! {
                    _ = stop_rx.wait_for(|&v| v) => return,
                    () = tokio::time::sleep(wait) => {}
                }
            }
        }
    }

    pub(super) async fn resolve_layout_target(
        &self,
        core_id: &CoreId,
    ) -> Option<(CoreSession, Option<String>)> {
        if let Some((_, session)) = self.streams.find_core_session(core_id).await {
            return Some((session, None));
        }
        for (host_core_id, _, session) in self.streams.live_core_sessions().await {
            if let Ok(machines) = session.machine_list().await
                && let Some(machine) = select_machine_by_id(&machines.machines, core_id)
            {
                if machine.state == MachineState::Connected
                    && !self
                        .streams
                        .is_machine_blocked(&host_core_id, &machine.name)
                {
                    return Some((session, Some(machine.name.clone())));
                }
                return None;
            }
        }
        None
    }

    pub(super) async fn read_core_layout_snapshot(
        &self,
        core_id: &CoreId,
    ) -> Result<VersionedSnapshot, CoreError> {
        let Some((session, on)) = self.resolve_layout_target(core_id).await else {
            return Err(CoreError::Protocol(
                herdr_client::error::CoreProtocolError::new("core unavailable"),
            ));
        };
        read_layout_doc(&session, on.as_deref()).await
    }

    /// Handles `LayoutService/EditLayout`.
    pub(super) async fn edit_layout(
        &self,
        core_id: CoreId,
        version: u64,
        parsed: ParsedIntent,
        may_control: bool,
        state_dir: Option<&Path>,
    ) -> Result<LayoutResult, DomainError> {
        let Some((session, on)) = self.resolve_layout_target(&core_id).await else {
            return Err(DomainError::new(
                ErrorKind::NotFound,
                codes::CORE_UNAVAILABLE,
                format!("Core `{core_id}` is unavailable."),
            ));
        };

        match parsed {
            ParsedIntent::CreateTerminal(create) => {
                if !may_control {
                    return Err(DomainError::new(
                        ErrorKind::PermissionDenied,
                        codes::CONTROL_DENIED,
                        "Control permission is required to create a terminal.",
                    ));
                }
                let manager = self.clone();
                let state_dir = state_dir.map(Path::to_path_buf);
                // A disconnected caller must not cancel reconciliation of a dispatched write.
                self.config
                    .tasks
                    .spawn(async move {
                        manager
                            .run_create_operation(
                                &core_id,
                                &session,
                                on.as_deref(),
                                version,
                                create,
                                state_dir.as_deref(),
                            )
                            .await
                    })
                    .await
                    .map_err(|_| launch_outcome_unknown())?
            }
            ParsedIntent::RestoreClosed(restore) => {
                self.handle_restore_closed(&core_id, &session, on.as_deref(), version, restore)
                    .await
            }
            ParsedIntent::EndIfIdle(intent) => {
                if !may_control {
                    return Err(DomainError::new(
                        ErrorKind::PermissionDenied,
                        codes::CONTROL_DENIED,
                        "Control permission is required to end terminals.",
                    ));
                }
                self.handle_end_if_idle(&core_id, &session, on.as_deref(), version, intent)
                    .await
            }
            ParsedIntent::CollapseFinishedShell {
                space_id,
                tab_id,
                pane_id,
                terminal,
                created_ms,
                finished_ms,
            } => {
                let on = on.as_deref();
                let intent = LayoutIntent::ClosePane {
                    space_id,
                    tab_id,
                    pane_id: pane_id.clone(),
                    disposition: None,
                };
                let before = read_layout_doc(&session, on)
                    .await
                    .map_err(|err| map_layout_core_error(&err))?;
                if before.version != version {
                    return Ok(conflict_response(&before));
                }
                if before
                    .value
                    .as_ref()
                    .is_none_or(|doc| closing_terminals(doc, &intent) != [terminal.clone()])
                {
                    return Ok(settled_response(&before, true, None, None, None));
                }
                match session
                    .terminal_get(route_terminal_address(on, terminal.as_str()))
                    .await
                {
                    Ok(record)
                        if record.created_ms == created_ms
                            && record.finished_ms == Some(finished_ms)
                            && crate::shell_completion::completed_interactive_shell_pane(
                                &record,
                            ) == Some(pane_id.as_str()) => {}
                    Ok(_) => return Ok(settled_response(&before, true, None, None, None)),
                    Err(CoreError::Rpc(err)) if err.is_not_found() => {
                        return Ok(settled_response(&before, true, None, None, None));
                    }
                    Err(err) => return Err(map_layout_core_error(&err)),
                }
                self.apply_standard_edit(&core_id, &session, on, before, intent, None)
                    .await
            }
            ParsedIntent::Standard { intent, closing } => {
                if closing == Some(CloseMode::End) && !may_control {
                    return Err(DomainError::new(
                        ErrorKind::PermissionDenied,
                        codes::CONTROL_DENIED,
                        "Control permission is required to end terminals.",
                    ));
                }
                self.handle_standard_edit(
                    &core_id,
                    &session,
                    on.as_deref(),
                    version,
                    intent,
                    closing,
                )
                .await
            }
        }
    }

    /// Ends an idle shell right away; anything else is left alone for the user to confirm. Checked when
    /// the user asks, because core does not announce what a terminal starts to run.
    async fn handle_end_if_idle(
        &self,
        core_id: &CoreId,
        session: &CoreSession,
        on: Option<&str>,
        expected_version: u64,
        intent: LayoutIntent,
    ) -> Result<LayoutResult, DomainError> {
        let before = read_layout_doc(session, on)
            .await
            .map_err(|err| map_layout_core_error(&err))?;
        if before.version != expected_version {
            return Ok(conflict_response(&before));
        }
        for address in before
            .value
            .as_ref()
            .map(|doc| closing_terminals(doc, &intent))
            .unwrap_or_default()
        {
            // Background jobs on a remote machine cannot be seen from here, so it always asks.
            let idle = on.is_none()
                && !address.as_str().contains('/')
                && nothing_runs_in(session, address.as_str()).await;
            if !idle {
                return Ok(LayoutResult::Settled(LayoutEditSettled {
                    snapshot: before.clone(),
                    needs_confirmation: true,
                    obsolete: false,
                    created_tab_id: None,
                    created_pane_id: None,
                    focused_pane_id: None,
                    release_failures: Vec::new(),
                    restored: None,
                }));
            }
        }
        self.handle_standard_edit(
            core_id,
            session,
            on,
            expected_version,
            intent,
            Some(CloseMode::End),
        )
        .await
    }

    /// Puts a closed pane or tab back without starting a program. A terminal only counts as exited
    /// when core says so; if core cannot answer, nothing is written and the client may try again.
    async fn handle_restore_closed(
        &self,
        core_id: &CoreId,
        session: &CoreSession,
        on: Option<&str>,
        expected_version: u64,
        restore: ParsedRestoreClosed,
    ) -> Result<LayoutResult, DomainError> {
        let before = read_layout_doc(session, on)
            .await
            .map_err(|err| map_layout_core_error(&err))?;
        if before.version != expected_version {
            return Ok(conflict_response(&before));
        }

        let mut exited = HashSet::new();
        for address in &restore.terminals {
            let live = match session
                .terminal_get(route_terminal_address(on, address.as_str()))
                .await
            {
                Ok(terminal) => terminal.state == TerminalState::Live,
                Err(CoreError::Rpc(ref rpc_err)) if rpc_err.is_not_found() => false,
                Err(err) => return Err(map_layout_core_error(&err)),
            };
            if !live {
                exited.insert(address.clone());
            }
        }

        let outcome = restore_closed(
            before.value.as_ref(),
            &RestoreClosed {
                id: &restore.id,
                closed_space: &restore.closed_space,
                pane_id: restore.pane_id.as_ref(),
                space_index: restore.space_index,
                tab_index: restore.tab_index,
                shared_terminals: &restore.shared_terminals,
                exited: &exited,
            },
        )
        .ok_or_else(|| invalid_req("Invalid restore_closed.closed_space_json."))?;

        let settled = |snapshot: &VersionedSnapshot, obsolete, restored| {
            Ok(LayoutResult::Settled(LayoutEditSettled {
                snapshot: snapshot.clone(),
                obsolete,
                created_tab_id: None,
                created_pane_id: None,
                focused_pane_id: None,
                release_failures: Vec::new(),
                restored,
                needs_confirmation: false,
            }))
        };
        let (document, place, moved, exited, terminals) = match outcome {
            RestoreOutcome::Gone { .. } => return settled(&before, true, None),
            RestoreOutcome::AlreadyOpen { place, exited } => {
                return settled(
                    &before,
                    false,
                    Some(LayoutRestored {
                        space_id: place.space_id,
                        tab_id: place.tab_id,
                        pane_id: place.pane_id,
                        moved: false,
                        already_open: true,
                        exited: u32::try_from(exited).unwrap_or(u32::MAX),
                    }),
                );
            }
            RestoreOutcome::Restored {
                document,
                place,
                moved,
                exited,
                terminals,
            } => (document, place, moved, exited, terminals),
        };

        let version = match write_layout_doc(session, on, expected_version, document.clone()).await
        {
            Ok(written) => written.version,
            Err(err) if err.is_conflict() => {
                let latest = read_layout_doc(session, on)
                    .await
                    .map_err(|err| map_layout_core_error(&err))?;
                return Ok(conflict_response(&latest));
            }
            Err(err) => return Err(map_layout_core_error(&err)),
        };
        let snapshot = VersionedSnapshot {
            version,
            value: Some(document),
        };
        for address in &terminals {
            let labels = BTreeMap::from([
                (HERDR_SPACE_LABEL.to_owned(), place.space_id.to_string()),
                (HERDR_TAB_LABEL.to_owned(), place.tab_id.to_string()),
            ]);
            // Labels only help other clients place the terminal; the layout is already correct.
            let _ = tokio::time::timeout(
                CLOSE_TIMEOUT,
                session.terminal_label(route_terminal_address(on, address.as_str()), labels),
            )
            .await;
        }
        self.notify(core_id, snapshot.clone());
        settled(
            &snapshot,
            false,
            Some(LayoutRestored {
                space_id: place.space_id,
                tab_id: place.tab_id,
                pane_id: place.pane_id,
                moved,
                already_open: false,
                exited: u32::try_from(exited).unwrap_or(u32::MAX),
            }),
        )
    }

    pub(super) async fn handle_standard_edit(
        &self,
        core_id: &CoreId,
        session: &CoreSession,
        on: Option<&str>,
        expected_version: u64,
        intent: LayoutIntent,
        closing: Option<CloseMode>,
    ) -> Result<LayoutResult, DomainError> {
        let before = read_layout_doc(session, on)
            .await
            .map_err(|err| map_layout_core_error(&err))?;
        if before.version != expected_version {
            return Ok(conflict_response(&before));
        }

        self.apply_standard_edit(core_id, session, on, before, intent, closing)
            .await
    }

    async fn apply_standard_edit(
        &self,
        core_id: &CoreId,
        session: &CoreSession,
        on: Option<&str>,
        before: VersionedSnapshot,
        intent: LayoutIntent,
        closing: Option<CloseMode>,
    ) -> Result<LayoutResult, DomainError> {
        let expected_version = before.version;
        let closed_terminals = if closing.is_some() {
            before
                .value
                .as_ref()
                .map(|doc| closing_terminals(doc, &intent))
                .unwrap_or_default()
        } else {
            Vec::new()
        };

        let edited = edit_layout_document(
            before.version,
            before.value.as_ref(),
            expected_version,
            &intent,
            None,
        );

        let (obsolete, created_tab_id, created_pane_id, focused_pane_id) = match edited.outcome {
            LayoutEditOutcome::Conflict => return Ok(conflict_response(&before)),
            LayoutEditOutcome::Settled {
                obsolete,
                created_tab_id,
                created_pane_id,
                focused_pane_id,
            } => (obsolete, created_tab_id, created_pane_id, focused_pane_id),
        };

        let Some(after_doc) = edited.after else {
            return Ok(LayoutResult::Settled(LayoutEditSettled {
                snapshot: before.clone(),
                obsolete,
                created_tab_id,
                created_pane_id,
                focused_pane_id,
                release_failures: Vec::new(),
                restored: None,
                needs_confirmation: false,
            }));
        };

        let committed_version =
            match write_layout_doc(session, on, expected_version, after_doc.clone()).await {
                Ok(res) => res.version,
                Err(err) if err.is_conflict() => {
                    let latest = read_layout_doc(session, on)
                        .await
                        .map_err(|err| map_layout_core_error(&err))?;
                    return Ok(conflict_response(&latest));
                }
                Err(err) => return Err(map_layout_core_error(&err)),
            };

        let snapshot = VersionedSnapshot {
            version: committed_version,
            value: Some(after_doc),
        };

        let release_failures = if let Some(mode) = closing
            && !closed_terminals.is_empty()
            && !obsolete
            && snapshot.version > expected_version
        {
            release_closed_terminals(session, on, &closed_terminals, mode, &snapshot).await
        } else {
            Vec::new()
        };

        if let LayoutIntent::SplitPane { ref terminal, .. } = intent
            && !obsolete
            && snapshot.version > expected_version
        {
            let mut clear = BTreeMap::new();
            clear.insert(SCRATCH_LABEL.to_owned(), String::new());
            let target_addr = route_terminal_address(on, terminal.as_str());
            let _ =
                tokio::time::timeout(CLOSE_TIMEOUT, session.terminal_label(&target_addr, clear))
                    .await;
        }

        if !obsolete {
            self.notify(core_id, snapshot.clone());
        }

        Ok(LayoutResult::Settled(LayoutEditSettled {
            snapshot: snapshot.clone(),
            obsolete,
            created_tab_id,
            created_pane_id,
            focused_pane_id,
            release_failures,
            restored: None,
            needs_confirmation: false,
        }))
    }
}
