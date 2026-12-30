//! Routines application service, scheduler tick, condition runner,
//! and Relay webhook ingestion/sync inside `sigo-runtime` (SIGO-850).

use sigo_types::id::{BotId, DecisionCardId, EnvironmentId, RoutineId};

use sigo_types::patch::Patch;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use crate::RoutineError;
use crate::model::{
    ConditionCheck, ConditionInput, ConditionSource, ConditionTrigger, CreateRoutine,
    RelayDelivery, RelaySync, RoutineChange, RoutineDetail, RoutineHit, RoutineList,
    RoutineSummary, RoutineTrigger, RoutineTriggerInput, RunResult, ScheduleTrigger, UpdateRoutine,
    WebhookOutcome, WebhookReceipt, WebhookTrigger, WebhookTriggerInput,
};
use base64::engine::general_purpose::STANDARD as BASE64_STD;
use sigo_service_client::SealedWebhookDeliveryJson;
use sigo_types::error::{DomainError, IntoDomainError};
use sigo_types::secret::SecretString;
use sigo_types::sync::MutexExt;
use sigo_types::time::{Clock, UnixMs, format_rfc3339_millis};
use url::Url;
use uuid::Uuid;

use crate::condition::{
    REPOSITORY_CONDITION_TIMEOUT, evaluate_condition_step, read_local_repository_condition,
};
use crate::config::{BotDirectoryPort, Config, RoutineActivityPort};
use crate::crypto::{
    RoutineVault, SealedBoxWire, build_masked_webhook_url, build_webhook_ingress_url,
    extract_webhook_dedup_key, generate_webhook_crypto_material, open_webhook_payload,
    verify_webhook_hmac,
};
use crate::error::{AutomationError, RoutinesOpenError};
use crate::relay_http::RelayWebhookHttpClient;
use crate::schedule::{
    DEFAULT_CONDITION_POLL_INTERVAL_MS, DEFAULT_ROUTINE_COOLDOWN_MS,
    MAX_CONDITION_POLL_INTERVAL_MS, MAX_ROUTINE_COOLDOWN_MS, MIN_ROUTINE_INTERVAL_MS,
    WEBHOOK_DELIVERY_MAX_AGE_MS, compute_next_schedule_at, format_trigger_summary,
    initial_next_run_at, validate_schedule_trigger,
};
use crate::store::{
    CONDITION_SOURCE_REMOVED_REASON, CasFailure, InsertRoutineParams, InsertRoutineProposal,
    PushableRoutineReport, RoutineStore, UpdateRoutineParams, UpsertWebhookEndpoint,
    WebhookEndpointRecord,
};

const MAX_ROUTINE_NAME_CHARS: usize = 120;
const MAX_ROUTINE_INSTRUCTIONS_CHARS: usize = 4_000;
const MAX_TRIGGER_SUMMARY_CHARS: usize = 400;
const MAX_PUSHABLE_ROUTINE_REPORTS: i64 = 100;

/// Compact Routine state projected into `<state_dir>/runtime-state.pb` (ADR-0082).
#[derive(Debug, Clone, Default)]
pub struct RoutineRuntimeSnapshot {
    pub routines: Vec<RoutineSummary>,
    pub due_now: bool,
    pub next_wake_at_ms: Option<i64>,
    pub has_webhook_endpoints: bool,
    pub muted_bot_ids: Vec<BotId>,
    pub pushable_reports: Vec<PushableRoutineReport>,
}

/// Callback notified whenever Routine reports or Bot mute preferences change.
pub type RoutineChangeHook = Arc<dyn Fn() + Send + Sync>;

/// Shared state backing `sigo.routines.v1.RoutinesService` inside `sigo-runtime`.
#[derive(Clone)]
pub struct RoutinesServiceState {
    environment_id: EnvironmentId,
    store: RoutineStore,
    clock: Arc<dyn Clock>,
    activity: Arc<dyn RoutineActivityPort>,
    bots: Arc<dyn BotDirectoryPort>,
    relay: RelayWebhookHttpClient,
    pending_proposal_urls: Arc<Mutex<HashMap<DecisionCardId, (String, RoutineId)>>>,
    dispatch: Arc<tokio::sync::Mutex<()>>,
    starter: Arc<std::sync::OnceLock<Arc<dyn crate::RoutineTurnPort>>>,
    on_change: Arc<Mutex<Option<RoutineChangeHook>>>,
}

impl RoutinesServiceState {
    pub async fn open(config: Config) -> Result<Self, RoutinesOpenError> {
        let vault = RoutineVault::load_or_create(&config.state_dir)?;
        let store = RoutineStore::open(config.sqlite.clone(), vault);
        store
            .migrate_schedules()
            .await
            .map_err(RoutinesOpenError::Store)?;
        let relay = RelayWebhookHttpClient::new(config.relay);
        let state = Self {
            environment_id: config.environment_id,
            store,
            clock: config.clock,
            activity: config.activity,
            bots: config.bots,
            relay,
            pending_proposal_urls: Arc::new(Mutex::new(HashMap::new())),
            dispatch: Arc::default(),
            starter: Arc::default(),
            on_change: Arc::new(Mutex::new(None)),
        };
        state.refresh_next_wake().await;
        Ok(state)
    }

    pub fn set_turn_starter(&self, starter: Arc<dyn crate::RoutineTurnPort>) {
        assert!(self.starter.set(starter).is_ok());
    }

    fn now_ms(&self) -> i64 {
        self.clock.now().0
    }

    pub fn environment_id(&self) -> &EnvironmentId {
        &self.environment_id
    }

    pub async fn list_routines_for_bot(
        &self,
        bot_id: &BotId,
    ) -> Result<Vec<RoutineSummary>, DomainError> {
        self.store
            .list_routines(Some(bot_id))
            .await
            .map_err(|err| RoutineError::from(err).into_domain_error())
    }

    pub async fn recent_reports(
        &self,
        bot: &BotId,
        name: Option<String>,
    ) -> Result<Vec<crate::RecentReport>, DomainError> {
        self.store
            .recent_reports(bot.clone(), name, self.starter.get().cloned())
            .await
            .map_err(|err| RoutineError::from(err).into_domain_error())
    }

    /// The conversations of the newest hits of a Bot, newest first.
    pub async fn hit_conversations(
        &self,
        bot: &BotId,
        limit: u32,
    ) -> Result<Vec<crate::HitConversation>, DomainError> {
        self.store
            .hit_conversations(bot.clone(), limit)
            .await
            .map_err(|err| RoutineError::from(err).into_domain_error())
    }

    pub async fn is_bot_routine_muted(&self, bot_id: &BotId) -> Result<bool, DomainError> {
        self.store
            .is_bot_muted(bot_id)
            .await
            .map_err(|err| RoutineError::from(err).into_domain_error())
    }

    pub async fn webhook_endpoint_for_routine(
        &self,
        routine_id: &RoutineId,
    ) -> Result<Option<WebhookEndpointRecord>, DomainError> {
        self.store
            .get_webhook_endpoint_by_routine_id(routine_id)
            .await
            .map_err(|err| RoutineError::from(err).into_domain_error())
    }

    pub fn encrypt_vault_secret_for_migration(
        &self,
        plaintext: &str,
    ) -> Result<String, DomainError> {
        self.store
            .vault()
            .encrypt(plaintext)
            .map_err(IntoDomainError::into_domain_error)
    }

    pub(crate) fn encrypt_vault_secret(
        &self,
        plaintext: &str,
    ) -> Result<String, crate::crypto::RoutineCryptoError> {
        self.store.vault().encrypt(plaintext)
    }

    pub fn set_on_change(&self, hook: RoutineChangeHook) {
        *self.on_change.lock_unpoisoned() = Some(hook);
    }

    fn notify_changed(&self) {
        let hook = self.on_change.lock_unpoisoned().clone();
        if let Some(cb) = hook {
            cb();
        }
    }

    /// Computes and publishes the earliest scheduled future wake timestamp to the activity tracker.
    pub async fn refresh_next_wake(&self) -> Option<i64> {
        let mut next = None;
        for (bot_id, wake_at) in self.store.list_scheduled_wakes().await.unwrap_or_default() {
            if self.bots.is_bot_active(&bot_id).await.unwrap_or(true) {
                next = Some(next.map_or(wake_at, |current: i64| current.min(wake_at)));
            }
        }
        self.activity.set_next_wake_at_ms(next.map(UnixMs));
        next
    }

    pub async fn has_pending_durable_work(&self) -> bool {
        let Ok(bot_ids) = self.store.queued_delivery_bot_ids().await else {
            return false;
        };
        for bot_id in bot_ids {
            if self.bots.is_bot_active(&bot_id).await.unwrap_or(false) {
                return true;
            }
        }
        false
    }

    /// Projects all Routine demand, webhook endpoints, mute preferences, and pushable reports
    /// for the Runtime state snapshot.
    pub async fn runtime_snapshot(&self, now_ms: i64) -> RoutineRuntimeSnapshot {
        let routines = self.store.list_routines(None).await.unwrap_or_default();
        let mut due_now = false;
        let mut next_wake_at_ms: Option<i64> = None;
        for routine in &routines {
            if !routine.enabled {
                continue;
            }
            let trigger_kind = routine_trigger_kind(routine);
            if !matches!(trigger_kind, "schedule" | "condition") {
                continue;
            }
            let active = self.is_bot_active(&routine.bot_id).await.unwrap_or(true);
            if !active {
                continue;
            }
            if let Some(next_run_at) = routine.next_run_at {
                if next_run_at <= now_ms {
                    due_now = true;
                } else {
                    next_wake_at_ms = Some(match next_wake_at_ms {
                        Some(current) => current.min(next_run_at),
                        None => next_run_at,
                    });
                }
            }
        }
        RoutineRuntimeSnapshot {
            routines,
            due_now,
            next_wake_at_ms,
            has_webhook_endpoints: self.store.has_webhook_endpoints().await.unwrap_or(false),
            muted_bot_ids: self.store.list_muted_bot_ids().await.unwrap_or_default(),
            pushable_reports: self
                .store
                .list_pushable_reports(MAX_PUSHABLE_ROUTINE_REPORTS)
                .await
                .unwrap_or_default(),
        }
    }

    pub fn register_pending_proposal_url(
        &self,
        card_id: DecisionCardId,
        url: String,
        routine_id: RoutineId,
    ) {
        self.pending_proposal_urls
            .lock_unpoisoned()
            .insert(card_id, (url, routine_id));
    }

    async fn list_routines(&self, bot_id: Option<BotId>) -> Result<RoutineList, RoutineError> {
        let routines = self.store.list_routines(bot_id.as_ref()).await?;
        let notifications_muted = match bot_id.as_ref() {
            Some(bid) => self.store.is_bot_muted(bid).await?,
            None => false,
        };
        let next = self.refresh_next_wake().await;
        Ok(RoutineList {
            routines,
            notifications_muted,
            next_scheduled_wake_at: next,
        })
    }

    async fn get_routine(&self, routine_id: &RoutineId) -> Result<RoutineDetail, RoutineError> {
        let Some(routine) = self.store.get_routine(routine_id).await? else {
            return Err(RoutineError::NotFound);
        };
        let hits = self
            .store
            .list_recent_hits(routine_id, self.starter.get().cloned())
            .await?;
        let replayable_webhook_at = self
            .store
            .latest_call(&routine)
            .await?
            .map(|call| call.received_at);
        Ok(RoutineDetail {
            replayable_webhook_at,
            routine,
            hits,
        })
    }

    /// Add the Bot's one enabled Routine inside its creation transaction.
    pub fn insert_bot_proposal_tx(
        &self,
        tx: &rusqlite::Transaction<'_>,
        bot_id: &BotId,
        trigger: RoutineTrigger,
        name: &str,
        instructions: &str,
        now_ms: i64,
    ) -> Result<(), sigo_store::StoreError> {
        if matches!(trigger, RoutineTrigger::Webhook(_)) {
            return Err(std::io::Error::other("A Bot proposal cannot create a Webhook").into());
        }
        ensure_can_run(&trigger, true).map_err(std::io::Error::other)?;
        let id = format!("rtn_{}", short_hex_12())
            .parse()
            .map_err(std::io::Error::other)?;
        let next_run_at = initial_next_run_at(&id, &trigger, true, UnixMs(now_ms))
            .ok_or_else(|| std::io::Error::other("No next Routine time"))?;
        crate::store::insert_routine_tx(
            tx,
            &InsertRoutineParams {
                id,
                environment_id: self.environment_id.clone(),
                bot_id: bot_id.clone(),
                name: name.to_owned(),
                instructions: instructions.to_owned(),
                trigger,
                enabled: true,
                cooldown_ms: DEFAULT_ROUTINE_COOLDOWN_MS,
                next_run_at: Some(next_run_at.0),
                webhook: None,
                now_ms,
            },
        )
    }

    pub async fn routine_created(&self) {
        self.refresh_next_wake().await;
        self.notify_changed();
    }

    async fn create_routine(&self, req: CreateRoutine) -> Result<RoutineChange, RoutineError> {
        let bot_id = req.bot_id;
        let name = req.name.trim();
        let name_len = name.chars().count();
        if name_len == 0 || name_len > MAX_ROUTINE_NAME_CHARS {
            return Err(invalid_request("Routine name must be 1..=120 characters."));
        }
        let instructions = req.instructions.trim();
        let instr_len = instructions.chars().count();
        if instr_len == 0 || instr_len > MAX_ROUTINE_INSTRUCTIONS_CHARS {
            return Err(invalid_request(
                "Routine instructions must be 1..=4000 characters.",
            ));
        }
        let enabled = req.enabled;
        let cooldown_ms = req.cooldown_ms;
        if !(0..=MAX_ROUTINE_COOLDOWN_MS).contains(&cooldown_ms) {
            return Err(invalid_request("Invalid cooldownMs."));
        }

        let now_ms = self.now_ms();
        let routine_id = format!("rtn_{}", short_hex_12()).parse()?;
        let (resolved_trigger, one_time_webhook_url, webhook_upsert) = self
            .resolve_trigger_for_create(&routine_id, &bot_id, req.trigger, now_ms)
            .await?;

        let next_run_at =
            initial_next_run_at(&routine_id, &resolved_trigger, enabled, UnixMs(now_ms))
                .map(|t| t.0);
        let params = InsertRoutineParams {
            id: routine_id,
            environment_id: self.environment_id.clone(),
            bot_id,
            name: name.to_owned(),
            instructions: instructions.to_owned(),
            trigger: resolved_trigger,
            enabled,
            cooldown_ms,
            next_run_at,
            webhook: webhook_upsert,
            now_ms,
        };

        let routine = self.store.insert_routine(params).await?;
        self.routine_created().await;

        Ok(RoutineChange {
            routine,
            one_time_webhook_url,
        })
    }

    async fn update_routine(&self, req: UpdateRoutine) -> Result<RoutineChange, RoutineError> {
        let routine_id = req.routine_id;
        validate_version(req.expected_version)?;

        let existing = self
            .store
            .get_routine(&routine_id)
            .await?
            .ok_or(RoutineError::NotFound)?;

        if req
            .expected_version
            .is_some_and(|version| version != existing.version)
        {
            return Err(RoutineError::VersionConflict);
        }

        let name = if let Some(name) = req.name {
            let trimmed = name.trim();
            let len = trimmed.chars().count();
            if len == 0 || len > MAX_ROUTINE_NAME_CHARS {
                return Err(invalid_request("Routine name must be 1..=120 characters."));
            }
            Some(trimmed.to_owned())
        } else {
            None
        };
        let instructions = if let Some(instructions) = req.instructions {
            let trimmed = instructions.trim();
            let len = trimmed.chars().count();
            if len == 0 || len > MAX_ROUTINE_INSTRUCTIONS_CHARS {
                return Err(invalid_request(
                    "Routine instructions must be 1..=4000 characters.",
                ));
            }
            Some(trimmed.to_owned())
        } else {
            None
        };
        let cooldown_ms = req.cooldown_ms;
        if cooldown_ms.is_some_and(|ms| !(0..=MAX_ROUTINE_COOLDOWN_MS).contains(&ms)) {
            return Err(invalid_request("Invalid cooldownMs."));
        }
        let enabled = req.enabled;

        let now_ms = self.now_ms();
        let (next_trigger, one_time_webhook_url, upsert_webhook, delete_webhook) =
            if let Some(trigger_input) = req.trigger {
                self.resolve_trigger_for_update(
                    &existing,
                    trigger_input,
                    req.rotate_webhook_token,
                    now_ms,
                )
                .await?
            } else if req.rotate_webhook_token
                && matches!(existing.trigger, RoutineTrigger::Webhook(_))
            {
                let empty_wh = RoutineTriggerInput::Webhook(WebhookTriggerInput::default());
                self.resolve_trigger_for_update(&existing, empty_wh, true, now_ms)
                    .await?
            } else {
                (None, None, None, false)
            };

        let effective_trigger = next_trigger.as_ref().unwrap_or(&existing.trigger);
        let effective_enabled = enabled.unwrap_or(existing.enabled);
        ensure_can_run(effective_trigger, effective_enabled)?;
        let next_run_at = if next_trigger.is_some() || enabled.is_some() {
            Patch::Set(
                initial_next_run_at(
                    &routine_id,
                    effective_trigger,
                    effective_enabled,
                    UnixMs(now_ms),
                )
                .map(|t| t.0),
            )
        } else {
            Patch::Keep
        };

        let params = UpdateRoutineParams {
            routine_id,
            expected_version: Some(req.expected_version.unwrap_or(existing.version)),
            name,
            instructions,
            trigger: next_trigger,
            enabled,
            cooldown_ms,
            next_run_at,
            upsert_webhook,
            delete_webhook,
            now_ms,
        };

        let result = self.store.update_routine(params).await?;
        let updated = match result {
            Ok(routine) => routine,
            Err(CasFailure::NotFound) => return Err(RoutineError::NotFound),
            Err(CasFailure::VersionConflict) => return Err(RoutineError::VersionConflict),
        };
        self.refresh_next_wake().await;
        self.notify_changed();

        Ok(RoutineChange {
            routine: updated,
            one_time_webhook_url,
        })
    }

    async fn toggle_routine(
        &self,
        routine_id: RoutineId,
        enabled: bool,
        expected_version: Option<u32>,
    ) -> Result<RoutineSummary, RoutineError> {
        validate_version(expected_version)?;
        let now_ms = self.now_ms();
        let Some(existing) = self.store.get_routine(&routine_id).await? else {
            return Err(RoutineError::NotFound);
        };
        let trigger = &existing.trigger;
        ensure_can_run(trigger, enabled)?;
        let next_run_at =
            initial_next_run_at(&routine_id, trigger, enabled, UnixMs(now_ms)).map(|t| t.0);
        let res = self
            .store
            .update_routine(UpdateRoutineParams {
                routine_id,
                expected_version,
                name: None,
                instructions: None,
                trigger: None,
                enabled: Some(enabled),
                cooldown_ms: None,
                next_run_at: Patch::Set(next_run_at),
                upsert_webhook: None,
                delete_webhook: false,
                now_ms,
            })
            .await?;
        let routine = match res {
            Ok(r) => r,
            Err(CasFailure::NotFound) => return Err(RoutineError::NotFound),
            Err(CasFailure::VersionConflict) => return Err(RoutineError::VersionConflict),
        };
        self.refresh_next_wake().await;
        self.notify_changed();
        Ok(routine)
    }

    async fn delete_routine(
        &self,
        routine_id: &RoutineId,
        expected_version: Option<u32>,
    ) -> Result<(), RoutineError> {
        validate_version(expected_version)?;
        let res = self
            .store
            .delete_routine(
                self.starter.get().cloned(),
                routine_id,
                expected_version,
                self.now_ms(),
            )
            .await?;
        match res {
            Ok(()) => {
                if let Some(starter) = self.starter.get() {
                    starter.conversations_removed().await;
                }
                self.refresh_next_wake().await;
                self.notify_changed();
                Ok(())
            }
            Err(CasFailure::NotFound) => Err(RoutineError::NotFound),
            Err(CasFailure::VersionConflict) => Err(RoutineError::VersionConflict),
        }
    }

    async fn run_routine_now(
        &self,
        routine_id: &RoutineId,
        trigger_summary: &str,
    ) -> Result<RunResult, RoutineError> {
        let _lease = self.activity.acquire_lease();
        let custom_summary = if trigger_summary.is_empty() {
            None
        } else {
            let trimmed = trigger_summary.trim();
            if trimmed.is_empty() || trimmed.chars().count() > MAX_TRIGGER_SUMMARY_CHARS {
                return Err(invalid_request("Invalid triggerSummary."));
            }
            Some(trimmed.to_owned())
        };

        let routine = self
            .store
            .get_routine(routine_id)
            .await?
            .ok_or(RoutineError::NotFound)?;

        let now_ms = self.now_ms();
        let summary = custom_summary.unwrap_or_else(|| {
            let desc = format_trigger_summary(&routine.trigger);
            format!("Manual trigger ({desc})")
        });
        let op_id = format!("rtn_manual_{}_{}", routine.id, Uuid::new_v4()).parse()?;
        let (input, verified) = if matches!(routine.trigger, RoutineTrigger::Webhook(_)) {
            let Some(call) = self.store.latest_call(&routine).await? else {
                return Ok(RunResult::NoWebhookCall);
            };
            (
                call.payload_summary.unwrap_or_default(),
                Some(call.webhook_verified),
            )
        } else {
            (
                format!(
                    "Manual run requested at {}.",
                    format_rfc3339_millis(UnixMs(now_ms))
                ),
                None,
            )
        };
        self.execute_routine_hit(
            &routine,
            summary,
            &routine.bot_id,
            input,
            op_id,
            verified,
            now_ms,
            Patch::Keep,
            None,
        )
        .await
    }
}

fn validate_version(version: Option<u32>) -> Result<(), RoutineError> {
    if version == Some(0) {
        return Err(invalid_request("expectedVersion must be positive."));
    }
    Ok(())
}

fn validate_and_normalize_condition(
    mut cond: ConditionInput,
) -> Result<ConditionTrigger, RoutineError> {
    if !matches!(
        cond.operator.as_str(),
        "gt" | "gte" | "lt" | "lte" | "increased" | "changed"
    ) {
        return Err(invalid_request("Invalid condition operator."));
    }
    if cond.operator != "changed" && cond.threshold.is_none() {
        return Err(invalid_request(
            "threshold is required for numeric condition operators.",
        ));
    }
    if cond.threshold.is_some_and(|val| !val.is_finite()) {
        return Err(invalid_request("threshold must be finite."));
    }
    if cond.rearm_threshold.is_some_and(|val| !val.is_finite()) {
        return Err(invalid_request("rearmThreshold must be finite."));
    }
    if cond.poll_interval_ms == 0 {
        cond.poll_interval_ms = DEFAULT_CONDITION_POLL_INTERVAL_MS;
    }
    if cond.poll_interval_ms < MIN_ROUTINE_INTERVAL_MS
        || cond.poll_interval_ms > MAX_CONDITION_POLL_INTERVAL_MS
    {
        return Err(invalid_request("Invalid pollIntervalMs."));
    }
    let mut source = cond.source?;
    let ConditionSource::Repository { repo_path, metric } = &mut source else {
        return Err(invalid_request("Condition source is required."));
    };
    *repo_path = repo_path.trim().to_owned();
    if repo_path.is_empty() || repo_path.len() > 4096 {
        return Err(invalid_request("Invalid repository repoPath."));
    }
    if !matches!(
        metric.as_str(),
        "behind_count" | "dirty_files" | "branch_changed" | "ci_failed" | "open_prs"
    ) {
        return Err(invalid_request("Invalid repository condition metric."));
    }
    Ok(ConditionTrigger {
        source,
        operator: cond.operator,
        threshold: cond.threshold,
        rearm_threshold: cond.rearm_threshold,
        poll_interval_ms: cond.poll_interval_ms,
    })
}

/// A condition without a source stays off until it gets another trigger.
pub(crate) fn ensure_can_run(trigger: &RoutineTrigger, enabled: bool) -> Result<(), RoutineError> {
    if enabled && let RoutineTrigger::Schedule(schedule) = trigger {
        validate_schedule_trigger(schedule)?;
    }
    if enabled && trigger.lacks_source() {
        return Err(invalid_request(CONDITION_SOURCE_REMOVED_REASON));
    }
    Ok(())
}

fn validate_webhook_input(wh: &WebhookTriggerInput) -> Result<(), RoutineError> {
    if !wh.hmac_algorithm.is_empty() && wh.hmac_algorithm != "sha256" {
        return Err(invalid_request("Only sha256 HMAC algorithm is supported."));
    }
    if wh.hmac_header.trim().len() > 120 {
        return Err(invalid_request("hmacHeader exceeds 120 characters."));
    }
    if wh.hmac_secret.len() > 512 {
        return Err(invalid_request("hmacSecret exceeds 512 characters."));
    }
    if !wh.url_origin.is_empty() {
        if wh.url_origin.len() > 256 {
            return Err(invalid_request("Invalid webhook urlOrigin."));
        }
        Url::parse(&wh.url_origin).map_err(RoutineError::InvalidOrigin)?;
    }
    Ok(())
}

/// Whether deliveries of this routine are signed, also while the secret itself is missing.
fn requires_hmac(routine: &RoutineSummary) -> bool {
    matches!(
        &routine.trigger,
        RoutineTrigger::Webhook(webhook) if webhook.has_hmac_secret
    )
}

fn is_uuid_lower(value: &str) -> bool {
    let bytes = value.as_bytes();
    if bytes.len() != 36 {
        return false;
    }
    for (idx, &b) in bytes.iter().enumerate() {
        if matches!(idx, 8 | 13 | 18 | 23) {
            if b != b'-' {
                return false;
            }
        } else if !matches!(b, b'0'..=b'9' | b'a'..=b'f') {
            return false;
        }
    }
    true
}

fn short_hex_12() -> String {
    let mut buf = Uuid::encode_buffer();
    let hex = Uuid::new_v4().simple().encode_lower(&mut buf);
    hex[..12].to_owned()
}

fn invalid_request(message: &'static str) -> RoutineError {
    RoutineError::Invalid(message)
}

mod automation;
mod conditions;
mod execution;
mod rpc;
mod webhooks;

pub use automation::routine_trigger_kind;
pub use rpc::RoutinesRpc;
