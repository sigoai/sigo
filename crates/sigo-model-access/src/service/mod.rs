//! Protobuf `sigo.model_access.v1.ModelAccessService` handlers for all 14 Model Access routes
//! inside `sigo-runtime`.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use sigo_protocol::model_access::v1::{
    ClearQuotaRequest, ClearQuotaResponse, ConnectCredentialRequest, ConnectCredentialResponse,
    ConnectCustomEndpointRequest, ConnectCustomEndpointResponse, DetectCliAgentsRequest,
    DetectCliAgentsResponse, DetectedCliAgent, DisconnectCredentialRequest,
    DisconnectCredentialResponse, DiscoverCustomModelsRequest, DiscoverCustomModelsResponse,
    GetCredentialBalanceRequest, GetCredentialBalanceResponse, GetOverviewRequest,
    GetOverviewResponse, GetQuotaRequest, GetQuotaResponse, ModelAccessService,
    ModelCredentialSummary, ModelSlotTarget, RecheckCredentialRequest, RecheckCredentialResponse,
    ReplaceCredentialRequest, ReplaceCredentialResponse, ReportQuotaRequest, ReportQuotaResponse,
    StartCodingPlanSignInRequest, StartCodingPlanSignInResponse, UpdateSlotsRequest,
    UpdateSlotsResponse,
};
use sigo_rpc::{RpcAuthorizer, StatusCode, Trailer};
use sigo_store::SqliteStore;
use sigo_types::error::codes;
use sigo_types::id::BotId;
use sigo_types::secret::SecretString;
use sigo_types::sync::MutexExt;
use sigo_types::time::{Clock, UnixMs};
use tokio::sync::{Mutex as AsyncMutex, Notify};
use tokio_util::task::TaskTracker;

use super::catalog::{
    CLI_SUBSCRIPTION_KINDS, CODING_PLAN_DEFAULT_MODEL_ID, PROVIDER_PROBE_ERROR_CODES,
    brain_adapter_for_cli_kind, coding_plan_model_id, get_coding_plan_setup, get_model_provider,
    get_provider_endpoint, is_listed_provider, is_valid_effort, is_valid_mode, is_valid_protocol,
    pick_recommended_coding_cli, subscription_key_for_cli, undiscovered_host_runtimes,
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
use crate::config::{ActivityPort, BotExistsPort, Config, WorkbenchCall};
use crate::error::{ModelAccessError, ModelAccessHttpError, ModelTargetError};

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

/// Resolved model target for a Bot turn; the Runtime shell maps this to its provider target.
#[derive(Debug, Clone)]
pub enum ResolvedModelTarget {
    SubscriptionCli {
        adapter: String,
        cli_kind: String,
        executable_path: String,
        model_id: String,
        effort: Option<String>,
    },
    HttpApi {
        credential_id: String,
        provider: String,
        protocol: String,
        base_url: String,
        api_key: SecretString,
        model_id: String,
    },
}

/// Shared state backing `ModelAccessService` inside `sigo-runtime`.
#[derive(Clone)]
pub struct ModelAccessServiceState {
    store: ModelAccessStore,
    bots: Arc<dyn BotExistsPort>,
    activity: Arc<dyn ActivityPort>,
    clock: Arc<dyn Clock>,
    tasks: TaskTracker,
    provider_base_urls: HashMap<String, String>,
    allow_loopback_custom: bool,
    discovery_flight: Arc<AsyncMutex<DiscoveryFlight>>,
    quota_timer: Arc<Mutex<QuotaTimerState>>,
    on_readiness_changed: ReadinessChangedHook,
}

impl ModelAccessServiceState {
    pub async fn open(
        config: Config,
        sqlite: SqliteStore,
        bots: Arc<dyn BotExistsPort>,
        activity: Arc<dyn ActivityPort>,
    ) -> Result<Self, ModelAccessError> {
        let environment_id = config.environment_id.as_str().to_owned();
        let store = ModelAccessStore::open(sqlite, &config.state_dir, environment_id).await?;
        let state = Self {
            store,
            bots,
            activity,
            clock: config.clock,
            tasks: config.tasks,
            provider_base_urls: read_provider_base_url_overrides(),
            allow_loopback_custom: allow_loopback_custom_endpoints(),
            discovery_flight: Arc::new(AsyncMutex::new(DiscoveryFlight { in_flight: None })),
            quota_timer: Arc::new(Mutex::new(QuotaTimerState {
                scheduled_wake_at: None,
                handle: None,
            })),
            on_readiness_changed: Arc::new(Mutex::new(None)),
        };
        state.sync_quota_wake_timer().await;
        Ok(state)
    }

    /// Returns the shared model-access HTTP client (provider probes and Runtime model calls).
    pub fn http_client() -> Result<reqwest::Client, ModelAccessHttpError> {
        super::probe::build_http_client().map_err(|err| ModelAccessHttpError::new(err.to_string()))
    }

    /// Returns the clean login-shell environment used for CLI discovery and Coding coding_plan turns.
    pub fn login_shell_environment() -> HashMap<String, String> {
        super::discovery::login_shell_environment()
    }

    /// Returns the persisted model readiness for `bot_id`.
    pub async fn model_readiness(
        &self,
        bot_id: &BotId,
    ) -> sigo_protocol::model_access::v1::ModelReadiness {
        let selection = self
            .store
            .get_bot_model(bot_id.as_str())
            .await
            .ok()
            .flatten();
        let discovery = self
            .store
            .list_cli_detections()
            .await
            .ok()
            .unwrap_or_default();
        let credentials = self.store.list_credentials().await.ok().unwrap_or_default();
        let quota_windows = self
            .store
            .list_quota_windows()
            .await
            .ok()
            .unwrap_or_default();
        bot_model_readiness(selection.as_ref(), &discovery, &credentials, &quota_windows)
    }

    /// Auto-assigns the first ready Coding coding_plan to a newly created Bot (ADR-0057 / SIGO-638).
    pub async fn auto_assign_ready_coding_plan(&self, bot_id: &BotId) {
        let Ok(discovery) = self.store.list_cli_detections().await else {
            return;
        };
        let Ok(credentials) = self.store.list_credentials().await else {
            return;
        };
        let Ok(quota_windows) = self.store.list_quota_windows().await else {
            return;
        };
        for &cli_kind in CLI_SUBSCRIPTION_KINDS {
            let brain = ModelSlotTarget {
                mode: "subscription_cli".to_owned(),
                provider: brain_adapter_for_cli_kind(cli_kind).to_owned(),
                model_id: CODING_PLAN_DEFAULT_MODEL_ID.to_owned(),
                credential_id: String::new(),
                cli_kind: cli_kind.to_owned(),
                effort: String::new(),
            };
            let synthetic = sigo_protocol::model_access::v1::ModelSlotConfig {
                bot_id: bot_id.as_str().to_owned(),
                brain: Some(brain.clone()),
                routine_cheap: None,
                updated_at: 0,
            };
            let readiness =
                bot_model_readiness(Some(&synthetic), &discovery, &credentials, &quota_windows);
            if readiness.state == "ready" {
                let _ = self
                    .store
                    .upsert_bot_model(bot_id.as_str(), &brain, None, self.clock.now().0)
                    .await;
                return;
            }
        }
    }

    /// Resolves a Bot's configured model target into credentials and provider details.
    pub async fn resolve_model_target(
        &self,
        bot_id: &BotId,
    ) -> Result<ResolvedModelTarget, ModelTargetError> {
        let selection = self
            .store
            .get_bot_model(bot_id.as_str())
            .await?
            .ok_or(ModelTargetError::NoModel)?;
        let brain = selection.brain.ok_or(ModelTargetError::NoBrainSlot)?;
        match brain.mode.as_str() {
            "subscription_cli" => {
                let cli_kind = if brain.cli_kind.is_empty() {
                    "claude-code".to_owned()
                } else {
                    brain.cli_kind.clone()
                };
                let adapter = if brain.provider.is_empty() {
                    brain_adapter_for_cli_kind(&cli_kind).to_owned()
                } else {
                    brain.provider.clone()
                };
                let discovery = self.store.list_cli_detections().await?;
                let agent = discovery
                    .iter()
                    .find(|a| a.id == cli_kind)
                    .ok_or_else(|| ModelTargetError::PlanNotDetected(cli_kind.clone()))?;
                if agent.executable_path.is_empty() {
                    return Err(ModelTargetError::ExecutableMissing(cli_kind));
                }
                Ok(ResolvedModelTarget::SubscriptionCli {
                    adapter,
                    cli_kind,
                    executable_path: agent.executable_path.clone(),
                    model_id: coding_plan_model_id(&brain.model_id).to_owned(),
                    effort: (!brain.effort.is_empty()).then(|| brain.effort.clone()),
                })
            }
            "byok_api" | "custom_https" => {
                let cred = if brain.credential_id.is_empty() {
                    self.store
                        .list_credentials()
                        .await?
                        .into_iter()
                        .find(|c| c.mode == brain.mode && c.provider == brain.provider)
                } else {
                    self.store.get_credential(&brain.credential_id).await?
                }
                .ok_or(ModelTargetError::CredentialNotFound)?;
                let api_key = match self.store.read_decrypted_secret(&cred.id).await? {
                    Some(secret) => secret,
                    None if cred.mode == "custom_https" && cred.key_last4.is_empty() => {
                        SecretString::new(String::new())
                    }
                    None => return Err(ModelTargetError::KeyUnreadable),
                };
                let base_url = if let Some(override_url) = self.provider_override(&cred.provider) {
                    override_url.to_owned()
                } else if !cred.base_url.is_empty() {
                    cred.base_url.clone()
                } else {
                    get_provider_endpoint(
                        &cred.provider,
                        (!cred.region.is_empty()).then_some(cred.region.as_str()),
                    )
                    .map_or("https://api.openai.com/v1", |ep| ep.base_url)
                    .to_owned()
                };
                let protocol = if !cred.protocol.is_empty() {
                    cred.protocol.clone()
                } else if cred.provider == "anthropic" {
                    "anthropic-messages".to_owned()
                } else {
                    "openai-completions".to_owned()
                };
                Ok(ResolvedModelTarget::HttpApi {
                    credential_id: cred.id,
                    provider: cred.provider,
                    protocol,
                    base_url,
                    api_key,
                    model_id: brain.model_id,
                })
            }
            other => Err(ModelTargetError::UnsupportedMode(other.to_owned())),
        }
    }

    pub fn shutdown(&self) {
        let mut guard = self.quota_timer.lock_unpoisoned();
        if let Some(handle) = guard.handle.take() {
            handle.abort();
        }
        guard.scheduled_wake_at = None;
    }

    /// Registers a listener notified whenever CLI discovery, slots, credentials, or quota change.
    pub fn set_on_readiness_changed(&self, callback: Arc<dyn Fn() + Send + Sync>) {
        *self.on_readiness_changed.lock_unpoisoned() = Some(callback);
    }

    fn notify_readiness_changed(&self) {
        let cb = self.on_readiness_changed.lock_unpoisoned().clone();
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
    pub async fn report_credential_runtime_failure(&self, credential_id: &str, status: &str) {
        if credential_id.is_empty() || !matches!(status, "invalid_key" | "out_of_credit") {
            return;
        }
        let now = self.clock.now().0;
        let _ = self
            .store
            .update_credential_check_status(UpdateCredentialCheckInput {
                id: credential_id.to_owned(),
                status: status.to_owned(),
                checked_at: now,
                region: None,
                now_ms: now,
            })
            .await;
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
            return self.store.list_cli_detections().await.ok();
        }

        let result = probe_host_runtimes().await;
        if let Some(ref agents) = result {
            let _ = self.store.save_cli_detections(agents).await;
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

    async fn sync_quota_wake_timer(&self) {
        let earliest = self.store.earliest_quota_wake_at().await.ok().flatten();
        self.schedule_quota_wake(earliest);
    }

    fn schedule_quota_wake(&self, earliest: Option<i64>) {
        self.activity.set_next_wake_at_ms(earliest.map(UnixMs));

        let mut guard = self.quota_timer.lock_unpoisoned();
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
        let delay_ms = u64::try_from(target_ms.saturating_sub(self.clock.now().0)).unwrap_or(0);
        let state = self.clone();
        guard.handle = Some(self.tasks.spawn(async move {
            tokio::time::sleep(Duration::from_millis(delay_ms)).await;
            let store = &state.store;
            let now = state.clock.now().0;
            let _ = store.flush_due_quota_windows(now).await;
            state.sync_quota_wake_timer().await;
        }));
    }

    async fn check_bot_exists(&self, bot_id: &str) -> Result<(), Trailer> {
        let Ok(bot_id) = BotId::try_from(bot_id.to_owned()) else {
            return Err(Trailer::error(
                StatusCode::NotFound,
                codes::BOT_NOT_FOUND,
                "Bot not found.",
            ));
        };
        let exists = self
            .bots
            .bot_exists(&bot_id)
            .await
            .map_err(|err| Trailer::error(StatusCode::Internal, "", err.to_string()))?;
        if !exists {
            return Err(Trailer::error(
                StatusCode::NotFound,
                codes::BOT_NOT_FOUND,
                "Bot not found.",
            ));
        }
        Ok(())
    }
}

async fn find_slot_model_id_for_credential(
    store: &ModelAccessStore,
    credential_id: &str,
) -> Option<String> {
    let models = store.list_bot_models().await.ok()?;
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

fn invalid_request(message: impl Into<String>) -> Trailer {
    Trailer::error(StatusCode::InvalidArgument, codes::INVALID_REQUEST, message)
}

fn store_err(err: impl std::fmt::Display) -> Trailer {
    Trailer::error(StatusCode::Internal, "", err.to_string())
}

mod credentials;
mod overview;
mod rpc;

pub use rpc::ModelAccessRpc;
