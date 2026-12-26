use std::path::Path;

use sigo_protocol::runtime_state::read_runtime_state;

/// Reports whether the Runtime snapshot records configured Bots or Routines.
pub fn has_configured_work(state_dir: &Path) -> bool {
    read_runtime_state(state_dir)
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
