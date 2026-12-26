//! Bot migration bundle DTOs and the routine-table import bridge used by the Runtime shell
//! inside its atomic `bots.sqlite` transaction.

use sigo_types::id::{BotId, EnvironmentId, RoutineId, WebhookRouteId};

use std::collections::HashMap;

use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sigo_protocol::routines::v1::{
    ConditionSource, ConditionTrigger, RoutineTrigger, ScheduleTrigger, WebhookTrigger,
    routine_trigger::Trigger as TriggerOneof,
};
use sigo_store::StoreError;
use sigo_types::secret::SecretString;
use sigo_types::time::UnixMs;
use thiserror::Error;

use crate::condition::create_uninitialized_condition_state;
use crate::schedule::initial_next_run_at;
use crate::service::RoutinesServiceState;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebhookRouteMigrationRecord {
    pub route_id: WebhookRouteId,
    pub token_hash: String,
    pub url_origin: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hmac_header: Option<String>,
    pub hmac_algorithm: String,
    /// Only a bundle of an earlier version carries the secret. It is read and never written, because
    /// every Trusted device can open the bundle.
    #[serde(default, skip_serializing)]
    pub hmac_secret: Option<SecretString>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoutineMigrationEntry {
    pub id: RoutineId,
    pub name: String,
    pub instructions: String,
    pub trigger: Value,
    pub model_slot: String,
    pub enabled: bool,
    pub cooldown_ms: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub webhook_route: Option<WebhookRouteMigrationRecord>,
}

impl RoutineMigrationEntry {
    /// Whether deliveries are signed with a secret that the bundle does not carry. They are rejected
    /// until the user enters it again.
    pub fn needs_webhook_secret(&self) -> bool {
        self.trigger.get("hasHmacSecret").and_then(Value::as_bool) == Some(true)
            && self
                .webhook_route
                .as_ref()
                .is_some_and(|route| route.hmac_secret.is_none())
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BotRoutinesMigrationBundle {
    pub version: u32,
    pub bot_id: BotId,
    pub notifications_muted: bool,
    #[serde(default)]
    pub routines: Vec<RoutineMigrationEntry>,
}

/// Destination webhook keys prepared before the SQLite transaction.
#[derive(Debug, Clone)]
pub struct PreparedWebhookKeys {
    pub ingress_public_key: String,
    pub ingress_private_key_pkcs8_b64: SecretString,
}

/// Route repoint target returned after importing a webhook routine.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RepointedWebhookRoute {
    pub route_id: WebhookRouteId,
    pub routine_id: RoutineId,
    pub bot_id: BotId,
    pub target_environment_id: EnvironmentId,
    pub target_ingress_public_key: String,
}

/// Reason a Routine trigger in a migration bundle cannot be imported.
#[derive(Debug, Error)]
enum TriggerImportError {
    #[error("routine trigger missing kind")]
    MissingKind,
    #[error("unsupported routine trigger kind: {0}")]
    UnsupportedKind(String),
}

fn parse_routine_trigger_from_json(
    value: &Value,
) -> Result<(&'static str, RoutineTrigger), TriggerImportError> {
    let kind = value
        .get("kind")
        .and_then(Value::as_str)
        .ok_or(TriggerImportError::MissingKind)?;
    match kind {
        "schedule" => {
            let schedule_kind = value
                .get("scheduleKind")
                .and_then(Value::as_str)
                .unwrap_or("interval")
                .to_owned();
            let interval_ms = value.get("intervalMs").and_then(Value::as_i64);
            let cron = value
                .get("cron")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_owned();
            let timezone = value
                .get("timezone")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_owned();
            Ok((
                "schedule",
                RoutineTrigger {
                    trigger: Some(TriggerOneof::Schedule(ScheduleTrigger {
                        schedule_kind,
                        has_interval_ms: interval_ms.is_some(),
                        interval_ms: interval_ms.unwrap_or(0),
                        cron,
                        timezone,
                    })),
                },
            ))
        }
        "condition" => {
            let src = value.get("source").and_then(Value::as_object);
            let source_kind = src
                .and_then(|s| s.get("sourceKind"))
                .and_then(Value::as_str)
                .unwrap_or("repository")
                .to_owned();
            let args_json = src
                .and_then(|s| s.get("args"))
                .and_then(|v| serde_json::to_string(v).ok())
                .unwrap_or_else(|| "{}".to_owned());
            let source = ConditionSource {
                source_kind,
                repo_path: src
                    .and_then(|s| s.get("repoPath"))
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_owned(),
                metric: src
                    .and_then(|s| s.get("metric"))
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_owned(),
                connection_id: src
                    .and_then(|s| s.get("connectionId"))
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_owned(),
                tool_name: src
                    .and_then(|s| s.get("toolName"))
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_owned(),
                args_json,
            };
            let operator = value
                .get("operator")
                .and_then(Value::as_str)
                .unwrap_or("changed")
                .to_owned();
            let threshold = value.get("threshold").and_then(Value::as_f64);
            let rearm_threshold = value.get("rearmThreshold").and_then(Value::as_f64);
            let poll_interval_ms = value
                .get("pollIntervalMs")
                .and_then(Value::as_i64)
                .unwrap_or(300_000);
            Ok((
                "condition",
                RoutineTrigger {
                    trigger: Some(TriggerOneof::Condition(ConditionTrigger {
                        source: Some(source),
                        operator,
                        has_threshold: threshold.is_some(),
                        threshold: threshold.unwrap_or(0.0),
                        has_rearm_threshold: rearm_threshold.is_some(),
                        rearm_threshold: rearm_threshold.unwrap_or(0.0),
                        poll_interval_ms,
                    })),
                },
            ))
        }
        "webhook" => {
            let route_id = value
                .get("routeId")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_owned();
            let masked_url = value
                .get("maskedUrl")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_owned();
            let hmac_header = value
                .get("hmacHeader")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_owned();
            let hmac_algorithm = value
                .get("hmacAlgorithm")
                .and_then(Value::as_str)
                .unwrap_or("sha256")
                .to_owned();
            let has_hmac_secret = value
                .get("hasHmacSecret")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let relay_registered = value
                .get("relayRegistered")
                .and_then(Value::as_bool)
                .unwrap_or(true);
            Ok((
                "webhook",
                RoutineTrigger {
                    trigger: Some(TriggerOneof::Webhook(WebhookTrigger {
                        route_id,
                        masked_url,
                        hmac_header,
                        hmac_algorithm,
                        has_hmac_secret,
                        relay_registered,
                    })),
                },
            ))
        }
        other => Err(TriggerImportError::UnsupportedKind(other.to_owned())),
    }
}

impl RoutinesServiceState {
    /// Imports one Bot's routines and webhook endpoints inside the caller's atomic transaction.
    pub fn import_migration_routines_tx(
        &self,
        tx: &Connection,
        env_id: &EnvironmentId,
        bot_id: &BotId,
        bundle: &BotRoutinesMigrationBundle,
        prepared_keys: &HashMap<RoutineId, PreparedWebhookKeys>,
        timestamp: i64,
    ) -> Result<Vec<RepointedWebhookRoute>, StoreError> {
        tx.execute(
            "INSERT INTO routine_bot_preferences (bot_id, notifications_muted, updated_at)
         VALUES (?1, ?2, ?3)
         ON CONFLICT (bot_id) DO UPDATE SET
            notifications_muted = excluded.notifications_muted,
            updated_at = excluded.updated_at",
            params![
                bot_id.as_str(),
                i32::from(bundle.notifications_muted),
                timestamp
            ],
        )?;

        let mut repoint_targets = Vec::new();
        for entry in &bundle.routines {
            tx.execute(
                "DELETE FROM routine_routines WHERE id = ?1",
                params![entry.id.as_str()],
            )?;

            let (trigger_kind, parsed_trigger) = parse_routine_trigger_from_json(&entry.trigger)
                .map_err(|e| StoreError::Io(std::io::Error::other(e)))?;
            let next_run_at =
                initial_next_run_at(&entry.id, &parsed_trigger, entry.enabled, UnixMs(timestamp))
                    .map(|t| t.0);

            let mut stored_trigger = entry.trigger.clone();
            if trigger_kind == "webhook"
                && let Some(obj) = stored_trigger.as_object_mut()
            {
                obj.insert("relayRegistered".to_owned(), Value::Bool(true));
            }
            let trigger_json = serde_json::to_string(&stored_trigger)
                .map_err(|e| StoreError::Io(std::io::Error::other(e)))?;

            tx.execute(
                "INSERT INTO routine_routines (
                id, environment_id, bot_id, name, instructions,
                trigger_kind, trigger_json, model_slot, enabled, cooldown_ms,
                last_notified_at, last_fired_at, next_run_at, version, created_at, updated_at
             ) VALUES (
                ?1, ?2, ?3, ?4, ?5,
                ?6, ?7, ?8, ?9, ?10,
                NULL, NULL, ?11, 1, ?12, ?12
             )",
                params![
                    entry.id.as_str(),
                    env_id.as_str(),
                    bot_id.as_str(),
                    entry.name,
                    entry.instructions,
                    trigger_kind,
                    trigger_json,
                    entry.model_slot,
                    i32::from(entry.enabled),
                    entry.cooldown_ms,
                    next_run_at,
                    timestamp,
                ],
            )?;

            if trigger_kind == "condition" {
                let init = create_uninitialized_condition_state();
                tx.execute(
                "INSERT INTO routine_condition_states (
                    routine_id, state, baseline_value, last_value, last_fingerprint,
                    last_checked_at, triggered_at, rearmed_at, consecutive_errors, last_error, updated_at
                 ) VALUES (?1, ?2, NULL, NULL, NULL, NULL, NULL, NULL, 0, NULL, ?3)
                 ON CONFLICT (routine_id) DO UPDATE SET
                    state = excluded.state,
                    baseline_value = NULL,
                    last_value = NULL,
                    last_fingerprint = NULL,
                    last_checked_at = NULL,
                    triggered_at = NULL,
                    rearmed_at = NULL,
                    consecutive_errors = 0,
                    last_error = NULL,
                    updated_at = excluded.updated_at",
                params![entry.id.as_str(), init.state, timestamp],
            )?;
            }

            if let Some(ref wh) = entry.webhook_route {
                let keys = prepared_keys.get(&entry.id).ok_or_else(|| {
                    StoreError::Io(std::io::Error::other(format!(
                        "Missing destination ingress key for routine {}",
                        entry.id
                    )))
                })?;
                let priv_enc = self
                    .encrypt_vault_secret(keys.ingress_private_key_pkcs8_b64.expose_secret())
                    .map_err(|e| StoreError::Io(std::io::Error::other(e)))?;
                let hmac_enc = match wh.hmac_secret.as_ref() {
                    Some(secret) => Some(
                        self.encrypt_vault_secret(secret.expose_secret())
                            .map_err(|e| StoreError::Io(std::io::Error::other(e)))?,
                    ),
                    None => None,
                };
                let algo = if wh.hmac_algorithm.is_empty() {
                    "sha256"
                } else {
                    wh.hmac_algorithm.as_str()
                };
                tx.execute(
                    "INSERT INTO routine_webhook_endpoints (
                    route_id, routine_id, bot_id, environment_id, token_hash, url_origin,
                    ingress_public_key, ingress_private_key_enc, hmac_secret_enc,
                    hmac_header, hmac_algorithm, relay_registered, created_at, updated_at
                 ) VALUES (
                    ?1, ?2, ?3, ?4, ?5, ?6,
                    ?7, ?8, ?9,
                    ?10, ?11, 1, ?12, ?12
                 )
                 ON CONFLICT (route_id) DO UPDATE SET
                    routine_id = excluded.routine_id,
                    bot_id = excluded.bot_id,
                    environment_id = excluded.environment_id,
                    token_hash = excluded.token_hash,
                    url_origin = excluded.url_origin,
                    ingress_public_key = excluded.ingress_public_key,
                    ingress_private_key_enc = excluded.ingress_private_key_enc,
                    hmac_secret_enc = excluded.hmac_secret_enc,
                    hmac_header = excluded.hmac_header,
                    hmac_algorithm = excluded.hmac_algorithm,
                    relay_registered = excluded.relay_registered,
                    updated_at = excluded.updated_at",
                    params![
                        wh.route_id.as_str(),
                        entry.id.as_str(),
                        bot_id.as_str(),
                        env_id.as_str(),
                        wh.token_hash,
                        wh.url_origin,
                        keys.ingress_public_key,
                        priv_enc,
                        hmac_enc,
                        wh.hmac_header,
                        algo,
                        timestamp,
                    ],
                )?;
                repoint_targets.push(RepointedWebhookRoute {
                    route_id: wh.route_id.clone(),
                    routine_id: entry.id.clone(),
                    bot_id: bot_id.clone(),
                    target_environment_id: env_id.clone(),
                    target_ingress_public_key: keys.ingress_public_key.clone(),
                });
            }
        }

        Ok(repoint_targets)
    }
}
