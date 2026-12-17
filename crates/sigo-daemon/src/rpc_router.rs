//! The RPC router of the Host daemon. One instance serves the Unix socket, the loopback workbench,
//! and every Relay channel (ADR-0081 section 2).

use std::sync::Arc;

use sigo_channel::session::MuxStream;
use sigo_protocol::access::v1::{DeviceAccessServiceServer, OwnerAccessServiceServer};
use sigo_protocol::conversations::v1::ConversationsServiceServer;
use sigo_protocol::environment::v1::{
    ComputerServiceServer, EnvironmentServiceServer, RemoteComputerServiceServer,
    RemoteComputerTargetServiceServer,
};
use sigo_protocol::files::v1::FilesServiceServer;
use sigo_protocol::workspaces::v1::WorkspaceReplicaServiceServer;
use sigo_rpc::{RpcRouter, RpcServer};

use crate::access::SessionCaller;
use crate::access::rpc::{DeviceAccess, OwnerAccess};
use crate::computer::Computer;
use crate::conversations::Conversations;
use crate::environment_service::Environment;
use crate::files::rpc::Files;
use crate::remote_computer::{RemoteComputer, RemoteComputerTargetRpc};
use crate::rpc_auth::DaemonAuthorizer;
use crate::rpc_server::DaemonRpcState;
use crate::workspace_replica::rpc::WorkspaceReplica;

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
            .with_service(DeviceAccessServiceServer::new(DeviceAccess::new(
                Arc::clone(state),
            )))
            .with_service(OwnerAccessServiceServer::new(OwnerAccess::new(Arc::clone(
                state,
            ))))
            .with_service(ComputerServiceServer::new(Computer::new(Arc::clone(state))))
            .with_service(ConversationsServiceServer::new(Conversations::new(
                Arc::clone(state),
            )))
            .with_service(FilesServiceServer::new(Files::new(Arc::clone(state))))
            .with_service(RemoteComputerServiceServer::new(RemoteComputer::new(
                Arc::clone(state),
            )))
            .with_service(RemoteComputerTargetServiceServer::new(
                RemoteComputerTargetRpc::new(Arc::clone(state)),
            ))
            .with_service(WorkspaceReplicaServiceServer::new(WorkspaceReplica::new(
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
