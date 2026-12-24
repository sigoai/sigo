//! Approval-guarded remote write operations executed against the cached peer session.

use std::sync::Arc;
use std::time::Duration;

use sigo_protocol::environment::v1::{
    ApplyRemoteUpdateRequest, ExecRemoteTerminalProgramResponse, ExecTargetTerminalProgramRequest,
    PeerEnvironmentOutcome, PeerEnvironmentTarget, PeerEnvironmentTargetServiceClient,
    ReplyRemoteAgentResponse, ReplyTargetAgentRequest, SendRemoteTerminalInputResponse,
    SendTargetTerminalInputRequest, StopRemoteAgentResponse, StopTargetAgentRequest,
    UpdatePeerEnvironmentResponse,
};
use sigo_protocol::terminals::v1::{AgentRequest, TerminalRef};
use sigo_rpc::RpcCallOptions;
use sigo_types::error::codes;

use crate::config::{Config, PREPARE_TIMEOUT_MS};
use crate::peer::PrepareOutcome;
use crate::pool::PeerEnvironmentPool;
use crate::ports::PeerIdentityPort;
use crate::prepare::{classify_inflight_write_error, classify_remote_update_rpc_error};

async fn prepare(pool: &PeerEnvironmentPool, target: &PeerEnvironmentTarget) -> PrepareOutcome {
    pool.prepare(target.clone(), Duration::from_millis(PREPARE_TIMEOUT_MS))
        .await
}

pub(crate) async fn execute_update_remote_computer(
    _config: &Config,
    pool: &PeerEnvironmentPool,
    _identity: &dyn PeerIdentityPort,
    target: &PeerEnvironmentTarget,
) -> UpdatePeerEnvironmentResponse {
    let timeout = Duration::from_millis(PREPARE_TIMEOUT_MS);
    match pool.prepare_any_protocol(target.clone(), timeout).await {
        PrepareOutcome::Ready(ready) => {
            if !ready.status.allow_remote_writes {
                UpdatePeerEnvironmentResponse {
                    outcome: PeerEnvironmentOutcome::Error as i32,
                    verification_code: String::new(),
                    pending_expires_at_ms: 0,
                    error_code: codes::REMOTE_WRITE_DISABLED.to_owned(),
                }
            } else if !ready
                .status
                .features
                .iter()
                .any(|f| f == sigo_host_core::REMOTE_RUNTIME_UPDATE_FEATURE)
            {
                UpdatePeerEnvironmentResponse {
                    outcome: PeerEnvironmentOutcome::Error as i32,
                    verification_code: String::new(),
                    pending_expires_at_ms: 0,
                    error_code: codes::UPDATE_UNAVAILABLE.to_owned(),
                }
            } else {
                let target_req = ApplyRemoteUpdateRequest {
                    target_generation: ready.target_generation,
                    source_environment_id: ready.source_id,
                    source_generation: ready.source_generation,
                    admission: 1,
                };
                let opts = RpcCallOptions {
                    deadline_ms: crate::config::RPC_TIMEOUT_MS,
                    ..Default::default()
                };
                match PeerEnvironmentTargetServiceClient::new(ready.peer.rpc.clone())
                    .apply_remote_update(&target_req, opts)
                    .await
                {
                    Ok(reply) if reply.started => UpdatePeerEnvironmentResponse {
                        outcome: PeerEnvironmentOutcome::UpdateStarted as i32,
                        verification_code: String::new(),
                        pending_expires_at_ms: 0,
                        error_code: String::new(),
                    },
                    Ok(_) => UpdatePeerEnvironmentResponse {
                        outcome: PeerEnvironmentOutcome::Error as i32,
                        verification_code: String::new(),
                        pending_expires_at_ms: 0,
                        error_code: "unconfirmed".to_owned(),
                    },
                    Err(err) => {
                        let (code, should_evict) = classify_remote_update_rpc_error(&err);
                        if should_evict {
                            pool.evict(ready.scope.clone(), Arc::clone(&ready.peer))
                                .await;
                        }
                        UpdatePeerEnvironmentResponse {
                            outcome: PeerEnvironmentOutcome::Error as i32,
                            verification_code: String::new(),
                            pending_expires_at_ms: 0,
                            error_code: code.to_owned(),
                        }
                    }
                }
            }
        }
        PrepareOutcome::Pending {
            code,
            expires_at_ms,
        } => UpdatePeerEnvironmentResponse {
            outcome: PeerEnvironmentOutcome::Pending as i32,
            verification_code: code,
            pending_expires_at_ms: expires_at_ms,
            error_code: String::new(),
        },
        PrepareOutcome::Error(code) => UpdatePeerEnvironmentResponse {
            outcome: PeerEnvironmentOutcome::Error as i32,
            verification_code: String::new(),
            pending_expires_at_ms: 0,
            error_code: code.to_owned(),
        },
    }
}

pub(crate) async fn execute_reply_remote_agent(
    config: &Config,
    pool: &PeerEnvironmentPool,
    _identity: &dyn PeerIdentityPort,
    target: &PeerEnvironmentTarget,
    agent_req: AgentRequest,
    input_kind: i32,
    input_value: String,
) -> ReplyRemoteAgentResponse {
    let _ = config;
    match prepare(pool, target).await {
        PrepareOutcome::Ready(ready) => {
            if ready.status.allow_remote_writes {
                let target_req = ReplyTargetAgentRequest {
                    request: Some(agent_req),
                    input_kind,
                    input_value,
                };
                let opts = RpcCallOptions {
                    deadline_ms: 20_000,
                    ..Default::default()
                };
                match PeerEnvironmentTargetServiceClient::new(ready.peer.rpc.clone())
                    .reply_target_agent(&target_req, opts)
                    .await
                {
                    Ok(replied) => ReplyRemoteAgentResponse {
                        outcome: PeerEnvironmentOutcome::AgentReply as i32,
                        status: replied.status,
                        agent: replied.agent,
                        agent_error_code: replied.error_code,
                        verification_code: String::new(),
                        pending_expires_at_ms: 0,
                        error_code: String::new(),
                    },
                    Err(err) => {
                        if let Some(code) = classify_inflight_write_error(&err) {
                            if code != codes::REMOTE_WRITE_DISABLED {
                                pool.evict(ready.scope.clone(), Arc::clone(&ready.peer))
                                    .await;
                            }
                            ReplyRemoteAgentResponse {
                                outcome: PeerEnvironmentOutcome::Error as i32,
                                status: String::new(),
                                agent: None,
                                agent_error_code: String::new(),
                                verification_code: String::new(),
                                pending_expires_at_ms: 0,
                                error_code: code.to_owned(),
                            }
                        } else {
                            pool.evict(ready.scope.clone(), Arc::clone(&ready.peer))
                                .await;
                            ReplyRemoteAgentResponse {
                                outcome: PeerEnvironmentOutcome::AgentReply as i32,
                                status: String::new(),
                                agent: None,
                                agent_error_code: "outcome_unknown".to_owned(),
                                verification_code: String::new(),
                                pending_expires_at_ms: 0,
                                error_code: String::new(),
                            }
                        }
                    }
                }
            } else {
                ReplyRemoteAgentResponse {
                    outcome: PeerEnvironmentOutcome::Error as i32,
                    status: String::new(),
                    agent: None,
                    agent_error_code: String::new(),
                    verification_code: String::new(),
                    pending_expires_at_ms: 0,
                    error_code: codes::REMOTE_WRITE_DISABLED.to_owned(),
                }
            }
        }
        PrepareOutcome::Pending {
            code,
            expires_at_ms,
        } => ReplyRemoteAgentResponse {
            outcome: PeerEnvironmentOutcome::Pending as i32,
            status: String::new(),
            agent: None,
            agent_error_code: String::new(),
            verification_code: code,
            pending_expires_at_ms: expires_at_ms,
            error_code: String::new(),
        },
        PrepareOutcome::Error(code) => ReplyRemoteAgentResponse {
            outcome: PeerEnvironmentOutcome::Error as i32,
            status: String::new(),
            agent: None,
            agent_error_code: String::new(),
            verification_code: String::new(),
            pending_expires_at_ms: 0,
            error_code: code.to_owned(),
        },
    }
}

pub(crate) async fn execute_stop_remote_agent(
    config: &Config,
    pool: &PeerEnvironmentPool,
    _identity: &dyn PeerIdentityPort,
    target: &PeerEnvironmentTarget,
    target_req: StopTargetAgentRequest,
) -> StopRemoteAgentResponse {
    let _ = config;
    match prepare(pool, target).await {
        PrepareOutcome::Ready(ready) => {
            if ready.status.allow_remote_writes {
                let opts = RpcCallOptions {
                    deadline_ms: 20_000,
                    ..Default::default()
                };
                match PeerEnvironmentTargetServiceClient::new(ready.peer.rpc.clone())
                    .stop_target_agent(&target_req, opts)
                    .await
                {
                    Ok(stopped) => StopRemoteAgentResponse {
                        outcome: PeerEnvironmentOutcome::AgentStopped as i32,
                        stopped: stopped.stopped,
                        agent_error_code: stopped.error_code,
                        verification_code: String::new(),
                        pending_expires_at_ms: 0,
                        error_code: String::new(),
                    },
                    Err(err) => {
                        if let Some(code) = classify_inflight_write_error(&err) {
                            if code != codes::REMOTE_WRITE_DISABLED {
                                pool.evict(ready.scope.clone(), Arc::clone(&ready.peer))
                                    .await;
                            }
                            StopRemoteAgentResponse {
                                outcome: PeerEnvironmentOutcome::Error as i32,
                                stopped: false,
                                agent_error_code: String::new(),
                                verification_code: String::new(),
                                pending_expires_at_ms: 0,
                                error_code: code.to_owned(),
                            }
                        } else {
                            pool.evict(ready.scope.clone(), Arc::clone(&ready.peer))
                                .await;
                            StopRemoteAgentResponse {
                                outcome: PeerEnvironmentOutcome::AgentStopped as i32,
                                stopped: false,
                                agent_error_code: "outcome_unknown".to_owned(),
                                verification_code: String::new(),
                                pending_expires_at_ms: 0,
                                error_code: String::new(),
                            }
                        }
                    }
                }
            } else {
                StopRemoteAgentResponse {
                    outcome: PeerEnvironmentOutcome::Error as i32,
                    stopped: false,
                    agent_error_code: String::new(),
                    verification_code: String::new(),
                    pending_expires_at_ms: 0,
                    error_code: codes::REMOTE_WRITE_DISABLED.to_owned(),
                }
            }
        }
        PrepareOutcome::Pending {
            code,
            expires_at_ms,
        } => StopRemoteAgentResponse {
            outcome: PeerEnvironmentOutcome::Pending as i32,
            stopped: false,
            agent_error_code: String::new(),
            verification_code: code,
            pending_expires_at_ms: expires_at_ms,
            error_code: String::new(),
        },
        PrepareOutcome::Error(code) => StopRemoteAgentResponse {
            outcome: PeerEnvironmentOutcome::Error as i32,
            stopped: false,
            agent_error_code: String::new(),
            verification_code: String::new(),
            pending_expires_at_ms: 0,
            error_code: code.to_owned(),
        },
    }
}

pub(crate) async fn execute_send_remote_terminal_input(
    config: &Config,
    pool: &PeerEnvironmentPool,
    _identity: &dyn PeerIdentityPort,
    target: &PeerEnvironmentTarget,
    reference: TerminalRef,
    data: Vec<u8>,
) -> SendRemoteTerminalInputResponse {
    let _ = config;
    match prepare(pool, target).await {
        PrepareOutcome::Ready(ready) => {
            if ready.status.allow_remote_writes {
                let target_req = SendTargetTerminalInputRequest {
                    reference: Some(reference),
                    data,
                };
                let opts = RpcCallOptions {
                    deadline_ms: 15_000,
                    ..Default::default()
                };
                match PeerEnvironmentTargetServiceClient::new(ready.peer.rpc.clone())
                    .send_target_terminal_input(&target_req, opts)
                    .await
                {
                    Ok(sent) => SendRemoteTerminalInputResponse {
                        outcome: PeerEnvironmentOutcome::TerminalSent as i32,
                        accepted: sent.accepted,
                        terminal_error_code: sent.error_code,
                        verification_code: String::new(),
                        pending_expires_at_ms: 0,
                        error_code: String::new(),
                    },
                    Err(err) => {
                        if let Some(code) = classify_inflight_write_error(&err) {
                            if code != codes::REMOTE_WRITE_DISABLED {
                                pool.evict(ready.scope.clone(), Arc::clone(&ready.peer))
                                    .await;
                            }
                            SendRemoteTerminalInputResponse {
                                outcome: PeerEnvironmentOutcome::Error as i32,
                                accepted: false,
                                terminal_error_code: String::new(),
                                verification_code: String::new(),
                                pending_expires_at_ms: 0,
                                error_code: code.to_owned(),
                            }
                        } else {
                            pool.evict(ready.scope.clone(), Arc::clone(&ready.peer))
                                .await;
                            SendRemoteTerminalInputResponse {
                                outcome: PeerEnvironmentOutcome::TerminalSent as i32,
                                accepted: false,
                                terminal_error_code: "outcome_unknown".to_owned(),
                                verification_code: String::new(),
                                pending_expires_at_ms: 0,
                                error_code: String::new(),
                            }
                        }
                    }
                }
            } else {
                SendRemoteTerminalInputResponse {
                    outcome: PeerEnvironmentOutcome::Error as i32,
                    accepted: false,
                    terminal_error_code: String::new(),
                    verification_code: String::new(),
                    pending_expires_at_ms: 0,
                    error_code: codes::REMOTE_WRITE_DISABLED.to_owned(),
                }
            }
        }
        PrepareOutcome::Pending {
            code,
            expires_at_ms,
        } => SendRemoteTerminalInputResponse {
            outcome: PeerEnvironmentOutcome::Pending as i32,
            accepted: false,
            terminal_error_code: String::new(),
            verification_code: code,
            pending_expires_at_ms: expires_at_ms,
            error_code: String::new(),
        },
        PrepareOutcome::Error(code) => SendRemoteTerminalInputResponse {
            outcome: PeerEnvironmentOutcome::Error as i32,
            accepted: false,
            terminal_error_code: String::new(),
            verification_code: String::new(),
            pending_expires_at_ms: 0,
            error_code: code.to_owned(),
        },
    }
}

pub(crate) async fn execute_exec_remote_terminal_program(
    config: &Config,
    pool: &PeerEnvironmentPool,
    _identity: &dyn PeerIdentityPort,
    target: &PeerEnvironmentTarget,
    reference: TerminalRef,
    argv: Vec<String>,
    timeout_seconds: u32,
) -> ExecRemoteTerminalProgramResponse {
    let _ = config;
    match prepare(pool, target).await {
        PrepareOutcome::Ready(ready) => {
            if ready.status.allow_remote_writes {
                let timeout_secs = if timeout_seconds == 0 {
                    10
                } else {
                    timeout_seconds
                };
                let target_req = ExecTargetTerminalProgramRequest {
                    reference: Some(reference),
                    argv,
                    timeout_seconds: timeout_secs,
                };
                let opts = RpcCallOptions {
                    deadline_ms: u64::from(timeout_secs)
                        .saturating_add(12)
                        .saturating_mul(1_000),
                    ..Default::default()
                };
                match PeerEnvironmentTargetServiceClient::new(ready.peer.rpc.clone())
                    .exec_target_terminal_program(&target_req, opts)
                    .await
                {
                    Ok(executed) => ExecRemoteTerminalProgramResponse {
                        outcome: PeerEnvironmentOutcome::TerminalExecuted as i32,
                        stdout: executed.stdout,
                        stderr: executed.stderr,
                        has_exit_code: executed.has_exit_code,
                        exit_code: executed.exit_code,
                        timed_out: executed.timed_out,
                        truncated: executed.truncated,
                        terminal_error_code: executed.error_code,
                        verification_code: String::new(),
                        pending_expires_at_ms: 0,
                        error_code: String::new(),
                    },
                    Err(err) => {
                        if let Some(code) = classify_inflight_write_error(&err) {
                            if code != codes::REMOTE_WRITE_DISABLED {
                                pool.evict(ready.scope.clone(), Arc::clone(&ready.peer))
                                    .await;
                            }
                            ExecRemoteTerminalProgramResponse {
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
                                error_code: code.to_owned(),
                            }
                        } else {
                            pool.evict(ready.scope.clone(), Arc::clone(&ready.peer))
                                .await;
                            ExecRemoteTerminalProgramResponse {
                                outcome: PeerEnvironmentOutcome::TerminalExecuted as i32,
                                stdout: Vec::new(),
                                stderr: Vec::new(),
                                has_exit_code: false,
                                exit_code: 0,
                                timed_out: false,
                                truncated: false,
                                terminal_error_code: "outcome_unknown".to_owned(),
                                verification_code: String::new(),
                                pending_expires_at_ms: 0,
                                error_code: String::new(),
                            }
                        }
                    }
                }
            } else {
                ExecRemoteTerminalProgramResponse {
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
                }
            }
        }
        PrepareOutcome::Pending {
            code,
            expires_at_ms,
        } => ExecRemoteTerminalProgramResponse {
            outcome: PeerEnvironmentOutcome::Pending as i32,
            stdout: Vec::new(),
            stderr: Vec::new(),
            has_exit_code: false,
            exit_code: 0,
            timed_out: false,
            truncated: false,
            terminal_error_code: String::new(),
            verification_code: code,
            pending_expires_at_ms: expires_at_ms,
            error_code: String::new(),
        },
        PrepareOutcome::Error(code) => ExecRemoteTerminalProgramResponse {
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
            error_code: code.to_owned(),
        },
    }
}
