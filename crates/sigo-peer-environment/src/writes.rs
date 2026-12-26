//! Admission and deferred execution of peer writes.

use std::future::Future;

use sigo_types::error::codes;
use sigo_types::peer::PeerCredentials;

use crate::initiator::PeerEnvironmentRpc;
use crate::model::{
    AgentReply, AgentStopped, ExecProgram, InputSent, ProgramOutput, RemoteResult, ReplyAgent,
    SendInput, StopAgent, Target, TerminalReference,
};
use crate::pool::PeerEnvironmentPool;
use crate::ports::{
    ApprovalAdmissionError, ApprovalExecutionOutcome, ApprovalFacts, ApprovalResponse,
};

fn outcome(succeeded: bool, code: &str) -> ApprovalExecutionOutcome {
    if succeeded {
        ApprovalExecutionOutcome::Succeeded
    } else if code == codes::OUTCOME_UNKNOWN {
        ApprovalExecutionOutcome::OutcomeUnknown
    } else {
        ApprovalExecutionOutcome::Unavailable
    }
}

impl TerminalReference {
    fn label(&self) -> String {
        format!(
            "{} / {} / {}",
            self.environment_id, self.core_id, self.terminal_id
        )
    }

    fn path(&self) -> String {
        format!(
            "{}/{}/{}",
            self.environment_id, self.core_id, self.terminal_id
        )
    }
}

impl PeerEnvironmentRpc {
    async fn admit<T, F, Fut>(
        &self,
        caller: PeerCredentials,
        facts: ApprovalFacts,
        execute: F,
        wrap: fn(Box<RemoteResult<T>>) -> ApprovalResponse,
        unwrap: fn(ApprovalResponse) -> RemoteResult<T>,
        classify: fn(RemoteResult<T>) -> ApprovalExecutionOutcome,
    ) -> Result<RemoteResult<T>, ApprovalAdmissionError>
    where
        T: Send + 'static,
        F: FnOnce(PeerEnvironmentPool) -> Fut + Send + Clone + 'static,
        Fut: Future<Output = RemoteResult<T>> + Send + 'static,
    {
        if !self.config.allow_remote_writes {
            return Ok(RemoteResult::Error(codes::REMOTE_WRITE_DISABLED.into()));
        }
        let immediate = execute.clone();
        let immediate_pool = self.pool.clone();
        let deferred_pool = self.pool.clone();
        let result = self
            .approval
            .admit(
                caller,
                facts,
                Box::new(move || {
                    Box::pin(async move { wrap(Box::new(immediate(immediate_pool).await)) })
                }),
                Box::new(move || Box::pin(async move { classify(execute(deferred_pool).await) })),
            )
            .await?;
        Ok(unwrap(result))
    }

    pub(crate) async fn reply_agent(
        &self,
        caller: PeerCredentials,
        target: Target,
        request: ReplyAgent,
    ) -> Result<RemoteResult<AgentReply>, ApprovalAdmissionError> {
        let facts = ApprovalFacts {
            action: "Reply to agent".to_owned(),
            target: request
                .request
                .as_ref()
                .and_then(|agent| agent.reference.as_ref())
                .map_or_else(
                    || target.environment_id.to_string(),
                    TerminalReference::label,
                ),
        };
        self.admit(
            caller,
            facts,
            move |pool| async move { pool.reply_agent(target, request).await },
            ApprovalResponse::ReplyRemoteAgent,
            |result| match result {
                ApprovalResponse::ReplyRemoteAgent(value) => *value,
                _ => RemoteResult::Error(codes::FAILED.into()),
            },
            |result| match result {
                RemoteResult::Ready(value) => outcome(value.status == "sent", &value.error_code),
                _ => ApprovalExecutionOutcome::Unavailable,
            },
        )
        .await
    }

    pub(crate) async fn stop_agent(
        &self,
        caller: PeerCredentials,
        target: Target,
        request: StopAgent,
    ) -> Result<RemoteResult<AgentStopped>, ApprovalAdmissionError> {
        let Some(reference) = &request.reference else {
            return Ok(RemoteResult::Error(codes::FAILED.into()));
        };
        let facts = ApprovalFacts {
            action: "Stop agent".to_owned(),
            target: reference.label(),
        };
        self.admit(
            caller,
            facts,
            move |pool| async move { pool.stop_agent(target, request).await },
            ApprovalResponse::StopRemoteAgent,
            |result| match result {
                ApprovalResponse::StopRemoteAgent(value) => *value,
                _ => RemoteResult::Error(codes::FAILED.into()),
            },
            |result| match result {
                RemoteResult::Ready(value) => outcome(value.stopped, &value.error_code),
                _ => ApprovalExecutionOutcome::Unavailable,
            },
        )
        .await
    }

    pub(crate) async fn send_input(
        &self,
        caller: PeerCredentials,
        target: Target,
        request: SendInput,
    ) -> Result<RemoteResult<InputSent>, ApprovalAdmissionError> {
        let Some(reference) = &request.reference else {
            return Ok(RemoteResult::Error(codes::FAILED.into()));
        };
        if reference.environment_id != target.environment_id {
            return Ok(RemoteResult::Ready(InputSent {
                error_code: codes::TERMINAL_UNAVAILABLE.to_owned(),
                ..Default::default()
            }));
        }
        let facts = ApprovalFacts {
            action: "terminal send".to_owned(),
            target: reference.path(),
        };
        self.admit(
            caller,
            facts,
            move |pool| async move { pool.send_input(target, request).await },
            ApprovalResponse::SendRemoteTerminalInput,
            |result| match result {
                ApprovalResponse::SendRemoteTerminalInput(value) => *value,
                _ => RemoteResult::Error(codes::FAILED.into()),
            },
            |result| match result {
                RemoteResult::Ready(value) => outcome(value.accepted, &value.error_code),
                _ => ApprovalExecutionOutcome::Unavailable,
            },
        )
        .await
    }

    pub(crate) async fn exec_program(
        &self,
        caller: PeerCredentials,
        target: Target,
        request: ExecProgram,
    ) -> Result<RemoteResult<ProgramOutput>, ApprovalAdmissionError> {
        let Some(reference) = &request.reference else {
            return Ok(RemoteResult::Error(codes::FAILED.into()));
        };
        if reference.environment_id != target.environment_id {
            return Ok(RemoteResult::Ready(ProgramOutput {
                error_code: codes::TERMINAL_UNAVAILABLE.to_owned(),
                ..Default::default()
            }));
        }
        let facts = ApprovalFacts {
            action: "terminal exec".to_owned(),
            target: reference.path(),
        };
        self.admit(
            caller,
            facts,
            move |pool| async move { pool.exec_program(target, request).await },
            ApprovalResponse::ExecRemoteTerminalProgram,
            |result| match result {
                ApprovalResponse::ExecRemoteTerminalProgram(value) => *value,
                _ => RemoteResult::Error(codes::FAILED.into()),
            },
            |result| match result {
                RemoteResult::Ready(value) => {
                    outcome(value.error_code.is_empty(), &value.error_code)
                }
                _ => ApprovalExecutionOutcome::Unavailable,
            },
        )
        .await
    }

    pub(crate) async fn update_computer(
        &self,
        caller: PeerCredentials,
        target: Target,
    ) -> Result<RemoteResult<()>, ApprovalAdmissionError> {
        let facts = ApprovalFacts {
            action: "Update Sigo".to_owned(),
            target: target.environment_id.to_string(),
        };
        self.admit(
            caller,
            facts,
            move |pool| async move { pool.update_computer(target).await },
            ApprovalResponse::UpdatePeerEnvironment,
            |result| match result {
                ApprovalResponse::UpdatePeerEnvironment(value) => *value,
                _ => RemoteResult::Error(codes::FAILED.into()),
            },
            |result| match result {
                RemoteResult::Ready(()) => ApprovalExecutionOutcome::Succeeded,
                RemoteResult::Error(code) if code == codes::UNCONFIRMED => {
                    ApprovalExecutionOutcome::OutcomeUnknown
                }
                _ => ApprovalExecutionOutcome::Unavailable,
            },
        )
        .await
    }
}
