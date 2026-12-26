//! Connection list, pasted tokens, and grant handlers.

use super::sign_in::sign_in_failed;
use super::{
    AddedServerLimit, CatalogEntry, ConnectConnectorTokenRequest, ConnectConnectorTokenResponse,
    ConnectionGrant, ConnectionKind, ConnectionView, ConnectorsServiceState, ExternalAccount,
    GrantLevel, ListConnectorsRequest, ListConnectorsResponse, McpListing, SecretString,
    SetConnectionGrantRequest, SetConnectionGrantResponse, SetGrantInput, SignInGrant,
    SignInRequest, SignedInConnection, StatusCode, StoredConnectionSecret, Trailer, Value,
    check_level_of_kind, codes, connection_not_found, internal_err, invalid_request, is_valid_id,
    json, map_http_err, parse_level,
};
use crate::catalog::AccountTool;
use crate::http::McpToolResult;

/// What the owner asks for, checked, when a sign-in to a catalog service starts.
pub(super) fn sign_in_request(
    connector_id: String,
    bot_id: Option<String>,
    grant_level: Option<&str>,
    reconnect: Option<String>,
) -> Result<SignInRequest, Trailer> {
    if bot_id.as_deref().is_some_and(|id| !is_valid_id(id)) {
        return Err(invalid_request("Invalid botId."));
    }
    Ok(SignInRequest {
        connector_id,
        bot_id,
        grant_level: grant_level.map(parse_level).transpose()?,
        reconnect,
    })
}

/// Longest account name kept from a service.
const MAX_ACCOUNT_CHARS: usize = 200;

impl ConnectorsServiceState {
    pub fn list_connectors(
        &self,
        req: &ListConnectorsRequest,
    ) -> Result<ListConnectorsResponse, Trailer> {
        if let Some(ref bot_id) = req.bot_id
            && !is_valid_id(bot_id)
        {
            return Err(invalid_request("Invalid botId."));
        }
        // Quarantine any newly corrupted credentials lazily so `list` immediately surfaces
        // `reauth_required` without affecting healthy connectors.
        let _ = self
            .store
            .quarantine_unreadable_connections(self.clock.now().0);
        let connections = self.store.list_connections().map_err(internal_err)?;
        let grants = self
            .store
            .list_grants(req.bot_id.as_deref())
            .map_err(internal_err)?;
        let added_server_limit = match self.plan.added_servers() {
            Some(plan) => Some(AddedServerLimit {
                plan: plan.name,
                servers: plan.servers,
                used: self.store.count_added_servers().map_err(internal_err)?,
            }),
            None => None,
        };
        Ok(ListConnectorsResponse {
            environment_id: self.store.environment_id().to_owned(),
            catalog: self.catalog.iter().map(Into::into).collect(),
            connections,
            grants,
            added_server_limit,
        })
    }

    pub(super) fn require_catalog_entry(
        &self,
        connector_id: &str,
    ) -> Result<&CatalogEntry, Trailer> {
        self.catalog_entry(connector_id)
            .ok_or_else(|| invalid_request(format!("Unknown connector \"{connector_id}\".")))
    }

    pub async fn connect_with_token(
        &self,
        req: ConnectConnectorTokenRequest,
    ) -> Result<ConnectConnectorTokenResponse, Trailer> {
        let entry = self.require_catalog_entry(&req.connector_id)?;
        if !entry.accepts_token() {
            return Err(invalid_request(format!(
                "{} does not take an API token.",
                entry.name
            )));
        }
        let token = SecretString::new(req.token.trim().to_owned());
        if !(1..=4096).contains(&token.expose_secret().len()) {
            return Err(invalid_request("Token must be 1..=4096 characters."));
        }
        let request = sign_in_request(
            req.connector_id,
            req.bot_id,
            req.grant_level.as_deref(),
            req.reconnect_connection_id,
        )?;
        let secret = StoredConnectionSecret {
            access_token: Some(token),
            token_type: Some("Bearer".to_owned()),
            ..Default::default()
        };
        let (connection, grant) = self
            .save_sign_in(entry, request, secret, Vec::new())
            .await?;
        Ok(ConnectConnectorTokenResponse {
            connection: Some(connection),
            grant,
        })
    }

    /// Proves a new credential of a catalog service and saves the connection that it makes or
    /// repairs. Nothing is saved when the service does not take it.
    pub(super) async fn save_sign_in(
        &self,
        entry: &CatalogEntry,
        request: SignInRequest,
        secret: StoredConnectionSecret,
        scopes: Vec<String>,
    ) -> Result<(ConnectionView, Option<ConnectionGrant>), Trailer> {
        // Listing the tools is what proves that the server takes the token.
        let token = secret
            .token()
            .map(SecretString::expose_secret)
            .unwrap_or_default();
        let listing = self
            .http
            .list_tools(&entry.server_url, Some(token))
            .await
            .map_err(map_http_err)?;
        let account = self.read_account(entry, token, &listing).await?;
        if let Some(ref connection_id) = request.reconnect {
            self.require_same_account(entry, connection_id, account.as_ref())
                .await?;
        }

        let input = SignedInConnection {
            reconnect: request.reconnect,
            connector_id: entry.id.to_owned(),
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
        });
        let saved = self
            .on_store(move |store| store.save_catalog_connection(input, listing.tools, grant))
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
    ) -> Result<Option<ExternalAccount>, Trailer> {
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
                listing.session_id.as_deref(),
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
        connection_id: &str,
    ) -> Result<ConnectionView, Trailer> {
        let id = connection_id.to_owned();
        self.on_store(move |store| store.get_connection(&id))
            .await?
            .filter(|connection| connection.connector_id == entry.id)
            .ok_or_else(|| connection_not_found(connection_id))
    }

    /// Signing in again keeps every Bot's grant, so it must not swap the account under them.
    async fn require_same_account(
        &self,
        entry: &CatalogEntry,
        connection_id: &str,
        account: Option<&ExternalAccount>,
    ) -> Result<(), Trailer> {
        let connection = self.require_connection_of(entry, connection_id).await?;
        match account {
            Some(account)
                if !connection.external_account_id.is_empty()
                    && connection.external_account_id != account.id =>
            {
                Err(Trailer::error(
                    StatusCode::FailedPrecondition,
                    codes::ACCOUNT_MISMATCH,
                    format!(
                        "You signed in as {}, but this connection is for {}. Sign in as {} to repair it.",
                        account.label,
                        connection.external_account_label,
                        connection.external_account_label
                    ),
                ))
            }
            _ => Ok(()),
        }
    }

    pub fn set_grant(
        &self,
        req: SetConnectionGrantRequest,
    ) -> Result<SetConnectionGrantResponse, Trailer> {
        if !is_valid_id(&req.bot_id) || !is_valid_id(&req.connection_id) {
            return Err(invalid_request("Invalid grant request."));
        }
        let level = parse_level(&req.level)?;
        let Some(connection) = self
            .store
            .get_connection(&req.connection_id)
            .map_err(internal_err)?
        else {
            return Err(connection_not_found(&req.connection_id));
        };
        check_level_of_kind(&connection.kind, level)?;
        let grant = self
            .store
            .set_grant(SetGrantInput {
                bot_id: req.bot_id,
                connection_id: req.connection_id,
                level,
                now_ms: self.clock.now().0,
            })
            .map_err(internal_err)?;
        Ok(SetConnectionGrantResponse { grant: Some(grant) })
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
        id: format!("{}:{}", entry.id, text(account.id_field)?),
        label: text(account.label_field)?,
    })
}
