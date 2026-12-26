//! Protobuf `sigo.routines.v1.RoutinesService` handlers, scheduler tick, condition runner,
//! and Relay webhook ingestion/sync inside `sigo-runtime` (SIGO-850).

use sigo_types::patch::Patch;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64_STD;
use sigo_protocol::routines::v1::{
    CheckConditionsRequest, CheckConditionsResponse, ClaimProposalWebhookUrlRequest,
    ClaimProposalWebhookUrlResponse, ConditionCheckOutcome, ConditionSource, ConditionTrigger,
    CreateRoutineRequest, CreateRoutineResponse, DeleteRoutineRequest, DeleteRoutineResponse,
    GetRoutineRequest, GetRoutineResponse, IngestSealedWebhookRequest, IngestSealedWebhookResponse,
    ListRoutinesRequest, ListRoutinesResponse, RoutineOutputRecord, RoutineSummary, RoutineTrigger,
    RoutineTriggerInput, RoutinesService, RunRoutineNowRequest, RunRoutineNowResponse,
    ScheduleTrigger, SealedWebhookBox, SealedWebhookDelivery, SetBotRoutineMuteRequest,
    SetBotRoutineMuteResponse, ToggleRoutineRequest, ToggleRoutineResponse, UpdateRoutineRequest,
    UpdateRoutineResponse, WebhookTrigger, WebhookTriggerInput,
    routine_trigger::Trigger as TriggerOneof, routine_trigger_input::Trigger as TriggerInputOneof,
};
use sigo_protocol::runtime::v1::{RelaySyncResponse, WebhookDeliverResponse};
use sigo_rpc::{RpcAuthorizer, StatusCode, Trailer, WorkbenchCall};
use sigo_service_client::webhooks::SealedWebhookDeliveryJson;
use sigo_types::error::codes;
use sigo_types::error::{DomainError, ErrorKind, IntoDomainError};
use sigo_types::id::{BotId, RoutineId};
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
    PushableRoutineOutput, RoutineStore, UpdateRoutineParams, UpsertWebhookEndpoint,
    WebhookEndpointRecord,
};

const MAX_ROUTINE_NAME_CHARS: usize = 120;
const MAX_ROUTINE_INSTRUCTIONS_CHARS: usize = 4_000;
const MAX_TRIGGER_SUMMARY_CHARS: usize = 400;
const MAX_PUSHABLE_ROUTINE_OUTPUTS: i64 = 100;

/// Compact Routine state projected into `<state_dir>/runtime-state.pb` (ADR-0082).
#[derive(Debug, Clone, Default)]
pub struct RoutineRuntimeSnapshot {
    pub routines: Vec<RoutineSummary>,
    pub due_now: bool,
    pub next_wake_at_ms: Option<i64>,
    pub has_webhook_endpoints: bool,
    pub muted_bot_ids: Vec<String>,
    pub pushable_outputs: Vec<PushableRoutineOutput>,
}

/// Callback notified whenever Routine outputs or Bot mute preferences change.
pub type RoutineChangeHook = Arc<dyn Fn() + Send + Sync>;

/// Shared state backing `sigo.routines.v1.RoutinesService` inside `sigo-runtime`.
#[derive(Clone)]
pub struct RoutinesServiceState {
    environment_id: String,
    store: RoutineStore,
    clock: Arc<dyn Clock>,
    activity: Arc<dyn RoutineActivityPort>,
    bots: Arc<dyn BotDirectoryPort>,
    relay: RelayWebhookHttpClient,
    pending_proposal_urls: Arc<Mutex<HashMap<String, (String, String)>>>,
    on_change: Arc<Mutex<Option<RoutineChangeHook>>>,
}

impl RoutinesServiceState {
    pub fn open(config: Config) -> Result<Self, RoutinesOpenError> {
        let vault = RoutineVault::load_or_create(&config.state_dir)?;
        let store = RoutineStore::open(config.sqlite.clone(), vault);
        let relay = RelayWebhookHttpClient::new(config.state_dir.clone());
        let state = Self {
            environment_id: config.environment_id,
            store,
            clock: config.clock,
            activity: config.activity,
            bots: config.bots,
            relay,
            pending_proposal_urls: Arc::new(Mutex::new(HashMap::new())),
            on_change: Arc::new(Mutex::new(None)),
        };
        state.refresh_next_wake();
        Ok(state)
    }

    fn now_ms(&self) -> i64 {
        self.clock.now().0
    }

    pub fn environment_id(&self) -> &str {
        &self.environment_id
    }

    pub fn list_routines_for_bot(&self, bot_id: &str) -> Result<Vec<RoutineSummary>, DomainError> {
        let bot_id = BotId::try_from(bot_id.to_owned()).map_err(|err| {
            DomainError::new(
                ErrorKind::InvalidArgument,
                codes::INVALID_REQUEST,
                err.to_string(),
            )
        })?;
        self.store
            .list_routines(Some(bot_id.as_str()))
            .map_err(store_domain_error)
    }

    pub fn is_bot_routine_muted(&self, bot_id: &str) -> Result<bool, DomainError> {
        self.store.is_bot_muted(bot_id).map_err(store_domain_error)
    }

    pub fn webhook_endpoint_for_routine(
        &self,
        routine_id: &str,
    ) -> Result<Option<WebhookEndpointRecord>, DomainError> {
        self.store
            .get_webhook_endpoint_by_routine_id(routine_id)
            .map_err(store_domain_error)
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
    pub fn refresh_next_wake(&self) -> Option<i64> {
        let next = self.store.list_scheduled_wakes().ok().and_then(|rows| {
            rows.into_iter()
                .filter(|(bot_id, _)| match BotId::try_from(bot_id.clone()) {
                    Ok(id) => self.bots.is_bot_active(&id).unwrap_or(true),
                    Err(_) => true,
                })
                .map(|(_, wake_at)| wake_at)
                .min()
        });
        self.activity.set_next_wake_at_ms(next.map(UnixMs));
        next
    }

    pub fn has_pending_durable_work(&self) -> bool {
        let Ok(bot_ids) = self.store.queued_delivery_bot_ids() else {
            return false;
        };
        bot_ids.into_iter().any(|bot_id| {
            BotId::try_from(bot_id)
                .ok()
                .and_then(|id| self.bots.is_bot_active(&id).ok())
                .unwrap_or(false)
        })
    }

    /// Projects all Routine demand, webhook endpoints, mute preferences, and pushable outputs
    /// for the Runtime state snapshot.
    pub fn runtime_snapshot(&self, now_ms: i64) -> RoutineRuntimeSnapshot {
        let routines = self.store.list_routines(None).unwrap_or_default();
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
            let active = BotId::try_from(routine.bot_id.clone())
                .ok()
                .and_then(|id| self.bots.is_bot_active(&id).ok())
                .unwrap_or(true);
            if !active {
                continue;
            }
            if routine.has_next_run_at {
                if routine.next_run_at <= now_ms {
                    due_now = true;
                } else {
                    next_wake_at_ms = Some(match next_wake_at_ms {
                        Some(current) => current.min(routine.next_run_at),
                        None => routine.next_run_at,
                    });
                }
            }
        }
        RoutineRuntimeSnapshot {
            routines,
            due_now,
            next_wake_at_ms,
            has_webhook_endpoints: self.store.has_webhook_endpoints().unwrap_or(false),
            muted_bot_ids: self.store.list_muted_bot_ids().unwrap_or_default(),
            pushable_outputs: self
                .store
                .list_pushable_outputs(MAX_PUSHABLE_ROUTINE_OUTPUTS)
                .unwrap_or_default(),
        }
    }

    pub fn register_pending_proposal_url(&self, card_id: String, url: String, routine_id: String) {
        self.pending_proposal_urls
            .lock_unpoisoned()
            .insert(card_id, (url, routine_id));
    }

    pub fn list_routines(
        &self,
        req: &ListRoutinesRequest,
    ) -> Result<ListRoutinesResponse, Trailer> {
        let bot_id = (!req.bot_id.is_empty()).then_some(req.bot_id.as_str());
        if let Some(bid) = bot_id
            && !is_valid_bot_id(bid)
        {
            return Err(invalid_request("Invalid botId."));
        }
        let routines = self.store.list_routines(bot_id).map_err(internal_err)?;
        let notifications_muted = match bot_id {
            Some(bid) => self.store.is_bot_muted(bid).map_err(internal_err)?,
            None => false,
        };
        let next = self.refresh_next_wake();
        Ok(ListRoutinesResponse {
            routines,
            notifications_muted,
            has_next_scheduled_wake_at: next.is_some(),
            next_scheduled_wake_at: next.unwrap_or(0),
        })
    }

    pub fn get_routine(&self, req: &GetRoutineRequest) -> Result<GetRoutineResponse, Trailer> {
        if !is_valid_routine_id(&req.routine_id) {
            return Err(invalid_request("Invalid routineId."));
        }
        let Some(routine) = self
            .store
            .get_routine(&req.routine_id)
            .map_err(internal_err)?
        else {
            return Err(routine_not_found());
        };
        let outputs = self
            .store
            .list_recent_outputs(&routine.id, 10)
            .map_err(internal_err)?;
        Ok(GetRoutineResponse {
            routine: Some(routine),
            outputs,
        })
    }

    pub async fn create_routine(
        &self,
        req: CreateRoutineRequest,
    ) -> Result<CreateRoutineResponse, Trailer> {
        if !is_valid_bot_id(&req.bot_id) {
            return Err(invalid_request("Invalid botId."));
        }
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
        let model_slot = if req.model_slot.is_empty() {
            "routineCheap"
        } else {
            req.model_slot.as_str()
        };
        if !matches!(model_slot, "routineCheap" | "brain") {
            return Err(invalid_request("Invalid modelSlot."));
        }
        let enabled = if req.has_enabled { req.enabled } else { true };
        let cooldown_ms = if req.has_cooldown_ms {
            if req.cooldown_ms < 0 || req.cooldown_ms > MAX_ROUTINE_COOLDOWN_MS {
                return Err(invalid_request("Invalid cooldownMs."));
            }
            req.cooldown_ms
        } else {
            DEFAULT_ROUTINE_COOLDOWN_MS
        };

        let trigger_input = req
            .trigger
            .ok_or_else(|| invalid_request("Routine trigger is required."))?;

        let now_ms = self.now_ms();
        let routine_id = format!("rtn_{}", short_hex_12());
        let (resolved_trigger, one_time_webhook_url, webhook_upsert) = self
            .resolve_trigger_for_create(&routine_id, &req.bot_id, trigger_input, now_ms)
            .await?;

        let next_run_at =
            initial_next_run_at(&routine_id, &resolved_trigger, enabled, UnixMs(now_ms))
                .map(|t| t.0);
        let params = InsertRoutineParams {
            id: routine_id,
            environment_id: self.environment_id.clone(),
            bot_id: req.bot_id,
            name: name.to_owned(),
            instructions: instructions.to_owned(),
            trigger: resolved_trigger,
            model_slot: model_slot.to_owned(),
            enabled,
            cooldown_ms,
            next_run_at,
            webhook: webhook_upsert,
            now_ms,
        };
        let store = self.store.clone();
        let routine = tokio::task::spawn_blocking(move || store.insert_routine(params))
            .await
            .map_err(internal_err)?
            .map_err(internal_err)?;
        self.refresh_next_wake();
        self.notify_changed();

        Ok(CreateRoutineResponse {
            routine: Some(routine),
            one_time_webhook_url: one_time_webhook_url.unwrap_or_default(),
        })
    }

    pub async fn update_routine(
        &self,
        req: UpdateRoutineRequest,
    ) -> Result<UpdateRoutineResponse, Trailer> {
        if !is_valid_routine_id(&req.routine_id) {
            return Err(invalid_request("Invalid routineId."));
        }
        if req.has_expected_version && req.expected_version == 0 {
            return Err(invalid_request("expectedVersion must be positive."));
        }
        let store_read = self.store.clone();
        let rid = req.routine_id.clone();
        let existing = tokio::task::spawn_blocking(move || store_read.get_routine(&rid))
            .await
            .map_err(internal_err)?
            .map_err(internal_err)?
            .ok_or_else(routine_not_found)?;

        if req.has_expected_version && existing.version != req.expected_version {
            return Err(version_conflict());
        }

        let name = if req.has_name {
            let trimmed = req.name.trim();
            let len = trimmed.chars().count();
            if len == 0 || len > MAX_ROUTINE_NAME_CHARS {
                return Err(invalid_request("Routine name must be 1..=120 characters."));
            }
            Some(trimmed.to_owned())
        } else {
            None
        };
        let instructions = if req.has_instructions {
            let trimmed = req.instructions.trim();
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
        let model_slot = if req.has_model_slot {
            if !matches!(req.model_slot.as_str(), "routineCheap" | "brain") {
                return Err(invalid_request("Invalid modelSlot."));
            }
            Some(req.model_slot)
        } else {
            None
        };
        let cooldown_ms = if req.has_cooldown_ms {
            if req.cooldown_ms < 0 || req.cooldown_ms > MAX_ROUTINE_COOLDOWN_MS {
                return Err(invalid_request("Invalid cooldownMs."));
            }
            Some(req.cooldown_ms)
        } else {
            None
        };
        let enabled = req.has_enabled.then_some(req.enabled);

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
                && matches!(
                    existing.trigger.as_ref().and_then(|t| t.trigger.as_ref()),
                    Some(TriggerOneof::Webhook(_))
                )
            {
                let empty_wh = RoutineTriggerInput {
                    trigger: Some(TriggerInputOneof::Webhook(WebhookTriggerInput::default())),
                };
                self.resolve_trigger_for_update(&existing, empty_wh, true, now_ms)
                    .await?
            } else {
                (None, None, None, false)
            };

        let effective_trigger = next_trigger
            .as_ref()
            .or(existing.trigger.as_ref())
            .ok_or_else(|| internal_err("missing routine trigger"))?;
        let effective_enabled = enabled.unwrap_or(existing.enabled);
        ensure_can_run(effective_trigger, effective_enabled)?;
        let next_run_at = if next_trigger.is_some() || enabled.is_some() {
            Patch::Set(
                initial_next_run_at(
                    &existing.id,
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
            routine_id: existing.id.clone(),
            expected_version: Some(if req.has_expected_version {
                req.expected_version
            } else {
                existing.version
            }),
            name,
            instructions,
            trigger: next_trigger,
            model_slot,
            enabled,
            cooldown_ms,
            next_run_at,
            upsert_webhook,
            delete_webhook,
            now_ms,
        };
        let store = self.store.clone();
        let result = tokio::task::spawn_blocking(move || store.update_routine(params))
            .await
            .map_err(internal_err)?
            .map_err(internal_err)?;
        let updated = match result {
            Ok(routine) => routine,
            Err(CasFailure::NotFound) => return Err(routine_not_found()),
            Err(CasFailure::VersionConflict) => return Err(version_conflict()),
        };
        self.refresh_next_wake();
        self.notify_changed();

        Ok(UpdateRoutineResponse {
            routine: Some(updated),
            one_time_webhook_url: one_time_webhook_url.unwrap_or_default(),
        })
    }

    pub fn toggle_routine(
        &self,
        req: &ToggleRoutineRequest,
    ) -> Result<ToggleRoutineResponse, Trailer> {
        if !is_valid_routine_id(&req.routine_id) {
            return Err(invalid_request("Invalid routineId."));
        }
        if req.has_expected_version && req.expected_version == 0 {
            return Err(invalid_request("expectedVersion must be positive."));
        }
        let now_ms = self.now_ms();
        let Some(existing) = self
            .store
            .get_routine(&req.routine_id)
            .map_err(internal_err)?
        else {
            return Err(routine_not_found());
        };
        let trigger = existing
            .trigger
            .as_ref()
            .ok_or_else(|| internal_err("missing trigger"))?;
        ensure_can_run(trigger, req.enabled)?;
        let next_run_at =
            initial_next_run_at(&existing.id, trigger, req.enabled, UnixMs(now_ms)).map(|t| t.0);
        let res = self
            .store
            .update_routine(UpdateRoutineParams {
                routine_id: existing.id,
                expected_version: req.has_expected_version.then_some(req.expected_version),
                name: None,
                instructions: None,
                trigger: None,
                model_slot: None,
                enabled: Some(req.enabled),
                cooldown_ms: None,
                next_run_at: Patch::Set(next_run_at),
                upsert_webhook: None,
                delete_webhook: false,
                now_ms,
            })
            .map_err(internal_err)?;
        let routine = match res {
            Ok(r) => r,
            Err(CasFailure::NotFound) => return Err(routine_not_found()),
            Err(CasFailure::VersionConflict) => return Err(version_conflict()),
        };
        self.refresh_next_wake();
        self.notify_changed();
        Ok(ToggleRoutineResponse {
            routine: Some(routine),
        })
    }

    pub fn delete_routine(
        &self,
        req: DeleteRoutineRequest,
    ) -> Result<DeleteRoutineResponse, Trailer> {
        if !is_valid_routine_id(&req.routine_id) {
            return Err(invalid_request("Invalid routineId."));
        }
        if req.has_expected_version && req.expected_version == 0 {
            return Err(invalid_request("expectedVersion must be positive."));
        }
        let res = self
            .store
            .delete_routine(
                &req.routine_id,
                req.has_expected_version.then_some(req.expected_version),
                self.now_ms(),
            )
            .map_err(internal_err)?;
        match res {
            Ok(()) => {
                self.refresh_next_wake();
                self.notify_changed();
                Ok(DeleteRoutineResponse {
                    deleted: true,
                    routine_id: req.routine_id,
                })
            }
            Err(CasFailure::NotFound) => Err(routine_not_found()),
            Err(CasFailure::VersionConflict) => Err(version_conflict()),
        }
    }

    pub async fn run_routine_now(
        &self,
        req: RunRoutineNowRequest,
    ) -> Result<RunRoutineNowResponse, Trailer> {
        let _lease = self.activity.acquire_lease();
        if !is_valid_routine_id(&req.routine_id) {
            return Err(invalid_request("Invalid routineId."));
        }
        let custom_summary = if req.trigger_summary.is_empty() {
            None
        } else {
            let trimmed = req.trigger_summary.trim();
            if trimmed.is_empty() || trimmed.chars().count() > MAX_TRIGGER_SUMMARY_CHARS {
                return Err(invalid_request("Invalid triggerSummary."));
            }
            Some(trimmed.to_owned())
        };
        let store = self.store.clone();
        let rid = req.routine_id.clone();
        let routine = tokio::task::spawn_blocking(move || store.get_routine(&rid))
            .await
            .map_err(internal_err)?
            .map_err(internal_err)?
            .ok_or_else(routine_not_found)?;

        let now_ms = self.now_ms();
        let summary = custom_summary.unwrap_or_else(|| {
            let desc = routine
                .trigger
                .as_ref()
                .map_or_else(|| "routine".to_owned(), format_trigger_summary);
            format!("Manual trigger ({desc})")
        });
        let op_id = format!("rtn_manual_{}_{}", routine.id, Uuid::new_v4());
        self.execute_routine_hit(
            &routine,
            summary,
            format!(
                "Manual run requested at {}.",
                format_rfc3339_millis(UnixMs(now_ms))
            ),
            op_id,
            false,
            now_ms,
            Patch::Keep,
            None,
        )
        .await
    }
}

fn delivery_json_to_proto(d: SealedWebhookDeliveryJson) -> SealedWebhookDelivery {
    SealedWebhookDelivery {
        delivery_id: d.delivery_id,
        route_id: d.route_id,
        bot_id: d.bot_id,
        received_at: d.received_at,
        r#box: Some(SealedWebhookBox {
            version: d.sealed_box.version,
            epk: d.sealed_box.epk,
            ciphertext: d.sealed_box.ciphertext,
        }),
    }
}

fn validate_and_normalize_condition(
    mut cond: ConditionTrigger,
) -> Result<ConditionTrigger, Trailer> {
    if !matches!(
        cond.operator.as_str(),
        "gt" | "gte" | "lt" | "lte" | "increased" | "changed"
    ) {
        return Err(invalid_request("Invalid condition operator."));
    }
    if cond.operator != "changed" && !cond.has_threshold {
        return Err(invalid_request(
            "threshold is required for numeric condition operators.",
        ));
    }
    if cond.has_threshold && !cond.threshold.is_finite() {
        return Err(invalid_request("threshold must be finite."));
    }
    if cond.has_rearm_threshold && !cond.rearm_threshold.is_finite() {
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
    let Some(ref mut src) = cond.source else {
        return Err(invalid_request("Condition source is required."));
    };
    if src.source_kind != "repository" {
        return Err(invalid_request(
            "A condition can only watch a repository. To follow a service, use a Schedule or \
             Webhook trigger.",
        ));
    }
    src.repo_path = src.repo_path.trim().to_owned();
    if src.repo_path.is_empty() || src.repo_path.len() > 4096 {
        return Err(invalid_request("Invalid repository repoPath."));
    }
    if !matches!(
        src.metric.as_str(),
        "behind_count" | "dirty_files" | "branch_changed" | "ci_failed" | "open_prs"
    ) {
        return Err(invalid_request("Invalid repository condition metric."));
    }
    Ok(cond)
}

/// Whether this is a condition with nothing it can watch.
pub(crate) fn lacks_condition_source(trigger: &RoutineTrigger) -> bool {
    matches!(&trigger.trigger, Some(TriggerOneof::Condition(condition)) if condition.source.is_none())
}

/// A condition without a source stays off until it gets another trigger.
fn ensure_can_run(trigger: &RoutineTrigger, enabled: bool) -> Result<(), Trailer> {
    if enabled && lacks_condition_source(trigger) {
        return Err(invalid_request(CONDITION_SOURCE_REMOVED_REASON));
    }
    Ok(())
}

fn validate_webhook_input(wh: &WebhookTriggerInput) -> Result<(), Trailer> {
    if !wh.hmac_algorithm.is_empty() && wh.hmac_algorithm != "sha256" {
        return Err(invalid_request("Only sha256 HMAC algorithm is supported."));
    }
    if wh.hmac_header.trim().len() > 120 {
        return Err(invalid_request("hmacHeader exceeds 120 characters."));
    }
    if wh.hmac_secret.len() > 512 {
        return Err(invalid_request("hmacSecret exceeds 512 characters."));
    }
    if !wh.url_origin.is_empty()
        && (wh.url_origin.len() > 256 || Url::parse(&wh.url_origin).is_err())
    {
        return Err(invalid_request("Invalid webhook urlOrigin."));
    }
    Ok(())
}

/// Whether deliveries of this routine are signed, also while the secret itself is missing.
fn requires_hmac(routine: &RoutineSummary) -> bool {
    matches!(
        routine.trigger.as_ref().and_then(|t| t.trigger.as_ref()),
        Some(TriggerOneof::Webhook(webhook)) if webhook.has_hmac_secret
    )
}

fn is_valid_bot_id(id: &str) -> bool {
    BotId::try_from(id.to_owned()).is_ok()
}

fn is_valid_routine_id(id: &str) -> bool {
    RoutineId::try_from(id.to_owned()).is_ok()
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

fn invalid_request(message: impl Into<String>) -> Trailer {
    Trailer::error(StatusCode::InvalidArgument, codes::INVALID_REQUEST, message)
}

fn routine_not_found() -> Trailer {
    Trailer::error(
        StatusCode::NotFound,
        codes::ROUTINE_NOT_FOUND,
        "Routine not found.",
    )
}

fn version_conflict() -> Trailer {
    Trailer::error(
        StatusCode::FailedPrecondition,
        codes::VERSION_CONFLICT,
        "Routine changed concurrently.",
    )
}

fn internal_err(err: impl std::fmt::Display) -> Trailer {
    Trailer::error(StatusCode::Internal, "", err.to_string())
}

fn store_domain_error(err: impl std::fmt::Display) -> DomainError {
    DomainError::new(ErrorKind::Internal, "", err.to_string())
}

mod automation;
mod conditions;
mod execution;
mod rpc;
mod webhooks;

pub use automation::routine_trigger_kind;
pub use rpc::RoutinesRpc;
