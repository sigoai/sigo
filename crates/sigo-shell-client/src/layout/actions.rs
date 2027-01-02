//! Apply intents that only need the active layout. The Desktop adapter publishes the
//! result or executes the remaining platform operation.

use super::{LayoutShellIntent, LayoutTarget, pane_to_close};
use crate::inbox_actions::PEEK_PANE_ID;
use crate::workbench::Workbench;
use sigo_layout_client::{
    CloseDisposition, LayoutClient, LayoutClientError, LayoutIntent, LayoutSceneView,
    MovePaneTarget, TerminalLaunch,
};
use sigo_terminal_client::{KeyAction, KeyInput, KeyMods, OptionAsAlt, keys};
use sigo_types::id::{PaneId, SpaceId, TabId, TerminalId};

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
    #[error("no terminal to copy")]
    NoTerminal,
    #[error("{error}")]
    ClosePane {
        error: Box<LayoutClientError>,
        notice: &'static str,
    },
    #[error(transparent)]
    Split(LayoutClientError),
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
    Notice(&'static str),
    PublishView(Box<LayoutSceneView>),
    MountPeek {
        terminal_id: TerminalId,
        view: Box<LayoutSceneView>,
        publish_before_mount: bool,
    },
    CopyTerminalId(TerminalId),
    Desktop(Box<LayoutShellIntent>),
}

impl LayoutShellIntent {
    pub fn select_space(target: Option<LayoutTarget>, space_id: SpaceId) -> Self {
        Self::SelectSpace {
            target,
            space_id,
            tab_id: None,
        }
    }

    pub async fn apply_connected(
        self,
        client: &LayoutClient,
        workbench: &Workbench,
    ) -> Result<LayoutEffect, LayoutActionError> {
        match self {
            Self::CreateSplit { .. } | Self::SplitPane { .. } => {
                self.split(client, workbench).await
            }
            Self::OpenPeek { .. }
            | Self::PeekBrowseHelper { .. }
            | Self::PeekNavigateParent
            | Self::PeekTakeControl
            | Self::PeekSendKey { .. } => Ok(self.peek(client, workbench)),
            Self::ClosePane { .. } => self.close_pane(client).await,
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

    async fn split(
        self,
        client: &LayoutClient,
        workbench: &Workbench,
    ) -> Result<LayoutEffect, LayoutActionError> {
        let environment = workbench.connected_core().map(|core| core.environment_id);
        let mut registration = None;
        let queued = |id: &PaneId| registration = Some(workbench.layout_input().start_split(id));
        let result = match self {
            Self::CreateSplit {
                pane_id,
                direction,
                command,
                name,
            } => {
                client
                    .create_split_with_preview(
                        pane_id.as_ref(),
                        direction,
                        terminal_launch(command),
                        name,
                        queued,
                    )
                    .await
            }
            Self::SplitPane {
                space_id,
                tab_id,
                pane_id,
                terminal,
                direction,
                title,
            } => {
                let snap = client.snapshot();
                let space = space_id
                    .or(snap.active_space_id)
                    .ok_or(LayoutActionError::NoSpace)?;
                let tab = tab_id
                    .or(snap.active_tab_id)
                    .ok_or(LayoutActionError::NoTab)?;
                let pane = pane_id
                    .or(snap.focused_pane_id)
                    .ok_or(LayoutActionError::NoPane)?;
                client
                    .split_existing_terminal((space, tab, pane), terminal, direction, title, queued)
                    .await
                    .map(Some)
            }
            other => return Ok(LayoutEffect::Desktop(Box::new(other))),
        };
        let outcome = result.map_err(LayoutActionError::Split)?;
        if let Some(registration) = registration
            && let Some(outcome) = outcome
        {
            registration.confirm(&outcome, client.core_id(), environment);
        }
        Ok(LayoutEffect::Reconcile)
    }

    async fn close_pane(self, client: &LayoutClient) -> Result<LayoutEffect, LayoutActionError> {
        const END_FAILED: &str =
            "Could not end the terminal. Check the terminal list and try again.";
        let Self::ClosePane {
            space_id,
            tab_id,
            pane_id,
            disposition,
        } = self
        else {
            return Ok(LayoutEffect::Desktop(Box::new(self)));
        };
        let snap = client.snapshot();
        let (space, tab, pane) = pane_to_close(
            &snap.model,
            (space_id, tab_id, pane_id),
            (
                snap.active_space_id,
                snap.active_tab_id,
                snap.focused_pane_id,
            ),
        )?;
        let disposition = disposition.unwrap_or(CloseDisposition::Keep);
        let notice = if disposition == CloseDisposition::End {
            END_FAILED
        } else {
            "Could not close the pane. Check the current layout and try again."
        };
        let result = client
            .close_pane(space, tab, pane, disposition)
            .await
            .map_err(|error| LayoutActionError::ClosePane {
                error: Box::new(error),
                notice,
            })?;
        if let sigo_layout_client::LayoutEditResult::Settled {
            release_failures, ..
        } = result
            && !release_failures.is_empty()
        {
            return Ok(LayoutEffect::Notice(END_FAILED));
        }
        Ok(LayoutEffect::Reconcile)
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

    fn peek(self, client: &LayoutClient, workbench: &Workbench) -> LayoutEffect {
        let (terminal_id, view) = match self {
            Self::OpenPeek {
                terminal_id,
                title,
                parent_terminal_id,
                parent_title,
                status,
                initial_cols,
                initial_rows,
                helpers,
            } => {
                let parent = parent_terminal_id
                    .map(|id| (id.clone(), parent_title.unwrap_or_else(|| id.to_string())));
                let view = client.open_peek(
                    terminal_id.clone(),
                    title.unwrap_or_else(|| terminal_id.to_string()),
                    parent,
                    status.unwrap_or(sigo_layout_client::AgentState::InProgress),
                    initial_cols.unwrap_or(96).max(2),
                    initial_rows.unwrap_or(28).max(1),
                    helpers.unwrap_or_default(),
                );
                (terminal_id, view)
            }
            Self::PeekBrowseHelper {
                terminal_id,
                title,
                status,
            } => {
                let view = client.peek_browse_helper(
                    terminal_id.clone(),
                    title,
                    status.unwrap_or(sigo_layout_client::AgentState::InProgress),
                );
                (terminal_id, view)
            }
            Self::PeekNavigateParent => {
                let view = client.peek_navigate_parent();
                let Some(peek) = &view.peek else {
                    return LayoutEffect::PublishView(Box::new(view));
                };
                return LayoutEffect::MountPeek {
                    terminal_id: peek.terminal_id.clone(),
                    view: Box::new(view),
                    publish_before_mount: false,
                };
            }
            Self::PeekSendKey { code, text, mods } => {
                let view = client.peek_take_control();
                if let Some(pane) = workbench.terminal_pane(&PaneId::from_static(PEEK_PANE_ID)) {
                    pane.set_focused(true);
                    let (key, unshifted) = keys::from_w3c_code(&code);
                    let _ = pane.send_key(
                        &KeyInput {
                            action: KeyAction::Press,
                            key,
                            mods: KeyMods::from_bits(mods.unwrap_or(0)),
                            consumed_mods: KeyMods::NONE,
                            composing: false,
                            text: text.as_deref().unwrap_or(""),
                            unshifted_codepoint: unshifted,
                        },
                        OptionAsAlt::True,
                    );
                }
                return LayoutEffect::PublishView(Box::new(view));
            }
            Self::PeekTakeControl => {
                let view = client.peek_take_control();
                if let Some(pane) = workbench.terminal_pane(&PaneId::from_static(PEEK_PANE_ID)) {
                    pane.set_focused(true);
                    pane.request_take();
                }
                return LayoutEffect::PublishView(Box::new(view));
            }
            other => return LayoutEffect::Desktop(Box::new(other)),
        };
        LayoutEffect::MountPeek {
            terminal_id,
            view: Box::new(view),
            publish_before_mount: true,
        }
    }

    fn navigate(self, client: &LayoutClient) -> Result<LayoutEffect, LayoutActionError> {
        match self {
            Self::SelectSpace {
                space_id, tab_id, ..
            } => {
                // A link can outlive its tab. The Space is still there.
                let tab_id = tab_id.filter(|tab_id| {
                    let view = client.snapshot();
                    view.model
                        .space_of_tab(tab_id)
                        .is_some_and(|space| space.id == space_id)
                });
                if let Some(tab_id) = tab_id {
                    client.select_tab(&space_id, &tab_id);
                } else {
                    client.select_space(&space_id);
                }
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
            Self::ClosePeek => {
                client.close_peek();
                Ok(LayoutEffect::Reconcile)
            }
            Self::CopyTerminalId { terminal_id } => terminal_id
                .or_else(|| client.active_copy_terminal_id())
                .map(LayoutEffect::CopyTerminalId)
                .ok_or(LayoutActionError::NoTerminal),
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
