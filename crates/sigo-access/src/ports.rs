//! Narrow constructor-injected ports for cross-domain Access dependencies (ADR-0082).

use sigo_types::BoxFuture;
use sigo_types::error::DomainError;
use sigo_types::id::{AccountId, EnvironmentId};
use sigo_types::peer::PeerCredentials;

/// Linked Environment identity read from `environment.sqlite` without creating files.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EnvironmentLink {
    pub environment_id: EnvironmentId,
    pub service_origin: String,
    pub account_id: AccountId,
}

/// Environment identity facts needed by Access services and grant verification.
pub trait EnvironmentPort: Send + Sync + 'static {
    fn environment_id(&self) -> BoxFuture<'_, EnvironmentId>;
    fn environment_name(&self) -> BoxFuture<'_, String>;
    fn active_link(&self) -> BoxFuture<'_, Option<EnvironmentLink>>;
    fn environment_public_key_b64u(&self) -> BoxFuture<'_, Option<String>>;
}

/// Deferred operation executed after a human approves it in Inbox.
pub type ApprovalDeferred =
    Box<dyn FnOnce() -> BoxFuture<'static, ApprovalExecutionOutcome> + Send + 'static>;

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
        immediate: BoxFuture<'static, Result<bool, DomainError>>,
        deferred: ApprovalDeferred,
    ) -> BoxFuture<'static, Result<bool, DomainError>>;
}
