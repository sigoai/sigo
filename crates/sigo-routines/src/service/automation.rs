use super::{
    AutomationError, ConditionSource, ConditionTrigger, CreateRoutineRequest,
    DEFAULT_CONDITION_POLL_INTERVAL_MS, DEFAULT_ROUTINE_COOLDOWN_MS, DeleteRoutineRequest,
    InsertRoutineProposal, MAX_ROUTINE_COOLDOWN_MS, MAX_ROUTINE_INSTRUCTIONS_CHARS,
    MAX_ROUTINE_NAME_CHARS, RoutineSummary, RoutineTrigger, RoutineTriggerInput,
    RoutinesServiceState, ScheduleTrigger, TriggerInputOneof, TriggerOneof, UpdateRoutineRequest,
    WebhookTriggerInput, codes, format_trigger_summary, short_hex_12, validate_schedule_trigger,
};

impl RoutinesServiceState {
    pub async fn propose_create_from_tool<F>(
        &self,
        bot_id: &str,
        args: &serde_json::Value,
        open_card: F,
    ) -> Result<(String, Option<String>), AutomationError>
    where
        F: for<'a> FnOnce(
            &'a str,
            &'a serde_json::Value,
        ) -> sigo_types::BoxFuture<'a, Result<String, AutomationError>>,
    {
        let name = args
            .get("name")
            .and_then(serde_json::Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty() && s.chars().count() <= MAX_ROUTINE_NAME_CHARS)
            .ok_or_else(|| AutomationError::Invalid("Routine name is required."))?;
        let instructions = args
            .get("instructions")
            .and_then(serde_json::Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty() && s.chars().count() <= MAX_ROUTINE_INSTRUCTIONS_CHARS)
            .ok_or_else(|| AutomationError::Invalid("Routine instructions are required."))?;
        let trigger_val = args
            .get("trigger")
            .ok_or_else(|| AutomationError::Invalid("Routine trigger is required."))?;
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

        let now_ms = self.now_ms();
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
            .await?;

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
        let card_id = open_card(&proposal_id, &payload).await?;
        self.store
            .attach_proposal_card_id(&proposal_id, &card_id)
            .await?;
        Ok((proposal_id, Some(card_id)))
    }

    pub async fn propose_update_from_tool<F>(
        &self,
        args: &serde_json::Value,
        open_card: F,
    ) -> Result<(String, Option<String>), AutomationError>
    where
        F: for<'a> FnOnce(
            &'a str,
            &'a serde_json::Value,
        ) -> sigo_types::BoxFuture<'a, Result<String, AutomationError>>,
    {
        let routine_id = args
            .get("routineId")
            .and_then(serde_json::Value::as_str)
            .ok_or_else(|| AutomationError::Invalid("routineId is required."))?;
        let existing = self
            .store
            .get_routine(routine_id)
            .await?
            .ok_or_else(|| AutomationError::RoutineNotFound(routine_id.to_owned()))?;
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
                .map_or_else(|| kind.to_owned(), format_trigger_summary);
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

        let now_ms = self.now_ms();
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
            .await?;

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
        let card_id = open_card(&proposal_id, &payload).await?;
        self.store
            .attach_proposal_card_id(&proposal_id, &card_id)
            .await?;
        Ok((proposal_id, Some(card_id)))
    }

    pub async fn propose_delete_from_tool<F>(
        &self,
        args: &serde_json::Value,
        open_card: F,
    ) -> Result<(String, Option<String>), AutomationError>
    where
        F: for<'a> FnOnce(
            &'a str,
            &'a serde_json::Value,
        ) -> sigo_types::BoxFuture<'a, Result<String, AutomationError>>,
    {
        let routine_id = args
            .get("routineId")
            .and_then(serde_json::Value::as_str)
            .ok_or_else(|| AutomationError::Invalid("routineId is required."))?;
        let existing = self
            .store
            .get_routine(routine_id)
            .await?
            .ok_or_else(|| AutomationError::RoutineNotFound(routine_id.to_owned()))?;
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
            .map_or_else(|| kind.to_owned(), format_trigger_summary);

        let now_ms = self.now_ms();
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
            .await?;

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
        let card_id = open_card(&proposal_id, &payload).await?;
        self.store
            .attach_proposal_card_id(&proposal_id, &card_id)
            .await?;
        Ok((proposal_id, Some(card_id)))
    }

    pub async fn apply_proposal_by_card_id(&self, card_id: &str) -> Result<(), AutomationError> {
        let now_ms = self.now_ms();

        let proposal = self.store.get_proposal_by_card_id(card_id).await?;
        let Some(proposal) = proposal else {
            return Ok(());
        };
        if proposal.status != "pending" {
            return Err(AutomationError::Stale(
                proposal.stale_reason.unwrap_or_else(|| {
                    "Stale request · already changed in Bot settings".to_owned()
                }),
            ));
        }
        let parsed: serde_json::Value = serde_json::from_str(&proposal.proposal_json)
            .map_err(|_| AutomationError::Invalid("Invalid automation proposal."))?;
        let action = parsed
            .get("action")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("");
        match action {
            "create" => {
                let input = parsed
                    .get("input")
                    .ok_or_else(|| AutomationError::Invalid("Invalid automation proposal."))?;
                let req = build_create_routine_request_from_json(&proposal.bot_id, input)?;
                let created = self
                    .create_routine(req)
                    .await
                    .map_err(AutomationError::Rejected)?;
                let _ = self
                    .store
                    .settle_proposal(&proposal.id, "applied", now_ms, None)
                    .await;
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
                    .ok_or_else(|| AutomationError::Invalid("Invalid automation proposal."))?;
                let req = build_update_routine_request_from_json(input)?;
                match self.update_routine(req).await {
                    Ok(_) => {
                        let _ = self
                            .store
                            .settle_proposal(&proposal.id, "applied", now_ms, None)
                            .await;
                        Ok(())
                    }
                    Err(trailer)
                        if trailer.domain_code == codes::VERSION_CONFLICT
                            || trailer.domain_code == codes::ROUTINE_NOT_FOUND =>
                    {
                        let reason = "Stale request · already changed in Bot settings";
                        let _ = self
                            .store
                            .settle_proposal(&proposal.id, "stale", now_ms, Some(reason))
                            .await;
                        Err(AutomationError::Stale(reason.to_owned()))
                    }
                    Err(trailer) => Err(AutomationError::Rejected(trailer)),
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
                match self.delete_routine(req).await {
                    Ok(_) => {
                        let _ = self
                            .store
                            .settle_proposal(&proposal.id, "applied", now_ms, None)
                            .await;
                        Ok(())
                    }
                    Err(trailer)
                        if trailer.domain_code == codes::VERSION_CONFLICT
                            || trailer.domain_code == codes::ROUTINE_NOT_FOUND =>
                    {
                        let reason = "Stale request · already changed in Bot settings";
                        let _ = self
                            .store
                            .settle_proposal(&proposal.id, "stale", now_ms, Some(reason))
                            .await;
                        Err(AutomationError::Stale(reason.to_owned()))
                    }
                    Err(trailer) => Err(AutomationError::Rejected(trailer)),
                }
            }
            _ => Err(AutomationError::Invalid("Invalid automation proposal.")),
        }
    }

    pub async fn reject_proposal_by_card_id(&self, card_id: &str) {
        if let Ok(Some(proposal)) = self.store.get_proposal_by_card_id(card_id).await
            && proposal.status == "pending"
        {
            let _ = self
                .store
                .settle_proposal(&proposal.id, "rejected", self.now_ms(), None)
                .await;
        }
    }
}

#[expect(
    clippy::too_many_arguments,
    reason = "parameter struct waits for a second use"
)]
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
) -> Result<(&'static str, String, RoutineTriggerInput), AutomationError> {
    let kind = value
        .get("kind")
        .and_then(serde_json::Value::as_str)
        .ok_or_else(|| AutomationError::Invalid("trigger.kind is required."))?;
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
            let summary = if hmac_header.is_empty() {
                "Inbound webhook".to_owned()
            } else {
                format!("Webhook ({hmac_header})")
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
                .ok_or_else(|| AutomationError::Invalid("condition trigger source is required."))?;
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
                    .map(ToString::to_string)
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
        other => Err(AutomationError::UnsupportedTrigger(other.to_owned())),
    }
}

fn build_create_routine_request_from_json(
    bot_id: &str,
    input: &serde_json::Value,
) -> Result<CreateRoutineRequest, AutomationError> {
    let trigger_val = input
        .get("trigger")
        .ok_or_else(|| AutomationError::Invalid("Routine trigger is required."))?;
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
) -> Result<UpdateRoutineRequest, AutomationError> {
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

pub fn routine_trigger_kind(routine: &RoutineSummary) -> &'static str {
    match routine.trigger.as_ref().and_then(|t| t.trigger.as_ref()) {
        Some(TriggerOneof::Condition(_)) => "condition",
        Some(TriggerOneof::Webhook(_)) => "webhook",
        Some(TriggerOneof::Schedule(_)) | None => "schedule",
    }
}
