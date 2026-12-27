//! Keep background edits on their own connection, serialized until that connection closes.

use super::LayoutTarget;
use crate::workbench::{Workbench, computer_label, computer_offline};
use sigo_environment_client::{
    ComputerOrigin, ConnectedCoreHandle, EnvironmentClient, ReachableComputer,
};
use sigo_layout_client::{
    LayoutClient, LayoutClientConfig, LayoutClientError, LayoutSessions, MemoryClosedHistoryStore,
    TerminalLaunch,
};
use sigo_types::error::codes;
use sigo_types::id::{CoreId, EnvironmentId, SpaceId};
use std::collections::BTreeSet;
use std::sync::Arc;
use tokio::sync::OwnedMutexGuard;

#[derive(Debug, thiserror::Error)]
pub enum TargetError {
    #[error("The workbench window is closed.")]
    Closed,
    #[error("{0}")]
    Notice(String),
    #[error(transparent)]
    Front(LayoutClientError),
}

impl Workbench {
    pub fn front_target(&self, target: &LayoutTarget) -> Option<ConnectedCoreHandle> {
        self.connected_core().filter(|handle| {
            handle.environment_id == target.environment_id && handle.core_id == target.core_id
        })
    }

    pub fn local_computer(&self, environment_id: &EnvironmentId) -> Option<ReachableComputer> {
        let env = self.local_environment()?;
        (env.snapshot().environment_id.as_ref() == Some(environment_id)).then_some(
            ReachableComputer {
                env,
                origin: ComputerOrigin::Local,
                name: String::new(),
            },
        )
    }

    pub fn rebind_target(
        &self,
        environment_id: &EnvironmentId,
        env: &EnvironmentClient,
    ) -> Option<(ReachableComputer, CoreId)> {
        let front = self.connected_core().filter(|front| {
            !front.origin.is_local()
                && &front.environment_id == environment_id
                && !front.env.same_client(env)
        })?;
        Some((
            ReachableComputer {
                env: env.clone(),
                origin: ComputerOrigin::Remote,
                name: front.computer_name,
            },
            front.core_id,
        ))
    }

    pub fn missing_front(&self, listed: &BTreeSet<EnvironmentId>) -> bool {
        self.connected_core().is_some_and(|front| {
            !front.origin.is_local() && !listed.contains(&front.environment_id)
        })
    }

    pub fn front_layout_error(&self, error: LayoutClientError) -> TargetError {
        match self.connected_core() {
            Some(handle) => target_error(&handle, &error),
            None => TargetError::Front(error),
        }
    }
}

pub struct LayoutEdit {
    pub client: LayoutClient,
    background: Option<(ConnectedCoreHandle, OwnedMutexGuard<()>)>,
}

impl LayoutEdit {
    pub fn front(client: LayoutClient) -> Self {
        Self {
            client,
            background: None,
        }
    }

    pub async fn background(
        sessions: &LayoutSessions,
        handle: ConnectedCoreHandle,
    ) -> Result<Self, TargetError> {
        let turn = sessions.background_edit().await;
        let hub = sessions.watch_hub(&handle.env).ok_or(TargetError::Closed)?;
        let client = LayoutClient::connect_with_ports(
            handle.core_id.clone(),
            hub.transport(),
            Arc::new(MemoryClosedHistoryStore::default()),
            LayoutClientConfig::default(),
        )
        .await
        .map_err(|error| target_error(&handle, &error))?;
        Ok(Self {
            client,
            background: Some((handle, turn)),
        })
    }

    pub async fn finish<T>(self, outcome: Result<T, LayoutClientError>) -> Result<T, TargetError> {
        let Some((handle, _turn)) = self.background else {
            return outcome.map_err(TargetError::Front);
        };
        self.client.shutdown().await;
        outcome.map_err(|error| target_error(&handle, &error))
    }

    pub async fn rename_space(
        self,
        space_id: Option<SpaceId>,
        name: String,
    ) -> Result<(), TargetError> {
        // Only the target in front has an active Space the user sees.
        let active = match self.background {
            None => self.client.snapshot().active_space_id,
            Some(_) => None,
        };
        let space_id = space_id.or(active);
        let renamed = match space_id {
            Some(space_id) => self.client.rename_space_or_tab(space_id, None, name).await,
            None => Err(LayoutClientError::Domain {
                code: String::from("space_not_found"),
                message: String::from("There is no Space to rename."),
            }),
        };
        self.finish(renamed).await.map(|_| ())
    }

    pub async fn create_space(
        self,
        name: Option<String>,
        folder: Option<String>,
        run: TerminalLaunch,
    ) -> Result<Option<SpaceId>, TargetError> {
        let created = self.client.create_space(name, folder, run).await;
        let space_id = self.client.snapshot().active_space_id;
        self.finish(created).await?;
        Ok(space_id)
    }
}

/// Text for a request the Host answered with a domain error.
pub fn refusal(computer: &str, code: &str, message: &str) -> String {
    let computer = computer_label(computer);
    match code {
        codes::CONTROL_DENIED => format!(
            "{computer} does not accept changes from other computers. Allow them on {computer}, then try again."
        ),
        codes::CORE_UNAVAILABLE => computer_offline(computer),
        _ => format!("{message} Check {computer}, then try again."),
    }
}

fn target_error(handle: &ConnectedCoreHandle, error: &LayoutClientError) -> TargetError {
    let computer = &handle.computer_name;
    TargetError::Notice(match error {
        LayoutClientError::Domain { code, message } => refusal(computer, code, message),
        LayoutClientError::Transport(_) | LayoutClientError::Closed => computer_offline(computer),
        _ => format!("The layout of {computer} changed at the same time. Try again."),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_refused_change_names_the_computer_and_the_next_step() {
        assert_eq!(
            refusal(
                "vps-tokyo",
                "control_denied",
                "Control permission is required."
            ),
            "vps-tokyo does not accept changes from other computers. Allow them on vps-tokyo, then try again."
        );
        assert_eq!(
            refusal("vps-tokyo", "core_unavailable", "Core `x` is unavailable."),
            "vps-tokyo is offline. Check that it is on and connected, then try again."
        );
    }
}
