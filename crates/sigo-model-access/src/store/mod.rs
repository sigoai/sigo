//! SQLite WAL persistence for Model Access inside shared `<state_dir>/bots.sqlite`.
//!
//! Shares `BotStore::sqlite()` (1 dedicated writer thread, `query_only` reader pool, explicit
//! `PRAGMA cache_size`) and uses copy-rehearsed migrations in the `"model-access"` namespace.
use sigo_store::row_id;
use sigo_types::id::{BotId, CredentialId, EnvironmentId, ModelId};

use std::path::Path;

use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::{Deserialize, Serialize};
use sigo_protocol::model_access::v1::DetectedCliAgent;
use sigo_store::{Migration, SchemaPlan, SqliteStore, StoreError, rehearse_and_apply};
use sigo_types::secret::{SecretKey32, SecretString};
use sigo_types::time::UnixMs;
use uuid::Uuid;

mod quota;

use super::catalog::{brain_adapter_for_cli_kind, extract_key_last4};
use super::crypto::{credential_aad, load_or_create_master_key, open_envelope, seal_envelope};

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
pub(crate) const MODEL_ACCESS_SCHEMA_PLAN: SchemaPlan = SchemaPlan {
    namespace: "model-access",
    migrations: MODEL_ACCESS_MIGRATIONS,
};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StoredSlotTarget {
    pub mode: String,
    pub provider: String,
    pub model_id: ModelId,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub credential_id: Option<CredentialId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cli_kind: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effort: Option<String>,
}

impl TryFrom<sigo_protocol::model_access::v1::ModelSlotTarget> for StoredSlotTarget {
    type Error = sigo_types::id::IdError;

    fn try_from(
        target: sigo_protocol::model_access::v1::ModelSlotTarget,
    ) -> Result<Self, Self::Error> {
        Ok(Self {
            mode: target.mode,
            provider: target.provider,
            model_id: target.model_id.parse()?,
            credential_id: (!target.credential_id.is_empty())
                .then(|| target.credential_id.parse())
                .transpose()?,
            cli_kind: (!target.cli_kind.is_empty()).then_some(target.cli_kind),
            effort: (!target.effort.is_empty()).then_some(target.effort),
        })
    }
}

impl From<StoredSlotTarget> for sigo_protocol::model_access::v1::ModelSlotTarget {
    fn from(target: StoredSlotTarget) -> Self {
        Self {
            mode: target.mode,
            provider: target.provider,
            model_id: target.model_id.into_inner(),
            credential_id: target
                .credential_id
                .map(CredentialId::into_inner)
                .unwrap_or_default(),
            cli_kind: target.cli_kind.unwrap_or_default(),
            effort: target.effort.unwrap_or_default(),
        }
    }
}

#[derive(Debug, Clone)]
pub(crate) struct StoredCredential {
    pub id: CredentialId,
    pub environment_id: EnvironmentId,
    pub provider: String,
    pub mode: String,
    pub base_url: String,
    pub key_last4: String,
    pub status: String,
    pub has_checked_at: bool,
    pub checked_at: i64,
    pub region: String,
    pub protocol: String,
    pub created_at: i64,
    pub updated_at: i64,
}
impl From<StoredCredential> for sigo_protocol::model_access::v1::ModelCredentialSummary {
    fn from(value: StoredCredential) -> Self {
        Self {
            id: value.id.into_inner(),
            environment_id: value.environment_id.into_inner(),
            provider: value.provider,
            mode: value.mode,
            base_url: value.base_url,
            key_last4: value.key_last4,
            status: value.status,
            has_checked_at: value.has_checked_at,
            checked_at: value.checked_at,
            region: value.region,
            protocol: value.protocol,
            created_at: value.created_at,
            updated_at: value.updated_at,
        }
    }
}
#[derive(Debug, Clone)]
pub(crate) struct SlotConfig {
    pub bot_id: BotId,
    pub brain: Option<StoredSlotTarget>,
    pub routine_cheap: Option<StoredSlotTarget>,
    pub updated_at: i64,
}
impl From<SlotConfig> for sigo_protocol::model_access::v1::ModelSlotConfig {
    fn from(value: SlotConfig) -> Self {
        Self {
            bot_id: value.bot_id.into_inner(),
            brain: value.brain.map(Into::into),
            routine_cheap: value.routine_cheap.map(Into::into),
            updated_at: value.updated_at,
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
    pub checked_at: Option<UnixMs>,
    pub region: Option<String>,
    pub protocol: Option<String>,
    pub now_ms: UnixMs,
}

#[derive(Debug, Clone)]
pub(crate) struct ReplaceCredentialSecretInput {
    pub id: CredentialId,
    pub api_key: SecretString,
    pub status: String,
    pub checked_at: i64,
    pub region: Option<String>,
    pub now_ms: i64,
}

#[derive(Debug, Clone)]
pub(crate) struct UpdateCredentialCheckInput {
    pub id: CredentialId,
    pub status: String,
    pub checked_at: i64,
    pub region: Option<String>,
    pub now_ms: i64,
}

#[derive(Debug, Clone)]
pub(crate) struct UpsertQuotaWindowInput {
    pub subscription_key: String,
    pub status: String,
    pub exhausted_at: Option<i64>,
    pub resets_at: Option<i64>,
    pub probe_count: u32,
    pub reason: Option<String>,
    pub affected_bot_ids: Vec<BotId>,
    pub now_ms: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum DisconnectCredentialOutcome {
    NotFound,
    InUse(Vec<BotId>),
    Disconnected(Vec<BotId>),
}

pub(crate) use crate::error::ModelAccessError as ModelStoreError;

/// Thread-safe Model Access SQLite store sharing `bots.sqlite` with `BotStore`.
#[derive(Clone)]
pub(crate) struct ModelAccessStore {
    sqlite: SqliteStore,
    environment_id: EnvironmentId,
    master_key: SecretKey32,
}

impl ModelAccessStore {
    /// Applies rehearsed `model-access` migrations on `sqlite` and loads/creates `model-master.key`.
    pub(crate) async fn open(
        sqlite: SqliteStore,
        state_dir: &Path,
        environment_id: EnvironmentId,
    ) -> Result<Self, ModelStoreError> {
        let master_key = load_or_create_master_key(state_dir)?;
        let db_path = sqlite.path().to_path_buf();
        sqlite
            .write_async(move |conn| {
                rehearse_and_apply(&db_path, conn, &MODEL_ACCESS_SCHEMA_PLAN)?;
                Ok(())
            })
            .await?;
        Ok(Self {
            sqlite,
            environment_id,
            master_key,
        })
    }

    pub(crate) fn environment_id(&self) -> &EnvironmentId {
        &self.environment_id
    }

    pub(crate) async fn list_credentials(&self) -> Result<Vec<StoredCredential>, ModelStoreError> {
        let env_id = self.environment_id.clone();
        Ok(self
            .sqlite
            .read_async(move |conn| {
                let mut stmt = conn.prepare(
                    "SELECT id, environment_id, provider, mode, base_url, key_last4,
                        status, checked_at, region, protocol, created_at, updated_at
                 FROM model_credentials
                 WHERE environment_id = ?1
                 ORDER BY updated_at DESC, id ASC",
                )?;
                let rows = stmt.query_map(params![env_id.as_str()], map_credential_row)?;
                let mut out = Vec::new();
                for row in rows {
                    out.push(row?);
                }
                Ok(out)
            })
            .await?)
    }

    pub(crate) async fn get_credential(
        &self,
        id: &CredentialId,
    ) -> Result<Option<StoredCredential>, ModelStoreError> {
        let id = id.to_owned();
        let env_id = self.environment_id.clone();
        Ok(self
            .sqlite
            .read_async(move |conn| query_credential_by_id(conn, &id, &env_id))
            .await?)
    }

    pub(crate) async fn read_decrypted_secret(
        &self,
        id: &CredentialId,
    ) -> Result<Option<SecretString>, ModelStoreError> {
        let id_owned = id.to_owned();
        let env_id = self.environment_id.clone();
        let encrypted: Option<String> = self.sqlite.read_async(move |conn| {
            let row = conn
                .query_row(
                    "SELECT encrypted_key_json FROM model_credentials WHERE id = ?1 AND environment_id = ?2",
                    params![id_owned.as_str(), env_id.as_str()],
                    |r| r.get(0),
                )
                .optional()?;
            Ok(row)
        }).await?;
        let Some(envelope_json) = encrypted else {
            return Ok(None);
        };
        let aad = credential_aad(&self.environment_id, id);
        let secret = open_envelope(&envelope_json, &self.master_key, &aad)?;
        Ok(Some(secret))
    }

    pub(crate) async fn save_credential(
        &self,
        input: SaveCredentialInput,
    ) -> Result<StoredCredential, ModelStoreError> {
        let id: CredentialId = format!("cred_{}", short_hex_12())
            .parse()
            .map_err(|err| StoreError::Io(std::io::Error::other(err)))?;
        let key_last4 = extract_key_last4(input.api_key.expose_secret());
        let aad = credential_aad(&self.environment_id, &id);
        let encrypted = seal_envelope(input.api_key.expose_secret(), &self.master_key, &aad)?;
        let env_id = self.environment_id.clone();
        let provider = input.provider.clone();

        let res = self
            .sqlite
            .write_async(move |conn| {
                conn.execute(
                    "INSERT INTO model_credentials (
                    id, environment_id, provider, mode, base_url,
                    key_last4, status, checked_at, region, protocol,
                    encrypted_key_json, created_at, updated_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
                    params![
                        id.as_str(),
                        env_id.as_str(),
                        input.provider,
                        input.mode,
                        input.base_url,
                        key_last4,
                        input.status,
                        input.checked_at.map(|time| time.0),
                        input.region,
                        input.protocol,
                        encrypted,
                        input.now_ms.0,
                        input.now_ms.0,
                    ],
                )?;
                query_credential_by_id(conn, &id, &env_id)?.ok_or_else(|| {
                    StoreError::Io(std::io::Error::other("credential reload failed"))
                })
            })
            .await;

        match res {
            Ok(summary) => Ok(summary),
            Err(StoreError::Sqlite(ref err)) if is_unique_constraint(err) => {
                Err(ModelStoreError::ProviderConflict(provider))
            }
            Err(err) => Err(ModelStoreError::Store(err)),
        }
    }

    pub(crate) async fn replace_credential_secret(
        &self,
        input: ReplaceCredentialSecretInput,
    ) -> Result<Option<StoredCredential>, ModelStoreError> {
        let key_last4 = extract_key_last4(input.api_key.expose_secret());
        let aad = credential_aad(&self.environment_id, &input.id);
        let encrypted = seal_envelope(input.api_key.expose_secret(), &self.master_key, &aad)?;
        let env_id = self.environment_id.clone();

        Ok(self
            .sqlite
            .write_async(move |conn| {
                let existing_region: Option<Option<String>> = conn
                .query_row(
                    "SELECT region FROM model_credentials WHERE id = ?1 AND environment_id = ?2",
                    params![input.id.as_str(), env_id.as_str()],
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
                        input.id.as_str(),
                        env_id.as_str(),
                    ],
                )?;
                query_credential_by_id(conn, &input.id, &env_id)
            })
            .await?)
    }

    pub(crate) async fn update_credential_check_status(
        &self,
        input: UpdateCredentialCheckInput,
    ) -> Result<Option<StoredCredential>, ModelStoreError> {
        let env_id = self.environment_id.clone();
        Ok(self
            .sqlite
            .write_async(move |conn| {
                let existing_region: Option<Option<String>> = conn
                .query_row(
                    "SELECT region FROM model_credentials WHERE id = ?1 AND environment_id = ?2",
                    params![input.id.as_str(), env_id.as_str()],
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
                        input.id.as_str(),
                        env_id.as_str(),
                    ],
                )?;
                query_credential_by_id(conn, &input.id, &env_id)
            })
            .await?)
    }

    pub(crate) async fn disconnect_credential(
        &self,
        credential_id: &CredentialId,
        replacement: Option<StoredSlotTarget>,
        now_ms: i64,
    ) -> Result<DisconnectCredentialOutcome, ModelStoreError> {
        let credential_id = credential_id.to_owned();
        let env_id = self.environment_id.clone();
        Ok(self
            .sqlite
            .write_async(move |conn| {
                let tx = conn.transaction()?;
                let exists: Option<String> = tx
                    .query_row(
                        "SELECT id FROM model_credentials WHERE id = ?1 AND environment_id = ?2",
                        params![credential_id.as_str(), env_id.as_str()],
                        |r| r.get(0),
                    )
                    .optional()?;
                if exists.is_none() {
                    return Ok(DisconnectCredentialOutcome::NotFound);
                }

                let raw_models = query_raw_bot_models(&tx)?;
                let mut affected = Vec::new();
                for row in raw_models {
                    let uses_brain = row.brain.credential_id.as_ref() == Some(&credential_id);
                    let uses_routine = row
                        .routine_override
                        .as_ref()
                        .and_then(|r| r.credential_id.as_ref())
                        == Some(&credential_id);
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
                    let rep_stored = rep;
                    for item in affected {
                        let next_brain =
                            if item.brain.credential_id.as_ref() == Some(&credential_id) {
                                rep_stored.clone()
                            } else {
                                item.brain
                            };
                        let next_routine = item.routine_override.map(|r| {
                            if r.credential_id.as_ref() == Some(&credential_id) {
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
                            params![brain_json, routine_json, now_ms, item.bot_id.as_str()],
                        )?;
                        updated_bot_ids.push(item.bot_id);
                    }
                }

                tx.execute(
                    "DELETE FROM model_credentials WHERE id = ?1 AND environment_id = ?2",
                    params![credential_id.as_str(), env_id.as_str()],
                )?;
                tx.commit()?;
                Ok(DisconnectCredentialOutcome::Disconnected(updated_bot_ids))
            })
            .await?)
    }

    pub(crate) async fn get_bot_model(
        &self,
        bot_id: &BotId,
    ) -> Result<Option<SlotConfig>, ModelStoreError> {
        let bot_id = bot_id.to_owned();
        Ok(self
            .sqlite
            .read_async(move |conn| query_bot_model_by_id(conn, &bot_id))
            .await?)
    }

    pub(crate) async fn get_routine_model_override(
        &self,
        bot_id: &BotId,
    ) -> Result<Option<StoredSlotTarget>, ModelStoreError> {
        let bot_id = bot_id.to_owned();
        Ok(self
            .sqlite
            .read_async(move |conn| {
                let row: Option<Option<String>> = conn
                    .query_row(
                        "SELECT routine_cheap_json FROM model_bot_models WHERE bot_id = ?1",
                        params![bot_id.as_str()],
                        |r| r.get(0),
                    )
                    .optional()?;
                match row.flatten() {
                    Some(raw) => {
                        let parsed: StoredSlotTarget = serde_json::from_str(&raw)
                            .map_err(|e| StoreError::Io(std::io::Error::other(e)))?;
                        Ok(Some(parsed))
                    }
                    None => Ok(None),
                }
            })
            .await?)
    }

    pub(crate) async fn list_bot_models(&self) -> Result<Vec<SlotConfig>, ModelStoreError> {
        Ok(self
            .sqlite
            .read_async(move |conn| {
                let raw = query_raw_bot_models(conn)?;
                Ok(raw.into_iter().map(raw_to_slot_config).collect())
            })
            .await?)
    }

    pub(crate) async fn upsert_bot_model(
        &self,
        bot_id: &BotId,
        brain: &StoredSlotTarget,
        routine_cheap: Option<&StoredSlotTarget>,
        now_ms: i64,
    ) -> Result<SlotConfig, ModelStoreError> {
        let bot_id = bot_id.to_owned();
        let brain_json =
            serde_json::to_string(brain).map_err(|e| StoreError::Io(std::io::Error::other(e)))?;
        let routine_json = routine_cheap
            .map(serde_json::to_string)
            .transpose()
            .map_err(|e| StoreError::Io(std::io::Error::other(e)))?;
        Ok(self
            .sqlite
            .write_async(move |conn| {
                conn.execute(
                "INSERT INTO model_bot_models (bot_id, brain_json, routine_cheap_json, updated_at)
                 VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT(bot_id) DO UPDATE SET
                   brain_json = excluded.brain_json,
                   routine_cheap_json = excluded.routine_cheap_json,
                   updated_at = excluded.updated_at",
                params![bot_id.as_str(), brain_json, routine_json, now_ms],
            )?;
                query_bot_model_by_id(conn, &bot_id)?
                    .ok_or_else(|| StoreError::Io(std::io::Error::other("bot model reload failed")))
            })
            .await?)
    }

    pub(crate) async fn list_cli_detections(
        &self,
    ) -> Result<Vec<DetectedCliAgent>, ModelStoreError> {
        Ok(self
            .sqlite
            .read_async(move |conn| {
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
            })
            .await?)
    }

    pub(crate) async fn save_cli_detections(
        &self,
        agents: &[DetectedCliAgent],
    ) -> Result<(), ModelStoreError> {
        let agents = agents.to_vec();
        Ok(self
            .sqlite
            .write_async(move |conn| {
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
                            agent.id.as_str(),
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
            })
            .await?)
    }
}

struct RawBotModelRow {
    bot_id: BotId,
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
            row_id::<BotId>(r, 0)?,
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

fn raw_to_slot_config(raw: RawBotModelRow) -> SlotConfig {
    let brain = raw.brain;
    let routine_cheap = raw.routine_override.unwrap_or_else(|| brain.clone());
    SlotConfig {
        bot_id: raw.bot_id,
        brain: Some(brain),
        routine_cheap: Some(routine_cheap),
        updated_at: raw.updated_at,
    }
}

fn query_bot_model_by_id(
    conn: &Connection,
    bot_id: &BotId,
) -> Result<Option<SlotConfig>, StoreError> {
    let row: Option<(BotId, String, Option<String>, i64)> = conn
        .query_row(
            "SELECT bot_id, brain_json, routine_cheap_json, updated_at
             FROM model_bot_models WHERE bot_id = ?1",
            params![bot_id.as_str()],
            |r| Ok((row_id(r, 0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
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
    id: &CredentialId,
    env_id: &EnvironmentId,
) -> Result<Option<StoredCredential>, StoreError> {
    let row = conn
        .query_row(
            "SELECT id, environment_id, provider, mode, base_url, key_last4,
                    status, checked_at, region, protocol, created_at, updated_at
             FROM model_credentials
             WHERE id = ?1 AND environment_id = ?2",
            params![id.as_str(), env_id.as_str()],
            map_credential_row,
        )
        .optional()?;
    Ok(row)
}

fn map_credential_row(row: &Row<'_>) -> rusqlite::Result<StoredCredential> {
    let base_url: Option<String> = row.get(4)?;
    let checked_at: Option<i64> = row.get(7)?;
    let region: Option<String> = row.get(8)?;
    let protocol: Option<String> = row.get(9)?;
    Ok(StoredCredential {
        id: row_id(row, 0)?,
        environment_id: row_id(row, 1)?,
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
    let id = row.get::<_, String>(0)?;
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

    #[tokio::test]
    async fn bot_model_slot_persists_effort_round_trip() {
        let dir = std::env::temp_dir().join(format!("sigo-model-store-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700)).unwrap();
        }
        let sqlite =
            SqliteStore::open(dir.join("bots.sqlite"), None, StoreConfig::default()).unwrap();
        let store = ModelAccessStore::open(sqlite, &dir, "env_test".parse().unwrap())
            .await
            .unwrap();

        let brain = StoredSlotTarget {
            mode: "subscription_cli".to_owned(),
            provider: "claude-agent-sdk".to_owned(),
            model_id: "opus".parse().unwrap(),
            credential_id: None,
            cli_kind: Some("claude-code".to_owned()),
            effort: Some("xhigh".to_owned()),
        };
        let saved = store
            .upsert_bot_model(&"bot_1".parse().unwrap(), &brain, None, 1_000)
            .await
            .unwrap();
        assert_eq!(
            saved.brain.as_ref().unwrap().effort.as_deref(),
            Some("xhigh")
        );

        let loaded = store
            .get_bot_model(&"bot_1".parse().unwrap())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(loaded.brain.as_ref().unwrap().model_id.as_str(), "opus");
        assert_eq!(
            loaded.brain.as_ref().unwrap().effort.as_deref(),
            Some("xhigh")
        );
        let _ = std::fs::remove_dir_all(&dir);
    }
}
