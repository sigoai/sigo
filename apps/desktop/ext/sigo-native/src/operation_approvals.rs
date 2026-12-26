//! Native Inbox binding for an operation decision.

use crate::computers::ComputersManager;
use crate::state::ShellError;
use sigo_types::id::{ApprovalRequestId, EnvironmentId};

pub(crate) async fn decide(
    computers: &ComputersManager,
    environment_id: &EnvironmentId,
    request_id: &ApprovalRequestId,
    decision: &str,
) -> Result<&'static str, ShellError> {
    Ok(sigo_shell_client::operation_approvals::decide(
        &computers.client,
        environment_id,
        request_id,
        decision,
    )
    .await?)
}

#[cfg(test)]
mod tests;
