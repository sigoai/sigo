//! Remote MCP inspection, frozen manifest, refresh, drift approval, and removal handlers.

use super::{
    ApproveMcpDriftRequest, ApproveMcpDriftResponse, ConnectionKind, ConnectorsServiceState,
    ExternalAccount, InspectMcpServerRequest, InspectMcpServerResponse, InspectedMcpTool,
    McpListing, OWNER_ADDED_EFFECT, RefreshMcpServerRequest, RefreshMcpServerResponse,
    RemoveMcpServerRequest, RemoveMcpServerResponse, SaveMcpServerRequest, SaveMcpServerResponse,
    SecretString, SignInGrant, SignedInConnection, StatusCode, StoredConnectionSecret, Trailer,
    VaultError, assert_allowed_connector_url, check_level_of_kind, codes, connection_not_found,
    diff_mcp_manifest, format_untrusted_mcp_description, freeze_mcp_manifest, hash_live_mcp_tools,
    hash_mcp_tool_schema, internal_err, invalid_request, is_valid_grant_level, is_valid_id,
    map_http_err, reapprove_mcp_manifest,
};

impl ConnectorsServiceState {
    pub async fn inspect_mcp_server(
        &self,
        req: InspectMcpServerRequest,
    ) -> Result<InspectMcpServerResponse, Trailer> {
        assert_allowed_connector_url(&req.server_url).map_err(map_http_err)?;
        let bearer = req
            .bearer_token
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());

        let McpListing {
            server_name,
            tools: mut live_tools,
            ..
        } = self
            .http
            .list_tools(&req.server_url, bearer)
            .await
            .map_err(map_http_err)?;
        live_tools.sort_by(|a, b| a.name.cmp(&b.name));

        let tools: Vec<InspectedMcpTool> = live_tools
            .iter()
            .map(|tool| {
                let schema_hash = hash_mcp_tool_schema(&tool.input_schema);
                let input_schema_json = serde_json::to_string(&tool.input_schema)
                    .unwrap_or_else(|_| r#"{"type":"object","properties":{}}"#.to_owned());
                Ok(InspectedMcpTool {
                    name: tool.name.clone(),
                    description: tool.description.clone(),
                    wrapped_description: format_untrusted_mcp_description(
                        &server_name,
                        &tool.name,
                        &tool.description,
                    )?,
                    input_schema_json,
                    schema_hash,
                    effect: OWNER_ADDED_EFFECT.to_owned(),
                })
            })
            .collect::<Result<_, VaultError>>()
            .map_err(internal_err)?;

        let manifest_hash = hash_live_mcp_tools(&live_tools);

        Ok(InspectMcpServerResponse {
            server_url: req.server_url,
            server_name,
            manifest_hash,
            tools,
        })
    }

    pub async fn save_mcp_server(
        &self,
        req: SaveMcpServerRequest,
    ) -> Result<SaveMcpServerResponse, Trailer> {
        let normalized_url = assert_allowed_connector_url(&req.server_url)
            .map_err(map_http_err)?
            .to_string();
        let server_name = req.server_name.trim().to_owned();
        if server_name.is_empty() || server_name.len() > 120 {
            return Err(invalid_request(
                "MCP serverName must be 1..=120 characters.",
            ));
        }
        if req.expected_manifest_hash.len() < 16 {
            return Err(invalid_request("Invalid expectedManifestHash."));
        }
        if let Some(ref bot_id) = req.bot_id
            && !is_valid_id(bot_id)
        {
            return Err(invalid_request("Invalid botId."));
        }
        if let Some(ref level) = req.grant_level {
            if !is_valid_grant_level(level) {
                return Err(invalid_request("Invalid grantLevel."));
            }
            check_level_of_kind(ConnectionKind::OwnerAdded.as_str(), level)?;
        }
        let bearer = req
            .bearer_token
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| SecretString::new(s.to_owned()));

        let live_tools = self
            .http
            .list_tools(
                &req.server_url,
                bearer.as_ref().map(SecretString::expose_secret),
            )
            .await
            .map_err(map_http_err)?
            .tools;

        if hash_live_mcp_tools(&live_tools) != req.expected_manifest_hash {
            return Err(Trailer::error(
                StatusCode::FailedPrecondition,
                codes::MANIFEST_CHANGED_DURING_REVIEW,
                "Remote MCP tool manifest changed while under review. Please inspect again.",
            ));
        }

        let now_ms = self.clock.now().0;
        let approved_by = req
            .approved_by
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "local-owner".to_owned());
        let grant = req.bot_id.map(|bot_id| SignInGrant {
            bot_id,
            level: req.grant_level,
            default_level: "write",
        });
        let input = SignedInConnection {
            // The store finds the connection of this address, if there is one.
            reconnect: None,
            connector_id: "mcp".to_owned(),
            kind: ConnectionKind::OwnerAdded,
            display_name: server_name.clone(),
            account: Some(ExternalAccount {
                id: normalized_url.clone(),
                label: normalized_url.clone(),
            }),
            server_url: Some(normalized_url.clone()),
            scopes: Vec::new(),
            secret: bearer.map(|token| StoredConnectionSecret {
                bearer_token: Some(token),
                ..Default::default()
            }),
            now_ms,
        };
        let store = self.store.clone();
        let (connection, manifest, grant) = tokio::task::spawn_blocking(move || {
            store.save_owner_added_connection(
                input,
                move |connection_id| {
                    freeze_mcp_manifest(
                        connection_id,
                        &normalized_url,
                        &server_name,
                        &live_tools,
                        &approved_by,
                        now_ms,
                    )
                },
                grant,
            )
        })
        .await
        .map_err(internal_err)?
        .map_err(internal_err)?;

        self.notify_changed();
        Ok(SaveMcpServerResponse {
            connection: Some(connection),
            manifest: Some(manifest),
            grant,
        })
    }

    pub async fn refresh_mcp_server(
        &self,
        req: RefreshMcpServerRequest,
    ) -> Result<RefreshMcpServerResponse, Trailer> {
        if !is_valid_id(&req.connection_id) {
            return Err(invalid_request("Invalid connectionId."));
        }
        let connection = self.require_connection(&req.connection_id).await?;
        let Some(existing_manifest) = connection.mcp_manifest.clone() else {
            return Err(connection_not_found(&req.connection_id));
        };

        let (http, server_url) = (&self.http, &existing_manifest.server_url);
        let live_tools = self
            .signed_in(&connection, |token| async move {
                http.list_tools(server_url, token.as_ref().map(SecretString::expose_secret))
                    .await
            })
            .await
            .map_err(|error| error.into_trailer(&req.connection_id))?
            .tools;

        let now_ms = self.clock.now().0;
        let (next_manifest, diff) = diff_mcp_manifest(&existing_manifest, &live_tools, now_ms);
        let store = self.store.clone();
        let manifest_to_save = next_manifest.clone();
        let updated =
            tokio::task::spawn_blocking(move || store.save_mcp_manifest(manifest_to_save, now_ms))
                .await
                .map_err(internal_err)?
                .map_err(internal_err)?
                .ok_or_else(|| connection_not_found(&req.connection_id))?;

        self.notify_changed();
        Ok(RefreshMcpServerResponse {
            connection: Some(updated),
            manifest: Some(next_manifest),
            diff: Some(diff),
        })
    }

    pub async fn approve_mcp_drift(
        &self,
        req: ApproveMcpDriftRequest,
    ) -> Result<ApproveMcpDriftResponse, Trailer> {
        if !is_valid_id(&req.connection_id) {
            return Err(invalid_request("Invalid connectionId."));
        }
        let connection = self.require_connection(&req.connection_id).await?;
        let Some(existing_manifest) = connection.mcp_manifest.clone() else {
            return Err(connection_not_found(&req.connection_id));
        };

        let (http, server_url) = (&self.http, &existing_manifest.server_url);
        let live_tools = self
            .signed_in(&connection, |token| async move {
                http.list_tools(server_url, token.as_ref().map(SecretString::expose_secret))
                    .await
            })
            .await
            .map_err(|error| error.into_trailer(&req.connection_id))?
            .tools;

        if hash_live_mcp_tools(&live_tools) != req.expected_manifest_hash {
            return Err(Trailer::error(
                StatusCode::FailedPrecondition,
                codes::MANIFEST_CHANGED_DURING_REVIEW,
                "Remote MCP tool manifest changed again while under review.",
            ));
        }

        let now_ms = self.clock.now().0;
        let approved_by = req
            .approved_by
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "local-owner".to_owned());
        let reapproved =
            reapprove_mcp_manifest(&existing_manifest, &live_tools, &approved_by, now_ms);
        let store = self.store.clone();
        let manifest_to_save = reapproved.clone();
        let updated =
            tokio::task::spawn_blocking(move || store.save_mcp_manifest(manifest_to_save, now_ms))
                .await
                .map_err(internal_err)?
                .map_err(internal_err)?
                .ok_or_else(|| connection_not_found(&req.connection_id))?;

        self.notify_changed();
        Ok(ApproveMcpDriftResponse {
            connection: Some(updated),
            manifest: Some(reapproved),
        })
    }

    /// Deletes a server that the owner added, as `Disconnect` does.
    pub async fn remove_mcp_server(
        &self,
        req: RemoveMcpServerRequest,
    ) -> Result<RemoveMcpServerResponse, Trailer> {
        if !is_valid_id(&req.connection_id) {
            return Err(invalid_request("Invalid connectionId."));
        }
        let connection = self.require_connection(&req.connection_id).await?;
        if connection.kind != ConnectionKind::OwnerAdded.as_str() {
            return Err(connection_not_found(&req.connection_id));
        }
        self.end_connection(&connection).await?;
        Ok(RemoveMcpServerResponse {
            removed: true,
            connection_id: req.connection_id,
        })
    }
}
