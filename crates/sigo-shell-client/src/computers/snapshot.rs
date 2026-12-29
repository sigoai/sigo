//! Typed Computer directory and navigation view for platform adapters.
use crate::{ComputerConflict, OtherSigo};
use sigo_environment_client::ComputerOrigin;
use sigo_service_client::AccountIdentity;
use sigo_types::id::{CoreId, EnvironmentId, PaneId, SpaceId, TerminalId};

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum TakePlaceOutcome {
    #[default]
    Done,
    Changed,
    Full,
    Failed,
}

/// Acyclic view-model summary of one Space on a Computer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ComputerSpaceSnapshot {
    pub id: SpaceId,
    pub name: String,
    pub core_id: CoreId,
    pub checkout_directory: String,
    pub first_terminal_id: Option<TerminalId>,
}

/// Acyclic view-model summary of one aggregated Inbox row across Computers.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ComputerInboxEntrySnapshot {
    pub environment_id: EnvironmentId,
    pub computer_name: String,
    pub core_id: CoreId,
    pub terminal_id: TerminalId,
    pub title: String,
    pub agent: String,
    pub state: String,
    pub group: String,
    pub space_name: String,
}

/// Acyclic view-model summary of one Computer in `My computers` and the sidebar.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ComputerEntrySnapshot {
    pub environment_id: EnvironmentId,
    pub name: String,
    pub origin: ComputerOrigin,
    /// It is a development instance, listed under `Development` in Settings > Devices.
    pub development: bool,
    /// `"online"` | `"offline"` | `"pending_approval"` | `"refused"` | `"connecting"`
    /// | `"update_computer"` (it is too old for this app) | `"update_app"` (this app is too old).
    pub status: ComputerStatus,
    /// Whether Service reports the computer connected to the Relay.
    pub service_online: bool,
    pub last_seen_at_ms: Option<i64>,
    pub latency_ms: Option<u64>,
    pub generation: String,
    pub approval: Option<PendingApproval>,
    pub actions: ComputerActionsSnapshot,
    pub spaces: Vec<ComputerSpaceSnapshot>,
    pub terminal_count: u32,
    /// The day (`2027-01-24`) by which Sigo on it must be updated. The Service sets it.
    pub update_by: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ComputerActionsSnapshot {
    pub can_create: bool,
    pub can_remove: bool,
}

/// Acyclic view-model snapshot for `SigoComputers` (zero secrets, zero terminal bytes).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ComputersSnapshot {
    pub listing: ComputerListing,
    /// Whose list the other Computers are from. `None` until an account listed them.
    pub account: Option<AccountIdentity>,
    pub quota: u64,
    pub active: Option<ComputerTarget>,
    pub navigation: ComputerNavigationSnapshot,
    pub pending_removal: Option<(EnvironmentId, String)>,
    pub computers: Vec<ComputerEntrySnapshot>,
    /// Development instances that a release build lists in Settings > Devices and nowhere else.
    /// This app does not connect to them.
    pub settings_only: Vec<ComputerEntrySnapshot>,
    pub inbox: Vec<ComputerInboxEntrySnapshot>,
    /// Another Sigo on this computer has, or shares, its place in the Account.
    pub conflict: Option<ComputerConflict>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ComputerNavigationSnapshot {
    pub opening_environment_id: Option<EnvironmentId>,
    pub can_go_back: bool,
    pub can_go_forward: bool,
}

/// How an attempt to give this Computer its place ended.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct TakePlaceResult {
    /// `"done"` | `"changed"` (another link has the place now, and it is named here) | `"full"` (the
    /// Account has no room) | `"failed"`
    pub outcome: TakePlaceOutcome,
    pub other_name: String,
    pub other_generation: String,
}

/// How this app and a Computer are connected.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ComputerStatus {
    Online,
    Offline,
    Connecting,
    PendingApproval,
    Refused,
    /// The Computer is too old for this app.
    UpdateComputer,
    /// This app is too old for the Computer.
    UpdateApp,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PendingApproval {
    pub verification_code: String,
    pub expires_at_ms: i64,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum ComputerListing {
    #[default]
    SignedOut,
    AwaitingService,
    Listed,
    Revoking,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ComputerTarget {
    pub environment_id: EnvironmentId,
    pub core_id: CoreId,
    pub space_id: Option<SpaceId>,
    pub pane_id: PaneId,
    pub terminal_id: TerminalId,
}

impl ComputerStatus {
    /// The name in view models.
    #[must_use]
    pub const fn label(self) -> &'static str {
        match self {
            Self::Online => "online",
            Self::Offline => "offline",
            Self::Connecting => "connecting",
            Self::PendingApproval => "pending_approval",
            Self::Refused => "refused",
            Self::UpdateComputer => "update_computer",
            Self::UpdateApp => "update_app",
        }
    }

    #[must_use]
    pub const fn message(self) -> &'static str {
        match self {
            Self::Online => "Online",
            Self::Offline => "Computer offline",
            Self::Connecting => "Connecting...",
            Self::PendingApproval => "Waiting for approval on this computer",
            Self::Refused => "This computer refused access",
            Self::UpdateComputer => "Needs an update",
            Self::UpdateApp => "Update Sigo on this computer",
        }
    }
}

impl TakePlaceResult {
    pub(super) fn new(outcome: TakePlaceOutcome) -> Self {
        Self {
            outcome,
            ..Self::default()
        }
    }

    pub(super) fn changed(other: OtherSigo) -> Self {
        Self {
            outcome: TakePlaceOutcome::Changed,
            other_name: other.name,
            other_generation: other.generation,
        }
    }
}

use super::{ComputerSessionEntry, ComputersState};
use sigo_environment_client::EnvironmentCatalog;

impl ComputersState {
    pub(super) fn build_snapshot(&self) -> ComputersSnapshot {
        let mut entries: Vec<ComputerEntrySnapshot> = self
            .computers
            .values()
            .map(ComputerSessionEntry::to_snapshot)
            .collect();
        // Keep `This computer` first, then remote computers sorted by display name (`DP-035`).
        entries.sort_by(|a, b| {
            b.origin
                .is_local()
                .cmp(&a.origin.is_local())
                .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
                .then_with(|| a.environment_id.cmp(&b.environment_id))
        });

        let (settings_only, entries) = entries.into_iter().partition(|entry| {
            self.computers
                .get(&entry.environment_id)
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
                    environment_id: entry.environment_id.clone(),
                    computer_name: entry.name.clone(),
                    core_id: item.core_id.clone(),
                    terminal_id: item.terminal_id.clone(),
                    title: item.title.clone(),
                    agent: item.agent.clone(),
                    state: item.state.as_str().to_owned(),
                    group: item.group.clone(),
                    space_name,
                });
            }
        }

        let can_go_back = self.history_index > 0;
        let can_go_forward = self.history_index + 1 < self.history.len();

        ComputersSnapshot {
            listing: self.listing,
            account: self.account.clone(),
            quota: self.quota,
            active: self.active().cloned(),
            navigation: ComputerNavigationSnapshot {
                opening_environment_id: self
                    .opening
                    .as_ref()
                    .map(|opening| opening.environment_id.clone()),
                can_go_back,
                can_go_forward,
            },
            pending_removal: self
                .remove_confirm
                .as_ref()
                .map(|pending| (pending.environment_id.clone(), pending.name.clone())),
            computers: entries,
            settings_only,
            inbox,
            conflict: self.place.to_snapshot(),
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
