//! Host daemon wiring and narrow Port adapters for `sigo-access` (ADR-0082 section 3).

use std::path::PathBuf;
use std::sync::Arc;

use sigo_access::{
    AccessManager, ApprovalDeferred, ApprovalExecutionOutcome as AccessExecutionOutcome,
    ApprovalFacts, ApprovalGatePort, Config,
};
use sigo_types::BoxFuture;
use sigo_types::error::DomainError;
use sigo_types::peer::PeerCredentials;

use sigo_inbox::{ApprovalExecutionOutcome as OperationExecutionOutcome, OperationApprovals};

/// Host daemon construction wiring for the Access authority.
pub(crate) fn daemon_access(state_dir: impl Into<PathBuf>) -> AccessManager {
    let state_dir = state_dir.into();
    AccessManager::new(
        Config::new(state_dir.clone()),
        Arc::new(sigo_environment::AccessEnvironment::new(state_dir)),
    )
}

/// Adapter from the Inbox Operation Approvals manager to the narrow Access approval gate.
#[derive(Clone)]
pub(crate) struct OperationApprovalGate {
    approvals: OperationApprovals,
}

impl OperationApprovalGate {
    pub(crate) fn new(approvals: OperationApprovals) -> Self {
        Self { approvals }
    }
}

impl ApprovalGatePort for OperationApprovalGate {
    fn admit(
        &self,
        peer: PeerCredentials,
        facts: ApprovalFacts,
        immediate: BoxFuture<'static, Result<bool, DomainError>>,
        deferred: ApprovalDeferred,
    ) -> BoxFuture<'static, Result<bool, DomainError>> {
        let approvals = self.approvals.clone();
        Box::pin(async move {
            let result = approvals
                .admit(
                    &peer,
                    sigo_inbox::OperationApprovalFacts {
                        action: facts.action,
                        target: facts.target,
                    },
                    move || immediate,
                    move || async move {
                        match deferred().await {
                            AccessExecutionOutcome::Succeeded => {
                                OperationExecutionOutcome::Succeeded
                            }
                            AccessExecutionOutcome::Unavailable => {
                                OperationExecutionOutcome::Unavailable
                            }
                            AccessExecutionOutcome::OutcomeUnknown => {
                                OperationExecutionOutcome::OutcomeUnknown
                            }
                        }
                    },
                )
                .await;
            match result {
                Ok(outcome) => outcome,
                Err(err) => Err(err.into()),
            }
        })
    }
}
