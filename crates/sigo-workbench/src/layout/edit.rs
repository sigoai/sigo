use super::*;

impl LayoutManager {
    pub fn new(config: Config, streams: TerminalStreams) -> Self {
        Self {
            config,
            streams,
            feeds: Arc::new(StdMutex::new(HashMap::new())),
            topic_replays: Arc::new(StdMutex::new(HashMap::new())),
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
    pub async fn notify(&self, core_id: &str, snapshot: VersionedSnapshot) {
        let feed = self.feeds.lock_unpoisoned().get(core_id).cloned();
        if let Some(feed) = feed {
            let current_ver = feed.latest.borrow().version;
            if snapshot.version > current_ver {
                feed.latest.send_replace(snapshot);
            }
        }
    }

    pub(super) async fn subscribe_core(
        &self,
        core_id: &str,
        fresh: VersionedSnapshot,
    ) -> FeedSubscription {
        let mut map = self.feeds.lock_unpoisoned();
        if let Some(existing) = map.get(core_id)
            && !*existing.stop_tx.borrow()
        {
            existing.subscribers.fetch_add(1, Ordering::AcqRel);
            if fresh.version != existing.latest.borrow().version {
                existing.latest.send_replace(fresh);
            }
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
            mgr.run_core_watch_feed(feed_task, stop_rx).await;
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
    ) {
        let mut invalidations = self.config.agent_projection.subscribe_doc_invalidations();
        let mut retry_delay = WATCH_RETRY_MIN;

        loop {
            let need_read = tokio::select! {
                _ = stop_rx.wait_for(|&v| v) => return,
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
                match self.read_core_layout_snapshot(&feed.core_id).await {
                    Ok(snapshot) => {
                        retry_delay = WATCH_RETRY_MIN;
                        if snapshot.version != feed.latest.borrow().version {
                            feed.latest.send_replace(snapshot);
                        }
                        break;
                    }
                    Err(_) => {
                        let wait = retry_delay;
                        retry_delay = (retry_delay * 2).min(WATCH_RETRY_MAX);
                        tokio::select! {
                            _ = stop_rx.wait_for(|&v| v) => return,
                            _ = tokio::time::sleep(wait) => {}
                        }
                    }
                }
            }
        }
    }

    pub(super) async fn resolve_layout_target(
        &self,
        core_id: &str,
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
        core_id: &str,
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
        let Some((session, on)) = self.resolve_layout_target(&req.core_id).await else {
            return Err(Trailer::error(
                StatusCode::NotFound,
                codes::CORE_UNAVAILABLE,
                format!("Core `{}` is unavailable.", req.core_id),
            ));
        };

        let snapshot = read_layout_doc(&session, on.as_deref())
            .await
            .map_err(map_layout_core_error)?;
        let cwds = self.config.agent_projection.terminal_cwds(&req.core_id);
        let places = space_places(snapshot.value.as_ref(), &cwds);
        let (repositories_json, pending_repositories) = if on.is_some() {
            (HashMap::new(), Vec::new())
        } else {
            crate::worktree::project_space_repositories(snapshot.value.as_ref(), &cwds).await
        };

        Ok(ReadLayoutResponse {
            snapshot: Some(snapshot.to_proto()?),
            places,
            home: home_dir(),
            pending_repositories,
            repositories_json,
        })
    }

    /// Handles `LayoutService/EditLayout`.
    pub async fn edit_layout(
        &self,
        req: EditLayoutRequest,
        may_control: bool,
        state_dir: Option<&std::path::Path>,
    ) -> Result<EditLayoutResponse, Trailer> {
        validate_id(&req.core_id, "core_id")?;
        let parsed = parse_proto_intent(req.intent)?;

        let Some((session, on)) = self.resolve_layout_target(&req.core_id).await else {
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
                self.handle_create_terminal(
                    &req.core_id,
                    &session,
                    on.as_deref(),
                    req.version,
                    create,
                    state_dir,
                )
                .await
            }
            ParsedIntent::RestoreClosed(restore) => {
                self.handle_restore_closed(
                    &req.core_id,
                    &session,
                    on.as_deref(),
                    req.version,
                    restore,
                )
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
                self.handle_end_if_idle(&req.core_id, &session, on.as_deref(), req.version, intent)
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
                    .map_err(map_layout_core_error)?;
                if before.version != req.version {
                    return conflict_response(&before);
                }
                if !before
                    .value
                    .as_ref()
                    .is_some_and(|doc| closing_terminals(doc, &intent) == [terminal.as_str()])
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
                    Err(err) => return Err(map_layout_core_error(err)),
                }
                self.apply_standard_edit(&req.core_id, &session, on, before, intent, None)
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
                    &req.core_id,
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
        core_id: &str,
        session: &CoreSession,
        on: Option<&str>,
        expected_version: u64,
        intent: LayoutIntent,
    ) -> Result<EditLayoutResponse, Trailer> {
        let before = read_layout_doc(session, on)
            .await
            .map_err(map_layout_core_error)?;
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
        core_id: &str,
        session: &CoreSession,
        on: Option<&str>,
        expected_version: u64,
        restore: ParsedRestoreClosed,
    ) -> Result<EditLayoutResponse, Trailer> {
        let before = read_layout_doc(session, on)
            .await
            .map_err(map_layout_core_error)?;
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
                Err(err) => return Err(map_layout_core_error(err)),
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
                pane_id: restore.pane_id.as_deref(),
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
                        space_id: place.space_id,
                        tab_id: place.tab_id,
                        pane_id: place.pane_id,
                        moved: false,
                        already_open: true,
                        exited: exited as u32,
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
                    .map_err(map_layout_core_error)?;
                return conflict_response(&latest);
            }
            Err(err) => return Err(map_layout_core_error(err)),
        };
        let snapshot = VersionedSnapshot {
            version,
            value: Some(document),
        };
        for address in &terminals {
            let labels = BTreeMap::from([
                (HERDR_SPACE_LABEL.to_owned(), place.space_id.clone()),
                (HERDR_TAB_LABEL.to_owned(), place.tab_id.clone()),
            ]);
            // Labels only help other clients place the terminal; the layout is already correct.
            let _ = tokio::time::timeout(
                CLOSE_TIMEOUT,
                session.terminal_label(route_terminal_address(on, address), labels),
            )
            .await;
        }
        self.notify(core_id, snapshot.clone()).await;
        settled(
            &snapshot,
            false,
            Some(LayoutRestored {
                space_id: place.space_id,
                tab_id: place.tab_id,
                pane_id: place.pane_id,
                moved,
                already_open: false,
                exited: exited as u32,
            }),
        )
    }

    pub(super) async fn handle_standard_edit(
        &self,
        core_id: &str,
        session: &CoreSession,
        on: Option<&str>,
        expected_version: u64,
        intent: LayoutIntent,
        closing: Option<CloseMode>,
    ) -> Result<EditLayoutResponse, Trailer> {
        let before = read_layout_doc(session, on)
            .await
            .map_err(map_layout_core_error)?;
        if before.version != expected_version {
            return conflict_response(&before);
        }

        self.apply_standard_edit(core_id, session, on, before, intent, closing)
            .await
    }

    async fn apply_standard_edit(
        &self,
        core_id: &str,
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
                        .map_err(map_layout_core_error)?;
                    return conflict_response(&latest);
                }
                Err(err) => return Err(map_layout_core_error(err)),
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
            self.notify(core_id, snapshot.clone()).await;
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

    pub(super) async fn handle_create_terminal(
        &self,
        core_id: &str,
        session: &CoreSession,
        on: Option<&str>,
        expected_version: u64,
        req: ParsedCreateTerminal,
        state_dir: Option<&std::path::Path>,
    ) -> Result<EditLayoutResponse, Trailer> {
        let initial = read_layout_doc(session, on)
            .await
            .map_err(map_layout_core_error)?;
        if let Some(position) = initial
            .value
            .as_ref()
            .and_then(|doc| created_terminal_position(doc, &req.id))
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
                let fallback = (!matches!(req.run, ParsedTerminalLaunch::AgentPreset(_))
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
                    && !matches!(req.run, ParsedTerminalLaunch::AgentPreset(_))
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
        labels.insert(HERDR_SPACE_LABEL.to_owned(), target_space_id);
        labels.insert(HERDR_TAB_LABEL.to_owned(), target_tab_id);
        labels.insert(HERDR_SEEN_LABEL.to_owned(), "0".to_owned());
        if matches!(req.run, ParsedTerminalLaunch::Shell) {
            labels.insert(
                crate::shell_completion::LAUNCH_KIND_LABEL.to_owned(),
                crate::shell_completion::INTERACTIVE_SHELL.to_owned(),
            );
            labels.insert(
                crate::shell_completion::LAUNCH_PANE_LABEL.to_owned(),
                ids.pane_id.clone(),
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
            && let ParsedTerminalLaunch::AgentPreset(preset) = req.run
        {
            let hook_agent = match preset {
                ParsedAgentPreset::Claude => Some("claude"),
                ParsedAgentPreset::Codex => Some("codex"),
                _ => None,
            };
            if let Some(agent_name) = hook_agent {
                let reports = dir.join("codex-chat");
                if let Some(hook) = self
                    .config
                    .agent_launch_hooks
                    .prepare_agent_chat_hook(agent_name, &reports)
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

        let raw_address =
            run_session_terminal(session, on, argv, cwd.clone(), fallback_cwd, labels)
                .await
                .map_err(map_layout_core_error)?;
        let address = strip_machine_address(on, &raw_address);
        let routed_address = route_terminal_address(on, &address);

        let actual_cwd = match session.terminal_get(&routed_address).await {
            Ok(term) if !term.cwd.trim().is_empty() => Some(term.cwd),
            _ => cwd,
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

        let mut current = initial;
        for attempt in 1..=PLACE_ATTEMPTS {
            let edited = edit_layout_document(
                current.version,
                current.value.as_ref(),
                current.version,
                &intent,
                Some(&started),
            );
            let Some(after_doc) = edited.after else {
                reclaim_terminal(session, &routed_address).await;
                let obsolete = matches!(
                    edited.outcome,
                    LayoutEditOutcome::Settled { obsolete: true, .. }
                );
                return settled_response(&current, obsolete, None, None, None);
            };

            let Some(position) = created_terminal_position(&after_doc, &req.id) else {
                reclaim_terminal(session, &routed_address).await;
                return Ok(rejected_response("placement_unavailable"));
            };
            match write_layout_doc(session, on, current.version, after_doc.clone()).await {
                Ok(res) => {
                    let snapshot = VersionedSnapshot {
                        version: res.version,
                        value: Some(after_doc),
                    };
                    self.notify(core_id, snapshot.clone()).await;
                    return terminal_created_response(&snapshot, position, &req.id);
                }
                Err(err) if err.is_conflict() => {
                    let latest = match read_layout_doc(session, on).await {
                        Ok(snap) => snap,
                        Err(read_err) => {
                            reclaim_terminal(session, &routed_address).await;
                            return Err(map_layout_core_error(read_err));
                        }
                    };
                    if let Some(ref latest_doc) = latest.value {
                        if let Some(position) = mounted_terminal_position(latest_doc, &address) {
                            self.notify(core_id, latest.clone()).await;
                            return terminal_created_response(&latest, position, &req.id);
                        }
                        if let Some(position) = created_terminal_position(latest_doc, &req.id) {
                            reclaim_terminal(session, &routed_address).await;
                            return terminal_created_response(&latest, position, &req.id);
                        }
                        if already_placed(latest_doc, &req.id) {
                            reclaim_terminal(session, &routed_address).await;
                            return Ok(rejected_response("placement_unavailable"));
                        }
                    }
                    if attempt >= PLACE_ATTEMPTS {
                        reclaim_terminal(session, &routed_address).await;
                        return conflict_response(&latest);
                    }
                    current = latest;
                }
                Err(err) => {
                    if !err.is_write_outcome_unknown() {
                        reclaim_terminal(session, &routed_address).await;
                    }
                    return Err(map_layout_core_error(err));
                }
            }
        }

        reclaim_terminal(session, &routed_address).await;
        conflict_response(&current)
    }
}
