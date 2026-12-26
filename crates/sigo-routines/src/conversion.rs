//! Protobuf projections for the Routines RPC adapter.

use sigo_protocol::routines::v1 as wire;
use sigo_types::id::{ConnectionId, RoutineId, TurnId};

use crate::model::{
    ConditionCheck, ConditionInput, ConditionSource, ConditionStateSnapshot, CreateRoutine,
    RoutineOutputRecord, RoutineSummary, RoutineTrigger, RoutineTriggerInput, RunResult,
    ScheduleTrigger, UpdateRoutine, WebhookReceipt, WebhookTriggerInput,
};
use crate::{DEFAULT_ROUTINE_COOLDOWN_MS, RoutineError};

impl From<wire::ScheduleTrigger> for ScheduleTrigger {
    fn from(input: wire::ScheduleTrigger) -> Self {
        Self {
            schedule_kind: input.schedule_kind,
            interval_ms: input.has_interval_ms.then_some(input.interval_ms),
            cron: input.cron,
            timezone: input.timezone,
        }
    }
}

impl From<wire::RoutineTriggerInput> for RoutineTriggerInput {
    fn from(input: wire::RoutineTriggerInput) -> Self {
        use wire::routine_trigger_input::Trigger;
        match input.trigger {
            Some(Trigger::Schedule(schedule)) => Self::Schedule(schedule.into()),
            Some(Trigger::Webhook(webhook)) => Self::Webhook(WebhookTriggerInput {
                hmac_header: webhook.hmac_header,
                hmac_secret: webhook.hmac_secret,
                hmac_algorithm: webhook.hmac_algorithm,
                url_origin: webhook.url_origin,
            }),
            Some(Trigger::Condition(condition)) => Self::Condition(ConditionInput {
                source: condition.source.map_or(
                    Err(RoutineError::Invalid("Condition source is required.")),
                    condition_source,
                ),
                operator: condition.operator,
                threshold: condition.has_threshold.then_some(condition.threshold),
                rearm_threshold: condition
                    .has_rearm_threshold
                    .then_some(condition.rearm_threshold),
                poll_interval_ms: condition.poll_interval_ms,
            }),
            None => Self::Missing,
        }
    }
}

fn condition_source(source: wire::ConditionSource) -> Result<ConditionSource, RoutineError> {
    match source.source_kind.as_str() {
        "repository" => Ok(ConditionSource::Repository {
            repo_path: source.repo_path,
            metric: source.metric,
        }),
        "connector" => {
            let raw = source.connection_id.trim();
            if raw.is_empty() || raw.len() > 128 {
                return Err(RoutineError::Invalid("Invalid connector condition source."));
            }
            // Invalid formats previously failed while encoding the SQLite trigger.
            let connection_id: ConnectionId =
                raw.parse().map_err(RoutineError::InvalidConnection)?;
            Ok(ConditionSource::Connector {
                connection_id,
                tool_name: source.tool_name,
                args: serde_json::from_str(&source.args_json)
                    .unwrap_or_else(|_| serde_json::json!({})),
                metric: source.metric,
            })
        }
        _ => Err(RoutineError::Invalid("Invalid condition sourceKind.")),
    }
}

impl TryFrom<wire::CreateRoutineRequest> for CreateRoutine {
    type Error = RoutineError;

    fn try_from(input: wire::CreateRoutineRequest) -> Result<Self, Self::Error> {
        Ok(Self {
            bot_id: input
                .bot_id
                .parse()
                .map_err(|source| RoutineError::InvalidId {
                    message: "Invalid botId.",
                    source,
                })?,
            name: input.name,
            instructions: input.instructions,
            trigger: input
                .trigger
                .map_or(RoutineTriggerInput::Missing, Into::into),
            model_slot: input.model_slot,
            enabled: !input.has_enabled || input.enabled,
            cooldown_ms: if input.has_cooldown_ms {
                input.cooldown_ms
            } else {
                DEFAULT_ROUTINE_COOLDOWN_MS
            },
        })
    }
}

impl TryFrom<wire::UpdateRoutineRequest> for UpdateRoutine {
    type Error = RoutineError;

    fn try_from(input: wire::UpdateRoutineRequest) -> Result<Self, Self::Error> {
        Ok(Self {
            routine_id: input
                .routine_id
                .parse()
                .map_err(|source| RoutineError::InvalidId {
                    message: "Invalid routineId.",
                    source,
                })?,
            expected_version: input.has_expected_version.then_some(input.expected_version),
            name: input.has_name.then_some(input.name),
            instructions: input.has_instructions.then_some(input.instructions),
            trigger: input.trigger.map(Into::into),
            model_slot: input.has_model_slot.then_some(input.model_slot),
            enabled: input.has_enabled.then_some(input.enabled),
            cooldown_ms: input.has_cooldown_ms.then_some(input.cooldown_ms),
            rotate_webhook_token: input.rotate_webhook_token,
        })
    }
}

impl From<ConditionSource> for wire::ConditionSource {
    fn from(source: ConditionSource) -> Self {
        match source {
            ConditionSource::Repository { repo_path, metric } => Self {
                source_kind: "repository".to_owned(),
                repo_path,
                metric,
                ..Default::default()
            },
            ConditionSource::Connector {
                connection_id,
                tool_name,
                args,
                metric,
            } => Self {
                source_kind: "connector".to_owned(),
                connection_id: connection_id.into_inner(),
                tool_name,
                args_json: args.to_string(),
                metric,
                ..Default::default()
            },
        }
    }
}

impl From<RoutineTrigger> for wire::RoutineTrigger {
    fn from(trigger: RoutineTrigger) -> Self {
        use wire::routine_trigger::Trigger;
        let trigger = match trigger {
            RoutineTrigger::Schedule(s) => Trigger::Schedule(wire::ScheduleTrigger {
                schedule_kind: s.schedule_kind,
                has_interval_ms: s.interval_ms.is_some(),
                interval_ms: s.interval_ms.unwrap_or_default(),
                cron: s.cron,
                timezone: s.timezone,
            }),
            RoutineTrigger::Condition(c) => Trigger::Condition(wire::ConditionTrigger {
                source: Some(c.source.into()),
                operator: c.operator,
                has_threshold: c.threshold.is_some(),
                threshold: c.threshold.unwrap_or_default(),
                has_rearm_threshold: c.rearm_threshold.is_some(),
                rearm_threshold: c.rearm_threshold.unwrap_or_default(),
                poll_interval_ms: c.poll_interval_ms,
            }),
            RoutineTrigger::Webhook(w) => Trigger::Webhook(wire::WebhookTrigger {
                route_id: w.route_id.into_inner(),
                masked_url: w.masked_url,
                hmac_header: w.hmac_header.unwrap_or_default(),
                hmac_algorithm: w.hmac_algorithm,
                has_hmac_secret: w.has_hmac_secret,
                relay_registered: w.relay_registered,
            }),
        };
        Self {
            trigger: Some(trigger),
        }
    }
}

impl From<ConditionStateSnapshot> for wire::ConditionStateSnapshot {
    fn from(state: ConditionStateSnapshot) -> Self {
        Self {
            state: state.state,
            has_baseline_value: state.baseline_value.is_some(),
            baseline_value: state.baseline_value.unwrap_or_default(),
            has_last_value: state.last_value.is_some(),
            last_value: state.last_value.unwrap_or_default(),
            has_last_fingerprint: state.last_fingerprint.is_some(),
            last_fingerprint: state.last_fingerprint.unwrap_or_default(),
            has_last_checked_at: state.last_checked_at.is_some(),
            last_checked_at: state.last_checked_at.unwrap_or_default(),
            has_triggered_at: state.triggered_at.is_some(),
            triggered_at: state.triggered_at.unwrap_or_default(),
            has_rearmed_at: state.rearmed_at.is_some(),
            rearmed_at: state.rearmed_at.unwrap_or_default(),
            consecutive_errors: state.consecutive_errors,
            has_last_error: state.last_error.is_some(),
            last_error: state.last_error.unwrap_or_default(),
        }
    }
}

impl From<RoutineSummary> for wire::RoutineSummary {
    fn from(r: RoutineSummary) -> Self {
        Self {
            id: r.id.into_inner(),
            environment_id: r.environment_id.into_inner(),
            bot_id: r.bot_id.into_inner(),
            name: r.name,
            instructions: r.instructions,
            trigger: Some(r.trigger.into()),
            model_slot: r.model_slot,
            enabled: r.enabled,
            cooldown_ms: r.cooldown_ms,
            has_last_notified_at: r.last_notified_at.is_some(),
            last_notified_at: r.last_notified_at.unwrap_or_default(),
            has_last_fired_at: r.last_fired_at.is_some(),
            last_fired_at: r.last_fired_at.unwrap_or_default(),
            has_next_run_at: r.next_run_at.is_some(),
            next_run_at: r.next_run_at.unwrap_or_default(),
            version: r.version,
            condition_state: r.condition_state.map(Into::into),
            created_at: r.created_at,
            updated_at: r.updated_at,
        }
    }
}

impl From<RoutineOutputRecord> for wire::RoutineOutputRecord {
    fn from(output: RoutineOutputRecord) -> Self {
        Self {
            id: output.id.into_inner(),
            routine_id: output.routine_id.into_inner(),
            bot_id: output.bot_id.into_inner(),
            has_turn_id: output.turn_id.is_some(),
            turn_id: output.turn_id.map_or_else(String::new, TurnId::into_inner),
            trigger_kind: output.trigger_kind,
            trigger_summary: output.trigger_summary,
            output_text: output.output_text,
            model_slot: output.model_slot,
            tainted: output.tainted,
            has_push_suppressed_reason: output.push_suppressed_reason.is_some(),
            push_suppressed_reason: output.push_suppressed_reason.unwrap_or_default(),
            created_at: output.created_at,
        }
    }
}

impl From<RunResult> for wire::RunRoutineNowResponse {
    fn from(result: RunResult) -> Self {
        match result {
            RunResult::Executed(output) => Self {
                executed: true,
                turn_id: output
                    .turn_id
                    .as_ref()
                    .map_or_else(String::new, ToString::to_string),
                output: Some(output.into()),
                ..Default::default()
            },
            RunResult::Paused => Self {
                reason: "bot_paused".to_owned(),
                ..Default::default()
            },
            RunResult::Duplicate => Self {
                reason: "duplicate_operation".to_owned(),
                ..Default::default()
            },
        }
    }
}

impl From<ConditionCheck> for wire::ConditionCheckOutcome {
    fn from(check: ConditionCheck) -> Self {
        Self {
            routine_id: check.routine_id.into_inner(),
            state: check.state,
            fired: check.fired,
            rearmed: check.rearmed,
            has_value: check.value.is_some(),
            value: check.value.unwrap_or_default(),
            has_fingerprint: check.fingerprint.is_some(),
            fingerprint: check.fingerprint.unwrap_or_default(),
            error: check.error.unwrap_or_default(),
        }
    }
}

impl From<WebhookReceipt> for wire::IngestSealedWebhookResponse {
    fn from(receipt: WebhookReceipt) -> Self {
        Self {
            outcome: receipt.outcome.as_str().to_owned(),
            ack: true,
            routine_id: receipt
                .routine_id
                .map_or_else(String::new, RoutineId::into_inner),
            turn_id: receipt.turn_id.map_or_else(String::new, TurnId::into_inner),
            has_coalesced_count: receipt.coalesced_count.is_some(),
            coalesced_count: receipt.coalesced_count.unwrap_or_default(),
        }
    }
}
