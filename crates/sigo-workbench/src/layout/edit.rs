use super::{
    Arc, AtomicUsize, BTreeMap, CLOSE_TIMEOUT, CloseMode, Config, CoreError, CoreErrorKind,
    CoreLayoutFeed, CoreSession, CreateBinding, CreateProgress, CreateTerminalPlacement,
    DocInvalidationReason, Duration, EditLayoutRequest, EditLayoutResponse, FeedSubscription,
    HERDR_APP_DOC_NAME, HERDR_SEEN_LABEL, HERDR_SPACE_LABEL, HERDR_TAB_LABEL, HashMap, HashSet,
    LayoutEditOutcome, LayoutEditSettled, LayoutIntent, LayoutManager, LayoutRestored,
    LayoutTopicCursor, LayoutTopicReplay, MAX_TOPIC_REPLAY_KEYS, MachineState, MutexExt, Ordering,
    PLACE_ATTEMPTS, ParsedAgentPreset, ParsedCreateTerminal, ParsedIntent, ParsedRestoreClosed,
    ParsedTerminalLaunch, Path, ReadLayoutRequest, ReadLayoutResponse, RestoreClosed,
    RestoreOutcome, SCRATCH_LABEL, StartedTerminal, StatusCode, StdMutex, TERMINAL_NAME_LABEL,
    TerminalListParams, TerminalState, TerminalStreams, Trailer, Uuid, Value, VersionedSnapshot,
    WATCH_MACHINE_REFRESH, WATCH_RETRY_MAX, WATCH_RETRY_MIN, already_placed, broadcast,
    closing_terminals, codes, conflict_response, created_terminal_position, edit_layout_document,
    edit_layout_response, home_dir, invalid_req, is_existing_dir, layout_ids,
    layout_shows_terminal, login_shell, map_layout_core_error, nothing_runs_in, parse_proto_intent,
    read_layout_doc, read_remote_terminal_cwd, read_terminal_cwd, reclaim_terminal,
    rejected_response, release_closed_terminals, remote_is_existing_dir, resolve_placement_target,
    restore_closed, route_terminal_address, run_session_terminal, select_machine_by_id,
    settled_response, space_places, strip_machine_address, terminal_created_response, validate_id,
    watch, write_layout_doc,
};
use sigo_types::id::{CoreId, LayoutIntentId};

// Assigned at launch so terminal.list can identify a specific dispatch after reply loss.
const CREATE_LAUNCH_LABEL: &str = "sigo.create-launch";
const RECONCILE_DELAYS_MS: [u64; 4] = [0, 250, 500, 1000];

impl LayoutManager {
    pub fn new(config: Config, streams: TerminalStreams) -> Self {
        Self {
            config,
            streams,
            feeds: Arc::new(StdMutex::new(HashMap::new())),
            topic_replays: Arc::new(StdMutex::new(HashMap::new())),
            creates: Arc::new(StdMutex::new(HashMap::new())),
        }
    }

    pub fn config(&self) -> &Config {
        &self.config
    }

    pub(super) fn checkpoint_topic(
        &self,
        key: &[String],
        views: &BTreeMap<String, Value>,
        resume: Option<&LayoutTopicCursor>,
    ) -> (LayoutTopicCursor, Option<BTreeMap<String, Value>>) {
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

    /// Handles `LayoutService/ReadLayout`.
    pub async fn read_layout(&self, req: ReadLayoutRequest) -> Result<ReadLayoutResponse, Trailer> {
        validate_id(&req.core_id, "core_id")?;
        let core_id = req
            .core_id
            .parse()
            .map_err(|_| invalid_req("Invalid core_id."))?;
        let create_proof = if let Some(id) = req.create_operation_id {
            validate_id(&id, "create_operation_id")?;
            let id: LayoutIntentId = id
                .parse()
                .map_err(|_| invalid_req("Invalid create_operation_id."))?;
            let progress = self
                .creates
                .lock_unpoisoned()
                .get(&(core_id.clone(), id.clone()))
                .cloned();
            match progress {
                Some(CreateProgress::Launched(binding)) => Some((id, binding)),
                _ => None,
            }
        } else {
            None
        };
        let Some((session, on)) = self.resolve_layout_target(&core_id).await else {
            return Err(Trailer::error(
                StatusCode::NotFound,
                codes::CORE_UNAVAILABLE,
                format!("Core `{}` is unavailable.", req.core_id),
            ));
        };

        let snapshot = read_layout_doc(&session, on.as_deref())
            .await
            .map_err(|err| map_layout_core_error(&err))?;
        let cwds = self.config.agent_projection.terminal_cwds(&core_id);
        let places = space_places(snapshot.value.as_ref(), &cwds);
        let (repositories_json, pending_repositories) = if on.is_some() {
            (HashMap::new(), Vec::new())
        } else {
            crate::worktree::project_space_repositories(snapshot.value.as_ref(), &cwds).await
        };

        let verified_create_placement = if let Some((operation_id, binding)) = create_proof
            && let Some(position) = snapshot.value.as_ref().and_then(|doc| {
                created_terminal_position(doc, &operation_id, Some(&binding.address))
            })
            && binding.exists(&session, on.as_deref()).await
        {
            Some(sigo_protocol::layout::v1::VerifiedCreatePlacement {
                operation_id,
                pane_id: position.pane_id.into_inner(),
                terminal_id: binding.address,
            })
        } else {
            None
        };

        Ok(ReadLayoutResponse {
            snapshot: Some(snapshot.to_proto()?),
            places,
            home: home_dir(),
            pending_repositories,
            repositories_json,
            verified_create_placement,
        })
    }

    /// Handles `LayoutService/EditLayout`.
    pub async fn edit_layout(
        &self,
        req: EditLayoutRequest,
        may_control: bool,
        state_dir: Option<&Path>,
    ) -> Result<EditLayoutResponse, Trailer> {
        validate_id(&req.core_id, "core_id")?;
        let core_id = req
            .core_id
            .parse()
            .map_err(|_| invalid_req("Invalid core_id."))?;
        let parsed = parse_proto_intent(req.intent)?;

        let Some((session, on)) = self.resolve_layout_target(&core_id).await else {
            return Err(Trailer::error(
                StatusCode::NotFound,
                codes::CORE_UNAVAILABLE,
                format!("Core `{}` is unavailable.", req.core_id),
            ));
        };

        match parsed {
            ParsedIntent::CreateTerminal(create) => {
                if !may_control {
                    return Err(Trailer::error(
                        StatusCode::PermissionDenied,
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
                                req.version,
                                create,
                                state_dir.as_deref(),
                            )
                            .await
                    })
                    .await
                    .map_err(|_| launch_outcome_unknown())?
            }
            ParsedIntent::RestoreClosed(restore) => {
                self.handle_restore_closed(&core_id, &session, on.as_deref(), req.version, restore)
                    .await
            }
            ParsedIntent::EndIfIdle(intent) => {
                if !may_control {
                    return Err(Trailer::error(
                        StatusCode::PermissionDenied,
                        codes::CONTROL_DENIED,
                        "Control permission is required to end terminals.",
                    ));
                }
                self.handle_end_if_idle(&core_id, &session, on.as_deref(), req.version, intent)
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
                if before.version != req.version {
                    return conflict_response(&before);
                }
                if before
                    .value
                    .as_ref()
                    .is_none_or(|doc| closing_terminals(doc, &intent) != [terminal.as_str()])
                {
                    return settled_response(&before, true, None, None, None);
                }
                match session
                    .terminal_get(route_terminal_address(on, &terminal))
                    .await
                {
                    Ok(record)
                        if record.created_ms == created_ms
                            && record.finished_ms == Some(finished_ms)
                            && crate::shell_completion::completed_interactive_shell_pane(
                                &record,
                            ) == Some(pane_id.as_str()) => {}
                    Ok(_) => return settled_response(&before, true, None, None, None),
                    Err(CoreError::Rpc(err)) if err.is_not_found() => {
                        return settled_response(&before, true, None, None, None);
                    }
                    Err(err) => return Err(map_layout_core_error(&err)),
                }
                self.apply_standard_edit(&core_id, &session, on, before, intent, None)
                    .await
            }
            ParsedIntent::Standard { intent, closing } => {
                if closing == Some(CloseMode::End) && !may_control {
                    return Err(Trailer::error(
                        StatusCode::PermissionDenied,
                        codes::CONTROL_DENIED,
                        "Control permission is required to end terminals.",
                    ));
                }
                self.handle_standard_edit(
                    &core_id,
                    &session,
                    on.as_deref(),
                    req.version,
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
    ) -> Result<EditLayoutResponse, Trailer> {
        let before = read_layout_doc(session, on)
            .await
            .map_err(|err| map_layout_core_error(&err))?;
        if before.version != expected_version {
            return conflict_response(&before);
        }
        for address in before
            .value
            .as_ref()
            .map(|doc| closing_terminals(doc, &intent))
            .unwrap_or_default()
        {
            // Background jobs on a remote machine cannot be seen from here, so it always asks.
            let idle =
                on.is_none() && !address.contains('/') && nothing_runs_in(session, &address).await;
            if !idle {
                return Ok(EditLayoutResponse {
                    result: Some(edit_layout_response::Result::Settled(LayoutEditSettled {
                        snapshot: Some(before.to_proto()?),
                        needs_confirmation: true,
                        ..Default::default()
                    })),
                });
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
    ) -> Result<EditLayoutResponse, Trailer> {
        let before = read_layout_doc(session, on)
            .await
            .map_err(|err| map_layout_core_error(&err))?;
        if before.version != expected_version {
            return conflict_response(&before);
        }

        let mut exited = HashSet::new();
        for address in &restore.terminals {
            let live = match session
                .terminal_get(route_terminal_address(on, address))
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
            Ok(EditLayoutResponse {
                result: Some(edit_layout_response::Result::Settled(LayoutEditSettled {
                    snapshot: Some(snapshot.to_proto()?),
                    obsolete,
                    created_tab_id: None,
                    created_pane_id: None,
                    focused_pane_id: None,
                    release_failures: Vec::new(),
                    restored,
                    needs_confirmation: false,
                })),
            })
        };
        let (document, place, moved, exited, terminals) = match outcome {
            RestoreOutcome::Gone { .. } => return settled(&before, true, None),
            RestoreOutcome::AlreadyOpen { place, exited } => {
                return settled(
                    &before,
                    false,
                    Some(LayoutRestored {
                        space_id: place.space_id.into_inner(),
                        tab_id: place.tab_id.into_inner(),
                        pane_id: place.pane_id.into_inner(),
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
                return conflict_response(&latest);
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
                session.terminal_label(route_terminal_address(on, address), labels),
            )
            .await;
        }
        self.notify(core_id, snapshot.clone());
        settled(
            &snapshot,
            false,
            Some(LayoutRestored {
                space_id: place.space_id.into_inner(),
                tab_id: place.tab_id.into_inner(),
                pane_id: place.pane_id.into_inner(),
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
    ) -> Result<EditLayoutResponse, Trailer> {
        let before = read_layout_doc(session, on)
            .await
            .map_err(|err| map_layout_core_error(&err))?;
        if before.version != expected_version {
            return conflict_response(&before);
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
    ) -> Result<EditLayoutResponse, Trailer> {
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
            LayoutEditOutcome::Conflict => return conflict_response(&before),
            LayoutEditOutcome::Settled {
                obsolete,
                created_tab_id,
                created_pane_id,
                focused_pane_id,
            } => (obsolete, created_tab_id, created_pane_id, focused_pane_id),
        };

        let Some(after_doc) = edited.after else {
            return Ok(EditLayoutResponse {
                result: Some(edit_layout_response::Result::Settled(LayoutEditSettled {
                    snapshot: Some(before.to_proto()?),
                    obsolete,
                    created_tab_id,
                    created_pane_id,
                    focused_pane_id,
                    release_failures: Vec::new(),
                    restored: None,
                    needs_confirmation: false,
                })),
            });
        };

        let committed_version =
            match write_layout_doc(session, on, expected_version, after_doc.clone()).await {
                Ok(res) => res.version,
                Err(err) if err.is_conflict() => {
                    let latest = read_layout_doc(session, on)
                        .await
                        .map_err(|err| map_layout_core_error(&err))?;
                    return conflict_response(&latest);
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
            let target_addr = route_terminal_address(on, terminal);
            let _ =
                tokio::time::timeout(CLOSE_TIMEOUT, session.terminal_label(&target_addr, clear))
                    .await;
        }

        if !obsolete {
            self.notify(core_id, snapshot.clone());
        }

        Ok(EditLayoutResponse {
            result: Some(edit_layout_response::Result::Settled(LayoutEditSettled {
                snapshot: Some(snapshot.to_proto()?),
                obsolete,
                created_tab_id,
                created_pane_id,
                focused_pane_id,
                release_failures,
                restored: None,
                needs_confirmation: false,
            })),
        })
    }

    async fn run_create_operation(
        &self,
        core_id: &CoreId,
        session: &CoreSession,
        on: Option<&str>,
        expected_version: u64,
        req: ParsedCreateTerminal,
        state_dir: Option<&Path>,
    ) -> Result<EditLayoutResponse, Trailer> {
        let key = (core_id.to_owned(), req.id.clone());
        let previous = {
            use std::collections::hash_map::Entry;
            match self.creates.lock_unpoisoned().entry(key.clone()) {
                Entry::Occupied(entry) => Some(entry.get().clone()),
                Entry::Vacant(entry) => {
                    entry.insert(CreateProgress::InFlight);
                    None
                }
            }
        };
        match previous {
            Some(CreateProgress::InFlight) => {
                return Err(create_outcome_unknown(
                    "Terminal creation is still being confirmed. Check the layout for the original pane.",
                ));
            }
            Some(CreateProgress::LaunchUnknown(token)) => {
                if let Some((binding, _)) = self.find_create_launch(core_id, &token).await {
                    return self
                        .reconcile_create_placement(core_id, &req.id, &binding)
                        .await;
                }
                return Err(launch_outcome_unknown());
            }
            Some(CreateProgress::Launched(binding)) => {
                return self
                    .reconcile_create_placement(core_id, &req.id, &binding)
                    .await;
            }
            None => {}
        }
        let mut progress = CreateProgress::InFlight;
        let result = self
            .handle_create_terminal(
                core_id,
                session,
                on,
                expected_version,
                req,
                state_dir,
                &mut progress,
            )
            .await;
        let mut creates = self.creates.lock_unpoisoned();
        match progress {
            CreateProgress::InFlight => {
                creates.remove(&key);
            }
            dispatched => {
                // Retain the token or birth for this Host lifetime. A later removal of the
                // pane cannot make a dispatched operation safe to launch again.
                creates.insert(key, dispatched);
            }
        }
        result
    }

    async fn find_create_launch(
        &self,
        core_id: &CoreId,
        token: &str,
    ) -> Option<(CreateBinding, String)> {
        tokio::time::timeout(Duration::from_secs(3), async {
            for delay in RECONCILE_DELAYS_MS {
                if delay != 0 {
                    tokio::time::sleep(Duration::from_millis(delay)).await;
                }
                let Some((session, on)) = self.resolve_layout_target(core_id).await else {
                    continue;
                };
                let Ok(list) = session
                    .terminal_list(TerminalListParams {
                        all: Some(true),
                        labels: Some(BTreeMap::from([(
                            CREATE_LAUNCH_LABEL.to_owned(),
                            token.to_owned(),
                        )])),
                    })
                    .await
                else {
                    continue;
                };
                if on.as_ref().is_some_and(|name| {
                    !list
                        .machines
                        .iter()
                        .any(|machine| machine.id == core_id.as_str() && &machine.name == name)
                }) {
                    continue;
                }
                let mut candidates = list.terminals.into_iter().filter(|term| {
                    let machine = term.address.split_once('/').map(|(machine, _)| machine);
                    machine == on.as_deref()
                        && term
                            .labels
                            .get(CREATE_LAUNCH_LABEL)
                            .is_some_and(|value| value == token)
                });
                let Some(candidate) = candidates.next() else {
                    continue;
                };
                if candidates.next().is_some() {
                    return None;
                }
                if let Ok(term) = session.terminal_get(&candidate.address).await
                    && term.created_ms == candidate.created_ms
                    && term.address == candidate.address
                    && term
                        .labels
                        .get(CREATE_LAUNCH_LABEL)
                        .is_some_and(|value| value == token)
                    && match term.state {
                        TerminalState::Live => term.pid.is_some_and(|pid| pid != 0),
                        TerminalState::Finished => {
                            matches!(term.reason.as_deref(), Some("exited" | "signaled"))
                        }
                        TerminalState::Unknown(_) => false,
                    }
                {
                    return Some((
                        CreateBinding {
                            address: strip_machine_address(on.as_deref(), &term.address),
                            created_ms: term.created_ms,
                        },
                        term.cwd,
                    ));
                }
            }
            None
        })
        .await
        .ok()
        .flatten()
    }

    async fn reconcile_create_placement(
        &self,
        core_id: &CoreId,
        intent_id: &LayoutIntentId,
        binding: &CreateBinding,
    ) -> Result<EditLayoutResponse, Trailer> {
        let settled = tokio::time::timeout(Duration::from_secs(3), async {
            for delay in RECONCILE_DELAYS_MS {
                if delay != 0 {
                    tokio::time::sleep(Duration::from_millis(delay)).await;
                }
                let Some((session, on)) = self.resolve_layout_target(core_id).await else {
                    continue;
                };
                let Ok(snapshot) = read_layout_doc(&session, on.as_deref()).await else {
                    continue;
                };
                self.notify(core_id, snapshot.clone());
                if let Some(position) = snapshot.value.as_ref().and_then(|doc| {
                    created_terminal_position(doc, intent_id, Some(&binding.address))
                }) && binding.exists(&session, on.as_deref()).await
                {
                    return Some(terminal_created_response(&snapshot, position, intent_id));
                }
                // A missing pane can also mean a concurrent removal or an in-flight write.
            }
            None
        })
        .await
        .ok()
        .flatten();
        settled.unwrap_or_else(|| Err(create_outcome_unknown(
            "Pane placement is unconfirmed. Check the layout and terminal list for the original terminal.",
        )))
    }

    #[expect(
        clippy::too_many_arguments,
        reason = "creation takes the existing target and updates its operation state"
    )]
    #[expect(clippy::too_many_lines, reason = "split in SIGO-1258")]
    async fn handle_create_terminal(
        &self,
        core_id: &CoreId,
        session: &CoreSession,
        on: Option<&str>,
        expected_version: u64,
        req: ParsedCreateTerminal,
        state_dir: Option<&Path>,
        progress: &mut CreateProgress,
    ) -> Result<EditLayoutResponse, Trailer> {
        let initial = read_layout_doc(session, on)
            .await
            .map_err(|err| map_layout_core_error(&err))?;
        if let Some(position) = initial
            .value
            .as_ref()
            .and_then(|doc| created_terminal_position(doc, &req.id, None))
        {
            return terminal_created_response(&initial, position, &req.id);
        }
        if initial.version != expected_version {
            return conflict_response(&initial);
        }

        let initial_doc = initial
            .value
            .clone()
            .unwrap_or_else(|| serde_json::json!({ "spaces": [] }));
        if already_placed(&initial_doc, &req.id) {
            return Ok(rejected_response("placement_unavailable"));
        }

        let Some(target) = resolve_placement_target(&initial_doc, &req.placement) else {
            return settled_response(&initial, true, None, None, None);
        };

        let inherit = matches!(
            req.placement,
            CreateTerminalPlacement::TabCurrentDirectory { .. }
                | CreateTerminalPlacement::SplitCurrentDirectory { .. }
        );
        if (inherit || on.is_some()) && (req.worktree.is_some() || req.new_worktree.is_some()) {
            return Ok(rejected_response("invalid_worktree"));
        }

        let (mut cwd, fallback_cwd) = if let Some(machine_name) = on {
            if inherit {
                let source_cwd = match target.source_terminal.as_deref() {
                    Some(addr) => read_remote_terminal_cwd(session, machine_name, addr).await,
                    None => None,
                };
                let space_cwd = if source_cwd.is_none()
                    && matches!(
                        req.placement,
                        CreateTerminalPlacement::TabCurrentDirectory { .. }
                    )
                    && let Some(folder) = target.space_folder.as_deref()
                    && remote_is_existing_dir(session, machine_name, folder).await
                {
                    Some(folder.to_owned())
                } else {
                    None
                };
                (source_cwd.or(space_cwd), None)
            } else {
                let requested_folder = match &req.placement {
                    CreateTerminalPlacement::Space {
                        folder: Some(folder),
                        ..
                    } if !folder.trim().is_empty()
                        && remote_is_existing_dir(session, machine_name, folder).await =>
                    {
                        Some(folder.clone())
                    }
                    _ => None,
                };
                (requested_folder, None)
            }
        } else {
            let home = home_dir().unwrap_or_else(|| "/".to_owned());
            let has_worktree = req.worktree.is_some() || req.new_worktree.is_some();
            if inherit {
                let source_cwd = match target.source_terminal.as_deref() {
                    Some(addr) => read_terminal_cwd(session, addr).await,
                    None => None,
                };
                let space_cwd = if source_cwd.is_none()
                    && matches!(
                        req.placement,
                        CreateTerminalPlacement::TabCurrentDirectory { .. }
                    ) {
                    target
                        .space_folder
                        .as_deref()
                        .filter(|p| is_existing_dir(p))
                        .map(ToOwned::to_owned)
                } else {
                    None
                };
                let resolved = source_cwd.or(space_cwd).unwrap_or_else(|| home.clone());
                let fallback = (!matches!(req.run, ParsedTerminalLaunch::AgentPreset(..))
                    && resolved != home)
                    .then_some(home.clone());
                (Some(resolved), fallback)
            } else {
                let requested_folder = match &req.placement {
                    CreateTerminalPlacement::Space {
                        folder: Some(folder),
                        ..
                    } if is_existing_dir(folder) => Some(folder.clone()),
                    _ => None,
                };
                let resolved = if let Some(folder) = requested_folder {
                    folder
                } else if let Some(ref worktree) = req.worktree {
                    if !is_existing_dir(worktree) {
                        return Ok(rejected_response("invalid_worktree"));
                    }
                    worktree.clone()
                } else {
                    home.clone()
                };
                let fallback = (!has_worktree
                    && !matches!(req.run, ParsedTerminalLaunch::AgentPreset(..))
                    && resolved != home)
                    .then_some(home.clone());
                (Some(resolved), fallback)
            }
        };

        if let Some(ref new_wt) = req.new_worktree {
            if req.worktree.is_none() {
                return Ok(rejected_response("invalid_worktree"));
            }
            let base_cwd = cwd.as_deref().unwrap_or("/");
            match crate::worktree::add_new_worktree(base_cwd, &new_wt.name, &new_wt.branch).await {
                Ok(new_cwd) => cwd = Some(new_cwd),
                Err(code) => return Ok(rejected_response(code)),
            }
        }

        let ids = layout_ids(&req.id);
        let target_space_id = match &req.placement {
            CreateTerminalPlacement::Space { .. } => ids.space_id.clone(),
            CreateTerminalPlacement::Tab { space_id }
            | CreateTerminalPlacement::TabCurrentDirectory { space_id, .. }
            | CreateTerminalPlacement::Split { space_id, .. }
            | CreateTerminalPlacement::SplitCurrentDirectory { space_id, .. } => space_id.clone(),
        };
        let target_tab_id = match &req.placement {
            CreateTerminalPlacement::Space { .. }
            | CreateTerminalPlacement::Tab { .. }
            | CreateTerminalPlacement::TabCurrentDirectory { .. } => ids.tab_id.clone(),
            CreateTerminalPlacement::Split { tab_id, .. }
            | CreateTerminalPlacement::SplitCurrentDirectory { tab_id, .. } => tab_id.clone(),
        };

        let mut labels = BTreeMap::new();
        labels.insert(HERDR_SPACE_LABEL.to_owned(), target_space_id.to_string());
        labels.insert(HERDR_TAB_LABEL.to_owned(), target_tab_id.to_string());
        labels.insert(HERDR_SEEN_LABEL.to_owned(), "0".to_owned());
        if matches!(req.run, ParsedTerminalLaunch::Shell) {
            labels.insert(
                crate::shell_completion::LAUNCH_KIND_LABEL.to_owned(),
                crate::shell_completion::INTERACTIVE_SHELL.to_owned(),
            );
            labels.insert(
                crate::shell_completion::LAUNCH_PANE_LABEL.to_owned(),
                ids.pane_id.to_string(),
            );
        }
        if let Some(ref name) = req.name
            && !name.is_empty()
        {
            labels.insert(TERMINAL_NAME_LABEL.to_owned(), name.clone());
        }

        let mut agent_extra_args: Vec<String> = Vec::new();
        if on.is_none()
            && let Some(dir) = state_dir
            && let ParsedTerminalLaunch::AgentPreset(preset, _) = &req.run
        {
            let hook_agent = match preset {
                ParsedAgentPreset::Claude => Some("claude"),
                ParsedAgentPreset::Codex => Some("codex"),
                _ => None,
            };
            if let Some(agent_name) = hook_agent {
                let folder = Path::new(cwd.as_deref().unwrap_or("/"));
                if let Some(hook) = self
                    .config
                    .agent_launch_hooks
                    .prepare_agent_chat_hook(agent_name, dir, folder)
                {
                    agent_extra_args = hook.args;
                    labels.insert(hook.label_key, hook.label_value);
                }
            }
        }

        let argv = if on.is_some() && matches!(req.run, ParsedTerminalLaunch::Shell) {
            Some(Vec::new())
        } else {
            let shell = login_shell();
            Some(self.terminal_argv(&shell, &req.run, &agent_extra_args))
        };

        let launch_token = Uuid::new_v4().to_string();
        labels.insert(CREATE_LAUNCH_LABEL.to_owned(), launch_token.clone());
        let (binding, launch_cwd, recovered) = match run_session_terminal(
            session,
            on,
            argv,
            cwd.clone(),
            fallback_cwd,
            labels,
        )
        .await
        {
            Ok(launch) => (
                CreateBinding {
                    address: strip_machine_address(on, &launch.address),
                    created_ms: launch.created_ms,
                },
                launch.cwd,
                false,
            ),
            Err(err) if create_write_uncertain(&err) => {
                *progress = CreateProgress::LaunchUnknown(launch_token.clone());
                let Some((binding, launch_cwd)) =
                    self.find_create_launch(core_id, &launch_token).await
                else {
                    return Err(launch_outcome_unknown());
                };
                (binding, launch_cwd, true)
            }
            Err(err) => return Err(map_layout_core_error(&err)),
        };
        // After a lost reply, route the first placement through the current permanent core.
        let recovered_route = if recovered {
            Some(
                self.resolve_layout_target(core_id)
                    .await
                    .ok_or_else(launch_outcome_unknown)?,
            )
        } else {
            None
        };
        let (session, on) = recovered_route
            .as_ref()
            .map_or((session, on), |(session, on)| (session, on.as_deref()));
        *progress = CreateProgress::Launched(binding.clone());
        // Retain provenance before placement so cancelling the caller cannot erase the
        // identity of a terminal whose layout write may already have been submitted.
        self.creates
            .lock_unpoisoned()
            .insert((core_id.to_owned(), req.id.clone()), progress.clone());
        let address = binding.address.clone();
        let actual_cwd = if launch_cwd.trim().is_empty() {
            let routed_address = route_terminal_address(on, &address);
            match session.terminal_get(&routed_address).await {
                Ok(term) if !term.cwd.trim().is_empty() => Some(term.cwd),
                _ => cwd,
            }
        } else {
            Some(launch_cwd)
        };

        let started = StartedTerminal {
            address: address.clone(),
            cwd: actual_cwd,
        };
        let intent = LayoutIntent::CreateTerminal {
            id: req.id.clone(),
            placement: req.placement.clone(),
            name: req.name.clone(),
        };

        let reclaim = || self.reclaim_unplaced_create(core_id, &binding);
        let mut current = if recovered {
            if let Ok(snapshot) = read_layout_doc(session, on).await {
                snapshot
            } else {
                reclaim().await;
                return Err(launch_outcome_unknown());
            }
        } else {
            initial
        };
        if recovered && let Some(doc) = current.value.as_ref() {
            if layout_shows_terminal(doc, &address) {
                return self
                    .reconcile_create_placement(core_id, &req.id, &binding)
                    .await;
            }
            if already_placed(doc, &req.id) {
                reclaim().await;
                return Ok(rejected_response("placement_unavailable"));
            }
        }
        for attempt in 1..=PLACE_ATTEMPTS {
            if recovered && !binding.exists(session, on).await {
                return Err(launch_outcome_unknown());
            }
            if matches!(
                &req.placement,
                CreateTerminalPlacement::Split { .. }
                    | CreateTerminalPlacement::SplitCurrentDirectory { .. }
            ) && current
                .value
                .as_ref()
                .and_then(|doc| resolve_placement_target(doc, &req.placement))
                .is_none_or(|current_target| {
                    current_target.source_terminal != target.source_terminal
                })
            {
                reclaim().await;
                return settled_response(&current, true, None, None, None);
            }

            let edited = edit_layout_document(
                current.version,
                current.value.as_ref(),
                current.version,
                &intent,
                Some(&started),
            );
            let Some(after_doc) = edited.after else {
                reclaim().await;
                let obsolete = matches!(
                    edited.outcome,
                    LayoutEditOutcome::Settled { obsolete: true, .. }
                );
                return settled_response(&current, obsolete, None, None, None);
            };

            let Some(position) = created_terminal_position(&after_doc, &req.id, Some(&address))
            else {
                reclaim().await;
                return Ok(rejected_response("placement_unavailable"));
            };
            match write_layout_doc(session, on, current.version, after_doc.clone()).await {
                Ok(res) => {
                    let snapshot = VersionedSnapshot {
                        version: res.version,
                        value: Some(after_doc),
                    };
                    self.notify(core_id, snapshot.clone());
                    return terminal_created_response(&snapshot, position, &req.id);
                }
                Err(err) if err.is_conflict() => {
                    let latest = match read_layout_doc(session, on).await {
                        Ok(snap) => snap,
                        Err(read_err) => {
                            reclaim().await;
                            return Err(map_layout_core_error(&read_err));
                        }
                    };
                    if let Some(ref latest_doc) = latest.value {
                        if let Some(position) =
                            created_terminal_position(latest_doc, &req.id, Some(&address))
                        {
                            self.notify(core_id, latest.clone());
                            return terminal_created_response(&latest, position, &req.id);
                        }
                        if layout_shows_terminal(latest_doc, &address) {
                            return self
                                .reconcile_create_placement(core_id, &req.id, &binding)
                                .await;
                        }
                        if already_placed(latest_doc, &req.id) {
                            reclaim().await;
                            return Ok(rejected_response("placement_unavailable"));
                        }
                    }
                    if attempt >= PLACE_ATTEMPTS {
                        reclaim().await;
                        return Ok(rejected_response("placement_conflict"));
                    }
                    current = latest;
                }
                Err(err) if create_write_uncertain(&err) => {
                    return self
                        .reconcile_create_placement(core_id, &req.id, &binding)
                        .await;
                }
                Err(err) => {
                    reclaim().await;
                    return Err(map_layout_core_error(&err));
                }
            }
        }

        reclaim().await;
        Ok(rejected_response("placement_conflict"))
    }

    async fn reclaim_unplaced_create(&self, core_id: &CoreId, binding: &CreateBinding) {
        let address = &binding.address;
        // Only callers with a definite placement failure enter here. Re-resolve the permanent
        // core before releasing the PTY and give a concurrently placed terminal priority.
        if let Some((session, on)) = self.resolve_layout_target(core_id).await
            && let Ok(snapshot) = read_layout_doc(&session, on.as_deref()).await
            && !snapshot
                .value
                .as_ref()
                .is_some_and(|doc| layout_shows_terminal(doc, address))
            && binding.exists(&session, on.as_deref()).await
        {
            reclaim_terminal(&session, &route_terminal_address(on.as_deref(), address)).await;
        }
    }
}

impl CreateBinding {
    async fn exists(&self, session: &CoreSession, on: Option<&str>) -> bool {
        let routed = route_terminal_address(on, &self.address);
        session
            .terminal_get(&routed)
            .await
            .is_ok_and(|term| term.address == routed && term.created_ms == self.created_ms)
    }
}

fn create_write_uncertain(err: &CoreError) -> bool {
    match err {
        CoreError::Session(err) => err.outcome_unknown,
        CoreError::Rpc(err) => !matches!(
            err.kind,
            CoreErrorKind::InvalidParams
                | CoreErrorKind::MachineUnknown
                | CoreErrorKind::NeedsUpdate
                | CoreErrorKind::SpawnFailed
                | CoreErrorKind::Conflict
        ),
        CoreError::Protocol(_) | CoreError::Codec(_) | CoreError::IdentityChanged(_) => true,
    }
}

fn launch_outcome_unknown() -> Trailer {
    create_outcome_unknown(
        "Terminal creation is unconfirmed. Check the layout and terminal list for the original terminal.",
    )
}

fn create_outcome_unknown(message: &str) -> Trailer {
    Trailer::error(
        StatusCode::DeadlineExceeded,
        codes::OUTCOME_UNKNOWN,
        message,
    )
}
