//! The RPC router of the Host daemon. One instance serves the Unix socket, the loopback workbench,
//! and every Relay channel (ADR-0081 section 2).

use std::sync::Arc;

use sigo_channel::session::MuxStream;
use sigo_protocol::access::v1::{DeviceAccessServiceServer, OwnerAccessServiceServer};
use sigo_protocol::bots::v1::bots_service;
use sigo_protocol::environment::v1::EnvironmentServiceServer;
use sigo_protocol::is_runtime_method;
use sigo_rpc::{RpcRouter, RpcServer, decode_open_header, encode_trailer_frame};

use crate::access::SessionCaller;
use crate::access::rpc::{DeviceAccess, OwnerAccess};
use crate::environment_service::Environment;
use crate::live_preview::LivePreviewDispatcher;
use crate::rpc_auth::DaemonAuthorizer;
use crate::rpc_server::DaemonRpcState;

/// Daemon state together with the services that run on it. Build it once at startup.
pub struct DaemonRouter {
    state: Arc<DaemonRpcState>,
    services: RpcRouter<DaemonAuthorizer>,
}

fn is_forwarded_runtime_method(method: &str) -> bool {
    is_runtime_method(method)
        && method != bots_service::methods::OPEN_LIVE_PREVIEW
        && method != bots_service::methods::WAKE_LIVE_PREVIEW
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
            .with_service(LivePreviewDispatcher::new(Arc::clone(state)))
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
        if let Ok(hdr) = decode_open_header(&stream.options().metadata)
            && is_forwarded_runtime_method(&hdr.method)
        {
            if let Err(rejection) = self.services.authorizer().check_workbench(caller) {
                if !stream.is_cancelled() {
                    let _ = stream.send(encode_trailer_frame(&rejection)).await;
                    stream.close();
                }
                while let Ok(Some(_)) = stream.recv().await {}
                return;
            }
            self.state
                .runtime
                .forward_rpc_stream(stream, hdr, caller.kind())
                .await;
            return;
        }
        self.services
            .dispatch_stream(stream, caller, Some(connection.methods()))
            .await;
    }
}
