//! `sigo.environment.v1.EnvironmentService`: negotiation, keepalive, status, diagnostics,
//! restart handoff, Environment mutation, and link refresh.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use sigo_protocol::environment::v1::DaemonDescriptor;
use sigo_protocol::environment::v1::{
    DiagnosticsRequest, DiagnosticsResponse, EnvironmentHeartbeat, EnvironmentMutationAction,
    EnvironmentMutationOutcome, EnvironmentService, EnvironmentSnapshotReason,
    EnvironmentStreamService, HelloRequest, HelloResponse, HostActivity, MutateEnvironmentRequest,
    MutateEnvironmentResponse, PingRequest, PingResponse, PrepareRestartRequest,
    PrepareRestartResponse, RefreshLinkRequest, RefreshLinkResponse, ReportUpdateRequest,
    ReportUpdateResponse, RequestUpdateRequest, RequestUpdateResponse, StatusRequest,
    StatusResponse, StreamEnvironmentRequest, StreamEnvironmentResponse, UpdateStage,
    WatchActivityRequest, WatchActivityResponse, WatchUpdateRequestsRequest,
    WatchUpdateRequestsResponse, stream_environment_response,
};
use sigo_protocol::negotiate_hello;
use sigo_rpc::{ResponseSink, StatusCode, Trailer};
use sigo_types::error::{DomainError, codes};
use sigo_types::time::{Clock, SystemClock};
use tokio::sync::{broadcast, oneshot, watch};

use crate::computer::{handle_mutate_environment, handle_refresh_link};
use crate::computer_update::ComputerUpdates;
use crate::explainer_outbox::sees_publications;
use crate::relay_link::{RelayState, read_environment_snapshot};
use crate::rpc_auth::{DaemonAuthorizer, LocalOwnerCtx, PublicCtx, TrustedRelayCtx, WorkbenchCtx};
use crate::rpc_server::RestartRequest;
use crate::streams::TerminalStreamManager;
use sigo_host_core::{EndedLink, LinkEnd, SupervisionRegistry};
use sigo_inbox::{
    AgentProjectionManager, ApprovalExecutionOutcome, OperationApprovalFacts, OperationApprovals,
};

const ENVIRONMENT_STREAM_HEARTBEAT_INTERVAL: Duration = Duration::from_secs(15);

/// Constructor-injected host dependencies of the `EnvironmentService` and
/// `EnvironmentStreamService` implementations.
pub(crate) struct EnvironmentDeps {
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
    pub streams: TerminalStreamManager,
    pub operation_approvals: OperationApprovals,
    pub restart_tx: Option<tokio::sync::mpsc::UnboundedSender<RestartRequest>>,
    pub allow_remote_writes: bool,
    pub agents: AgentProjectionManager,
    pub activity: watch::Receiver<HostActivity>,
    pub updates: ComputerUpdates,
}

impl EnvironmentDeps {
    pub(crate) fn environment_id(&self) -> String {
        read_environment_snapshot(&self.state_dir)
            .ok()
            .flatten()
            .map(|s| s.environment_id)
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| self.streams.local_environment_id())
    }

    pub(crate) fn descriptor(&self) -> DaemonDescriptor {
        DaemonDescriptor {
            environment_id: self.environment_id(),
            app_version: self.app_version.clone(),
            protocol_versions: self.protocol_versions.to_vec(),
            features: self.features.clone(),
            pid: self.pid,
            started_at_ms: self.started_at_ms,
            host: self.host.clone(),
        }
    }
}

pub(crate) struct Environment {
    state: Arc<EnvironmentDeps>,
}

impl Environment {
    pub(crate) fn new(state: Arc<EnvironmentDeps>) -> Self {
        Self { state }
    }
}

impl EnvironmentService<DaemonAuthorizer> for Environment {
    fn hello(
        &self,
        caller: PublicCtx,
        request: HelloRequest,
    ) -> impl Future<Output = Result<HelloResponse, Trailer>> + Send {
        std::future::ready({
            let state = &self.state;
            match negotiate_hello(
                &request.protocol_versions,
                &request.features,
                state.protocol_versions,
                &state.features,
            ) {
                Ok((protocol_version, features)) => Ok(HelloResponse {
                    protocol_version,
                    app_version: state.app_version.clone(),
                    features,
                    daemon: caller.is_trusted().then(|| state.descriptor()),
                    degraded: if caller.is_trusted() {
                        state.supervision.snapshot()
                    } else {
                        Vec::new()
                    },
                }),
                Err(domain_code) => {
                    let message = if domain_code == codes::UPDATE_CLIENT {
                        "Update the CLI to negotiate with the Host daemon."
                    } else {
                        "Update the Host daemon to negotiate with the CLI."
                    };
                    let mut details =
                        HashMap::from([("daemon_version".to_owned(), state.app_version.clone())]);
                    // Additive, and only for a device that `RequestUpdate` admits.
                    if caller.is_trusted() && state.allow_remote_writes && state.updates.available()
                    {
                        details.insert("can_update".to_owned(), "true".to_owned());
                    }
                    Err(
                        Trailer::error(StatusCode::FailedPrecondition, domain_code, message)
                            .with_details(details),
                    )
                }
            }
        })
    }

    fn ping(
        &self,
        _caller: PublicCtx,
        _request: PingRequest,
    ) -> impl Future<Output = Result<PingResponse, Trailer>> + Send {
        std::future::ready(Ok(PingResponse {}))
    }

    fn status(
        &self,
        _caller: LocalOwnerCtx,
        _request: StatusRequest,
    ) -> impl Future<Output = Result<StatusResponse, Trailer>> + Send {
        std::future::ready({
            let state = &self.state;
            let snapshot = read_environment_snapshot(&state.state_dir).ok().flatten();
            let (link_state, service_origin, trusted_devices) = match snapshot {
                None => ("not_linked", String::new(), 0),
                Some(s) => (
                    EndedLink::link_state(s.ended),
                    s.service_origin,
                    s.trusted_devices,
                ),
            };
            Ok(StatusResponse {
                daemon: Some(state.descriptor()),
                link_state: link_state.to_owned(),
                service_origin,
                trusted_devices,
                workbench_origin: state.workbench_origin.clone(),
                degraded: state.supervision.snapshot(),
                activity: Some(*state.activity.borrow() as i32),
            })
        })
    }

    async fn watch_activity(
        &self,
        caller: LocalOwnerCtx,
        _request: WatchActivityRequest,
        responses: ResponseSink<WatchActivityResponse>,
    ) -> Result<(), Trailer> {
        let ctx = caller.call();
        let mut activity = self.state.activity.clone();
        loop {
            let response = WatchActivityResponse {
                activity: *activity.borrow_and_update() as i32,
            };
            if responses.send(&response).await.is_err() {
                return Ok(());
            }
            tokio::select! {
                () = ctx.cancelled() => return Ok(()),
                // The supervisor goes away only when the daemon stops.
                changed = activity.changed() => if changed.is_err() {
                    return Ok(());
                },
            }
        }
    }

    async fn request_update(
        &self,
        caller: TrustedRelayCtx,
        _request: RequestUpdateRequest,
        responses: ResponseSink<RequestUpdateResponse>,
    ) -> Result<(), Trailer> {
        let ctx = caller.call();
        let updates = &self.state.updates;
        if !updates.available() {
            return Err(Trailer::error(
                StatusCode::FailedPrecondition,
                codes::UPDATE_UNAVAILABLE,
                "The Sigo app is not installed on this computer.",
            ));
        }
        let mut stages = updates.request();
        loop {
            let stage = (*stages.borrow_and_update()).unwrap_or(UpdateStage::Checking);
            let response = RequestUpdateResponse {
                stage: stage as i32,
            };
            if responses.send(&response).await.is_err()
                || matches!(stage, UpdateStage::UpToDate | UpdateStage::Failed)
            {
                return Ok(());
            }
            tokio::select! {
                // The update goes on without the device that asked.
                () = ctx.cancelled() => return Ok(()),
                () = updates.next(&mut stages) => {}
            }
        }
    }

    async fn watch_update_requests(
        &self,
        caller: LocalOwnerCtx,
        _request: WatchUpdateRequestsRequest,
        responses: ResponseSink<WatchUpdateRequestsResponse>,
    ) -> Result<(), Trailer> {
        let ctx = caller.call();
        let mut app = self.state.updates.serve();
        loop {
            tokio::select! {
                () = ctx.cancelled() => return Ok(()),
                () = app.requested() => {}
            }
            if responses
                .send(&WatchUpdateRequestsResponse {})
                .await
                .is_err()
            {
                return Ok(());
            }
        }
    }

    fn report_update(
        &self,
        _caller: LocalOwnerCtx,
        request: ReportUpdateRequest,
    ) -> impl Future<Output = Result<ReportUpdateResponse, Trailer>> + Send {
        self.state.updates.report(request.stage());
        std::future::ready(Ok(ReportUpdateResponse {}))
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

    async fn prepare_restart(
        &self,
        _caller: LocalOwnerCtx,
        request: PrepareRestartRequest,
    ) -> Result<PrepareRestartResponse, Trailer> {
        let Some(tx) = &self.state.restart_tx else {
            return Err(Trailer::error(
                StatusCode::Unimplemented,
                "",
                "Planned restart handoff is not enabled for this daemon instance.",
            ));
        };
        let (reply_tx, reply_rx) = oneshot::channel();
        let next_executable =
            (!request.next_executable.is_empty()).then_some(request.next_executable);
        tx.send(RestartRequest {
            next_executable,
            reply: reply_tx,
        })
        .map_err(|_| {
            Trailer::error(
                StatusCode::Unavailable,
                "",
                "Daemon is already shutting down.",
            )
        })?;
        match reply_rx.await {
            Ok(Ok(resp)) => Ok(resp),
            Ok(Err(err)) => Err(Trailer::from(DomainError::from(err))),
            Err(_) => Err(Trailer::error(
                StatusCode::Unavailable,
                "",
                "Daemon restart aborted.",
            )),
        }
    }

    async fn mutate_environment(
        &self,
        caller: LocalOwnerCtx,
        request: MutateEnvironmentRequest,
    ) -> Result<MutateEnvironmentResponse, Trailer> {
        let state = &self.state;
        let action = EnvironmentMutationAction::try_from(request.action)
            .unwrap_or(EnvironmentMutationAction::Unspecified);
        let is_local = request.environment_id == state.environment_id();
        if is_local && action == EnvironmentMutationAction::Rename {
            return Ok(handle_mutate_environment(
                &state.state_dir,
                state.allow_remote_writes,
                &state.relay_state,
                request,
            )
            .await);
        }
        if !is_local && !state.allow_remote_writes {
            return Ok(MutateEnvironmentResponse {
                outcome: EnvironmentMutationOutcome::Error as i32,
                error_code: codes::REMOTE_WRITE_DISABLED.to_owned(),
            });
        }
        if matches!(
            action,
            EnvironmentMutationAction::Rename | EnvironmentMutationAction::Unlink
        ) {
            let action_label = if action == EnvironmentMutationAction::Rename {
                format!("Rename Computer to {}", request.name)
            } else {
                "Unlink Computer".to_owned()
            };
            let facts = OperationApprovalFacts {
                action: action_label,
                target: request.environment_id.clone(),
            };
            let immediate_state = Arc::clone(state);
            let immediate_req = request.clone();
            let deferred_state = Arc::clone(state);
            let deferred_req = request;
            return state
                .operation_approvals
                .admit(
                    &crate::inbox_wiring::inbox_peer(caller.peer()),
                    facts,
                    move || async move {
                        handle_mutate_environment(
                            &immediate_state.state_dir,
                            immediate_state.allow_remote_writes,
                            &immediate_state.relay_state,
                            immediate_req,
                        )
                        .await
                    },
                    move || async move {
                        let res = handle_mutate_environment(
                            &deferred_state.state_dir,
                            deferred_state.allow_remote_writes,
                            &deferred_state.relay_state,
                            deferred_req,
                        )
                        .await;
                        let outcome = EnvironmentMutationOutcome::try_from(res.outcome)
                            .unwrap_or(EnvironmentMutationOutcome::Unspecified);
                        if matches!(
                            outcome,
                            EnvironmentMutationOutcome::Renamed
                                | EnvironmentMutationOutcome::Unlinked
                        ) {
                            ApprovalExecutionOutcome::Succeeded
                        } else if res.error_code == codes::UNCONFIRMED {
                            ApprovalExecutionOutcome::OutcomeUnknown
                        } else {
                            ApprovalExecutionOutcome::Unavailable
                        }
                    },
                )
                .await
                .map_err(sigo_inbox::OperationAdmissionError::into_trailer);
        }
        Ok(handle_mutate_environment(
            &state.state_dir,
            state.allow_remote_writes,
            &state.relay_state,
            request,
        )
        .await)
    }

    fn refresh_link(
        &self,
        _caller: LocalOwnerCtx,
        _request: RefreshLinkRequest,
    ) -> impl Future<Output = Result<RefreshLinkResponse, Trailer>> + Send {
        std::future::ready(Ok(handle_refresh_link(
            &self.state.state_dir,
            &self.state.relay_state,
        )))
    }
}

/// Generated `sigo.environment.v1.EnvironmentStreamService` implementation (ADR-0081).
pub(crate) struct EnvironmentStream {
    state: Arc<EnvironmentDeps>,
}

impl EnvironmentStream {
    pub(crate) fn new(state: Arc<EnvironmentDeps>) -> Self {
        Self { state }
    }
}

/// Whether the user has to take the place of this computer back (ADR-0100).
fn is_superseded(state_dir: &Path) -> bool {
    let link = read_environment_snapshot(state_dir).ok().flatten();
    link.and_then(|link| link.ended)
        .is_some_and(|ended| ended.reason == LinkEnd::Superseded)
}

fn response_revision_and_gen(resp: &StreamEnvironmentResponse) -> Option<(u64, u64)> {
    match resp.event.as_ref()? {
        stream_environment_response::Event::Snapshot(s) => Some((s.revision, s.generation)),
        stream_environment_response::Event::Delta(d) => Some((d.revision, d.generation)),
        stream_environment_response::Event::Status(s) => Some((s.revision, s.generation)),
        stream_environment_response::Event::Heartbeat(h) => Some((h.revision, h.generation)),
        stream_environment_response::Event::CaughtUp(_)
        | stream_environment_response::Event::ExplainerReady(_) => None,
    }
}

impl EnvironmentStreamService<DaemonAuthorizer> for EnvironmentStream {
    async fn stream_environment(
        &self,
        caller: WorkbenchCtx,
        request: StreamEnvironmentRequest,
        responses: ResponseSink<StreamEnvironmentResponse>,
    ) -> Result<(), Trailer> {
        let ctx = caller.call();
        self.state.agents.ensure_started();

        let environment_id = self.state.environment_id();
        let hub = self.state.streams.environment_projection().clone();
        let Some((initial_frames, mut last_revision, mut last_generation, mut event_rx)) = hub
            .subscribe_with_resume(
                &self.state.streams.stream_handle(),
                &environment_id,
                request.resume_cursor.as_ref(),
            )
            .await
        else {
            return Err(Trailer::error(
                StatusCode::Unavailable,
                codes::CORE_UNAVAILABLE,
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
                () = ctx.cancelled() => break,
                changed = selection_rx.changed() => {
                    if changed.is_ok() {
                        break;
                    }
                }
                _ = heartbeat.tick() => {
                    let hb = StreamEnvironmentResponse {
                        event: Some(stream_environment_response::Event::Heartbeat(
                            EnvironmentHeartbeat {
                                revision: last_revision,
                                generation: last_generation,
                                at_ms: SystemClock.now().0,
                                superseded: is_superseded(&self.state.state_dir),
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
                            if matches!(
                                msg.event,
                                Some(stream_environment_response::Event::ExplainerReady(_))
                            ) && !sees_publications(&self.state.state_dir, caller.caller())
                            {
                                continue;
                            }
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
