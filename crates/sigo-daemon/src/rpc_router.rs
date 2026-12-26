//! The RPC router of the Host daemon. One instance serves the Unix socket, the loopback workbench,
//! and every Relay channel (ADR-0081 section 2).

use std::path::PathBuf;
use std::sync::{Arc, OnceLock};

use sigo_access::{DeviceAccess, OwnerAccess, SessionCaller};
use sigo_channel::session::MuxStream;
use sigo_conversations::Chats;
use sigo_protocol::access::v1::{DeviceAccessServiceServer, OwnerAccessServiceServer};
use sigo_protocol::bots::v1::LivePreviewServiceServer;
use sigo_protocol::chat::v1::ChatServiceServer;
use sigo_protocol::conversations::v1::{ConversationsServiceServer, NativeExplainerServiceServer};
use sigo_protocol::environment::v1::{
    CoreManagementServiceServer, EnvironmentServiceServer, EnvironmentStreamServiceServer,
    PeerEnvironmentServiceServer, PeerEnvironmentTargetServiceServer,
};
use sigo_protocol::explainers::v1::{ExplainerPublicationServiceServer, ExplainerServiceServer};
use sigo_protocol::files::v1::{FilesServiceServer, SourceComparisonServiceServer};
use sigo_protocol::layout::v1::LayoutServiceServer;
use sigo_protocol::notifications::v1::NotificationsServiceServer;
use sigo_protocol::runtime::v1::AttemptTerminalServiceServer;
use sigo_protocol::terminals::v1::{
    AgentServiceServer, InboxServiceServer, TerminalDirectoryServiceServer, TerminalServiceServer,
    WorkbenchServiceServer, WorktreeServiceServer,
};
use sigo_protocol::workspaces::v1::WorkspaceReplicaServiceServer;
use sigo_protocol::{
    METHOD_PEER_ENVIRONMENT_ATTACH, METHOD_PEER_ENVIRONMENT_TARGET_TERMINAL_RECORDS,
    METHOD_TERMINAL_RECORDS, is_person_only_runtime_method, is_runtime_method,
};
use sigo_records::records::ControlHolder;
use sigo_rpc::{
    AuthPolicy, RpcRouter, StatusCode, Trailer, decode_open_header, encode_trailer_frame,
};
use sigo_terminal_streams::{ControllerId, RecordsCaller};
use tokio_util::sync::CancellationToken;

use crate::access_ports::OperationApprovalGate;
use crate::attempt_terminals::AttemptTerminals;
use crate::conversations_port::ConversationsPort;
use crate::core_manage::CoreManagement;
use crate::core_manage::CoreManagementDeps;
use crate::drain::AdmissionGate;
use crate::environment_service::EnvironmentDeps;
use crate::environment_service::{Environment, EnvironmentStream};
use crate::explainer_follow_ups::ExplainerDeps;
use crate::explainer_follow_ups::ExplainerFollowUps;
use crate::explainer_native::NativeExplainer;
use crate::explainer_outbox::ExplainerOutbox;
use crate::explainer_outbox::ExplainerPublicationRpc;
use crate::live_preview::{LivePreview, LivePreviewDeps};

use crate::peer::PeerCredentials;
use crate::peer_environment_wiring::{PeerEnvironmentDeps, new_peer_environment};
use crate::relay_link::RelayState;
use crate::rpc_auth::DaemonAuthorizer;
use crate::rpc_server::{HostRuntime, RestartRequest};
use crate::runtime_supervisor::RuntimeSupervisor;
use crate::source_comparison_rpc::SourceComparison;
use crate::streams::TerminalStreamManager;
use crate::workbench::Workbench;
use sigo_access::AccessManager;
use sigo_files::FilesManager;
use sigo_host_core::SupervisionRegistry;
use sigo_inbox::{
    AgentContext, AgentProjectionManager, InboxService, OperationAdmissionError, OperationApprovals,
};
use sigo_notifications::{NotificationsManager, NotificationsRpcService};
use sigo_peer_environment::{PeerEnvironmentPool, PeerEnvironmentRpc, PeerEnvironmentTargetRpc};
use sigo_workbench::{
    LayoutManager, LayoutRpcService, TerminalDirectoryManager, TerminalDirectoryRpcService,
    WorktreeManager, WorktreeRpcService,
};
use sigo_workspace_replica::WorkspaceReplicaManager;
use tokio_util::task::TaskTracker;

/// Composition-root input for [`DaemonRouter::new`]. It is only read while wiring the global
/// router, loopback gateway, and Relay transport layers; handlers receive narrow deps instead.
pub(crate) struct DaemonWiring {
    pub state_dir: PathBuf,
    pub app_version: String,
    pub host: String,
    pub pid: u64,
    pub started_at_ms: i64,
    pub protocol_versions: &'static [u32],
    pub features: Vec<String>,
    pub workbench_origin: String,
    pub relay_state: RelayState,
    pub supervision: SupervisionRegistry,
    pub access: AccessManager,
    pub files: FilesManager,
    pub streams: TerminalStreamManager,
    pub agents: AgentProjectionManager,
    pub inbox: InboxService,
    pub operation_approvals: OperationApprovals,
    pub notifications: NotificationsManager,
    pub layout: LayoutManager,
    pub terminal_directory: TerminalDirectoryManager,
    pub worktree: WorktreeManager,
    pub workspace_replica: WorkspaceReplicaManager,
    pub runtime: RuntimeSupervisor,
    pub restart_tx: Option<tokio::sync::mpsc::UnboundedSender<RestartRequest>>,
    pub allow_remote_writes: bool,
    pub claude_home: PathBuf,
    pub explainer_outbox: Arc<OnceLock<ExplainerOutbox>>,
    pub follow_ups_wake: Arc<tokio::sync::Notify>,
}

impl DaemonWiring {
    pub(crate) fn explainer_deps(&self) -> Arc<ExplainerDeps> {
        Arc::new(ExplainerDeps {
            state_dir: self.state_dir.clone(),
            access: self.access.clone(),
            streams: self.streams.clone(),
            inbox: self.inbox.clone(),
            operation_approvals: self.operation_approvals.clone(),
            files: self.files.clone(),
            claude_home: self.claude_home.clone(),
            allow_remote_writes: self.allow_remote_writes,
            explainer_outbox: Arc::clone(&self.explainer_outbox),
            follow_ups_wake: Arc::clone(&self.follow_ups_wake),
            link_changes: self.relay_state.link_generation(),
        })
    }

    pub(crate) fn host_runtime(&self) -> HostRuntime {
        HostRuntime {
            state_dir: self.state_dir.clone(),
            relay_state: self.relay_state.clone(),
            supervision: self.supervision.clone(),
            access: self.access.clone(),
            inbox: self.inbox.clone(),
            runtime: self.runtime.clone(),
            explainer_outbox: Arc::clone(&self.explainer_outbox),
        }
    }
}

/// Daemon host runtime together with the global services that run on it. Build it once at startup.
pub(crate) struct DaemonRouter {
    host: Arc<HostRuntime>,
    services: RpcRouter<DaemonAuthorizer>,
    operation_approvals: OperationApprovals,
    peer_environment_pool: PeerEnvironmentPool,
    admission: AdmissionGate,
}

impl DaemonRouter {
    #[cfg(test)]
    pub(crate) fn new(wiring: &Arc<DaemonWiring>) -> Arc<Self> {
        Self::with_tasks(wiring, TaskTracker::new(), CancellationToken::new())
    }

    /// Builds a router whose PeerEnvironment pool runs inside the daemon task tracker.
    pub(crate) fn with_tasks(
        wiring: &Arc<DaemonWiring>,
        tasks: TaskTracker,
        shutdown: CancellationToken,
    ) -> Arc<Self> {
        let peer_deps = Arc::new(PeerEnvironmentDeps {
            state_dir: wiring.state_dir.clone(),
            app_version: wiring.app_version.clone(),
            features: wiring.features.clone(),
            workbench_origin: wiring.workbench_origin.clone(),
            access: wiring.access.clone(),
            streams: wiring.streams.clone(),
            agents: wiring.agents.clone(),
            operation_approvals: wiring.operation_approvals.clone(),
            notifications: wiring.notifications.clone(),
            allow_remote_writes: wiring.allow_remote_writes,
        });
        let (pool, peer_environment, peer_environment_target) =
            new_peer_environment(&peer_deps, tasks.clone(), shutdown.clone());
        let services = Self::services(
            wiring,
            &peer_environment,
            &peer_environment_target,
            tasks,
            shutdown,
        );
        let host = Arc::new(wiring.host_runtime());
        Arc::new(Self {
            host,
            services,
            operation_approvals: wiring.operation_approvals.clone(),
            peer_environment_pool: pool,
            admission: AdmissionGate::new(),
        })
    }

    /// A router that also serves `service`.
    #[cfg(test)]
    pub(crate) fn new_with(
        wiring: &Arc<DaemonWiring>,
        service: impl sigo_rpc::ServiceDispatcher<DaemonAuthorizer>,
    ) -> Arc<Self> {
        let peer_deps = Arc::new(PeerEnvironmentDeps {
            state_dir: wiring.state_dir.clone(),
            app_version: wiring.app_version.clone(),
            features: wiring.features.clone(),
            workbench_origin: wiring.workbench_origin.clone(),
            access: wiring.access.clone(),
            streams: wiring.streams.clone(),
            agents: wiring.agents.clone(),
            operation_approvals: wiring.operation_approvals.clone(),
            notifications: wiring.notifications.clone(),
            allow_remote_writes: wiring.allow_remote_writes,
        });
        let (pool, peer_environment, peer_environment_target) =
            new_peer_environment(&peer_deps, TaskTracker::new(), CancellationToken::new());
        let services = Self::services(
            wiring,
            &peer_environment,
            &peer_environment_target,
            TaskTracker::new(),
            CancellationToken::new(),
        )
        .with_service(service);
        let host = Arc::new(wiring.host_runtime());
        Arc::new(Self {
            host,
            services,
            operation_approvals: wiring.operation_approvals.clone(),
            peer_environment_pool: pool,
            admission: AdmissionGate::new(),
        })
    }

    /// Closes cached outbound peer sessions and waits for the pool actor to finish.
    pub(crate) async fn close_peer_environment(&self) {
        self.peer_environment_pool.close().await;
    }

    fn services(
        wiring: &Arc<DaemonWiring>,
        peer_environment: &PeerEnvironmentRpc,
        peer_environment_target: &PeerEnvironmentTargetRpc,
        tasks: TaskTracker,
        shutdown: CancellationToken,
    ) -> RpcRouter<DaemonAuthorizer> {
        let conversations = Arc::new(ConversationsPort {
            state_dir: wiring.state_dir.clone(),
            claude_home: wiring.claude_home.clone(),
            streams: wiring.streams.clone(),
            inbox: wiring.inbox.clone(),
            access: wiring.access.clone(),
            allow_remote_writes: wiring.allow_remote_writes,
        });
        let paths = conversations.paths();
        let chats = Chats::new(
            Arc::<ConversationsPort>::clone(&conversations),
            Arc::<ConversationsPort>::clone(&conversations),
            Arc::<ConversationsPort>::clone(&conversations),
            Arc::<ConversationsPort>::clone(&conversations),
            paths,
            tasks,
            shutdown,
        );
        let explainer_deps = wiring.explainer_deps();
        let environment_deps = Arc::new(EnvironmentDeps {
            state_dir: wiring.state_dir.clone(),
            app_version: wiring.app_version.clone(),
            host: wiring.host.clone(),
            pid: wiring.pid,
            started_at_ms: wiring.started_at_ms,
            protocol_versions: wiring.protocol_versions,
            features: wiring.features.clone(),
            workbench_origin: wiring.workbench_origin.clone(),
            relay_state: wiring.relay_state.clone(),
            supervision: wiring.supervision.clone(),
            streams: wiring.streams.clone(),
            operation_approvals: wiring.operation_approvals.clone(),
            restart_tx: wiring.restart_tx.clone(),
            allow_remote_writes: wiring.allow_remote_writes,
            agents: wiring.agents.clone(),
            activity: wiring.runtime.activity(),
        });
        let core_deps = Arc::new(CoreManagementDeps {
            app_version: wiring.app_version.clone(),
            host: wiring.host.clone(),
            pid: wiring.pid,
            started_at_ms: wiring.started_at_ms,
            streams: wiring.streams.clone(),
        });
        let live_deps = Arc::new(LivePreviewDeps {
            runtime: wiring.runtime.clone(),
        });
        let authorizer = DaemonAuthorizer::new(wiring.access.clone(), wiring.allow_remote_writes);
        let mut router = RpcRouter::new(authorizer)
            .with_service(EnvironmentServiceServer::new(Environment::new(Arc::clone(
                &environment_deps,
            ))))
            .with_service(EnvironmentStreamServiceServer::new(EnvironmentStream::new(
                Arc::clone(&environment_deps),
            )))
            .with_service(CoreManagementServiceServer::new(CoreManagement::new(
                Arc::clone(&core_deps),
            )))
            .with_service(DeviceAccessServiceServer::new(DeviceAccess::new(
                wiring.access.clone(),
            )))
            .with_service(OwnerAccessServiceServer::new(OwnerAccess::new(
                wiring.access.clone(),
                Arc::new(OperationApprovalGate::new(
                    wiring.operation_approvals.clone(),
                )),
            )))
            .with_service(AttemptTerminalServiceServer::new(AttemptTerminals::new(
                chats.clone(),
                Arc::clone(&conversations),
                wiring.runtime.clone(),
            )))
            .with_service(ChatServiceServer::new(chats.clone()))
            .with_service(ConversationsServiceServer::new(chats))
            .with_service(FilesServiceServer::new(sigo_files::FilesRpc::new(
                wiring.files.clone(),
            )))
            .with_service(SourceComparisonServiceServer::new(SourceComparison::new(
                Arc::clone(&explainer_deps),
            )))
            .with_service(ExplainerPublicationServiceServer::new(
                ExplainerPublicationRpc::new(Arc::clone(&explainer_deps)),
            ))
            .with_service(NativeExplainerServiceServer::new(NativeExplainer::new(
                Arc::clone(&explainer_deps),
            )))
            .with_service(ExplainerServiceServer::new(ExplainerFollowUps::new(
                Arc::clone(&explainer_deps),
            )))
            .with_service(PeerEnvironmentServiceServer::new(peer_environment.clone()))
            .with_service(PeerEnvironmentTargetServiceServer::new(
                peer_environment_target.clone(),
            ))
            .with_service(WorkspaceReplicaServiceServer::new(
                sigo_workspace_replica::WorkspaceReplicaRpc::new(wiring.workspace_replica.clone()),
            ))
            .with_service(TerminalServiceServer::new(
                sigo_terminal_streams::TerminalRpcService::new(
                    wiring.streams.stream_handle(),
                    Arc::new(crate::streams::DaemonTerminalApprovalPort::new(
                        wiring.operation_approvals.clone(),
                        wiring.allow_remote_writes,
                    )),
                ),
            ))
            .with_service(AgentServiceServer::new(
                crate::inbox_wiring::agent_rpc_service(
                    wiring.agents.clone(),
                    wiring.operation_approvals.clone(),
                    wiring.allow_remote_writes,
                ),
            ))
            .with_service(WorkbenchServiceServer::new(Workbench::new(
                wiring.streams.clone(),
            )))
            .with_service(InboxServiceServer::new(sigo_inbox::InboxRpcService::new(
                wiring.inbox.clone(),
            )))
            .with_service(NotificationsServiceServer::new(
                NotificationsRpcService::new(wiring.notifications.clone()),
            ))
            .with_service(TerminalDirectoryServiceServer::new(
                TerminalDirectoryRpcService::new(wiring.terminal_directory.clone()),
            ))
            .with_service(LayoutServiceServer::new(LayoutRpcService::new(
                wiring.layout.clone(),
            )))
            .with_service(WorktreeServiceServer::new(WorktreeRpcService::new(
                wiring.worktree.clone(),
            )))
            .with_service(LivePreviewServiceServer::new(LivePreview::new(Arc::clone(
                &live_deps,
            ))));
        Self::register_raw_streams(
            &mut router,
            wiring,
            peer_environment,
            peer_environment_target,
        );
        router
    }

    fn register_raw_streams(
        router: &mut RpcRouter<DaemonAuthorizer>,
        wiring: &Arc<DaemonWiring>,
        peer_environment: &PeerEnvironmentRpc,
        peer_environment_target: &PeerEnvironmentTargetRpc,
    ) {
        let records_access = wiring.access.clone();
        let records_streams = wiring.streams.clone();
        router.register_raw_stream(
            METHOD_TERMINAL_RECORDS,
            AuthPolicy::Workbench,
            move |stream, caller, ctx| {
                let access = records_access.clone();
                let streams = records_streams.clone();
                let caller = caller.clone();
                async move {
                    let records_caller = match &caller {
                        SessionCaller::Local(peer) => RecordsCaller {
                            holder: ControlHolder::Computer,
                            controller: Some(ControllerId::Local {
                                pid: peer.pid,
                                start_time_us: peer.start_time_us,
                            }),
                            resume_scope: "local".to_owned(),
                            allow_control: true,
                        },
                        SessionCaller::Relay(relay) => {
                            let enrollment = access
                                .device_enrollment(&relay.device_id)
                                .flatten()
                                .map_or(0, |time| time.0);
                            let device_name = access
                                .list_trusted_devices()
                                .into_iter()
                                .find(|d| d.id == relay.device_id)
                                .and_then(|d| d.name);
                            RecordsCaller {
                                holder: ControlHolder::Device { name: device_name },
                                controller: Some(ControllerId::Device {
                                    device_id: relay.device_id.to_string(),
                                    enrollment,
                                }),
                                resume_scope: format!("device:{}:{enrollment}", relay.device_id),
                                allow_control: true,
                            }
                        }
                    };
                    streams
                        .handle_records_stream_scoped_with_control(stream, records_caller, ctx)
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

    pub(crate) fn host(&self) -> &Arc<HostRuntime> {
        &self.host
    }

    /// Shared Phase 1 admission gate for Unix, loopback, and Relay transports.
    pub(crate) fn admission(&self) -> &AdmissionGate {
        &self.admission
    }

    /// Phase 1: rejects new RPC calls on every transport while admitted calls keep draining.
    pub(crate) fn close_admission(&self) {
        self.admission.close();
    }

    /// Whether `caller` may have `method` forwarded to the Runtime, which knows the caller only by
    /// its kind.
    async fn check_runtime_call(
        &self,
        caller: &SessionCaller,
        method: &str,
    ) -> Result<(), Trailer> {
        self.services.authorizer().check_workbench(caller)?;
        // A trusted device is a person's. A local caller can be anything this user runs.
        let SessionCaller::Local(peer) = caller else {
            return Ok(());
        };
        if !is_person_only_runtime_method(method) {
            return Ok(());
        }
        let peer = crate::inbox_wiring::inbox_peer(peer);
        match self.operation_approvals.classify(peer).await {
            AgentContext::Ordinary => Ok(()),
            AgentContext::Agent(_) | AgentContext::Bot => Err(Trailer::error(
                StatusCode::PermissionDenied,
                sigo_types::error::codes::PERMISSION_DENIED,
                "Only a person can do this. Open the Task in Sigo and decide there.",
            )),
            AgentContext::Unknown => {
                Err(OperationAdmissionError::CallerIdentityUnavailable.into_trailer())
            }
        }
    }

    /// Serves one incoming client-opened RPC or raw stream on the global router.
    #[cfg(test)]
    pub(crate) async fn dispatch_stream(&self, stream: MuxStream, caller: &SessionCaller) {
        self.dispatch_stream_with_token(stream, caller, &CancellationToken::new())
            .await;
    }

    /// Serves one incoming client-opened RPC or raw stream with its per-call cancellation token
    /// derived from `session_token` (`session_token -> rpc_call_token`).
    pub(crate) async fn dispatch_stream_with_token(
        &self,
        stream: MuxStream,
        caller: &SessionCaller,
        session_token: &CancellationToken,
    ) {
        let header_method = decode_open_header(&stream.options().metadata)
            .map(|hdr| hdr.method)
            .unwrap_or_default();
        let is_terminal_records = header_method == METHOD_TERMINAL_RECORDS;
        let is_prepare_restart = header_method.ends_with("/PrepareRestart");
        let _admission_guard = if is_terminal_records {
            if self.admission.is_closed() {
                reject_draining(&stream).await;
                return;
            }
            None
        } else {
            let admitted = if is_prepare_restart {
                self.admission.try_admit_restart()
            } else {
                self.admission.try_admit()
            };
            if let Some(guard) = admitted {
                Some(guard)
            } else {
                reject_draining(&stream).await;
                return;
            }
        };
        if let Ok(hdr) = decode_open_header(&stream.options().metadata)
            && is_runtime_method(&hdr.method)
        {
            if let Err(rejection) = self.check_runtime_call(caller, &hdr.method).await {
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
            self.host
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

async fn reject_draining(stream: &MuxStream) {
    if stream.is_cancelled() {
        return;
    }
    let trailer = Trailer::error(
        StatusCode::Unavailable,
        sigo_types::error::codes::UNAVAILABLE,
        "Host daemon is draining.",
    );
    let _ = stream.send(encode_trailer_frame(&trailer)).await;
    stream.close_and_flush().await;
}
