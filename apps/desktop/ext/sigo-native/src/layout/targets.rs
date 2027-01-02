//! Targets a layout intent can act on: this Computer, its Remote machines, and other Computers
//! (SIGO-1214). Also owns the one layout stream of each Computer.

use sigo_environment_client::EnvironmentClient;
use sigo_layout_client::{LayoutClient, LayoutClientError, LayoutWatchHub, TerminalLaunch};
use sigo_shell_client::layout::targets::{LayoutEdit, TargetError};
use sigo_types::id::{CoreId, EnvironmentId, SpaceId, TerminalId};
use std::collections::BTreeSet;

use super::{LayoutController, LayoutShellSnapshot, LayoutTarget};
use crate::state::ShellError;
use crate::workbench::{ActiveCatalog, ConnectedCoreHandle, ReachableComputer, computer_offline};

pub(crate) use sigo_shell_client::layout::targets::refusal;

impl LayoutController {
    /// The layout stream of `env`, or `None` while the window is closed.
    pub(crate) fn watch_hub(&self, env: &EnvironmentClient) -> Option<LayoutWatchHub> {
        self.inner.sessions.watch_hub(env)
    }

    /// Ends the layout stream of a client that is no longer used.
    pub(crate) async fn release_watch_hub(&self, env: &EnvironmentClient) {
        self.inner.sessions.release_watch_hub(env).await;
    }

    pub(super) async fn release_watch_hubs(&self) {
        self.inner.sessions.release_watch_hubs().await;
    }

    /// The connection to a Computer, or why there is none and what to do next.
    pub(crate) async fn reachable_computer(
        &self,
        environment_id: &EnvironmentId,
    ) -> Result<ReachableComputer, ShellError> {
        if let Some(local) = self.inner.workbench.local_computer(environment_id) {
            return Ok(local);
        }
        match self.inner.computers.as_ref() {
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
        if let Some(handle) = self.inner.workbench.front_target(target) {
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
            Some(target) if self.inner.workbench.front_target(target).is_none() => {
                self.select_layout_target(&target.environment_id, Some(&target.core_id))
                    .await
            }
            _ => self.ensure_client().await,
        }
    }

    /// Starts an edit that leaves the window where it is. `None` is the target in front.
    pub(super) async fn begin_edit(
        &self,
        target: Option<&LayoutTarget>,
    ) -> Result<LayoutEdit, ShellError> {
        let Some(target) =
            target.filter(|target| self.inner.workbench.front_target(target).is_none())
        else {
            return Ok(LayoutEdit::front(self.ensure_client().await?));
        };
        let handle = self.target_core(target).await?;
        LayoutEdit::background(&self.inner.sessions, handle)
            .await
            .map_err(|error| self.edit_error(error))
    }

    pub(super) fn edit_error(&self, error: TargetError) -> ShellError {
        match error {
            TargetError::Front(error) => self.front_error(error),
            TargetError::Closed => ShellError::Workbench(error.to_string()),
            TargetError::Notice(message) => ShellError::Notice(message),
        }
    }

    pub(super) async fn rename_space(
        &self,
        target: Option<LayoutTarget>,
        space_id: Option<SpaceId>,
        name: String,
    ) -> Result<LayoutShellSnapshot, ShellError> {
        let edit = self.begin_edit(target.as_ref()).await?;
        edit.rename_space(space_id, name)
            .await
            .map_err(|error| self.edit_error(error))?;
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
        edit.finish(renamed)
            .await
            .map_err(|error| self.edit_error(error))?;
        Ok(self.publish_front())
    }

    fn publish_front(&self) -> LayoutShellSnapshot {
        self.current_client().map_or_else(
            || self.snapshot(),
            |client| self.publish_from_view(&client.snapshot()),
        )
    }

    /// Creates a Space: on the target it names, else on the Computer that the sidebar lists, where
    /// a person looks for it, else on the target in front. One on another target goes in front only
    /// after it exists, so a refusal leaves the window where it was.
    pub(super) async fn create_space(
        &self,
        environment_id: Option<&EnvironmentId>,
        core_id: Option<&CoreId>,
        (name, folder, run): (Option<String>, Option<String>, TerminalLaunch),
    ) -> Result<LayoutShellSnapshot, ShellError> {
        let shown = environment_id
            .is_none()
            .then(|| self.inner.sidebar.computer_shown_instead())
            .flatten();
        let elsewhere = match environment_id.or(shown.as_ref()) {
            None => None,
            Some(environment_id) => {
                let (handle, catalog) = self.resolve_target(environment_id, core_id).await?;
                let target = LayoutTarget::from(&handle);
                (self.inner.workbench.front_target(&target).is_none()).then_some((handle, catalog))
            }
        };
        if let Some((handle, catalog)) = elsewhere {
            let maker = LayoutEdit::background(&self.inner.sessions, handle.clone())
                .await
                .map_err(|error| self.edit_error(error))?;
            let space_id = maker
                .create_space(name, folder, run)
                .await
                .map_err(|error| self.edit_error(error))?;
            let client = self.attach_connected_core(handle, Some(catalog)).await?;
            if let Some(space_id) = space_id {
                client.select_new_space(&space_id).await;
            }
        } else {
            self.ensure_client()
                .await?
                .create_space(name, folder, run)
                .await
                .map_err(|error| self.front_error(error))?;
        }
        Ok(self.reconcile_and_publish().await)
    }

    /// Follows the target in front to a new connection of its Computer.
    pub(crate) async fn rebind_computer(
        &self,
        environment_id: &EnvironmentId,
        env: &EnvironmentClient,
    ) {
        let Some((computer, core)) = self.inner.workbench.rebind_target(environment_id, env) else {
            return;
        };
        let attached = async {
            let (handle, catalog) = self
                .inner
                .workbench
                .layout_target(computer, Some(&core))
                .await?;
            self.attach_connected_core(handle, Some(catalog)).await
        };
        if let Err(error) = attached.await {
            tracing::debug!(%error, "the target in front did not open again");
        }
    }

    /// Returns to this Computer when the Computer in front left the account.
    pub(crate) async fn leave_missing_computers(&self, listed: &BTreeSet<EnvironmentId>) {
        if !self.inner.workbench.missing_front(listed) {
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
    pub(super) fn front_error(&self, error: LayoutClientError) -> ShellError {
        match self.inner.workbench.front_layout_error(error) {
            TargetError::Notice(message) => ShellError::Notice(message),
            other => ShellError::Workbench(other.to_string()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::LayoutShellIntent;
    use std::time::Duration;
    use tokio::time::timeout;
    const SPACE_ARRIVAL: Duration = Duration::from_secs(5);
    use super::*;
    use crate::state::ShellStore;
    use crate::workbench::WorkbenchManager;
    use sigo_environment_client::FakeHost;

    #[tokio::test]
    async fn a_computer_has_one_layout_stream_and_it_ends_with_the_window() {
        let workbench = WorkbenchManager::new(ShellStore::new());
        let layout = LayoutController::new(workbench.clone());
        let first = FakeHost::connect("env-fake").await.client;
        let second = FakeHost::connect("env-fake").await.client;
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
                tab_id: None,
                space_id: "space".parse().unwrap(),
                target: None,
            }
        );
        assert_eq!(
            parse(
                r#"{"type":"selectSpace","spaceId":"space","target":{"environmentId":"vps","coreId":"gpu"}}"#
            ),
            LayoutShellIntent::SelectSpace {
                tab_id: None,
                space_id: "space".parse().unwrap(),
                target: Some(LayoutTarget {
                    environment_id: "vps".parse().unwrap(),
                    core_id: "gpu".parse().unwrap(),
                }),
            }
        );
    }
}
