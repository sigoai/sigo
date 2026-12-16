use std::path::{Path, PathBuf};
use std::sync::Arc;

use prost::Message;
use serde_json::{Value, json};
use sigo_channel::rpc::{RpcServer, StatusCode, Trailer};
use sigo_protocol::conversations::v1::{
    ConversationTerminalRef, NativeExplainerAction, NativeExplainerServiceExecuteRequest,
    NativeExplainerServiceExecuteResponse,
};
use sigo_protocol::{DOMAIN_CODE_PERMISSION_DENIED, METHOD_NATIVE_EXPLAINER_EXECUTE};
use sigo_service_client::signing::EnvironmentSigner;
use sigo_service_client::{ServiceClient, ServiceError, ServiceOrigin};
use uuid::Uuid;

use crate::access::SessionCaller;
use crate::agent_context::{AgentContext, CallerPane, classify_native_caller};
use crate::conversations::rpc::caller_conversation;
use crate::operation_approvals::{
    ApprovalExecutionOutcome, ExplainerApprovalTarget, OperationAdmissionError,
    OperationApprovalFacts, account_link_scope, sanitize_display,
};
use crate::peer::{PeerCredentials, PeerOrigin};
use crate::relay_link::read_environment_snapshot;
use crate::rpc_server::DaemonRpcState;

pub(crate) fn register(server: &RpcServer, state: Arc<DaemonRpcState>, caller: SessionCaller) {
    server.handle_unary_bytes(METHOD_NATIVE_EXPLAINER_EXECUTE, move |body, _ctx| {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        async move {
            let peer = caller.require_owner_peer()?;
            if peer.origin != PeerOrigin::UnixSocket {
                return Err(Trailer::error(
                    StatusCode::PermissionDenied,
                    DOMAIN_CODE_PERMISSION_DENIED,
                    "Explainer commands require a native Unix socket.",
                ));
            }
            let request = NativeExplainerServiceExecuteRequest::decode(body.as_slice())
                .map_err(|_| invalid("Invalid Explainer command."))?;
            let action = NativeExplainerAction::try_from(request.action)
                .map_err(|_| invalid("Invalid Explainer action."))?;
            let service = NativeExplainerService::new(&state.state_dir, &request)?;
            let context =
                classify_native_caller(peer, &state.streams, &service.environment_id).await;
            check_caller_context(&context)?;
            let result = execute(&state, service, request, action, context, peer).await?;
            Ok(NativeExplainerServiceExecuteResponse {
                result_json: result.to_string().into_bytes(),
            }
            .encode_to_vec())
        }
    });
}

#[derive(Clone)]
struct NativeExplainerService {
    state_dir: PathBuf,
    environment_id: String,
    scope: String,
    client: ServiceClient,
    signer: Arc<EnvironmentSigner>,
}

impl NativeExplainerService {
    fn new(
        state_dir: &Path,
        request: &NativeExplainerServiceExecuteRequest,
    ) -> Result<Self, Trailer> {
        let scope = account_link_scope(state_dir);
        let link = read_environment_snapshot(state_dir)
            .ok()
            .flatten()
            .filter(|link| {
                link.unlinked_at.is_none()
                    && link.account_id == request.account_id
                    && link.service_origin == request.service_origin
            })
            .ok_or_else(link_unavailable)?;
        let origin = ServiceOrigin::parse(&link.service_origin).map_err(|_| link_unavailable())?;
        let client = ServiceClient::new(origin).map_err(|_| link_unavailable())?;
        let identity = link.identity_pkcs8.ok_or_else(link_unavailable)?;
        let signer = EnvironmentSigner::from_pkcs8(identity.expose_secret())
            .map_err(|_| link_unavailable())?;
        Ok(Self {
            state_dir: state_dir.to_owned(),
            environment_id: link.environment_id,
            scope,
            client,
            signer: Arc::new(signer),
        })
    }

    async fn send(&self, input: Value) -> Result<Value, Trailer> {
        if account_link_scope(&self.state_dir) != self.scope {
            return Err(link_unavailable());
        }
        self.client
            .native_explainer_command(&self.signer, &self.environment_id, &input)
            .await
            .map_err(service_error)
    }
}

async fn execute(
    state: &DaemonRpcState,
    service: NativeExplainerService,
    request: NativeExplainerServiceExecuteRequest,
    action: NativeExplainerAction,
    context: AgentContext,
    peer: &PeerCredentials,
) -> Result<Value, Trailer> {
    if action == NativeExplainerAction::List {
        if context != AgentContext::Ordinary {
            return Err(Trailer::error(
                StatusCode::FailedPrecondition,
                "explainer_reference_required",
                "Give the agent an explicit Explainer link or ID.",
            ));
        }
        return service.send(json!({ "action": "list" })).await;
    }

    let id = request
        .id
        .as_deref()
        .and_then(|id| Uuid::parse_str(id).ok())
        .ok_or_else(|| invalid("A valid Explainer ID is required."))?
        .to_string();
    let pane = if let AgentContext::Agent(pane) = &context {
        Some(pane)
    } else {
        None
    };
    if action == NativeExplainerAction::View {
        let mut command =
            json!({ "action": if pane.is_some() { "read" } else { "view" }, "id": id });
        if let Some(version) = request.version {
            command["version"] = json!(version);
        }
        if let Some(pane) = pane {
            let mut identity = actor(pane);
            identity["kind"] = json!("native");
            let terminal = ConversationTerminalRef {
                environment_id: pane.terminal.environment_id.clone(),
                core_id: pane.terminal.core_id.clone(),
                address: pane.terminal.address.clone(),
            };
            if let Some(conversation) = caller_conversation(state, pane, &terminal).await {
                identity["conversationId"] = json!(conversation.id);
            }
            command["actor"] = identity;
        }
        return service.send(command).await;
    }

    let mut inspect = json!({ "action": "inspect", "id": id });
    let workspace_id = request.workspace_id.as_deref();
    if action == NativeExplainerAction::Share {
        let workspace = workspace_id
            .filter(|id| !id.is_empty() && id.len() <= 256)
            .ok_or_else(|| invalid("A Workspace ID is required."))?;
        inspect["workspaceId"] = json!(workspace);
    }
    let summary = service.send(inspect).await?;
    if classify_native_caller(peer, &state.streams, &service.environment_id).await != context {
        return Err(OperationAdmissionError::CallerIdentityUnavailable.into_trailer());
    }
    let version = summary["version"]
        .as_u64()
        .and_then(|value| u32::try_from(value).ok())
        .filter(|n| *n > 0)
        .ok_or_else(|| invalid("The Explainer has no available version."))?;
    if request
        .version
        .is_some_and(|requested| requested != version)
    {
        return Err(service_error(ServiceError::Status {
            status: 409,
            code: Some("VERSION_CONFLICT".into()),
            message: None,
        }));
    }
    if action == NativeExplainerAction::Public {
        if let Some(pane) = pane {
            let request_id = Uuid::new_v4();
            let result = service.send(json!({
                "action": "public", "id": id, "version": version, "requestId": request_id.to_string(), "actor": actor(pane),
            })).await?;
            let request_id = result["requestId"]
                .as_str()
                .and_then(|id| Uuid::parse_str(id).ok())
                .ok_or_else(|| invalid("The public Request identifier is unavailable."))?;
            return Err(OperationAdmissionError::ApprovalRequired {
                request_id: request_id.to_string(),
            }
            .into_trailer());
        }
        return Ok(json!({ "id": id, "version": version, "review": true }));
    }

    let (action, command) = match action {
        NativeExplainerAction::Share => (
            "Share Explainer",
            json!({ "action": "share", "id": id, "version": version, "workspaceId": workspace_id }),
        ),
        NativeExplainerAction::Delete => (
            "Delete Explainer",
            json!({ "action": "delete", "id": id, "version": version }),
        ),
        _ => return Err(invalid("Invalid Explainer action.")),
    };
    if context == AgentContext::Ordinary && action == "Delete Explainer" && !request.confirmed {
        return Ok(json!({ "id": id, "version": version, "confirmationRequired": true }));
    }
    let target = summary["title"].as_str().unwrap_or("Explainer");
    let facts = OperationApprovalFacts {
        action: action.to_owned(),
        target: target.to_owned(),
    };
    let explainer = Some(ExplainerApprovalTarget {
        id,
        version,
        thumbnail: summary["thumbnail"] == 1,
        workspace_name: summary["workspaceName"]
            .as_str()
            .map(|name| sanitize_display(name, "Workspace")),
        member_count: summary["memberCount"]
            .as_u64()
            .and_then(|count| u32::try_from(count).ok()),
    });
    let scope = service.scope.clone();
    let deferred = service.clone();
    let deferred_command = command.clone();
    state
        .operation_approvals
        .admit_classified(
            context,
            scope,
            facts,
            explainer,
            || service.send(command),
            move || async move {
                match deferred.send(deferred_command).await {
                    Ok(_) => ApprovalExecutionOutcome::Succeeded,
                    Err(error) if error.status == StatusCode::Unavailable as i32 => {
                        ApprovalExecutionOutcome::OutcomeUnknown
                    }
                    Err(_) => ApprovalExecutionOutcome::Unavailable,
                }
            },
        )
        .await
        .map_err(OperationAdmissionError::into_trailer)?
}

fn actor(pane: &CallerPane) -> Value {
    let mut actor = json!({
        "environmentId": pane.terminal.environment_id,
        "coreId": pane.terminal.core_id,
        "address": pane.terminal.address,
    });
    if let Some(agent @ ("claude-code" | "codex")) = pane.agent.as_deref() {
        actor["agent"] = json!(agent);
    }
    actor
}

fn invalid(message: &str) -> Trailer {
    Trailer::error(StatusCode::InvalidArgument, "", message)
}

fn link_unavailable() -> Trailer {
    Trailer::error(
        StatusCode::FailedPrecondition,
        "explainer_account_link_required",
        "Sign in to the Account linked to this Computer and try again.",
    )
}

fn check_caller_context(context: &AgentContext) -> Result<(), Trailer> {
    match context {
        AgentContext::Unknown => {
            Err(OperationAdmissionError::CallerIdentityUnavailable.into_trailer())
        }
        AgentContext::Bot => Err(Trailer::error(
            StatusCode::PermissionDenied,
            DOMAIN_CODE_PERMISSION_DENIED,
            "Unbound Bots cannot access Explainers.",
        )),
        AgentContext::Ordinary | AgentContext::Agent(_) => Ok(()),
    }
}

fn service_error(error: ServiceError) -> Trailer {
    match error {
        ServiceError::Status { status: 404, .. } => Trailer::error(
            StatusCode::NotFound,
            "explainer_not_found",
            "Explainer unavailable.",
        ),
        ServiceError::Status { status: 409, .. } => Trailer::error(
            StatusCode::FailedPrecondition,
            "explainer_version_conflict",
            "The Explainer or Workspace share changed.",
        ),
        ServiceError::Status {
            status: 401 | 403, ..
        } => Trailer::error(
            StatusCode::PermissionDenied,
            "explainer_forbidden",
            "The Explainer operation is unavailable.",
        ),
        _ => Trailer::error(
            StatusCode::Unavailable,
            "explainer_service_unavailable",
            "The Explainer service is unavailable.",
        ),
    }
}

#[cfg(test)]
mod tests {
    use sigo_channel::rpc::StatusCode;
    use sigo_protocol::DOMAIN_CODE_PERMISSION_DENIED;

    use super::check_caller_context;
    use crate::agent_context::{AgentContext, CallerPane};
    use crate::agents::inbox::TerminalReference;

    #[test]
    fn check_caller_context_denies_bot_and_unknown_callers_fail_closed() {
        let bot = check_caller_context(&AgentContext::Bot).expect_err("bot must be denied");
        assert_eq!(bot.status, StatusCode::PermissionDenied as i32);
        assert_eq!(bot.domain_code, DOMAIN_CODE_PERMISSION_DENIED);

        let unknown =
            check_caller_context(&AgentContext::Unknown).expect_err("unknown must fail closed");
        assert_eq!(unknown.status, StatusCode::FailedPrecondition as i32);

        assert!(check_caller_context(&AgentContext::Ordinary).is_ok());
        assert!(
            check_caller_context(&AgentContext::Agent(CallerPane {
                terminal: TerminalReference {
                    environment_id: "env-1".to_owned(),
                    core_id: "core-1".to_owned(),
                    address: "t1".to_owned(),
                },
                root_pid: 100,
                foreground_pid: Some(200),
                reported: true,
                bot_owned: false,
                parent_address: None,
                agent: Some("codex".to_owned()),
                created_at: Some(1_700_000_000_000),
            }))
            .is_ok()
        );
    }
}
