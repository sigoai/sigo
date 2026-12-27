//! Connector tool execution handler with policy, drift, and credential checks.

use std::borrow::Cow;

use sigo_types::id::{BotId, ConnectionId};

use super::credentials::SignedInError;
use super::{
    CatalogEntry, ConnectionKind, ConnectionStatus, ConnectorHttpError, ConnectorsError,
    ConnectorsServiceState, ConversationKind, FenceNonce, GrantLevel, McpFrozenManifest,
    McpListing, McpManifestDiff, PolicyDecision, PolicyInput, SecretString, StoredConnection,
    ToolEffect, Value, diff_mcp_manifest, evaluate_connector_tool_access,
    format_untrusted_mcp_output, invalid_request, json, refuse_connection, wrap_untrusted_content,
};
use crate::http::McpSession;
use crate::policy::approval_covers;

/// A Bot's tool invocation on an authorized Connection.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConnectorToolInput {
    pub bot_id: BotId,
    pub connection_id: ConnectionId,
    pub tool_name: String,
    pub args_json: String,
    pub tainted: bool,
    pub guardrail_approved: bool,
    /// The rule on the card that the owner approved. A call that does more than that rule allows asks
    /// again. `None` when the caller has only a yes.
    pub approved_rule: Option<String>,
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
    /// The connection in words for the owner: the service, and the account when it is known.
    pub connection_name: String,
}

#[derive(Debug, Clone)]
pub enum ConnectorFailureKind {
    Denied,
    /// The service ended the sign-in. The owner can sign in again.
    SignInEnded,
    /// The Bot may not use the connection. The owner can turn it on.
    TurnedOff,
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
    /// Runs one tool for a Bot in a conversation of this kind, or says why it may not run.
    pub async fn execute_tool(
        &self,
        conversation: ConversationKind,
        req: ConnectorToolInput,
    ) -> Result<ConnectorToolResult, ConnectorsError> {
        if req.tool_name.is_empty() || req.tool_name.len() > 160 {
            return Err(invalid_request("Invalid execute tool request."));
        }
        let args = parse_args(&req.args_json)?;

        let Some(connection) = self.store.get_connection(&req.connection_id).await? else {
            return Ok(connection_gone(&req.connection_id).into());
        };
        let grant = self
            .store
            .get_grant(&req.bot_id, &req.connection_id)
            .await?;

        let service = &self.service_name(&connection);
        let status = ConnectionStatus::parse(&connection.status)
            .ok_or(ConnectorsError::Internal("unknown connection status"))?;
        let level = grant
            .and_then(|grant| GrantLevel::parse(&grant.level))
            .unwrap_or(GrantLevel::Off);
        if let Some((code, reason)) = refuse_connection(status, service, level) {
            let kind = match status {
                ConnectionStatus::ReauthRequired => ConnectorFailureKind::SignInEnded,
                ConnectionStatus::Unreviewed => ConnectorFailureKind::Denied,
                ConnectionStatus::Active | ConnectionStatus::Changed => {
                    ConnectorFailureKind::TurnedOff
                }
            };
            return Ok(exec_fail(kind, code, reason).into());
        }

        let target = match self.remote_target(&connection) {
            Ok(target) => target,
            Err(refusal) => return Ok((*refusal).into()),
        };

        let Callable { effect, session } = match self
            .callable(&connection, service, &target, &req.tool_name)
            .await?
        {
            Ok(callable) => callable,
            Err(refusal) => return Ok((*refusal).into()),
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
            tainted: req.tainted,
            guardrail_approved: req.guardrail_approved
                && req
                    .approved_rule
                    .is_none_or(|rule| approval_covers(&rule, effect)),
        });
        match decision {
            PolicyDecision::Allow => {}
            PolicyDecision::Deny { code, reason } => {
                let refused = denied(code, reason);
                return Ok(match session {
                    Some(_) => after_remote_contact(refused),
                    None => refused,
                }
                .into());
            }
            PolicyDecision::ParkForDecision {
                rule_code,
                intent_hash,
                detail,
            } => {
                return Ok(ConnectorToolResult::NeedsApproval(ConnectorApproval {
                    code: rule_code.to_owned(),
                    message: detail,
                    intent_hash,
                    connection_name: match &*connection.external_account_label {
                        "" => service.clone(),
                        account => format!("{service} ({account})"),
                    },
                }));
            }
        }

        let nonce = FenceNonce::generate()?;
        let (http, server_url) = (&self.http, &target.server_url);
        let (session, tool_name, args) = (session.as_ref(), &req.tool_name, &args);
        let called = self
            .signed_in(&connection, |token| async move {
                http.call_tool(
                    server_url,
                    token.as_ref().map(SecretString::expose_secret),
                    session,
                    tool_name,
                    args,
                )
                .await
            })
            .await;
        // A call that fails may have named a tool that the server took away or changed. The call was
        // made, so what became of it counts more than the list.
        let outdated = match &called {
            Ok(result) => result.tools_changed || result.is_error,
            Err(error) => matches!(error, SignedInError::Http(_)),
        };
        if outdated {
            let _ = self.store.outdate_tool_list(&connection.id).await;
        }
        match called {
            Ok(result) => {
                let text = cut_result(&result.text);
                let text = format_untrusted_mcp_output(nonce, service, &req.tool_name, &text);
                if result.is_error {
                    let failure =
                        failed("mcp_call_failed", format!("{service} returned an error."));
                    return Ok(ConnectorToolFailure {
                        text,
                        ..after_remote_contact(failure)
                    }
                    .into());
                }
                Ok(ConnectorToolResult::Success {
                    text,
                    tainted: true,
                    effect: effect.as_str().to_owned(),
                    data_json: serde_json::to_string(&result.data).ok(),
                })
            }
            Err(error) => remote_failure(
                &connection.id,
                service,
                "mcp_call_failed",
                &format!("{service} returned an error."),
                &format!("mcp:{service}:error:{}", req.tool_name),
                error,
            )
            .map(Into::into),
        }
    }

    /// The server behind a connection and the rule its tools follow.
    fn remote_target(&self, connection: &StoredConnection) -> Result<RemoteTarget, Refusal> {
        if connection.kind == ConnectionKind::Catalog.as_str() {
            let Some(entry) = self.catalog_entry(connection.connector_id.as_str()) else {
                return Err(Box::new(denied(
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
                ConnectorFailureKind::DriftBlocked(None),
                "mcp_manifest_missing",
                "Remote MCP server has no approved frozen manifest.",
            )));
        };
        Ok(RemoteTarget {
            server_url: manifest.server_url.clone(),
            tools: ToolRule::Frozen(Box::new(manifest)),
        })
    }

    /// What the tool may do according to the list of its server, or why it may not run.
    ///
    /// The list that a catalog server sent a short while ago is enough. The tools of an added server
    /// are read again before each call, so one that changed never runs before the owner looked.
    async fn callable(
        &self,
        connection: &StoredConnection,
        service: &str,
        target: &RemoteTarget,
        tool_name: &str,
    ) -> Result<Result<Callable, Refusal>, ConnectorsError> {
        let listed = match &target.tools {
            ToolRule::Catalog(entry) => {
                let stored = self.store.tool_list(&connection.id).await?;
                if let Some(list) = stored.filter(|list| self.is_current(list))
                    && let Some(tool) = list.tools.iter().find(|tool| tool.name == tool_name)
                {
                    return Ok(Ok(Callable {
                        effect: entry.tool_effect(tool),
                        session: None,
                    }));
                }
                // One that is not in the list may be new.
                self.list_catalog_tools(connection, entry).await
            }
            ToolRule::Frozen(_) => {
                let (http, server_url) = (&self.http, &target.server_url);
                self.signed_in(connection, |token| async move {
                    http.list_tools(server_url, token.as_ref().map(SecretString::expose_secret))
                        .await
                })
                .await
            }
        };
        let McpListing { session, tools, .. } = match listed {
            Ok(listing) => listing,
            Err(error) => {
                return remote_failure(
                    &connection.id,
                    service,
                    "mcp_unreachable",
                    "The remote MCP server could not list its tools.",
                    &format!("mcp:{}:error:tools/list", connection.id),
                    error,
                )
                .map(|failure| Err(Box::new(failure)));
            }
        };
        let effect = match &target.tools {
            ToolRule::Catalog(entry) => tools
                .iter()
                .find(|tool| tool.name == tool_name)
                .map(|tool| entry.tool_effect(tool)),
            ToolRule::Frozen(manifest) => {
                let now_ms = self.clock.now().0;
                let (compared, diff) = diff_mcp_manifest(manifest, &tools, now_ms);
                if diff.has_drift || manifest.has_drift {
                    self.store
                        .save_manifest_check(compared.clone(), now_ms)
                        .await?;
                }
                if diff.has_drift {
                    return Ok(Err(Box::new(after_remote_contact(exec_fail(
                        ConnectorFailureKind::DriftBlocked(Some(diff)),
                        "mcp_manifest_drifted",
                        format!(
                            "{service} changed its tools. None of them runs until the owner reviews them in Connectors."
                        ),
                    )))));
                }
                compared
                    .tools
                    .iter()
                    .find(|tool| tool.name == tool_name)
                    .map(|tool| ToolEffect::parse(&tool.effect))
            }
        };
        Ok(match effect {
            Some(effect) => Ok(Callable {
                effect,
                session: Some(session),
            }),
            None => Err(Box::new(after_remote_contact(denied(
                "unknown_tool",
                format!("{service} has no tool \"{tool_name}\"."),
            )))),
        })
    }
}

/// A tool that its server has.
struct Callable {
    effect: ToolEffect,
    /// The session in which the server just listed its tools.
    session: Option<McpSession>,
}

fn parse_args(args_json: &str) -> Result<Value, ConnectorsError> {
    if args_json.trim().is_empty() {
        return Ok(json!({}));
    }
    let args: Value = serde_json::from_str(args_json).map_err(ConnectorsError::InvalidArguments)?;
    if args.is_object() {
        Ok(args)
    } else {
        Err(invalid_request("args_json must be a JSON object."))
    }
}

type Refusal = Box<ConnectorToolFailure>;

/// The remote MCP server that one call goes to.
struct RemoteTarget {
    server_url: String,
    tools: ToolRule,
}

/// Which tools of a server may run (ADR-0110).
enum ToolRule {
    /// The tools follow the server, and the catalog says which are the Bot's own writes.
    Catalog(Box<CatalogEntry>),
    /// Only the tools the owner reviewed, as they were then.
    Frozen(Box<McpFrozenManifest>),
}

/// Longest answer of a tool passed to the model.
const MAX_RESULT_BYTES: usize = 64 * 1024;

fn cut_result(text: &str) -> Cow<'_, str> {
    if text.len() <= MAX_RESULT_BYTES {
        return text.into();
    }
    let kept: String = text
        .char_indices()
        .take_while(|(at, char)| at + char.len_utf8() <= MAX_RESULT_BYTES)
        .map(|(_, char)| char)
        .collect();
    format!(
        "{kept}\n[Sigo cut this answer: these are the first {} of {} KB. Ask for less, or for the next part.]",
        MAX_RESULT_BYTES / 1024,
        text.len().div_ceil(1024)
    )
    .into()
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

/// Reports a call that did not reach the tool or failed there. `message` is Sigo's own wording;
/// whatever the remote service sent goes into `text`, capped and inside the untrusted-content fence.
fn remote_failure(
    connection_id: &ConnectionId,
    service: &str,
    code: &str,
    message: &str,
    source: &str,
    error: SignedInError,
) -> Result<ConnectorToolFailure, ConnectorsError> {
    let (code, message, detail) = match error {
        SignedInError::NotFound => return Ok(connection_gone(connection_id)),
        SignedInError::Ended(reason) => {
            return Ok(after_remote_contact(exec_fail(
                ConnectorFailureKind::SignInEnded,
                "connection_reauth_required",
                reason,
            )));
        }
        // Said by the authorization server, so nothing of the service's text is in it.
        SignedInError::NotRefreshed(reason) => {
            return Ok(failed("sign_in_not_renewed", reason));
        }
        SignedInError::Internal(error) => return Err(error),
        // Rejected on this computer before any request was sent.
        SignedInError::Http(error) if error.is_local() => {
            return Ok(failed(code, error.to_string()));
        }
        // Only a `403` comes here: the sign-in works, and does not allow this.
        SignedInError::Http(error @ ConnectorHttpError::AuthFailed { .. }) => (
            "mcp_forbidden",
            format!("{service} does not allow this with the current sign-in."),
            error.to_string(),
        ),
        SignedInError::Http(error) => (code, message.to_owned(), error.to_string()),
    };
    let capped: String = detail.chars().take(MAX_REMOTE_ERROR_CHARS).collect();
    let nonce = FenceNonce::generate()?;
    Ok(ConnectorToolFailure {
        text: wrap_untrusted_content(nonce, &capped, source),
        ..after_remote_contact(failed(code, message))
    })
}

impl From<ConnectorToolFailure> for ConnectorToolResult {
    fn from(failure: ConnectorToolFailure) -> Self {
        Self::Failure(failure)
    }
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

fn denied(code: &str, message: impl Into<String>) -> ConnectorToolFailure {
    exec_fail(ConnectorFailureKind::Denied, code, message)
}

fn failed(code: &str, message: impl Into<String>) -> ConnectorToolFailure {
    exec_fail(ConnectorFailureKind::Error, code, message)
}

fn connection_gone(connection_id: &ConnectionId) -> ConnectorToolFailure {
    denied(
        "connection_not_found",
        format!("Connection \"{connection_id}\" not found."),
    )
}
