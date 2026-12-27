//! First-party connection OAuth, token, grant, and disconnect handlers.

use crate::catalog::ConnectorManifest;
use crate::store::{StoredConnection, StoredGrant};
use sigo_types::id::{BotId, ConnectionId, EnvironmentId, OAuthClientId};
use url::Url;

use super::{
    ConnectorsError, ConnectorsServiceState, OAUTH_STATE_TTL_MS, SecretString, SetGrantInput,
    StoredConnectionSecret, StoredOAuthState, UpsertConnectionInput, assert_allowed_connector_url,
    first_party_manifests, generate_oauth_state, generate_pkce_pair, get_connector_manifest,
    invalid_request, is_valid_grant_level,
};

pub(crate) struct StartOAuth {
    pub manifest: ConnectorManifest,
    pub bot_id: Option<BotId>,
    pub return_to: Url,
    pub grant_level: Option<String>,
    pub own_write_auto: bool,
    pub client_id: OAuthClientId,
    pub scopes: Vec<String>,
    pub relay_origin: Option<String>,
    pub authorize_base: String,
    pub token_url: String,
    pub api_base_url: String,
}

pub(crate) struct ConnectToken {
    pub manifest: ConnectorManifest,
    pub token: SecretString,
    pub bot_id: Option<BotId>,
    pub grant_level: Option<String>,
    pub own_write_auto: bool,
    pub api_base_url_override: Option<String>,
    pub display_name: Option<String>,
}

pub(crate) struct GrantChange {
    pub bot_id: BotId,
    pub connection_id: ConnectionId,
    pub level: String,
    pub own_write_auto: Option<bool>,
}

pub(crate) struct ConnectorList {
    pub environment_id: EnvironmentId,
    pub catalog: Vec<ConnectorManifest>,
    pub connections: Vec<StoredConnection>,
    pub grants: Vec<StoredGrant>,
}

pub(crate) struct OAuthStart {
    pub state: String,
    pub authorize_url: String,
    pub redirect_uri: String,
    pub expires_at: i64,
}

pub(crate) struct Connected {
    pub connection: StoredConnection,
    pub grant: Option<StoredGrant>,
    pub updated_existing: bool,
}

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
        Ok(ConnectorList {
            environment_id: self.store.environment_id().clone(),
            catalog: first_party_manifests(),
            connections,
            grants,
        })
    }

    pub(crate) async fn start_oauth(&self, req: StartOAuth) -> Result<OAuthStart, ConnectorsError> {
        let StartOAuth {
            manifest,
            bot_id,
            return_to: return_to_url,
            client_id,
            authorize_base,
            token_url,
            api_base_url,
            ..
        } = req;
        let redirect_uri = if let Some(ref relay_origin) = req.relay_origin {
            let base = relay_origin.trim_end_matches('/');
            let encoded_return: String =
                url::form_urlencoded::byte_serialize(return_to_url.as_str().as_bytes()).collect();
            format!("{base}/oauth/callback?return_to={encoded_return}")
        } else {
            return_to_url.to_string()
        };

        let pkce = generate_pkce_pair()?;
        let state = generate_oauth_state()?;
        let scopes = if req.scopes.is_empty() {
            manifest.default_scopes.clone()
        } else {
            req.scopes.clone()
        };
        let now_ms = self.clock.now().0;
        let expires_at = now_ms + OAUTH_STATE_TTL_MS;

        self.store
            .save_oauth_state(StoredOAuthState {
                state: state.clone(),
                connector_id: manifest.id,
                bot_id,
                code_verifier: pkce.code_verifier,
                redirect_uri: redirect_uri.clone(),
                return_to: return_to_url.to_string(),
                api_base_url,
                oauth_token_url: token_url,
                client_id: client_id.clone(),
                scopes: scopes.clone(),
                grant_level: req.grant_level,
                own_write_auto: req.own_write_auto,
                expires_at,
                created_at: now_ms,
            })
            .await?;

        let mut authorize_url =
            Url::parse(&authorize_base).map_err(|source| ConnectorsError::InvalidUrl {
                message: "Invalid authorize URL.",
                source,
            })?;
        {
            let mut qp = authorize_url.query_pairs_mut();
            qp.append_pair("response_type", "code");
            qp.append_pair("client_id", client_id.as_str());
            qp.append_pair("redirect_uri", &redirect_uri);
            qp.append_pair("scope", &scopes.join(" "));
            qp.append_pair("state", &state);
            qp.append_pair("code_challenge", &pkce.code_challenge);
            qp.append_pair("code_challenge_method", "S256");
        }

        Ok(OAuthStart {
            state,
            authorize_url: authorize_url.to_string(),
            redirect_uri,
            expires_at,
        })
    }

    pub(crate) async fn complete_oauth(
        &self,
        state: String,
        code: String,
    ) -> Result<Connected, ConnectorsError> {
        if state.len() < 16 || code.is_empty() {
            return Err(invalid_request("Invalid OAuth state or code."));
        }
        let now_ms = self.clock.now().0;

        let oauth_state = self.store.consume_oauth_state(&state, now_ms).await?;

        let Some(oauth_state) = oauth_state else {
            return Err(ConnectorsError::InvalidOAuthState);
        };
        let Some(manifest) = get_connector_manifest(&oauth_state.connector_id) else {
            return Err(invalid_request(format!(
                "Unknown connector \"{}\".",
                oauth_state.connector_id
            )));
        };

        let (secret, exchanged_scopes) = self
            .http
            .exchange_oauth_code(
                &oauth_state.oauth_token_url,
                &code,
                oauth_state.code_verifier.expose_secret(),
                &oauth_state.redirect_uri,
                &oauth_state.client_id,
                self.clock.now().0,
            )
            .await?;

        let access_token = secret
            .access_token
            .as_ref()
            .map(SecretString::expose_secret)
            .ok_or(ConnectorsError::MissingAccessToken)?;

        let identity = self
            .http
            .probe_external_account(
                &oauth_state.connector_id,
                &oauth_state.api_base_url,
                access_token,
            )
            .await?;

        let scopes = exchanged_scopes.unwrap_or(oauth_state.scopes);
        let completed_at = self.clock.now().0;
        let display_name = format!("{} ({})", manifest.name, identity.external_account_label);
        let grant_spec = oauth_state.bot_id.map(|bot_id| {
            (
                bot_id,
                oauth_state
                    .grant_level
                    .unwrap_or_else(|| "write".to_owned()),
                oauth_state.own_write_auto,
            )
        });
        let upsert_in = UpsertConnectionInput {
            connector_id: oauth_state.connector_id,
            kind: "first_party".to_owned(),
            display_name,
            external_account_id: identity.external_account_id,
            external_account_label: identity.external_account_label,
            api_base_url: oauth_state.api_base_url,
            scopes,
            status: "active".to_owned(),
            last_error: None,
            mcp_server_url: None,
            secret: Some(secret),
            now_ms: completed_at,
        };

        let (connection, grant, updated_existing) = self
            .store
            .upsert_connection_with_optional_grant(upsert_in, grant_spec)
            .await?;

        self.notify_changed();
        Ok(Connected {
            connection,
            grant,
            updated_existing,
        })
    }

    pub(crate) async fn connect_with_token(
        &self,
        req: ConnectToken,
    ) -> Result<Connected, ConnectorsError> {
        let ConnectToken {
            manifest,
            token,
            bot_id,
            ..
        } = req;
        let connector_id = manifest.id;
        let api_base_url = req
            .api_base_url_override
            .as_deref()
            .unwrap_or(&manifest.default_api_base_url)
            .to_owned();
        assert_allowed_connector_url(&api_base_url)?;

        let identity = self
            .http
            .probe_external_account(&connector_id, &api_base_url, token.expose_secret())
            .await?;

        let display_name = req
            .display_name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map_or_else(
                || format!("{} ({})", manifest.name, identity.external_account_label),
                str::to_owned,
            );
        let scopes = identity.scopes.unwrap_or(manifest.default_scopes);
        let grant_spec = bot_id.map(|bot_id| {
            (
                bot_id,
                req.grant_level.unwrap_or_else(|| "write".to_owned()),
                req.own_write_auto,
            )
        });
        let upsert_in = UpsertConnectionInput {
            connector_id,
            kind: "first_party".to_owned(),
            display_name,
            external_account_id: identity.external_account_id,
            external_account_label: identity.external_account_label,
            api_base_url,
            scopes,
            status: "active".to_owned(),
            last_error: None,
            mcp_server_url: None,
            secret: Some(StoredConnectionSecret {
                access_token: Some(token),
                token_type: Some("Bearer".to_owned()),
                ..Default::default()
            }),
            now_ms: self.clock.now().0,
        };

        let (connection, grant, updated_existing) = self
            .store
            .upsert_connection_with_optional_grant(upsert_in, grant_spec)
            .await?;

        self.notify_changed();
        Ok(Connected {
            connection,
            grant,
            updated_existing,
        })
    }

    pub(crate) async fn disconnect(
        &self,
        connection_id: ConnectionId,
    ) -> Result<StoredConnection, ConnectorsError> {
        let updated = self
            .store
            .disconnect_connection(&connection_id, self.clock.now().0)
            .await?;
        let Some(connection) = updated else {
            return Err(ConnectorsError::ConnectionNotFound(connection_id));
        };
        self.notify_changed();
        Ok(connection)
    }

    pub(crate) async fn set_grant(&self, req: GrantChange) -> Result<StoredGrant, ConnectorsError> {
        let GrantChange {
            bot_id,
            connection_id,
            level,
            own_write_auto,
        } = req;
        if !is_valid_grant_level(&level) {
            return Err(invalid_request("Invalid grant request."));
        }
        if self.store.get_connection(&connection_id).await?.is_none() {
            return Err(ConnectorsError::ConnectionNotFound(connection_id));
        }
        let previous = self.store.get_grant(&bot_id, &connection_id).await?;
        let own_write_auto =
            own_write_auto.unwrap_or_else(|| previous.is_none_or(|g| g.own_write_auto));
        let grant = self
            .store
            .set_grant(SetGrantInput {
                bot_id,
                connection_id,
                level,
                own_write_auto,
                now_ms: self.clock.now().0,
            })
            .await?;
        Ok(grant)
    }
}
