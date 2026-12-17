//! Protobuf `sigo.model_access.v1.ModelAccessService` handlers for all 14 Model Access routes
//! inside `sigo-runtime`.

use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use prost::Message;
use sigo_protocol::model_access::v1::{
    ClearQuotaRequest, ClearQuotaResponse, ConnectCredentialRequest, ConnectCredentialResponse,
    ConnectCustomEndpointRequest, ConnectCustomEndpointResponse, DetectCliAgentsRequest,
    DetectCliAgentsResponse, DetectedCliAgent, DisconnectCredentialRequest,
    DisconnectCredentialResponse, DiscoverCustomModelsRequest, DiscoverCustomModelsResponse,
    GetCredentialBalanceRequest, GetCredentialBalanceResponse, GetOverviewRequest,
    GetOverviewResponse, GetQuotaRequest, GetQuotaResponse, ModelCredentialSummary,
    ModelSlotTarget, RecheckCredentialRequest, RecheckCredentialResponse, ReplaceCredentialRequest,
    ReplaceCredentialResponse, ReportQuotaRequest, ReportQuotaResponse,
    StartCodingPlanSignInRequest, StartCodingPlanSignInResponse, UpdateSlotsRequest,
    UpdateSlotsResponse,
};
use sigo_protocol::{
    DOMAIN_CODE_BOT_NOT_FOUND, DOMAIN_CODE_CORE_UNAVAILABLE, DOMAIN_CODE_INVALID_REQUEST,
    METHOD_MODEL_ACCESS_CLEAR_QUOTA, METHOD_MODEL_ACCESS_CONNECT_CREDENTIAL,
    METHOD_MODEL_ACCESS_CONNECT_CUSTOM_ENDPOINT, METHOD_MODEL_ACCESS_DETECT_CLI_AGENTS,
    METHOD_MODEL_ACCESS_DISCONNECT_CREDENTIAL, METHOD_MODEL_ACCESS_DISCOVER_CUSTOM_MODELS,
    METHOD_MODEL_ACCESS_GET_CREDENTIAL_BALANCE, METHOD_MODEL_ACCESS_GET_OVERVIEW,
    METHOD_MODEL_ACCESS_GET_QUOTA, METHOD_MODEL_ACCESS_RECHECK_CREDENTIAL,
    METHOD_MODEL_ACCESS_REPLACE_CREDENTIAL, METHOD_MODEL_ACCESS_REPORT_QUOTA,
    METHOD_MODEL_ACCESS_START_CODING_PLAN_SIGN_IN, METHOD_MODEL_ACCESS_UPDATE_SLOTS,
};
use sigo_rpc::{RpcServer, StatusCode, Trailer};
use sigo_types::secret::SecretString;
use tokio::sync::{Mutex as AsyncMutex, Notify};

use super::catalog::{
    PROVIDER_PROBE_ERROR_CODES, get_coding_plan_setup, get_model_provider, is_listed_provider,
    is_valid_effort, is_valid_mode, is_valid_protocol, pick_recommended_coding_cli,
    undiscovered_host_runtimes,
};
use super::choices::read_coding_plan_choices;
use super::discovery::probe_host_runtimes;
use super::endpoint_guard::{allow_loopback_custom_endpoints, read_provider_base_url_overrides};
use super::probe::{
    ProviderProbeFailure, discover_custom_endpoint_models, fetch_credential_balance,
    probe_custom_endpoint, probe_model_provider,
};
use super::readiness::{NormalizedModelError, bot_model_readiness, coding_plan_readiness};
use super::sign_in::{SignInError, start_coding_plan_sign_in};
use super::store::{
    DisconnectCredentialOutcome, ModelAccessStore, ModelStoreError, ReplaceCredentialSecretInput,
    SaveCredentialInput, UpdateCredentialCheckInput, UpsertQuotaWindowInput,
};
use crate::store::BotStore;
use crate::wake::RuntimeActivityTracker;

const BASE_PROBE_INTERVAL_MS: i64 = 60_000;
const MAX_PROBE_INTERVAL_MS: i64 = 60 * 60_000;

struct QuotaTimerState {
    scheduled_wake_at: Option<i64>,
    handle: Option<tokio::task::JoinHandle<()>>,
}

struct DiscoveryFlight {
    in_flight: Option<Arc<Notify>>,
}

type ReadinessChangedHook = Arc<Mutex<Option<Arc<dyn Fn() + Send + Sync>>>>;

/// Shared state backing `ModelAccessService` inside `sigo-runtime`.
#[derive(Clone)]
pub struct ModelAccessServiceState {
    pub store: ModelAccessStore,
    pub bot_store: BotStore,
    pub activity: RuntimeActivityTracker,
    provider_base_urls: HashMap<String, String>,
    allow_loopback_custom: bool,
    discovery_flight: Arc<AsyncMutex<DiscoveryFlight>>,
    quota_timer: Arc<Mutex<QuotaTimerState>>,
    on_readiness_changed: ReadinessChangedHook,
}

impl ModelAccessServiceState {
    pub fn open(
        bot_store: BotStore,
        state_dir: &Path,
        environment_id: String,
        activity: RuntimeActivityTracker,
    ) -> Result<Self, ModelStoreError> {
        let store = ModelAccessStore::open(bot_store.sqlite().clone(), state_dir, environment_id)?;
        let state = Self {
            store,
            bot_store,
            activity,
            provider_base_urls: read_provider_base_url_overrides(),
            allow_loopback_custom: allow_loopback_custom_endpoints(),
            discovery_flight: Arc::new(AsyncMutex::new(DiscoveryFlight { in_flight: None })),
            quota_timer: Arc::new(Mutex::new(QuotaTimerState {
                scheduled_wake_at: None,
                handle: None,
            })),
            on_readiness_changed: Arc::new(Mutex::new(None)),
        };
        state.sync_quota_wake_timer();
        Ok(state)
    }

    pub fn shutdown(&self) {
        let mut guard = self.quota_timer.lock().expect("quota timer lock");
        if let Some(handle) = guard.handle.take() {
            handle.abort();
        }
        guard.scheduled_wake_at = None;
    }

    /// Registers a listener notified whenever CLI discovery, slots, credentials, or quota change.
    pub fn set_on_readiness_changed(&self, callback: Arc<dyn Fn() + Send + Sync>) {
        *self
            .on_readiness_changed
            .lock()
            .expect("readiness callback lock") = Some(callback);
    }

    fn notify_readiness_changed(&self) {
        let cb = self
            .on_readiness_changed
            .lock()
            .expect("readiness callback lock")
            .clone();
        if let Some(cb) = cb {
            cb();
        }
    }

    pub(crate) fn provider_override(&self, provider: &str) -> Option<&str> {
        if provider == "custom" {
            return None;
        }
        self.provider_base_urls.get(provider).map(String::as_str)
    }

    /// Marks an API credential unhealthy (`invalid_key` or `out_of_credit`) after a live turn
    /// receives an authentication or billing failure, then notifies open clients immediately.
    pub fn report_credential_runtime_failure(&self, credential_id: &str, status: &str) {
        if credential_id.is_empty() || !matches!(status, "invalid_key" | "out_of_credit") {
            return;
        }
        let now = now_unix_ms();
        let _ = self
            .store
            .update_credential_check_status(UpdateCredentialCheckInput {
                id: credential_id.to_owned(),
                status: status.to_owned(),
                checked_at: now,
                region: None,
                now_ms: now,
            });
        self.notify_readiness_changed();
    }

    /// Runs login-shell CLI discovery with single-flight coalescing.
    /// When `fresh` is true, waits for any in-flight probe and then runs a brand-new probe.
    pub async fn refresh_host_runtimes(&self, fresh: bool) -> Option<Vec<DetectedCliAgent>> {
        if fresh {
            let existing = {
                let guard = self.discovery_flight.lock().await;
                guard.in_flight.clone()
            };
            if let Some(notify) = existing {
                notify.notified().await;
            }
        }

        let waiter = {
            let mut guard = self.discovery_flight.lock().await;
            if let Some(notify) = guard.in_flight.clone() {
                Some(notify)
            } else {
                guard.in_flight = Some(Arc::new(Notify::new()));
                None
            }
        };

        if let Some(notify) = waiter {
            notify.notified().await;
            return self.store.list_cli_detections().ok();
        }

        let result = probe_host_runtimes().await;
        if let Some(ref agents) = result {
            let store = self.store.clone();
            let agents_clone = agents.clone();
            let _ =
                tokio::task::spawn_blocking(move || store.save_cli_detections(&agents_clone)).await;
        }

        let notify = {
            let mut guard = self.discovery_flight.lock().await;
            guard.in_flight.take()
        };
        if let Some(notify) = notify {
            notify.notify_waiters();
        }
        result
    }

    fn sync_quota_wake_timer(&self) {
        let earliest = self.store.earliest_quota_wake_at().ok().flatten();
        self.activity.set_next_wake_at_ms(earliest);

        let mut guard = self.quota_timer.lock().expect("quota timer lock");
        if guard.scheduled_wake_at == earliest && guard.handle.is_some() == earliest.is_some() {
            return;
        }
        if let Some(prev) = guard.handle.take() {
            prev.abort();
        }
        guard.scheduled_wake_at = earliest;

        let Some(target_ms) = earliest else {
            return;
        };
        if tokio::runtime::Handle::try_current().is_err() {
            return;
        }
        let delay_ms = target_ms.saturating_sub(now_unix_ms()).max(0) as u64;
        let state = self.clone();
        guard.handle = Some(tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(delay_ms)).await;
            let store = state.store.clone();
            let now = now_unix_ms();
            let _ = tokio::task::spawn_blocking(move || store.flush_due_quota_windows(now)).await;
            state.sync_quota_wake_timer();
        }));
    }

    fn check_bot_exists(&self, bot_id: &str) -> Result<(), Trailer> {
        let exists = self
            .bot_store
            .get_bot(bot_id)
            .map_err(internal_err)?
            .is_some();
        if !exists {
            return Err(Trailer::error(
                StatusCode::NotFound,
                DOMAIN_CODE_BOT_NOT_FOUND,
                "Bot not found.",
            ));
        }
        Ok(())
    }

    fn get_overview_sync(&self, req: GetOverviewRequest) -> Result<GetOverviewResponse, Trailer> {
        let now = now_unix_ms();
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
        let (bot_model, readiness) = if !bot_id.is_empty() {
            let selection = self.store.get_bot_model(bot_id).map_err(store_err)?;
            let r = bot_model_readiness(
                selection.as_ref(),
                &raw_discovery,
                &credentials,
                &quota_windows,
            );
            (selection, Some(r))
        } else {
            (None, None)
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

    async fn detect_cli_agents(
        &self,
        _req: DetectCliAgentsRequest,
    ) -> Result<DetectCliAgentsResponse, Trailer> {
        let detected = match self.refresh_host_runtimes(false).await {
            Some(agents) => agents,
            None => {
                let store = self.store.clone();
                let stored = tokio::task::spawn_blocking(move || store.list_cli_detections())
                    .await
                    .map_err(internal_err)?
                    .map_err(store_err)?;
                if stored.is_empty() {
                    undiscovered_host_runtimes(now_unix_ms())
                } else {
                    stored
                }
            }
        };
        let recommended_coding_cli = pick_recommended_coding_cli(&detected);
        self.notify_readiness_changed();
        Ok(DetectCliAgentsResponse {
            detected_clis: detected,
            recommended_coding_cli,
        })
    }

    fn update_slots_sync(&self, req: UpdateSlotsRequest) -> Result<UpdateSlotsResponse, Trailer> {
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
            .upsert_bot_model(bot_id, &brain, routine_cheap.as_ref(), now_unix_ms())
            .map_err(store_err)?;
        let readiness = self.readiness_of_sync(bot_id)?;
        self.notify_readiness_changed();

        Ok(UpdateSlotsResponse {
            slots: Some(slots),
            readiness: Some(readiness),
        })
    }

    fn readiness_of_sync(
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

    async fn connect_credential(
        &self,
        req: ConnectCredentialRequest,
    ) -> Result<ConnectCredentialResponse, Trailer> {
        let provider = req.provider.trim();
        let api_key = req.api_key.trim();
        let model_id = req.model_id.trim();
        let bot_id = req.bot_id.trim();

        if !is_listed_provider(provider) || api_key.is_empty() || api_key.len() > 4096 {
            return Err(invalid_request("Invalid provider or API key."));
        }
        if model_id.len() > 200 || bot_id.len() > 128 {
            return Err(invalid_request("Invalid modelId or botId."));
        }

        // Check bot existence and duplicate listed provider before probing.
        {
            let state = self.clone();
            let provider_owned = provider.to_owned();
            let bot_id_owned = bot_id.to_owned();
            tokio::task::spawn_blocking(move || -> Result<(), Trailer> {
                if !bot_id_owned.is_empty() {
                    state.check_bot_exists(&bot_id_owned)?;
                }
                let existing = state.store.list_credentials().map_err(store_err)?;
                if existing.iter().any(|c| c.provider == provider_owned) {
                    return Err(provider_already_connected_trailer(&provider_owned));
                }
                Ok(())
            })
            .await
            .map_err(internal_err)??;
        }

        let provider_def = get_model_provider(provider)
            .ok_or_else(|| invalid_request("Unknown model provider."))?;
        let probe_model = if model_id.is_empty() {
            None
        } else {
            Some(model_id)
        };
        let probe = probe_model_provider(
            provider,
            api_key,
            probe_model,
            self.provider_override(provider),
        )
        .await
        .map_err(|failure| model_error_trailer(*failure.error))?;

        let now = now_unix_ms();
        let state = self.clone();
        let provider_owned = provider.to_owned();
        let api_key_owned = SecretString::new(api_key.to_owned());
        let bot_id_owned = bot_id.to_owned();
        let protocol = provider_def.protocol.to_owned();

        tokio::task::spawn_blocking(move || {
            let saved = match state.store.save_credential(SaveCredentialInput {
                provider: provider_owned.clone(),
                mode: "byok_api".to_owned(),
                api_key: api_key_owned,
                base_url: None,
                status: "ok".to_owned(),
                checked_at: Some(now),
                region: probe.region,
                protocol: Some(protocol),
                now_ms: now,
            }) {
                Ok(cred) => cred,
                Err(ModelStoreError::ProviderConflict(p)) => {
                    return Err(provider_already_connected_trailer(&p));
                }
                Err(err) => return Err(store_err(err)),
            };

            let (slots, readiness) = if !bot_id_owned.is_empty() {
                let brain = ModelSlotTarget {
                    mode: "byok_api".to_owned(),
                    provider: provider_owned,
                    model_id: probe.model_id,
                    credential_id: saved.id.clone(),
                    cli_kind: String::new(),
                    effort: String::new(),
                };
                let routine = state
                    .store
                    .get_routine_model_override(&bot_id_owned)
                    .map_err(store_err)?;
                let upserted = state
                    .store
                    .upsert_bot_model(&bot_id_owned, &brain, routine.as_ref(), now)
                    .map_err(store_err)?;
                let r = state.readiness_of_sync(&bot_id_owned)?;
                (Some(upserted), Some(r))
            } else {
                (None, None)
            };

            state.notify_readiness_changed();
            Ok(ConnectCredentialResponse {
                credential: Some(saved),
                slots,
                readiness,
            })
        })
        .await
        .map_err(internal_err)?
    }

    async fn discover_custom_models(
        &self,
        req: DiscoverCustomModelsRequest,
    ) -> Result<DiscoverCustomModelsResponse, Trailer> {
        let base_url = req.base_url.trim();
        let protocol = req.protocol.trim();
        let api_key = req.api_key.trim();
        if base_url.is_empty()
            || base_url.len() > 2048
            || !is_valid_protocol(protocol)
            || api_key.len() > 4096
        {
            return Err(invalid_request("Invalid custom endpoint request."));
        }
        let key_opt = (!api_key.is_empty()).then_some(api_key);
        let res = discover_custom_endpoint_models(
            base_url,
            protocol,
            key_opt,
            self.allow_loopback_custom,
        )
        .await
        .map_err(|failure| model_error_trailer(*failure.error))?;
        Ok(DiscoverCustomModelsResponse {
            normalized_base_url: res.normalized_url,
            models: res.models,
        })
    }

    async fn connect_custom_endpoint(
        &self,
        req: ConnectCustomEndpointRequest,
    ) -> Result<ConnectCustomEndpointResponse, Trailer> {
        let base_url = req.base_url.trim();
        let protocol = req.protocol.trim();
        let api_key = req.api_key.trim();
        let model_id = req.model_id.trim();
        let bot_id = req.bot_id.trim();

        if base_url.is_empty()
            || base_url.len() > 2048
            || !is_valid_protocol(protocol)
            || api_key.len() > 4096
            || model_id.is_empty()
            || model_id.len() > 200
            || bot_id.len() > 128
        {
            return Err(invalid_request("Invalid custom endpoint connect request."));
        }

        if !bot_id.is_empty() {
            let state = self.clone();
            let bot_id_owned = bot_id.to_owned();
            tokio::task::spawn_blocking(move || state.check_bot_exists(&bot_id_owned))
                .await
                .map_err(internal_err)??;
        }

        let key_opt = (!api_key.is_empty()).then_some(api_key);
        let probe = probe_custom_endpoint(
            base_url,
            protocol,
            key_opt,
            model_id,
            self.allow_loopback_custom,
        )
        .await
        .map_err(|failure| model_error_trailer(*failure.error))?;

        let now = now_unix_ms();
        let state = self.clone();
        let api_key_owned = SecretString::new(api_key.to_owned());
        let protocol_owned = protocol.to_owned();
        let model_id_owned = model_id.to_owned();
        let bot_id_owned = bot_id.to_owned();

        tokio::task::spawn_blocking(move || {
            let saved = state
                .store
                .save_credential(SaveCredentialInput {
                    provider: "custom".to_owned(),
                    mode: "custom_https".to_owned(),
                    api_key: api_key_owned,
                    base_url: Some(probe.normalized_url),
                    status: "ok".to_owned(),
                    checked_at: Some(now),
                    region: None,
                    protocol: Some(protocol_owned),
                    now_ms: now,
                })
                .map_err(store_err)?;

            let (slots, readiness) = if !bot_id_owned.is_empty() {
                let brain = ModelSlotTarget {
                    mode: "custom_https".to_owned(),
                    provider: "custom".to_owned(),
                    model_id: model_id_owned,
                    credential_id: saved.id.clone(),
                    cli_kind: String::new(),
                    effort: String::new(),
                };
                let routine = state
                    .store
                    .get_routine_model_override(&bot_id_owned)
                    .map_err(store_err)?;
                let upserted = state
                    .store
                    .upsert_bot_model(&bot_id_owned, &brain, routine.as_ref(), now)
                    .map_err(store_err)?;
                let r = state.readiness_of_sync(&bot_id_owned)?;
                (Some(upserted), Some(r))
            } else {
                (None, None)
            };

            state.notify_readiness_changed();
            Ok(ConnectCustomEndpointResponse {
                credential: Some(saved),
                slots,
                readiness,
            })
        })
        .await
        .map_err(internal_err)?
    }

    async fn probe_stored_credential(
        &self,
        existing: &ModelCredentialSummary,
        api_key: &str,
        explicit_model_id: Option<&str>,
    ) -> Result<Option<String>, ProviderProbeFailure> {
        if existing.provider == "custom" || !existing.base_url.is_empty() {
            if existing.base_url.is_empty() {
                return Err(ProviderProbeFailure::new(
                    "network_error",
                    NormalizedModelError {
                        kind: "invalid_request".to_owned(),
                        code: "base_url_required".to_owned(),
                        message: "Custom endpoints require a base URL.".to_owned(),
                        retryable: false,
                        billing_mode: Some(existing.mode.clone()),
                        resets_at: None,
                        http_status: None,
                    },
                ));
            }
            let protocol = if existing.protocol.is_empty() {
                "openai-completions"
            } else {
                existing.protocol.as_str()
            };
            let key_opt = (!api_key.trim().is_empty()).then_some(api_key.trim());
            let mut probe_model_id = explicit_model_id
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToOwned::to_owned);
            if probe_model_id.is_none() {
                let store = self.store.clone();
                let cred_id = existing.id.clone();
                probe_model_id = tokio::task::spawn_blocking(move || {
                    find_slot_model_id_for_credential(&store, &cred_id)
                })
                .await
                .ok()
                .flatten();
            }
            if probe_model_id.is_none() {
                let discovered = discover_custom_endpoint_models(
                    &existing.base_url,
                    protocol,
                    key_opt,
                    self.allow_loopback_custom,
                )
                .await?;
                probe_model_id = discovered.models.into_iter().next();
            }
            let Some(target_model) = probe_model_id else {
                return Err(ProviderProbeFailure::new(
                    "model_unavailable",
                    NormalizedModelError {
                        kind: "invalid_request".to_owned(),
                        code: "model_unavailable".to_owned(),
                        message: "No model was found on this custom endpoint to verify the key."
                            .to_owned(),
                        retryable: false,
                        billing_mode: Some(existing.mode.clone()),
                        resets_at: None,
                        http_status: None,
                    },
                ));
            };
            let _ = probe_custom_endpoint(
                &existing.base_url,
                protocol,
                key_opt,
                &target_model,
                self.allow_loopback_custom,
            )
            .await?;
            return Ok((!existing.region.is_empty()).then(|| existing.region.clone()));
        }

        let probe = probe_model_provider(
            &existing.provider,
            api_key,
            explicit_model_id,
            self.provider_override(&existing.provider),
        )
        .await?;
        Ok(probe
            .region
            .or_else(|| (!existing.region.is_empty()).then(|| existing.region.clone())))
    }

    async fn replace_credential(
        &self,
        req: ReplaceCredentialRequest,
    ) -> Result<ReplaceCredentialResponse, Trailer> {
        let cred_id = req.credential_id.trim();
        let api_key = req.api_key.trim();
        let model_id = req.model_id.trim();
        if cred_id.is_empty()
            || cred_id.len() > 128
            || api_key.is_empty()
            || api_key.len() > 4096
            || model_id.len() > 200
        {
            return Err(invalid_request("Invalid replace credential request."));
        }

        let existing = {
            let store = self.store.clone();
            let id = cred_id.to_owned();
            tokio::task::spawn_blocking(move || store.get_credential(&id))
                .await
                .map_err(internal_err)?
                .map_err(store_err)?
        }
        .ok_or_else(credential_not_found_trailer)?;

        let model_opt = (!model_id.is_empty()).then_some(model_id);
        let region = self
            .probe_stored_credential(&existing, api_key, model_opt)
            .await
            .map_err(|failure| model_error_trailer(*failure.error))?;

        let now = now_unix_ms();
        let store = self.store.clone();
        let id = existing.id.clone();
        let api_key_owned = SecretString::new(api_key.to_owned());
        let updated = tokio::task::spawn_blocking(move || {
            store.replace_credential_secret(ReplaceCredentialSecretInput {
                id,
                api_key: api_key_owned,
                status: "ok".to_owned(),
                checked_at: now,
                region,
                now_ms: now,
            })
        })
        .await
        .map_err(internal_err)?
        .map_err(store_err)?
        .ok_or_else(credential_not_found_trailer)?;

        self.notify_readiness_changed();
        Ok(ReplaceCredentialResponse {
            credential: Some(updated),
        })
    }

    async fn recheck_credential(
        &self,
        req: RecheckCredentialRequest,
    ) -> Result<RecheckCredentialResponse, Trailer> {
        let cred_id = req.credential_id.trim();
        if cred_id.is_empty() || cred_id.len() > 128 {
            return Err(invalid_request("Invalid credentialId."));
        }

        let (existing, api_key) = {
            let store = self.store.clone();
            let id = cred_id.to_owned();
            tokio::task::spawn_blocking(move || -> Result<_, ModelStoreError> {
                let cred = store.get_credential(&id)?;
                let secret = match cred {
                    Some(_) => store.read_decrypted_secret(&id)?,
                    None => None,
                };
                Ok((cred, secret))
            })
            .await
            .map_err(internal_err)?
            .map_err(store_err)?
        };
        let (Some(existing), Some(api_key)) = (existing, api_key) else {
            return Err(credential_not_found_trailer());
        };

        let probe_res = self
            .probe_stored_credential(&existing, api_key.expose_secret(), None)
            .await;
        let (probe_ok, error_code, resolved_region) = match probe_res {
            Ok(region) => (true, None, region),
            Err(failure) => (
                false,
                Some(failure.error_code),
                (!existing.region.is_empty()).then(|| existing.region.clone()),
            ),
        };

        let next_status = if probe_ok {
            "ok".to_owned()
        } else {
            match error_code.as_deref() {
                Some("invalid_key") => "invalid_key".to_owned(),
                Some("out_of_credit") => "out_of_credit".to_owned(),
                _ => existing.status.clone(),
            }
        };

        let now = now_unix_ms();
        let store = self.store.clone();
        let id = existing.id.clone();
        let updated = tokio::task::spawn_blocking(move || {
            store.update_credential_check_status(UpdateCredentialCheckInput {
                id,
                status: next_status,
                checked_at: now,
                region: resolved_region,
                now_ms: now,
            })
        })
        .await
        .map_err(internal_err)?
        .map_err(store_err)?
        .ok_or_else(credential_not_found_trailer)?;

        self.notify_readiness_changed();
        Ok(RecheckCredentialResponse {
            credential: Some(updated),
            ok: probe_ok,
            error_code: error_code.unwrap_or_default(),
        })
    }

    fn disconnect_credential_sync(
        &self,
        req: DisconnectCredentialRequest,
    ) -> Result<DisconnectCredentialResponse, Trailer> {
        let cred_id = req.credential_id.trim();
        if cred_id.is_empty() || cred_id.len() > 128 {
            return Err(invalid_request("Invalid credentialId."));
        }
        if let Some(ref replacement) = req.replacement {
            validate_slot_target(replacement)?;
            if replacement.credential_id == cred_id {
                return Err(model_error_trailer(NormalizedModelError {
                    kind: "invalid_request".to_owned(),
                    code: "invalid_replacement_model".to_owned(),
                    message: "Choose a different model than the credential being disconnected."
                        .to_owned(),
                    retryable: false,
                    billing_mode: None,
                    resets_at: None,
                    http_status: None,
                }));
            }
        }

        let outcome = self
            .store
            .disconnect_credential(cred_id, req.replacement, now_unix_ms())
            .map_err(store_err)?;

        match outcome {
            DisconnectCredentialOutcome::NotFound => Err(credential_not_found_trailer()),
            DisconnectCredentialOutcome::InUse(_) => Err(model_error_trailer(NormalizedModelError {
                kind: "invalid_request".to_owned(),
                code: "credential_in_use".to_owned(),
                message: "Choose a replacement model for the Bots using this key before disconnecting."
                    .to_owned(),
                retryable: false,
                billing_mode: None,
                resets_at: None,
                http_status: None,
            })),
            DisconnectCredentialOutcome::Disconnected(updated_bot_ids) => {
                self.notify_readiness_changed();
                Ok(DisconnectCredentialResponse {
                    deleted: true,
                    credential_id: cred_id.to_owned(),
                    updated_bot_ids,
                })
            }
        }
    }

    async fn get_credential_balance(
        &self,
        req: GetCredentialBalanceRequest,
    ) -> Result<GetCredentialBalanceResponse, Trailer> {
        let cred_id = req.credential_id.trim();
        if cred_id.is_empty() || cred_id.len() > 128 {
            return Err(invalid_request("Invalid credentialId."));
        }

        let (existing, api_key) = {
            let store = self.store.clone();
            let id = cred_id.to_owned();
            tokio::task::spawn_blocking(move || -> Result<_, ModelStoreError> {
                let cred = store.get_credential(&id)?;
                let secret = match cred {
                    Some(_) => store.read_decrypted_secret(&id)?,
                    None => None,
                };
                Ok((cred, secret))
            })
            .await
            .map_err(internal_err)?
            .map_err(store_err)?
        };
        let (Some(existing), Some(api_key)) = (existing, api_key) else {
            return Err(credential_not_found_trailer());
        };

        let region = (!existing.region.is_empty()).then_some(existing.region.as_str());
        let override_url = self.provider_override(&existing.provider);
        Ok(fetch_credential_balance(
            &existing.id,
            &existing.provider,
            api_key.expose_secret(),
            region,
            override_url,
        )
        .await)
    }

    fn get_quota_sync(&self) -> Result<GetQuotaResponse, Trailer> {
        let now = now_unix_ms();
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
    pub fn report_quota_exhausted(
        &self,
        subscription_key: &str,
        reason: &str,
        resets_at: Option<i64>,
        affected_bot_ids: Vec<String>,
    ) {
        let trimmed_reason: String = reason.trim().chars().take(600).collect();
        let req = ReportQuotaRequest {
            subscription_key: subscription_key.to_owned(),
            reason: if trimmed_reason.is_empty() {
                "Coding plan usage limit reached.".to_owned()
            } else {
                trimmed_reason
            },
            has_resets_at: resets_at.is_some(),
            resets_at: resets_at.unwrap_or(0),
            affected_bot_ids,
        };
        let _ = self.report_quota_sync(req);
    }

    fn report_quota_sync(&self, req: ReportQuotaRequest) -> Result<ReportQuotaResponse, Trailer> {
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

        let now = now_unix_ms();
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

    fn clear_quota_sync(&self, req: ClearQuotaRequest) -> Result<ClearQuotaResponse, Trailer> {
        let subscription_key = req.subscription_key.trim();
        if subscription_key.is_empty() || subscription_key.len() > 128 {
            return Err(invalid_request("Invalid subscriptionKey."));
        }
        let (window, flushed_batches) = self
            .store
            .clear_quota_window(subscription_key, now_unix_ms())
            .map_err(store_err)?;
        self.sync_quota_wake_timer();
        self.notify_readiness_changed();
        Ok(ClearQuotaResponse {
            window: Some(window),
            flushed_batches,
        })
    }

    async fn start_sign_in(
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
            coding_plan,
            executable_path.as_deref(),
            self.activity.clone(),
            move || async move {
                let _ = refresh_state.refresh_host_runtimes(true).await;
            },
        )
        .await
        .map_err(|err| match err {
            SignInError::InvalidCodingPlan(msg) => invalid_request(msg),
            SignInError::CoreUnavailable => Trailer::error(
                StatusCode::Unavailable,
                DOMAIN_CODE_CORE_UNAVAILABLE,
                "No reachable herdr-core on this computer.",
            ),
            SignInError::LaunchFailed(msg) => Trailer::error(StatusCode::Internal, "", msg),
        })
    }
}

/// Registers all 14 `sigo.model_access.v1.ModelAccessService` handlers onto an `RpcServer`.
pub fn register_model_access_handlers(server: &RpcServer, state: Arc<ModelAccessServiceState>) {
    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes(METHOD_MODEL_ACCESS_GET_OVERVIEW, move |body, _ctx| {
            let state = Arc::clone(&state);
            async move {
                let _lease = state.activity.acquire_lease();
                let req = GetOverviewRequest::decode(body.as_slice()).map_err(decode_err)?;
                let resp = tokio::task::spawn_blocking(move || state.get_overview_sync(req))
                    .await
                    .map_err(internal_err)??;
                Ok(resp.encode_to_vec())
            }
        });
    }

    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes(METHOD_MODEL_ACCESS_DETECT_CLI_AGENTS, move |body, _ctx| {
            let state = Arc::clone(&state);
            async move {
                let _lease = state.activity.acquire_lease();
                let req = DetectCliAgentsRequest::decode(body.as_slice()).map_err(decode_err)?;
                let resp = state.detect_cli_agents(req).await?;
                Ok(resp.encode_to_vec())
            }
        });
    }

    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes(METHOD_MODEL_ACCESS_UPDATE_SLOTS, move |body, _ctx| {
            let state = Arc::clone(&state);
            async move {
                let _lease = state.activity.acquire_lease();
                let req = UpdateSlotsRequest::decode(body.as_slice()).map_err(decode_err)?;
                let resp = tokio::task::spawn_blocking(move || state.update_slots_sync(req))
                    .await
                    .map_err(internal_err)??;
                Ok(resp.encode_to_vec())
            }
        });
    }

    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes_to_completion(
            METHOD_MODEL_ACCESS_CONNECT_CREDENTIAL,
            move |body, _ctx| {
                let state = Arc::clone(&state);
                async move {
                    let _lease = state.activity.acquire_lease();
                    let req =
                        ConnectCredentialRequest::decode(body.as_slice()).map_err(decode_err)?;
                    let resp = state.connect_credential(req).await?;
                    Ok(resp.encode_to_vec())
                }
            },
        );
    }

    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes(
            METHOD_MODEL_ACCESS_DISCOVER_CUSTOM_MODELS,
            move |body, _ctx| {
                let state = Arc::clone(&state);
                async move {
                    let _lease = state.activity.acquire_lease();
                    let req =
                        DiscoverCustomModelsRequest::decode(body.as_slice()).map_err(decode_err)?;
                    let resp = state.discover_custom_models(req).await?;
                    Ok(resp.encode_to_vec())
                }
            },
        );
    }

    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes_to_completion(
            METHOD_MODEL_ACCESS_CONNECT_CUSTOM_ENDPOINT,
            move |body, _ctx| {
                let state = Arc::clone(&state);
                async move {
                    let _lease = state.activity.acquire_lease();
                    let req = ConnectCustomEndpointRequest::decode(body.as_slice())
                        .map_err(decode_err)?;
                    let resp = state.connect_custom_endpoint(req).await?;
                    Ok(resp.encode_to_vec())
                }
            },
        );
    }

    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes_to_completion(
            METHOD_MODEL_ACCESS_REPLACE_CREDENTIAL,
            move |body, _ctx| {
                let state = Arc::clone(&state);
                async move {
                    let _lease = state.activity.acquire_lease();
                    let req =
                        ReplaceCredentialRequest::decode(body.as_slice()).map_err(decode_err)?;
                    let resp = state.replace_credential(req).await?;
                    Ok(resp.encode_to_vec())
                }
            },
        );
    }

    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes_to_completion(
            METHOD_MODEL_ACCESS_RECHECK_CREDENTIAL,
            move |body, _ctx| {
                let state = Arc::clone(&state);
                async move {
                    let _lease = state.activity.acquire_lease();
                    let req =
                        RecheckCredentialRequest::decode(body.as_slice()).map_err(decode_err)?;
                    let resp = state.recheck_credential(req).await?;
                    Ok(resp.encode_to_vec())
                }
            },
        );
    }

    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes(
            METHOD_MODEL_ACCESS_DISCONNECT_CREDENTIAL,
            move |body, _ctx| {
                let state = Arc::clone(&state);
                async move {
                    let _lease = state.activity.acquire_lease();
                    let req =
                        DisconnectCredentialRequest::decode(body.as_slice()).map_err(decode_err)?;
                    let resp =
                        tokio::task::spawn_blocking(move || state.disconnect_credential_sync(req))
                            .await
                            .map_err(internal_err)??;
                    Ok(resp.encode_to_vec())
                }
            },
        );
    }

    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes(
            METHOD_MODEL_ACCESS_GET_CREDENTIAL_BALANCE,
            move |body, _ctx| {
                let state = Arc::clone(&state);
                async move {
                    let _lease = state.activity.acquire_lease();
                    let req =
                        GetCredentialBalanceRequest::decode(body.as_slice()).map_err(decode_err)?;
                    let resp = state.get_credential_balance(req).await?;
                    Ok(resp.encode_to_vec())
                }
            },
        );
    }

    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes(METHOD_MODEL_ACCESS_GET_QUOTA, move |body, _ctx| {
            let state = Arc::clone(&state);
            async move {
                let _lease = state.activity.acquire_lease();
                let _req = GetQuotaRequest::decode(body.as_slice()).map_err(decode_err)?;
                let resp = tokio::task::spawn_blocking(move || state.get_quota_sync())
                    .await
                    .map_err(internal_err)??;
                Ok(resp.encode_to_vec())
            }
        });
    }

    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes(METHOD_MODEL_ACCESS_REPORT_QUOTA, move |body, _ctx| {
            let state = Arc::clone(&state);
            async move {
                let _lease = state.activity.acquire_lease();
                let req = ReportQuotaRequest::decode(body.as_slice()).map_err(decode_err)?;
                let resp = tokio::task::spawn_blocking(move || state.report_quota_sync(req))
                    .await
                    .map_err(internal_err)??;
                Ok(resp.encode_to_vec())
            }
        });
    }

    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes(METHOD_MODEL_ACCESS_CLEAR_QUOTA, move |body, _ctx| {
            let state = Arc::clone(&state);
            async move {
                let _lease = state.activity.acquire_lease();
                let req = ClearQuotaRequest::decode(body.as_slice()).map_err(decode_err)?;
                let resp = tokio::task::spawn_blocking(move || state.clear_quota_sync(req))
                    .await
                    .map_err(internal_err)??;
                Ok(resp.encode_to_vec())
            }
        });
    }

    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes_to_completion(
            METHOD_MODEL_ACCESS_START_CODING_PLAN_SIGN_IN,
            move |body, _ctx| {
                let state = Arc::clone(&state);
                async move {
                    let _lease = state.activity.acquire_lease();
                    let req = StartCodingPlanSignInRequest::decode(body.as_slice())
                        .map_err(decode_err)?;
                    let resp = state.start_sign_in(req).await?;
                    Ok(resp.encode_to_vec())
                }
            },
        );
    }
}

fn find_slot_model_id_for_credential(
    store: &ModelAccessStore,
    credential_id: &str,
) -> Option<String> {
    let models = store.list_bot_models().ok()?;
    for config in models {
        if let Some(ref b) = config.brain
            && b.credential_id == credential_id
            && !b.model_id.trim().is_empty()
        {
            return Some(b.model_id.trim().to_owned());
        }
        if let Some(ref r) = config.routine_cheap
            && r.credential_id == credential_id
            && !r.model_id.trim().is_empty()
        {
            return Some(r.model_id.trim().to_owned());
        }
    }
    None
}

fn validate_slot_target(target: &ModelSlotTarget) -> Result<(), Trailer> {
    if !is_valid_mode(&target.mode)
        || target.provider.trim().is_empty()
        || target.provider.len() > 120
        || target.model_id.trim().is_empty()
        || target.model_id.len() > 200
        || target.credential_id.len() > 128
    {
        return Err(invalid_request("Invalid model slot target."));
    }
    if !target.cli_kind.is_empty() && get_coding_plan_setup(&target.cli_kind).is_none() {
        return Err(invalid_request("Invalid cliKind in model slot target."));
    }
    if !target.effort.is_empty() && !is_valid_effort(&target.effort) {
        return Err(invalid_request("Invalid effort in model slot target."));
    }
    Ok(())
}

fn model_error_trailer(error: NormalizedModelError) -> Trailer {
    let (status, http_status) = if error.code == "credential_not_found" {
        (StatusCode::NotFound, 404u16)
    } else if error.code == "credential_in_use" {
        (StatusCode::FailedPrecondition, 409u16)
    } else if error.kind == "circuit_open" {
        (StatusCode::Unavailable, 503u16)
    } else if PROVIDER_PROBE_ERROR_CODES.contains(&error.code.as_str()) {
        (StatusCode::FailedPrecondition, 422u16)
    } else {
        (StatusCode::InvalidArgument, 400u16)
    };
    let mut details = HashMap::new();
    details.insert("http_status".to_owned(), http_status.to_string());
    if let Ok(encoded) = serde_json::to_string(&error) {
        details.insert("normalized_error".to_owned(), encoded);
    }
    Trailer::error(status, error.code, error.message).with_details(details)
}

fn provider_already_connected_trailer(provider: &str) -> Trailer {
    model_error_trailer(NormalizedModelError {
        kind: "invalid_request".to_owned(),
        code: "provider_already_connected".to_owned(),
        message: format!("A credential for \"{provider}\" is already connected on this computer."),
        retryable: false,
        billing_mode: Some("byok_api".to_owned()),
        resets_at: None,
        http_status: None,
    })
}

fn credential_not_found_trailer() -> Trailer {
    model_error_trailer(NormalizedModelError {
        kind: "credential_missing".to_owned(),
        code: "credential_not_found".to_owned(),
        message: "That credential was not found on this computer.".to_owned(),
        retryable: false,
        billing_mode: None,
        resets_at: None,
        http_status: None,
    })
}

fn now_unix_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as i64)
}

fn invalid_request(message: impl Into<String>) -> Trailer {
    Trailer::error(
        StatusCode::InvalidArgument,
        DOMAIN_CODE_INVALID_REQUEST,
        message,
    )
}

fn decode_err(err: prost::DecodeError) -> Trailer {
    invalid_request(format!("Invalid protobuf request: {err}"))
}

fn store_err(err: ModelStoreError) -> Trailer {
    Trailer::error(StatusCode::Internal, "", err.to_string())
}

fn internal_err(err: impl std::fmt::Display) -> Trailer {
    Trailer::error(StatusCode::Internal, "", err.to_string())
}
