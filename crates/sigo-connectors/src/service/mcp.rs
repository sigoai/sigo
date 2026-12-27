//! Remote MCP inspection, frozen manifest, refresh, drift approval, and removal handlers.

use crate::mcp_manifest::McpManifestDiff;
use crate::store::{StoredConnection, StoredGrant};
use crate::vault::VaultError;
use sigo_types::id::{BotId, ConnectionId};

use super::{
    ConnectorHttpError, ConnectorStoreError, ConnectorsError, ConnectorsServiceState,
    McpFrozenManifest, SecretString, StoredConnectionSecret, UNREADABLE_CREDENTIAL,
    UpsertConnectionInput, assert_allowed_connector_url, bearer_token, classify_mcp_tool_effect,
    diff_mcp_manifest, format_untrusted_mcp_description, freeze_mcp_manifest, hash_live_mcp_tools,
    hash_mcp_tool_schema, invalid_request, reapprove_mcp_manifest,
};

pub(crate) struct InspectedMcpTool {
    pub name: String,
    pub description: String,
    pub wrapped_description: String,
    pub input_schema_json: String,
    pub schema_hash: String,
    pub effect: String,
}

pub(crate) struct McpInspection {
    pub server_url: String,
    pub server_name: String,
    pub manifest_hash: String,
    pub tools: Vec<InspectedMcpTool>,
}

pub(crate) struct SaveMcpServer {
    pub server_url: String,
    pub normalized_url: String,
    pub server_name: String,
    pub bearer_token: Option<SecretString>,
    pub expected_manifest_hash: String,
    pub bot_id: Option<BotId>,
    pub grant_level: Option<String>,
    pub own_write_auto: bool,
    pub approved_by: Option<String>,
}

pub(crate) struct ApproveMcpDrift {
    pub connection_id: ConnectionId,
    pub expected_manifest_hash: Option<String>,
    pub approved_by: Option<String>,
}

pub(crate) struct SavedMcpServer {
    pub connection: StoredConnection,
    pub manifest: McpFrozenManifest,
    pub grant: Option<StoredGrant>,
}

pub(crate) struct RefreshedMcpServer {
    pub connection: StoredConnection,
    pub manifest: McpFrozenManifest,
    pub diff: McpManifestDiff,
}

impl ConnectorsServiceState {
    async fn load_mcp_target(
        &self,
        connection_id: &ConnectionId,
    ) -> Result<(McpFrozenManifest, Option<StoredConnectionSecret>), ConnectorsError> {
        let clock_now = self.clock.now().0;
        let connection = self.store.get_connection(connection_id).await?;
        let secret = match self.store.get_decrypted_secret(connection_id).await {
            Ok(s) => Ok(s),
            Err(ConnectorStoreError::CorruptedCredential) => {
                let _ = self
                    .store
                    .mark_reauth_required(connection_id, UNREADABLE_CREDENTIAL, clock_now)
                    .await;
                Err(ConnectorStoreError::CorruptedCredential)
            }
            Err(other) => Err(other),
        };

        let Some(connection) = connection else {
            return Err(ConnectorsError::ConnectionNotFound(connection_id.clone()));
        };
        let Some(existing_manifest) = connection.mcp_manifest else {
            return Err(ConnectorsError::ConnectionNotFound(connection_id.clone()));
        };
        if connection.kind != "mcp" {
            return Err(ConnectorsError::ConnectionNotFound(connection_id.clone()));
        }

        let secret = match secret {
            Ok(s) => s,
            Err(err @ ConnectorStoreError::CorruptedCredential) => {
                return Err(ConnectorsError::UnreadableCredential(err));
            }
            Err(err) => return Err(err.into()),
        };

        Ok((existing_manifest, secret))
    }

    pub(crate) async fn inspect_mcp_server(
        &self,
        server_url: String,
        bearer_token: Option<SecretString>,
    ) -> Result<McpInspection, ConnectorsError> {
        assert_allowed_connector_url(&server_url)?;
        let bearer = bearer_token.as_ref().map(SecretString::expose_secret);
        let (server_name, mut live_tools) =
            self.http.fetch_mcp_tools_list(&server_url, bearer).await?;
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
            .collect::<Result<_, VaultError>>()?;

        let manifest_hash = hash_live_mcp_tools(&live_tools);

        Ok(McpInspection {
            server_url,
            server_name,
            manifest_hash,
            tools,
        })
    }

    pub(crate) async fn save_mcp_server(
        &self,
        req: SaveMcpServer,
    ) -> Result<SavedMcpServer, ConnectorsError> {
        let SaveMcpServer {
            normalized_url,
            server_name,
            bot_id,
            bearer_token: bearer,
            ..
        } = req;
        let (_live_name, live_tools) = self
            .http
            .fetch_mcp_tools_list(
                &req.server_url,
                bearer.as_ref().map(SecretString::expose_secret),
            )
            .await?;

        if hash_live_mcp_tools(&live_tools) != req.expected_manifest_hash {
            return Err(ConnectorsError::ManifestChanged(
                "Remote MCP tool manifest changed while under review. Please inspect again.",
            ));
        }

        let now_ms = self.clock.now().0;
        let approved_by = req
            .approved_by
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "local-owner".to_owned());
        let grant_spec = bot_id.map(|bot_id| {
            (
                bot_id,
                req.grant_level.unwrap_or_else(|| "read".to_owned()),
                req.own_write_auto,
            )
        });
        let upsert_in = UpsertConnectionInput {
            connector_id: sigo_types::id::ConnectorId::from_static("mcp"),
            kind: "mcp".to_owned(),
            display_name: server_name.clone(),
            external_account_id: normalized_url.parse().map_err(|source| {
                ConnectorsError::InvalidId {
                    message: "Invalid serverUrl.",
                    source,
                }
            })?,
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

        let (connection, manifest, grant) = self
            .store
            .save_mcp_connection_and_manifest(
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
            .await?;

        self.notify_changed();
        Ok(SavedMcpServer {
            connection,
            manifest,
            grant,
        })
    }

    pub(crate) async fn refresh_mcp_server(
        &self,
        connection_id: ConnectionId,
    ) -> Result<RefreshedMcpServer, ConnectorsError> {
        let (existing_manifest, secret) = self.load_mcp_target(&connection_id).await?;
        let live_res = self
            .http
            .fetch_mcp_tools_list(&existing_manifest.server_url, bearer_token(secret.as_ref()))
            .await;

        let (_name, live_tools) = match live_res {
            Ok(v) => v,
            Err(ConnectorHttpError::AuthFailed { status, message }) => {
                let now_ms = self.clock.now().0;
                let _ = self
                    .store
                    .mark_reauth_required(&connection_id, &message, now_ms)
                    .await;
                return Err(ConnectorHttpError::AuthFailed { status, message }.into());
            }
            Err(err) => return Err(err.into()),
        };

        let now_ms = self.clock.now().0;
        let (next_manifest, diff) = diff_mcp_manifest(&existing_manifest, &live_tools, now_ms);

        let manifest_to_save = next_manifest.clone();
        let updated = self
            .store
            .save_mcp_manifest(&connection_id, manifest_to_save, now_ms)
            .await?
            .ok_or_else(|| ConnectorsError::ConnectionNotFound(connection_id.clone()))?;

        self.notify_changed();
        Ok(RefreshedMcpServer {
            connection: updated,
            manifest: next_manifest,
            diff,
        })
    }

    pub(crate) async fn approve_mcp_drift(
        &self,
        req: ApproveMcpDrift,
    ) -> Result<(StoredConnection, McpFrozenManifest), ConnectorsError> {
        let connection_id = req.connection_id;
        let Some(expected_manifest_hash) = req.expected_manifest_hash else {
            return Err(invalid_request(
                "Approving changed MCP tools needs the hash of the changes you reviewed. Update Sigo on this device, then review them again.",
            ));
        };

        let (existing_manifest, secret) = self.load_mcp_target(&connection_id).await?;
        let (_name, live_tools) = self
            .http
            .fetch_mcp_tools_list(&existing_manifest.server_url, bearer_token(secret.as_ref()))
            .await?;

        if hash_live_mcp_tools(&live_tools) != expected_manifest_hash {
            return Err(ConnectorsError::ManifestChanged(
                "Remote MCP tool manifest changed again while under review.",
            ));
        }

        let now_ms = self.clock.now().0;
        let approved_by = req
            .approved_by
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "local-owner".to_owned());
        let reapproved = reapprove_mcp_manifest(
            &connection_id,
            &existing_manifest,
            &live_tools,
            &approved_by,
            now_ms,
        );

        let manifest_to_save = reapproved.clone();
        let updated = self
            .store
            .save_mcp_manifest(&connection_id, manifest_to_save, now_ms)
            .await?
            .ok_or_else(|| ConnectorsError::ConnectionNotFound(connection_id.clone()))?;

        self.notify_changed();
        Ok((updated, reapproved))
    }

    pub(crate) async fn remove_mcp_server(
        &self,
        connection_id: ConnectionId,
    ) -> Result<(), ConnectorsError> {
        let existing = self.store.get_connection(&connection_id).await?;
        let Some(existing) = existing else {
            return Err(ConnectorsError::ConnectionNotFound(connection_id.clone()));
        };
        if existing.kind != "mcp" {
            return Err(ConnectorsError::ConnectionNotFound(connection_id.clone()));
        }
        let deleted = self.store.delete_connection(&connection_id).await?;
        if !deleted {
            return Err(ConnectorsError::ConnectionNotFound(connection_id.clone()));
        }
        self.notify_changed();
        Ok(())
    }
}
