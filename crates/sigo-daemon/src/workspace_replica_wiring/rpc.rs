//! Native Workspace Task start and the Runtime's private outbox handoff.
use std::sync::Arc;

use sigo_workspace_replica::{WorkCheck, WorkspaceReplicaManager};

pub(crate) struct WorkspaceWork(pub WorkspaceReplicaManager);

impl sigo_runtime_supervisor::WorkspaceWorkPort for WorkspaceWork {
    fn check(
        &self,
        request: sigo_protocol::runtime::v1::CheckWorkspaceWorkRequest,
    ) -> sigo_types::BoxFuture<
        '_,
        Result<sigo_protocol::runtime::v1::CheckWorkspaceWorkResponse, sigo_rpc::Trailer>,
    > {
        Box::pin(async move {
            let invalid = |_| {
                sigo_rpc::Trailer::error(
                    sigo_rpc::StatusCode::InvalidArgument,
                    sigo_types::error::codes::INVALID_REQUEST,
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
                .map_err(sigo_types::error::DomainError::from)?;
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
    ) -> sigo_types::BoxFuture<'_, Result<(), sigo_rpc::Trailer>> {
        Box::pin(async move {
            let invalid = || {
                sigo_rpc::Trailer::error(
                    sigo_rpc::StatusCode::InvalidArgument,
                    sigo_types::error::codes::INVALID_REQUEST,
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
                .map_err(sigo_types::error::DomainError::from)?;
            Ok(())
        })
    }
}

pub(crate) struct WorkspaceTasks {
    pub replica: WorkspaceReplicaManager,
    pub callers: Arc<crate::conversations_port::ConversationsPort>,
    pub runtime: sigo_runtime_supervisor::RuntimeSupervisor,
}

impl sigo_protocol::workspaces::v1::WorkspaceTaskService<crate::rpc_auth::DaemonAuthorizer>
    for WorkspaceTasks
{
    async fn start_task(
        &self,
        caller: sigo_access::LocalOwnerCtx,
        request: sigo_protocol::workspaces::v1::StartTaskRequest,
    ) -> Result<sigo_protocol::workspaces::v1::StartTaskResponse, sigo_rpc::Trailer> {
        use sigo_explainers::NativeCallers;
        use sigo_protocol::runtime::v1::StartWorkspaceTaskRequest;
        use sigo_rpc::Trailer;
        use sigo_types::error::{DomainError, ErrorKind, codes};

        if caller.peer().origin != sigo_types::peer::PeerOrigin::UnixSocket {
            return Err(Trailer::error(
                sigo_rpc::StatusCode::PermissionDenied,
                codes::PERMISSION_DENIED,
                "Start the Task from a local agent terminal.",
            ));
        }
        let invalid = || {
            Trailer::error(
                sigo_rpc::StatusCode::InvalidArgument,
                codes::INVALID_REQUEST,
                "Choose a Workspace Task with sigo task list.",
            )
        };
        let (identity, _) = self.callers.caller_context(caller.peer()).await;
        let (Some(service), Some(account), Some(environment)) = (
            identity.service_origin,
            identity.account_id,
            identity.environment_id,
        ) else {
            return Err(DomainError::new(
                ErrorKind::FailedPrecondition,
                codes::ACCOUNT_MISMATCH,
                "This computer needs a linked Account.",
            )
            .with_detail("next", "Link this computer with sigo computer link.")
            .into());
        };
        let terminal = identity.terminal.ok_or_else(|| {
            DomainError::new(
                ErrorKind::FailedPrecondition,
                codes::TERMINAL_UNAVAILABLE,
                "This shell has no reported agent.",
            )
            .with_detail(
                "next",
                "Run sigo task start in an agent terminal or assign the Task to a Bot.",
            )
        })?;
        let conversation = identity.conversation.ok_or_else(|| {
            DomainError::new(
                ErrorKind::FailedPrecondition,
                codes::TERMINAL_UNAVAILABLE,
                "Sigo could not identify this agent's conversation.",
            )
            .with_detail(
                "next",
                "Open a new agent conversation and run sigo task start again.",
            )
        })?;
        let credential = request.credential.ok_or_else(invalid)?;
        if credential.service != service {
            return Err(invalid());
        }
        let workspace = request.workspace_id.parse().map_err(|_| invalid())?;
        let task = request.task_id.parse().map_err(|_| invalid())?;
        let (row, recovery_generation) = self
            .replica
            .work_task(&service, &credential.token, &account, &workspace, &task)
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
            .with_detail("next", "Wait for that computer to finish, then try again.")
            .into());
        }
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
                agent_name: sigo_conversations::agent_name(&conversation.agent)
                    .ok_or_else(invalid)?
                    .to_owned(),
                core_id: terminal.core_id.to_string(),
                terminal_id: terminal.terminal_id.to_string(),
                conversation_id: conversation.id.to_string(),
                active_work_id: row.work.map(|work| work.id.to_string()),
            })
            .await?;
        Ok(sigo_protocol::workspaces::v1::StartTaskResponse {
            title: started.title,
            description: started.description,
            report_token: started.report_token,
        })
    }
}
