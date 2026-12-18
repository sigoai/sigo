//! The RPC router of the Host daemon. One instance serves the Unix socket, the loopback workbench,
//! and every Relay channel (ADR-0081 section 2).

use std::sync::Arc;

use sigo_access::{DeviceAccess, OwnerAccess, SessionCaller};
use sigo_channel::session::MuxStream;
use sigo_protocol::access::v1::{DeviceAccessServiceServer, OwnerAccessServiceServer};
use sigo_protocol::bots::v1::LivePreviewServiceServer;
use sigo_protocol::conversations::v1::{ConversationsServiceServer, NativeExplainerServiceServer};
use sigo_protocol::environment::v1::{
    CoreManagementServiceServer, EnvironmentServiceServer, EnvironmentStreamServiceServer,
    PeerEnvironmentServiceServer, PeerEnvironmentTargetServiceServer,
};
use sigo_protocol::explainers::v1::{ExplainerPublicationServiceServer, ExplainerServiceServer};
use sigo_protocol::files::v1::{FilesServiceServer, SourceComparisonServiceServer};
use sigo_protocol::layout::v1::LayoutServiceServer;
use sigo_protocol::notifications::v1::NotificationsServiceServer;
use sigo_protocol::terminals::v1::{
    AgentServiceServer, InboxServiceServer, TerminalDirectoryServiceServer, TerminalServiceServer,
    WorkbenchServiceServer, WorktreeServiceServer,
};
use sigo_protocol::workspaces::v1::WorkspaceReplicaServiceServer;
use sigo_protocol::{
    METHOD_PEER_ENVIRONMENT_ATTACH, METHOD_PEER_ENVIRONMENT_TARGET_TERMINAL_RECORDS,
    METHOD_TERMINAL_RECORDS, is_runtime_method,
};
use sigo_records::records::ControlHolder;
use sigo_rpc::{AuthPolicy, RpcRouter, decode_open_header, encode_trailer_frame};
use tokio_util::sync::CancellationToken;

use crate::access_ports::OperationApprovalGate;
use crate::conversations_port::ConversationsPort;
use crate::core_manage::CoreManagement;
use crate::environment_service::{Environment, EnvironmentStream};
use crate::explainer_follow_ups::ExplainerFollowUps;
use crate::explainer_native::NativeExplainer;
use crate::explainer_outbox::ExplainerPublicationRpc;
use crate::live_preview::LivePreview;

use crate::peer::PeerCredentials;
use crate::peer_environment_wiring::new_peer_environment;
use crate::rpc_auth::DaemonAuthorizer;
use crate::rpc_server::DaemonRpcState;
use crate::source_comparison_rpc::SourceComparison;
use crate::workbench::Workbench;
use sigo_notifications::NotificationsRpcService;
use sigo_peer_environment::{PeerEnvironmentPool, PeerEnvironmentRpc, PeerEnvironmentTargetRpc};
use sigo_workbench::LayoutRpcService;
use sigo_workbench::TerminalDirectoryRpcService;
use sigo_workbench::WorktreeRpcService;
use tokio_util::task::TaskTracker;

/// Daemon state together with the services that run on it. Build it once at startup.
pub struct DaemonRouter {
    state: Arc<DaemonRpcState>,
    services: RpcRouter<DaemonAuthorizer>,
    peer_environment_pool: PeerEnvironmentPool,
}

impl DaemonRouter {
    pub fn new(state: Arc<DaemonRpcState>) -> Arc<Self> {
        Self::with_tasks(state, TaskTracker::new(), CancellationToken::new())
    }

    /// Builds a router whose PeerEnvironment pool runs inside the daemon task tracker.
    pub fn with_tasks(
        state: Arc<DaemonRpcState>,
        tasks: TaskTracker,
        shutdown: CancellationToken,
    ) -> Arc<Self> {
        let (pool, peer_environment, peer_environment_target) =
            new_peer_environment(&state, tasks, shutdown);
        let services = Self::services(&state, &peer_environment, &peer_environment_target);
        Arc::new(Self {
            state,
            services,
            peer_environment_pool: pool,
        })
    }

    /// A router that also serves `service`.
    #[cfg(test)]
    pub(crate) fn new_with(
        state: Arc<DaemonRpcState>,
        service: impl sigo_rpc::ServiceDispatcher<DaemonAuthorizer>,
    ) -> Arc<Self> {
        let (pool, peer_environment, peer_environment_target) =
            new_peer_environment(&state, TaskTracker::new(), CancellationToken::new());
        let services = Self::services(&state, &peer_environment, &peer_environment_target)
            .with_service(service);
        Arc::new(Self {
            state,
            services,
            peer_environment_pool: pool,
        })
    }

    /// Closes cached outbound peer sessions and waits for the pool actor to finish.
    pub async fn close_peer_environment(&self) {
        self.peer_environment_pool.close().await;
    }

    fn services(
        state: &Arc<DaemonRpcState>,
        peer_environment: &PeerEnvironmentRpc,
        peer_environment_target: &PeerEnvironmentTargetRpc,
    ) -> RpcRouter<DaemonAuthorizer> {
        let conversations_port = Arc::new(ConversationsPort::new(state));
        let authorizer = DaemonAuthorizer::new(state.access.clone(), state.allow_remote_writes);
        let conversations_terminal: Arc<dyn sigo_conversations::TerminalInputPort> =
            conversations_port.clone();
        let conversations_inbox: Arc<dyn sigo_conversations::InboxSeenPort> =
            conversations_port.clone();
        let conversations_access: Arc<dyn sigo_conversations::ConversationAccessPort> =
            conversations_port.clone();
        let conversations_context: Arc<dyn sigo_conversations::CallerContextPort> =
            conversations_port.clone();
        let mut router = RpcRouter::new(authorizer)
            .with_service(EnvironmentServiceServer::new(Environment::new(Arc::clone(
                state,
            ))))
            .with_service(EnvironmentStreamServiceServer::new(EnvironmentStream::new(
                Arc::clone(state),
            )))
            .with_service(CoreManagementServiceServer::new(CoreManagement::new(
                Arc::clone(state),
            )))
            .with_service(DeviceAccessServiceServer::new(DeviceAccess::new(
                state.access.clone(),
            )))
            .with_service(OwnerAccessServiceServer::new(OwnerAccess::new(
                state.access.clone(),
                Arc::new(OperationApprovalGate::new(
                    state.operation_approvals.clone(),
                )),
            )))
            .with_service(ConversationsServiceServer::new(
                sigo_conversations::Conversations::new(
                    conversations_port.config(),
                    conversations_terminal,
                    conversations_inbox,
                    conversations_access,
                    conversations_context,
                ),
            ))
            .with_service(FilesServiceServer::new(sigo_files::FilesRpc::new(
                state.files.clone(),
            )))
            .with_service(SourceComparisonServiceServer::new(SourceComparison::new(
                Arc::clone(state),
            )))
            .with_service(ExplainerPublicationServiceServer::new(
                ExplainerPublicationRpc::new(Arc::clone(state)),
            ))
            .with_service(NativeExplainerServiceServer::new(NativeExplainer::new(
                Arc::clone(state),
            )))
            .with_service(ExplainerServiceServer::new(ExplainerFollowUps::new(
                Arc::clone(state),
            )))
            .with_service(PeerEnvironmentServiceServer::new(peer_environment.clone()))
            .with_service(PeerEnvironmentTargetServiceServer::new(
                peer_environment_target.clone(),
            ))
            .with_service(WorkspaceReplicaServiceServer::new(
                sigo_workspace_replica::WorkspaceReplicaRpc::new(state.workspace_replica.clone()),
            ))
            .with_service(TerminalServiceServer::new(
                sigo_terminal_streams::TerminalRpcService::new(
                    state.streams.stream_handle(),
                    Arc::new(crate::streams::DaemonTerminalApprovalPort::new(
                        state.operation_approvals.clone(),
                        state.allow_remote_writes,
                    )),
                ),
            ))
            .with_service(AgentServiceServer::new(
                crate::inbox_wiring::agent_rpc_service(
                    state.agents.clone(),
                    state.operation_approvals.clone(),
                    state.allow_remote_writes,
                ),
            ))
            .with_service(WorkbenchServiceServer::new(Workbench::new(Arc::clone(
                state,
            ))))
            .with_service(InboxServiceServer::new(sigo_inbox::InboxRpcService::new(
                state.inbox.clone(),
            )))
            .with_service(NotificationsServiceServer::new(
                NotificationsRpcService::new(state.notifications.clone()),
            ))
            .with_service(TerminalDirectoryServiceServer::new(
                TerminalDirectoryRpcService::new(state.terminal_directory.clone()),
            ))
            .with_service(LayoutServiceServer::new(LayoutRpcService::new(
                state.layout.clone(),
            )))
            .with_service(WorktreeServiceServer::new(WorktreeRpcService::new(
                state.worktree.clone(),
            )))
            .with_service(LivePreviewServiceServer::new(LivePreview::new(Arc::clone(
                state,
            ))));
        Self::register_raw_streams(
            &mut router,
            state,
            peer_environment,
            peer_environment_target,
        );
        router
    }

    fn register_raw_streams(
        router: &mut RpcRouter<DaemonAuthorizer>,
        state: &Arc<DaemonRpcState>,
        peer_environment: &PeerEnvironmentRpc,
        peer_environment_target: &PeerEnvironmentTargetRpc,
    ) {
        let records_state = Arc::clone(state);
        router.register_raw_stream(
            METHOD_TERMINAL_RECORDS,
            AuthPolicy::Workbench,
            move |stream, caller, ctx| {
                let state = Arc::clone(&records_state);
                let caller = caller.clone();
                async move {
                    let (holder, resume_scope) = match &caller {
                        SessionCaller::Local(_) => (ControlHolder::Computer, "local".to_owned()),
                        SessionCaller::Relay(relay) => {
                            let enrollment = state
                                .access
                                .device_enrollment(&relay.device_id)
                                .flatten()
                                .map(|time| time.0)
                                .unwrap_or(0);
                            let device_name = state
                                .access
                                .list_trusted_devices()
                                .into_iter()
                                .find(|d| d.id == relay.device_id)
                                .and_then(|d| d.name);
                            (
                                ControlHolder::Device { name: device_name },
                                format!("device:{}:{enrollment}", relay.device_id),
                            )
                        }
                    };
                    state
                        .streams
                        .handle_records_stream_scoped_with_control(
                            stream,
                            holder,
                            resume_scope,
                            ctx,
                            true,
                        )
                        .await;
                }
            },
        );

        let attach_rpc = peer_environment.clone();
        router.register_raw_stream(
            METHOD_PEER_ENVIRONMENT_ATTACH,
            AuthPolicy::LocalOwner,
            move |stream, caller, ctx| {
                let rpc = attach_rpc.clone();
                let peer = match caller {
                    SessionCaller::Local(peer) => peer.clone(),
                    SessionCaller::Relay(_) => PeerCredentials::non_owner(),
                };
                async move {
                    rpc.handle_attach_stream(stream, Arc::new(peer), ctx).await;
                }
            },
        );

        let target_rpc = peer_environment_target.clone();
        router.register_raw_stream(
            METHOD_PEER_ENVIRONMENT_TARGET_TERMINAL_RECORDS,
            AuthPolicy::TrustedRelayDevice,
            move |stream, caller, ctx| {
                let rpc = target_rpc.clone();
                let device_id = match caller {
                    SessionCaller::Relay(relay) => Some(relay.device_id.as_str().to_owned()),
                    SessionCaller::Local(_) => None,
                };
                async move {
                    rpc.handle_target_terminal_records(stream, device_id, ctx)
                        .await;
                }
            },
        );
    }

    pub fn state(&self) -> &Arc<DaemonRpcState> {
        &self.state
    }

    /// Serves one incoming client-opened RPC or raw stream on the global router.
    pub async fn dispatch_stream(&self, stream: MuxStream, caller: &SessionCaller) {
        self.dispatch_stream_with_token(stream, caller, &CancellationToken::new())
            .await;
    }

    /// Serves one incoming client-opened RPC or raw stream with its per-call cancellation token
    /// derived from `session_token` (`session_token -> rpc_call_token`).
    pub async fn dispatch_stream_with_token(
        &self,
        stream: MuxStream,
        caller: &SessionCaller,
        session_token: &CancellationToken,
    ) {
        if let Ok(hdr) = decode_open_header(&stream.options().metadata)
            && is_runtime_method(&hdr.method)
        {
            if let Err(rejection) = self.services.authorizer().check_workbench(caller) {
                if !stream.is_cancelled() {
                    let _ = stream.send(encode_trailer_frame(&rejection)).await;
                    stream.close();
                }
                tokio::select! {
                    biased;
                    () = session_token.cancelled() => {
                        stream.reset();
                    }
                    () = async {
                        while let Ok(Some(_)) = stream.recv().await {}
                    } => {}
                }
                return;
            }
            self.state
                .runtime
                .forward_rpc_stream_with_token(
                    stream,
                    hdr,
                    caller.kind(),
                    session_token.child_token(),
                )
                .await;
            return;
        }
        self.services
            .dispatch_stream_with_token(stream, caller, session_token)
            .await;
    }
}
