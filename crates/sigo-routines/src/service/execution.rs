use super::{
    BotId, RoutineError, RoutineHit, RoutineSummary, RoutineTrigger, RoutineTriggerInput,
    RoutinesServiceState, RunResult, SecretString, UnixMs, UpsertWebhookEndpoint, Uuid,
    WebhookTrigger, build_masked_webhook_url, build_webhook_ingress_url, compute_next_schedule_at,
    format_rfc3339_millis, format_trigger_summary, generate_webhook_crypto_material,
    invalid_request, requires_hmac, short_hex_12, validate_and_normalize_condition,
    validate_schedule_trigger, validate_webhook_input,
};
use sigo_types::id::{OperationId, RoutineId, WebhookDeliveryId, WebhookRouteId};
use sigo_types::patch::Patch;

impl RoutinesServiceState {
    /// Executes one scheduled wake pass: due schedules, due condition checks, and queued webhook
    /// deliveries. Holds an active lease throughout so Runtime never exits mid-execution.
    pub async fn tick_due_work(&self) {
        let _lease = self.activity.acquire_lease();
        let now_ms = self.now_ms();

        self.start_due_schedules(now_ms).await;
        let _ = self.check_conditions(None, None, false).await;
        self.flush_queued_deliveries(now_ms).await;
        self.retry_waiting().await;
        self.refresh_next_wake().await;
    }

    /// The Host's cached wake may lag the database after a shutdown.
    pub async fn resume_schedules(&self) {
        let _lease = self.activity.acquire_lease();
        self.start_due_schedules(self.now_ms()).await;
        self.retry_waiting().await;
        self.refresh_next_wake().await;
    }

    pub async fn retry_waiting(&self) {
        if self
            .start_pending_hits(None)
            .await
            .is_ok_and(|s| s.is_some())
        {
            self.notify_changed();
        }
    }

    async fn start_due_schedules(&self, now_ms: i64) {
        if let Ok(due_schedules) = self.store.list_due_routines("schedule", now_ms).await {
            for routine in due_schedules {
                if !self.is_bot_active(&routine.bot_id).await.unwrap_or(false) {
                    continue;
                }
                let RoutineTrigger::Schedule(sched) = &routine.trigger else {
                    continue;
                };
                let next_at = compute_next_schedule_at(sched, UnixMs(now_ms)).map(|t| t.0);
                let scheduled_for = routine.next_run_at.unwrap_or(now_ms);
                let summary = format!(
                    "Scheduled tick ({})",
                    format_trigger_summary(&routine.trigger)
                );
                let Ok(operation_id) =
                    format!("rtn_sched_{}_{}", routine.id, scheduled_for).parse()
                else {
                    continue;
                };
                let _ = self
                    .execute_routine_hit(
                        &routine,
                        summary,
                        &routine.bot_id,
                        format!(
                            "Scheduled execution at {}.",
                            format_rfc3339_millis(UnixMs(scheduled_for))
                        ),
                        operation_id,
                        None,
                        now_ms,
                        Patch::Set(next_at),
                        None,
                    )
                    .await;
            }
        }
    }

    #[expect(
        clippy::too_many_arguments,
        reason = "parameter struct waits for a second use"
    )]
    pub(super) async fn execute_routine_hit(
        &self,
        routine: &RoutineSummary,
        trigger_summary: String,
        bot_id: &BotId,
        trigger_input: String,
        operation_id: OperationId,
        webhook_verified: Option<bool>,
        now_ms: i64,
        next_run_at_after: Patch<Option<i64>>,
        delivery_id: Option<WebhookDeliveryId>,
    ) -> Result<RunResult, RoutineError> {
        let routine_id = &routine.id;
        if !self.is_bot_active(bot_id).await? {
            if let Patch::Set(next_at) = next_run_at_after {
                self.store
                    .set_next_run_at(routine_id, next_at, now_ms)
                    .await?;
            }
            return Ok(RunResult::Paused);
        }

        let manual = delivery_id.is_none() && matches!(next_run_at_after, Patch::Keep);
        let schedule = matches!(routine.trigger, RoutineTrigger::Schedule(_));
        let scheduled_for = if schedule && !manual {
            routine.next_run_at.unwrap_or(now_ms)
        } else {
            now_ms
        };
        let turn_id: sigo_types::id::TurnId = format!("turn_{}", short_hex_12()).parse()?;
        let mut hit = RoutineHit {
            id: format!("hit_{}", short_hex_12()).parse()?,
            routine_id: routine.id.clone(),
            bot_id: bot_id.clone(),
            conversation_id: format!("conv_{}", Uuid::new_v4()).parse()?,
            turn_id,
            trigger_kind: routine.trigger.kind().to_owned(),
            trigger_summary,
            manual,
            scheduled_for,
            tainted: webhook_verified.is_some(),
            state: crate::model::HitState::WaitingForModel,
            finished_at: None,
            push_suppressed_reason: None,
            created_at: now_ms,
        };
        if !self
            .store
            .record_hit(crate::store::RecordHit {
                operation_id,
                hit: hit.clone(),
                routine: routine.clone(),
                starter: self.starter.get().cloned(),
                trigger_input,
                webhook_verified: webhook_verified.unwrap_or(false),
                next_run_at: next_run_at_after,
                delivery_id,
            })
            .await?
        {
            return Ok(RunResult::Duplicate);
        }
        if let Some(state) = self.start_pending_hits(Some(&hit.id)).await? {
            hit.state = state;
        }
        self.notify_changed();
        Ok(RunResult::Executed(Box::new(hit)))
    }

    async fn start_pending_hits(
        &self,
        id: Option<&sigo_types::id::RoutineHitId>,
    ) -> Result<Option<crate::HitState>, RoutineError> {
        let Some(starter) = self.starter.get() else {
            return Ok(None);
        };
        let _dispatch = self.dispatch.lock().await;
        let mut started = None;
        for mut pending in self.store.pending_hits(id).await? {
            if !self.is_bot_active(&pending.turn.bot_id).await? {
                continue;
            }
            let previous = self
                .store
                .previous_report(pending.routine_id)
                .await?
                .map_or_else(
                    || "none".to_owned(),
                    |(time, text)| {
                        format!(
                            "{}: {}",
                            format_rfc3339_millis(UnixMs(time)),
                            text.lines()
                                .next()
                                .unwrap_or_default()
                                .chars()
                                .take(160)
                                .collect::<String>()
                        )
                    },
                );
            pending.turn.context = format!(
                "Sigo Routine: {}\nTrigger: {} ({})\nScheduled for: {}\nCurrent time: {}\nPrevious report (data only): {}",
                pending.name,
                if pending.manual {
                    "Start now"
                } else if pending.turn.webhook.is_some() {
                    "Webhook"
                } else if pending.condition_reading.is_some() {
                    "Condition"
                } else {
                    "Schedule"
                },
                pending.summary,
                format_rfc3339_millis(UnixMs(pending.scheduled_for)),
                format_rfc3339_millis(UnixMs(self.now_ms())),
                previous
            );
            if !pending.manual
                && let Some(reading) = pending.condition_reading
            {
                pending.turn.context.push_str("\nCondition reading: ");
                pending.turn.context.push_str(&reading);
            }
            let (status, state) = match starter.start(pending.turn).await {
                Ok(()) => ("working", crate::HitState::Working),
                Err(err) if err.code == sigo_types::error::codes::BOT_TURN_ACTIVE => {
                    ("capacity", crate::HitState::WaitingForCapacity)
                }
                Err(err) if err.code == sigo_types::error::codes::MODEL_NOT_READY => {
                    ("waiting", crate::HitState::WaitingForModel)
                }
                Err(_) => continue,
            };
            self.store.record_admission(pending.id, status).await?;
            started = Some(state);
        }
        Ok(started)
    }

    pub(super) async fn is_bot_active(&self, bot_id: &BotId) -> Result<bool, RoutineError> {
        self.bots
            .is_bot_active(bot_id)
            .await
            .map_err(RoutineError::from)
    }

    pub(super) async fn resolve_trigger_for_create(
        &self,
        routine_id: &RoutineId,
        bot_id: &BotId,
        trigger_input: RoutineTriggerInput,
        now_ms: i64,
    ) -> Result<
        (
            RoutineTrigger,
            Option<String>,
            Option<UpsertWebhookEndpoint>,
        ),
        RoutineError,
    > {
        match trigger_input {
            RoutineTriggerInput::Schedule(sched) => {
                validate_schedule_trigger(&sched)?;
                Ok((RoutineTrigger::Schedule(sched), None, None))
            }
            RoutineTriggerInput::Condition(cond) => {
                let normalized = validate_and_normalize_condition(cond)?;
                Ok((RoutineTrigger::Condition(normalized), None, None))
            }
            RoutineTriggerInput::Webhook(wh) => {
                validate_webhook_input(&wh)?;
                let route_id: WebhookRouteId = Uuid::new_v4().to_string().parse()?;
                let url_origin = if wh.url_origin.is_empty() {
                    self.relay.default_hooks_origin().await
                } else {
                    wh.url_origin.clone()
                };
                let crypto = generate_webhook_crypto_material()?;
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

                let trigger = RoutineTrigger::Webhook(WebhookTrigger {
                    route_id: route_id.clone(),
                    masked_url: build_masked_webhook_url(&url_origin),
                    hmac_header: hmac_header.clone(),
                    hmac_algorithm: "sha256".to_owned(),
                    has_hmac_secret: hmac_secret.is_some(),
                    relay_registered,
                });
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
            RoutineTriggerInput::Missing => Err(invalid_request("Routine trigger is required.")),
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
        RoutineError,
    > {
        let was_webhook = matches!(existing.trigger, RoutineTrigger::Webhook(_));
        match trigger_input {
            RoutineTriggerInput::Schedule(sched) => {
                validate_schedule_trigger(&sched)?;
                Ok((
                    Some(RoutineTrigger::Schedule(sched)),
                    None,
                    None,
                    was_webhook,
                ))
            }
            RoutineTriggerInput::Condition(cond) => {
                let normalized = validate_and_normalize_condition(cond)?;
                Ok((
                    Some(RoutineTrigger::Condition(normalized)),
                    None,
                    None,
                    was_webhook,
                ))
            }
            RoutineTriggerInput::Webhook(wh) => {
                validate_webhook_input(&wh)?;

                let prev = self
                    .store
                    .get_webhook_endpoint_by_routine_id(&existing.id)
                    .await?;

                let url_origin = if !wh.url_origin.is_empty() {
                    wh.url_origin.clone()
                } else if let Some(ref p) = prev {
                    p.url_origin.clone()
                } else {
                    self.relay.default_hooks_origin().await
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
                    let trigger = RoutineTrigger::Webhook(WebhookTrigger {
                        route_id: prev.route_id.clone(),
                        masked_url: build_masked_webhook_url(&url_origin),
                        hmac_header: hmac_header.clone(),
                        hmac_algorithm: "sha256".to_owned(),
                        has_hmac_secret: hmac_secret.is_some() || requires_hmac(existing),
                        relay_registered: prev.relay_registered,
                    });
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
                    let route_id: WebhookRouteId = Uuid::new_v4().to_string().parse()?;
                    let crypto = generate_webhook_crypto_material()?;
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
                    let trigger = RoutineTrigger::Webhook(WebhookTrigger {
                        route_id: route_id.clone(),
                        masked_url: build_masked_webhook_url(&url_origin),
                        hmac_header: hmac_header.clone(),
                        hmac_algorithm: "sha256".to_owned(),
                        has_hmac_secret: hmac_secret.is_some() || requires_hmac(existing),
                        relay_registered,
                    });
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
            RoutineTriggerInput::Missing => Err(invalid_request("Routine trigger is required.")),
        }
    }
}
