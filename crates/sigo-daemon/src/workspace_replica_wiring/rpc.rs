//! Native Workspace Task start and the Runtime's private outbox handoff.
use std::sync::Arc;

use sigo_conversations::ChatTerminal;
use sigo_environment_store::EnvironmentStore;
use sigo_explainers::NativeCallers;
use sigo_inbox::{AgentContext, CallerPane};
use sigo_protocol::runtime::v1::StartWorkspaceTaskRequest;
use sigo_rpc::Trailer;
use sigo_types::error::{DomainError, ErrorKind, codes};
use sigo_types::id::EnvironmentId;
use sigo_types::peer::PeerCredentials;
use sigo_workspace_replica::{WorkCheck, WorkspaceReplicaManager};

/// The limit of a name that a Task write records (ADR-0077).
const MAX_AGENT_NAME_CHARS: usize = 100;

pub(crate) struct WorkspaceWork(pub WorkspaceReplicaManager);

impl sigo_runtime_supervisor::WorkspaceWorkPort for WorkspaceWork {
    fn check(
        &self,
        request: sigo_protocol::runtime::v1::CheckWorkspaceWorkRequest,
    ) -> sigo_types::BoxFuture<
        '_,
        Result<sigo_protocol::runtime::v1::CheckWorkspaceWorkResponse, Trailer>,
    > {
        Box::pin(async move {
            let invalid = |_| {
                Trailer::error(
                    sigo_rpc::StatusCode::InvalidArgument,
                    codes::INVALID_REQUEST,
                    "Invalid Workspace work identity.",
                )
            };
            let status = self
                .0
                .check_work(
                    &request.service,
                    &request.account_id.parse().map_err(invalid)?,
                    &request.workspace_id.parse().map_err(invalid)?,
                    &request.task_id.parse().map_err(invalid)?,
                    &request.work_id.parse().map_err(invalid)?,
                )
                .await
                .map_err(DomainError::from)?;
            let (start_accepted, cancellation_reason) = match status {
                WorkCheck::Pending => (false, None),
                WorkCheck::Active => (true, None),
                WorkCheck::Rejected(reason) => (false, Some(reason)),
                WorkCheck::Ended(reason) => (true, Some(reason)),
            };
            Ok(sigo_protocol::runtime::v1::CheckWorkspaceWorkResponse {
                start_accepted,
                cancellation_reason,
            })
        })
    }

    fn queue(
        &self,
        request: sigo_protocol::runtime::v1::QueueWorkspaceWorkRequest,
    ) -> sigo_types::BoxFuture<'_, Result<(), Trailer>> {
        Box::pin(async move {
            let invalid = || {
                Trailer::error(
                    sigo_rpc::StatusCode::InvalidArgument,
                    codes::INVALID_REQUEST,
                    "Invalid Workspace work mutation.",
                )
            };
            let mutation = sigo_workspace_replica::ReplicaMutation {
                mutation_id: request.mutation_id.parse().map_err(|_| invalid())?,
                mutation_type: request.mutation_type,
                payload: serde_json::from_str(&request.payload_json).map_err(|_| invalid())?,
            };
            self.0
                .queue_work(
                    &request.service,
                    &request.account_id.parse().map_err(|_| invalid())?,
                    &request.workspace_id.parse().map_err(|_| invalid())?,
                    mutation,
                    request.recovery_generation,
                    request.first_attempt_at,
                )
                .await
                .map_err(DomainError::from)?;
            Ok(())
        })
    }
}

pub(crate) struct WorkspaceTasks {
    pub replica: WorkspaceReplicaManager,
    pub callers: Arc<crate::conversations_port::ConversationsPort>,
    pub runtime: sigo_runtime_supervisor::RuntimeSupervisor,
}

#[derive(Default)]
struct AgentTerminal {
    core: String,
    address: String,
    conversation: String,
}

/// The agent that asks for a Task. The name is what people read, and proves nothing.
struct CallingAgent {
    name: String,
    /// `None` when Sigo cannot follow it in a terminal.
    terminal: Option<AgentTerminal>,
}

/// What the reviewer asked for, for the agent that goes on.
fn requested_changes(
    delivery: sigo_workspace_replica::TaskDelivery,
) -> Option<sigo_protocol::workspaces::v1::RequestedChangesEntry> {
    let sigo_workspace_replica::TaskDeliveryDecision::ChangesRequested { name, feedback, .. } =
        delivery.decision?
    else {
        return None;
    };
    Some(sigo_protocol::workspaces::v1::RequestedChangesEntry {
        revision: i64::from(delivery.revision),
        by_name: name,
        feedback,
    })
}

impl WorkspaceTasks {
    /// Finds the agent behind `peer`. `says` is how it names itself, which counts only where Sigo
    /// does not see an agent.
    async fn calling_agent(
        &self,
        peer: &PeerCredentials,
        environment: &EnvironmentId,
        says: Option<&str>,
    ) -> Result<CallingAgent, DomainError> {
        let refused = |message: &str, next: &str| {
            DomainError::new(
                ErrorKind::FailedPrecondition,
                codes::TERMINAL_UNAVAILABLE,
                message,
            )
            .with_detail("next", next)
        };
        let seen = match self.callers.classify(peer, environment).await {
            AgentContext::Agent(pane) => {
                if let Some(agent) = self.agent_in(&pane).await {
                    return Ok(agent);
                }
                pane.agent
                    .map(|app| sigo_conversations::agent_name(&app).map_or(app, ToOwned::to_owned))
            }
            AgentContext::Ordinary | AgentContext::NoCore => None,
            AgentContext::Bot => {
                return Err(refused(
                    "The agent of a Bot cannot take another Task.",
                    "Finish the work you have, and report it with its sigo attempt report command.",
                ));
            }
            AgentContext::Unknown => {
                let outside = crate::inbox_wiring::runs_outside_of_terminals(
                    peer,
                    &self.callers.streams,
                    environment,
                );
                if !outside.await {
                    return Err(refused(
                        "Sigo cannot tell which terminal this command runs in.",
                        "Run the same command again.",
                    ));
                }
                None
            }
        };
        let name = seen
            .as_deref()
            .or(says)
            .map(str::trim)
            .filter(|name| !name.is_empty())
            .ok_or_else(|| {
                DomainError::new(
                    ErrorKind::FailedPrecondition,
                    codes::CALLER_IDENTITY_UNAVAILABLE,
                    "This shell names no agent.",
                )
                .with_detail(
                    "next",
                    "If you are an agent, run the same command again with --via and your name, such \
                     as --via Codex. If you are a person, ask your agent to run it.",
                )
            })?;
        if name.chars().count() > MAX_AGENT_NAME_CHARS || name.contains(char::is_control) {
            return Err(refused(
                "The name of the agent is too long or has a line break.",
                "Run the same command again with --via and a short name, such as --via Codex.",
            ));
        }
        Ok(CallingAgent {
            name: name.to_owned(),
            terminal: None,
        })
    }

    /// The agent of `pane`, when Sigo can read its conversation.
    async fn agent_in(&self, pane: &CallerPane) -> Option<CallingAgent> {
        let at = &pane.terminal;
        let terminal = ChatTerminal {
            environment_id: at.environment_id.clone(),
            core_id: at.core_id.clone(),
            terminal_id: at.address.clone(),
        };
        let conversation = self.callers.caller_conversation(pane, &terminal).await?;
        Some(CallingAgent {
            name: sigo_conversations::agent_name(&conversation.agent)?.to_owned(),
            terminal: Some(AgentTerminal {
                core: terminal.core_id.to_string(),
                address: terminal.terminal_id.to_string(),
                conversation: conversation.id.to_string(),
            }),
        })
    }
}

impl sigo_protocol::workspaces::v1::WorkspaceTaskService<crate::rpc_auth::DaemonAuthorizer>
    for WorkspaceTasks
{
    async fn start_task(
        &self,
        caller: sigo_access::LocalOwnerCtx,
        request: sigo_protocol::workspaces::v1::StartTaskRequest,
    ) -> Result<sigo_protocol::workspaces::v1::StartTaskResponse, Trailer> {
        if caller.peer().origin != sigo_types::peer::PeerOrigin::UnixSocket {
            return Err(Trailer::error(
                sigo_rpc::StatusCode::PermissionDenied,
                codes::PERMISSION_DENIED,
                "Start the Task from an agent on this computer.",
            ));
        }
        let invalid = || {
            Trailer::error(
                sigo_rpc::StatusCode::InvalidArgument,
                codes::INVALID_REQUEST,
                "Choose a Workspace Task with sigo task list.",
            )
        };
        let link = EnvironmentStore::new(&self.callers.state_dir)
            .read_link_snapshot()
            .await
            .ok()
            .flatten()
            .filter(|link| link.ended.is_none())
            .ok_or_else(|| {
                DomainError::new(
                    ErrorKind::FailedPrecondition,
                    codes::ACCOUNT_MISMATCH,
                    "This computer needs a linked Account.",
                )
                .with_detail("next", "Link this computer with sigo computer link.")
            })?;
        let (service, account, environment) =
            (link.service_origin, link.account_id, link.environment_id);
        let agent = self
            .calling_agent(caller.peer(), &environment, request.agent_name.as_deref())
            .await?;
        let credential = request.credential.ok_or_else(invalid)?;
        if credential.service != service {
            return Err(invalid());
        }
        let workspace = request.workspace_id.parse().map_err(|_| invalid())?;
        let task = request.task_id.parse().map_err(|_| invalid())?;
        let sigo_workspace_replica::TaskToWork {
            task: row,
            recovery_generation,
            sent_back,
        } = self
            .replica
            .work_task(
                &credential.token,
                sigo_workspace_replica::WorkRequest {
                    service: &service,
                    account: &account,
                    workspace: &workspace,
                    task: &task,
                    environment: &environment,
                    take_over: request.take_over,
                },
            )
            .await?;
        if matches!(
            row.assignee,
            Some(sigo_workspace_replica::TaskAssignee::Bot { .. })
        ) {
            return Err(DomainError::new(
                ErrorKind::FailedPrecondition,
                codes::ACCOUNT_MISMATCH,
                "This Task is assigned to someone else.",
            )
            .with_detail("next", "Ask the Assignee to reassign it first.")
            .into());
        }
        if let Some(work) = &row.work
            && work.environment_id != environment
        {
            return Err(DomainError::new(
                ErrorKind::FailedPrecondition,
                codes::TERMINAL_UNAVAILABLE,
                format!(
                    "This Task is already being worked on {}.",
                    work.environment_name
                ),
            )
            .with_detail(
                "next",
                "Wait for that computer to finish. If the agent there is gone, a person can end its \
                 work on the page of the Task.",
            )
            .into());
        }
        let at = agent.terminal.unwrap_or_default();
        let started = self
            .runtime
            .start_workspace_task(StartWorkspaceTaskRequest {
                recovery_generation,
                service,
                account_id: account.to_string(),
                environment_id: environment.to_string(),
                workspace_id: workspace.to_string(),
                task_id: task.to_string(),
                title: row.title,
                description: row.description_markdown,
                agent_name: agent.name,
                directory: request.directory,
                core_id: at.core,
                terminal_id: at.address,
                conversation_id: at.conversation,
                take_over: request.take_over,
                active_work_id: row.work.map(|work| work.id.to_string()),
            })
            .await?;
        Ok(sigo_protocol::workspaces::v1::StartTaskResponse {
            title: started.title,
            description: started.description,
            report_token: started.report_token,
            checklist: started.checklist,
            changes: sent_back.and_then(requested_changes),
        })
    }
}
