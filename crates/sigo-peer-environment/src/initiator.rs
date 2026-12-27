//! Generated `PeerEnvironmentService` implementation and local raw attach entry point.

use std::sync::Arc;
use std::time::Duration;

use sigo_types::peer::PeerCredentials;

use crate::attach::handle_attach_stream;
use crate::config::{ATTACH_HANDSHAKE_TIMEOUT_MS, Config, PREPARE_TIMEOUT_MS};
use crate::model::Target;
use crate::peer::PrepareOutcome;
use crate::pool::PeerEnvironmentPool;
use crate::ports::{ApprovalGatePort, PeerIdentityPort};

/// Generated `sigo.environment.v1.PeerEnvironmentService` implementation over injected ports.
#[derive(Clone)]
pub struct PeerEnvironmentRpc {
    pub(crate) config: Config,
    pub(crate) pool: PeerEnvironmentPool,
    pub(crate) identity: Arc<dyn PeerIdentityPort>,
    pub(crate) approval: Arc<dyn ApprovalGatePort>,
}

impl PeerEnvironmentRpc {
    pub fn new(
        config: Config,
        pool: PeerEnvironmentPool,
        identity: Arc<dyn PeerIdentityPort>,
        approval: Arc<dyn ApprovalGatePort>,
    ) -> Self {
        Self {
            config,
            pool,
            identity,
            approval,
        }
    }

    pub(crate) async fn prepare(&self, target: &Target) -> PrepareOutcome {
        self.pool
            .prepare(target.clone(), Duration::from_millis(PREPARE_TIMEOUT_MS))
            .await
    }

    /// Handles the local Unix socket raw `AttachTerminal` stream with caller peer identity.
    pub async fn handle_attach_stream(
        &self,
        client_stream: Arc<sigo_channel::session::MuxStream>,
        caller_identity: PeerCredentials,
        ctx: sigo_rpc::RpcContext,
    ) {
        handle_attach_stream(
            &self.config,
            &self.pool,
            Arc::clone(&self.identity),
            Arc::clone(&self.approval),
            client_stream,
            caller_identity,
            ctx,
            Duration::from_millis(ATTACH_HANDSHAKE_TIMEOUT_MS),
        )
        .await;
    }
}
