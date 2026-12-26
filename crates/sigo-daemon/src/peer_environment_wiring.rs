//! Host daemon wiring and narrow Port adapters for `sigo-peer-environment` (ADR-0082 section 3).

use std::path::PathBuf;
use std::sync::Arc;

use sigo_channel::session::MuxStream;
use sigo_protocol::environment::v1::WaitTargetAgentResponse;
use sigo_records::records::ControlHolder;
use sigo_rpc::{ResponseSink, RpcContext, Trailer};
use sigo_terminal_streams::{ControllerId, RecordsCaller};
use sigo_types::BoxFuture;
use sigo_types::id::DeviceId;
use sigo_types::peer::PeerCredentials;
use sigo_types::time::UnixMs;
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

use crate::streams::TerminalStreamManager;
use sigo_access::AccessManager;
use sigo_inbox::AgentProjectionManager;
use sigo_inbox::{
    ApprovalExecutionOutcome as OperationExecutionOutcome, InboxRequest, OperationAdmissionError,
    OperationApprovalFacts, OperationApprovals, TerminalReference,
};
use sigo_notifications::NotificationsManager;

/// Constructor-injected host dependencies of the PeerEnvironment adapters and pool.
pub(crate) struct PeerEnvironmentDeps {
    pub state_dir: PathBuf,
    pub app_version: String,
    pub features: Vec<String>,
    pub workbench_origin: String,
    pub access: AccessManager,
    pub streams: TerminalStreamManager,
    pub agents: AgentProjectionManager,
    pub operation_approvals: OperationApprovals,
    pub notifications: NotificationsManager,
    pub allow_remote_writes: bool,
}

impl PeerEnvironmentDeps {
    pub(crate) async fn environment_id(&self) -> String {
        match crate::relay_link::read_environment_snapshot(&self.state_dir)
            .await
            .ok()
            .flatten()
            .map(|snapshot| snapshot.environment_id)
            .filter(|id| !id.is_empty())
        {
            Some(id) => id,
            None => self.streams.local_environment_id().await,
        }
    }
}

/// Host daemon adapter for Environment identity and Account link reads.
pub(crate) struct DaemonPeerIdentityPort {
    state: Arc<PeerEnvironmentDeps>,
}

impl sigo_peer_environment::PeerIdentityPort for DaemonPeerIdentityPort {
    fn linked_environment(
        &self,
    ) -> BoxFuture<'_, Option<sigo_peer_environment::LinkedEnvironment>> {
        Box::pin(async move {
            let snapshot = crate::relay_link::read_environment_snapshot(&self.state.state_dir)
                .await
                .ok()
                .flatten()?;
            Some(sigo_peer_environment::LinkedEnvironment {
                environment_id: snapshot.environment_id.parse().ok()?,
                service_origin: snapshot.service_origin,
                account_id: snapshot.account_id.parse().ok()?,
                linked_at: UnixMs(snapshot.linked_at),
                unlinked_at: snapshot.ended.map(|ended| UnixMs(ended.at)),
                identity_pkcs8: snapshot.identity_pkcs8,
            })
        })
    }

    fn environment_public_key_b64u(&self) -> BoxFuture<'_, Option<String>> {
        Box::pin(async move { self.state.access.environment_public_key_b64u().await })
    }

    fn local_environment_id(&self) -> BoxFuture<'_, String> {
        Box::pin(async move { self.state.environment_id().await })
    }
}

/// Host daemon adapter from Inbox Operation Approvals to the peer approval gate port.
#[derive(Clone)]
pub(crate) struct DaemonApprovalGatePort {
    approvals: OperationApprovals,
}

impl sigo_peer_environment::ApprovalGatePort for DaemonApprovalGatePort {
    fn admit(
        &self,
        caller_identity: Arc<dyn std::any::Any + Send + Sync>,
        facts: sigo_peer_environment::ApprovalFacts,
        immediate: Box<
            dyn FnOnce() -> BoxFuture<'static, sigo_peer_environment::ApprovalResponse>
                + Send
                + 'static,
        >,
        deferred: Box<
            dyn FnOnce() -> BoxFuture<'static, sigo_peer_environment::ApprovalExecutionOutcome>
                + Send
                + 'static,
        >,
    ) -> BoxFuture<
        'static,
        Result<
            sigo_peer_environment::ApprovalResponse,
            sigo_peer_environment::ApprovalAdmissionError,
        >,
    > {
        let peer = caller_identity.downcast::<PeerCredentials>().map_or_else(
            |_| PeerCredentials::non_owner(),
            |peer| peer.as_ref().clone(),
        );
        let approvals = self.approvals.clone();
        Box::pin(async move {
            let result = approvals
                .admit(
                    &peer,
                    OperationApprovalFacts {
                        action: facts.action,
                        target: facts.target,
                    },
                    move || async move { immediate().await },
                    move || async move {
                        match deferred().await {
                            sigo_peer_environment::ApprovalExecutionOutcome::Succeeded => {
                                OperationExecutionOutcome::Succeeded
                            }
                            sigo_peer_environment::ApprovalExecutionOutcome::Unavailable => {
                                OperationExecutionOutcome::Unavailable
                            }
                            sigo_peer_environment::ApprovalExecutionOutcome::OutcomeUnknown => {
                                OperationExecutionOutcome::OutcomeUnknown
                            }
                        }
                    },
                )
                .await;
            match result {
                Ok(response) => Ok(response),
                Err(err) => Err(match err {
                    OperationAdmissionError::ApprovalRequired { request_id } => {
                        sigo_peer_environment::ApprovalAdmissionError::ApprovalRequired {
                            request_id,
                        }
                    }
                    OperationAdmissionError::CallerIdentityUnavailable => {
                        sigo_peer_environment::ApprovalAdmissionError::CallerIdentityUnavailable
                    }
                    OperationAdmissionError::ApprovalUnavailable => {
                        sigo_peer_environment::ApprovalAdmissionError::ApprovalUnavailable
                    }
                }),
            }
        })
    }
}

/// Host daemon adapter bridging target-side local workbench, agents, terminals, and records.
pub(crate) struct DaemonLocalStreamBridgePort {
    state: Arc<PeerEnvironmentDeps>,
}

impl sigo_peer_environment::LocalStreamBridgePort for DaemonLocalStreamBridgePort {
    fn get_catalog(&self) -> BoxFuture<'static, sigo_protocol::terminals::v1::EnvironmentCatalog> {
        let state = Arc::clone(&self.state);
        Box::pin(async move {
            crate::workbench::handle_get_catalog_for_caller(&state.streams, false).await
        })
    }

    fn read_screen(
        &self,
        request: sigo_protocol::terminals::v1::ReadScreenRequest,
    ) -> BoxFuture<'static, Result<sigo_protocol::terminals::v1::ReadScreenResponse, Trailer>> {
        let state = Arc::clone(&self.state);
        Box::pin(async move { crate::workbench::handle_read_screen(&state.streams, request).await })
    }

    fn list_agents(&self) -> BoxFuture<'static, sigo_protocol::terminals::v1::ListAgentsResponse> {
        let state = Arc::clone(&self.state);
        Box::pin(async move { state.agents.list_agents().await })
    }

    fn wait_agent(
        &self,
        request: sigo_protocol::terminals::v1::WaitAgentRequest,
        responses: ResponseSink<WaitTargetAgentResponse>,
        ctx: RpcContext,
    ) -> BoxFuture<'static, Result<(), Trailer>> {
        let state = Arc::clone(&self.state);
        Box::pin(async move {
            state
                .agents
                .wait_agent_mapped(request, responses, &ctx, |resp| WaitTargetAgentResponse {
                    kind: resp.kind,
                    entry: resp.entry,
                    error_code: resp.error_code,
                })
                .await
        })
    }

    fn reply_agent(
        &self,
        device_id: String,
        request: sigo_protocol::terminals::v1::ReplyAgentRequest,
    ) -> BoxFuture<'static, sigo_protocol::terminals::v1::ReplyAgentResponse> {
        let state = Arc::clone(&self.state);
        Box::pin(async move {
            let inbox_request = request.request.as_ref().and_then(|r| {
                let pref = r.reference.as_ref()?;
                Some(InboxRequest {
                    reference: TerminalReference::try_new(
                        pref.environment_id.clone(),
                        pref.core_id.clone(),
                        pref.terminal_id.clone(),
                    )?,
                    created_at: r.created_at,
                    turn: r.turn,
                    blocked_at: r.blocked_at,
                })
            });
            let replied = state.agents.reply_agent(request).await;
            if replied.status == "sent"
                && let Some(answered) = inbox_request.as_ref()
                && let Ok(device_id) = DeviceId::try_from(device_id.clone())
            {
                state.notifications.record_replied(&device_id, answered);
            }
            replied
        })
    }

    fn stop_agent(
        &self,
        request: sigo_protocol::terminals::v1::StopAgentRequest,
    ) -> BoxFuture<'static, sigo_protocol::terminals::v1::StopAgentResponse> {
        let state = Arc::clone(&self.state);
        Box::pin(async move { state.agents.stop_agent(request).await })
    }

    fn send_input(
        &self,
        request: sigo_protocol::terminals::v1::SendInputRequest,
    ) -> BoxFuture<'static, sigo_protocol::terminals::v1::SendInputResponse> {
        let state = Arc::clone(&self.state);
        Box::pin(async move { state.streams.send_input(request).await })
    }

    fn exec_program(
        &self,
        request: sigo_protocol::terminals::v1::ExecProgramRequest,
    ) -> BoxFuture<'static, sigo_protocol::terminals::v1::ExecProgramResponse> {
        let state = Arc::clone(&self.state);
        Box::pin(async move { state.streams.exec_program(request).await })
    }

    fn target_terminal_records(
        &self,
        stream: Arc<MuxStream>,
        device_id: Option<String>,
        ctx: RpcContext,
    ) -> BoxFuture<'static, ()> {
        let state = Arc::clone(&self.state);
        Box::pin(async move {
            let device = device_id
                .as_deref()
                .and_then(|raw| raw.parse::<DeviceId>().ok())
                .map(|device_id| {
                    let enrollment = state
                        .access
                        .device_enrollment(&device_id)
                        .flatten()
                        .map_or(0, |time| time.0);
                    (device_id, enrollment)
                });
            let caller = RecordsCaller {
                holder: ControlHolder::Computer,
                resume_scope: device.as_ref().map_or_else(
                    || "local".to_owned(),
                    |(device_id, enrollment)| format!("device:{device_id}:{enrollment}"),
                ),
                controller: device.map(|(device_id, enrollment)| ControllerId::Device {
                    device_id: device_id.to_string(),
                    enrollment,
                }),
                allow_control: state.allow_remote_writes,
            };
            state
                .streams
                .handle_records_stream_scoped_with_control(stream, caller, ctx)
                .await;
        })
    }
}

/// Constructs the daemon-owned PeerEnvironment services and pool.
pub(crate) fn new_peer_environment(
    state: &Arc<PeerEnvironmentDeps>,
    tasks: TaskTracker,
    shutdown: CancellationToken,
) -> (
    sigo_peer_environment::PeerEnvironmentPool,
    sigo_peer_environment::PeerEnvironmentRpc,
    sigo_peer_environment::PeerEnvironmentTargetRpc,
) {
    let config = sigo_peer_environment::Config::new(state.state_dir.clone(), tasks)
        .with_app_version(state.app_version.clone())
        .with_features(state.features.clone())
        .with_workbench_origin(state.workbench_origin.clone())
        .with_allow_remote_writes(state.allow_remote_writes)
        .with_shutdown(shutdown);
    let identity: Arc<dyn sigo_peer_environment::PeerIdentityPort> =
        Arc::new(DaemonPeerIdentityPort {
            state: Arc::clone(state),
        });
    let target_identity: Arc<dyn sigo_peer_environment::PeerIdentityPort> =
        Arc::new(DaemonPeerIdentityPort {
            state: Arc::clone(state),
        });
    let approval: Arc<dyn sigo_peer_environment::ApprovalGatePort> =
        Arc::new(DaemonApprovalGatePort {
            approvals: state.operation_approvals.clone(),
        });
    let bridge: Arc<dyn sigo_peer_environment::LocalStreamBridgePort> =
        Arc::new(DaemonLocalStreamBridgePort {
            state: Arc::clone(state),
        });
    let pool = sigo_peer_environment::PeerEnvironmentPool::start(&config, Arc::clone(&identity));
    let rpc = sigo_peer_environment::PeerEnvironmentRpc::new(
        config.clone(),
        pool.clone(),
        identity,
        approval,
    );
    let target =
        sigo_peer_environment::PeerEnvironmentTargetRpc::new(config, target_identity, bridge);
    (pool, rpc, target)
}
