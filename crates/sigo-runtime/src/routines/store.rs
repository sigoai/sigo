//! SQLite WAL store for Routines inside `<state_dir>/bots.sqlite` sharing `BotStore::sqlite()`
//! (ADR-0031, ADR-0072).
//!
//! All tables strictly use the `routine_` prefix under the `"routines"` migration namespace:
//! - `routine_routines`
//! - `routine_condition_states`
//! - `routine_webhook_endpoints`
//! - `routine_inbound_deliveries`
//! - `routine_outputs`
//! - `routine_bot_preferences`
//! - `routine_proposals`
//! - `routine_execution_ledger` (cross-restart idempotent operation ledger)

use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::{Deserialize, Serialize};
use sigo_protocol::routines::v1::{
    ConditionSource, ConditionStateSnapshot, ConditionTrigger, RoutineOutputRecord, RoutineSummary,
    RoutineTrigger, ScheduleTrigger, WebhookTrigger, routine_trigger::Trigger as TriggerOneof,
};
use sigo_store::{Migration, SchemaPlan, SqliteStore, StoreError, rehearse_and_apply};
use sigo_types::secret::SecretString;

use crate::routines::condition::create_uninitialized_condition_state;
use crate::routines::crypto::RoutineVault;

const ROUTINES_MIG_V1_SQL: &str = "
CREATE TABLE IF NOT EXISTS routine_routines (
    id TEXT PRIMARY KEY,
    environment_id TEXT NOT NULL,
    bot_id TEXT NOT NULL,
    name TEXT NOT NULL,
    instructions TEXT NOT NULL,
    trigger_kind TEXT NOT NULL CHECK (trigger_kind IN ('schedule', 'condition', 'webhook')),
    trigger_json TEXT NOT NULL,
    model_slot TEXT NOT NULL CHECK (model_slot IN ('routineCheap', 'brain')),
    enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    cooldown_ms INTEGER NOT NULL DEFAULT 300000,
    last_notified_at INTEGER,
    last_fired_at INTEGER,
    next_run_at INTEGER,
    version INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS routine_routines_bot_idx
    ON routine_routines (bot_id, created_at ASC);

CREATE INDEX IF NOT EXISTS routine_routines_next_run_idx
    ON routine_routines (enabled, next_run_at ASC);

CREATE TABLE IF NOT EXISTS routine_condition_states (
    routine_id TEXT PRIMARY KEY REFERENCES routine_routines(id) ON DELETE CASCADE,
    state TEXT NOT NULL CHECK (state IN ('uninitialized', 'armed', 'triggered')),
    baseline_value REAL,
    last_value REAL,
    last_fingerprint TEXT,
    last_checked_at INTEGER,
    triggered_at INTEGER,
    rearmed_at INTEGER,
    consecutive_errors INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS routine_webhook_endpoints (
    route_id TEXT PRIMARY KEY,
    routine_id TEXT NOT NULL UNIQUE REFERENCES routine_routines(id) ON DELETE CASCADE,
    bot_id TEXT NOT NULL,
    environment_id TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    url_origin TEXT NOT NULL,
    ingress_public_key TEXT NOT NULL,
    ingress_private_key_enc TEXT NOT NULL,
    hmac_secret_enc TEXT,
    hmac_header TEXT,
    hmac_algorithm TEXT NOT NULL DEFAULT 'sha256',
    relay_registered INTEGER NOT NULL DEFAULT 0 CHECK (relay_registered IN (0, 1)),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS routine_webhook_bot_idx
    ON routine_webhook_endpoints (bot_id);

CREATE INDEX IF NOT EXISTS routine_webhook_token_hash_idx
    ON routine_webhook_endpoints (token_hash);

CREATE TABLE IF NOT EXISTS routine_inbound_deliveries (
    delivery_id TEXT PRIMARY KEY,
    routine_id TEXT NOT NULL REFERENCES routine_routines(id) ON DELETE CASCADE,
    route_id TEXT NOT NULL,
    bot_id TEXT NOT NULL,
    dedup_key TEXT NOT NULL,
    status TEXT NOT NULL CHECK (
        status IN ('queued', 'coalesced', 'processed', 'expired', 'rejected_hmac', 'duplicate')
    ),
    received_at INTEGER NOT NULL,
    processed_at INTEGER,
    coalesced_count INTEGER NOT NULL DEFAULT 1,
    payload_summary TEXT,
    entity_key TEXT,
    created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS routine_deliveries_dedup_idx
    ON routine_inbound_deliveries (routine_id, dedup_key);

CREATE INDEX IF NOT EXISTS routine_deliveries_status_idx
    ON routine_inbound_deliveries (routine_id, status, received_at ASC);

CREATE TABLE IF NOT EXISTS routine_outputs (
    id TEXT PRIMARY KEY,
    routine_id TEXT NOT NULL REFERENCES routine_routines(id) ON DELETE CASCADE,
    bot_id TEXT NOT NULL,
    turn_id TEXT,
    trigger_kind TEXT NOT NULL CHECK (trigger_kind IN ('schedule', 'condition', 'webhook')),
    trigger_summary TEXT NOT NULL,
    output_text TEXT NOT NULL,
    model_slot TEXT NOT NULL CHECK (model_slot IN ('routineCheap', 'brain')),
    tainted INTEGER NOT NULL DEFAULT 0 CHECK (tainted IN (0, 1)),
    push_suppressed_reason TEXT CHECK (
        push_suppressed_reason IS NULL OR push_suppressed_reason IN ('cooldown', 'bot_muted', 'paused')
    ),
    created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS routine_outputs_routine_idx
    ON routine_outputs (routine_id, created_at DESC);

CREATE TABLE IF NOT EXISTS routine_bot_preferences (
    bot_id TEXT PRIMARY KEY,
    notifications_muted INTEGER NOT NULL DEFAULT 0 CHECK (notifications_muted IN (0, 1)),
    updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS routine_proposals (
    id TEXT PRIMARY KEY,
    bot_id TEXT NOT NULL,
    card_id TEXT,
    action TEXT NOT NULL CHECK (action IN ('create', 'update', 'toggle', 'delete')),
    target_routine_id TEXT,
    expected_version INTEGER,
    proposal_json TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending', 'applied', 'rejected', 'stale')),
    stale_reason TEXT,
    created_at INTEGER NOT NULL,
    settled_at INTEGER
);

CREATE INDEX IF NOT EXISTS routine_proposals_card_idx
    ON routine_proposals (card_id);
";

const ROUTINES_MIG_V2_SQL: &str = "
CREATE TABLE IF NOT EXISTS routine_execution_ledger (
    operation_id TEXT PRIMARY KEY,
    routine_id TEXT NOT NULL REFERENCES routine_routines(id) ON DELETE CASCADE,
    trigger_kind TEXT NOT NULL CHECK (trigger_kind IN ('schedule', 'condition', 'webhook')),
    created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS routine_execution_ledger_routine_idx
    ON routine_execution_ledger (routine_id, created_at DESC);
";

const ROUTINES_MIGRATIONS: &[Migration] = &[
    Migration {
        version: 1,
        name: "create_routine_tables",
        sql: ROUTINES_MIG_V1_SQL,
    },
    Migration {
        version: 2,
        name: "create_routine_execution_ledger",
        sql: ROUTINES_MIG_V2_SQL,
    },
];

/// Copy-rehearsed schema migration plan for the `routines` namespace inside `bots.sqlite`.
pub const ROUTINES_SCHEMA_PLAN: SchemaPlan = SchemaPlan {
    namespace: "routines",
    migrations: ROUTINES_MIGRATIONS,
};

/// JSON-serialized trigger representation stored in `routine_routines.trigger_json` (compatible with TS).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum StoredTrigger {
    #[serde(rename = "schedule", rename_all = "camelCase")]
    Schedule {
        schedule_kind: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        interval_ms: Option<i64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        cron: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        timezone: Option<String>,
    },
    #[serde(rename = "condition", rename_all = "camelCase")]
    Condition {
        source: StoredConditionSource,
        operator: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        threshold: Option<f64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        rearm_threshold: Option<f64>,
        poll_interval_ms: i64,
    },
    #[serde(rename = "webhook", rename_all = "camelCase")]
    Webhook {
        route_id: String,
        masked_url: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        hmac_header: Option<String>,
        hmac_algorithm: String,
        has_hmac_secret: bool,
        relay_registered: bool,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "sourceKind", rename_all = "camelCase")]
enum StoredConditionSource {
    #[serde(rename = "repository", rename_all = "camelCase")]
    Repository { repo_path: String, metric: String },
    #[serde(rename = "connector", rename_all = "camelCase")]
    Connector {
        connection_id: String,
        tool_name: String,
        #[serde(default)]
        args: serde_json::Value,
        metric: String,
    },
}

fn trigger_kind_str(trigger: &RoutineTrigger) -> &'static str {
    match trigger.trigger.as_ref() {
        Some(TriggerOneof::Schedule(_)) => "schedule",
        Some(TriggerOneof::Condition(_)) => "condition",
        Some(TriggerOneof::Webhook(_)) => "webhook",
        None => "schedule",
    }
}

fn encode_trigger_json(trigger: &RoutineTrigger) -> Result<String, StoreError> {
    let stored = match trigger.trigger.as_ref() {
        Some(TriggerOneof::Schedule(s)) => StoredTrigger::Schedule {
            schedule_kind: s.schedule_kind.clone(),
            interval_ms: s.has_interval_ms.then_some(s.interval_ms),
            cron: (!s.cron.is_empty()).then(|| s.cron.clone()),
            timezone: (!s.timezone.is_empty()).then(|| s.timezone.clone()),
        },
        Some(TriggerOneof::Condition(c)) => {
            let src = c
                .source
                .as_ref()
                .ok_or_else(|| StoreError::Io(std::io::Error::other("missing condition source")))?;
            let stored_src = if src.source_kind == "connector" {
                let args: serde_json::Value = if src.args_json.is_empty() {
                    serde_json::json!({})
                } else {
                    serde_json::from_str(&src.args_json).unwrap_or_else(|_| serde_json::json!({}))
                };
                StoredConditionSource::Connector {
                    connection_id: src.connection_id.clone(),
                    tool_name: src.tool_name.clone(),
                    args,
                    metric: src.metric.clone(),
                }
            } else {
                StoredConditionSource::Repository {
                    repo_path: src.repo_path.clone(),
                    metric: src.metric.clone(),
                }
            };
            StoredTrigger::Condition {
                source: stored_src,
                operator: c.operator.clone(),
                threshold: c.has_threshold.then_some(c.threshold),
                rearm_threshold: c.has_rearm_threshold.then_some(c.rearm_threshold),
                poll_interval_ms: c.poll_interval_ms,
            }
        }
        Some(TriggerOneof::Webhook(w)) => StoredTrigger::Webhook {
            route_id: w.route_id.clone(),
            masked_url: w.masked_url.clone(),
            hmac_header: (!w.hmac_header.is_empty()).then(|| w.hmac_header.clone()),
            hmac_algorithm: if w.hmac_algorithm.is_empty() {
                "sha256".to_owned()
            } else {
                w.hmac_algorithm.clone()
            },
            has_hmac_secret: w.has_hmac_secret,
            relay_registered: w.relay_registered,
        },
        None => {
            return Err(StoreError::Io(std::io::Error::other("missing trigger")));
        }
    };
    serde_json::to_string(&stored).map_err(|e| StoreError::Io(std::io::Error::other(e)))
}

fn decode_trigger_json(raw: &str) -> Result<RoutineTrigger, rusqlite::Error> {
    let parsed: StoredTrigger = serde_json::from_str(raw).map_err(|e| {
        rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, Box::new(e))
    })?;
    let oneof = match parsed {
        StoredTrigger::Schedule {
            schedule_kind,
            interval_ms,
            cron,
            timezone,
        } => TriggerOneof::Schedule(ScheduleTrigger {
            schedule_kind,
            has_interval_ms: interval_ms.is_some(),
            interval_ms: interval_ms.unwrap_or(0),
            cron: cron.unwrap_or_default(),
            timezone: timezone.unwrap_or_default(),
        }),
        StoredTrigger::Condition {
            source,
            operator,
            threshold,
            rearm_threshold,
            poll_interval_ms,
        } => {
            let proto_source = match source {
                StoredConditionSource::Repository { repo_path, metric } => ConditionSource {
                    source_kind: "repository".to_owned(),
                    repo_path,
                    metric,
                    connection_id: String::new(),
                    tool_name: String::new(),
                    args_json: String::new(),
                },
                StoredConditionSource::Connector {
                    connection_id,
                    tool_name,
                    args,
                    metric,
                } => ConditionSource {
                    source_kind: "connector".to_owned(),
                    repo_path: String::new(),
                    metric,
                    connection_id,
                    tool_name,
                    args_json: serde_json::to_string(&args).unwrap_or_else(|_| "{}".to_owned()),
                },
            };
            TriggerOneof::Condition(ConditionTrigger {
                source: Some(proto_source),
                operator,
                has_threshold: threshold.is_some(),
                threshold: threshold.unwrap_or(0.0),
                has_rearm_threshold: rearm_threshold.is_some(),
                rearm_threshold: rearm_threshold.unwrap_or(0.0),
                poll_interval_ms,
            })
        }
        StoredTrigger::Webhook {
            route_id,
            masked_url,
            hmac_header,
            hmac_algorithm,
            has_hmac_secret,
            relay_registered,
        } => TriggerOneof::Webhook(WebhookTrigger {
            route_id,
            masked_url,
            hmac_header: hmac_header.unwrap_or_default(),
            hmac_algorithm,
            has_hmac_secret,
            relay_registered,
        }),
    };
    Ok(RoutineTrigger {
        trigger: Some(oneof),
    })
}

/// Decrypted webhook endpoint material loaded from `routine_webhook_endpoints`.
#[derive(Debug, Clone)]
pub struct WebhookEndpointRecord {
    pub route_id: String,
    pub routine_id: String,
    pub bot_id: String,
    pub environment_id: String,
    pub token_hash: String,
    pub url_origin: String,
    pub ingress_public_key: String,
    pub ingress_private_key_pkcs8_b64: SecretString,
    pub hmac_secret: Option<SecretString>,
    pub hmac_header: Option<String>,
    pub hmac_algorithm: String,
    pub relay_registered: bool,
}

/// Parameters for creating or rotating a webhook endpoint row.
#[derive(Debug, Clone)]
pub struct UpsertWebhookEndpoint {
    pub route_id: String,
    pub routine_id: String,
    pub bot_id: String,
    pub environment_id: String,
    pub token_hash: String,
    pub url_origin: String,
    pub ingress_public_key: String,
    pub ingress_private_key_pkcs8_b64: SecretString,
    pub hmac_secret: Option<SecretString>,
    pub hmac_header: Option<String>,
    pub hmac_algorithm: String,
    pub relay_registered: bool,
    pub now_ms: i64,
}

/// Persisted inbound webhook delivery record (`routine_inbound_deliveries`).
#[derive(Debug, Clone)]
pub struct InboundDeliveryRecord {
    pub delivery_id: String,
    pub routine_id: String,
    pub route_id: String,
    pub bot_id: String,
    pub dedup_key: String,
    pub status: String,
    pub received_at: i64,
    pub processed_at: Option<i64>,
    pub coalesced_count: u32,
    pub payload_summary: Option<String>,
    pub entity_key: Option<String>,
}

/// Parameters for inserting a new Routine.
#[derive(Debug, Clone)]
pub struct InsertRoutineParams {
    pub id: String,
    pub environment_id: String,
    pub bot_id: String,
    pub name: String,
    pub instructions: String,
    pub trigger: RoutineTrigger,
    pub model_slot: String,
    pub enabled: bool,
    pub cooldown_ms: i64,
    pub next_run_at: Option<i64>,
    pub webhook: Option<UpsertWebhookEndpoint>,
    pub now_ms: i64,
}

/// Parameters for updating an existing Routine with CAS version guard.
#[derive(Debug, Clone)]
pub struct UpdateRoutineParams {
    pub routine_id: String,
    pub expected_version: Option<u32>,
    pub name: Option<String>,
    pub instructions: Option<String>,
    pub trigger: Option<RoutineTrigger>,
    pub model_slot: Option<String>,
    pub enabled: Option<bool>,
    pub cooldown_ms: Option<i64>,
    pub next_run_at: Option<Option<i64>>,
    pub upsert_webhook: Option<UpsertWebhookEndpoint>,
    pub delete_webhook: bool,
    pub now_ms: i64,
}

/// CAS mutation outcome.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CasFailure {
    NotFound,
    VersionConflict,
}

/// Thread-safe Routines SQLite WAL store sharing `bots.sqlite` with `BotStore`.
#[derive(Clone)]
pub struct RoutineStore {
    sqlite: SqliteStore,
    vault: RoutineVault,
}

impl RoutineStore {
    /// Applies the copy-rehearsed `"routines"` migration plan to `sqlite` (`bots.sqlite`).
    pub fn open(sqlite: SqliteStore, vault: RoutineVault) -> Result<Self, StoreError> {
        let db_path = sqlite.path().to_path_buf();
        sqlite.write(move |conn| {
            rehearse_and_apply(&db_path, conn, &ROUTINES_SCHEMA_PLAN)?;
            Ok(())
        })?;
        Ok(Self { sqlite, vault })
    }

    pub fn vault(&self) -> &RoutineVault {
        &self.vault
    }

    pub fn list_routines(&self, bot_id: Option<&str>) -> Result<Vec<RoutineSummary>, StoreError> {
        let bot_id = bot_id.map(str::to_owned);
        self.sqlite.read(|conn| {
            let mut out = Vec::new();
            if let Some(ref bid) = bot_id {
                let mut stmt = conn.prepare(
                    "SELECT id, environment_id, bot_id, name, instructions, trigger_kind,
                            trigger_json, model_slot, enabled, cooldown_ms, last_notified_at,
                            last_fired_at, next_run_at, version, created_at, updated_at
                     FROM routine_routines
                     WHERE bot_id = ?1
                     ORDER BY created_at ASC",
                )?;
                let rows = stmt.query_map(params![bid], map_routine_row)?;
                for r in rows {
                    out.push(r?);
                }
            } else {
                let mut stmt = conn.prepare(
                    "SELECT id, environment_id, bot_id, name, instructions, trigger_kind,
                            trigger_json, model_slot, enabled, cooldown_ms, last_notified_at,
                            last_fired_at, next_run_at, version, created_at, updated_at
                     FROM routine_routines
                     ORDER BY created_at ASC",
                )?;
                let rows = stmt.query_map([], map_routine_row)?;
                for r in rows {
                    out.push(r?);
                }
            }
            for routine in &mut out {
                attach_condition_state_if_needed(conn, routine)?;
            }
            Ok(out)
        })
    }

    pub fn get_routine(&self, routine_id: &str) -> Result<Option<RoutineSummary>, StoreError> {
        let routine_id = routine_id.to_owned();
        self.sqlite
            .read(|conn| query_routine_by_id(conn, &routine_id))
    }

    pub fn list_due_routines(
        &self,
        trigger_kind: &str,
        now_ms: i64,
    ) -> Result<Vec<RoutineSummary>, StoreError> {
        let kind = trigger_kind.to_owned();
        self.sqlite.read(|conn| {
            let mut stmt = conn.prepare(
                "SELECT r.id, r.environment_id, r.bot_id, r.name, r.instructions, r.trigger_kind,
                        r.trigger_json, r.model_slot, r.enabled, r.cooldown_ms, r.last_notified_at,
                        r.last_fired_at, r.next_run_at, r.version, r.created_at, r.updated_at
                 FROM routine_routines r
                 LEFT JOIN bot_bots b ON b.id = r.bot_id
                 WHERE r.enabled = 1
                   AND (b.id IS NULL OR b.status <> 'paused')
                   AND r.trigger_kind = ?1
                   AND r.next_run_at IS NOT NULL
                   AND r.next_run_at <= ?2
                 ORDER BY r.next_run_at ASC",
            )?;
            let rows = stmt.query_map(params![kind, now_ms], map_routine_row)?;
            let mut out = Vec::new();
            for r in rows {
                out.push(r?);
            }
            for routine in &mut out {
                attach_condition_state_if_needed(conn, routine)?;
            }
            Ok(out)
        })
    }

    /// Returns the earliest `next_run_at` across all enabled schedule/condition routines whose Bot
    /// is not paused.
    pub fn get_next_scheduled_wake_at(&self) -> Result<Option<i64>, StoreError> {
        self.sqlite.read(|conn| {
            let next: Option<Option<i64>> = conn
                .query_row(
                    "SELECT MIN(r.next_run_at)
                     FROM routine_routines r
                     LEFT JOIN bot_bots b ON b.id = r.bot_id
                     WHERE r.enabled = 1
                       AND (b.id IS NULL OR b.status <> 'paused')
                       AND r.trigger_kind IN ('schedule', 'condition')
                       AND r.next_run_at IS NOT NULL",
                    [],
                    |row| row.get(0),
                )
                .optional()?;
            Ok(next.flatten())
        })
    }

    pub fn insert_routine(&self, input: InsertRoutineParams) -> Result<RoutineSummary, StoreError> {
        let trigger_kind = trigger_kind_str(&input.trigger).to_owned();
        let trigger_json = encode_trigger_json(&input.trigger)?;
        let vault = self.vault.clone();

        let encrypted_webhook = if let Some(wh) = input.webhook {
            let priv_enc = vault
                .encrypt(wh.ingress_private_key_pkcs8_b64.expose_secret())
                .map_err(|e| StoreError::Io(std::io::Error::other(e)))?;
            let hmac_enc = match wh.hmac_secret {
                Some(ref s) if !s.expose_secret().is_empty() => Some(
                    vault
                        .encrypt(s.expose_secret())
                        .map_err(|e| StoreError::Io(std::io::Error::other(e)))?,
                ),
                _ => None,
            };
            Some((wh, priv_enc, hmac_enc))
        } else {
            None
        };

        self.sqlite.write(move |conn| {
            let tx = conn.transaction()?;
            tx.execute(
                "INSERT INTO routine_routines (
                    id, environment_id, bot_id, name, instructions, trigger_kind, trigger_json,
                    model_slot, enabled, cooldown_ms, last_notified_at, last_fired_at,
                    next_run_at, version, created_at, updated_at
                 ) VALUES (
                    ?1, ?2, ?3, ?4, ?5, ?6, ?7,
                    ?8, ?9, ?10, NULL, NULL,
                    ?11, 1, ?12, ?12
                 )",
                params![
                    input.id,
                    input.environment_id,
                    input.bot_id,
                    input.name,
                    input.instructions,
                    trigger_kind,
                    trigger_json,
                    input.model_slot,
                    i32::from(input.enabled),
                    input.cooldown_ms,
                    input.next_run_at,
                    input.now_ms,
                ],
            )?;

            if trigger_kind == "condition" {
                tx.execute(
                    "INSERT INTO routine_condition_states (
                        routine_id, state, baseline_value, last_value, last_fingerprint,
                        last_checked_at, triggered_at, rearmed_at, consecutive_errors,
                        last_error, updated_at
                     ) VALUES (?1, 'uninitialized', NULL, NULL, NULL, NULL, NULL, NULL, 0, NULL, ?2)",
                    params![input.id, input.now_ms],
                )?;
            }

            if let Some((wh, priv_enc, hmac_enc)) = encrypted_webhook {
                upsert_webhook_tx(&tx, &wh, &priv_enc, hmac_enc.as_deref())?;
            }

            let routine = query_routine_by_id(&tx, &input.id)?.ok_or_else(|| {
                StoreError::Io(std::io::Error::other("inserted routine missing"))
            })?;
            tx.commit()?;
            Ok(routine)
        })
    }

    pub fn update_routine(
        &self,
        input: UpdateRoutineParams,
    ) -> Result<Result<RoutineSummary, CasFailure>, StoreError> {
        let vault = self.vault.clone();
        let encoded_trigger = match input.trigger.as_ref() {
            Some(t) => Some((trigger_kind_str(t).to_owned(), encode_trigger_json(t)?)),
            None => None,
        };
        let encrypted_webhook = if let Some(wh) = input.upsert_webhook {
            let priv_enc = vault
                .encrypt(wh.ingress_private_key_pkcs8_b64.expose_secret())
                .map_err(|e| StoreError::Io(std::io::Error::other(e)))?;
            let hmac_enc = match wh.hmac_secret {
                Some(ref s) if !s.expose_secret().is_empty() => Some(
                    vault
                        .encrypt(s.expose_secret())
                        .map_err(|e| StoreError::Io(std::io::Error::other(e)))?,
                ),
                _ => None,
            };
            Some((wh, priv_enc, hmac_enc))
        } else {
            None
        };

        self.sqlite.write(move |conn| {
            let tx = conn.transaction()?;
            let Some(current) = query_routine_by_id(&tx, &input.routine_id)? else {
                return Ok(Err(CasFailure::NotFound));
            };
            let check_version = input.expected_version.unwrap_or(current.version);
            if current.version != check_version {
                return Ok(Err(CasFailure::VersionConflict));
            }

            let next_name = input.name.unwrap_or(current.name);
            let next_instructions = input.instructions.unwrap_or(current.instructions);
            let (next_kind, next_trigger_json) = match encoded_trigger {
                Some(pair) => pair,
                None => {
                    let cur_trig = current.trigger.as_ref().ok_or_else(|| {
                        StoreError::Io(std::io::Error::other("stored routine missing trigger"))
                    })?;
                    (
                        trigger_kind_str(cur_trig).to_owned(),
                        encode_trigger_json(cur_trig)?,
                    )
                }
            };
            let next_model_slot = input.model_slot.unwrap_or(current.model_slot);
            let next_enabled = input.enabled.unwrap_or(current.enabled);
            let next_cooldown = input.cooldown_ms.unwrap_or(current.cooldown_ms);
            let next_run_at = match input.next_run_at {
                Some(explicit) => explicit,
                None => current.has_next_run_at.then_some(current.next_run_at),
            };

            let changed = tx.execute(
                "UPDATE routine_routines
                 SET name = ?1,
                     instructions = ?2,
                     trigger_kind = ?3,
                     trigger_json = ?4,
                     model_slot = ?5,
                     enabled = ?6,
                     cooldown_ms = ?7,
                     next_run_at = ?8,
                     version = version + 1,
                     updated_at = ?9
                 WHERE id = ?10 AND version = ?11",
                params![
                    next_name,
                    next_instructions,
                    next_kind,
                    next_trigger_json,
                    next_model_slot,
                    i32::from(next_enabled),
                    next_cooldown,
                    next_run_at,
                    input.now_ms,
                    input.routine_id,
                    check_version,
                ],
            )?;
            if changed == 0 {
                return Ok(Err(CasFailure::VersionConflict));
            }

            if next_kind == "condition" {
                tx.execute(
                    "INSERT OR IGNORE INTO routine_condition_states (
                        routine_id, state, baseline_value, last_value, last_fingerprint,
                        last_checked_at, triggered_at, rearmed_at, consecutive_errors,
                        last_error, updated_at
                     ) VALUES (?1, 'uninitialized', NULL, NULL, NULL, NULL, NULL, NULL, 0, NULL, ?2)",
                    params![input.routine_id, input.now_ms],
                )?;
            }

            if let Some((wh, priv_enc, hmac_enc)) = encrypted_webhook {
                upsert_webhook_tx(&tx, &wh, &priv_enc, hmac_enc.as_deref())?;
            } else if input.delete_webhook {
                tx.execute(
                    "DELETE FROM routine_webhook_endpoints WHERE routine_id = ?1",
                    params![input.routine_id],
                )?;
            }

            invalidate_proposals_tx(&tx, &input.routine_id, input.now_ms)?;

            let updated = query_routine_by_id(&tx, &input.routine_id)?.ok_or_else(|| {
                StoreError::Io(std::io::Error::other("updated routine missing"))
            })?;
            tx.commit()?;
            Ok(Ok(updated))
        })
    }

    pub fn delete_routine(
        &self,
        routine_id: &str,
        expected_version: Option<u32>,
        now_ms: i64,
    ) -> Result<Result<(), CasFailure>, StoreError> {
        let routine_id = routine_id.to_owned();
        self.sqlite.write(move |conn| {
            let tx = conn.transaction()?;
            let existing: Option<u32> = tx
                .query_row(
                    "SELECT version FROM routine_routines WHERE id = ?1",
                    params![routine_id],
                    |r| r.get(0),
                )
                .optional()?;
            let Some(current_version) = existing else {
                return Ok(Err(CasFailure::NotFound));
            };
            if let Some(exp) = expected_version
                && exp != current_version
            {
                return Ok(Err(CasFailure::VersionConflict));
            }
            invalidate_proposals_tx(&tx, &routine_id, now_ms)?;
            let changed = if let Some(exp) = expected_version {
                tx.execute(
                    "DELETE FROM routine_routines WHERE id = ?1 AND version = ?2",
                    params![routine_id, exp],
                )?
            } else {
                tx.execute(
                    "DELETE FROM routine_routines WHERE id = ?1",
                    params![routine_id],
                )?
            };
            if changed == 0 {
                return Ok(Err(CasFailure::VersionConflict));
            }
            tx.commit()?;
            Ok(Ok(()))
        })
    }

    pub fn get_condition_state(
        &self,
        routine_id: &str,
    ) -> Result<ConditionStateSnapshot, StoreError> {
        let routine_id = routine_id.to_owned();
        self.sqlite.read(|conn| {
            Ok(query_condition_state(conn, &routine_id)?
                .unwrap_or_else(create_uninitialized_condition_state))
        })
    }

    pub fn save_condition_state(
        &self,
        routine_id: &str,
        state: ConditionStateSnapshot,
        now_ms: i64,
    ) -> Result<(), StoreError> {
        let routine_id = routine_id.to_owned();
        self.sqlite.write(move |conn| {
            conn.execute(
                "INSERT INTO routine_condition_states (
                    routine_id, state, baseline_value, last_value, last_fingerprint,
                    last_checked_at, triggered_at, rearmed_at, consecutive_errors,
                    last_error, updated_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
                 ON CONFLICT(routine_id) DO UPDATE SET
                    state = excluded.state,
                    baseline_value = excluded.baseline_value,
                    last_value = excluded.last_value,
                    last_fingerprint = excluded.last_fingerprint,
                    last_checked_at = excluded.last_checked_at,
                    triggered_at = excluded.triggered_at,
                    rearmed_at = excluded.rearmed_at,
                    consecutive_errors = excluded.consecutive_errors,
                    last_error = excluded.last_error,
                    updated_at = excluded.updated_at",
                params![
                    routine_id,
                    state.state,
                    state.has_baseline_value.then_some(state.baseline_value),
                    state.has_last_value.then_some(state.last_value),
                    state.has_last_fingerprint.then_some(state.last_fingerprint),
                    state.has_last_checked_at.then_some(state.last_checked_at),
                    state.has_triggered_at.then_some(state.triggered_at),
                    state.has_rearmed_at.then_some(state.rearmed_at),
                    state.consecutive_errors,
                    state.has_last_error.then_some(state.last_error),
                    now_ms,
                ],
            )?;
            Ok(())
        })
    }

    pub fn set_next_run_at(
        &self,
        routine_id: &str,
        next_run_at: Option<i64>,
        now_ms: i64,
    ) -> Result<(), StoreError> {
        let routine_id = routine_id.to_owned();
        self.sqlite.write(move |conn| {
            conn.execute(
                "UPDATE routine_routines SET next_run_at = ?1, updated_at = ?2 WHERE id = ?3",
                params![next_run_at, now_ms, routine_id],
            )?;
            Ok(())
        })
    }

    pub fn get_webhook_endpoint_by_routine_id(
        &self,
        routine_id: &str,
    ) -> Result<Option<WebhookEndpointRecord>, StoreError> {
        let routine_id = routine_id.to_owned();
        let vault = self.vault.clone();
        self.sqlite.read(|conn| {
            query_webhook_endpoint(
                conn,
                &vault,
                "SELECT route_id, routine_id, bot_id, environment_id, token_hash, url_origin,
                        ingress_public_key, ingress_private_key_enc, hmac_secret_enc,
                        hmac_header, hmac_algorithm, relay_registered
                 FROM routine_webhook_endpoints WHERE routine_id = ?1",
                &routine_id,
            )
        })
    }

    pub fn get_webhook_endpoint_by_route_id(
        &self,
        route_id: &str,
    ) -> Result<Option<WebhookEndpointRecord>, StoreError> {
        let route_id = route_id.to_owned();
        let vault = self.vault.clone();
        self.sqlite.read(|conn| {
            query_webhook_endpoint(
                conn,
                &vault,
                "SELECT route_id, routine_id, bot_id, environment_id, token_hash, url_origin,
                        ingress_public_key, ingress_private_key_enc, hmac_secret_enc,
                        hmac_header, hmac_algorithm, relay_registered
                 FROM routine_webhook_endpoints WHERE route_id = ?1",
                &route_id,
            )
        })
    }

    pub fn list_unregistered_webhook_endpoints(
        &self,
    ) -> Result<Vec<WebhookEndpointRecord>, StoreError> {
        let vault = self.vault.clone();
        self.sqlite.read(|conn| {
            let mut stmt = conn.prepare(
                "SELECT route_id, routine_id, bot_id, environment_id, token_hash, url_origin,
                        ingress_public_key, ingress_private_key_enc, hmac_secret_enc,
                        hmac_header, hmac_algorithm, relay_registered
                 FROM routine_webhook_endpoints
                 WHERE relay_registered = 0",
            )?;
            let rows = stmt.query_map([], map_raw_webhook_row)?;
            let mut out = Vec::new();
            for row in rows {
                out.push(decrypt_webhook_row(row?, &vault)?);
            }
            Ok(out)
        })
    }

    pub fn set_webhook_relay_registered(
        &self,
        route_id: &str,
        registered: bool,
        now_ms: i64,
    ) -> Result<(), StoreError> {
        let route_id = route_id.to_owned();
        self.sqlite.write(move |conn| {
            let tx = conn.transaction()?;
            tx.execute(
                "UPDATE routine_webhook_endpoints SET relay_registered = ?1, updated_at = ?2 WHERE route_id = ?3",
                params![i32::from(registered), now_ms, route_id],
            )?;
            let routine_id: Option<String> = tx
                .query_row(
                    "SELECT routine_id FROM routine_webhook_endpoints WHERE route_id = ?1",
                    params![route_id],
                    |r| r.get(0),
                )
                .optional()?;
            if let Some(rid) = routine_id
                && let Some(mut routine) = query_routine_by_id(&tx, &rid)?
                && let Some(RoutineTrigger {
                    trigger: Some(TriggerOneof::Webhook(ref mut wh)),
                }) = routine.trigger
            {
                wh.relay_registered = registered;
                let trigger_json = encode_trigger_json(routine.trigger.as_ref().unwrap())?;
                tx.execute(
                    "UPDATE routine_routines SET trigger_json = ?1, updated_at = ?2 WHERE id = ?3",
                    params![trigger_json, now_ms, rid],
                )?;
            }
            tx.commit()?;
            Ok(())
        })
    }

    pub fn find_delivery_by_dedup_key(
        &self,
        routine_id: &str,
        dedup_key: &str,
    ) -> Result<Option<InboundDeliveryRecord>, StoreError> {
        let routine_id = routine_id.to_owned();
        let dedup_key = dedup_key.to_owned();
        self.sqlite.read(|conn| {
            let row = conn
                .query_row(
                    "SELECT delivery_id, routine_id, route_id, bot_id, dedup_key, status,
                            received_at, processed_at, coalesced_count, payload_summary, entity_key
                     FROM routine_inbound_deliveries
                     WHERE routine_id = ?1 AND dedup_key = ?2
                     LIMIT 1",
                    params![routine_id, dedup_key],
                    map_delivery_row,
                )
                .optional()?;
            Ok(row)
        })
    }

    #[allow(clippy::too_many_arguments)]
    pub fn record_delivery(
        &self,
        delivery_id: &str,
        routine_id: &str,
        route_id: &str,
        bot_id: &str,
        dedup_key: &str,
        status: &str,
        received_at: i64,
        processed_at: Option<i64>,
        payload_summary: Option<String>,
        entity_key: Option<String>,
        now_ms: i64,
    ) -> Result<(), StoreError> {
        let delivery_id = delivery_id.to_owned();
        let routine_id = routine_id.to_owned();
        let route_id = route_id.to_owned();
        let bot_id = bot_id.to_owned();
        let dedup_key = dedup_key.to_owned();
        let status = status.to_owned();
        self.sqlite.write(move |conn| {
            conn.execute(
                "INSERT OR IGNORE INTO routine_inbound_deliveries (
                    delivery_id, routine_id, route_id, bot_id, dedup_key, status,
                    received_at, processed_at, coalesced_count, payload_summary, entity_key, created_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 1, ?9, ?10, ?11)",
                params![
                    delivery_id,
                    routine_id,
                    route_id,
                    bot_id,
                    dedup_key,
                    status,
                    received_at,
                    processed_at,
                    payload_summary,
                    entity_key,
                    now_ms,
                ],
            )?;
            Ok(())
        })
    }

    #[allow(clippy::too_many_arguments)]
    pub fn coalesce_queued_delivery(
        &self,
        delivery_id: &str,
        routine_id: &str,
        route_id: &str,
        bot_id: &str,
        dedup_key: &str,
        entity_key: &str,
        received_at: i64,
        payload_summary: String,
        now_ms: i64,
    ) -> Result<u32, StoreError> {
        let delivery_id = delivery_id.to_owned();
        let routine_id = routine_id.to_owned();
        let route_id = route_id.to_owned();
        let bot_id = bot_id.to_owned();
        let dedup_key = dedup_key.to_owned();
        let entity_key = entity_key.to_owned();
        self.sqlite.write(move |conn| {
            let tx = conn.transaction()?;
            let existing: Option<(String, u32)> = tx
                .query_row(
                    "SELECT delivery_id, coalesced_count
                     FROM routine_inbound_deliveries
                     WHERE routine_id = ?1 AND status = 'queued'
                     ORDER BY received_at DESC
                     LIMIT 1",
                    params![routine_id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()?;
            if let Some((existing_id, count)) = existing {
                let next_count = count.saturating_add(1);
                tx.execute(
                    "UPDATE routine_inbound_deliveries
                     SET coalesced_count = ?1, payload_summary = ?2, received_at = ?3
                     WHERE delivery_id = ?4",
                    params![next_count, payload_summary, received_at, existing_id],
                )?;
                tx.execute(
                    "INSERT OR IGNORE INTO routine_inbound_deliveries (
                        delivery_id, routine_id, route_id, bot_id, dedup_key, status,
                        received_at, processed_at, coalesced_count, payload_summary, entity_key, created_at
                     ) VALUES (?1, ?2, ?3, ?4, ?5, 'coalesced', ?6, ?7, 1, NULL, ?8, ?7)",
                    params![
                        delivery_id,
                        routine_id,
                        route_id,
                        bot_id,
                        dedup_key,
                        received_at,
                        now_ms,
                        entity_key,
                    ],
                )?;
                tx.commit()?;
                return Ok(next_count);
            }
            tx.execute(
                "INSERT OR IGNORE INTO routine_inbound_deliveries (
                    delivery_id, routine_id, route_id, bot_id, dedup_key, status,
                    received_at, processed_at, coalesced_count, payload_summary, entity_key, created_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, 'queued', ?6, NULL, 1, ?7, ?8, ?9)",
                params![
                    delivery_id,
                    routine_id,
                    route_id,
                    bot_id,
                    dedup_key,
                    received_at,
                    payload_summary,
                    entity_key,
                    now_ms,
                ],
            )?;
            tx.commit()?;
            Ok(1)
        })
    }

    pub fn list_queued_deliveries(
        &self,
        routine_id: Option<&str>,
    ) -> Result<Vec<InboundDeliveryRecord>, StoreError> {
        let routine_id = routine_id.map(str::to_owned);
        self.sqlite.read(|conn| {
            let mut out = Vec::new();
            if let Some(ref rid) = routine_id {
                let mut stmt = conn.prepare(
                    "SELECT delivery_id, routine_id, route_id, bot_id, dedup_key, status,
                            received_at, processed_at, coalesced_count, payload_summary, entity_key
                     FROM routine_inbound_deliveries
                     WHERE routine_id = ?1 AND status = 'queued'
                     ORDER BY received_at ASC",
                )?;
                for row in stmt.query_map(params![rid], map_delivery_row)? {
                    out.push(row?);
                }
            } else {
                let mut stmt = conn.prepare(
                    "SELECT delivery_id, routine_id, route_id, bot_id, dedup_key, status,
                            received_at, processed_at, coalesced_count, payload_summary, entity_key
                     FROM routine_inbound_deliveries
                     WHERE status = 'queued'
                     ORDER BY received_at ASC",
                )?;
                for row in stmt.query_map([], map_delivery_row)? {
                    out.push(row?);
                }
            }
            Ok(out)
        })
    }

    pub fn mark_delivery_status(
        &self,
        delivery_id: &str,
        status: &str,
        processed_at: i64,
    ) -> Result<(), StoreError> {
        let delivery_id = delivery_id.to_owned();
        let status = status.to_owned();
        self.sqlite.write(move |conn| {
            conn.execute(
                "UPDATE routine_inbound_deliveries SET status = ?1, processed_at = ?2 WHERE delivery_id = ?3",
                params![status, processed_at, delivery_id],
            )?;
            Ok(())
        })
    }

    /// Atomically deduplicates `operation_id` in `routine_execution_ledger`, records the output
    /// row in `routine_outputs`, updates `routine_routines.last_fired_at`/`last_notified_at`/
    /// `next_run_at`, and optionally marks a webhook delivery as `processed`.
    ///
    /// Returns `Ok(true)` if newly committed, or `Ok(false)` if `operation_id` already ran
    /// (preventing cross-restart double-firing).
    #[allow(clippy::too_many_arguments)]
    pub fn record_execution_atomic(
        &self,
        operation_id: &str,
        output: RoutineOutputRecord,
        fired_at: i64,
        notified_at: Option<i64>,
        next_run_at: Option<Option<i64>>,
        delivery_id: Option<String>,
    ) -> Result<bool, StoreError> {
        let operation_id = operation_id.to_owned();
        self.sqlite.write(move |conn| {
            let tx = conn.transaction()?;
            let inserted = tx.execute(
                "INSERT OR IGNORE INTO routine_execution_ledger (operation_id, routine_id, trigger_kind, created_at)
                 VALUES (?1, ?2, ?3, ?4)",
                params![operation_id, output.routine_id, output.trigger_kind, fired_at],
            )?;
            if inserted == 0 {
                // Already executed prior to restart: advance next_run_at if needed without double-recording!
                if let Some(next_at) = next_run_at {
                    tx.execute(
                        "UPDATE routine_routines SET next_run_at = ?1, updated_at = ?2 WHERE id = ?3",
                        params![next_at, fired_at, output.routine_id],
                    )?;
                }
                if let Some(ref did) = delivery_id {
                    tx.execute(
                        "UPDATE routine_inbound_deliveries SET status = 'processed', processed_at = ?1 WHERE delivery_id = ?2",
                        params![fired_at, did],
                    )?;
                }
                tx.commit()?;
                return Ok(false);
            }

            tx.execute(
                "INSERT INTO routine_outputs (
                    id, routine_id, bot_id, turn_id, trigger_kind, trigger_summary,
                    output_text, model_slot, tainted, push_suppressed_reason, created_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
                params![
                    output.id,
                    output.routine_id,
                    output.bot_id,
                    output.has_turn_id.then_some(output.turn_id),
                    output.trigger_kind,
                    output.trigger_summary,
                    output.output_text,
                    output.model_slot,
                    i32::from(output.tainted),
                    output
                        .has_push_suppressed_reason
                        .then_some(output.push_suppressed_reason),
                    output.created_at,
                ],
            )?;

            match next_run_at {
                Some(next_at) => {
                    tx.execute(
                        "UPDATE routine_routines
                         SET last_fired_at = ?1,
                             last_notified_at = COALESCE(?2, last_notified_at),
                             next_run_at = ?3,
                             updated_at = ?1
                         WHERE id = ?4",
                        params![fired_at, notified_at, next_at, output.routine_id],
                    )?;
                }
                None => {
                    tx.execute(
                        "UPDATE routine_routines
                         SET last_fired_at = ?1,
                             last_notified_at = COALESCE(?2, last_notified_at),
                             updated_at = ?1
                         WHERE id = ?3",
                        params![fired_at, notified_at, output.routine_id],
                    )?;
                }
            }

            if let Some(ref did) = delivery_id {
                tx.execute(
                    "UPDATE routine_inbound_deliveries SET status = 'processed', processed_at = ?1 WHERE delivery_id = ?2",
                    params![fired_at, did],
                )?;
            }

            tx.commit()?;
            Ok(true)
        })
    }

    pub fn list_recent_outputs(
        &self,
        routine_id: &str,
        limit: u32,
    ) -> Result<Vec<RoutineOutputRecord>, StoreError> {
        let routine_id = routine_id.to_owned();
        self.sqlite.read(|conn| {
            let mut stmt = conn.prepare(
                "SELECT id, routine_id, bot_id, turn_id, trigger_kind, trigger_summary,
                        output_text, model_slot, tainted, push_suppressed_reason, created_at
                 FROM routine_outputs
                 WHERE routine_id = ?1
                 ORDER BY created_at DESC
                 LIMIT ?2",
            )?;
            let rows = stmt.query_map(params![routine_id, limit], map_output_row)?;
            let mut out = Vec::new();
            for r in rows {
                out.push(r?);
            }
            Ok(out)
        })
    }

    pub fn is_bot_muted(&self, bot_id: &str) -> Result<bool, StoreError> {
        let bot_id = bot_id.to_owned();
        self.sqlite.read(|conn| {
            let muted: Option<i32> = conn
                .query_row(
                    "SELECT notifications_muted FROM routine_bot_preferences WHERE bot_id = ?1",
                    params![bot_id],
                    |r| r.get(0),
                )
                .optional()?;
            Ok(muted == Some(1))
        })
    }

    pub fn set_bot_muted(
        &self,
        bot_id: &str,
        muted: bool,
        now_ms: i64,
    ) -> Result<bool, StoreError> {
        let bot_id = bot_id.to_owned();
        self.sqlite.write(move |conn| {
            conn.execute(
                "INSERT INTO routine_bot_preferences (bot_id, notifications_muted, updated_at)
                 VALUES (?1, ?2, ?3)
                 ON CONFLICT(bot_id) DO UPDATE SET
                    notifications_muted = excluded.notifications_muted,
                    updated_at = excluded.updated_at",
                params![bot_id, i32::from(muted), now_ms],
            )?;
            Ok(muted)
        })
    }

    /// Checks whether any queued webhook deliveries for enabled routines + active bots remain.
    pub fn has_pending_work(&self) -> Result<bool, StoreError> {
        self.sqlite.read(|conn| {
            let has_queued: Option<i32> = conn
                .query_row(
                    "SELECT 1
                     FROM routine_inbound_deliveries d
                     INNER JOIN routine_routines r ON r.id = d.routine_id
                     LEFT JOIN bot_bots b ON b.id = r.bot_id
                     WHERE d.status = 'queued'
                       AND r.enabled = 1
                       AND (b.id IS NULL OR b.status <> 'paused')
                     LIMIT 1",
                    [],
                    |r| r.get(0),
                )
                .optional()?;
            Ok(has_queued.is_some())
        })
    }

    pub fn insert_proposal(&self, proposal: InsertRoutineProposal) -> Result<(), StoreError> {
        self.sqlite.write(move |conn| {
            conn.execute(
                "INSERT INTO routine_proposals (
                    id, bot_id, card_id, action, target_routine_id, expected_version,
                    proposal_json, status, stale_reason, created_at, settled_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'pending', NULL, ?8, NULL)",
                params![
                    proposal.id,
                    proposal.bot_id,
                    proposal.card_id,
                    proposal.action,
                    proposal.target_routine_id,
                    proposal.expected_version,
                    proposal.proposal_json,
                    proposal.now_ms,
                ],
            )?;
            Ok(())
        })
    }

    pub fn attach_proposal_card_id(
        &self,
        proposal_id: &str,
        card_id: &str,
    ) -> Result<(), StoreError> {
        let proposal_id = proposal_id.to_owned();
        let card_id = card_id.to_owned();
        self.sqlite.write(move |conn| {
            conn.execute(
                "UPDATE routine_proposals SET card_id = ?1 WHERE id = ?2",
                params![card_id, proposal_id],
            )?;
            Ok(())
        })
    }

    pub fn get_proposal_by_card_id(
        &self,
        card_id: &str,
    ) -> Result<Option<RoutineProposalRecord>, StoreError> {
        let card_id = card_id.to_owned();
        self.sqlite.read(move |conn| {
            conn.query_row(
                "SELECT id, bot_id, card_id, action, target_routine_id, expected_version,
                        proposal_json, status, stale_reason
                 FROM routine_proposals
                 WHERE card_id = ?1
                 LIMIT 1",
                params![card_id],
                |row| {
                    Ok(RoutineProposalRecord {
                        id: row.get(0)?,
                        bot_id: row.get(1)?,
                        card_id: row.get(2)?,
                        action: row.get(3)?,
                        target_routine_id: row.get(4)?,
                        expected_version: row.get(5)?,
                        proposal_json: row.get(6)?,
                        status: row.get(7)?,
                        stale_reason: row.get(8)?,
                    })
                },
            )
            .optional()
            .map_err(StoreError::from)
        })
    }

    pub fn settle_proposal(
        &self,
        proposal_id: &str,
        status: &str,
        now_ms: i64,
        stale_reason: Option<&str>,
    ) -> Result<bool, StoreError> {
        let proposal_id = proposal_id.to_owned();
        let status = status.to_owned();
        let stale_reason = stale_reason.map(str::to_owned);
        self.sqlite.write(move |conn| {
            let changed = conn.execute(
                "UPDATE routine_proposals
                 SET status = ?1, stale_reason = ?2, settled_at = ?3
                 WHERE id = ?4 AND status = 'pending'",
                params![status, stale_reason, now_ms, proposal_id],
            )?;
            Ok(changed > 0)
        })
    }
}

#[derive(Debug, Clone)]
pub struct InsertRoutineProposal {
    pub id: String,
    pub bot_id: String,
    pub card_id: Option<String>,
    pub action: String,
    pub target_routine_id: Option<String>,
    pub expected_version: Option<u32>,
    pub proposal_json: String,
    pub now_ms: i64,
}

#[derive(Debug, Clone)]
pub struct RoutineProposalRecord {
    pub id: String,
    pub bot_id: String,
    pub card_id: Option<String>,
    pub action: String,
    pub target_routine_id: Option<String>,
    pub expected_version: Option<u32>,
    pub proposal_json: String,
    pub status: String,
    pub stale_reason: Option<String>,
}

fn upsert_webhook_tx(
    conn: &Connection,
    wh: &UpsertWebhookEndpoint,
    priv_enc: &str,
    hmac_enc: Option<&str>,
) -> Result<(), StoreError> {
    conn.execute(
        "DELETE FROM routine_webhook_endpoints WHERE routine_id = ?1",
        params![wh.routine_id],
    )?;
    conn.execute(
        "INSERT INTO routine_webhook_endpoints (
            route_id, routine_id, bot_id, environment_id, token_hash, url_origin,
            ingress_public_key, ingress_private_key_enc, hmac_secret_enc, hmac_header,
            hmac_algorithm, relay_registered, created_at, updated_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?13)",
        params![
            wh.route_id,
            wh.routine_id,
            wh.bot_id,
            wh.environment_id,
            wh.token_hash,
            wh.url_origin,
            wh.ingress_public_key,
            priv_enc,
            hmac_enc,
            wh.hmac_header,
            wh.hmac_algorithm,
            i32::from(wh.relay_registered),
            wh.now_ms,
        ],
    )?;
    Ok(())
}

fn invalidate_proposals_tx(
    conn: &Connection,
    routine_id: &str,
    now_ms: i64,
) -> Result<(), StoreError> {
    conn.execute(
        "UPDATE routine_proposals
         SET status = 'stale',
             stale_reason = 'Stale request · already changed in Bot settings',
             settled_at = ?1
         WHERE target_routine_id = ?2 AND status = 'pending'",
        params![now_ms, routine_id],
    )?;
    Ok(())
}

fn query_routine_by_id(
    conn: &Connection,
    routine_id: &str,
) -> Result<Option<RoutineSummary>, StoreError> {
    let mut routine = conn
        .query_row(
            "SELECT id, environment_id, bot_id, name, instructions, trigger_kind,
                    trigger_json, model_slot, enabled, cooldown_ms, last_notified_at,
                    last_fired_at, next_run_at, version, created_at, updated_at
             FROM routine_routines
             WHERE id = ?1",
            params![routine_id],
            map_routine_row,
        )
        .optional()?;
    if let Some(ref mut r) = routine {
        attach_condition_state_if_needed(conn, r)?;
    }
    Ok(routine)
}

fn attach_condition_state_if_needed(
    conn: &Connection,
    routine: &mut RoutineSummary,
) -> Result<(), StoreError> {
    if matches!(
        routine.trigger.as_ref().and_then(|t| t.trigger.as_ref()),
        Some(TriggerOneof::Condition(_))
    ) {
        let state = query_condition_state(conn, &routine.id)?
            .unwrap_or_else(create_uninitialized_condition_state);
        routine.condition_state = Some(state);
    }
    Ok(())
}

fn query_condition_state(
    conn: &Connection,
    routine_id: &str,
) -> Result<Option<ConditionStateSnapshot>, StoreError> {
    let state = conn
        .query_row(
            "SELECT state, baseline_value, last_value, last_fingerprint,
                    last_checked_at, triggered_at, rearmed_at, consecutive_errors, last_error
             FROM routine_condition_states
             WHERE routine_id = ?1",
            params![routine_id],
            map_condition_state_row,
        )
        .optional()?;
    Ok(state)
}

struct RawWebhookRow {
    route_id: String,
    routine_id: String,
    bot_id: String,
    environment_id: String,
    token_hash: String,
    url_origin: String,
    ingress_public_key: String,
    ingress_private_key_enc: String,
    hmac_secret_enc: Option<String>,
    hmac_header: Option<String>,
    hmac_algorithm: String,
    relay_registered: i32,
}

fn map_raw_webhook_row(row: &Row<'_>) -> rusqlite::Result<RawWebhookRow> {
    Ok(RawWebhookRow {
        route_id: row.get(0)?,
        routine_id: row.get(1)?,
        bot_id: row.get(2)?,
        environment_id: row.get(3)?,
        token_hash: row.get(4)?,
        url_origin: row.get(5)?,
        ingress_public_key: row.get(6)?,
        ingress_private_key_enc: row.get(7)?,
        hmac_secret_enc: row.get(8)?,
        hmac_header: row.get(9)?,
        hmac_algorithm: row.get(10)?,
        relay_registered: row.get(11)?,
    })
}

fn decrypt_webhook_row(
    raw: RawWebhookRow,
    vault: &RoutineVault,
) -> Result<WebhookEndpointRecord, StoreError> {
    let priv_key = vault
        .decrypt(&raw.ingress_private_key_enc)
        .map_err(|e| StoreError::Io(std::io::Error::other(e)))?;
    let hmac_secret = match raw.hmac_secret_enc {
        Some(ref enc) => Some(
            vault
                .decrypt(enc)
                .map_err(|e| StoreError::Io(std::io::Error::other(e)))?,
        ),
        None => None,
    };
    Ok(WebhookEndpointRecord {
        route_id: raw.route_id,
        routine_id: raw.routine_id,
        bot_id: raw.bot_id,
        environment_id: raw.environment_id,
        token_hash: raw.token_hash,
        url_origin: raw.url_origin,
        ingress_public_key: raw.ingress_public_key,
        ingress_private_key_pkcs8_b64: priv_key,
        hmac_secret,
        hmac_header: raw.hmac_header,
        hmac_algorithm: raw.hmac_algorithm,
        relay_registered: raw.relay_registered == 1,
    })
}

fn query_webhook_endpoint(
    conn: &Connection,
    vault: &RoutineVault,
    sql: &str,
    key: &str,
) -> Result<Option<WebhookEndpointRecord>, StoreError> {
    let raw = conn
        .query_row(sql, params![key], map_raw_webhook_row)
        .optional()?;
    match raw {
        Some(r) => Ok(Some(decrypt_webhook_row(r, vault)?)),
        None => Ok(None),
    }
}

fn map_routine_row(row: &Row<'_>) -> rusqlite::Result<RoutineSummary> {
    let trigger_json: String = row.get(6)?;
    let trigger = decode_trigger_json(&trigger_json)?;
    let enabled: i32 = row.get(8)?;
    let last_notified_at: Option<i64> = row.get(10)?;
    let last_fired_at: Option<i64> = row.get(11)?;
    let next_run_at: Option<i64> = row.get(12)?;
    Ok(RoutineSummary {
        id: row.get(0)?,
        environment_id: row.get(1)?,
        bot_id: row.get(2)?,
        name: row.get(3)?,
        instructions: row.get(4)?,
        trigger: Some(trigger),
        model_slot: row.get(7)?,
        enabled: enabled == 1,
        cooldown_ms: row.get(9)?,
        has_last_notified_at: last_notified_at.is_some(),
        last_notified_at: last_notified_at.unwrap_or(0),
        has_last_fired_at: last_fired_at.is_some(),
        last_fired_at: last_fired_at.unwrap_or(0),
        has_next_run_at: next_run_at.is_some(),
        next_run_at: next_run_at.unwrap_or(0),
        version: row.get(13)?,
        condition_state: None,
        created_at: row.get(14)?,
        updated_at: row.get(15)?,
    })
}

fn map_condition_state_row(row: &Row<'_>) -> rusqlite::Result<ConditionStateSnapshot> {
    let baseline_value: Option<f64> = row.get(1)?;
    let last_value: Option<f64> = row.get(2)?;
    let last_fingerprint: Option<String> = row.get(3)?;
    let last_checked_at: Option<i64> = row.get(4)?;
    let triggered_at: Option<i64> = row.get(5)?;
    let rearmed_at: Option<i64> = row.get(6)?;
    let consecutive_errors: u32 = row.get(7)?;
    let last_error: Option<String> = row.get(8)?;
    Ok(ConditionStateSnapshot {
        state: row.get(0)?,
        has_baseline_value: baseline_value.is_some(),
        baseline_value: baseline_value.unwrap_or(0.0),
        has_last_value: last_value.is_some(),
        last_value: last_value.unwrap_or(0.0),
        has_last_fingerprint: last_fingerprint.is_some(),
        last_fingerprint: last_fingerprint.unwrap_or_default(),
        has_last_checked_at: last_checked_at.is_some(),
        last_checked_at: last_checked_at.unwrap_or(0),
        has_triggered_at: triggered_at.is_some(),
        triggered_at: triggered_at.unwrap_or(0),
        has_rearmed_at: rearmed_at.is_some(),
        rearmed_at: rearmed_at.unwrap_or(0),
        consecutive_errors,
        has_last_error: last_error.is_some(),
        last_error: last_error.unwrap_or_default(),
    })
}

fn map_delivery_row(row: &Row<'_>) -> rusqlite::Result<InboundDeliveryRecord> {
    Ok(InboundDeliveryRecord {
        delivery_id: row.get(0)?,
        routine_id: row.get(1)?,
        route_id: row.get(2)?,
        bot_id: row.get(3)?,
        dedup_key: row.get(4)?,
        status: row.get(5)?,
        received_at: row.get(6)?,
        processed_at: row.get(7)?,
        coalesced_count: row.get(8)?,
        payload_summary: row.get(9)?,
        entity_key: row.get(10)?,
    })
}

fn map_output_row(row: &Row<'_>) -> rusqlite::Result<RoutineOutputRecord> {
    let turn_id: Option<String> = row.get(3)?;
    let tainted: i32 = row.get(8)?;
    let push_suppressed_reason: Option<String> = row.get(9)?;
    Ok(RoutineOutputRecord {
        id: row.get(0)?,
        routine_id: row.get(1)?,
        bot_id: row.get(2)?,
        has_turn_id: turn_id.is_some(),
        turn_id: turn_id.unwrap_or_default(),
        trigger_kind: row.get(4)?,
        trigger_summary: row.get(5)?,
        output_text: row.get(6)?,
        model_slot: row.get(7)?,
        tainted: tainted == 1,
        has_push_suppressed_reason: push_suppressed_reason.is_some(),
        push_suppressed_reason: push_suppressed_reason.unwrap_or_default(),
        created_at: row.get(10)?,
    })
}
