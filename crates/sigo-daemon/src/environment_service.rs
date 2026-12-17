//! `sigo.environment.v1.EnvironmentService`: negotiation, status, and diagnostics.

use std::collections::HashMap;
use std::sync::Arc;

use sigo_protocol::environment::v1::{
    DiagnosticsRequest, DiagnosticsResponse, EnvironmentService, HelloRequest, HelloResponse,
    StatusRequest, StatusResponse,
};
use sigo_protocol::{SUPPORTED_PROTOCOL_VERSIONS, negotiate_hello};
use sigo_rpc::{StatusCode, Trailer};

use crate::relay_link::read_environment_snapshot;
use crate::rpc_auth::{DaemonAuthorizer, LocalOwnerCtx, PublicCtx};
use crate::rpc_server::DaemonRpcState;

pub struct Environment {
    state: Arc<DaemonRpcState>,
}

impl Environment {
    pub fn new(state: Arc<DaemonRpcState>) -> Self {
        Self { state }
    }
}

impl EnvironmentService<DaemonAuthorizer> for Environment {
    async fn hello(
        &self,
        _caller: PublicCtx,
        request: HelloRequest,
    ) -> Result<HelloResponse, Trailer> {
        let state = &self.state;
        match negotiate_hello(
            &request.protocol_versions,
            &request.features,
            SUPPORTED_PROTOCOL_VERSIONS,
            &state.features,
        ) {
            Ok((protocol_version, features)) => Ok(HelloResponse {
                protocol_version,
                app_version: state.app_version.clone(),
                features,
                daemon: Some(state.descriptor()),
                degraded: state.supervision.snapshot(),
            }),
            Err(domain_code) => {
                let message = if domain_code == sigo_protocol::DOMAIN_CODE_UPDATE_CLIENT {
                    "Update the CLI to negotiate with the Host daemon."
                } else {
                    "Update the Host daemon to negotiate with the CLI."
                };
                let details =
                    HashMap::from([("daemon_version".to_owned(), state.app_version.clone())]);
                Err(
                    Trailer::error(StatusCode::FailedPrecondition, domain_code, message)
                        .with_details(details),
                )
            }
        }
    }

    async fn status(
        &self,
        _caller: LocalOwnerCtx,
        _request: StatusRequest,
    ) -> Result<StatusResponse, Trailer> {
        let state = &self.state;
        let snapshot = read_environment_snapshot(&state.state_dir).ok().flatten();
        let (link_state, service_origin, trusted_devices) = match snapshot {
            None => ("not_linked", String::new(), 0),
            Some(s) if s.unlinked_at.is_some() => ("unlinked", s.service_origin, s.trusted_devices),
            Some(s) => ("linked", s.service_origin, s.trusted_devices),
        };
        Ok(StatusResponse {
            daemon: Some(state.descriptor()),
            link_state: link_state.to_owned(),
            service_origin,
            trusted_devices,
            workbench_origin: state.workbench_origin.clone(),
            degraded: state.supervision.snapshot(),
        })
    }

    /// Probes `herdr-core` on demand.
    async fn diagnostics(
        &self,
        _caller: LocalOwnerCtx,
        _request: DiagnosticsRequest,
    ) -> Result<DiagnosticsResponse, Trailer> {
        let state = &self.state;
        let core = state.streams.core_manager().probe_diagnostics().await;
        Ok(DiagnosticsResponse {
            daemon: Some(state.descriptor()),
            core: Some(core),
            relay: state.relay_state.get() as i32,
            degraded: state.supervision.snapshot(),
        })
    }
}
