//! Connector operations and the tools of each Bot (ADR-0031, ADR-0110).

use std::sync::{Arc, Mutex};

use serde_json::{Value, json};
use sigo_store::SqliteStore;
use sigo_types::id::{BotId, ConnectionId, EnvironmentId};
use sigo_types::secret::SecretString;
use sigo_types::sync::MutexExt;
use sigo_types::time::Clock;
use tokio_util::task::TaskTracker;
use url::Url;

use crate::catalog::CatalogEntry;
use crate::config::{AccountServicePort, ActivityPort, Config, PlanPort};
use crate::error::ConnectorsError;
use crate::http::{ConnectorHttpClient, ConnectorHttpError, McpListing};
use crate::mcp_manifest::{
    FenceNonce, McpFrozenManifest, McpLiveTool, McpManifestDiff, diff_mcp_manifest,
    format_untrusted_mcp_output, hash_live_mcp_tools, reapprove_mcp_manifest, schema_without_prose,
    wrap_untrusted_content,
};
use crate::migration::ConnectionKind;
use crate::policy::{
    ConnectionStatus, ConversationKind, GrantLevel, PolicyDecision, PolicyInput, ToolEffect,
    evaluate_connector_tool_access, refuse_connection,
};
use crate::store::{
    AddedServer, Connected, ConnectorStore, ConnectorStoreError, DeviceSignInState,
    ExternalAccount, PendingDeviceSignIn, PendingSignIn, ServerToAdd, SetGrantInput, SignInGrant,
    SignInRequest, SignInTarget, SignedInConnection, StoredConnection, StoredConnectionSecret,
    StoredGrant, StoredToolList, UNREADABLE_CREDENTIAL,
};

/// Callback notified whenever Connector connections or credentials change.
pub type ConnectorChangeHook = Arc<dyn Fn() + Send + Sync>;

/// Shared state backing `sigo.connectors.v2.ConnectorsService` inside the Runtime.
#[derive(Clone)]
pub struct ConnectorsServiceState {
    store: ConnectorStore,
    http: ConnectorHttpClient,
    activity: Arc<dyn ActivityPort>,
    clock: Arc<dyn Clock>,
    catalog: Arc<[CatalogEntry]>,
    account_service: Arc<dyn AccountServicePort>,
    plan: Arc<dyn PlanPort>,
    tasks: TaskTracker,
    gates: credentials::Gates,
    on_change: Arc<Mutex<Option<ConnectorChangeHook>>>,
    /// Held while a service is asked about a code.
    device_sign_ins: Arc<tokio::sync::Mutex<()>>,
}

impl ConnectorsServiceState {
    pub async fn open(
        config: Config,
        sqlite: SqliteStore,
        activity: Arc<dyn ActivityPort>,
    ) -> Result<Self, ConnectorsError> {
        let store = ConnectorStore::open(sqlite, &config.state_dir, config.environment_id).await?;
        let _ = store
            .quarantine_unreadable_connections(config.clock.now().0)
            .await;
        let http = ConnectorHttpClient::new()?;
        Ok(Self {
            store,
            http,
            activity,
            clock: config.clock,
            catalog: config.catalog.into(),
            account_service: config.account_service,
            plan: config.plan,
            tasks: config.tasks,
            gates: credentials::Gates::default(),
            on_change: Arc::new(Mutex::new(None)),
            device_sign_ins: Arc::default(),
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

    /// Inspects Connector credentials through a query-only connection that the Runtime supplies.
    pub fn inspect_connector_degradations(
        state_dir: &std::path::Path,
        db_path: &std::path::Path,
        conn: &rusqlite::Connection,
    ) -> Vec<crate::ConnectorDegradation> {
        crate::inspect::inspect(state_dir, db_path, conn)
    }

    pub(crate) fn catalog_entry(&self, connector: &str) -> Option<&CatalogEntry> {
        self.catalog
            .iter()
            .find(|entry| entry.id.as_str() == connector)
    }

    /// The connector of a connection in Sigo's or the owner's words, for text that reaches the model:
    /// the name in the catalog, or the host of the address that the owner entered. The name of the
    /// connection is outside text: it holds the account, or what an added server calls itself.
    pub(crate) fn service_name(&self, connection: &StoredConnection) -> String {
        match connection.server_url.as_deref() {
            Some(address) => Url::parse(address).map_or_else(
                |_| "The added server".to_owned(),
                |address| host_of(&address).to_owned(),
            ),
            None => self
                .catalog_entry(connection.connector_id.as_str())
                .map_or(connection.connector_id.as_str(), |entry| entry.name)
                .to_owned(),
        }
    }

    async fn require_connection(
        &self,
        connection_id: &ConnectionId,
    ) -> Result<StoredConnection, ConnectorsError> {
        self.store
            .get_connection(connection_id)
            .await?
            .ok_or_else(|| ConnectorsError::ConnectionNotFound(connection_id.clone()))
    }
}

/// Whether a connection of this kind can have this level. Every tool of an added server asks each
/// time, so `read` would leave nothing to use.
fn check_level_of_kind(kind: &str, level: GrantLevel) -> Result<(), ConnectorsError> {
    if kind == ConnectionKind::OwnerAdded.as_str() && level == GrantLevel::Read {
        return Err(invalid_request(
            "Every tool of a server added by URL asks each time, so its access is on or off.",
        ));
    }
    Ok(())
}

fn invalid_request(message: impl Into<String>) -> ConnectorsError {
    ConnectorsError::InvalidRequest(message.into())
}

mod access;
mod add_server;
mod connections;
mod credentials;
mod device_sign_in;
mod execute;
mod mcp;
mod proposal;
pub use proposal::{
    ProposalGrant, ProposalGrantResult, ProposalRequest, finish_proposal_grant_tx,
    remove_proposal_grants,
};
mod rpc;
mod server_address;
mod sign_in;
mod tools;

use add_server::host_of;

pub use access::{AccessStanding, AccessStep, MissingAccess, WantedAccess};
pub(crate) use add_server::{AddMcpServer, ServerOutcome, ServerSignIn};
pub(crate) use connections::{ConnectToken, ConnectorList, GrantChange};
pub(crate) use credentials::{Disconnected, ManualRevocation};
pub(crate) use device_sign_in::{DeviceSignInProgress, DeviceSignInStart};
pub use execute::{
    ConnectorApproval, ConnectorFailureKind, ConnectorToolFailure, ConnectorToolInput,
    ConnectorToolResult,
};
pub(crate) use mcp::{ApproveMcpDrift, RefreshedMcpServer};
pub use rpc::ConnectorsRpc;
pub(crate) use server_address::parse_server_address;
pub(crate) use sign_in::{FinishedPage, OAuthStart, StartOAuth};
pub use tools::{CalledService, ToolSearch};
