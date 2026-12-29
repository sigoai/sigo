//! The RPC router of the Host daemon. One instance serves the Unix socket, the loopback workbench,
//! and every Relay channel (ADR-0081 section 2).

use std::sync::Arc;

use sigo_access::{DeviceAccess, OwnerAccess, SessionCaller};
use sigo_channel::session::MuxStream;
use sigo_conversations::{AttemptTerminals, Chats};
use sigo_explainers::{ExplainerHost, Explainers};
use sigo_protocol::access::v1::{DeviceAccessServiceServer, OwnerAccessServiceServer};
use sigo_protocol::bots::v1::LivePreviewServiceServer;
use sigo_protocol::chat::v1::ChatServiceServer;
use sigo_protocol::conversations::v1::ConversationsServiceServer;
use sigo_protocol::environment::v1::{
    CoreManagementServiceServer, EnvironmentServiceServer, EnvironmentStreamServiceServer,
    PeerEnvironmentServiceServer, PeerEnvironmentTargetServiceServer,
};
use sigo_protocol::files::v1::FilesServiceServer;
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
    METHOD_TERMINAL_RECORDS, is_person_only_runtime_method, is_remote_write_runtime_method,
    is_runtime_method,
};
use sigo_records::records::ControlHolder;
use sigo_rpc::{
    AuthPolicy, RpcAuthorizer, RpcRouter, StatusCode, Trailer, decode_open_header,
    encode_trailer_frame,
};
use sigo_terminal_streams::{ControllerId, RecordsCaller};
use tokio_util::sync::CancellationToken;

use crate::access_ports::OperationApprovalGate;
use crate::conversations_port::{AttemptWiring, ConversationsPort};
use crate::drain::AdmissionGate;
use sigo_environment::CoreManagement;
use sigo_environment::CoreManagementDeps;
use sigo_environment::EnvironmentDeps;
use sigo_environment::{Environment, EnvironmentStream};
use sigo_live_preview::LivePreview;

use crate::inbox_wiring::InboxStack;
use crate::peer::PeerCredentials;
use crate::peer_environment_wiring::new_peer_environment;
use crate::rpc_auth::DaemonAuthorizer;
use crate::rpc_server::HostRuntime;
use crate::streams::TerminalStreamManager;
use sigo_access::AccessManager;
use sigo_files::FilesManager;
use sigo_inbox::{AgentContext, OperationAdmissionError, OperationApprovals};
use sigo_notifications::NotificationsRpcService;
use sigo_peer_environment::{PeerEnvironmentPool, PeerEnvironmentRpc, PeerEnvironmentTargetRpc};
use sigo_types::id::EnvironmentId;
use sigo_workbench::WorkbenchRpcService;
use sigo_workbench::{LayoutRpcService, TerminalDirectoryRpcService, WorktreeRpcService};
use sigo_workspace_replica::WorkspaceReplicaManager;
use tokio_util::task::TaskTracker;

/// Daemon host runtime together with the global services that run on it. Build it once at startup.
pub(crate) struct DaemonRouter {
    host: Arc<HostRuntime>,
    services: RpcRouter<DaemonAuthorizer>,
    pub(crate) explainers: Explainers,
    operation_approvals: OperationApprovals,
    peer_environment_pool: PeerEnvironmentPool,
    admission: AdmissionGate,
}

type Services = RpcRouter<DaemonAuthorizer>;

impl DaemonRouter {
    pub(crate) fn assemble(
        host: HostRuntime,
        streams: &TerminalStreamManager,
        inbox: &InboxStack,
        environment_id: EnvironmentId,
        environment: EnvironmentDeps,
        peer_config: sigo_peer_environment::Config,
        workspace: WorkspaceReplicaManager,
    ) -> Self {
        let caller_agent = crate::workspace_replica_wiring::CallerAgent {
            streams: streams.clone(),
            environment_id: environment_id.clone(),
        };
        let tasks = peer_config.tasks.clone();
        let shutdown = peer_config.shutdown.clone();
        let allow_remote_writes = environment.allow_remote_writes;
        let authorizer = DaemonAuthorizer::new(host.access.clone(), allow_remote_writes);
        let services = register_environment(RpcRouter::new(authorizer), environment, streams);
        let (services, workbench, files) = register_workbench(
            services,
            streams,
            inbox,
            &host.state_dir,
            environment_id,
            tasks.clone(),
            allow_remote_writes,
        );
        let conversations = Arc::new(ConversationsPort {
            state_dir: host.state_dir.clone(),
            claude_home: sigo_conversations::resolve_claude_home(),
            streams: streams.clone(),
            inbox: host.inbox.clone(),
            access: host.access.clone(),
            allow_remote_writes,
        });
        let services = services.with_service(
            sigo_protocol::workspaces::v1::WorkspaceTaskServiceServer::new(
                crate::workspace_replica_wiring::WorkspaceTasks {
                    replica: workspace.clone(),
                    callers: Arc::clone(&conversations),
                    runtime: host.runtime.clone(),
                },
            ),
        );
        let (services, explainers) = register_conversations(
            services,
            &host,
            conversations,
            &inbox.operation_approvals,
            files,
            tasks,
            shutdown,
        );
        let (pool, peer, target) =
            new_peer_environment(peer_config, &host.access, streams, workbench, inbox);
        let live_preview = LivePreview::new(
            host.runtime.live_preview().clone(),
            Arc::new(host.runtime.clone()),
        );
        let mut services = services
            .with_service(DeviceAccessServiceServer::new(DeviceAccess::new(
                host.access.clone(),
            )))
            .with_service(OwnerAccessServiceServer::new(OwnerAccess::new(
                host.access.clone(),
                Arc::new(OperationApprovalGate::new(
                    inbox.operation_approvals.clone(),
                )),
            )))
            .with_service(PeerEnvironmentServiceServer::new(peer.clone()))
            .with_service(PeerEnvironmentTargetServiceServer::new(target.clone()))
            .with_service(WorkspaceReplicaServiceServer::new(
                sigo_workspace_replica::WorkspaceReplicaRpc::new(workspace, Arc::new(caller_agent)),
            ))
            .with_service(TerminalServiceServer::new(
                sigo_terminal_streams::TerminalRpcService::new(
                    streams.stream_handle(),
                    Arc::new(crate::streams::DaemonTerminalApprovalPort::new(
                        inbox.operation_approvals.clone(),
                        allow_remote_writes,
                    )),
                ),
            ))
            .with_service(AgentServiceServer::new(
                crate::inbox_wiring::agent_rpc_service(
                    inbox.agents.clone(),
                    inbox.operation_approvals.clone(),
                    allow_remote_writes,
                ),
            ))
            .with_service(InboxServiceServer::new(sigo_inbox::InboxRpcService::new(
                host.inbox.clone(),
            )))
            .with_service(NotificationsServiceServer::new(
                NotificationsRpcService::new(inbox.notifications.clone()),
            ))
            .with_service(LivePreviewServiceServer::new(live_preview));
        Self::register_raw_streams(
            &mut services,
            host.access.clone(),
            streams.clone(),
            peer,
            target,
        );
        Self {
            host: Arc::new(host),
            services,
            explainers,
            operation_approvals: inbox.operation_approvals.clone(),
            peer_environment_pool: pool,
            admission: AdmissionGate::new(),
        }
    }

    #[cfg(test)]
    pub(crate) fn with_service(
        mut self,
        service: impl sigo_rpc::ServiceDispatcher<DaemonAuthorizer>,
    ) -> Arc<Self> {
        self.services = self.services.with_service(service);
        Arc::new(self)
    }

    /// Replaces who places local callers, and the Runtime that their calls go to.
    #[cfg(test)]
    pub(crate) fn with_callers(
        mut self,
        approvals: OperationApprovals,
        runtime: sigo_runtime_supervisor::RuntimeSupervisor,
    ) -> Self {
        self.operation_approvals = approvals;
        Arc::get_mut(&mut self.host)
            .expect("no session holds the host yet")
            .runtime = runtime;
        self
    }

    /// Closes cached outbound peer sessions and waits for the pool actor to finish.
    pub(crate) async fn close_peer_environment(&self) {
        self.peer_environment_pool.close().await;
    }

    fn register_raw_streams(
        router: &mut Services,
        records_access: AccessManager,
        records_streams: TerminalStreamManager,
        attach_rpc: PeerEnvironmentRpc,
        target_rpc: PeerEnvironmentTargetRpc,
    ) {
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
                                .await
                                .flatten()
                                .map_or(0, |time| time.0);
                            let device_name = access.device_name(&relay.device_id).await;
                            RecordsCaller {
                                holder: ControlHolder::Device { name: device_name },
                                controller: Some(ControllerId::Device {
                                    device_id: relay.device_id.clone(),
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
                    rpc.handle_attach_stream(stream, peer, ctx).await;
                }
            },
        );

        router.register_raw_stream(
            METHOD_PEER_ENVIRONMENT_TARGET_TERMINAL_RECORDS,
            AuthPolicy::TrustedRelayDevice,
            move |stream, caller, ctx| {
                let rpc = target_rpc.clone();
                let device_id = match caller {
                    SessionCaller::Relay(relay) => Some(relay.device_id.clone()),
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
        let authorizer = self.services.authorizer();
        authorizer.check_workbench(caller)?;
        if is_remote_write_runtime_method(method) {
            authorizer.authorize_remote_write(caller)?;
        }
        // A trusted device is a person's. A local caller can be anything this user runs.
        let SessionCaller::Local(peer) = caller else {
            return Ok(());
        };
        if !is_person_only_runtime_method(method) {
            return Ok(());
        }
        match self.operation_approvals.classify(peer.clone()).await {
            // The owner talks to a Bot also while no core runs.
            AgentContext::Ordinary | AgentContext::NoCore => Ok(()),
            AgentContext::Agent(_) | AgentContext::Bot => Err(Trailer::error(
                StatusCode::PermissionDenied,
                sigo_types::error::codes::PERMISSION_DENIED,
                "Only a person can do this. Open Sigo and do it there.",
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

fn register_environment(
    services: Services,
    environment: EnvironmentDeps,
    streams: &TerminalStreamManager,
) -> Services {
    let core = CoreManagementDeps {
        app_version: environment.app_version.clone(),
        host: environment.host.clone(),
        pid: environment.pid,
        started_at_ms: environment.started_at_ms,
        core_manager: streams.core_manager().clone(),
        account_linker: streams.account_linker().clone(),
    };
    let environment = Arc::new(environment);
    services
        .with_service(EnvironmentServiceServer::new(Environment::new(Arc::clone(
            &environment,
        ))))
        .with_service(EnvironmentStreamServiceServer::new(EnvironmentStream::new(
            environment,
        )))
        .with_service(CoreManagementServiceServer::new(CoreManagement::new(
            Arc::new(core),
        )))
}

fn register_workbench(
    services: Services,
    streams: &TerminalStreamManager,
    inbox: &InboxStack,
    state_dir: &std::path::Path,
    environment_id: EnvironmentId,
    tasks: TaskTracker,
    allow_remote_writes: bool,
) -> (Services, WorkbenchRpcService, FilesManager) {
    let config = crate::workbench_wiring::workbench_config(
        state_dir,
        streams,
        &inbox.agents,
        tasks.clone(),
        allow_remote_writes,
    );
    let (layout, directory, worktree) = crate::workbench_wiring::build_managers(config, streams);
    let workbench = WorkbenchRpcService::new(
        streams.stream_handle(),
        Arc::new(streams.account_linker().clone()),
    );
    let files =
        crate::files_wiring::new_files_manager(streams, &inbox.agents, environment_id, tasks);
    let services = services
        .with_service(WorkbenchServiceServer::new(workbench.clone()))
        .with_service(FilesServiceServer::new(sigo_files::FilesRpc::new(
            files.clone(),
        )))
        .with_service(TerminalDirectoryServiceServer::new(
            TerminalDirectoryRpcService::new(directory),
        ))
        .with_service(LayoutServiceServer::new(LayoutRpcService::new(layout)))
        .with_service(WorktreeServiceServer::new(WorktreeRpcService::new(
            worktree,
        )));
    (services, workbench, files)
}

fn register_conversations(
    services: Services,
    host: &HostRuntime,
    conversations: Arc<ConversationsPort>,
    approvals: &OperationApprovals,
    files: FilesManager,
    tasks: TaskTracker,
    shutdown: CancellationToken,
) -> (Services, Explainers) {
    let paths = conversations.paths();
    let explainers = Explainers::new(
        ExplainerHost {
            environment: sigo_environment_store::EnvironmentStore::new(&host.state_dir),
            access: host.access.clone(),
            streams: conversations.streams.stream_handle(),
            operation_approvals: approvals.clone(),
            files,
            allow_remote_writes: conversations.allow_remote_writes,
            paths: paths.clone(),
            callers: Arc::<ConversationsPort>::clone(&conversations),
        },
        host.explainer_outbox.clone(),
        host.relay_state.link_generation(),
    );
    let chats = Chats::new(
        Arc::<ConversationsPort>::clone(&conversations),
        Arc::<ConversationsPort>::clone(&conversations),
        Arc::<ConversationsPort>::clone(&conversations),
        Arc::<ConversationsPort>::clone(&conversations),
        paths,
        tasks,
        shutdown,
    );
    let services = services
        .with_service(AttemptTerminalServiceServer::new(AttemptTerminals::new(
            chats.clone(),
            Arc::new(AttemptWiring {
                terminals: conversations,
                runtime: host.runtime.clone(),
            }),
        )))
        .with_service(ChatServiceServer::new(chats.clone()))
        .with_service(ConversationsServiceServer::new(chats));
    (explainers.register(services), explainers)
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
