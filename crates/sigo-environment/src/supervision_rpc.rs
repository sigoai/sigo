use sigo_host_state::SupervisionRegistry;

pub(crate) fn degraded_snapshot(
    registry: &SupervisionRegistry,
) -> Vec<sigo_protocol::environment::v1::DegradedCapability> {
    registry
        .snapshot()
        .into_iter()
        .map(|entry| sigo_protocol::environment::v1::DegradedCapability {
            module: entry.module,
            code: entry.code as i32,
            message: entry.message,
            recovery_action: entry.recovery_action,
        })
        .collect()
}
