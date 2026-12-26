//! Connector tool execution handler with policy, drift, and credential checks.

use crate::mcp_manifest::McpManifestDiff;
use sigo_types::id::{BotId, ConnectionId};

use super::{
    ConnectorHttpError, ConnectorStoreError, ConnectorsError, ConnectorsServiceState, FenceNonce,
    McpFrozenManifest, PolicyDecision, PolicyInput, StoredConnectionSecret, UNREADABLE_CREDENTIAL,
    Value, bearer_token, diff_mcp_manifest, evaluate_connector_tool_access, find_first_party_tool,
    format_untrusted_mcp_output, invalid_request, json, wrap_untrusted_content,
};

/// A Bot's tool invocation on an authorized Connection.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConnectorToolInput {
    pub bot_id: BotId,
    pub connection_id: ConnectionId,
    pub tool_name: String,
    pub args_json: String,
    pub tainted: bool,
    pub guardrail_approved: bool,
}

#[derive(Debug, Clone)]
pub enum ConnectorToolResult {
    Success {
        text: String,
        tainted: bool,
        effect: String,
        data_json: Option<String>,
    },
    Failure(ConnectorToolFailure),
    NeedsApproval(ConnectorApproval),
}

#[derive(Debug, Clone)]
pub struct ConnectorApproval {
    pub code: String,
    pub message: String,
    pub intent_hash: String,
}

#[derive(Debug, Clone)]
pub enum ConnectorFailureKind {
    Denied,
    Error,
    DriftBlocked(Option<McpManifestDiff>),
}

#[derive(Debug, Clone)]
pub struct ConnectorToolFailure {
    pub kind: ConnectorFailureKind,
    pub code: String,
    pub message: String,
    pub text: String,
    pub tainted: bool,
}

impl ConnectorsServiceState {
    #[expect(clippy::too_many_lines, reason = "split in SIGO-1258")]
    pub async fn execute_tool(
        &self,
        req: ConnectorToolInput,
    ) -> Result<ConnectorToolResult, ConnectorsError> {
        let ConnectorToolInput {
            bot_id,
            connection_id,
            tainted,
            guardrail_approved,
            ..
        } = req;
        if req.tool_name.is_empty() || req.tool_name.len() > 160 {
            return Err(invalid_request("Invalid execute tool request."));
        }
        let args: Value = if req.args_json.trim().is_empty() {
            json!({})
        } else {
            let parsed: Value =
                serde_json::from_str(&req.args_json).map_err(ConnectorsError::InvalidArguments)?;
            if !parsed.is_object() {
                return Err(invalid_request("args_json must be a JSON object."));
            }
            parsed
        };

        let connection = self.store.get_connection(&connection_id).await?;
        let grant = self.store.get_grant(&bot_id, &connection_id).await?;

        let Some(connection) = connection else {
            return Ok(ConnectorToolResult::Failure(exec_fail(
                ConnectorFailureKind::Denied,
                "connection_not_found",
                format!("Connection \"{connection_id}\" not found."),
            )));
        };

        let effect: String;
        // The approved manifest and decrypted credential; `None` for a first-party connector.
        let mcp_target: Option<(McpFrozenManifest, Option<StoredConnectionSecret>)>;
        if connection.kind == "first_party" {
            let Some((manifest, tool)) = find_first_party_tool(&req.tool_name) else {
                return Ok(ConnectorToolResult::Failure(exec_fail(
                    ConnectorFailureKind::Denied,
                    "unknown_tool",
                    format!(
                        "Tool \"{}\" is not declared on connector \"{}\".",
                        req.tool_name, connection.connector_id
                    ),
                )));
            };
            if manifest.id != connection.connector_id {
                return Ok(ConnectorToolResult::Failure(exec_fail(
                    ConnectorFailureKind::Denied,
                    "unknown_tool",
                    format!(
                        "Tool \"{}\" is not declared on connector \"{}\".",
                        req.tool_name, connection.connector_id
                    ),
                )));
            }
            effect = tool.effect;
            mcp_target = None;
        } else {
            let Some(manifest) = connection.mcp_manifest.clone() else {
                return Ok(ConnectorToolResult::Failure(exec_fail(
                    ConnectorFailureKind::DriftBlocked(None),
                    "mcp_manifest_missing",
                    "Remote MCP server has no approved frozen manifest.",
                )));
            };

            let sec_res = self.store.get_decrypted_secret(&connection.id).await;
            let mcp_secret = match sec_res {
                Ok(s) => s,
                Err(ConnectorStoreError::CorruptedCredential) => {
                    let now_ms = self.clock.now().0;
                    let _ = self
                        .store
                        .mark_reauth_required(&connection.id, UNREADABLE_CREDENTIAL, now_ms)
                        .await;
                    return Ok(ConnectorToolResult::Failure(exec_fail(
                        ConnectorFailureKind::Denied,
                        "connection_reauth_required",
                        UNREADABLE_CREDENTIAL,
                    )));
                }
                Err(err) => return Err(err.into()),
            };

            let live = match self
                .http
                .fetch_mcp_tools_list(&manifest.server_url, bearer_token(mcp_secret.as_ref()))
                .await
            {
                Ok((_, tools)) => tools,
                Err(ConnectorHttpError::AuthFailed { message, .. }) => {
                    let now_ms = self.clock.now().0;
                    let _ = self
                        .store
                        .mark_reauth_required(&connection.id, &message, now_ms)
                        .await;
                    return Ok(ConnectorToolResult::Failure(after_remote_contact(
                        exec_fail(
                            ConnectorFailureKind::Denied,
                            "connection_reauth_required",
                            message,
                        ),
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
                let to_save = compared_manifest.clone();
                let _ = self
                    .store
                    .save_mcp_manifest(&connection_id, to_save, now_ms)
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
                return Ok(ConnectorToolResult::Failure(ConnectorToolFailure {
                    kind: ConnectorFailureKind::DriftBlocked(Some(diff)),
                    text: String::new(),
                    tainted: true,
                    code: "mcp_manifest_drifted".to_owned(),
                    message,
                }));
            };
            effect = tool.effect.clone();
            mcp_target = Some((manifest, mcp_secret));
        }

        let decision = evaluate_connector_tool_access(&PolicyInput {
            bot_id: &bot_id,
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
                let denied = exec_fail(ConnectorFailureKind::Denied, code, reason);
                return Ok(ConnectorToolResult::Failure(if mcp_target.is_some() {
                    after_remote_contact(denied)
                } else {
                    denied
                }));
            }
            PolicyDecision::ParkForDecision {
                rule_id,
                intent_hash,
                detail,
            } => {
                return Ok(ConnectorToolResult::NeedsApproval(ConnectorApproval {
                    code: rule_id.to_owned(),
                    message: detail,
                    intent_hash,
                }));
            }
        }

        if let Some((manifest, mcp_secret)) = mcp_target {
            let nonce = FenceNonce::generate()?;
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
                    Ok(ConnectorToolResult::Success {
                        text: wrapped,
                        tainted: true,
                        effect,
                        data_json,
                    })
                }
                Err(ConnectorHttpError::AuthFailed { message, .. }) => {
                    let now_ms = self.clock.now().0;
                    let _ = self
                        .store
                        .mark_reauth_required(&connection.id, &message, now_ms)
                        .await;
                    Ok(ConnectorToolResult::Failure(after_remote_contact(
                        exec_fail(
                            ConnectorFailureKind::Denied,
                            "connection_reauth_required",
                            message,
                        ),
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
            let secret = match self.store.get_decrypted_secret(&connection.id).await {
                Ok(s) => s,
                Err(ConnectorStoreError::CorruptedCredential) => {
                    let now_ms = self.clock.now().0;
                    let _ = self
                        .store
                        .mark_reauth_required(&connection.id, UNREADABLE_CREDENTIAL, now_ms)
                        .await;
                    return Ok(ConnectorToolResult::Failure(exec_fail(
                        ConnectorFailureKind::Denied,
                        "connection_reauth_required",
                        UNREADABLE_CREDENTIAL,
                    )));
                }
                Err(err) => return Err(err.into()),
            };
            let Some(access_token) = secret.and_then(|s| s.access_token) else {
                let now_ms = self.clock.now().0;
                let _ = self
                    .store
                    .mark_reauth_required(
                        &connection.id,
                        "Stored token missing; re-authorize.",
                        now_ms,
                    )
                    .await;
                return Ok(ConnectorToolResult::Failure(exec_fail(
                    ConnectorFailureKind::Denied,
                    "connection_reauth_required",
                    format!("{} needs re-authorization.", connection.display_name),
                )));
            };
            let nonce = FenceNonce::generate()?;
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
                    Ok(ConnectorToolResult::Success {
                        text: wrapped,
                        tainted: true,
                        effect,
                        data_json,
                    })
                }
                Err(ConnectorHttpError::AuthFailed { message, .. }) => {
                    let now_ms = self.clock.now().0;
                    let _ = self
                        .store
                        .mark_reauth_required(&connection.id, &message, now_ms)
                        .await;
                    Ok(ConnectorToolResult::Failure(after_remote_contact(
                        exec_fail(
                            ConnectorFailureKind::Denied,
                            "connection_reauth_required",
                            message,
                        ),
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
fn after_remote_contact(response: ConnectorToolFailure) -> ConnectorToolFailure {
    ConnectorToolFailure {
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
) -> Result<ConnectorToolResult, ConnectorsError> {
    if err.is_local() {
        return Ok(ConnectorToolResult::Failure(exec_fail(
            ConnectorFailureKind::Error,
            code,
            err.to_string(),
        )));
    }
    let detail = err.to_string();
    let capped: String = detail.chars().take(MAX_REMOTE_ERROR_CHARS).collect();
    let nonce = FenceNonce::generate()?;
    Ok(ConnectorToolResult::Failure(ConnectorToolFailure {
        text: wrap_untrusted_content(nonce, &capped, source),
        ..after_remote_contact(exec_fail(ConnectorFailureKind::Error, code, message))
    }))
}

fn exec_fail(
    kind: ConnectorFailureKind,
    code: &str,
    message: impl Into<String>,
) -> ConnectorToolFailure {
    ConnectorToolFailure {
        kind,
        code: code.to_owned(),
        message: message.into(),
        text: String::new(),
        tainted: false,
    }
}
