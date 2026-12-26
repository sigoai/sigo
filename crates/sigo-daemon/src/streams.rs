//! Host daemon wiring and Port adapters for `sigo-terminal-streams` (ADR-0082 section 3).
//!
//! Assembles Environment services and the shared terminal stream handle.

use sigo_types::id::{CoreId, DaemonId, EnvironmentId, TerminalId};
use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::Arc;
use tokio_util::sync::CancellationToken;

use sigo_channel::session::MuxStream;
#[cfg(unix)]
use sigo_platform::fd::InheritableFd;
use sigo_rpc::RpcContext;
#[cfg(unix)]
use sigo_terminal_streams::HandoffCore;
#[cfg(unix)]
use sigo_terminal_streams::HandoffStream;
use sigo_terminal_streams::RecordsCaller;
use sigo_terminal_streams::{CommandError, ExecProgram, ProgramOutput, SendInput};
use sigo_terminal_streams::{
    Config, CoreHostPort, CoreStreamEvent, LatencyTracer, TerminalStreams,
};
use sigo_types::BoxFuture;
use sigo_types::error::DomainError;

use sigo_environment::AccountLinker;
use sigo_environment::CoreConfig;
use sigo_environment::CoreManager;
use sigo_host_state::SupervisionRegistry;
use sigo_relay_host::RelayState;
use sigo_workbench::EnvironmentProjectionHub;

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
        let shutdown_rx = CancellationToken::new();
        let core_manager =
            CoreManager::new(state_dir.clone(), &core_config, SupervisionRegistry::new());
        let account_linker =
            AccountLinker::new(state_dir.clone(), RelayState::new(), shutdown_rx.clone());
        Self::with_services(
            state_dir,
            core_config,
            core_manager,
            account_linker,
            &shutdown_rx,
        )
    }

    pub fn with_services(
        state_dir: PathBuf,
        _core_config: CoreConfig,
        core_manager: CoreManager,
        account_linker: AccountLinker,
        parent: &CancellationToken,
    ) -> Self {
        let environment_projection = EnvironmentProjectionHub::new(
            Arc::new(core_manager.clone()),
            Arc::new(account_linker.clone()),
            parent,
        );
        let host: Arc<dyn CoreHostPort> = Arc::new(sigo_environment::CoreHost {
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

    pub fn set_blocked_machines(&self, host_core_id: &CoreId, names: HashSet<String>) {
        self.inner.set_blocked_machines(host_core_id, names);
    }

    pub fn is_machine_blocked(&self, host_core_id: &CoreId, machine_name: &str) -> bool {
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
        environment_id: &EnvironmentId,
        core_id: &CoreId,
        address: &TerminalId,
    ) -> bool {
        self.inner
            .is_observed_by_device(environment_id, core_id, address)
            .await
    }

    pub fn subscribe_events(&self) -> tokio::sync::broadcast::Receiver<CoreStreamEvent> {
        self.inner.subscribe_events()
    }

    pub fn daemon_id(&self) -> DaemonId {
        self.inner.daemon_id()
    }

    pub fn generation(&self) -> u64 {
        self.inner.generation()
    }

    pub async fn local_environment_id(&self) -> EnvironmentId {
        self.inner.local_environment_id().await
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
    ) -> Vec<(CoreId, PathBuf, herdr_client::session::CoreSession)> {
        self.inner.live_core_sessions().await
    }

    pub async fn find_core_session(
        &self,
        core_id: &CoreId,
    ) -> Option<(PathBuf, herdr_client::session::CoreSession)> {
        self.inner.find_core_session(core_id).await
    }

    pub(crate) async fn list_core_sessions(
        &self,
    ) -> Vec<(CoreId, PathBuf, herdr_client::session::CoreSession)> {
        self.inner.live_core_sessions().await
    }

    pub async fn is_machine_target(&self, core_id: &CoreId, address: &TerminalId) -> bool {
        self.inner.is_machine_target(core_id, address).await
    }

    pub async fn send_input(&self, request: SendInput) -> Result<(), CommandError> {
        self.inner.send_input(request).await
    }

    pub async fn exec_program(&self, request: ExecProgram) -> Result<ProgramOutput, CommandError> {
        self.inner.exec_program(request).await
    }

    pub async fn evict_resume_scope(&self, resume_scope: &str) {
        self.inner.evict_resume_scope(resume_scope).await;
    }

    pub async fn handle_records_stream_scoped_with_control(
        &self,
        stream: Arc<MuxStream>,
        caller: RecordsCaller,
        ctx: RpcContext,
    ) {
        self.inner
            .handle_records_stream_scoped_with_control(stream, caller, ctx)
            .await;
    }
}

/// Daemon approval port adapter for the Layer 3 generated `TerminalService` implementation.
pub(crate) struct DaemonTerminalApprovalPort {
    approvals: sigo_inbox::OperationApprovals,
    allow_remote_writes: bool,
}

impl DaemonTerminalApprovalPort {
    pub(crate) fn new(
        approvals: sigo_inbox::OperationApprovals,
        allow_remote_writes: bool,
    ) -> Self {
        Self {
            approvals,
            allow_remote_writes,
        }
    }
}

impl sigo_terminal_streams::TerminalApprovalPort for DaemonTerminalApprovalPort {
    fn allow_remote_writes(&self) -> bool {
        self.allow_remote_writes
    }

    fn admit_send_input(
        &self,
        peer: sigo_types::peer::PeerCredentials,
        streams: TerminalStreams,
        request: SendInput,
    ) -> BoxFuture<'static, Result<Result<(), CommandError>, DomainError>> {
        let approvals = self.approvals.clone();
        Box::pin(async move {
            let target = &request.target;
            let target_label = format!(
                "{}/{}/{}",
                target.environment_id, target.core_id, target.terminal_id
            );
            let facts = sigo_inbox::OperationApprovalFacts {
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
                        match deferred_streams.send_input(deferred_req).await {
                            Ok(()) => sigo_inbox::ApprovalExecutionOutcome::Succeeded,
                            Err(CommandError::OutcomeUnknown) => {
                                sigo_inbox::ApprovalExecutionOutcome::OutcomeUnknown
                            }
                            Err(_) => sigo_inbox::ApprovalExecutionOutcome::Unavailable,
                        }
                    },
                )
                .await
                .map_err(Into::into)
        })
    }

    fn admit_exec_program(
        &self,
        peer: sigo_types::peer::PeerCredentials,
        streams: TerminalStreams,
        request: ExecProgram,
    ) -> BoxFuture<'static, Result<Result<ProgramOutput, CommandError>, DomainError>> {
        let approvals = self.approvals.clone();
        Box::pin(async move {
            let target = &request.target;
            let target_label = format!(
                "{}/{}/{}",
                target.environment_id, target.core_id, target.terminal_id
            );
            let facts = sigo_inbox::OperationApprovalFacts {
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
                        match deferred_streams.exec_program(deferred_req).await {
                            Ok(_) => sigo_inbox::ApprovalExecutionOutcome::Succeeded,
                            Err(CommandError::OutcomeUnknown) => {
                                sigo_inbox::ApprovalExecutionOutcome::OutcomeUnknown
                            }
                            Err(_) => sigo_inbox::ApprovalExecutionOutcome::Unavailable,
                        }
                    },
                )
                .await
                .map_err(Into::into)
        })
    }
}
