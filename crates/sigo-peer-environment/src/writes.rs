//! Approval-guarded initiator write operations over injected ports.

use std::sync::Arc;

use sigo_protocol::environment::v1::{
    ExecRemoteTerminalProgramRequest, ExecRemoteTerminalProgramResponse, PeerEnvironmentOutcome,
    ReplyRemoteAgentRequest, ReplyRemoteAgentResponse, SendRemoteTerminalInputRequest,
    SendRemoteTerminalInputResponse, StopRemoteAgentRequest, StopRemoteAgentResponse,
    UpdatePeerEnvironmentRequest, UpdatePeerEnvironmentResponse,
};
use sigo_rpc::{StatusCode, Trailer};
use sigo_types::error::codes;

use crate::initiator::PeerEnvironmentRpc;
use crate::operations::{
    execute_exec_remote_terminal_program, execute_reply_remote_agent,
    execute_send_remote_terminal_input, execute_stop_remote_agent, execute_update_remote_computer,
};
use crate::ports::{ApprovalExecutionOutcome, ApprovalFacts, ApprovalResponse};

fn missing_target() -> Trailer {
    Trailer::error(
        StatusCode::InvalidArgument,
        codes::INVALID_REQUEST,
        "Missing RemoteComputerTarget.",
    )
}

impl PeerEnvironmentRpc {
    pub(crate) async fn reply_remote_agent_impl(
        &self,
        caller_identity: Arc<dyn std::any::Any + Send + Sync>,
        request: ReplyRemoteAgentRequest,
    ) -> Result<ReplyRemoteAgentResponse, Trailer> {
        let Some(target) = request.target else {
            return Err(missing_target());
        };
        let Some(agent_req) = request.request else {
            return Err(Trailer::error(
                StatusCode::InvalidArgument,
                codes::INVALID_REQUEST,
                "Missing AgentRequest.",
            ));
        };
        if !self.config.allow_remote_writes {
            return Ok(ReplyRemoteAgentResponse {
                outcome: PeerEnvironmentOutcome::Error as i32,
                status: String::new(),
                agent: None,
                agent_error_code: String::new(),
                verification_code: String::new(),
                pending_expires_at_ms: 0,
                error_code: codes::REMOTE_WRITE_DISABLED.to_owned(),
            });
        }
        let target_label = agent_req.reference.as_ref().map_or_else(
            || target.environment_id.clone(),
            |r| format!("{} / {} / {}", r.environment_id, r.core_id, r.terminal_id),
        );
        let facts = ApprovalFacts {
            action: "Reply to agent".to_owned(),
            target: target_label,
        };
        let input_kind = request.input_kind;
        let input_value = request.input_value;
        let immediate_config = self.config.clone();
        let immediate_pool = self.pool.clone();
        let immediate_identity = Arc::clone(&self.identity);
        let immediate_target = target.clone();
        let immediate_req = agent_req.clone();
        let immediate_value = input_value.clone();
        let deferred_config = self.config.clone();
        let deferred_pool = self.pool.clone();
        let deferred_identity = Arc::clone(&self.identity);
        let result = self
            .approval
            .admit(
                caller_identity,
                facts,
                Box::new(move || {
                    Box::pin(async move {
                        let res = execute_reply_remote_agent(
                            &immediate_config,
                            &immediate_pool,
                            immediate_identity.as_ref(),
                            &immediate_target,
                            immediate_req,
                            input_kind,
                            immediate_value,
                        )
                        .await;
                        ApprovalResponse::ReplyRemoteAgent(Box::new(res))
                    })
                }),
                Box::new(move || {
                    Box::pin(async move {
                        let res = execute_reply_remote_agent(
                            &deferred_config,
                            &deferred_pool,
                            deferred_identity.as_ref(),
                            &target,
                            agent_req,
                            input_kind,
                            input_value,
                        )
                        .await;
                        if res.status == "sent" {
                            ApprovalExecutionOutcome::Succeeded
                        } else if res.agent_error_code == "outcome_unknown" {
                            ApprovalExecutionOutcome::OutcomeUnknown
                        } else {
                            ApprovalExecutionOutcome::Unavailable
                        }
                    })
                }),
            )
            .await
            .map_err(super::ports::ApprovalAdmissionError::into_trailer)?;
        match result {
            ApprovalResponse::ReplyRemoteAgent(res) => Ok(*res),
            _ => Ok(ReplyRemoteAgentResponse {
                outcome: PeerEnvironmentOutcome::Error as i32,
                status: String::new(),
                agent: None,
                agent_error_code: String::new(),
                verification_code: String::new(),
                pending_expires_at_ms: 0,
                error_code: "failed".to_owned(),
            }),
        }
    }

    pub(crate) async fn stop_remote_agent_impl(
        &self,
        caller_identity: Arc<dyn std::any::Any + Send + Sync>,
        request: StopRemoteAgentRequest,
    ) -> Result<StopRemoteAgentResponse, Trailer> {
        let Some(target) = request.target.clone() else {
            return Err(missing_target());
        };
        let Some(reference) = request.reference.clone() else {
            return Err(Trailer::error(
                StatusCode::InvalidArgument,
                codes::INVALID_REQUEST,
                "Missing agent terminal reference.",
            ));
        };
        if !self.config.allow_remote_writes {
            return Ok(StopRemoteAgentResponse {
                outcome: PeerEnvironmentOutcome::Error as i32,
                stopped: false,
                agent_error_code: String::new(),
                verification_code: String::new(),
                pending_expires_at_ms: 0,
                error_code: codes::REMOTE_WRITE_DISABLED.to_owned(),
            });
        }
        let facts = ApprovalFacts {
            action: "Stop agent".to_owned(),
            target: format!(
                "{} / {} / {}",
                reference.environment_id, reference.core_id, reference.terminal_id
            ),
        };
        let target_req = sigo_protocol::environment::v1::StopTargetAgentRequest {
            reference: Some(reference),
            has_created_at: request.has_created_at,
            created_at: request.created_at,
            turn: request.turn,
            state: request.state,
            has_since: request.has_since,
            since: request.since,
        };
        let immediate_config = self.config.clone();
        let immediate_pool = self.pool.clone();
        let immediate_identity = Arc::clone(&self.identity);
        let immediate_target = target.clone();
        let immediate_req = target_req.clone();
        let deferred_config = self.config.clone();
        let deferred_pool = self.pool.clone();
        let deferred_identity = Arc::clone(&self.identity);
        let result = self
            .approval
            .admit(
                caller_identity,
                facts,
                Box::new(move || {
                    Box::pin(async move {
                        let res = execute_stop_remote_agent(
                            &immediate_config,
                            &immediate_pool,
                            immediate_identity.as_ref(),
                            &immediate_target,
                            immediate_req,
                        )
                        .await;
                        ApprovalResponse::StopRemoteAgent(Box::new(res))
                    })
                }),
                Box::new(move || {
                    Box::pin(async move {
                        let res = execute_stop_remote_agent(
                            &deferred_config,
                            &deferred_pool,
                            deferred_identity.as_ref(),
                            &target,
                            target_req,
                        )
                        .await;
                        if res.stopped {
                            ApprovalExecutionOutcome::Succeeded
                        } else if res.agent_error_code == "outcome_unknown" {
                            ApprovalExecutionOutcome::OutcomeUnknown
                        } else {
                            ApprovalExecutionOutcome::Unavailable
                        }
                    })
                }),
            )
            .await
            .map_err(super::ports::ApprovalAdmissionError::into_trailer)?;
        match result {
            ApprovalResponse::StopRemoteAgent(res) => Ok(*res),
            _ => Ok(StopRemoteAgentResponse {
                outcome: PeerEnvironmentOutcome::Error as i32,
                stopped: false,
                agent_error_code: String::new(),
                verification_code: String::new(),
                pending_expires_at_ms: 0,
                error_code: "failed".to_owned(),
            }),
        }
    }

    pub(crate) async fn send_remote_terminal_input_impl(
        &self,
        caller_identity: Arc<dyn std::any::Any + Send + Sync>,
        request: SendRemoteTerminalInputRequest,
    ) -> Result<SendRemoteTerminalInputResponse, Trailer> {
        let Some(target) = request.target else {
            return Err(missing_target());
        };
        let Some(reference) = request.reference else {
            return Err(Trailer::error(
                StatusCode::InvalidArgument,
                codes::INVALID_REQUEST,
                "Missing terminal reference.",
            ));
        };
        if request.data.is_empty()
            || request.data.len() > sigo_records::records::MAX_TERMINAL_INPUT_CHUNK_BYTES
        {
            return Err(Trailer::error(
                StatusCode::InvalidArgument,
                codes::INVALID_REQUEST,
                "Input must be nonempty and within the terminal write limit.",
            ));
        }
        if reference.environment_id != target.environment_id {
            return Ok(SendRemoteTerminalInputResponse {
                outcome: PeerEnvironmentOutcome::TerminalSent as i32,
                accepted: false,
                terminal_error_code: "terminal_unavailable".to_owned(),
                verification_code: String::new(),
                pending_expires_at_ms: 0,
                error_code: String::new(),
            });
        }
        if !self.config.allow_remote_writes {
            return Ok(SendRemoteTerminalInputResponse {
                outcome: PeerEnvironmentOutcome::Error as i32,
                accepted: false,
                terminal_error_code: String::new(),
                verification_code: String::new(),
                pending_expires_at_ms: 0,
                error_code: codes::REMOTE_WRITE_DISABLED.to_owned(),
            });
        }
        let facts = ApprovalFacts {
            action: "terminal send".to_owned(),
            target: format!(
                "{}/{}/{}",
                reference.environment_id, reference.core_id, reference.terminal_id
            ),
        };
        let data = request.data;
        let immediate_config = self.config.clone();
        let immediate_pool = self.pool.clone();
        let immediate_identity = Arc::clone(&self.identity);
        let immediate_target = target.clone();
        let immediate_ref = reference.clone();
        let immediate_data = data.clone();
        let deferred_config = self.config.clone();
        let deferred_pool = self.pool.clone();
        let deferred_identity = Arc::clone(&self.identity);
        let result = self
            .approval
            .admit(
                caller_identity,
                facts,
                Box::new(move || {
                    Box::pin(async move {
                        let res = execute_send_remote_terminal_input(
                            &immediate_config,
                            &immediate_pool,
                            immediate_identity.as_ref(),
                            &immediate_target,
                            immediate_ref,
                            immediate_data,
                        )
                        .await;
                        ApprovalResponse::SendRemoteTerminalInput(Box::new(res))
                    })
                }),
                Box::new(move || {
                    Box::pin(async move {
                        let res = execute_send_remote_terminal_input(
                            &deferred_config,
                            &deferred_pool,
                            deferred_identity.as_ref(),
                            &target,
                            reference,
                            data,
                        )
                        .await;
                        if res.accepted {
                            ApprovalExecutionOutcome::Succeeded
                        } else if res.terminal_error_code == "outcome_unknown" {
                            ApprovalExecutionOutcome::OutcomeUnknown
                        } else {
                            ApprovalExecutionOutcome::Unavailable
                        }
                    })
                }),
            )
            .await
            .map_err(super::ports::ApprovalAdmissionError::into_trailer)?;
        match result {
            ApprovalResponse::SendRemoteTerminalInput(res) => Ok(*res),
            _ => Ok(SendRemoteTerminalInputResponse {
                outcome: PeerEnvironmentOutcome::Error as i32,
                accepted: false,
                terminal_error_code: String::new(),
                verification_code: String::new(),
                pending_expires_at_ms: 0,
                error_code: "failed".to_owned(),
            }),
        }
    }

    pub(crate) async fn exec_remote_terminal_program_impl(
        &self,
        caller_identity: Arc<dyn std::any::Any + Send + Sync>,
        request: ExecRemoteTerminalProgramRequest,
    ) -> Result<ExecRemoteTerminalProgramResponse, Trailer> {
        let Some(target) = request.target else {
            return Err(missing_target());
        };
        let Some(reference) = request.reference else {
            return Err(Trailer::error(
                StatusCode::InvalidArgument,
                codes::INVALID_REQUEST,
                "Missing terminal reference.",
            ));
        };
        if request.argv.is_empty() {
            return Err(Trailer::error(
                StatusCode::InvalidArgument,
                codes::INVALID_REQUEST,
                "Program argv must be nonempty.",
            ));
        }
        if reference.environment_id != target.environment_id {
            return Ok(ExecRemoteTerminalProgramResponse {
                outcome: PeerEnvironmentOutcome::TerminalExecuted as i32,
                stdout: Vec::new(),
                stderr: Vec::new(),
                has_exit_code: false,
                exit_code: 0,
                timed_out: false,
                truncated: false,
                terminal_error_code: "terminal_unavailable".to_owned(),
                verification_code: String::new(),
                pending_expires_at_ms: 0,
                error_code: String::new(),
            });
        }
        if !self.config.allow_remote_writes {
            return Ok(ExecRemoteTerminalProgramResponse {
                outcome: PeerEnvironmentOutcome::Error as i32,
                stdout: Vec::new(),
                stderr: Vec::new(),
                has_exit_code: false,
                exit_code: 0,
                timed_out: false,
                truncated: false,
                terminal_error_code: String::new(),
                verification_code: String::new(),
                pending_expires_at_ms: 0,
                error_code: codes::REMOTE_WRITE_DISABLED.to_owned(),
            });
        }
        let facts = ApprovalFacts {
            action: "terminal exec".to_owned(),
            target: format!(
                "{}/{}/{}",
                reference.environment_id, reference.core_id, reference.terminal_id
            ),
        };
        let argv = request.argv;
        let timeout_seconds = request.timeout_seconds;
        let immediate_config = self.config.clone();
        let immediate_pool = self.pool.clone();
        let immediate_identity = Arc::clone(&self.identity);
        let immediate_target = target.clone();
        let immediate_ref = reference.clone();
        let immediate_argv = argv.clone();
        let deferred_config = self.config.clone();
        let deferred_pool = self.pool.clone();
        let deferred_identity = Arc::clone(&self.identity);
        let result = self
            .approval
            .admit(
                caller_identity,
                facts,
                Box::new(move || {
                    Box::pin(async move {
                        let res = execute_exec_remote_terminal_program(
                            &immediate_config,
                            &immediate_pool,
                            immediate_identity.as_ref(),
                            &immediate_target,
                            immediate_ref,
                            immediate_argv,
                            timeout_seconds,
                        )
                        .await;
                        ApprovalResponse::ExecRemoteTerminalProgram(Box::new(res))
                    })
                }),
                Box::new(move || {
                    Box::pin(async move {
                        let res = execute_exec_remote_terminal_program(
                            &deferred_config,
                            &deferred_pool,
                            deferred_identity.as_ref(),
                            &target,
                            reference,
                            argv,
                            timeout_seconds,
                        )
                        .await;
                        if res.outcome == PeerEnvironmentOutcome::TerminalExecuted as i32
                            && res.terminal_error_code.is_empty()
                        {
                            ApprovalExecutionOutcome::Succeeded
                        } else if res.terminal_error_code == "outcome_unknown" {
                            ApprovalExecutionOutcome::OutcomeUnknown
                        } else {
                            ApprovalExecutionOutcome::Unavailable
                        }
                    })
                }),
            )
            .await
            .map_err(super::ports::ApprovalAdmissionError::into_trailer)?;
        match result {
            ApprovalResponse::ExecRemoteTerminalProgram(res) => Ok(*res),
            _ => Ok(ExecRemoteTerminalProgramResponse {
                outcome: PeerEnvironmentOutcome::Error as i32,
                stdout: Vec::new(),
                stderr: Vec::new(),
                has_exit_code: false,
                exit_code: 0,
                timed_out: false,
                truncated: false,
                terminal_error_code: String::new(),
                verification_code: String::new(),
                pending_expires_at_ms: 0,
                error_code: "failed".to_owned(),
            }),
        }
    }

    pub(crate) async fn update_peer_environment_impl(
        &self,
        caller_identity: Arc<dyn std::any::Any + Send + Sync>,
        request: UpdatePeerEnvironmentRequest,
    ) -> Result<UpdatePeerEnvironmentResponse, Trailer> {
        let Some(target) = request.target else {
            return Err(missing_target());
        };
        if !self.config.allow_remote_writes {
            return Ok(UpdatePeerEnvironmentResponse {
                outcome: PeerEnvironmentOutcome::Error as i32,
                verification_code: String::new(),
                pending_expires_at_ms: 0,
                error_code: codes::REMOTE_WRITE_DISABLED.to_owned(),
            });
        }
        let facts = ApprovalFacts {
            action: "Update Sigo".to_owned(),
            target: target.environment_id.clone(),
        };
        let immediate_config = self.config.clone();
        let immediate_pool = self.pool.clone();
        let immediate_identity = Arc::clone(&self.identity);
        let immediate_target = target.clone();
        let deferred_config = self.config.clone();
        let deferred_pool = self.pool.clone();
        let deferred_identity = Arc::clone(&self.identity);
        let result = self
            .approval
            .admit(
                caller_identity,
                facts,
                Box::new(move || {
                    Box::pin(async move {
                        let res = execute_update_remote_computer(
                            &immediate_config,
                            &immediate_pool,
                            immediate_identity.as_ref(),
                            &immediate_target,
                        )
                        .await;
                        ApprovalResponse::UpdatePeerEnvironment(Box::new(res))
                    })
                }),
                Box::new(move || {
                    Box::pin(async move {
                        let res = execute_update_remote_computer(
                            &deferred_config,
                            &deferred_pool,
                            deferred_identity.as_ref(),
                            &target,
                        )
                        .await;
                        if res.outcome == PeerEnvironmentOutcome::UpdateStarted as i32 {
                            ApprovalExecutionOutcome::Succeeded
                        } else if res.error_code == "unconfirmed" {
                            ApprovalExecutionOutcome::OutcomeUnknown
                        } else {
                            ApprovalExecutionOutcome::Unavailable
                        }
                    })
                }),
            )
            .await
            .map_err(super::ports::ApprovalAdmissionError::into_trailer)?;
        match result {
            ApprovalResponse::UpdatePeerEnvironment(res) => Ok(*res),
            _ => Ok(UpdatePeerEnvironmentResponse {
                outcome: PeerEnvironmentOutcome::Error as i32,
                verification_code: String::new(),
                pending_expires_at_ms: 0,
                error_code: "failed".to_owned(),
            }),
        }
    }
}
