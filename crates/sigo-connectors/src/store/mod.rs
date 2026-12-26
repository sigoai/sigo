//! SQLite WAL store for Connectors (`conn_*` tables inside `bots.sqlite`) using `sigo-store`.
use sigo_store::{row_id, row_optional_id};
use sigo_types::id::{
    BotId, ConnectionId, ConnectorId, EnvironmentId, ExternalAccountId, OAuthClientId,
};

use std::path::Path;

use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sigo_protocol::connectors::v1::{McpFrozenManifest, McpFrozenTool};
use sigo_store::{Migration, SchemaPlan, SqliteStore, StoreError, rehearse_and_apply};
use sigo_types::secret::SecretString;
use thiserror::Error;

use crate::mcp_manifest::drift_kind_of_old_summary;
use crate::vault::{ConnectorVault, EncryptedSecretEnvelope, VaultError, build_aad};

#[derive(Debug, Clone)]
pub(crate) struct StoredConnection {
    pub id: ConnectionId,
    pub environment_id: EnvironmentId,
    pub connector_id: ConnectorId,
    pub kind: String,
    pub display_name: String,
    pub external_account_id: ExternalAccountId,
    pub external_account_label: String,
    pub api_base_url: String,
    pub scopes: Vec<String>,
    pub status: String,
    pub last_error: Option<String>,
    pub mcp_server_url: Option<String>,
    pub has_authorized_at: bool,
    pub authorized_at: i64,
    pub updated_at: i64,
    pub mcp_manifest: Option<McpFrozenManifest>,
}
impl From<StoredConnection> for sigo_protocol::connectors::v1::ConnectionView {
    fn from(value: StoredConnection) -> Self {
        Self {
            id: value.id.into_inner(),
            environment_id: value.environment_id.into_inner(),
            connector_id: value.connector_id.into_inner(),
            kind: value.kind,
            display_name: value.display_name,
            external_account_id: value.external_account_id.into_inner(),
            external_account_label: value.external_account_label,
            api_base_url: value.api_base_url,
            scopes: value.scopes,
            status: value.status,
            last_error: value.last_error,
            mcp_server_url: value.mcp_server_url,
            has_authorized_at: value.has_authorized_at,
            authorized_at: value.authorized_at,
            updated_at: value.updated_at,
            mcp_manifest: value.mcp_manifest,
        }
    }
}
#[derive(Debug, Clone)]
pub(crate) struct StoredGrant {
    pub bot_id: BotId,
    pub connection_id: ConnectionId,
    pub level: String,
    pub own_write_auto: bool,
    pub updated_at: i64,
}
impl From<StoredGrant> for sigo_protocol::connectors::v1::ConnectionGrant {
    fn from(value: StoredGrant) -> Self {
        Self {
            bot_id: value.bot_id.into_inner(),
            connection_id: value.connection_id.into_inner(),
            level: value.level,
            own_write_auto: value.own_write_auto,
            updated_at: value.updated_at,
        }
    }
}
pub(crate) const UNREADABLE_CREDENTIAL: &str =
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
pub(crate) const CONNECTORS_SCHEMA_PLAN: SchemaPlan = SchemaPlan {
    namespace: "connectors",
    migrations: CONNECTORS_MIGRATIONS,
};

/// Decrypted secret payload stored envelope-encrypted inside `conn_connections`.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StoredConnectionSecret {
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
pub(crate) struct StoredOAuthState {
    pub state: String,
    pub connector_id: ConnectorId,
    pub bot_id: Option<BotId>,
    pub code_verifier: SecretString,
    pub redirect_uri: String,
    pub return_to: String,
    pub api_base_url: String,
    pub oauth_token_url: String,
    pub client_id: OAuthClientId,
    pub scopes: Vec<String>,
    pub grant_level: Option<String>,
    pub own_write_auto: bool,
    pub expires_at: i64,
    pub created_at: i64,
}

#[derive(Debug, Clone)]
pub(crate) struct UpsertConnectionInput {
    pub connector_id: ConnectorId,
    pub kind: String,
    pub display_name: String,
    pub external_account_id: ExternalAccountId,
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
pub(crate) struct SetGrantInput {
    pub bot_id: BotId,
    pub connection_id: ConnectionId,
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
    drift_kind: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    drift_summary: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    live_description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    live_input_schema: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    live_schema_hash: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    live_effect: Option<String>,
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
            drift_kind: tool.drift_kind.clone(),
            drift_summary: tool.drift_summary.clone(),
            live_description: tool.live_description.clone(),
            live_input_schema,
            live_schema_hash: tool.live_schema_hash.clone(),
            live_effect: tool.live_effect.clone(),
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
        let drift_kind = tool.drift_kind.or_else(|| {
            let summary = tool.drift_summary.as_deref().filter(|_| tool.drifted)?;
            drift_kind_of_old_summary(summary).map(ToOwned::to_owned)
        });
        Self {
            name: tool.name,
            description: tool.description,
            input_schema_json,
            schema_hash: tool.schema_hash,
            effect: tool.effect,
            enabled: tool.enabled,
            drifted: tool.drifted,
            drift_kind,
            drift_summary: tool.drift_summary,
            live_description: tool.live_description,
            live_input_schema_json,
            live_schema_hash: tool.live_schema_hash,
            live_effect: tool.live_effect,
        }
    }
}

/// Thread-safe Connectors SQLite store operating on `conn_*` tables inside `bots.sqlite`.
#[derive(Clone)]
pub(crate) struct ConnectorStore {
    sqlite: SqliteStore,
    vault: Option<ConnectorVault>,
    state_dir: std::path::PathBuf,
    environment_id: EnvironmentId,
}

impl ConnectorStore {
    /// Applies the copy-rehearsed `connectors` namespace migrations onto `sqlite` and initializes
    /// the local envelope-encryption vault without crashing if the vault key is unreadable.
    pub(crate) async fn open(
        sqlite: SqliteStore,
        state_dir: &Path,
        environment_id: EnvironmentId,
    ) -> Result<Self, StoreError> {
        let db_path = sqlite.path().to_path_buf();
        sqlite
            .write_async(move |conn| {
                rehearse_and_apply(&db_path, conn, &CONNECTORS_SCHEMA_PLAN)?;
                Ok(())
            })
            .await?;
        // Never abort Runtime startup if the vault key file is corrupted; isolate it per-connector.
        let vault = ConnectorVault::load_or_create(state_dir).ok();
        Ok(Self {
            sqlite,
            vault,
            state_dir: state_dir.to_path_buf(),
            environment_id,
        })
    }

    pub(crate) fn environment_id(&self) -> &EnvironmentId {
        &self.environment_id
    }

    fn resolve_vault(&self) -> Result<ConnectorVault, VaultError> {
        if let Some(ref vault) = self.vault {
            return Ok(vault.clone());
        }
        ConnectorVault::load_or_create(&self.state_dir)
    }

    pub(crate) async fn list_connections(&self) -> Result<Vec<StoredConnection>, StoreError> {
        let env_id = self.environment_id.clone();
        self.sqlite
            .read_async(move |conn| {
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
                let rows = stmt.query_map(params![env_id.as_str()], |row| {
                    map_connection_row(row, &manifests)
                })?;
                let mut out = Vec::new();
                for row in rows {
                    out.push(row?);
                }
                Ok(out)
            })
            .await
    }

    pub(crate) async fn get_connection(
        &self,
        connection_id: &ConnectionId,
    ) -> Result<Option<StoredConnection>, StoreError> {
        let env_id = self.environment_id.clone();
        let conn_id = connection_id.to_owned();
        self.sqlite
            .read_async(move |conn| query_connection_by_id(conn, &env_id, &conn_id))
            .await
    }

    pub(crate) async fn list_grants(
        &self,
        bot_id: Option<&BotId>,
    ) -> Result<Vec<StoredGrant>, StoreError> {
        let env_id = self.environment_id.clone();
        let bot_id = bot_id.cloned();
        self.sqlite
            .read_async(move |conn| {
                let mut out = Vec::new();
                if let Some(ref bot) = bot_id {
                    let mut stmt = conn.prepare(
                        "SELECT g.bot_id, g.connection_id, g.level, g.own_write_auto, g.updated_at
                     FROM conn_grants g
                     INNER JOIN conn_connections c ON c.id = g.connection_id
                     WHERE c.environment_id = ?1 AND g.bot_id = ?2
                     ORDER BY g.updated_at DESC, g.connection_id ASC",
                    )?;
                    let rows =
                        stmt.query_map(params![env_id.as_str(), bot.as_str()], map_grant_row)?;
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
                    let rows = stmt.query_map(params![env_id.as_str()], map_grant_row)?;
                    for row in rows {
                        out.push(row?);
                    }
                }
                Ok(out)
            })
            .await
    }

    pub(crate) async fn get_grant(
        &self,
        bot_id: &BotId,
        connection_id: &ConnectionId,
    ) -> Result<Option<StoredGrant>, StoreError> {
        let bot_id = bot_id.to_owned();
        let connection_id = connection_id.to_owned();
        self.sqlite
            .read_async(move |conn| {
                conn.query_row(
                    "SELECT bot_id, connection_id, level, own_write_auto, updated_at
                 FROM conn_grants
                 WHERE bot_id = ?1 AND connection_id = ?2",
                    params![bot_id.as_str(), connection_id.as_str()],
                    map_grant_row,
                )
                .optional()
                .map_err(StoreError::from)
            })
            .await
    }

    pub(crate) async fn set_grant(&self, input: SetGrantInput) -> Result<StoredGrant, StoreError> {
        self.sqlite
            .write_async(move |conn| {
                upsert_grant_tx(conn, &input)?;
                Ok(StoredGrant {
                    bot_id: input.bot_id,
                    connection_id: input.connection_id,
                    level: input.level,
                    own_write_auto: input.own_write_auto,
                    updated_at: input.now_ms,
                })
            })
            .await
    }

    pub(crate) async fn upsert_connection_with_optional_grant(
        &self,
        input: UpsertConnectionInput,
        grant_spec: Option<(BotId, String, bool)>,
    ) -> Result<(StoredConnection, Option<StoredGrant>, bool), ConnectorStoreError> {
        let vault = self.resolve_vault()?;
        let env_id = self.environment_id.clone();
        self.sqlite
            .write_async(move |conn| {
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
                    Some(StoredGrant {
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
            .await
            .map_err(ConnectorStoreError::from)
    }

    pub(crate) async fn save_mcp_connection_and_manifest(
        &self,
        input: UpsertConnectionInput,
        build_manifest: impl FnOnce(&ConnectionId) -> McpFrozenManifest + Send + 'static,
        grant_spec: Option<(BotId, String, bool)>,
    ) -> Result<(StoredConnection, McpFrozenManifest, Option<StoredGrant>), ConnectorStoreError>
    {
        let vault = self.resolve_vault()?;
        let env_id = self.environment_id.clone();
        self.sqlite
            .write_async(move |conn| {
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
                    Some(StoredGrant {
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
            .await
            .map_err(ConnectorStoreError::from)
    }

    pub(crate) async fn save_mcp_manifest(
        &self,
        connection_id: &ConnectionId,
        manifest: McpFrozenManifest,
        now_ms: i64,
    ) -> Result<Option<StoredConnection>, StoreError> {
        let env_id = self.environment_id.clone();
        let conn_id = connection_id.clone();
        self.sqlite
            .write_async(move |conn| {
                let tx = conn.transaction()?;
                save_mcp_manifest_tx(&tx, &manifest, now_ms)?;
                let updated = query_connection_by_id(&tx, &env_id, &conn_id)?;
                tx.commit()?;
                Ok(updated)
            })
            .await
    }

    /// Reads and decrypts the secret for `connection_id`. Returns `Err(CorruptedCredential)` if
    /// encrypted columns exist but fail AES-GCM authentication or JSON parsing.
    pub(crate) async fn get_decrypted_secret(
        &self,
        connection_id: &ConnectionId,
    ) -> Result<Option<StoredConnectionSecret>, ConnectorStoreError> {
        let env_id = self.environment_id.clone();
        let conn_id = connection_id.to_owned();
        let raw_secret = self
            .sqlite
            .read_async(move |conn| {
                conn.query_row(
                    "SELECT id, environment_id, connector_id,
                        key_version, wrapped_dek, dek_iv, dek_tag,
                        secret_ciphertext, secret_iv, secret_tag
                 FROM conn_connections
                 WHERE id = ?1 AND environment_id = ?2",
                    params![conn_id.as_str(), env_id.as_str()],
                    read_secret_columns,
                )
                .optional()
                .map_err(StoreError::from)
            })
            .await?;
        let Some(row) = raw_secret else {
            return Ok(None);
        };
        decrypt_secret_row(self.vault.as_ref(), &row)
    }

    pub(crate) async fn mark_reauth_required(
        &self,
        connection_id: &ConnectionId,
        reason: &str,
        now_ms: i64,
    ) -> Result<Option<StoredConnection>, StoreError> {
        let env_id = self.environment_id.clone();
        let conn_id = connection_id.to_owned();
        let reason = reason.to_owned();
        self.sqlite
            .write_async(move |conn| {
                let changed = conn.execute(
                    "UPDATE conn_connections
                 SET status = 'reauth_required', last_error = ?1, updated_at = ?2
                 WHERE id = ?3 AND environment_id = ?4",
                    params![reason, now_ms, conn_id.as_str(), env_id.as_str()],
                )?;
                if changed == 0 {
                    return Ok(None);
                }
                query_connection_by_id(conn, &env_id, &conn_id)
            })
            .await
    }

    /// Verifies every encrypted connection row on startup and quarantines ONLY those whose
    /// credential blob cannot be decrypted, leaving all healthy connections intact.
    pub(crate) async fn quarantine_unreadable_connections(
        &self,
        now_ms: i64,
    ) -> Result<usize, StoreError> {
        let env_id = self.environment_id.clone();
        let rows: Vec<SecretRow> = self
            .sqlite
            .read_async(move |conn| {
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
                let mapped = stmt.query_map(params![env_id.as_str()], read_secret_columns)?;
                let mut out = Vec::new();
                for row in mapped {
                    out.push(row?);
                }
                Ok(out)
            })
            .await?;

        let mut quarantined = 0usize;
        for row in rows {
            if let Ok(Some(_)) = decrypt_secret_row(self.vault.as_ref(), &row) {
            } else {
                let _ = self
                    .mark_reauth_required(&row.id, UNREADABLE_CREDENTIAL, now_ms)
                    .await;
                quarantined += 1;
            }
        }
        Ok(quarantined)
    }

    pub(crate) async fn disconnect_connection(
        &self,
        connection_id: &ConnectionId,
        now_ms: i64,
    ) -> Result<Option<StoredConnection>, StoreError> {
        let env_id = self.environment_id.clone();
        let conn_id = connection_id.to_owned();
        self.sqlite
            .write_async(move |conn| {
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
                    params![now_ms, conn_id.as_str(), env_id.as_str()],
                )?;
                if changed == 0 {
                    return Ok(None);
                }
                query_connection_by_id(conn, &env_id, &conn_id)
            })
            .await
    }

    pub(crate) async fn delete_connection(
        &self,
        connection_id: &ConnectionId,
    ) -> Result<bool, StoreError> {
        let env_id = self.environment_id.clone();
        let conn_id = connection_id.to_owned();
        self.sqlite
            .write_async(move |conn| {
                let tx = conn.transaction()?;
                // Explicitly delete dependent grants & manifests alongside ON DELETE CASCADE.
                tx.execute(
                    "DELETE FROM conn_grants WHERE connection_id = ?1",
                    params![conn_id.as_str()],
                )?;
                tx.execute(
                    "DELETE FROM conn_mcp_manifests WHERE connection_id = ?1",
                    params![conn_id.as_str()],
                )?;
                let changed = tx.execute(
                    "DELETE FROM conn_connections WHERE id = ?1 AND environment_id = ?2",
                    params![conn_id.as_str(), env_id.as_str()],
                )?;
                tx.commit()?;
                Ok(changed > 0)
            })
            .await
    }

    pub(crate) async fn save_oauth_state(&self, state: StoredOAuthState) -> Result<(), StoreError> {
        let env_id = self.environment_id.clone();
        self.sqlite
            .write_async(move |conn| {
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
                        env_id.as_str(),
                        state.connector_id.as_str(),
                        state.bot_id.as_ref().map(|id| id.as_str()),
                        state.code_verifier.expose_secret(),
                        state.redirect_uri,
                        state.return_to,
                        state.api_base_url,
                        state.oauth_token_url,
                        state.client_id.as_str(),
                        scopes_json,
                        state.grant_level,
                        i32::from(state.own_write_auto),
                        state.expires_at,
                        state.created_at,
                    ],
                )?;
                Ok(())
            })
            .await
    }

    pub(crate) async fn consume_oauth_state(
        &self,
        state: &str,
        now_ms: i64,
    ) -> Result<Option<StoredOAuthState>, StoreError> {
        let env_id = self.environment_id.clone();
        let state = state.to_owned();
        self.sqlite
            .write_async(move |conn| {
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
                    params![state, env_id.as_str()],
                    |r| {
                        let scopes_raw: String = r.get(9)?;
                        let scopes: Vec<String> =
                            serde_json::from_str(&scopes_raw).unwrap_or_default();
                        let own_write_auto: i32 = r.get(11)?;
                        Ok(StoredOAuthState {
                            state: r.get(0)?,
                            connector_id: row_id(r, 1)?,
                            bot_id: row_optional_id(r, 2)?,
                            code_verifier: SecretString::new(r.get(3)?),
                            redirect_uri: r.get(4)?,
                            return_to: r.get(5)?,
                            api_base_url: r.get(6)?,
                            oauth_token_url: r.get(7)?,
                            client_id: row_id(r, 8)?,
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
            .await
    }
}
mod rows;
use rows::{
    SecretRow, decrypt_secret_row, load_all_manifests, map_connection_row, map_grant_row,
    query_connection_by_id, read_secret_columns, save_mcp_manifest_tx, upsert_connection_tx,
    upsert_grant_tx,
};

#[cfg(test)]
mod tests {
    use std::fs;

    use sigo_store::StoreConfig;
    use uuid::Uuid;

    use super::*;

    #[test]
    fn a_drift_stored_before_kinds_were_gets_one_from_its_sentence() {
        let kind = |summary: Option<&str>| {
            let mut row = serde_json::json!({
                "name": "a", "description": "", "inputSchema": {}, "schemaHash": "h",
                "effect": "read", "enabled": false, "drifted": true,
            });
            if let Some(summary) = summary {
                row["driftSummary"] = summary.into();
            }
            let stored: StoredMcpFrozenTool = serde_json::from_value(row).unwrap();
            McpFrozenTool::from(stored).drift_kind
        };
        let known = |summary| kind(Some(summary)).unwrap();
        assert_eq!(
            known("New unreviewed tool added by remote MCP server."),
            "added"
        );
        assert_eq!(known("Tool removed from remote MCP server."), "removed");
        assert_eq!(
            known("Disabled automatically: description changed."),
            "changed"
        );
        assert_eq!(kind(Some("Something else.")), None);
        assert_eq!(kind(None), None);
    }

    #[test]
    fn stored_connection_secret_never_renders_in_debug() {
        let sentinel = "sentinel-connector-token".to_owned();
        let secret = StoredConnectionSecret {
            access_token: Some(sentinel.clone().into()),
            refresh_token: Some(sentinel.clone().into()),
            token_type: Some("Bearer".to_owned()),
            expires_at: None,
            bearer_token: Some(sentinel.clone().into()),
        };
        let rendered = format!("{secret:?} {secret:#?}");
        assert!(!rendered.contains(&sentinel), "{rendered}");
        assert!(rendered.contains("[REDACTED]"), "{rendered}");
    }

    #[tokio::test]
    async fn quarantine_isolates_single_corrupted_credential_and_delete_cascades_grants() {
        let dir = std::env::temp_dir().join(format!("sigo-conn-store-{}", Uuid::new_v4()));
        let sqlite =
            SqliteStore::open(dir.join("bots.sqlite"), None, StoreConfig::default()).unwrap();
        let store = ConnectorStore::open(sqlite.clone(), &dir, "env-test".parse().unwrap())
            .await
            .unwrap();

        let (gh, _, _) = store
            .upsert_connection_with_optional_grant(
                UpsertConnectionInput {
                    connector_id: "github".parse().unwrap(),
                    kind: "first_party".to_owned(),
                    display_name: "GitHub (@alice)".to_owned(),
                    external_account_id: "github:1".parse().unwrap(),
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
                Some(("bot_1".parse().unwrap(), "write".to_owned(), true)),
            )
            .await
            .unwrap();

        let (lin, _, _) = store
            .upsert_connection_with_optional_grant(
                UpsertConnectionInput {
                    connector_id: "linear".parse().unwrap(),
                    kind: "first_party".to_owned(),
                    display_name: "Linear (alice@example.com)".to_owned(),
                    external_account_id: "linear:2".parse().unwrap(),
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
                Some(("bot_1".parse().unwrap(), "read".to_owned(), false)),
            )
            .await
            .unwrap();

        // Corrupt ONLY GitHub's secret_ciphertext directly in SQLite.
        let gh_id = gh.id.clone();
        sqlite
            .write_async(move |conn| {
                conn.execute(
                    "UPDATE conn_connections SET secret_ciphertext = 'AAAAcorrupted' WHERE id = ?1",
                    params![gh_id.as_str()],
                )?;
                Ok(())
            })
            .await
            .unwrap();

        let count = store.quarantine_unreadable_connections(2000).await.unwrap();
        assert_eq!(count, 1);

        let gh_after = store.get_connection(&gh.id).await.unwrap().unwrap();
        assert_eq!(gh_after.status, "reauth_required");
        assert_eq!(gh_after.last_error.as_deref(), Some(UNREADABLE_CREDENTIAL));

        let lin_after = store.get_connection(&lin.id).await.unwrap().unwrap();
        assert_eq!(lin_after.status, "active");
        assert_eq!(
            store
                .get_decrypted_secret(&lin.id)
                .await
                .unwrap()
                .unwrap()
                .access_token
                .as_ref()
                .map(SecretString::expose_secret),
            Some("lin_secret_alice")
        );

        // Deleting a connection cascades and removes all its grants.
        assert_eq!(
            store
                .list_grants(Some(&"bot_1".parse().unwrap()))
                .await
                .unwrap()
                .len(),
            2
        );
        assert!(store.delete_connection(&lin.id).await.unwrap());
        assert_eq!(
            store
                .list_grants(Some(&"bot_1".parse().unwrap()))
                .await
                .unwrap()
                .len(),
            1
        );

        sqlite.close();
        let _ = fs::remove_dir_all(&dir);
    }
}
