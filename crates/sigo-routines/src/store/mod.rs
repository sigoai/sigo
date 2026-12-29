//! SQLite WAL store for Routines inside `<state_dir>/bots.sqlite` sharing `BotStore::sqlite()`
//! (ADR-0031, ADR-0072).
//!
//! All tables strictly use the `routine_` prefix under the `"routines"` migration namespace:
//! - `routine_routines`
//! - `routine_condition_states`
//! - `routine_webhook_endpoints`
//! - `routine_inbound_deliveries`
//! - `routine_hits`
//! - `routine_bot_preferences`
//! - `routine_proposals`
//! - `routine_execution_ledger` (cross-restart idempotent operation ledger)

use sigo_types::id::{
    BotId, DecisionCardId, EnvironmentId, RoutineId, RoutineProposalId, TurnId, WebhookDeliveryId,
    WebhookRouteId,
};

use crate::model::{ConditionStateSnapshot, RoutineHit, RoutineSummary, RoutineTrigger};
use rusqlite::{Connection, OptionalExtension, Row, params};
use sigo_store::{Migration, SchemaPlan, SqliteStore, StoreError};
use sigo_types::patch::Patch;
use sigo_types::secret::SecretString;

use crate::condition::create_uninitialized_condition_state;
use crate::crypto::RoutineVault;

mod admission;
pub use admission::{admit_turn_tx, share_routine_tx};
mod rows;
mod webhooks;
use rows::{
    attach_condition_state_if_needed, decrypt_webhook_row, encode_trigger_json,
    invalidate_proposals_tx, map_delivery_row, map_hit_row, map_raw_webhook_row, map_routine_row,
    query_condition_state, query_routine_by_id, query_webhook_endpoint, upsert_webhook_tx,
};

pub(crate) fn report_preview(text: &str) -> String {
    text.chars()
        .take(160)
        .take_while(|c| !matches!(c, '\r' | '\n' | '\0'))
        .collect()
}

/// Called in the Bots transaction that appends the final reply. A later reply
/// in the same conversation cannot replace the first turn's report.
pub fn report_turn_tx(
    tx: &rusqlite::Transaction<'_>,
    bot: &BotId,
    turn: &TurnId,
    text: Option<&str>,
    tainted: bool,
    at: i64,
) -> Result<(), StoreError> {
    let changed = tx.execute(
        "UPDATE routine_hits AS h SET status = CASE WHEN ?1 IS NULL THEN 'quiet' ELSE 'reported' END,
         report = ?1, tainted = MAX(tainted, ?5), finished_at = ?2,
         push_suppressed_reason = CASE WHEN ?1 IS NULL THEN NULL
           WHEN EXISTS (SELECT 1 FROM routine_bot_preferences p WHERE p.bot_id = h.bot_id AND notifications_muted = 1) THEN 'bot_muted'
           WHEN EXISTS (SELECT 1 FROM routine_routines r WHERE r.id = h.routine_id AND cooldown_ms > 0 AND ?2 - last_notified_at < cooldown_ms) THEN 'cooldown'
         END
         WHERE turn_id = ?3 AND bot_id = ?4 AND status IN ('working','waiting')",
        params![text.map(report_preview), at, turn.as_str(), bot.as_str(), tainted],
    )?;
    if changed == 1 {
        tx.execute("UPDATE routine_routines SET consecutive_failures = 0,
             last_notified_at = CASE WHEN EXISTS (SELECT 1 FROM routine_hits WHERE turn_id = ?2 AND status = 'reported' AND push_suppressed_reason IS NULL)
               THEN ?1 ELSE last_notified_at END
             WHERE id = (SELECT routine_id FROM routine_hits WHERE turn_id = ?2)",
             params![at, turn.as_str()])?;
    }
    Ok(())
}

/// Settle only the initial turn, in the same transaction as its terminal state.
/// Keep the notification timestamp independent of report cooldown and hit retention.
pub fn fail_turn_tx(
    tx: &Connection,
    bot: &BotId,
    turn: &TurnId,
    reason: &str,
    next_step: &str,
    at: i64,
) -> Result<(), StoreError> {
    let id: Option<RoutineId> = tx.query_row(
        "UPDATE routine_hits SET status = 'failed', failure_reason = ?1, next_step = ?2, finished_at = ?3,
         push_suppressed_reason = CASE WHEN EXISTS (
           SELECT 1 FROM routine_routines WHERE id = routine_hits.routine_id
             AND ?3 - last_failure_notified_at < 86400000
         ) THEN 'cooldown' END
         WHERE turn_id = ?4 AND bot_id = ?5 AND status IN ('working','waiting') RETURNING routine_id",
        params![reason, next_step, at, turn.as_str(), bot.as_str()], |row| sigo_store::row_id(row, 0),
    ).optional()?;
    let Some(id) = id else { return Ok(()) };
    tx.execute("UPDATE routine_routines SET consecutive_failures = consecutive_failures + 1,
        last_failure_notified_at = CASE WHEN EXISTS (SELECT 1 FROM routine_hits WHERE turn_id = ?1 AND push_suppressed_reason IS NULL)
          THEN ?2 ELSE last_failure_notified_at END WHERE id = ?3",params![turn.as_str(),at,id.as_str()])?;
    if tx.execute("UPDATE routine_routines SET enabled = 0, next_run_at = NULL,
        disabled_reason = 'Turned off after five consecutive failures. Check the latest failure and turn this Routine on again.',
        version = version + 1, updated_at = ?1
        WHERE id = ?2 AND enabled AND consecutive_failures >= 5", params![at,id.as_str()])? == 1 {
        invalidate_proposals_tx(tx, &id, at)?;
    }
    Ok(())
}

/// Non-suppressed Routine report retained for Bot push alerts.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PushableRoutineReport {
    pub conversation_id: sigo_types::id::ConversationId,
    pub routine_id: RoutineId,
    pub bot_id: BotId,
    pub turn_id: TurnId,
    pub routine_name: String,
    pub report: String,
    pub is_failure: bool,
    pub created_at: i64,
}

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

/// A condition reads a repository only (ADR-0110). `trigger_json` keeps the removed source, because
/// the previous release has to read the row after a rolled-back update.
const ROUTINES_MIG_V3_SQL: &str = "
ALTER TABLE routine_routines ADD COLUMN disabled_reason TEXT;

UPDATE routine_routines
SET enabled = 0,
    next_run_at = NULL,
    disabled_reason = 'A condition can only watch a repository, not a service. Edit this routine and choose Schedule or Webhook, then turn it on.',
    version = version + 1
WHERE trigger_kind = 'condition'
  AND json_extract(trigger_json, '$.source.sourceKind') = 'connector';
";

/// Stored with, and shown for, a Routine whose condition has nothing it can watch.
pub(crate) const CONDITION_SOURCE_REMOVED_REASON: &str = "A condition can only watch a repository, not a service. Edit this routine and choose Schedule or Webhook, then turn it on.";

pub(crate) const SCHEDULE_REASON: &str = "Turned off because scheduled times were less than five minutes apart. Edit the schedule, then turn it on.";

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
    Migration {
        version: 3,
        name: "turn_off_connector_conditions",
        sql: ROUTINES_MIG_V3_SQL,
    },
    Migration {
        version: 4,
        name: "bot_model_and_schedule_floor",
        sql: "
            ALTER TABLE routine_routines DROP COLUMN model_slot;
            ALTER TABLE routine_outputs DROP COLUMN model_slot;
            UPDATE routine_proposals SET proposal_json = json_remove(proposal_json, '$.input.modelSlot')
                WHERE json_type(proposal_json, '$.input.modelSlot') IS NOT NULL;
            UPDATE routine_routines SET disabled_reason = 'schedule_pending_validation'
                WHERE trigger_kind = 'schedule' AND disabled_reason IS NULL;
        ",
    },
    Migration {
        version: 5,
        name: "routine_hits",
        sql: "
            DROP TABLE routine_outputs;
            UPDATE routine_routines SET last_notified_at = NULL;
            CREATE TABLE routine_hits (
                id TEXT PRIMARY KEY NOT NULL,
                operation_id TEXT NOT NULL UNIQUE,
                routine_id TEXT NOT NULL REFERENCES routine_routines(id) ON DELETE CASCADE,
                bot_id TEXT NOT NULL, turn_id TEXT NOT NULL UNIQUE, conversation_id TEXT NOT NULL UNIQUE,
                name TEXT NOT NULL, instructions TEXT NOT NULL,
                trigger_kind TEXT NOT NULL, trigger_summary TEXT NOT NULL, trigger_input TEXT NOT NULL,
                manual INTEGER NOT NULL, scheduled_for INTEGER NOT NULL, created_at INTEGER NOT NULL,
                tainted INTEGER NOT NULL, push_suppressed_reason TEXT,
                status TEXT NOT NULL CHECK(status IN ('working','waiting','reported')),
                report TEXT, finished_at INTEGER,
                CHECK ((status = 'reported') = (report IS NOT NULL AND finished_at IS NOT NULL))
            );
            CREATE INDEX routine_hits_recent ON routine_hits(routine_id, created_at DESC);
        ",
    },
    Migration {
        version: 6,
        name: "hit_outcomes",
        sql: include_str!("outcomes.sql"),
    },
    Migration {
        version: 7,
        name: "admission",
        sql: include_str!("admission.sql"),
    },
    Migration {
        version: 8,
        name: "webhook_authority",
        sql: include_str!("webhook_authority.sql"),
    },
    Migration {
        version: 9,
        name: "report_preview",
        sql: "
            UPDATE routine_hits SET report = substr(report, 1,
                min(160, instr(report || char(10), char(10)) - 1,
                         instr(report || char(13), char(13)) - 1))
            WHERE status = 'reported';
        ",
    },
];

/// Copy-rehearsed schema migration plan for the `routines` namespace inside `bots.sqlite`.
pub(crate) const ROUTINES_SCHEMA_PLAN: SchemaPlan = SchemaPlan {
    namespace: "routines",
    migrations: ROUTINES_MIGRATIONS,
};

/// Decrypted webhook endpoint material loaded from `routine_webhook_endpoints`.
#[derive(Debug, Clone)]
pub struct WebhookEndpointRecord {
    pub route_id: WebhookRouteId,
    pub routine_id: RoutineId,
    pub bot_id: BotId,
    pub environment_id: EnvironmentId,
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
pub(crate) struct UpsertWebhookEndpoint {
    pub route_id: WebhookRouteId,
    pub routine_id: RoutineId,
    pub bot_id: BotId,
    pub environment_id: EnvironmentId,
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
pub(crate) struct InboundDeliveryRecord {
    pub delivery_id: WebhookDeliveryId,
    pub routine_id: RoutineId,
    pub received_at: i64,
    pub coalesced_count: u32,
    pub payload_summary: Option<String>,
    pub webhook_verified: bool,
}

/// Parameters for inserting a new Routine.
#[derive(Debug, Clone)]
pub(crate) struct InsertRoutineParams {
    pub id: RoutineId,
    pub environment_id: EnvironmentId,
    pub bot_id: BotId,
    pub name: String,
    pub instructions: String,
    pub trigger: RoutineTrigger,
    pub enabled: bool,
    pub cooldown_ms: i64,
    pub next_run_at: Option<i64>,
    pub webhook: Option<UpsertWebhookEndpoint>,
    pub now_ms: i64,
}

pub(crate) fn insert_routine_tx(
    tx: &Connection,
    input: &InsertRoutineParams,
) -> Result<(), StoreError> {
    let trigger_kind = input.trigger.kind();
    let trigger_json = encode_trigger_json(&input.trigger)?;
    tx.execute(
        "INSERT INTO routine_routines (
                    id, environment_id, bot_id, name, instructions, trigger_kind, trigger_json,
                    enabled, cooldown_ms, last_notified_at, last_fired_at,
                    next_run_at, version, created_at, updated_at
                 ) VALUES (
                    ?1, ?2, ?3, ?4, ?5, ?6, ?7,
                    ?8, ?9, NULL, NULL,
                    ?10, 1, ?11, ?11
                 )",
        params![
            input.id.as_str(),
            input.environment_id.as_str(),
            input.bot_id.as_str(),
            input.name,
            input.instructions,
            trigger_kind,
            trigger_json,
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
                    params![input.id.as_str(), input.now_ms],
                )?;
    }

    Ok(())
}

pub(crate) struct RecordHit {
    pub operation_id: sigo_types::id::OperationId,
    pub hit: RoutineHit,
    pub routine: RoutineSummary,
    pub starter: Option<std::sync::Arc<dyn crate::RoutineTurnPort>>,
    pub trigger_input: String,
    pub webhook_verified: bool,
    pub next_run_at: Patch<Option<i64>>,
    pub delivery_id: Option<WebhookDeliveryId>,
}

/// Parameters for updating an existing Routine with CAS version guard.
#[derive(Debug, Clone)]
pub(crate) struct UpdateRoutineParams {
    pub routine_id: RoutineId,
    pub expected_version: Option<u32>,
    pub name: Option<String>,
    pub instructions: Option<String>,
    pub trigger: Option<RoutineTrigger>,
    pub enabled: Option<bool>,
    pub cooldown_ms: Option<i64>,
    pub next_run_at: Patch<Option<i64>>,
    pub upsert_webhook: Option<UpsertWebhookEndpoint>,
    pub delete_webhook: bool,
    pub now_ms: i64,
}

/// CAS mutation outcome.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum CasFailure {
    NotFound,
    VersionConflict,
}

/// Thread-safe Routines SQLite WAL store sharing `bots.sqlite` with `BotStore`.
#[derive(Clone)]
pub(crate) struct RoutineStore {
    sqlite: SqliteStore,
    vault: RoutineVault,
}

impl RoutineStore {
    /// Wraps an already-migrated `sqlite` (`bots.sqlite`) authored by the Runtime schema shell.
    pub(crate) fn open(sqlite: SqliteStore, vault: RoutineVault) -> Self {
        Self { sqlite, vault }
    }

    /// Finish v4 with the same cron parser as writes, before publishing any wakes.
    /// A crash leaves the marker in place for the next open.
    pub(crate) async fn migrate_schedules(&self) -> Result<(), StoreError> {
        self.sqlite
            .write_async(|conn| {
                let tx = conn.transaction()?;
                let schedules = {
                    let mut stmt = tx.prepare(
                        "SELECT id, trigger_json FROM routine_routines
                    WHERE disabled_reason = 'schedule_pending_validation'",
                    )?;
                    stmt.query_map([], |row| {
                        Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
                    })?
                    .collect::<Result<Vec<_>, _>>()?
                };
                for (id, json) in schedules {
                    let RoutineTrigger::Schedule(schedule) = serde_json::from_str(&json)
                        .map_err(|e| StoreError::Io(std::io::Error::other(e)))?
                    else {
                        continue;
                    };
                    if crate::validate_schedule_trigger(&schedule).is_err() {
                        tx.execute(
                            "UPDATE routine_routines SET enabled = 0, next_run_at = NULL,
                        disabled_reason = ?1, version = version + 1 WHERE id = ?2",
                            params![SCHEDULE_REASON, id],
                        )?;
                    } else {
                        tx.execute(
                            "UPDATE routine_routines SET disabled_reason = NULL WHERE id = ?1",
                            [id],
                        )?;
                    }
                }
                tx.commit()?;
                Ok(())
            })
            .await
    }

    pub(crate) fn vault(&self) -> &RoutineVault {
        &self.vault
    }

    pub(crate) async fn list_routines(
        &self,
        bot_id: Option<&BotId>,
    ) -> Result<Vec<RoutineSummary>, StoreError> {
        let bot_id = bot_id.cloned();
        self.sqlite
            .read_async(move |conn| {
                let mut out = Vec::new();
                if let Some(ref bid) = bot_id {
                    let mut stmt = conn.prepare(
                        "SELECT id, environment_id, bot_id, name, instructions, trigger_kind,
                            trigger_json, enabled, cooldown_ms, last_notified_at,
                            last_fired_at, next_run_at, version, created_at, updated_at, disabled_reason
                     FROM routine_routines
                     WHERE bot_id = ?1
                     ORDER BY created_at ASC",
                    )?;
                    let rows = stmt.query_map(params![bid.as_str()], map_routine_row)?;
                    for r in rows {
                        out.push(r?);
                    }
                } else {
                    let mut stmt = conn.prepare(
                        "SELECT id, environment_id, bot_id, name, instructions, trigger_kind,
                            trigger_json, enabled, cooldown_ms, last_notified_at,
                            last_fired_at, next_run_at, version, created_at, updated_at, disabled_reason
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
            .await
    }

    pub(crate) async fn get_routine(
        &self,
        routine_id: &RoutineId,
    ) -> Result<Option<RoutineSummary>, StoreError> {
        let routine_id = routine_id.to_owned();
        self.sqlite
            .read_async(move |conn| query_routine_by_id(conn, &routine_id))
            .await
    }

    pub(crate) async fn list_due_routines(
        &self,
        trigger_kind: &str,
        now_ms: i64,
    ) -> Result<Vec<RoutineSummary>, StoreError> {
        let kind = trigger_kind.to_owned();
        self.sqlite
            .read_async(move |conn| {
                let mut stmt = conn.prepare(
                "SELECT r.id, r.environment_id, r.bot_id, r.name, r.instructions, r.trigger_kind,
                        r.trigger_json, r.enabled, r.cooldown_ms, r.last_notified_at,
                        r.last_fired_at, r.next_run_at, r.version, r.created_at, r.updated_at,
                        r.disabled_reason
                 FROM routine_routines r
                 WHERE r.enabled = 1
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
            .await
    }

    /// Lists `(bot_id, next_run_at)` for every enabled schedule or condition routine due to wake.
    pub(crate) async fn list_scheduled_wakes(&self) -> Result<Vec<(BotId, i64)>, StoreError> {
        self.sqlite
            .read_async(move |conn| {
                let mut stmt = conn.prepare(
                    "SELECT bot_id, next_run_at
                 FROM routine_routines
                 WHERE enabled = 1
                   AND trigger_kind IN ('schedule', 'condition')
                   AND next_run_at IS NOT NULL",
                )?;
                let rows = stmt.query_map([], |row| {
                    Ok((sigo_store::row_id(row, 0)?, row.get::<_, i64>(1)?))
                })?;
                let mut out = Vec::new();
                for row in rows {
                    out.push(row?);
                }
                Ok(out)
            })
            .await
    }

    pub(crate) async fn insert_routine(
        &self,
        mut input: InsertRoutineParams,
    ) -> Result<RoutineSummary, StoreError> {
        let vault = self.vault.clone();

        let encrypted_webhook = if let Some(wh) = input.webhook.take() {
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

        self.sqlite
            .write_async(move |conn| {
                let tx = conn.transaction()?;
                insert_routine_tx(&tx, &input)?;
                if let Some((wh, priv_enc, hmac_enc)) = encrypted_webhook {
                    upsert_webhook_tx(&tx, &wh, &priv_enc, hmac_enc.as_deref())?;
                }

                let routine = query_routine_by_id(&tx, &input.id)?.ok_or_else(|| {
                    StoreError::Io(std::io::Error::other("inserted routine missing"))
                })?;
                tx.commit()?;
                Ok(routine)
            })
            .await
    }

    pub(crate) async fn update_routine(
        &self,
        input: UpdateRoutineParams,
    ) -> Result<Result<RoutineSummary, CasFailure>, StoreError> {
        let vault = self.vault.clone();
        let encoded_trigger = match input.trigger.as_ref() {
            Some(t) => Some((t.kind().to_owned(), encode_trigger_json(t)?)),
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

        self.sqlite.write_async(move |conn| {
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
                Some((kind, json)) => (kind, Some(json)),
                None => (current.trigger.kind().to_owned(), None),
            };
            let next_enabled = input.enabled.unwrap_or(current.enabled);
            let next_cooldown = input.cooldown_ms.unwrap_or(current.cooldown_ms);
            let next_run_at = match input.next_run_at {
                Patch::Set(explicit) => explicit,
                Patch::Keep => current.next_run_at,
            };

            let changed = tx.execute(
                "UPDATE routine_routines
                 SET name = ?1,
                     instructions = ?2,
                     trigger_kind = ?3,
                     trigger_json = coalesce(?4, trigger_json),
                     disabled_reason = CASE WHEN ?4 IS NULL AND NOT ?5 THEN disabled_reason END,
                     consecutive_failures = CASE WHEN ?5 AND NOT enabled THEN 0 ELSE consecutive_failures END,
                     enabled = ?5,
                     cooldown_ms = ?6,
                     next_run_at = ?7,
                     version = version + 1,
                     updated_at = ?8
                 WHERE id = ?9 AND version = ?10",
                params![
                    next_name,
                    next_instructions,
                    next_kind,
                    next_trigger_json,
                    i32::from(next_enabled),
                    next_cooldown,
                    next_run_at,
                    input.now_ms,
                    input.routine_id.as_str(),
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
                    params![input.routine_id.as_str(), input.now_ms],
                )?;
            }

            if let Some((wh, priv_enc, hmac_enc)) = encrypted_webhook {
                upsert_webhook_tx(&tx, &wh, &priv_enc, hmac_enc.as_deref())?;
            } else if input.delete_webhook {
                tx.execute(
                    "DELETE FROM routine_webhook_endpoints WHERE routine_id = ?1",
                    params![input.routine_id.as_str()],
                )?;
            }

            invalidate_proposals_tx(&tx, &input.routine_id, input.now_ms)?;

            let updated = query_routine_by_id(&tx, &input.routine_id)?.ok_or_else(|| {
                StoreError::Io(std::io::Error::other("updated routine missing"))
            })?;
            tx.commit()?;
            Ok(Ok(updated))
        }).await
    }

    /// Turns off a due Routine whose condition has nothing it can watch.
    pub(crate) async fn turn_off_without_source(
        &self,
        routine_id: &RoutineId,
        now_ms: i64,
    ) -> Result<(), StoreError> {
        let routine_id = routine_id.clone();
        self.sqlite
            .write_async(move |conn| {
                conn.execute(
                    "UPDATE routine_routines
                     SET enabled = 0, next_run_at = NULL, disabled_reason = ?1,
                         version = version + 1, updated_at = ?2
                     WHERE id = ?3",
                    params![CONDITION_SOURCE_REMOVED_REASON, now_ms, routine_id.as_str()],
                )?;
                Ok(())
            })
            .await
    }

    pub(crate) async fn delete_routine(
        &self,
        starter: Option<std::sync::Arc<dyn crate::RoutineTurnPort>>,
        routine_id: &RoutineId,
        expected_version: Option<u32>,
        now_ms: i64,
    ) -> Result<Result<(), CasFailure>, StoreError> {
        let routine_id = routine_id.to_owned();
        self.sqlite
            .write_async(move |conn| {
                let tx = conn.transaction()?;
                let existing: Option<u32> = tx
                    .query_row(
                        "SELECT version FROM routine_routines WHERE id = ?1",
                        params![routine_id.as_str()],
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
                admission::prune_tx(&tx, &routine_id, starter.as_deref(), true)?;
                invalidate_proposals_tx(&tx, &routine_id, now_ms)?;
                let changed = if let Some(exp) = expected_version {
                    tx.execute(
                        "DELETE FROM routine_routines WHERE id = ?1 AND version = ?2",
                        params![routine_id.as_str(), exp],
                    )?
                } else {
                    tx.execute(
                        "DELETE FROM routine_routines WHERE id = ?1",
                        params![routine_id.as_str()],
                    )?
                };
                if changed == 0 {
                    return Ok(Err(CasFailure::VersionConflict));
                }
                tx.commit()?;
                Ok(Ok(()))
            })
            .await
    }
}

pub(crate) struct InsertRoutineProposal {
    pub id: RoutineProposalId,
    pub bot_id: BotId,
    pub card_id: Option<DecisionCardId>,
    pub action: String,
    pub target_routine_id: Option<RoutineId>,
    pub expected_version: Option<u32>,
    pub proposal_json: String,
    pub now_ms: i64,
}

#[derive(Debug, Clone)]
pub(crate) struct RoutineProposalRecord {
    pub id: RoutineProposalId,
    pub bot_id: BotId,
    pub proposal_json: String,
    pub status: String,
    pub stale_reason: Option<String>,
}
