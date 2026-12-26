//! Target RPC adapter over local services.

use std::sync::Arc;

use sigo_protocol::environment::v1::{
    ApplyRemoteUpdateRequest, ApplyRemoteUpdateResponse, ExecTargetTerminalProgramRequest,
    ExecTargetTerminalProgramResponse, GetRemoteStatusRequest, GetRemoteStatusResponse,
    GetRemoteWorkbenchCatalogRequest, GetRemoteWorkbenchCatalogResponse, ListTargetAgentsRequest,
    ListTargetAgentsResponse, PeerEnvironmentTargetService, ReadRemoteWorkbenchScreenRequest,
    ReadRemoteWorkbenchScreenResponse, ReplyTargetAgentRequest, ReplyTargetAgentResponse,
    SendTargetTerminalInputRequest, SendTargetTerminalInputResponse, StopTargetAgentRequest,
    StopTargetAgentResponse, WaitTargetAgentRequest, WaitTargetAgentResponse,
};
use sigo_rpc::{ResponseSink, RpcAuthorizer, RpcCapability, StatusCode, Trailer, TrustedRelayCall};
use sigo_types::error::{DomainError, ErrorKind, IntoDomainError, codes};
use sigo_types::id::EnvironmentId;

use super::{invalid_request, newest_protocol};
use crate::{AgentEventSink, PeerEnvironmentTargetRpc, ReadScreen};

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
        let (status, environment) = self.status().await;
        Ok(GetRemoteStatusResponse {
            protocol_version: status.protocol_version,
            app_version: status.app_version,
            features: status.features,
            environment_id: environment.into_inner(),
            allow_remote_writes: status.allow_remote_writes,
        })
    }

    async fn get_remote_workbench_catalog(
        &self,
        _caller: A::TrustedRelayCtx,
        _request: GetRemoteWorkbenchCatalogRequest,
    ) -> Result<GetRemoteWorkbenchCatalogResponse, Trailer> {
        let catalog = self.bridge.get_catalog().await;
        Ok(GetRemoteWorkbenchCatalogResponse {
            catalog: Some(catalog.into()),
        })
    }

    async fn read_remote_workbench_screen(
        &self,
        _caller: A::TrustedRelayCtx,
        request: ReadRemoteWorkbenchScreenRequest,
    ) -> Result<ReadRemoteWorkbenchScreenResponse, Trailer> {
        let text = self
            .bridge
            .read_screen(ReadScreen {
                reference: request.reference.and_then(|r| r.try_into().ok()),
                lines: request.lines,
            })
            .await?;
        Ok(ReadRemoteWorkbenchScreenResponse { text })
    }

    async fn list_target_agents(
        &self,
        _caller: A::TrustedRelayCtx,
        _request: ListTargetAgentsRequest,
    ) -> Result<ListTargetAgentsResponse, Trailer> {
        let listed = self.bridge.list_agents().await;
        Ok(ListTargetAgentsResponse {
            entries: listed.entries.into_iter().map(Into::into).collect(),
            error_code: listed.error_code,
        })
    }

    async fn wait_target_agent(
        &self,
        caller: A::TrustedRelayCtx,
        request: WaitTargetAgentRequest,
        responses: ResponseSink<WaitTargetAgentResponse>,
    ) -> Result<(), Trailer> {
        let sink = AgentEventSink {
            send: Arc::new(move |event| {
                let responses = responses.clone();
                Box::pin(async move {
                    responses.send(&event.into()).await.map_err(|err| {
                        let mut error =
                            DomainError::new(ErrorKind::Internal, err.domain_code, err.message);
                        error.details = err.details.into_iter().collect();
                        error
                    })
                })
            }),
        };
        self.bridge
            .wait_agent(request.into(), sink, caller.rpc_context().clone())
            .await?;
        Ok(())
    }

    async fn reply_target_agent(
        &self,
        caller: A::TrustedRelayCtx,
        request: ReplyTargetAgentRequest,
    ) -> Result<ReplyTargetAgentResponse, Trailer> {
        let device_id = caller.relay_device_id().to_owned();
        Ok(self
            .bridge
            .reply_agent(device_id, request.into())
            .await
            .into())
    }

    async fn stop_target_agent(
        &self,
        _caller: A::TrustedRelayCtx,
        request: StopTargetAgentRequest,
    ) -> Result<StopTargetAgentResponse, Trailer> {
        Ok(self.bridge.stop_agent(request.into()).await.into())
    }

    async fn send_target_terminal_input(
        &self,
        _caller: A::TrustedRelayCtx,
        request: SendTargetTerminalInputRequest,
    ) -> Result<SendTargetTerminalInputResponse, Trailer> {
        if request.data.is_empty()
            || request.data.len() > sigo_records::records::MAX_TERMINAL_INPUT_CHUNK_BYTES
        {
            return Err(invalid_request(
                "Input must be nonempty and within the terminal write limit.",
            ));
        }
        Ok(self.bridge.send_input(request.into()).await.into())
    }

    async fn exec_target_terminal_program(
        &self,
        _caller: A::TrustedRelayCtx,
        request: ExecTargetTerminalProgramRequest,
    ) -> Result<ExecTargetTerminalProgramResponse, Trailer> {
        if request.argv.is_empty() {
            return Err(invalid_request("Program argv must be nonempty."));
        }
        Ok(self.bridge.exec_program(request.into()).await.into())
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
            return Err(invalid_request("Invalid ApplyRemoteUpdateRequest fields."));
        }
        if !self.can_update() {
            return Err(Trailer::error(
                StatusCode::FailedPrecondition,
                codes::UPDATE_UNAVAILABLE,
                "Remote signed updates are unavailable on this Computer.",
            ));
        }

        let source_environment_id = request
            .source_environment_id
            .parse::<EnvironmentId>()
            .map_err(|_| invalid_request("Invalid ApplyRemoteUpdateRequest fields."))?;
        self.verify_update(
            &request.target_generation,
            &source_environment_id,
            &request.source_generation,
            &caller.relay_device_public_key(),
        )
        .await
        .map_err(IntoDomainError::into_domain_error)?;
        caller.revalidate()?;
        self.start_update();
        Ok(ApplyRemoteUpdateResponse { started: true })
    }
}
