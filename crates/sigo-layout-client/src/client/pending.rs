//! Render pending pane changes against the latest confirmed layout.
use herdr_client::layout as core_layout;
use sigo_layout_machine::{
    CreateTerminalPlacement, LayoutIntent, LayoutModel, SplitDirection, VersionedLayoutDocument,
    WorkbenchSceneMachine,
};
use sigo_types::id::{PaneId, SpaceId, TabId};

use super::{ClientState, PendingPaneEdit, PreviewKey};

impl PendingPaneEdit {
    pub(super) fn matches_target(&self, model: &LayoutModel) -> bool {
        self.target_binding.as_ref().is_none_or(|binding| {
            bound_target(&self.intent).is_some_and(|(space_id, tab_id, pane_id)| {
                model
                    .tab(space_id, tab_id)
                    .and_then(|tab| tab.root.find_pane(pane_id))
                    .is_some_and(|pane| &pane.content == binding)
            })
        })
    }
}

pub(super) fn bound_target(intent: &LayoutIntent) -> Option<(&SpaceId, &TabId, &PaneId)> {
    match intent {
        LayoutIntent::ClosePane {
            space_id,
            tab_id,
            pane_id,
            ..
        }
        | LayoutIntent::CollapseFinishedShell {
            space_id,
            tab_id,
            pane_id,
            ..
        }
        | LayoutIntent::SplitPane {
            space_id,
            tab_id,
            pane_id,
            ..
        } => Some((space_id, tab_id, pane_id)),
        _ => None,
    }
}

pub(super) fn is_close(intent: &LayoutIntent) -> bool {
    matches!(
        intent,
        LayoutIntent::ClosePane { .. } | LayoutIntent::CollapseFinishedShell { .. }
    )
}

pub(super) fn project_pending_pane_edits(
    state: &ClientState,
) -> (Option<WorkbenchSceneMachine>, Vec<PaneId>, Vec<PaneId>) {
    if state.pending_pane_edits.is_empty() {
        return (None, Vec::new(), Vec::new());
    }
    let mut projected = state.machine.clone();
    let mut waiting = Vec::new();
    let mut closing = Vec::new();
    for pending in &state.pending_pane_edits {
        if !pending.matches_target(projected.model()) {
            continue;
        }
        let document = projected.document();
        let Some(raw) = document.raw.as_ref() else {
            break;
        };
        let follow_focus = pending.focus_revision == state.focus_revision;
        let split = match &pending.intent {
            LayoutIntent::CreateTerminal {
                id,
                placement:
                    CreateTerminalPlacement::SplitCurrentDirectory {
                        space_id,
                        tab_id,
                        pane_id,
                        direction,
                        terminal,
                    },
                ..
            } => Some((id, space_id, tab_id, pane_id, direction, terminal.as_ref())),
            LayoutIntent::SplitPane {
                id,
                space_id,
                tab_id,
                pane_id,
                direction,
                ..
            } => Some((id, space_id, tab_id, pane_id, direction, None)),
            _ => None,
        };
        if let Some((id, space_id, tab_id, pane_id, direction, terminal)) = split
            && let PreviewKey::Split(key) = &pending.key
        {
            if document.model.locate_pane(key).is_some() {
                continue;
            }
            let placement = core_layout::CreateTerminalPlacement::SplitCurrentDirectory {
                space_id: space_id.clone(),
                tab_id: tab_id.clone(),
                pane_id: pane_id.clone(),
                direction: match direction {
                    SplitDirection::Right => core_layout::SplitDirection::Right,
                    SplitDirection::Down => core_layout::SplitDirection::Down,
                    SplitDirection::Left => core_layout::SplitDirection::Left,
                    SplitDirection::Up => core_layout::SplitDirection::Up,
                },
                terminal: terminal
                    .or_else(|| {
                        document
                            .model
                            .tab(space_id, tab_id)?
                            .root
                            .find_pane(pane_id)?
                            .terminal_id()
                    })
                    .cloned(),
            };
            if let Some((raw, _)) = core_layout::preview_terminal_split(raw, id, &placement)
                && let Ok(preview) =
                    VersionedLayoutDocument::from_value(document.version, Some(raw))
            {
                projected.apply_document(preview);
            }
            if projected.model().locate_pane(key).is_some() {
                if follow_focus {
                    projected.focus_pane(key);
                    projected.clear_pane_zoom();
                }
                waiting.push(key.clone());
            }
            continue;
        }
        if is_close(&pending.intent)
            && let Some((space_id, tab_id, pane_id)) = bound_target(&pending.intent)
        {
            let result = core_layout::edit_layout_document(
                document.version,
                Some(raw),
                document.version,
                &core_layout::LayoutIntent::ClosePane {
                    space_id: space_id.clone(),
                    tab_id: tab_id.clone(),
                    pane_id: pane_id.clone(),
                    disposition: None,
                },
                None,
            );
            if let Some(raw) = result.after
                && let Ok(preview) =
                    VersionedLayoutDocument::from_value(document.version, Some(raw))
            {
                projected.apply_document(preview);
                closing.push(pane_id.to_owned());
            }
        }
    }
    (Some(projected), waiting, closing)
}
