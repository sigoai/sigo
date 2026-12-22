//! Remote MCP inspection, frozen manifest, refresh, drift approval, and removal handlers.

use super::{
    ApproveMcpDriftRequest, ApproveMcpDriftResponse, ConnectorHttpError, ConnectorStoreError,
    ConnectorsServiceState, InspectMcpServerRequest, InspectMcpServerResponse, InspectedMcpTool,
    RefreshMcpServerRequest, RefreshMcpServerResponse, RemoveMcpServerRequest,
    RemoveMcpServerResponse, SaveMcpServerRequest, SaveMcpServerResponse, SecretString, StatusCode,
    StoredConnectionSecret, Trailer, UNREADABLE_CREDENTIAL, UpsertConnectionInput, VaultError,
    assert_allowed_connector_url, auth_failed, bearer_token, classify_mcp_tool_effect, codes,
    connection_not_found, diff_mcp_manifest, format_untrusted_mcp_description, freeze_mcp_manifest,
    hash_mcp_manifest_tools, hash_mcp_tool_schema, internal_err, invalid_request,
    is_valid_grant_level, is_valid_id, map_http_err, reapprove_mcp_manifest,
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

        let (server_name, mut live_tools) = self
            .http
            .fetch_mcp_tools_list(&req.server_url, bearer)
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
                    effect: classify_mcp_tool_effect(tool).to_owned(),
                })
            })
            .collect::<Result<_, VaultError>>()
            .map_err(internal_err)?;

        let hash_inputs: Vec<(&str, &str, &str)> = tools
            .iter()
            .map(|t| {
                (
                    t.name.as_str(),
                    t.description.as_str(),
                    t.schema_hash.as_str(),
                )
            })
            .collect();
        let manifest_hash = hash_mcp_manifest_tools(&hash_inputs);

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
        if let Some(ref level) = req.grant_level
            && !is_valid_grant_level(level)
        {
            return Err(invalid_request("Invalid grantLevel."));
        }
        let bearer = req
            .bearer_token
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| SecretString::new(s.to_owned()));

        let (_live_name, live_tools) = self
            .http
            .fetch_mcp_tools_list(
                &req.server_url,
                bearer.as_ref().map(SecretString::expose_secret),
            )
            .await
            .map_err(map_http_err)?;

        let tool_hashes: Vec<(String, String, String)> = live_tools
            .iter()
            .map(|t| {
                (
                    t.name.clone(),
                    t.description.clone(),
                    hash_mcp_tool_schema(&t.input_schema),
                )
            })
            .collect();
        let hash_refs: Vec<(&str, &str, &str)> = tool_hashes
            .iter()
            .map(|(n, d, h)| (n.as_str(), d.as_str(), h.as_str()))
            .collect();
        let computed_hash = hash_mcp_manifest_tools(&hash_refs);
        if computed_hash != req.expected_manifest_hash {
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
        let grant_spec = req.bot_id.map(|bot_id| {
            (
                bot_id,
                req.grant_level.unwrap_or_else(|| "read".to_owned()),
                req.own_write_auto.unwrap_or(false),
            )
        });
        let upsert_in = UpsertConnectionInput {
            connector_id: "mcp".to_owned(),
            kind: "mcp".to_owned(),
            display_name: server_name.clone(),
            external_account_id: normalized_url.clone(),
            external_account_label: normalized_url.clone(),
            api_base_url: normalized_url.clone(),
            scopes: Vec::new(),
            status: "active".to_owned(),
            last_error: None,
            mcp_server_url: Some(normalized_url.clone()),
            secret: bearer.map(|token| StoredConnectionSecret {
                bearer_token: Some(token),
                ..Default::default()
            }),
            now_ms,
        };
        let store = self.store.clone();
        let (connection, manifest, grant) = tokio::task::spawn_blocking(move || {
            store.save_mcp_connection_and_manifest(
                upsert_in,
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
                grant_spec,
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
        let store = self.store.clone();
        let conn_id = req.connection_id.clone();
        let clock_now = self.clock.now().0;
        let (connection, secret) = tokio::task::spawn_blocking(move || {
            let conn = store.get_connection(&conn_id)?;
            let sec = match store.get_decrypted_secret(&conn_id) {
                Ok(s) => Ok(s),
                Err(ConnectorStoreError::CorruptedCredential) => {
                    let _ = store.mark_reauth_required(&conn_id, UNREADABLE_CREDENTIAL, clock_now);
                    Err(ConnectorStoreError::CorruptedCredential)
                }
                Err(other) => Err(other),
            };
            Ok::<_, sigo_store::StoreError>((conn, sec))
        })
        .await
        .map_err(internal_err)?
        .map_err(internal_err)?;

        let Some(connection) = connection else {
            return Err(connection_not_found(&req.connection_id));
        };
        let Some(existing_manifest) = connection.mcp_manifest.clone() else {
            return Err(connection_not_found(&req.connection_id));
        };
        if connection.kind != "mcp" {
            return Err(connection_not_found(&req.connection_id));
        }

        let secret = match secret {
            Ok(s) => s,
            Err(ConnectorStoreError::CorruptedCredential) => {
                return Err(auth_failed(UNREADABLE_CREDENTIAL));
            }
            Err(err) => return Err(internal_err(err)),
        };

        let live_res = self
            .http
            .fetch_mcp_tools_list(&existing_manifest.server_url, bearer_token(secret.as_ref()))
            .await;

        let (_name, live_tools) = match live_res {
            Ok(v) => v,
            Err(ConnectorHttpError::AuthFailed { message, .. }) => {
                let store = self.store.clone();
                let cid = req.connection_id.clone();
                let msg = message.clone();
                let now_ms = self.clock.now().0;
                let _ = tokio::task::spawn_blocking(move || {
                    store.mark_reauth_required(&cid, &msg, now_ms)
                })
                .await;
                return Err(auth_failed(message));
            }
            Err(err) => return Err(map_http_err(err)),
        };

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
        let store = self.store.clone();
        let conn_id = req.connection_id.clone();
        let clock_now = self.clock.now().0;
        let (connection, secret) = tokio::task::spawn_blocking(move || {
            let conn = store.get_connection(&conn_id)?;
            let sec = match store.get_decrypted_secret(&conn_id) {
                Ok(s) => Ok(s),
                Err(ConnectorStoreError::CorruptedCredential) => {
                    let _ = store.mark_reauth_required(&conn_id, UNREADABLE_CREDENTIAL, clock_now);
                    Err(ConnectorStoreError::CorruptedCredential)
                }
                Err(other) => Err(other),
            };
            Ok::<_, sigo_store::StoreError>((conn, sec))
        })
        .await
        .map_err(internal_err)?
        .map_err(internal_err)?;

        let Some(connection) = connection else {
            return Err(connection_not_found(&req.connection_id));
        };
        let Some(existing_manifest) = connection.mcp_manifest.clone() else {
            return Err(connection_not_found(&req.connection_id));
        };
        if connection.kind != "mcp" {
            return Err(connection_not_found(&req.connection_id));
        }

        let secret = match secret {
            Ok(s) => s,
            Err(ConnectorStoreError::CorruptedCredential) => {
                return Err(auth_failed(UNREADABLE_CREDENTIAL));
            }
            Err(err) => return Err(internal_err(err)),
        };

        let (_name, live_tools) = self
            .http
            .fetch_mcp_tools_list(&existing_manifest.server_url, bearer_token(secret.as_ref()))
            .await
            .map_err(map_http_err)?;

        if let Some(ref expected) = req.expected_manifest_hash {
            let tool_hashes: Vec<(String, String, String)> = live_tools
                .iter()
                .map(|t| {
                    (
                        t.name.clone(),
                        t.description.clone(),
                        hash_mcp_tool_schema(&t.input_schema),
                    )
                })
                .collect();
            let refs: Vec<(&str, &str, &str)> = tool_hashes
                .iter()
                .map(|(n, d, h)| (n.as_str(), d.as_str(), h.as_str()))
                .collect();
            if hash_mcp_manifest_tools(&refs) != *expected {
                return Err(Trailer::error(
                    StatusCode::FailedPrecondition,
                    codes::MANIFEST_CHANGED_DURING_REVIEW,
                    "Remote MCP tool manifest changed again while under review.",
                ));
            }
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

    pub fn remove_mcp_server(
        &self,
        req: RemoveMcpServerRequest,
    ) -> Result<RemoveMcpServerResponse, Trailer> {
        if !is_valid_id(&req.connection_id) {
            return Err(invalid_request("Invalid connectionId."));
        }
        let existing = self
            .store
            .get_connection(&req.connection_id)
            .map_err(internal_err)?;
        let Some(existing) = existing else {
            return Err(connection_not_found(&req.connection_id));
        };
        if existing.kind != "mcp" {
            return Err(connection_not_found(&req.connection_id));
        }
        let deleted = self
            .store
            .delete_connection(&req.connection_id)
            .map_err(internal_err)?;
        if !deleted {
            return Err(connection_not_found(&req.connection_id));
        }
        self.notify_changed();
        Ok(RemoveMcpServerResponse {
            removed: true,
            connection_id: req.connection_id,
        })
    }
}
