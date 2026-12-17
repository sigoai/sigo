//! Protobuf `sigo.routines.v1.RoutinesService` handlers, scheduler tick, condition runner,
//! and Relay webhook ingestion/sync inside `sigo-runtime` (SIGO-850).

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64_STD;
use prost::Message;
use serde::{Deserialize, Serialize};
use sigo_protocol::routines::v1::{
    CheckConditionsRequest, CheckConditionsResponse, ClaimProposalWebhookUrlRequest,
    ClaimProposalWebhookUrlResponse, ConditionCheckOutcome, ConditionSource, ConditionTrigger,
    CreateRoutineRequest, CreateRoutineResponse, DeleteRoutineRequest, DeleteRoutineResponse,
    GetRoutineRequest, GetRoutineResponse, IngestSealedWebhookRequest, IngestSealedWebhookResponse,
    ListRoutinesRequest, ListRoutinesResponse, RoutineOutputRecord, RoutineSummary, RoutineTrigger,
    RoutineTriggerInput, RunRoutineNowRequest, RunRoutineNowResponse, ScheduleTrigger,
    SealedWebhookBox, SealedWebhookDelivery, SetBotRoutineMuteRequest, SetBotRoutineMuteResponse,
    ToggleRoutineRequest, ToggleRoutineResponse, UpdateRoutineRequest, UpdateRoutineResponse,
    WebhookTrigger, WebhookTriggerInput, routine_trigger::Trigger as TriggerOneof,
    routine_trigger_input::Trigger as TriggerInputOneof,
};
use sigo_protocol::{
    DOMAIN_CODE_INVALID_REQUEST, DOMAIN_CODE_INVALID_SCHEDULE, DOMAIN_CODE_ROUTINE_NOT_FOUND,
    DOMAIN_CODE_VERSION_CONFLICT, METHOD_ROUTINES_CHECK_CONDITIONS,
    METHOD_ROUTINES_CLAIM_PROPOSAL_URL, METHOD_ROUTINES_CREATE, METHOD_ROUTINES_DELETE,
    METHOD_ROUTINES_GET, METHOD_ROUTINES_INGEST_WEBHOOK, METHOD_ROUTINES_LIST,
    METHOD_ROUTINES_RUN_NOW, METHOD_ROUTINES_SET_MUTE, METHOD_ROUTINES_TOGGLE,
    METHOD_ROUTINES_UPDATE,
};
use sigo_rpc::{RpcServer, StatusCode, Trailer};
use sigo_service_client::webhooks::SealedWebhookDeliveryJson;
use sigo_types::secret::SecretString;
use url::Url;
use uuid::Uuid;

use crate::presets::is_valid_bot_id;
use crate::routines::condition::{
    ConditionReading, REPOSITORY_CONDITION_TIMEOUT, evaluate_condition_step,
    read_local_repository_condition,
};
use crate::routines::crypto::{
    RoutineVault, SealedBoxWire, build_masked_webhook_url, build_webhook_ingress_url,
    extract_webhook_dedup_key, generate_webhook_crypto_material, open_webhook_payload,
    verify_webhook_hmac,
};
use crate::routines::relay_http::RelayWebhookHttpClient;
use crate::routines::schedule::{
    DEFAULT_CONDITION_POLL_INTERVAL_MS, DEFAULT_ROUTINE_COOLDOWN_MS,
    MAX_CONDITION_POLL_INTERVAL_MS, MAX_ROUTINE_COOLDOWN_MS, MIN_ROUTINE_INTERVAL_MS,
    WEBHOOK_DELIVERY_MAX_AGE_MS, compute_next_schedule_at, format_iso_utc_ms,
    format_trigger_summary, initial_next_run_at, validate_schedule_trigger,
};
use crate::routines::store::{
    CasFailure, InsertRoutineParams, InsertRoutineProposal, RoutineStore, UpdateRoutineParams,
    UpsertWebhookEndpoint,
};
use crate::store::BotStore;
use crate::wake::RuntimeActivityTracker;

const MAX_ROUTINE_NAME_CHARS: usize = 120;
const MAX_ROUTINE_INSTRUCTIONS_CHARS: usize = 4_000;
const MAX_TRIGGER_SUMMARY_CHARS: usize = 400;

/// Internal response returned to `sigo-daemon` after handling a Relay `webhook:deliver` frame.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InternalWebhookDeliverResponse {
    pub ack: bool,
    pub outcome: String,
    pub delivery_id: String,
    pub next_wake_at_ms: Option<i64>,
}

/// Internal response returned to `sigo-daemon` after Relay-ready route sync + mailbox drain.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InternalRelaySyncResponse {
    pub routes_synced: usize,
    pub deliveries_processed: usize,
    pub next_wake_at_ms: Option<i64>,
}

/// Callback notified whenever Routine outputs or Bot mute preferences change.
pub type RoutineChangeHook = Arc<dyn Fn() + Send + Sync>;

/// Shared state backing `sigo.routines.v1.RoutinesService` inside `sigo-runtime`.
#[derive(Clone)]
pub struct RoutinesServiceState {
    pub environment_id: String,
    pub store: RoutineStore,
    pub bot_store: BotStore,
    pub activity: RuntimeActivityTracker,
    pub relay: RelayWebhookHttpClient,
    pending_proposal_urls: Arc<Mutex<HashMap<String, (String, String)>>>,
    on_change: Arc<Mutex<Option<RoutineChangeHook>>>,
}

impl RoutinesServiceState {
    pub fn open(
        state_dir: PathBuf,
        environment_id: String,
        bot_store: BotStore,
        activity: RuntimeActivityTracker,
    ) -> Result<Self, String> {
        let vault = RoutineVault::load_or_create(&state_dir)?;
        let store = RoutineStore::open(bot_store.sqlite().clone(), vault)
            .map_err(|e| format!("open routines store: {e}"))?;
        let relay = RelayWebhookHttpClient::new(state_dir);
        let state = Self {
            environment_id,
            store,
            bot_store,
            activity,
            relay,
            pending_proposal_urls: Arc::new(Mutex::new(HashMap::new())),
            on_change: Arc::new(Mutex::new(None)),
        };
        state.refresh_next_wake();
        Ok(state)
    }

    pub fn set_on_change(&self, hook: RoutineChangeHook) {
        *self.on_change.lock().expect("routine change hook lock") = Some(hook);
    }

    fn notify_changed(&self) {
        let hook = self
            .on_change
            .lock()
            .expect("routine change hook lock")
            .clone();
        if let Some(cb) = hook {
            cb();
        }
    }

    /// Computes and publishes the earliest scheduled future wake timestamp to the activity tracker.
    pub fn refresh_next_wake(&self) -> Option<i64> {
        let next = self.store.get_next_scheduled_wake_at().ok().flatten();
        self.activity.set_next_wake_at_ms(next);
        next
    }

    pub fn has_pending_durable_work(&self) -> bool {
        self.store.has_pending_work().unwrap_or(false)
    }

    pub fn register_pending_proposal_url(&self, card_id: String, url: String, routine_id: String) {
        self.pending_proposal_urls
            .lock()
            .expect("proposal urls lock")
            .insert(card_id, (url, routine_id));
    }

    pub fn list_routines(&self, req: ListRoutinesRequest) -> Result<ListRoutinesResponse, Trailer> {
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

    pub fn get_routine(&self, req: GetRoutineRequest) -> Result<GetRoutineResponse, Trailer> {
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

        let now_ms = now_unix_ms();
        let routine_id = format!("rtn_{}", short_hex_12());
        let (resolved_trigger, one_time_webhook_url, webhook_upsert) = self
            .resolve_trigger_for_create(&routine_id, &req.bot_id, trigger_input, now_ms)
            .await?;

        let next_run_at = initial_next_run_at(&routine_id, &resolved_trigger, enabled, now_ms);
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

        let now_ms = now_unix_ms();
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
                    trigger: Some(TriggerInputOneof::Webhook(Default::default())),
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
        let next_run_at = if next_trigger.is_some() || enabled.is_some() {
            Some(initial_next_run_at(
                &existing.id,
                effective_trigger,
                effective_enabled,
                now_ms,
            ))
        } else {
            None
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

        Ok(UpdateRoutineResponse {
            routine: Some(updated),
            one_time_webhook_url: one_time_webhook_url.unwrap_or_default(),
        })
    }

    pub fn toggle_routine(
        &self,
        req: ToggleRoutineRequest,
    ) -> Result<ToggleRoutineResponse, Trailer> {
        if !is_valid_routine_id(&req.routine_id) {
            return Err(invalid_request("Invalid routineId."));
        }
        if req.has_expected_version && req.expected_version == 0 {
            return Err(invalid_request("expectedVersion must be positive."));
        }
        let now_ms = now_unix_ms();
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
        let next_run_at = initial_next_run_at(&existing.id, trigger, req.enabled, now_ms);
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
                next_run_at: Some(next_run_at),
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
                now_unix_ms(),
            )
            .map_err(internal_err)?;
        match res {
            Ok(()) => {
                self.refresh_next_wake();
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

        let now_ms = now_unix_ms();
        let summary = custom_summary.unwrap_or_else(|| {
            let desc = routine
                .trigger
                .as_ref()
                .map(format_trigger_summary)
                .unwrap_or_else(|| "routine".to_owned());
            format!("Manual trigger ({desc})")
        });
        let op_id = format!("rtn_manual_{}_{}", routine.id, Uuid::new_v4());
        self.execute_routine_hit(
            &routine,
            summary,
            format!("Manual run requested at {}.", format_iso_utc_ms(now_ms)),
            op_id,
            false,
            now_ms,
            None,
            None,
        )
        .await
    }

    pub async fn check_conditions(
        &self,
        req: CheckConditionsRequest,
    ) -> Result<CheckConditionsResponse, Trailer> {
        let _lease = self.activity.acquire_lease();
        let bot_id = (!req.bot_id.is_empty()).then_some(req.bot_id.as_str());
        let routine_id = (!req.routine_id.is_empty()).then_some(req.routine_id.as_str());
        if let Some(bid) = bot_id
            && !is_valid_bot_id(bid)
        {
            return Err(invalid_request("Invalid botId."));
        }
        if let Some(rid) = routine_id
            && !is_valid_routine_id(rid)
        {
            return Err(invalid_request("Invalid routineId."));
        }

        let now_ms = now_unix_ms();
        let targets = self
            .select_condition_targets(bot_id, routine_id, req.force, now_ms)
            .await?;

        let mut checked = Vec::with_capacity(targets.len());
        for routine in targets {
            let Some(RoutineTrigger {
                trigger: Some(TriggerOneof::Condition(ref cond)),
            }) = routine.trigger
            else {
                continue;
            };
            let poll_ms = if cond.poll_interval_ms >= MIN_ROUTINE_INTERVAL_MS {
                cond.poll_interval_ms
            } else {
                DEFAULT_CONDITION_POLL_INTERVAL_MS
            };
            let next_check_at = now_ms + poll_ms;

            let store = self.store.clone();
            let rid = routine.id.clone();
            let previous = tokio::task::spawn_blocking(move || store.get_condition_state(&rid))
                .await
                .map_err(internal_err)?
                .map_err(internal_err)?;

            let reading_res = self.read_condition_for_routine(cond, now_ms).await;
            let reading = match reading_res {
                Ok(r) => r,
                Err(err_msg) => {
                    let mut failed_state = previous.clone();
                    failed_state.has_last_checked_at = true;
                    failed_state.last_checked_at = now_ms;
                    failed_state.consecutive_errors =
                        failed_state.consecutive_errors.saturating_add(1);
                    failed_state.has_last_error = true;
                    failed_state.last_error = err_msg.chars().take(1000).collect();

                    let store = self.store.clone();
                    let rid = routine.id.clone();
                    tokio::task::spawn_blocking(move || {
                        store.save_condition_state(&rid, failed_state, now_ms)?;
                        store.set_next_run_at(&rid, Some(next_check_at), now_ms)
                    })
                    .await
                    .map_err(internal_err)?
                    .map_err(internal_err)?;

                    checked.push(ConditionCheckOutcome {
                        routine_id: routine.id.clone(),
                        state: previous.state,
                        fired: false,
                        rearmed: false,
                        has_value: previous.has_last_value,
                        value: previous.last_value,
                        has_fingerprint: previous.has_last_fingerprint,
                        fingerprint: previous.last_fingerprint,
                        error: err_msg,
                    });
                    continue;
                }
            };

            let evaluation = evaluate_condition_step(cond, &previous, &reading, now_ms);
            let next_state = evaluation.next_state.clone();
            let store = self.store.clone();
            let rid = routine.id.clone();
            tokio::task::spawn_blocking(move || {
                store.save_condition_state(&rid, next_state, now_ms)
            })
            .await
            .map_err(internal_err)?
            .map_err(internal_err)?;

            if evaluation.fired {
                let reason = evaluation
                    .reason
                    .clone()
                    .unwrap_or_else(|| reading.summary.clone());
                let summary = format!("Condition met: {reason}");
                let trigger_input = serde_json::json!({
                    "summary": reading.summary,
                    "reason": evaluation.reason,
                    "value": reading.value,
                    "fingerprint": reading.fingerprint,
                    "checkedAt": reading.checked_at,
                })
                .to_string();
                let triggered_at = if evaluation.next_state.has_triggered_at {
                    evaluation.next_state.triggered_at
                } else {
                    now_ms
                };
                let _ = self
                    .execute_routine_hit(
                        &routine,
                        summary,
                        trigger_input,
                        format!("rtn_cond_{}_{}", routine.id, triggered_at),
                        false,
                        now_ms,
                        Some(Some(next_check_at)),
                        None,
                    )
                    .await?;
            } else {
                let store = self.store.clone();
                let rid = routine.id.clone();
                tokio::task::spawn_blocking(move || {
                    store.set_next_run_at(&rid, Some(next_check_at), now_ms)
                })
                .await
                .map_err(internal_err)?
                .map_err(internal_err)?;
            }

            checked.push(ConditionCheckOutcome {
                routine_id: routine.id.clone(),
                state: evaluation.next_state.state,
                fired: evaluation.fired,
                rearmed: evaluation.rearmed,
                has_value: evaluation.next_state.has_last_value,
                value: evaluation.next_state.last_value,
                has_fingerprint: evaluation.next_state.has_last_fingerprint,
                fingerprint: evaluation.next_state.last_fingerprint,
                error: String::new(),
            });
        }

        self.refresh_next_wake();
        Ok(CheckConditionsResponse { checked })
    }

    pub async fn ingest_sealed_webhook(
        &self,
        req: IngestSealedWebhookRequest,
    ) -> Result<IngestSealedWebhookResponse, Trailer> {
        let _lease = self.activity.acquire_lease();
        let delivery = req
            .delivery
            .ok_or_else(|| invalid_request("delivery is required."))?;
        if !is_uuid_lower(&delivery.delivery_id)
            || !is_uuid_lower(&delivery.route_id)
            || !is_valid_bot_id(&delivery.bot_id)
            || delivery.received_at < 0
        {
            return Err(invalid_request("Invalid sealed webhook delivery."));
        }
        let sealed_box = delivery
            .r#box
            .ok_or_else(|| invalid_request("delivery.box is required."))?;
        if sealed_box.version != 1 || sealed_box.epk.len() != 43 || sealed_box.ciphertext.len() < 22
        {
            return Err(invalid_request("Invalid sealed webhook box."));
        }

        let now_ms = now_unix_ms();
        let store = self.store.clone();
        let route_id = delivery.route_id.clone();
        let endpoint =
            tokio::task::spawn_blocking(move || store.get_webhook_endpoint_by_route_id(&route_id))
                .await
                .map_err(internal_err)?
                .map_err(internal_err)?;

        let Some(endpoint) = endpoint else {
            return Ok(IngestSealedWebhookResponse {
                outcome: "ignored".to_owned(),
                ack: true,
                routine_id: String::new(),
                turn_id: String::new(),
                has_coalesced_count: false,
                coalesced_count: 0,
            });
        };

        let store = self.store.clone();
        let rid = endpoint.routine_id.clone();
        let routine = tokio::task::spawn_blocking(move || store.get_routine(&rid))
            .await
            .map_err(internal_err)?
            .map_err(internal_err)?;

        let Some(routine) = routine.filter(|r| r.enabled) else {
            return Ok(IngestSealedWebhookResponse {
                outcome: "ignored".to_owned(),
                ack: true,
                routine_id: endpoint.routine_id,
                turn_id: String::new(),
                has_coalesced_count: false,
                coalesced_count: 0,
            });
        };

        // 1. Expire deliveries older than 5 minutes before triggering work.
        if now_ms - delivery.received_at > WEBHOOK_DELIVERY_MAX_AGE_MS {
            let store = self.store.clone();
            let delivery_id = delivery.delivery_id.clone();
            let routine_id = routine.id.clone();
            let route_id = delivery.route_id.clone();
            let bot_id = routine.bot_id.clone();
            let received_at = delivery.received_at;
            tokio::task::spawn_blocking(move || {
                store.record_delivery(
                    &delivery_id,
                    &routine_id,
                    &route_id,
                    &bot_id,
                    &format!("expired:{delivery_id}"),
                    "expired",
                    received_at,
                    Some(now_ms),
                    None,
                    None,
                    now_ms,
                )
            })
            .await
            .map_err(internal_err)?
            .map_err(internal_err)?;

            return Ok(IngestSealedWebhookResponse {
                outcome: "expired".to_owned(),
                ack: true,
                routine_id: routine.id,
                turn_id: String::new(),
                has_coalesced_count: false,
                coalesced_count: 0,
            });
        }

        // 2. Decrypt X25519 sealed box inside Runtime.
        let wire_box = SealedBoxWire {
            version: sealed_box.version,
            epk: sealed_box.epk,
            ciphertext: sealed_box.ciphertext,
        };
        let plaintext = match open_webhook_payload(
            endpoint.ingress_private_key_pkcs8_b64.expose_secret(),
            &endpoint.ingress_public_key,
            &endpoint.route_id,
            &wire_box,
        ) {
            Ok(p) => p,
            Err(_) => {
                return Ok(IngestSealedWebhookResponse {
                    outcome: "rejected_hmac".to_owned(),
                    ack: true,
                    routine_id: routine.id,
                    turn_id: String::new(),
                    has_coalesced_count: false,
                    coalesced_count: 0,
                });
            }
        };

        let raw_body_bytes = BASE64_STD
            .decode(&plaintext.body_base64)
            .unwrap_or_default();
        let raw_body_text = String::from_utf8_lossy(&raw_body_bytes).into_owned();

        // 3. Verify optional HMAC-SHA-256 signature (fail-closed).
        if let Some(ref secret) = endpoint.hmac_secret
            && verify_webhook_hmac(
                &raw_body_bytes,
                &plaintext.headers,
                secret.expose_secret(),
                endpoint.hmac_header.as_deref(),
            )
            .is_err()
        {
            let store = self.store.clone();
            let delivery_id = delivery.delivery_id.clone();
            let routine_id = routine.id.clone();
            let route_id = delivery.route_id.clone();
            let bot_id = routine.bot_id.clone();
            let received_at = delivery.received_at;
            tokio::task::spawn_blocking(move || {
                store.record_delivery(
                    &delivery_id,
                    &routine_id,
                    &route_id,
                    &bot_id,
                    &format!("rejected:{delivery_id}"),
                    "rejected_hmac",
                    received_at,
                    Some(now_ms),
                    None,
                    None,
                    now_ms,
                )
            })
            .await
            .map_err(internal_err)?
            .map_err(internal_err)?;

            return Ok(IngestSealedWebhookResponse {
                outcome: "rejected_hmac".to_owned(),
                ack: true,
                routine_id: routine.id,
                turn_id: String::new(),
                has_coalesced_count: false,
                coalesced_count: 0,
            });
        }

        // 4. Deduplicate retries (across idle exits AND full daemon restarts via bots.sqlite WAL).
        let dedup_key =
            extract_webhook_dedup_key(&delivery.delivery_id, &plaintext.headers, &raw_body_bytes);
        let store = self.store.clone();
        let rid_check = routine.id.clone();
        let dk_check = dedup_key.clone();
        let existing = tokio::task::spawn_blocking(move || {
            store.find_delivery_by_dedup_key(&rid_check, &dk_check)
        })
        .await
        .map_err(internal_err)?
        .map_err(internal_err)?;

        if existing.is_some() {
            return Ok(IngestSealedWebhookResponse {
                outcome: "duplicate".to_owned(),
                ack: true,
                routine_id: routine.id,
                turn_id: String::new(),
                has_coalesced_count: false,
                coalesced_count: 0,
            });
        }

        let entity_key = format!("routine:{}", routine.id);
        let truncated_body: String = raw_body_text.chars().take(4_000).collect();
        let compact_summary = serde_json::json!({
            "method": plaintext.method,
            "path": "/wh/redacted",
            "headers": plaintext.headers,
            "body": truncated_body,
        })
        .to_string();

        // 5. Coalesce if the Bot is paused.
        let bot_active = self.is_bot_active(&routine.bot_id).await?;
        if !bot_active {
            let store = self.store.clone();
            let delivery_id = delivery.delivery_id.clone();
            let routine_id = routine.id.clone();
            let route_id = delivery.route_id.clone();
            let bot_id = routine.bot_id.clone();
            let dk = dedup_key.clone();
            let ek = entity_key.clone();
            let received_at = delivery.received_at;
            let count = tokio::task::spawn_blocking(move || {
                store.coalesce_queued_delivery(
                    &delivery_id,
                    &routine_id,
                    &route_id,
                    &bot_id,
                    &dk,
                    &ek,
                    received_at,
                    compact_summary,
                    now_ms,
                )
            })
            .await
            .map_err(internal_err)?
            .map_err(internal_err)?;

            return Ok(IngestSealedWebhookResponse {
                outcome: "coalesced".to_owned(),
                ack: true,
                routine_id: routine.id,
                turn_id: String::new(),
                has_coalesced_count: true,
                coalesced_count: count,
            });
        }

        // 6. Persist as `queued` first, then execute and atomically commit output + `processed`.
        let store = self.store.clone();
        let delivery_id = delivery.delivery_id.clone();
        let routine_id = routine.id.clone();
        let route_id = delivery.route_id.clone();
        let bot_id = routine.bot_id.clone();
        let dk = dedup_key.clone();
        let ek = entity_key.clone();
        let received_at = delivery.received_at;
        let summary_clone = compact_summary.clone();
        tokio::task::spawn_blocking(move || {
            store.record_delivery(
                &delivery_id,
                &routine_id,
                &route_id,
                &bot_id,
                &dk,
                "queued",
                received_at,
                None,
                Some(summary_clone),
                Some(ek),
                now_ms,
            )
        })
        .await
        .map_err(internal_err)?
        .map_err(internal_err)?;

        let run_result = self
            .execute_routine_hit(
                &routine,
                format!("Inbound webhook ({})", plaintext.method),
                compact_summary,
                format!("rtn_wh_{}", delivery.delivery_id),
                true,
                now_ms,
                None,
                Some(delivery.delivery_id.clone()),
            )
            .await?;

        Ok(IngestSealedWebhookResponse {
            outcome: if run_result.queued {
                "coalesced".to_owned()
            } else {
                "processed".to_owned()
            },
            ack: true,
            routine_id: routine.id,
            turn_id: run_result.turn_id,
            has_coalesced_count: false,
            coalesced_count: 0,
        })
    }

    pub fn set_bot_routine_mute(
        &self,
        req: SetBotRoutineMuteRequest,
    ) -> Result<SetBotRoutineMuteResponse, Trailer> {
        if !is_valid_bot_id(&req.bot_id) {
            return Err(invalid_request("Invalid botId."));
        }
        let notifications_muted = self
            .store
            .set_bot_muted(&req.bot_id, req.muted, now_unix_ms())
            .map_err(internal_err)?;
        self.notify_changed();
        Ok(SetBotRoutineMuteResponse {
            bot_id: req.bot_id,
            notifications_muted,
        })
    }

    pub fn claim_proposal_webhook_url(
        &self,
        req: ClaimProposalWebhookUrlRequest,
    ) -> Result<ClaimProposalWebhookUrlResponse, Trailer> {
        if req.card_id.is_empty() || req.card_id.len() > 128 {
            return Err(invalid_request("Invalid cardId."));
        }
        let entry = self
            .pending_proposal_urls
            .lock()
            .expect("proposal urls lock")
            .remove(&req.card_id);
        match entry {
            Some((url, routine_id)) => Ok(ClaimProposalWebhookUrlResponse {
                has_one_time_webhook_url: true,
                one_time_webhook_url: url,
                has_routine_id: true,
                routine_id,
            }),
            None => Ok(ClaimProposalWebhookUrlResponse {
                has_one_time_webhook_url: false,
                one_time_webhook_url: String::new(),
                has_routine_id: false,
                routine_id: String::new(),
            }),
        }
    }

    pub fn propose_create_from_tool<F>(
        &self,
        bot_id: &str,
        args: &serde_json::Value,
        open_card: F,
    ) -> Result<(String, Option<String>), String>
    where
        F: FnOnce(&str, &serde_json::Value) -> Result<String, String>,
    {
        let name = args
            .get("name")
            .and_then(serde_json::Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty() && s.chars().count() <= MAX_ROUTINE_NAME_CHARS)
            .ok_or_else(|| "Routine name is required.".to_owned())?;
        let instructions = args
            .get("instructions")
            .and_then(serde_json::Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty() && s.chars().count() <= MAX_ROUTINE_INSTRUCTIONS_CHARS)
            .ok_or_else(|| "Routine instructions are required.".to_owned())?;
        let trigger_val = args
            .get("trigger")
            .ok_or_else(|| "Routine trigger is required.".to_owned())?;
        let (trigger_kind, trigger_summary, trigger_input) = parse_tool_trigger_input(trigger_val)?;
        if let Some(TriggerInputOneof::Schedule(ref sched)) = trigger_input.trigger {
            validate_schedule_trigger(sched)?;
        }
        let model_slot = args
            .get("modelSlot")
            .and_then(serde_json::Value::as_str)
            .filter(|s| matches!(*s, "routineCheap" | "brain"))
            .unwrap_or("routineCheap");
        let cooldown_ms = args
            .get("cooldownMs")
            .and_then(serde_json::Value::as_i64)
            .filter(|&v| (0..=MAX_ROUTINE_COOLDOWN_MS).contains(&v))
            .unwrap_or(DEFAULT_ROUTINE_COOLDOWN_MS);
        let enabled = args
            .get("enabled")
            .and_then(serde_json::Value::as_bool)
            .unwrap_or(true);

        let now_ms = now_unix_ms();
        let proposal_id = format!("rprop_{}", short_hex_12());
        let mut stored_input = args.clone();
        if let Some(obj) = stored_input.as_object_mut() {
            obj.insert(
                "botId".to_owned(),
                serde_json::Value::String(bot_id.to_owned()),
            );
        }
        let proposal_json = serde_json::json!({
            "action": "create",
            "input": stored_input,
        })
        .to_string();

        self.store
            .insert_proposal(InsertRoutineProposal {
                id: proposal_id.clone(),
                bot_id: bot_id.to_owned(),
                card_id: None,
                action: "create".to_owned(),
                target_routine_id: None,
                expected_version: None,
                proposal_json,
                now_ms,
            })
            .map_err(|e| e.to_string())?;

        let payload = build_automation_setting_payload(
            &proposal_id,
            "create",
            None,
            None,
            name,
            trigger_kind,
            &trigger_summary,
            instructions,
            model_slot,
            cooldown_ms,
            Some(enabled),
        );
        let card_id = open_card(&proposal_id, &payload)?;
        self.store
            .attach_proposal_card_id(&proposal_id, &card_id)
            .map_err(|e| e.to_string())?;
        Ok((proposal_id, Some(card_id)))
    }

    pub fn propose_update_from_tool<F>(
        &self,
        args: &serde_json::Value,
        open_card: F,
    ) -> Result<(String, Option<String>), String>
    where
        F: FnOnce(&str, &serde_json::Value) -> Result<String, String>,
    {
        let routine_id = args
            .get("routineId")
            .and_then(serde_json::Value::as_str)
            .ok_or_else(|| "routineId is required.".to_owned())?;
        let existing = self
            .store
            .get_routine(routine_id)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| format!("Routine \"{routine_id}\" not found."))?;
        let expected_version = args
            .get("expectedVersion")
            .and_then(serde_json::Value::as_u64)
            .and_then(|v| u32::try_from(v).ok())
            .filter(|&v| v > 0)
            .unwrap_or(existing.version);
        let name = args
            .get("name")
            .and_then(serde_json::Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(&existing.name);
        let instructions = args
            .get("instructions")
            .and_then(serde_json::Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(&existing.instructions);
        let (trigger_kind, trigger_summary) = if let Some(tv) = args.get("trigger") {
            let (kind, summary, input) = parse_tool_trigger_input(tv)?;
            if let Some(TriggerInputOneof::Schedule(ref sched)) = input.trigger {
                validate_schedule_trigger(sched)?;
            }
            (kind.to_owned(), summary)
        } else {
            let kind = routine_trigger_kind(&existing);
            let summary = existing
                .trigger
                .as_ref()
                .map(format_trigger_summary)
                .unwrap_or_else(|| kind.to_owned());
            (kind.to_owned(), summary)
        };
        let model_slot = args
            .get("modelSlot")
            .and_then(serde_json::Value::as_str)
            .filter(|s| matches!(*s, "routineCheap" | "brain"))
            .unwrap_or(&existing.model_slot);
        let cooldown_ms = args
            .get("cooldownMs")
            .and_then(serde_json::Value::as_i64)
            .unwrap_or(existing.cooldown_ms);
        let enabled = args
            .get("enabled")
            .and_then(serde_json::Value::as_bool)
            .unwrap_or(existing.enabled);

        let now_ms = now_unix_ms();
        let proposal_id = format!("rprop_{}", short_hex_12());
        let mut stored_input = args.clone();
        if let Some(obj) = stored_input.as_object_mut() {
            obj.insert(
                "expectedVersion".to_owned(),
                serde_json::Value::from(expected_version),
            );
        }
        let proposal_json = serde_json::json!({
            "action": "update",
            "input": stored_input,
        })
        .to_string();

        self.store
            .insert_proposal(InsertRoutineProposal {
                id: proposal_id.clone(),
                bot_id: existing.bot_id.clone(),
                card_id: None,
                action: "update".to_owned(),
                target_routine_id: Some(existing.id.clone()),
                expected_version: Some(expected_version),
                proposal_json,
                now_ms,
            })
            .map_err(|e| e.to_string())?;

        let payload = build_automation_setting_payload(
            &proposal_id,
            "update",
            Some(&existing.id),
            Some(expected_version),
            name,
            &trigger_kind,
            &trigger_summary,
            instructions,
            model_slot,
            cooldown_ms,
            Some(enabled),
        );
        let card_id = open_card(&proposal_id, &payload)?;
        self.store
            .attach_proposal_card_id(&proposal_id, &card_id)
            .map_err(|e| e.to_string())?;
        Ok((proposal_id, Some(card_id)))
    }

    pub fn propose_delete_from_tool<F>(
        &self,
        args: &serde_json::Value,
        open_card: F,
    ) -> Result<(String, Option<String>), String>
    where
        F: FnOnce(&str, &serde_json::Value) -> Result<String, String>,
    {
        let routine_id = args
            .get("routineId")
            .and_then(serde_json::Value::as_str)
            .ok_or_else(|| "routineId is required.".to_owned())?;
        let existing = self
            .store
            .get_routine(routine_id)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| format!("Routine \"{routine_id}\" not found."))?;
        let expected_version = args
            .get("expectedVersion")
            .and_then(serde_json::Value::as_u64)
            .and_then(|v| u32::try_from(v).ok())
            .filter(|&v| v > 0)
            .unwrap_or(existing.version);
        let kind = routine_trigger_kind(&existing);
        let trigger_summary = existing
            .trigger
            .as_ref()
            .map(format_trigger_summary)
            .unwrap_or_else(|| kind.to_owned());

        let now_ms = now_unix_ms();
        let proposal_id = format!("rprop_{}", short_hex_12());
        let proposal_json = serde_json::json!({
            "action": "delete",
            "routineId": existing.id,
            "expectedVersion": expected_version,
        })
        .to_string();

        self.store
            .insert_proposal(InsertRoutineProposal {
                id: proposal_id.clone(),
                bot_id: existing.bot_id.clone(),
                card_id: None,
                action: "delete".to_owned(),
                target_routine_id: Some(existing.id.clone()),
                expected_version: Some(expected_version),
                proposal_json,
                now_ms,
            })
            .map_err(|e| e.to_string())?;

        let payload = build_automation_setting_payload(
            &proposal_id,
            "delete",
            Some(&existing.id),
            Some(expected_version),
            &existing.name,
            kind,
            &trigger_summary,
            &existing.instructions,
            &existing.model_slot,
            existing.cooldown_ms,
            Some(existing.enabled),
        );
        let card_id = open_card(&proposal_id, &payload)?;
        self.store
            .attach_proposal_card_id(&proposal_id, &card_id)
            .map_err(|e| e.to_string())?;
        Ok((proposal_id, Some(card_id)))
    }

    pub async fn apply_proposal_by_card_id(&self, card_id: &str) -> Result<(), String> {
        let now_ms = now_unix_ms();
        let store = self.store.clone();
        let cid = card_id.to_owned();
        let proposal = tokio::task::spawn_blocking(move || store.get_proposal_by_card_id(&cid))
            .await
            .map_err(|e| e.to_string())?
            .map_err(|e| e.to_string())?;
        let Some(proposal) = proposal else {
            return Ok(());
        };
        if proposal.status != "pending" {
            return Err(proposal
                .stale_reason
                .unwrap_or_else(|| "Stale request · already changed in Bot settings".to_owned()));
        }
        let parsed: serde_json::Value = serde_json::from_str(&proposal.proposal_json)
            .map_err(|_| "Invalid automation proposal.".to_owned())?;
        let action = parsed
            .get("action")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("");
        match action {
            "create" => {
                let input = parsed
                    .get("input")
                    .ok_or_else(|| "Invalid automation proposal.".to_owned())?;
                let req = build_create_routine_request_from_json(&proposal.bot_id, input)?;
                let created = self.create_routine(req).await.map_err(|t| t.message)?;
                let _ = self
                    .store
                    .settle_proposal(&proposal.id, "applied", now_ms, None);
                if !created.one_time_webhook_url.is_empty()
                    && let Some(routine) = created.routine
                {
                    self.register_pending_proposal_url(
                        card_id.to_owned(),
                        created.one_time_webhook_url,
                        routine.id,
                    );
                }
                Ok(())
            }
            "update" => {
                let input = parsed
                    .get("input")
                    .ok_or_else(|| "Invalid automation proposal.".to_owned())?;
                let req = build_update_routine_request_from_json(input)?;
                match self.update_routine(req).await {
                    Ok(_) => {
                        let _ = self
                            .store
                            .settle_proposal(&proposal.id, "applied", now_ms, None);
                        Ok(())
                    }
                    Err(trailer)
                        if trailer.domain_code == DOMAIN_CODE_VERSION_CONFLICT
                            || trailer.domain_code == DOMAIN_CODE_ROUTINE_NOT_FOUND =>
                    {
                        let reason = "Stale request · already changed in Bot settings";
                        let _ =
                            self.store
                                .settle_proposal(&proposal.id, "stale", now_ms, Some(reason));
                        Err(reason.to_owned())
                    }
                    Err(trailer) => Err(trailer.message),
                }
            }
            "delete" => {
                let routine_id = parsed
                    .get("routineId")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or("")
                    .to_owned();
                let expected_version = parsed
                    .get("expectedVersion")
                    .and_then(serde_json::Value::as_u64)
                    .and_then(|v| u32::try_from(v).ok())
                    .unwrap_or(0);
                let req = DeleteRoutineRequest {
                    routine_id,
                    has_expected_version: expected_version > 0,
                    expected_version,
                };
                match self.delete_routine(req) {
                    Ok(_) => {
                        let _ = self
                            .store
                            .settle_proposal(&proposal.id, "applied", now_ms, None);
                        Ok(())
                    }
                    Err(trailer)
                        if trailer.domain_code == DOMAIN_CODE_VERSION_CONFLICT
                            || trailer.domain_code == DOMAIN_CODE_ROUTINE_NOT_FOUND =>
                    {
                        let reason = "Stale request · already changed in Bot settings";
                        let _ =
                            self.store
                                .settle_proposal(&proposal.id, "stale", now_ms, Some(reason));
                        Err(reason.to_owned())
                    }
                    Err(trailer) => Err(trailer.message),
                }
            }
            _ => Err("Invalid automation proposal.".to_owned()),
        }
    }

    pub fn reject_proposal_by_card_id(&self, card_id: &str) {
        if let Ok(Some(proposal)) = self.store.get_proposal_by_card_id(card_id)
            && proposal.status == "pending"
        {
            let _ = self
                .store
                .settle_proposal(&proposal.id, "rejected", now_unix_ms(), None);
        }
    }

    /// Executes one scheduled wake pass: due schedules, due condition checks, and queued webhook
    /// deliveries. Holds an active lease throughout so Runtime never exits mid-execution.
    pub async fn tick_due_work(&self) {
        let _lease = self.activity.acquire_lease();
        let now_ms = now_unix_ms();

        // 1. Due schedule routines.
        let store = self.store.clone();
        if let Ok(Ok(due_schedules)) =
            tokio::task::spawn_blocking(move || store.list_due_routines("schedule", now_ms)).await
        {
            for routine in due_schedules {
                let Some(RoutineTrigger {
                    trigger: Some(TriggerOneof::Schedule(ref sched)),
                }) = routine.trigger
                else {
                    continue;
                };
                let next_at = compute_next_schedule_at(sched, now_ms);
                let scheduled_for = if routine.has_next_run_at {
                    routine.next_run_at
                } else {
                    now_ms
                };
                let summary = format!(
                    "Scheduled tick ({})",
                    format_trigger_summary(routine.trigger.as_ref().unwrap())
                );
                let _ = self
                    .execute_routine_hit(
                        &routine,
                        summary,
                        format!("Scheduled execution at {}.", format_iso_utc_ms(now_ms)),
                        format!("rtn_sched_{}_{}", routine.id, scheduled_for),
                        false,
                        now_ms,
                        Some(next_at),
                        None,
                    )
                    .await;
            }
        }

        // 2. Due condition routines (preserves armed baselines across idle exits & restarts!).
        let _ = self
            .check_conditions(CheckConditionsRequest {
                bot_id: String::new(),
                routine_id: String::new(),
                force: false,
            })
            .await;

        // 3. Flush queued webhook deliveries for active bots.
        self.flush_queued_deliveries(now_ms).await;

        self.refresh_next_wake();
    }

    /// Ingests a Relay `webhook:deliver <json>` payload pushed from `sigo-daemon/src/relay_link.rs`.
    pub async fn deliver_relay_webhook_json(
        &self,
        raw_json: &str,
    ) -> Result<InternalWebhookDeliverResponse, Trailer> {
        let _lease = self.activity.acquire_lease();
        let delivery_json: SealedWebhookDeliveryJson =
            serde_json::from_str(raw_json).map_err(|err| {
                invalid_request(format!("Invalid Relay webhook delivery JSON: {err}"))
            })?;
        let delivery_id = delivery_json.delivery_id.clone();
        let res = self
            .ingest_sealed_webhook(IngestSealedWebhookRequest {
                delivery: Some(delivery_json_to_proto(delivery_json)),
            })
            .await?;
        let next_wake = self.refresh_next_wake();
        Ok(InternalWebhookDeliverResponse {
            ack: res.ack,
            outcome: res.outcome,
            delivery_id,
            next_wake_at_ms: next_wake,
        })
    }

    /// Synchronizes unregistered webhook routes to the linked Service and drains the HTTP
    /// fallback mailbox (`GET /v1/environments/:id/webhooks` + `ack`).
    pub async fn sync_relay_webhooks(&self) -> Result<InternalRelaySyncResponse, Trailer> {
        let _lease = self.activity.acquire_lease();
        let now_ms = now_unix_ms();

        // 1. Register any locally persisted webhook routes not yet registered on Relay/Service.
        let store = self.store.clone();
        let unregistered =
            tokio::task::spawn_blocking(move || store.list_unregistered_webhook_endpoints())
                .await
                .map_err(internal_err)?
                .map_err(internal_err)?;

        let mut routes_synced = 0usize;
        for ep in unregistered {
            let ok = self
                .relay
                .register_route(
                    ep.route_id.clone(),
                    ep.bot_id.clone(),
                    ep.environment_id.clone(),
                    ep.ingress_public_key.clone(),
                    ep.token_hash.clone(),
                )
                .await;
            if ok {
                let store = self.store.clone();
                let route_id = ep.route_id.clone();
                let _ = tokio::task::spawn_blocking(move || {
                    store.set_webhook_relay_registered(&route_id, true, now_ms)
                })
                .await;
                routes_synced += 1;
            }
        }

        // 2. Drain HTTP fallback mailbox and ACK processed/deduplicated deliveries.
        let pending = self.relay.list_pending_mailbox().await;
        let mut deliveries_processed = 0usize;
        for delivery in pending {
            let delivery_id = delivery.delivery_id.clone();
            if let Ok(res) = self
                .ingest_sealed_webhook(IngestSealedWebhookRequest {
                    delivery: Some(delivery_json_to_proto(delivery)),
                })
                .await
            {
                if res.ack {
                    let _ = self.relay.ack_delivery(&delivery_id).await;
                }
                deliveries_processed += 1;
            }
        }

        let next_wake = self.refresh_next_wake();
        Ok(InternalRelaySyncResponse {
            routes_synced,
            deliveries_processed,
            next_wake_at_ms: next_wake,
        })
    }

    async fn flush_queued_deliveries(&self, now_ms: i64) {
        let store = self.store.clone();
        let Ok(Ok(queued)) =
            tokio::task::spawn_blocking(move || store.list_queued_deliveries(None)).await
        else {
            return;
        };
        for item in queued {
            if now_ms - item.received_at > WEBHOOK_DELIVERY_MAX_AGE_MS {
                let store = self.store.clone();
                let did = item.delivery_id.clone();
                let _ = tokio::task::spawn_blocking(move || {
                    store.mark_delivery_status(&did, "expired", now_ms)
                })
                .await;
                continue;
            }
            let store = self.store.clone();
            let rid = item.routine_id.clone();
            let Ok(Ok(Some(routine))) =
                tokio::task::spawn_blocking(move || store.get_routine(&rid)).await
            else {
                continue;
            };
            if !routine.enabled {
                continue;
            }
            if !self.is_bot_active(&routine.bot_id).await.unwrap_or(false) {
                continue;
            }
            let summary = if item.coalesced_count > 1 {
                format!(
                    "Inbound webhook ({} coalesced deliveries)",
                    item.coalesced_count
                )
            } else {
                "Inbound webhook (POST)".to_owned()
            };
            let _ = self
                .execute_routine_hit(
                    &routine,
                    summary,
                    item.payload_summary.unwrap_or_default(),
                    format!("rtn_wh_{}", item.delivery_id),
                    true,
                    now_ms,
                    None,
                    Some(item.delivery_id),
                )
                .await;
        }
    }

    #[allow(clippy::too_many_arguments)]
    async fn execute_routine_hit(
        &self,
        routine: &RoutineSummary,
        trigger_summary: String,
        _trigger_input: String,
        operation_id: String,
        tainted: bool,
        now_ms: i64,
        next_run_at_after: Option<Option<i64>>,
        delivery_id: Option<String>,
    ) -> Result<RunRoutineNowResponse, Trailer> {
        if !self.is_bot_active(&routine.bot_id).await? {
            if let Some(next_at) = next_run_at_after {
                let store = self.store.clone();
                let rid = routine.id.clone();
                tokio::task::spawn_blocking(move || store.set_next_run_at(&rid, next_at, now_ms))
                    .await
                    .map_err(internal_err)?
                    .map_err(internal_err)?;
            }
            return Ok(RunRoutineNowResponse {
                executed: false,
                queued: false,
                turn_id: String::new(),
                output: None,
                reason: "bot_paused".to_owned(),
            });
        }

        let store = self.store.clone();
        let bid = routine.bot_id.clone();
        let muted = tokio::task::spawn_blocking(move || store.is_bot_muted(&bid))
            .await
            .map_err(internal_err)?
            .map_err(internal_err)?;

        let push_suppressed_reason = if muted {
            Some("bot_muted".to_owned())
        } else if routine.cooldown_ms > 0
            && routine.has_last_notified_at
            && now_ms - routine.last_notified_at < routine.cooldown_ms
        {
            Some("cooldown".to_owned())
        } else {
            None
        };
        let notified_at = push_suppressed_reason.is_none().then_some(now_ms);

        let trigger_kind = match routine.trigger.as_ref().and_then(|t| t.trigger.as_ref()) {
            Some(TriggerOneof::Schedule(_)) => "schedule",
            Some(TriggerOneof::Condition(_)) => "condition",
            Some(TriggerOneof::Webhook(_)) => "webhook",
            None => "schedule",
        };

        let turn_id = format!("turn_{}", short_hex_12());
        let output_text = format!("Routine \"{}\" ran: {}", routine.name, trigger_summary);
        let output_record = RoutineOutputRecord {
            id: format!("rout_{}", short_hex_12()),
            routine_id: routine.id.clone(),
            bot_id: routine.bot_id.clone(),
            has_turn_id: true,
            turn_id: turn_id.clone(),
            trigger_kind: trigger_kind.to_owned(),
            trigger_summary,
            output_text,
            model_slot: routine.model_slot.clone(),
            tainted,
            has_push_suppressed_reason: push_suppressed_reason.is_some(),
            push_suppressed_reason: push_suppressed_reason.unwrap_or_default(),
            created_at: now_ms,
        };

        let store = self.store.clone();
        let record_for_db = output_record.clone();
        let committed = tokio::task::spawn_blocking(move || {
            store.record_execution_atomic(
                &operation_id,
                record_for_db,
                now_ms,
                notified_at,
                next_run_at_after,
                delivery_id,
            )
        })
        .await
        .map_err(internal_err)?
        .map_err(internal_err)?;

        if !committed {
            return Ok(RunRoutineNowResponse {
                executed: false,
                queued: false,
                turn_id: String::new(),
                output: None,
                reason: "duplicate_operation".to_owned(),
            });
        }
        self.notify_changed();

        Ok(RunRoutineNowResponse {
            executed: true,
            queued: false,
            turn_id,
            output: Some(output_record),
            reason: String::new(),
        })
    }

    async fn is_bot_active(&self, bot_id: &str) -> Result<bool, Trailer> {
        let bot_store = self.bot_store.clone();
        let bid = bot_id.to_owned();
        let bot = tokio::task::spawn_blocking(move || bot_store.get_bot(&bid))
            .await
            .map_err(internal_err)?
            .map_err(internal_err)?;
        Ok(match bot {
            Some(b) => b.status == "active",
            None => true,
        })
    }

    async fn select_condition_targets(
        &self,
        bot_id: Option<&str>,
        routine_id: Option<&str>,
        force: bool,
        now_ms: i64,
    ) -> Result<Vec<RoutineSummary>, Trailer> {
        let store = self.store.clone();
        let bot_id_owned = bot_id.map(str::to_owned);
        let routine_id_owned = routine_id.map(str::to_owned);
        tokio::task::spawn_blocking(
            move || -> Result<Vec<RoutineSummary>, sigo_store::StoreError> {
                if let Some(ref rid) = routine_id_owned {
                    let one = store.get_routine(rid)?;
                    return Ok(one
                        .into_iter()
                        .filter(|r| {
                            r.enabled
                                && matches!(
                                    r.trigger.as_ref().and_then(|t| t.trigger.as_ref()),
                                    Some(TriggerOneof::Condition(_))
                                )
                        })
                        .collect());
                }
                if force {
                    return Ok(store
                        .list_routines(bot_id_owned.as_deref())?
                        .into_iter()
                        .filter(|r| {
                            r.enabled
                                && matches!(
                                    r.trigger.as_ref().and_then(|t| t.trigger.as_ref()),
                                    Some(TriggerOneof::Condition(_))
                                )
                        })
                        .collect());
                }
                let due = store.list_due_routines("condition", now_ms)?;
                Ok(match bot_id_owned {
                    Some(ref bid) => due.into_iter().filter(|r| &r.bot_id == bid).collect(),
                    None => due,
                })
            },
        )
        .await
        .map_err(internal_err)?
        .map_err(internal_err)
    }

    async fn read_condition_for_routine(
        &self,
        cond: &ConditionTrigger,
        now_ms: i64,
    ) -> Result<ConditionReading, String> {
        let source = cond
            .source
            .as_ref()
            .ok_or_else(|| "Condition source is missing.".to_owned())?;
        if source.source_kind == "repository" {
            Ok(read_local_repository_condition(
                &source.repo_path,
                &source.metric,
                REPOSITORY_CONDITION_TIMEOUT,
                now_ms,
            )
            .await)
        } else {
            Err("ConnectorConditionPort is not configured.".to_owned())
        }
    }

    async fn resolve_trigger_for_create(
        &self,
        routine_id: &str,
        bot_id: &str,
        trigger_input: RoutineTriggerInput,
        now_ms: i64,
    ) -> Result<
        (
            RoutineTrigger,
            Option<String>,
            Option<UpsertWebhookEndpoint>,
        ),
        Trailer,
    > {
        match trigger_input.trigger {
            Some(TriggerInputOneof::Schedule(sched)) => {
                validate_schedule_trigger(&sched).map_err(invalid_schedule)?;
                Ok((
                    RoutineTrigger {
                        trigger: Some(TriggerOneof::Schedule(sched)),
                    },
                    None,
                    None,
                ))
            }
            Some(TriggerInputOneof::Condition(cond)) => {
                let normalized = validate_and_normalize_condition(cond)?;
                Ok((
                    RoutineTrigger {
                        trigger: Some(TriggerOneof::Condition(normalized)),
                    },
                    None,
                    None,
                ))
            }
            Some(TriggerInputOneof::Webhook(wh)) => {
                validate_webhook_input(&wh)?;
                let route_id = Uuid::new_v4().to_string();
                let url_origin = if !wh.url_origin.is_empty() {
                    wh.url_origin.clone()
                } else {
                    self.relay.default_hooks_origin()
                };
                let crypto = generate_webhook_crypto_material().map_err(internal_err)?;
                let one_time_url =
                    build_webhook_ingress_url(&url_origin, crypto.raw_token.expose_secret());
                let relay_registered = self
                    .relay
                    .register_route(
                        route_id.clone(),
                        bot_id.to_owned(),
                        self.environment_id.clone(),
                        crypto.ingress_public_key.clone(),
                        crypto.token_hash.clone(),
                    )
                    .await;
                let hmac_secret =
                    (!wh.hmac_secret.is_empty()).then(|| SecretString::new(wh.hmac_secret.clone()));
                let hmac_header =
                    (!wh.hmac_header.trim().is_empty()).then(|| wh.hmac_header.trim().to_owned());

                let trigger = RoutineTrigger {
                    trigger: Some(TriggerOneof::Webhook(WebhookTrigger {
                        route_id: route_id.clone(),
                        masked_url: build_masked_webhook_url(&url_origin),
                        hmac_header: hmac_header.clone().unwrap_or_default(),
                        hmac_algorithm: "sha256".to_owned(),
                        has_hmac_secret: hmac_secret.is_some(),
                        relay_registered,
                    })),
                };
                let upsert = UpsertWebhookEndpoint {
                    route_id,
                    routine_id: routine_id.to_owned(),
                    bot_id: bot_id.to_owned(),
                    environment_id: self.environment_id.clone(),
                    token_hash: crypto.token_hash,
                    url_origin,
                    ingress_public_key: crypto.ingress_public_key,
                    ingress_private_key_pkcs8_b64: crypto.ingress_private_key_pkcs8_b64,
                    hmac_secret,
                    hmac_header,
                    hmac_algorithm: "sha256".to_owned(),
                    relay_registered,
                    now_ms,
                };
                Ok((trigger, Some(one_time_url), Some(upsert)))
            }
            None => Err(invalid_request("Routine trigger is required.")),
        }
    }

    async fn resolve_trigger_for_update(
        &self,
        existing: &RoutineSummary,
        trigger_input: RoutineTriggerInput,
        rotate_token: bool,
        now_ms: i64,
    ) -> Result<
        (
            Option<RoutineTrigger>,
            Option<String>,
            Option<UpsertWebhookEndpoint>,
            bool,
        ),
        Trailer,
    > {
        let was_webhook = matches!(
            existing.trigger.as_ref().and_then(|t| t.trigger.as_ref()),
            Some(TriggerOneof::Webhook(_))
        );
        match trigger_input.trigger {
            Some(TriggerInputOneof::Schedule(sched)) => {
                validate_schedule_trigger(&sched).map_err(invalid_schedule)?;
                Ok((
                    Some(RoutineTrigger {
                        trigger: Some(TriggerOneof::Schedule(sched)),
                    }),
                    None,
                    None,
                    was_webhook,
                ))
            }
            Some(TriggerInputOneof::Condition(cond)) => {
                let normalized = validate_and_normalize_condition(cond)?;
                Ok((
                    Some(RoutineTrigger {
                        trigger: Some(TriggerOneof::Condition(normalized)),
                    }),
                    None,
                    None,
                    was_webhook,
                ))
            }
            Some(TriggerInputOneof::Webhook(wh)) => {
                validate_webhook_input(&wh)?;
                let store = self.store.clone();
                let rid = existing.id.clone();
                let prev = tokio::task::spawn_blocking(move || {
                    store.get_webhook_endpoint_by_routine_id(&rid)
                })
                .await
                .map_err(internal_err)?
                .map_err(internal_err)?;

                let rotate = rotate_token || prev.is_none();
                let url_origin = if !wh.url_origin.is_empty() {
                    wh.url_origin.clone()
                } else if let Some(ref p) = prev {
                    p.url_origin.clone()
                } else {
                    self.relay.default_hooks_origin()
                };

                let hmac_secret = if !wh.hmac_secret.is_empty() {
                    Some(SecretString::new(wh.hmac_secret.clone()))
                } else {
                    prev.as_ref().and_then(|p| p.hmac_secret.clone())
                };
                let hmac_header = if !wh.hmac_header.trim().is_empty() {
                    Some(wh.hmac_header.trim().to_owned())
                } else {
                    prev.as_ref().and_then(|p| p.hmac_header.clone())
                };

                if rotate {
                    let route_id = Uuid::new_v4().to_string();
                    let crypto = generate_webhook_crypto_material().map_err(internal_err)?;
                    let one_time_url =
                        build_webhook_ingress_url(&url_origin, crypto.raw_token.expose_secret());
                    let relay_registered = self
                        .relay
                        .register_route(
                            route_id.clone(),
                            existing.bot_id.clone(),
                            self.environment_id.clone(),
                            crypto.ingress_public_key.clone(),
                            crypto.token_hash.clone(),
                        )
                        .await;
                    let trigger = RoutineTrigger {
                        trigger: Some(TriggerOneof::Webhook(WebhookTrigger {
                            route_id: route_id.clone(),
                            masked_url: build_masked_webhook_url(&url_origin),
                            hmac_header: hmac_header.clone().unwrap_or_default(),
                            hmac_algorithm: "sha256".to_owned(),
                            has_hmac_secret: hmac_secret.is_some(),
                            relay_registered,
                        })),
                    };
                    let upsert = UpsertWebhookEndpoint {
                        route_id,
                        routine_id: existing.id.clone(),
                        bot_id: existing.bot_id.clone(),
                        environment_id: self.environment_id.clone(),
                        token_hash: crypto.token_hash,
                        url_origin,
                        ingress_public_key: crypto.ingress_public_key,
                        ingress_private_key_pkcs8_b64: crypto.ingress_private_key_pkcs8_b64,
                        hmac_secret,
                        hmac_header,
                        hmac_algorithm: "sha256".to_owned(),
                        relay_registered,
                        now_ms,
                    };
                    Ok((Some(trigger), Some(one_time_url), Some(upsert), false))
                } else {
                    let prev = prev.expect("checked above");
                    let trigger = RoutineTrigger {
                        trigger: Some(TriggerOneof::Webhook(WebhookTrigger {
                            route_id: prev.route_id.clone(),
                            masked_url: build_masked_webhook_url(&url_origin),
                            hmac_header: hmac_header.clone().unwrap_or_default(),
                            hmac_algorithm: "sha256".to_owned(),
                            has_hmac_secret: hmac_secret.is_some(),
                            relay_registered: prev.relay_registered,
                        })),
                    };
                    let upsert = UpsertWebhookEndpoint {
                        route_id: prev.route_id,
                        routine_id: existing.id.clone(),
                        bot_id: existing.bot_id.clone(),
                        environment_id: self.environment_id.clone(),
                        token_hash: prev.token_hash,
                        url_origin,
                        ingress_public_key: prev.ingress_public_key,
                        ingress_private_key_pkcs8_b64: prev.ingress_private_key_pkcs8_b64,
                        hmac_secret,
                        hmac_header,
                        hmac_algorithm: "sha256".to_owned(),
                        relay_registered: prev.relay_registered,
                        now_ms,
                    };
                    Ok((Some(trigger), None, Some(upsert), false))
                }
            }
            None => Err(invalid_request("Routine trigger is required.")),
        }
    }
}

/// Registers all 11 `sigo.routines.v1.RoutinesService` Protobuf RPC handlers onto `server`.
pub fn register_routines_handlers(server: &RpcServer, state: Arc<RoutinesServiceState>) {
    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes(METHOD_ROUTINES_LIST, move |body, _ctx| {
            let state = Arc::clone(&state);
            async move {
                let _lease = state.activity.acquire_lease();
                let req = ListRoutinesRequest::decode(body.as_slice()).map_err(decode_err)?;
                let resp = tokio::task::spawn_blocking(move || state.list_routines(req))
                    .await
                    .map_err(internal_err)??;
                Ok(resp.encode_to_vec())
            }
        });
    }

    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes(METHOD_ROUTINES_GET, move |body, _ctx| {
            let state = Arc::clone(&state);
            async move {
                let _lease = state.activity.acquire_lease();
                let req = GetRoutineRequest::decode(body.as_slice()).map_err(decode_err)?;
                let resp = tokio::task::spawn_blocking(move || state.get_routine(req))
                    .await
                    .map_err(internal_err)??;
                Ok(resp.encode_to_vec())
            }
        });
    }

    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes_to_completion(METHOD_ROUTINES_CREATE, move |body, _ctx| {
            let state = Arc::clone(&state);
            async move {
                let _lease = state.activity.acquire_lease();
                let req = CreateRoutineRequest::decode(body.as_slice()).map_err(decode_err)?;
                let resp = state.create_routine(req).await?;
                Ok(resp.encode_to_vec())
            }
        });
    }

    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes_to_completion(METHOD_ROUTINES_UPDATE, move |body, _ctx| {
            let state = Arc::clone(&state);
            async move {
                let _lease = state.activity.acquire_lease();
                let req = UpdateRoutineRequest::decode(body.as_slice()).map_err(decode_err)?;
                let resp = state.update_routine(req).await?;
                Ok(resp.encode_to_vec())
            }
        });
    }

    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes(METHOD_ROUTINES_TOGGLE, move |body, _ctx| {
            let state = Arc::clone(&state);
            async move {
                let _lease = state.activity.acquire_lease();
                let req = ToggleRoutineRequest::decode(body.as_slice()).map_err(decode_err)?;
                let resp = tokio::task::spawn_blocking(move || state.toggle_routine(req))
                    .await
                    .map_err(internal_err)??;
                Ok(resp.encode_to_vec())
            }
        });
    }

    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes_to_completion(METHOD_ROUTINES_DELETE, move |body, _ctx| {
            let state = Arc::clone(&state);
            async move {
                let _lease = state.activity.acquire_lease();
                let req = DeleteRoutineRequest::decode(body.as_slice()).map_err(decode_err)?;
                let resp = tokio::task::spawn_blocking(move || state.delete_routine(req))
                    .await
                    .map_err(internal_err)??;
                Ok(resp.encode_to_vec())
            }
        });
    }

    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes_to_completion(METHOD_ROUTINES_RUN_NOW, move |body, _ctx| {
            let state = Arc::clone(&state);
            async move {
                let req = RunRoutineNowRequest::decode(body.as_slice()).map_err(decode_err)?;
                let resp = state.run_routine_now(req).await?;
                Ok(resp.encode_to_vec())
            }
        });
    }

    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes_to_completion(
            METHOD_ROUTINES_CHECK_CONDITIONS,
            move |body, _ctx| {
                let state = Arc::clone(&state);
                async move {
                    let req =
                        CheckConditionsRequest::decode(body.as_slice()).map_err(decode_err)?;
                    let resp = state.check_conditions(req).await?;
                    Ok(resp.encode_to_vec())
                }
            },
        );
    }

    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes_to_completion(
            METHOD_ROUTINES_INGEST_WEBHOOK,
            move |body, _ctx| {
                let state = Arc::clone(&state);
                async move {
                    let req =
                        IngestSealedWebhookRequest::decode(body.as_slice()).map_err(decode_err)?;
                    let resp = state.ingest_sealed_webhook(req).await?;
                    Ok(resp.encode_to_vec())
                }
            },
        );
    }

    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes(METHOD_ROUTINES_SET_MUTE, move |body, _ctx| {
            let state = Arc::clone(&state);
            async move {
                let _lease = state.activity.acquire_lease();
                let req = SetBotRoutineMuteRequest::decode(body.as_slice()).map_err(decode_err)?;
                let resp = tokio::task::spawn_blocking(move || state.set_bot_routine_mute(req))
                    .await
                    .map_err(internal_err)??;
                Ok(resp.encode_to_vec())
            }
        });
    }

    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes(METHOD_ROUTINES_CLAIM_PROPOSAL_URL, move |body, _ctx| {
            let state = Arc::clone(&state);
            async move {
                let _lease = state.activity.acquire_lease();
                let req =
                    ClaimProposalWebhookUrlRequest::decode(body.as_slice()).map_err(decode_err)?;
                let resp =
                    tokio::task::spawn_blocking(move || state.claim_proposal_webhook_url(req))
                        .await
                        .map_err(internal_err)??;
                Ok(resp.encode_to_vec())
            }
        });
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
    match src.source_kind.as_str() {
        "repository" => {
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
        }
        "connector" => {
            src.connection_id = src.connection_id.trim().to_owned();
            src.tool_name = src.tool_name.trim().to_owned();
            src.metric = src.metric.trim().to_owned();
            if src.connection_id.is_empty()
                || src.connection_id.len() > 128
                || src.tool_name.is_empty()
                || src.tool_name.len() > 128
                || src.metric.is_empty()
                || src.metric.len() > 120
            {
                return Err(invalid_request("Invalid connector condition source."));
            }
        }
        _ => return Err(invalid_request("Invalid condition sourceKind.")),
    }
    Ok(cond)
}

fn validate_webhook_input(
    wh: &sigo_protocol::routines::v1::WebhookTriggerInput,
) -> Result<(), Trailer> {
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

fn is_valid_routine_id(id: &str) -> bool {
    let bytes = id.as_bytes();
    if bytes.len() < 2 || bytes.len() > 64 {
        return false;
    }
    bytes[0].is_ascii_alphanumeric()
        && bytes[1..]
            .iter()
            .all(|&b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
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

fn invalid_schedule(message: impl Into<String>) -> Trailer {
    Trailer::error(
        StatusCode::InvalidArgument,
        DOMAIN_CODE_INVALID_SCHEDULE,
        message,
    )
}

fn routine_not_found() -> Trailer {
    Trailer::error(
        StatusCode::NotFound,
        DOMAIN_CODE_ROUTINE_NOT_FOUND,
        "Routine not found.",
    )
}

fn version_conflict() -> Trailer {
    Trailer::error(
        StatusCode::FailedPrecondition,
        DOMAIN_CODE_VERSION_CONFLICT,
        "Routine changed concurrently.",
    )
}

fn decode_err(err: prost::DecodeError) -> Trailer {
    invalid_request(format!("Invalid protobuf request: {err}"))
}

fn internal_err(err: impl std::fmt::Display) -> Trailer {
    Trailer::error(StatusCode::Internal, "", err.to_string())
}

#[allow(clippy::too_many_arguments)]
fn build_automation_setting_payload(
    proposal_id: &str,
    action: &str,
    routine_id: Option<&str>,
    expected_version: Option<u32>,
    name: &str,
    trigger_kind: &str,
    trigger_summary: &str,
    instructions: &str,
    model_slot: &str,
    cooldown_ms: i64,
    enabled: Option<bool>,
) -> serde_json::Value {
    let action_title = match action {
        "create" => format!("Create routine: {name}"),
        "delete" => format!("Delete routine: {name}"),
        "toggle" => format!(
            "{} routine: {name}",
            if enabled.unwrap_or(true) {
                "Enable"
            } else {
                "Disable"
            }
        ),
        _ => format!("Update routine: {name}"),
    };
    let primary_label = match action {
        "create" => "Create routine",
        "delete" => "Delete routine",
        "toggle" => {
            if enabled.unwrap_or(true) {
                "Enable routine"
            } else {
                "Disable routine"
            }
        }
        _ => "Apply changes",
    };
    let prompt = match action {
        "create" => {
            format!("Confirm this {trigger_kind} automation to add it to Triggers and automations.")
        }
        "delete" => format!("Confirm removing \"{name}\" from Triggers and automations."),
        _ => format!("Review and confirm the proposed update to \"{name}\"."),
    };
    let mut details = serde_json::Map::new();
    details.insert(
        "proposalId".to_owned(),
        serde_json::Value::String(proposal_id.to_owned()),
    );
    details.insert(
        "action".to_owned(),
        serde_json::Value::String(action.to_owned()),
    );
    if let Some(rid) = routine_id {
        details.insert(
            "routineId".to_owned(),
            serde_json::Value::String(rid.to_owned()),
        );
    }
    if let Some(ver) = expected_version {
        details.insert("expectedVersion".to_owned(), serde_json::Value::from(ver));
    }
    details.insert(
        "name".to_owned(),
        serde_json::Value::String(name.to_owned()),
    );
    details.insert(
        "triggerKind".to_owned(),
        serde_json::Value::String(trigger_kind.to_owned()),
    );
    details.insert(
        "triggerSummary".to_owned(),
        serde_json::Value::String(trigger_summary.to_owned()),
    );
    details.insert(
        "instructions".to_owned(),
        serde_json::Value::String(instructions.to_owned()),
    );
    details.insert(
        "modelSlot".to_owned(),
        serde_json::Value::String(model_slot.to_owned()),
    );
    details.insert(
        "cooldownMs".to_owned(),
        serde_json::Value::from(cooldown_ms),
    );
    if let Some(en) = enabled {
        details.insert("enabled".to_owned(), serde_json::Value::Bool(en));
    }
    let truncated_title: String = action_title.chars().take(200).collect();
    serde_json::json!({
        "title": truncated_title,
        "prompt": prompt,
        "settingKind": "automation",
        "primaryLabel": primary_label,
        "secondaryLabel": "Cancel",
        "details": serde_json::Value::Object(details),
    })
}

fn parse_tool_trigger_input(
    value: &serde_json::Value,
) -> Result<(&'static str, String, RoutineTriggerInput), String> {
    let kind = value
        .get("kind")
        .and_then(serde_json::Value::as_str)
        .ok_or_else(|| "trigger.kind is required.".to_owned())?;
    match kind {
        "schedule" => {
            let schedule_kind = value
                .get("scheduleKind")
                .and_then(serde_json::Value::as_str)
                .unwrap_or("cron")
                .to_owned();
            let cron = value
                .get("cron")
                .and_then(serde_json::Value::as_str)
                .unwrap_or("")
                .to_owned();
            let interval_ms = value
                .get("intervalMs")
                .and_then(serde_json::Value::as_i64)
                .unwrap_or(0);
            let has_interval_ms = value.get("intervalMs").is_some();
            let timezone = value
                .get("timezone")
                .and_then(serde_json::Value::as_str)
                .unwrap_or("UTC")
                .to_owned();
            let sched = ScheduleTrigger {
                schedule_kind,
                cron,
                interval_ms,
                has_interval_ms,
                timezone,
            };
            let summary = format_trigger_summary(&RoutineTrigger {
                trigger: Some(TriggerOneof::Schedule(sched.clone())),
            });
            Ok((
                "schedule",
                summary,
                RoutineTriggerInput {
                    trigger: Some(TriggerInputOneof::Schedule(sched)),
                },
            ))
        }
        "webhook" => {
            let hmac_header = value
                .get("hmacHeader")
                .and_then(serde_json::Value::as_str)
                .unwrap_or("")
                .to_owned();
            let hmac_algorithm = value
                .get("hmacAlgorithm")
                .and_then(serde_json::Value::as_str)
                .unwrap_or("")
                .to_owned();
            let hmac_secret = value
                .get("hmacSecret")
                .and_then(serde_json::Value::as_str)
                .unwrap_or("")
                .to_owned();
            let url_origin = value
                .get("urlOrigin")
                .and_then(serde_json::Value::as_str)
                .unwrap_or("")
                .to_owned();
            let wh = WebhookTriggerInput {
                hmac_header: hmac_header.clone(),
                hmac_algorithm,
                hmac_secret,
                url_origin,
            };
            let summary = if !hmac_header.is_empty() {
                format!("Webhook ({hmac_header})")
            } else {
                "Inbound webhook".to_owned()
            };
            Ok((
                "webhook",
                summary,
                RoutineTriggerInput {
                    trigger: Some(TriggerInputOneof::Webhook(wh)),
                },
            ))
        }
        "condition" => {
            let src_val = value
                .get("source")
                .ok_or_else(|| "condition trigger source is required.".to_owned())?;
            let source_kind = src_val
                .get("sourceKind")
                .and_then(serde_json::Value::as_str)
                .unwrap_or("")
                .to_owned();
            let source = ConditionSource {
                source_kind,
                connection_id: src_val
                    .get("connectionId")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or("")
                    .to_owned(),
                tool_name: src_val
                    .get("toolName")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or("")
                    .to_owned(),
                args_json: src_val
                    .get("args")
                    .map(|v| v.to_string())
                    .unwrap_or_default(),
                repo_path: src_val
                    .get("repoPath")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or("")
                    .to_owned(),
                metric: src_val
                    .get("metric")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or("")
                    .to_owned(),
            };
            let cond = ConditionTrigger {
                operator: value
                    .get("operator")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or("gt")
                    .to_owned(),
                poll_interval_ms: value
                    .get("pollIntervalMs")
                    .and_then(serde_json::Value::as_i64)
                    .unwrap_or(DEFAULT_CONDITION_POLL_INTERVAL_MS),
                source: Some(source),
                threshold: value
                    .get("threshold")
                    .and_then(serde_json::Value::as_f64)
                    .unwrap_or(0.0),
                has_threshold: value.get("threshold").is_some(),
                rearm_threshold: value
                    .get("rearmThreshold")
                    .and_then(serde_json::Value::as_f64)
                    .unwrap_or(0.0),
                has_rearm_threshold: value.get("rearmThreshold").is_some(),
            };
            let summary = format_trigger_summary(&RoutineTrigger {
                trigger: Some(TriggerOneof::Condition(cond.clone())),
            });
            Ok((
                "condition",
                summary,
                RoutineTriggerInput {
                    trigger: Some(TriggerInputOneof::Condition(cond)),
                },
            ))
        }
        other => Err(format!("Unsupported trigger kind \"{other}\".")),
    }
}

fn build_create_routine_request_from_json(
    bot_id: &str,
    input: &serde_json::Value,
) -> Result<CreateRoutineRequest, String> {
    let trigger_val = input
        .get("trigger")
        .ok_or_else(|| "Routine trigger is required.".to_owned())?;
    let (_, _, trigger_input) = parse_tool_trigger_input(trigger_val)?;
    let has_cooldown_ms = input.get("cooldownMs").is_some();
    let has_enabled = input.get("enabled").is_some();
    Ok(CreateRoutineRequest {
        bot_id: input
            .get("botId")
            .and_then(serde_json::Value::as_str)
            .unwrap_or(bot_id)
            .to_owned(),
        name: input
            .get("name")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("")
            .to_owned(),
        instructions: input
            .get("instructions")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("")
            .to_owned(),
        trigger: Some(trigger_input),
        model_slot: input
            .get("modelSlot")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("routineCheap")
            .to_owned(),
        cooldown_ms: input
            .get("cooldownMs")
            .and_then(serde_json::Value::as_i64)
            .unwrap_or(DEFAULT_ROUTINE_COOLDOWN_MS),
        has_cooldown_ms,
        enabled: input
            .get("enabled")
            .and_then(serde_json::Value::as_bool)
            .unwrap_or(true),
        has_enabled,
    })
}

fn build_update_routine_request_from_json(
    input: &serde_json::Value,
) -> Result<UpdateRoutineRequest, String> {
    let trigger = match input.get("trigger") {
        Some(tv) => Some(parse_tool_trigger_input(tv)?.2),
        None => None,
    };
    let expected_version = input
        .get("expectedVersion")
        .and_then(serde_json::Value::as_u64)
        .and_then(|v| u32::try_from(v).ok())
        .unwrap_or(0);
    Ok(UpdateRoutineRequest {
        routine_id: input
            .get("routineId")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("")
            .to_owned(),
        has_expected_version: expected_version > 0,
        expected_version,
        has_name: input.get("name").is_some(),
        name: input
            .get("name")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("")
            .to_owned(),
        has_instructions: input.get("instructions").is_some(),
        instructions: input
            .get("instructions")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("")
            .to_owned(),
        trigger,
        has_model_slot: input.get("modelSlot").is_some(),
        model_slot: input
            .get("modelSlot")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("")
            .to_owned(),
        has_cooldown_ms: input.get("cooldownMs").is_some(),
        cooldown_ms: input
            .get("cooldownMs")
            .and_then(serde_json::Value::as_i64)
            .unwrap_or(0),
        has_enabled: input.get("enabled").is_some(),
        enabled: input
            .get("enabled")
            .and_then(serde_json::Value::as_bool)
            .unwrap_or(true),
        rotate_webhook_token: input
            .get("rotateWebhookToken")
            .and_then(serde_json::Value::as_bool)
            .unwrap_or(false),
    })
}

pub(crate) fn routine_trigger_kind(routine: &RoutineSummary) -> &'static str {
    match routine.trigger.as_ref().and_then(|t| t.trigger.as_ref()) {
        Some(TriggerOneof::Schedule(_)) => "schedule",
        Some(TriggerOneof::Condition(_)) => "condition",
        Some(TriggerOneof::Webhook(_)) => "webhook",
        None => "schedule",
    }
}
