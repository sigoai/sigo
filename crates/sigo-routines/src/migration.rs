//! Bot migration bundle DTOs and the routine-table import bridge used by the Runtime shell
//! inside its atomic `bots.sqlite` transaction.

use sigo_types::id::{BotId, EnvironmentId, RoutineId, WebhookRouteId};

use std::collections::HashMap;

use crate::{ConditionSource, ScheduleTrigger};
use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sigo_store::StoreError;
use sigo_types::secret::SecretString;
use sigo_types::time::UnixMs;
use thiserror::Error;

use crate::condition::create_uninitialized_condition_state;
use crate::schedule::{compute_next_schedule_at, initial_condition_wake};
use crate::service::RoutinesServiceState;
use crate::store::CONDITION_SOURCE_REMOVED_REASON;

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

// Older bundles allow missing fields. Only the timing fields are needed here, and
// the original JSON, including any unknown fields, is stored below.
fn imported_wake(
    entry: &RoutineMigrationEntry,
    now: UnixMs,
) -> Result<(&'static str, Option<i64>, Option<&'static str>), TriggerImportError> {
    let value = &entry.trigger;
    let kind = value
        .get("kind")
        .and_then(Value::as_str)
        .ok_or(TriggerImportError::MissingKind)?;
    let wake = match kind {
        "schedule" => {
            let schedule = ScheduleTrigger {
                schedule_kind: value
                    .get("scheduleKind")
                    .and_then(Value::as_str)
                    .unwrap_or("interval")
                    .to_owned(),
                interval_ms: value.get("intervalMs").and_then(Value::as_i64),
                cron: value
                    .get("cron")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_owned(),
                timezone: String::new(),
            };
            if crate::validate_schedule_trigger(&schedule).is_err() {
                return Ok(("schedule", None, Some(crate::store::SCHEDULE_REASON)));
            }
            ("schedule", compute_next_schedule_at(&schedule, now))
        }
        "condition" => {
            let poll = value
                .get("pollIntervalMs")
                .and_then(Value::as_i64)
                .unwrap_or(300_000);
            ("condition", initial_condition_wake(&entry.id, poll, now))
        }
        "webhook" => ("webhook", None),
        other => return Err(TriggerImportError::UnsupportedKind(other.to_owned())),
    };
    Ok((
        wake.0,
        wake.1.filter(|_| entry.enabled).map(|time| time.0),
        None,
    ))
}

/// Whether an imported condition names no repository that it can watch.
fn lacks_condition_source(trigger: &Value) -> bool {
    let source = trigger.get("source").cloned().unwrap_or_default();
    !matches!(
        serde_json::from_value(source),
        Ok(ConditionSource::Repository { repo_path, .. }) if !repo_path.is_empty()
    )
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

            let (trigger_kind, next_run_at, schedule_reason) =
                imported_wake(entry, UnixMs(timestamp))
                    .map_err(|e| StoreError::Io(std::io::Error::other(e)))?;
            let lacks_source =
                trigger_kind == "condition" && lacks_condition_source(&entry.trigger);
            let reason = lacks_source
                .then_some(CONDITION_SOURCE_REMOVED_REASON)
                .or(schedule_reason);
            let enabled = entry.enabled && reason.is_none();
            let next_run_at = next_run_at.filter(|_| enabled);

            let mut stored_trigger = entry.trigger.clone();
            // The previous release has to read the row after a rolled-back update, and it knows no
            // missing source.
            if lacks_source && let Some(obj) = stored_trigger.as_object_mut() {
                let blank = ConditionSource::Repository {
                    repo_path: String::new(),
                    metric: String::new(),
                };
                obj.insert("source".to_owned(), serde_json::json!(blank));
            }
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
                trigger_kind, trigger_json, enabled, cooldown_ms,
                last_notified_at, last_fired_at, next_run_at, version, created_at, updated_at,
                disabled_reason
             ) VALUES (
                ?1, ?2, ?3, ?4, ?5,
                ?6, ?7, ?8, ?9,
                NULL, NULL, ?10, 1, ?11, ?11, ?12
             )",
                params![
                    entry.id.as_str(),
                    env_id.as_str(),
                    bot_id.as_str(),
                    entry.name,
                    entry.instructions,
                    trigger_kind,
                    trigger_json,
                    i32::from(enabled),
                    entry.cooldown_ms,
                    next_run_at,
                    timestamp,
                    reason,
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
