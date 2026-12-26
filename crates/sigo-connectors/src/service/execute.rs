//! Connector tool execution handler with policy, drift, and credential checks.

use sigo_protocol::connectors::v2::ConnectionView;

use super::{
    CatalogEntry, ConnectionKind, ConnectorHttpError, ConnectorStoreError, ConnectorsServiceState,
    ConversationKind, ExecuteConnectorToolRequest, ExecuteConnectorToolResponse, FenceNonce,
    McpFrozenManifest, McpLiveTool, PolicyDecision, PolicyInput, StoredConnectionSecret, Trailer,
    UNREADABLE_CREDENTIAL, Value, diff_mcp_manifest, evaluate_connector_tool_access, exec_fail,
    format_untrusted_mcp_output, internal_err, invalid_request, is_valid_id, json,
    refuse_connection, wrap_untrusted_content,
};

impl ConnectorsServiceState {
    /// Runs one tool for a Bot in a conversation of this kind, or says why it may not run.
    pub async fn execute_tool(
        &self,
        conversation: ConversationKind,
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

        let service = self.service_name(&connection);
        if let Some((code, reason)) = refuse_connection(&connection, service, grant.as_ref()) {
            return Ok(exec_fail("denied", code, reason));
        }

        let secret = match self.load_secret(&connection.id).await? {
            Ok(secret) => secret,
            Err(refusal) => return Ok(*refusal),
        };
        let target = match self.remote_target(&connection) {
            Ok(target) => target,
            Err(refusal) => return Ok(*refusal),
        };
        let token = secret.as_ref().and_then(StoredConnectionSecret::token);

        // The live list decides what the tool is now, so a tool that changed is never called under
        // what it used to be.
        let listing = match self.http.list_tools(&target.server_url, token).await {
            Ok(listing) => listing,
            Err(ConnectorHttpError::AuthFailed { message, .. }) => {
                return Ok(self.sign_in_expired(&connection.id, message).await);
            }
            Err(err) => {
                return remote_failure(
                    "mcp_unreachable",
                    "The remote MCP server could not list its tools.",
                    &format!("mcp:{}:error:tools/list", connection.id),
                    &err,
                );
            }
        };
        let session_id = listing.session_id.clone();
        let effect = match self
            .current_effect(&connection.id, &target, listing.tools, &req.tool_name)
            .await?
        {
            Ok(effect) => effect,
            Err(refusal) => return Ok(*refusal),
        };

        let decision = evaluate_connector_tool_access(&PolicyInput {
            conversation,
            bot_id: &req.bot_id,
            connection: &connection,
            service,
            grant: grant.as_ref(),
            tool_name: &req.tool_name,
            effect: &effect,
            args: &args,
            tainted: req.tainted.unwrap_or(false),
            guardrail_approved: req.guardrail_approved.unwrap_or(false),
        });
        match decision {
            PolicyDecision::Allow => {}
            PolicyDecision::Deny { code, reason } => {
                return Ok(after_remote_contact(exec_fail("denied", code, reason)));
            }
            PolicyDecision::ParkForDecision {
                rule_id,
                intent_hash,
                detail,
            } => {
                return Ok(ExecuteConnectorToolResponse {
                    intent_hash: Some(intent_hash),
                    ..exec_fail("park_for_decision", rule_id, detail)
                });
            }
        }

        let nonce = FenceNonce::generate().map_err(internal_err)?;
        match self
            .http
            .call_tool(
                &target.server_url,
                token,
                session_id.as_deref(),
                &req.tool_name,
                &args,
            )
            .await
        {
            Ok(result) => Ok(ExecuteConnectorToolResponse {
                ok: true,
                text: format_untrusted_mcp_output(
                    nonce,
                    &target.server_name,
                    &req.tool_name,
                    &result.text,
                ),
                tainted: true,
                effect,
                data_json: serde_json::to_string(&result.data).ok(),
                ..ExecuteConnectorToolResponse::default()
            }),
            Err(ConnectorHttpError::AuthFailed { message, .. }) => {
                Ok(self.sign_in_expired(&connection.id, message).await)
            }
            Err(err) => remote_failure(
                "mcp_call_failed",
                &format!("{} returned an error.", target.server_name),
                &format!("mcp:{}:error:{}", target.server_name, req.tool_name),
                &err,
            ),
        }
    }

    /// The credential of a connection, or why it cannot be used. A credential that cannot be read
    /// ends the sign-in.
    async fn load_secret(
        &self,
        connection_id: &str,
    ) -> Result<Result<Option<StoredConnectionSecret>, Refusal>, Trailer> {
        let store = self.store.clone();
        let id = connection_id.to_owned();
        match tokio::task::spawn_blocking(move || store.get_decrypted_secret(&id))
            .await
            .map_err(internal_err)?
        {
            Ok(secret) => Ok(Ok(secret)),
            Err(ConnectorStoreError::CorruptedCredential) => {
                self.mark_reauth_required(connection_id, UNREADABLE_CREDENTIAL)
                    .await;
                Ok(Err(Box::new(exec_fail(
                    "denied",
                    "connection_reauth_required",
                    UNREADABLE_CREDENTIAL,
                ))))
            }
            Err(err) => Err(internal_err(err)),
        }
    }

    /// The server behind a connection and the rule its tools follow.
    fn remote_target(&self, connection: &ConnectionView) -> Result<RemoteTarget, Refusal> {
        if connection.kind == ConnectionKind::Catalog.as_str() {
            let Some(entry) = self.catalog_entry(&connection.connector_id) else {
                return Err(Box::new(exec_fail(
                    "denied",
                    "connection_not_active",
                    format!(
                        "This version of Sigo does not connect to {}.",
                        connection.connector_id
                    ),
                )));
            };
            return Ok(RemoteTarget {
                server_url: entry.server_url.clone().into_owned(),
                server_name: entry.name.to_owned(),
                tools: ToolRule::Catalog(entry.clone()),
            });
        }
        let Some(manifest) = connection.mcp_manifest.clone() else {
            return Err(Box::new(exec_fail(
                "drift_blocked",
                "mcp_manifest_missing",
                "Remote MCP server has no approved frozen manifest.",
            )));
        };
        Ok(RemoteTarget {
            server_url: manifest.server_url.clone(),
            server_name: manifest.server_name.clone(),
            tools: ToolRule::Frozen(Box::new(manifest)),
        })
    }

    /// What the tool may do according to the list the server just sent, or why it may not run.
    async fn current_effect(
        &self,
        connection_id: &str,
        target: &RemoteTarget,
        live: Vec<McpLiveTool>,
        tool_name: &str,
    ) -> Result<Result<String, Refusal>, Trailer> {
        let now_ms = self.clock.now().0;
        let store = self.store.clone();
        match &target.tools {
            ToolRule::Catalog(entry) => {
                let effect = live
                    .iter()
                    .find(|tool| tool.name == tool_name)
                    .map(|tool| entry.tool_effect(tool).to_owned());
                let id = connection_id.to_owned();
                tokio::task::spawn_blocking(move || store.save_tool_list(&id, live, now_ms))
                    .await
                    .map_err(internal_err)?
                    .map_err(internal_err)?;
                Ok(effect.ok_or_else(|| {
                    Box::new(after_remote_contact(exec_fail(
                        "denied",
                        "unknown_tool",
                        format!("{} has no tool \"{tool_name}\".", entry.name),
                    )))
                }))
            }
            ToolRule::Frozen(manifest) => {
                let (compared, diff) = diff_mcp_manifest(manifest, &live, now_ms);
                if diff.has_drift || manifest.has_drift {
                    let to_save = compared.clone();
                    tokio::task::spawn_blocking(move || store.save_mcp_manifest(to_save, now_ms))
                        .await
                        .map_err(internal_err)?
                        .map_err(internal_err)?;
                }
                if diff.has_drift {
                    return Ok(Err(Box::new(ExecuteConnectorToolResponse {
                        diff: Some(diff),
                        ..after_remote_contact(exec_fail(
                            "drift_blocked",
                            "mcp_manifest_drifted",
                            format!(
                                "{} changed its tools. None of them runs until the owner reviews them in Connectors.",
                                manifest.server_name
                            ),
                        ))
                    })));
                }
                Ok(compared
                    .tools
                    .iter()
                    .find(|tool| tool.name == tool_name)
                    .map(|tool| tool.effect.clone())
                    .ok_or_else(|| {
                        Box::new(after_remote_contact(exec_fail(
                            "denied",
                            "unknown_tool",
                            format!("{} has no tool \"{tool_name}\".", manifest.server_name),
                        )))
                    }))
            }
        }
    }

    async fn sign_in_expired(
        &self,
        connection_id: &str,
        message: String,
    ) -> ExecuteConnectorToolResponse {
        self.mark_reauth_required(connection_id, &message).await;
        after_remote_contact(exec_fail("denied", "connection_reauth_required", message))
    }
}

type Refusal = Box<ExecuteConnectorToolResponse>;

/// The remote MCP server that one call goes to.
struct RemoteTarget {
    server_url: String,
    server_name: String,
    tools: ToolRule,
}

/// Which tools of a server may run (ADR-0107).
enum ToolRule {
    /// The tools follow the server, and the catalog says which are the Bot's own writes.
    Catalog(CatalogEntry),
    /// Only the tools the owner reviewed, as they were then.
    Frozen(Box<McpFrozenManifest>),
}

/// Longest remote error text passed to the model.
const MAX_REMOTE_ERROR_CHARS: usize = 1_000;

/// Marks a refusal that was decided after the remote service had been contacted.
fn after_remote_contact(response: ExecuteConnectorToolResponse) -> ExecuteConnectorToolResponse {
    ExecuteConnectorToolResponse {
        tainted: true,
        ..response
    }
}

/// Reports a failed remote call. `message` is Sigo's own wording; whatever the remote service sent
/// goes into `text`, capped and inside the untrusted-content fence.
fn remote_failure(
    code: &str,
    message: &str,
    source: &str,
    err: &ConnectorHttpError,
) -> Result<ExecuteConnectorToolResponse, Trailer> {
    let detail = match err {
        // Rejected on this computer before any request was sent.
        ConnectorHttpError::InvalidUrl(reason) => {
            return Ok(exec_fail("error", code, reason.clone()));
        }
        ConnectorHttpError::AuthFailed { .. } | ConnectorHttpError::Upstream(_) => err.to_string(),
    };
    let capped: String = detail.chars().take(MAX_REMOTE_ERROR_CHARS).collect();
    let nonce = FenceNonce::generate().map_err(internal_err)?;
    Ok(ExecuteConnectorToolResponse {
        text: wrap_untrusted_content(nonce, &capped, source),
        ..after_remote_contact(exec_fail("error", code, message))
    })
}
