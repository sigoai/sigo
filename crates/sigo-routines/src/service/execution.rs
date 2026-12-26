use super::{
    Arc, BotId, CheckConditionsRequest, IntoDomainError, RoutineOutputRecord, RoutineSummary,
    RoutineTrigger, RoutineTriggerInput, RoutinesServiceState, RunRoutineNowResponse, SecretString,
    Trailer, TriggerInputOneof, TriggerOneof, UnixMs, UpsertWebhookEndpoint, Uuid, WebhookTrigger,
    build_masked_webhook_url, build_webhook_ingress_url, compute_next_schedule_at,
    format_rfc3339_millis, format_trigger_summary, generate_webhook_crypto_material, internal_err,
    invalid_request, requires_hmac, short_hex_12, validate_and_normalize_condition,
    validate_schedule_trigger, validate_webhook_input,
};
use sigo_types::patch::Patch;

impl RoutinesServiceState {
    /// Executes one scheduled wake pass: due schedules, due condition checks, and queued webhook
    /// deliveries. Holds an active lease throughout so Runtime never exits mid-execution.
    pub async fn tick_due_work(&self) {
        let _lease = self.activity.acquire_lease();
        let now_ms = self.now_ms();

        // 1. Due schedule routines.
        let store = self.store.clone();
        if let Ok(Ok(due_schedules)) =
            tokio::task::spawn_blocking(move || store.list_due_routines("schedule", now_ms)).await
        {
            for routine in due_schedules {
                if !self.is_bot_active(&routine.bot_id).await.unwrap_or(false) {
                    continue;
                }
                let Some(trigger) = routine.trigger.as_ref() else {
                    continue;
                };
                let Some(TriggerOneof::Schedule(sched)) = trigger.trigger.as_ref() else {
                    continue;
                };
                let next_at = compute_next_schedule_at(sched, UnixMs(now_ms)).map(|t| t.0);
                let scheduled_for = if routine.has_next_run_at {
                    routine.next_run_at
                } else {
                    now_ms
                };
                let summary = format!("Scheduled tick ({})", format_trigger_summary(trigger));
                let _ = self
                    .execute_routine_hit(
                        &routine,
                        summary,
                        format!(
                            "Scheduled execution at {}.",
                            format_rfc3339_millis(UnixMs(now_ms))
                        ),
                        format!("rtn_sched_{}_{}", routine.id, scheduled_for),
                        false,
                        now_ms,
                        Patch::Set(next_at),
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

    #[expect(
        clippy::too_many_arguments,
        reason = "parameter struct waits for a second use"
    )]
    pub(super) async fn execute_routine_hit(
        &self,
        routine: &RoutineSummary,
        trigger_summary: String,
        _trigger_input: String,
        operation_id: String,
        tainted: bool,
        now_ms: i64,
        next_run_at_after: Patch<Option<i64>>,
        delivery_id: Option<String>,
    ) -> Result<RunRoutineNowResponse, Trailer> {
        if !self.is_bot_active(&routine.bot_id).await? {
            if let Patch::Set(next_at) = next_run_at_after {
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
            Some(TriggerOneof::Condition(_)) => "condition",
            Some(TriggerOneof::Webhook(_)) => "webhook",
            Some(TriggerOneof::Schedule(_)) | None => "schedule",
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

    pub(super) async fn is_bot_active(&self, bot_id: &str) -> Result<bool, Trailer> {
        let Ok(id) = BotId::try_from(bot_id.to_owned()) else {
            return Ok(true);
        };
        let bots = Arc::clone(&self.bots);
        tokio::task::spawn_blocking(move || bots.is_bot_active(&id))
            .await
            .map_err(internal_err)?
            .map_err(Trailer::from)
    }

    pub(super) async fn resolve_trigger_for_create(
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
                validate_schedule_trigger(&sched)
                    .map_err(|err| Trailer::from(err.into_domain_error()))?;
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
                let url_origin = if wh.url_origin.is_empty() {
                    self.relay.default_hooks_origin()
                } else {
                    wh.url_origin.clone()
                };
                let crypto = generate_webhook_crypto_material()
                    .map_err(|err| Trailer::from(err.into_domain_error()))?;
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

    pub(super) async fn resolve_trigger_for_update(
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
                validate_schedule_trigger(&sched)
                    .map_err(|err| Trailer::from(err.into_domain_error()))?;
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

                let url_origin = if !wh.url_origin.is_empty() {
                    wh.url_origin.clone()
                } else if let Some(ref p) = prev {
                    p.url_origin.clone()
                } else {
                    self.relay.default_hooks_origin()
                };

                let hmac_secret = if wh.hmac_secret.is_empty() {
                    prev.as_ref().and_then(|p| p.hmac_secret.clone())
                } else {
                    Some(SecretString::new(wh.hmac_secret.clone()))
                };
                let hmac_header = if wh.hmac_header.trim().is_empty() {
                    prev.as_ref().and_then(|p| p.hmac_header.clone())
                } else {
                    Some(wh.hmac_header.trim().to_owned())
                };

                if let Some(prev) = prev.filter(|_| !rotate_token) {
                    let trigger = RoutineTrigger {
                        trigger: Some(TriggerOneof::Webhook(WebhookTrigger {
                            route_id: prev.route_id.clone(),
                            masked_url: build_masked_webhook_url(&url_origin),
                            hmac_header: hmac_header.clone().unwrap_or_default(),
                            hmac_algorithm: "sha256".to_owned(),
                            has_hmac_secret: hmac_secret.is_some() || requires_hmac(existing),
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
                } else {
                    let route_id = Uuid::new_v4().to_string();
                    let crypto = generate_webhook_crypto_material()
                        .map_err(|err| Trailer::from(err.into_domain_error()))?;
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
                            has_hmac_secret: hmac_secret.is_some() || requires_hmac(existing),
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
                }
            }
            None => Err(invalid_request("Routine trigger is required.")),
        }
    }
}
