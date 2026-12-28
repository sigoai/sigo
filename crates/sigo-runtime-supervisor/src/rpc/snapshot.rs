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

/// Whether the computer has no Bot: nothing was ever stored, or the last Runtime read its Bots and
/// found none. A Runtime that could not read them leaves no `model_facts`, and an empty state then
/// says nothing about them.
pub(crate) fn has_no_bot(state_dir: &Path) -> bool {
    if sigo_host_state::has_unfinished_attempts(state_dir) {
        return false;
    }
    match read_runtime_state(state_dir) {
        Ok(Some(state)) => {
            state.model_facts.is_some()
                && !state.has_configured_work
                && state.bots.is_empty()
                && state.loans.is_empty()
        }
        Ok(None) => state_dir
            .join("bots.sqlite")
            .try_exists()
            .is_ok_and(|stored| !stored),
        Err(_) => false,
    }
}

/// Reports whether the Runtime snapshot contains any persisted Routine webhook endpoints.
pub fn has_webhook_endpoints(state_dir: &Path) -> bool {
    read_runtime_state(state_dir)
        .ok()
        .flatten()
        .is_some_and(|snapshot| snapshot.has_webhook_endpoints)
}
