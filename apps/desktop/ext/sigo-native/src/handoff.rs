//! Native Handoff adapter. Keep the NSH view model and platform wiring at the boundary.

pub use crate::bindings::inbox::snapshot::HandoffStateVm;
use crate::{
    LayoutController, LayoutShellSnapshot, PresenceSources, ShellRuntime, WorkbenchManager,
};
use sigo_environment_client::ConnectedCoreHandle;
use sigo_shell_client::{HandoffSnapshot, HandoffSources};
use sigo_terminal_client::HandoffTarget;
use sigo_types::id::{CoreId, TerminalId};
use tokio::sync::watch;

#[derive(Clone)]
pub struct HandoffController(sigo_shell_client::HandoffController);

impl HandoffController {
    pub(crate) fn start(
        runtime: &ShellRuntime,
        workbench: &WorkbenchManager,
        layout: &LayoutController,
        presence: PresenceSources,
    ) -> Self {
        let (controller, task) = sigo_shell_client::HandoffController::start(
            HandoffSources {
                environment: workbench.subscribe_environment(),
                window: workbench.window_demand(),
                layout: layout.subscribe(),
                core: workbench.subscribe_connected_core(),
                project: focused_terminal,
                presence,
            },
            runtime.shutdown_token(),
        );
        runtime.spawn_tracked(task);
        Self(controller)
    }

    #[must_use]
    pub fn snapshot(&self) -> HandoffStateVm {
        self.0.snapshot().into()
    }

    #[must_use]
    pub fn subscribe(&self) -> watch::Receiver<HandoffSnapshot> {
        self.0.subscribe()
    }

    pub async fn report_focus_async(
        &self,
        target: Option<HandoffTarget>,
        at_ms: Option<u64>,
    ) -> HandoffStateVm {
        self.0.report_focus_async(target, at_ms).await.into()
    }

    pub async fn lock_screen_async(&self, at_ms: Option<u64>) -> HandoffStateVm {
        self.0.lock_screen_async(at_ms).await.into()
    }

    pub async fn unlock_screen_async(&self, at_ms: Option<u64>) -> HandoffStateVm {
        self.0.unlock_screen_async(at_ms).await.into()
    }

    pub async fn report_remote_opened(
        &self,
        core_id: &CoreId,
        terminal_id: &TerminalId,
    ) -> HandoffStateVm {
        self.0
            .report_remote_opened(core_id, terminal_id)
            .await
            .into()
    }
}

fn focused_terminal(
    layout: &LayoutShellSnapshot,
    core: Option<&ConnectedCoreHandle>,
) -> Option<HandoffTarget> {
    let core_id = layout
        .core_id
        .as_ref()
        .or_else(|| core.map(|front| &front.core_id))?;
    let peek = &layout.peek;
    let (terminal_id, title) = if peek.open && !peek.terminal_id.is_empty() {
        (peek.terminal_id.as_ref()?, &peek.title)
    } else {
        let pane = layout
            .panes
            .iter()
            .find(|pane| pane.focused && !pane.terminal_id.is_empty())?;
        (pane.terminal_id.as_ref()?, &pane.title)
    };
    Some(HandoffTarget {
        core_id: core_id.clone(),
        terminal_id: terminal_id.clone(),
        title: title.clone(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_open_peek_names_the_terminal_reported_to_the_host() {
        let mut layout = LayoutShellSnapshot {
            core_id: CoreId::from_static("c1").into(),
            ..LayoutShellSnapshot::default()
        };
        layout.peek.open = true;
        layout.peek.terminal_id = TerminalId::from_static("t7").into();
        layout.peek.title = "Review".into();
        assert_eq!(
            focused_terminal(&layout, None),
            Some(HandoffTarget {
                core_id: CoreId::from_static("c1"),
                terminal_id: TerminalId::from_static("t7"),
                title: "Review".into(),
            })
        );
        layout.peek.open = false;
        assert_eq!(focused_terminal(&layout, None), None);
    }

    #[test]
    fn the_automation_snapshot_preserves_wire_names_and_missing_ids() {
        let state = HandoffStateVm::from(HandoffSnapshot {
            phase: sigo_terminal_client::HandoffPhase::AwayNoHandoff {
                focus: None,
                away_since_ms: 101,
            },
            focus_reports_sent: 3,
            presence_reports_sent: 5,
        });
        let json = serde_json::to_value(state).unwrap();
        assert_eq!(json["phase"], "away_no_handoff");
        assert_eq!(json["away"], true);
        assert_eq!(json["focusedCoreId"], "");
        assert_eq!(json["focusedTerminalId"], "");
        assert_eq!(json["handoffTerminalId"], "");
        assert_eq!(json["focusReportsSent"], 3);
        assert_eq!(json["presenceReportsSent"], 5);
    }
}
