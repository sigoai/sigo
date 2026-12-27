//! Create terminals and files, including provisional splits and lost receipts.

use super::pending::project_pending_pane_edits;
use super::{LayoutClient, new_intent_id};
use crate::types::{LayoutClientError, LayoutEditResult};
use sigo_layout_machine::{
    AgentPreset, CreateTerminalPlacement, LayoutIntent, SplitDirection, TerminalLaunch,
};
use sigo_types::id::{LayoutIntentId, PaneId, SpaceId, TabId, TerminalId};

impl LayoutClient {
    /// Creates a new Space with an initial terminal (`Shell`, `Command`, or `AgentPreset`).
    pub async fn create_space(
        &self,
        name: Option<String>,
        folder: Option<String>,
        run: TerminalLaunch,
    ) -> Result<LayoutEditResult, LayoutClientError> {
        let intent = LayoutIntent::CreateTerminal {
            id: new_intent_id(),
            placement: CreateTerminalPlacement::Space {
                name: name.clone(),
                folder,
            },
            run,
            worktree: None,
            new_worktree: None,
            name,
        };
        self.edit_cas(intent).await
    }

    /// Creates a new Tab inside the active Space (or `space_id` if given), optionally launching
    /// an agent preset (`DP-063`).
    pub async fn create_tab(
        &self,
        space_id: Option<SpaceId>,
        run: TerminalLaunch,
        name: Option<String>,
    ) -> Result<LayoutEditResult, LayoutClientError> {
        let target_space = space_id.or_else(|| self.snapshot().active_space_id);
        let placement = match target_space {
            Some(sid) => CreateTerminalPlacement::TabCurrentDirectory {
                space_id: sid,
                terminal: self.active_copy_terminal_id(),
            },
            None => CreateTerminalPlacement::Space {
                name: name.clone(),
                folder: None,
            },
        };
        let intent = LayoutIntent::CreateTerminal {
            id: new_intent_id(),
            placement,
            run,
            worktree: None,
            new_worktree: None,
            name,
        };
        self.edit_cas(intent).await
    }

    /// Splits the named pane or the current terminal pane in the active tab.
    pub async fn create_split(
        &self,
        target_pane_id: Option<&PaneId>,
        direction: SplitDirection,
        run: TerminalLaunch,
        name: Option<String>,
    ) -> Result<Option<LayoutEditResult>, LayoutClientError> {
        self.create_split_with_preview(target_pane_id, direction, run, name, |_| {})
            .await
    }

    /// Registers the stable pane ID before publishing the preview, so native input can
    /// belong to the edit from its first visible frame. The callback must not call this client.
    pub async fn create_split_with_preview(
        &self,
        target_pane_id: Option<&PaneId>,
        direction: SplitDirection,
        run: TerminalLaunch,
        name: Option<String>,
        on_queued: impl FnOnce(&PaneId),
    ) -> Result<Option<LayoutEditResult>, LayoutClientError> {
        // Drop the projection before releasing the writer, including on cancellation.
        let _serial;
        let (mut intent, preview, operation_id, predicted_pane) = {
            let mut state = self
                .inner
                .state
                .write()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let (scene, waiting, _) = project_pending_pane_edits(&state);
            let scene = scene.as_ref().unwrap_or(&state.machine);
            let Some(pane_id) = target_pane_id.or_else(|| scene.focused_pane_id()) else {
                return Ok(None);
            };
            let Some((space, tab, pane)) = scene.model().locate_pane(pane_id) else {
                return Ok(None);
            };
            if scene.active_tab_id() != Some(&tab.id)
                || pane.terminal_id().is_none() && !waiting.iter().any(|id| id == pane_id)
            {
                return Ok(None);
            }
            let id = new_intent_id();
            let intent = LayoutIntent::CreateTerminal {
                id: id.clone(),
                placement: CreateTerminalPlacement::SplitCurrentDirectory {
                    space_id: space.id.clone(),
                    tab_id: tab.id.clone(),
                    pane_id: pane.id.clone(),
                    direction,
                    terminal: pane.terminal_id().cloned(),
                },
                run,
                worktree: None,
                new_worktree: None,
                name,
            };
            let (preview, key) = self.preview_split(&mut state, &intent, on_queued)?;
            (intent, preview, id, key)
        };
        _serial = self.inner.edit_lock.lock().await;
        if let LayoutIntent::CreateTerminal {
            placement: CreateTerminalPlacement::SplitCurrentDirectory { terminal, .. },
            ..
        } = &mut intent
        {
            let state = self
                .inner
                .state
                .read()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let source = state
                .pending
                .source_terminal(&preview.1, state.machine.model())
                .ok_or_else(split_target_changed)?;
            *terminal = Some(source.clone());
        }
        let outcome = match self.edit_locked(intent, None, Some(&preview.1), None).await {
            Err(error) if is_unconfirmed_edit(&error) => {
                // Keep this separate from a write receipt: pending input still requires
                // the normal confirmation path.
                if self
                    .verify_split_placement(&operation_id, &predicted_pane)
                    .await
                {
                    return Err(LayoutClientError::SplitPlacementVerified);
                }
                return Err(error);
            }
            result => result?,
        };
        if matches!(outcome, LayoutEditResult::Settled { obsolete: true, .. }) {
            return Err(split_target_changed());
        }
        Ok(Some(outcome))
    }

    async fn verify_split_placement(
        &self,
        operation_id: &LayoutIntentId,
        pane_id: &PaneId,
    ) -> bool {
        let Ok(mut read) = self
            .inner
            .transport
            .read_create_placement(&self.inner.core_id, operation_id)
            .await
        else {
            return false;
        };
        let verified = read.verified_create_placement.take().filter(|proof| {
            proof.operation_id == *operation_id
                && proof.pane_id == *pane_id
                && read
                    .document
                    .model
                    .locate_pane(pane_id)
                    .and_then(|(_, _, pane)| pane.terminal_id())
                    == Some(&proof.terminal_id)
        });
        let scene = self.apply_layout_read(read);
        verified.is_some_and(|proof| {
            scene
                .model
                .locate_pane(pane_id)
                .and_then(|(_, _, pane)| pane.terminal_id())
                == Some(&proof.terminal_id)
        })
    }

    /// Starts an agent preset terminal from the Create menu (`DP-063`).
    pub async fn create_agent_tab(
        &self,
        space_id: Option<SpaceId>,
        preset: AgentPreset,
        prompt: String,
        name: Option<String>,
    ) -> Result<LayoutEditResult, LayoutClientError> {
        let placement = match space_id.or_else(|| self.snapshot().active_space_id) {
            // The host uses the folder of the Space when this terminal is not in it.
            Some(space_id) => CreateTerminalPlacement::TabCurrentDirectory {
                space_id,
                terminal: self.active_copy_terminal_id(),
            },
            None => CreateTerminalPlacement::Space {
                name: None,
                folder: None,
            },
        };
        self.edit_cas(LayoutIntent::CreateTerminal {
            id: new_intent_id(),
            placement,
            run: TerminalLaunch::AgentPreset { preset, prompt },
            worktree: None,
            new_worktree: None,
            name: name.or_else(|| Some(preset.label().to_owned())),
        })
        .await
    }

    /// Places an existing `terminal` into a split next to `pane_id`.
    pub async fn split_existing_terminal(
        &self,
        target: (SpaceId, TabId, PaneId),
        terminal: TerminalId,
        direction: SplitDirection,
        title: Option<String>,
        on_queued: impl FnOnce(&PaneId),
    ) -> Result<LayoutEditResult, LayoutClientError> {
        let _serial;
        let (space_id, tab_id, pane_id) = target;
        let (intent, preview) = {
            let mut state = self
                .inner
                .state
                .write()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let intent = LayoutIntent::SplitPane {
                id: new_intent_id(),
                space_id,
                tab_id,
                pane_id,
                terminal,
                direction,
                title,
            };
            let (preview, _) = self.preview_split(&mut state, &intent, on_queued)?;
            (intent, preview)
        };
        _serial = self.inner.edit_lock.lock().await;
        let outcome = self
            .edit_locked(intent, None, Some(&preview.1), None)
            .await?;
        if matches!(outcome, LayoutEditResult::Settled { obsolete: true, .. }) {
            return Err(split_target_changed());
        }
        Ok(outcome)
    }

    /// Opens the file at an absolute `path` beside the pane `target` names, or focuses the pane of
    /// that Tab that already shows it (Decision 0081).
    pub async fn open_file_pane(
        &self,
        target: (SpaceId, TabId, PaneId),
        path: String,
        direction: SplitDirection,
    ) -> Result<LayoutEditResult, LayoutClientError> {
        let (space_id, tab_id, pane_id) = target;
        let outcome = self
            .edit_cas(LayoutIntent::OpenFilePane {
                id: new_intent_id(),
                space_id,
                tab_id,
                pane_id,
                path,
                direction,
            })
            .await?;
        if matches!(outcome, LayoutEditResult::Settled { obsolete: true, .. }) {
            return Err(split_target_changed());
        }
        Ok(outcome)
    }
}
fn is_unconfirmed_edit(error: &LayoutClientError) -> bool {
    matches!(error, LayoutClientError::Transport(_))
        || matches!(error, LayoutClientError::Domain { code, .. } if code == "outcome_unknown")
}

pub(super) fn split_target_changed() -> LayoutClientError {
    LayoutClientError::Rejected {
        code: String::from("split_target_changed"),
    }
}
