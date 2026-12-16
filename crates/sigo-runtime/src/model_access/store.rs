//! SQLite WAL persistence for Model Access inside shared `<state_dir>/bots.sqlite`.
//!
//! Shares `BotStore::sqlite()` (1 dedicated writer thread, `query_only` reader pool, explicit
//! `PRAGMA cache_size`) and uses copy-rehearsed migrations in the `"model-access"` namespace.

use std::collections::BTreeSet;
use std::path::Path;

use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::{Deserialize, Serialize};
use sigo_protocol::model_access::v1::{
    CoalescedQuotaEvent, DetectedCliAgent, ModelCredentialSummary, ModelSlotConfig,
    ModelSlotTarget, QuotaWindowState,
};
use sigo_store::{Migration, SchemaPlan, SqliteStore, StoreError, rehearse_and_apply};
use sigo_types::secret::{SecretKey32, SecretString};
use uuid::Uuid;

use super::catalog::{brain_adapter_for_cli_kind, extract_key_last4};
use super::crypto::{
    EnvelopeCryptoError, credential_aad, load_or_create_master_key, open_envelope, seal_envelope,
};

const MIG_V8_SQL: &str = "
CREATE TABLE IF NOT EXISTS model_credentials (
    id TEXT PRIMARY KEY,
    environment_id TEXT NOT NULL,
    provider TEXT NOT NULL,
    mode TEXT NOT NULL,
    base_url TEXT,
    key_last4 TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'unverified',
    checked_at INTEGER,
    region TEXT,
    protocol TEXT,
    encrypted_key_json TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS model_credentials_env_idx
    ON model_credentials(environment_id, updated_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS model_credentials_env_provider_uniq
    ON model_credentials(environment_id, provider)
    WHERE provider <> 'custom';

CREATE TABLE IF NOT EXISTS model_bot_models (
    bot_id TEXT PRIMARY KEY,
    brain_json TEXT NOT NULL,
    routine_cheap_json TEXT,
    updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS model_quota_windows (
    subscription_key TEXT PRIMARY KEY,
    environment_id TEXT NOT NULL,
    status TEXT NOT NULL,
    exhausted_at INTEGER,
    resets_at INTEGER,
    probe_count INTEGER NOT NULL DEFAULT 0,
    reason TEXT,
    affected_bot_ids_json TEXT NOT NULL DEFAULT '[]',
    updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS model_quota_windows_status_idx
    ON model_quota_windows(status, resets_at ASC);

CREATE TABLE IF NOT EXISTS model_quota_queue (
    id TEXT PRIMARY KEY,
    subscription_key TEXT NOT NULL,
    target_key TEXT NOT NULL,
    bot_id TEXT NOT NULL,
    task_id TEXT,
    routine_id TEXT,
    source TEXT NOT NULL,
    entity_key TEXT NOT NULL,
    latest_payload_json TEXT NOT NULL,
    event_count INTEGER NOT NULL DEFAULT 1,
    first_seen_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL,
    UNIQUE(subscription_key, target_key, source, entity_key)
);

CREATE INDEX IF NOT EXISTS model_quota_queue_sub_idx
    ON model_quota_queue(subscription_key, target_key);

CREATE TABLE IF NOT EXISTS model_host_runtimes (
    agent_id TEXT PRIMARY KEY,
    binary TEXT NOT NULL,
    display_name TEXT NOT NULL,
    status TEXT NOT NULL,
    executable_path TEXT,
    version TEXT,
    updated_at INTEGER NOT NULL
);
";

const MODEL_ACCESS_MIGRATIONS: &[Migration] = &[Migration {
    version: 8,
    name: "ensure_model_access_v8_tables",
    sql: MIG_V8_SQL,
}];

/// Copy-rehearsed schema migration plan for the `model-access` namespace inside `bots.sqlite`.
pub const MODEL_ACCESS_SCHEMA_PLAN: SchemaPlan = SchemaPlan {
    namespace: "model-access",
    migrations: MODEL_ACCESS_MIGRATIONS,
};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredSlotTarget {
    mode: String,
    provider: String,
    model_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    credential_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    cli_kind: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    effort: Option<String>,
}

impl From<&ModelSlotTarget> for StoredSlotTarget {
    fn from(target: &ModelSlotTarget) -> Self {
        Self {
            mode: target.mode.clone(),
            provider: target.provider.clone(),
            model_id: target.model_id.clone(),
            credential_id: (!target.credential_id.is_empty()).then(|| target.credential_id.clone()),
            cli_kind: (!target.cli_kind.is_empty()).then(|| target.cli_kind.clone()),
            effort: (!target.effort.is_empty()).then(|| target.effort.clone()),
        }
    }
}

impl From<StoredSlotTarget> for ModelSlotTarget {
    fn from(target: StoredSlotTarget) -> Self {
        Self {
            mode: target.mode,
            provider: target.provider,
            model_id: target.model_id,
            credential_id: target.credential_id.unwrap_or_default(),
            cli_kind: target.cli_kind.unwrap_or_default(),
            effort: target.effort.unwrap_or_default(),
        }
    }
}

#[derive(Debug, Clone)]
pub struct SaveCredentialInput {
    pub provider: String,
    pub mode: String,
    pub api_key: SecretString,
    pub base_url: Option<String>,
    pub status: String,
    pub checked_at: Option<i64>,
    pub region: Option<String>,
    pub protocol: Option<String>,
    pub now_ms: i64,
}

#[derive(Debug, Clone)]
pub struct ReplaceCredentialSecretInput {
    pub id: String,
    pub api_key: SecretString,
    pub status: String,
    pub checked_at: i64,
    pub region: Option<String>,
    pub now_ms: i64,
}

#[derive(Debug, Clone)]
pub struct UpdateCredentialCheckInput {
    pub id: String,
    pub status: String,
    pub checked_at: i64,
    pub region: Option<String>,
    pub now_ms: i64,
}

#[derive(Debug, Clone)]
pub struct UpsertQuotaWindowInput {
    pub subscription_key: String,
    pub status: String,
    pub exhausted_at: Option<i64>,
    pub resets_at: Option<i64>,
    pub probe_count: u32,
    pub reason: Option<String>,
    pub affected_bot_ids: Vec<String>,
    pub now_ms: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DisconnectCredentialOutcome {
    NotFound,
    InUse(Vec<String>),
    Disconnected(Vec<String>),
}

#[derive(Debug, thiserror::Error)]
pub enum ModelStoreError {
    #[error("store error: {0}")]
    Store(#[from] StoreError),
    #[error("crypto error: {0}")]
    Crypto(#[from] EnvelopeCryptoError),
    #[error("provider credential conflict: {0}")]
    ProviderConflict(String),
}

/// Thread-safe Model Access SQLite store sharing `bots.sqlite` with `BotStore`.
#[derive(Clone)]
pub struct ModelAccessStore {
    sqlite: SqliteStore,
    environment_id: String,
    master_key: SecretKey32,
}

impl ModelAccessStore {
    /// Applies rehearsed `model-access` migrations on `sqlite` and loads/creates `model-master.key`.
    pub fn open(
        sqlite: SqliteStore,
        state_dir: &Path,
        environment_id: String,
    ) -> Result<Self, ModelStoreError> {
        let master_key = load_or_create_master_key(state_dir)?;
        let db_path = sqlite.path().to_path_buf();
        sqlite.write(move |conn| {
            rehearse_and_apply(&db_path, conn, &MODEL_ACCESS_SCHEMA_PLAN)?;
            Ok(())
        })?;
        Ok(Self {
            sqlite,
            environment_id,
            master_key,
        })
    }

    pub fn environment_id(&self) -> &str {
        &self.environment_id
    }

    pub fn list_credentials(&self) -> Result<Vec<ModelCredentialSummary>, ModelStoreError> {
        let env_id = self.environment_id.clone();
        Ok(self.sqlite.read(move |conn| {
            let mut stmt = conn.prepare(
                "SELECT id, environment_id, provider, mode, base_url, key_last4,
                        status, checked_at, region, protocol, created_at, updated_at
                 FROM model_credentials
                 WHERE environment_id = ?1
                 ORDER BY updated_at DESC, id ASC",
            )?;
            let rows = stmt.query_map(params![env_id], map_credential_row)?;
            let mut out = Vec::new();
            for row in rows {
                out.push(row?);
            }
            Ok(out)
        })?)
    }

    pub fn get_credential(
        &self,
        id: &str,
    ) -> Result<Option<ModelCredentialSummary>, ModelStoreError> {
        let id = id.to_owned();
        let env_id = self.environment_id.clone();
        Ok(self
            .sqlite
            .read(move |conn| query_credential_by_id(conn, &id, &env_id))?)
    }

    pub fn read_decrypted_secret(&self, id: &str) -> Result<Option<SecretString>, ModelStoreError> {
        let id_owned = id.to_owned();
        let env_id = self.environment_id.clone();
        let encrypted: Option<String> = self.sqlite.read(move |conn| {
            let row = conn
                .query_row(
                    "SELECT encrypted_key_json FROM model_credentials WHERE id = ?1 AND environment_id = ?2",
                    params![id_owned, env_id],
                    |r| r.get(0),
                )
                .optional()?;
            Ok(row)
        })?;
        let Some(envelope_json) = encrypted else {
            return Ok(None);
        };
        let aad = credential_aad(&self.environment_id, id);
        let secret = open_envelope(&envelope_json, &self.master_key, &aad)?;
        Ok(Some(secret))
    }

    pub fn save_credential(
        &self,
        input: SaveCredentialInput,
    ) -> Result<ModelCredentialSummary, ModelStoreError> {
        let id = format!("cred_{}", short_hex_12());
        let key_last4 = extract_key_last4(input.api_key.expose_secret());
        let aad = credential_aad(&self.environment_id, &id);
        let encrypted = seal_envelope(input.api_key.expose_secret(), &self.master_key, &aad)?;
        let env_id = self.environment_id.clone();
        let provider = input.provider.clone();

        let res = self.sqlite.write(move |conn| {
            conn.execute(
                "INSERT INTO model_credentials (
                    id, environment_id, provider, mode, base_url,
                    key_last4, status, checked_at, region, protocol,
                    encrypted_key_json, created_at, updated_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
                params![
                    id,
                    env_id,
                    input.provider,
                    input.mode,
                    input.base_url,
                    key_last4,
                    input.status,
                    input.checked_at,
                    input.region,
                    input.protocol,
                    encrypted,
                    input.now_ms,
                    input.now_ms,
                ],
            )?;
            query_credential_by_id(conn, &id, &env_id)?
                .ok_or_else(|| StoreError::Io(std::io::Error::other("credential reload failed")))
        });

        match res {
            Ok(summary) => Ok(summary),
            Err(StoreError::Sqlite(ref err)) if is_unique_constraint(err) => {
                Err(ModelStoreError::ProviderConflict(provider))
            }
            Err(err) => Err(ModelStoreError::Store(err)),
        }
    }

    pub fn replace_credential_secret(
        &self,
        input: ReplaceCredentialSecretInput,
    ) -> Result<Option<ModelCredentialSummary>, ModelStoreError> {
        let key_last4 = extract_key_last4(input.api_key.expose_secret());
        let aad = credential_aad(&self.environment_id, &input.id);
        let encrypted = seal_envelope(input.api_key.expose_secret(), &self.master_key, &aad)?;
        let env_id = self.environment_id.clone();

        Ok(self.sqlite.write(move |conn| {
            let existing_region: Option<Option<String>> = conn
                .query_row(
                    "SELECT region FROM model_credentials WHERE id = ?1 AND environment_id = ?2",
                    params![input.id, env_id],
                    |r| r.get(0),
                )
                .optional()?;
            let Some(prev_region) = existing_region else {
                return Ok(None);
            };
            let next_region = input.region.or(prev_region);
            conn.execute(
                "UPDATE model_credentials
                 SET key_last4 = ?1,
                     status = ?2,
                     checked_at = ?3,
                     region = ?4,
                     encrypted_key_json = ?5,
                     updated_at = ?6
                 WHERE id = ?7 AND environment_id = ?8",
                params![
                    key_last4,
                    input.status,
                    input.checked_at,
                    next_region,
                    encrypted,
                    input.now_ms,
                    input.id,
                    env_id,
                ],
            )?;
            query_credential_by_id(conn, &input.id, &env_id)
        })?)
    }

    pub fn update_credential_check_status(
        &self,
        input: UpdateCredentialCheckInput,
    ) -> Result<Option<ModelCredentialSummary>, ModelStoreError> {
        let env_id = self.environment_id.clone();
        Ok(self.sqlite.write(move |conn| {
            let existing_region: Option<Option<String>> = conn
                .query_row(
                    "SELECT region FROM model_credentials WHERE id = ?1 AND environment_id = ?2",
                    params![input.id, env_id],
                    |r| r.get(0),
                )
                .optional()?;
            let Some(prev_region) = existing_region else {
                return Ok(None);
            };
            let next_region = input.region.or(prev_region);
            conn.execute(
                "UPDATE model_credentials
                 SET status = ?1,
                     checked_at = ?2,
                     region = ?3,
                     updated_at = ?4
                 WHERE id = ?5 AND environment_id = ?6",
                params![
                    input.status,
                    input.checked_at,
                    next_region,
                    input.now_ms,
                    input.id,
                    env_id,
                ],
            )?;
            query_credential_by_id(conn, &input.id, &env_id)
        })?)
    }

    pub fn disconnect_credential(
        &self,
        credential_id: &str,
        replacement: Option<ModelSlotTarget>,
        now_ms: i64,
    ) -> Result<DisconnectCredentialOutcome, ModelStoreError> {
        let credential_id = credential_id.to_owned();
        let env_id = self.environment_id.clone();
        Ok(self.sqlite.write(move |conn| {
            let tx = conn.transaction()?;
            let exists: Option<String> = tx
                .query_row(
                    "SELECT id FROM model_credentials WHERE id = ?1 AND environment_id = ?2",
                    params![credential_id, env_id],
                    |r| r.get(0),
                )
                .optional()?;
            if exists.is_none() {
                return Ok(DisconnectCredentialOutcome::NotFound);
            }

            let raw_models = query_raw_bot_models(&tx)?;
            let mut affected = Vec::new();
            for row in raw_models {
                let uses_brain = row.brain.credential_id.as_deref() == Some(credential_id.as_str());
                let uses_routine = row
                    .routine_override
                    .as_ref()
                    .and_then(|r| r.credential_id.as_deref())
                    == Some(credential_id.as_str());
                if uses_brain || uses_routine {
                    affected.push(row);
                }
            }

            if !affected.is_empty() && replacement.is_none() {
                return Ok(DisconnectCredentialOutcome::InUse(
                    affected.into_iter().map(|r| r.bot_id).collect(),
                ));
            }

            let mut updated_bot_ids = Vec::new();
            if let Some(ref rep) = replacement {
                let rep_stored = StoredSlotTarget::from(rep);
                for item in affected {
                    let next_brain =
                        if item.brain.credential_id.as_deref() == Some(credential_id.as_str()) {
                            rep_stored.clone()
                        } else {
                            item.brain
                        };
                    let next_routine = item.routine_override.map(|r| {
                        if r.credential_id.as_deref() == Some(credential_id.as_str()) {
                            rep_stored.clone()
                        } else {
                            r
                        }
                    });
                    let brain_json = serde_json::to_string(&next_brain)
                        .map_err(|e| StoreError::Io(std::io::Error::other(e)))?;
                    let routine_json = next_routine
                        .as_ref()
                        .map(serde_json::to_string)
                        .transpose()
                        .map_err(|e| StoreError::Io(std::io::Error::other(e)))?;
                    tx.execute(
                        "UPDATE model_bot_models
                         SET brain_json = ?1, routine_cheap_json = ?2, updated_at = ?3
                         WHERE bot_id = ?4",
                        params![brain_json, routine_json, now_ms, item.bot_id],
                    )?;
                    updated_bot_ids.push(item.bot_id);
                }
            }

            tx.execute(
                "DELETE FROM model_credentials WHERE id = ?1 AND environment_id = ?2",
                params![credential_id, env_id],
            )?;
            tx.commit()?;
            Ok(DisconnectCredentialOutcome::Disconnected(updated_bot_ids))
        })?)
    }

    pub fn get_bot_model(&self, bot_id: &str) -> Result<Option<ModelSlotConfig>, ModelStoreError> {
        let bot_id = bot_id.to_owned();
        Ok(self
            .sqlite
            .read(move |conn| query_bot_model_by_id(conn, &bot_id))?)
    }

    pub fn get_routine_model_override(
        &self,
        bot_id: &str,
    ) -> Result<Option<ModelSlotTarget>, ModelStoreError> {
        let bot_id = bot_id.to_owned();
        Ok(self.sqlite.read(move |conn| {
            let row: Option<Option<String>> = conn
                .query_row(
                    "SELECT routine_cheap_json FROM model_bot_models WHERE bot_id = ?1",
                    params![bot_id],
                    |r| r.get(0),
                )
                .optional()?;
            match row.flatten() {
                Some(raw) => {
                    let parsed: StoredSlotTarget = serde_json::from_str(&raw)
                        .map_err(|e| StoreError::Io(std::io::Error::other(e)))?;
                    Ok(Some(ModelSlotTarget::from(parsed)))
                }
                None => Ok(None),
            }
        })?)
    }

    pub fn list_bot_models(&self) -> Result<Vec<ModelSlotConfig>, ModelStoreError> {
        Ok(self.sqlite.read(|conn| {
            let raw = query_raw_bot_models(conn)?;
            Ok(raw.into_iter().map(raw_to_slot_config).collect())
        })?)
    }

    pub fn upsert_bot_model(
        &self,
        bot_id: &str,
        brain: &ModelSlotTarget,
        routine_cheap: Option<&ModelSlotTarget>,
        now_ms: i64,
    ) -> Result<ModelSlotConfig, ModelStoreError> {
        let bot_id = bot_id.to_owned();
        let brain_json = serde_json::to_string(&StoredSlotTarget::from(brain))
            .map_err(|e| StoreError::Io(std::io::Error::other(e)))?;
        let routine_json = routine_cheap
            .map(|r| serde_json::to_string(&StoredSlotTarget::from(r)))
            .transpose()
            .map_err(|e| StoreError::Io(std::io::Error::other(e)))?;
        Ok(self.sqlite.write(move |conn| {
            conn.execute(
                "INSERT INTO model_bot_models (bot_id, brain_json, routine_cheap_json, updated_at)
                 VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT(bot_id) DO UPDATE SET
                   brain_json = excluded.brain_json,
                   routine_cheap_json = excluded.routine_cheap_json,
                   updated_at = excluded.updated_at",
                params![bot_id, brain_json, routine_json, now_ms],
            )?;
            query_bot_model_by_id(conn, &bot_id)?
                .ok_or_else(|| StoreError::Io(std::io::Error::other("bot model reload failed")))
        })?)
    }

    pub fn list_cli_detections(&self) -> Result<Vec<DetectedCliAgent>, ModelStoreError> {
        Ok(self.sqlite.read(|conn| {
            let mut stmt = conn.prepare(
                "SELECT agent_id, binary, display_name, status, executable_path, version, updated_at
                 FROM model_host_runtimes
                 ORDER BY agent_id ASC",
            )?;
            let rows = stmt.query_map([], map_host_runtime_row)?;
            let mut out = Vec::new();
            for row in rows {
                out.push(row?);
            }
            Ok(out)
        })?)
    }

    pub fn save_cli_detections(&self, agents: &[DetectedCliAgent]) -> Result<(), ModelStoreError> {
        let agents = agents.to_vec();
        Ok(self.sqlite.write(move |conn| {
            let tx = conn.transaction()?;
            for agent in agents {
                let executable_path =
                    (!agent.executable_path.is_empty()).then_some(agent.executable_path);
                let version = (!agent.version.is_empty()).then_some(agent.version);
                tx.execute(
                    "INSERT INTO model_host_runtimes (
                        agent_id, binary, display_name, status, executable_path, version, updated_at
                     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
                     ON CONFLICT(agent_id) DO UPDATE SET
                        binary = excluded.binary,
                        display_name = excluded.display_name,
                        status = excluded.status,
                        executable_path = excluded.executable_path,
                        version = excluded.version,
                        updated_at = excluded.updated_at",
                    params![
                        agent.id,
                        agent.binary,
                        agent.display_name,
                        agent.status,
                        executable_path,
                        version,
                        agent.updated_at,
                    ],
                )?;
            }
            tx.commit()?;
            Ok(())
        })?)
    }

    pub fn list_quota_windows(&self) -> Result<Vec<QuotaWindowState>, ModelStoreError> {
        Ok(self.sqlite.read(|conn| {
            let mut stmt = conn.prepare(
                "SELECT subscription_key, environment_id, status, exhausted_at, resets_at,
                        probe_count, reason, affected_bot_ids_json, updated_at
                 FROM model_quota_windows
                 ORDER BY updated_at DESC, subscription_key ASC",
            )?;
            let rows: Vec<RawQuotaWindowRow> = stmt
                .query_map([], map_raw_quota_window_row)?
                .collect::<Result<Vec<_>, _>>()?;
            let mut out = Vec::with_capacity(rows.len());
            for raw in rows {
                out.push(raw_to_quota_window(raw, conn)?);
            }
            Ok(out)
        })?)
    }

    pub fn get_quota_window(
        &self,
        subscription_key: &str,
    ) -> Result<Option<QuotaWindowState>, ModelStoreError> {
        let key = subscription_key.to_owned();
        Ok(self
            .sqlite
            .read(move |conn| query_quota_window_by_key(conn, &key))?)
    }

    pub fn upsert_quota_window(
        &self,
        input: UpsertQuotaWindowInput,
    ) -> Result<QuotaWindowState, ModelStoreError> {
        let env_id = self.environment_id.clone();
        let deduped: Vec<String> = input
            .affected_bot_ids
            .into_iter()
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect();
        let affected_json = serde_json::to_string(&deduped)
            .map_err(|e| StoreError::Io(std::io::Error::other(e)))?;

        Ok(self.sqlite.write(move |conn| {
            conn.execute(
                "INSERT INTO model_quota_windows (
                    subscription_key, environment_id, status, exhausted_at, resets_at,
                    probe_count, reason, affected_bot_ids_json, updated_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
                 ON CONFLICT(subscription_key) DO UPDATE SET
                    status = excluded.status,
                    exhausted_at = excluded.exhausted_at,
                    resets_at = excluded.resets_at,
                    probe_count = excluded.probe_count,
                    reason = excluded.reason,
                    affected_bot_ids_json = excluded.affected_bot_ids_json,
                    updated_at = excluded.updated_at",
                params![
                    input.subscription_key,
                    env_id,
                    input.status,
                    input.exhausted_at,
                    input.resets_at,
                    input.probe_count,
                    input.reason,
                    affected_json,
                    input.now_ms,
                ],
            )?;
            query_quota_window_by_key(conn, &input.subscription_key)?
                .ok_or_else(|| StoreError::Io(std::io::Error::other("quota window reload failed")))
        })?)
    }

    pub fn list_queued_events(&self) -> Result<Vec<CoalescedQuotaEvent>, ModelStoreError> {
        Ok(self.sqlite.read(|conn| {
            let mut stmt = conn.prepare(
                "SELECT id, subscription_key, target_key, bot_id, task_id, routine_id,
                        source, entity_key, latest_payload_json, event_count,
                        first_seen_at, last_seen_at
                 FROM model_quota_queue
                 ORDER BY first_seen_at ASC",
            )?;
            let rows = stmt.query_map([], map_quota_queue_row)?;
            let mut out = Vec::new();
            for row in rows {
                out.push(row?);
            }
            Ok(out)
        })?)
    }

    /// Atomically drains queued events for `subscription_key` and resets the window to `ok`.
    pub fn clear_quota_window(
        &self,
        subscription_key: &str,
        now_ms: i64,
    ) -> Result<(QuotaWindowState, u32), ModelStoreError> {
        let key = subscription_key.to_owned();
        let env_id = self.environment_id.clone();
        Ok(self.sqlite.write(move |conn| {
            let tx = conn.transaction()?;
            let mut stmt = tx.prepare(
                "SELECT DISTINCT target_key FROM model_quota_queue WHERE subscription_key = ?1",
            )?;
            let batch_count = stmt
                .query_map(params![key], |r| r.get::<_, String>(0))?
                .count() as u32;
            drop(stmt);

            tx.execute(
                "DELETE FROM model_quota_queue WHERE subscription_key = ?1",
                params![key],
            )?;
            tx.execute(
                "INSERT INTO model_quota_windows (
                    subscription_key, environment_id, status, exhausted_at, resets_at,
                    probe_count, reason, affected_bot_ids_json, updated_at
                 ) VALUES (?1, ?2, 'ok', NULL, NULL, 0, NULL, '[]', ?3)
                 ON CONFLICT(subscription_key) DO UPDATE SET
                    status = 'ok',
                    exhausted_at = NULL,
                    resets_at = NULL,
                    probe_count = 0,
                    reason = NULL,
                    affected_bot_ids_json = '[]',
                    updated_at = excluded.updated_at",
                params![key, env_id, now_ms],
            )?;
            let window = query_quota_window_by_key(&tx, &key)?.ok_or_else(|| {
                StoreError::Io(std::io::Error::other("quota window reload failed"))
            })?;
            tx.commit()?;
            Ok((window, batch_count))
        })?)
    }

    /// Resets any exhausted quota windows whose `resets_at <= now_ms`. Returns count flushed.
    pub fn flush_due_quota_windows(&self, now_ms: i64) -> Result<usize, ModelStoreError> {
        let due_keys: Vec<String> = self.sqlite.read(move |conn| {
            let mut stmt = conn.prepare(
                "SELECT subscription_key FROM model_quota_windows
                 WHERE status = 'exhausted' AND resets_at IS NOT NULL AND resets_at <= ?1",
            )?;
            let rows = stmt.query_map(params![now_ms], |r| r.get(0))?;
            let mut keys = Vec::new();
            for row in rows {
                keys.push(row?);
            }
            Ok(keys)
        })?;
        for key in &due_keys {
            let _ = self.clear_quota_window(key, now_ms)?;
        }
        Ok(due_keys.len())
    }

    /// Computes earliest `resets_at` among exhausted windows, or `None` when none are exhausted.
    pub fn earliest_quota_wake_at(&self) -> Result<Option<i64>, ModelStoreError> {
        Ok(self.sqlite.read(|conn| {
            let min: Option<Option<i64>> = conn
                .query_row(
                    "SELECT MIN(resets_at) FROM model_quota_windows
                     WHERE status = 'exhausted' AND resets_at IS NOT NULL",
                    [],
                    |r| r.get(0),
                )
                .optional()?;
            Ok(min.flatten())
        })?)
    }
}

struct RawBotModelRow {
    bot_id: String,
    brain: StoredSlotTarget,
    routine_override: Option<StoredSlotTarget>,
    updated_at: i64,
}

fn query_raw_bot_models(conn: &Connection) -> Result<Vec<RawBotModelRow>, StoreError> {
    let mut stmt = conn.prepare(
        "SELECT bot_id, brain_json, routine_cheap_json, updated_at
         FROM model_bot_models
         ORDER BY bot_id ASC",
    )?;
    let rows = stmt.query_map([], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, Option<String>>(2)?,
            r.get::<_, i64>(3)?,
        ))
    })?;
    let mut out = Vec::new();
    for row in rows {
        let (bot_id, brain_json, routine_json, updated_at) = row?;
        let brain: StoredSlotTarget = serde_json::from_str(&brain_json)
            .map_err(|e| StoreError::Io(std::io::Error::other(e)))?;
        let routine_override = routine_json
            .map(|raw| serde_json::from_str::<StoredSlotTarget>(&raw))
            .transpose()
            .map_err(|e| StoreError::Io(std::io::Error::other(e)))?;
        out.push(RawBotModelRow {
            bot_id,
            brain,
            routine_override,
            updated_at,
        });
    }
    Ok(out)
}

fn raw_to_slot_config(raw: RawBotModelRow) -> ModelSlotConfig {
    let brain = ModelSlotTarget::from(raw.brain);
    let routine_cheap = raw
        .routine_override
        .map(ModelSlotTarget::from)
        .unwrap_or_else(|| brain.clone());
    ModelSlotConfig {
        bot_id: raw.bot_id,
        brain: Some(brain),
        routine_cheap: Some(routine_cheap),
        updated_at: raw.updated_at,
    }
}

fn query_bot_model_by_id(
    conn: &Connection,
    bot_id: &str,
) -> Result<Option<ModelSlotConfig>, StoreError> {
    let row: Option<(String, String, Option<String>, i64)> = conn
        .query_row(
            "SELECT bot_id, brain_json, routine_cheap_json, updated_at
             FROM model_bot_models WHERE bot_id = ?1",
            params![bot_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()?;
    let Some((bot_id, brain_json, routine_json, updated_at)) = row else {
        return Ok(None);
    };
    let brain: StoredSlotTarget =
        serde_json::from_str(&brain_json).map_err(|e| StoreError::Io(std::io::Error::other(e)))?;
    let routine_override = routine_json
        .map(|raw| serde_json::from_str::<StoredSlotTarget>(&raw))
        .transpose()
        .map_err(|e| StoreError::Io(std::io::Error::other(e)))?;
    Ok(Some(raw_to_slot_config(RawBotModelRow {
        bot_id,
        brain,
        routine_override,
        updated_at,
    })))
}

fn query_credential_by_id(
    conn: &Connection,
    id: &str,
    env_id: &str,
) -> Result<Option<ModelCredentialSummary>, StoreError> {
    let row = conn
        .query_row(
            "SELECT id, environment_id, provider, mode, base_url, key_last4,
                    status, checked_at, region, protocol, created_at, updated_at
             FROM model_credentials
             WHERE id = ?1 AND environment_id = ?2",
            params![id, env_id],
            map_credential_row,
        )
        .optional()?;
    Ok(row)
}

fn map_credential_row(row: &Row<'_>) -> rusqlite::Result<ModelCredentialSummary> {
    let base_url: Option<String> = row.get(4)?;
    let checked_at: Option<i64> = row.get(7)?;
    let region: Option<String> = row.get(8)?;
    let protocol: Option<String> = row.get(9)?;
    Ok(ModelCredentialSummary {
        id: row.get(0)?,
        environment_id: row.get(1)?,
        provider: row.get(2)?,
        mode: row.get(3)?,
        base_url: base_url.unwrap_or_default(),
        key_last4: row.get(5)?,
        status: row.get(6)?,
        has_checked_at: checked_at.is_some(),
        checked_at: checked_at.unwrap_or(0),
        region: region.unwrap_or_default(),
        protocol: protocol.unwrap_or_default(),
        created_at: row.get(10)?,
        updated_at: row.get(11)?,
    })
}

fn map_host_runtime_row(row: &Row<'_>) -> rusqlite::Result<DetectedCliAgent> {
    let id: String = row.get(0)?;
    let binary: String = row.get(1)?;
    let display_name: String = row.get(2)?;
    let status: String = row.get(3)?;
    let executable_path: Option<String> = row.get(4)?;
    let version: Option<String> = row.get(5)?;
    let updated_at: i64 = row.get(6)?;
    Ok(DetectedCliAgent {
        detected: status != "not_found",
        brain_adapter_kind: brain_adapter_for_cli_kind(&id).to_owned(),
        coding_run_command: binary.clone(),
        id,
        binary,
        display_name,
        status,
        executable_path: executable_path.unwrap_or_default(),
        version: version.unwrap_or_default(),
        updated_at,
    })
}

struct RawQuotaWindowRow {
    subscription_key: String,
    environment_id: String,
    status: String,
    exhausted_at: Option<i64>,
    resets_at: Option<i64>,
    probe_count: u32,
    reason: Option<String>,
    affected_bot_ids_json: String,
    updated_at: i64,
}

fn map_raw_quota_window_row(row: &Row<'_>) -> rusqlite::Result<RawQuotaWindowRow> {
    Ok(RawQuotaWindowRow {
        subscription_key: row.get(0)?,
        environment_id: row.get(1)?,
        status: row.get(2)?,
        exhausted_at: row.get(3)?,
        resets_at: row.get(4)?,
        probe_count: row.get(5)?,
        reason: row.get(6)?,
        affected_bot_ids_json: row.get(7)?,
        updated_at: row.get(8)?,
    })
}

fn raw_to_quota_window(
    raw: RawQuotaWindowRow,
    conn: &Connection,
) -> Result<QuotaWindowState, StoreError> {
    let queued_count: u32 = conn
        .query_row(
            "SELECT COALESCE(SUM(event_count), 0) FROM model_quota_queue WHERE subscription_key = ?1",
            params![raw.subscription_key],
            |r| r.get(0),
        )
        .unwrap_or(0);
    let affected_bot_ids: Vec<String> =
        serde_json::from_str(&raw.affected_bot_ids_json).unwrap_or_default();
    Ok(QuotaWindowState {
        subscription_key: raw.subscription_key,
        environment_id: raw.environment_id,
        status: raw.status,
        has_exhausted_at: raw.exhausted_at.is_some(),
        exhausted_at: raw.exhausted_at.unwrap_or(0),
        has_resets_at: raw.resets_at.is_some(),
        resets_at: raw.resets_at.unwrap_or(0),
        probe_count: raw.probe_count,
        has_reason: raw.reason.is_some(),
        reason: raw.reason.unwrap_or_default(),
        affected_bot_ids,
        queued_count,
        updated_at: raw.updated_at,
    })
}

fn query_quota_window_by_key(
    conn: &Connection,
    subscription_key: &str,
) -> Result<Option<QuotaWindowState>, StoreError> {
    let raw = conn
        .query_row(
            "SELECT subscription_key, environment_id, status, exhausted_at, resets_at,
                    probe_count, reason, affected_bot_ids_json, updated_at
             FROM model_quota_windows WHERE subscription_key = ?1",
            params![subscription_key],
            map_raw_quota_window_row,
        )
        .optional()?;
    match raw {
        Some(r) => Ok(Some(raw_to_quota_window(r, conn)?)),
        None => Ok(None),
    }
}

fn map_quota_queue_row(row: &Row<'_>) -> rusqlite::Result<CoalescedQuotaEvent> {
    let task_id: Option<String> = row.get(4)?;
    let routine_id: Option<String> = row.get(5)?;
    Ok(CoalescedQuotaEvent {
        id: row.get(0)?,
        subscription_key: row.get(1)?,
        target_key: row.get(2)?,
        bot_id: row.get(3)?,
        task_id: task_id.unwrap_or_default(),
        routine_id: routine_id.unwrap_or_default(),
        source: row.get(6)?,
        entity_key: row.get(7)?,
        latest_payload_json: row.get(8)?,
        event_count: row.get(9)?,
        first_seen_at: row.get(10)?,
        last_seen_at: row.get(11)?,
    })
}

fn is_unique_constraint(err: &rusqlite::Error) -> bool {
    matches!(
        err,
        rusqlite::Error::SqliteFailure(inner, _)
            if inner.code == rusqlite::ErrorCode::ConstraintViolation
                && (inner.extended_code.get() == rusqlite::ffi::SQLITE_CONSTRAINT_UNIQUE
                    || inner.extended_code.get() == rusqlite::ffi::SQLITE_CONSTRAINT_PRIMARYKEY)
    )
}

fn short_hex_12() -> String {
    let mut buf = Uuid::encode_buffer();
    let hex = Uuid::new_v4().simple().encode_lower(&mut buf);
    hex[..12].to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;
    use sigo_store::StoreConfig;

    #[test]
    fn bot_model_slot_persists_effort_round_trip() {
        let dir = std::env::temp_dir().join(format!("sigo-model-store-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700)).unwrap();
        }
        let sqlite =
            SqliteStore::open(dir.join("bots.sqlite"), None, StoreConfig::default()).unwrap();
        let store = ModelAccessStore::open(sqlite, &dir, "env_test".to_owned()).unwrap();

        let brain = ModelSlotTarget {
            mode: "subscription_cli".to_owned(),
            provider: "claude-agent-sdk".to_owned(),
            model_id: "opus".to_owned(),
            credential_id: String::new(),
            cli_kind: "claude-code".to_owned(),
            effort: "xhigh".to_owned(),
        };
        let saved = store
            .upsert_bot_model("bot_1", &brain, None, 1_000)
            .unwrap();
        assert_eq!(saved.brain.as_ref().unwrap().effort, "xhigh");

        let loaded = store.get_bot_model("bot_1").unwrap().unwrap();
        assert_eq!(loaded.brain.as_ref().unwrap().model_id, "opus");
        assert_eq!(loaded.brain.as_ref().unwrap().effort, "xhigh");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
