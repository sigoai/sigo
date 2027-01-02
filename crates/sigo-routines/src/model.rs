//! Routine definitions and the JSON contract shared by SQLite and Bot migration bundles.

use serde::{Deserialize, Deserializer, Serialize, Serializer};
use sigo_types::id::{
    BotId, EnvironmentId, RoutineHitId, RoutineId, TurnId, WebhookDeliveryId, WebhookRouteId,
};

use crate::RoutineError;

#[derive(Debug, Clone, PartialEq)]
pub struct RoutineSummary {
    pub id: RoutineId,
    pub environment_id: EnvironmentId,
    pub bot_id: BotId,
    pub name: String,
    pub instructions: String,
    pub trigger: RoutineTrigger,
    pub enabled: bool,
    pub cooldown_ms: i64,
    pub last_notified_at: Option<i64>,
    pub last_fired_at: Option<i64>,
    pub next_run_at: Option<i64>,
    pub version: u32,
    pub condition_state: Option<ConditionStateSnapshot>,
    pub created_at: i64,
    pub updated_at: i64,
    /// Why Sigo turned the Routine off, for its owner.
    pub disabled_reason: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum RoutineTrigger {
    Schedule(ScheduleTrigger),
    Condition(ConditionTrigger),
    Webhook(WebhookTrigger),
}

impl RoutineTrigger {
    pub fn kind(&self) -> &'static str {
        match self {
            Self::Schedule(_) => "schedule",
            Self::Condition(_) => "condition",
            Self::Webhook(_) => "webhook",
        }
    }

    /// Whether this is a condition with nothing it can watch.
    pub(crate) fn lacks_source(&self) -> bool {
        matches!(self, Self::Condition(condition) if condition.source == ConditionSource::Removed)
    }

    pub fn migration_json(&self) -> serde_json::Value {
        // All fields serialize to JSON primitives or an existing JSON value.
        serde_json::json!(self)
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScheduleTrigger {
    pub schedule_kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub interval_ms: Option<i64>,
    #[serde(
        default,
        deserialize_with = "empty_if_null",
        skip_serializing_if = "String::is_empty"
    )]
    pub cron: String,
    #[serde(
        default,
        deserialize_with = "empty_if_null",
        skip_serializing_if = "String::is_empty"
    )]
    pub timezone: String,
}

// The stored schedule accepts omitted and explicitly null optional fields.
fn empty_if_null<'de, D: Deserializer<'de>>(input: D) -> Result<String, D::Error> {
    Ok(Option::<String>::deserialize(input)?.unwrap_or_default())
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConditionTrigger {
    pub source: ConditionSource,
    pub operator: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub threshold: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rearm_threshold: Option<f64>,
    pub poll_interval_ms: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(
    tag = "sourceKind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum ConditionSource {
    Repository {
        repo_path: String,
        metric: String,
    },
    /// Something a condition no longer watches; the Routine is off.
    #[serde(other)]
    Removed,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebhookTrigger {
    pub route_id: WebhookRouteId,
    pub masked_url: String,
    #[serde(
        default,
        deserialize_with = "optional_header",
        skip_serializing_if = "Option::is_none"
    )]
    pub hmac_header: Option<String>,
    #[serde(serialize_with = "serialize_algorithm")]
    pub hmac_algorithm: String,
    pub has_hmac_secret: bool,
    pub relay_registered: bool,
}

fn optional_header<'de, D: Deserializer<'de>>(input: D) -> Result<Option<String>, D::Error> {
    Ok(Option::<String>::deserialize(input)?.filter(|header| !header.is_empty()))
}

fn serialize_algorithm<S: Serializer>(algorithm: &str, serializer: S) -> Result<S::Ok, S::Error> {
    serializer.serialize_str(if algorithm.is_empty() {
        "sha256"
    } else {
        algorithm
    })
}

pub(crate) enum RoutineTriggerInput {
    Schedule(ScheduleTrigger),
    Condition(ConditionInput),
    Webhook(WebhookTriggerInput),
    Missing,
}

pub(crate) struct ConditionInput {
    pub operator: String,
    pub threshold: Option<f64>,
    pub rearm_threshold: Option<f64>,
    pub poll_interval_ms: i64,
    // Keep source validation after the operator, thresholds and poll interval.
    pub source: Result<ConditionSource, RoutineError>,
}

#[derive(Default)]
pub(crate) struct WebhookTriggerInput {
    pub hmac_header: String,
    pub hmac_secret: String,
    pub hmac_algorithm: String,
    pub url_origin: String,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct ConditionStateSnapshot {
    pub state: String,
    pub baseline_value: Option<f64>,
    pub last_value: Option<f64>,
    pub last_fingerprint: Option<String>,
    pub last_checked_at: Option<i64>,
    pub triggered_at: Option<i64>,
    pub rearmed_at: Option<i64>,
    pub consecutive_errors: u32,
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct RoutineHit {
    pub id: RoutineHitId,
    pub routine_id: RoutineId,
    pub bot_id: BotId,
    pub turn_id: TurnId,
    pub trigger_kind: String,
    pub trigger_summary: String,
    pub conversation_id: sigo_types::id::ConversationId,
    pub scheduled_for: i64,
    pub manual: bool,
    pub finished_at: Option<i64>,
    pub state: HitState,
    pub tainted: bool,
    pub push_suppressed_reason: Option<String>,
    pub created_at: i64,
}

/// The conversation of one Routine hit, as the Bot names it to its model: the name of the Routine
/// and when the hit was made. The Routine and the turn are its address in the apps.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HitConversation {
    pub routine_id: RoutineId,
    pub turn_id: TurnId,
    pub conversation_id: sigo_types::id::ConversationId,
    pub name: String,
    pub created_at: i64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct RecentReport {
    pub name: String,
    pub finished_at: i64,
    pub text: String,
    pub tainted: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub enum HitState {
    Working,
    WaitingForModel,
    WaitingForCapacity,
    WaitingForDecision,
    Superseded,
    NothingToReport,
    /// First-line preview for hit lists and notifications. Bots owns the full reply.
    Reported(String),
    Failed {
        reason: String,
        next_step: String,
    },
}

pub(crate) struct CreateRoutine {
    pub bot_id: BotId,
    pub name: String,
    pub instructions: String,
    pub trigger: RoutineTriggerInput,
    pub enabled: bool,
    pub cooldown_ms: i64,
}

pub(crate) struct UpdateRoutine {
    pub routine_id: RoutineId,
    pub expected_version: Option<u32>,
    pub name: Option<String>,
    pub instructions: Option<String>,
    pub trigger: Option<RoutineTriggerInput>,
    pub enabled: Option<bool>,
    pub cooldown_ms: Option<i64>,
    pub rotate_webhook_token: bool,
}

pub(crate) struct RoutineChange {
    pub routine: RoutineSummary,
    pub one_time_webhook_url: Option<String>,
}

pub(crate) struct RoutineList {
    pub routines: Vec<RoutineSummary>,
    pub notifications_muted: bool,
    pub next_scheduled_wake_at: Option<i64>,
}

pub(crate) struct RoutineDetail {
    pub replayable_webhook_at: Option<i64>,
    pub routine: RoutineSummary,
    pub hits: Vec<RoutineHit>,
}

pub(crate) enum RunResult {
    Executed(Box<RoutineHit>),
    NoWebhookCall,
    Paused,
    Duplicate,
}

pub(crate) struct ConditionCheck {
    pub routine_id: RoutineId,
    pub state: String,
    pub fired: bool,
    pub rearmed: bool,
    pub value: Option<f64>,
    pub fingerprint: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WebhookOutcome {
    Ignored,
    Expired,
    RejectedHmac,
    Duplicate,
    Coalesced,
    Processed,
}

impl WebhookOutcome {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Ignored => "ignored",
            Self::Expired => "expired",
            Self::RejectedHmac => "rejected_hmac",
            Self::Duplicate => "duplicate",
            Self::Coalesced => "coalesced",
            Self::Processed => "processed",
        }
    }
}

pub(crate) struct WebhookReceipt {
    pub outcome: WebhookOutcome,
    pub routine_id: Option<RoutineId>,
    pub turn_id: Option<TurnId>,
    pub coalesced_count: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RelayDelivery {
    pub ack: bool,
    pub outcome: WebhookOutcome,
    pub delivery_id: WebhookDeliveryId,
    pub next_wake_at_ms: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RelaySync {
    pub routes_synced: u64,
    pub deliveries_processed: u64,
    pub next_wake_at_ms: Option<i64>,
}
