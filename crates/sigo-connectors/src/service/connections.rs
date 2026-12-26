//! Connection sign-in, grant, and disconnect handlers.

use super::{
    CatalogEntry, CompleteConnectorOAuthRequest, CompleteConnectorOAuthResponse,
    ConnectConnectorTokenRequest, ConnectConnectorTokenResponse, ConnectionKind,
    ConnectorsServiceState, DisconnectConnectorRequest, DisconnectConnectorResponse,
    ExternalAccount, ListConnectorsRequest, ListConnectorsResponse, McpListing, SecretString,
    SetConnectionGrantRequest, SetConnectionGrantResponse, SetGrantInput, SignInGrant,
    SignedInConnection, StartConnectorOAuthRequest, StartConnectorOAuthResponse, StatusCode,
    StoredConnectionSecret, Trailer, Value, check_level_of_kind, codes, connection_not_found,
    internal_err, invalid_request, is_valid_grant_level, is_valid_id, json, map_http_err,
};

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
        Ok(ListConnectorsResponse {
            environment_id: self.store.environment_id().to_owned(),
            catalog: self.catalog.iter().map(Into::into).collect(),
            connections,
            grants,
        })
    }

    /// Signing in by OAuth starts here once the Host daemon finds the server's sign-in by itself
    /// (SIGO-1356). Until then it answers with the way that works.
    pub fn start_oauth(
        &self,
        req: &StartConnectorOAuthRequest,
    ) -> Result<StartConnectorOAuthResponse, Trailer> {
        let entry = self.require_catalog_entry(&req.connector_id)?;
        Err(Trailer::error(
            StatusCode::FailedPrecondition,
            codes::UNSUPPORTED,
            format!(
                "This version of Sigo cannot open the sign-in page of {}. Paste an API token instead.",
                entry.name
            ),
        ))
    }

    /// No sign-in is ever pending while [`Self::start_oauth`] starts none (SIGO-1356).
    pub fn complete_oauth(
        &self,
        _req: &CompleteConnectorOAuthRequest,
    ) -> Result<CompleteConnectorOAuthResponse, Trailer> {
        Err(Trailer::error(
            StatusCode::InvalidArgument,
            codes::INVALID_OAUTH_STATE,
            "This sign-in has ended. Start it again from Connectors.",
        ))
    }

    fn require_catalog_entry(&self, connector_id: &str) -> Result<&CatalogEntry, Trailer> {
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
        if let Some(ref bot_id) = req.bot_id
            && !is_valid_id(bot_id)
        {
            return Err(invalid_request("Invalid botId."));
        }
        if let Some(ref level) = req.grant_level
            && !is_valid_grant_level(level)
        {
            return Err(invalid_request("Invalid grantLevel."));
        }

        // Listing the tools is what proves that the server takes the token.
        let listing = self
            .http
            .list_tools(&entry.server_url, Some(token.expose_secret()))
            .await
            .map_err(map_http_err)?;
        let account = self
            .read_account(entry, token.expose_secret(), &listing)
            .await;
        if let Some(ref connection_id) = req.reconnect_connection_id {
            self.require_same_account(entry, connection_id, account.as_ref())
                .await?;
        }

        let input = SignedInConnection {
            reconnect: req.reconnect_connection_id,
            connector_id: entry.id.to_owned(),
            kind: ConnectionKind::Catalog,
            display_name: account.as_ref().map_or_else(
                || entry.name.to_owned(),
                |account| format!("{} ({})", entry.name, account.label),
            ),
            account,
            server_url: None,
            secret: Some(StoredConnectionSecret {
                access_token: Some(token),
                token_type: Some("Bearer".to_owned()),
                ..Default::default()
            }),
            now_ms: self.clock.now().0,
        };
        let grant = req.bot_id.map(|bot_id| SignInGrant {
            bot_id,
            level: req.grant_level,
            default_level: "write",
        });
        let store = self.store.clone();
        let (connection, grant) = tokio::task::spawn_blocking(move || {
            store.save_catalog_connection(input, listing.tools, grant)
        })
        .await
        .map_err(internal_err)?
        .map_err(internal_err)?;

        self.notify_changed();
        Ok(ConnectConnectorTokenResponse {
            connection: Some(connection),
            grant,
        })
    }

    /// Asks the server whose account the token is. A server that does not say still works: the
    /// connection then has no account name.
    async fn read_account(
        &self,
        entry: &CatalogEntry,
        token: &str,
        listing: &McpListing,
    ) -> Option<ExternalAccount> {
        let account = entry
            .account
            .filter(|account| listing.tools.iter().any(|tool| tool.name == account.tool))?;
        let result = self
            .http
            .call_tool(
                &entry.server_url,
                Some(token),
                listing.session_id.as_deref(),
                account.tool,
                &json!({}),
            )
            .await
            .ok()?;
        let fields = match result.data.get("structuredContent") {
            Some(structured) => structured.clone(),
            None => serde_json::from_str(&result.text).ok()?,
        };
        let text = |field: &str| match fields.get(field)? {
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

    /// Signing in again keeps every Bot's grant, so it must not swap the account under them.
    async fn require_same_account(
        &self,
        entry: &CatalogEntry,
        connection_id: &str,
        account: Option<&ExternalAccount>,
    ) -> Result<(), Trailer> {
        let store = self.store.clone();
        let id = connection_id.to_owned();
        let connection = tokio::task::spawn_blocking(move || store.get_connection(&id))
            .await
            .map_err(internal_err)?
            .map_err(internal_err)?
            .filter(|connection| connection.connector_id == entry.id)
            .ok_or_else(|| connection_not_found(connection_id))?;
        match account {
            Some(account)
                if !connection.external_account_id.is_empty()
                    && connection.external_account_id != account.id =>
            {
                Err(Trailer::error(
                    StatusCode::FailedPrecondition,
                    codes::ACCOUNT_MISMATCH,
                    format!(
                        "This token belongs to {}, but the connection is for {}. Use a token of {}.",
                        account.label,
                        connection.external_account_label,
                        connection.external_account_label
                    ),
                ))
            }
            _ => Ok(()),
        }
    }

    pub fn disconnect(
        &self,
        req: &DisconnectConnectorRequest,
    ) -> Result<DisconnectConnectorResponse, Trailer> {
        if !is_valid_id(&req.connection_id) {
            return Err(invalid_request("Invalid connectionId."));
        }
        let updated = self
            .store
            .disconnect_connection(&req.connection_id, self.clock.now().0)
            .map_err(internal_err)?;
        let Some(connection) = updated else {
            return Err(connection_not_found(&req.connection_id));
        };
        self.notify_changed();
        Ok(DisconnectConnectorResponse {
            connection: Some(connection),
        })
    }

    pub fn set_grant(
        &self,
        req: SetConnectionGrantRequest,
    ) -> Result<SetConnectionGrantResponse, Trailer> {
        if !is_valid_id(&req.bot_id)
            || !is_valid_id(&req.connection_id)
            || !is_valid_grant_level(&req.level)
        {
            return Err(invalid_request("Invalid grant request."));
        }
        let Some(connection) = self
            .store
            .get_connection(&req.connection_id)
            .map_err(internal_err)?
        else {
            return Err(connection_not_found(&req.connection_id));
        };
        check_level_of_kind(&connection.kind, &req.level)?;
        let grant = self
            .store
            .set_grant(SetGrantInput {
                bot_id: req.bot_id,
                connection_id: req.connection_id,
                level: req.level,
                now_ms: self.clock.now().0,
            })
            .map_err(internal_err)?;
        Ok(SetConnectionGrantResponse { grant: Some(grant) })
    }
}
