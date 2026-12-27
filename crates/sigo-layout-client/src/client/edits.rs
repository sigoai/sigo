//! Serialize layout writes and settle each CAS attempt exactly once.

use super::creation::split_target_changed;
use super::pending::PendingPaneEditGuard;
use super::{ClientState, LayoutClient, new_intent_id};
use crate::types::{LayoutClientError, LayoutEditResult};
use sigo_layout_machine::LayoutIntent;
use sigo_layout_machine::pending::{EditFocus, FocusTarget, PreviewKey};
use sigo_types::id::PaneId;
use std::sync::atomic::Ordering;

impl LayoutClient {
    /// Applies an edit intent with automatic CAS version retry against concurrent writers.
    pub async fn edit_cas(
        &self,
        intent: LayoutIntent,
    ) -> Result<LayoutEditResult, LayoutClientError> {
        self.edit(intent, None, || true).await
    }

    /// Applies an edit only to the document from which the user started the gesture.
    pub async fn edit_at_version(
        &self,
        version: u64,
        intent: LayoutIntent,
    ) -> Result<LayoutEditResult, LayoutClientError> {
        self.edit(intent, Some(version), || true).await
    }

    /// Checks the ownership of an automatic shell collapse at the serialized write boundary.
    pub async fn collapse_finished_shell_if(
        &self,
        intent: LayoutIntent,
        before_dispatch: impl FnOnce() -> bool,
    ) -> Result<LayoutEditResult, LayoutClientError> {
        if !matches!(intent, LayoutIntent::CollapseFinishedShell { .. }) {
            return Ok(self.obsolete_edit());
        }
        self.edit(intent, None, before_dispatch).await
    }

    async fn edit(
        &self,
        intent: LayoutIntent,
        version: Option<u64>,
        before_dispatch: impl FnOnce() -> bool,
    ) -> Result<LayoutEditResult, LayoutClientError> {
        let focus_revision = self.edit_focus();
        let _serial;
        let preview = if matches!(intent, LayoutIntent::CollapseFinishedShell { .. }) {
            let Some(preview) = self.preview_close(&intent) else {
                return Ok(self.obsolete_edit());
            };
            Some(preview)
        } else {
            None
        };
        _serial = self.inner.edit_lock.lock().await;
        let preview_key = preview.as_ref().map(|preview| &preview.1);
        if self.inner.shutdown.is_cancelled() {
            return Err(LayoutClientError::Closed);
        }
        if self.version_for_edit(preview_key).is_none() || !before_dispatch() {
            return Ok(self.obsolete_edit());
        }
        self.edit_locked(intent, version, preview_key, Some(focus_revision))
            .await
    }

    pub(super) fn edit_focus(&self) -> EditFocus {
        self.inner
            .state
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .pending
            .focus()
    }

    pub(super) async fn edit_locked(
        &self,
        intent: LayoutIntent,
        version: Option<u64>,
        preview_key: Option<&PreviewKey>,
        focus_revision: Option<EditFocus>,
    ) -> Result<LayoutEditResult, LayoutClientError> {
        if self.inner.shutdown.is_cancelled() {
            return Err(LayoutClientError::Closed);
        }
        let max_attempts = if version.is_some() {
            1
        } else {
            self.inner.config.max_cas_retries.max(1)
        };
        let mut last_version = self.current_version();

        for _attempt in 0..max_attempts {
            let Some(expected_version) = self.version_for_edit(preview_key) else {
                return Ok(self.obsolete_edit());
            };
            if version.is_some_and(|version| version != expected_version) {
                return Err(LayoutClientError::ConflictExhausted {
                    attempts: 0,
                    latest_version: expected_version,
                });
            }
            let outcome = self
                .inner
                .transport
                .edit_layout(&self.inner.core_id, expected_version, intent.clone())
                .await?;
            match outcome {
                LayoutEditResult::Settled {
                    ref document,
                    obsolete,
                    ref created_tab_id,
                    ref created_pane_id,
                    ref focused_pane_id,
                    ref restored,
                    ..
                } => {
                    if !obsolete {
                        self.inner.edit_write_count.fetch_add(1, Ordering::Relaxed);
                    }
                    let mut guard = self
                        .inner
                        .state
                        .write()
                        .unwrap_or_else(std::sync::PoisonError::into_inner);
                    let target = if obsolete
                        || matches!(
                            intent,
                            LayoutIntent::ClosePane { .. }
                                | LayoutIntent::CollapseFinishedShell { .. }
                                | LayoutIntent::CloseTab { .. }
                        ) {
                        None
                    } else if let Some(place) = restored {
                        Some(FocusTarget::Restored {
                            space: &place.space_id,
                            tab: &place.tab_id,
                            fallback: &place.pane_id,
                            previous: match &intent {
                                LayoutIntent::RestoreClosed { entry } => {
                                    entry.focused_pane_id.as_ref()
                                }
                                _ => None,
                            },
                        })
                    } else if let Some(pane) = focused_pane_id.as_ref().or(created_pane_id.as_ref())
                    {
                        Some(FocusTarget::Pane(pane))
                    } else {
                        created_tab_id.as_ref().map(FocusTarget::Tab)
                    };
                    let state = &mut *guard;
                    if obsolete {
                        if let Some(key) = preview_key {
                            state.pending.cancel(key);
                        }
                        if document.version >= state.machine.document().version {
                            state.machine.apply_document(document.clone());
                        }
                    } else {
                        state.pending.reconcile(
                            &mut state.machine,
                            document,
                            preview_key,
                            focus_revision.unwrap_or(EditFocus::Preserve),
                            target,
                        );
                    }
                    let _ = self.publish_locked(&guard);
                    return Ok(outcome);
                }
                LayoutEditResult::Conflict { latest } => {
                    last_version = latest.version;
                    let mut guard = self
                        .inner
                        .state
                        .write()
                        .unwrap_or_else(std::sync::PoisonError::into_inner);
                    if latest.version >= guard.machine.document().version {
                        guard.machine.apply_document(latest);
                        let _ = self.publish_locked(&guard);
                    }
                }
                LayoutEditResult::Rejected { code } => {
                    return Err(LayoutClientError::Rejected { code });
                }
            }
        }

        Err(LayoutClientError::ConflictExhausted {
            attempts: max_attempts,
            latest_version: last_version,
        })
    }

    fn current_version(&self) -> u64 {
        self.inner
            .state
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .machine
            .document()
            .version
    }

    pub(super) fn preview_close(&self, intent: &LayoutIntent) -> Option<PendingPaneEditGuard<'_>> {
        let mut state = self
            .inner
            .state
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let state = &mut *state;
        let key = state
            .pending
            .preview_close(&state.machine, intent, new_intent_id())?;
        self.publish_locked(state);
        Some(PendingPaneEditGuard(self, key))
    }

    pub(super) fn preview_split(
        &self,
        state: &mut ClientState,
        intent: &LayoutIntent,
        on_queued: impl FnOnce(&PaneId),
    ) -> Result<(PendingPaneEditGuard<'_>, PaneId), LayoutClientError> {
        let key = state
            .pending
            .preview(&state.machine, intent)
            .ok_or_else(split_target_changed)?;
        let PreviewKey::Split(predicted) = &key else {
            return Err(split_target_changed());
        };
        on_queued(predicted);
        self.publish_locked(state);
        Ok((PendingPaneEditGuard(self, key.clone()), predicted.clone()))
    }

    fn version_for_edit(&self, preview_key: Option<&PreviewKey>) -> Option<u64> {
        let state = self
            .inner
            .state
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if preview_key.is_some_and(|key| !state.pending.can_dispatch(key, state.machine.model())) {
            return None;
        }
        Some(state.machine.document().version)
    }

    pub(super) fn obsolete_edit(&self) -> LayoutEditResult {
        let state = self
            .inner
            .state
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        LayoutEditResult::Settled {
            document: state.machine.document().clone(),
            obsolete: true,
            created_tab_id: None,
            created_pane_id: None,
            focused_pane_id: None,
            release_failures: Vec::new(),
            restored: None,
            needs_confirmation: false,
        }
    }
}
