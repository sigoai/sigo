//! Decisions on operations that an agent asks to run (`InboxService/DecideOperationApproval`).
//!
//! Approving is a trust boundary: a decision goes to the Computer that asked, or nowhere.

use crate::operation_approval_state;
use sigo_environment_client::OperationApprovalDecisionKind;
use sigo_types::id::{ApprovalRequestId, EnvironmentId};

use crate::computers::{ComputerError, ComputersManager};

fn parse_decision(raw: &str) -> Result<OperationApprovalDecisionKind, ComputerError> {
    match raw {
        "approve" => Ok(OperationApprovalDecisionKind::Approve),
        "decline" => Ok(OperationApprovalDecisionKind::Decline),
        other => Err(ComputerError::InvalidIntent(format!(
            "unsupported operation approval decision '{other}' (expected 'approve' or 'decline')"
        ))),
    }
}

/// Sends one decision to the Computer that owns the request, and returns the state that its Host
/// reports. Never sends it again: after an error nobody knows whether it arrived.
pub async fn decide(
    computers: &ComputersManager,
    environment_id: &EnvironmentId,
    request_id: &ApprovalRequestId,
    decision: &str,
) -> Result<&'static str, ComputerError> {
    let decision = parse_decision(decision)?;
    let approval = computers
        .connected_client(environment_id)?
        .decide_operation_approval(request_id, decision)
        .await?;
    Ok(operation_approval_state(approval.state))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_explicit_decisions_can_reach_a_host() {
        for decision in ["", "approved", "Approve", "yes"] {
            assert!(parse_decision(decision).is_err());
        }
        assert_eq!(
            parse_decision("approve").unwrap(),
            OperationApprovalDecisionKind::Approve
        );
        assert_eq!(
            parse_decision("decline").unwrap(),
            OperationApprovalDecisionKind::Decline
        );
    }
}
