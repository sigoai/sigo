//! Safe Inbox and agent-attention controller for `sigo-native` (ADR-0007, ADR-0087, DP-058,
//! SIGO-1056).
//!
//! Exposed to TSX as the `SigoInbox` `#[module]`. Zero `unsafe` code and
//! zero `sigo-protocol` types appear here.

use std::collections::{BTreeMap, BTreeSet};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use nsh_core::prelude::JsObject;
use serde::{Deserialize, Serialize};
use sigo_environment_client::{InboxEntryDetail, InboxMarkActionKind, InboxMarkTarget};
use sigo_layout_client::AgentState as LayoutAgentState;
use sigo_shell_client::{
    BotTaskTarget, InboxTarget, LocalTaskTarget, TerminalTarget, WorkbenchProjection, bot_route,
    local_task_route, shown_agent_state,
};
use tokio::sync::watch;

use crate::add_phone::PairingHost;
use crate::computers::ComputersManager;
use crate::handoff::HandoffStateVm;
use crate::layout::{
    LayoutController, LayoutShellIntent, LayoutShellSnapshot, LayoutTarget, PEEK_PANE_ID,
};
use crate::projection::{InboxTargetVm, ShellProjectionController};
use crate::runtime::ShellRuntime;
use crate::state::ShellError;
use crate::web_surface::WebSurfaceController;
use crate::workbench::WorkbenchManager;

/// Outcome returned when jumping to an Inbox entry or clicking `Next`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct InboxJumpResultVm {
    /// What opened, or `None` when nothing was waiting.
    pub target: Option<InboxTargetVm>,
    /// Pane that took focus. Empty for a Bot task.
    pub pane_id: String,
    pub is_peek: bool,
}

/// The turn of each terminal whose read state is settled, so viewing it again changes nothing.
type SettledTurns = BTreeMap<TerminalTarget, u64>;

struct InboxControllerInner {
    workbench: WorkbenchManager,
    layout: LayoutController,
    computers: ComputersManager,
    web_surface: WebSurfaceController,
    projection: ShellProjectionController,
    settled_turns: Mutex<SettledTurns>,
}

#[derive(Clone, JsObject)]
pub struct InboxDeviceApproval {
    pub environment_id: String,
    pub device_id: String,
    pub name: String,
    pub code: String,
    pub expires_at_ms: i64,
}

/// Opens and marks Inbox items on the Computer they belong to (`DP-058`, SIGO-1056). The items
/// themselves are in the workbench projection, which the window reads as well.
#[derive(Clone)]
pub struct InboxController {
    inner: Arc<InboxControllerInner>,
}

impl InboxController {
    /// Creates a new Inbox controller. `projection` holds the items, and `web_surface` opens Bots.
    #[must_use]
    pub fn new(
        workbench: WorkbenchManager,
        layout: LayoutController,
        computers: ComputersManager,
        web_surface: WebSurfaceController,
        projection: ShellProjectionController,
    ) -> Self {
        Self {
            inner: Arc::new(InboxControllerInner {
                workbench,
                layout,
                computers,
                web_surface,
                projection,
                settled_turns: Mutex::default(),
            }),
        }
    }

    pub(crate) fn layout(&self) -> &LayoutController {
        &self.inner.layout
    }

    /// Reads the local Access queue for the sidebar without retaining another copy. It reads on the
    /// open connection to this Computer: the sidebar asks again and again, and must never dial.
    pub async fn read_device_approvals(&self) -> Result<Vec<InboxDeviceApproval>, ShellError> {
        let Some(env) = self.inner.workbench.local_environment() else {
            return Ok(Vec::new());
        };
        let connection = env.snapshot();
        if !connection.connected {
            return Ok(Vec::new());
        }
        let devices = env
            .list_devices()
            .await
            .map_err(|error| ShellError::Workbench(error.to_string()))?;
        Ok(devices
            .approvals
            .into_iter()
            .map(|approval| InboxDeviceApproval {
                environment_id: connection.environment_id.clone(),
                device_id: approval.device_id,
                name: approval.name.unwrap_or_default(),
                code: approval.code,
                expires_at_ms: approval.expires_at_ms,
            })
            .collect())
    }

    /// Binds the local owner action to the Computer and request shown in Inbox.
    pub async fn approve_device(
        &self,
        environment_id: String,
        device_id: String,
        code: String,
        expires_at_ms: i64,
    ) -> Result<bool, ShellError> {
        let state_dir = self.inner.workbench.state_dir();
        let host = PairingHost::connect(&state_dir)
            .await
            .map_err(|error| ShellError::Workbench(error.to_string()))?;
        let timeout = Duration::from_secs(3);
        let environment = host
            .client
            .local_computer_identity(timeout)
            .await
            .map_err(|error| ShellError::Workbench(error.to_string()))?;
        if environment.id != environment_id || self.inner.workbench.state_dir() != state_dir {
            return Ok(false);
        }
        let approved = host
            .client
            .approve_reviewed_device(device_id, code, expires_at_ms, timeout)
            .await
            .map_err(|error| ShellError::Workbench(error.to_string()))?;
        Ok(approved.done)
    }

    /// Marks a finished turn read as soon as the user sees it: its pane or Terminal Peek is on
    /// screen in the foreground window and the user is at this computer (`docs/domain-model.md`).
    pub fn start_seen_watcher(
        &self,
        runtime: &ShellRuntime,
        mut foreground: watch::Receiver<bool>,
        mut handoff: watch::Receiver<HandoffStateVm>,
    ) {
        let controller = self.clone();
        let shutdown = runtime.shutdown_token();
        let mut inbox = self.inner.projection.workbench().subscribe_sidebar_inbox();
        let mut layout = self.inner.layout.subscribe();
        let mut web = self.inner.web_surface.subscribe();
        runtime.spawn_tracked(async move {
            loop {
                let _ = inbox.borrow_and_update_clone();
                let in_front = *foreground.borrow_and_update()
                    && !handoff.borrow_and_update().away
                    && web.borrow_and_update().presentation.shows_terminals();
                let targets = {
                    let layout = layout.borrow_and_update();
                    let inbox = controller.inner.projection.workbench();
                    let mut settled = controller.settled_turns();
                    settled.retain(|target, _| inbox.inbox_entry(target).is_some());
                    seen_targets(inbox, &settled, &layout, in_front)
                };
                for (target, entry) in targets {
                    // A failed mark stays unsettled, so the next change tries again.
                    if let Err(error) = controller
                        .mark_entry_async(InboxMarkActionKind::Read, &target, &entry)
                        .await
                    {
                        tracing::debug!(%error, "a finished turn on screen stayed unread");
                    }
                }
                let changed = tokio::select! {
                    () = shutdown.cancelled() => return,
                    changed = inbox.changed() => changed,
                    changed = layout.changed() => changed,
                    changed = web.changed() => changed,
                    changed = foreground.changed() => changed,
                    changed = handoff.changed() => changed,
                };
                if changed.is_err() {
                    return;
                }
            }
        });
    }

    /// Returns the rows the sidebar shows: agents and Bot tasks of every Computer in view.
    #[cfg(feature = "automation")]
    #[must_use]
    pub fn sidebar(&self) -> sigo_shell_client::SidebarInboxSlice {
        self.inner.projection.workbench().sidebar_inbox()
    }

    /// Opens what an Inbox item is about: a terminal's pane (or Terminal Peek), the Bot's page, or
    /// the card of a Local Task over the window.
    pub async fn open_target_async(
        &self,
        target: &InboxTarget,
    ) -> Result<InboxJumpResultVm, ShellError> {
        match target {
            InboxTarget::Terminal(terminal) => {
                let web = &self.inner.web_surface;
                let epoch = web.begin_workbench_navigation();
                let result = self.open_terminal_async(terminal).await?;
                web.complete_workbench_navigation(epoch);
                Ok(result)
            }
            InboxTarget::BotTask(task) => Ok(self.open_bot_task_async(task).await),
            InboxTarget::LocalTask(task) => Ok(self.open_local_task_async(task).await),
        }
    }

    async fn close_peek_async(&self) {
        if self.inner.layout.snapshot().peek.open {
            let _ = self
                .inner
                .layout
                .dispatch_intent_async(LayoutShellIntent::ClosePeek)
                .await;
        }
    }

    /// Shows the card of a Local Task over what is on the screen.
    async fn open_local_task_async(&self, target: &LocalTaskTarget) -> InboxJumpResultVm {
        self.close_peek_async().await;
        let projection = self.inner.projection.workbench();
        let _ = self.inner.web_surface.open_tab(
            Some(format!("task:{}", target.task_id)),
            &local_task_route(target),
            projection.bot_name(&target.environment_id, &target.bot_id),
        );
        InboxJumpResultVm {
            target: Some(InboxTarget::LocalTask(target.clone()).into()),
            ..InboxJumpResultVm::default()
        }
    }

    /// Shows the Bot in the main area.
    pub(crate) async fn open_bot_async(&self, environment_id: &str, bot_id: &str) {
        self.close_peek_async().await;
        let projection = self.inner.projection.workbench();
        let _ = self.inner.web_surface.open_tab(
            Some(format!("bot:{bot_id}")),
            &bot_route(bot_id, environment_id),
            projection.bot_name(environment_id, bot_id),
        );
    }

    /// Shows the Bot in the main area, then marks a finished, unread task read. The Bot stays open
    /// when the mark fails; the row then stays in `Done` and opening it again retries.
    async fn open_bot_task_async(&self, target: &BotTaskTarget) -> InboxJumpResultVm {
        self.open_bot_async(&target.environment_id, &target.bot_id)
            .await;
        let projection = self.inner.projection.workbench();
        let item = InboxTarget::BotTask(target.clone());
        let finished_unread = projection
            .sidebar_inbox()
            .entries
            .iter()
            .any(|entry| entry.target == item && entry.state == "Done" && entry.unread);
        if finished_unread && let Err(error) = self.mark_bot_task_read_async(target).await {
            tracing::warn!(%error, "Bot task stayed unread after opening it");
        }
        InboxJumpResultVm {
            target: Some(item.into()),
            ..InboxJumpResultVm::default()
        }
    }

    /// Deletes a Bot on the Computer that owns it and closes its page. The Bots stream then takes
    /// its row out of the sidebar.
    pub async fn delete_bot_async(
        &self,
        environment_id: &str,
        bot_id: &str,
    ) -> Result<(), ShellError> {
        let computer = self.inner.layout.reachable_computer(environment_id).await?;
        computer
            .env
            .delete_bot(bot_id)
            .await
            .map_err(|error| ShellError::from_environment(&computer.name, error))?;
        self.inner.web_surface.close_bot_pages(bot_id);
        Ok(())
    }

    /// Marks a Bot task read on the Computer that owns the Bot. The Bots stream then updates the
    /// Inbox.
    async fn mark_bot_task_read_async(&self, target: &BotTaskTarget) -> Result<(), ShellError> {
        let (environment, _) = self
            .inner
            .computers
            .resolve_environment_client(&target.environment_id)
            .await?;
        environment
            .mark_bot_task_read(&target.bot_id, &target.task_id)
            .await
            .map_err(|error| ShellError::Workbench(error.to_string()))
    }

    /// Jumps to a terminal's placed pane in Spaces (or opens Terminal Peek if unplaced), focuses it
    /// without leaking input bytes, and marks its entry read.
    async fn open_terminal_async(
        &self,
        target: &TerminalTarget,
    ) -> Result<InboxJumpResultVm, ShellError> {
        let terminal_id = target.terminal_id.as_str();
        let entry_opt = self.inner.projection.workbench().inbox_entry(target);

        // Try focusing a placed pane in Spaces first.
        let layout_after_focus = self
            .inner
            .layout
            .dispatch_intent_async(LayoutShellIntent::FocusTerminal {
                target: Some(LayoutTarget {
                    environment_id: target.environment_id.clone(),
                    core_id: target.core_id.clone(),
                }),
                terminal_id: terminal_id.to_owned(),
            })
            .await;

        let (pane_id, is_peek) = match layout_after_focus {
            Ok(ref snap)
                if snap
                    .panes
                    .iter()
                    .any(|p| p.terminal_id == terminal_id && p.focused) =>
            {
                let focused_pane_id = snap
                    .panes
                    .iter()
                    .find(|p| p.terminal_id == terminal_id && p.focused)
                    .map(|p| p.pane_id.clone())
                    .unwrap_or_default();
                self.inner.workbench.focus_pane_if_present(&focused_pane_id);
                let _ = self.inner.workbench.sync_store_snapshot();
                (focused_pane_id, false)
            }
            // Its Computer did not answer. A Peek would show the same ID on the Computer in front.
            Err(error) => return Err(error),
            Ok(_) => {
                // Unplaced terminal (e.g., helper agent not in Spaces): open Terminal Peek and focus it.
                let title = entry_opt
                    .as_ref()
                    .map(|e| e.title.clone())
                    .filter(|t| !t.is_empty())
                    .unwrap_or_else(|| terminal_id.to_owned());
                let parent_terminal_id = entry_opt
                    .as_ref()
                    .and_then(|e| e.parent_terminal_id.clone());
                let status = entry_opt
                    .as_ref()
                    .map_or(LayoutAgentState::InProgress, |e| {
                        parse_layout_agent_state(shown_agent_state(e).unwrap_or("Idle"))
                    });
                let _ = self
                    .inner
                    .layout
                    .dispatch_intent_async(LayoutShellIntent::OpenPeek {
                        terminal_id: terminal_id.to_owned(),
                        title: Some(title),
                        parent_terminal_id,
                        parent_title: None,
                        status: Some(status),
                        initial_cols: None,
                        initial_rows: None,
                        helpers: None,
                    })
                    .await?;
                self.inner.workbench.focus_pane_if_present(PEEK_PANE_ID);
                let _ = self.inner.workbench.sync_store_snapshot();
                (String::from(PEEK_PANE_ID), true)
            }
        };

        // Mark opened entry as read on the Host daemon (best-effort if entry has mark metadata).
        if let Some(entry) = entry_opt {
            let _ = self
                .mark_entry_async(InboxMarkActionKind::Read, target, &entry)
                .await;
        }

        Ok(InboxJumpResultVm {
            target: Some(InboxTarget::Terminal(target.clone()).into()),
            pane_id,
            is_peek,
        })
    }

    /// Ends the program of a terminal on the Computer that runs it and takes its entry out of the
    /// list. A tab or a Peek that shows it closes with it; a program that already ended counts as
    /// done.
    pub async fn end_terminal_async(&self, target: &TerminalTarget) -> Result<(), ShellError> {
        let layout = &self.inner.layout;
        let place = LayoutTarget {
            environment_id: target.environment_id.clone(),
            core_id: target.core_id.clone(),
        };
        if !layout
            .end_placed_terminal(place, &target.terminal_id)
            .await?
        {
            let computer = layout.reachable_computer(&target.environment_id).await?;
            computer
                .env
                .end_terminal(&target.environment_id, &target.core_id, &target.terminal_id)
                .await
                .map_err(|error| ShellError::from_environment(&computer.name, error))?;
        }
        self.inner.projection.remove_inbox_entry(target);
        let front = layout.snapshot();
        if front.peek.open
            && front.peek.terminal_id == target.terminal_id
            && front.core_id == target.core_id
            && front.environment_id == target.environment_id
        {
            let _ = layout
                .dispatch_intent_async(LayoutShellIntent::ClosePeek)
                .await;
        }
        Ok(())
    }

    /// Marks a terminal's entry (`read`, `unread`, `snooze`, `unsnooze`, `mute`, `unmute`, `pin`,
    /// `unpin`).
    pub async fn mark_terminal_async(
        &self,
        target: &TerminalTarget,
        action_name: &str,
    ) -> Result<(), ShellError> {
        let action = parse_mark_action(action_name).ok_or_else(|| {
            ShellError::InvalidIntent(format!("unknown inbox mark: {action_name}"))
        })?;
        let entry = self.inner.projection.workbench().inbox_entry(target);
        let entry = entry.ok_or_else(|| {
            ShellError::Workbench(format!(
                "inbox entry not found: {}/{}/{}",
                target.environment_id, target.core_id, target.terminal_id
            ))
        })?;
        self.mark_entry_async(action, target, &entry).await
    }

    fn settled_turns(&self) -> std::sync::MutexGuard<'_, SettledTurns> {
        self.inner
            .settled_turns
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// Marks the entry on the Computer that runs its agent. Fails when that Computer is not
    /// connected: no other one knows the terminal.
    async fn mark_entry_async(
        &self,
        action: InboxMarkActionKind,
        target: &TerminalTarget,
        entry: &InboxEntryDetail,
    ) -> Result<(), ShellError> {
        let host = self
            .inner
            .computers
            .connected_client(&target.environment_id)?;
        // Before the request: its stream update must not make the seen watcher undo the user.
        if matches!(action, InboxMarkActionKind::Unread) {
            self.settled_turns().insert(target.clone(), entry.turn);
        }
        let mark = InboxMarkTarget {
            environment_id: target.environment_id.clone(),
            core_id: entry.core_id.clone(),
            terminal_id: entry.terminal_id.clone(),
            created_at: entry.created_at,
            turn: entry.turn,
            state: entry.state.clone(),
            since: entry.since,
        };
        let _ = host
            .mark_inbox(action, mark)
            .await
            .map_err(|err| ShellError::Workbench(err.to_string()))?;
        if matches!(action, InboxMarkActionKind::Read) {
            self.settled_turns().insert(target.clone(), entry.turn);
        }
        // The row changes now, without waiting for the stream.
        self.inner
            .projection
            .workbench()
            .mark_inbox_entry(target, entry.turn, action);
        Ok(())
    }
}

/// The finished turns the user sees now and has not acknowledged yet. Requests (`Needs you`) stay
/// unread until the user acts on them.
fn seen_targets(
    inbox: &WorkbenchProjection,
    settled: &SettledTurns,
    layout: &LayoutShellSnapshot,
    foreground: bool,
) -> Vec<(TerminalTarget, InboxEntryDetail)> {
    if !foreground || !layout.connected {
        return Vec::new();
    }
    let panes = layout
        .panes
        .iter()
        .filter(|pane| pane.visible && !layout.waiting_pane_ids.contains(&pane.pane_id))
        .map(|pane| pane.terminal_id.as_str());
    let peek = Some(&layout.peek)
        .filter(|peek| peek.open && !peek.loading)
        .map(|peek| peek.terminal_id.as_str());
    panes
        .chain(peek)
        .collect::<BTreeSet<_>>()
        .into_iter()
        .filter_map(|terminal_id| {
            let target = TerminalTarget {
                environment_id: layout.environment_id.clone(),
                core_id: layout.core_id.clone(),
                terminal_id: terminal_id.to_owned(),
            };
            let entry = inbox.inbox_entry(&target)?;
            let unsettled = settled.get(&target) != Some(&entry.turn);
            (entry.group == "Done" && !entry.mark.read && unsettled).then_some((target, entry))
        })
        .collect()
}

fn parse_mark_action(raw: &str) -> Option<InboxMarkActionKind> {
    match raw {
        "read" => Some(InboxMarkActionKind::Read),
        "unread" => Some(InboxMarkActionKind::Unread),
        "snooze" => Some(InboxMarkActionKind::Snooze),
        "unsnooze" => Some(InboxMarkActionKind::Unsnooze),
        "mute" => Some(InboxMarkActionKind::Mute),
        "unmute" => Some(InboxMarkActionKind::Unmute),
        "pin" => Some(InboxMarkActionKind::Pin),
        "unpin" => Some(InboxMarkActionKind::Unpin),
        _ => None,
    }
}

fn parse_layout_agent_state(label: &str) -> LayoutAgentState {
    match label {
        "Needs you" => LayoutAgentState::NeedsYou,
        "In progress" => LayoutAgentState::InProgress,
        "Done" => LayoutAgentState::Done,
        "Error" => LayoutAgentState::Error,
        _ => LayoutAgentState::Idle,
    }
}

#[cfg(test)]
mod tests {
    use sigo_environment_client::InboxMarkInfo;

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
            loan: None,
            environment_id: String::from("env-1"),
            core_id: String::from("core-1"),
            terminal_id: id.to_owned(),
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
            parent_core_id: parent.map(|_| String::from("core-1")),
            parent_terminal_id: parent.map(str::to_owned),
            detached: false,
            cwd: String::new(),
            request: None,
            mark: InboxMarkInfo::default(),
            permission: None,
        }
    }

    fn inbox_of(environment_id: &str, entries: Vec<InboxEntryDetail>) -> WorkbenchProjection {
        let inbox = WorkbenchProjection::default();
        let snapshot = sigo_environment_client::InboxSnapshotInfo {
            entries,
            ..Default::default()
        };
        inbox.set_inbox_snapshot(environment_id, snapshot);
        inbox
    }

    fn pane(terminal_id: &str, visible: bool) -> crate::layout::PaneChromeVm {
        crate::layout::PaneChromeVm {
            pane_id: format!("{terminal_id}-pane"),
            terminal_id: terminal_id.to_owned(),
            title: String::new(),
            agent_state: String::from("Done"),
            control_state: String::from("Controlled"),
            cols: 80,
            rows: 24,
            visible,
            focused: false,
            zoomed: false,
            solo: false,
            exited: false,
            fit_locked: false,
        }
    }

    fn layout_with(panes: Vec<crate::layout::PaneChromeVm>) -> LayoutShellSnapshot {
        LayoutShellSnapshot {
            connected: true,
            environment_id: String::from("env-1"),
            core_id: String::from("core-1"),
            panes,
            ..Default::default()
        }
    }

    fn seen(
        inbox: &WorkbenchProjection,
        layout: &LayoutShellSnapshot,
        foreground: bool,
    ) -> Vec<String> {
        seen_targets(inbox, &SettledTurns::new(), layout, foreground)
            .into_iter()
            .map(|(target, _)| target.terminal_id)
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

        layout.waiting_pane_ids = vec![String::from("shown-pane")];
        assert_eq!(seen(&inbox, &layout, true), NOTHING);
        layout.waiting_pane_ids.clear();

        layout.core_id = String::from("core-2");
        assert_eq!(seen(&inbox, &layout, true), NOTHING);
        layout.core_id = String::from("core-1");

        // The same core and terminal ID on another Computer is another terminal.
        layout.environment_id = String::from("env-2");
        assert_eq!(seen(&inbox, &layout, true), NOTHING);
        layout.environment_id = String::from("env-1");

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
        layout.peek.terminal_id = String::from("helper");
        assert_eq!(seen(&inbox, &layout, true), NOTHING);
        layout.peek.open = true;
        layout.peek.loading = true;
        assert_eq!(seen(&inbox, &layout, true), NOTHING);
        layout.peek.loading = false;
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
            environment_id: environment_id.to_owned(),
            core_id: String::from("core-1"),
            terminal_id: terminal_id.to_owned(),
        }
    }

    /// Controllers with no Host daemon to reach, and one Bot with a finished, unread task.
    fn offline_inbox(runtime: &ShellRuntime) -> (InboxController, BotTaskTarget) {
        let store = crate::state::ShellStore::new();
        let workbench = WorkbenchManager::new(store.clone());
        workbench.allow_local_connection(false);
        let layout = LayoutController::new(workbench.clone());
        let account =
            crate::account::AccountController::from_env_with_override(runtime, store.clone(), None)
                .expect("account");
        let computers = ComputersManager::new(runtime, account.clone(), workbench.clone());
        let web_surface = WebSurfaceController::from_env(
            store.clone(),
            layout.clone(),
            account.clone(),
            computers.clone(),
            crate::shortcuts::ShortcutsController::from_env(),
        );
        let projection = ShellProjectionController::new(
            store,
            account,
            workbench.clone(),
            layout.clone(),
            computers.clone(),
        );
        let state = projection.workbench();
        state.set_shell_flags("connected", true, false);
        state.upsert_computer(sigo_shell_client::ComputerMetadataInput {
            environment_id: String::from("env"),
            is_self: true,
            online: true,
            ..Default::default()
        });
        state.set_computer_bot_inbox(
            "env",
            sigo_environment_client::BotInboxInfo {
                entries: vec![sigo_environment_client::BotInboxEntryInfo {
                    bot_id: String::from("iris"),
                    task_id: String::from("task"),
                    status: String::from("done"),
                    inbox_group: String::from("done"),
                    unread: true,
                    ..Default::default()
                }],
                ..Default::default()
            },
        );
        let target = BotTaskTarget {
            environment_id: String::from("env"),
            bot_id: String::from("iris"),
            task_id: String::from("task"),
        };
        let inbox = InboxController::new(workbench, layout, computers, web_surface, projection);
        (inbox, target)
    }

    #[test]
    fn a_bot_opens_even_when_its_task_cannot_be_marked_read() {
        let runtime = ShellRuntime::new().expect("runtime");
        let (inbox, target) = offline_inbox(&runtime);
        runtime.handle().block_on(async {
            assert!(inbox.mark_bot_task_read_async(&target).await.is_err());
            let item = InboxTarget::BotTask(target);
            let opened = inbox.open_target_async(&item).await.expect("opened");
            assert_eq!(opened.target, Some(item.into()));
            assert!(!opened.is_peek);
        });
        let web = inbox.inner.web_surface.snapshot();
        assert_eq!(web.presentation, WebSurfacePresentation::Page);
        assert_eq!(web.active_route, "/?bot=iris&env=env");
    }

    #[test]
    fn a_local_task_opens_as_a_card_over_the_window() {
        let runtime = ShellRuntime::new().expect("runtime");
        let (inbox, _) = offline_inbox(&runtime);
        let item = InboxTarget::LocalTask(LocalTaskTarget {
            environment_id: String::from("env"),
            bot_id: String::from("iris"),
            task_id: String::from("t1"),
        });
        let opened = runtime.handle().block_on(inbox.open_target_async(&item));
        assert_eq!(opened.expect("opened").target, Some(item.into()));
        let web = inbox.inner.web_surface.snapshot();
        assert_eq!(web.active_route, "/?bot=iris&env=env&task=t1");
        assert!(web.dialog);
    }

    #[test]
    fn a_bot_is_deleted_on_its_computer_and_then_its_page_closes() {
        let runtime = ShellRuntime::new().expect("runtime");
        let (inbox, _) = offline_inbox(&runtime);
        let page = || inbox.inner.web_surface.snapshot().active_tab_id;
        runtime.handle().block_on(async {
            let local = FakeHost::connect("env-local").await;
            let remote = FakeHost::connect("env-remote").await;
            inbox.inner.workbench.bind_environment(local.client);
            let computers = &inbox.inner.computers;
            inbox.inner.layout.attach_computers(computers.clone());
            inbox.open_bot_async("env-remote", "iris").await;

            // Not reached yet, so the Bot is still there and so is its page.
            assert!(inbox.delete_bot_async("env-remote", "iris").await.is_err());
            assert_eq!(page(), "bot:iris");

            computers.add_remote_for_test(
                "env-remote",
                crate::computers::ComputerStatus::Online,
                Some(remote.client),
            );
            inbox
                .delete_bot_async("env-remote", "iris")
                .await
                .expect("deleted");
            assert_eq!(remote.host.row_calls(), ["delete bot iris"]);
            assert_eq!(local.host.row_calls().len(), 0);
        });
        assert_eq!(page(), "");
    }

    /// The same terminal ID, finished and unread, on this computer and on another one.
    fn inbox_with_twins(runtime: &ShellRuntime) -> InboxController {
        let (inbox, _) = offline_inbox(runtime);
        for environment_id in ["env-local", "env-remote"] {
            let mut entry = sample_entry("agent", "Done", "Done", 1, None);
            entry.environment_id = environment_id.to_owned();
            inbox.inner.projection.workbench().set_inbox_snapshot(
                environment_id,
                sigo_environment_client::InboxSnapshotInfo {
                    entries: vec![entry],
                    ..Default::default()
                },
            );
        }
        inbox
    }

    fn mark_of(inbox: &InboxController, environment_id: &str) -> InboxMarkInfo {
        let projection = inbox.inner.projection.workbench();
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
            inbox.inner.workbench.bind_environment(local.client);
            inbox.inner.computers.add_remote_for_test(
                "env-remote",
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
                    .all(|(_, mark)| mark.environment_id == "env-remote")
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
            inbox.inner.workbench.bind_environment(local.client);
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
        let layout = &inbox.inner.layout;
        runtime.handle().block_on(async {
            let local = FakeHost::connect("env-local").await;
            let remote = FakeHost::connect("env-remote").await;
            inbox.inner.workbench.bind_environment(local.client);
            inbox.inner.workbench.window_demand().set_open(true);
            layout.attach_computers(inbox.inner.computers.clone());
            inbox.inner.computers.add_remote_for_test(
                "env-remote",
                crate::computers::ComputerStatus::Online,
                Some(remote.client),
            );

            let agent = target("env-remote", "agent");
            inbox.end_terminal_async(&agent).await.expect("ended");
            // The same Space ID on two Computers is two questions.
            let place = |environment_id: &str| LayoutTarget {
                environment_id: environment_id.to_owned(),
                core_id: String::from("core-1"),
            };
            for environment_id in ["env-remote", "env-local"] {
                let state = layout
                    .worktree_state(place(environment_id), String::from("space"))
                    .await
                    .expect("state");
                assert_eq!(state.path, format!("/{environment_id}/space"));
            }
            layout
                .remove_worktree(place("env-remote"), String::from("space"), false)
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
        let projection = inbox.inner.projection.workbench();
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
        let projection = inbox.inner.projection.workbench();
        assert!(projection.inbox_entry(&agent).is_some());
    }

    #[test]
    fn a_terminal_on_a_computer_out_of_reach_opens_no_peek() {
        let runtime = ShellRuntime::new().expect("runtime");
        let inbox = inbox_with_twins(&runtime);
        let item = InboxTarget::Terminal(target("env-remote", "agent"));
        let opened = runtime.handle().block_on(inbox.open_target_async(&item));
        assert!(opened.is_err());
        assert!(!inbox.inner.layout.snapshot().peek.open);
    }
}
