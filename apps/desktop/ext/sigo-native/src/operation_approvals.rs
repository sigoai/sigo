//! Decisions on operations that an agent asks to run (`InboxService/DecideOperationApproval`).
//!
//! Approving is a trust boundary: a decision goes to the Computer that asked, or nowhere.

use sigo_environment_client::OperationApprovalDecisionKind;
use sigo_shell_client::operation_approval_state;

use crate::computers::ComputersManager;
use crate::state::ShellError;

fn parse_decision(raw: &str) -> Result<OperationApprovalDecisionKind, ShellError> {
    match raw {
        "approve" => Ok(OperationApprovalDecisionKind::Approve),
        "decline" => Ok(OperationApprovalDecisionKind::Decline),
        other => Err(ShellError::InvalidIntent(format!(
            "unsupported operation approval decision '{other}' (expected 'approve' or 'decline')"
        ))),
    }
}

/// Sends one decision to the Computer that owns the request, and returns the state that its Host
/// reports. Never sends it again: after an error nobody knows whether it arrived.
pub(crate) async fn decide(
    computers: &ComputersManager,
    environment_id: &str,
    request_id: &str,
    decision: &str,
) -> Result<&'static str, ShellError> {
    let decision = parse_decision(decision)?;
    if request_id.is_empty() {
        return Err(ShellError::InvalidIntent(String::from(
            "missing operation approval request id",
        )));
    }
    let approval = computers
        .connected_client(environment_id)?
        .decide_operation_approval(request_id, decision)
        .await
        .map_err(|error| ShellError::Workbench(error.to_string()))?;
    Ok(operation_approval_state(approval.state))
}

#[cfg(test)]
mod tests;
