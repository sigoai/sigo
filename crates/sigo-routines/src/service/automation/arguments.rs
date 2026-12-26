use serde::{Deserialize, Deserializer};
use sigo_types::id::{ConnectionId, RoutineId};
use sigo_types::tool_args::ToolArgumentError;

use super::super::{
    ConditionSource, ConditionTrigger, DEFAULT_CONDITION_POLL_INTERVAL_MS, MAX_ROUTINE_COOLDOWN_MS,
    MAX_ROUTINE_INSTRUCTIONS_CHARS, MAX_ROUTINE_NAME_CHARS, RoutineTrigger, RoutineTriggerInput,
    ScheduleTrigger, TriggerInputOneof, TriggerOneof, WebhookTriggerInput, format_trigger_summary,
    validate_schedule_trigger,
};
use crate::ScheduleError;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Create {
    pub name: String,
    pub instructions: String,
    pub trigger: Trigger,
    pub model_slot: Option<ModelSlot>,
    pub cooldown_ms: Option<i64>,
    pub enabled: Option<bool>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Update {
    pub routine_id: RoutineId,
    pub expected_version: Option<u32>,
    pub name: Option<String>,
    pub instructions: Option<String>,
    pub trigger: Option<Trigger>,
    pub model_slot: Option<ModelSlot>,
    pub cooldown_ms: Option<i64>,
    pub enabled: Option<bool>,
    pub rotate_webhook_token: Option<bool>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Delete {
    pub routine_id: RoutineId,
    pub expected_version: Option<u32>,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum ModelSlot {
    RoutineCheap,
    Brain,
}

impl ModelSlot {
    pub(super) fn as_str(self) -> &'static str {
        match self {
            Self::RoutineCheap => "routineCheap",
            Self::Brain => "brain",
        }
    }
}

pub(super) fn validate_fields(
    name: Option<&str>,
    instructions: Option<&str>,
    cooldown_ms: Option<i64>,
) -> Result<(), ToolArgumentError> {
    for (field, value, limit) in [
        ("name", name, MAX_ROUTINE_NAME_CHARS),
        ("instructions", instructions, MAX_ROUTINE_INSTRUCTIONS_CHARS),
    ] {
        if let Some(text) = value {
            let text = text.trim();
            if text.is_empty() || text.chars().count() > limit {
                return Err(ToolArgumentError::new(
                    field,
                    "provide non-empty text within the length limit",
                ));
            }
        }
    }
    if cooldown_ms.is_some_and(|ms| !(0..=MAX_ROUTINE_COOLDOWN_MS).contains(&ms)) {
        return Err(ToolArgumentError::new(
            "cooldownMs",
            "provide a cooldown within the permitted range",
        ));
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(super) enum Trigger {
    Schedule {
        schedule_kind: Option<String>,
        cron: Option<String>,
        interval_ms: Option<i64>,
        timezone: Option<String>,
    },
    Webhook {
        hmac_header: Option<String>,
        hmac_algorithm: Option<String>,
        hmac_secret: Option<String>,
        url_origin: Option<String>,
    },
    Condition {
        source: ConditionArguments,
        operator: Option<String>,
        poll_interval_ms: Option<i64>,
        threshold: Option<f64>,
        rearm_threshold: Option<f64>,
    },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct ConditionArguments {
    source_kind: String,
    connection_id: Option<ConnectionId>,
    tool_name: Option<String>,
    #[serde(default, deserialize_with = "connector_arguments")]
    args: String,
    repo_path: Option<String>,
    metric: Option<String>,
}

// The connector owns its own argument schema. Keep its JSON opaque to Routines.
fn connector_arguments<'de, D: Deserializer<'de>>(input: D) -> Result<String, D::Error> {
    serde_json::Value::deserialize(input).map(|value| value.to_string())
}

impl Trigger {
    pub(super) fn into_input(
        self,
    ) -> Result<(&'static str, String, RoutineTriggerInput), ToolArgumentError> {
        let (kind, summary, trigger) = match self {
            Self::Schedule {
                schedule_kind,
                cron,
                interval_ms,
                timezone,
            } => {
                let schedule = ScheduleTrigger {
                    schedule_kind: schedule_kind.unwrap_or_else(|| "cron".to_owned()),
                    cron: cron.unwrap_or_default(),
                    interval_ms: interval_ms.unwrap_or_default(),
                    has_interval_ms: interval_ms.is_some(),
                    timezone: timezone.unwrap_or_else(|| "UTC".to_owned()),
                };
                validate_schedule_trigger(&schedule).map_err(|error| {
                    let field = match error {
                        ScheduleError::Cron => "trigger.cron",
                        ScheduleError::Interval => "trigger.intervalMs",
                        ScheduleError::Kind => "trigger.scheduleKind",
                    };
                    ToolArgumentError::new(field, "check the schedule")
                })?;
                let summary = format_trigger_summary(&RoutineTrigger {
                    trigger: Some(TriggerOneof::Schedule(schedule.clone())),
                });
                ("schedule", summary, TriggerInputOneof::Schedule(schedule))
            }
            Self::Webhook {
                hmac_header,
                hmac_algorithm,
                hmac_secret,
                url_origin,
            } => {
                let webhook = WebhookTriggerInput {
                    hmac_header: hmac_header.unwrap_or_default(),
                    hmac_algorithm: hmac_algorithm.unwrap_or_default(),
                    hmac_secret: hmac_secret.unwrap_or_default(),
                    url_origin: url_origin.unwrap_or_default(),
                };
                super::super::validate_webhook_input(&webhook)
                    .map_err(|_| ToolArgumentError::new("trigger", "check the webhook settings"))?;
                let summary = if webhook.hmac_header.is_empty() {
                    "Inbound webhook".to_owned()
                } else {
                    format!("Webhook ({})", webhook.hmac_header)
                };
                ("webhook", summary, TriggerInputOneof::Webhook(webhook))
            }
            Self::Condition {
                source,
                operator,
                poll_interval_ms,
                threshold,
                rearm_threshold,
            } => {
                let condition = ConditionTrigger {
                    operator: operator.unwrap_or_else(|| "gt".to_owned()),
                    poll_interval_ms: poll_interval_ms
                        .unwrap_or(DEFAULT_CONDITION_POLL_INTERVAL_MS),
                    source: Some(ConditionSource {
                        source_kind: source.source_kind,
                        connection_id: source
                            .connection_id
                            .map_or_else(String::new, ConnectionId::into_inner),
                        tool_name: source.tool_name.unwrap_or_default(),
                        args_json: source.args,
                        repo_path: source.repo_path.unwrap_or_default(),
                        metric: source.metric.unwrap_or_default(),
                    }),
                    threshold: threshold.unwrap_or_default(),
                    has_threshold: threshold.is_some(),
                    rearm_threshold: rearm_threshold.unwrap_or_default(),
                    has_rearm_threshold: rearm_threshold.is_some(),
                };
                let condition =
                    super::super::validate_and_normalize_condition(condition).map_err(|_| {
                        ToolArgumentError::new("trigger", "check the condition settings")
                    })?;
                let summary = format_trigger_summary(&RoutineTrigger {
                    trigger: Some(TriggerOneof::Condition(condition.clone())),
                });
                (
                    "condition",
                    summary,
                    TriggerInputOneof::Condition(condition),
                )
            }
        };
        Ok((
            kind,
            summary,
            RoutineTriggerInput {
                trigger: Some(trigger),
            },
        ))
    }
}
