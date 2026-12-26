//! Inbox projection updates and immediate feedback for local actions.

use super::{WorkbenchProjection, ensure_computer_record};
use crate::TerminalTarget;
use sigo_environment_client::{
    InboxEntryDetail, InboxMarkActionKind, InboxSnapshotInfo, InboxStreamEvent,
};
use sigo_types::id::EnvironmentId;

impl WorkbenchProjection {
    /// Applies a full `InboxSnapshotInfo` for `environment_id`.
    pub fn set_inbox_snapshot(&self, environment_id: &EnvironmentId, snapshot: InboxSnapshotInfo) {
        {
            let mut state = self.lock_state();
            let record =
                ensure_computer_record(&mut state, environment_id, environment_id.as_str());
            record.apply_inbox_snapshot(snapshot);
        }
        self.recompute_all();
    }

    /// The Inbox entry of an agent, on whichever Computer runs it.
    #[must_use]
    pub fn inbox_entry(&self, target: &TerminalTarget) -> Option<InboxEntryDetail> {
        let key = (target.core_id.clone(), target.terminal_id.clone());
        let state = self.lock_state();
        let record = state.computers.get(&target.environment_id)?;
        record.inbox_entries.get(&key).cloned()
    }

    /// Shows a mark the Host accepted for `turn`, before its stream says so.
    pub fn mark_inbox_entry(
        &self,
        target: &TerminalTarget,
        turn: u64,
        action: InboxMarkActionKind,
    ) {
        let key = (target.core_id.clone(), target.terminal_id.clone());
        if let Some(record) = self.lock_state().computers.get_mut(&target.environment_id) {
            record.mark_inbox_entry(&key, turn, action);
        }
        self.recompute_all();
    }

    /// Remove a finished program immediately, before the Host streams the same event.
    pub fn remove_inbox_entry(&self, target: &TerminalTarget) {
        self.apply_inbox_event(
            &target.environment_id,
            InboxStreamEvent::Removed {
                cursor: None,
                environment_id: target.environment_id.clone(),
                core_id: target.core_id.clone(),
                terminal_id: target.terminal_id.clone(),
            },
        );
    }

    /// Applies one incremental `InboxStreamEvent` for `environment_id`.
    pub fn apply_inbox_event(&self, environment_id: &EnvironmentId, event: InboxStreamEvent) {
        {
            let mut state = self.lock_state();
            let record =
                ensure_computer_record(&mut state, environment_id, environment_id.as_str());
            record.apply_inbox_event(event);
        }
        self.recompute_all();
    }
}
