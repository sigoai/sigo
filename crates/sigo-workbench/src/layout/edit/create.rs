use super::{
    BTreeMap, CoreError, CoreErrorKind, CoreId, CoreSession, CreateBinding, CreateProgress,
    CreateTerminalPlacement, DomainError, Duration, ErrorKind, HERDR_SEEN_LABEL, HERDR_SPACE_LABEL,
    HERDR_TAB_LABEL, LayoutEditOutcome, LayoutIntent, LayoutIntentId, LayoutManager, LayoutResult,
    MutexExt, PLACE_ATTEMPTS, ParsedAgentPreset, ParsedCreateTerminal, ParsedTerminalLaunch, Path,
    StartedTerminal, TERMINAL_NAME_LABEL, TerminalId, TerminalListParams, TerminalState, Uuid,
    VersionedSnapshot, already_placed, codes, conflict_response, created_terminal_position,
    edit_layout_document, home_dir, invalid_req, is_existing_dir, layout_ids,
    layout_shows_terminal, login_shell, map_layout_core_error, read_layout_doc,
    read_remote_terminal_cwd, read_terminal_cwd, reclaim_terminal, rejected_response,
    remote_is_existing_dir, resolve_placement_target, route_terminal_address, run_session_terminal,
    settled_response, strip_machine_address, terminal_created_response, write_layout_doc,
};

// Assigned at launch so terminal.list can identify a specific dispatch after reply loss.
const CREATE_LAUNCH_LABEL: &str = "sigo.create-launch";
const RECONCILE_DELAYS_MS: [u64; 4] = [0, 250, 500, 1000];

impl LayoutManager {
    pub(super) async fn run_create_operation(
        &self,
        core_id: &CoreId,
        session: &CoreSession,
        on: Option<&str>,
        expected_version: u64,
        req: ParsedCreateTerminal,
        state_dir: Option<&Path>,
    ) -> Result<LayoutResult, DomainError> {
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
                            address: strip_machine_address(on.as_deref(), &term.address)
                                .parse()
                                .ok()?,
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
    ) -> Result<LayoutResult, DomainError> {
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
                    created_terminal_position(doc, intent_id, Some(binding.address.as_str()))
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
    async fn handle_create_terminal(
        &self,
        core_id: &CoreId,
        session: &CoreSession,
        on: Option<&str>,
        expected_version: u64,
        req: ParsedCreateTerminal,
        state_dir: Option<&Path>,
        progress: &mut CreateProgress,
    ) -> Result<LayoutResult, DomainError> {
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
            return Ok(conflict_response(&initial));
        }

        let initial_doc = initial
            .value
            .clone()
            .unwrap_or_else(|| serde_json::json!({ "spaces": [] }));
        if already_placed(&initial_doc, &req.id) {
            return Ok(rejected_response("placement_unavailable"));
        }

        let Some(target) = resolve_placement_target(&initial_doc, &req.placement) else {
            return Ok(settled_response(&initial, true, None, None, None));
        };

        let (cwd, fallback_cwd) = match create_directories(session, on, &req, &target).await {
            Ok(dirs) => dirs,
            Err(code) => return Ok(rejected_response(code)),
        };
        let mut labels = placement_labels(&req)?;

        let mut agent_extra_args: Vec<String> = Vec::new();
        if on.is_none()
            && let Some(dir) = state_dir
            && let ParsedTerminalLaunch::AgentPreset(preset, _) = &req.run
        {
            let hook_agent = match preset {
                ParsedAgentPreset::Claude => Some("claude"),
                ParsedAgentPreset::Codex => Some("codex"),
                ParsedAgentPreset::Pi => Some("pi"),
                ParsedAgentPreset::OpenCode | ParsedAgentPreset::Antigravity => None,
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
                    address: parse_launch_address(on, &launch.address)?,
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
            let routed_address = route_terminal_address(on, address.as_str());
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
            if layout_shows_terminal(doc, address.as_str()) {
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
                return Ok(settled_response(&current, true, None, None, None));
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
                return Ok(settled_response(&current, obsolete, None, None, None));
            };

            let Some(position) =
                created_terminal_position(&after_doc, &req.id, Some(address.as_str()))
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
                            created_terminal_position(latest_doc, &req.id, Some(address.as_str()))
                        {
                            self.notify(core_id, latest.clone());
                            return terminal_created_response(&latest, position, &req.id);
                        }
                        if layout_shows_terminal(latest_doc, address.as_str()) {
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
        let address = binding.address.as_str();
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
    pub(in crate::layout) async fn exists(&self, session: &CoreSession, on: Option<&str>) -> bool {
        let routed = route_terminal_address(on, self.address.as_str());
        session
            .terminal_get(&routed)
            .await
            .is_ok_and(|term| term.address == routed && term.created_ms == self.created_ms)
    }
}

async fn create_directories(
    session: &CoreSession,
    on: Option<&str>,
    req: &ParsedCreateTerminal,
    target: &herdr_client::layout::PlacementTargetInfo,
) -> Result<(Option<String>, Option<String>), &'static str> {
    let inherit = matches!(
        req.placement,
        CreateTerminalPlacement::TabCurrentDirectory { .. }
            | CreateTerminalPlacement::SplitCurrentDirectory { .. }
    );
    if (inherit || on.is_some()) && (req.worktree.is_some() || req.new_worktree.is_some()) {
        return Err("invalid_worktree");
    }

    let (mut cwd, fallback_cwd) = if let Some(machine_name) = on {
        if inherit {
            let source_cwd = match target.source_terminal.as_ref().map(TerminalId::as_str) {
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
            let source_cwd = match target.source_terminal.as_ref().map(TerminalId::as_str) {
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
                    return Err("invalid_worktree");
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
            return Err("invalid_worktree");
        }
        let base_cwd = cwd.as_deref().unwrap_or("/");
        match crate::worktree::add_new_worktree(base_cwd, &new_wt.name, &new_wt.branch).await {
            Ok(new_cwd) => cwd = Some(new_cwd),
            Err(code) => return Err(code),
        }
    }

    Ok((cwd, fallback_cwd))
}

fn placement_labels(req: &ParsedCreateTerminal) -> Result<BTreeMap<String, String>, DomainError> {
    let ids = layout_ids(&req.id).ok_or_else(|| invalid_req("Invalid intent.id."))?;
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

    Ok(labels)
}

fn parse_launch_address(on: Option<&str>, address: &str) -> Result<TerminalId, DomainError> {
    strip_machine_address(on, address)
        .parse()
        .map_err(|_| launch_outcome_unknown())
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

pub(super) fn launch_outcome_unknown() -> DomainError {
    create_outcome_unknown(
        "Terminal creation is unconfirmed. Check the layout and terminal list for the original terminal.",
    )
}

fn create_outcome_unknown(message: &str) -> DomainError {
    DomainError::new(ErrorKind::DeadlineExceeded, codes::OUTCOME_UNKNOWN, message)
}
