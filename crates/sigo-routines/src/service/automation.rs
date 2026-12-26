mod arguments;

use arguments::{Create, Delete, ModelSlot, Update, validate_fields};
use sigo_types::id::{BotId, DecisionCardId, RoutineProposalId};
use sigo_types::tool_args::ToolArgumentError;

use super::{
    AutomationError, CreateRoutineRequest, DEFAULT_ROUTINE_COOLDOWN_MS, DeleteRoutineRequest,
    InsertRoutineProposal, RoutineSummary, RoutinesServiceState, TriggerOneof,
    UpdateRoutineRequest, codes, format_trigger_summary, short_hex_12,
};

// Match the deployed sorted-key encoding even when another crate enables preserve_order.
fn proposal_bytes(mut value: serde_json::Value) -> String {
    value.sort_all_objects();
    value.to_string()
}

impl RoutinesServiceState {
    pub async fn propose_create_from_tool<F>(
        &self,
        bot_id: &BotId,
        args: &serde_json::Value,
        open_card: F,
    ) -> Result<(RoutineProposalId, Option<DecisionCardId>), AutomationError>
    where
        F: for<'a> FnOnce(
            &'a RoutineProposalId,
            &'a serde_json::Value,
        )
            -> sigo_types::BoxFuture<'a, Result<DecisionCardId, AutomationError>>,
    {
        let input: Create = ToolArgumentError::decode(args)?;
        validate_fields(
            Some(&input.name),
            Some(&input.instructions),
            input.cooldown_ms,
        )?;
        let name = input.name.trim();
        let instructions = input.instructions.trim();
        let (trigger_kind, trigger_summary, _) = input.trigger.into_input()?;
        let model_slot = input.model_slot.unwrap_or(ModelSlot::RoutineCheap).as_str();
        let cooldown_ms = input.cooldown_ms.unwrap_or(DEFAULT_ROUTINE_COOLDOWN_MS);
        let enabled = input.enabled.unwrap_or(true);

        let now_ms = self.now_ms();
        let proposal_id: RoutineProposalId = format!("rprop_{}", short_hex_12())
            .parse()
            .map_err(|_| AutomationError::Invalid("Invalid proposal ID."))?;
        let mut stored_input = args.clone();
        if let Some(obj) = stored_input.as_object_mut() {
            obj.insert(
                "botId".to_owned(),
                serde_json::Value::String(bot_id.to_string()),
            );
        }
        let proposal_json = proposal_bytes(serde_json::json!({
            "action": "create",
            "input": stored_input,
        }));

        self.store
            .insert_proposal(InsertRoutineProposal {
                id: proposal_id.clone(),
                bot_id: bot_id.clone(),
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
    ) -> Result<(RoutineProposalId, Option<DecisionCardId>), AutomationError>
    where
        F: for<'a> FnOnce(
            &'a RoutineProposalId,
            &'a serde_json::Value,
        )
            -> sigo_types::BoxFuture<'a, Result<DecisionCardId, AutomationError>>,
    {
        let input: Update = ToolArgumentError::decode(args)?;
        validate_fields(
            input.name.as_deref(),
            input.instructions.as_deref(),
            input.cooldown_ms,
        )?;
        let existing = self
            .store
            .get_routine(&input.routine_id)
            .await?
            .ok_or_else(|| AutomationError::RoutineNotFound(input.routine_id.to_string()))?;
        let expected_version = input
            .expected_version
            .filter(|&version| version > 0)
            .unwrap_or(existing.version);
        let name = input
            .name
            .as_deref()
            .map_or(existing.name.as_str(), str::trim);
        let instructions = input
            .instructions
            .as_deref()
            .map_or(existing.instructions.as_str(), str::trim);
        let (trigger_kind, trigger_summary) = if let Some(trigger) = input.trigger {
            let (kind, summary, _) = trigger.into_input()?;
            (kind.to_owned(), summary)
        } else {
            let kind = routine_trigger_kind(&existing);
            let summary = existing
                .trigger
                .as_ref()
                .map_or_else(|| kind.to_owned(), format_trigger_summary);
            (kind.to_owned(), summary)
        };
        let model_slot = input
            .model_slot
            .map_or(existing.model_slot.as_str(), |slot| slot.as_str());
        let cooldown_ms = input.cooldown_ms.unwrap_or(existing.cooldown_ms);
        let enabled = input.enabled.unwrap_or(existing.enabled);

        let now_ms = self.now_ms();
        let proposal_id: RoutineProposalId = format!("rprop_{}", short_hex_12())
            .parse()
            .map_err(|_| AutomationError::Invalid("Invalid proposal ID."))?;
        let mut stored_input = args.clone();
        if let Some(obj) = stored_input.as_object_mut() {
            obj.insert(
                "expectedVersion".to_owned(),
                serde_json::Value::from(expected_version),
            );
        }
        let proposal_json = proposal_bytes(serde_json::json!({
            "action": "update",
            "input": stored_input,
        }));

        self.store
            .insert_proposal(InsertRoutineProposal {
                id: proposal_id.clone(),
                bot_id: existing
                    .bot_id
                    .parse()
                    .map_err(|_| AutomationError::Invalid("Invalid Bot ID."))?,
                card_id: None,
                action: "update".to_owned(),
                target_routine_id: Some(input.routine_id.clone()),
                expected_version: Some(expected_version),
                proposal_json,
                now_ms,
            })
            .await?;

        let payload = build_automation_setting_payload(
            &proposal_id,
            "update",
            Some(&input.routine_id),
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
    ) -> Result<(RoutineProposalId, Option<DecisionCardId>), AutomationError>
    where
        F: for<'a> FnOnce(
            &'a RoutineProposalId,
            &'a serde_json::Value,
        )
            -> sigo_types::BoxFuture<'a, Result<DecisionCardId, AutomationError>>,
    {
        let input: Delete = ToolArgumentError::decode(args)?;
        let existing = self
            .store
            .get_routine(&input.routine_id)
            .await?
            .ok_or_else(|| AutomationError::RoutineNotFound(input.routine_id.to_string()))?;
        let expected_version = input
            .expected_version
            .filter(|&version| version > 0)
            .unwrap_or(existing.version);
        let kind = routine_trigger_kind(&existing);
        let trigger_summary = existing
            .trigger
            .as_ref()
            .map_or_else(|| kind.to_owned(), format_trigger_summary);

        let now_ms = self.now_ms();
        let proposal_id: RoutineProposalId = format!("rprop_{}", short_hex_12())
            .parse()
            .map_err(|_| AutomationError::Invalid("Invalid proposal ID."))?;
        let proposal_json = proposal_bytes(serde_json::json!({
            "action": "delete",
            "routineId": existing.id,
            "expectedVersion": expected_version,
        }));

        self.store
            .insert_proposal(InsertRoutineProposal {
                id: proposal_id.clone(),
                bot_id: existing
                    .bot_id
                    .parse()
                    .map_err(|_| AutomationError::Invalid("Invalid Bot ID."))?,
                card_id: None,
                action: "delete".to_owned(),
                target_routine_id: Some(input.routine_id.clone()),
                expected_version: Some(expected_version),
                proposal_json,
                now_ms,
            })
            .await?;

        let payload = build_automation_setting_payload(
            &proposal_id,
            "delete",
            Some(&input.routine_id),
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

    pub async fn apply_proposal_by_card_id(
        &self,
        card_id: &DecisionCardId,
    ) -> Result<(), AutomationError> {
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
        let parsed: StoredProposal = serde_json::from_str(&proposal.proposal_json)
            .map_err(|_| AutomationError::Invalid("Invalid automation proposal."))?;
        match parsed {
            StoredProposal::Create { input } => {
                let req = input
                    .args
                    .into_request(input.bot_id.unwrap_or(proposal.bot_id))?;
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
                        card_id.clone(),
                        created.one_time_webhook_url,
                        routine
                            .id
                            .parse()
                            .map_err(|_| AutomationError::Invalid("Invalid Routine ID."))?,
                    );
                }
                Ok(())
            }
            StoredProposal::Update { input } => {
                let req = input.into_request()?;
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
            StoredProposal::Delete {
                routine_id,
                expected_version,
            } => {
                let req = DeleteRoutineRequest {
                    routine_id: routine_id.into_inner(),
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
        }
    }

    pub async fn reject_proposal_by_card_id(&self, card_id: &DecisionCardId) {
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
    proposal_id: &RoutineProposalId,
    action: &str,
    routine_id: Option<&sigo_types::id::RoutineId>,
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
        serde_json::Value::String(proposal_id.to_string()),
    );
    details.insert(
        "action".to_owned(),
        serde_json::Value::String(action.to_owned()),
    );
    if let Some(rid) = routine_id {
        details.insert(
            "routineId".to_owned(),
            serde_json::Value::String(rid.to_string()),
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

// On disk, create includes the trusted Bot ID inside input. Delete stores the
// target and version at the top level. Keep the original wire shapes.
#[derive(serde::Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum StoredProposal {
    Create {
        input: StoredCreate,
    },
    Update {
        input: Update,
    },
    Delete {
        routine_id: sigo_types::id::RoutineId,
        expected_version: u32,
    },
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredCreate {
    bot_id: Option<BotId>,
    #[serde(flatten)]
    args: Create,
}

impl Create {
    fn into_request(self, bot_id: BotId) -> Result<CreateRoutineRequest, AutomationError> {
        Ok(CreateRoutineRequest {
            bot_id: bot_id.into_inner(),
            name: self.name,
            instructions: self.instructions,
            trigger: Some(self.trigger.into_input()?.2),
            model_slot: self
                .model_slot
                .unwrap_or(ModelSlot::RoutineCheap)
                .as_str()
                .to_owned(),
            cooldown_ms: self.cooldown_ms.unwrap_or(DEFAULT_ROUTINE_COOLDOWN_MS),
            has_cooldown_ms: self.cooldown_ms.is_some(),
            enabled: self.enabled.unwrap_or(true),
            has_enabled: self.enabled.is_some(),
        })
    }
}

impl Update {
    fn into_request(self) -> Result<UpdateRoutineRequest, AutomationError> {
        let expected_version = self.expected_version.unwrap_or_default();
        Ok(UpdateRoutineRequest {
            routine_id: self.routine_id.into_inner(),
            has_expected_version: expected_version > 0,
            expected_version,
            has_name: self.name.is_some(),
            name: self.name.unwrap_or_default(),
            has_instructions: self.instructions.is_some(),
            instructions: self.instructions.unwrap_or_default(),
            trigger: self
                .trigger
                .map(|trigger| trigger.into_input().map(|(_, _, input)| input))
                .transpose()?,
            has_model_slot: self.model_slot.is_some(),
            model_slot: self
                .model_slot
                .map_or_else(String::new, |slot| slot.as_str().to_owned()),
            has_cooldown_ms: self.cooldown_ms.is_some(),
            cooldown_ms: self.cooldown_ms.unwrap_or_default(),
            has_enabled: self.enabled.is_some(),
            enabled: self.enabled.unwrap_or(true),
            rotate_webhook_token: self.rotate_webhook_token.unwrap_or_default(),
        })
    }
}

pub fn routine_trigger_kind(routine: &RoutineSummary) -> &'static str {
    match routine.trigger.as_ref().and_then(|t| t.trigger.as_ref()) {
        Some(TriggerOneof::Condition(_)) => "condition",
        Some(TriggerOneof::Webhook(_)) => "webhook",
        Some(TriggerOneof::Schedule(_)) | None => "schedule",
    }
}
