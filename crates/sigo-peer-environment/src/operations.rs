//! Execute approved operations on one prepared connection. Never replay a write.

use std::time::Duration;

use sigo_types::error::codes;

use crate::config::PREPARE_TIMEOUT_MS;
use crate::model::{
    AgentReply, AgentStopped, ExecProgram, InputSent, ProgramOutput, RemoteResult, ReplyAgent,
    SendInput, StopAgent, Target,
};
use crate::peer::{PrepareOutcome, ReadyRemotePeer};
use crate::pool::PeerEnvironmentPool;
use crate::prepare::{classify_inflight_write_error, classify_remote_update_rpc_error};

impl PeerEnvironmentPool {
    pub(crate) async fn update_computer(&self, target: Target) -> RemoteResult<()> {
        let timeout = Duration::from_millis(PREPARE_TIMEOUT_MS);
        let ready = match self.prepare_any_protocol(target, timeout).await {
            PrepareOutcome::Ready(ready) => ready,
            PrepareOutcome::Pending {
                code,
                expires_at_ms,
            } => {
                return RemoteResult::Pending {
                    code,
                    expires_at_ms,
                };
            }
            PrepareOutcome::Error(error) => return RemoteResult::Error(error.code().into()),
        };
        if !ready.status.allow_remote_writes {
            return RemoteResult::Error(codes::REMOTE_WRITE_DISABLED.into());
        }
        if !ready
            .status
            .features
            .iter()
            .any(|feature| feature == crate::REMOTE_RUNTIME_UPDATE_FEATURE)
        {
            return RemoteResult::Error(codes::UPDATE_UNAVAILABLE.into());
        }
        match ready.update().await {
            Ok(true) => RemoteResult::Ready(()),
            Ok(false) => RemoteResult::Error(codes::UNCONFIRMED.into()),
            Err(err) => {
                self.call_failed(&ready, &err).await;
                RemoteResult::Error(classify_remote_update_rpc_error(&err).into())
            }
        }
    }

    async fn write<T>(
        &self,
        target: Target,
        execute: impl AsyncFnOnce(&ReadyRemotePeer) -> Result<T, sigo_rpc::RpcError>,
        unknown: T,
    ) -> RemoteResult<T> {
        let timeout = Duration::from_millis(PREPARE_TIMEOUT_MS);
        let ready = match self.prepare(target, timeout).await {
            PrepareOutcome::Ready(ready) => ready,
            PrepareOutcome::Pending {
                code,
                expires_at_ms,
            } => {
                return RemoteResult::Pending {
                    code,
                    expires_at_ms,
                };
            }
            PrepareOutcome::Error(error) => return RemoteResult::Error(error.code().into()),
        };
        if !ready.status.allow_remote_writes {
            return RemoteResult::Error(codes::REMOTE_WRITE_DISABLED.into());
        }
        match execute(&ready).await {
            Ok(value) => RemoteResult::Ready(value),
            Err(err) => {
                self.call_failed(&ready, &err).await;
                match classify_inflight_write_error(&err) {
                    Some(code) => RemoteResult::Error(code.into()),
                    None => RemoteResult::Ready(unknown),
                }
            }
        }
    }

    pub(crate) async fn reply_agent(
        &self,
        target: Target,
        request: ReplyAgent,
    ) -> RemoteResult<AgentReply> {
        self.write(
            target,
            async move |ready| ready.reply_target_agent(request).await,
            AgentReply {
                error_code: codes::OUTCOME_UNKNOWN.to_owned(),
                ..Default::default()
            },
        )
        .await
    }

    pub(crate) async fn stop_agent(
        &self,
        target: Target,
        request: StopAgent,
    ) -> RemoteResult<AgentStopped> {
        self.write(
            target,
            async move |ready| ready.stop_target_agent(request).await,
            AgentStopped {
                error_code: codes::OUTCOME_UNKNOWN.to_owned(),
                ..Default::default()
            },
        )
        .await
    }

    pub(crate) async fn send_input(
        &self,
        target: Target,
        request: SendInput,
    ) -> RemoteResult<InputSent> {
        self.write(
            target,
            async move |ready| ready.send_target_terminal_input(request).await,
            InputSent {
                error_code: codes::OUTCOME_UNKNOWN.to_owned(),
                ..Default::default()
            },
        )
        .await
    }

    pub(crate) async fn exec_program(
        &self,
        target: Target,
        mut request: ExecProgram,
    ) -> RemoteResult<ProgramOutput> {
        if request.timeout_seconds == 0 {
            request.timeout_seconds = 10;
        }
        let deadline_ms = (u64::from(request.timeout_seconds) + 12) * 1_000;
        self.write(
            target,
            async move |ready| {
                ready
                    .exec_target_terminal_program(request, deadline_ms)
                    .await
            },
            ProgramOutput {
                error_code: codes::OUTCOME_UNKNOWN.to_owned(),
                ..Default::default()
            },
        )
        .await
    }
}
