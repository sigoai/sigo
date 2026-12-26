//! Follow window demand and the core in front. The adapter owns task lifetime and publication.

use super::{
    LayoutTarget,
    history::{FileClosedHistoryStore, last_space_key, load_last_spaces},
    sidebar::LayoutSidebar,
};
use crate::inbox_actions::PEEK_PANE_ID;
use crate::workbench::Workbench;
use sigo_environment_client::{ConnectedCoreHandle, EnvironmentClient, EnvironmentStreamEvent};
use sigo_layout_client::{
    LayoutClient, LayoutClientConfig, LayoutClientError, LayoutIntent, PeekControlMode,
};
use sigo_types::id::PaneId;
use std::sync::Arc;
use tokio::sync::watch;

pub struct LayoutFollow {
    window: watch::Receiver<bool>,
    connected: watch::Receiver<Option<ConnectedCoreHandle>>,
    attached: Option<ConnectedCoreHandle>,
    initial: bool,
}

pub enum FollowChange {
    Attach(ConnectedCoreHandle),
    Pause,
}

impl LayoutFollow {
    pub fn new(workbench: &Workbench) -> Self {
        Self {
            window: workbench.window_demand().subscribe(),
            connected: workbench.subscribe_connected_core(),
            attached: None,
            initial: true,
        }
    }

    pub async fn next(&mut self) -> Option<FollowChange> {
        loop {
            if self.initial {
                self.initial = false;
            } else if !*self.window.borrow() {
                self.window.changed().await.ok()?;
            } else {
                tokio::select! {
                    changed = self.window.changed() => changed.ok()?,
                    changed = self.connected.changed() => changed.ok()?,
                }
            }
            if !*self.window.borrow_and_update() {
                self.attached = None;
                return Some(FollowChange::Pause);
            }
            let next = self.connected.borrow_and_update().clone();
            if let Some(handle) = next {
                if self.attached.as_ref().is_some_and(|current| {
                    current.core_id == handle.core_id
                        && current.state_dir == handle.state_dir
                        && current.env.same_client(&handle.env)
                }) {
                    continue;
                }
                self.attached = Some(handle.clone());
                return Some(FollowChange::Attach(handle));
            }
            if self.attached.take().is_some() {
                return Some(FollowChange::Pause);
            }
        }
    }
}

impl Workbench {
    pub async fn connect_layout(
        &self,
        handle: &ConnectedCoreHandle,
        sidebar: &Arc<LayoutSidebar>,
    ) -> Result<LayoutClient, LayoutClientError> {
        let sessions = self.layout_input().sessions();
        let hub = sessions
            .watch_hub(&handle.env)
            .ok_or(LayoutClientError::Closed)?;
        let client = LayoutClient::connect_with_ports(
            handle.core_id.clone(),
            hub.transport(),
            Arc::new(FileClosedHistoryStore::new(handle)),
            LayoutClientConfig::default(),
        )
        .await?;
        client.set_theme(sessions.theme());
        let names = Arc::downgrade(sidebar);
        let at = LayoutTarget::from(handle);
        client.set_terminal_title(move |id| names.upgrade()?.title_on_screen(&at, id));
        if let Some(space_id) = load_last_spaces(&handle.state_dir).get(&last_space_key(handle)) {
            client.select_space(space_id);
        }
        Ok(client)
    }

    /// A Peek observes until terminal output or a control change arrives.
    pub fn update_peek(&self, client: &LayoutClient) -> bool {
        let Some((loading, observing)) = client.with_current_view(|view| {
            view.peek.as_ref().map(|peek| {
                (
                    peek.loading,
                    peek.control_mode == PeekControlMode::Observing,
                )
            })
        }) else {
            return false;
        };
        let Some(pane) = self.terminal_pane(&PaneId::from_static(PEEK_PANE_ID)) else {
            return false;
        };
        if loading && (pane.view_model().output_bytes > 0 || pane.dirty_generation() > 0) {
            client.mark_peek_frame_arrived();
            return true;
        }
        if observing && pane.control_snapshot().is_controlled {
            client.peek_take_control();
            return true;
        }
        false
    }

    pub fn observe_shell_completion(
        &self,
        env: &EnvironmentClient,
        event: &EnvironmentStreamEvent,
    ) -> Option<ConnectedCoreHandle> {
        let front = self
            .connected_core()
            .filter(|core| core.env.same_client(env));
        if front.is_some()
            || self
                .local_environment()
                .is_some_and(|local| local.same_client(env))
        {
            self.layout_input()
                .sessions()
                .completions()
                .ingest(env, event);
        }
        front
    }

    pub fn retained_shells(&self, handle: &ConnectedCoreHandle) -> Vec<LayoutIntent> {
        let sessions = self.layout_input().sessions();
        let Some(client) = sessions.for_target(handle) else {
            return Vec::new();
        };
        client.with_current_view(|view| sessions.completions().take_matches(&handle.env, view))
    }

    /// Recheck the selected target and tab at the write boundary. Always release the claim.
    pub async fn collapse_retained_shell(
        &self,
        handle: &ConnectedCoreHandle,
        intent: LayoutIntent,
    ) -> bool {
        let LayoutIntent::CollapseFinishedShell {
            space_id, tab_id, ..
        } = &intent
        else {
            return false;
        };
        let sessions = self.layout_input().sessions();
        let Some(client) = sessions.for_target(handle) else {
            sessions
                .completions()
                .update_claim(&handle.env, &handle.core_id, &intent, false);
            return false;
        };
        let result = client
            .collapse_finished_shell_if(intent.clone(), || {
                let selected = self.connected_core().is_some_and(|core| {
                    core.core_id == handle.core_id && core.env.same_client(&handle.env)
                });
                client.with_current_view(|view| {
                    let active = view.active_space_id.as_ref() == Some(space_id)
                        && view.active_tab_id.as_ref() == Some(tab_id);
                    sessions.completions().update_claim(
                        &handle.env,
                        &handle.core_id,
                        &intent,
                        selected && active,
                    )
                })
            })
            .await;
        sessions
            .completions()
            .update_claim(&handle.env, &handle.core_id, &intent, false);
        result.is_err() && sessions.for_target(handle).is_some()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use sigo_environment_client::{ComputerOrigin, CoreLocation, FakeHost, WindowDemand};
    use sigo_types::id::{CoreId, EnvironmentId};

    #[tokio::test]
    async fn reopening_and_reconnecting_follow_the_latest_core_once() {
        let window = WindowDemand::new(false);
        let (tx, connected) = watch::channel(None);
        let mut follow = LayoutFollow {
            window: window.subscribe(),
            connected,
            attached: None,
            initial: true,
        };
        assert!(matches!(follow.next().await, Some(FollowChange::Pause)));
        let first = FakeHost::connect("env-test").await.client;
        let second = FakeHost::connect("env-test").await.client;
        let handle = ConnectedCoreHandle {
            env: first.clone(),
            environment_id: EnvironmentId::from_static("env-test"),
            origin: ComputerOrigin::Local,
            computer_name: String::new(),
            core_id: CoreId::from_static("core-1"),
            location: CoreLocation::Own,
            state_dir: std::path::PathBuf::new(),
            epoch: 0,
        };
        tx.send_replace(Some(handle.clone()));
        window.set_open(true);
        assert!(
            matches!(follow.next().await, Some(FollowChange::Attach(core)) if core.env.same_client(&first))
        );
        tx.send_replace(Some(handle.clone()));
        assert!(
            tokio::time::timeout(std::time::Duration::from_millis(20), follow.next())
                .await
                .is_err()
        );
        tx.send_replace(Some(ConnectedCoreHandle {
            env: second.clone(),
            ..handle
        }));
        assert!(
            matches!(follow.next().await, Some(FollowChange::Attach(core)) if core.env.same_client(&second))
        );
        window.set_open(false);
        assert!(matches!(follow.next().await, Some(FollowChange::Pause)));
        first.shutdown().await;
        second.shutdown().await;
    }
}
