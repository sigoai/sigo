//! Overview, CLI discovery, model slots, quota, and coding-plan sign-in handlers.

use super::{
    Arc, BASE_PROBE_INTERVAL_MS, ClearQuotaRequest, ClearQuotaResponse, DetectCliAgentsRequest,
    DetectCliAgentsResponse, GetOverviewRequest, GetOverviewResponse, GetQuotaResponse,
    MAX_PROBE_INTERVAL_MS, ModelAccessServiceState, NormalizedModelError, ReportQuotaRequest,
    ReportQuotaResponse, SignInError, StartCodingPlanSignInRequest, StartCodingPlanSignInResponse,
    StatusCode, Trailer, UnixMs, UpdateSlotsRequest, UpdateSlotsResponse, UpsertQuotaWindowInput,
    bot_model_readiness, codes, coding_plan_readiness, get_coding_plan_setup, internal_err,
    invalid_request, model_error_trailer, pick_recommended_coding_cli, read_coding_plan_choices,
    start_coding_plan_sign_in, store_err, subscription_key_for_cli, undiscovered_host_runtimes,
    validate_slot_target,
};

impl ModelAccessServiceState {
    pub(super) fn get_overview_sync(
        &self,
        req: &GetOverviewRequest,
    ) -> Result<GetOverviewResponse, Trailer> {
        let now = self.clock.now().0;
        let _ = self.store.flush_due_quota_windows(now);
        let raw_discovery = self.store.list_cli_detections().map_err(store_err)?;
        let detected_clis = if raw_discovery.is_empty() {
            undiscovered_host_runtimes(now)
        } else {
            raw_discovery.clone()
        };
        let credentials = self.store.list_credentials().map_err(store_err)?;
        let quota_windows = self.store.list_quota_windows().map_err(store_err)?;
        let bot_models = self.store.list_bot_models().map_err(store_err)?;
        let coding_plans = coding_plan_readiness(&raw_discovery, &credentials, &quota_windows);

        let bot_id = req.bot_id.trim();
        let (bot_model, readiness) = if bot_id.is_empty() {
            (None, None)
        } else {
            let selection = self.store.get_bot_model(bot_id).map_err(store_err)?;
            let r = bot_model_readiness(
                selection.as_ref(),
                &raw_discovery,
                &credentials,
                &quota_windows,
            );
            (selection, Some(r))
        };

        Ok(GetOverviewResponse {
            environment_id: self.store.environment_id().to_owned(),
            credentials,
            detected_clis,
            coding_plans,
            bot_model,
            bot_models,
            readiness,
            quota_windows,
            coding_plan_choices: read_coding_plan_choices(),
        })
    }

    pub(super) async fn detect_cli_agents(
        &self,
        _req: DetectCliAgentsRequest,
    ) -> Result<DetectCliAgentsResponse, Trailer> {
        let detected = if let Some(agents) = self.refresh_host_runtimes(false).await {
            agents
        } else {
            let store = self.store.clone();
            let stored = tokio::task::spawn_blocking(move || store.list_cli_detections())
                .await
                .map_err(internal_err)?
                .map_err(store_err)?;
            if stored.is_empty() {
                undiscovered_host_runtimes(self.clock.now().0)
            } else {
                stored
            }
        };
        let recommended_coding_cli = pick_recommended_coding_cli(&detected);
        self.notify_readiness_changed();
        Ok(DetectCliAgentsResponse {
            detected_clis: detected,
            recommended_coding_cli,
        })
    }

    pub(super) fn update_slots_sync(
        &self,
        req: UpdateSlotsRequest,
    ) -> Result<UpdateSlotsResponse, Trailer> {
        let bot_id = req.bot_id.trim();
        if bot_id.is_empty() || bot_id.len() > 128 {
            return Err(invalid_request("Invalid botId."));
        }
        self.check_bot_exists(bot_id)?;

        if let Some(ref b) = req.brain {
            validate_slot_target(b)?;
        }
        if let Some(ref r) = req.routine_cheap {
            validate_slot_target(r)?;
        }

        let existing = self.store.get_bot_model(bot_id).map_err(store_err)?;
        let brain = req
            .brain
            .or_else(|| existing.and_then(|e| e.brain))
            .ok_or_else(|| {
                model_error_trailer(NormalizedModelError {
                    kind: "invalid_request".to_owned(),
                    code: "bot_model_required".to_owned(),
                    message: "Choose a Bot model before setting the Routine model.".to_owned(),
                    retryable: false,
                    billing_mode: None,
                    resets_at: None,
                    http_status: None,
                })
            })?;

        let routine_cheap = match req.routine_cheap {
            Some(r) => Some(r),
            None => self
                .store
                .get_routine_model_override(bot_id)
                .map_err(store_err)?,
        };

        let slots = self
            .store
            .upsert_bot_model(bot_id, &brain, routine_cheap.as_ref(), self.clock.now().0)
            .map_err(store_err)?;
        let readiness = self.readiness_of_sync(bot_id)?;
        self.notify_readiness_changed();

        Ok(UpdateSlotsResponse {
            slots: Some(slots),
            readiness: Some(readiness),
        })
    }

    pub(super) fn readiness_of_sync(
        &self,
        bot_id: &str,
    ) -> Result<sigo_protocol::model_access::v1::ModelReadiness, Trailer> {
        let selection = self.store.get_bot_model(bot_id).map_err(store_err)?;
        let discovery = self.store.list_cli_detections().map_err(store_err)?;
        let credentials = self.store.list_credentials().map_err(store_err)?;
        let quota_windows = self.store.list_quota_windows().map_err(store_err)?;
        Ok(bot_model_readiness(
            selection.as_ref(),
            &discovery,
            &credentials,
            &quota_windows,
        ))
    }

    pub(super) fn get_quota_sync(&self) -> Result<GetQuotaResponse, Trailer> {
        let now = self.clock.now().0;
        let _ = self.store.flush_due_quota_windows(now);
        let windows = self.store.list_quota_windows().map_err(store_err)?;
        let queued_events = self.store.list_queued_events().map_err(store_err)?;
        let earliest = self.store.earliest_quota_wake_at().map_err(store_err)?;
        Ok(GetQuotaResponse {
            windows,
            queued_events,
            has_next_wake_at: earliest.is_some(),
            next_wake_at: earliest.unwrap_or(0),
        })
    }

    /// Records an exhausted Coding plan quota window from the live turn runtime, scheduling the
    /// reset wake timer and broadcasting updated readiness to open clients.
    pub fn report_cli_quota_exhausted(
        &self,
        cli_kind: &str,
        reason: &str,
        resets_at: Option<UnixMs>,
        affected_bot_ids: Vec<String>,
    ) {
        let subscription_key = subscription_key_for_cli(cli_kind);
        let trimmed_reason: String = reason.trim().chars().take(600).collect();
        let req = ReportQuotaRequest {
            subscription_key,
            reason: if trimmed_reason.is_empty() {
                "Coding plan usage limit reached.".to_owned()
            } else {
                trimmed_reason
            },
            has_resets_at: resets_at.is_some(),
            resets_at: resets_at.map_or(0, |time| time.0),
            affected_bot_ids,
        };
        let _ = self.report_quota_sync(req);
    }

    pub(super) fn report_quota_sync(
        &self,
        req: ReportQuotaRequest,
    ) -> Result<ReportQuotaResponse, Trailer> {
        let subscription_key = req.subscription_key.trim();
        let reason = req.reason.trim();
        if subscription_key.is_empty()
            || subscription_key.len() > 128
            || reason.is_empty()
            || reason.len() > 600
            || req.affected_bot_ids.len() > 200
        {
            return Err(invalid_request("Invalid quota report request."));
        }

        let now = self.clock.now().0;
        let existing = self
            .store
            .get_quota_window(subscription_key)
            .map_err(store_err)?;

        let mut merged_bots = Vec::new();
        if let Some(ref ex) = existing
            && ex.status == "exhausted"
        {
            merged_bots.extend(ex.affected_bot_ids.iter().cloned());
        }
        merged_bots.extend(req.affected_bot_ids);

        let (resets_at, probe_count) = if req.has_resets_at && req.resets_at > now {
            (req.resets_at, 0u32)
        } else {
            let prior_probes = existing
                .as_ref()
                .filter(|w| w.status == "exhausted")
                .map_or(0, |w| w.probe_count);
            let next_probes = prior_probes.saturating_add(1);
            let exp = next_probes.saturating_sub(1).min(10);
            let backoff =
                (BASE_PROBE_INTERVAL_MS.saturating_mul(1i64 << exp)).min(MAX_PROBE_INTERVAL_MS);
            (now.saturating_add(backoff), next_probes)
        };

        let exhausted_at = existing
            .as_ref()
            .filter(|w| w.status == "exhausted" && w.has_exhausted_at)
            .map_or(now, |w| w.exhausted_at);

        let window = self
            .store
            .upsert_quota_window(UpsertQuotaWindowInput {
                subscription_key: subscription_key.to_owned(),
                status: "exhausted".to_owned(),
                exhausted_at: Some(exhausted_at),
                resets_at: Some(resets_at),
                probe_count,
                reason: Some(reason.to_owned()),
                affected_bot_ids: merged_bots,
                now_ms: now,
            })
            .map_err(store_err)?;

        self.sync_quota_wake_timer();
        self.notify_readiness_changed();
        Ok(ReportQuotaResponse {
            window: Some(window),
        })
    }

    pub(super) fn clear_quota_sync(
        &self,
        req: &ClearQuotaRequest,
    ) -> Result<ClearQuotaResponse, Trailer> {
        let subscription_key = req.subscription_key.trim();
        if subscription_key.is_empty() || subscription_key.len() > 128 {
            return Err(invalid_request("Invalid subscriptionKey."));
        }
        let (window, flushed_batches) = self
            .store
            .clear_quota_window(subscription_key, self.clock.now().0)
            .map_err(store_err)?;
        self.sync_quota_wake_timer();
        self.notify_readiness_changed();
        Ok(ClearQuotaResponse {
            window: Some(window),
            flushed_batches,
        })
    }

    pub(super) async fn start_sign_in(
        &self,
        req: StartCodingPlanSignInRequest,
    ) -> Result<StartCodingPlanSignInResponse, Trailer> {
        let coding_plan = req.coding_plan.trim();
        if get_coding_plan_setup(coding_plan).is_none() {
            return Err(invalid_request("Invalid codingPlan."));
        }

        let executable_path = {
            let store = self.store.clone();
            let plan = coding_plan.to_owned();
            tokio::task::spawn_blocking(move || {
                store.list_cli_detections().ok().and_then(|agents| {
                    agents
                        .into_iter()
                        .find(|a| a.id == plan && !a.executable_path.is_empty())
                        .map(|a| a.executable_path)
                })
            })
            .await
            .ok()
            .flatten()
        };

        let refresh_state = self.clone();
        start_coding_plan_sign_in(
            self.store.environment_id().to_owned(),
            coding_plan,
            executable_path.as_deref(),
            Arc::clone(&self.activity),
            self.tasks.clone(),
            move || async move {
                let _ = refresh_state.refresh_host_runtimes(true).await;
                refresh_state.notify_readiness_changed();
            },
        )
        .await
        .map_err(|err| match err {
            SignInError::InvalidCodingPlan(msg) => invalid_request(msg),
            SignInError::CoreUnavailable => Trailer::error(
                StatusCode::Unavailable,
                codes::CORE_UNAVAILABLE,
                "No reachable herdr-core on this computer.",
            ),
            SignInError::LaunchFailed(msg) => Trailer::error(StatusCode::Internal, "", msg),
        })
    }
}
