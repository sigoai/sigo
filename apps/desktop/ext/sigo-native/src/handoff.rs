//! Safe Desktop Handoff controller bridging `sigo-terminal-client::HandoffMachine`,
//! `LayoutController`, `WorkbenchManager`, and `NotificationsService` RPCs (`DP-051`, ADR-0007,
//! ADR-0014, ADR-0087).
//!
//! Zero `unsafe` code and zero `sigo-protocol` types appear here.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use nsh_core::prelude::JsObject;
use serde::{Deserialize, Serialize};
use sigo_environment_client::HandoffFocusTarget;
use sigo_terminal_client::{
    HANDOFF_DWELL_MS, HANDOFF_TTL_MS, HandoffAction, HandoffEvent, HandoffMachine, HandoffTarget,
};
use tokio::sync::watch;

use crate::layout::{LayoutController, LayoutShellSnapshot};
use crate::runtime::ShellRuntime;
use crate::workbench::WorkbenchManager;

/// Acyclic view-model snapshot of the Desktop Handoff controller state.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct HandoffStateVm {
    /// Current machine phase (`"idle"`, `"focusing"`, `"away_no_handoff"`, `"surfaced"`).
    pub phase: String,
    /// True when the computer is currently locked/away.
    pub away: bool,
    /// Currently focused terminal's core ID (empty when unfocused).
    pub focused_core_id: String,
    /// Currently focused terminal ID (empty when unfocused).
    pub focused_terminal_id: String,
    /// Focus start timestamp in Unix milliseconds (`0` when unfocused).
    pub focused_since_ms: u64,
    /// True when a dwelt handoff entry is currently surfaced.
    pub handoff_active: bool,
    /// Surfaced handoff terminal ID (empty when inactive).
    pub handoff_terminal_id: String,
    /// Surfaced handoff terminal title (empty when inactive).
    pub handoff_title: String,
    /// Timestamp when the user left the computer (`0` when inactive).
    pub handoff_left_at: u64,
    /// Expiration timestamp (`left_at + HANDOFF_TTL_MS`, `0` when inactive).
    pub handoff_expires_at: u64,
    /// Total `ReportHandoffFocus` RPCs dispatched to the local Host daemon.
    pub focus_reports_sent: u64,
    /// Total `ReportHandoffPresence` RPCs dispatched to the local Host daemon.
    pub presence_reports_sent: u64,
    /// Monotonic view-model revision.
    pub revision: u64,
}

struct HandoffControllerInner {
    workbench: WorkbenchManager,
    layout: LayoutController,
    machine: Mutex<HandoffMachine>,
    snapshot_tx: watch::Sender<HandoffStateVm>,
    focus_reports_sent: AtomicU64,
    presence_reports_sent: AtomicU64,
    revision: AtomicU64,
}

/// Process-wide Desktop handoff controller tracking focused-terminal dwell and screen lock/unlock.
#[derive(Clone)]
pub struct HandoffController {
    inner: Arc<HandoffControllerInner>,
}

impl HandoffController {
    /// Creates a new handoff controller bound to `workbench` and `layout`.
    #[must_use]
    pub fn new(workbench: WorkbenchManager, layout: LayoutController) -> Self {
        let machine = HandoffMachine::new(HANDOFF_DWELL_MS, HANDOFF_TTL_MS);
        let initial = project_vm(&machine, 0, 0, 0);
        let (snapshot_tx, _) = watch::channel(initial);
        Self {
            inner: Arc::new(HandoffControllerInner {
                workbench,
                layout,
                machine: Mutex::new(machine),
                snapshot_tx,
                focus_reports_sent: AtomicU64::new(0),
                presence_reports_sent: AtomicU64::new(0),
                revision: AtomicU64::new(0),
            }),
        }
    }

    /// Starts observing layout focus/Peek changes and connected-core transitions so focus and
    /// initial present (`away = false`) state are automatically reported to the managed Host daemon.
    pub fn start_auto_watch(&self, runtime: &ShellRuntime) {
        let controller = self.clone();
        let shutdown = runtime.shutdown_token();
        let demand = self.inner.workbench.window_demand();
        let mut layout_rx = self.inner.layout.subscribe();
        let mut core_rx = self.inner.workbench.subscribe_connected_core();
        let mut window_rx = demand.subscribe();

        runtime.spawn_tracked(async move {
            'outer: loop {
                if !*window_rx.borrow_and_update() {
                    tokio::select! {
                        () = shutdown.cancelled() => break 'outer,
                        changed = window_rx.changed() => {
                            if changed.is_err() {
                                break 'outer;
                            }
                        }
                    }
                    continue;
                }
                let _work = demand.work("handoff.watch");
                let mut last_connected = false;
                let connected_handle = core_rx.borrow_and_update().clone();
                if connected_handle.is_some() {
                    let _ = controller.report_initial_presence_and_focus().await;
                    last_connected = true;
                }
                let snap = layout_rx.borrow_and_update().clone();
                controller.sync_from_layout_snapshot(&snap).await;
                loop {
                    tokio::select! {
                        () = shutdown.cancelled() => break 'outer,
                        changed = window_rx.changed() => {
                            if changed.is_err() || !*window_rx.borrow_and_update() {
                                break;
                            }
                        }
                        changed = core_rx.changed() => {
                            if changed.is_err() {
                                break 'outer;
                            }
                            let connected_handle = core_rx.borrow_and_update().clone();
                            let now_connected = connected_handle.is_some();
                            if now_connected && !last_connected {
                                // Announce Desktop is actively present (`away = false`) when connecting
                                // to the local Host daemon, then re-report current focus if any.
                                let _ = controller.report_initial_presence_and_focus().await;
                            }
                            last_connected = now_connected;
                        }
                        changed = layout_rx.changed() => {
                            if changed.is_err() {
                                break 'outer;
                            }
                            let snap = layout_rx.borrow_and_update().clone();
                            controller.sync_from_layout_snapshot(&snap).await;
                        }
                    }
                }
            }
        });
    }

    /// Returns the latest acyclic handoff view-model snapshot.
    #[must_use]
    pub fn snapshot(&self) -> HandoffStateVm {
        self.inner.snapshot_tx.borrow().clone()
    }

    /// Subscribes to handoff snapshot updates.
    #[must_use]
    pub fn subscribe(&self) -> watch::Receiver<HandoffStateVm> {
        self.inner.snapshot_tx.subscribe()
    }

    /// Reports a focused terminal (or `None` when unfocused) to the state machine and Host daemon.
    pub async fn report_focus_async(
        &self,
        target: Option<HandoffTarget>,
        at_ms: Option<u64>,
    ) -> HandoffStateVm {
        let ts = at_ms.unwrap_or_else(current_unix_ms);
        let actions = {
            let mut machine = self
                .inner
                .machine
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            machine.transition(HandoffEvent::FocusChanged { target, at_ms: ts })
        };
        self.execute_actions(actions).await;
        self.publish_snapshot()
    }

    /// Handles a screen-lock / away transition (`DP-051`) and notifies the Host daemon.
    pub async fn lock_screen_async(&self, at_ms: Option<u64>) -> HandoffStateVm {
        let ts = at_ms.unwrap_or_else(current_unix_ms);
        let actions = {
            let mut machine = self
                .inner
                .machine
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            machine.transition(HandoffEvent::ScreenLocked { at_ms: ts })
        };
        self.execute_actions(actions).await;
        self.publish_snapshot()
    }

    /// Handles a screen-unlock / user-return transition (`DP-051`) and clears handoff on the daemon.
    pub async fn unlock_screen_async(&self, at_ms: Option<u64>) -> HandoffStateVm {
        let ts = at_ms.unwrap_or_else(current_unix_ms);
        let actions = {
            let mut machine = self
                .inner
                .machine
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            machine.transition(HandoffEvent::ScreenUnlocked { at_ms: ts })
        };
        self.execute_actions(actions).await;
        self.publish_snapshot()
    }

    /// Records that a paired remote device opened `(core_id, terminal_id)`, clearing local handoff.
    pub fn report_remote_opened(&self, core_id: &str, terminal_id: &str) -> HandoffStateVm {
        {
            let mut machine = self
                .inner
                .machine
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            let _ = machine.transition(HandoffEvent::RemoteOpened {
                core_id: core_id.to_owned(),
                terminal_id: terminal_id.to_owned(),
            });
        }
        self.publish_snapshot()
    }

    async fn report_initial_presence_and_focus(&self) {
        let now = current_unix_ms();
        let (is_away, current_focus) = {
            let machine = self
                .inner
                .machine
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            (machine.phase().is_away(), machine.phase().focus().cloned())
        };
        if let Some(env) = self.inner.workbench.local_environment() {
            if env.report_handoff_presence(is_away, now).await.is_ok() {
                self.inner
                    .presence_reports_sent
                    .fetch_add(1, Ordering::AcqRel);
            }
            if let Some(focus) = current_focus {
                let target = Some(HandoffFocusTarget {
                    core_id: focus.target.core_id,
                    terminal_id: focus.target.terminal_id,
                });
                if env
                    .report_handoff_focus(target, focus.since_ms)
                    .await
                    .is_ok()
                {
                    self.inner.focus_reports_sent.fetch_add(1, Ordering::AcqRel);
                }
            }
        }
        let _ = self.publish_snapshot();
    }

    async fn sync_from_layout_snapshot(&self, snap: &LayoutShellSnapshot) {
        let core_id = if !snap.core_id.is_empty() {
            snap.core_id.clone()
        } else {
            self.inner
                .workbench
                .connected_core()
                .map(|c| c.core_id)
                .unwrap_or_default()
        };
        if core_id.is_empty() {
            return;
        }
        let target = if snap.peek.open && !snap.peek.terminal_id.is_empty() {
            Some(HandoffTarget {
                core_id,
                terminal_id: snap.peek.terminal_id.clone(),
                title: snap.peek.title.clone(),
            })
        } else {
            snap.panes
                .iter()
                .find(|p| p.focused && !p.terminal_id.is_empty())
                .map(|focused| HandoffTarget {
                    core_id,
                    terminal_id: focused.terminal_id.clone(),
                    title: focused.title.clone(),
                })
        };
        let _ = self.report_focus_async(target, None).await;
    }

    async fn execute_actions(&self, actions: Vec<HandoffAction>) {
        let Some(env) = self.inner.workbench.local_environment() else {
            return;
        };
        for action in actions {
            match action {
                HandoffAction::ReportFocus { target, since_ms } => {
                    let wire_target = target.map(|t| HandoffFocusTarget {
                        core_id: t.core_id,
                        terminal_id: t.terminal_id,
                    });
                    if env
                        .report_handoff_focus(wire_target, since_ms)
                        .await
                        .is_ok()
                    {
                        self.inner.focus_reports_sent.fetch_add(1, Ordering::AcqRel);
                    }
                }
                HandoffAction::ReportPresence { away, at_ms } => {
                    if env.report_handoff_presence(away, at_ms).await.is_ok() {
                        self.inner
                            .presence_reports_sent
                            .fetch_add(1, Ordering::AcqRel);
                    }
                }
                HandoffAction::HandoffUpdated { .. } => {}
            }
        }
    }

    fn publish_snapshot(&self) -> HandoffStateVm {
        let rev = self.inner.revision.fetch_add(1, Ordering::AcqRel) + 1;
        let focus_sent = self.inner.focus_reports_sent.load(Ordering::Acquire);
        let presence_sent = self.inner.presence_reports_sent.load(Ordering::Acquire);
        let vm = {
            let machine = self
                .inner
                .machine
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            project_vm(&machine, focus_sent, presence_sent, rev)
        };
        let _ = self.inner.snapshot_tx.send_replace(vm.clone());
        vm
    }
}

fn project_vm(
    machine: &HandoffMachine,
    focus_reports_sent: u64,
    presence_reports_sent: u64,
    revision: u64,
) -> HandoffStateVm {
    let phase = machine.phase();
    let (focused_core_id, focused_terminal_id, focused_since_ms) = match phase.focus() {
        Some(f) => (
            f.target.core_id.clone(),
            f.target.terminal_id.clone(),
            f.since_ms,
        ),
        None => (String::new(), String::new(), 0),
    };
    let (handoff_active, handoff_terminal_id, handoff_title, handoff_left_at, handoff_expires_at) =
        match phase.entry() {
            Some(e) => (
                true,
                e.terminal_id.clone(),
                e.title.clone(),
                e.left_at_ms,
                e.expires_at_ms,
            ),
            None => (false, String::new(), String::new(), 0, 0),
        };
    HandoffStateVm {
        phase: phase.label().to_owned(),
        away: phase.is_away(),
        focused_core_id,
        focused_terminal_id,
        focused_since_ms,
        handoff_active,
        handoff_terminal_id,
        handoff_title,
        handoff_left_at,
        handoff_expires_at,
        focus_reports_sent,
        presence_reports_sent,
        revision,
    }
}

fn current_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()
        .and_then(|d| u64::try_from(d.as_millis()).ok())
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::ShellStore;

    #[tokio::test]
    async fn handoff_controller_enforces_dwell_lock_unlock_and_remote_clear() {
        let store = ShellStore::new();
        let wb = WorkbenchManager::new(store);
        let layout = LayoutController::new(wb.clone());
        let controller = HandoffController::new(wb, layout);

        let target = HandoffTarget {
            core_id: String::from("c1"),
            terminal_id: String::from("t7"),
            title: String::from("handoff-probe"),
        };

        // Brief glance (2s < 30s) -> no handoff on lock.
        let _ = controller
            .report_focus_async(Some(target.clone()), Some(10_000))
            .await;
        let locked_brief = controller.lock_screen_async(Some(12_000)).await;
        assert!(locked_brief.away);
        assert!(!locked_brief.handoff_active);

        // Unlock, clear focus, reopen, dwell 31s -> handoff surfaces.
        let _ = controller.unlock_screen_async(Some(13_000)).await;
        let _ = controller.report_focus_async(None, Some(14_000)).await;
        let _ = controller
            .report_focus_async(Some(target), Some(20_000))
            .await;
        let surfaced = controller
            .lock_screen_async(Some(20_000 + HANDOFF_DWELL_MS + 1_000))
            .await;
        assert!(surfaced.handoff_active);
        assert_eq!(surfaced.handoff_terminal_id, "t7");
        assert_eq!(
            surfaced.handoff_expires_at - surfaced.handoff_left_at,
            HANDOFF_TTL_MS
        );

        // Unlock clears handoff.
        let unlocked = controller.unlock_screen_async(Some(55_000)).await;
        assert!(!unlocked.handoff_active);
        assert!(!unlocked.away);

        // Relock resurfaces; remote open clears it.
        let relocked = controller.lock_screen_async(Some(56_000)).await;
        assert!(relocked.handoff_active);
        let cleared = controller.report_remote_opened("c1", "t7");
        assert!(!cleared.handoff_active);
        assert!(cleared.away);
    }
}
