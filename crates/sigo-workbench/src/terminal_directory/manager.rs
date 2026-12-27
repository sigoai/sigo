use super::*;
pub(super) struct ResolvedCoreTarget {
    pub(super) _socket_path: PathBuf,
    pub(super) session: CoreSession,
    pub(super) machine_name: Option<String>,
}

impl ResolvedCoreTarget {
    pub(super) fn route_address(&self, address: &str) -> String {
        match &self.machine_name {
            Some(machine) => format!("{machine}/{address}"),
            None => address.to_owned(),
        }
    }

    pub(super) fn strip_address(&self, address: &str) -> String {
        if let Some(machine) = &self.machine_name
            && let Some(rest) = address.strip_prefix(&format!("{machine}/"))
            && !rest.is_empty()
        {
            return rest.to_owned();
        }
        address.to_owned()
    }
}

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

    pub(super) fn checkpoint_previews(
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
    pub async fn list_directory(&self, refresh: bool) -> Result<EnvironmentDirectory, DomainError> {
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
            return Err(DomainError::new(
                ErrorKind::Unavailable,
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
                freshness: DirectoryFreshness::Fresh,
                terminals: local_terms.iter().filter_map(project_terminal).collect(),
            });

            let mut seen_machine_ids: HashSet<CoreId> = HashSet::new();
            for machine in &machines_list {
                if machine.id.is_empty() || machine.name.is_empty() {
                    continue;
                }
                let Ok(id) = machine.id.parse::<CoreId>() else {
                    continue;
                };
                if !seen_machine_ids.insert(id.clone()) {
                    continue;
                }
                let chosen =
                    crate::layout::select_machine_by_id(&machines_list, &id).unwrap_or(machine);
                let raw = machine_terms.remove(&chosen.name).unwrap_or_default();
                let freshness = if chosen.state == MachineState::Connected {
                    DirectoryFreshness::Fresh
                } else {
                    DirectoryFreshness::Stale
                };
                projected_cores.push(ProjectedCoreDirectory {
                    core_id: id.clone(),
                    name: chosen.name.clone(),
                    machine: Some(project_machine(chosen, id)),
                    freshness,
                    terminals: raw.iter().filter_map(project_terminal).collect(),
                });
            }
        }

        if projected_cores.is_empty() {
            return Err(DomainError::new(
                ErrorKind::Unavailable,
                codes::CORE_UNAVAILABLE,
                "No reachable herdr-core instance.",
            ));
        }

        let core_status = LocalCoreStatus {
            state: LocalCoreConnectionState::Connected,
            generation,
            freshness: DirectoryFreshness::Fresh,
            last_synced_at_ms: Some(synced_at_ms),
            last_error_stage: None,
            last_error_code: None,
            attempt: Some(0),
            next_retry_at_ms: None,
            suspended: Some(self.config.core_state.is_suspended()),
            last_recovered_at_ms: None,
        };

        Ok(EnvironmentDirectory {
            environment_id: env_info.id,
            name: env_info.name,
            freshness: DirectoryFreshness::Fresh,
            core_status: Some(core_status),
            cores: projected_cores,
        })
    }

    /// Reruns an exited terminal, replacing it in the shared layout and coalescing concurrent calls.
    pub(super) async fn rerun_terminal(
        &self,
        reference: DirectoryTarget,
        environment_id: &EnvironmentId,
        may_control: bool,
    ) -> Result<TerminalId, DomainError> {
        if !may_control {
            return Err(DomainError::new(
                ErrorKind::PermissionDenied,
                codes::CONTROL_DENIED,
                "Control permission is required to rerun a terminal.",
            ));
        }
        if reference.environment != *environment_id {
            return Err(terminal_unavailable_error());
        }

        let key = reference.clone();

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
                return result;
            }
            if rx.changed().await.is_err() {
                return Err(core_unavailable_error());
            }
        }
    }

    /// Ends a program and forgets its terminal. One that is gone already counts as ended.
    pub(super) async fn end_terminal(
        &self,
        reference: DirectoryTarget,
        environment_id: &EnvironmentId,
        may_control: bool,
    ) -> Result<(), DomainError> {
        if !may_control {
            return Err(DomainError::new(
                ErrorKind::PermissionDenied,
                codes::CONTROL_DENIED,
                "Control permission is required to end a terminal.",
            ));
        }
        if reference.environment != *environment_id {
            return Err(terminal_unavailable_error());
        }
        let Some(target) = self.resolve_core_target(&reference.core_id).await else {
            return Err(terminal_unavailable_error());
        };
        let routed = target.route_address(reference.terminal_id.as_str());
        match kill_and_rm_terminal(&target.session, &routed).await {
            Ok(()) => Ok(()),
            Err(err) if err.is_write_outcome_unknown() => Err(DomainError::new(
                ErrorKind::DeadlineExceeded,
                codes::OUTCOME_UNKNOWN,
                "It is not known whether the terminal ended.",
            )),
            Err(err) => Err(DomainError::new(
                ErrorKind::Unavailable,
                codes::CORE_UNAVAILABLE,
                err.to_string(),
            )),
        }
    }

    async fn execute_rerun(&self, reference: &DirectoryTarget) -> Result<TerminalId, DomainError> {
        let Some(target) = self.resolve_core_target(&reference.core_id).await else {
            return Err(DomainError::new(
                ErrorKind::NotFound,
                codes::TERMINAL_UNAVAILABLE,
                "The selected Terminal is unavailable.",
            ));
        };

        let routed_old = target.route_address(reference.terminal_id.as_str());
        let facts =
            match tokio::time::timeout(RERUN_TIMEOUT, target.session.terminal_get(&routed_old))
                .await
            {
                Ok(Ok(term)) => term,
                Ok(Err(CoreError::Rpc(rpc))) if rpc.kind == CoreErrorKind::NotFound => {
                    return Err(DomainError::new(
                        ErrorKind::NotFound,
                        codes::TERMINAL_UNAVAILABLE,
                        "The selected Terminal is unavailable.",
                    ));
                }
                Ok(Err(err)) => {
                    return Err(DomainError::new(
                        ErrorKind::Unavailable,
                        codes::CORE_UNAVAILABLE,
                        err.to_string(),
                    ));
                }
                Err(_) => {
                    return Err(DomainError::new(
                        ErrorKind::Unavailable,
                        codes::CORE_UNAVAILABLE,
                        "Timed out reading terminal state.",
                    ));
                }
            };

        if facts.state != TerminalState::Finished || facts.argv.is_empty() {
            return Err(DomainError::new(
                ErrorKind::NotFound,
                codes::TERMINAL_UNAVAILABLE,
                "Only finished terminals with a reusable command can be rerun.",
            ));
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
                return Err(DomainError::new(
                    ErrorKind::Unavailable,
                    codes::CORE_UNAVAILABLE,
                    err.to_string(),
                ));
            }
            Err(_) => {
                return Err(DomainError::new(
                    ErrorKind::Unavailable,
                    codes::CORE_UNAVAILABLE,
                    "Timed out reading layout document.",
                ));
            }
        };
        let in_layout = initial_doc
            .value
            .as_ref()
            .is_some_and(|doc| layout_shows_terminal(doc, reference.terminal_id.as_str()));
        if !in_layout {
            return Err(DomainError::new(
                ErrorKind::NotFound,
                codes::TERMINAL_UNAVAILABLE,
                "The finished terminal is no longer in the layout.",
            ));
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
                return Err(DomainError::new(
                    ErrorKind::DeadlineExceeded,
                    codes::OUTCOME_UNKNOWN,
                    "Terminal rerun outcome is unknown.",
                ));
            }
            Ok(Err(err)) => {
                return Err(DomainError::new(
                    ErrorKind::Unavailable,
                    codes::CORE_UNAVAILABLE,
                    err.to_string(),
                ));
            }
            Err(_) => {
                return Err(DomainError::new(
                    ErrorKind::DeadlineExceeded,
                    codes::OUTCOME_UNKNOWN,
                    "Terminal rerun outcome is unknown.",
                ));
            }
        };

        let new_address: TerminalId = target.strip_address(&spawned_raw).parse().map_err(|_| {
            DomainError::new(
                ErrorKind::DeadlineExceeded,
                codes::OUTCOME_UNKNOWN,
                "Invalid rerun terminal address.",
            )
        })?;
        let routed_new = target.route_address(new_address.as_str());

        let replaced = match tokio::time::timeout(
            RERUN_TIMEOUT,
            replace_terminal_in_layout(
                &target.session,
                target.machine_name.as_deref(),
                reference.terminal_id.as_str(),
                new_address.as_str(),
            ),
        )
        .await
        {
            Ok(Ok(Some(snapshot))) => {
                self.layout.notify(&reference.core_id, snapshot);
                true
            }
            Ok(Ok(None)) => false,
            Ok(Err(err)) if err.is_write_outcome_unknown() => {
                return Err(DomainError::new(
                    ErrorKind::DeadlineExceeded,
                    codes::OUTCOME_UNKNOWN,
                    "Layout replacement outcome is unknown.",
                ));
            }
            Ok(Err(err)) => {
                best_effort_remove_terminal(&target.session, &routed_new).await;
                return Err(DomainError::new(
                    ErrorKind::Unavailable,
                    codes::CORE_UNAVAILABLE,
                    err.to_string(),
                ));
            }
            Err(_) => {
                return Err(DomainError::new(
                    ErrorKind::DeadlineExceeded,
                    codes::OUTCOME_UNKNOWN,
                    "Layout replacement outcome is unknown.",
                ));
            }
        };

        if !replaced {
            best_effort_remove_terminal(&target.session, &routed_new).await;
            return Err(DomainError::new(
                ErrorKind::NotFound,
                codes::TERMINAL_UNAVAILABLE,
                "The finished terminal was removed from the layout before swap.".to_owned(),
            ));
        }

        // Remove the old exited record so repeated reruns do not accumulate stale entries.
        best_effort_remove_terminal(&target.session, &routed_old).await;
        Ok(new_address)
    }

    /// Reads the retained plain-text final screen of a finished terminal (never attached or viewed).
    pub(super) async fn read_finished_screen(
        &self,
        reference: DirectoryTarget,
        environment_id: &EnvironmentId,
    ) -> Result<String, DomainError> {
        if reference.environment != *environment_id {
            return Err(terminal_unavailable_error());
        }

        let fut = async {
            let Some(target) = self.resolve_core_target(&reference.core_id).await else {
                return Err(terminal_unavailable_error());
            };
            let routed = target.route_address(reference.terminal_id.as_str());
            let facts = match target.session.terminal_get(&routed).await {
                Ok(term) => term,
                Err(CoreError::Rpc(rpc)) if rpc.kind == CoreErrorKind::NotFound => {
                    return Err(terminal_unavailable_error());
                }
                Err(_) => return Err(core_unavailable_error()),
            };
            if facts.state != TerminalState::Finished {
                return Err(terminal_unavailable_error());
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
                Ok(res) => Ok(res.text),
                Err(CoreError::Rpc(rpc)) if rpc.kind == CoreErrorKind::NotFound => {
                    Err(terminal_unavailable_error())
                }
                Err(_) => Err(core_unavailable_error()),
            }
        };

        fut.await
    }

    /// Owner-only Desktop screenshot staging into a local core terminal's files directory.
    pub(super) async fn stage_screenshot(
        &self,
        target: DirectoryTarget,
        name: String,
        data: Vec<u8>,
        environment_id: &EnvironmentId,
    ) -> Result<String, DomainError> {
        if target.environment != *environment_id || target.terminal_id.as_str().contains('/') {
            return Err(invalid_request_error("Invalid screenshot target."));
        }
        if !is_valid_upload_name(&name) {
            return Err(invalid_request_error("Invalid screenshot file name."));
        }
        let Some(image_type) = image_type_for_name(&name) else {
            return Err(invalid_request_error("Unsupported screenshot file type."));
        };
        if data.is_empty()
            || data.len() > MAX_TERMINAL_IMAGE_BYTES
            || !valid_terminal_image(&data, image_type)
        {
            return Err(invalid_request_error(
                "Invalid or oversized screenshot image.",
            ));
        }

        let Some((socket_path, session)) = self.streams.find_core_session(&target.core_id).await
        else {
            return Err(terminal_unavailable_error());
        };

        let facts = match session.terminal_get(target.terminal_id.as_str()).await {
            Ok(term) => term,
            Err(CoreError::Rpc(rpc)) if rpc.kind == CoreErrorKind::NotFound => {
                return Err(terminal_unavailable_error());
            }
            Err(_) => return Err(terminal_unavailable_error()),
        };

        let (Some(pid), created_ms) = (facts.pid, facts.created_ms) else {
            return Err(terminal_unavailable_error());
        };
        if facts.state != TerminalState::Live || pid == 0 {
            return Err(terminal_unavailable_error());
        }

        let path = upload_local_core_file(
            &socket_path,
            &target.core_id,
            &target.terminal_id,
            &name,
            &data,
            pid,
            created_ms,
        )
        .await
        .map_err(|()| terminal_unavailable_error())?;

        Ok(path)
    }

    pub(super) async fn fetch_preview_map(
        &self,
        targets: &[DirectoryTarget],
        environment_id: &EnvironmentId,
        max_lines: usize,
    ) -> HashMap<String, String> {
        let mut previews = HashMap::new();
        for target_ref in targets {
            if target_ref.environment != *environment_id {
                continue;
            }
            let Some(core_target) = self.resolve_core_target(&target_ref.core_id).await else {
                continue;
            };
            let routed = core_target.route_address(target_ref.terminal_id.as_str());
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

    pub(super) async fn resolve_core_target(&self, core_id: &CoreId) -> Option<ResolvedCoreTarget> {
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
