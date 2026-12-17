//! Narrow constructor-injected ports for cross-domain Access dependencies (ADR-0082).

use std::future::Future;
use std::pin::Pin;

use sigo_rpc::Trailer;

use crate::caller::PeerCredentials;

/// Linked Environment identity read from `environment.sqlite` without creating files.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EnvironmentLink {
    pub environment_id: String,
    pub service_origin: String,
    pub account_id: String,
}

/// Environment identity facts needed by Access services and grant verification.
pub trait EnvironmentPort: Send + Sync + 'static {
    fn environment_id(&self) -> String;
    fn environment_name(&self) -> String;
    fn active_link(&self) -> Option<EnvironmentLink>;
    fn environment_public_key_b64u(&self) -> Option<String>;
}

/// Boxed future returned by the approval gate port.
pub type ApprovalFuture<T> = Pin<Box<dyn Future<Output = T> + Send + 'static>>;

/// Deferred operation executed after a human approves it in Inbox.
pub type ApprovalDeferred =
    Box<dyn FnOnce() -> ApprovalFuture<ApprovalExecutionOutcome> + Send + 'static>;

/// Display facts for an approval-guarded owner operation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ApprovalFacts {
    pub action: String,
    pub target: String,
}

/// Outcome of running a deferred owner operation after approval.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ApprovalExecutionOutcome {
    Succeeded,
    Unavailable,
    OutcomeUnknown,
}

/// Narrow approval gate implemented by the Host daemon's Inbox operation approvals.
///
/// `Ok(true)` means the change applied; `Ok(false)` means its target did not exist.
pub trait ApprovalGatePort: Send + Sync + 'static {
    fn admit(
        &self,
        peer: PeerCredentials,
        facts: ApprovalFacts,
        immediate: ApprovalFuture<Result<bool, Trailer>>,
        deferred: ApprovalDeferred,
    ) -> ApprovalFuture<Result<bool, Trailer>>;
}
