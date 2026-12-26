//! Protobuf `sigo.connectors.v1.ConnectorsService` RPC handlers inside `sigo-runtime` (ADR-0031,
//! ADR-0072). Every handler acquires a `RuntimeActivityTracker` active lease so idle exit never
//! interrupts in-flight OAuth exchanges, MCP inspections, or tool calls.

use std::sync::{Arc, Mutex};

use serde_json::{Value, json};
use sigo_protocol::connectors::v1::{
    ApproveMcpDriftRequest, ApproveMcpDriftResponse, CompleteConnectorOAuthRequest,
    CompleteConnectorOAuthResponse, ConnectConnectorTokenRequest, ConnectConnectorTokenResponse,
    ConnectorsService, DisconnectConnectorRequest, DisconnectConnectorResponse,
    ExecuteConnectorToolRequest, ExecuteConnectorToolResponse, InspectMcpServerRequest,
    InspectMcpServerResponse, InspectedMcpTool, ListConnectorsRequest, ListConnectorsResponse,
    McpFrozenManifest, RefreshMcpServerRequest, RefreshMcpServerResponse, RemoveMcpServerRequest,
    RemoveMcpServerResponse, SaveMcpServerRequest, SaveMcpServerResponse,
    SetConnectionGrantRequest, SetConnectionGrantResponse, StartConnectorOAuthRequest,
    StartConnectorOAuthResponse,
};
use sigo_rpc::{RpcAuthorizer, StatusCode, Trailer};
use sigo_store::SqliteStore;
use sigo_types::error::codes;
use sigo_types::secret::SecretString;
use sigo_types::sync::MutexExt;
use sigo_types::time::Clock;
use url::Url;

use crate::catalog::{find_first_party_tool, first_party_manifests, get_connector_manifest};
use crate::config::{ActivityPort, Config, WorkbenchCall};
use crate::error::ConnectorsError;
use crate::http::{
    ConnectorHttpClient, ConnectorHttpError, assert_allowed_connector_url, generate_oauth_state,
    generate_pkce_pair,
};
use crate::mcp_manifest::{
    FenceNonce, classify_mcp_tool_effect, diff_mcp_manifest, format_untrusted_mcp_description,
    format_untrusted_mcp_output, freeze_mcp_manifest, hash_live_mcp_tools, hash_mcp_tool_schema,
    reapprove_mcp_manifest, schema_without_prose, wrap_untrusted_content,
};
use crate::policy::{PolicyDecision, PolicyInput, evaluate_connector_tool_access};
use crate::store::{
    ConnectorStore, ConnectorStoreError, SetGrantInput, StoredConnectionSecret, StoredOAuthState,
    UNREADABLE_CREDENTIAL, UpsertConnectionInput,
};
use crate::vault::VaultError;

const OAUTH_STATE_TTL_MS: i64 = 15 * 60 * 1000;

/// Route from a Bot tool name to the Connection that executes it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BotConnectorToolRoute {
    FirstParty {
        connection_id: String,
    },
    RemoteMcpDirect {
        connection_id: String,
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
        let environment_id = config.environment_id.as_str().to_owned();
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
        bot_id: &str,
    ) -> Result<Vec<crate::ConnectorMigrationGrant>, sigo_store::StoreError> {
        crate::migration::export_bot_grants(conn, bot_id)
    }

    /// Imports a Bot's Connector grants inside an existing Bot migration transaction.
    pub fn import_bot_grants(
        conn: &rusqlite::Connection,
        environment_id: &str,
        bot_id: &str,
        grants: &[crate::ConnectorMigrationGrant],
        now_ms: sigo_types::time::UnixMs,
    ) -> Result<(), sigo_store::StoreError> {
        crate::migration::import_bot_grants(conn, environment_id, bot_id, grants, now_ms)
    }

    /// Inspects `<state_dir>/bots.sqlite` read-only for Connector credential degradations.
    pub fn inspect_connector_degradations(
        state_dir: &std::path::Path,
    ) -> Vec<crate::ConnectorDegradation> {
        crate::inspect::inspect_connector_degradations(state_dir)
    }

    /// Reads connector health for the live Runtime state publisher.
    pub async fn inspect_connector_degradations_async(
        state_dir: &std::path::Path,
    ) -> Vec<crate::ConnectorDegradation> {
        crate::inspect::inspect_connector_degradations_async(state_dir).await
    }

    /// Returns the active first-party and approved remote MCP tools granted to `bot_id`.
    pub async fn bot_tools(&self, bot_id: &str) -> Result<BotConnectorTools, ConnectorsError> {
        let Ok(connections) = self.store.list_connections().await else {
            return Ok(BotConnectorTools::default());
        };
        let Ok(grants) = self.store.list_grants(Some(bot_id)).await else {
            return Ok(BotConnectorTools::default());
        };
        let active_grants: std::collections::HashSet<String> = grants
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

fn is_valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

fn is_valid_grant_level(level: &str) -> bool {
    matches!(level, "off" | "read" | "write")
}

fn invalid_request(message: impl Into<String>) -> Trailer {
    Trailer::error(StatusCode::InvalidArgument, codes::INVALID_REQUEST, message)
}

fn connection_not_found(connection_id: &str) -> Trailer {
    Trailer::error(
        StatusCode::NotFound,
        codes::CONNECTION_NOT_FOUND,
        format!("Connection \"{connection_id}\" not found."),
    )
}

fn auth_failed(message: impl Into<String>) -> Trailer {
    Trailer::error(StatusCode::Unauthenticated, codes::AUTH_FAILED, message)
}

fn bearer_token(secret: Option<&StoredConnectionSecret>) -> Option<&str> {
    secret?
        .bearer_token
        .as_ref()
        .map(SecretString::expose_secret)
}

fn map_http_err(err: ConnectorHttpError) -> Trailer {
    match err {
        ConnectorHttpError::InvalidUrl(msg) | ConnectorHttpError::InvalidArgument(msg) => {
            invalid_request(msg)
        }
        ConnectorHttpError::AuthFailed { message, .. } => auth_failed(message),
        ConnectorHttpError::Upstream(msg) => {
            Trailer::error(StatusCode::Unavailable, codes::UPSTREAM_ERROR, msg)
        }
    }
}

fn exec_fail(
    outcome: &str,
    code: &str,
    message: impl Into<String>,
) -> ExecuteConnectorToolResponse {
    ExecuteConnectorToolResponse {
        ok: false,
        text: String::new(),
        tainted: false,
        effect: String::new(),
        data_json: None,
        outcome: outcome.to_owned(),
        code: code.to_owned(),
        message: message.into(),
        decision_card_id: None,
        intent_hash: None,
        diff: None,
    }
}

fn internal_err(err: impl std::fmt::Display) -> Trailer {
    Trailer::error(StatusCode::Internal, "", err.to_string())
}

mod connections;
mod execute;
mod mcp;
mod rpc;

pub use rpc::ConnectorsRpc;
