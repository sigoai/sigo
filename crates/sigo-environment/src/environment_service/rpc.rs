use super::{Environment, EnvironmentDeps, EnvironmentStream, is_superseded};
use crate::RestartRequest;
use crate::computer_update::UpdateStage;
use sigo_environment_store::EndedLink;
use sigo_inbox::{ApprovalExecutionOutcome, OperationApprovalFacts};
use std::sync::Arc;
use tokio::sync::{broadcast, oneshot};
const ENVIRONMENT_STREAM_HEARTBEAT_INTERVAL: Duration = Duration::from_secs(15);

fn activity_code(activity: sigo_host_state::HostActivity) -> i32 {
    use sigo_host_state::HostActivity;
    use sigo_protocol::environment::v1::HostActivity as Wire;
    match activity {
        HostActivity::Idle => Wire::Idle as i32,
        HostActivity::BotTurnRunning => Wire::BotTurnRunning as i32,
    }
}

const fn wire_stage(stage: UpdateStage) -> WireUpdateStage {
    match stage {
        UpdateStage::Checking => WireUpdateStage::Checking,
        UpdateStage::Downloading => WireUpdateStage::Downloading,
        UpdateStage::Installing => WireUpdateStage::Installing,
        UpdateStage::UpToDate => WireUpdateStage::UpToDate,
        UpdateStage::Failed => WireUpdateStage::Failed,
    }
}

/// A stage from a newer app counts as not reported.
const fn reported_stage(stage: WireUpdateStage) -> Option<UpdateStage> {
    match stage {
        WireUpdateStage::Unspecified => None,
        WireUpdateStage::Checking => Some(UpdateStage::Checking),
        WireUpdateStage::Downloading => Some(UpdateStage::Downloading),
        WireUpdateStage::Installing => Some(UpdateStage::Installing),
        WireUpdateStage::UpToDate => Some(UpdateStage::UpToDate),
        WireUpdateStage::Failed => Some(UpdateStage::Failed),
    }
}

pub fn relay_health(
    health: sigo_relay_host::RelayHealth,
) -> sigo_protocol::environment::v1::RelayHealthState {
    use sigo_protocol::environment::v1::RelayHealthState;
    use sigo_relay_host::RelayHealth;
    match health {
        RelayHealth::Unconfigured => RelayHealthState::Unconfigured,
        RelayHealth::Disconnected => RelayHealthState::Disconnected,
        RelayHealth::Connected => RelayHealthState::Connected,
        RelayHealth::Unknown => RelayHealthState::Unknown,
    }
}

impl EnvironmentDeps {
    pub(crate) async fn descriptor(&self) -> DaemonDescriptor {
        DaemonDescriptor {
            environment_id: self.environment_id().await.into_inner(),
            app_version: self.app_version.clone(),
            protocol_versions: self.protocol_versions.to_vec(),
            features: self.features.clone(),
            pid: self.pid,
            started_at_ms: self.started_at_ms,
            host: self.host.clone(),
        }
    }
}
use std::collections::HashMap;
use std::time::Duration;

use sigo_protocol::environment::v1::DaemonDescriptor;
use sigo_protocol::environment::v1::{
    DiagnosticsRequest, DiagnosticsResponse, EnvironmentHeartbeat, EnvironmentMutationAction,
    EnvironmentMutationOutcome, EnvironmentService, EnvironmentStreamService, HelloRequest,
    HelloResponse, MutateEnvironmentRequest, MutateEnvironmentResponse, PingRequest, PingResponse,
    PrepareRestartRequest, PrepareRestartResponse, RefreshLinkRequest, RefreshLinkResponse,
    ReportUpdateRequest, ReportUpdateResponse, RequestUpdateRequest, RequestUpdateResponse,
    StatusRequest, StatusResponse, StreamEnvironmentRequest, StreamEnvironmentResponse,
    UpdateStage as WireUpdateStage, WatchActivityRequest, WatchActivityResponse,
    WatchUpdateRequestsRequest, WatchUpdateRequestsResponse, stream_environment_response,
};
use sigo_protocol::negotiate_hello;
use sigo_rpc::{ResponseSink, StatusCode, Trailer};
use sigo_types::error::{DomainError, codes};
use sigo_types::time::{Clock, SystemClock};

use crate::computer::{Action, Mutation, Outcome, handle_mutate_environment, handle_refresh_link};
use sigo_access::{DaemonAuthorizer, LocalOwnerCtx, PublicCtx, TrustedRelayCtx, WorkbenchCtx};
use sigo_explainers::sees_publications;

fn mutation_response(result: Outcome) -> MutateEnvironmentResponse {
    let (outcome, error_code) = match result {
        Outcome::Renamed => (EnvironmentMutationOutcome::Renamed, String::new()),
        Outcome::Unlinked => (EnvironmentMutationOutcome::Unlinked, String::new()),
        Outcome::Error(code) => (EnvironmentMutationOutcome::Error, code),
    };
    MutateEnvironmentResponse {
        outcome: outcome as i32,
        error_code,
    }
}

impl EnvironmentService<DaemonAuthorizer> for Environment {
    async fn hello(
        &self,
        caller: PublicCtx,
        request: HelloRequest,
    ) -> Result<HelloResponse, Trailer> {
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
                daemon: if caller.is_trusted() {
                    Some(state.descriptor().await)
                } else {
                    None
                },
                degraded: if caller.is_trusted() {
                    crate::supervision_rpc::degraded_snapshot(&state.supervision)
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
                if caller.is_trusted() && state.allow_remote_writes && state.updates.available() {
                    details.insert("can_update".to_owned(), "true".to_owned());
                }
                Err(
                    Trailer::error(StatusCode::FailedPrecondition, domain_code, message)
                        .with_details(details),
                )
            }
        }
    }

    fn ping(
        &self,
        _caller: PublicCtx,
        _request: PingRequest,
    ) -> impl Future<Output = Result<PingResponse, Trailer>> + Send {
        std::future::ready(Ok(PingResponse {}))
    }

    async fn status(
        &self,
        _caller: LocalOwnerCtx,
        _request: StatusRequest,
    ) -> Result<StatusResponse, Trailer> {
        let state = &self.state;
        let snapshot = sigo_environment_store::EnvironmentStore::new(&state.state_dir)
            .read_link_snapshot()
            .await
            .ok()
            .flatten();
        let (link_state, service_origin, trusted_devices) = match snapshot {
            None => ("not_linked", String::new(), 0),
            Some(s) => (
                EndedLink::link_state(s.ended),
                s.service_origin,
                state.offline_access.trusted_device_count().await,
            ),
        };
        Ok(StatusResponse {
            daemon: Some(state.descriptor().await),
            link_state: link_state.to_owned(),
            service_origin,
            trusted_devices,
            workbench_origin: state.workbench_origin.clone(),
            degraded: crate::supervision_rpc::degraded_snapshot(&state.supervision),
            activity: Some(activity_code(*state.activity.borrow())),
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
                activity: activity_code(*activity.borrow_and_update()),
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
                stage: wire_stage(stage) as i32,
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
        if let Some(stage) = reported_stage(request.stage()) {
            self.state.updates.report(stage);
        }
        std::future::ready(Ok(ReportUpdateResponse {}))
    }

    /// Probes `herdr-core` on demand.
    async fn diagnostics(
        &self,
        _caller: LocalOwnerCtx,
        _request: DiagnosticsRequest,
    ) -> Result<DiagnosticsResponse, Trailer> {
        let state = &self.state;
        let core = state.core_manager.diagnostics().await;
        Ok(DiagnosticsResponse {
            daemon: Some(state.descriptor().await),
            core: Some(core),
            relay: relay_health(state.relay_state.get()) as i32,
            degraded: crate::supervision_rpc::degraded_snapshot(&state.supervision),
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
        tx.try_send(RestartRequest {
            next_executable,
            reply: reply_tx,
        })
        .map_err(|error| {
            let message = match error {
                tokio::sync::mpsc::error::TrySendError::Full(_) => {
                    "A daemon restart is already pending. Wait for it to finish."
                }
                tokio::sync::mpsc::error::TrySendError::Closed(_) => {
                    "Daemon is already shutting down."
                }
            };
            Trailer::error(StatusCode::Unavailable, "", message)
        })?;
        match reply_rx.await {
            Ok(Ok(resp)) => Ok(PrepareRestartResponse {
                new_pid: resp.new_pid,
                transferred_streams: resp.transferred_streams,
                listener_inherited: resp.listener_inherited,
            }),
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
        let is_local = request.environment_id == state.environment_id().await.as_str();
        let target = request.environment_id.clone();
        let request = Mutation {
            action: match action {
                EnvironmentMutationAction::Rename => Action::Rename,
                EnvironmentMutationAction::Unlink => Action::Unlink,
                EnvironmentMutationAction::Unspecified => Action::Invalid,
            },
            environment_id: request.environment_id.parse().ok(),
            service_origin: request.service_origin,
            name: request.name,
            generation: request.generation,
            bearer: request.bearer.into(),
        };
        if is_local && action == EnvironmentMutationAction::Rename {
            return Ok(mutation_response(
                handle_mutate_environment(
                    &state.state_dir,
                    state.allow_remote_writes,
                    &state.relay_state,
                    request,
                )
                .await,
            ));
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
                target,
            };
            let immediate_state = Arc::clone(state);
            let immediate_req = request.clone();
            let deferred_state = Arc::clone(state);
            let deferred_req = request;
            return state
                .operation_approvals
                .admit(
                    caller.peer(),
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
                        match res {
                            Outcome::Renamed | Outcome::Unlinked => {
                                ApprovalExecutionOutcome::Succeeded
                            }
                            Outcome::Error(code) if code == codes::UNCONFIRMED => {
                                ApprovalExecutionOutcome::OutcomeUnknown
                            }
                            Outcome::Error(_) => ApprovalExecutionOutcome::Unavailable,
                        }
                    },
                )
                .await
                .map(mutation_response)
                .map_err(sigo_inbox::OperationAdmissionError::into_trailer);
        }
        Ok(mutation_response(
            handle_mutate_environment(
                &state.state_dir,
                state.allow_remote_writes,
                &state.relay_state,
                request,
            )
            .await,
        ))
    }

    async fn refresh_link(
        &self,
        _caller: LocalOwnerCtx,
        _request: RefreshLinkRequest,
    ) -> Result<RefreshLinkResponse, Trailer> {
        let status = handle_refresh_link(&self.state.state_dir, &self.state.relay_state).await;
        Ok(RefreshLinkResponse {
            link_state: status.link_state,
            environment_id: status
                .environment_id
                .map_or_else(String::new, sigo_types::id::EnvironmentId::into_inner),
            service_origin: status.service_origin,
        })
    }
}

/// Generated `sigo.environment.v1.EnvironmentStreamService` implementation (ADR-0081).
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

        let environment_id = self.state.environment_id().await;
        let hub = self.state.environment_projection.clone();
        let cursor = request.resume_cursor.map(Into::into);
        let Some((initial_frames, mut last_revision, mut last_generation, mut event_rx)) = hub
            .subscribe_with_resume(&self.state.streams, &environment_id, cursor.as_ref())
            .await
        else {
            return Err(Trailer::error(
                StatusCode::Unavailable,
                codes::CORE_UNAVAILABLE,
                "No reachable herdr-core instance.",
            ));
        };

        for frame in initial_frames {
            if responses.send(&frame.into()).await.is_err() {
                return Ok(());
            }
        }

        let mut heartbeat = tokio::time::interval(ENVIRONMENT_STREAM_HEARTBEAT_INTERVAL);
        heartbeat.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        heartbeat.tick().await;
        let mut selection_rx = self.state.core_manager.subscribe_selection_changes();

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
                                superseded: is_superseded(&self.state.state_dir).await,
                            },
                        )),
                    };
                    if responses.send(&hb).await.is_err() {
                        break;
                    }
                }
                received = event_rx.recv() => {
                    match received {
                        Ok(event) => {
                            let msg: StreamEnvironmentResponse = event.into();
                            if matches!(
                                msg.event,
                                Some(stream_environment_response::Event::ExplainerReady(_))
                            ) && !sees_publications(&sigo_environment_store::EnvironmentStore::new(&self.state.state_dir), caller.caller()).await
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
                                sigo_workbench::EnvironmentSnapshotReason::Lagged,
                            ).await {
                                last_revision = snap.revision;
                                last_generation = snap.generation;
                                let msg = StreamEnvironmentResponse {
                                    event: Some(stream_environment_response::Event::Snapshot(snap.into())),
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
