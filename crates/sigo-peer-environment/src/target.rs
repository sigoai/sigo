//! Generated `PeerEnvironmentTargetService` implementation over injected local bridge ports.

use std::sync::Arc;
use std::sync::atomic::Ordering;

use sigo_channel::session::MuxStream;
use sigo_protocol::environment::v1::{
    ApplyRemoteUpdateRequest, ApplyRemoteUpdateResponse, ExecTargetTerminalProgramRequest,
    ExecTargetTerminalProgramResponse, GetRemoteStatusRequest, GetRemoteStatusResponse,
    GetRemoteWorkbenchCatalogRequest, GetRemoteWorkbenchCatalogResponse, ListTargetAgentsRequest,
    ListTargetAgentsResponse, PeerEnvironmentTargetService, ReadRemoteWorkbenchScreenRequest,
    ReadRemoteWorkbenchScreenResponse, ReplyTargetAgentRequest, ReplyTargetAgentResponse,
    SendTargetTerminalInputRequest, SendTargetTerminalInputResponse, StopTargetAgentRequest,
    StopTargetAgentResponse, WaitTargetAgentRequest, WaitTargetAgentResponse,
};
use sigo_protocol::terminals::v1::{
    ExecProgramRequest, ReadScreenRequest, ReplyAgentRequest, SendInputRequest, StopAgentRequest,
    WaitAgentRequest,
};
use sigo_rpc::{
    ResponseSink, RpcAuthorizer, RpcCapability, RpcContext, StatusCode, Trailer, TrustedRelayCall,
};
use sigo_types::error::codes;
use sigo_types::id::{DeviceId, EnvironmentId};

use crate::config::Config;
use crate::ports::{LocalStreamBridgePort, PeerIdentityPort};
use crate::prepare::{check_remote_computer_link, link_still_current, newest_protocol};

/// Generated `sigo.environment.v1.PeerEnvironmentTargetService` implementation.
#[derive(Clone)]
pub struct PeerEnvironmentTargetRpc {
    config: Config,
    identity: Arc<dyn PeerIdentityPort>,
    bridge: Arc<dyn LocalStreamBridgePort>,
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
}

impl<A> PeerEnvironmentTargetService<A> for PeerEnvironmentTargetRpc
where
    A: RpcAuthorizer,
    A::TrustedRelayCtx: TrustedRelayCall,
{
    async fn get_remote_status(
        &self,
        _caller: A::TrustedRelayCtx,
        request: GetRemoteStatusRequest,
    ) -> Result<GetRemoteStatusResponse, Trailer> {
        // A caller that is newer than this computer decides itself, so it can still tell this one to update. An
        // older one must be stopped here: Desktop 0.1.29 and earlier attach without comparing versions (ADR-0095).
        if request.protocol_version < newest_protocol() {
            return Err(Trailer::error(
                StatusCode::FailedPrecondition,
                codes::UPDATE_CLIENT,
                "The calling computer needs a newer Sigo.",
            ));
        }
        Ok(GetRemoteStatusResponse {
            protocol_version: newest_protocol(),
            app_version: self.config.app_version.clone(),
            features: self.config.features.clone(),
            environment_id: self.identity.local_environment_id().await.into_inner(),
            allow_remote_writes: self.config.allow_remote_writes,
        })
    }

    async fn get_remote_workbench_catalog(
        &self,
        _caller: A::TrustedRelayCtx,
        _request: GetRemoteWorkbenchCatalogRequest,
    ) -> Result<GetRemoteWorkbenchCatalogResponse, Trailer> {
        let catalog = self.bridge.get_catalog().await;
        Ok(GetRemoteWorkbenchCatalogResponse {
            catalog: Some(catalog),
        })
    }

    async fn read_remote_workbench_screen(
        &self,
        _caller: A::TrustedRelayCtx,
        request: ReadRemoteWorkbenchScreenRequest,
    ) -> Result<ReadRemoteWorkbenchScreenResponse, Trailer> {
        let screen = self
            .bridge
            .read_screen(ReadScreenRequest {
                reference: request.reference,
                lines: request.lines,
            })
            .await?;
        Ok(ReadRemoteWorkbenchScreenResponse { text: screen.text })
    }

    async fn list_target_agents(
        &self,
        _caller: A::TrustedRelayCtx,
        _request: ListTargetAgentsRequest,
    ) -> Result<ListTargetAgentsResponse, Trailer> {
        let listed = self.bridge.list_agents().await;
        Ok(ListTargetAgentsResponse {
            entries: listed.entries,
            error_code: listed.error_code,
        })
    }

    async fn wait_target_agent(
        &self,
        caller: A::TrustedRelayCtx,
        request: WaitTargetAgentRequest,
        responses: ResponseSink<WaitTargetAgentResponse>,
    ) -> Result<(), Trailer> {
        let local_req = WaitAgentRequest {
            reference: request.reference,
            has_created_at: request.has_created_at,
            created_at: request.created_at,
            timeout_ms: request.timeout_ms,
        };
        self.bridge
            .wait_agent(local_req, responses, caller.rpc_context().clone())
            .await
    }

    async fn reply_target_agent(
        &self,
        caller: A::TrustedRelayCtx,
        request: ReplyTargetAgentRequest,
    ) -> Result<ReplyTargetAgentResponse, Trailer> {
        let device_id = caller.relay_device_id().to_owned();
        let local_req = ReplyAgentRequest {
            request: request.request,
            input_kind: request.input_kind,
            input_value: request.input_value,
        };
        let replied = self.bridge.reply_agent(device_id, local_req).await;
        Ok(ReplyTargetAgentResponse {
            status: replied.status,
            error_code: replied.error_code,
            agent: replied.agent,
        })
    }

    async fn stop_target_agent(
        &self,
        _caller: A::TrustedRelayCtx,
        request: StopTargetAgentRequest,
    ) -> Result<StopTargetAgentResponse, Trailer> {
        let local_req = StopAgentRequest {
            reference: request.reference,
            has_created_at: request.has_created_at,
            created_at: request.created_at,
            turn: request.turn,
            state: request.state,
            has_since: request.has_since,
            since: request.since,
        };
        let stopped = self.bridge.stop_agent(local_req).await;
        Ok(StopTargetAgentResponse {
            stopped: stopped.stopped,
            error_code: stopped.error_code,
        })
    }

    async fn send_target_terminal_input(
        &self,
        _caller: A::TrustedRelayCtx,
        request: SendTargetTerminalInputRequest,
    ) -> Result<SendTargetTerminalInputResponse, Trailer> {
        if request.data.is_empty()
            || request.data.len() > sigo_records::records::MAX_TERMINAL_INPUT_CHUNK_BYTES
        {
            return Err(Trailer::error(
                StatusCode::InvalidArgument,
                codes::INVALID_REQUEST,
                "Input must be nonempty and within the terminal write limit.",
            ));
        }
        let local_req = SendInputRequest {
            reference: request.reference,
            data: request.data,
        };
        let sent = self.bridge.send_input(local_req).await;
        Ok(SendTargetTerminalInputResponse {
            accepted: sent.accepted,
            error_code: sent.error_code,
        })
    }

    async fn exec_target_terminal_program(
        &self,
        _caller: A::TrustedRelayCtx,
        request: ExecTargetTerminalProgramRequest,
    ) -> Result<ExecTargetTerminalProgramResponse, Trailer> {
        if request.argv.is_empty() {
            return Err(Trailer::error(
                StatusCode::InvalidArgument,
                codes::INVALID_REQUEST,
                "Program argv must be nonempty.",
            ));
        }
        let local_req = ExecProgramRequest {
            reference: request.reference,
            argv: request.argv,
            timeout_seconds: request.timeout_seconds,
        };
        let executed = self.bridge.exec_program(local_req).await;
        Ok(ExecTargetTerminalProgramResponse {
            stdout: executed.stdout,
            stderr: executed.stderr,
            has_exit_code: executed.has_exit_code,
            exit_code: executed.exit_code,
            timed_out: executed.timed_out,
            truncated: executed.truncated,
            error_code: executed.error_code,
        })
    }

    async fn apply_remote_update(
        &self,
        caller: A::TrustedRelayCtx,
        request: ApplyRemoteUpdateRequest,
    ) -> Result<ApplyRemoteUpdateResponse, Trailer> {
        if request.admission != 1
            || request.target_generation.is_empty()
            || request.source_environment_id.is_empty()
            || request.source_generation.is_empty()
        {
            return Err(Trailer::error(
                StatusCode::InvalidArgument,
                codes::INVALID_REQUEST,
                "Invalid ApplyRemoteUpdateRequest fields.",
            ));
        }
        let Some((updater, in_flight)) = sigo_host_core::get_remote_updater(&self.config.state_dir)
        else {
            return Err(Trailer::error(
                StatusCode::FailedPrecondition,
                codes::UPDATE_UNAVAILABLE,
                "Remote signed updates are unavailable on this Computer.",
            ));
        };

        let source_environment_id = request
            .source_environment_id
            .parse::<EnvironmentId>()
            .map_err(|_| {
                Trailer::error(
                    StatusCode::InvalidArgument,
                    codes::INVALID_REQUEST,
                    "Invalid ApplyRemoteUpdateRequest fields.",
                )
            })?;
        let verified_link = check_remote_computer_link(
            self.identity.as_ref(),
            &request.target_generation,
            &source_environment_id,
            &request.source_generation,
            &caller.relay_device_public_key(),
        )
        .await?;
        if !link_still_current(self.identity.as_ref(), &verified_link).await {
            return Err(Trailer::error(
                StatusCode::FailedPrecondition,
                codes::LINK_CHANGED,
                "The Computer's account link changed.",
            ));
        }
        caller.revalidate()?;

        if in_flight
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_ok()
        {
            let listening_port = url::Url::parse(&self.config.workbench_origin)
                .ok()
                .and_then(|u| u.port())
                .filter(|&p| p > 0);
            let tasks = self.config.tasks.clone();
            tasks.spawn(async move {
                let res = updater(listening_port).await;
                if let Err(err) = res {
                    tracing::warn!(error = %err, "signed remote runtime update failed");
                }
                in_flight.store(false, Ordering::Release);
            });
        }

        Ok(ApplyRemoteUpdateResponse { started: true })
    }
}
