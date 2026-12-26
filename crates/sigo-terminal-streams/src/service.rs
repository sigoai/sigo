//! Generated `sigo.terminals.v1.TerminalService` implementation injected with narrow ports.

use std::sync::Arc;

use sigo_protocol::terminals::v1::{
    ExecProgramRequest, ExecProgramResponse, SendInputRequest, SendInputResponse, TerminalService,
};
use sigo_rpc::{RpcAuthorizer, StatusCode, Trailer};
use sigo_types::error::codes;

use crate::config::{TerminalApprovalPort, TerminalOwnerCall};
use crate::manager::TerminalStreams;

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
        let is_machine = match request.reference.as_ref() {
            Some(reference) => match (reference.core_id.parse(), reference.terminal_id.parse()) {
                (Ok(core_id), Ok(terminal_id)) => {
                    self.streams.is_machine_target(&core_id, &terminal_id).await
                }
                _ => false,
            },
            None => false,
        };
        if !is_machine {
            return Ok(self.streams.send_input(request).await);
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
    }

    async fn exec_program(
        &self,
        caller: A::LocalOwnerCtx,
        request: ExecProgramRequest,
    ) -> Result<ExecProgramResponse, Trailer> {
        let is_machine = match request.reference.as_ref() {
            Some(reference) => match (reference.core_id.parse(), reference.terminal_id.parse()) {
                (Ok(core_id), Ok(terminal_id)) => {
                    self.streams.is_machine_target(&core_id, &terminal_id).await
                }
                _ => false,
            },
            None => false,
        };
        if !is_machine {
            return Ok(self.streams.exec_program(request).await);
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
    }
}
