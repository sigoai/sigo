//! Apply intents that only need the active layout. The Desktop adapter publishes the
//! result or executes the remaining platform operation.

use super::LayoutShellIntent;
use sigo_layout_client::{
    CloseDisposition, LayoutClient, LayoutClientError, LayoutIntent, LayoutSceneView,
    MovePaneTarget, TerminalLaunch,
};
use sigo_types::id::{SpaceId, TabId};

#[derive(Debug, thiserror::Error)]
pub enum LayoutActionError {
    #[error("no active Space")]
    NoSpace,
    #[error("no active Tab")]
    NoTab,
    #[error("no focused Pane")]
    NoPane,
    #[error("layout version conflict: expected {expected}, current {current}")]
    Stale { expected: u64, current: u64 },
    #[error(transparent)]
    CreateTab(LayoutClientError),
    #[error(transparent)]
    Client(#[from] LayoutClientError),
}

pub enum LayoutEffect {
    Reconcile,
    Publish,
    Presize,
    Unchanged,
    Desktop(Box<LayoutShellIntent>),
}

impl LayoutShellIntent {
    pub async fn apply_connected(
        self,
        client: &LayoutClient,
    ) -> Result<LayoutEffect, LayoutActionError> {
        match self {
            Self::CreateTab { .. } | Self::CreateAgentTab { .. } => self.create_tab(client).await,
            Self::MoveTab { .. }
            | Self::MovePane { .. }
            | Self::MovePaneToTab { .. }
            | Self::DetachPaneToNewTab { .. } => self.move_item(client).await,
            Self::CloseTab { .. }
            | Self::QueueRapidClosePane { .. }
            | Self::FlushRapidCloses
            | Self::ReopenClosed
            | Self::RenameTab { .. }
            | Self::RenamePane { .. }
            | Self::ResizeSplit { .. } => self.change(client).await,
            _ => self.navigate(client),
        }
    }

    async fn create_tab(self, client: &LayoutClient) -> Result<LayoutEffect, LayoutActionError> {
        match self {
            Self::CreateTab {
                space_id,
                command,
                name,
                ..
            } => {
                let _ = client
                    .create_tab(space_id, terminal_launch(command), name)
                    .await
                    .map_err(LayoutActionError::CreateTab)?;
                Ok(LayoutEffect::Reconcile)
            }
            Self::CreateAgentTab {
                space_id,
                preset,
                prompt,
                name,
            } => {
                let _ = client
                    .create_agent_tab(space_id, preset, prompt, name)
                    .await?;
                Ok(LayoutEffect::Reconcile)
            }
            other => Ok(LayoutEffect::Desktop(Box::new(other))),
        }
    }
    fn navigate(self, client: &LayoutClient) -> Result<LayoutEffect, LayoutActionError> {
        match self {
            Self::SelectSpace { space_id, .. } => {
                client.select_space(&space_id);
                Ok(LayoutEffect::Reconcile)
            }
            Self::SelectTab {
                space_id, tab_id, ..
            } => {
                let view = client.snapshot();
                let sp = space_id
                    .or_else(|| Some(view.model.space_of_tab(&tab_id)?.id.clone()))
                    .or(view.active_space_id)
                    .ok_or(LayoutActionError::NoSpace)?;
                client.select_tab(&sp, &tab_id);
                Ok(LayoutEffect::Reconcile)
            }
            Self::StepTab { delta } => {
                client.step_tab(delta);
                Ok(LayoutEffect::Reconcile)
            }
            Self::FocusPane { pane_id } => {
                client.focus_pane(&pane_id);
                Ok(LayoutEffect::Reconcile)
            }
            Self::FocusTerminal { terminal_id, .. } => {
                client.focus_terminal(&terminal_id);
                Ok(LayoutEffect::Reconcile)
            }
            Self::FocusPaneDirection { direction } => {
                client.focus_pane_direction(direction);
                Ok(LayoutEffect::Reconcile)
            }
            Self::StepPaneFocus { delta } => {
                client.step_pane_focus(delta);
                Ok(LayoutEffect::Reconcile)
            }
            Self::ToggleZoomPane => {
                client.toggle_zoom_focused_pane();
                Ok(LayoutEffect::Reconcile)
            }
            Self::SetFullScreen { full_screen } => {
                client.set_full_screen(full_screen);
                Ok(LayoutEffect::Publish)
            }
            Self::DismissUndoToast { seq } => {
                client.dismiss_undo_toast(seq);
                Ok(LayoutEffect::Publish)
            }
            Self::MarkPeekFrameArrived => {
                client.mark_peek_frame_arrived();
                Ok(LayoutEffect::Publish)
            }
            Self::PeekMarkExited { exit_code } => {
                client.peek_mark_exited(exit_code);
                Ok(LayoutEffect::Publish)
            }
            Self::PeekToggleFit => {
                client.peek_toggle_fit();
                Ok(LayoutEffect::Publish)
            }
            Self::PeekToggleMenu => {
                client.peek_toggle_menu();
                Ok(LayoutEffect::Publish)
            }
            other => Ok(LayoutEffect::Desktop(Box::new(other))),
        }
    }
    async fn change(self, client: &LayoutClient) -> Result<LayoutEffect, LayoutActionError> {
        match self {
            Self::CloseTab {
                space_id,
                tab_id,
                disposition,
            } => {
                let snap = client.snapshot();
                let sp = space_id
                    .or(snap.active_space_id)
                    .ok_or(LayoutActionError::NoSpace)?;
                let tb = tab_id
                    .or(snap.active_tab_id)
                    .ok_or(LayoutActionError::NoTab)?;
                let _ = client
                    .close_tab(sp, tb, disposition.unwrap_or(CloseDisposition::Keep))
                    .await?;
                Ok(LayoutEffect::Reconcile)
            }
            Self::QueueRapidClosePane {
                space_id,
                tab_id,
                pane_id,
                disposition,
            } => {
                let snap = client.snapshot();
                let sp = space_id
                    .or(snap.active_space_id)
                    .ok_or(LayoutActionError::NoSpace)?;
                let tb = tab_id
                    .or(snap.active_tab_id)
                    .ok_or(LayoutActionError::NoTab)?;
                client.queue_rapid_close(LayoutIntent::ClosePane {
                    space_id: sp,
                    tab_id: tb,
                    pane_id,
                    disposition: disposition.unwrap_or(CloseDisposition::Keep),
                });
                Ok(LayoutEffect::Unchanged)
            }
            Self::FlushRapidCloses => {
                let _ = client.flush_coalesced_closes().await?;
                Ok(LayoutEffect::Reconcile)
            }
            Self::ReopenClosed => {
                let _ = client.reopen_closed().await?;
                Ok(LayoutEffect::Reconcile)
            }
            Self::RenameTab {
                space_id,
                tab_id,
                name,
            } => {
                let snap = client.snapshot();
                let sp = space_id
                    .or(snap.active_space_id)
                    .ok_or(LayoutActionError::NoSpace)?;
                let tb = tab_id
                    .or(snap.active_tab_id)
                    .ok_or(LayoutActionError::NoTab)?;
                let _ = client.rename_space_or_tab(sp, Some(tb), name).await?;
                Ok(LayoutEffect::Publish)
            }
            Self::RenamePane {
                space_id,
                tab_id,
                pane_id,
                name,
            } => {
                let snap = client.snapshot();
                let sp = space_id
                    .or(snap.active_space_id)
                    .ok_or(LayoutActionError::NoSpace)?;
                let tb = tab_id
                    .or(snap.active_tab_id)
                    .ok_or(LayoutActionError::NoTab)?;
                let pn = pane_id
                    .or(snap.focused_pane_id)
                    .ok_or(LayoutActionError::NoPane)?;
                let _ = client.rename_pane(sp, tb, pn, name).await?;
                Ok(LayoutEffect::Publish)
            }
            Self::ResizeSplit {
                space_id,
                tab_id,
                split_id,
                sizes,
            } => {
                let snap = client.snapshot();
                let sp = space_id
                    .or(snap.active_space_id)
                    .ok_or(LayoutActionError::NoSpace)?;
                let tb = tab_id
                    .or(snap.active_tab_id)
                    .ok_or(LayoutActionError::NoTab)?;
                let _ = client.resize_split(sp, tb, split_id, sizes).await?;
                Ok(LayoutEffect::Publish)
            }
            other => Ok(LayoutEffect::Desktop(Box::new(other))),
        }
    }
    async fn move_item(self, client: &LayoutClient) -> Result<LayoutEffect, LayoutActionError> {
        match self {
            Self::MoveTab {
                space_id,
                tab_id,
                index,
            } => {
                let snap = client.snapshot();
                let sp = space_id
                    .or(snap.active_space_id)
                    .ok_or(LayoutActionError::NoSpace)?;
                let _ = client.move_tab(sp, tab_id, index).await?;
                Ok(LayoutEffect::Publish)
            }
            Self::MovePane {
                space_id,
                tab_id,
                pane_id,
                target_pane_id,
                zone,
                expected_version,
            } => {
                let snap = client.snapshot();
                let (sp, tb) = transfer_target(&snap, space_id, tab_id, expected_version)?;
                let _ = client
                    .move_pane(
                        sp,
                        tb,
                        pane_id,
                        MovePaneTarget {
                            pane_id: target_pane_id,
                            zone,
                        },
                    )
                    .await?;
                Ok(LayoutEffect::Presize)
            }
            Self::MovePaneToTab {
                space_id,
                source_tab_id,
                pane_id,
                target_tab_id,
                expected_version,
            } => {
                let snap = client.snapshot();
                let (sp, tb) = transfer_target(&snap, space_id, source_tab_id, expected_version)?;
                client
                    .move_pane_to_tab(sp, tb, pane_id, target_tab_id)
                    .await?;
                Ok(LayoutEffect::Presize)
            }
            Self::DetachPaneToNewTab {
                space_id,
                source_tab_id,
                pane_id,
                expected_version,
            } => {
                let snap = client.snapshot();
                let (sp, tb) = transfer_target(&snap, space_id, source_tab_id, expected_version)?;
                client.detach_pane_to_new_tab(sp, tb, pane_id).await?;
                Ok(LayoutEffect::Presize)
            }
            other => Ok(LayoutEffect::Desktop(Box::new(other))),
        }
    }
}

fn transfer_target(
    view: &LayoutSceneView,
    space_id: Option<SpaceId>,
    tab_id: Option<TabId>,
    expected_version: Option<u64>,
) -> Result<(SpaceId, TabId), LayoutActionError> {
    if let Some(expected) = expected_version
        && view.version != expected
    {
        return Err(LayoutActionError::Stale {
            expected,
            current: view.version,
        });
    }
    Ok((
        space_id
            .or_else(|| view.active_space_id.clone())
            .ok_or(LayoutActionError::NoSpace)?,
        tab_id
            .or_else(|| view.active_tab_id.clone())
            .ok_or(LayoutActionError::NoTab)?,
    ))
}

#[must_use]
pub fn terminal_launch(command: Option<String>) -> TerminalLaunch {
    match command {
        Some(command) if !command.trim().is_empty() => TerminalLaunch::Command { command },
        _ => TerminalLaunch::Shell,
    }
}
