//! Host daemon wiring and Port adapters for `sigo-terminal-streams` (ADR-0082 section 3).
//!
//! This module keeps the daemon-owned `CoreManager`, `AccountLinker`, and
//! `EnvironmentProjectionHub` and exposes their narrow `CoreHostPort` to the Layer 3 crate.

use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::Arc;

use sigo_channel::session::MuxStream;
#[cfg(unix)]
use sigo_platform::fd::InheritableFd;
use sigo_protocol::terminals::v1::{
    ExecProgramRequest, ExecProgramResponse, SendInputRequest, SendInputResponse,
};
use sigo_records::records::ControlHolder;
use sigo_rpc::RpcContext;
#[cfg(unix)]
use sigo_terminal_streams::HandoffCore;
#[cfg(unix)]
use sigo_terminal_streams::HandoffStream;
use sigo_terminal_streams::{
    Config, CoreHostPort, CoreStreamEvent, LatencyTracer, PowerSignal, TerminalStreams,
};
use tokio::sync::watch;

use crate::account_link::AccountLinker;
use crate::core_manage::CoreManager;
use crate::core_probe::CoreConfig;
use crate::environment_projection::EnvironmentProjectionHub;
use crate::relay_link::RelayState;
use sigo_host_core::SupervisionRegistry;

struct DaemonCoreHostPort {
    core_manager: CoreManager,
    environment_projection: EnvironmentProjectionHub,
}

impl CoreHostPort for DaemonCoreHostPort {
    fn resolved_sockets(&self) -> Vec<PathBuf> {
        self.core_manager.resolved_sockets()
    }

    fn is_suspended(&self) -> bool {
        self.core_manager.is_suspended()
    }

    fn subscribe_power(&self) -> watch::Receiver<PowerSignal> {
        self.core_manager.subscribe_power()
    }

    fn log_connected(&self, sockets: &[PathBuf]) {
        self.core_manager.log().record_connected(sockets);
    }

    fn log_unreachable(
        &self,
        sockets: &[PathBuf],
        stage: &'static str,
        code: &str,
        elapsed_ms: Option<u32>,
    ) {
        self.core_manager
            .log()
            .record_unreachable(sockets, stage, code, elapsed_ms);
    }

    fn notify_core_lost(&self, stage: &str, code: &str) {
        self.environment_projection.notify_core_lost(stage, code);
    }
}

/// Daemon-facing terminal stream handle with host services attached.
#[derive(Clone)]
pub struct TerminalStreamManager {
    inner: TerminalStreams,
    core_manager: CoreManager,
    account_linker: AccountLinker,
    environment_projection: EnvironmentProjectionHub,
}

impl TerminalStreamManager {
    pub fn new(state_dir: PathBuf, core_config: CoreConfig) -> Self {
        let (_shutdown_tx, shutdown_rx) = watch::channel(false);
        let core_manager =
            CoreManager::new(state_dir.clone(), &core_config, SupervisionRegistry::new());
        let account_linker = AccountLinker::new(state_dir.clone(), RelayState::new(), shutdown_rx);
        Self::with_services(state_dir, core_config, core_manager, account_linker)
    }

    pub fn with_services(
        state_dir: PathBuf,
        _core_config: CoreConfig,
        core_manager: CoreManager,
        account_linker: AccountLinker,
    ) -> Self {
        let environment_projection = EnvironmentProjectionHub::new();
        let host: Arc<dyn CoreHostPort> = Arc::new(DaemonCoreHostPort {
            core_manager: core_manager.clone(),
            environment_projection: environment_projection.clone(),
        });
        let inner = TerminalStreams::new(Config::new(state_dir), host);
        Self {
            inner,
            core_manager,
            account_linker,
            environment_projection,
        }
    }

    pub fn core_manager(&self) -> &CoreManager {
        &self.core_manager
    }

    pub fn account_linker(&self) -> &AccountLinker {
        &self.account_linker
    }

    pub fn environment_projection(&self) -> &EnvironmentProjectionHub {
        &self.environment_projection
    }

    pub fn stream_handle(&self) -> TerminalStreams {
        self.inner.clone()
    }

    pub fn set_blocked_machines(&self, host_core_id: &str, names: HashSet<String>) {
        self.inner.set_blocked_machines(host_core_id, names);
    }

    pub fn is_machine_blocked(&self, host_core_id: &str, machine_name: &str) -> bool {
        self.inner.is_machine_blocked(host_core_id, machine_name)
    }

    pub fn with_tracer(self, tracer: Arc<LatencyTracer>) -> Self {
        Self {
            inner: self.inner.with_tracer(tracer),
            core_manager: self.core_manager,
            account_linker: self.account_linker,
            environment_projection: self.environment_projection,
        }
    }

    pub fn tracer(&self) -> &Arc<LatencyTracer> {
        self.inner.tracer()
    }

    pub fn set_on_device_observe(&self, callback: sigo_terminal_streams::DeviceObserveCallback) {
        self.inner.set_on_device_observe(callback);
    }

    pub async fn is_observed_by_device(
        &self,
        environment_id: &str,
        core_id: &str,
        address: &str,
    ) -> bool {
        self.inner
            .is_observed_by_device(environment_id, core_id, address)
            .await
    }

    pub fn subscribe_events(&self) -> tokio::sync::broadcast::Receiver<CoreStreamEvent> {
        self.inner.subscribe_events()
    }

    pub fn daemon_id(&self) -> String {
        self.inner.daemon_id()
    }

    pub fn generation(&self) -> u64 {
        self.inner.generation()
    }

    pub fn local_environment_id(&self) -> String {
        self.inner.local_environment_id()
    }

    #[cfg(unix)]
    pub async fn adopt_handoff(&self, envelope: &sigo_terminal_streams::HandoffEnvelope) -> usize {
        self.inner.adopt_handoff(envelope).await
    }

    #[cfg(unix)]
    pub async fn export_for_handoff(
        &self,
    ) -> (Vec<HandoffCore>, Vec<HandoffStream>, Vec<InheritableFd>) {
        self.inner.export_for_handoff().await
    }

    pub async fn close_all(&self) {
        self.environment_projection.stop().await;
        self.inner.close_all().await;
    }

    pub async fn live_core_sessions(
        &self,
    ) -> Vec<(String, PathBuf, herdr_client::session::CoreSession)> {
        self.inner.live_core_sessions().await
    }

    pub async fn find_core_session(
        &self,
        core_id: &str,
    ) -> Option<(PathBuf, herdr_client::session::CoreSession)> {
        self.inner.find_core_session(core_id).await
    }

    pub(crate) async fn list_core_sessions(
        &self,
    ) -> Vec<(String, PathBuf, herdr_client::session::CoreSession)> {
        self.inner.live_core_sessions().await
    }

    pub async fn is_machine_target(&self, core_id: &str, address: &str) -> bool {
        self.inner.is_machine_target(core_id, address).await
    }

    pub async fn send_input(&self, request: SendInputRequest) -> SendInputResponse {
        self.inner.send_input(request).await
    }

    pub async fn exec_program(&self, request: ExecProgramRequest) -> ExecProgramResponse {
        self.inner.exec_program(request).await
    }

    pub async fn evict_resume_scope(&self, resume_scope: &str) {
        self.inner.evict_resume_scope(resume_scope).await;
    }

    pub async fn handle_records_stream_scoped_with_control(
        &self,
        stream: Arc<MuxStream>,
        holder: ControlHolder,
        resume_scope: String,
        ctx: RpcContext,
        allow_control: bool,
    ) {
        self.inner
            .handle_records_stream_scoped_with_control(
                stream,
                holder,
                resume_scope,
                ctx,
                allow_control,
            )
            .await;
    }
}

/// Daemon approval port adapter for the Layer 3 generated `TerminalService` implementation.
pub struct DaemonTerminalApprovalPort {
    approvals: crate::operation_approvals::OperationApprovals,
    allow_remote_writes: bool,
}

impl DaemonTerminalApprovalPort {
    pub fn new(
        approvals: crate::operation_approvals::OperationApprovals,
        allow_remote_writes: bool,
    ) -> Self {
        Self {
            approvals,
            allow_remote_writes,
        }
    }
}

fn peer_from_port(
    peer: Arc<dyn std::any::Any + Send + Sync>,
) -> Option<crate::peer::PeerCredentials> {
    peer.downcast_ref::<crate::peer::PeerCredentials>().cloned()
}

fn unavailable_peer_trailer() -> sigo_rpc::Trailer {
    sigo_rpc::Trailer::error(
        sigo_rpc::StatusCode::FailedPrecondition,
        sigo_types::error::codes::CALLER_IDENTITY_UNAVAILABLE,
        "The Computer service could not verify the calling process.",
    )
}

impl sigo_terminal_streams::TerminalApprovalPort for DaemonTerminalApprovalPort {
    fn allow_remote_writes(&self) -> bool {
        self.allow_remote_writes
    }

    fn admit_send_input(
        &self,
        peer: Arc<dyn std::any::Any + Send + Sync>,
        streams: TerminalStreams,
        request: SendInputRequest,
    ) -> std::pin::Pin<
        Box<dyn std::future::Future<Output = Result<SendInputResponse, sigo_rpc::Trailer>> + Send>,
    > {
        let approvals = self.approvals.clone();
        Box::pin(async move {
            let Some(peer) = peer_from_port(peer) else {
                return Err(unavailable_peer_trailer());
            };
            let target_label = request
                .reference
                .as_ref()
                .map(|r| format!("{}/{}/{}", r.environment_id, r.core_id, r.terminal_id))
                .unwrap_or_else(|| "Terminal".to_owned());
            let facts = crate::operation_approvals::OperationApprovalFacts {
                action: "terminal send".to_owned(),
                target: target_label,
            };
            let immediate_streams = streams.clone();
            let immediate_req = request.clone();
            let deferred_streams = streams;
            let deferred_req = request;
            approvals
                .admit(
                    &peer,
                    facts,
                    move || async move { immediate_streams.send_input(immediate_req).await },
                    move || async move {
                        let res: SendInputResponse =
                            deferred_streams.send_input(deferred_req).await;
                        if res.accepted {
                            crate::operation_approvals::ApprovalExecutionOutcome::Succeeded
                        } else if res.error_code == sigo_types::error::codes::OUTCOME_UNKNOWN {
                            crate::operation_approvals::ApprovalExecutionOutcome::OutcomeUnknown
                        } else {
                            crate::operation_approvals::ApprovalExecutionOutcome::Unavailable
                        }
                    },
                )
                .await
                .map_err(|err| err.into_trailer())
        })
    }

    fn admit_exec_program(
        &self,
        peer: Arc<dyn std::any::Any + Send + Sync>,
        streams: TerminalStreams,
        request: ExecProgramRequest,
    ) -> std::pin::Pin<
        Box<
            dyn std::future::Future<Output = Result<ExecProgramResponse, sigo_rpc::Trailer>> + Send,
        >,
    > {
        let approvals = self.approvals.clone();
        Box::pin(async move {
            let Some(peer) = peer_from_port(peer) else {
                return Err(unavailable_peer_trailer());
            };
            let target_label = request
                .reference
                .as_ref()
                .map(|r| format!("{}/{}/{}", r.environment_id, r.core_id, r.terminal_id))
                .unwrap_or_else(|| "Terminal".to_owned());
            let facts = crate::operation_approvals::OperationApprovalFacts {
                action: "terminal exec".to_owned(),
                target: target_label,
            };
            let immediate_streams = streams.clone();
            let immediate_req = request.clone();
            let deferred_streams = streams;
            let deferred_req = request;
            approvals
                .admit(
                    &peer,
                    facts,
                    move || async move { immediate_streams.exec_program(immediate_req).await },
                    move || async move {
                        let res: ExecProgramResponse =
                            deferred_streams.exec_program(deferred_req).await;
                        if res.error_code.is_empty() {
                            crate::operation_approvals::ApprovalExecutionOutcome::Succeeded
                        } else if res.error_code == sigo_types::error::codes::OUTCOME_UNKNOWN {
                            crate::operation_approvals::ApprovalExecutionOutcome::OutcomeUnknown
                        } else {
                            crate::operation_approvals::ApprovalExecutionOutcome::Unavailable
                        }
                    },
                )
                .await
                .map_err(|err| err.into_trailer())
        })
    }
}

impl sigo_terminal_streams::TerminalOwnerCall for crate::rpc_auth::LocalOwnerCtx {
    fn terminal_peer(&self) -> Arc<dyn std::any::Any + Send + Sync> {
        Arc::new(self.peer().clone())
    }
}
