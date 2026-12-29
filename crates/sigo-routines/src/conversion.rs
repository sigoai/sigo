//! Protobuf projections for the Routines RPC adapter.

use sigo_protocol::routines::v1 as wire;
use sigo_types::id::{RoutineId, TurnId};

use crate::model::{
    ConditionCheck, ConditionInput, ConditionSource, ConditionStateSnapshot, CreateRoutine,
    RoutineHit, RoutineSummary, RoutineTrigger, RoutineTriggerInput, RunResult, ScheduleTrigger,
    UpdateRoutine, WebhookReceipt, WebhookTriggerInput,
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
        _ => Err(RoutineError::Invalid(
            "A condition can only watch a repository. To follow a service, use a Schedule or \
             Webhook trigger.",
        )),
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
            enabled: input.has_enabled.then_some(input.enabled),
            cooldown_ms: input.has_cooldown_ms.then_some(input.cooldown_ms),
            rotate_webhook_token: input.rotate_webhook_token,
        })
    }
}

/// A removed source is left out: the Routine is off and says why.
fn wire_source(source: ConditionSource) -> Option<wire::ConditionSource> {
    match source {
        ConditionSource::Repository { repo_path, metric } => Some(wire::ConditionSource {
            source_kind: "repository".to_owned(),
            repo_path,
            metric,
        }),
        ConditionSource::Removed => None,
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
                source: wire_source(c.source),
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
            can_enable: crate::service::ensure_can_run(&r.trigger, true).is_ok(),
            trigger: Some(r.trigger.into()),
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
            has_disabled_reason: r.disabled_reason.is_some(),
            disabled_reason: r.disabled_reason.unwrap_or_default(),
        }
    }
}

impl From<RoutineHit> for wire::RoutineHit {
    fn from(hit: RoutineHit) -> Self {
        Self {
            id: hit.id.into_inner(),
            routine_id: hit.routine_id.into_inner(),
            bot_id: hit.bot_id.into_inner(),
            conversation_id: hit.conversation_id.into_inner(),
            turn_id: hit.turn_id.into_inner(),
            trigger_kind: hit.trigger_kind,
            trigger_summary: hit.trigger_summary,
            scheduled_for: hit.scheduled_for,
            manual: hit.manual,
            finished_at: hit.finished_at.unwrap_or_default(),
            state: Some(match hit.state {
                crate::model::HitState::Working => wire::routine_hit::State::Working(true),
                crate::model::HitState::Superseded => wire::routine_hit::State::Superseded(true),
                crate::model::HitState::WaitingForCapacity => {
                    wire::routine_hit::State::Waiting(wire::RoutineWaitReason::Capacity as i32)
                }
                crate::model::HitState::WaitingForDecision => {
                    wire::routine_hit::State::Waiting(wire::RoutineWaitReason::Decision as i32)
                }
                crate::model::HitState::WaitingForModel => {
                    wire::routine_hit::State::Waiting(wire::RoutineWaitReason::Model as i32)
                }
                crate::model::HitState::Failed { reason, next_step } => {
                    wire::routine_hit::State::Failed(wire::RoutineFailure { reason, next_step })
                }
                crate::model::HitState::NothingToReport => {
                    wire::routine_hit::State::NothingToReport(true)
                }
                crate::model::HitState::Reported(text) => wire::routine_hit::State::Reported(text),
            }),
            tainted: hit.tainted,
            push_suppressed_reason: hit.push_suppressed_reason.unwrap_or_default(),
            created_at: hit.created_at,
        }
    }
}

impl From<RunResult> for wire::RunRoutineNowResponse {
    fn from(result: RunResult) -> Self {
        match result {
            RunResult::Executed(hit) => Self {
                executed: true,
                turn_id: hit.turn_id.to_string(),
                hit: Some((*hit).into()),
                ..Default::default()
            },
            RunResult::NoWebhookCall => Self {
                reason: "no_webhook_call".to_owned(),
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
