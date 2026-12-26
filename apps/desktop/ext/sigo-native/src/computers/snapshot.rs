//! Project the current Computer directory and navigation state for NSH.

use super::{
    ComputerEntrySnapshot, ComputerInboxEntrySnapshot, ComputerListing, ComputerSessionEntry,
    ComputersSnapshot, ComputersState,
};
use crate::bindings::computers::snapshot::ComputerNavigationSnapshot;
use sigo_environment_client::EnvironmentCatalog;
use sigo_types::id::TerminalId;

impl ComputersState {
    pub(super) fn build_snapshot(&self) -> ComputersSnapshot {
        let mut entries: Vec<ComputerEntrySnapshot> = self
            .computers
            .values()
            .map(ComputerSessionEntry::to_snapshot)
            .collect();
        // Keep `This computer` first, then remote computers sorted by display name (`DP-035`).
        entries.sort_by(|a, b| {
            b.is_self
                .cmp(&a.is_self)
                .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
                .then_with(|| a.environment_id.as_ref().cmp(b.environment_id.as_ref()))
        });

        let (settings_only, entries) = entries.into_iter().partition(|entry| {
            self.computers
                .get(entry.environment_id.as_ref())
                .is_some_and(|session| session.settings_only(self.shows_development))
        });

        let mut inbox = Vec::new();
        for entry in self.computers.values() {
            for item in &entry.inbox.entries {
                let space_name = entry
                    .catalog
                    .as_ref()
                    .and_then(|cat| find_space_name_for_terminal(cat, &item.terminal_id))
                    .unwrap_or_default();
                inbox.push(ComputerInboxEntrySnapshot {
                    environment_id: entry.environment_id.clone().into(),
                    computer_name: entry.name.clone(),
                    core_id: item.core_id.clone().into(),
                    terminal_id: item.terminal_id.clone().into(),
                    title: item.title.clone(),
                    agent: item.agent.clone(),
                    state: item.state.as_str().into(),
                    group: item.group.clone(),
                    space_name,
                });
            }
        }

        let (remove_confirm_environment_id, remove_confirm_name) = match &self.remove_confirm {
            Some(pending) => (Some(pending.environment_id.clone()), pending.name.clone()),
            None => (None, String::new()),
        };

        let can_go_back = self.history_index > 0;
        let can_go_forward = self.history_index + 1 < self.history.len();

        ComputersSnapshot {
            signed_in: self.listing != ComputerListing::SignedOut,
            listed: self.listing == ComputerListing::Listed,
            quota: self.quota,
            active_environment_id: self.active_environment_id.clone().into(),
            active_space_id: self.active_space_id.clone().into(),
            active_pane_id: self.active_pane_id.clone().into(),
            active_terminal_id: self.active_terminal_id.clone().into(),
            navigation: ComputerNavigationSnapshot {
                opening: self.opening_environment_id.is_some(),
                opening_environment_id: self.opening_environment_id.clone().into(),
                can_go_back,
                can_go_forward,
            },
            remove_confirm_environment_id: remove_confirm_environment_id.into(),
            remove_confirm_name,
            computers: entries,
            settings_only,
            inbox,
            conflict: self.place.to_snapshot().map(Into::into),
        }
    }
}

fn find_space_name_for_terminal(
    catalog: &EnvironmentCatalog,
    terminal_id: &TerminalId,
) -> Option<String> {
    for target in &catalog.targets {
        for space in &target.spaces {
            for tab in &space.tabs {
                if tab.panes.iter().any(|p| &p.terminal_id == terminal_id) {
                    return Some(space.name.clone());
                }
            }
        }
    }
    None
}
