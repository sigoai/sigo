//! Desktop operations that require a terminal, platform input or a worktree picker.

#[cfg(target_os = "macos")]
use super::pending_input;
use super::{LayoutController, LayoutShellIntent, LayoutShellSnapshot, PEEK_PANE_ID, file_actions};
use crate::state::ShellError;
use crate::workbench::computer_offline;
use sigo_layout_client::{
    AgentState, CloseDisposition, LayoutClient, SplitDirection, WorktreeEntry,
};
use sigo_shell_client::{pane_to_close, terminal_launch};
use sigo_terminal_client::{ControlPhase, KeyAction, KeyInput, KeyMods, OptionAsAlt, keys};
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
                        if self
                            .inner
                            .workbench
                            .terminal_pane(&pane_id)
                            .is_some_and(|pane| {
                                pane.address().core_id == view.core_id
                                    && view
                                        .model
                                        .locate_pane(&pane_id)
                                        .and_then(|(_, _, pane)| pane.terminal_id())
                                        == Some(&pane.address().terminal_id)
                                    && pane.view_model().control_state == ControlPhase::Unmounted
                            })
                        {
                            self.inner.workbench.unmount_pane_if_present(&pane_id);
                        }
                    });
                }
                Ok(self.reconcile_and_publish().await)
            }
            LayoutShellIntent::CreateSplit {
                pane_id,
                direction,
                command,
                name,
            } => {
                let run = terminal_launch(command);
                #[cfg(target_os = "macos")]
                let mut registration = None;
                #[cfg(target_os = "macos")]
                let environment_id = self
                    .inner
                    .workbench
                    .connected_core()
                    .map(|core| core.environment_id);
                let result = client
                    .create_split_with_preview(pane_id.as_ref(), direction, run, name, |id| {
                        #[cfg(target_os = "macos")]
                        {
                            registration = Some(pending_input::SplitRegistration::new(
                                &self.inner.pending_input,
                                id,
                            ));
                        }
                        #[cfg(not(target_os = "macos"))]
                        let _ = id;
                    })
                    .await;
                #[cfg(target_os = "macos")]
                if let Some(registration) = registration
                    && let Ok(Some(outcome)) = &result
                {
                    registration.confirm(outcome, client.core_id(), environment_id);
                }
                if let Err(error) = result {
                    return self.report_split_error(error).await;
                }
                Ok(self.reconcile_and_publish().await)
            }
            LayoutShellIntent::SplitPane {
                space_id,
                tab_id,
                pane_id,
                terminal,
                direction,
                title,
            } => {
                let snap = client.snapshot();
                let sp = space_id
                    .or(snap.active_space_id)
                    .ok_or_else(|| ShellError::Workbench(String::from("no active Space")))?;
                let tb = tab_id
                    .or(snap.active_tab_id)
                    .ok_or_else(|| ShellError::Workbench(String::from("no active Tab")))?;
                let pn = pane_id
                    .or(snap.focused_pane_id)
                    .ok_or_else(|| ShellError::Workbench(String::from("no focused Pane")))?;
                #[cfg(target_os = "macos")]
                let mut registration = None;
                #[cfg(target_os = "macos")]
                let environment_id = self
                    .inner
                    .workbench
                    .connected_core()
                    .map(|core| core.environment_id);
                let result = client
                    .split_existing_terminal((sp, tb, pn), terminal, direction, title, |id| {
                        #[cfg(target_os = "macos")]
                        {
                            registration = Some(pending_input::SplitRegistration::new(
                                &self.inner.pending_input,
                                id,
                            ));
                        }
                        #[cfg(not(target_os = "macos"))]
                        let _ = id;
                    })
                    .await;
                #[cfg(target_os = "macos")]
                if let Some(registration) = registration
                    && let Ok(outcome) = &result
                {
                    registration.confirm(outcome, client.core_id(), environment_id);
                }
                if let Err(error) = result {
                    return self.report_split_error(error).await;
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
            LayoutShellIntent::ClosePane {
                space_id,
                tab_id,
                pane_id,
                disposition,
            } => {
                let snap = client.snapshot();
                let (sp, tb, pn) = pane_to_close(
                    &snap.model,
                    (space_id, tab_id, pane_id),
                    (
                        snap.active_space_id,
                        snap.active_tab_id,
                        snap.focused_pane_id,
                    ),
                )
                .map_err(|error| ShellError::Workbench(error.to_string()))?;
                let disposition = disposition.unwrap_or(CloseDisposition::Keep);
                match client.close_pane(sp, tb, pn, disposition).await {
                    Err(error) => {
                        let message = if disposition == CloseDisposition::End {
                            "Could not end the terminal. Check the terminal list and try again."
                        } else {
                            "Could not close the pane. Check the current layout and try again."
                        };
                        return self.report_pane_edit_error(error, message).await;
                    }
                    Ok(sigo_layout_client::LayoutEditResult::Settled {
                        release_failures, ..
                    }) if !release_failures.is_empty() => {
                        self.record_pane_edit_notice(
                            "Could not end the terminal. Check the terminal list and try again.",
                        );
                    }
                    Ok(_) => {}
                }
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

    pub(super) async fn peek_intent(
        &self,
        client: &LayoutClient,
        intent: LayoutShellIntent,
    ) -> Result<LayoutShellSnapshot, ShellError> {
        match intent {
            LayoutShellIntent::OpenPeek {
                terminal_id,
                title,
                parent_terminal_id,
                parent_title,
                status,
                initial_cols,
                initial_rows,
                helpers,
            } => {
                let cols = initial_cols.unwrap_or(96).max(2);
                let rows = initial_rows.unwrap_or(28).max(1);
                let resolved_title = title.unwrap_or_else(|| terminal_id.to_string());
                let parent = parent_terminal_id
                    .map(|pid| (pid.clone(), parent_title.unwrap_or_else(|| pid.to_string())));
                // Publish Peek header immediately (`loading = true`) before mounting/first frame (`DP-067`, `DP-070`).
                let view = client.open_peek(
                    terminal_id.clone(),
                    resolved_title,
                    parent,
                    status.unwrap_or(AgentState::InProgress),
                    cols,
                    rows,
                    helpers.unwrap_or_default(),
                );
                let _ = self.publish_from_view(&view);

                // The Peek observes until a key, paste or click (`DP-064`); its surface measures the grid.
                self.mount_peek(terminal_id).await;
                let _ = self.inner.workbench.sync_store_snapshot();
                Ok(self.publish_from_view(&client.snapshot()))
            }
            LayoutShellIntent::PeekSendKey { code, text, mods } => {
                let view = client.peek_take_control();
                if let Some(pane) = self
                    .inner
                    .workbench
                    .terminal_pane(&PaneId::from_static(PEEK_PANE_ID))
                {
                    pane.set_focused(true);
                    let (key, unshifted) = keys::from_w3c_code(&code);
                    let text_ref = text.as_deref().unwrap_or("");
                    let key_mods = KeyMods::from_bits(mods.unwrap_or(0));
                    let _ = pane.send_key(
                        &KeyInput {
                            action: KeyAction::Press,
                            key,
                            mods: key_mods,
                            consumed_mods: KeyMods::NONE,
                            composing: false,
                            text: text_ref,
                            unshifted_codepoint: unshifted,
                        },
                        OptionAsAlt::True,
                    );
                }
                Ok(self.publish_from_view(&view))
            }
            LayoutShellIntent::PeekTakeControl => {
                let view = client.peek_take_control();
                if let Some(pane) = self
                    .inner
                    .workbench
                    .terminal_pane(&PaneId::from_static(PEEK_PANE_ID))
                {
                    pane.set_focused(true);
                    pane.request_take();
                }
                Ok(self.publish_from_view(&view))
            }
            LayoutShellIntent::PeekBrowseHelper {
                terminal_id,
                title,
                status,
            } => {
                let view = client.peek_browse_helper(
                    terminal_id.clone(),
                    title,
                    status.unwrap_or(AgentState::InProgress),
                );
                let _ = self.publish_from_view(&view);
                self.mount_peek(terminal_id).await;
                Ok(self.publish_from_view(&client.snapshot()))
            }
            LayoutShellIntent::PeekNavigateParent => {
                let view = client.peek_navigate_parent();
                if let Some(peek) = view.peek.as_ref() {
                    self.mount_peek(peek.terminal_id.clone()).await;
                }
                Ok(self.publish_from_view(&view))
            }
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
            LayoutShellIntent::ClosePeek => {
                client.close_peek();
                Ok(self.reconcile_and_publish().await)
            }
            LayoutShellIntent::CopyTerminalId { terminal_id } => {
                let copied = terminal_id
                    .or_else(|| client.active_copy_terminal_id())
                    .ok_or_else(|| ShellError::Workbench(String::from("no terminal to copy")))?;
                if !self
                    .inner
                    .workbench
                    .interactions()
                    .write_clipboard_text(copied.as_str())
                {
                    return Err(ShellError::Workbench(String::from(
                        "the clipboard refused the terminal ID",
                    )));
                }
                *self
                    .inner
                    .clipboard
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner) = Some(copied);
                Ok(self.publish_from_view(&client.snapshot()))
            }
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
