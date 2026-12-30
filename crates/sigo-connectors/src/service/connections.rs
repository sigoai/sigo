//! Connection list, pasted tokens, and grant handlers.

use std::sync::Arc;

use sigo_types::id::{BotId, ConnectionId, ConnectorId, EnvironmentId};

use super::sign_in::sign_in_failed;
use super::{
    CatalogEntry, Connected, ConnectionKind, ConnectorsError, ConnectorsServiceState,
    ExternalAccount, GrantLevel, McpListing, SecretString, SetGrantInput, SignInGrant,
    SignInRequest, SignedInConnection, StoredConnection, StoredConnectionSecret, StoredGrant,
    Value, check_level_of_kind, invalid_request, json,
};
use crate::catalog::AccountTool;
use crate::config::AddedServerPlan;
use crate::http::McpToolResult;

pub(crate) struct ConnectToken {
    pub request: SignInRequest,
    pub token: SecretString,
}

pub(crate) struct GrantChange {
    pub bot_id: BotId,
    pub connection_id: ConnectionId,
    pub level: GrantLevel,
}

pub(crate) struct ConnectorList {
    pub environment_id: EnvironmentId,
    pub catalog: Arc<[CatalogEntry]>,
    pub connections: Vec<StoredConnection>,
    pub grants: Vec<StoredGrant>,
    /// The plan of the owner, when it sets a limit, and how many servers the owner added.
    pub added_servers: Option<(AddedServerPlan, u32)>,
}

/// Longest account name kept from a service.
const MAX_ACCOUNT_CHARS: usize = 200;

impl ConnectorsServiceState {
    pub(crate) async fn list_connectors(
        &self,
        bot_id: Option<BotId>,
    ) -> Result<ConnectorList, ConnectorsError> {
        // Quarantine any newly corrupted credentials lazily so `list` immediately surfaces
        // `reauth_required` without affecting healthy connectors.
        let _ = self
            .store
            .quarantine_unreadable_connections(self.clock.now().0)
            .await;
        let connections = self.store.list_connections().await?;
        let grants = self.store.list_grants(bot_id.as_ref()).await?;
        let added_servers = match self.plan.added_servers().await {
            Some(plan) => Some((plan, self.store.count_added_servers().await?)),
            None => None,
        };
        Ok(ConnectorList {
            environment_id: self.store.environment_id().clone(),
            catalog: Arc::clone(&self.catalog),
            connections,
            grants,
            added_servers,
        })
    }

    pub(super) fn require_catalog_entry(
        &self,
        connector_id: &ConnectorId,
    ) -> Result<&CatalogEntry, ConnectorsError> {
        self.catalog_entry(connector_id.as_str())
            .ok_or_else(|| invalid_request(format!("Unknown connector \"{connector_id}\".")))
    }

    pub(super) async fn prepare_sign_in(
        &self,
        mut request: SignInRequest,
    ) -> Result<SignInRequest, ConnectorsError> {
        if let Some(bot) = &request.bot_id {
            request.from_proposal = self
                .store
                .proposal_level(bot, &request.connector_id)
                .await?
                .is_some();
        }
        Ok(request)
    }

    pub(crate) async fn connect_with_token(
        &self,
        req: ConnectToken,
    ) -> Result<Connected, ConnectorsError> {
        let ConnectToken { request, token } = req;
        let request = self.prepare_sign_in(request).await?;
        let entry = self.require_catalog_entry(&request.connector_id)?;
        if !entry.accepts_token() {
            return Err(invalid_request(format!(
                "{} does not take an API token.",
                entry.name
            )));
        }
        if !(1..=4096).contains(&token.expose_secret().len()) {
            return Err(invalid_request("Token must be 1..=4096 characters."));
        }
        let secret = StoredConnectionSecret {
            access_token: Some(token),
            token_type: Some("Bearer".to_owned()),
            ..Default::default()
        };
        self.save_sign_in(entry, request, secret, Vec::new()).await
    }

    /// Proves a new credential of a catalog service and saves the connection that it makes or
    /// repairs. Nothing is saved when the service does not take it.
    pub(super) async fn save_sign_in(
        &self,
        entry: &CatalogEntry,
        request: SignInRequest,
        secret: StoredConnectionSecret,
        scopes: Vec<String>,
    ) -> Result<Connected, ConnectorsError> {
        // Listing the tools is what proves that the server takes the token.
        let token = secret
            .token()
            .map(SecretString::expose_secret)
            .unwrap_or_default();
        let listing = self.http.list_tools(&entry.server_url, Some(token)).await?;
        let account = self.read_account(entry, token, &listing).await?;
        if let Some(ref connection_id) = request.reconnect {
            self.require_same_account(entry, connection_id, account.as_ref())
                .await?;
        }

        let input = SignedInConnection {
            reconnect: request.reconnect,
            connector_id: entry.id.clone(),
            kind: ConnectionKind::Catalog,
            display_name: account.as_ref().map_or_else(
                || entry.name.to_owned(),
                |account| format!("{} ({})", entry.name, account.label),
            ),
            account,
            server_url: None,
            scopes,
            secret: Some(secret),
            now_ms: self.clock.now().0,
        };
        let grant = request.bot_id.map(|bot_id| SignInGrant {
            bot_id,
            level: request.grant_level,
            default_level: GrantLevel::Write,
            from_proposal: request.from_proposal,
        });
        let saved = self
            .store
            .save_catalog_connection(input, listing.tools, grant)
            .await?;
        self.notify_changed();
        Ok(saved)
    }

    /// Asks the server whose account the token is. `None` for a server that has no way to say: the
    /// connection then has no account name. One that has a way and does not say it now is not signed
    /// in to, because nobody would notice that the account is another one.
    async fn read_account(
        &self,
        entry: &CatalogEntry,
        token: &str,
        listing: &McpListing,
    ) -> Result<Option<ExternalAccount>, ConnectorsError> {
        let Some(account) = entry
            .account
            .filter(|account| listing.tools.iter().any(|tool| tool.name == account.tool))
        else {
            return Ok(None);
        };
        let answer = self
            .http
            .call_tool(
                &entry.server_url,
                Some(token),
                Some(&listing.session),
                account.tool,
                &json!({}),
            )
            .await
            .ok();
        let said = answer.and_then(|answer| account_in(entry, account, &answer));
        said.map(Some).ok_or_else(|| {
            sign_in_failed(format!(
                "{} did not say whose account this is. Nothing was changed. Try again.",
                entry.name
            ))
        })
    }

    pub(super) async fn require_connection_of(
        &self,
        entry: &CatalogEntry,
        connection_id: &ConnectionId,
    ) -> Result<StoredConnection, ConnectorsError> {
        self.store
            .get_connection(connection_id)
            .await?
            .filter(|connection| connection.connector_id == entry.id)
            .ok_or_else(|| ConnectorsError::ConnectionNotFound(connection_id.clone()))
    }

    /// Signing in again keeps every Bot's grant, so it must not swap the account under them.
    async fn require_same_account(
        &self,
        entry: &CatalogEntry,
        connection_id: &ConnectionId,
        account: Option<&ExternalAccount>,
    ) -> Result<(), ConnectorsError> {
        let connection = self.require_connection_of(entry, connection_id).await?;
        match account {
            Some(account)
                if connection
                    .external_account_id
                    .as_ref()
                    .is_some_and(|known| *known != account.id) =>
            {
                Err(ConnectorsError::AccountMismatch {
                    signed_in: account.label.clone(),
                    expected: connection.external_account_label,
                })
            }
            _ => Ok(()),
        }
    }

    pub(crate) async fn set_grant(&self, req: GrantChange) -> Result<StoredGrant, ConnectorsError> {
        let connection = self.require_connection(&req.connection_id).await?;
        check_level_of_kind(&connection.kind, req.level)?;
        let grant = self
            .store
            .set_grant(SetGrantInput {
                bot_id: req.bot_id,
                connection_id: req.connection_id,
                level: req.level,
                now_ms: self.clock.now().0,
            })
            .await?;
        self.notify_changed();
        Ok(grant)
    }
}

/// The account in the answer of the tool that says it. A field of the catalog may be a path, as
/// `user.id`. Vercel sends `structuredContent: null` beside the text that holds the answer.
fn account_in(
    entry: &CatalogEntry,
    account: AccountTool,
    answer: &McpToolResult,
) -> Option<ExternalAccount> {
    let fields = match answer.data.get("structuredContent") {
        Some(structured) if !structured.is_null() => structured.clone(),
        _ => serde_json::from_str(&answer.text).ok()?,
    };
    let text = |path: &str| match path.split('.').try_fold(&fields, |at, key| at.get(key))? {
        Value::String(text) if !text.is_empty() => {
            Some(text.chars().take(MAX_ACCOUNT_CHARS).collect::<String>())
        }
        Value::Number(number) => Some(number.to_string()),
        _ => None,
    };
    Some(ExternalAccount {
        id: format!("{}:{}", entry.id, text(account.id_field)?)
            .parse()
            .ok()?,
        label: text(account.label_field)?,
    })
}
