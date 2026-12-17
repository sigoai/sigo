//! `sigo.environment.v1.EnvironmentService`: negotiation, status, and diagnostics.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use sigo_protocol::environment::v1::{
    DiagnosticsRequest, DiagnosticsResponse, EnvironmentHeartbeat, EnvironmentService,
    EnvironmentSnapshotReason, EnvironmentStreamService, HelloRequest, HelloResponse,
    StatusRequest, StatusResponse, StreamEnvironmentRequest, StreamEnvironmentResponse,
    stream_environment_response,
};
use sigo_protocol::{DOMAIN_CODE_CORE_UNAVAILABLE, SUPPORTED_PROTOCOL_VERSIONS, negotiate_hello};
use sigo_rpc::{ResponseSink, StatusCode, Trailer};
use sigo_types::time::{Clock, SystemClock};
use tokio::sync::broadcast;

use crate::relay_link::read_environment_snapshot;
use crate::rpc_auth::{DaemonAuthorizer, LocalOwnerCtx, PublicCtx, WorkbenchCtx};
use crate::rpc_server::DaemonRpcState;

const ENVIRONMENT_STREAM_HEARTBEAT_INTERVAL: Duration = Duration::from_secs(15);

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

/// Generated `sigo.environment.v1.EnvironmentStreamService` implementation (ADR-0081).
pub struct EnvironmentStream {
    state: Arc<DaemonRpcState>,
}

impl EnvironmentStream {
    pub fn new(state: Arc<DaemonRpcState>) -> Self {
        Self { state }
    }
}

fn response_revision_and_gen(resp: &StreamEnvironmentResponse) -> Option<(u64, u64)> {
    match resp.event.as_ref()? {
        stream_environment_response::Event::Snapshot(s) => Some((s.revision, s.generation)),
        stream_environment_response::Event::Delta(d) => Some((d.revision, d.generation)),
        stream_environment_response::Event::Status(s) => Some((s.revision, s.generation)),
        stream_environment_response::Event::Heartbeat(h) => Some((h.revision, h.generation)),
        stream_environment_response::Event::CaughtUp(_) => None,
    }
}

impl EnvironmentStreamService<DaemonAuthorizer> for EnvironmentStream {
    async fn stream_environment(
        &self,
        caller: WorkbenchCtx,
        request: StreamEnvironmentRequest,
        responses: ResponseSink<StreamEnvironmentResponse>,
    ) -> Result<(), Trailer> {
        let mut revocation_rx = caller
            .caller()
            .relay_context()
            .and_then(|relay| relay.revocation_receiver());
        let ctx = caller.call();

        let environment_id = self.state.environment_id();
        let hub = self.state.streams.environment_projection().clone();
        let Some((initial_frames, mut last_revision, mut last_generation, mut event_rx)) = hub
            .subscribe_with_resume(
                &self.state.streams,
                &environment_id,
                request.resume_cursor.as_ref(),
            )
            .await
        else {
            return Err(Trailer::error(
                StatusCode::Unavailable,
                DOMAIN_CODE_CORE_UNAVAILABLE,
                "No reachable herdr-core instance.",
            ));
        };

        for frame in initial_frames {
            if responses.send(&frame).await.is_err() {
                return Ok(());
            }
        }

        let mut heartbeat = tokio::time::interval(ENVIRONMENT_STREAM_HEARTBEAT_INTERVAL);
        heartbeat.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        heartbeat.tick().await;
        let mut selection_rx = self
            .state
            .streams
            .core_manager()
            .subscribe_selection_changes();

        loop {
            tokio::select! {
                _ = ctx.cancelled() => break,
                changed = selection_rx.changed() => {
                    if changed.is_ok() {
                        break;
                    }
                }
                _ = async {
                    if let Some(ref mut rx) = revocation_rx {
                        let _ = rx.wait_for(|&revoked| revoked).await;
                    } else {
                        std::future::pending::<()>().await;
                    }
                }, if revocation_rx.is_some() => break,
                _ = heartbeat.tick() => {
                    let hb = StreamEnvironmentResponse {
                        event: Some(stream_environment_response::Event::Heartbeat(
                            EnvironmentHeartbeat {
                                revision: last_revision,
                                generation: last_generation,
                                at_ms: SystemClock.now().0,
                            },
                        )),
                    };
                    if responses.send(&hb).await.is_err() {
                        break;
                    }
                }
                received = event_rx.recv() => {
                    match received {
                        Ok(msg) => {
                            if let Some((rev, generation)) = response_revision_and_gen(&msg) {
                                if generation < last_generation
                                    || (generation == last_generation && rev <= last_revision)
                                {
                                    continue;
                                }
                                last_revision = rev;
                                last_generation = generation;
                            }
                            if responses.send(&msg).await.is_err() {
                                break;
                            }
                        }
                        Err(broadcast::error::RecvError::Lagged(_)) => {
                            if let Some(snap) = hub.current_snapshot(
                                &environment_id,
                                EnvironmentSnapshotReason::Lagged,
                            ) {
                                last_revision = snap.revision;
                                last_generation = snap.generation;
                                let msg = StreamEnvironmentResponse {
                                    event: Some(stream_environment_response::Event::Snapshot(snap)),
                                };
                                if responses.send(&msg).await.is_err() {
                                    break;
                                }
                            }
                        }
                        Err(broadcast::error::RecvError::Closed) => break,
                    }
                }
            }
        }

        Ok(())
    }
}
