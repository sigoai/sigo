//! Close panes and tabs, persist the undo history and restore closed entries.

use super::{CapturedClose, LayoutClient, new_intent_id};
use crate::naming::space_display_name;
use crate::types::{LayoutClientError, LayoutEditResult};
use sigo_layout_machine::pending::EditFocus;
use sigo_layout_machine::{
    CloseDisposition, ClosedEntry, LayoutIntent, WorkbenchSceneMachine, capture_closed_entry,
};
use sigo_types::id::{PaneId, SpaceId, TabId, TerminalId};

impl LayoutClient {
    /// Closes a pane, recording a persisted `ClosedEntry` when `disposition == Keep` (`DP-060`).
    pub async fn close_pane(
        &self,
        space_id: SpaceId,
        tab_id: TabId,
        pane_id: PaneId,
        disposition: CloseDisposition,
    ) -> Result<LayoutEditResult, LayoutClientError> {
        let _serial;
        let intent = LayoutIntent::ClosePane {
            space_id: space_id.clone(),
            tab_id: tab_id.clone(),
            pane_id: pane_id.clone(),
            disposition,
        };
        let preview = if disposition == CloseDisposition::Keep {
            let Some(preview) = self.preview_close(&intent) else {
                return Ok(self.obsolete_edit());
            };
            Some(preview)
        } else {
            None
        };
        _serial = self.inner.edit_lock.lock().await;
        let captured = (disposition == CloseDisposition::Keep)
            .then(|| self.capture_entry(&space_id, &tab_id, Some(&pane_id)))
            .flatten();
        let outcome = self
            .edit_locked(
                intent,
                None,
                preview.as_ref().map(|preview| &preview.1),
                None,
            )
            .await?;
        if let LayoutEditResult::Settled {
            obsolete: false, ..
        } = &outcome
            && let Some(entry) = captured
        {
            self.record_closed_entry(entry);
        }
        Ok(outcome)
    }

    /// Closes a tab, recording a persisted `ClosedEntry` when `disposition == Keep` (`DP-060`).
    pub async fn close_tab(
        &self,
        space_id: SpaceId,
        tab_id: TabId,
        disposition: CloseDisposition,
    ) -> Result<LayoutEditResult, LayoutClientError> {
        let _serial = self.inner.edit_lock.lock().await;
        let captured = if disposition == CloseDisposition::Keep {
            self.capture_entry(&space_id, &tab_id, None)
        } else {
            None
        };
        let outcome = self
            .edit_locked(
                LayoutIntent::CloseTab {
                    space_id,
                    tab_id,
                    disposition,
                },
                None,
                None,
                None,
            )
            .await?;
        if let LayoutEditResult::Settled {
            obsolete: false, ..
        } = &outcome
            && let Some(entry) = captured
        {
            self.record_closed_entry(entry);
        }
        Ok(outcome)
    }

    /// Closes a Space with its programs. `false` when something of it is left.
    pub async fn end_space(&self, space_id: &SpaceId) -> bool {
        let tabs: Vec<TabId> = self.with_current_view(|view| {
            let space = view.model.space(space_id);
            space.map_or_else(Vec::new, |space| {
                space.tabs.iter().map(|tab| tab.id.clone()).collect()
            })
        });
        let mut all_ended = true;
        for tab in tabs {
            let outcome = self
                .close_tab(space_id.to_owned(), tab, CloseDisposition::End)
                .await;
            all_ended &= matches!(
                outcome,
                Ok(LayoutEditResult::Settled { release_failures, .. }) if release_failures.is_empty()
            );
        }
        all_ended
    }

    /// Closes every tab of a Space under one notice, whose undo brings the whole Space back. `is_agent` tells the notice which terminals are agents.
    ///
    /// When a tab does not close, the ones before it stay closed and can be undone.
    pub async fn close_space(
        &self,
        space_id: SpaceId,
        is_agent: impl Fn(&TerminalId) -> bool,
    ) -> Result<(), LayoutClientError> {
        let _serial = self.inner.edit_lock.lock().await;
        let tabs = {
            let guard = self
                .inner
                .state
                .read()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let Some(space) = guard.machine.model().space(&space_id) else {
                return Err(LayoutClientError::Domain {
                    code: String::from("space_not_found"),
                    message: String::from("This Space is no longer open."),
                });
            };
            let mut tabs: Vec<TabId> = space.tabs.iter().map(|tab| tab.id.clone()).collect();
            // The tab in front goes last, so nothing flashes by and an undo starts with it.
            let front = guard.machine.front_tab_in_space(&space_id);
            let front = tabs
                .iter()
                .position(|id| Some(id) == front)
                .unwrap_or_default();
            if front < tabs.len() {
                let front = tabs.remove(front);
                tabs.push(front);
            }
            tabs
        };

        let mut closed = Vec::with_capacity(tabs.len());
        for tab_id in tabs {
            let captured = self.capture_entry(&space_id, &tab_id, None);
            let intent = LayoutIntent::CloseTab {
                space_id: space_id.clone(),
                tab_id,
                disposition: CloseDisposition::Keep,
            };
            match self.edit_locked(intent, None, None, None).await {
                Ok(LayoutEditResult::Settled {
                    obsolete: false, ..
                }) => closed.extend(captured),
                Ok(_) => {}
                Err(error) => {
                    for captured in closed {
                        self.record_closed_entry(captured);
                    }
                    return Err(error);
                }
            }
        }
        if let Some(name) = closed.first().map(|captured| captured.space_name.clone()) {
            let entries = closed.into_iter().map(|captured| captured.entry).collect();
            self.edit_closed_history(|machine| {
                machine.record_closed_space(entries, &name, is_agent);
            });
        }
        Ok(())
    }

    /// Enqueues a rapid pane/tab close into the coalescer (`DP-062`).
    pub fn queue_rapid_close(&self, intent: LayoutIntent) {
        let mut guard = self
            .inner
            .state
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        guard.coalescer.push(intent);
    }

    /// Drains and commits all queued rapid closes in minimal coalesced writes (`DP-062`).
    pub async fn flush_coalesced_closes(&self) -> Result<usize, LayoutClientError> {
        let drained = {
            let mut guard = self
                .inner
                .state
                .write()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let raw = guard.machine.document().raw.clone();
            guard.coalescer.drain_coalesced(raw.as_ref())
        };
        let mut writes = 0usize;
        for intent in drained {
            match intent {
                LayoutIntent::ClosePane {
                    space_id,
                    tab_id,
                    pane_id,
                    disposition,
                } => {
                    let _ = self
                        .close_pane(space_id, tab_id, pane_id, disposition)
                        .await?;
                    writes += 1;
                }
                LayoutIntent::CloseTab {
                    space_id,
                    tab_id,
                    disposition,
                } => {
                    let _ = self.close_tab(space_id, tab_id, disposition).await?;
                    writes += 1;
                }
                other => {
                    let _ = self.edit_cas(other).await?;
                    writes += 1;
                }
            }
        }
        Ok(writes)
    }

    /// Reopens the latest close (`⇧⌘T`, `DP-060`).
    pub async fn reopen_closed(&self) -> Result<Option<LayoutEditResult>, LayoutClientError> {
        let focus_revision = self.edit_focus();
        let _serial = self.inner.edit_lock.lock().await;
        let closed_space = self
            .inner
            .state
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .machine
            .closed_space_len();
        let Some(tabs) = closed_space else {
            let Some((entry, outcome)) = self.restore_last(Some(focus_revision)).await? else {
                return Ok(None);
            };
            if let LayoutEditResult::Settled {
                obsolete,
                ref restored,
                ..
            } = outcome
            {
                let place = restored.as_ref().filter(|_| !obsolete);
                self.edit_closed_history(|machine| {
                    machine.record_restore_outcome(
                        &entry,
                        place.is_some(),
                        place.is_some_and(|place| place.moved),
                        place.map_or(0, |place| place.exited),
                    );
                });
            }
            return Ok(Some(outcome));
        };

        let (mut open, mut ended) = (0, 0);
        let mut first = None;
        // The tab that was in front closed last. Restore it first and keep the others behind it.
        let mut focus = focus_revision;
        for _ in 0..tabs {
            let Some((entry, outcome)) = self.restore_last(Some(focus)).await? else {
                break;
            };
            let total = entry.terminal_count();
            let shown = match &outcome {
                LayoutEditResult::Settled {
                    obsolete: false,
                    restored: Some(place),
                    ..
                } => {
                    focus = EditFocus::Preserve;
                    total.saturating_sub(usize::try_from(place.exited).unwrap_or(usize::MAX))
                }
                _ => 0,
            };
            open += shown;
            ended += total - shown;
            first.get_or_insert(outcome);
        }
        self.edit_closed_history(|machine| machine.record_space_restore_outcome(open, ended));
        Ok(first)
    }

    /// Puts the last closed entry back and takes it off the history once that is settled.
    async fn restore_last(
        &self,
        focus_revision: Option<EditFocus>,
    ) -> Result<Option<(ClosedEntry, LayoutEditResult)>, LayoutClientError> {
        let entry = self
            .inner
            .state
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .machine
            .closed_history()
            .last()
            .cloned();
        let Some(entry) = entry else {
            return Ok(None);
        };
        let outcome = self
            .edit_locked(
                LayoutIntent::RestoreClosed {
                    entry: entry.clone(),
                },
                None,
                None,
                focus_revision,
            )
            .await?;
        if matches!(outcome, LayoutEditResult::Settled { .. }) {
            self.edit_closed_history(|machine| {
                let _ = machine.pop_closed();
            });
        }
        Ok(Some((entry, outcome)))
    }

    fn capture_entry(
        &self,
        space_id: &SpaceId,
        tab_id: &TabId,
        pane_id: Option<&PaneId>,
    ) -> Option<CapturedClose> {
        let guard = self
            .inner
            .state
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let raw = guard.machine.document().raw.as_ref()?;
        let mut entry = capture_closed_entry(
            raw,
            new_intent_id(),
            space_id,
            tab_id,
            pane_id,
            |terminal_id| self.terminal_title(terminal_id),
        )?;
        if entry.is_tab {
            entry.focused_pane_id = guard.machine.focused_pane_in_tab(tab_id).cloned();
        }
        let index = entry.space_index;
        let space = guard.machine.model().spaces.get(index)?;
        Some(CapturedClose {
            space_id: space_id.to_owned(),
            space_name: space_display_name(
                space,
                index,
                &guard.repositories,
                &guard.places,
                guard.home.as_deref(),
            ),
            entry,
        })
    }

    fn record_closed_entry(&self, closed: CapturedClose) {
        self.edit_closed_history(|machine| {
            machine.record_closed(closed.entry);
            if machine.model().space(&closed.space_id).is_none() {
                machine.note_space_closed(&closed.space_name);
            }
        });
    }

    pub(super) fn edit_closed_history(&self, edit: impl FnOnce(&mut WorkbenchSceneMachine)) {
        let entries = {
            let mut guard = self
                .inner
                .state
                .write()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            edit(&mut guard.machine);
            let _ = self.publish_locked(&guard);
            guard.machine.closed_history().to_vec()
        };
        self.inner.history_store.save(&entries);
    }
}
