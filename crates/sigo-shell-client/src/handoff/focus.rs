use sigo_environment_client::{ConnectedCoreHandle, WindowWorkGate};
use sigo_terminal_client::HandoffTarget;
use tokio::sync::watch;
use tokio_util::sync::CancellationToken;

use super::HandoffSources;

/// Only the open window owns a layout lease. The current target is a level, so a slow
/// consumer may skip intermediate layouts but must still clear focus when the window closes.
pub(super) struct FocusWatch<T> {
    gate: WindowWorkGate,
    layout: watch::Receiver<T>,
    core: watch::Receiver<Option<ConnectedCoreHandle>>,
    project: fn(&T, Option<&ConnectedCoreHandle>) -> Option<HandoffTarget>,
    state: WindowState,
}

enum WindowState {
    Waiting,
    Open,
    Ended,
}

impl<T> FocusWatch<T> {
    pub(super) fn new(sources: &HandoffSources<T>, shutdown: &CancellationToken) -> Self {
        Self {
            gate: WindowWorkGate::new(&sources.window, shutdown, "handoff.watch"),
            layout: sources.layout.clone(),
            core: sources.core.clone(),
            project: sources.project,
            state: WindowState::Waiting,
        }
    }

    /// A closed window clears focus. The local Host cannot resolve a remote Computer's IDs.
    pub(super) async fn next(&mut self) -> Option<HandoffTarget> {
        match self.state {
            WindowState::Ended => return std::future::pending().await,
            WindowState::Waiting => {
                if !self.gate.enter().await {
                    self.state = WindowState::Ended;
                    return None;
                }
                self.state = WindowState::Open;
            }
            WindowState::Open => {
                let available = tokio::select! {
                    biased;
                    _ = self.gate.closed() => {
                        self.state = WindowState::Waiting;
                        return None;
                    }
                    changed = self.core.changed() => changed.is_ok(),
                    changed = self.layout.changed() => changed.is_ok(),
                };
                if !available {
                    self.state = WindowState::Ended;
                    return None;
                }
            }
        }
        let core = self.core.borrow_and_update();
        let layout = self.layout.borrow_and_update();
        if core.as_ref().is_some_and(|front| !front.origin.is_local()) {
            return None;
        }
        (self.project)(&layout, core.as_ref())
    }
}
