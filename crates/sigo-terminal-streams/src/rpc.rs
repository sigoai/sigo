//! Generated `sigo.terminals.v1.TerminalService` implementation injected with narrow ports.

use std::sync::Arc;

use sigo_protocol::terminals::v1::{
    ExecProgramRequest, ExecProgramResponse, SendInputRequest, SendInputResponse, TerminalRef,
    TerminalService,
};
use sigo_rpc::{RpcAuthorizer, StatusCode, Trailer};
use sigo_types::error::codes;

use crate::config::{TerminalApprovalPort, TerminalOwnerCall};
use crate::manager::TerminalStreams;
use crate::{CommandError, CommandTarget, ExecProgram, ProgramOutput, SendInput};

fn parse_target(reference: Option<TerminalRef>) -> Result<CommandTarget, CommandError> {
    let reference = reference.ok_or(CommandError::TerminalUnavailable)?;
    Ok(CommandTarget {
        environment_id: reference
            .environment_id
            .parse()
            .map_err(|_| CommandError::TerminalUnavailable)?,
        core_id: reference
            .core_id
            .parse()
            .map_err(|_| CommandError::CoreUnavailable)?,
        terminal_id: reference
            .terminal_id
            .parse()
            .map_err(|_| CommandError::TerminalUnavailable)?,
    })
}

fn error_code(error: CommandError) -> String {
    match error {
        CommandError::TerminalUnavailable => codes::TERMINAL_UNAVAILABLE,
        CommandError::CoreUnavailable => codes::CORE_UNAVAILABLE,
        CommandError::Unsupported => codes::UNSUPPORTED,
        CommandError::ExecFailed => codes::EXEC_FAILED,
        CommandError::OutcomeUnknown => codes::OUTCOME_UNKNOWN,
    }
    .to_owned()
}

fn input_response(result: Result<(), CommandError>) -> SendInputResponse {
    SendInputResponse {
        accepted: result.is_ok(),
        error_code: result.err().map(error_code).unwrap_or_default(),
    }
}

fn program_response(result: Result<ProgramOutput, CommandError>) -> ExecProgramResponse {
    match result {
        Ok(output) => ExecProgramResponse {
            stdout: output.stdout,
            stderr: output.stderr,
            has_exit_code: output.exit_code.is_some(),
            exit_code: output.exit_code.unwrap_or_default(),
            timed_out: output.timed_out,
            truncated: output.truncated,
            error_code: String::new(),
        },
        Err(error) => ExecProgramResponse {
            error_code: error_code(error),
            ..Default::default()
        },
    }
}

/// Generated `TerminalService` implementation over constructor-injected stream and approval ports.
pub struct TerminalRpcService {
    streams: TerminalStreams,
    approval: Arc<dyn TerminalApprovalPort>,
}

impl TerminalRpcService {
    pub fn new(streams: TerminalStreams, approval: Arc<dyn TerminalApprovalPort>) -> Self {
        Self { streams, approval }
    }
}

impl<A> TerminalService<A> for TerminalRpcService
where
    A: RpcAuthorizer,
    A::LocalOwnerCtx: TerminalOwnerCall,
{
    async fn send_input(
        &self,
        caller: A::LocalOwnerCtx,
        request: SendInputRequest,
    ) -> Result<SendInputResponse, Trailer> {
        let target = match parse_target(request.reference) {
            Ok(target) => target,
            Err(error) => return Ok(input_response(Err(error))),
        };
        let request = SendInput {
            target,
            data: request.data,
        };
        if !self
            .streams
            .is_machine_target(&request.target.core_id, &request.target.terminal_id)
            .await
        {
            return Ok(input_response(self.streams.send_input(request).await));
        }
        if !self.approval.allow_remote_writes() {
            return Err(Trailer::error(
                StatusCode::PermissionDenied,
                codes::REMOTE_WRITE_DISABLED,
                "Cross-Computer writes are disabled by the Computer service.",
            ));
        }
        self.approval
            .admit_send_input(caller.terminal_peer(), self.streams.clone(), request)
            .await
            .map(input_response)
            .map_err(Into::into)
    }

    async fn exec_program(
        &self,
        caller: A::LocalOwnerCtx,
        request: ExecProgramRequest,
    ) -> Result<ExecProgramResponse, Trailer> {
        let target = match parse_target(request.reference) {
            Ok(target) => target,
            Err(error) => return Ok(program_response(Err(error))),
        };
        let request = ExecProgram {
            target,
            argv: request.argv,
            timeout_seconds: request.timeout_seconds,
        };
        if !self
            .streams
            .is_machine_target(&request.target.core_id, &request.target.terminal_id)
            .await
        {
            return Ok(program_response(self.streams.exec_program(request).await));
        }
        if !self.approval.allow_remote_writes() {
            return Err(Trailer::error(
                StatusCode::PermissionDenied,
                codes::REMOTE_WRITE_DISABLED,
                "Cross-Computer writes are disabled by the Computer service.",
            ));
        }
        self.approval
            .admit_exec_program(caller.terminal_peer(), self.streams.clone(), request)
            .await
            .map(program_response)
            .map_err(Into::into)
    }
}
