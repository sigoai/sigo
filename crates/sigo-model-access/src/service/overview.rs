//! Overview, CLI discovery, model slots, quota, and coding plan sign-in handlers.
use sigo_types::id::{BotId, CredentialId, ModelId};

use super::{
    Arc, BASE_PROBE_INTERVAL_MS, MAX_PROBE_INTERVAL_MS, ModelAccessServiceState,
    NormalizedModelError, PROBE_FOLLOWS_MS, RequestError, UnixMs, UpsertQuotaWindowInput,
    bot_model_readiness, coding_plan_readiness, get_coding_plan_setup, invalid_request,
    pick_recommended_coding_cli, read_coding_plan_choices, start_coding_plan_sign_in,
    subscription_key_for_cli, subscription_key_for_credential, subscription_key_for_model,
    undiscovered_host_runtimes,
};
use crate::choices::CodingPlanChoices;
use crate::readiness::CodingPlanReadiness;
use crate::sign_in::SignInTerminal;
use crate::store::{
    CoalescedQuotaEvent, QuotaWindowState, SlotConfig, StoredCredential, StoredSlotTarget,
};
use crate::{DetectedCliAgent, ModelReadiness};
use sigo_types::id::EnvironmentId;

pub(super) struct Overview {
    pub environment_id: EnvironmentId,
    pub credentials: Vec<StoredCredential>,
    pub detected_clis: Vec<DetectedCliAgent>,
    pub coding_plans: Vec<CodingPlanReadiness>,
    pub bot_model: Option<SlotConfig>,
    pub bot_models: Vec<SlotConfig>,
    pub readiness: Option<ModelReadiness>,
    pub quota_windows: Vec<QuotaWindowState>,
    pub coding_plan_choices: Vec<CodingPlanChoices>,
    /// `None` while the Bot has no model that can be asked.
    pub bot_sees_images: Option<bool>,
}

pub(super) struct Quota {
    pub windows: Vec<QuotaWindowState>,
    pub queued_events: Vec<CoalescedQuotaEvent>,
    pub next_wake_at: Option<i64>,
}

pub(super) struct QuotaReport<'a> {
    subscription_key: &'a str,
    reason: &'a str,
    resets_at: Option<i64>,
    affected_bot_ids: Vec<BotId>,
}

impl<'a> QuotaReport<'a> {
    pub(super) fn new(
        subscription_key: &'a str,
        reason: &'a str,
        resets_at: Option<i64>,
        affected_bot_ids: impl ExactSizeIterator<Item = Result<BotId, sigo_types::id::IdError>>,
    ) -> Result<Self, RequestError> {
        let subscription_key = subscription_key.trim();
        let reason = reason.trim();
        if subscription_key.is_empty()
            || subscription_key.len() > 128
            || reason.is_empty()
            || reason.len() > 600
            || affected_bot_ids.len() > 200
        {
            return Err(invalid_request("Invalid quota report request."));
        }
        let affected_bot_ids = affected_bot_ids
            .collect::<Result<Vec<_>, _>>()
            .map_err(crate::error::invalid_id("Invalid affectedBotIds."))?;
        Ok(Self {
            subscription_key,
            reason,
            resets_at,
            affected_bot_ids,
        })
    }
}

impl ModelAccessServiceState {
    pub(super) async fn get_overview(
        &self,
        bot_id: Option<&BotId>,
    ) -> Result<Overview, RequestError> {
        let now = self.clock.now().0;
        self.end_due_windows(now).await;
        let raw_discovery = self.store.list_cli_detections().await?;
        let detected_clis = if raw_discovery.is_empty() {
            undiscovered_host_runtimes(now)
        } else {
            raw_discovery.clone()
        };
        let credentials = self.store.list_credentials().await?;
        let quota_windows = self.store.list_quota_windows().await?;
        let bot_models = self.store.list_bot_models().await?;
        let coding_plans = coding_plan_readiness(&raw_discovery, &credentials, &quota_windows, now);

        let bot_sees_images = match bot_id {
            Some(bot_id) => self.resolve_model_target(bot_id).await.ok(),
            None => None,
        }
        .map(|target| target.sees_images());
        let (bot_model, readiness) = if let Some(bot_id) = bot_id {
            let selection = self.store.get_bot_model(bot_id).await?;
            let r = bot_model_readiness(
                selection.as_ref().and_then(|s| s.brain.as_ref()),
                &raw_discovery,
                &credentials,
                &quota_windows,
                now,
            );
            (selection, Some(r))
        } else {
            (None, None)
        };

        Ok(Overview {
            environment_id: self.store.environment_id().clone(),
            credentials,
            detected_clis,
            coding_plans,
            bot_model,
            bot_models,
            readiness,
            quota_windows,
            coding_plan_choices: read_coding_plan_choices(),
            bot_sees_images,
        })
    }

    pub(super) async fn detect_cli_agents(
        &self,
    ) -> Result<(Vec<DetectedCliAgent>, String), RequestError> {
        let detected = if let Some(agents) = self.refresh_host_runtimes(false).await {
            agents
        } else {
            let stored = self.store.list_cli_detections().await?;
            if stored.is_empty() {
                undiscovered_host_runtimes(self.clock.now().0)
            } else {
                stored
            }
        };
        let recommended_coding_cli = pick_recommended_coding_cli(&detected);
        self.notify_readiness_changed();
        Ok((detected, recommended_coding_cli))
    }

    pub(super) async fn update_slots(
        &self,
        bot_id: BotId,
        brain: Result<Option<StoredSlotTarget>, RequestError>,
    ) -> Result<(SlotConfig, ModelReadiness), RequestError> {
        self.check_bot_exists(&bot_id).await?;
        let existing = self.store.get_bot_model(&bot_id).await?;
        let chosen = brain?;
        if let Some(chosen) = &chosen {
            self.learn_sight(chosen).await?;
        }
        let brain = chosen
            .or_else(|| existing.and_then(|e| e.brain))
            .ok_or_else(|| {
                RequestError::Model(NormalizedModelError {
                    kind: "invalid_request".to_owned(),
                    code: "bot_model_required".to_owned(),
                    message: "Choose a Bot model.".to_owned(),
                    retryable: false,
                    billing_mode: None,
                    resets_at: None,
                    http_status: None,
                })
            })?;

        let slots = self
            .store
            .upsert_bot_model(&bot_id, &brain, self.clock.now().0)
            .await?;
        let readiness = self.readiness_of(&bot_id).await?;
        self.notify_readiness_changed();

        Ok((slots, readiness))
    }

    pub(super) async fn readiness_of(
        &self,
        bot_id: &BotId,
    ) -> Result<ModelReadiness, RequestError> {
        let selection = self.store.get_bot_model(bot_id).await?;
        let discovery = self.store.list_cli_detections().await?;
        let credentials = self.store.list_credentials().await?;
        let quota_windows = self.store.list_quota_windows().await?;
        Ok(bot_model_readiness(
            selection.as_ref().and_then(|s| s.brain.as_ref()),
            &discovery,
            &credentials,
            &quota_windows,
            self.clock.now().0,
        ))
    }

    pub(super) async fn get_quota(&self) -> Result<Quota, RequestError> {
        let now = self.clock.now().0;
        self.end_due_windows(now).await;
        let windows = self.store.list_quota_windows().await?;
        let queued_events = self.store.list_queued_events().await?;
        let earliest = self.store.earliest_quota_wake_at().await?;
        Ok(Quota {
            windows,
            queued_events,
            next_wake_at: earliest,
        })
    }

    /// Records an exhausted Coding coding_plan quota window from the live turn runtime, scheduling the
    /// reset wake timer and broadcasting updated readiness to open clients.
    pub async fn report_cli_quota_exhausted(
        &self,
        cli_kind: &str,
        model: Option<&ModelId>,
        reason: &str,
        resets_at: Option<UnixMs>,
        affected_bot_ids: Vec<BotId>,
    ) {
        let subscription_key = model.map_or_else(
            || subscription_key_for_cli(cli_kind),
            |model| subscription_key_for_model(cli_kind, model),
        );
        let trimmed_reason: String = reason.trim().chars().take(600).collect();
        let reason = if trimmed_reason.is_empty() {
            "Coding coding_plan usage limit reached."
        } else {
            &trimmed_reason
        };
        let report = QuotaReport::new(
            &subscription_key,
            reason,
            resets_at.map(|time| time.0),
            affected_bot_ids.into_iter().map(Ok),
        );
        if let Ok(report) = report {
            let _ = self.report_quota(report).await;
        }
    }

    /// The provider of an API key refuses more requests for now. It keeps the key like a used up plan.
    pub async fn report_credential_limit(
        &self,
        credential_id: &CredentialId,
        reason: &str,
        resets_at: Option<UnixMs>,
        affected_bot_ids: Vec<BotId>,
    ) {
        let key = subscription_key_for_credential(credential_id);
        let reason: String = reason.trim().chars().take(600).collect();
        let report = QuotaReport::new(
            &key,
            if reason.is_empty() {
                "The provider limits requests for now."
            } else {
                &reason
            },
            resets_at.map(|time| time.0),
            affected_bot_ids.into_iter().map(Ok),
        );
        if let Ok(report) = report {
            let _ = self.report_quota(report).await;
        }
    }

    /// A turn found the CLI signed out. What the CLI says about itself can be older than that.
    pub async fn report_cli_signed_out(&self, cli_kind: &str) {
        let marked = self
            .store
            .mark_cli_signed_out(cli_kind, self.clock.now().0)
            .await;
        if let Err(error) = marked {
            tracing::error!(%error, "A coding plan that is signed out was not recorded");
        }
        self.notify_readiness_changed();
    }

    pub(super) async fn report_quota(
        &self,
        report: QuotaReport<'_>,
    ) -> Result<QuotaWindowState, RequestError> {
        let QuotaReport {
            subscription_key,
            reason,
            resets_at,
            affected_bot_ids,
        } = report;
        let now = self.clock.now().0;
        let existing = self.store.get_quota_window(subscription_key).await?;

        let mut merged_bots = Vec::new();
        if let Some(ref ex) = existing
            && ex.status == "exhausted"
        {
            merged_bots.extend(ex.affected_bot_ids.iter().cloned());
        }
        merged_bots.extend(affected_bot_ids);
        let (resets_at, probe_count) = match (resets_at.filter(|time| *time > now), &existing) {
            (Some(resets_at), _) => (resets_at, 0u32),
            // Another turn met the same limit, and what is known of its end still holds.
            (None, Some(window)) if window.is_exhausted(now) => {
                (window.resets_at.unwrap_or(now), window.probe_count)
            }
            (None, existing) => {
                // The turn that came after the last guess was the probe, and it met the limit again.
                let prior_probes = existing
                    .as_ref()
                    .filter(|w| now.saturating_sub(w.updated_at) < PROBE_FOLLOWS_MS)
                    .map_or(0, |w| w.probe_count);
                let next_probes = prior_probes.saturating_add(1);
                let exp = next_probes.saturating_sub(1).min(10);
                let backoff =
                    (BASE_PROBE_INTERVAL_MS.saturating_mul(1i64 << exp)).min(MAX_PROBE_INTERVAL_MS);
                (now.saturating_add(backoff), next_probes)
            }
        };

        let exhausted_at = existing
            .as_ref()
            .filter(|w| w.status == "exhausted")
            .and_then(|w| w.exhausted_at)
            .unwrap_or(now);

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
            .await?;

        self.sync_quota_wake_timer().await;
        self.notify_readiness_changed();
        Ok(window)
    }

    pub(super) async fn clear_quota(
        &self,
        subscription_key: &str,
    ) -> Result<(QuotaWindowState, u32), RequestError> {
        let subscription_key = subscription_key.trim();
        if subscription_key.is_empty() || subscription_key.len() > 128 {
            return Err(invalid_request("Invalid subscriptionKey."));
        }
        let (window, flushed_batches) = self
            .store
            .clear_quota_window(subscription_key, self.clock.now().0)
            .await?;
        self.sync_quota_wake_timer().await;
        self.notify_readiness_changed();
        Ok((window, flushed_batches))
    }

    pub(super) async fn start_sign_in(
        &self,
        coding_plan: &str,
    ) -> Result<SignInTerminal, RequestError> {
        let coding_plan = coding_plan.trim();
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
                        .find(|a| a.id.as_str() == coding_plan && !a.executable_path.is_empty())
                        .map(|a| a.executable_path)
                })
        };

        let refresh_state = self.clone();
        Ok(start_coding_plan_sign_in(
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
        .await?)
    }
}
