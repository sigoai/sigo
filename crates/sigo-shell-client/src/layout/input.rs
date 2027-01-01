//! Input ownership while a split is awaiting a terminal stream.

use sigo_environment_client::WindowDemand;
use sigo_layout_client::{LayoutSceneView, LayoutSessions};
use sigo_types::id::{CoreId, EnvironmentId, OperationId, PaneId, TerminalId};
use std::collections::BTreeMap;
use std::sync::{Arc, Mutex, MutexGuard};

use sigo_terminal_client::{
    MAX_PENDING_TEXT_BYTES, PendingTextSubmission, TerminalAddress, TerminalPane,
};

/// Shared by a workbench and its layout. No controller lookup is needed from a paste callback.
pub struct LayoutInput {
    sessions: Arc<LayoutSessions>,
    pending: Mutex<PendingInput>,
    /// Peek and Scratch float over the layout and own their input, whatever pane is selected.
    is_overlay: fn(&PaneId) -> bool,
}

impl LayoutInput {
    pub fn new(window: WindowDemand, is_overlay: fn(&PaneId) -> bool) -> Self {
        Self {
            sessions: Arc::new(LayoutSessions::new(window)),
            pending: Mutex::default(),
            is_overlay,
        }
    }

    pub fn sessions(&self) -> Arc<LayoutSessions> {
        Arc::clone(&self.sessions)
    }

    fn pending(&self) -> MutexGuard<'_, PendingInput> {
        self.pending
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    pub fn start_split(&self, id: &PaneId) -> SplitRegistration<'_> {
        SplitRegistration::new(&self.pending, id)
    }

    pub fn waits(&self, id: &PaneId) -> bool {
        self.pending().waits(id)
    }

    pub fn pending_text_owner(&self, responder: &PaneId) -> Option<PaneId> {
        if (self.is_overlay)(responder) {
            return None;
        }
        let focused = self
            .sessions
            .client()?
            .with_current_view(|view| view.focused_pane_id.clone())?;
        let input = self.pending();
        (input.waits(&focused) || &focused != responder && input.contains(&focused))
            .then_some(focused)
    }

    pub fn blocks(&self, responder: &PaneId) -> bool {
        if (self.is_overlay)(responder) {
            return false;
        }
        self.sessions.client().is_some_and(|client| {
            client.with_current_view(|view| {
                let input = self.pending();
                view.closing_pane_ids.contains(responder)
                    || view.waiting_pane_ids.contains(responder)
                    || input.waits(responder)
                    || view.focused_pane_id.as_ref().is_some_and(|focused| {
                        view.waiting_pane_ids.contains(focused)
                            || input.waits(focused)
                            || focused != responder
                                && (input.has_waiters() || input.contains(focused))
                    })
            })
        })
    }

    pub fn recovery_ids(&self) -> Vec<OperationId> {
        self.pending().recovery_ids()
    }

    pub fn recovery_text(&self, id: &OperationId) -> Option<String> {
        self.pending().recovery_text(id)
    }

    /// A rejected clipboard write must leave the recovery available for another attempt.
    pub fn copy_recovery(&self, id: &OperationId, copy: impl FnOnce(&str) -> bool) -> bool {
        let Some(text) = self.recovery_text(id) else {
            return true;
        };
        if !copy(&text) {
            return false;
        }
        self.discard(id);
        true
    }

    pub fn discard(&self, id: &OperationId) {
        self.pending().discard(id);
    }

    pub fn commit(
        &self,
        view: &LayoutSceneView,
        environment: Option<&EnvironmentId>,
        id: &PaneId,
        text: &str,
        pane: Option<&TerminalPane>,
        secure: bool,
    ) {
        let mut input = self.pending();
        if input.reconcile_binding(id, current_input_binding(view, id, environment)) {
            input.commit(id, text, pane, secure);
        }
    }

    pub fn drain(
        &self,
        view: &LayoutSceneView,
        environment: Option<&EnvironmentId>,
        secure: bool,
        pane: impl Fn(&PaneId) -> Option<Arc<TerminalPane>>,
    ) {
        let mut input = self.pending();
        for id in input.ids() {
            if input.reconcile_binding(&id, current_input_binding(view, &id, environment))
                && let Some(pane) = pane(&id)
            {
                input.drain(&id, &pane, secure);
            }
        }
    }
}

fn current_input_binding<'a>(
    view: &'a LayoutSceneView,
    pane_id: &PaneId,
    environment_id: Option<&'a EnvironmentId>,
) -> Option<(&'a EnvironmentId, &'a CoreId, &'a TerminalId)> {
    Some((
        environment_id?,
        &view.core_id,
        view.model.locate_pane(pane_id)?.2.terminal_id()?,
    ))
}

/// Cancelling a desktop dispatch also ends that dispatch's text admission.
pub struct SplitRegistration<'a> {
    input: &'a Mutex<PendingInput>,
    id: PaneId,
}

impl<'a> SplitRegistration<'a> {
    fn new(input: &'a Mutex<PendingInput>, id: &PaneId) -> Self {
        input
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .register(id);
        Self {
            input,
            id: id.to_owned(),
        }
    }

    pub fn confirm(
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
struct PendingInput {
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

    fn waits(&self, id: &PaneId) -> bool {
        self.splits.get(id).is_some_and(|split| {
            !split.text.is_empty() || !matches!(split.destination, Destination::Ready(_))
        })
    }

    fn contains(&self, id: &PaneId) -> bool {
        self.splits.contains_key(id)
    }

    fn has_waiters(&self) -> bool {
        self.splits.values().any(|split| {
            !split.text.is_empty() || !matches!(split.destination, Destination::Ready(_))
        })
    }

    fn ids(&self) -> Vec<PaneId> {
        self.splits.keys().cloned().collect()
    }

    fn is_layout_pending(&self, id: &PaneId) -> bool {
        self.splits
            .get(id)
            .is_some_and(|split| matches!(split.destination, Destination::Layout))
    }

    /// Reconciles the receipt owner before admitting or draining committed text.
    fn reconcile_binding(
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

    fn commit(&mut self, id: &PaneId, text: &str, pane: Option<&TerminalPane>, secure: bool) {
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

    fn drain(&mut self, id: &PaneId, pane: &TerminalPane, secure: bool) {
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

    fn fail(&mut self, id: &PaneId) {
        if let Some(split) = self.splits.remove(id) {
            self.recover(split.text);
        }
    }

    fn recovery_ids(&self) -> Vec<OperationId> {
        self.recovered.keys().cloned().collect()
    }

    fn recovery_text(&self, id: &OperationId) -> Option<String> {
        self.recovered.get(id).cloned()
    }

    fn discard(&mut self, id: &OperationId) {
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
        assert_eq!(input.recovery_ids(), []);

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
