//! Protobuf `sigo.connectors.v1.ConnectorsService` RPC handlers inside `sigo-runtime` (ADR-0031,
//! ADR-0072). Every handler acquires a `RuntimeActivityTracker` active lease so idle exit never
//! interrupts in-flight OAuth exchanges, MCP inspections, or tool calls.

use std::sync::Arc;

use prost::Message;
use serde_json::{Value, json};
use sigo_protocol::connectors::v1::{
    ApproveMcpDriftRequest, ApproveMcpDriftResponse, CompleteConnectorOAuthRequest,
    CompleteConnectorOAuthResponse, ConnectConnectorTokenRequest, ConnectConnectorTokenResponse,
    DisconnectConnectorRequest, DisconnectConnectorResponse, ExecuteConnectorToolRequest,
    ExecuteConnectorToolResponse, InspectMcpServerRequest, InspectMcpServerResponse,
    InspectedMcpTool, ListConnectorsRequest, ListConnectorsResponse, McpFrozenManifest,
    RefreshMcpServerRequest, RefreshMcpServerResponse, RemoveMcpServerRequest,
    RemoveMcpServerResponse, SaveMcpServerRequest, SaveMcpServerResponse,
    SetConnectionGrantRequest, SetConnectionGrantResponse, StartConnectorOAuthRequest,
    StartConnectorOAuthResponse,
};
use sigo_protocol::{
    DOMAIN_CODE_AUTH_FAILED, DOMAIN_CODE_CONNECTION_NOT_FOUND, DOMAIN_CODE_INVALID_OAUTH_STATE,
    DOMAIN_CODE_INVALID_REQUEST, DOMAIN_CODE_MANIFEST_CHANGED_DURING_REVIEW,
    DOMAIN_CODE_UPSTREAM_ERROR, METHOD_CONNECTORS_DISCONNECT, METHOD_CONNECTORS_EXECUTE,
    METHOD_CONNECTORS_LIST, METHOD_CONNECTORS_MCP_APPROVE_DRIFT, METHOD_CONNECTORS_MCP_INSPECT,
    METHOD_CONNECTORS_MCP_REFRESH, METHOD_CONNECTORS_MCP_REMOVE, METHOD_CONNECTORS_MCP_SAVE,
    METHOD_CONNECTORS_OAUTH_COMPLETE, METHOD_CONNECTORS_OAUTH_START, METHOD_CONNECTORS_SET_GRANT,
    METHOD_CONNECTORS_TOKEN_CONNECT,
};
use sigo_rpc::{RpcServer, StatusCode, Trailer};
use sigo_types::secret::SecretString;
use sigo_types::time::{Clock, SystemClock};
use url::Url;

use crate::connectors::catalog::{
    find_first_party_tool, first_party_manifests, get_connector_manifest,
};
use crate::connectors::http::{
    ConnectorHttpClient, ConnectorHttpError, assert_allowed_connector_url, generate_oauth_state,
    generate_pkce_pair,
};
use crate::connectors::mcp_manifest::{
    FenceNonce, classify_mcp_tool_effect, diff_mcp_manifest, format_untrusted_mcp_description,
    format_untrusted_mcp_output, freeze_mcp_manifest, hash_mcp_manifest_tools,
    hash_mcp_tool_schema, reapprove_mcp_manifest, wrap_untrusted_content,
};
use crate::connectors::policy::{PolicyDecision, PolicyInput, evaluate_connector_tool_access};
use crate::connectors::store::{
    ConnectorStore, ConnectorStoreError, SetGrantInput, StoredConnectionSecret, StoredOAuthState,
    UNREADABLE_CREDENTIAL, UpsertConnectionInput,
};
use crate::connectors::vault::VaultError;
use crate::wake::RuntimeActivityTracker;

const OAUTH_STATE_TTL_MS: i64 = 15 * 60 * 1000;

/// Shared state backing `sigo.connectors.v1.ConnectorsService` inside `sigo-runtime`.
#[derive(Clone)]
pub struct ConnectorsServiceState {
    pub store: ConnectorStore,
    pub http: ConnectorHttpClient,
    pub activity: RuntimeActivityTracker,
}

impl ConnectorsServiceState {
    pub fn new(
        store: ConnectorStore,
        http: ConnectorHttpClient,
        activity: RuntimeActivityTracker,
    ) -> Self {
        Self {
            store,
            http,
            activity,
        }
    }

    pub fn list_connectors(
        &self,
        req: ListConnectorsRequest,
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
            .quarantine_unreadable_connections(SystemClock.now().0);
        let connections = self.store.list_connections().map_err(internal_err)?;
        let grants = self
            .store
            .list_grants(req.bot_id.as_deref())
            .map_err(internal_err)?;
        Ok(ListConnectorsResponse {
            environment_id: self.store.environment_id().to_owned(),
            catalog: first_party_manifests(),
            connections,
            grants,
        })
    }

    pub fn start_oauth(
        &self,
        req: StartConnectorOAuthRequest,
    ) -> Result<StartConnectorOAuthResponse, Trailer> {
        let Some(manifest) = get_connector_manifest(&req.connector_id) else {
            return Err(invalid_request(format!(
                "Unknown connector \"{}\".",
                req.connector_id
            )));
        };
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
            .unwrap_or_else(|| format!("sigo-{}", req.connector_id));
        let now_ms = SystemClock.now().0;
        let expires_at = now_ms + OAUTH_STATE_TTL_MS;

        self.store
            .save_oauth_state(StoredOAuthState {
                state: state.clone(),
                connector_id: req.connector_id,
                bot_id: req.bot_id,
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
            .map_err(internal_err)?;

        let mut authorize_url =
            Url::parse(authorize_base).map_err(|_| invalid_request("Invalid authorize URL."))?;
        {
            let mut qp = authorize_url.query_pairs_mut();
            qp.append_pair("response_type", "code");
            qp.append_pair("client_id", &client_id);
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
        let now_ms = SystemClock.now().0;
        let store = self.store.clone();
        let state_key = req.state.clone();
        let oauth_state =
            tokio::task::spawn_blocking(move || store.consume_oauth_state(&state_key, now_ms))
                .await
                .map_err(internal_err)?
                .map_err(internal_err)?;

        let Some(oauth_state) = oauth_state else {
            return Err(Trailer::error(
                StatusCode::InvalidArgument,
                DOMAIN_CODE_INVALID_OAUTH_STATE,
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
                SystemClock.now().0,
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
        let completed_at = SystemClock.now().0;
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
        let store = self.store.clone();
        let (connection, grant, updated_existing) = tokio::task::spawn_blocking(move || {
            store.upsert_connection_with_optional_grant(upsert_in, grant_spec)
        })
        .await
        .map_err(internal_err)?
        .map_err(internal_err)?;

        Ok(CompleteConnectorOAuthResponse {
            connection: Some(connection),
            grant,
            updated_existing,
        })
    }

    pub async fn connect_with_token(
        &self,
        req: ConnectConnectorTokenRequest,
    ) -> Result<ConnectConnectorTokenResponse, Trailer> {
        let Some(manifest) = get_connector_manifest(&req.connector_id) else {
            return Err(invalid_request(format!(
                "Unknown connector \"{}\".",
                req.connector_id
            )));
        };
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
        let api_base_url = req
            .api_base_url_override
            .as_deref()
            .unwrap_or(&manifest.default_api_base_url)
            .to_owned();
        assert_allowed_connector_url(&api_base_url).map_err(map_http_err)?;

        let identity = self
            .http
            .probe_external_account(&req.connector_id, &api_base_url, token.expose_secret())
            .await
            .map_err(map_http_err)?;

        let display_name = req
            .display_name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .unwrap_or_else(|| format!("{} ({})", manifest.name, identity.external_account_label));
        let scopes = identity.scopes.unwrap_or(manifest.default_scopes);
        let grant_spec = req.bot_id.map(|bot_id| {
            (
                bot_id,
                req.grant_level.unwrap_or_else(|| "write".to_owned()),
                req.own_write_auto.unwrap_or(true),
            )
        });
        let upsert_in = UpsertConnectionInput {
            connector_id: req.connector_id,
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
            now_ms: SystemClock.now().0,
        };
        let store = self.store.clone();
        let (connection, grant, updated_existing) = tokio::task::spawn_blocking(move || {
            store.upsert_connection_with_optional_grant(upsert_in, grant_spec)
        })
        .await
        .map_err(internal_err)?
        .map_err(internal_err)?;

        Ok(ConnectConnectorTokenResponse {
            connection: Some(connection),
            grant,
            updated_existing,
        })
    }

    pub fn disconnect(
        &self,
        req: DisconnectConnectorRequest,
    ) -> Result<DisconnectConnectorResponse, Trailer> {
        if !is_valid_id(&req.connection_id) {
            return Err(invalid_request("Invalid connectionId."));
        }
        let updated = self
            .store
            .disconnect_connection(&req.connection_id, SystemClock.now().0)
            .map_err(internal_err)?;
        let Some(connection) = updated else {
            return Err(connection_not_found(&req.connection_id));
        };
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
        if self
            .store
            .get_connection(&req.connection_id)
            .map_err(internal_err)?
            .is_none()
        {
            return Err(connection_not_found(&req.connection_id));
        }
        let previous = self
            .store
            .get_grant(&req.bot_id, &req.connection_id)
            .map_err(internal_err)?;
        let own_write_auto = req
            .own_write_auto
            .unwrap_or_else(|| previous.is_none_or(|g| g.own_write_auto));
        let grant = self
            .store
            .set_grant(SetGrantInput {
                bot_id: req.bot_id,
                connection_id: req.connection_id,
                level: req.level,
                own_write_auto,
                now_ms: SystemClock.now().0,
            })
            .map_err(internal_err)?;
        Ok(SetConnectionGrantResponse { grant: Some(grant) })
    }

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
                DOMAIN_CODE_MANIFEST_CHANGED_DURING_REVIEW,
                "Remote MCP tool manifest changed while under review. Please inspect again.",
            ));
        }

        let now_ms = SystemClock.now().0;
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
        let (connection, secret) = tokio::task::spawn_blocking(move || {
            let conn = store.get_connection(&conn_id)?;
            let sec = match store.get_decrypted_secret(&conn_id) {
                Ok(s) => Ok(s),
                Err(ConnectorStoreError::CorruptedCredential) => {
                    let _ = store.mark_reauth_required(
                        &conn_id,
                        UNREADABLE_CREDENTIAL,
                        SystemClock.now().0,
                    );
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
                let _ = tokio::task::spawn_blocking(move || {
                    store.mark_reauth_required(&cid, &msg, SystemClock.now().0)
                })
                .await;
                return Err(auth_failed(message));
            }
            Err(err) => return Err(map_http_err(err)),
        };

        let now_ms = SystemClock.now().0;
        let (next_manifest, diff) = diff_mcp_manifest(&existing_manifest, &live_tools, now_ms);
        let store = self.store.clone();
        let manifest_to_save = next_manifest.clone();
        let updated =
            tokio::task::spawn_blocking(move || store.save_mcp_manifest(manifest_to_save, now_ms))
                .await
                .map_err(internal_err)?
                .map_err(internal_err)?
                .ok_or_else(|| connection_not_found(&req.connection_id))?;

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
        let (connection, secret) = tokio::task::spawn_blocking(move || {
            let conn = store.get_connection(&conn_id)?;
            let sec = match store.get_decrypted_secret(&conn_id) {
                Ok(s) => Ok(s),
                Err(ConnectorStoreError::CorruptedCredential) => {
                    let _ = store.mark_reauth_required(
                        &conn_id,
                        UNREADABLE_CREDENTIAL,
                        SystemClock.now().0,
                    );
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
                    DOMAIN_CODE_MANIFEST_CHANGED_DURING_REVIEW,
                    "Remote MCP tool manifest changed again while under review.",
                ));
            }
        }

        let now_ms = SystemClock.now().0;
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
        Ok(RemoveMcpServerResponse {
            removed: true,
            connection_id: req.connection_id,
        })
    }

    pub async fn execute_tool(
        &self,
        req: ExecuteConnectorToolRequest,
    ) -> Result<ExecuteConnectorToolResponse, Trailer> {
        if !is_valid_id(&req.bot_id)
            || !is_valid_id(&req.connection_id)
            || req.tool_name.is_empty()
            || req.tool_name.len() > 160
        {
            return Err(invalid_request("Invalid execute tool request."));
        }
        let args: Value = if req.args_json.trim().is_empty() {
            json!({})
        } else {
            let parsed: Value = serde_json::from_str(&req.args_json)
                .map_err(|_| invalid_request("Invalid args_json."))?;
            if !parsed.is_object() {
                return Err(invalid_request("args_json must be a JSON object."));
            }
            parsed
        };

        let store = self.store.clone();
        let bot_id = req.bot_id.clone();
        let conn_id = req.connection_id.clone();
        let (connection, grant) = tokio::task::spawn_blocking(move || {
            let conn = store.get_connection(&conn_id)?;
            let grant = store.get_grant(&bot_id, &conn_id)?;
            Ok::<_, sigo_store::StoreError>((conn, grant))
        })
        .await
        .map_err(internal_err)?
        .map_err(internal_err)?;

        let Some(connection) = connection else {
            return Ok(exec_fail(
                "denied",
                "connection_not_found",
                format!("Connection \"{}\" not found.", req.connection_id),
            ));
        };

        let tainted = req.tainted.unwrap_or(false);
        let guardrail_approved = req.guardrail_approved.unwrap_or(false);

        let effect: String;
        // The approved manifest and decrypted credential; `None` for a first-party connector.
        let mcp_target: Option<(McpFrozenManifest, Option<StoredConnectionSecret>)>;
        if connection.kind == "first_party" {
            let Some((manifest, tool)) = find_first_party_tool(&req.tool_name) else {
                return Ok(exec_fail(
                    "denied",
                    "unknown_tool",
                    format!(
                        "Tool \"{}\" is not declared on connector \"{}\".",
                        req.tool_name, connection.connector_id
                    ),
                ));
            };
            if manifest.id != connection.connector_id {
                return Ok(exec_fail(
                    "denied",
                    "unknown_tool",
                    format!(
                        "Tool \"{}\" is not declared on connector \"{}\".",
                        req.tool_name, connection.connector_id
                    ),
                ));
            }
            effect = tool.effect;
            mcp_target = None;
        } else {
            let Some(manifest) = connection.mcp_manifest.clone() else {
                return Ok(exec_fail(
                    "drift_blocked",
                    "mcp_manifest_missing",
                    "Remote MCP server has no approved frozen manifest.",
                ));
            };
            let store = self.store.clone();
            let cid = connection.id.clone();
            let sec_res = tokio::task::spawn_blocking(move || store.get_decrypted_secret(&cid))
                .await
                .map_err(internal_err)?;
            let mcp_secret = match sec_res {
                Ok(s) => s,
                Err(ConnectorStoreError::CorruptedCredential) => {
                    let store = self.store.clone();
                    let cid = connection.id.clone();
                    let _ = tokio::task::spawn_blocking(move || {
                        store.mark_reauth_required(&cid, UNREADABLE_CREDENTIAL, SystemClock.now().0)
                    })
                    .await;
                    return Ok(exec_fail(
                        "denied",
                        "connection_reauth_required",
                        UNREADABLE_CREDENTIAL,
                    ));
                }
                Err(err) => return Err(internal_err(err)),
            };

            let live = match self
                .http
                .fetch_mcp_tools_list(&manifest.server_url, bearer_token(mcp_secret.as_ref()))
                .await
            {
                Ok((_, tools)) => tools,
                Err(ConnectorHttpError::AuthFailed { message, .. }) => {
                    let store = self.store.clone();
                    let cid = connection.id.clone();
                    let msg = message.clone();
                    let _ = tokio::task::spawn_blocking(move || {
                        store.mark_reauth_required(&cid, &msg, SystemClock.now().0)
                    })
                    .await;
                    return Ok(exec_fail("denied", "connection_reauth_required", message));
                }
                Err(err) => {
                    return Ok(exec_fail("error", "mcp_unreachable", err.to_string()));
                }
            };

            let now_ms = SystemClock.now().0;
            let (compared_manifest, diff) = diff_mcp_manifest(&manifest, &live, now_ms);
            if diff.has_drift {
                let store = self.store.clone();
                let to_save = compared_manifest.clone();
                let _ =
                    tokio::task::spawn_blocking(move || store.save_mcp_manifest(to_save, now_ms))
                        .await;
            }
            let tool_entry = compared_manifest
                .tools
                .iter()
                .find(|t| t.name == req.tool_name);
            let Some(tool) = tool_entry.filter(|t| t.enabled && !t.drifted) else {
                let message = tool_entry
                    .and_then(|t| t.drift_summary.clone())
                    .unwrap_or_else(|| {
                        format!(
                            "Remote MCP tool \"{}\" drifted from its frozen manifest and was disabled until re-approved.",
                            req.tool_name
                        )
                    });
                return Ok(ExecuteConnectorToolResponse {
                    ok: false,
                    text: String::new(),
                    tainted: false,
                    effect: String::new(),
                    data_json: None,
                    outcome: "drift_blocked".to_owned(),
                    code: "mcp_manifest_drifted".to_owned(),
                    message,
                    decision_card_id: None,
                    intent_hash: None,
                    diff: Some(diff),
                });
            };
            effect = tool.effect.clone();
            mcp_target = Some((manifest, mcp_secret));
        }

        let decision = evaluate_connector_tool_access(&PolicyInput {
            bot_id: &req.bot_id,
            connection: &connection,
            grant: grant.as_ref(),
            tool_name: &req.tool_name,
            effect: &effect,
            args: &args,
            tainted,
            guardrail_approved,
        });
        match decision {
            PolicyDecision::Allow => {}
            PolicyDecision::Deny { code, reason } => {
                return Ok(exec_fail("denied", code, reason));
            }
            PolicyDecision::ParkForDecision {
                rule_id,
                intent_hash,
                detail,
            } => {
                return Ok(ExecuteConnectorToolResponse {
                    ok: false,
                    text: String::new(),
                    tainted: false,
                    effect: String::new(),
                    data_json: None,
                    outcome: "park_for_decision".to_owned(),
                    code: rule_id.to_owned(),
                    message: detail,
                    decision_card_id: None,
                    intent_hash: Some(intent_hash),
                    diff: None,
                });
            }
        }

        if let Some((manifest, mcp_secret)) = mcp_target {
            let nonce = FenceNonce::generate().map_err(internal_err)?;
            match self
                .http
                .call_mcp_tool(
                    &manifest.server_url,
                    bearer_token(mcp_secret.as_ref()),
                    &req.tool_name,
                    &args,
                )
                .await
            {
                Ok(res) => {
                    let wrapped = format_untrusted_mcp_output(
                        nonce,
                        &manifest.server_name,
                        &req.tool_name,
                        &res.text,
                    );
                    let data_json = serde_json::to_string(&res.data).ok();
                    Ok(ExecuteConnectorToolResponse {
                        ok: true,
                        text: wrapped,
                        tainted: true,
                        effect,
                        data_json,
                        outcome: String::new(),
                        code: String::new(),
                        message: String::new(),
                        decision_card_id: None,
                        intent_hash: None,
                        diff: None,
                    })
                }
                Err(ConnectorHttpError::AuthFailed { message, .. }) => {
                    let store = self.store.clone();
                    let cid = connection.id.clone();
                    let msg = message.clone();
                    let _ = tokio::task::spawn_blocking(move || {
                        store.mark_reauth_required(&cid, &msg, SystemClock.now().0)
                    })
                    .await;
                    Ok(exec_fail("denied", "connection_reauth_required", message))
                }
                Err(err) => Ok(exec_fail("error", "mcp_call_failed", err.to_string())),
            }
        } else {
            let store = self.store.clone();
            let cid = connection.id.clone();
            let secret = match tokio::task::spawn_blocking(move || store.get_decrypted_secret(&cid))
                .await
                .map_err(internal_err)?
            {
                Ok(s) => s,
                Err(ConnectorStoreError::CorruptedCredential) => {
                    let store = self.store.clone();
                    let cid = connection.id.clone();
                    let _ = tokio::task::spawn_blocking(move || {
                        store.mark_reauth_required(&cid, UNREADABLE_CREDENTIAL, SystemClock.now().0)
                    })
                    .await;
                    return Ok(exec_fail(
                        "denied",
                        "connection_reauth_required",
                        UNREADABLE_CREDENTIAL,
                    ));
                }
                Err(err) => return Err(internal_err(err)),
            };
            let Some(access_token) = secret.and_then(|s| s.access_token) else {
                let store = self.store.clone();
                let cid = connection.id.clone();
                let _ = tokio::task::spawn_blocking(move || {
                    store.mark_reauth_required(
                        &cid,
                        "Stored token missing; re-authorize.",
                        SystemClock.now().0,
                    )
                })
                .await;
                return Ok(exec_fail(
                    "denied",
                    "connection_reauth_required",
                    format!("{} needs re-authorization.", connection.display_name),
                ));
            };
            let nonce = FenceNonce::generate().map_err(internal_err)?;
            match self
                .http
                .execute_first_party_tool(
                    &connection.connector_id,
                    &req.tool_name,
                    &connection.api_base_url,
                    access_token.expose_secret(),
                    &args,
                )
                .await
            {
                Ok(res) => {
                    let wrapped = wrap_untrusted_content(
                        nonce,
                        &res.text,
                        &format!("connector:{}:{}", connection.connector_id, req.tool_name),
                    );
                    let data_json = serde_json::to_string(&res.data).ok();
                    Ok(ExecuteConnectorToolResponse {
                        ok: true,
                        text: wrapped,
                        tainted: true,
                        effect,
                        data_json,
                        outcome: String::new(),
                        code: String::new(),
                        message: String::new(),
                        decision_card_id: None,
                        intent_hash: None,
                        diff: None,
                    })
                }
                Err(ConnectorHttpError::AuthFailed { message, .. }) => {
                    let store = self.store.clone();
                    let cid = connection.id.clone();
                    let msg = message.clone();
                    let _ = tokio::task::spawn_blocking(move || {
                        store.mark_reauth_required(&cid, &msg, SystemClock.now().0)
                    })
                    .await;
                    Ok(exec_fail("denied", "connection_reauth_required", message))
                }
                Err(err) => Ok(exec_fail("error", "upstream_error", err.to_string())),
            }
        }
    }
}

/// Registers all 12 `sigo.connectors.v1.ConnectorsService` handlers on `server`.
pub fn register_connectors_handlers(server: &RpcServer, state: Arc<ConnectorsServiceState>) {
    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes(METHOD_CONNECTORS_LIST, move |body, _ctx| {
            let state = Arc::clone(&state);
            async move {
                let _lease = state.activity.acquire_lease();
                let req = ListConnectorsRequest::decode(body.as_slice()).map_err(decode_err)?;
                let resp = tokio::task::spawn_blocking(move || state.list_connectors(req))
                    .await
                    .map_err(internal_err)??;
                Ok(resp.encode_to_vec())
            }
        });
    }
    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes(METHOD_CONNECTORS_OAUTH_START, move |body, _ctx| {
            let state = Arc::clone(&state);
            async move {
                let _lease = state.activity.acquire_lease();
                let req =
                    StartConnectorOAuthRequest::decode(body.as_slice()).map_err(decode_err)?;
                let resp = tokio::task::spawn_blocking(move || state.start_oauth(req))
                    .await
                    .map_err(internal_err)??;
                Ok(resp.encode_to_vec())
            }
        });
    }
    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes_to_completion(
            METHOD_CONNECTORS_OAUTH_COMPLETE,
            move |body, _ctx| {
                let state = Arc::clone(&state);
                async move {
                    let _lease = state.activity.acquire_lease();
                    let req = CompleteConnectorOAuthRequest::decode(body.as_slice())
                        .map_err(decode_err)?;
                    let resp = state.complete_oauth(req).await?;
                    Ok(resp.encode_to_vec())
                }
            },
        );
    }
    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes_to_completion(
            METHOD_CONNECTORS_TOKEN_CONNECT,
            move |body, _ctx| {
                let state = Arc::clone(&state);
                async move {
                    let _lease = state.activity.acquire_lease();
                    let req = ConnectConnectorTokenRequest::decode(body.as_slice())
                        .map_err(decode_err)?;
                    let resp = state.connect_with_token(req).await?;
                    Ok(resp.encode_to_vec())
                }
            },
        );
    }
    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes(METHOD_CONNECTORS_DISCONNECT, move |body, _ctx| {
            let state = Arc::clone(&state);
            async move {
                let _lease = state.activity.acquire_lease();
                let req =
                    DisconnectConnectorRequest::decode(body.as_slice()).map_err(decode_err)?;
                let resp = tokio::task::spawn_blocking(move || state.disconnect(req))
                    .await
                    .map_err(internal_err)??;
                Ok(resp.encode_to_vec())
            }
        });
    }
    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes(METHOD_CONNECTORS_SET_GRANT, move |body, _ctx| {
            let state = Arc::clone(&state);
            async move {
                let _lease = state.activity.acquire_lease();
                let req = SetConnectionGrantRequest::decode(body.as_slice()).map_err(decode_err)?;
                let resp = tokio::task::spawn_blocking(move || state.set_grant(req))
                    .await
                    .map_err(internal_err)??;
                Ok(resp.encode_to_vec())
            }
        });
    }
    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes_to_completion(METHOD_CONNECTORS_EXECUTE, move |body, _ctx| {
            let state = Arc::clone(&state);
            async move {
                let _lease = state.activity.acquire_lease();
                let req =
                    ExecuteConnectorToolRequest::decode(body.as_slice()).map_err(decode_err)?;
                let resp = state.execute_tool(req).await?;
                Ok(resp.encode_to_vec())
            }
        });
    }
    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes(METHOD_CONNECTORS_MCP_INSPECT, move |body, _ctx| {
            let state = Arc::clone(&state);
            async move {
                let _lease = state.activity.acquire_lease();
                let req = InspectMcpServerRequest::decode(body.as_slice()).map_err(decode_err)?;
                let resp = state.inspect_mcp_server(req).await?;
                Ok(resp.encode_to_vec())
            }
        });
    }
    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes_to_completion(METHOD_CONNECTORS_MCP_SAVE, move |body, _ctx| {
            let state = Arc::clone(&state);
            async move {
                let _lease = state.activity.acquire_lease();
                let req = SaveMcpServerRequest::decode(body.as_slice()).map_err(decode_err)?;
                let resp = state.save_mcp_server(req).await?;
                Ok(resp.encode_to_vec())
            }
        });
    }
    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes_to_completion(
            METHOD_CONNECTORS_MCP_REFRESH,
            move |body, _ctx| {
                let state = Arc::clone(&state);
                async move {
                    let _lease = state.activity.acquire_lease();
                    let req =
                        RefreshMcpServerRequest::decode(body.as_slice()).map_err(decode_err)?;
                    let resp = state.refresh_mcp_server(req).await?;
                    Ok(resp.encode_to_vec())
                }
            },
        );
    }
    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes_to_completion(
            METHOD_CONNECTORS_MCP_APPROVE_DRIFT,
            move |body, _ctx| {
                let state = Arc::clone(&state);
                async move {
                    let _lease = state.activity.acquire_lease();
                    let req =
                        ApproveMcpDriftRequest::decode(body.as_slice()).map_err(decode_err)?;
                    let resp = state.approve_mcp_drift(req).await?;
                    Ok(resp.encode_to_vec())
                }
            },
        );
    }
    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes(METHOD_CONNECTORS_MCP_REMOVE, move |body, _ctx| {
            let state = Arc::clone(&state);
            async move {
                let _lease = state.activity.acquire_lease();
                let req = RemoveMcpServerRequest::decode(body.as_slice()).map_err(decode_err)?;
                let resp = tokio::task::spawn_blocking(move || state.remove_mcp_server(req))
                    .await
                    .map_err(internal_err)??;
                Ok(resp.encode_to_vec())
            }
        });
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
    Trailer::error(
        StatusCode::InvalidArgument,
        DOMAIN_CODE_INVALID_REQUEST,
        message,
    )
}

fn connection_not_found(connection_id: &str) -> Trailer {
    Trailer::error(
        StatusCode::NotFound,
        DOMAIN_CODE_CONNECTION_NOT_FOUND,
        format!("Connection \"{connection_id}\" not found."),
    )
}

fn auth_failed(message: impl Into<String>) -> Trailer {
    Trailer::error(
        StatusCode::Unauthenticated,
        DOMAIN_CODE_AUTH_FAILED,
        message,
    )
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
            Trailer::error(StatusCode::Unavailable, DOMAIN_CODE_UPSTREAM_ERROR, msg)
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

fn decode_err(err: prost::DecodeError) -> Trailer {
    invalid_request(format!("Invalid protobuf request: {err}"))
}

fn internal_err(err: impl std::fmt::Display) -> Trailer {
    Trailer::error(StatusCode::Internal, "", err.to_string())
}
