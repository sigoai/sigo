use sigo_types::id::{AccountId, EnvironmentId, WorkspaceId};
use std::sync::Arc;

use serde_json::{Value, json};
use sigo_conversations::ChatTerminal;
use sigo_service_client::EnvironmentSigner;
use sigo_service_client::{ServiceClient, ServiceError, ServiceOrigin};
use sigo_types::error::{DomainError, ErrorKind, codes};
use uuid::Uuid;

use crate::explainer_follow_ups::ExplainerDeps;
use sigo_environment_store::EnvironmentStore;
use sigo_types::peer::PeerCredentials;
mod rpc;
use sigo_inbox::{AgentContext, CallerPane};
use sigo_inbox::{
    ApprovalExecutionOutcome, ExplainerApprovalTarget, OperationAdmissionError,
    OperationApprovalFacts, sanitize_display,
};

/// Generated `sigo.conversations.v1.NativeExplainerService` implementation mounted on
/// `DaemonRouter` (ADR-0081).
pub(crate) struct NativeExplainer {
    state: Arc<ExplainerDeps>,
}

impl NativeExplainer {
    pub(crate) fn new(state: Arc<ExplainerDeps>) -> Self {
        Self { state }
    }
}

#[derive(PartialEq, Eq)]
enum Action {
    List,
    View,
    Share,
    Delete,
    Public,
}

struct Request {
    id: Option<String>,
    version: Option<u32>,
    workspace_id: Option<WorkspaceId>,
    account_id: AccountId,
    service_origin: String,
    confirmed: bool,
}

#[derive(Clone)]
struct NativeExplainerClient {
    environment: EnvironmentStore,
    environment_id: EnvironmentId,
    scope: String,
    client: ServiceClient,
    signer: Arc<EnvironmentSigner>,
}

impl NativeExplainerClient {
    async fn new(environment: &EnvironmentStore, request: &Request) -> Result<Self, DomainError> {
        let scope = environment.account_link_scope().await;
        let link = environment
            .read_link_snapshot()
            .await
            .ok()
            .flatten()
            .filter(|link| {
                link.ended.is_none()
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
            environment: environment.clone(),
            environment_id: link.environment_id,
            scope,
            client,
            signer: Arc::new(signer),
        })
    }

    async fn send(&self, input: Value) -> Result<Value, DomainError> {
        if self.environment.account_link_scope().await != self.scope {
            return Err(link_unavailable());
        }
        self.client
            .native_explainer_command(&self.signer, &self.environment_id, &input)
            .await
            .map_err(|err| service_error(&err))
    }
}

async fn execute(
    state: &ExplainerDeps,
    service: NativeExplainerClient,
    request: Request,
    action: Action,
    context: AgentContext,
    peer: &PeerCredentials,
) -> Result<Value, DomainError> {
    if action == Action::List {
        if context != AgentContext::Ordinary {
            return Err(DomainError::new(
                ErrorKind::FailedPrecondition,
                codes::EXPLAINER_REFERENCE_REQUIRED,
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
    if action == Action::View {
        let mut command =
            json!({ "action": if pane.is_some() { "read" } else { "view" }, "id": id });
        if let Some(version) = request.version {
            set_json_field(&mut command, "version", json!(version));
        }
        if let Some(pane) = pane {
            let mut identity = actor(pane);
            set_json_field(&mut identity, "kind", json!("native"));
            let terminal = ChatTerminal {
                environment_id: pane.terminal.environment_id.clone(),
                core_id: pane.terminal.core_id.clone(),
                terminal_id: pane.terminal.address.clone(),
            };
            if let Some(conversation) = state
                .host
                .callers
                .caller_conversation(pane, &terminal)
                .await
            {
                set_json_field(&mut identity, "conversationId", json!(conversation.id));
            }
            set_json_field(&mut command, "actor", identity);
        }
        return service.send(command).await;
    }

    let mut inspect = json!({ "action": "inspect", "id": id });
    let workspace_id = request.workspace_id.as_ref().map(WorkspaceId::as_str);
    if action == Action::Share {
        let workspace = workspace_id.ok_or_else(|| invalid("A Workspace ID is required."))?;
        set_json_field(&mut inspect, "workspaceId", json!(workspace));
    }
    let summary = service.send(inspect).await?;
    if state
        .host
        .callers
        .classify(peer, &service.environment_id)
        .await
        != context
    {
        return Err(OperationAdmissionError::CallerIdentityUnavailable.into());
    }
    let version = summary
        .get("version")
        .and_then(Value::as_u64)
        .and_then(|value| u32::try_from(value).ok())
        .filter(|n| *n > 0)
        .ok_or_else(|| invalid("The Explainer has no available version."))?;
    if request
        .version
        .is_some_and(|requested| requested != version)
    {
        return Err(service_error(&ServiceError::Status {
            status: 409,
            code: Some("VERSION_CONFLICT".into()),
            message: None,
        }));
    }
    if action == Action::Public {
        if let Some(pane) = pane {
            let request_id = Uuid::new_v4();
            let result = service.send(json!({
                "action": "public", "id": id, "version": version, "requestId": request_id.to_string(), "actor": actor(pane),
            })).await?;
            let request_id = result
                .get("requestId")
                .and_then(Value::as_str)
                .and_then(|id| Uuid::parse_str(id).ok())
                .ok_or_else(|| invalid("The public Request identifier is unavailable."))?;
            return Err(OperationAdmissionError::ApprovalRequired {
                request_id: request_id
                    .to_string()
                    .parse()
                    .map_err(|_| invalid("The public Request identifier is unavailable."))?,
            }
            .into());
        }
        return Ok(json!({ "id": id, "version": version, "review": true }));
    }

    let needs_confirmation = action == Action::Delete;
    let (action, command) = match action {
        Action::Share => (
            "Share Explainer",
            json!({ "action": "share", "id": id, "version": version, "workspaceId": workspace_id }),
        ),
        Action::Delete => (
            "Delete Explainer",
            json!({ "action": "delete", "id": id, "version": version }),
        ),
        _ => return Err(invalid("Invalid Explainer action.")),
    };
    if context == AgentContext::Ordinary && needs_confirmation && !request.confirmed {
        return Ok(json!({ "id": id, "version": version, "confirmationRequired": true }));
    }
    let target = summary
        .get("title")
        .and_then(Value::as_str)
        .unwrap_or("Explainer");
    let facts = OperationApprovalFacts {
        action: action.to_owned(),
        target: target.to_owned(),
    };
    let explainer = Some(ExplainerApprovalTarget {
        id,
        version,
        thumbnail: summary.get("thumbnail").and_then(Value::as_i64) == Some(1),
        workspace_name: summary
            .get("workspaceName")
            .and_then(Value::as_str)
            .map(|name| sanitize_display(name, "Workspace")),
        member_count: summary
            .get("memberCount")
            .and_then(Value::as_u64)
            .and_then(|count| u32::try_from(count).ok()),
    });
    let scope = service.scope.clone();
    let deferred = service.clone();
    let deferred_command = command.clone();
    state
        .host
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
                    Err(error) if error.kind == ErrorKind::Unavailable => {
                        ApprovalExecutionOutcome::OutcomeUnknown
                    }
                    Err(_) => ApprovalExecutionOutcome::Unavailable,
                }
            },
        )
        .await
        .map_err(DomainError::from)?
}

fn actor(pane: &CallerPane) -> Value {
    let mut actor = json!({
        "environmentId": pane.terminal.environment_id,
        "coreId": pane.terminal.core_id,
        "address": pane.terminal.address,
    });
    if let Some(agent @ ("claude-code" | "codex")) = pane.agent.as_deref() {
        set_json_field(&mut actor, "agent", json!(agent));
    }
    actor
}

/// Inserts `key` into a JSON object built with `json!({ .. })`; other values are left unchanged.
fn set_json_field(object: &mut Value, key: &str, value: Value) {
    if let Some(fields) = object.as_object_mut() {
        fields.insert(key.to_owned(), value);
    }
}

fn invalid(message: &str) -> DomainError {
    DomainError::new(ErrorKind::InvalidArgument, "", message)
}

fn link_unavailable() -> DomainError {
    DomainError::new(
        ErrorKind::FailedPrecondition,
        codes::EXPLAINER_ACCOUNT_LINK_REQUIRED,
        "Sign in to the Account linked to this Computer and try again.",
    )
}

fn check_caller_context(context: &AgentContext) -> Result<(), DomainError> {
    match context {
        AgentContext::Unknown | AgentContext::NoCore => {
            Err(OperationAdmissionError::CallerIdentityUnavailable.into())
        }
        AgentContext::Bot => Err(DomainError::new(
            ErrorKind::PermissionDenied,
            codes::PERMISSION_DENIED,
            "Unbound Bots cannot access Explainers.",
        )),
        AgentContext::Ordinary | AgentContext::Agent(_) => Ok(()),
    }
}

fn service_error(error: &ServiceError) -> DomainError {
    match error {
        ServiceError::Status { status: 404, .. } => DomainError::new(
            ErrorKind::NotFound,
            codes::EXPLAINER_NOT_FOUND,
            "Explainer unavailable.",
        ),
        ServiceError::Status { status: 409, .. } => DomainError::new(
            ErrorKind::FailedPrecondition,
            codes::EXPLAINER_VERSION_CONFLICT,
            "The Explainer or Workspace share changed.",
        ),
        ServiceError::Status {
            status: 401 | 403, ..
        } => DomainError::new(
            ErrorKind::PermissionDenied,
            codes::EXPLAINER_FORBIDDEN,
            "The Explainer operation is unavailable.",
        ),
        _ => DomainError::new(
            ErrorKind::Unavailable,
            codes::EXPLAINER_SERVICE_UNAVAILABLE,
            "The Explainer service is unavailable.",
        ),
    }
}

#[cfg(test)]
mod tests {
    use sigo_types::error::{ErrorKind, codes};

    use super::check_caller_context;
    use sigo_inbox::TerminalReference;
    use sigo_inbox::{AgentContext, CallerPane};

    #[test]
    fn check_caller_context_denies_bot_and_unknown_callers_fail_closed() {
        let bot = check_caller_context(&AgentContext::Bot).expect_err("bot must be denied");
        assert_eq!(bot.kind, ErrorKind::PermissionDenied);
        assert_eq!(bot.code, codes::PERMISSION_DENIED);

        let unknown =
            check_caller_context(&AgentContext::Unknown).expect_err("unknown must fail closed");
        assert_eq!(unknown.kind, ErrorKind::FailedPrecondition);

        assert!(check_caller_context(&AgentContext::Ordinary).is_ok());
        assert!(
            check_caller_context(&AgentContext::Agent(CallerPane {
                terminal: TerminalReference::try_new(
                    "env-1".to_owned(),
                    "core-1".to_owned(),
                    "t1".to_owned(),
                )
                .unwrap(),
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
