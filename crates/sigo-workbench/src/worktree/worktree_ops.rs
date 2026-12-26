use super::{
    Arc, BACKGROUND_DISCOVERY_INTERVAL, CoreError, CoreSession, GetAgentAvailabilityRequest,
    GetAgentAvailabilityResponse, HashMap, Instant, LocalAvailabilityCache, RemoveScratchRequest,
    RemoveScratchResponse, SCRATCH_LABEL, ScratchInFlightOutcome, StatusCode, SummonScratchRequest,
    SummonScratchResponse, TerminalListParams, TerminalState, Trailer, Value, WorktreeManager,
    authorize_file_pane_target, codes, collect_space_terminals, invalid_req,
    is_valid_absolute_file_path, kill_and_rm_terminal, parent_directory_of_file,
    probe_local_agent_availability, probe_remote_agent_availability, read_layout_doc,
    resolve_local_scratch_root, resolve_terminal_cwd, space_places, summon_resolved_scratch,
    summon_scratch_request, terminal_effective_cwd, terminal_unavailable, validate_id,
    validate_scratch_ref, watch,
};
use sigo_types::id::{CoreId, EnvironmentId};

impl WorktreeManager {
    /// Handles `WorktreeService/GetAgentAvailability` locally without waking `sigo-runtime`.
    pub async fn get_agent_availability(
        &self,
        req: GetAgentAvailabilityRequest,
        may_control: bool,
    ) -> Result<GetAgentAvailabilityResponse, Trailer> {
        if !may_control {
            return Err(Trailer::error(
                StatusCode::PermissionDenied,
                codes::CONTROL_DENIED,
                "Control permission is required to check agent availability.",
            ));
        }
        validate_id(&req.core_id, "core_id")?;
        let core_id = req
            .core_id
            .parse()
            .map_err(|_| invalid_req("Invalid core_id."))?;

        let target = if let Some((_, session)) = self.streams.find_core_session(&core_id).await {
            Some((session, None))
        } else {
            let mut found = None;
            for (host_core_id, _, session) in self.streams.live_core_sessions().await {
                if let Ok(machines) = session.machine_list().await
                    && let Some(machine) =
                        crate::layout::select_machine_by_id(&machines.machines, &core_id)
                {
                    if machine.state == herdr_client::types::MachineState::Connected
                        && !self
                            .streams
                            .is_machine_blocked(&host_core_id, &machine.name)
                    {
                        found = Some((session, Some(machine.name.clone())));
                    }
                    break;
                }
            }
            found
        };

        let Some((session, remote_machine)) = target else {
            return Err(Trailer::error(
                StatusCode::NotFound,
                codes::CORE_UNAVAILABLE,
                format!("Core `{}` is unavailable.", req.core_id),
            ));
        };

        if let Some(machine_name) = remote_machine {
            if let Some(fresh) = probe_remote_agent_availability(&session, &machine_name).await {
                self.remembered_availability
                    .lock()
                    .await
                    .insert(core_id, fresh);
                return Ok(fresh);
            }
            if let Some(last_known) = self
                .remembered_availability
                .lock()
                .await
                .get(&core_id)
                .copied()
            {
                return Ok(last_known);
            }
            return Err(Trailer::error(
                StatusCode::Unavailable,
                codes::AGENT_AVAILABILITY_UNKNOWN,
                "Could not determine coding agent availability.",
            ));
        }

        // Fast path: return cached local discovery immediately and refresh in background (throttled 30s).
        {
            let mut guard = self.local_availability.lock().await;
            if let Some(ref mut cached) = *guard {
                let now = Instant::now();
                let should_refresh = cached.last_background_refresh.is_none_or(|at| {
                    now.saturating_duration_since(at) >= BACKGROUND_DISCOVERY_INTERVAL
                });
                if should_refresh {
                    cached.last_background_refresh = Some(now);
                    let cache = Arc::clone(&self.local_availability);
                    let remembered = Arc::clone(&self.remembered_availability);
                    let core_id = core_id.clone();
                    let tasks = self.config.tasks.clone();
                    tasks.spawn(async move {
                        if let Some(fresh) = probe_local_agent_availability().await {
                            let mut g = cache.lock().await;
                            *g = Some(LocalAvailabilityCache {
                                availability: fresh,
                                last_background_refresh: Some(Instant::now()),
                            });
                            drop(g);
                            remembered.lock().await.insert(core_id, fresh);
                        }
                    });
                }
                return Ok(cached.availability);
            }
        }

        if let Some(fresh) = probe_local_agent_availability().await {
            *self.local_availability.lock().await = Some(LocalAvailabilityCache {
                availability: fresh,
                last_background_refresh: Some(Instant::now()),
            });
            self.remembered_availability
                .lock()
                .await
                .insert(core_id, fresh);
            return Ok(fresh);
        }

        if let Some(last_known) = self
            .remembered_availability
            .lock()
            .await
            .get(&core_id)
            .copied()
        {
            return Ok(last_known);
        }

        Err(Trailer::error(
            StatusCode::Unavailable,
            codes::AGENT_AVAILABILITY_UNKNOWN,
            "Could not determine coding agent availability.",
        ))
    }

    /// Handles `WorktreeService/SummonScratch`.
    pub async fn summon_scratch(
        &self,
        req: SummonScratchRequest,
        environment_id: &EnvironmentId,
        may_control: bool,
    ) -> Result<SummonScratchResponse, Trailer> {
        if !may_control {
            return Err(Trailer::error(
                StatusCode::PermissionDenied,
                codes::CONTROL_DENIED,
                "Control permission is required to summon Scratch.",
            ));
        }
        let Some(target) = req.target else {
            return Err(invalid_req("Missing Scratch summon target."));
        };

        match target {
            summon_scratch_request::Target::Terminal(term_target) => {
                let Some(reference) = term_target.reference else {
                    return Err(invalid_req("Missing terminal reference."));
                };
                validate_scratch_ref(&reference)?;
                if reference.environment_id != environment_id.as_str() {
                    return Err(terminal_unavailable());
                }
                let Some((_, session)) = self
                    .streams
                    .find_core_session(
                        &reference
                            .core_id
                            .parse()
                            .map_err(|_| invalid_req("Invalid core_id."))?,
                    )
                    .await
                else {
                    return Err(terminal_unavailable());
                };
                let cwd = resolve_terminal_cwd(&session, &reference.terminal_id)
                    .await
                    .ok_or_else(terminal_unavailable)?;
                self.summon_for_cwd(
                    environment_id,
                    &reference
                        .core_id
                        .parse()
                        .map_err(|_| invalid_req("Invalid core_id."))?,
                    &session,
                    &cwd,
                )
                .await
            }
            summon_scratch_request::Target::File(file_target) => {
                validate_id(&file_target.environment_id, "environment_id")?;
                validate_id(&file_target.core_id, "core_id")?;
                if !is_valid_absolute_file_path(&file_target.path) {
                    return Err(invalid_req("Invalid absolute file path."));
                }
                if file_target.environment_id != environment_id.as_str() {
                    return Err(terminal_unavailable());
                }
                let Some((_, session)) = self
                    .streams
                    .find_core_session(
                        &file_target
                            .core_id
                            .parse()
                            .map_err(|_| invalid_req("Invalid core_id."))?,
                    )
                    .await
                else {
                    return Err(terminal_unavailable());
                };
                if !authorize_file_pane_target(&session, &file_target.path).await {
                    return Err(Trailer::error(
                        StatusCode::PermissionDenied,
                        codes::OUTSIDE_ROOT,
                        "File path is outside authorized roots.",
                    ));
                }
                let parent_dir = parent_directory_of_file(&file_target.path);
                self.summon_for_cwd(
                    environment_id,
                    &file_target
                        .core_id
                        .parse()
                        .map_err(|_| invalid_req("Invalid core_id."))?,
                    &session,
                    &parent_dir,
                )
                .await
            }
            summon_scratch_request::Target::Space(space_target) => {
                validate_id(&space_target.environment_id, "environment_id")?;
                validate_id(&space_target.core_id, "core_id")?;
                validate_id(&space_target.space_id, "space_id")?;
                if space_target.environment_id != environment_id.as_str() {
                    return Err(terminal_unavailable());
                }
                let Some((_, session)) = self
                    .streams
                    .find_core_session(
                        &space_target
                            .core_id
                            .parse()
                            .map_err(|_| invalid_req("Invalid core_id."))?,
                    )
                    .await
                else {
                    return Err(terminal_unavailable());
                };
                let cwd = self
                    .resolve_space_cwd(&space_target.core_id, &session, &space_target.space_id)
                    .await
                    .ok_or_else(terminal_unavailable)?;
                self.summon_for_cwd(
                    environment_id,
                    &space_target
                        .core_id
                        .parse()
                        .map_err(|_| invalid_req("Invalid core_id."))?,
                    &session,
                    &cwd,
                )
                .await
            }
        }
    }

    pub(super) async fn summon_for_cwd(
        &self,
        environment_id: &EnvironmentId,
        core_id: &CoreId,
        session: &CoreSession,
        cwd: &str,
    ) -> Result<SummonScratchResponse, Trailer> {
        let (root_path, name) = resolve_local_scratch_root(cwd)
            .await
            .ok_or_else(terminal_unavailable)?;
        let key = (core_id.to_owned(), root_path.clone());

        // Coalesce concurrent summons targeting the same `(core_id, canonical_root)`.
        let existing_rx = {
            let guard = self.scratch_in_flight.lock().await;
            guard.get(&key).cloned()
        };
        if let Some(mut rx) = existing_rx {
            let _ = rx.wait_for(Option::is_some).await;
            if let Some(outcome) = rx.borrow().clone() {
                return outcome;
            }
            return Err(Trailer::error(
                StatusCode::Unavailable,
                codes::CORE_UNAVAILABLE,
                "Scratch summon cancelled.",
            ));
        }

        let (tx, rx) = watch::channel::<Option<ScratchInFlightOutcome>>(None);
        {
            let mut guard = self.scratch_in_flight.lock().await;
            if let Some(mut race_rx) = guard.get(&key).cloned() {
                drop(guard);
                let _ = race_rx.wait_for(Option::is_some).await;
                return race_rx.borrow().clone().unwrap_or_else(|| {
                    Err(Trailer::error(
                        StatusCode::Unavailable,
                        codes::CORE_UNAVAILABLE,
                        "Scratch summon cancelled.",
                    ))
                });
            }
            guard.insert(key.clone(), rx);
        }

        let outcome = summon_resolved_scratch(
            environment_id.as_str(),
            core_id.as_str(),
            session,
            &root_path,
            &name,
        )
        .await;
        let _ = tx.send(Some(outcome.clone()));
        self.scratch_in_flight.lock().await.remove(&key);
        outcome
    }

    /// Handles `WorktreeService/RemoveScratch`.
    pub async fn remove_scratch(
        &self,
        req: RemoveScratchRequest,
        environment_id: &EnvironmentId,
        may_control: bool,
    ) -> Result<RemoveScratchResponse, Trailer> {
        if !may_control {
            return Err(Trailer::error(
                StatusCode::PermissionDenied,
                codes::CONTROL_DENIED,
                "Control permission is required to remove Scratch.",
            ));
        }
        let Some(reference) = req.reference else {
            return Err(invalid_req("Missing terminal reference."));
        };
        validate_scratch_ref(&reference)?;
        if reference.environment_id != environment_id.as_str() {
            return Err(terminal_unavailable());
        }
        let Some((_, session)) = self
            .streams
            .find_core_session(
                &reference
                    .core_id
                    .parse()
                    .map_err(|_| invalid_req("Invalid core_id."))?,
            )
            .await
        else {
            return Err(terminal_unavailable());
        };

        let term = match session.terminal_get(&reference.terminal_id).await {
            Ok(t) => t,
            Err(CoreError::Rpc(ref rpc_err)) if rpc_err.is_not_found() => {
                return Err(terminal_unavailable());
            }
            Err(err) if err.is_write_outcome_unknown() => {
                return Err(Trailer::error(
                    StatusCode::DeadlineExceeded,
                    codes::OUTCOME_UNKNOWN,
                    "Scratch terminal lookup outcome is unknown.",
                ));
            }
            Err(_) => {
                return Err(Trailer::error(
                    StatusCode::Unavailable,
                    codes::CORE_UNAVAILABLE,
                    "Core unavailable.",
                ));
            }
        };

        let has_scratch_label = term
            .labels
            .get(SCRATCH_LABEL)
            .is_some_and(|v| !v.is_empty());
        if !has_scratch_label {
            return Err(terminal_unavailable());
        }

        match kill_and_rm_terminal(&session, &reference.terminal_id).await {
            Ok(()) => Ok(RemoveScratchResponse { removed: true }),
            Err(err) if err.is_write_outcome_unknown() => Err(Trailer::error(
                StatusCode::DeadlineExceeded,
                codes::OUTCOME_UNKNOWN,
                "Scratch terminal removal outcome is unknown.",
            )),
            Err(_) => Err(Trailer::error(
                StatusCode::Unavailable,
                codes::CORE_UNAVAILABLE,
                "Could not remove Scratch terminal.",
            )),
        }
    }

    pub(super) async fn collect_terminal_cwds(
        &self,
        core_id: &CoreId,
        session: &CoreSession,
    ) -> HashMap<String, String> {
        let mut cwds = self.config.agent_projection.terminal_cwds(core_id);
        if let Ok(list) = session
            .terminal_list(TerminalListParams {
                all: Some(true),
                labels: None,
            })
            .await
        {
            for term in list.terminals {
                if term.state != TerminalState::Live {
                    continue;
                }
                if let Some(cwd) = terminal_effective_cwd(&term) {
                    cwds.entry(term.address).or_insert(cwd);
                }
            }
        }
        cwds
    }

    pub(super) async fn resolve_space_cwd(
        &self,
        core_id: &CoreId,
        session: &CoreSession,
        space_id: &str,
    ) -> Option<String> {
        let snapshot = read_layout_doc(session).await.ok()?;
        let doc = snapshot.value.as_ref()?;
        let space = doc
            .get("spaces")?
            .as_array()?
            .iter()
            .find(|sp| sp.get("id").and_then(Value::as_str) == Some(space_id))?;

        let cwds = self.collect_terminal_cwds(core_id, session).await;
        let places = space_places(Some(doc), &cwds);
        if let Some(place) = places.get(space_id) {
            return Some(place.clone());
        }

        // Fallback: query `terminal.get` on terminals referenced in this Space.
        for addr in collect_space_terminals(space) {
            if let Some(cwd) = resolve_terminal_cwd(session, &addr).await {
                return Some(cwd);
            }
        }
        None
    }
}
