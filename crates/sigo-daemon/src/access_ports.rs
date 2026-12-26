//! Host daemon wiring and narrow Port adapters for `sigo-access` (ADR-0082 section 3).

use std::path::PathBuf;
use std::sync::Arc;

use sigo_access::{
    AccessManager, ApprovalDeferred, ApprovalExecutionOutcome as AccessExecutionOutcome,
    ApprovalFacts, ApprovalGatePort, Config, EnvironmentLink, EnvironmentPort,
};
use sigo_types::BoxFuture;
use sigo_types::error::DomainError;
use sigo_types::id::EnvironmentId;
use sigo_types::peer::PeerCredentials;

use sigo_inbox::{ApprovalExecutionOutcome as OperationExecutionOutcome, OperationApprovals};

/// Host daemon adapter for Environment identity, Account link, and relay public-key reads.
pub(crate) struct DaemonEnvironmentPort {
    state_dir: PathBuf,
}

impl DaemonEnvironmentPort {
    pub(crate) fn new(state_dir: impl Into<PathBuf>) -> Self {
        Self {
            state_dir: state_dir.into(),
        }
    }
}

impl EnvironmentPort for DaemonEnvironmentPort {
    fn environment_id(&self) -> BoxFuture<'_, EnvironmentId> {
        Box::pin(sigo_terminal_streams::resolve_local_environment_id(
            &self.state_dir,
        ))
    }

    fn environment_name(&self) -> BoxFuture<'_, String> {
        Box::pin(async move {
            sigo_environment_store::EnvironmentStore::new(&self.state_dir)
                .computer_name()
                .await
        })
    }

    fn active_link(&self) -> BoxFuture<'_, Option<EnvironmentLink>> {
        Box::pin(async move {
            let snapshot = sigo_environment_store::EnvironmentStore::new(&self.state_dir)
                .read_link_snapshot()
                .await
                .ok()
                .flatten()?;
            if snapshot.ended.is_some() {
                return None;
            }
            Some(EnvironmentLink {
                environment_id: snapshot.environment_id,
                service_origin: snapshot.service_origin,
                account_id: snapshot.account_id,
            })
        })
    }

    fn environment_public_key_b64u(&self) -> BoxFuture<'_, Option<String>> {
        Box::pin(async move {
            sigo_environment_store::EnvironmentStore::new(&self.state_dir)
                .read_environment_public_key_b64u()
                .await
                .ok()
                .flatten()
        })
    }
}

/// Host daemon construction wiring for the Access authority.
pub(crate) fn daemon_access(state_dir: impl Into<PathBuf>) -> AccessManager {
    let state_dir = state_dir.into();
    AccessManager::new(
        Config::new(state_dir.clone()),
        Arc::new(DaemonEnvironmentPort::new(state_dir)),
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
