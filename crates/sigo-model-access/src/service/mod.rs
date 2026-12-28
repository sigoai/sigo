//! Model Access state and operations shared by the Runtime and RPC adapter.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use crate::catalog::DetectedCliAgent;
use crate::error::{RequestError, invalid_request};
use crate::readiness::ModelReadiness;
use sigo_coding_plans::{
    LimitedPlan, StoredModelFacts, first_bot_readiness, first_ready_plan, probe_host_runtimes,
};
use sigo_store::SqliteStore;

use sigo_types::id::{BotId, CredentialId, ModelId};
use sigo_types::secret::SecretString;
use sigo_types::sync::MutexExt;
use sigo_types::time::{Clock, UnixMs};
use tokio::sync::{Mutex as AsyncMutex, Notify};
use tokio_util::task::TaskTracker;

use super::catalog::{
    CLI_SUBSCRIPTION_KINDS, CODING_PLAN_DEFAULT_MODEL_ID, brain_adapter_for_cli_kind,
    coding_plan_model_id, get_coding_plan_setup, get_model_provider, get_provider_endpoint,
    is_listed_provider, is_valid_protocol, pick_recommended_coding_cli, subscription_key_for_cli,
    undiscovered_host_runtimes,
};
use super::choices::read_coding_plan_choices;
use super::endpoint_guard::{allow_loopback_custom_endpoints, read_provider_base_url_overrides};
use super::probe::{
    ProviderProbeFailure, discover_custom_endpoint_models, fetch_credential_balance,
    probe_custom_endpoint, probe_model_provider,
};
use super::readiness::{NormalizedModelError, bot_model_readiness, coding_plan_readiness};
use super::sign_in::start_coding_plan_sign_in;
use super::store::{
    DisconnectCredentialOutcome, ModelAccessStore, ModelStoreError, ReplaceCredentialSecretInput,
    SaveCredentialInput, StoredCredential, StoredSlotTarget, UpdateCredentialCheckInput,
    UpsertQuotaWindowInput,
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

/// Whether this process looked at the coding plans of the computer. What an earlier one saved can be
/// old: an agent may be signed in since.
#[derive(Clone, Copy, PartialEq, Eq)]
enum PlanLook {
    Never,
    Started,
    Done,
}

type ReadinessChangedHook = Arc<Mutex<Option<Arc<dyn Fn() + Send + Sync>>>>;

/// Resolved model target for a Bot turn; the Runtime shell maps this to its provider target.
#[derive(Debug, Clone)]
pub enum ResolvedModelTarget {
    SubscriptionCli {
        adapter: String,
        cli_kind: String,
        executable_path: String,
        model_id: ModelId,
        effort: Option<String>,
    },
    HttpApi {
        credential_id: CredentialId,
        provider: String,
        protocol: String,
        base_url: String,
        api_key: SecretString,
        model_id: ModelId,
    },
}

/// Model Access state shared by the Runtime and its RPC adapter.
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
    plan_look: Arc<Mutex<PlanLook>>,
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
        let environment_id = config.environment_id;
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
            plan_look: Arc::new(Mutex::new(PlanLook::Never)),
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
        super::probe::build_http_client().map_err(ModelAccessHttpError)
    }

    /// Returns the clean login-shell environment used for CLI discovery and Coding coding_plan turns.
    pub fn login_shell_environment() -> HashMap<String, String> {
        sigo_coding_plans::login_shell_environment()
    }

    /// Returns the persisted model readiness for `bot_id`.
    pub async fn model_readiness(&self, bot_id: &BotId) -> ModelReadiness {
        let selection = self.store.get_bot_model(bot_id).await.ok().flatten();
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
        bot_model_readiness(
            selection.as_ref().and_then(|s| s.brain.as_ref()),
            &discovery,
            &credentials,
            &quota_windows,
        )
    }

    /// Auto-assigns the first ready Coding coding_plan to a newly created Bot (ADR-0057 / SIGO-638).
    pub async fn auto_assign_ready_coding_plan(&self, bot_id: &BotId) {
        let Ok((discovery, stored)) = self.model_facts().await else {
            return;
        };
        if let Some(cli_kind) = first_ready_plan(&discovery, &stored.limited) {
            self.assign_model(bot_id, &plan_target(cli_kind)).await;
        }
    }

    /// What the first Bot would answer with (ADR-0118). `None` until this process looked at the coding
    /// plans; the first question starts that look, and its end reports a change of the readiness.
    pub async fn first_bot_model(&self) -> Option<ModelReadiness> {
        let look = {
            let mut look = self.plan_look.lock_unpoisoned();
            let known = *look;
            if known == PlanLook::Never {
                *look = PlanLook::Started;
            }
            known
        };
        if look == PlanLook::Never {
            let state = self.clone();
            self.tasks.spawn(async move {
                state.refresh_host_runtimes(false).await;
                state.notify_readiness_changed();
            });
        }
        if look != PlanLook::Done {
            return None;
        }
        let (discovery, stored) = self.model_facts().await.unwrap_or_default();
        Some(first_bot_readiness(&discovery, &stored))
    }

    /// What the Host daemon has to know to say the same while no Runtime runs.
    pub async fn stored_model_facts(&self) -> StoredModelFacts {
        self.model_facts().await.unwrap_or_default().1
    }

    /// Gives the first Bot what [`Self::first_bot_model`] said: a ready plan, else a working API key.
    pub async fn assign_first_bot_model(&self, bot_id: &BotId) {
        let Ok((discovery, stored)) = self.model_facts().await else {
            return;
        };
        let target = match first_ready_plan(&discovery, &stored.limited) {
            Some(cli_kind) => Some(plan_target(cli_kind)),
            None => self
                .store
                .list_credentials()
                .await
                .unwrap_or_default()
                .iter()
                .find_map(key_target),
        };
        if let Some(target) = target {
            self.assign_model(bot_id, &target).await;
        }
    }

    async fn assign_model(&self, bot_id: &BotId, brain: &StoredSlotTarget) {
        let now = self.clock.now().0;
        if let Err(error) = self.store.upsert_bot_model(bot_id, brain, None, now).await {
            tracing::warn!(%bot_id, %error, "The model of a new Bot could not be saved");
        }
    }

    async fn model_facts(
        &self,
    ) -> Result<(Vec<DetectedCliAgent>, StoredModelFacts), ModelStoreError> {
        let discovery = self.store.list_cli_detections().await?;
        let credentials = self.store.list_credentials().await?;
        let windows = self.store.list_quota_windows().await?;
        let limited = CLI_SUBSCRIPTION_KINDS.iter().filter_map(|&plan| {
            let key = subscription_key_for_cli(plan);
            let window = windows
                .iter()
                .find(|window| window.subscription_key == key && window.status == "exhausted")?;
            Some(LimitedPlan {
                coding_plan: plan.to_owned(),
                resets_at: window.resets_at,
            })
        });
        let stored = StoredModelFacts {
            limited: limited.collect(),
            key_ready: credentials.iter().any(|key| key_target(key).is_some()),
        };
        Ok((discovery, stored))
    }

    /// Resolves a Bot's configured model target into credentials and provider details.
    pub async fn resolve_model_target(
        &self,
        bot_id: &BotId,
    ) -> Result<ResolvedModelTarget, ModelTargetError> {
        let selection = self
            .store
            .get_bot_model(bot_id)
            .await?
            .ok_or(ModelTargetError::NoModel)?;
        let brain = selection.brain.ok_or(ModelTargetError::NoBrainSlot)?;
        match brain.mode.as_str() {
            "subscription_cli" => {
                let cli_kind = brain.cli_kind.unwrap_or_else(|| "claude-code".to_owned());
                let adapter = if brain.provider.is_empty() {
                    brain_adapter_for_cli_kind(&cli_kind).to_owned()
                } else {
                    brain.provider.clone()
                };
                let discovery = self.store.list_cli_detections().await?;
                let agent = discovery
                    .iter()
                    .find(|a| a.id.as_str() == cli_kind)
                    .ok_or_else(|| ModelTargetError::PlanNotDetected(cli_kind.clone()))?;
                if agent.executable_path.is_empty() {
                    return Err(ModelTargetError::ExecutableMissing(cli_kind));
                }
                Ok(ResolvedModelTarget::SubscriptionCli {
                    adapter,
                    cli_kind,
                    executable_path: agent.executable_path.clone(),
                    model_id: coding_plan_model_id(brain.model_id),
                    effort: brain.effort,
                })
            }
            "byok_api" | "custom_https" => {
                let cred = if let Some(id) = &brain.credential_id {
                    self.store.get_credential(id).await?
                } else {
                    self.store
                        .list_credentials()
                        .await?
                        .into_iter()
                        .find(|c| c.mode == brain.mode && c.provider == brain.provider)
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
    pub async fn report_credential_runtime_failure(
        &self,
        credential_id: &CredentialId,
        status: &str,
    ) {
        if !matches!(status, "invalid_key" | "out_of_credit") {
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
        *self.plan_look.lock_unpoisoned() = PlanLook::Done;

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

    async fn check_bot_exists(&self, bot_id: &BotId) -> Result<(), RequestError> {
        if !self
            .bots
            .bot_exists(bot_id)
            .await
            .map_err(RequestError::BotLookup)?
        {
            return Err(RequestError::BotNotFound);
        }
        Ok(())
    }
}

fn plan_target(cli_kind: &str) -> StoredSlotTarget {
    StoredSlotTarget {
        mode: "subscription_cli".to_owned(),
        provider: brain_adapter_for_cli_kind(cli_kind).to_owned(),
        model_id: ModelId::from_static(CODING_PLAN_DEFAULT_MODEL_ID),
        credential_id: None,
        cli_kind: Some(cli_kind.to_owned()),
        effort: None,
    }
}

/// A working key with the recommended model of its provider. A custom endpoint has none.
fn key_target(key: &StoredCredential) -> Option<StoredSlotTarget> {
    let model = get_model_provider(&key.provider)?.recommended_model;
    if key.status != "ok" || model.is_empty() {
        return None;
    }
    Some(StoredSlotTarget {
        mode: key.mode.clone(),
        provider: key.provider.clone(),
        model_id: ModelId::from_static(model),
        credential_id: Some(key.id.clone()),
        cli_kind: None,
        effort: None,
    })
}

async fn find_slot_model_id_for_credential(
    store: &ModelAccessStore,
    credential_id: &CredentialId,
) -> Option<ModelId> {
    let models = store.list_bot_models().await.ok()?;
    for config in models {
        if let Some(ref b) = config.brain
            && b.credential_id.as_ref() == Some(credential_id)
            && !b.model_id.as_str().trim().is_empty()
        {
            return b.model_id.as_str().trim().parse().ok();
        }
        if let Some(ref r) = config.routine_cheap
            && r.credential_id.as_ref() == Some(credential_id)
            && !r.model_id.as_str().trim().is_empty()
        {
            return r.model_id.as_str().trim().parse().ok();
        }
    }
    None
}

mod credentials;
mod overview;
mod rpc;

pub use rpc::ModelAccessRpc;
