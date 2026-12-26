//! Desktop operations that require a terminal, platform input or a worktree picker.

use super::{LayoutController, LayoutShellIntent, LayoutShellSnapshot, PEEK_PANE_ID, file_actions};
use crate::state::ShellError;
use crate::workbench::computer_offline;
use sigo_layout_client::{LayoutClient, SplitDirection, WorktreeEntry};
use sigo_shell_client::layout::mounts::LayoutMounts;
use sigo_types::id::PaneId;
use std::sync::atomic::Ordering;

impl LayoutController {
    pub(super) async fn terminal_intent(
        &self,
        client: &LayoutClient,
        intent: LayoutShellIntent,
    ) -> Result<LayoutShellSnapshot, ShellError> {
        match intent {
            LayoutShellIntent::SyncLayout { retry_pane_id } => {
                client
                    .refresh()
                    .await
                    .map_err(|err| ShellError::Workbench(err.to_string()))?;
                if let Some(pane_id) = retry_pane_id {
                    let _reconcile = self.inner.reconcile_lock.lock().await;
                    client.with_current_view(|view| {
                        LayoutMounts::retry_unmounted(&self.inner.workbench, view, &pane_id);
                    });
                }
                Ok(self.reconcile_and_publish().await)
            }
            LayoutShellIntent::OpenFilePane {
                environment_id,
                core_id,
                path,
                direction,
            } => {
                let file = file_actions::FileOnComputer {
                    environment_id,
                    core_id,
                    path,
                };
                self.open_file_pane(client, file, direction.unwrap_or(SplitDirection::Right))
                    .await
            }
            LayoutShellIntent::InsertFile { pane_id } => self.insert_file(client, pane_id).await,
            LayoutShellIntent::PinPeek { direction } => {
                self.inner
                    .workbench
                    .unmount_pane_if_present(&PaneId::from_static(PEEK_PANE_ID));
                let _ = client
                    .pin_peek(direction.unwrap_or(SplitDirection::Right))
                    .await
                    .map_err(|err| ShellError::Workbench(err.to_string()))?;
                Ok(self.reconcile_and_publish().await)
            }
            LayoutShellIntent::CloseSpace { space_id, .. } => {
                self.close_space(client, space_id).await
            }
            LayoutShellIntent::RerunPane { pane_id } => {
                let connected = self
                    .inner
                    .workbench
                    .connected_core()
                    .ok_or_else(|| ShellError::Notice(computer_offline("")))?;
                let terminal_id = client
                    .with_current_view(|view| {
                        view.model
                            .locate_pane(&pane_id)
                            .and_then(|(_, _, pane)| pane.terminal_id().cloned())
                    })
                    .ok_or_else(|| ShellError::Workbench("no terminal in this pane".into()))?;
                connected
                    .env
                    .rerun_terminal(&connected.environment_id, &connected.core_id, &terminal_id)
                    .await
                    .map_err(|err| ShellError::from_environment(&connected.computer_name, err))?;
                client
                    .refresh()
                    .await
                    .map_err(|err| ShellError::Workbench(err.to_string()))?;
                Ok(self.reconcile_and_publish().await)
            }
            _ => Err(ShellError::InvalidIntent(
                "Refresh the workbench and try this layout action again.".into(),
            )),
        }
    }

    pub(super) async fn resize_intent(
        &self,
        client: &LayoutClient,
        intent: LayoutShellIntent,
    ) -> Result<LayoutShellSnapshot, ShellError> {
        match intent {
            LayoutShellIntent::EqualizeSplit { split_id } => {
                self.equalize_split_async(&split_id).await
            }
            LayoutShellIntent::BeginDividerDrag {
                split_id,
                divider_index,
                writer_mode,
            } => {
                let mode =
                    writer_mode.unwrap_or_else(|| self.infer_writer_mode(&client.snapshot()));
                self.inner.workbench.set_viewer_fit_locked(!mode);
                let _ = client.begin_divider_drag(&split_id, divider_index, mode);
                Ok(self.publish_from_view(&client.snapshot()))
            }
            LayoutShellIntent::UpdateDividerDrag {
                delta_fraction,
                total_cols,
                total_rows,
            } => {
                if let Some(drag) = client.update_divider_drag(delta_fraction)
                    && drag.should_resize_pty()
                {
                    self.apply_drag_presize(&client.snapshot(), total_cols, total_rows);
                    let _ = self
                        .inner
                        .live_resize_presents
                        .fetch_add(1, Ordering::AcqRel);
                }
                Ok(self.publish_from_view(&client.snapshot()))
            }
            LayoutShellIntent::FinishDividerDrag => self.finish_divider_drag_async().await,
            LayoutShellIntent::BeginPaneResize { pane_id } => {
                Ok(self.begin_pane_resize(pane_id.as_ref()))
            }
            LayoutShellIntent::StepPaneResize { direction } => Ok(self.step_pane_resize(direction)),
            LayoutShellIntent::FinishPaneResize => Ok(self.finish_pane_resize_async().await),
            LayoutShellIntent::CancelPaneResize => Ok(self.cancel_pane_resize()),
            _ => Err(ShellError::InvalidIntent(
                "Refresh the workbench and try this layout action again.".into(),
            )),
        }
    }

    pub(super) async fn worktree_intent(
        &self,
        client: &LayoutClient,
        intent: LayoutShellIntent,
    ) -> Result<LayoutShellSnapshot, ShellError> {
        match intent {
            LayoutShellIntent::OpenWorktreePicker {
                target,
                mode,
                space_id,
            } => {
                self.open_worktree_picker(client, mode.as_deref(), target, space_id)
                    .await
            }
            LayoutShellIntent::SetWorktreePickerMode { mode } => {
                self.worktree_picker().set_mode(&mode);
                Ok(self.publish_from_view(&client.snapshot()))
            }
            LayoutShellIntent::FilterWorktrees { query } => {
                self.worktree_picker().set_query(query);
                Ok(self.publish_from_view(&client.snapshot()))
            }
            LayoutShellIntent::CloseWorktreePicker => {
                self.worktree_picker().close();
                Ok(self.publish_from_view(&client.snapshot()))
            }
            LayoutShellIntent::EnterWorktree { path } => {
                self.enter_worktree(client, WorktreeEntry::Checkout(path))
                    .await
            }
            LayoutShellIntent::EnterWorktreeBranch { branch } => {
                self.enter_worktree(client, WorktreeEntry::NewBranch(branch))
                    .await
            }
            _ => Err(ShellError::InvalidIntent(
                "Refresh the workbench and try this layout action again.".into(),
            )),
        }
    }
}
