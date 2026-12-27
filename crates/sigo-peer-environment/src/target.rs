//! Generated `PeerEnvironmentTargetService` implementation over injected local bridge ports.

use std::sync::Arc;

use sigo_channel::limits::POINT_SIZE;
use sigo_channel::session::MuxStream;
use sigo_rpc::RpcContext;
use sigo_types::id::{DeviceId, EnvironmentId};

use crate::config::Config;
use crate::model::RemoteStatus;
use crate::ports::{LocalStreamBridgePort, PeerIdentityPort};
use crate::prepare::{LinkChanged, check_remote_computer_link, link_still_current};
use crate::rpc::newest_protocol;

/// Generated `sigo.environment.v1.PeerEnvironmentTargetService` implementation.
#[derive(Clone)]
pub struct PeerEnvironmentTargetRpc {
    config: Config,
    identity: Arc<dyn PeerIdentityPort>,
    pub(crate) bridge: Arc<dyn LocalStreamBridgePort>,
}

impl PeerEnvironmentTargetRpc {
    pub fn new(
        config: Config,
        identity: Arc<dyn PeerIdentityPort>,
        bridge: Arc<dyn LocalStreamBridgePort>,
    ) -> Self {
        Self {
            config,
            identity,
            bridge,
        }
    }

    /// Bridges a raw target `TerminalRecords` stream through the local stream bridge port.
    pub async fn handle_target_terminal_records(
        &self,
        stream: Arc<MuxStream>,
        device_id: Option<DeviceId>,
        ctx: RpcContext,
    ) {
        self.bridge
            .target_terminal_records(stream, device_id, ctx)
            .await;
    }

    pub(crate) async fn status(&self) -> (RemoteStatus, EnvironmentId) {
        (
            RemoteStatus {
                protocol_version: newest_protocol(),
                app_version: self.config.app_version.clone(),
                features: self.config.features.clone(),
                allow_remote_writes: self.config.allow_remote_writes,
            },
            self.identity.local_environment_id().await,
        )
    }

    pub(crate) fn can_update(&self) -> bool {
        self.config.remote_updater.is_some()
    }

    pub(crate) async fn verify_update(
        &self,
        target_generation: &str,
        source_environment: &EnvironmentId,
        source_generation: &str,
        source_key: &[u8; POINT_SIZE],
    ) -> Result<(), LinkChanged> {
        let verified_link = check_remote_computer_link(
            self.identity.as_ref(),
            target_generation,
            source_environment,
            source_generation,
            source_key,
        )
        .await?;
        if !link_still_current(self.identity.as_ref(), &verified_link).await {
            return Err(LinkChanged::Stale);
        }
        Ok(())
    }

    pub(crate) fn start_update(&self) {
        if let Some(updater) = &self.config.remote_updater {
            let listening_port = url::Url::parse(&self.config.workbench_origin)
                .ok()
                .and_then(|url| url.port())
                .filter(|&port| port > 0);
            updater.start(&self.config.tasks, listening_port);
        }
    }
}
