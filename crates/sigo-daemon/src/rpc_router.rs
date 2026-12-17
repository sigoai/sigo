//! The RPC router of the Host daemon. One instance serves the Unix socket, the loopback workbench,
//! and every Relay channel (ADR-0081 section 2).

use std::sync::Arc;

use sigo_channel::session::MuxStream;
use sigo_protocol::access::v1::{DeviceAccessServiceServer, OwnerAccessServiceServer};
use sigo_protocol::environment::v1::{
    CoreManagementServiceServer, EnvironmentServiceServer, EnvironmentStreamServiceServer,
};
use sigo_protocol::layout::v1::LayoutServiceServer;
use sigo_protocol::notifications::v1::NotificationsServiceServer;
use sigo_protocol::terminal::v1::TerminalServiceServer;
use sigo_protocol::terminals::v1::{
    AgentServiceServer, InboxServiceServer, TerminalDirectoryServiceServer, WorkbenchServiceServer,
    WorktreeServiceServer,
};
use sigo_rpc::{RpcRouter, RpcServer};

use crate::access::SessionCaller;
use crate::access::rpc::{DeviceAccess, OwnerAccess};
use crate::agents::inbox_service::InboxRpcService;
use crate::core_manage::CoreManagement;
use crate::environment_service::{Environment, EnvironmentStream};
use crate::layout::LayoutRpcService;
use crate::notifications::rpc::NotificationsRpcService;
use crate::rpc_auth::DaemonAuthorizer;
use crate::rpc_server::{AgentRpcService, DaemonRpcState, TerminalRpcService};
use crate::terminal_directory::TerminalDirectoryRpcService;
use crate::workbench::Workbench;
use crate::worktree::WorktreeRpcService;

/// Daemon state together with the services that run on it. Build it once at startup.
pub struct DaemonRouter {
    state: Arc<DaemonRpcState>,
    services: RpcRouter<DaemonAuthorizer>,
}

impl DaemonRouter {
    pub fn new(state: Arc<DaemonRpcState>) -> Arc<Self> {
        let services = Self::services(&state);
        Arc::new(Self { state, services })
    }

    /// A router that also serves `service`.
    #[cfg(test)]
    pub(crate) fn new_with(
        state: Arc<DaemonRpcState>,
        service: impl sigo_rpc::ServiceDispatcher<DaemonAuthorizer>,
    ) -> Arc<Self> {
        let services = Self::services(&state).with_service(service);
        Arc::new(Self { state, services })
    }

    fn services(state: &Arc<DaemonRpcState>) -> RpcRouter<DaemonAuthorizer> {
        let authorizer = DaemonAuthorizer::new(state.access.clone(), state.allow_remote_writes);
        RpcRouter::new(authorizer)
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
                Arc::clone(state),
            )))
            .with_service(OwnerAccessServiceServer::new(OwnerAccess::new(Arc::clone(
                state,
            ))))
            .with_service(TerminalServiceServer::new(TerminalRpcService::new(
                Arc::clone(state),
            )))
            .with_service(AgentServiceServer::new(AgentRpcService::new(Arc::clone(
                state,
            ))))
            .with_service(WorkbenchServiceServer::new(Workbench::new(Arc::clone(
                state,
            ))))
            .with_service(InboxServiceServer::new(InboxRpcService::new(Arc::clone(
                state,
            ))))
            .with_service(NotificationsServiceServer::new(
                NotificationsRpcService::new(Arc::clone(state)),
            ))
            .with_service(TerminalDirectoryServiceServer::new(
                TerminalDirectoryRpcService::new(Arc::clone(state)),
            ))
            .with_service(LayoutServiceServer::new(LayoutRpcService::new(Arc::clone(
                state,
            ))))
            .with_service(WorktreeServiceServer::new(WorktreeRpcService::new(
                Arc::clone(state),
            )))
    }

    pub fn state(&self) -> &Arc<DaemonRpcState> {
        &self.state
    }

    /// Serves one stream of a connection. `connection` holds the handlers of the services that still
    /// register themselves for each connection (SIGO-1003 removes it).
    pub async fn dispatch_stream(
        &self,
        stream: MuxStream,
        caller: &SessionCaller,
        connection: &RpcServer,
    ) {
        self.services
            .dispatch_stream(stream, caller, Some(connection.methods()))
            .await;
    }
}
