use super::*;
use sigo_types::id::{CoreId, EnvironmentId};

impl TerminalDirectoryManager {
    pub fn new(
        config: Config,
        streams: TerminalStreams,
        hub: EnvironmentProjectionHub,
        layout: LayoutManager,
    ) -> Self {
        Self {
            config,
            streams,
            hub,
            layout,
            pending_reruns: Arc::new(Mutex::new(HashMap::new())),
            preview_replays: Arc::new(StdMutex::new(HashMap::new())),
        }
    }

    pub fn config(&self) -> &Config {
        &self.config
    }

    fn checkpoint_previews(
        &self,
        key: &str,
        previews: &HashMap<String, String>,
        resume: Option<&PreviewTopicCursor>,
    ) -> (PreviewTopicCursor, Option<HashMap<String, String>>) {
        let mut guard = self.preview_replays.lock_unpoisoned();
        if !guard.contains_key(key)
            && guard.len() >= MAX_PREVIEW_REPLAY_KEYS
            && let Some(evict) = guard.keys().next().cloned()
        {
            guard.remove(&evict);
        }
        let replay = guard
            .entry(key.to_owned())
            .or_insert_with(PreviewTopicReplay::new);
        let resumed = resume.and_then(|c| replay.find(c));
        let cursor = replay.checkpoint(previews);
        (cursor, resumed)
    }

    /// Lists all local cores, Remote machines, and their live/finished terminals.
    pub async fn list_directory(&self, refresh: bool) -> Result<ListDirectoryResponse, Trailer> {
        let env_info = self.config.environment_scope.local_environment().await;
        if !refresh
            && let Some(cached) = self
                .hub
                .current_directory(&env_info.id, &env_info.name)
                .await
        {
            return Ok(cached);
        }

        let cores = self.streams.live_core_sessions().await;
        if cores.is_empty() {
            return Err(Trailer::error(
                StatusCode::Unavailable,
                codes::CORE_UNAVAILABLE,
                "No reachable herdr-core instance.",
            ));
        }

        let synced_at_ms = SystemClock.now().0;
        let generation = self.config.core_state.selection_generation().max(1);
        let mut projected_cores = Vec::with_capacity(cores.len());

        for (core_id, socket_path, session) in cores {
            let Ok(list) = session
                .terminal_list(TerminalListParams {
                    all: Some(true),
                    labels: None,
                })
                .await
            else {
                continue;
            };

            let core_name = core_display_name(&socket_path);

            let mut local_terms = Vec::new();
            let mut machine_terms: HashMap<String, Vec<CoreTerminal>> = HashMap::new();
            for term in &list.terminals {
                if let Some((machine_name, stripped_addr)) = term.address.split_once('/') {
                    if !machine_name.is_empty() && !stripped_addr.is_empty() {
                        let mut cloned = term.clone();
                        stripped_addr.clone_into(&mut cloned.address);
                        machine_terms
                            .entry(machine_name.to_owned())
                            .or_default()
                            .push(cloned);
                    }
                } else {
                    local_terms.push(term.clone());
                }
            }

            let machines_list = session
                .machine_list()
                .await
                .map(|r| r.machines)
                .unwrap_or_default();

            if refresh {
                self.hub
                    .apply_manual_refresh(
                        &self.streams,
                        &core_id,
                        &core_name,
                        &session,
                        &list.terminals,
                        &machines_list,
                        &env_info.id,
                    )
                    .await;
            }

            projected_cores.push(ProjectedCoreDirectory {
                core_id,
                name: core_name,
                machine: None,
                freshness: DirectoryFreshness::Fresh as i32,
                terminals: local_terms.iter().map(project_terminal).collect(),
            });

            let mut seen_machine_ids: HashSet<String> = HashSet::new();
            for machine in &machines_list {
                if machine.id.is_empty() || machine.name.is_empty() {
                    continue;
                }
                if !seen_machine_ids.insert(machine.id.clone()) {
                    continue;
                }
                let chosen = crate::layout::select_machine_by_id(
                    &machines_list,
                    &machine
                        .id
                        .parse()
                        .map_err(|_| invalid_request_trailer("Invalid core ID."))?,
                )
                .unwrap_or(machine);
                let raw = machine_terms.remove(&chosen.name).unwrap_or_default();
                let freshness = if chosen.state == MachineState::Connected {
                    DirectoryFreshness::Fresh as i32
                } else {
                    DirectoryFreshness::Stale as i32
                };
                projected_cores.push(ProjectedCoreDirectory {
                    core_id: chosen.id.clone(),
                    name: chosen.name.clone(),
                    machine: Some(project_machine(chosen)),
                    freshness,
                    terminals: raw.iter().map(project_terminal).collect(),
                });
            }
        }

        if projected_cores.is_empty() {
            return Err(Trailer::error(
                StatusCode::Unavailable,
                codes::CORE_UNAVAILABLE,
                "No reachable herdr-core instance.",
            ));
        }

        let core_status = LocalCoreStatus {
            state: LocalCoreConnectionState::Connected as i32,
            generation,
            freshness: DirectoryFreshness::Fresh as i32,
            last_synced_at_ms: Some(synced_at_ms),
            last_error_stage: None,
            last_error_code: None,
            attempt: Some(0),
            next_retry_at_ms: None,
            suspended: Some(self.config.core_state.is_suspended()),
            last_recovered_at_ms: None,
        };

        Ok(ListDirectoryResponse {
            directory: Some(EnvironmentDirectory {
                environment_id: env_info.id.into_inner(),
                name: env_info.name,
                freshness: DirectoryFreshness::Fresh as i32,
                core_status: Some(core_status),
                cores: projected_cores,
            }),
        })
    }

    /// Reruns an exited terminal, replacing it in the shared layout and coalescing concurrent calls.
    pub async fn rerun_terminal(
        &self,
        req: RerunTerminalRequest,
        environment_id: &EnvironmentId,
        may_control: bool,
    ) -> Result<RerunTerminalResponse, Trailer> {
        let reference = validate_terminal_ref(req.reference.as_ref())?;
        if !may_control {
            return Err(Trailer::error(
                StatusCode::PermissionDenied,
                codes::CONTROL_DENIED,
                "Control permission is required to rerun a terminal.",
            ));
        }
        if reference.environment_id != environment_id.as_str() {
            return Err(terminal_unavailable_trailer());
        }

        let key = format!(
            "{}\0{}\0{}",
            reference.environment_id, reference.core_id, reference.terminal_id
        );

        let mut rx = {
            let mut map = self.pending_reruns.lock().await;
            if let Some(existing) = map.get(&key) {
                existing.clone()
            } else {
                let (tx, rx) = watch::channel(None);
                map.insert(key.clone(), rx.clone());
                let mgr = self.clone();
                let key_owned = key.clone();
                let target_ref = reference.clone();
                let tasks = self.config.tasks.clone();
                // Run independently of any single caller's cancellation to avoid orphaned terminals.
                tasks.spawn(async move {
                    let result = mgr.execute_rerun(&target_ref).await;
                    let _ = tx.send(Some(result));
                    let mut guard = mgr.pending_reruns.lock().await;
                    guard.remove(&key_owned);
                });
                rx
            }
        };

        loop {
            if let Some(result) = rx.borrow().clone() {
                return match result {
                    Ok(terminal_id) => Ok(RerunTerminalResponse { terminal_id }),
                    Err(err) => Err(err.into_trailer()),
                };
            }
            if rx.changed().await.is_err() {
                return Err(core_unavailable_trailer());
            }
        }
    }

    /// Ends a program and forgets its terminal. One that is gone already counts as ended.
    pub async fn end_terminal(
        &self,
        req: EndTerminalRequest,
        environment_id: &EnvironmentId,
        may_control: bool,
    ) -> Result<EndTerminalResponse, Trailer> {
        let reference = validate_terminal_ref(req.reference.as_ref())?;
        if !may_control {
            return Err(Trailer::error(
                StatusCode::PermissionDenied,
                codes::CONTROL_DENIED,
                "Control permission is required to end a terminal.",
            ));
        }
        if reference.environment_id != environment_id.as_str() {
            return Err(terminal_unavailable_trailer());
        }
        let Some(target) = self
            .resolve_core_target(
                &reference
                    .core_id
                    .parse()
                    .map_err(|_| invalid_request_trailer("Invalid core ID."))?,
            )
            .await
        else {
            return Err(terminal_unavailable_trailer());
        };
        let routed = target.route_address(&reference.terminal_id);
        match kill_and_rm_terminal(&target.session, &routed).await {
            Ok(()) => Ok(EndTerminalResponse {}),
            Err(err) if err.is_write_outcome_unknown() => Err(Trailer::error(
                StatusCode::DeadlineExceeded,
                codes::OUTCOME_UNKNOWN,
                "It is not known whether the terminal ended.",
            )),
            Err(err) => Err(Trailer::error(
                StatusCode::Unavailable,
                codes::CORE_UNAVAILABLE,
                err.to_string(),
            )),
        }
    }

    async fn execute_rerun(&self, reference: &TerminalRef) -> Result<String, RerunError> {
        let Some(target) = self
            .resolve_core_target(
                &reference
                    .core_id
                    .parse()
                    .map_err(|_| invalid_request_trailer("Invalid core ID."))?,
            )
            .await
        else {
            return Err(RerunError {
                status: StatusCode::NotFound,
                domain_code: codes::TERMINAL_UNAVAILABLE,
                message: "The selected Terminal is unavailable.".to_owned(),
            });
        };

        let routed_old = target.route_address(&reference.terminal_id);
        let facts =
            match tokio::time::timeout(RERUN_TIMEOUT, target.session.terminal_get(&routed_old))
                .await
            {
                Ok(Ok(term)) => term,
                Ok(Err(CoreError::Rpc(rpc))) if rpc.kind == CoreErrorKind::NotFound => {
                    return Err(RerunError {
                        status: StatusCode::NotFound,
                        domain_code: codes::TERMINAL_UNAVAILABLE,
                        message: "The selected Terminal is unavailable.".to_owned(),
                    });
                }
                Ok(Err(err)) => {
                    return Err(RerunError {
                        status: StatusCode::Unavailable,
                        domain_code: codes::CORE_UNAVAILABLE,
                        message: err.to_string(),
                    });
                }
                Err(_) => {
                    return Err(RerunError {
                        status: StatusCode::Unavailable,
                        domain_code: codes::CORE_UNAVAILABLE,
                        message: "Timed out reading terminal state.".to_owned(),
                    });
                }
            };

        if facts.state != TerminalState::Finished || facts.argv.is_empty() {
            return Err(RerunError {
                status: StatusCode::NotFound,
                domain_code: codes::TERMINAL_UNAVAILABLE,
                message: "Only finished terminals with a reusable command can be rerun.".to_owned(),
            });
        }

        // Verify the old terminal is still placed in the shared layout before spawning a replacement.
        let initial_doc = match tokio::time::timeout(
            RERUN_TIMEOUT,
            read_layout_doc_for_target(&target.session, target.machine_name.as_deref()),
        )
        .await
        {
            Ok(Ok(doc)) => doc,
            Ok(Err(err)) => {
                return Err(RerunError {
                    status: StatusCode::Unavailable,
                    domain_code: codes::CORE_UNAVAILABLE,
                    message: err.to_string(),
                });
            }
            Err(_) => {
                return Err(RerunError {
                    status: StatusCode::Unavailable,
                    domain_code: codes::CORE_UNAVAILABLE,
                    message: "Timed out reading layout document.".to_owned(),
                });
            }
        };
        let in_layout = initial_doc
            .value
            .as_ref()
            .is_some_and(|doc| layout_shows_terminal(doc, &reference.terminal_id));
        if !in_layout {
            return Err(RerunError {
                status: StatusCode::NotFound,
                domain_code: codes::TERMINAL_UNAVAILABLE,
                message: "The finished terminal is no longer in the layout.".to_owned(),
            });
        }

        let mut labels: BTreeMap<String, String> = facts.labels.into_iter().collect();
        labels.insert(HERDR_SEEN_LABEL.to_owned(), "0".to_owned());

        let run_params = TerminalRunParams {
            argv: Some(facts.argv),
            cwd: (!facts.cwd.is_empty()).then_some(facts.cwd),
            name: facts.name.filter(|s| !s.is_empty()),
            labels: Some(labels),
            keep: Some(facts.keep),
            on: target.machine_name.clone(),
            ..Default::default()
        };

        let spawned_raw = match tokio::time::timeout(
            RERUN_TIMEOUT,
            target.session.terminal_run(run_params),
        )
        .await
        {
            Ok(Ok(res)) => res.address,
            Ok(Err(err)) if err.is_write_outcome_unknown() => {
                return Err(RerunError {
                    status: StatusCode::DeadlineExceeded,
                    domain_code: codes::OUTCOME_UNKNOWN,
                    message: "Terminal rerun outcome is unknown.".to_owned(),
                });
            }
            Ok(Err(err)) => {
                return Err(RerunError {
                    status: StatusCode::Unavailable,
                    domain_code: codes::CORE_UNAVAILABLE,
                    message: err.to_string(),
                });
            }
            Err(_) => {
                return Err(RerunError {
                    status: StatusCode::DeadlineExceeded,
                    domain_code: codes::OUTCOME_UNKNOWN,
                    message: "Terminal rerun outcome is unknown.".to_owned(),
                });
            }
        };

        let new_address = target.strip_address(&spawned_raw);
        let routed_new = target.route_address(&new_address);

        let replaced = match tokio::time::timeout(
            RERUN_TIMEOUT,
            replace_terminal_in_layout(
                &target.session,
                target.machine_name.as_deref(),
                &reference.terminal_id,
                &new_address,
            ),
        )
        .await
        {
            Ok(Ok(Some(snapshot))) => {
                self.layout.notify(
                    &reference
                        .core_id
                        .parse()
                        .map_err(|_| invalid_request_trailer("Invalid core ID."))?,
                    snapshot,
                );
                true
            }
            Ok(Ok(None)) => false,
            Ok(Err(err)) if err.is_write_outcome_unknown() => {
                return Err(RerunError {
                    status: StatusCode::DeadlineExceeded,
                    domain_code: codes::OUTCOME_UNKNOWN,
                    message: "Layout replacement outcome is unknown.".to_owned(),
                });
            }
            Ok(Err(err)) => {
                best_effort_remove_terminal(&target.session, &routed_new).await;
                return Err(RerunError {
                    status: StatusCode::Unavailable,
                    domain_code: codes::CORE_UNAVAILABLE,
                    message: err.to_string(),
                });
            }
            Err(_) => {
                return Err(RerunError {
                    status: StatusCode::DeadlineExceeded,
                    domain_code: codes::OUTCOME_UNKNOWN,
                    message: "Layout replacement outcome is unknown.".to_owned(),
                });
            }
        };

        if !replaced {
            best_effort_remove_terminal(&target.session, &routed_new).await;
            return Err(RerunError {
                status: StatusCode::NotFound,
                domain_code: codes::TERMINAL_UNAVAILABLE,
                message: "The finished terminal was removed from the layout before swap."
                    .to_owned(),
            });
        }

        // Remove the old exited record so repeated reruns do not accumulate stale entries.
        best_effort_remove_terminal(&target.session, &routed_old).await;
        Ok(new_address)
    }

    /// Reads the retained plain-text final screen of a finished terminal (never attached or viewed).
    pub async fn read_finished_screen(
        &self,
        req: ReadFinishedScreenRequest,
        environment_id: &EnvironmentId,
        ctx: &RpcContext,
    ) -> Result<ReadFinishedScreenResponse, Trailer> {
        let reference = validate_terminal_ref(req.reference.as_ref())?;
        if reference.environment_id != environment_id.as_str() {
            return Err(terminal_unavailable_trailer());
        }

        let fut = async {
            let Some(target) = self
                .resolve_core_target(
                    &reference
                        .core_id
                        .parse()
                        .map_err(|_| invalid_request_trailer("Invalid core ID."))?,
                )
                .await
            else {
                return Err(terminal_unavailable_trailer());
            };
            let routed = target.route_address(&reference.terminal_id);
            let facts = match target.session.terminal_get(&routed).await {
                Ok(term) => term,
                Err(CoreError::Rpc(rpc)) if rpc.kind == CoreErrorKind::NotFound => {
                    return Err(terminal_unavailable_trailer());
                }
                Err(_) => return Err(core_unavailable_trailer()),
            };
            if facts.state != TerminalState::Finished {
                return Err(terminal_unavailable_trailer());
            }
            let screen = target
                .session
                .terminal_read(TerminalReadParams {
                    caller: None,
                    lines: Some(0),
                    terminal: routed,
                })
                .await;
            match screen {
                Ok(res) => Ok(ReadFinishedScreenResponse { text: res.text }),
                Err(CoreError::Rpc(rpc)) if rpc.kind == CoreErrorKind::NotFound => {
                    Err(terminal_unavailable_trailer())
                }
                Err(_) => Err(core_unavailable_trailer()),
            }
        };

        if ctx.is_cancelled() {
            return Err(if ctx.is_revoked() {
                session_required_trailer()
            } else {
                Trailer::error(StatusCode::Cancelled, "", "Request cancelled.")
            });
        }
        let out = tokio::select! {
            res = fut => res,
            () = ctx.cancelled() => {
                return Err(if ctx.is_revoked() {
                    session_required_trailer()
                } else {
                    Trailer::error(StatusCode::Cancelled, "", "Request cancelled.")
                });
            }
        };
        if ctx.is_revoked() {
            Err(session_required_trailer())
        } else {
            out
        }
    }

    /// Reads a batch of trimmed read-only screen previews without taking control.
    pub async fn read_terminal_previews(
        &self,
        req: ReadTerminalPreviewsRequest,
        environment_id: &EnvironmentId,
    ) -> Result<ReadTerminalPreviewsResponse, Trailer> {
        let (targets, max_lines) = validate_preview_request(&req.references, req.lines)?;
        let previews = self
            .fetch_preview_map(&targets, environment_id, max_lines)
            .await;
        Ok(ReadTerminalPreviewsResponse { previews })
    }

    /// Streams an initial preview snapshot followed by debounced deltas on terminal output.
    pub async fn stream_terminal_previews(
        &self,
        parsed: StreamTerminalPreviewsRequest,
        sink: ResponseSink<StreamTerminalPreviewsResponse>,
        ctx: &RpcContext,
        environment_id: EnvironmentId,
    ) -> Result<(), Trailer> {
        let (targets, max_lines) = validate_preview_request(&parsed.references, parsed.lines)?;

        let mut current = self
            .fetch_preview_map(&targets, &environment_id, max_lines)
            .await;
        if ctx.is_cancelled() {
            return if ctx.is_revoked() {
                Err(session_required_trailer())
            } else {
                Ok(())
            };
        }

        let topic_mode = parsed.resume_cursor.is_some();
        let replay_key = preview_replay_key(&targets, &environment_id, max_lines);
        let (initial_cursor, resumed_previews) =
            self.checkpoint_previews(&replay_key, &current, parsed.resume_cursor.as_ref());

        let mut revision: u64 = initial_cursor.seq.max(1);
        if topic_mode {
            if let Some(before) = resumed_previews {
                if let Some(delta) = diff_preview_maps(&before, &current) {
                    let delta_msg = StreamTerminalPreviewsResponse {
                        revision,
                        cursor: Some(initial_cursor.clone()),
                        event: Some(stream_terminal_previews_response::Event::Delta(delta)),
                    };
                    if sink.send(&delta_msg).await.is_err() {
                        return Ok(());
                    }
                }
            } else {
                let initial = StreamTerminalPreviewsResponse {
                    revision,
                    cursor: Some(initial_cursor.clone()),
                    event: Some(stream_terminal_previews_response::Event::Snapshot(
                        ReadTerminalPreviewsResponse {
                            previews: current.clone(),
                        },
                    )),
                };
                if sink.send(&initial).await.is_err() {
                    return Ok(());
                }
            }
            let caught_up = StreamTerminalPreviewsResponse {
                revision,
                cursor: Some(initial_cursor.clone()),
                event: Some(stream_terminal_previews_response::Event::CaughtUp(
                    TerminalPreviewCaughtUp {
                        cursor: Some(initial_cursor),
                    },
                )),
            };
            if sink.send(&caught_up).await.is_err() {
                return Ok(());
            }
        } else {
            let initial = StreamTerminalPreviewsResponse {
                revision,
                cursor: Some(initial_cursor),
                event: Some(stream_terminal_previews_response::Event::Snapshot(
                    ReadTerminalPreviewsResponse {
                        previews: current.clone(),
                    },
                )),
            };
            if sink.send(&initial).await.is_err() {
                return Ok(());
            }
        }

        // Spawn passive observe-only invalidation watchers for each targeted terminal in this environment.
        // They never request a viewer lease or send input, and drop immediately when the stream ends.
        let invalidation = Arc::new(Notify::new());
        let (stop_tx, stop_rx) = watch::channel(false);
        let mut watcher_tasks = tokio::task::JoinSet::new();
        for target_ref in targets
            .iter()
            .filter(|r| r.environment_id == environment_id.as_str())
        {
            let mgr = self.clone();
            let ref_clone = target_ref.clone();
            let notify = Arc::clone(&invalidation);
            let mut stop = stop_rx.clone();
            watcher_tasks.spawn(async move {
                let Some(core_target) = mgr
                    .resolve_core_target(&ref_clone.core_id.parse().ok()?)
                    .await
                else {
                    return;
                };
                if !core_target.session.is_framed() {
                    return;
                }
                let routed = core_target.route_address(&ref_clone.terminal_id);
                let params = TerminalAttachParams {
                    caller: None,
                    cols: 80,
                    display: None,
                    history: Some(0),
                    observe: Some(true),
                    resize_notifications: Some(false),
                    resumed: None,
                    rows: 24,
                    terminal: routed,
                    size_control: None,
                };
                let Ok(mut channel) = core_target
                    .session
                    .attach_terminal(params, Some(Duration::from_secs(5)))
                    .await
                else {
                    return;
                };
                loop {
                    tokio::select! {
                        _ = stop.wait_for(|&v| v) => break,
                        frame = channel.next_frame() => {
                            notify.notify_one();
                            if frame.is_none() {
                                break;
                            }
                        }
                    }
                }
            });
        }

        let stream_result = loop {
            if ctx.is_cancelled() {
                break if ctx.is_revoked() {
                    Err(session_required_trailer())
                } else {
                    Ok(())
                };
            }

            tokio::select! {
                () = ctx.cancelled() => {
                    break if ctx.is_revoked() {
                        Err(session_required_trailer())
                    } else {
                        Ok(())
                    };
                }
                () = invalidation.notified() => {
                    // Coalesce bursty PTY output before re-reading plain screen text.
                    tokio::select! {
                        () = ctx.cancelled() => {
                            break if ctx.is_revoked() {
                                Err(session_required_trailer())
                            } else {
                                Ok(())
                            };
                        }
                        () = tokio::time::sleep(PREVIEW_REFRESH_DELAY) => {}
                    }
                    if ctx.is_revoked() {
                        break Err(session_required_trailer());
                    }
                    let next = self
                        .fetch_preview_map(&targets, &environment_id, max_lines)
                        .await;
                    if let Some(delta) = diff_preview_maps(&current, &next) {
                        current = next;
                        let (next_cursor, _) = self.checkpoint_previews(&replay_key, &current, None);
                        revision = next_cursor.seq.max(revision.saturating_add(1));
                        let msg = StreamTerminalPreviewsResponse {
                            revision,
                            cursor: Some(next_cursor),
                            event: Some(stream_terminal_previews_response::Event::Delta(delta)),
                        };
                        if sink.send(&msg).await.is_err() {
                            break Ok(());
                        }
                    }
                }
            }
        };

        let _ = stop_tx.send_replace(true);
        watcher_tasks.abort_all();
        stream_result
    }

    /// Owner-only Desktop screenshot staging into a local core terminal's files directory.
    pub async fn stage_screenshot(
        &self,
        req: StageScreenshotRequest,
        environment_id: &EnvironmentId,
    ) -> Result<StageScreenshotResponse, Trailer> {
        let target = validate_terminal_ref(req.target.as_ref())?;
        if target.environment_id != environment_id.as_str() || target.terminal_id.contains('/') {
            return Err(invalid_request_trailer("Invalid screenshot target."));
        }
        if !is_valid_upload_name(&req.name) {
            return Err(invalid_request_trailer("Invalid screenshot file name."));
        }
        let Some(image_type) = image_type_for_name(&req.name) else {
            return Err(invalid_request_trailer("Unsupported screenshot file type."));
        };
        if req.data.is_empty()
            || req.data.len() > MAX_TERMINAL_IMAGE_BYTES
            || !valid_terminal_image(&req.data, image_type)
        {
            return Err(invalid_request_trailer(
                "Invalid or oversized screenshot image.",
            ));
        }

        let Some((socket_path, session)) = self
            .streams
            .find_core_session(
                &target
                    .core_id
                    .parse()
                    .map_err(|_| invalid_request_trailer("Invalid core ID."))?,
            )
            .await
        else {
            return Err(terminal_unavailable_trailer());
        };

        let facts = match session.terminal_get(&target.terminal_id).await {
            Ok(term) => term,
            Err(CoreError::Rpc(rpc)) if rpc.kind == CoreErrorKind::NotFound => {
                return Err(terminal_unavailable_trailer());
            }
            Err(_) => return Err(terminal_unavailable_trailer()),
        };

        let (Some(pid), created_ms) = (facts.pid, facts.created_ms) else {
            return Err(terminal_unavailable_trailer());
        };
        if facts.state != TerminalState::Live || pid == 0 {
            return Err(terminal_unavailable_trailer());
        }

        let path = upload_local_core_file(
            &socket_path,
            &target
                .core_id
                .parse()
                .map_err(|_| invalid_request_trailer("Invalid core ID."))?,
            &target.terminal_id,
            &req.name,
            &req.data,
            pid,
            created_ms,
        )
        .await
        .map_err(|()| terminal_unavailable_trailer())?;

        Ok(StageScreenshotResponse { path })
    }

    async fn fetch_preview_map(
        &self,
        targets: &[TerminalRef],
        environment_id: &EnvironmentId,
        max_lines: usize,
    ) -> HashMap<String, String> {
        let mut previews = HashMap::new();
        for target_ref in targets {
            if target_ref.environment_id != environment_id.as_str() {
                continue;
            }
            let Some(core_target) = self
                .resolve_core_target(&target_ref.core_id.parse().ok()?)
                .await
            else {
                continue;
            };
            let routed = core_target.route_address(&target_ref.terminal_id);
            let Ok(res) = core_target
                .session
                .terminal_read(TerminalReadParams {
                    caller: None,
                    lines: Some(0),
                    terminal: routed,
                })
                .await
            else {
                continue;
            };
            let key = format!("{}:{}", target_ref.core_id, target_ref.terminal_id);
            previews.insert(key, trim_preview_screen(&res.text, max_lines));
        }
        previews
    }

    async fn resolve_core_target(&self, core_id: &CoreId) -> Option<ResolvedCoreTarget> {
        let cores = self.streams.live_core_sessions().await;
        if let Some((_, socket_path, session)) = cores.iter().find(|(id, _, _)| id == core_id) {
            return Some(ResolvedCoreTarget {
                _socket_path: socket_path.clone(),
                session: session.clone(),
                machine_name: None,
            });
        }
        for (_, socket_path, session) in &cores {
            let Ok(machines) = session.machine_list().await else {
                continue;
            };
            if let Some(machine) = crate::layout::select_machine_by_id(&machines.machines, core_id)
                && machine.state == MachineState::Connected
            {
                return Some(ResolvedCoreTarget {
                    _socket_path: socket_path.clone(),
                    session: session.clone(),
                    machine_name: Some(machine.name.clone()),
                });
            }
        }
        None
    }
}
