use std::path::Path;

use sigo_protocol::runtime_state::read_runtime_state;

/// Includes an Attempt that committed before the Runtime could publish its snapshot.
pub fn has_configured_work(state_dir: &Path) -> bool {
    sigo_host_state::has_unfinished_attempts(state_dir)
        || read_runtime_state(state_dir)
            .ok()
            .flatten()
            .is_some_and(|snapshot| snapshot.has_configured_work)
}

/// Reports whether the Runtime snapshot contains any persisted Routine webhook endpoints.
pub fn has_webhook_endpoints(state_dir: &Path) -> bool {
    read_runtime_state(state_dir)
        .ok()
        .flatten()
        .is_some_and(|snapshot| snapshot.has_webhook_endpoints)
}
