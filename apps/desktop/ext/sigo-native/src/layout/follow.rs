use super::LayoutTarget;
use super::{INPUT_REFUSED, LayoutController, METADATA_COALESCE_INTERVAL, PEEK_PANE_ID};
use crate::runtime::RuntimeSpawner;
use crate::state::ShellError;
use crate::workbench::{ActiveCatalog, ConnectedCoreHandle};
use sigo_environment_client::EnvironmentClient;
use sigo_layout_client::LayoutClient;
use sigo_shell_client::layout::follow::{FollowChange, LayoutFollow};
use sigo_shell_client::layout::history::{last_space_key, save_last_space};
use sigo_types::id::PaneId;
#[cfg(target_os = "macos")]
use std::sync::Arc;
use tokio_util::sync::CancellationToken;

impl LayoutController {
    /// Starts observing `WorkbenchManager::subscribe_connected_core()` so `LayoutClient` attaches
    /// automatically as soon as the local Host daemon connects.
    pub(crate) fn start_auto_attach(&self) {
        let Some(runtime) = self.inner.spawner.as_ref() else {
            return;
        };
        let controller = self.clone();
        let shutdown = runtime.shutdown_token();
        let mut follow = LayoutFollow::new(&self.inner.workbench);
        runtime.spawn_tracked(async move {
            loop {
                let change = tokio::select! {
                    () = shutdown.cancelled() => break,
                    change = follow.next() => change,
                };
                match change {
                    None => break,
                    Some(FollowChange::Pause) => controller.pause_window_work().await,
                    Some(FollowChange::Attach(handle)) => {
                        // Resume terminal streams before mounting panes on reopen.
                        let _ = controller.inner.workbench.resume_window_work().await;
                        let _ = controller.attach_connected_core(handle, None).await;
                    }
                }
            }
            controller.pause_window_work().await;
        });
    }

    pub(crate) fn observe_shell_completion(
        &self,
        env: &EnvironmentClient,
        event: &sigo_environment_client::EnvironmentStreamEvent,
        spawner: &RuntimeSpawner,
    ) {
        if let Some(handle) = self.inner.workbench.observe_shell_completion(env, event) {
            self.collapse_retained_shells(&handle, spawner);
        }
    }

    pub(super) fn collapse_retained_shells(
        &self,
        handle: &ConnectedCoreHandle,
        spawner: &RuntimeSpawner,
    ) {
        for intent in self.inner.workbench.retained_shells(handle) {
            let controller = self.clone();
            let handle = handle.clone();
            spawner.spawn_tracked(async move {
                if controller
                    .inner
                    .workbench
                    .collapse_retained_shell(&handle, intent)
                    .await
                {
                    controller.record_pane_edit_notice(
                        "Could not close the exited shell. Close the pane to dismiss it.",
                    );
                    controller.reconcile_and_publish().await;
                }
            });
        }
    }

    pub(super) fn watch_retained_shells(
        &self,
        handle: ConnectedCoreHandle,
        client: &LayoutClient,
        spawner: &RuntimeSpawner,
    ) {
        let controller = self.clone();
        let mut rx = client.subscribe();
        let spawner_for_actions = spawner.clone();
        let shutdown = spawner.shutdown_token();
        spawner.spawn_tracked(async move {
            loop {
                let _ = rx.borrow_and_update();
                controller.collapse_retained_shells(&handle, &spawner_for_actions);
                tokio::select! {
                    () = shutdown.cancelled() => break,
                    changed = rx.changed() => {
                        if changed.is_err() || controller.client_for_target(&handle).is_none() {
                            break;
                        }
                    }
                }
            }
        });
    }

    /// Releases the window-only layout stream subscription and 50 ms metadata coalesce task.
    /// The last published layout snapshot stays resident for a prompt window reopen.
    pub async fn pause_window_work(&self) {
        if let Some(active) = self.inner.sessions.detach() {
            active.client.shutdown().await;
            self.inner
                .workbench
                .unmount_pane_if_present(&PaneId::from_static(PEEK_PANE_ID));
        }
        self.release_watch_hubs().await;
    }

    /// Reattaches the layout stream for the current connected core after window reopen.
    pub async fn resume_window_work(&self) {
        if !self.inner.workbench.window_demand().is_open() {
            return;
        }
        if let Some(handle) = self.inner.workbench.connected_core() {
            let _ = self.attach_connected_core(handle, None).await;
        }
    }

    pub(super) async fn attach_connected_core(
        &self,
        handle: ConnectedCoreHandle,
        catalog: Option<ActiveCatalog>,
    ) -> Result<LayoutClient, ShellError> {
        let _attach = self.inner.sessions.attach_guard().await;
        if !self.inner.workbench.window_demand().is_open() {
            return Err(ShellError::Workbench(String::from(
                "The workbench window is closed.",
            )));
        }
        let current = self.inner.workbench.connected_core();
        let target_is_current = current.as_ref().is_some_and(|current| {
            current.core_id == handle.core_id && current.env.same_client(&handle.env)
        });
        if let Some(client) = self.client_for_target(&handle) {
            return Ok(client);
        }
        if catalog.is_none() && !target_is_current {
            return Err(ShellError::Workbench(String::from(
                "The selected target changed.",
            )));
        }
        let spawner = self.inner.spawner.as_ref().ok_or_else(|| {
            ShellError::Workbench(String::from("Desktop layout is starting. Try again."))
        })?;
        let client = self
            .inner
            .workbench
            .connect_layout(&handle, &self.inner.sidebar)
            .await
            .map_err(|err| ShellError::Workbench(err.to_string()))?;
        let task_cancel = CancellationToken::new();
        #[cfg(target_os = "macos")]
        {
            let weak = Arc::downgrade(&self.inner);
            let active = task_cancel.clone();
            client.set_pane_edit_presenter(move |view| {
                if !active.is_cancelled()
                    && let Some(inner) = weak.upgrade()
                {
                    let controller = LayoutController { inner };
                    crate::appkit::pane_edit::present(
                        controller.solve_active_geometry(view),
                        view.waiting_pane_ids.clone(),
                        view.closing_pane_ids.clone(),
                        view.pane_edit_frame,
                        active.clone(),
                    );
                }
            });
        }
        let old = {
            let _reconcile = self.inner.reconcile_lock.lock().await;
            if let Some(catalog) = catalog {
                self.inner
                    .workbench
                    .activate_layout_target(handle.clone(), catalog);
            }
            self.inner
                .sessions
                .activate(handle.clone(), client.clone(), task_cancel.clone())
        };
        if let Some(old) = old {
            // Its notice goes with it. On the same core it only connected again.
            let left = LayoutTarget::from(&old.handle);
            if left != LayoutTarget::from(&handle) {
                old.client.dismiss_undo_toast(None);
                self.end_closed_programs(left, old.handle.env.clone(), old.client.clone());
            }
            old.client.shutdown().await;
            self.inner
                .workbench
                .unmount_pane_if_present(&PaneId::from_static(PEEK_PANE_ID));
        }

        self.watch_retained_shells(handle.clone(), &client, spawner);
        // Subscribe before reconciling so a concurrent focus change remains observable.
        let mut rx = client.subscribe();
        self.reconcile_and_publish().await;
        let controller = self.clone();
        let shutdown = spawner.shutdown_token();
        spawner.spawn_tracked(async move {
            let _work = controller
                .inner
                .workbench
                .window_demand()
                .work("layout.subscription");
            let mut coalesce_tick = tokio::time::interval(METADATA_COALESCE_INTERVAL);
            coalesce_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            let mut last_space = None;
            loop {
                tokio::select! {
                    () = shutdown.cancelled() => break,
                    () = task_cancel.cancelled() => break,
                    changed = rx.changed() => {
                        if changed.is_err() || controller.client_for_target(&handle).is_none() {
                            break;
                        }
                        let _ = rx.borrow_and_update();
                        let front = controller.reconcile_and_publish().await;
                        if front.core_id.as_ref() == Some(&handle.core_id)
                            && let Some(space) = front.active_space_id.into_option()
                            && last_space.as_ref() != Some(&space)
                        {
                            save_last_space(&handle.state_dir, &last_space_key(&handle), &space);
                            last_space = Some(space);
                        }
                    }
                    _ = coalesce_tick.tick() => {
                        let Some(active_client) = controller.client_for_target(&handle) else {
                            break;
                        };
                        #[cfg(target_os = "macos")]
                        active_client.with_current_view(|view| controller.drain_pending_input(view));
                        if controller.inner.workbench.update_peek(&active_client) {
                            continue;
                        }
                        let _reconcile = controller.inner.reconcile_lock.lock().await;
                        active_client.with_current_view(|view| {
                            let is_published = controller.inner.scene_tx.borrow().as_ref() == Some(view);
                            if is_published {
                                controller.inner.workbench.sync_visible_pane_input(&view.visible_pane_ids);
                                if controller.inner.workbench.take_input_refusal(&view.visible_pane_ids) {
                                    controller.record_pane_edit_notice(INPUT_REFUSED);
                                }
                                controller
                                    .kept_tabs()
                                    .ready_one(&view.model, view.active_space_id.as_ref());
                                #[cfg(target_os = "macos")]
                                controller.size_hidden_panes(view, false);
                                let _ = controller.publish_if_changed(view);
                            }
                        });
                    }
                }
            }
        });
        Ok(client)
    }
}
