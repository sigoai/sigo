//! Native-only ownership of committed text while a split is awaiting a terminal stream.

use sigo_types::id::{CoreId, EnvironmentId, OperationId, PaneId, TerminalId};
use std::collections::BTreeMap;
use std::sync::Mutex;

use sigo_terminal_client::{
    MAX_PENDING_TEXT_BYTES, PendingTextSubmission, TerminalAddress, TerminalPane,
};

/// Cancelling a desktop dispatch also ends that dispatch's text admission.
pub(super) struct SplitRegistration<'a> {
    input: &'a Mutex<PendingInput>,
    id: PaneId,
}

impl<'a> SplitRegistration<'a> {
    pub(super) fn new(input: &'a Mutex<PendingInput>, id: &PaneId) -> Self {
        input
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .register(id);
        Self {
            input,
            id: id.to_owned(),
        }
    }

    pub(super) fn confirm(
        &self,
        outcome: &sigo_layout_client::LayoutEditResult,
        core_id: &CoreId,
        environment_id: Option<EnvironmentId>,
    ) {
        if let sigo_layout_client::LayoutEditResult::Settled {
            document,
            created_pane_id: Some(created),
            obsolete: false,
            ..
        } = outcome
            && created == &self.id
            && let Some(terminal_id) = document
                .model
                .locate_pane(created)
                .and_then(|(_, _, pane)| pane.terminal_id())
            && let Some(environment_id) = environment_id
        {
            self.input
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .confirm(
                    &self.id,
                    TerminalAddress {
                        environment_id,
                        core_id: core_id.to_owned(),
                        terminal_id: terminal_id.to_owned(),
                    },
                );
        }
    }
}

impl Drop for SplitRegistration<'_> {
    fn drop(&mut self) {
        let mut input = self
            .input
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if input.is_layout_pending(&self.id) {
            input.fail(&self.id);
        }
    }
}

#[derive(Default)]
pub(super) struct PendingInput {
    splits: BTreeMap<PaneId, SplitInput>,
    recovered: BTreeMap<OperationId, String>,
}

#[derive(Default)]
struct SplitInput {
    destination: Destination,
    text: String,
    /// The terminal of this split was asked to take control.
    attended: bool,
}

#[derive(Default)]
enum Destination {
    #[default]
    Layout,
    Terminal(TerminalAddress),
    Ready(TerminalAddress),
}

impl PendingInput {
    fn register(&mut self, id: &PaneId) {
        self.splits.insert(id.to_owned(), SplitInput::default());
    }

    fn confirm(&mut self, id: &PaneId, address: TerminalAddress) {
        if let Some(split) = self.splits.get_mut(id) {
            split.destination = Destination::Terminal(address);
        }
    }

    pub(super) fn waits(&self, id: &PaneId) -> bool {
        self.splits.get(id).is_some_and(|split| {
            !split.text.is_empty() || !matches!(split.destination, Destination::Ready(_))
        })
    }

    pub(super) fn contains(&self, id: &PaneId) -> bool {
        self.splits.contains_key(id)
    }

    pub(super) fn has_waiters(&self) -> bool {
        self.splits.values().any(|split| {
            !split.text.is_empty() || !matches!(split.destination, Destination::Ready(_))
        })
    }

    pub(super) fn ids(&self) -> Vec<PaneId> {
        self.splits.keys().cloned().collect()
    }

    pub(super) fn is_layout_pending(&self, id: &PaneId) -> bool {
        self.splits
            .get(id)
            .is_some_and(|split| matches!(split.destination, Destination::Layout))
    }

    /// Reconciles the receipt owner before admitting or draining committed text.
    pub(super) fn reconcile_binding(
        &mut self,
        id: &PaneId,
        current: Option<(&EnvironmentId, &CoreId, &TerminalId)>,
    ) -> bool {
        let matches = match self.splits.get(id).map(|split| &split.destination) {
            Some(Destination::Layout) => true,
            Some(Destination::Terminal(address) | Destination::Ready(address)) => {
                current
                    == Some((
                        &address.environment_id,
                        &address.core_id,
                        &address.terminal_id,
                    ))
            }
            None => return false,
        };
        if !matches {
            self.fail(id);
        }
        matches
    }

    pub(super) fn commit(
        &mut self,
        id: &PaneId,
        text: &str,
        pane: Option<&TerminalPane>,
        secure: bool,
    ) {
        // The AppKit caller only forwards commits from text interpretation or an owned IME
        // composition. Reject control characters as well, even when embedded in an IME commit.
        if secure || text.is_empty() || text.chars().any(char::is_control) {
            return;
        }
        let Some(split) = self.splits.get_mut(id) else {
            return;
        };
        if matches!(split.destination, Destination::Ready(_))
            && pane.is_none_or(|pane| {
                !matches!(&split.destination, Destination::Ready(address) if address == pane.address())
            })
        {
            self.recover(text.to_owned());
            return;
        }
        split.text.push_str(text);
        // Typing is attention of its own, also after an earlier request was refused or lost.
        split.attended = false;
        if split.text.len() > MAX_PENDING_TEXT_BYTES {
            let text = std::mem::take(&mut split.text);
            self.recover(text);
            return;
        }
        if let Some(pane) = pane {
            self.drain(id, pane, secure);
        }
    }

    pub(super) fn drain(&mut self, id: &PaneId, pane: &TerminalPane, secure: bool) {
        let Some(split) = self.splits.get_mut(id) else {
            return;
        };
        match &split.destination {
            Destination::Layout => return,
            Destination::Terminal(address) | Destination::Ready(address)
                if address != pane.address() =>
            {
                return;
            }
            Destination::Ready(_) if split.text.is_empty() => return,
            _ => {}
        }
        match pane.submit_pending_text(&split.text, secure) {
            // The user made this split, so its terminal takes control even when they already turned
            // to another pane; the text waits for that.
            PendingTextSubmission::NotReady => {
                if !std::mem::replace(&mut split.attended, true) {
                    pane.request_take();
                }
            }
            PendingTextSubmission::Submitted => {
                split.text.clear();
                split.destination = Destination::Ready(pane.address().clone());
            }
            PendingTextSubmission::Secure => {
                split.destination = Destination::Ready(pane.address().clone());
                let text = std::mem::take(&mut split.text);
                self.recover(text);
            }
            PendingTextSubmission::Disconnected => self.fail(id),
        }
    }

    pub(super) fn fail(&mut self, id: &PaneId) {
        if let Some(split) = self.splits.remove(id) {
            self.recover(split.text);
        }
    }

    pub(super) fn recovery_ids(&self) -> Vec<OperationId> {
        self.recovered.keys().cloned().collect()
    }

    pub(super) fn recovery_text(&self, id: &OperationId) -> Option<String> {
        self.recovered.get(id).cloned()
    }

    pub(super) fn discard(&mut self, id: &OperationId) {
        self.recovered.remove(id);
    }

    fn recover(&mut self, text: String) {
        if !text.is_empty()
            && let Ok(id) = uuid::Uuid::new_v4().to_string().parse()
        {
            self.recovered.insert(id, text);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_confirmed_but_unready_split_only_admits_text_for_its_receipt_binding() {
        let mut input = PendingInput::default();
        let split = &PaneId::from_static("split");
        let env = &EnvironmentId::from_static("env");
        let core = &CoreId::from_static("core");
        input.register(split);
        input.commit(split, "first", None, false);
        input.confirm(
            split,
            TerminalAddress {
                environment_id: env.clone(),
                core_id: core.clone(),
                terminal_id: TerminalId::from_static("original"),
            },
        );
        assert!(input.reconcile_binding(
            split,
            Some((env, core, &TerminalId::from_static("original")))
        ));
        input.commit(split, " second", None, false);
        assert!(input.recovery_ids().is_empty());

        assert!(!input.reconcile_binding(
            split,
            Some((env, core, &TerminalId::from_static("replacement")))
        ));
        input.commit(split, "later", None, false);
        assert!(!input.waits(split));
        let ids = input.recovery_ids();
        assert_eq!(ids.len(), 1);
        assert_eq!(
            input.recovery_text(&ids[0]).as_deref(),
            Some("first second")
        );
    }
}
