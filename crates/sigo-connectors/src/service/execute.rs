//! Connector tool execution handler with policy, drift, and credential checks.

use super::{
    ConnectorHttpError, ConnectorStoreError, ConnectorsServiceState, ExecuteConnectorToolRequest,
    ExecuteConnectorToolResponse, FenceNonce, McpFrozenManifest, PolicyDecision, PolicyInput,
    StoredConnectionSecret, Trailer, UNREADABLE_CREDENTIAL, Value, bearer_token, diff_mcp_manifest,
    evaluate_connector_tool_access, exec_fail, find_first_party_tool, format_untrusted_mcp_output,
    internal_err, invalid_request, is_valid_id, json, wrap_untrusted_content,
};

impl ConnectorsServiceState {
    #[expect(clippy::too_many_lines, reason = "split in SIGO-1258")]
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
                    let now_ms = self.clock.now().0;
                    let _ = tokio::task::spawn_blocking(move || {
                        store.mark_reauth_required(&cid, UNREADABLE_CREDENTIAL, now_ms)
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
                    let now_ms = self.clock.now().0;
                    let _ = tokio::task::spawn_blocking(move || {
                        store.mark_reauth_required(&cid, &msg, now_ms)
                    })
                    .await;
                    return Ok(after_remote_contact(exec_fail(
                        "denied",
                        "connection_reauth_required",
                        message,
                    )));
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

            let now_ms = self.clock.now().0;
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
                    tainted: true,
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
                let denied = exec_fail("denied", code, reason);
                return Ok(if mcp_target.is_some() {
                    after_remote_contact(denied)
                } else {
                    denied
                });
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
                    let now_ms = self.clock.now().0;
                    let _ = tokio::task::spawn_blocking(move || {
                        store.mark_reauth_required(&cid, &msg, now_ms)
                    })
                    .await;
                    Ok(after_remote_contact(exec_fail(
                        "denied",
                        "connection_reauth_required",
                        message,
                    )))
                }
                Err(err) => remote_failure(
                    "mcp_call_failed",
                    "The remote MCP server returned an error.",
                    &format!("mcp:{}:error:{}", manifest.server_name, req.tool_name),
                    &err,
                ),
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
                    let now_ms = self.clock.now().0;
                    let _ = tokio::task::spawn_blocking(move || {
                        store.mark_reauth_required(&cid, UNREADABLE_CREDENTIAL, now_ms)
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
                let now_ms = self.clock.now().0;
                let _ = tokio::task::spawn_blocking(move || {
                    store.mark_reauth_required(&cid, "Stored token missing; re-authorize.", now_ms)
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
                    let now_ms = self.clock.now().0;
                    let _ = tokio::task::spawn_blocking(move || {
                        store.mark_reauth_required(&cid, &msg, now_ms)
                    })
                    .await;
                    Ok(after_remote_contact(exec_fail(
                        "denied",
                        "connection_reauth_required",
                        message,
                    )))
                }
                Err(err) => remote_failure(
                    "upstream_error",
                    &format!("{} returned an error.", connection.display_name),
                    &format!(
                        "connector:{}:error:{}",
                        connection.connector_id, req.tool_name
                    ),
                    &err,
                ),
            }
        }
    }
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
        ConnectorHttpError::InvalidUrl(reason) | ConnectorHttpError::InvalidArgument(reason) => {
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
