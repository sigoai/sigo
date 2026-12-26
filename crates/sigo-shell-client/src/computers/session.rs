//! A terminal session may only exist while its own Environment is attached.

use super::{
    ComputerActionsSnapshot, ComputerEntrySnapshot, ComputerSpaceSnapshot, ComputerStatus,
    PendingApproval,
};
use sigo_environment_client::{
    ComputerOrigin, EnvironmentCatalog, EnvironmentClient, EnvironmentConnectionSnapshot,
    EnvironmentInbox, RemoteAccess,
};
use sigo_terminal_client::{TerminalPane, TerminalSession};
use sigo_types::id::{EnvironmentId, PaneId};
use std::sync::Arc;

#[derive(Default)]
pub(super) enum Connection {
    #[default]
    Inactive,
    Attached {
        client: EnvironmentClient,
        terminals: Option<TerminalSession>,
    },
}

impl Connection {
    pub(super) fn client(&self) -> Option<EnvironmentClient> {
        match self {
            Self::Inactive => None,
            Self::Attached { client, .. } => Some(client.clone()),
        }
    }

    pub(super) fn matches(&self, expected: &EnvironmentClient) -> bool {
        matches!(self, Self::Attached { client, .. } if client.same_client(expected))
    }

    pub(super) fn attach(&mut self, next: EnvironmentClient) {
        if !self.matches(&next) {
            *self = Self::Attached {
                client: next,
                terminals: None,
            };
        }
    }

    pub(super) fn terminals(&self) -> Option<TerminalSession> {
        match self {
            Self::Inactive => None,
            Self::Attached { terminals, .. } => terminals.clone(),
        }
    }

    pub(super) fn pane(&self, id: &PaneId) -> Option<Arc<TerminalPane>> {
        self.terminals()?.pane(id)
    }

    pub(super) fn take_terminals(&mut self) -> Option<TerminalSession> {
        match self {
            Self::Inactive => None,
            Self::Attached { terminals, .. } => terminals.take(),
        }
    }

    pub(super) fn take_client(&mut self) -> Option<EnvironmentClient> {
        match std::mem::take(self) {
            Self::Inactive => None,
            Self::Attached { client, .. } => Some(client),
        }
    }

    pub(super) async fn shutdown(mut self) {
        if let Some(session) = self.take_terminals() {
            session.shutdown().await;
        }
        if let Some(client) = self.take_client() {
            client.shutdown().await;
        }
    }
}

pub(super) struct ComputerSessionEntry {
    pub(super) environment_id: EnvironmentId,
    pub(super) name: String,
    pub(super) origin: ComputerOrigin,
    pub(super) development: bool,
    pub(super) update_by: Option<String>,
    pub(super) service_online: bool,
    pub(super) last_seen_at_ms: Option<i64>,
    pub(super) latency_ms: Option<u64>,
    pub(super) generation: String,
    pub(super) access: RemoteAccess,
    pub(super) connection: Connection,
    pub(super) catalog: Option<EnvironmentCatalog>,
    pub(super) inbox: EnvironmentInbox,
}

impl ComputerSessionEntry {
    pub(super) fn new(environment_id: EnvironmentId, name: String, origin: ComputerOrigin) -> Self {
        Self {
            environment_id,
            name,
            origin,
            development: false,
            update_by: None,
            service_online: false,
            last_seen_at_ms: None,
            latency_ms: None,
            generation: String::new(),
            access: RemoteAccess::Online,
            connection: Connection::Inactive,
            catalog: None,
            inbox: EnvironmentInbox::default(),
        }
    }

    pub(super) fn status(&self) -> ComputerStatus {
        match self.access {
            RemoteAccess::Online => ComputerStatus::Online,
            RemoteAccess::Offline => ComputerStatus::Offline,
            RemoteAccess::Connecting => ComputerStatus::Connecting,
            RemoteAccess::PendingApproval { .. } => ComputerStatus::PendingApproval,
            RemoteAccess::Refused => ComputerStatus::Refused,
            RemoteAccess::UpdateComputer => ComputerStatus::UpdateComputer,
            RemoteAccess::UpdateApp => ComputerStatus::UpdateApp,
        }
    }

    pub(super) fn observe(&mut self, snapshot: &EnvironmentConnectionSnapshot) {
        self.access = RemoteAccess::observe(snapshot, self.service_online);
    }

    /// Whether only Settings > Devices lists it. This Computer always shows, whatever it is.
    pub(super) fn settings_only(&self, shows_development: bool) -> bool {
        self.development && !self.origin.is_local() && !shows_development
    }

    pub(super) fn can_create(&self) -> bool {
        self.origin.is_local() || self.access == RemoteAccess::Online
    }

    pub(super) fn can_remove(&self) -> bool {
        !self.origin.is_local() && !self.service_online && self.access != RemoteAccess::Online
    }

    pub(super) fn to_snapshot(&self) -> ComputerEntrySnapshot {
        let mut spaces = Vec::new();
        let mut terminal_count = 0u32;
        if let Some(catalog) = &self.catalog {
            for target in &catalog.targets {
                terminal_count = terminal_count
                    .saturating_add(u32::try_from(target.terminals.len()).unwrap_or(u32::MAX));
                for space in &target.spaces {
                    let first_terminal_id = space
                        .tabs
                        .first()
                        .and_then(|tab| tab.panes.first())
                        .map(|pane| pane.terminal_id.clone());
                    spaces.push(ComputerSpaceSnapshot {
                        id: space.id.clone(),
                        name: space.name.clone(),
                        core_id: target.id.clone(),
                        checkout_directory: space.checkout_directory.clone(),
                        first_terminal_id,
                    });
                }
            }
        }
        ComputerEntrySnapshot {
            environment_id: self.environment_id.clone(),
            name: self.name.clone(),
            origin: self.origin,
            development: self.development,
            status: self.status(),
            service_online: self.service_online,
            last_seen_at_ms: self.last_seen_at_ms,
            latency_ms: self.latency_ms,
            generation: self.generation.clone(),
            approval: match &self.access {
                RemoteAccess::PendingApproval {
                    verification_code,
                    expires_at_ms,
                } => Some(PendingApproval {
                    verification_code: verification_code.clone(),
                    expires_at_ms: *expires_at_ms,
                }),
                _ => None,
            },
            actions: ComputerActionsSnapshot {
                can_create: self.can_create(),
                can_remove: self.can_remove(),
            },
            spaces,
            terminal_count,
            update_by: self.update_by.clone(),
        }
    }
}
