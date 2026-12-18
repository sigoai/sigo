//! Narrow constructor-injected ports for identity, approvals, and local stream bridging.

use std::any::Any;
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;

use sigo_channel::session::MuxStream;
use sigo_protocol::environment::v1::{
    ExecRemoteTerminalProgramResponse, ReplyRemoteAgentResponse, SendRemoteTerminalInputResponse,
    StopRemoteAgentResponse, UpdatePeerEnvironmentResponse, WaitTargetAgentResponse,
};
use sigo_protocol::terminals::v1::{
    EnvironmentCatalog, ExecProgramRequest, ExecProgramResponse, ListAgentsResponse,
    ReadScreenRequest, ReadScreenResponse, ReplyAgentRequest, ReplyAgentResponse, SendInputRequest,
    SendInputResponse, StopAgentRequest, StopAgentResponse, WaitAgentRequest,
};
use sigo_rpc::{ResponseSink, RpcContext, Trailer};
use sigo_types::id::{AccountId, EnvironmentId};
use sigo_types::secret::SecretBytes;
use sigo_types::time::UnixMs;

/// Boxed future returned by port methods that must stay object-safe.
pub type PortFuture<T> = Pin<Box<dyn Future<Output = T> + Send + 'static>>;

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
    fn linked_environment(&self) -> Option<LinkedEnvironment>;

    /// Returns the active local Environment public key in base64url form.
    fn environment_public_key_b64u(&self) -> Option<String>;

    /// Returns the stable local Environment identifier.
    fn local_environment_id(&self) -> String;
}

/// Human-readable action/target facts for an approval-guarded operation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ApprovalFacts {
    pub action: String,
    pub target: String,
}

/// Boxed future returned by the approval gate.
pub type ApprovalFuture<T> = Pin<Box<dyn Future<Output = T> + Send + 'static>>;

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
    ApprovalRequired { request_id: String },
    CallerIdentityUnavailable,
    ApprovalUnavailable,
}

impl ApprovalAdmissionError {
    /// Converts this admission rejection into its structured Protobuf RPC `Trailer`.
    pub fn into_trailer(self) -> Trailer {
        use sigo_rpc::{StatusCode, Trailer};
        use sigo_types::error::codes;
        use std::collections::HashMap;

        match self {
            Self::ApprovalRequired { request_id } => {
                let mut details = HashMap::new();
                details.insert("request_id".to_owned(), request_id);
                Trailer::error(
                    StatusCode::FailedPrecondition,
                    codes::APPROVAL_REQUIRED,
                    "The operation requires approval in Inbox.",
                )
                .with_details(details)
            }
            Self::CallerIdentityUnavailable => Trailer::error(
                StatusCode::FailedPrecondition,
                codes::CALLER_IDENTITY_UNAVAILABLE,
                "The Computer service could not verify the calling process.",
            ),
            Self::ApprovalUnavailable => Trailer::error(
                StatusCode::FailedPrecondition,
                codes::APPROVAL_UNAVAILABLE,
                "The Computer service could not create an approval Request.",
            ),
        }
    }
}

/// Type-erased result of an immediately executed approval-guarded operation.
#[derive(Debug, Clone)]
pub enum ApprovalResponse {
    ReplyRemoteAgent(Box<ReplyRemoteAgentResponse>),
    StopRemoteAgent(Box<StopRemoteAgentResponse>),
    SendRemoteTerminalInput(Box<SendRemoteTerminalInputResponse>),
    ExecRemoteTerminalProgram(Box<ExecRemoteTerminalProgramResponse>),
    UpdatePeerEnvironment(Box<UpdatePeerEnvironmentResponse>),
    AttachTake(bool),
}

/// Narrow approval gate implemented by the Host daemon's Inbox operation approvals.
pub trait ApprovalGatePort: Send + Sync + 'static {
    fn admit(
        &self,
        caller_identity: Arc<dyn Any + Send + Sync>,
        facts: ApprovalFacts,
        immediate: Box<dyn FnOnce() -> ApprovalFuture<ApprovalResponse> + Send + 'static>,
        deferred: Box<dyn FnOnce() -> ApprovalFuture<ApprovalExecutionOutcome> + Send + 'static>,
    ) -> ApprovalFuture<Result<ApprovalResponse, ApprovalAdmissionError>>;
}

/// Narrow port bridging target-side local workbench, agents, terminals, and records streams.
pub trait LocalStreamBridgePort: Send + Sync + 'static {
    fn get_catalog(&self) -> PortFuture<EnvironmentCatalog>;
    fn read_screen(
        &self,
        request: ReadScreenRequest,
    ) -> PortFuture<Result<ReadScreenResponse, Trailer>>;
    fn list_agents(&self) -> PortFuture<ListAgentsResponse>;
    fn wait_agent(
        &self,
        request: WaitAgentRequest,
        responses: ResponseSink<WaitTargetAgentResponse>,
        ctx: RpcContext,
    ) -> PortFuture<Result<(), Trailer>>;
    fn reply_agent(
        &self,
        device_id: String,
        request: ReplyAgentRequest,
    ) -> PortFuture<ReplyAgentResponse>;
    fn stop_agent(&self, request: StopAgentRequest) -> PortFuture<StopAgentResponse>;
    fn send_input(&self, request: SendInputRequest) -> PortFuture<SendInputResponse>;
    fn exec_program(&self, request: ExecProgramRequest) -> PortFuture<ExecProgramResponse>;
    fn target_terminal_records(
        &self,
        stream: Arc<MuxStream>,
        device_id: Option<String>,
        ctx: RpcContext,
    ) -> PortFuture<()>;
}
