//! SQLite WAL store for Connectors (`conn_*` tables inside `bots.sqlite`) using `sigo-store`.

use std::path::Path;

use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sigo_store::{Migration, SchemaPlan, SqliteStore, StoreError, rehearse_and_apply};
use sigo_types::id::{BotId, ConnectionId, ConnectorId, EnvironmentId, ExternalAccountId};
use thiserror::Error;

use crate::mcp_manifest::{
    McpFrozenManifest, McpFrozenTool, McpLiveTool, NEVER_APPROVED, diff_mcp_manifest,
    drift_kind_of_old_summary, unreviewed_mcp_manifest,
};
use crate::migration::ConnectionKind;
use crate::policy::GrantLevel;
use crate::vault::{ConnectorVault, VaultError};

/// One sign-in to a connector, shared by the Bots of the computer.
#[derive(Debug, Clone)]
pub(crate) struct StoredConnection {
    pub id: ConnectionId,
    pub environment_id: EnvironmentId,
    pub connector_id: ConnectorId,
    pub kind: String,
    pub display_name: String,
    /// `None` while the service has not said whose account it is.
    pub external_account_id: Option<ExternalAccountId>,
    pub external_account_label: String,
    pub scopes: Vec<String>,
    pub status: String,
    pub last_error: Option<String>,
    pub authorized_at: Option<i64>,
    pub updated_at: i64,
    /// Set for a server that the owner added, like `mcp_manifest`.
    pub server_url: Option<String>,
    pub mcp_manifest: Option<McpFrozenManifest>,
}

/// The tools of a catalog server and when it listed them.
#[derive(Debug, Clone)]
pub(crate) struct StoredToolList {
    pub tools: Vec<McpLiveTool>,
    pub listed_at: i64,
}

/// `listed_at` of a list that the server took back.
pub(crate) const NEVER_LISTED: i64 = 0;

/// What one Bot may do with a connection.
#[derive(Debug, Clone)]
pub(crate) struct StoredGrant {
    pub bot_id: BotId,
    pub connection_id: ConnectionId,
    pub level: String,
    pub updated_at: i64,
}

/// A connection that was just signed in to, with the grant of the Bot it was started from.
#[derive(Debug)]
pub(crate) struct Connected {
    pub connection: StoredConnection,
    pub grant: Option<StoredGrant>,
}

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

/// Connections become sign-ins to remote MCP servers (ADR-0110).
///
/// - A GitHub, Linear or Sentry connection keeps its id and its grants. Its token was made for the
///   service's REST API, so it is dropped and the owner signs in again.
/// - Slack is a connector no more: its connections go, with their grants.
/// - A server that the owner added keeps its credential and its reviewed tools.
///
/// The new tables are filled first and the old ones dropped children first: with foreign keys on,
/// dropping `conn_connections` would delete every grant that still points to it. Renaming a table
/// also moves the references to it.
const MIG_V2_SQL: &str = "
CREATE TABLE conn_connections_new (
    id TEXT PRIMARY KEY,
    environment_id TEXT NOT NULL,
    connector_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('catalog', 'owner_added')),
    display_name TEXT NOT NULL,
    external_account_id TEXT NOT NULL,
    external_account_label TEXT NOT NULL,
    server_url TEXT CHECK ((server_url IS NOT NULL) = (kind = 'owner_added')),
    scopes_json TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('active', 'reauth_required', 'disconnected')),
    last_error TEXT,
    key_version INTEGER,
    wrapped_dek TEXT,
    dek_iv TEXT,
    dek_tag TEXT,
    secret_ciphertext TEXT,
    secret_iv TEXT,
    secret_tag TEXT,
    authorized_at INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);

INSERT INTO conn_connections_new (
    id, environment_id, connector_id, kind, display_name, external_account_id,
    external_account_label, scopes_json, status, last_error, authorized_at, created_at, updated_at
)
SELECT id, environment_id, connector_id, 'catalog', display_name, external_account_id,
       external_account_label, '[]',
       CASE status WHEN 'disconnected' THEN 'disconnected' ELSE 'reauth_required' END,
       CASE status WHEN 'disconnected' THEN NULL
            ELSE 'Sigo connects to this service in a new way. Sign in again.' END,
       authorized_at, created_at, updated_at
FROM conn_connections
WHERE kind = 'first_party' AND connector_id IN ('github', 'linear', 'sentry');

INSERT INTO conn_connections_new
SELECT id, environment_id, connector_id, 'owner_added', display_name, external_account_id,
       external_account_label, COALESCE(mcp_server_url, api_base_url), scopes_json,
       CASE WHEN status IN ('active', 'disconnected') THEN status ELSE 'reauth_required' END,
       last_error, key_version, wrapped_dek, dek_iv, dek_tag, secret_ciphertext, secret_iv,
       secret_tag, authorized_at, created_at, updated_at
FROM conn_connections
WHERE kind = 'mcp';

CREATE TABLE conn_grants_new (
    bot_id TEXT NOT NULL,
    connection_id TEXT NOT NULL,
    level TEXT NOT NULL CHECK (level IN ('off', 'read', 'write')),
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (bot_id, connection_id),
    FOREIGN KEY (connection_id) REFERENCES conn_connections_new(id) ON DELETE CASCADE
);

INSERT INTO conn_grants_new (bot_id, connection_id, level, updated_at)
SELECT bot_id, connection_id, level, updated_at
FROM conn_grants
WHERE connection_id IN (SELECT id FROM conn_connections_new);

CREATE TABLE conn_mcp_manifests_new (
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
    FOREIGN KEY (connection_id) REFERENCES conn_connections_new(id) ON DELETE CASCADE
);

INSERT INTO conn_mcp_manifests_new
SELECT connection_id, server_url, server_name, manifest_hash, tools_json, has_drift, approved_at,
       approved_by, last_checked_at, updated_at
FROM conn_mcp_manifests
WHERE connection_id IN (SELECT id FROM conn_connections_new);

DROP TABLE conn_oauth_states;
DROP TABLE conn_mcp_manifests;
DROP TABLE conn_grants;
DROP TABLE conn_connections;
ALTER TABLE conn_connections_new RENAME TO conn_connections;
ALTER TABLE conn_grants_new RENAME TO conn_grants;
ALTER TABLE conn_mcp_manifests_new RENAME TO conn_mcp_manifests;

CREATE INDEX conn_connections_env_idx
    ON conn_connections (environment_id, connector_id, updated_at DESC);
CREATE INDEX conn_grants_conn_idx ON conn_grants (connection_id);

CREATE TABLE conn_tool_lists (
    connection_id TEXT PRIMARY KEY,
    tools_json TEXT NOT NULL,
    listed_at INTEGER NOT NULL,
    FOREIGN KEY (connection_id) REFERENCES conn_connections(id) ON DELETE CASCADE
);
";

/// Signing in by OAuth (ADR-0110): sign-ins that wait for the browser, and Sigo's registrations with
/// authorization servers. The callback address is part of a registration, and it changes when the
/// computer is linked to another account service.
const MIG_V3_SQL: &str = "
CREATE TABLE conn_oauth_clients (
    id TEXT PRIMARY KEY,
    environment_id TEXT NOT NULL,
    issuer TEXT NOT NULL,
    redirect_uri TEXT NOT NULL,
    sealed_client TEXT NOT NULL,
    expires_at INTEGER,
    created_at INTEGER NOT NULL,
    UNIQUE (environment_id, issuer, redirect_uri)
);

CREATE TABLE conn_oauth_states (
    state TEXT PRIMARY KEY,
    environment_id TEXT NOT NULL,
    registration_id TEXT,
    sealed_sign_in TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL
);
";

/// A Bot uses at most one connection of a connector, and a server that the owner added is on or off
/// (ADR-0110).
///
/// - `connector_key` names the connector of a connection: its catalog id, or the address of an added
///   server. A grant holds it too, tied to its connection by the foreign key, so that one index can
///   allow a Bot a single grant that is not `off` for each connector.
/// - A Bot with several of them keeps the one that works, else the one the owner set last.
/// - Every tool of an added server asks each time. One that ran at once because its server called it
///   read-only asks too, and `read`, which would leave nothing to use, becomes `write`.
const MIG_V4_SQL: &str = "
ALTER TABLE conn_connections ADD COLUMN connector_key TEXT
    GENERATED ALWAYS AS (COALESCE(server_url, connector_id)) VIRTUAL;
CREATE UNIQUE INDEX conn_connections_key_idx ON conn_connections (id, connector_key);

CREATE TABLE conn_grants_new (
    bot_id TEXT NOT NULL,
    connection_id TEXT NOT NULL,
    connector_key TEXT NOT NULL,
    level TEXT NOT NULL CHECK (level IN ('off', 'read', 'write')),
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (bot_id, connection_id),
    FOREIGN KEY (connection_id, connector_key) REFERENCES conn_connections (id, connector_key)
        ON UPDATE CASCADE ON DELETE CASCADE
);

INSERT INTO conn_grants_new (bot_id, connection_id, connector_key, level, updated_at)
SELECT bot_id, connection_id, connector_key,
       CASE WHEN level = 'off' OR place > 1 THEN 'off'
            WHEN kind = 'owner_added' THEN 'write'
            ELSE level END,
       updated_at
FROM (
    SELECT g.bot_id, g.connection_id, c.connector_key, c.kind, g.level, g.updated_at,
           ROW_NUMBER() OVER (
               PARTITION BY g.bot_id, c.connector_key
               ORDER BY g.level = 'off',
                        CASE c.status WHEN 'active' THEN 0 WHEN 'reauth_required' THEN 1 ELSE 2 END,
                        g.updated_at DESC, c.updated_at DESC, g.connection_id
           ) AS place
    FROM conn_grants g
    JOIN conn_connections c ON c.id = g.connection_id
);

DROP TABLE conn_grants;
ALTER TABLE conn_grants_new RENAME TO conn_grants;
CREATE INDEX conn_grants_conn_idx ON conn_grants (connection_id, connector_key);
CREATE UNIQUE INDEX conn_grants_one_connection_idx
    ON conn_grants (bot_id, connector_key) WHERE level != 'off';

UPDATE conn_mcp_manifests
SET tools_json = (
    SELECT json_group_array(json_replace(
        value, '$.effect', 'external_send', '$.liveEffect', 'external_send'))
    FROM json_each(tools_json)
)
WHERE json_valid(tools_json) AND json_type(tools_json) = 'array';
";

/// `Disconnect` deletes a connection with its grants (ADR-0110). What older versions left of one, a
/// row without a credential, goes too.
const MIG_V5_SQL: &str = "
DELETE FROM conn_grants
WHERE connection_id IN (SELECT id FROM conn_connections WHERE status = 'disconnected');
DELETE FROM conn_tool_lists
WHERE connection_id IN (SELECT id FROM conn_connections WHERE status = 'disconnected');
DELETE FROM conn_mcp_manifests
WHERE connection_id IN (SELECT id FROM conn_connections WHERE status = 'disconnected');
DELETE FROM conn_connections WHERE status = 'disconnected';
";

const MIG_V6_SQL: &str = "
CREATE TABLE conn_proposal_grants (
    bot_id TEXT NOT NULL,
    connector_id TEXT NOT NULL,
    level TEXT NOT NULL CHECK (level IN ('read', 'write', 'off')),
    PRIMARY KEY (bot_id, connector_id)
);
";

const CONNECTORS_MIGRATIONS: &[Migration] = &[
    Migration {
        version: 1,
        name: "connectors_initial_schema",
        sql: MIG_V1_SQL,
    },
    Migration {
        version: 2,
        name: "connectors_remote_mcp_catalog",
        sql: MIG_V2_SQL,
    },
    Migration {
        version: 3,
        name: "connectors_oauth_sign_in",
        sql: MIG_V3_SQL,
    },
    Migration {
        version: 4,
        name: "connectors_one_connection_per_connector",
        sql: MIG_V4_SQL,
    },
    Migration {
        version: 5,
        name: "connectors_disconnect_deletes",
        sql: MIG_V5_SQL,
    },
    Migration {
        version: 6,
        name: "connectors_proposal_grants",
        sql: MIG_V6_SQL,
    },
];

/// Copy-rehearsed schema migration plan for the `connectors` namespace inside `bots.sqlite`.
pub(crate) const CONNECTORS_SCHEMA_PLAN: SchemaPlan = SchemaPlan {
    namespace: "connectors",
    migrations: CONNECTORS_MIGRATIONS,
};

/// Whose account a sign-in is, as the service said.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ExternalAccount {
    pub id: ExternalAccountId,
    pub label: String,
}

/// A sign-in that just worked.
#[derive(Debug, Clone)]
pub(crate) struct SignedInConnection {
    /// The connection that is signed in again. `None` makes a new one.
    pub reconnect: Option<ConnectionId>,
    pub connector_id: ConnectorId,
    pub kind: ConnectionKind,
    pub display_name: String,
    /// `None` when the service has no way to say. Nothing is kept from an earlier sign-in then: it
    /// may have been somebody else's.
    pub account: Option<ExternalAccount>,
    /// Set for a server that the owner added.
    pub server_url: Option<String>,
    /// What the service granted, when it said.
    pub scopes: Vec<String>,
    /// `None` for a server that asks for no sign-in.
    pub secret: Option<StoredConnectionSecret>,
    pub now_ms: i64,
}

/// A server that the owner added by its address and that just listed its tools.
#[derive(Debug, Clone)]
pub(crate) struct AddedServer {
    pub server_url: String,
    pub name: String,
    pub scopes: Vec<String>,
    /// `None` when it asks for no sign-in.
    pub secret: Option<StoredConnectionSecret>,
    pub tools: Vec<McpLiveTool>,
    pub now_ms: i64,
}

/// The grant that a sign-in started from a Bot gives it.
#[derive(Debug, Clone)]
pub(crate) struct SignInGrant {
    pub bot_id: BotId,
    /// `None` keeps the level the Bot has on this connection, and otherwise gives `default_level`.
    pub level: Option<GrantLevel>,
    pub default_level: GrantLevel,
    pub from_proposal: bool,
}

#[derive(Debug, Clone)]
pub(crate) struct SetGrantInput {
    pub bot_id: BotId,
    pub connection_id: ConnectionId,
    pub level: GrantLevel,
    pub now_ms: i64,
}

/// What was deleted with a connection.
#[derive(Debug)]
pub(crate) struct RemovedConnection {
    pub connection: StoredConnection,
    /// `None` when it could not be read.
    pub secret: Option<StoredConnectionSecret>,
    /// The grants that were not `off`.
    pub ended_grants: Vec<StoredGrant>,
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
                        external_account_id, external_account_label, server_url,
                        scopes_json, status, last_error, authorized_at, updated_at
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
        let conn_id = connection_id.clone();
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
                        "SELECT g.bot_id, g.connection_id, g.level, g.updated_at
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
                        "SELECT g.bot_id, g.connection_id, g.level, g.updated_at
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
        let bot_id = bot_id.clone();
        let connection_id = connection_id.clone();
        self.sqlite
            .read_async(move |conn| {
                conn.query_row(
                    "SELECT bot_id, connection_id, level, updated_at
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

    pub(crate) async fn proposal_level(
        &self,
        bot: &BotId,
        connector: &ConnectorId,
    ) -> Result<Option<GrantLevel>, StoreError> {
        let bot = bot.clone();
        let connector = connector.clone();
        self.sqlite
            .read_async(move |conn| {
                let level: Option<String> = conn.query_row(
                "SELECT level FROM conn_proposal_grants WHERE bot_id = ?1 AND connector_id = ?2",
                params![bot.as_str(), connector.as_str()],
                |row| row.get(0),
            ).optional()?;
                Ok(level.as_deref().and_then(GrantLevel::parse))
            })
            .await
    }

    /// Sets the level of one Bot. Any level but `off` turns off the Bot's other connection of the same
    /// connector.
    pub(crate) async fn set_grant(&self, input: SetGrantInput) -> Result<StoredGrant, StoreError> {
        self.sqlite
            .write_async(move |conn| {
                let tx = conn.transaction()?;
                let grant = upsert_grant_tx(&tx, input)?;
                tx.commit()?;
                Ok(grant)
            })
            .await
    }

    /// Saves a sign-in to a catalog service with the tools its server listed.
    pub(crate) async fn save_catalog_connection(
        &self,
        input: SignedInConnection,
        tools: Vec<McpLiveTool>,
        grant: Option<SignInGrant>,
    ) -> Result<Connected, ConnectorStoreError> {
        let vault = self.resolve_vault()?;
        let env_id = self.environment_id.clone();
        self.sqlite
            .write_async(move |conn| {
                let tx = conn.transaction()?;
                let connection = save_connection_tx(&tx, &vault, &env_id, &input)?;
                save_tool_list_tx(&tx, &connection.id, &tools, input.now_ms)?;
                let grant = grant_sign_in_tx(&tx, &connection.id, grant, input.now_ms)?;
                tx.commit()?;
                Ok(Connected { connection, grant })
            })
            .await
            .map_err(ConnectorStoreError::from)
    }

    /// How many servers the owner added.
    pub(crate) async fn count_added_servers(&self) -> Result<u32, StoreError> {
        let env_id = self.environment_id.clone();
        self.sqlite
            .read_async(move |conn| count_added_servers(conn, &env_id))
            .await
    }

    pub(crate) async fn has_added_server(&self, server_url: &str) -> Result<bool, StoreError> {
        let env_id = self.environment_id.clone();
        let server_url = server_url.to_owned();
        self.sqlite
            .read_async(move |conn| find_added_server(conn, &env_id, &server_url))
            .await
            .map(|id| id.is_some())
    }

    /// Whether the server at this address let Sigo in once and then refused a request. A connection
    /// that a moved Bot brought was never let in.
    pub(crate) async fn was_refused_by(&self, server_url: &str) -> Result<bool, StoreError> {
        let env_id = self.environment_id.clone();
        let server_url = server_url.to_owned();
        self.sqlite
            .read_async(move |conn| {
                conn.query_row(
                    "SELECT EXISTS (
                    SELECT 1 FROM conn_connections
                    WHERE environment_id = ?1 AND server_url = ?2
                      AND status = 'reauth_required' AND authorized_at IS NOT NULL
                 )",
                    params![env_id.as_str(), server_url],
                    |row| row.get(0),
                )
                .map_err(StoreError::from)
            })
            .await
    }

    /// Saves a server that the owner added, for the owner to review. The same address is the same
    /// connection: it keeps its grants, and a review as long as the tools are the same. `None` when
    /// all `places` are taken.
    pub(crate) async fn save_added_server(
        &self,
        server: AddedServer,
        places: Option<u32>,
        grant: Option<SignInGrant>,
    ) -> Result<Option<Connected>, ConnectorStoreError> {
        let vault = self.resolve_vault()?;
        let env_id = self.environment_id.clone();
        self.sqlite
            .write_async(move |conn| {
                let tx = conn.transaction()?;
                let reconnect = find_added_server(&tx, &env_id, &server.server_url)?;
                if reconnect.is_none()
                    && let Some(places) = places
                    && count_added_servers(&tx, &env_id)? >= places
                {
                    return Ok(None);
                }
                let reviewed = match &reconnect {
                    Some(id) => query_manifest_by_id(&tx, id)?,
                    None => None,
                }
                .filter(|manifest| manifest.approved_at != NEVER_APPROVED);
                let name = reviewed
                    .as_ref()
                    .map_or(server.name, |manifest| manifest.server_name.clone());
                let now_ms = server.now_ms;
                let input = SignedInConnection {
                    reconnect,
                    connector_id: ConnectorId::from_static("mcp"),
                    kind: ConnectionKind::OwnerAdded,
                    display_name: name.clone(),
                    account: Some(ExternalAccount {
                        id: server.server_url.parse().map_err(std::io::Error::other)?,
                        label: server.server_url.clone(),
                    }),
                    server_url: Some(server.server_url.clone()),
                    scopes: server.scopes,
                    secret: server.secret,
                    now_ms,
                };
                let id = save_connection_tx(&tx, &vault, &env_id, &input)?.id;
                let manifest = match reviewed {
                    Some(reviewed) => diff_mcp_manifest(&reviewed, &server.tools, now_ms).0,
                    None => unreviewed_mcp_manifest(
                        &id,
                        &server.server_url,
                        &name,
                        &server.tools,
                        now_ms,
                    ),
                };
                save_mcp_manifest_tx(&tx, &manifest, now_ms)?;
                let grant = grant_sign_in_tx(&tx, &id, grant, now_ms)?;
                let connection = require_connection(&tx, &env_id, &id)?;
                tx.commit()?;
                Ok(Some(Connected { connection, grant }))
            })
            .await
            .map_err(ConnectorStoreError::from)
    }

    /// Replaces the tools that a catalog server last listed.
    pub(crate) async fn save_tool_list(
        &self,
        connection_id: &ConnectionId,
        tools: Vec<McpLiveTool>,
        now_ms: i64,
    ) -> Result<(), StoreError> {
        let connection_id = connection_id.clone();
        self.sqlite
            .write_async(move |conn| save_tool_list_tx(conn, &connection_id, &tools, now_ms))
            .await
    }

    /// The tools that a catalog server last listed. `None` when there is no list that can be read.
    pub(crate) async fn tool_list(
        &self,
        connection_id: &ConnectionId,
    ) -> Result<Option<StoredToolList>, StoreError> {
        let connection_id = connection_id.clone();
        self.sqlite
            .read_async(move |conn| {
                let row: Option<(String, i64)> = conn
                    .query_row(
                        "SELECT tools_json, listed_at FROM conn_tool_lists WHERE connection_id = ?1",
                        params![connection_id.as_str()],
                        |row| Ok((row.get(0)?, row.get(1)?)),
                    )
                    .optional()?;
                Ok(row.and_then(|(raw, listed_at)| {
                    let tools = serde_json::from_str(&raw).ok()?;
                    Some(StoredToolList { tools, listed_at })
                }))
            })
            .await
    }

    /// Makes the list count as old, so it is read from the server again before its next use.
    pub(crate) async fn outdate_tool_list(
        &self,
        connection_id: &ConnectionId,
    ) -> Result<(), StoreError> {
        let connection_id = connection_id.clone();
        self.sqlite
            .write_async(move |conn| {
                conn.execute(
                    "UPDATE conn_tool_lists SET listed_at = ?2 WHERE connection_id = ?1",
                    params![connection_id.as_str(), NEVER_LISTED],
                )?;
                Ok(())
            })
            .await
    }

    /// Saves what a check found out about the tools of a server. Returns `None` and changes nothing
    /// when the owner reviewed or disconnected the server since `checked` was read: the check was
    /// about an earlier review then.
    pub(crate) async fn save_manifest_check(
        &self,
        checked: McpFrozenManifest,
        now_ms: i64,
    ) -> Result<Option<StoredConnection>, StoreError> {
        let env_id = self.environment_id.clone();
        self.sqlite
            .write_async(move |conn| {
                let tx = conn.transaction()?;
                if !save_manifest_check_tx(&tx, &checked, now_ms)? {
                    return Ok(None);
                }
                let updated = query_connection_by_id(&tx, &env_id, &checked.connection_id)?;
                tx.commit()?;
                Ok(updated)
            })
            .await
    }

    /// Saves what the owner approved.
    pub(crate) async fn save_mcp_manifest(
        &self,
        manifest: McpFrozenManifest,
        now_ms: i64,
    ) -> Result<Option<StoredConnection>, StoreError> {
        let env_id = self.environment_id.clone();
        let conn_id = manifest.connection_id.clone();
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

    /// Deletes a connection with its credential, its tools and its grants, and returns what it was.
    /// `None` when there is no such connection.
    pub(crate) async fn delete_connection(
        &self,
        connection_id: &ConnectionId,
    ) -> Result<Option<RemovedConnection>, StoreError> {
        let env_id = self.environment_id.clone();
        let conn_id = connection_id.clone();
        let vault = self.vault.clone();
        self.sqlite
            .write_async(move |conn| {
                let tx = conn.transaction()?;
                let Some(connection) = query_connection_by_id(&tx, &env_id, &conn_id)? else {
                    return Ok(None);
                };
                let row = tx.query_row(
                    &format!("SELECT {SECRET_COLUMNS} FROM conn_connections WHERE id = ?1"),
                    params![conn_id.as_str()],
                    read_secret_columns,
                )?;
                let ended_grants = tx
                    .prepare(
                        "SELECT bot_id, connection_id, level, updated_at FROM conn_grants
                     WHERE connection_id = ?1 AND level != 'off'
                     ORDER BY bot_id",
                    )?
                    .query_map(params![conn_id.as_str()], map_grant_row)?
                    .collect::<Result<Vec<_>, _>>()?;
                // Explicitly delete dependent rows alongside ON DELETE CASCADE.
                for table in ["conn_grants", "conn_mcp_manifests", "conn_tool_lists"] {
                    tx.execute(
                        &format!("DELETE FROM {table} WHERE connection_id = ?1"),
                        params![conn_id.as_str()],
                    )?;
                }
                tx.execute(
                    "DELETE FROM conn_connections WHERE id = ?1",
                    params![conn_id.as_str()],
                )?;
                tx.commit()?;
                Ok(Some(RemovedConnection {
                    connection,
                    secret: decrypt_secret_row(vault.as_ref(), &row)
                        .ok()
                        .map(Option::unwrap_or_default),
                    ended_grants,
                }))
            })
            .await
    }
}

mod credentials;
mod rows;
mod sign_in;
pub(crate) use credentials::{
    Credential, CredentialRevision, StoredConnectionSecret, UNREADABLE_CREDENTIAL,
};
use rows::{
    SECRET_COLUMNS, count_added_servers, decrypt_secret_row, find_added_server, grant_sign_in_tx,
    load_all_manifests, map_connection_row, map_grant_row, query_manifest_by_id,
    read_secret_columns, require_connection, save_connection_tx, save_manifest_check_tx,
    save_mcp_manifest_tx, save_tool_list_tx,
};
pub(crate) use rows::{new_connection_id, query_connection_by_id, row_account_id, upsert_grant_tx};
pub(crate) use sign_in::{
    DeviceSignInState, PendingDeviceSignIn, PendingSignIn, ServerToAdd, SignInRequest, SignInTarget,
};

#[cfg(test)]
mod tests {
    use std::fs;

    use sigo_store::StoreConfig;
    use uuid::Uuid;

    use sigo_types::secret::SecretString;

    use super::*;
    use crate::oauth::{ClientAuth, OAuthClient, OAuthSession};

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
            oauth: Some(OAuthSession {
                token_endpoint: String::new(),
                revocation_endpoint: None,
                resource: Some(String::new()),
                client: OAuthClient {
                    client_id: "client".parse().unwrap(),
                    auth: ClientAuth::ClientSecretBasic(sentinel.clone().into()),
                },
            }),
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

        let connect = async |connector_id: &str, token: &str, level: GrantLevel| {
            let input = SignedInConnection {
                reconnect: None,
                connector_id: connector_id.parse().unwrap(),
                kind: ConnectionKind::Catalog,
                display_name: connector_id.to_owned(),
                account: None,
                server_url: None,
                scopes: Vec::new(),
                secret: Some(StoredConnectionSecret {
                    access_token: Some(token.to_owned().into()),
                    ..Default::default()
                }),
                now_ms: 1000,
            };
            let grant = SignInGrant {
                bot_id: "bot_1".parse().unwrap(),
                level: Some(level),
                default_level: GrantLevel::Write,
                from_proposal: false,
            };
            store
                .save_catalog_connection(input, Vec::new(), Some(grant))
                .await
                .unwrap()
                .connection
        };
        let gh = connect("github", "gho_secret_alice", GrantLevel::Write).await;
        let lin = connect("linear", "lin_secret_alice", GrantLevel::Read).await;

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
                .credential(&lin.id)
                .await
                .unwrap()
                .unwrap()
                .secret
                .access_token
                .as_ref()
                .map(SecretString::expose_secret),
            Some("lin_secret_alice")
        );

        let bot: BotId = "bot_1".parse().unwrap();
        // Deleting a connection cascades and removes all its grants.
        assert_eq!(store.list_grants(Some(&bot)).await.unwrap().len(), 2);
        let removed = store.delete_connection(&lin.id).await.unwrap().unwrap();
        assert_eq!(removed.ended_grants[0].level, "read");
        let secret = removed.secret.unwrap();
        assert_eq!(secret.token().unwrap().expose_secret(), "lin_secret_alice");
        assert!(store.delete_connection(&lin.id).await.unwrap().is_none());
        // A call that was on its way still brings its list.
        store
            .save_tool_list(&lin.id, Vec::new(), 3000)
            .await
            .unwrap();
        assert_eq!(store.list_grants(Some(&bot)).await.unwrap().len(), 1);

        // One that cannot be read is deleted all the same.
        let removed = store.delete_connection(&gh.id).await.unwrap().unwrap();
        assert!(removed.secret.is_none());
        assert_eq!(store.list_connections().await.unwrap().len(), 0);

        sqlite.close();
        let _ = fs::remove_dir_all(&dir);
    }
}
