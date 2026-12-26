//! Optimistic pane edits against a confirmed layout. Transport, write serialization and
//! the lifetime of a request belong to the client. This model never issues a write.

use alloc::collections::BTreeSet;
use alloc::vec::Vec;

use sigo_types::id::{GroupId, LayoutIntentId, PaneId, SpaceId, TabId, TerminalId};

use crate::edit::{CreateTerminalPlacement, LayoutIntent, preview_close, preview_split};
use crate::model::{
    LayoutModel, PaneContent, PaneNode, SplitDirection, VersionedLayoutDocument, layout_ids,
};
use crate::scene::WorkbenchSceneMachine;

#[cfg(test)]
mod tests;

/// A close can be retried on a reused pane ID. Its request ID must be distinct.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum PreviewKey {
    Split(PaneId),
    Close(LayoutIntentId),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EditFocus {
    Preserve,
    IfUnchanged(u64),
}

#[derive(Default)]
pub struct PendingEdits {
    queue: Vec<PendingEdit>,
    selection: u64,
}

struct PendingEdit {
    action: PendingAction,
    space: SpaceId,
    tab: TabId,
    pane: PaneId,
    source: Source,
    focus: EditFocus,
}

enum PendingAction {
    Split {
        predicted: PaneId,
        group: GroupId,
        direction: SplitDirection,
    },
    Close(LayoutIntentId),
}

enum Source {
    Confirmed(PaneContent),
    /// This source exists only after its predecessor has received a write receipt.
    Waiting,
}

impl PendingEdit {
    fn is(&self, key: &PreviewKey) -> bool {
        match (&self.action, key) {
            (PendingAction::Split { predicted, .. }, PreviewKey::Split(id)) => predicted == id,
            (PendingAction::Close(request), PreviewKey::Close(id)) => request == id,
            _ => false,
        }
    }

    fn target<'a>(&self, model: &'a LayoutModel) -> Option<&'a PaneNode> {
        model
            .tab(&self.space, &self.tab)?
            .root
            .find_pane(&self.pane)
    }

    fn matches(&self, model: &LayoutModel) -> bool {
        self.target(model).is_some_and(|pane| match &self.source {
            Source::Confirmed(content) => *content == pane.content,
            Source::Waiting => matches!(pane.content, PaneContent::Empty),
        })
    }
}

#[derive(Clone, Copy)]
pub enum FocusTarget<'a> {
    Pane(&'a PaneId),
    Tab(&'a TabId),
    Restored {
        space: &'a SpaceId,
        tab: &'a TabId,
        fallback: &'a PaneId,
        previous: Option<&'a PaneId>,
    },
}

pub struct PaneProjection {
    pub scene: WorkbenchSceneMachine,
    pub waiting: Vec<PaneId>,
    pub closing: Vec<PaneId>,
}

impl PendingEdits {
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.queue.is_empty()
    }

    #[must_use]
    pub fn focus(&self) -> EditFocus {
        EditFocus::IfUnchanged(self.selection)
    }

    pub fn selection_changed(&mut self) {
        self.selection = self.selection.wrapping_add(1);
    }

    pub fn focus_waiting(&mut self, pane: &PaneId) {
        if let Some(edit) = self.queue.iter_mut().find(|edit| {
            matches!(&edit.action, PendingAction::Split { predicted, .. } if predicted == pane)
        }) {
            self.selection = self.selection.wrapping_add(1);
            edit.focus = EditFocus::IfUnchanged(self.selection);
        }
    }

    /// Pin the original terminal, or a particular queued split, before taking the writer lock.
    pub fn preview(
        &mut self,
        confirmed: &WorkbenchSceneMachine,
        intent: &LayoutIntent,
    ) -> Option<PreviewKey> {
        let (id, space, tab, pane, direction, source_terminal) = match intent {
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
            } => (
                id,
                space_id,
                tab_id,
                pane_id,
                *direction,
                Some(terminal.as_ref()),
            ),
            LayoutIntent::SplitPane {
                id,
                space_id,
                tab_id,
                pane_id,
                direction,
                ..
            } => (id, space_id, tab_id, pane_id, *direction, None),
            _ => return None,
        };
        let ids = layout_ids(id)?;
        let predicted = ids.pane_id;
        let key = PreviewKey::Split(predicted.clone());
        if self.queue.iter().any(|edit| edit.is(&key))
            || confirmed.model().locate_pane(&predicted).is_some()
        {
            return None;
        }
        let source = match source_terminal {
            Some(None) if self.queue.iter().any(|edit| {
                matches!(&edit.action, PendingAction::Split { predicted, .. } if predicted == pane)
                    && edit.space == *space && edit.tab == *tab
            }) => Source::Waiting,
            Some(None) => return None,
            expected => {
                let target = confirmed.model().tab(space, tab)?.root.find_pane(pane)?;
                if expected.is_some_and(|id| id != target.terminal_id()) {
                    return None;
                }
                Source::Confirmed(target.content.clone())
            }
        };
        self.queue.push(PendingEdit {
            action: PendingAction::Split {
                predicted,
                group: ids.group_id,
                direction,
            },
            space: space.clone(),
            tab: tab.clone(),
            pane: pane.clone(),
            source,
            focus: self.focus(),
        });
        Some(key)
    }

    pub fn preview_close(
        &mut self,
        confirmed: &WorkbenchSceneMachine,
        intent: &LayoutIntent,
        request: LayoutIntentId,
    ) -> Option<PreviewKey> {
        let (LayoutIntent::ClosePane {
            space_id: space,
            tab_id: tab,
            pane_id: pane,
            ..
        }
        | LayoutIntent::CollapseFinishedShell {
            space_id: space,
            tab_id: tab,
            pane_id: pane,
            ..
        }) = intent
        else {
            return None;
        };
        let target = confirmed.model().tab(space, tab)?.root.find_pane(pane)?;
        if matches!(intent, LayoutIntent::CollapseFinishedShell { terminal, .. }
            if target.terminal_id() != Some(terminal))
            || self.queue.iter().any(|edit| {
                matches!(edit.action, PendingAction::Close(_))
                    && edit.space == *space
                    && edit.tab == *tab
                    && edit.pane == *pane
                    && edit.matches(confirmed.model())
            })
        {
            return None;
        }
        let key = PreviewKey::Close(request.clone());
        self.queue.push(PendingEdit {
            action: PendingAction::Close(request),
            space: space.clone(),
            tab: tab.clone(),
            pane: pane.clone(),
            source: Source::Confirmed(target.content.clone()),
            focus: EditFocus::Preserve,
        });
        Some(key)
    }

    /// Recheck the binding before every CAS attempt, including after a conflict.
    #[must_use]
    pub fn can_dispatch(&self, key: &PreviewKey, model: &LayoutModel) -> bool {
        self.queue.iter().any(|edit| {
            edit.is(key) && matches!(edit.source, Source::Confirmed(_)) && edit.matches(model)
        })
    }

    #[must_use]
    pub fn source_terminal<'a>(
        &self,
        key: &PreviewKey,
        model: &'a LayoutModel,
    ) -> Option<&'a TerminalId> {
        let edit = self.queue.iter().find(|edit| edit.is(key))?;
        if !matches!(edit.source, Source::Confirmed(_)) || !edit.matches(model) {
            return None;
        }
        edit.target(model)?.terminal_id()
    }

    /// A rejected or dropped split invalidates only its descendants, in submission order.
    pub fn cancel(&mut self, key: &PreviewKey) -> bool {
        let previous = self.queue.len();
        let mut removed = BTreeSet::new();
        self.queue.retain(|edit| {
            let rejected = edit.is(key)
                || matches!(edit.source, Source::Waiting) && removed.contains(&edit.pane);
            if rejected && let PendingAction::Split { predicted, .. } = &edit.action {
                removed.insert(predicted.clone());
            }
            !rejected
        });
        previous != self.queue.len()
    }

    /// Bind dependents to the terminal in this receipt, even when a newer watch frame
    /// has already reused the same pane ID. A missing receipt can never authorize a write.
    fn settle(&mut self, key: &PreviewKey, receipt: &VersionedLayoutDocument) -> Option<EditFocus> {
        let index = self.queue.iter().position(|edit| edit.is(key))?;
        if let PreviewKey::Split(id) = key
            && receipt
                .model
                .locate_pane(id)
                .and_then(|(_, _, pane)| pane.terminal_id())
                .is_none()
        {
            self.cancel(key);
            return None;
        }
        let edit = self.queue.remove(index);
        if let PreviewKey::Split(id) = key {
            for dependent in &mut self.queue {
                if dependent.pane == *id
                    && matches!(dependent.source, Source::Waiting)
                    && let Some(target) = dependent.target(&receipt.model)
                    && target.terminal_id().is_some()
                {
                    dependent.source = Source::Confirmed(target.content.clone());
                }
            }
        }
        Some(edit.focus)
    }

    /// A receipt may arrive after a newer watch frame. Settle the request exactly once,
    /// but apply its document and focus only while they are still current.
    pub fn reconcile(
        &mut self,
        scene: &mut WorkbenchSceneMachine,
        receipt: &VersionedLayoutDocument,
        preview: Option<&PreviewKey>,
        submitted: EditFocus,
        target: Option<FocusTarget<'_>>,
    ) {
        let focus = preview.map_or(submitted, |key| {
            self.settle(key, receipt).unwrap_or(EditFocus::Preserve)
        });
        if receipt.version < scene.document().version {
            return;
        }
        scene.apply_document(receipt.clone());
        if focus != self.focus() {
            return;
        }
        match target {
            Some(FocusTarget::Pane(id)) => {
                if scene.focus_pane(id) && matches!(preview, Some(PreviewKey::Split(_))) {
                    scene.clear_pane_zoom();
                }
            }
            Some(FocusTarget::Tab(id)) => {
                if let Some(space) = scene.active_space_id().cloned() {
                    scene.select_tab(&space, id);
                }
            }
            Some(FocusTarget::Restored {
                space,
                tab,
                fallback,
                previous,
            }) => {
                let pane = previous.filter(|id| {
                    scene
                        .model()
                        .tab(space, tab)
                        .and_then(|tab| tab.root.find_pane(id))
                        .is_some()
                });
                scene.focus_pane(pane.unwrap_or(fallback));
            }
            None => {}
        }
    }

    /// Rebuild the display projection from the confirmed document, never from a prior preview.
    #[must_use]
    pub fn project(&self, confirmed: &WorkbenchSceneMachine) -> Option<PaneProjection> {
        if self.queue.is_empty() {
            return None;
        }
        let mut scene = confirmed.clone();
        let mut waiting = Vec::new();
        let mut closing = Vec::new();
        for edit in &self.queue {
            if !edit.matches(scene.model())
                || matches!(edit.source, Source::Waiting) && !waiting.contains(&edit.pane)
            {
                continue;
            }
            let document = scene.document();
            let Some(mut raw) = document.raw.clone() else {
                break;
            };
            let changed = match &edit.action {
                PendingAction::Split {
                    predicted,
                    group,
                    direction,
                } if document.model.locate_pane(predicted).is_none() => preview_split(
                    &mut raw,
                    &edit.space,
                    &edit.tab,
                    &edit.pane,
                    predicted,
                    group,
                    *direction,
                ),
                PendingAction::Close(_) => {
                    preview_close(&mut raw, &edit.space, &edit.tab, &edit.pane)
                }
                PendingAction::Split { .. } => false,
            };
            if !changed {
                continue;
            }
            let Ok(next) = VersionedLayoutDocument::from_value(document.version, Some(raw)) else {
                continue;
            };
            scene.apply_document(next);
            match &edit.action {
                PendingAction::Split { predicted, .. } => {
                    if edit.focus == self.focus() {
                        scene.focus_pane(predicted);
                        scene.clear_pane_zoom();
                    }
                    waiting.push(predicted.clone());
                }
                PendingAction::Close(_) => closing.push(edit.pane.clone()),
            }
        }
        Some(PaneProjection {
            scene,
            waiting,
            closing,
        })
    }
}
