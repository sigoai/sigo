//! Connector operations, activity tracking, and Bot tool discovery.
use sigo_types::id::{BotId, ConnectionId, EnvironmentId};

use std::sync::{Arc, Mutex};

use serde_json::{Value, json};
use sigo_store::SqliteStore;
use sigo_types::secret::SecretString;
use sigo_types::sync::MutexExt;
use sigo_types::time::Clock;

use crate::catalog::{find_first_party_tool, first_party_manifests, get_connector_manifest};
use crate::config::{ActivityPort, Config};
use crate::error::ConnectorsError;
use crate::http::{
    ConnectorHttpClient, ConnectorHttpError, assert_allowed_connector_url, generate_oauth_state,
    generate_pkce_pair,
};
use crate::mcp_manifest::{
    FenceNonce, McpFrozenManifest, classify_mcp_tool_effect, diff_mcp_manifest,
    format_untrusted_mcp_description, format_untrusted_mcp_output, freeze_mcp_manifest,
    hash_live_mcp_tools, hash_mcp_tool_schema, reapprove_mcp_manifest, schema_without_prose,
    wrap_untrusted_content,
};
use crate::policy::{PolicyDecision, PolicyInput, evaluate_connector_tool_access};
use crate::store::{
    ConnectorStore, ConnectorStoreError, SetGrantInput, StoredConnectionSecret, StoredOAuthState,
    UNREADABLE_CREDENTIAL, UpsertConnectionInput,
};

const OAUTH_STATE_TTL_MS: i64 = 15 * 60 * 1000;

/// Route from a Bot tool name to the Connection that executes it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BotConnectorToolRoute {
    FirstParty {
        connection_id: ConnectionId,
    },
    RemoteMcpDirect {
        connection_id: ConnectionId,
        remote_tool_name: String,
    },
}

/// Public catalog entry for a Connector tool authorized to a Bot.
#[derive(Debug, Clone)]
pub struct BotConnectorTool {
    pub name: String,
    pub description: String,
    pub input_schema_json: String,
    /// Side-effect class from the connector manifest: `read`, `own_write` or `external_send`.
    pub effect: String,
    pub route: BotConnectorToolRoute,
}

/// Connector tools a Bot may use for a turn plus whether any remote MCP Connection exists.
#[derive(Debug, Clone, Default)]
pub struct BotConnectorTools {
    pub tools: Vec<BotConnectorTool>,
    pub has_mcp_connection: bool,
}

/// Callback notified whenever Connector connections or credentials change.
pub type ConnectorChangeHook = Arc<dyn Fn() + Send + Sync>;

/// Shared state backing `sigo.connectors.v1.ConnectorsService` inside the Runtime.
#[derive(Clone)]
pub struct ConnectorsServiceState {
    store: ConnectorStore,
    http: ConnectorHttpClient,
    activity: Arc<dyn ActivityPort>,
    clock: Arc<dyn Clock>,
    on_change: Arc<Mutex<Option<ConnectorChangeHook>>>,
}

impl ConnectorsServiceState {
    pub async fn open(
        config: Config,
        sqlite: SqliteStore,
        activity: Arc<dyn ActivityPort>,
    ) -> Result<Self, ConnectorsError> {
        let environment_id = config.environment_id;
        let store = ConnectorStore::open(sqlite, &config.state_dir, environment_id).await?;
        let _ = store
            .quarantine_unreadable_connections(config.clock.now().0)
            .await;
        let http = ConnectorHttpClient::new()?;
        Ok(Self {
            store,
            http,
            activity,
            clock: config.clock,
            on_change: Arc::new(Mutex::new(None)),
        })
    }

    /// Registers the Runtime snapshot hook invoked synchronously after connector mutations.
    pub fn set_on_change(&self, hook: ConnectorChangeHook) {
        *self.on_change.lock_unpoisoned() = Some(hook);
    }

    pub(crate) fn notify_changed(&self) {
        let hook = self.on_change.lock_unpoisoned().clone();
        if let Some(callback) = hook {
            callback();
        }
    }

    /// Exports a Bot's Connector grants for a Bot migration bundle.
    pub fn export_bot_grants(
        conn: &rusqlite::Connection,
        bot_id: &BotId,
    ) -> Result<Vec<crate::ConnectorMigrationGrant>, sigo_store::StoreError> {
        crate::migration::export_bot_grants(conn, bot_id)
    }

    /// Imports a Bot's Connector grants inside an existing Bot migration transaction.
    pub fn import_bot_grants(
        conn: &rusqlite::Connection,
        environment_id: &EnvironmentId,
        bot_id: &BotId,
        grants: &[crate::ConnectorMigrationGrant],
        now_ms: sigo_types::time::UnixMs,
    ) -> Result<(), sigo_store::StoreError> {
        crate::migration::import_bot_grants(conn, environment_id, bot_id, grants, now_ms)
    }

    /// Inspect Connector credentials through a query-only connection supplied by the Runtime.
    pub fn inspect_connector_degradations(
        state_dir: &std::path::Path,
        db_path: &std::path::Path,
        conn: &rusqlite::Connection,
    ) -> Vec<crate::ConnectorDegradation> {
        crate::inspect::inspect(state_dir, db_path, conn)
    }

    /// Returns the active first-party and approved remote MCP tools granted to `bot_id`.
    pub async fn bot_tools(&self, bot_id: &BotId) -> Result<BotConnectorTools, ConnectorsError> {
        let Ok(connections) = self.store.list_connections().await else {
            return Ok(BotConnectorTools::default());
        };
        let Ok(grants) = self.store.list_grants(Some(bot_id)).await else {
            return Ok(BotConnectorTools::default());
        };
        let active_grants: std::collections::HashSet<ConnectionId> = grants
            .into_iter()
            .filter(|g| g.level != "off")
            .map(|g| g.connection_id)
            .collect();
        let mut out = BotConnectorTools::default();
        let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();
        for conn in connections {
            if conn.status != "active" || !active_grants.contains(&conn.id) {
                continue;
            }
            if conn.kind == "first_party" {
                if let Some(manifest) = get_connector_manifest(&conn.connector_id) {
                    for tool in manifest.tools {
                        if !seen.insert(tool.name.clone()) {
                            continue;
                        }
                        let description =
                            format!("[{} · {}] {}", manifest.name, tool.effect, tool.description);
                        out.tools.push(BotConnectorTool {
                            name: tool.name,
                            description,
                            input_schema_json: tool.input_schema_json,
                            effect: tool.effect,
                            route: BotConnectorToolRoute::FirstParty {
                                connection_id: conn.id.clone(),
                            },
                        });
                    }
                }
            } else if conn.kind == "mcp" {
                out.has_mcp_connection = true;
                if let Some(manifest) = conn.mcp_manifest {
                    for tool in manifest.tools {
                        if !tool.enabled || tool.drifted {
                            continue;
                        }
                        if !seen.insert(tool.name.clone()) {
                            continue;
                        }
                        // Prose in the schema is untrusted too: the model reads it inside the fence.
                        let schema: Value = serde_json::from_str(&tool.input_schema_json)
                            .unwrap_or_else(|_| json!({ "type": "object", "properties": {} }));
                        let bare_schema = schema_without_prose(&schema);
                        let mut described = tool.description;
                        if bare_schema != schema {
                            described.push_str("\n\nInput schema as the server describes it:\n");
                            described.push_str(&schema.to_string());
                        }
                        let description = format_untrusted_mcp_description(
                            &manifest.server_name,
                            &tool.name,
                            &described,
                        )?;
                        out.tools.push(BotConnectorTool {
                            name: tool.name.clone(),
                            description,
                            input_schema_json: bare_schema.to_string(),
                            effect: tool.effect,
                            route: BotConnectorToolRoute::RemoteMcpDirect {
                                connection_id: conn.id.clone(),
                                remote_tool_name: tool.name,
                            },
                        });
                    }
                }
            }
        }
        Ok(out)
    }
}

pub(crate) fn is_valid_grant_level(level: &str) -> bool {
    matches!(level, "off" | "read" | "write")
}

fn invalid_request(message: impl Into<String>) -> ConnectorsError {
    ConnectorsError::InvalidRequest(message.into())
}

fn bearer_token(secret: Option<&StoredConnectionSecret>) -> Option<&str> {
    secret?
        .bearer_token
        .as_ref()
        .map(SecretString::expose_secret)
}

mod connections;
mod execute;
mod mcp;
mod rpc;

pub(crate) use connections::{
    ConnectToken, Connected, ConnectorList, GrantChange, OAuthStart, StartOAuth,
};
pub use execute::{
    ConnectorApproval, ConnectorFailureKind, ConnectorToolFailure, ConnectorToolInput,
    ConnectorToolResult,
};
pub(crate) use mcp::{
    ApproveMcpDrift, InspectedMcpTool, McpInspection, RefreshedMcpServer, SaveMcpServer,
    SavedMcpServer,
};
pub use rpc::ConnectorsRpc;
