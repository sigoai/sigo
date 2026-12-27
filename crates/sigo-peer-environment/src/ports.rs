//! Narrow constructor-injected ports for identity, approvals, and local stream bridging.

use std::sync::Arc;

use sigo_channel::session::MuxStream;
use sigo_rpc::RpcContext;
use sigo_types::BoxFuture;
use sigo_types::error::{DomainError, ErrorKind, IntoDomainError, codes};
use sigo_types::id::{AccountId, ApprovalRequestId, DeviceId, EnvironmentId};
use sigo_types::peer::PeerCredentials;
use sigo_types::secret::SecretBytes;
use sigo_types::time::UnixMs;

use crate::model::{
    AgentEvent, AgentList, AgentReply, AgentStopped, EnvironmentCatalog, ExecProgram, InputSent,
    ProgramOutput, ReadScreen, RemoteResult, ReplyAgent, SendInput, StopAgent, WaitAgent,
};

/// Account-linked Environment identity snapshot read without creating database files.
#[derive(Debug, Clone)]
pub struct LinkedEnvironment {
    pub environment_id: EnvironmentId,
    pub service_origin: String,
    pub account_id: AccountId,
    pub linked_at: UnixMs,
    pub unlinked_at: Option<UnixMs>,
    pub identity_pkcs8: Option<SecretBytes>,
}

/// Narrow identity port implemented by the Host daemon over `environment.sqlite`.
pub trait PeerIdentityPort: Send + Sync + 'static {
    /// Returns the current Account link snapshot, or `None` when the Environment is unlinked.
    fn linked_environment(&self) -> BoxFuture<'_, Option<LinkedEnvironment>>;

    /// Returns the active local Environment public key in base64url form.
    fn environment_public_key_b64u(&self) -> BoxFuture<'_, Option<String>>;

    /// Returns the stable local Environment identifier.
    fn local_environment_id(&self) -> BoxFuture<'_, EnvironmentId>;
}

/// Human-readable action/target facts for an approval-guarded operation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ApprovalFacts {
    pub action: String,
    pub target: String,
}

/// Outcome of running a deferred operation after a human approves it in Inbox.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ApprovalExecutionOutcome {
    Succeeded,
    Unavailable,
    OutcomeUnknown,
}

/// Admission failure returned when an approval-guarded operation did not run immediately.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ApprovalAdmissionError {
    ApprovalRequired { request_id: ApprovalRequestId },
    CallerIdentityUnavailable,
    ApprovalUnavailable,
}

impl IntoDomainError for ApprovalAdmissionError {
    fn into_domain_error(self) -> DomainError {
        match self {
            Self::ApprovalRequired { request_id } => DomainError::new(
                ErrorKind::FailedPrecondition,
                codes::APPROVAL_REQUIRED,
                "The operation requires approval in Inbox.",
            )
            .with_detail("request_id", request_id.into_inner()),
            Self::CallerIdentityUnavailable => DomainError::new(
                ErrorKind::FailedPrecondition,
                codes::CALLER_IDENTITY_UNAVAILABLE,
                "The Computer service could not verify the calling process.",
            ),
            Self::ApprovalUnavailable => DomainError::new(
                ErrorKind::FailedPrecondition,
                codes::APPROVAL_UNAVAILABLE,
                "The Computer service could not create an approval Request.",
            ),
        }
    }
}

/// Type-erased result of an immediately executed approval-guarded operation.
#[derive(Debug, Clone)]
pub enum ApprovalResponse {
    ReplyRemoteAgent(Box<RemoteResult<AgentReply>>),
    StopRemoteAgent(Box<RemoteResult<AgentStopped>>),
    SendRemoteTerminalInput(Box<RemoteResult<InputSent>>),
    ExecRemoteTerminalProgram(Box<RemoteResult<ProgramOutput>>),
    UpdatePeerEnvironment(Box<RemoteResult<()>>),
    AttachTake(bool),
}

/// Narrow approval gate implemented by the Host daemon's Inbox operation approvals.
pub trait ApprovalGatePort: Send + Sync + 'static {
    fn admit(
        &self,
        caller_identity: PeerCredentials,
        facts: ApprovalFacts,
        immediate: Box<dyn FnOnce() -> BoxFuture<'static, ApprovalResponse> + Send + 'static>,
        deferred: Box<
            dyn FnOnce() -> BoxFuture<'static, ApprovalExecutionOutcome> + Send + 'static,
        >,
    ) -> BoxFuture<'static, Result<ApprovalResponse, ApprovalAdmissionError>>;
}

/// Writes one agent event with the original stream's backpressure.
#[derive(Clone)]
pub struct AgentEventSink {
    pub(crate) send:
        Arc<dyn Fn(AgentEvent) -> BoxFuture<'static, Result<(), DomainError>> + Send + Sync>,
}

impl AgentEventSink {
    pub async fn send(&self, event: AgentEvent) -> Result<(), DomainError> {
        (self.send)(event).await
    }
}

/// Narrow port bridging target-side local workbench, agents, terminals, and records streams.
pub trait LocalStreamBridgePort: Send + Sync + 'static {
    fn get_catalog(&self) -> BoxFuture<'static, EnvironmentCatalog>;
    fn read_screen(&self, request: ReadScreen) -> BoxFuture<'static, Result<String, DomainError>>;
    fn list_agents(&self) -> BoxFuture<'static, AgentList>;
    fn wait_agent(
        &self,
        request: WaitAgent,
        responses: AgentEventSink,
        ctx: RpcContext,
    ) -> BoxFuture<'static, Result<(), DomainError>>;
    fn reply_agent(
        &self,
        device_id: DeviceId,
        request: ReplyAgent,
    ) -> BoxFuture<'static, AgentReply>;
    fn stop_agent(&self, request: StopAgent) -> BoxFuture<'static, AgentStopped>;
    fn send_input(&self, request: SendInput) -> BoxFuture<'static, InputSent>;
    fn exec_program(&self, request: ExecProgram) -> BoxFuture<'static, ProgramOutput>;
    fn target_terminal_records(
        &self,
        stream: Arc<MuxStream>,
        device_id: Option<DeviceId>,
        ctx: RpcContext,
    ) -> BoxFuture<'static, ()>;
}
