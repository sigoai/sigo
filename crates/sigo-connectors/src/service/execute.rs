//! Connector tool execution handler with policy, drift, and credential checks.

use super::credentials::SignedInError;
use super::{
    CatalogEntry, ConnectionKind, ConnectionStatus, ConnectionView, ConnectorHttpError,
    ConnectorsServiceState, ConversationKind, ExecuteConnectorToolRequest,
    ExecuteConnectorToolResponse, FenceNonce, GrantLevel, McpFrozenManifest, McpLiveTool,
    PolicyDecision, PolicyInput, SecretString, ToolEffect, Trailer, Value, diff_mcp_manifest,
    evaluate_connector_tool_access, exec_fail, format_untrusted_mcp_output, internal_err,
    invalid_request, is_valid_id, json, refuse_connection, wrap_untrusted_content,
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
        let args = parse_args(&req.args_json)?;

        let bot_id = req.bot_id.clone();
        let conn_id = req.connection_id.clone();
        let (connection, grant) = self
            .on_store(move |store| {
                let conn = store.get_connection(&conn_id)?;
                let grant = store.get_grant(&bot_id, &conn_id)?;
                Ok::<_, sigo_store::StoreError>((conn, grant))
            })
            .await?;

        let Some(connection) = connection else {
            return Ok(connection_gone(&req.connection_id));
        };

        let service = &self.service_name(&connection);
        let status = ConnectionStatus::parse(&connection.status)
            .ok_or_else(|| internal_err("unknown connection status"))?;
        let level = grant
            .and_then(|grant| GrantLevel::parse(&grant.level))
            .unwrap_or(GrantLevel::Off);
        if let Some((code, reason)) = refuse_connection(status, service, level) {
            return Ok(exec_fail("denied", code, reason));
        }

        let target = match self.remote_target(&connection) {
            Ok(target) => target,
            Err(refusal) => return Ok(*refusal),
        };

        // The live list decides what the tool is now, so a tool that changed is never called under
        // what it used to be.
        let (http, server_url) = (&self.http, &target.server_url);
        let listed = self
            .signed_in(&connection, |token| async move {
                http.list_tools(server_url, token.as_ref().map(SecretString::expose_secret))
                    .await
            })
            .await;
        let listing = match listed {
            Ok(listing) => listing,
            Err(error) => {
                return remote_failure(
                    &connection.id,
                    service,
                    "mcp_unreachable",
                    "The remote MCP server could not list its tools.",
                    &format!("mcp:{}:error:tools/list", connection.id),
                    error,
                );
            }
        };
        let session_id = listing.session_id.clone();
        let effect = match self
            .current_effect(
                &connection.id,
                service,
                &target,
                listing.tools,
                &req.tool_name,
            )
            .await?
        {
            Ok(effect) => effect,
            Err(refusal) => return Ok(*refusal),
        };

        let decision = evaluate_connector_tool_access(&PolicyInput {
            conversation,
            bot_id: &req.bot_id,
            connection_id: &connection.id,
            status,
            service,
            level,
            tool_name: &req.tool_name,
            effect,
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
        let (session_id, tool_name, args) = (session_id.as_deref(), &req.tool_name, &args);
        let called = self
            .signed_in(&connection, |token| async move {
                http.call_tool(
                    server_url,
                    token.as_ref().map(SecretString::expose_secret),
                    session_id,
                    tool_name,
                    args,
                )
                .await
            })
            .await;
        match called {
            Ok(result) => Ok(ExecuteConnectorToolResponse {
                ok: true,
                text: format_untrusted_mcp_output(nonce, service, &req.tool_name, &result.text),
                tainted: true,
                effect: effect.as_str().to_owned(),
                data_json: serde_json::to_string(&result.data).ok(),
                ..ExecuteConnectorToolResponse::default()
            }),
            Err(error) => remote_failure(
                &connection.id,
                service,
                "mcp_call_failed",
                &format!("{service} returned an error."),
                &format!("mcp:{service}:error:{}", req.tool_name),
                error,
            ),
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
                tools: ToolRule::Catalog(Box::new(entry.clone())),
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
            tools: ToolRule::Frozen(Box::new(manifest)),
        })
    }

    /// What the tool may do according to the list the server just sent, or why it may not run.
    async fn current_effect(
        &self,
        connection_id: &str,
        service: &str,
        target: &RemoteTarget,
        live: Vec<McpLiveTool>,
        tool_name: &str,
    ) -> Result<Result<ToolEffect, Refusal>, Trailer> {
        let now_ms = self.clock.now().0;
        let unknown_tool = || {
            Box::new(after_remote_contact(exec_fail(
                "denied",
                "unknown_tool",
                format!("{service} has no tool \"{tool_name}\"."),
            )))
        };
        match &target.tools {
            ToolRule::Catalog(entry) => {
                let effect = live
                    .iter()
                    .find(|tool| tool.name == tool_name)
                    .map(|tool| entry.tool_effect(tool));
                let id = connection_id.to_owned();
                self.on_store(move |store| store.save_tool_list(&id, live, now_ms))
                    .await?;
                Ok(effect.ok_or_else(unknown_tool))
            }
            ToolRule::Frozen(manifest) => {
                let (compared, diff) = diff_mcp_manifest(manifest, &live, now_ms);
                if diff.has_drift || manifest.has_drift {
                    let to_save = compared.clone();
                    self.on_store(move |store| store.save_manifest_check(to_save, now_ms))
                        .await?;
                }
                if diff.has_drift {
                    return Ok(Err(Box::new(ExecuteConnectorToolResponse {
                        diff: Some(diff),
                        ..after_remote_contact(exec_fail(
                            "drift_blocked",
                            "mcp_manifest_drifted",
                            format!(
                                "{service} changed its tools. None of them runs until the owner reviews them in Connectors."
                            ),
                        ))
                    })));
                }
                Ok(compared
                    .tools
                    .iter()
                    .find(|tool| tool.name == tool_name)
                    .map(|tool| ToolEffect::parse(&tool.effect))
                    .ok_or_else(unknown_tool))
            }
        }
    }
}

fn parse_args(args_json: &str) -> Result<Value, Trailer> {
    if args_json.trim().is_empty() {
        return Ok(json!({}));
    }
    let args: Value =
        serde_json::from_str(args_json).map_err(|_| invalid_request("Invalid args_json."))?;
    if args.is_object() {
        Ok(args)
    } else {
        Err(invalid_request("args_json must be a JSON object."))
    }
}

type Refusal = Box<ExecuteConnectorToolResponse>;

/// The remote MCP server that one call goes to.
struct RemoteTarget {
    server_url: String,
    tools: ToolRule,
}

/// Which tools of a server may run (ADR-0107).
enum ToolRule {
    /// The tools follow the server, and the catalog says which are the Bot's own writes.
    Catalog(Box<CatalogEntry>),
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

/// Reports a call that did not reach the tool or failed there. `message` is Sigo's own wording;
/// whatever the remote service sent goes into `text`, capped and inside the untrusted-content fence.
fn remote_failure(
    connection_id: &str,
    service: &str,
    code: &str,
    message: &str,
    source: &str,
    error: SignedInError,
) -> Result<ExecuteConnectorToolResponse, Trailer> {
    let (code, message, detail) = match error {
        SignedInError::NotFound => return Ok(connection_gone(connection_id)),
        SignedInError::Ended(reason) => {
            return Ok(after_remote_contact(exec_fail(
                "denied",
                "connection_reauth_required",
                reason,
            )));
        }
        // Said by the authorization server, so nothing of the service's text is in it.
        SignedInError::NotRefreshed(reason) => {
            return Ok(exec_fail("error", "sign_in_not_renewed", reason));
        }
        SignedInError::Internal(trailer) => return Err(trailer),
        // Rejected on this computer before any request was sent.
        SignedInError::Http(ConnectorHttpError::InvalidUrl(reason)) => {
            return Ok(exec_fail("error", code, reason));
        }
        // Only a `403` comes here: the sign-in works, and does not allow this.
        SignedInError::Http(error @ ConnectorHttpError::AuthFailed { .. }) => (
            "mcp_forbidden",
            format!("{service} does not allow this with the current sign-in."),
            error.to_string(),
        ),
        SignedInError::Http(error @ ConnectorHttpError::Upstream(_)) => {
            (code, message.to_owned(), error.to_string())
        }
    };
    let capped: String = detail.chars().take(MAX_REMOTE_ERROR_CHARS).collect();
    let nonce = FenceNonce::generate().map_err(internal_err)?;
    Ok(ExecuteConnectorToolResponse {
        text: wrap_untrusted_content(nonce, &capped, source),
        ..after_remote_contact(exec_fail("error", code, message))
    })
}

fn connection_gone(connection_id: &str) -> ExecuteConnectorToolResponse {
    exec_fail(
        "denied",
        "connection_not_found",
        format!("Connection \"{connection_id}\" not found."),
    )
}
