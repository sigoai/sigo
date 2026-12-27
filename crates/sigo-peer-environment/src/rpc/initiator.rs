//! Local owner RPC adapter for peer calls.

use sigo_protocol::access::v1::{DeviceAccessServiceClient, ListDevicesRequest};
use sigo_protocol::environment::v1::call_remote_workbench_request::Operation as WorkbenchOp;
use sigo_protocol::environment::v1::{
    CallRemoteWorkbenchRequest, CallRemoteWorkbenchResponse, ConnectPeerEnvironmentRequest,
    ConnectPeerEnvironmentResponse, ExecRemoteTerminalProgramRequest,
    ExecRemoteTerminalProgramResponse, GetRemoteWorkbenchCatalogRequest, ListRemoteAgentsRequest,
    ListRemoteAgentsResponse, ListRemoteDevicesRequest, ListRemoteDevicesResponse,
    ListTargetAgentsRequest, PeerEnvironmentOutcome, PeerEnvironmentService, PeerEnvironmentTarget,
    PeerEnvironmentTargetServiceClient, ReadRemoteWorkbenchScreenRequest, RemoteWorkbenchScreen,
    ReplyRemoteAgentRequest, ReplyRemoteAgentResponse, SendRemoteTerminalInputRequest,
    SendRemoteTerminalInputResponse, StopRemoteAgentRequest, StopRemoteAgentResponse,
    UpdatePeerEnvironmentRequest, UpdatePeerEnvironmentResponse, WaitRemoteAgentRequest,
    WaitRemoteAgentResponse, WaitTargetAgentRequest,
};
use sigo_protocol::terminals::v1::WaitAgentEventKind;
use sigo_rpc::{
    LocalOwnerCall, ResponseSink, RpcAuthorizer, RpcCallOptions, RpcError, StatusCode, Trailer,
};
use sigo_types::error::{IntoDomainError, codes};

use super::invalid_request;
use crate::PeerEnvironmentRpc;
use crate::config::RPC_TIMEOUT_MS;
use crate::model::{ExecProgram, RemoteResult, ReplyAgent, ReplyInput, SendInput, StopAgent};
use crate::peer::{PrepareFailure, PrepareOutcome};
use crate::prepare::map_remote_call_rpc_error;

fn missing_target() -> Trailer {
    invalid_request("Missing RemoteComputerTarget.")
}

impl<A> PeerEnvironmentService<A> for PeerEnvironmentRpc
where
    A: RpcAuthorizer,
    A::LocalOwnerCtx: LocalOwnerCall,
{
    async fn connect_peer_environment(
        &self,
        _caller: A::LocalOwnerCtx,
        request: ConnectPeerEnvironmentRequest,
    ) -> Result<ConnectPeerEnvironmentResponse, Trailer> {
        let target = request.target.ok_or_else(missing_target)?;
        Ok(match self.prepare_target(target).await {
            PrepareOutcome::Ready(ready) => ConnectPeerEnvironmentResponse {
                outcome: PeerEnvironmentOutcome::Connected as i32,
                version: ready.status.app_version,
                features: ready.status.features,
                allow_remote_writes: ready.status.allow_remote_writes,
                local_allow_remote_writes: self.config.allow_remote_writes,
                verification_code: String::new(),
                pending_expires_at_ms: 0,
                error_code: String::new(),
            },
            PrepareOutcome::Pending {
                code,
                expires_at_ms,
            } => ConnectPeerEnvironmentResponse {
                outcome: PeerEnvironmentOutcome::Pending as i32,
                version: String::new(),
                features: Vec::new(),
                allow_remote_writes: false,
                local_allow_remote_writes: self.config.allow_remote_writes,
                verification_code: code,
                pending_expires_at_ms: expires_at_ms,
                error_code: String::new(),
            },
            PrepareOutcome::Error(error) => ConnectPeerEnvironmentResponse {
                outcome: PeerEnvironmentOutcome::Error as i32,
                version: String::new(),
                features: Vec::new(),
                allow_remote_writes: false,
                local_allow_remote_writes: self.config.allow_remote_writes,
                verification_code: String::new(),
                pending_expires_at_ms: 0,
                error_code: error.code().to_owned(),
            },
        })
    }

    async fn list_remote_devices(
        &self,
        _caller: A::LocalOwnerCtx,
        request: ListRemoteDevicesRequest,
    ) -> Result<ListRemoteDevicesResponse, Trailer> {
        let target = request.target.ok_or_else(missing_target)?;
        Ok(match self.prepare_target(target).await {
            PrepareOutcome::Ready(ready) => {
                let opts = RpcCallOptions {
                    deadline_ms: RPC_TIMEOUT_MS,
                    ..Default::default()
                };
                match DeviceAccessServiceClient::new(ready.peer.rpc.clone())
                    .list_devices(&ListDevicesRequest {}, opts)
                    .await
                {
                    Ok(list) => ListRemoteDevicesResponse {
                        outcome: PeerEnvironmentOutcome::Devices as i32,
                        current_device_id: list.current_device_id,
                        policy: list.policy,
                        devices: list.devices,
                        approvals: list.approvals,
                        verification_code: String::new(),
                        pending_expires_at_ms: 0,
                        error_code: String::new(),
                    },
                    Err(err) => {
                        let code = map_remote_call_rpc_error(&err);
                        self.pool.call_failed(&ready, &err).await;
                        ListRemoteDevicesResponse {
                            outcome: PeerEnvironmentOutcome::Error as i32,
                            current_device_id: String::new(),
                            policy: String::new(),
                            devices: Vec::new(),
                            approvals: Vec::new(),
                            verification_code: String::new(),
                            pending_expires_at_ms: 0,
                            error_code: code.to_owned(),
                        }
                    }
                }
            }
            PrepareOutcome::Pending {
                code,
                expires_at_ms,
            } => ListRemoteDevicesResponse {
                outcome: PeerEnvironmentOutcome::Pending as i32,
                current_device_id: String::new(),
                policy: String::new(),
                devices: Vec::new(),
                approvals: Vec::new(),
                verification_code: code,
                pending_expires_at_ms: expires_at_ms,
                error_code: String::new(),
            },
            PrepareOutcome::Error(error) => ListRemoteDevicesResponse {
                outcome: PeerEnvironmentOutcome::Error as i32,
                current_device_id: String::new(),
                policy: String::new(),
                devices: Vec::new(),
                approvals: Vec::new(),
                verification_code: String::new(),
                pending_expires_at_ms: 0,
                error_code: error.code().to_owned(),
            },
        })
    }

    async fn call_remote_workbench(
        &self,
        _caller: A::LocalOwnerCtx,
        request: CallRemoteWorkbenchRequest,
    ) -> Result<CallRemoteWorkbenchResponse, Trailer> {
        let target = request.target.ok_or_else(missing_target)?;
        let Some(operation) = request.operation else {
            return Err(Trailer::error(
                StatusCode::InvalidArgument,
                codes::INVALID_REQUEST,
                "Missing remote workbench operation.",
            ));
        };
        Ok(match self.prepare_target(target).await {
            PrepareOutcome::Ready(ready) => {
                let opts = RpcCallOptions {
                    deadline_ms: RPC_TIMEOUT_MS,
                    ..Default::default()
                };
                let target_client = PeerEnvironmentTargetServiceClient::new(ready.peer.rpc.clone());
                match operation {
                    WorkbenchOp::Catalog(_) => match target_client
                        .get_remote_workbench_catalog(&GetRemoteWorkbenchCatalogRequest {}, opts)
                        .await
                    {
                        Ok(cat) => CallRemoteWorkbenchResponse {
                            outcome: PeerEnvironmentOutcome::Catalog as i32,
                            catalog: cat.catalog,
                            screen: None,
                            unavailable_reason: String::new(),
                            verification_code: String::new(),
                            pending_expires_at_ms: 0,
                            error_code: String::new(),
                        },
                        Err(err) => {
                            let code = map_remote_call_rpc_error(&err);
                            self.pool.call_failed(&ready, &err).await;
                            CallRemoteWorkbenchResponse {
                                outcome: PeerEnvironmentOutcome::Error as i32,
                                catalog: None,
                                screen: None,
                                unavailable_reason: String::new(),
                                verification_code: String::new(),
                                pending_expires_at_ms: 0,
                                error_code: code.to_owned(),
                            }
                        }
                    },
                    WorkbenchOp::Screen(query) => {
                        let screen_req = ReadRemoteWorkbenchScreenRequest {
                            reference: query.reference,
                            lines: query.lines,
                        };
                        match target_client
                            .read_remote_workbench_screen(&screen_req, opts)
                            .await
                        {
                            Ok(screen) => CallRemoteWorkbenchResponse {
                                outcome: PeerEnvironmentOutcome::Screen as i32,
                                catalog: None,
                                screen: Some(RemoteWorkbenchScreen { text: screen.text }),
                                unavailable_reason: String::new(),
                                verification_code: String::new(),
                                pending_expires_at_ms: 0,
                                error_code: String::new(),
                            },
                            Err(RpcError::Status {
                                domain_code,
                                status,
                                ..
                            }) if domain_code == codes::CORE_UNAVAILABLE
                                || status == StatusCode::Unavailable as i32 =>
                            {
                                CallRemoteWorkbenchResponse {
                                    outcome: PeerEnvironmentOutcome::Unavailable as i32,
                                    catalog: None,
                                    screen: None,
                                    unavailable_reason: codes::CORE_UNAVAILABLE.to_owned(),
                                    verification_code: String::new(),
                                    pending_expires_at_ms: 0,
                                    error_code: String::new(),
                                }
                            }
                            Err(RpcError::Status {
                                domain_code,
                                status,
                                ..
                            }) if domain_code == codes::TERMINAL_UNAVAILABLE
                                || status == StatusCode::NotFound as i32 =>
                            {
                                CallRemoteWorkbenchResponse {
                                    outcome: PeerEnvironmentOutcome::Unavailable as i32,
                                    catalog: None,
                                    screen: None,
                                    unavailable_reason: codes::TERMINAL_UNAVAILABLE.to_owned(),
                                    verification_code: String::new(),
                                    pending_expires_at_ms: 0,
                                    error_code: String::new(),
                                }
                            }
                            Err(err) => {
                                let code = map_remote_call_rpc_error(&err);
                                self.pool.call_failed(&ready, &err).await;
                                CallRemoteWorkbenchResponse {
                                    outcome: PeerEnvironmentOutcome::Error as i32,
                                    catalog: None,
                                    screen: None,
                                    unavailable_reason: String::new(),
                                    verification_code: String::new(),
                                    pending_expires_at_ms: 0,
                                    error_code: code.to_owned(),
                                }
                            }
                        }
                    }
                }
            }
            PrepareOutcome::Pending {
                code,
                expires_at_ms,
            } => CallRemoteWorkbenchResponse {
                outcome: PeerEnvironmentOutcome::Pending as i32,
                catalog: None,
                screen: None,
                unavailable_reason: String::new(),
                verification_code: code,
                pending_expires_at_ms: expires_at_ms,
                error_code: String::new(),
            },
            PrepareOutcome::Error(error) => CallRemoteWorkbenchResponse {
                outcome: PeerEnvironmentOutcome::Error as i32,
                catalog: None,
                screen: None,
                unavailable_reason: String::new(),
                verification_code: String::new(),
                pending_expires_at_ms: 0,
                error_code: error.code().to_owned(),
            },
        })
    }

    async fn list_remote_agents(
        &self,
        _caller: A::LocalOwnerCtx,
        request: ListRemoteAgentsRequest,
    ) -> Result<ListRemoteAgentsResponse, Trailer> {
        let target = request.target.ok_or_else(missing_target)?;
        Ok(match self.prepare_target(target).await {
            PrepareOutcome::Ready(ready) => {
                let opts = RpcCallOptions {
                    deadline_ms: RPC_TIMEOUT_MS,
                    ..Default::default()
                };
                match PeerEnvironmentTargetServiceClient::new(ready.peer.rpc.clone())
                    .list_target_agents(&ListTargetAgentsRequest {}, opts)
                    .await
                {
                    Ok(listed) => ListRemoteAgentsResponse {
                        outcome: PeerEnvironmentOutcome::Agents as i32,
                        entries: listed.entries,
                        agent_error_code: listed.error_code,
                        verification_code: String::new(),
                        pending_expires_at_ms: 0,
                        error_code: String::new(),
                    },
                    Err(err) => {
                        let code = map_remote_call_rpc_error(&err);
                        self.pool.call_failed(&ready, &err).await;
                        ListRemoteAgentsResponse {
                            outcome: PeerEnvironmentOutcome::Error as i32,
                            entries: Vec::new(),
                            agent_error_code: String::new(),
                            verification_code: String::new(),
                            pending_expires_at_ms: 0,
                            error_code: code.to_owned(),
                        }
                    }
                }
            }
            PrepareOutcome::Pending {
                code,
                expires_at_ms,
            } => ListRemoteAgentsResponse {
                outcome: PeerEnvironmentOutcome::Pending as i32,
                entries: Vec::new(),
                agent_error_code: String::new(),
                verification_code: code,
                pending_expires_at_ms: expires_at_ms,
                error_code: String::new(),
            },
            PrepareOutcome::Error(error) => ListRemoteAgentsResponse {
                outcome: PeerEnvironmentOutcome::Error as i32,
                entries: Vec::new(),
                agent_error_code: String::new(),
                verification_code: String::new(),
                pending_expires_at_ms: 0,
                error_code: error.code().to_owned(),
            },
        })
    }

    async fn wait_remote_agent(
        &self,
        caller: A::LocalOwnerCtx,
        request: WaitRemoteAgentRequest,
        responses: ResponseSink<WaitRemoteAgentResponse>,
    ) -> Result<(), Trailer> {
        let target = request.target.ok_or_else(missing_target)?;
        let Some(reference) = request.reference else {
            return Err(Trailer::error(
                StatusCode::InvalidArgument,
                codes::INVALID_REQUEST,
                "Missing agent terminal reference.",
            ));
        };
        if request.timeout_ms == 0 || request.timeout_ms > 3_600_000 {
            return Err(Trailer::error(
                StatusCode::InvalidArgument,
                codes::INVALID_REQUEST,
                "timeout_ms must be between 1 and 3600000.",
            ));
        }

        let ready = match self.prepare_target(target).await {
            PrepareOutcome::Ready(ready) => ready,
            PrepareOutcome::Pending {
                code,
                expires_at_ms,
            } => {
                let _ = responses
                    .send(&WaitRemoteAgentResponse {
                        outcome: PeerEnvironmentOutcome::Pending as i32,
                        event_kind: 0,
                        entry: None,
                        agent_error_code: String::new(),
                        verification_code: code,
                        pending_expires_at_ms: expires_at_ms,
                        error_code: String::new(),
                    })
                    .await;
                return Ok(());
            }
            PrepareOutcome::Error(error) => {
                let _ = responses
                    .send(&WaitRemoteAgentResponse {
                        outcome: PeerEnvironmentOutcome::Error as i32,
                        event_kind: 0,
                        entry: None,
                        agent_error_code: String::new(),
                        verification_code: String::new(),
                        pending_expires_at_ms: 0,
                        error_code: error.code().to_owned(),
                    })
                    .await;
                return Ok(());
            }
        };

        let target_req = WaitTargetAgentRequest {
            reference: Some(reference),
            has_created_at: request.has_created_at,
            created_at: request.created_at,
            timeout_ms: request.timeout_ms,
        };
        let stream_opts = RpcCallOptions {
            deadline_ms: request.timeout_ms.saturating_add(25_000),
            ..Default::default()
        };
        let mut remote_stream =
            match PeerEnvironmentTargetServiceClient::new(ready.peer.rpc.clone())
                .wait_target_agent(&target_req, stream_opts)
                .await
            {
                Ok(stream) => stream,
                Err(err) => {
                    let code = map_remote_call_rpc_error(&err);
                    self.pool.call_failed(&ready, &err).await;
                    let _ = responses
                        .send(&WaitRemoteAgentResponse {
                            outcome: PeerEnvironmentOutcome::Error as i32,
                            event_kind: 0,
                            entry: None,
                            agent_error_code: String::new(),
                            verification_code: String::new(),
                            pending_expires_at_ms: 0,
                            error_code: code.to_owned(),
                        })
                        .await;
                    return Ok(());
                }
            };

        let ctx = caller.rpc_context();
        loop {
            let next = tokio::select! {
                msg = remote_stream.recv() => msg,
                () = ctx.cancelled() => {
                    remote_stream.cancel();
                    return Ok(());
                }
            };
            match next {
                Ok(Some(ev)) => {
                    let is_terminal = ev.kind != WaitAgentEventKind::Agent as i32;
                    let out = WaitRemoteAgentResponse {
                        outcome: PeerEnvironmentOutcome::AgentEvent as i32,
                        event_kind: ev.kind,
                        entry: ev.entry,
                        agent_error_code: ev.error_code,
                        verification_code: String::new(),
                        pending_expires_at_ms: 0,
                        error_code: String::new(),
                    };
                    if responses.send(&out).await.is_err() {
                        remote_stream.cancel();
                        return Ok(());
                    }
                    if is_terminal {
                        return Ok(());
                    }
                }
                Ok(None) => {
                    let _ = responses
                        .send(&WaitRemoteAgentResponse {
                            outcome: PeerEnvironmentOutcome::Error as i32,
                            event_kind: 0,
                            entry: None,
                            agent_error_code: String::new(),
                            verification_code: String::new(),
                            pending_expires_at_ms: 0,
                            error_code: "failed".to_owned(),
                        })
                        .await;
                    return Ok(());
                }
                Err(err) => {
                    let code = map_remote_call_rpc_error(&err);
                    self.pool.call_failed(&ready, &err).await;
                    let _ = responses
                        .send(&WaitRemoteAgentResponse {
                            outcome: PeerEnvironmentOutcome::Error as i32,
                            event_kind: 0,
                            entry: None,
                            agent_error_code: String::new(),
                            verification_code: String::new(),
                            pending_expires_at_ms: 0,
                            error_code: code.to_owned(),
                        })
                        .await;
                    return Ok(());
                }
            }
        }
    }

    async fn reply_remote_agent(
        &self,
        caller: A::LocalOwnerCtx,
        request: ReplyRemoteAgentRequest,
    ) -> Result<ReplyRemoteAgentResponse, Trailer> {
        let target = request.target.ok_or_else(missing_target)?;
        let agent = request
            .request
            .ok_or_else(|| invalid_request("Missing AgentRequest."))?;
        let input = ReplyInput::from_fields(request.input_kind, request.input_value);
        let request = ReplyAgent {
            request: Some(agent.into()),
            input,
        };
        let result = match target.try_into() {
            Ok(target) => self
                .reply_agent(caller.local_peer(), target, request)
                .await
                .map_err(IntoDomainError::into_domain_error)?,
            Err(_) => RemoteResult::Error(codes::FAILED.into()),
        };
        Ok(result.into())
    }

    async fn stop_remote_agent(
        &self,
        caller: A::LocalOwnerCtx,
        request: StopRemoteAgentRequest,
    ) -> Result<StopRemoteAgentResponse, Trailer> {
        let target = request.target.ok_or_else(missing_target)?;
        let reference = request
            .reference
            .ok_or_else(|| invalid_request("Missing agent terminal reference."))?;
        let request = StopAgent {
            reference: reference.try_into().ok(),
            created_at: request.has_created_at.then_some(request.created_at),
            turn: request.turn,
            state: request.state.into(),
            since: request.has_since.then_some(request.since),
        };
        let result = match target.try_into() {
            Ok(target) => self
                .stop_agent(caller.local_peer(), target, request)
                .await
                .map_err(IntoDomainError::into_domain_error)?,
            Err(_) => RemoteResult::Error(codes::FAILED.into()),
        };
        Ok(result.into())
    }

    async fn send_remote_terminal_input(
        &self,
        caller: A::LocalOwnerCtx,
        request: SendRemoteTerminalInputRequest,
    ) -> Result<SendRemoteTerminalInputResponse, Trailer> {
        let target = request.target.ok_or_else(missing_target)?;
        let reference = request
            .reference
            .ok_or_else(|| invalid_request("Missing terminal reference."))?;
        if request.data.is_empty()
            || request.data.len() > sigo_records::records::MAX_TERMINAL_INPUT_CHUNK_BYTES
        {
            return Err(invalid_request(
                "Input must be nonempty and within the terminal write limit.",
            ));
        }
        let request = SendInput {
            reference: reference.try_into().ok(),
            data: request.data,
        };
        let result = match target.try_into() {
            Ok(target) => self
                .send_input(caller.local_peer(), target, request)
                .await
                .map_err(IntoDomainError::into_domain_error)?,
            Err(_) => RemoteResult::Error(codes::FAILED.into()),
        };
        Ok(result.into())
    }

    async fn exec_remote_terminal_program(
        &self,
        caller: A::LocalOwnerCtx,
        request: ExecRemoteTerminalProgramRequest,
    ) -> Result<ExecRemoteTerminalProgramResponse, Trailer> {
        let target = request.target.ok_or_else(missing_target)?;
        let reference = request
            .reference
            .ok_or_else(|| invalid_request("Missing terminal reference."))?;
        if request.argv.is_empty() {
            return Err(invalid_request("Program argv must be nonempty."));
        }
        let request = ExecProgram {
            reference: reference.try_into().ok(),
            argv: request.argv,
            timeout_seconds: request.timeout_seconds,
        };
        let result = match target.try_into() {
            Ok(target) => self
                .exec_program(caller.local_peer(), target, request)
                .await
                .map_err(IntoDomainError::into_domain_error)?,
            Err(_) => RemoteResult::Error(codes::FAILED.into()),
        };
        Ok(result.into())
    }

    async fn update_peer_environment(
        &self,
        caller: A::LocalOwnerCtx,
        request: UpdatePeerEnvironmentRequest,
    ) -> Result<UpdatePeerEnvironmentResponse, Trailer> {
        let target = request.target.ok_or_else(missing_target)?;
        let result = match target.try_into() {
            Ok(target) => self
                .update_computer(caller.local_peer(), target)
                .await
                .map_err(IntoDomainError::into_domain_error)?,
            Err(_) => RemoteResult::Error(codes::FAILED.into()),
        };
        Ok(result.into())
    }
}

impl PeerEnvironmentRpc {
    async fn prepare_target(&self, target: PeerEnvironmentTarget) -> PrepareOutcome {
        match target.try_into() {
            Ok(target) => self.prepare(&target).await,
            Err(err) => PrepareOutcome::Error(PrepareFailure::InvalidTarget(err)),
        }
    }
}
