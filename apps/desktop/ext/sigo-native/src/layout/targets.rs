//! Targets a layout intent can act on: this Computer, its Remote machines, and other Computers
//! (SIGO-1214). Also owns the one layout stream of each Computer.

use sigo_types::id::{CoreId, EnvironmentId, SpaceId, TerminalId};
use std::collections::BTreeSet;
use std::sync::Arc;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use sigo_environment_client::EnvironmentClient;
use sigo_layout_client::{
    EnvironmentLayoutTransport, LayoutClient, LayoutClientConfig, LayoutClientError,
    LayoutWatchHub, MemoryClosedHistoryStore, TerminalLaunch,
};
use sigo_types::error::codes;
use tokio::sync::OwnedMutexGuard;
use tokio::time::timeout;

use super::{LayoutController, LayoutShellSnapshot};
use crate::computers::ComputersManager;
use crate::state::ShellError;
use crate::workbench::{
    ActiveCatalog, ConnectedCoreHandle, ReachableComputer, computer_label, computer_offline,
};

/// How long to wait for the layout to show a Space that the core has just created.
const SPACE_ARRIVAL: Duration = Duration::from_secs(5);

/// The core that has the Space or terminal of an intent. Their ids can repeat across cores.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LayoutTarget {
    pub environment_id: EnvironmentId,
    pub core_id: CoreId,
}

/// The layout client of one edit: that of the target in front, or one in the background that lives
/// only for the edit.
pub(super) struct LayoutEdit {
    pub(super) client: LayoutClient,
    background: Option<(ConnectedCoreHandle, OwnedMutexGuard<()>)>,
}

impl LayoutController {
    /// Lets intents reach the other Computers of the account.
    pub(crate) fn attach_computers(&self, computers: ComputersManager) {
        let _ = self.inner.computers.set(computers);
    }

    /// The layout stream of `env`, or `None` while the window is closed.
    pub(crate) fn watch_hub(&self, env: &EnvironmentClient) -> Option<LayoutWatchHub> {
        let mut hubs = self
            .inner
            .watch_hubs
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if !self.inner.workbench.window_demand().is_open() {
            return None;
        }
        if let Some((_, hub)) = hubs.iter().find(|(owner, _)| owner.same_client(env)) {
            return Some(hub.clone());
        }
        let hub = LayoutWatchHub::start(
            Arc::new(EnvironmentLayoutTransport::new(env.clone())),
            LayoutClientConfig::default().watch_retry_delay,
        );
        hubs.push((env.clone(), hub.clone()));
        Some(hub)
    }

    /// Ends the layout stream of a client that is no longer used.
    pub(crate) async fn release_watch_hub(&self, env: &EnvironmentClient) {
        let released = {
            let mut hubs = self
                .inner
                .watch_hubs
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            hubs.iter()
                .position(|(owner, _)| owner.same_client(env))
                .map(|index| hubs.swap_remove(index).1)
        };
        if let Some(hub) = released {
            hub.shutdown().await;
        }
    }

    pub(super) async fn release_watch_hubs(&self) {
        let released = std::mem::take(
            &mut *self
                .inner
                .watch_hubs
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner),
        );
        for (_, hub) in released {
            hub.shutdown().await;
        }
    }

    fn is_in_front(&self, target: &LayoutTarget) -> bool {
        self.inner.workbench.connected_core().is_some_and(|handle| {
            handle.environment_id == target.environment_id && handle.core_id == target.core_id
        })
    }

    /// The connection to a Computer, or why there is none and what to do next.
    pub(crate) async fn reachable_computer(
        &self,
        environment_id: &EnvironmentId,
    ) -> Result<ReachableComputer, ShellError> {
        if let Some(local) = self.inner.workbench.local_environment()
            && local.snapshot().environment_id.as_ref() == Some(environment_id)
        {
            return Ok(ReachableComputer {
                env: local,
                origin: sigo_environment_client::ComputerOrigin::Local,
                name: String::new(),
            });
        }
        match self.inner.computers.get() {
            Some(computers) => computers.reachable_computer(environment_id).await,
            None => Err(ShellError::Notice(computer_offline(""))),
        }
    }

    async fn resolve_target(
        &self,
        environment_id: &EnvironmentId,
        core_id: Option<&CoreId>,
    ) -> Result<(ConnectedCoreHandle, ActiveCatalog), ShellError> {
        let computer = self.reachable_computer(environment_id).await?;
        self.inner.workbench.layout_target(computer, core_id).await
    }

    /// The core of `target` for one request, without putting it in front.
    pub(super) async fn target_core(
        &self,
        target: &LayoutTarget,
    ) -> Result<ConnectedCoreHandle, ShellError> {
        if let Some(handle) = self.inner.workbench.connected_core()
            && self.is_in_front(target)
        {
            return Ok(handle);
        }
        let (handle, _) = self
            .resolve_target(&target.environment_id, Some(&target.core_id))
            .await?;
        Ok(handle)
    }

    /// Puts a target in front: `core_id`, or the Computer's own core when it is `None`.
    pub(super) async fn select_layout_target(
        &self,
        environment_id: &EnvironmentId,
        core_id: Option<&CoreId>,
    ) -> Result<LayoutClient, ShellError> {
        let (handle, catalog) = self.resolve_target(environment_id, core_id).await?;
        self.attach_connected_core(handle, Some(catalog)).await
    }

    /// The layout an intent opens something in. It goes in front when it is not there yet.
    pub(super) async fn open_target(
        &self,
        target: Option<&LayoutTarget>,
    ) -> Result<LayoutClient, ShellError> {
        match target {
            Some(target) if !self.is_in_front(target) => {
                self.select_layout_target(&target.environment_id, Some(&target.core_id))
                    .await
            }
            _ => self.ensure_client().await,
        }
    }

    /// A layout client for one edit of a target that stays in the background.
    async fn background_client(
        &self,
        handle: &ConnectedCoreHandle,
    ) -> Result<LayoutClient, ShellError> {
        let hub = self.watch_hub(&handle.env).ok_or_else(|| {
            ShellError::Workbench(String::from("The workbench window is closed."))
        })?;
        LayoutClient::connect_with_ports(
            handle.core_id.clone(),
            hub.transport(),
            Arc::new(MemoryClosedHistoryStore::default()),
            LayoutClientConfig::default(),
        )
        .await
        .map_err(|error| target_error(handle, &error))
    }

    /// Starts an edit that leaves the window where it is. `None` is the target in front.
    pub(super) async fn begin_edit(
        &self,
        target: Option<&LayoutTarget>,
    ) -> Result<LayoutEdit, ShellError> {
        let Some(target) = target.filter(|target| !self.is_in_front(target)) else {
            return Ok(LayoutEdit {
                client: self.ensure_client().await?,
                background: None,
            });
        };
        let handle = self.target_core(target).await?;
        let turn = Arc::clone(&self.inner.background_edit).lock_owned().await;
        Ok(LayoutEdit {
            client: self.background_client(&handle).await?,
            background: Some((handle, turn)),
        })
    }

    /// Ends an edit and says why it failed.
    pub(super) async fn finish_edit<T>(
        &self,
        edit: LayoutEdit,
        outcome: Result<T, LayoutClientError>,
    ) -> Result<T, ShellError> {
        let Some((handle, _turn)) = edit.background else {
            return outcome.map_err(|error| self.front_error(&error));
        };
        edit.client.shutdown().await;
        outcome.map_err(|error| target_error(&handle, &error))
    }

    pub(super) async fn rename_space(
        &self,
        target: Option<LayoutTarget>,
        space_id: Option<SpaceId>,
        name: String,
    ) -> Result<LayoutShellSnapshot, ShellError> {
        let edit = self.begin_edit(target.as_ref()).await?;
        // Only the target in front has an active Space the user sees.
        let active = match edit.background {
            None => edit.client.snapshot().active_space_id,
            Some(_) => None,
        };
        let renamed = match space_id.or(active) {
            Some(space_id) => edit.client.rename_space_or_tab(space_id, None, name).await,
            None => Err(LayoutClientError::Domain {
                code: String::from("space_not_found"),
                message: String::from("There is no Space to rename."),
            }),
        };
        self.finish_edit(edit, renamed).await?;
        Ok(self.publish_front())
    }

    /// Names a terminal in whichever tab of its target shows it.
    pub(super) async fn rename_terminal(
        &self,
        target: Option<LayoutTarget>,
        terminal_id: &TerminalId,
        name: String,
    ) -> Result<LayoutShellSnapshot, ShellError> {
        let edit = self.begin_edit(target.as_ref()).await?;
        let renamed = edit.client.rename_terminal(terminal_id, name).await;
        self.finish_edit(edit, renamed).await?;
        Ok(self.publish_front())
    }

    fn publish_front(&self) -> LayoutShellSnapshot {
        self.current_client().map_or_else(
            || self.snapshot(),
            |client| self.publish_from_view(&client.snapshot()),
        )
    }

    /// Creates a Space. One on another target goes in front only after it exists, so a refusal
    /// leaves the window where it was.
    pub(super) async fn create_space(
        &self,
        environment_id: Option<&EnvironmentId>,
        core_id: Option<&CoreId>,
        (name, folder, run): (Option<String>, Option<String>, TerminalLaunch),
    ) -> Result<LayoutShellSnapshot, ShellError> {
        let elsewhere = match environment_id {
            None => None,
            Some(environment_id) => {
                let (handle, catalog) = self.resolve_target(environment_id, core_id).await?;
                let target = LayoutTarget {
                    environment_id: handle.environment_id.clone(),
                    core_id: handle.core_id.clone(),
                };
                (!self.is_in_front(&target)).then_some((handle, catalog))
            }
        };
        if let Some((handle, catalog)) = elsewhere {
            let maker = self.background_client(&handle).await?;
            let created = maker.create_space(name, folder, run).await;
            let space_id = maker.snapshot().active_space_id;
            maker.shutdown().await;
            created.map_err(|error| target_error(&handle, &error))?;
            let client = self.attach_connected_core(handle, Some(catalog)).await?;
            if let Some(space_id) = space_id {
                select_new_space(&client, &space_id).await;
            }
        } else {
            self.ensure_client()
                .await?
                .create_space(name, folder, run)
                .await
                .map_err(|error| self.front_error(&error))?;
        }
        Ok(self.reconcile_and_publish().await)
    }

    /// Follows the target in front to a new connection of its Computer.
    pub(crate) async fn rebind_computer(
        &self,
        environment_id: &EnvironmentId,
        env: &EnvironmentClient,
    ) {
        let Some(front) = self.inner.workbench.connected_core().filter(|front| {
            !front.origin.is_local()
                && &front.environment_id == environment_id
                && !front.env.same_client(env)
        }) else {
            return;
        };
        let attached = async {
            let (handle, catalog) = self
                .inner
                .workbench
                .layout_target(
                    ReachableComputer {
                        env: env.clone(),
                        origin: sigo_environment_client::ComputerOrigin::Remote,
                        name: front.computer_name.clone(),
                    },
                    Some(&front.core_id),
                )
                .await?;
            self.attach_connected_core(handle, Some(catalog)).await
        };
        if let Err(error) = attached.await {
            tracing::debug!(%error, "the target in front did not open again");
        }
    }

    /// Returns to this Computer when the Computer in front left the account.
    pub(crate) async fn leave_missing_computers(&self, listed: &BTreeSet<EnvironmentId>) {
        let missing = |handle: &ConnectedCoreHandle| {
            !handle.origin.is_local() && !listed.contains(&handle.environment_id)
        };
        if !self
            .inner
            .workbench
            .connected_core()
            .is_some_and(|front| missing(&front))
        {
            return;
        }
        let local = self
            .inner
            .workbench
            .local_environment()
            .and_then(|env| env.snapshot().environment_id);
        if let Some(local) = local
            && self.select_layout_target(&local, None).await.is_ok()
        {
            return;
        }
        self.inner.workbench.release_front();
    }

    /// Why an edit of the target in front failed.
    pub(super) fn front_error(&self, error: &LayoutClientError) -> ShellError {
        match self.inner.workbench.connected_core() {
            Some(handle) => target_error(&handle, error),
            None => ShellError::Workbench(error.to_string()),
        }
    }
}

/// Selects a Space once the layout shows it. The layout read can be older than the Space, and
/// selecting an unknown Space does nothing.
pub(super) async fn select_new_space(client: &LayoutClient, space_id: &SpaceId) {
    let mut views = client.subscribe();
    let _ = timeout(
        SPACE_ARRIVAL,
        views.wait_for(|view| view.model.space(space_id).is_some()),
    )
    .await;
    client.select_space(space_id);
}

/// Text for a request the Host answered with a domain error.
pub(crate) fn refusal(computer: &str, code: &str, message: &str) -> String {
    let computer = computer_label(computer);
    match code {
        codes::CONTROL_DENIED => format!(
            "{computer} does not accept changes from other computers. Allow them on {computer}, then try again."
        ),
        codes::CORE_UNAVAILABLE => computer_offline(computer),
        _ => format!("{message} Check {computer}, then try again."),
    }
}

fn target_error(handle: &ConnectedCoreHandle, error: &LayoutClientError) -> ShellError {
    let computer = &handle.computer_name;
    ShellError::Notice(match error {
        LayoutClientError::Domain { code, message } => refusal(computer, code, message),
        LayoutClientError::Transport(_) | LayoutClientError::Closed => computer_offline(computer),
        _ => format!("The layout of {computer} changed at the same time. Try again."),
    })
}

#[cfg(test)]
mod tests {
    use super::super::LayoutShellIntent;
    use super::*;
    use crate::handoff::tests::fake_environment;
    use crate::state::ShellStore;
    use crate::workbench::WorkbenchManager;

    #[tokio::test]
    async fn a_computer_has_one_layout_stream_and_it_ends_with_the_window() {
        let workbench = WorkbenchManager::new(ShellStore::new());
        let layout = LayoutController::new(workbench.clone());
        let (first, second) = (fake_environment().await, fake_environment().await);
        workbench.window_demand().set_open(true);
        let hub = layout.watch_hub(&first).expect("the window is open");
        let same = layout.watch_hub(&first).expect("the window is open");
        let other = layout.watch_hub(&second).expect("the window is open");

        // Both handles are the same stream, so ending one ends the other and no third.
        layout.release_watch_hub(&first).await;
        timeout(SPACE_ARRIVAL, async {
            tokio::join!(hub.closed(), same.closed())
        })
        .await
        .expect("the stream of the first Computer ended");
        assert!(
            timeout(Duration::from_millis(20), other.closed())
                .await
                .is_err()
        );

        workbench.window_demand().set_open(false);
        layout.pause_window_work().await;
        timeout(SPACE_ARRIVAL, other.closed())
            .await
            .expect("the window released the stream");
        assert!(layout.watch_hub(&second).is_none());
    }

    #[test]
    fn a_space_intent_names_its_core_or_uses_the_one_in_front() {
        let parse = |json: &str| serde_json::from_str::<LayoutShellIntent>(json).expect("intent");
        assert_eq!(
            parse(r#"{"type":"selectSpace","spaceId":"space"}"#),
            LayoutShellIntent::SelectSpace {
                space_id: "space".parse().unwrap(),
                target: None,
            }
        );
        assert_eq!(
            parse(
                r#"{"type":"selectSpace","spaceId":"space","target":{"environmentId":"vps","coreId":"gpu"}}"#
            ),
            LayoutShellIntent::SelectSpace {
                space_id: "space".parse().unwrap(),
                target: Some(LayoutTarget {
                    environment_id: "vps".parse().unwrap(),
                    core_id: "gpu".parse().unwrap(),
                }),
            }
        );
    }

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
