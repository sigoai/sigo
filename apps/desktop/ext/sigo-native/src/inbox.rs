//! Native adapters for the shell client's Inbox actions (ADR-0007, ADR-0087, DP-058).

use crate::bindings::inbox::lending::{LendOutcome, LendableVm};
pub use crate::bindings::inbox::snapshot::InboxJumpResultVm;
use crate::bindings::inbox::snapshot::{NextNameVm, NextStopVm};
use crate::computers::{ComputersManager, resolve_device_label_name};
use crate::layout::{LayoutController, LayoutShellIntent, LayoutShellSnapshot, LayoutTarget};
use crate::projection::ShellProjectionController;
use crate::runtime::ShellRuntime;
use crate::state::ShellError;
use crate::web_surface::WebSurfaceController;
use crate::workbench::WorkbenchManager;
use sigo_daemon_client::LocalHost;
use sigo_environment_client::{EnvironmentClientError, ReachableComputer};
use sigo_shell_client::{
    HandoffSnapshot, InFront, InboxTarget, TerminalTarget, WorkbenchProjection,
    inbox_actions::{
        InboxActions, InboxPort, Layout, LocalApprovalHost, Peek, ReviewedDevice, SeenSources,
    },
};
use sigo_types::{
    BoxFuture,
    id::{BotId, DeviceId, EnvironmentId, OperationId, PaneId, TabId, TerminalId},
};
use std::{
    path::{Path, PathBuf},
    time::Duration,
};
use tokio::sync::watch;

#[derive(Clone)]
struct DesktopPort {
    workbench: WorkbenchManager,
    layout: LayoutController,
    computers: ComputersManager,
    web_surface: WebSurfaceController,
    projection: ShellProjectionController,
}

const LOCAL_APPROVAL_TIMEOUT: Duration = Duration::from_secs(3);

struct ApprovalHost(LocalHost);

impl LocalApprovalHost for ApprovalHost {
    type Error = ShellError;

    fn identity(&self) -> BoxFuture<'_, Result<EnvironmentId, ShellError>> {
        Box::pin(async move {
            self.0
                .client
                .local_computer_identity(LOCAL_APPROVAL_TIMEOUT)
                .await
                .map(|identity| identity.id)
                .map_err(|error| ShellError::Workbench(error.to_string()))
        })
    }

    fn approve(&self, approval: ReviewedDevice) -> BoxFuture<'_, Result<bool, ShellError>> {
        Box::pin(async move {
            self.0
                .client
                .approve_reviewed_device(
                    &approval.device_id,
                    approval.code,
                    approval.expires_at_ms,
                    LOCAL_APPROVAL_TIMEOUT,
                )
                .await
                .map_err(|error| ShellError::Workbench(error.to_string()))
        })
    }
}

impl InboxPort for DesktopPort {
    type Error = ShellError;
    type Host = ApprovalHost;

    fn projection(&self) -> &WorkbenchProjection {
        self.projection.workbench()
    }

    fn computers(&self) -> &sigo_shell_client::computers::ComputersManager {
        &self.computers.client
    }

    fn state_dir(&self) -> PathBuf {
        self.workbench.state_dir()
    }

    fn connect_local<'a>(
        &'a self,
        path: &'a Path,
    ) -> BoxFuture<'a, Result<ApprovalHost, ShellError>> {
        Box::pin(async move {
            LocalHost::connect(path)
                .await
                .map(ApprovalHost)
                .map_err(|error| ShellError::Workbench(error.to_string()))
        })
    }

    fn layout(&self) -> Layout {
        project_layout(&self.layout.snapshot())
    }

    fn dispatch(&self, intent: LayoutShellIntent) -> BoxFuture<'_, Result<Layout, ShellError>> {
        Box::pin(async move {
            let next = self.layout.dispatch_intent_async(intent).await?;
            Ok(project_layout(&next))
        })
    }

    fn focus(&self, pane_id: &PaneId) {
        self.workbench.focus_pane_if_present(pane_id);
        let _ = self.workbench.sync_store_snapshot();
    }

    fn begin_navigation(&self) -> u64 {
        self.web_surface.begin_workbench_navigation()
    }

    fn complete_navigation(&self, epoch: u64) {
        self.web_surface.complete_workbench_navigation(epoch);
    }

    fn show_page(&self, tab: Option<TabId>, route: &str, title: Option<String>) {
        let _ = self.web_surface.open_tab(tab, route, title);
    }

    fn close_bot(&self, bot: &BotId) {
        self.web_surface.close_bot_pages(bot);
    }

    fn end_placed<'a>(
        &'a self,
        place: LayoutTarget,
        terminal: &'a TerminalId,
    ) -> BoxFuture<'a, Result<bool, Self::Error>> {
        Box::pin(self.layout.end_placed_terminal(place, terminal))
    }

    fn reachable<'a>(
        &'a self,
        environment: &'a EnvironmentId,
    ) -> BoxFuture<'a, Result<ReachableComputer, Self::Error>> {
        Box::pin(self.layout.reachable_computer(environment))
    }

    fn environment_error(&self, computer: &str, error: EnvironmentClientError) -> ShellError {
        ShellError::from_environment(computer, error)
    }
}

fn project_layout(layout: &LayoutShellSnapshot) -> Layout {
    let target = |terminal: &TerminalId| {
        Some(TerminalTarget {
            environment_id: layout.environment_id.as_ref()?.clone(),
            core_id: layout.core_id.as_ref()?.clone(),
            terminal_id: terminal.clone(),
        })
    };
    let focused = layout
        .panes
        .iter()
        .find(|pane| pane.focused)
        .and_then(|pane| {
            Some((
                pane.terminal_id.as_ref()?.clone(),
                pane.pane_id.as_ref().clone(),
            ))
        });
    let peek = if layout.peek.open {
        layout
            .peek
            .terminal_id
            .as_ref()
            .and_then(target)
            .map_or(Peek::OpenWithoutTarget, Peek::Open)
    } else {
        Peek::Closed
    };
    let mut visible = Vec::new();
    if layout.connected {
        visible.extend(
            layout
                .panes
                .iter()
                .filter(|pane| pane.visible && !layout.waiting_pane_ids.contains(&pane.pane_id))
                .filter_map(|pane| pane.terminal_id.as_ref().and_then(target)),
        );
        if !matches!(layout.peek.terminal, crate::layout::PeekTerminalVm::Loading)
            && let Peek::Open(target) = &peek
        {
            visible.push(target.clone());
        }
    }
    Layout {
        focused,
        peek,
        visible,
    }
}

#[derive(Clone)]
pub struct InboxController {
    actions: InboxActions<DesktopPort>,
}

impl InboxController {
    #[must_use]
    pub fn new(
        workbench: WorkbenchManager,
        layout: LayoutController,
        computers: ComputersManager,
        web_surface: WebSurfaceController,
        projection: ShellProjectionController,
    ) -> Self {
        Self {
            actions: InboxActions::new(DesktopPort {
                workbench,
                layout,
                computers,
                web_surface,
                projection,
            }),
        }
    }

    pub async fn approve_device(
        &self,
        environment_id: EnvironmentId,
        device_id: DeviceId,
        code: String,
        expires_at_ms: i64,
    ) -> Result<bool, ShellError> {
        self.actions
            .approve_device(ReviewedDevice {
                environment_id,
                device_id,
                code,
                expires_at_ms,
            })
            .await
    }

    pub async fn open_next(&self, front: InFront) -> Result<NextStopVm, ShellError> {
        self.actions.open_next(front).await.map(Into::into)
    }

    pub fn next_waiting(&self, front: &InFront) -> Option<NextNameVm> {
        let next = self.actions.port().projection().next_waiting(front)?;
        Some(NextNameVm {
            name: next.name,
            agent: next.agent,
        })
    }

    pub fn start_seen_watcher(
        &self,
        runtime: &ShellRuntime,
        foreground: watch::Receiver<bool>,
        handoff: watch::Receiver<HandoffSnapshot>,
    ) {
        let port = self.actions.port();
        runtime.spawn_tracked(self.actions.seen_watcher(
            SeenSources {
                foreground,
                handoff,
                layout: port.layout.subscribe(),
                web: port.web_surface.subscribe(),
                visible: project_layout,
                shows_terminals: |web| web.presentation.shows_terminals(),
            },
            runtime.shutdown_token(),
        ));
    }

    #[cfg(feature = "automation")]
    #[must_use]
    pub fn sidebar(&self) -> sigo_shell_client::SidebarInboxSlice {
        self.actions.port().projection().sidebar_inbox()
    }

    #[cfg(feature = "automation")]
    #[must_use]
    pub fn waiting(&self) -> sigo_shell_client::WaitingSlice {
        self.actions.port().projection().waiting()
    }

    pub async fn open_target_async(
        &self,
        target: &InboxTarget,
    ) -> Result<InboxJumpResultVm, ShellError> {
        self.actions.open(target).await.map(Into::into)
    }

    pub(crate) async fn open_bot_async(&self, environment_id: &EnvironmentId, bot_id: &BotId) {
        self.actions.open_bot(environment_id, bot_id).await;
    }

    pub async fn delete_bot_async(
        &self,
        environment_id: &EnvironmentId,
        bot_id: &BotId,
    ) -> Result<(), ShellError> {
        self.actions.delete_bot(environment_id, bot_id).await
    }

    pub async fn end_terminal_async(&self, target: &TerminalTarget) -> Result<(), ShellError> {
        self.actions.end_terminal(target).await
    }

    pub async fn check_lendable(&self, target: &TerminalTarget) -> Result<LendableVm, ShellError> {
        self.actions.check_lendable(target).await.map(Into::into)
    }

    pub async fn lend_terminal(
        &self,
        target: &TerminalTarget,
        bot_id: &BotId,
        operation_id: &OperationId,
    ) -> LendOutcome {
        let device = resolve_device_label_name();
        self.actions
            .lend_terminal(target, bot_id, &device, operation_id)
            .await
            .into()
    }

    pub async fn take_back_terminal(
        &self,
        target: &TerminalTarget,
        operation_id: &OperationId,
    ) -> Result<(), ShellError> {
        self.actions.take_back_terminal(target, operation_id).await
    }

    pub async fn mark_terminal_async(
        &self,
        target: &TerminalTarget,
        action_name: &str,
    ) -> Result<(), ShellError> {
        self.actions.mark_terminal(target, action_name).await
    }
}

#[cfg(test)]
mod tests {
    use sigo_environment_client::{InboxEntryDetail, InboxMarkActionKind, InboxMarkInfo};
    use sigo_shell_client::LocalTaskTarget;
    use std::collections::BTreeMap;

    use super::*;
    use crate::fake_host::FakeHost;
    use crate::web_surface::WebSurfacePresentation;

    fn sample_entry(
        id: &str,
        group: &str,
        state: &str,
        since: u64,
        parent: Option<&str>,
    ) -> InboxEntryDetail {
        InboxEntryDetail {
            environment_id: "env-1".parse().unwrap(),
            core_id: "core-1".parse().unwrap(),
            terminal_id: id.parse().unwrap(),
            created_at: Some(1),
            group: group.to_owned(),
            state: state.to_owned(),
            title: id.to_owned(),
            agent: String::from("claude"),
            kind: String::new(),
            message: None,
            progress: None,
            since: Some(since),
            turn: 1,
            parent_core_id: parent.map(|_| "core-1".parse().unwrap()),
            parent_terminal_id: parent.map(|id| id.parse().unwrap()),
            detached: false,
            cwd: String::new(),
            request: None,
            mark: InboxMarkInfo::default(),
            permission: None,
            loan: None,
        }
    }

    fn inbox_of(environment_id: &str, entries: Vec<InboxEntryDetail>) -> WorkbenchProjection {
        let inbox = WorkbenchProjection::default();
        let snapshot = sigo_environment_client::InboxSnapshotInfo {
            entries,
            ..Default::default()
        };
        inbox.set_inbox_snapshot(&environment_id.parse().unwrap(), snapshot);
        inbox
    }

    fn pane(terminal_id: &str, visible: bool) -> crate::layout::PaneChromeVm {
        crate::layout::PaneChromeVm {
            pane_id: format!("{terminal_id}-pane").parse().unwrap(),
            terminal_id: terminal_id.parse().unwrap(),
            title: String::new(),
            agent_state: crate::bindings::labels::AgentLabel::Done,
            control_state: crate::bindings::labels::ControlLabel::Controlled,
            cols: 80,
            rows: 24,
            visible,
            focused: false,
            exited: false,
            split: crate::layout::PaneSplitVm::default(),
        }
    }

    fn layout_with(panes: Vec<crate::layout::PaneChromeVm>) -> LayoutShellSnapshot {
        LayoutShellSnapshot {
            connected: true,
            environment_id: "env-1".parse().unwrap(),
            core_id: "core-1".parse().unwrap(),
            panes,
            ..Default::default()
        }
    }

    type SettledTurns = BTreeMap<TerminalTarget, u64>;

    fn seen_targets(
        inbox: &WorkbenchProjection,
        settled: &SettledTurns,
        layout: &LayoutShellSnapshot,
        foreground: bool,
    ) -> Vec<(TerminalTarget, InboxEntryDetail)> {
        let visible = if foreground {
            project_layout(layout).visible
        } else {
            Vec::new()
        };
        sigo_shell_client::inbox_actions::seen_targets(inbox, &mut settled.clone(), visible)
    }

    fn seen(
        inbox: &WorkbenchProjection,
        layout: &LayoutShellSnapshot,
        foreground: bool,
    ) -> Vec<String> {
        seen_targets(inbox, &SettledTurns::new(), layout, foreground)
            .into_iter()
            .map(|(target, _)| target.terminal_id.into_inner())
            .collect()
    }

    const NOTHING: [String; 0] = [];

    #[test]
    fn a_finished_turn_on_screen_is_seen_only_in_the_foreground() {
        let inbox = inbox_of(
            "env-1",
            vec![
                sample_entry("shown", "Done", "Done", 1, None),
                sample_entry("hidden", "Done", "Done", 1, None),
                sample_entry("unplaced", "Done", "Done", 1, None),
            ],
        );
        let mut layout = layout_with(vec![pane("shown", true), pane("hidden", false)]);
        assert_eq!(seen(&inbox, &layout, true), ["shown"]);
        assert_eq!(seen(&inbox, &layout, false), NOTHING);

        layout.waiting_pane_ids = vec!["shown-pane".parse().unwrap()];
        assert_eq!(seen(&inbox, &layout, true), NOTHING);
        layout.waiting_pane_ids.clear();

        layout.core_id = "core-2".parse().unwrap();
        assert_eq!(seen(&inbox, &layout, true), NOTHING);
        layout.core_id = "core-1".parse().unwrap();

        // The same core and terminal ID on another Computer is another terminal.
        layout.environment_id = "env-2".parse().unwrap();
        assert_eq!(seen(&inbox, &layout, true), NOTHING);
        layout.environment_id = "env-1".parse().unwrap();

        layout.connected = false;
        assert_eq!(seen(&inbox, &layout, true), NOTHING);
    }

    #[test]
    fn a_finished_turn_in_terminal_peek_is_seen_once_the_peek_has_loaded() {
        let inbox = inbox_of(
            "env-1",
            vec![sample_entry("helper", "Done", "Done", 1, None)],
        );
        let mut layout = layout_with(Vec::new());
        layout.peek.terminal_id = "helper".parse().unwrap();
        assert_eq!(seen(&inbox, &layout, true), NOTHING);
        layout.peek.open = true;
        layout.peek.terminal = crate::layout::PeekTerminalVm::Loading;
        assert_eq!(seen(&inbox, &layout, true), NOTHING);
        layout.peek.terminal = crate::layout::PeekTerminalVm::Ready;
        assert_eq!(seen(&inbox, &layout, true), ["helper"]);

        // The same terminal in a pane and in the peek is one acknowledgement.
        layout.panes = vec![pane("helper", true)];
        assert_eq!(seen(&inbox, &layout, true), ["helper"]);
    }

    #[test]
    fn only_unread_finished_turns_are_seen() {
        let layout = layout_with(vec![pane("agent", true)]);
        for (group, status) in [
            ("Needs you", "Needs you"),
            ("Needs you", "Error"),
            ("In progress", "In progress"),
            ("Idle", "Idle"),
        ] {
            let inbox = inbox_of("env-1", vec![sample_entry("agent", group, status, 1, None)]);
            assert_eq!(seen(&inbox, &layout, true), NOTHING, "{group} / {status}");
        }
        let mut read = sample_entry("agent", "Done", "Done", 1, None);
        read.mark.read = true;
        assert_eq!(seen(&inbox_of("env-1", vec![read]), &layout, true), NOTHING);
    }

    #[test]
    fn a_settled_turn_is_not_seen_again_until_the_next_turn() {
        let layout = layout_with(vec![pane("agent", true)]);
        let mut entry = sample_entry("agent", "Done", "Done", 1, None);
        let settled = SettledTurns::from([(target("env-1", "agent"), 1)]);
        let inbox = inbox_of("env-1", vec![entry.clone()]);
        assert_eq!(seen_targets(&inbox, &settled, &layout, true), vec![]);

        entry.turn = 2;
        let inbox = inbox_of("env-1", vec![entry]);
        assert_eq!(seen_targets(&inbox, &settled, &layout, true).len(), 1);
    }

    fn target(environment_id: &str, terminal_id: &str) -> TerminalTarget {
        TerminalTarget {
            environment_id: environment_id.parse().unwrap(),
            core_id: "core-1".parse().unwrap(),
            terminal_id: terminal_id.parse().unwrap(),
        }
    }

    /// Controllers with no Host daemon to reach.
    fn offline_inbox(runtime: &ShellRuntime) -> InboxController {
        let store = crate::state::ShellStore::new();
        let workbench = WorkbenchManager::new(store.clone());
        workbench.allow_local_connection(false);
        let account =
            crate::account::AccountController::from_env_with_override(runtime, store.clone(), None)
                .expect("account");
        let computers = ComputersManager::new(runtime, account.clone(), workbench.clone());
        let projection = WorkbenchProjection::new();
        let layout = LayoutController::with_sources(
            workbench.clone(),
            computers.clone(),
            &projection,
            runtime.spawner(),
        );
        let web_surface = WebSurfaceController::from_env(
            store.clone(),
            layout.clone(),
            account.clone(),
            computers.clone(),
            &crate::shortcuts::ShortcutsController::from_env(runtime),
        );
        let projection = ShellProjectionController::with_projection(
            projection,
            store,
            account,
            workbench.clone(),
            layout.clone(),
            computers.clone(),
        );
        let state = projection.workbench();
        state.set_account(Some(sigo_service_client::AccountIdentity {
            service_origin: "https://api.sigo.sh".into(),
            account_id: "zoe".parse().unwrap(),
        }));
        state.upsert_computer(sigo_shell_client::ComputerMetadataInput {
            environment_id: "env".parse().unwrap(),
            is_self: true,
            online: true,
            ..sigo_shell_client::ComputerMetadataInput::new("env".parse().unwrap())
        });
        InboxController::new(workbench, layout, computers, web_surface, projection)
    }

    fn task_of_iris() -> LocalTaskTarget {
        LocalTaskTarget {
            environment_id: "env".parse().unwrap(),
            bot_id: "iris".parse().unwrap(),
            task_id: "t1".parse().unwrap(),
        }
    }

    #[test]
    fn a_question_opens_the_conversation_of_its_bot() {
        let runtime = ShellRuntime::new().expect("runtime");
        let inbox = offline_inbox(&runtime);
        let item = InboxTarget::BotConversation(task_of_iris());
        runtime.handle().block_on(async {
            let opened = inbox.open_target_async(&item).await.expect("opened");
            assert_eq!(opened.target, Some(item.into()));
            assert!(!opened.is_peek);
        });
        let web = inbox.actions.port().web_surface.snapshot();
        assert_eq!(web.presentation, WebSurfacePresentation::Page);
        assert_eq!(web.active_route, "/?bot=iris&env=env");
    }

    #[test]
    fn a_local_task_opens_as_a_card_over_the_window() {
        let runtime = ShellRuntime::new().expect("runtime");
        let inbox = offline_inbox(&runtime);
        let item = InboxTarget::LocalTask(task_of_iris());
        let opened = runtime.handle().block_on(inbox.open_target_async(&item));
        assert_eq!(opened.expect("opened").target, Some(item.into()));
        let web = inbox.actions.port().web_surface.snapshot();
        assert_eq!(web.active_route, "/?bot=iris&env=env&task=t1");
        assert!(web.dialog);
    }

    #[test]
    fn a_bot_is_deleted_on_its_computer_and_then_its_page_closes() {
        let runtime = ShellRuntime::new().expect("runtime");
        let inbox = offline_inbox(&runtime);
        let page = || inbox.actions.port().web_surface.snapshot().active_tab_id;
        runtime.handle().block_on(async {
            let local = FakeHost::connect("env-local").await;
            let remote = FakeHost::connect("env-remote").await;
            inbox
                .actions
                .port()
                .workbench
                .bind_environment(local.client);
            inbox
                .open_bot_async(
                    &EnvironmentId::from_static("env-remote"),
                    &BotId::from_static("iris"),
                )
                .await;

            // Not reached yet, so the Bot is still there and so is its page.
            assert!(
                inbox
                    .delete_bot_async(
                        &EnvironmentId::from_static("env-remote"),
                        &BotId::from_static("iris")
                    )
                    .await
                    .is_err()
            );
            assert_eq!(page().as_str(), "bot:iris");

            inbox.actions.port().computers.add_remote_for_test(
                &EnvironmentId::from_static("env-remote"),
                crate::computers::ComputerStatus::Online,
                Some(remote.client),
            );
            inbox
                .delete_bot_async(
                    &EnvironmentId::from_static("env-remote"),
                    &BotId::from_static("iris"),
                )
                .await
                .expect("deleted");
            assert_eq!(remote.host.row_calls(), ["delete bot iris"]);
            assert_eq!(local.host.row_calls().len(), 0);
        });
        assert_eq!(page().as_str(), "");
    }

    /// The same terminal ID, finished and unread, on this computer and on another one.
    fn inbox_with_twins(runtime: &ShellRuntime) -> InboxController {
        let inbox = offline_inbox(runtime);
        for environment_id in ["env-local", "env-remote"] {
            let mut entry = sample_entry("agent", "Done", "Done", 1, None);
            entry.environment_id = environment_id.parse().unwrap();
            inbox
                .actions
                .port()
                .projection
                .workbench()
                .set_inbox_snapshot(
                    &environment_id.parse().unwrap(),
                    sigo_environment_client::InboxSnapshotInfo {
                        entries: vec![entry],
                        ..Default::default()
                    },
                );
        }
        inbox
    }

    fn mark_of(inbox: &InboxController, environment_id: &str) -> InboxMarkInfo {
        let projection = inbox.actions.port().projection.workbench();
        projection
            .inbox_entry(&target(environment_id, "agent"))
            .expect("entry")
            .mark
    }

    #[test]
    fn a_mark_goes_to_the_computer_that_runs_the_agent() {
        let runtime = ShellRuntime::new().expect("runtime");
        let inbox = inbox_with_twins(&runtime);
        runtime.handle().block_on(async {
            let local = FakeHost::connect("env-local").await;
            let remote = FakeHost::connect("env-remote").await;
            inbox
                .actions
                .port()
                .workbench
                .bind_environment(local.client);
            inbox.actions.port().computers.add_remote_for_test(
                &EnvironmentId::from_static("env-remote"),
                crate::computers::ComputerStatus::Online,
                Some(remote.client),
            );

            let agent = target("env-remote", "agent");
            for action in ["read", "pin", "mute"] {
                let marked = inbox.mark_terminal_async(&agent, action).await;
                marked.expect(action);
            }
            let sent = remote.host.marks();
            assert_eq!(
                sent.iter().map(|(action, _)| *action).collect::<Vec<_>>(),
                [
                    InboxMarkActionKind::Read,
                    InboxMarkActionKind::Pin,
                    InboxMarkActionKind::Mute,
                ]
            );
            assert!(
                sent.iter()
                    .all(|(_, mark)| mark.environment_id.as_str() == "env-remote")
            );
            assert_eq!(local.host.marks().len(), 0);
        });
        let remote = mark_of(&inbox, "env-remote");
        assert!(remote.read && remote.pinned && remote.muted);
        assert_eq!(mark_of(&inbox, "env-local"), InboxMarkInfo::default());
    }

    #[test]
    fn a_mark_fails_when_the_computer_that_runs_the_agent_is_not_connected() {
        let runtime = ShellRuntime::new().expect("runtime");
        let inbox = inbox_with_twins(&runtime);
        runtime.handle().block_on(async {
            let local = FakeHost::connect("env-local").await;
            inbox
                .actions
                .port()
                .workbench
                .bind_environment(local.client);
            let agent = target("env-remote", "agent");
            assert!(inbox.mark_terminal_async(&agent, "pin").await.is_err());
            assert_eq!(local.host.marks().len(), 0);
        });
        assert_eq!(mark_of(&inbox, "env-remote"), InboxMarkInfo::default());
    }

    #[test]
    fn the_rows_of_another_computer_end_and_remove_there() {
        let runtime = ShellRuntime::new().expect("runtime");
        let inbox = inbox_with_twins(&runtime);
        let layout = &inbox.actions.port().layout;
        runtime.handle().block_on(async {
            let local = FakeHost::connect("env-local").await;
            let remote = FakeHost::connect("env-remote").await;
            inbox
                .actions
                .port()
                .workbench
                .bind_environment(local.client);
            inbox
                .actions
                .port()
                .workbench
                .window_demand()
                .set_open(true);
            inbox.actions.port().computers.add_remote_for_test(
                &EnvironmentId::from_static("env-remote"),
                crate::computers::ComputerStatus::Online,
                Some(remote.client),
            );

            let agent = target("env-remote", "agent");
            inbox.end_terminal_async(&agent).await.expect("ended");
            // The same Space ID on two Computers is two questions.
            let place = |environment_id: &str| LayoutTarget {
                environment_id: environment_id.parse().unwrap(),
                core_id: "core-1".parse().unwrap(),
            };
            for environment_id in ["env-remote", "env-local"] {
                let state = layout
                    .worktree_state(place(environment_id), "space".parse().unwrap())
                    .await
                    .expect("state");
                assert_eq!(state.path, format!("/{environment_id}/space"));
            }
            layout
                .remove_worktree(place("env-remote"), "space".parse().unwrap(), false)
                .await
                .expect("removed");
            assert_eq!(
                remote.host.row_calls(),
                [
                    "end core-1/agent",
                    "check core-1/space",
                    "remove core-1/space"
                ]
            );
            assert_eq!(local.host.row_calls(), ["check core-1/space"]);
        });
        let projection = inbox.actions.port().projection.workbench();
        let entry = |environment_id| projection.inbox_entry(&target(environment_id, "agent"));
        assert!(entry("env-remote").is_none());
        assert!(entry("env-local").is_some());
    }

    #[test]
    fn a_program_on_a_computer_out_of_reach_stays_in_the_list() {
        let runtime = ShellRuntime::new().expect("runtime");
        let inbox = inbox_with_twins(&runtime);
        let agent = target("env-remote", "agent");
        let ended = runtime.handle().block_on(inbox.end_terminal_async(&agent));
        assert!(ended.is_err());
        let projection = inbox.actions.port().projection.workbench();
        assert!(projection.inbox_entry(&agent).is_some());
    }

    #[test]
    fn a_terminal_on_a_computer_out_of_reach_opens_no_peek() {
        let runtime = ShellRuntime::new().expect("runtime");
        let inbox = inbox_with_twins(&runtime);
        let item = InboxTarget::Terminal(target("env-remote", "agent"));
        let opened = runtime.handle().block_on(inbox.open_target_async(&item));
        assert!(opened.is_err());
        assert!(!inbox.actions.port().layout.snapshot().peek.open);
    }
}
