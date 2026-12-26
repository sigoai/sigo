use sigo_protocol::environment::v1::{
    CoreCandidate, CoreManagementService, CorePowerEventKind, CorePowerState, CoreReport,
    CoreSelectOutcome, CoreSource, GetAccountLinkStatusRequest, GetAccountLinkStatusResponse,
    GetCoreLogRequest, GetCoreLogResponse, GetCoreStateRequest, GetCoreStateResponse,
    GetHostDaemonStatusRequest, GetHostDaemonStatusResponse, GetLocalEnvironmentRequest,
    GetLocalEnvironmentResponse, GetReportedEnvironmentOriginRequest,
    GetReportedEnvironmentOriginResponse, LinkAccountRequest, LinkAccountResponse,
    ReportCorePowerRequest, ReportCorePowerResponse, SelectCoreRequest, SelectCoreResponse,
};
use sigo_rpc::{StatusCode, Trailer};
use sigo_service_client::{ServiceOrigin, environment_origin::ReportedEnvironmentOrigin};
use sigo_types::error::{DomainError, codes};
use sigo_types::id::AccountId;

use super::{CoreManagement, CoreState, PowerEvent, PowerState, SelectOutcome};
use crate::account_link::AccountLinkError;
use crate::rpc_auth::{DaemonAuthorizer, LocalOwnerCtx};

impl From<CoreState> for GetCoreStateResponse {
    fn from(state: CoreState) -> Self {
        let source = CoreSource {
            kind: state.source.kind.as_str().to_owned(),
            sockets: state.source.socket_strings(),
        };
        let current = CoreReport {
            source: Some(source),
            state: reachability(!state.core_ids.is_empty()),
            core_ids: state
                .core_ids
                .into_iter()
                .map(sigo_types::id::CoreId::into_inner)
                .collect(),
        };
        Self {
            current: Some(current),
            candidates: state
                .candidates
                .into_iter()
                .map(|candidate| {
                    let (core_id, terminals) = candidate
                        .connection
                        .map(|core| (core.core_id.into_inner(), core.terminals))
                        .unzip();
                    CoreCandidate {
                        socket: candidate.socket.to_string_lossy().into_owned(),
                        state: reachability(core_id.is_some()),
                        core_id,
                        terminals,
                    }
                })
                .collect(),
        }
    }
}

fn reachability(connected: bool) -> String {
    if connected {
        "reachable"
    } else {
        "unreachable"
    }
    .to_owned()
}

impl From<SelectOutcome> for SelectCoreResponse {
    fn from(outcome: SelectOutcome) -> Self {
        let outcome = match outcome {
            SelectOutcome::Selected => CoreSelectOutcome::Selected,
            SelectOutcome::Explicit => CoreSelectOutcome::Explicit,
            SelectOutcome::NotFound => CoreSelectOutcome::NotFound,
        };
        Self {
            outcome: outcome as i32,
        }
    }
}

impl From<PowerState> for ReportCorePowerResponse {
    fn from(state: PowerState) -> Self {
        let state = match state {
            PowerState::Suspended => CorePowerState::Suspended,
            PowerState::Probing => CorePowerState::Probing,
            PowerState::Idle => CorePowerState::Idle,
        };
        Self {
            ok: true,
            state: state as i32,
        }
    }
}

impl CoreManagementService<DaemonAuthorizer> for CoreManagement {
    async fn get_local_environment(
        &self,
        _caller: LocalOwnerCtx,
        _request: GetLocalEnvironmentRequest,
    ) -> Result<GetLocalEnvironmentResponse, Trailer> {
        Ok(self
            .state
            .streams
            .account_linker()
            .local_environment()
            .await
            .into())
    }

    async fn get_account_link_status(
        &self,
        _caller: LocalOwnerCtx,
        _request: GetAccountLinkStatusRequest,
    ) -> Result<GetAccountLinkStatusResponse, Trailer> {
        Ok(self.state.streams.account_linker().status().await)
    }

    async fn get_reported_environment_origin(
        &self,
        _caller: LocalOwnerCtx,
        request: GetReportedEnvironmentOriginRequest,
    ) -> Result<GetReportedEnvironmentOriginResponse, Trailer> {
        let invalid = || {
            Trailer::error(
                StatusCode::InvalidArgument,
                codes::INVALID_REQUEST,
                "Provide a valid Service origin and Account ID.",
            )
        };
        let service = ServiceOrigin::parse(&request.service).map_err(|_| invalid())?;
        let account_id: AccountId = request.account_id.parse().map_err(|_| invalid())?;
        let origin = self
            .state
            .streams
            .account_linker()
            .reported_environment_origin(&service, &account_id)
            .await
            .map_err(|_| {
                Trailer::error(
                    StatusCode::Unavailable,
                    codes::UNAVAILABLE,
                    "Could not resolve this Computer's origin. Refresh My computers to try again.",
                )
            })?;
        let (host_key, development_label) = match origin {
            ReportedEnvironmentOrigin::Installed { host_key } => (host_key, None),
            ReportedEnvironmentOrigin::Development { host_key, label } => (host_key, Some(label)),
        };
        Ok(GetReportedEnvironmentOriginResponse {
            host_key,
            development_label,
        })
    }

    async fn link_account(
        &self,
        _caller: LocalOwnerCtx,
        request: LinkAccountRequest,
    ) -> Result<LinkAccountResponse, Trailer> {
        self.state
            .streams
            .account_linker()
            .link(
                &request.service,
                request.bearer.as_deref(),
                request.replaces.as_deref(),
            )
            .await
            .map_err(|err| match err {
                AccountLinkError::InvalidRequest(msg) => {
                    Trailer::error(StatusCode::InvalidArgument, codes::INVALID_REQUEST, msg)
                }
            })
    }

    async fn get_core_state(
        &self,
        _caller: LocalOwnerCtx,
        _request: GetCoreStateRequest,
    ) -> Result<GetCoreStateResponse, Trailer> {
        Ok(self
            .state
            .streams
            .core_manager()
            .get_core_state()
            .await
            .into())
    }

    async fn select_core(
        &self,
        _caller: LocalOwnerCtx,
        request: SelectCoreRequest,
    ) -> Result<SelectCoreResponse, Trailer> {
        self.state
            .streams
            .core_manager()
            .select_core(&request.socket)
            .await
            .map(Into::into)
            .map_err(|err| Trailer::from(DomainError::from(err)))
    }

    fn get_core_log(
        &self,
        _caller: LocalOwnerCtx,
        _request: GetCoreLogRequest,
    ) -> impl Future<Output = Result<GetCoreLogResponse, Trailer>> + Send {
        std::future::ready(Ok(crate::core_log_rpc::wire_log(
            self.state.streams.core_manager().log(),
        )))
    }

    async fn report_core_power(
        &self,
        _caller: LocalOwnerCtx,
        request: ReportCorePowerRequest,
    ) -> Result<ReportCorePowerResponse, Trailer> {
        let event = match CorePowerEventKind::try_from(request.event) {
            Ok(CorePowerEventKind::Suspend) => PowerEvent::Suspend,
            Ok(CorePowerEventKind::Resume) => PowerEvent::Resume,
            _ => {
                return Err(Trailer::error(
                    StatusCode::InvalidArgument,
                    codes::INVALID_REQUEST,
                    "Invalid power event kind.",
                ));
            }
        };
        if request.at_ms < 0 {
            return Err(Trailer::error(
                StatusCode::InvalidArgument,
                codes::INVALID_REQUEST,
                "Invalid power event timestamp.",
            ));
        }
        Ok(self
            .state
            .streams
            .core_manager()
            .report_power(event)
            .await
            .into())
    }

    fn get_host_daemon_status(
        &self,
        _caller: LocalOwnerCtx,
        _request: GetHostDaemonStatusRequest,
    ) -> impl Future<Output = Result<GetHostDaemonStatusResponse, Trailer>> + Send {
        std::future::ready(Ok(GetHostDaemonStatusResponse {
            host: self.state.host.clone(),
            pid: self.state.pid,
            started_at_ms: self.state.started_at_ms,
            app_version: self.state.app_version.clone(),
        }))
    }
}
