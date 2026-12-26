//! Convert domain identifiers to NSH values at the Desktop boundary.
use crate::bindings::computers::snapshot::{
    ComputerActionsSnapshot, ComputerEntrySnapshot, ComputerInboxEntrySnapshot,
    ComputerNavigationSnapshot, ComputerSpaceSnapshot, ComputerStatus, ComputersSnapshot,
};
use sigo_shell_client::computers as client;

impl From<client::ComputerStatus> for ComputerStatus {
    fn from(status: client::ComputerStatus) -> Self {
        match status {
            client::ComputerStatus::Online => Self::Online,
            client::ComputerStatus::Offline => Self::Offline,
            client::ComputerStatus::Connecting => Self::Connecting,
            client::ComputerStatus::PendingApproval => Self::PendingApproval,
            client::ComputerStatus::Refused => Self::Refused,
            client::ComputerStatus::UpdateComputer => Self::UpdateComputer,
            client::ComputerStatus::UpdateApp => Self::UpdateApp,
        }
    }
}

impl ComputerStatus {
    pub(crate) const fn label(self) -> &'static str {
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
}

impl From<client::ComputerEntrySnapshot> for ComputerEntrySnapshot {
    fn from(entry: client::ComputerEntrySnapshot) -> Self {
        let (verification_code, pending_expires_at_ms) = entry
            .approval
            .map(|approval| (approval.verification_code, approval.expires_at_ms))
            .unwrap_or_default();
        Self {
            environment_id: entry.environment_id.into(),
            name: entry.name,
            is_self: entry.origin.is_local(),
            development: entry.development,
            status: entry.status.into(),
            service_online: entry.service_online,
            last_seen_at_ms: entry.last_seen_at_ms,
            latency_ms: entry.latency_ms,
            generation: entry.generation,
            verification_code,
            pending_expires_at_ms,
            status_message: entry.status.message().to_owned(),
            actions: ComputerActionsSnapshot {
                can_create: entry.actions.can_create,
                can_remove: entry.actions.can_remove,
            },
            spaces: entry
                .spaces
                .into_iter()
                .map(|space| ComputerSpaceSnapshot {
                    id: space.id.into(),
                    name: space.name,
                    core_id: space.core_id.into(),
                    checkout_directory: space.checkout_directory,
                    first_terminal_id: space.first_terminal_id.into(),
                })
                .collect(),
            terminal_count: entry.terminal_count,
            update_by: entry.update_by,
        }
    }
}

impl From<client::ComputersSnapshot> for ComputersSnapshot {
    fn from(snapshot: client::ComputersSnapshot) -> Self {
        let active = snapshot.active;
        let (remove_confirm_environment_id, remove_confirm_name) = snapshot
            .pending_removal
            .map(|(id, name)| (Some(id), name))
            .unwrap_or_default();
        Self {
            signed_in: snapshot.listing != client::ComputerListing::SignedOut,
            listed: snapshot.listing == client::ComputerListing::Listed,
            quota: snapshot.quota,
            active_environment_id: active
                .as_ref()
                .map(|target| target.environment_id.clone())
                .into(),
            active_space_id: active
                .as_ref()
                .and_then(|target| target.space_id.clone())
                .into(),
            active_pane_id: active.as_ref().map(|target| target.pane_id.clone()).into(),
            active_terminal_id: active.map(|target| target.terminal_id).into(),
            navigation: ComputerNavigationSnapshot {
                opening: snapshot.navigation.opening_environment_id.is_some(),
                opening_environment_id: snapshot.navigation.opening_environment_id.into(),
                can_go_back: snapshot.navigation.can_go_back,
                can_go_forward: snapshot.navigation.can_go_forward,
            },
            remove_confirm_environment_id: remove_confirm_environment_id.into(),
            remove_confirm_name,
            computers: snapshot.computers.into_iter().map(Into::into).collect(),
            settings_only: snapshot.settings_only.into_iter().map(Into::into).collect(),
            inbox: snapshot
                .inbox
                .into_iter()
                .map(|item| ComputerInboxEntrySnapshot {
                    environment_id: item.environment_id.into(),
                    computer_name: item.computer_name,
                    core_id: item.core_id.into(),
                    terminal_id: item.terminal_id.into(),
                    title: item.title,
                    agent: item.agent,
                    state: item.state.as_str().into(),
                    group: item.group,
                    space_name: item.space_name,
                })
                .collect(),
            conflict: snapshot.conflict.map(Into::into),
        }
    }
}
