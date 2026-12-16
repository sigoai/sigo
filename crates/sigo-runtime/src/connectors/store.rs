//! SQLite WAL store for Connectors (`conn_*` tables inside `bots.sqlite`) using `sigo-store`.

use std::collections::HashMap;
use std::path::Path;

use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sigo_protocol::connectors::v1::{
    ConnectionGrant, ConnectionView, McpFrozenManifest, McpFrozenTool,
};
use sigo_store::{Migration, SchemaPlan, SqliteStore, StoreError, rehearse_and_apply};
use sigo_types::secret::SecretString;
use thiserror::Error;
use uuid::Uuid;
use zeroize::Zeroizing;

use crate::connectors::vault::{ConnectorVault, EncryptedSecretEnvelope, VaultError, build_aad};

pub const UNREADABLE_CREDENTIAL: &str =
    "The stored credential could not be read. Reconnect to continue.";

const MIG_V1_SQL: &str = "
CREATE TABLE IF NOT EXISTS conn_connections (
    id TEXT PRIMARY KEY,
    environment_id TEXT NOT NULL,
    connector_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    display_name TEXT NOT NULL,
    external_account_id TEXT NOT NULL,
    external_account_label TEXT NOT NULL,
    api_base_url TEXT NOT NULL,
    scopes_json TEXT NOT NULL,
    status TEXT NOT NULL,
    last_error TEXT,
    mcp_server_url TEXT,
    key_version INTEGER,
    wrapped_dek TEXT,
    dek_iv TEXT,
    dek_tag TEXT,
    secret_ciphertext TEXT,
    secret_iv TEXT,
    secret_tag TEXT,
    authorized_at INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE (environment_id, connector_id, external_account_id)
);

CREATE INDEX IF NOT EXISTS conn_connections_env_idx
    ON conn_connections (environment_id, connector_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS conn_oauth_states (
    state TEXT PRIMARY KEY,
    environment_id TEXT NOT NULL,
    connector_id TEXT NOT NULL,
    bot_id TEXT,
    code_verifier TEXT NOT NULL,
    redirect_uri TEXT NOT NULL,
    return_to TEXT NOT NULL,
    api_base_url TEXT NOT NULL,
    oauth_token_url TEXT NOT NULL,
    client_id TEXT NOT NULL,
    scopes_json TEXT NOT NULL,
    grant_level TEXT,
    own_write_auto INTEGER NOT NULL DEFAULT 1,
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS conn_oauth_states_exp_idx
    ON conn_oauth_states (expires_at);

CREATE TABLE IF NOT EXISTS conn_grants (
    bot_id TEXT NOT NULL,
    connection_id TEXT NOT NULL,
    level TEXT NOT NULL,
    own_write_auto INTEGER NOT NULL DEFAULT 1,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (bot_id, connection_id),
    FOREIGN KEY (connection_id) REFERENCES conn_connections(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS conn_grants_conn_idx
    ON conn_grants (connection_id);

CREATE TABLE IF NOT EXISTS conn_mcp_manifests (
    connection_id TEXT PRIMARY KEY,
    server_url TEXT NOT NULL,
    server_name TEXT NOT NULL,
    manifest_hash TEXT NOT NULL,
    tools_json TEXT NOT NULL,
    has_drift INTEGER NOT NULL DEFAULT 0,
    approved_at INTEGER NOT NULL,
    approved_by TEXT NOT NULL,
    last_checked_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    FOREIGN KEY (connection_id) REFERENCES conn_connections(id) ON DELETE CASCADE
);
";

const CONNECTORS_MIGRATIONS: &[Migration] = &[Migration {
    version: 1,
    name: "connectors_initial_schema",
    sql: MIG_V1_SQL,
}];

/// Copy-rehearsed schema migration plan for the `connectors` namespace inside `bots.sqlite`.
pub const CONNECTORS_SCHEMA_PLAN: SchemaPlan = SchemaPlan {
    namespace: "connectors",
    migrations: CONNECTORS_MIGRATIONS,
};

/// Decrypted secret payload stored envelope-encrypted inside `conn_connections`.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredConnectionSecret {
    #[serde(default)]
    pub access_token: Option<SecretString>,
    #[serde(default)]
    pub refresh_token: Option<SecretString>,
    #[serde(default)]
    pub token_type: Option<String>,
    #[serde(default)]
    pub expires_at: Option<i64>,
    #[serde(default)]
    pub bearer_token: Option<SecretString>,
}

/// Borrowed plaintext payload of [`StoredConnectionSecret`], built only to be encrypted.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ConnectionSecretPayload<'a> {
    #[serde(skip_serializing_if = "Option::is_none")]
    access_token: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    refresh_token: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    token_type: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    expires_at: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    bearer_token: Option<&'a str>,
}

/// Stored PKCE OAuth state row in `conn_oauth_states`.
#[derive(Debug, Clone)]
pub struct StoredOAuthState {
    pub state: String,
    pub connector_id: String,
    pub bot_id: Option<String>,
    pub code_verifier: SecretString,
    pub redirect_uri: String,
    pub return_to: String,
    pub api_base_url: String,
    pub oauth_token_url: String,
    pub client_id: String,
    pub scopes: Vec<String>,
    pub grant_level: Option<String>,
    pub own_write_auto: bool,
    pub expires_at: i64,
    pub created_at: i64,
}

#[derive(Debug, Clone)]
pub struct UpsertConnectionInput {
    pub connector_id: String,
    pub kind: String,
    pub display_name: String,
    pub external_account_id: String,
    pub external_account_label: String,
    pub api_base_url: String,
    pub scopes: Vec<String>,
    pub status: String,
    pub last_error: Option<String>,
    pub mcp_server_url: Option<String>,
    pub secret: Option<StoredConnectionSecret>,
    pub now_ms: i64,
}

#[derive(Debug, Clone)]
pub struct SetGrantInput {
    pub bot_id: String,
    pub connection_id: String,
    pub level: String,
    pub own_write_auto: bool,
    pub now_ms: i64,
}

#[derive(Debug, Error)]
pub enum ConnectorStoreError {
    #[error("sqlite error: {0}")]
    Store(#[from] StoreError),
    #[error("vault error: {0}")]
    Vault(#[from] VaultError),
    #[error("credential could not be decrypted or parsed")]
    CorruptedCredential,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredMcpFrozenTool {
    name: String,
    description: String,
    input_schema: Value,
    schema_hash: String,
    effect: String,
    enabled: bool,
    drifted: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    drift_summary: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    live_description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    live_input_schema: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    live_schema_hash: Option<String>,
}

impl From<&McpFrozenTool> for StoredMcpFrozenTool {
    fn from(tool: &McpFrozenTool) -> Self {
        let input_schema = serde_json::from_str(&tool.input_schema_json)
            .unwrap_or_else(|_| serde_json::json!({ "type": "object", "properties": {} }));
        let live_input_schema = tool
            .live_input_schema_json
            .as_deref()
            .and_then(|raw| serde_json::from_str(raw).ok());
        Self {
            name: tool.name.clone(),
            description: tool.description.clone(),
            input_schema,
            schema_hash: tool.schema_hash.clone(),
            effect: tool.effect.clone(),
            enabled: tool.enabled,
            drifted: tool.drifted,
            drift_summary: tool.drift_summary.clone(),
            live_description: tool.live_description.clone(),
            live_input_schema,
            live_schema_hash: tool.live_schema_hash.clone(),
        }
    }
}

impl From<StoredMcpFrozenTool> for McpFrozenTool {
    fn from(tool: StoredMcpFrozenTool) -> Self {
        let input_schema_json = serde_json::to_string(&tool.input_schema)
            .unwrap_or_else(|_| r#"{"type":"object","properties":{}}"#.to_owned());
        let live_input_schema_json = tool
            .live_input_schema
            .and_then(|v| serde_json::to_string(&v).ok());
        Self {
            name: tool.name,
            description: tool.description,
            input_schema_json,
            schema_hash: tool.schema_hash,
            effect: tool.effect,
            enabled: tool.enabled,
            drifted: tool.drifted,
            drift_summary: tool.drift_summary,
            live_description: tool.live_description,
            live_input_schema_json,
            live_schema_hash: tool.live_schema_hash,
        }
    }
}

/// Thread-safe Connectors SQLite store operating on `conn_*` tables inside `bots.sqlite`.
#[derive(Clone)]
pub struct ConnectorStore {
    sqlite: SqliteStore,
    vault: Option<ConnectorVault>,
    state_dir: std::path::PathBuf,
    environment_id: String,
}

impl ConnectorStore {
    /// Applies the copy-rehearsed `connectors` namespace migrations onto `sqlite` and initializes
    /// the local envelope-encryption vault without crashing if the vault key is unreadable.
    pub fn open(
        sqlite: SqliteStore,
        state_dir: &Path,
        environment_id: String,
    ) -> Result<Self, StoreError> {
        let db_path = sqlite.path().to_path_buf();
        sqlite.write(move |conn| {
            rehearse_and_apply(&db_path, conn, &CONNECTORS_SCHEMA_PLAN)?;
            Ok(())
        })?;
        // Never abort Runtime startup if the vault key file is corrupted; isolate it per-connector.
        let vault = ConnectorVault::load_or_create(state_dir).ok();
        Ok(Self {
            sqlite,
            vault,
            state_dir: state_dir.to_path_buf(),
            environment_id,
        })
    }

    pub fn environment_id(&self) -> &str {
        &self.environment_id
    }

    fn resolve_vault(&self) -> Result<ConnectorVault, VaultError> {
        if let Some(ref vault) = self.vault {
            return Ok(vault.clone());
        }
        ConnectorVault::load_or_create(&self.state_dir)
    }

    pub fn list_connections(&self) -> Result<Vec<ConnectionView>, StoreError> {
        let env_id = self.environment_id.clone();
        self.sqlite.read(|conn| {
            let manifests = load_all_manifests(conn)?;
            let mut stmt = conn.prepare(
                "SELECT id, environment_id, connector_id, kind, display_name,
                        external_account_id, external_account_label, api_base_url,
                        scopes_json, status, last_error, mcp_server_url,
                        authorized_at, updated_at
                 FROM conn_connections
                 WHERE environment_id = ?1
                 ORDER BY updated_at DESC, id ASC",
            )?;
            let rows =
                stmt.query_map(params![env_id], |row| map_connection_row(row, &manifests))?;
            let mut out = Vec::new();
            for row in rows {
                out.push(row?);
            }
            Ok(out)
        })
    }

    pub fn get_connection(
        &self,
        connection_id: &str,
    ) -> Result<Option<ConnectionView>, StoreError> {
        let env_id = self.environment_id.clone();
        let conn_id = connection_id.to_owned();
        self.sqlite
            .read(|conn| query_connection_by_id(conn, &env_id, &conn_id))
    }

    pub fn list_grants(&self, bot_id: Option<&str>) -> Result<Vec<ConnectionGrant>, StoreError> {
        let env_id = self.environment_id.clone();
        let bot_id = bot_id.map(str::to_owned);
        self.sqlite.read(|conn| {
            let mut out = Vec::new();
            if let Some(ref bot) = bot_id {
                let mut stmt = conn.prepare(
                    "SELECT g.bot_id, g.connection_id, g.level, g.own_write_auto, g.updated_at
                     FROM conn_grants g
                     INNER JOIN conn_connections c ON c.id = g.connection_id
                     WHERE c.environment_id = ?1 AND g.bot_id = ?2
                     ORDER BY g.updated_at DESC, g.connection_id ASC",
                )?;
                let rows = stmt.query_map(params![env_id, bot], map_grant_row)?;
                for row in rows {
                    out.push(row?);
                }
            } else {
                let mut stmt = conn.prepare(
                    "SELECT g.bot_id, g.connection_id, g.level, g.own_write_auto, g.updated_at
                     FROM conn_grants g
                     INNER JOIN conn_connections c ON c.id = g.connection_id
                     WHERE c.environment_id = ?1
                     ORDER BY g.updated_at DESC, g.bot_id ASC, g.connection_id ASC",
                )?;
                let rows = stmt.query_map(params![env_id], map_grant_row)?;
                for row in rows {
                    out.push(row?);
                }
            }
            Ok(out)
        })
    }

    pub fn get_grant(
        &self,
        bot_id: &str,
        connection_id: &str,
    ) -> Result<Option<ConnectionGrant>, StoreError> {
        let bot_id = bot_id.to_owned();
        let connection_id = connection_id.to_owned();
        self.sqlite.read(|conn| {
            conn.query_row(
                "SELECT bot_id, connection_id, level, own_write_auto, updated_at
                 FROM conn_grants
                 WHERE bot_id = ?1 AND connection_id = ?2",
                params![bot_id, connection_id],
                map_grant_row,
            )
            .optional()
            .map_err(StoreError::from)
        })
    }

    pub fn set_grant(&self, input: SetGrantInput) -> Result<ConnectionGrant, StoreError> {
        self.sqlite.write(move |conn| {
            upsert_grant_tx(conn, &input)?;
            Ok(ConnectionGrant {
                bot_id: input.bot_id,
                connection_id: input.connection_id,
                level: input.level,
                own_write_auto: input.own_write_auto,
                updated_at: input.now_ms,
            })
        })
    }

    pub fn upsert_connection_with_optional_grant(
        &self,
        input: UpsertConnectionInput,
        grant_spec: Option<(String, String, bool)>,
    ) -> Result<(ConnectionView, Option<ConnectionGrant>, bool), ConnectorStoreError> {
        let vault = self.resolve_vault()?;
        let env_id = self.environment_id.clone();
        self.sqlite
            .write(move |conn| {
                let tx = conn.transaction()?;
                let (connection, updated_existing) =
                    upsert_connection_tx(&tx, &vault, &env_id, &input)?;
                let grant = if let Some((bot_id, level, own_write_auto)) = grant_spec {
                    let g_in = SetGrantInput {
                        bot_id,
                        connection_id: connection.id.clone(),
                        level,
                        own_write_auto,
                        now_ms: input.now_ms,
                    };
                    upsert_grant_tx(&tx, &g_in)?;
                    Some(ConnectionGrant {
                        bot_id: g_in.bot_id,
                        connection_id: g_in.connection_id,
                        level: g_in.level,
                        own_write_auto: g_in.own_write_auto,
                        updated_at: g_in.now_ms,
                    })
                } else {
                    None
                };
                tx.commit()?;
                Ok((connection, grant, updated_existing))
            })
            .map_err(ConnectorStoreError::from)
    }

    pub fn save_mcp_connection_and_manifest(
        &self,
        input: UpsertConnectionInput,
        build_manifest: impl FnOnce(&str) -> McpFrozenManifest + Send + 'static,
        grant_spec: Option<(String, String, bool)>,
    ) -> Result<(ConnectionView, McpFrozenManifest, Option<ConnectionGrant>), ConnectorStoreError>
    {
        let vault = self.resolve_vault()?;
        let env_id = self.environment_id.clone();
        self.sqlite
            .write(move |conn| {
                let tx = conn.transaction()?;
                let (upserted, _) = upsert_connection_tx(&tx, &vault, &env_id, &input)?;
                let manifest = build_manifest(&upserted.id);
                save_mcp_manifest_tx(&tx, &manifest, input.now_ms)?;

                let grant = if let Some((bot_id, level, own_write_auto)) = grant_spec {
                    let g_in = SetGrantInput {
                        bot_id,
                        connection_id: upserted.id.clone(),
                        level,
                        own_write_auto,
                        now_ms: input.now_ms,
                    };
                    upsert_grant_tx(&tx, &g_in)?;
                    Some(ConnectionGrant {
                        bot_id: g_in.bot_id,
                        connection_id: g_in.connection_id,
                        level: g_in.level,
                        own_write_auto: g_in.own_write_auto,
                        updated_at: g_in.now_ms,
                    })
                } else {
                    None
                };

                let reloaded =
                    query_connection_by_id(&tx, &env_id, &upserted.id)?.ok_or_else(|| {
                        StoreError::Io(std::io::Error::other("MCP connection missing after save"))
                    })?;
                tx.commit()?;
                Ok((reloaded, manifest, grant))
            })
            .map_err(ConnectorStoreError::from)
    }

    pub fn save_mcp_manifest(
        &self,
        manifest: McpFrozenManifest,
        now_ms: i64,
    ) -> Result<Option<ConnectionView>, StoreError> {
        let env_id = self.environment_id.clone();
        let conn_id = manifest.connection_id.clone();
        self.sqlite.write(move |conn| {
            let tx = conn.transaction()?;
            save_mcp_manifest_tx(&tx, &manifest, now_ms)?;
            let updated = query_connection_by_id(&tx, &env_id, &conn_id)?;
            tx.commit()?;
            Ok(updated)
        })
    }

    /// Reads and decrypts the secret for `connection_id`. Returns `Err(CorruptedCredential)` if
    /// encrypted columns exist but fail AES-GCM authentication or JSON parsing.
    pub fn get_decrypted_secret(
        &self,
        connection_id: &str,
    ) -> Result<Option<StoredConnectionSecret>, ConnectorStoreError> {
        let env_id = self.environment_id.clone();
        let conn_id = connection_id.to_owned();
        let raw_secret = self.sqlite.read(|conn| {
            conn.query_row(
                "SELECT id, environment_id, connector_id,
                        key_version, wrapped_dek, dek_iv, dek_tag,
                        secret_ciphertext, secret_iv, secret_tag
                 FROM conn_connections
                 WHERE id = ?1 AND environment_id = ?2",
                params![conn_id, env_id],
                read_secret_columns,
            )
            .optional()
            .map_err(StoreError::from)
        })?;
        let Some(row) = raw_secret else {
            return Ok(None);
        };
        decrypt_secret_row(self.vault.as_ref(), &row)
    }

    pub fn mark_reauth_required(
        &self,
        connection_id: &str,
        reason: &str,
        now_ms: i64,
    ) -> Result<Option<ConnectionView>, StoreError> {
        let env_id = self.environment_id.clone();
        let conn_id = connection_id.to_owned();
        let reason = reason.to_owned();
        self.sqlite.write(move |conn| {
            let changed = conn.execute(
                "UPDATE conn_connections
                 SET status = 'reauth_required', last_error = ?1, updated_at = ?2
                 WHERE id = ?3 AND environment_id = ?4",
                params![reason, now_ms, conn_id, env_id],
            )?;
            if changed == 0 {
                return Ok(None);
            }
            query_connection_by_id(conn, &env_id, &conn_id)
        })
    }

    /// Verifies every encrypted connection row on startup and quarantines ONLY those whose
    /// credential blob cannot be decrypted, leaving all healthy connections intact.
    pub fn quarantine_unreadable_connections(&self, now_ms: i64) -> Result<usize, StoreError> {
        let env_id = self.environment_id.clone();
        let rows: Vec<SecretRow> = self.sqlite.read(|conn| {
            let mut stmt = conn.prepare(
                "SELECT id, environment_id, connector_id,
                        key_version, wrapped_dek, dek_iv, dek_tag,
                        secret_ciphertext, secret_iv, secret_tag
                 FROM conn_connections
                 WHERE environment_id = ?1
                   AND status != 'reauth_required'
                   AND status != 'disconnected'
                   AND (key_version IS NOT NULL OR wrapped_dek IS NOT NULL OR dek_iv IS NOT NULL
                        OR dek_tag IS NOT NULL OR secret_ciphertext IS NOT NULL
                        OR secret_iv IS NOT NULL OR secret_tag IS NOT NULL)",
            )?;
            let mapped = stmt.query_map(params![env_id], read_secret_columns)?;
            let mut out = Vec::new();
            for row in mapped {
                out.push(row?);
            }
            Ok(out)
        })?;

        let mut quarantined = 0usize;
        for row in rows {
            match decrypt_secret_row(self.vault.as_ref(), &row) {
                Ok(Some(_)) => {}
                Ok(None) | Err(_) => {
                    let _ = self.mark_reauth_required(&row.id, UNREADABLE_CREDENTIAL, now_ms);
                    quarantined += 1;
                }
            }
        }
        Ok(quarantined)
    }

    pub fn disconnect_connection(
        &self,
        connection_id: &str,
        now_ms: i64,
    ) -> Result<Option<ConnectionView>, StoreError> {
        let env_id = self.environment_id.clone();
        let conn_id = connection_id.to_owned();
        self.sqlite.write(move |conn| {
            let changed = conn.execute(
                "UPDATE conn_connections
                 SET status = 'disconnected',
                     last_error = NULL,
                     key_version = NULL,
                     wrapped_dek = NULL,
                     dek_iv = NULL,
                     dek_tag = NULL,
                     secret_ciphertext = NULL,
                     secret_iv = NULL,
                     secret_tag = NULL,
                     updated_at = ?1
                 WHERE id = ?2 AND environment_id = ?3",
                params![now_ms, conn_id, env_id],
            )?;
            if changed == 0 {
                return Ok(None);
            }
            query_connection_by_id(conn, &env_id, &conn_id)
        })
    }

    pub fn delete_connection(&self, connection_id: &str) -> Result<bool, StoreError> {
        let env_id = self.environment_id.clone();
        let conn_id = connection_id.to_owned();
        self.sqlite.write(move |conn| {
            let tx = conn.transaction()?;
            // Explicitly delete dependent grants & manifests alongside ON DELETE CASCADE.
            tx.execute(
                "DELETE FROM conn_grants WHERE connection_id = ?1",
                params![conn_id],
            )?;
            tx.execute(
                "DELETE FROM conn_mcp_manifests WHERE connection_id = ?1",
                params![conn_id],
            )?;
            let changed = tx.execute(
                "DELETE FROM conn_connections WHERE id = ?1 AND environment_id = ?2",
                params![conn_id, env_id],
            )?;
            tx.commit()?;
            Ok(changed > 0)
        })
    }

    pub fn save_oauth_state(&self, state: StoredOAuthState) -> Result<(), StoreError> {
        let env_id = self.environment_id.clone();
        self.sqlite.write(move |conn| {
            let scopes_json = serde_json::to_string(&state.scopes)
                .map_err(|e| StoreError::Io(std::io::Error::other(e)))?;
            conn.execute(
                "INSERT INTO conn_oauth_states (
                    state, environment_id, connector_id, bot_id, code_verifier,
                    redirect_uri, return_to, api_base_url, oauth_token_url, client_id,
                    scopes_json, grant_level, own_write_auto, expires_at, created_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)",
                params![
                    state.state,
                    env_id,
                    state.connector_id,
                    state.bot_id,
                    state.code_verifier.expose_secret(),
                    state.redirect_uri,
                    state.return_to,
                    state.api_base_url,
                    state.oauth_token_url,
                    state.client_id,
                    scopes_json,
                    state.grant_level,
                    i32::from(state.own_write_auto),
                    state.expires_at,
                    state.created_at,
                ],
            )?;
            Ok(())
        })
    }

    pub fn consume_oauth_state(
        &self,
        state: &str,
        now_ms: i64,
    ) -> Result<Option<StoredOAuthState>, StoreError> {
        let env_id = self.environment_id.clone();
        let state = state.to_owned();
        self.sqlite.write(move |conn| {
            let tx = conn.transaction()?;
            tx.execute(
                "DELETE FROM conn_oauth_states WHERE expires_at <= ?1",
                params![now_ms],
            )?;
            let row = tx
                .query_row(
                    "SELECT state, connector_id, bot_id, code_verifier, redirect_uri, return_to,
                            api_base_url, oauth_token_url, client_id, scopes_json, grant_level,
                            own_write_auto, expires_at, created_at
                     FROM conn_oauth_states
                     WHERE state = ?1 AND environment_id = ?2",
                    params![state, env_id],
                    |r| {
                        let scopes_raw: String = r.get(9)?;
                        let scopes: Vec<String> =
                            serde_json::from_str(&scopes_raw).unwrap_or_default();
                        let own_write_auto: i32 = r.get(11)?;
                        Ok(StoredOAuthState {
                            state: r.get(0)?,
                            connector_id: r.get(1)?,
                            bot_id: r.get(2)?,
                            code_verifier: SecretString::new(r.get(3)?),
                            redirect_uri: r.get(4)?,
                            return_to: r.get(5)?,
                            api_base_url: r.get(6)?,
                            oauth_token_url: r.get(7)?,
                            client_id: r.get(8)?,
                            scopes,
                            grant_level: r.get(10)?,
                            own_write_auto: own_write_auto == 1,
                            expires_at: r.get(12)?,
                            created_at: r.get(13)?,
                        })
                    },
                )
                .optional()?;
            if row.is_some() {
                tx.execute(
                    "DELETE FROM conn_oauth_states WHERE state = ?1",
                    params![state],
                )?;
            }
            tx.commit()?;
            Ok(row.filter(|item| item.expires_at > now_ms))
        })
    }
}

struct SecretRow {
    id: String,
    environment_id: String,
    connector_id: String,
    key_version: Option<i64>,
    wrapped_dek: Option<String>,
    dek_iv: Option<String>,
    dek_tag: Option<String>,
    secret_ciphertext: Option<String>,
    secret_iv: Option<String>,
    secret_tag: Option<String>,
}

fn read_secret_columns(row: &Row<'_>) -> rusqlite::Result<SecretRow> {
    Ok(SecretRow {
        id: row.get(0)?,
        environment_id: row.get(1)?,
        connector_id: row.get(2)?,
        key_version: row.get(3)?,
        wrapped_dek: row.get(4)?,
        dek_iv: row.get(5)?,
        dek_tag: row.get(6)?,
        secret_ciphertext: row.get(7)?,
        secret_iv: row.get(8)?,
        secret_tag: row.get(9)?,
    })
}

fn decrypt_secret_row(
    vault: Option<&ConnectorVault>,
    row: &SecretRow,
) -> Result<Option<StoredConnectionSecret>, ConnectorStoreError> {
    let any_present = row.key_version.is_some()
        || row.wrapped_dek.is_some()
        || row.dek_iv.is_some()
        || row.dek_tag.is_some()
        || row.secret_ciphertext.is_some()
        || row.secret_iv.is_some()
        || row.secret_tag.is_some();
    if !any_present {
        return Ok(None);
    }
    let (
        Some(key_version),
        Some(wrapped_dek),
        Some(dek_iv),
        Some(dek_tag),
        Some(secret_ciphertext),
        Some(secret_iv),
        Some(secret_tag),
    ) = (
        row.key_version,
        row.wrapped_dek.clone(),
        row.dek_iv.clone(),
        row.dek_tag.clone(),
        row.secret_ciphertext.clone(),
        row.secret_iv.clone(),
        row.secret_tag.clone(),
    )
    else {
        return Err(ConnectorStoreError::CorruptedCredential);
    };

    let Some(vault) = vault else {
        return Err(ConnectorStoreError::CorruptedCredential);
    };
    let envelope = EncryptedSecretEnvelope {
        key_version,
        wrapped_dek,
        dek_iv,
        dek_tag,
        secret_ciphertext,
        secret_iv,
        secret_tag,
    };
    let aad = build_aad(&row.environment_id, &row.id, &row.connector_id);
    let plaintext = vault
        .decrypt(&envelope, &aad)
        .map_err(|_| ConnectorStoreError::CorruptedCredential)?;
    let parsed: StoredConnectionSecret = serde_json::from_str(plaintext.expose_secret())
        .map_err(|_| ConnectorStoreError::CorruptedCredential)?;
    Ok(Some(parsed))
}

fn encrypt_secret_opt(
    vault: &ConnectorVault,
    environment_id: &str,
    connection_id: &str,
    connector_id: &str,
    secret: Option<&StoredConnectionSecret>,
) -> Result<Option<EncryptedSecretEnvelope>, StoreError> {
    let Some(secret) = secret else {
        return Ok(None);
    };
    let payload = ConnectionSecretPayload {
        access_token: secret
            .access_token
            .as_ref()
            .map(SecretString::expose_secret),
        refresh_token: secret
            .refresh_token
            .as_ref()
            .map(SecretString::expose_secret),
        token_type: secret.token_type.as_deref(),
        expires_at: secret.expires_at,
        bearer_token: secret
            .bearer_token
            .as_ref()
            .map(SecretString::expose_secret),
    };
    let serialized = serde_json::to_string(&payload)
        .map(Zeroizing::new)
        .map_err(|e| StoreError::Io(std::io::Error::other(e)))?;
    let aad = build_aad(environment_id, connection_id, connector_id);
    let envelope = vault
        .encrypt(&serialized, &aad)
        .map_err(|e| StoreError::Io(std::io::Error::other(e)))?;
    Ok(Some(envelope))
}

fn upsert_connection_tx(
    conn: &Connection,
    vault: &ConnectorVault,
    environment_id: &str,
    input: &UpsertConnectionInput,
) -> Result<(ConnectionView, bool), StoreError> {
    let existing: Option<(String, Option<String>, Option<i64>)> = conn
        .query_row(
            "SELECT id, mcp_server_url, authorized_at
             FROM conn_connections
             WHERE environment_id = ?1 AND connector_id = ?2 AND external_account_id = ?3",
            params![
                environment_id,
                input.connector_id,
                input.external_account_id
            ],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?;

    let scopes_json = serde_json::to_string(&input.scopes)
        .map_err(|e| StoreError::Io(std::io::Error::other(e)))?;

    if let Some((existing_id, existing_mcp_url, existing_auth_at)) = existing {
        let env_blob = encrypt_secret_opt(
            vault,
            environment_id,
            &existing_id,
            &input.connector_id,
            input.secret.as_ref(),
        )?;
        let authorized_at = if input.status == "active" {
            Some(input.now_ms)
        } else {
            existing_auth_at
        };
        let mcp_url = input.mcp_server_url.clone().or(existing_mcp_url);
        conn.execute(
            "UPDATE conn_connections
             SET display_name = ?1,
                 external_account_label = ?2,
                 api_base_url = ?3,
                 scopes_json = ?4,
                 status = ?5,
                 last_error = ?6,
                 mcp_server_url = ?7,
                 key_version = COALESCE(?8, key_version),
                 wrapped_dek = COALESCE(?9, wrapped_dek),
                 dek_iv = COALESCE(?10, dek_iv),
                 dek_tag = COALESCE(?11, dek_tag),
                 secret_ciphertext = COALESCE(?12, secret_ciphertext),
                 secret_iv = COALESCE(?13, secret_iv),
                 secret_tag = COALESCE(?14, secret_tag),
                 authorized_at = ?15,
                 updated_at = ?16
             WHERE id = ?17",
            params![
                input.display_name,
                input.external_account_label,
                input.api_base_url,
                scopes_json,
                input.status,
                input.last_error,
                mcp_url,
                env_blob.as_ref().map(|e| e.key_version),
                env_blob.as_ref().map(|e| e.wrapped_dek.as_str()),
                env_blob.as_ref().map(|e| e.dek_iv.as_str()),
                env_blob.as_ref().map(|e| e.dek_tag.as_str()),
                env_blob.as_ref().map(|e| e.secret_ciphertext.as_str()),
                env_blob.as_ref().map(|e| e.secret_iv.as_str()),
                env_blob.as_ref().map(|e| e.secret_tag.as_str()),
                authorized_at,
                input.now_ms,
                existing_id,
            ],
        )?;
        let updated =
            query_connection_by_id(conn, environment_id, &existing_id)?.ok_or_else(|| {
                StoreError::Io(std::io::Error::other("Connection missing after update"))
            })?;
        return Ok((updated, true));
    }

    let id = format!("conn_{}", short_hex_12());
    let env_blob = encrypt_secret_opt(
        vault,
        environment_id,
        &id,
        &input.connector_id,
        input.secret.as_ref(),
    )?;
    let authorized_at = (input.status == "active").then_some(input.now_ms);
    conn.execute(
        "INSERT INTO conn_connections (
            id, environment_id, connector_id, kind, display_name,
            external_account_id, external_account_label, api_base_url, scopes_json,
            status, last_error, mcp_server_url,
            key_version, wrapped_dek, dek_iv, dek_tag, secret_ciphertext, secret_iv, secret_tag,
            authorized_at, created_at, updated_at
         ) VALUES (
            ?1, ?2, ?3, ?4, ?5,
            ?6, ?7, ?8, ?9,
            ?10, ?11, ?12,
            ?13, ?14, ?15, ?16, ?17, ?18, ?19,
            ?20, ?21, ?22
         )",
        params![
            id,
            environment_id,
            input.connector_id,
            input.kind,
            input.display_name,
            input.external_account_id,
            input.external_account_label,
            input.api_base_url,
            scopes_json,
            input.status,
            input.last_error,
            input.mcp_server_url,
            env_blob.as_ref().map(|e| e.key_version),
            env_blob.as_ref().map(|e| e.wrapped_dek.as_str()),
            env_blob.as_ref().map(|e| e.dek_iv.as_str()),
            env_blob.as_ref().map(|e| e.dek_tag.as_str()),
            env_blob.as_ref().map(|e| e.secret_ciphertext.as_str()),
            env_blob.as_ref().map(|e| e.secret_iv.as_str()),
            env_blob.as_ref().map(|e| e.secret_tag.as_str()),
            authorized_at,
            input.now_ms,
            input.now_ms,
        ],
    )?;
    let created = query_connection_by_id(conn, environment_id, &id)?
        .ok_or_else(|| StoreError::Io(std::io::Error::other("Connection missing after insert")))?;
    Ok((created, false))
}

fn upsert_grant_tx(conn: &Connection, input: &SetGrantInput) -> Result<(), StoreError> {
    conn.execute(
        "INSERT INTO conn_grants (bot_id, connection_id, level, own_write_auto, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT (bot_id, connection_id) DO UPDATE SET
           level = excluded.level,
           own_write_auto = excluded.own_write_auto,
           updated_at = excluded.updated_at",
        params![
            input.bot_id,
            input.connection_id,
            input.level,
            i32::from(input.own_write_auto),
            input.now_ms,
        ],
    )?;
    Ok(())
}

fn save_mcp_manifest_tx(
    conn: &Connection,
    manifest: &McpFrozenManifest,
    now_ms: i64,
) -> Result<(), StoreError> {
    let stored_tools: Vec<StoredMcpFrozenTool> = manifest
        .tools
        .iter()
        .map(StoredMcpFrozenTool::from)
        .collect();
    let tools_json = serde_json::to_string(&stored_tools)
        .map_err(|e| StoreError::Io(std::io::Error::other(e)))?;
    conn.execute(
        "INSERT INTO conn_mcp_manifests (
            connection_id, server_url, server_name, manifest_hash, tools_json,
            has_drift, approved_at, approved_by, last_checked_at, updated_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
         ON CONFLICT (connection_id) DO UPDATE SET
            server_url = excluded.server_url,
            server_name = excluded.server_name,
            manifest_hash = excluded.manifest_hash,
            tools_json = excluded.tools_json,
            has_drift = excluded.has_drift,
            approved_at = excluded.approved_at,
            approved_by = excluded.approved_by,
            last_checked_at = excluded.last_checked_at,
            updated_at = excluded.updated_at",
        params![
            manifest.connection_id,
            manifest.server_url,
            manifest.server_name,
            manifest.manifest_hash,
            tools_json,
            i32::from(manifest.has_drift),
            manifest.approved_at,
            manifest.approved_by,
            manifest.last_checked_at,
            now_ms,
        ],
    )?;
    Ok(())
}

fn query_connection_by_id(
    conn: &Connection,
    environment_id: &str,
    connection_id: &str,
) -> Result<Option<ConnectionView>, StoreError> {
    let manifest = query_manifest_by_id(conn, connection_id)?;
    let mut manifests = HashMap::new();
    if let Some(m) = manifest {
        manifests.insert(m.connection_id.clone(), m);
    }
    conn.query_row(
        "SELECT id, environment_id, connector_id, kind, display_name,
                external_account_id, external_account_label, api_base_url,
                scopes_json, status, last_error, mcp_server_url,
                authorized_at, updated_at
         FROM conn_connections
         WHERE id = ?1 AND environment_id = ?2",
        params![connection_id, environment_id],
        |row| map_connection_row(row, &manifests),
    )
    .optional()
    .map_err(StoreError::from)
}

fn query_manifest_by_id(
    conn: &Connection,
    connection_id: &str,
) -> Result<Option<McpFrozenManifest>, StoreError> {
    conn.query_row(
        "SELECT connection_id, server_url, server_name, manifest_hash, tools_json,
                has_drift, approved_at, approved_by, last_checked_at
         FROM conn_mcp_manifests
         WHERE connection_id = ?1",
        params![connection_id],
        map_manifest_row,
    )
    .optional()
    .map_err(StoreError::from)
}

fn load_all_manifests(conn: &Connection) -> Result<HashMap<String, McpFrozenManifest>, StoreError> {
    let mut stmt = conn.prepare(
        "SELECT connection_id, server_url, server_name, manifest_hash, tools_json,
                has_drift, approved_at, approved_by, last_checked_at
         FROM conn_mcp_manifests",
    )?;
    let rows = stmt.query_map([], map_manifest_row)?;
    let mut map = HashMap::new();
    for row in rows {
        let m = row?;
        map.insert(m.connection_id.clone(), m);
    }
    Ok(map)
}

fn map_manifest_row(row: &Row<'_>) -> rusqlite::Result<McpFrozenManifest> {
    let tools_raw: String = row.get(4)?;
    let has_drift: i32 = row.get(5)?;
    let tools: Vec<McpFrozenTool> = serde_json::from_str::<Vec<StoredMcpFrozenTool>>(&tools_raw)
        .map(|items| items.into_iter().map(McpFrozenTool::from).collect())
        .unwrap_or_default();
    Ok(McpFrozenManifest {
        connection_id: row.get(0)?,
        server_url: row.get(1)?,
        server_name: row.get(2)?,
        manifest_hash: row.get(3)?,
        has_drift: has_drift == 1,
        approved_at: row.get(6)?,
        approved_by: row.get(7)?,
        last_checked_at: row.get(8)?,
        tools,
    })
}

fn map_connection_row(
    row: &Row<'_>,
    manifests: &HashMap<String, McpFrozenManifest>,
) -> rusqlite::Result<ConnectionView> {
    let id: String = row.get(0)?;
    let scopes_raw: String = row.get(8)?;
    let scopes: Vec<String> = serde_json::from_str(&scopes_raw).unwrap_or_default();
    let authorized_at: Option<i64> = row.get(12)?;
    let mcp_manifest = manifests.get(&id).cloned();
    Ok(ConnectionView {
        id,
        environment_id: row.get(1)?,
        connector_id: row.get(2)?,
        kind: row.get(3)?,
        display_name: row.get(4)?,
        external_account_id: row.get(5)?,
        external_account_label: row.get(6)?,
        api_base_url: row.get(7)?,
        scopes,
        status: row.get(9)?,
        last_error: row.get(10)?,
        mcp_server_url: row.get(11)?,
        has_authorized_at: authorized_at.is_some(),
        authorized_at: authorized_at.unwrap_or(0),
        updated_at: row.get(13)?,
        mcp_manifest,
    })
}

fn map_grant_row(row: &Row<'_>) -> rusqlite::Result<ConnectionGrant> {
    let own_write_auto: i32 = row.get(3)?;
    Ok(ConnectionGrant {
        bot_id: row.get(0)?,
        connection_id: row.get(1)?,
        level: row.get(2)?,
        own_write_auto: own_write_auto == 1,
        updated_at: row.get(4)?,
    })
}

fn short_hex_12() -> String {
    let mut buf = Uuid::encode_buffer();
    let hex = Uuid::new_v4().simple().encode_lower(&mut buf);
    hex[..12].to_owned()
}

#[cfg(test)]
mod tests {
    use std::fs;

    use crate::store::BotStore;

    use super::*;

    #[test]
    fn quarantine_isolates_single_corrupted_credential_and_delete_cascades_grants() {
        let dir = std::env::temp_dir().join(format!("sigo-conn-store-{}", Uuid::new_v4()));
        let bot_store = BotStore::open_in_state_dir(&dir).unwrap();
        let store =
            ConnectorStore::open(bot_store.sqlite().clone(), &dir, "env-test".to_owned()).unwrap();

        let (gh, _, _) = store
            .upsert_connection_with_optional_grant(
                UpsertConnectionInput {
                    connector_id: "github".to_owned(),
                    kind: "first_party".to_owned(),
                    display_name: "GitHub (@alice)".to_owned(),
                    external_account_id: "github:1".to_owned(),
                    external_account_label: "@alice".to_owned(),
                    api_base_url: "http://127.0.0.1:9001".to_owned(),
                    scopes: vec!["repo".to_owned()],
                    status: "active".to_owned(),
                    last_error: None,
                    mcp_server_url: None,
                    secret: Some(StoredConnectionSecret {
                        access_token: Some("gho_secret_alice".to_owned().into()),
                        token_type: Some("Bearer".to_owned()),
                        ..Default::default()
                    }),
                    now_ms: 1000,
                },
                Some(("bot_1".to_owned(), "write".to_owned(), true)),
            )
            .unwrap();

        let (lin, _, _) = store
            .upsert_connection_with_optional_grant(
                UpsertConnectionInput {
                    connector_id: "linear".to_owned(),
                    kind: "first_party".to_owned(),
                    display_name: "Linear (alice@example.com)".to_owned(),
                    external_account_id: "linear:2".to_owned(),
                    external_account_label: "alice@example.com".to_owned(),
                    api_base_url: "http://127.0.0.1:9002".to_owned(),
                    scopes: vec!["read".to_owned()],
                    status: "active".to_owned(),
                    last_error: None,
                    mcp_server_url: None,
                    secret: Some(StoredConnectionSecret {
                        access_token: Some("lin_secret_alice".to_owned().into()),
                        token_type: Some("Bearer".to_owned()),
                        ..Default::default()
                    }),
                    now_ms: 1001,
                },
                Some(("bot_1".to_owned(), "read".to_owned(), false)),
            )
            .unwrap();

        // Corrupt ONLY GitHub's secret_ciphertext directly in SQLite.
        let gh_id = gh.id.clone();
        bot_store
            .sqlite()
            .write(move |conn| {
                conn.execute(
                    "UPDATE conn_connections SET secret_ciphertext = 'AAAAcorrupted' WHERE id = ?1",
                    params![gh_id],
                )?;
                Ok(())
            })
            .unwrap();

        let count = store.quarantine_unreadable_connections(2000).unwrap();
        assert_eq!(count, 1);

        let gh_after = store.get_connection(&gh.id).unwrap().unwrap();
        assert_eq!(gh_after.status, "reauth_required");
        assert_eq!(gh_after.last_error.as_deref(), Some(UNREADABLE_CREDENTIAL));

        let lin_after = store.get_connection(&lin.id).unwrap().unwrap();
        assert_eq!(lin_after.status, "active");
        assert_eq!(
            store
                .get_decrypted_secret(&lin.id)
                .unwrap()
                .unwrap()
                .access_token
                .as_ref()
                .map(SecretString::expose_secret),
            Some("lin_secret_alice")
        );

        // Deleting a connection cascades and removes all its grants.
        assert_eq!(store.list_grants(Some("bot_1")).unwrap().len(), 2);
        assert!(store.delete_connection(&lin.id).unwrap());
        assert_eq!(store.list_grants(Some("bot_1")).unwrap().len(), 1);

        bot_store.close();
        let _ = fs::remove_dir_all(&dir);
    }
}
