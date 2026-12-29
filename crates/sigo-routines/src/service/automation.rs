mod arguments;

use arguments::{Create, Delete, Update, validate_fields};
use sigo_types::id::{BotId, DecisionCardId, RoutineProposalId};
use sigo_types::tool_args::ToolArgumentError;

use super::{
    AutomationError, CreateRoutine, DEFAULT_ROUTINE_COOLDOWN_MS, InsertRoutineProposal,
    RoutineError, RoutineSummary, RoutinesServiceState, UpdateRoutine, format_trigger_summary,
    short_hex_12,
};

// Match the deployed sorted-key encoding even when another crate enables preserve_order.
fn proposal_bytes(mut value: serde_json::Value) -> String {
    value.sort_all_objects();
    value.to_string()
}

impl super::RoutineTrigger {
    /// Use the same validation and defaults as a standalone Routine proposal.
    pub fn from_bot_proposal(value: &serde_json::Value) -> Result<Self, ToolArgumentError> {
        use super::{RoutineTriggerInput, validate_and_normalize_condition};
        let trigger: arguments::Trigger = ToolArgumentError::decode(value)?;
        if matches!(trigger, arguments::Trigger::Webhook { .. }) {
            return Err(ToolArgumentError::new(
                "start.trigger",
                "propose a Webhook in the new Bot's conversation",
            ));
        }
        match trigger.into_input()?.2 {
            RoutineTriggerInput::Schedule(mut schedule) => {
                if schedule.schedule_kind == "interval" {
                    if !schedule.cron.is_empty() {
                        return Err(ToolArgumentError::new(
                            "trigger.cron",
                            "choose one schedule",
                        ));
                    }
                    schedule.timezone.clear();
                } else {
                    if schedule.interval_ms.is_some() || schedule.timezone != "UTC" {
                        return Err(ToolArgumentError::new(
                            "trigger",
                            "use a UTC cron without an interval",
                        ));
                    }
                    schedule.cron = schedule.cron.trim().to_owned();
                    if super::compute_next_schedule_at(&schedule, super::UnixMs(0)).is_none() {
                        return Err(ToolArgumentError::new(
                            "trigger.cron",
                            "choose a date that occurs",
                        ));
                    }
                }
                Ok(Self::Schedule(schedule))
            }
            RoutineTriggerInput::Condition(condition) => {
                validate_and_normalize_condition(condition)
                    .map(Self::Condition)
                    .map_err(|_| ToolArgumentError::new("trigger", "check the condition settings"))
            }
            RoutineTriggerInput::Webhook(_) | RoutineTriggerInput::Missing => Err(
                ToolArgumentError::new("start.trigger", "choose a Schedule or Condition"),
            ),
        }
    }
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
            let summary = format_trigger_summary(&existing.trigger);
            (kind.to_owned(), summary)
        };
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
                bot_id: existing.bot_id.clone(),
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
        let trigger_summary = format_trigger_summary(&existing.trigger);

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
                bot_id: existing.bot_id.clone(),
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
            .map_err(AutomationError::InvalidProposal)?;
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
                if let Some(url) = created.one_time_webhook_url {
                    self.register_pending_proposal_url(card_id.clone(), url, created.routine.id);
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
                    Err(RoutineError::VersionConflict | RoutineError::NotFound) => {
                        let reason = "Stale request · already changed in Bot settings";
                        let _ = self
                            .store
                            .settle_proposal(&proposal.id, "stale", now_ms, Some(reason))
                            .await;
                        Err(AutomationError::Stale(reason.to_owned()))
                    }
                    Err(err) => Err(AutomationError::Rejected(err)),
                }
            }
            StoredProposal::Delete {
                routine_id,
                expected_version,
            } => {
                let version = (expected_version > 0).then_some(expected_version);
                match self.delete_routine(&routine_id, version).await {
                    Ok(()) => {
                        let _ = self
                            .store
                            .settle_proposal(&proposal.id, "applied", now_ms, None)
                            .await;
                        Ok(())
                    }
                    Err(RoutineError::VersionConflict | RoutineError::NotFound) => {
                        let reason = "Stale request · already changed in Bot settings";
                        let _ = self
                            .store
                            .settle_proposal(&proposal.id, "stale", now_ms, Some(reason))
                            .await;
                        Err(AutomationError::Stale(reason.to_owned()))
                    }
                    Err(err) => Err(AutomationError::Rejected(err)),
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
    fn into_request(self, bot_id: BotId) -> Result<CreateRoutine, AutomationError> {
        Ok(CreateRoutine {
            bot_id,
            name: self.name,
            instructions: self.instructions,
            trigger: self.trigger.into_input()?.2,
            cooldown_ms: self.cooldown_ms.unwrap_or(DEFAULT_ROUTINE_COOLDOWN_MS),
            enabled: self.enabled.unwrap_or(true),
        })
    }
}

impl Update {
    fn into_request(self) -> Result<UpdateRoutine, AutomationError> {
        let expected_version = self.expected_version.unwrap_or_default();
        Ok(UpdateRoutine {
            routine_id: self.routine_id,
            expected_version: (expected_version > 0).then_some(expected_version),
            name: self.name,
            instructions: self.instructions,
            trigger: self
                .trigger
                .map(|trigger| trigger.into_input().map(|(_, _, input)| input))
                .transpose()?,
            cooldown_ms: self.cooldown_ms,
            enabled: self.enabled,
            rotate_webhook_token: self.rotate_webhook_token.unwrap_or_default(),
        })
    }
}

pub fn routine_trigger_kind(routine: &RoutineSummary) -> &'static str {
    routine.trigger.kind()
}
