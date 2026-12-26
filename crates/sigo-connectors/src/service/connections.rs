//! First-party connection OAuth, token, grant, and disconnect handlers.

use super::{
    CompleteConnectorOAuthRequest, CompleteConnectorOAuthResponse, ConnectConnectorTokenRequest,
    ConnectConnectorTokenResponse, ConnectorsServiceState, DisconnectConnectorRequest,
    DisconnectConnectorResponse, ListConnectorsRequest, ListConnectorsResponse, OAUTH_STATE_TTL_MS,
    SecretString, SetConnectionGrantRequest, SetConnectionGrantResponse, SetGrantInput,
    StartConnectorOAuthRequest, StartConnectorOAuthResponse, StatusCode, StoredConnectionSecret,
    StoredOAuthState, Trailer, UpsertConnectionInput, Url, assert_allowed_connector_url,
    auth_failed, codes, connection_not_found, first_party_manifests, generate_oauth_state,
    generate_pkce_pair, get_connector_manifest, internal_err, invalid_request,
    is_valid_grant_level, map_http_err, parse_bot_id, parse_connection_id,
};

impl ConnectorsServiceState {
    pub async fn list_connectors(
        &self,
        req: &ListConnectorsRequest,
    ) -> Result<ListConnectorsResponse, Trailer> {
        let bot_id = parse_bot_id(req.bot_id.as_deref())?;
        // Quarantine any newly corrupted credentials lazily so `list` immediately surfaces
        // `reauth_required` without affecting healthy connectors.
        let _ = self
            .store
            .quarantine_unreadable_connections(self.clock.now().0)
            .await;
        let connections = self.store.list_connections().await.map_err(internal_err)?;
        let grants = self
            .store
            .list_grants(bot_id.as_ref())
            .await
            .map_err(internal_err)?;
        Ok(ListConnectorsResponse {
            environment_id: self.store.environment_id().to_string(),
            catalog: first_party_manifests(),
            connections: connections.into_iter().map(Into::into).collect(),
            grants: grants.into_iter().map(Into::into).collect(),
        })
    }

    pub async fn start_oauth(
        &self,
        req: StartConnectorOAuthRequest,
    ) -> Result<StartConnectorOAuthResponse, Trailer> {
        let connector_id: sigo_types::id::ConnectorId = req
            .connector_id
            .parse()
            .map_err(|_| invalid_request("Invalid connectorId."))?;
        let Some(manifest) = get_connector_manifest(&connector_id) else {
            return Err(invalid_request(format!(
                "Unknown connector \"{}\".",
                req.connector_id
            )));
        };
        let bot_id = parse_bot_id(req.bot_id.as_deref())?;
        if let Some(ref level) = req.grant_level
            && !is_valid_grant_level(level)
        {
            return Err(invalid_request("Invalid grantLevel."));
        }
        let return_to_url =
            Url::parse(&req.return_to).map_err(|_| invalid_request("Invalid returnTo URL."))?;
        let authorize_base = req
            .authorize_url_override
            .as_deref()
            .unwrap_or(&manifest.oauth_authorize_url);
        let token_url = req
            .token_url_override
            .as_deref()
            .unwrap_or(&manifest.oauth_token_url);
        let api_base_url = req
            .api_base_url_override
            .as_deref()
            .unwrap_or(&manifest.default_api_base_url);
        assert_allowed_connector_url(authorize_base).map_err(map_http_err)?;
        assert_allowed_connector_url(token_url).map_err(map_http_err)?;
        assert_allowed_connector_url(api_base_url).map_err(map_http_err)?;

        let redirect_uri = if let Some(ref relay_origin) = req.relay_origin {
            let base = relay_origin.trim_end_matches('/');
            let encoded_return: String =
                url::form_urlencoded::byte_serialize(return_to_url.as_str().as_bytes()).collect();
            format!("{base}/oauth/callback?return_to={encoded_return}")
        } else {
            return_to_url.to_string()
        };

        let pkce = generate_pkce_pair().map_err(internal_err)?;
        let state = generate_oauth_state().map_err(internal_err)?;
        let scopes = if req.scopes.is_empty() {
            manifest.default_scopes.clone()
        } else {
            req.scopes.clone()
        };
        let client_id = req
            .client_id
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| format!("sigo-{}", req.connector_id))
            .parse::<sigo_types::id::OAuthClientId>()
            .map_err(|_| invalid_request("Invalid clientId."))?;
        let now_ms = self.clock.now().0;
        let expires_at = now_ms + OAUTH_STATE_TTL_MS;

        self.store
            .save_oauth_state(StoredOAuthState {
                state: state.clone(),
                connector_id,
                bot_id,
                code_verifier: pkce.code_verifier,
                redirect_uri: redirect_uri.clone(),
                return_to: return_to_url.to_string(),
                api_base_url: api_base_url.to_owned(),
                oauth_token_url: token_url.to_owned(),
                client_id: client_id.clone(),
                scopes: scopes.clone(),
                grant_level: req.grant_level,
                own_write_auto: req.own_write_auto.unwrap_or(true),
                expires_at,
                created_at: now_ms,
            })
            .await
            .map_err(internal_err)?;

        let mut authorize_url =
            Url::parse(authorize_base).map_err(|_| invalid_request("Invalid authorize URL."))?;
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

        Ok(StartConnectorOAuthResponse {
            state,
            authorize_url: authorize_url.to_string(),
            redirect_uri,
            expires_at,
        })
    }

    pub async fn complete_oauth(
        &self,
        req: CompleteConnectorOAuthRequest,
    ) -> Result<CompleteConnectorOAuthResponse, Trailer> {
        if req.state.len() < 16 || req.code.is_empty() {
            return Err(invalid_request("Invalid OAuth state or code."));
        }
        let now_ms = self.clock.now().0;

        let state_key = req.state.clone();
        let oauth_state = self
            .store
            .consume_oauth_state(&state_key, now_ms)
            .await
            .map_err(internal_err)?;

        let Some(oauth_state) = oauth_state else {
            return Err(Trailer::error(
                StatusCode::InvalidArgument,
                codes::INVALID_OAUTH_STATE,
                "OAuth state is missing, expired, or already used.",
            ));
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
                &req.code,
                oauth_state.code_verifier.expose_secret(),
                &oauth_state.redirect_uri,
                &oauth_state.client_id,
                self.clock.now().0,
            )
            .await
            .map_err(map_http_err)?;

        let access_token = secret
            .access_token
            .as_ref()
            .map(SecretString::expose_secret)
            .ok_or_else(|| auth_failed("OAuth response omitted access_token."))?;

        let identity = self
            .http
            .probe_external_account(
                &oauth_state.connector_id,
                &oauth_state.api_base_url,
                access_token,
            )
            .await
            .map_err(map_http_err)?;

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
            .await
            .map_err(internal_err)?;

        self.notify_changed();
        Ok(CompleteConnectorOAuthResponse {
            connection: Some(connection.into()),
            grant: grant.map(Into::into),
            updated_existing,
        })
    }

    pub async fn connect_with_token(
        &self,
        req: ConnectConnectorTokenRequest,
    ) -> Result<ConnectConnectorTokenResponse, Trailer> {
        let connector_id: sigo_types::id::ConnectorId = req
            .connector_id
            .parse()
            .map_err(|_| invalid_request("Invalid connectorId."))?;
        let Some(manifest) = get_connector_manifest(&connector_id) else {
            return Err(invalid_request(format!(
                "Unknown connector \"{}\".",
                req.connector_id
            )));
        };
        let token = SecretString::new(req.token.trim().to_owned());
        if !(1..=4096).contains(&token.expose_secret().len()) {
            return Err(invalid_request("Token must be 1..=4096 characters."));
        }
        let bot_id = parse_bot_id(req.bot_id.as_deref())?;
        if let Some(ref level) = req.grant_level
            && !is_valid_grant_level(level)
        {
            return Err(invalid_request("Invalid grantLevel."));
        }
        let api_base_url = req
            .api_base_url_override
            .as_deref()
            .unwrap_or(&manifest.default_api_base_url)
            .to_owned();
        assert_allowed_connector_url(&api_base_url).map_err(map_http_err)?;

        let identity = self
            .http
            .probe_external_account(&connector_id, &api_base_url, token.expose_secret())
            .await
            .map_err(map_http_err)?;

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
                req.own_write_auto.unwrap_or(true),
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
            .await
            .map_err(internal_err)?;

        self.notify_changed();
        Ok(ConnectConnectorTokenResponse {
            connection: Some(connection.into()),
            grant: grant.map(Into::into),
            updated_existing,
        })
    }

    pub async fn disconnect(
        &self,
        req: &DisconnectConnectorRequest,
    ) -> Result<DisconnectConnectorResponse, Trailer> {
        let connection_id = parse_connection_id(&req.connection_id)?;
        let updated = self
            .store
            .disconnect_connection(&connection_id, self.clock.now().0)
            .await
            .map_err(internal_err)?;
        let Some(connection) = updated else {
            return Err(connection_not_found(&connection_id));
        };
        self.notify_changed();
        Ok(DisconnectConnectorResponse {
            connection: Some(connection.into()),
        })
    }

    pub async fn set_grant(
        &self,
        req: SetConnectionGrantRequest,
    ) -> Result<SetConnectionGrantResponse, Trailer> {
        let bot_id = req
            .bot_id
            .parse::<sigo_types::id::BotId>()
            .map_err(|_| invalid_request("Invalid botId."))?;
        let connection_id = parse_connection_id(&req.connection_id)?;
        if !is_valid_grant_level(&req.level) {
            return Err(invalid_request("Invalid grant request."));
        }
        if self
            .store
            .get_connection(&connection_id)
            .await
            .map_err(internal_err)?
            .is_none()
        {
            return Err(connection_not_found(&connection_id));
        }
        let previous = self
            .store
            .get_grant(&bot_id, &connection_id)
            .await
            .map_err(internal_err)?;
        let own_write_auto = req
            .own_write_auto
            .unwrap_or_else(|| previous.is_none_or(|g| g.own_write_auto));
        let grant = self
            .store
            .set_grant(SetGrantInput {
                bot_id,
                connection_id,
                level: req.level,
                own_write_auto,
                now_ms: self.clock.now().0,
            })
            .await
            .map_err(internal_err)?;
        Ok(SetConnectionGrantResponse {
            grant: Some(grant.into()),
        })
    }
}
