//! Rename, move and transfer panes and tabs.

use super::{LayoutClient, new_intent_id};
use crate::types::{LayoutClientError, LayoutEditResult};
use sigo_layout_machine::pending::EditFocus;
use sigo_layout_machine::{
    CloseDisposition, LayoutIntent, LayoutModel, MovePaneTarget, PaneSource, PaneTransfer,
    PaneTransferError, plan_pane_to_new_tab, plan_pane_to_tab,
};
use sigo_types::id::{LayoutIntentId, PaneId, SpaceId, TabId, TerminalId};

impl LayoutClient {
    pub async fn rename_space_or_tab(
        &self,
        space_id: SpaceId,
        tab_id: Option<TabId>,
        name: String,
    ) -> Result<LayoutEditResult, LayoutClientError> {
        self.edit_cas(LayoutIntent::Rename {
            space_id,
            tab_id,
            name,
        })
        .await
    }

    /// Renames a Pane without mutating the native window title (`DP-059`).
    pub async fn rename_pane(
        &self,
        space_id: SpaceId,
        tab_id: TabId,
        pane_id: PaneId,
        name: String,
    ) -> Result<LayoutEditResult, LayoutClientError> {
        self.edit_cas(LayoutIntent::RenamePane {
            space_id,
            tab_id,
            pane_id,
            name,
        })
        .await
    }

    /// Names a terminal wherever it is shown: its tab when it is alone there, else its pane. An
    /// empty name lets it follow its program again. Nothing else comes to the front.
    pub async fn rename_terminal(
        &self,
        terminal_id: &TerminalId,
        name: String,
    ) -> Result<(), LayoutClientError> {
        let place = self.with_current_view(|view| {
            let (space, tab, pane) = view.model.locate_terminal(terminal_id)?;
            let alone = tab.panes().len() == 1;
            let ids = (space.id.clone(), tab.id.clone(), pane.id.clone());
            Some((ids, alone, pane.title.is_some()))
        });
        let Some(((space_id, tab_id, pane_id), alone, titled)) = place else {
            return Err(LayoutClientError::Domain {
                code: String::from("terminal_not_found"),
                message: String::from("This terminal is in no tab."),
            });
        };
        let rename_pane = |name: String| LayoutIntent::RenamePane {
            space_id: space_id.clone(),
            tab_id: tab_id.clone(),
            pane_id: pane_id.clone(),
            name,
        };
        let mut edits = Vec::with_capacity(2);
        if alone {
            // A name from when it was in a split would hide the new one.
            edits.extend(titled.then(|| rename_pane(String::new())));
            edits.push(LayoutIntent::Rename {
                space_id: space_id.clone(),
                tab_id: Some(tab_id.clone()),
                name,
            });
        } else {
            edits.push(rename_pane(name));
        }
        let _serial = self.inner.edit_lock.lock().await;
        for edit in edits {
            self.edit_locked(edit, None, None, Some(EditFocus::Preserve))
                .await?;
        }
        Ok(())
    }

    /// Ends a program through the panes that show it, so its place goes with it. Returns `false`
    /// when no tab shows it.
    pub async fn end_terminal(&self, terminal_id: &TerminalId) -> Result<bool, LayoutClientError> {
        let places: Vec<(SpaceId, TabId, PaneId)> = self.with_current_view(|view| {
            let tabs = view
                .model
                .spaces
                .iter()
                .flat_map(|space| space.tabs.iter().map(move |tab| (space, tab)));
            tabs.flat_map(|(space, tab)| {
                tab.panes()
                    .into_iter()
                    .filter(|pane| pane.terminal_id() == Some(terminal_id))
                    .map(|pane| (space.id.clone(), tab.id.clone(), pane.id.clone()))
                    .collect::<Vec<_>>()
            })
            .collect()
        });
        let placed = !places.is_empty();
        for (space_id, tab_id, pane_id) in places {
            match self
                .close_pane(space_id, tab_id, pane_id, CloseDisposition::End)
                .await?
            {
                LayoutEditResult::Settled {
                    release_failures, ..
                } if release_failures.is_empty() => {}
                _ => {
                    return Err(LayoutClientError::Domain {
                        code: String::from("outcome_unknown"),
                        message: String::from("The program did not end."),
                    });
                }
            }
        }
        Ok(placed)
    }

    /// Reorders a Tab inside a Space.
    pub async fn move_tab(
        &self,
        space_id: SpaceId,
        tab_id: TabId,
        index: usize,
    ) -> Result<LayoutEditResult, LayoutClientError> {
        self.edit_cas(LayoutIntent::MoveTab {
            space_id,
            tab_id,
            index,
        })
        .await
    }

    /// Moves or swaps a pane inside a Tab.
    pub async fn move_pane(
        &self,
        space_id: SpaceId,
        tab_id: TabId,
        pane_id: PaneId,
        target: MovePaneTarget,
    ) -> Result<LayoutEditResult, LayoutClientError> {
        self.edit_cas(LayoutIntent::MovePane {
            id: Some(new_intent_id()),
            space_id,
            tab_id,
            pane_id,
            target,
        })
        .await
    }

    /// Moves a pane into another existing Tab inside the same Space without terminating its
    /// terminal process or recording an undo-close toast (SIGO-1110).
    pub async fn move_pane_to_tab(
        &self,
        space_id: SpaceId,
        source_tab_id: TabId,
        pane_id: PaneId,
        target_tab_id: TabId,
    ) -> Result<LayoutEditResult, LayoutClientError> {
        let source = PaneSource {
            space_id: &space_id,
            tab_id: &source_tab_id,
            pane_id: &pane_id,
        };
        self.transfer_pane(&space_id, |model, id| {
            plan_pane_to_tab(model, source, &target_tab_id, id)
        })
        .await
    }

    /// Detaches a pane from a multi-pane Tab into a new Tab in the same Space without terminating
    /// its terminal process or recording an undo-close toast (SIGO-1110).
    pub async fn detach_pane_to_new_tab(
        &self,
        space_id: SpaceId,
        source_tab_id: TabId,
        pane_id: PaneId,
    ) -> Result<LayoutEditResult, LayoutClientError> {
        let source = PaneSource {
            space_id: &space_id,
            tab_id: &source_tab_id,
            pane_id: &pane_id,
        };
        self.transfer_pane(&space_id, |model, id| {
            plan_pane_to_new_tab(model, source, id)
        })
        .await
    }

    async fn transfer_pane(
        &self,
        space_id: &SpaceId,
        plan: impl FnOnce(&LayoutModel, &LayoutIntentId) -> Result<PaneTransfer, PaneTransferError>,
    ) -> Result<LayoutEditResult, LayoutClientError> {
        let invalid = |message: String| LayoutClientError::Domain {
            code: String::from("invalid_input"),
            message,
        };
        let plan = {
            let guard = self
                .inner
                .state
                .read()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            plan(guard.machine.model(), &new_intent_id())
        }
        .map_err(|err| invalid(err.to_string()))?;
        let mut last = None;
        for (index, intent) in plan.intents.into_iter().enumerate() {
            let outcome = self.edit_cas(intent).await?;
            // The new place is gone, so the pane must not close at the old one.
            if index == 0
                && !matches!(
                    outcome,
                    LayoutEditResult::Settled {
                        obsolete: false,
                        ..
                    }
                )
            {
                return Err(invalid(PaneTransferError::UnknownTarget.to_string()));
            }
            last = Some(outcome);
        }
        self.select_tab(space_id, &plan.tab_id);
        last.ok_or_else(|| invalid(PaneTransferError::UnknownPane.to_string()))
    }
}
