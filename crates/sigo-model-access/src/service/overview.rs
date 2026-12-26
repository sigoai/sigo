//! Overview, CLI discovery, model slots, quota, and coding-coding_plan sign-in handlers.
use sigo_types::id::BotId;

use super::{
    Arc, BASE_PROBE_INTERVAL_MS, ClearQuotaRequest, ClearQuotaResponse, DetectCliAgentsRequest,
    DetectCliAgentsResponse, GetOverviewRequest, GetOverviewResponse, GetQuotaResponse,
    MAX_PROBE_INTERVAL_MS, ModelAccessServiceState, NormalizedModelError, ReportQuotaRequest,
    ReportQuotaResponse, SignInError, StartCodingPlanSignInRequest, StartCodingPlanSignInResponse,
    StatusCode, Trailer, UnixMs, UpdateSlotsRequest, UpdateSlotsResponse, UpsertQuotaWindowInput,
    bot_model_readiness, codes, coding_plan_readiness, get_coding_plan_setup, invalid_request,
    model_error_trailer, pick_recommended_coding_cli, read_coding_plan_choices,
    start_coding_plan_sign_in, store_err, subscription_key_for_cli, undiscovered_host_runtimes,
    validate_slot_target,
};

impl ModelAccessServiceState {
    pub(super) async fn get_overview(
        &self,
        req: &GetOverviewRequest,
    ) -> Result<GetOverviewResponse, Trailer> {
        let now = self.clock.now().0;
        let _ = self.store.flush_due_quota_windows(now).await;
        let raw_discovery = self.store.list_cli_detections().await.map_err(store_err)?;
        let detected_clis = if raw_discovery.is_empty() {
            undiscovered_host_runtimes(now)
        } else {
            raw_discovery.clone()
        };
        let credentials = self.store.list_credentials().await.map_err(store_err)?;
        let quota_windows = self.store.list_quota_windows().await.map_err(store_err)?;
        let bot_models = self.store.list_bot_models().await.map_err(store_err)?;
        let coding_plans = coding_plan_readiness(&raw_discovery, &credentials, &quota_windows);

        let bot_id = req.bot_id.trim();
        let (bot_model, readiness) = if bot_id.is_empty() {
            (None, None)
        } else {
            let bot_id = bot_id
                .parse()
                .map_err(|_| invalid_request("Invalid botId."))?;
            let selection = self.store.get_bot_model(&bot_id).await.map_err(store_err)?;
            let r = bot_model_readiness(
                selection.as_ref().and_then(|s| s.brain.as_ref()),
                &raw_discovery,
                &credentials,
                &quota_windows,
            );
            (selection, Some(r))
        };

        Ok(GetOverviewResponse {
            environment_id: self.store.environment_id().to_string(),
            credentials: credentials.into_iter().map(Into::into).collect(),
            detected_clis,
            coding_plans,
            bot_model: bot_model.map(Into::into),
            bot_models: bot_models.into_iter().map(Into::into).collect(),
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
            let stored = self.store.list_cli_detections().await.map_err(store_err)?;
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

    pub(super) async fn update_slots(
        &self,
        req: UpdateSlotsRequest,
    ) -> Result<UpdateSlotsResponse, Trailer> {
        let bot_id: BotId = req
            .bot_id
            .trim()
            .parse()
            .map_err(|_| invalid_request("Invalid botId."))?;
        self.check_bot_exists(&bot_id).await?;
        let existing = self.store.get_bot_model(&bot_id).await.map_err(store_err)?;
        let brain = req
            .brain
            .map(validate_slot_target)
            .transpose()?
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
            Some(r) => Some(validate_slot_target(r)?),
            None => self
                .store
                .get_routine_model_override(&bot_id)
                .await
                .map_err(store_err)?,
        };

        let slots = self
            .store
            .upsert_bot_model(&bot_id, &brain, routine_cheap.as_ref(), self.clock.now().0)
            .await
            .map_err(store_err)?;
        let readiness = self.readiness_of(&bot_id).await?;
        self.notify_readiness_changed();

        Ok(UpdateSlotsResponse {
            slots: Some(slots.into()),
            readiness: Some(readiness),
        })
    }

    pub(super) async fn readiness_of(
        &self,
        bot_id: &BotId,
    ) -> Result<sigo_protocol::model_access::v1::ModelReadiness, Trailer> {
        let selection = self.store.get_bot_model(bot_id).await.map_err(store_err)?;
        let discovery = self.store.list_cli_detections().await.map_err(store_err)?;
        let credentials = self.store.list_credentials().await.map_err(store_err)?;
        let quota_windows = self.store.list_quota_windows().await.map_err(store_err)?;
        Ok(bot_model_readiness(
            selection.as_ref().and_then(|s| s.brain.as_ref()),
            &discovery,
            &credentials,
            &quota_windows,
        ))
    }

    pub(super) async fn get_quota(&self) -> Result<GetQuotaResponse, Trailer> {
        let now = self.clock.now().0;
        let _ = self.store.flush_due_quota_windows(now).await;
        let windows = self.store.list_quota_windows().await.map_err(store_err)?;
        let queued_events = self.store.list_queued_events().await.map_err(store_err)?;
        let earliest = self
            .store
            .earliest_quota_wake_at()
            .await
            .map_err(store_err)?;
        Ok(GetQuotaResponse {
            windows,
            queued_events,
            has_next_wake_at: earliest.is_some(),
            next_wake_at: earliest.unwrap_or(0),
        })
    }

    /// Records an exhausted Coding coding_plan quota window from the live turn runtime, scheduling the
    /// reset wake timer and broadcasting updated readiness to open clients.
    pub async fn report_cli_quota_exhausted(
        &self,
        cli_kind: &str,
        reason: &str,
        resets_at: Option<UnixMs>,
        affected_bot_ids: Vec<BotId>,
    ) {
        let subscription_key = subscription_key_for_cli(cli_kind);
        let trimmed_reason: String = reason.trim().chars().take(600).collect();
        let req = ReportQuotaRequest {
            subscription_key,
            reason: if trimmed_reason.is_empty() {
                "Coding coding_plan usage limit reached.".to_owned()
            } else {
                trimmed_reason
            },
            has_resets_at: resets_at.is_some(),
            resets_at: resets_at.map_or(0, |time| time.0),
            affected_bot_ids: affected_bot_ids
                .into_iter()
                .map(BotId::into_inner)
                .collect(),
        };
        let _ = self.report_quota(req).await;
    }

    pub(super) async fn report_quota(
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
            .await
            .map_err(store_err)?;

        let mut merged_bots = Vec::new();
        if let Some(ref ex) = existing
            && ex.status == "exhausted"
        {
            merged_bots.extend(ex.affected_bot_ids.iter().cloned());
        }
        merged_bots.extend(req.affected_bot_ids);

        let merged_bots = merged_bots
            .into_iter()
            .map(BotId::try_from)
            .collect::<Result<Vec<_>, _>>()
            .map_err(|_| invalid_request("Invalid affectedBotIds."))?;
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
            .await
            .map_err(store_err)?;

        self.sync_quota_wake_timer().await;
        self.notify_readiness_changed();
        Ok(ReportQuotaResponse {
            window: Some(window),
        })
    }

    pub(super) async fn clear_quota(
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
            .await
            .map_err(store_err)?;
        self.sync_quota_wake_timer().await;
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
            self.store
                .list_cli_detections()
                .await
                .ok()
                .and_then(|agents| {
                    agents
                        .into_iter()
                        .find(|a| a.id == coding_plan && !a.executable_path.is_empty())
                        .map(|a| a.executable_path)
                })
        };

        let refresh_state = self.clone();
        start_coding_plan_sign_in(
            self.store.environment_id().clone(),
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
