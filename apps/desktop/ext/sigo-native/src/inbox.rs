//! Safe Inbox and agent-attention controller for `sigo-native` (ADR-0007, ADR-0087, DP-058,
//! SIGO-1056).
//!
//! Exposed to TSX as a dedicated `SigoInbox` `#[module]` with its own reactive signal so live
//! agent attention & Inbox stream updates NEVER re-render terminal panes. Zero `unsafe` code and
//! zero `sigo-protocol` types appear here.

use std::collections::{BTreeMap, BTreeSet};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use nsh_core::prelude::JsObject;
use serde::{Deserialize, Serialize};
use sigo_conversation_client::{
    ConversationTarget, ConversationTransportPort as _, EnvironmentConversationTransport,
    InboxRequestToken,
};
use sigo_environment_client::{
    InboxCursorInfo, InboxEntryDetail, InboxFallbackTerminalInfo, InboxHandoffInfo,
    InboxMarkActionKind, InboxMarkTarget, InboxSnapshotInfo, InboxStreamEvent,
};
use sigo_layout_client::AgentState as LayoutAgentState;
use tokio::sync::watch;

use crate::add_phone::PairingHost;
use crate::computers::ComputersManager;
use crate::layout::{LayoutController, LayoutShellIntent, PEEK_PANE_ID};
use crate::projection::ShellProjectionController;
use crate::runtime::ShellRuntime;
use crate::state::ShellError;
use crate::window::WindowWorkGate;
use crate::workbench::{ConnectedCoreHandle, WorkbenchManager};

const GROUP_ORDER: [&str; 4] = ["Needs you", "Done", "In progress", "Idle"];
const STREAM_RETRY_BACKOFF: Duration = Duration::from_millis(500);

/// Acyclic view-model row for one Inbox agent entry (including nested helper depth).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
#[expect(
    clippy::struct_excessive_bools,
    reason = "flat NSH TSX bridge snapshot: each flag is an independent display fact; reshaping it changes the TSX contract (SIGO-1176 follow-up)"
)]
pub struct InboxEntryVm {
    pub environment_id: String,
    pub core_id: String,
    pub terminal_id: String,
    /// Canonical group label: `"Needs you"`, `"Done"`, `"In progress"`, `"Idle"`, or `"Snoozed"`.
    pub group: String,
    /// Canonical agent state: `"Needs you"`, `"In progress"`, `"Done"`, `"Idle"`, `"Error"`.
    pub state: String,
    pub title: String,
    pub agent: String,
    pub kind: String,
    pub cwd: String,
    pub parent_terminal_id: String,
    /// Nesting depth (`0` for top-level row, `1` for direct helper, `2+` for nested helper).
    pub depth: u32,
    pub unread: bool,
    pub muted: bool,
    pub snoozed: bool,
    pub pinned: bool,
    pub since: u64,
    pub turn: u64,
}

/// Acyclic collapsible group header summary in the Inbox sidebar.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct InboxGroupVm {
    /// Canonical group name (`"Needs you"`, `"Done"`, `"In progress"`, `"Idle"`, `"Snoozed"`).
    pub label: String,
    /// Number of top-level rows in this group.
    pub count: u32,
    /// Whether this group is currently collapsed.
    pub collapsed: bool,
}

/// Fallback terminal row shown when no terminal has reported agent status yet.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct InboxFallbackVm {
    pub environment_id: String,
    pub core_id: String,
    pub terminal_id: String,
    pub title: String,
}

/// Outcome returned when jumping to an Inbox entry or clicking `Next`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct InboxJumpResultVm {
    pub jumped: bool,
    pub core_id: String,
    pub terminal_id: String,
    pub pane_id: String,
    pub is_peek: bool,
}

/// Acyclic, read-only Inbox snapshot exposed to TSX via `SigoInbox.snapshot()`.
///
/// Separate from `ShellSnapshot` and `LayoutShellSnapshot` so Inbox & agent attention updates
/// never re-render terminal panes.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
#[expect(
    clippy::struct_excessive_bools,
    reason = "flat NSH TSX bridge snapshot: each flag is an independent display fact; reshaping it changes the TSX contract (SIGO-1176 follow-up)"
)]
pub struct InboxSnapshotVm {
    pub connected: bool,
    pub inbox_collapsed: bool,
    /// Non-muted, non-snoozed count of `Needs you` entries (shown when Inbox is collapsed).
    pub needs_you_count: u32,
    pub has_fallback: bool,
    pub fallback: Vec<InboxFallbackVm>,
    pub groups: Vec<InboxGroupVm>,
    pub entries: Vec<InboxEntryVm>,
    pub handoff_active: bool,
    pub handoff_terminal_id: String,
    pub handoff_title: String,
    pub handoff_left_at: u64,
    pub handoff_expires_at: u64,
    pub revision: u64,
}

#[derive(Debug, Default)]
struct InboxState {
    connected: bool,
    inbox_collapsed: bool,
    collapsed_groups: BTreeSet<String>,
    entries_by_key: BTreeMap<(String, String), InboxEntryDetail>,
    has_fallback: bool,
    fallback: Vec<InboxFallbackTerminalInfo>,
    handoff: Option<InboxHandoffInfo>,
    cursor: Option<InboxCursorInfo>,
}

struct InboxControllerInner {
    workbench: WorkbenchManager,
    layout: LayoutController,
    state: Mutex<InboxState>,
    snapshot_tx: watch::Sender<InboxSnapshotVm>,
    revision: AtomicU64,
}

#[derive(Clone, JsObject)]
pub struct InboxDeviceApproval {
    pub environment_id: String,
    pub device_id: String,
    pub name: String,
    pub code: String,
    pub expires_at_ms: i64,
}

/// Process-wide Inbox controller driving live `InboxService/StreamInbox` updates and one-click
/// `Next` jump & focus navigation (`DP-058`, SIGO-1056).
#[derive(Clone)]
pub struct InboxController {
    inner: Arc<InboxControllerInner>,
}

impl InboxController {
    /// Creates a new Inbox controller bound to `workbench` and `layout`.
    #[must_use]
    pub fn new(workbench: WorkbenchManager, layout: LayoutController) -> Self {
        let (snapshot_tx, _) = watch::channel(InboxSnapshotVm::default());
        Self {
            inner: Arc::new(InboxControllerInner {
                workbench,
                layout,
                state: Mutex::new(InboxState::default()),
                snapshot_tx,
                revision: AtomicU64::new(0),
            }),
        }
    }

    /// Reads the local Access queue for the sidebar without retaining another copy.
    pub async fn read_device_approvals(&self) -> Result<Vec<InboxDeviceApproval>, ShellError> {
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
        let devices = host
            .client
            .list_owner_devices(timeout)
            .await
            .map_err(|error| ShellError::Workbench(error.to_string()))?;
        if self.inner.workbench.state_dir() != state_dir {
            return Ok(Vec::new());
        }
        Ok(devices
            .approvals
            .into_iter()
            .map(|approval| InboxDeviceApproval {
                environment_id: environment.id.clone(),
                device_id: approval.device_id,
                name: approval.name,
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

    /// Starts observing `WorkbenchManager::subscribe_connected_core()` and streams live Inbox
    /// updates over `InboxService/StreamInbox` (zero steady-state polling).
    pub fn start_auto_attach(&self, runtime: &ShellRuntime) {
        let controller = self.clone();
        let shutdown = runtime.shutdown_token();
        let demand = self.inner.workbench.window_demand();
        let mut connected_rx = self.inner.workbench.subscribe_connected_core();
        let mut window_gate = WindowWorkGate::new(&demand, &shutdown, "inbox.stream");

        runtime.spawn_tracked(async move {
            let mut active_handle = connected_rx.borrow_and_update().clone();
            'outer: loop {
                if shutdown.is_cancelled() {
                    break;
                }
                if !window_gate.enter().await {
                    break;
                }
                if let Some(handle) = active_handle.clone() {
                    let stream_ended_by_core_change = controller
                        .run_stream_until_disconnect(
                            &handle,
                            &mut connected_rx,
                            &mut window_gate,
                            &shutdown,
                        )
                        .await;
                    if stream_ended_by_core_change {
                        active_handle.clone_from(&connected_rx.borrow_and_update());
                        continue;
                    }
                    if !window_gate.is_open() {
                        continue;
                    }
                    // Brief backoff before re-subscribing on transient stream close.
                    tokio::select! {
                        () = shutdown.cancelled() => break 'outer,
                        closed = window_gate.closed() => {
                            if !closed {
                                break 'outer;
                            }
                        }
                        changed = connected_rx.changed() => {
                            if changed.is_err() {
                                break 'outer;
                            }
                            active_handle.clone_from(&connected_rx.borrow_and_update());
                        }
                        () = tokio::time::sleep(STREAM_RETRY_BACKOFF) => {}
                    }
                } else {
                    tokio::select! {
                        () = shutdown.cancelled() => break 'outer,
                        closed = window_gate.closed() => {
                            if !closed {
                                break 'outer;
                            }
                        }
                        changed = connected_rx.changed() => {
                            if changed.is_err() {
                                break 'outer;
                            }
                            active_handle.clone_from(&connected_rx.borrow_and_update());
                        }
                    }
                }
            }
        });
    }

    /// Returns the latest acyclic Inbox snapshot.
    #[must_use]
    pub fn snapshot(&self) -> InboxSnapshotVm {
        self.inner.snapshot_tx.borrow().clone()
    }

    /// Subscribes to Inbox snapshot updates.
    #[must_use]
    pub fn subscribe(&self) -> watch::Receiver<InboxSnapshotVm> {
        self.inner.snapshot_tx.subscribe()
    }

    /// Fetches a fresh Inbox snapshot from the active local Host daemon (`InboxService/GetInbox`).
    pub async fn refresh_async(&self) -> Result<InboxSnapshotVm, ShellError> {
        let Some(env) = self.inner.workbench.local_environment() else {
            return Ok(self.snapshot());
        };
        let snap = env
            .get_inbox_snapshot()
            .await
            .map_err(|err| ShellError::Workbench(err.to_string()))?;
        self.apply_snapshot(snap, None, true);
        Ok(self.snapshot())
    }

    /// Toggles collapsed state of the top-level Inbox section (showing the collapsed `Needs you`
    /// badge per decision 0051).
    pub fn toggle_collapsed(&self) -> InboxSnapshotVm {
        {
            let mut st = self
                .inner
                .state
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            st.inbox_collapsed = !st.inbox_collapsed;
        }
        self.publish_snapshot()
    }

    /// Toggles collapsed state of one Inbox group (`Needs you`, `Done`, `In progress`, `Idle`, `Snoozed`).
    pub fn toggle_group(&self, group: &str) -> InboxSnapshotVm {
        {
            let mut st = self
                .inner
                .state
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            if !st.collapsed_groups.remove(group) {
                let _ = st.collapsed_groups.insert(group.to_owned());
            }
        }
        self.publish_snapshot()
    }

    /// Cycles to the next `Needs you` entry starting from the currently focused terminal, jumps
    /// to its Space/Pane (or opens Terminal Peek if unplaced), focuses it, and marks it read
    /// (`DP-058`, SIGO-1056).
    pub async fn next_needs_you_async(&self) -> Result<InboxJumpResultVm, ShellError> {
        let current_terminal = self.currently_focused_terminal_id();
        let next_target = {
            let st = self
                .inner
                .state
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            pick_next_needs_you(&st.entries_by_key, current_terminal.as_deref())
        };
        let Some((core_id, terminal_id)) = next_target else {
            return Ok(InboxJumpResultVm {
                jumped: false,
                core_id: String::new(),
                terminal_id: String::new(),
                pane_id: String::new(),
                is_peek: false,
            });
        };
        self.open_entry_async(&core_id, &terminal_id).await
    }

    /// Opens an Inbox entry by jumping to its placed pane in Spaces (or opening Terminal Peek if
    /// unplaced), focusing the terminal without leaking input bytes, and marking the entry read.
    pub async fn open_entry_async(
        &self,
        core_id: &str,
        terminal_id: &str,
    ) -> Result<InboxJumpResultVm, ShellError> {
        let entry_opt = {
            let st = self
                .inner
                .state
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            st.entries_by_key
                .get(&(core_id.to_owned(), terminal_id.to_owned()))
                .cloned()
                .or_else(|| {
                    st.entries_by_key
                        .values()
                        .find(|e| e.terminal_id == terminal_id)
                        .cloned()
                })
        };

        // Try focusing a placed pane in Spaces first.
        let layout_after_focus = self
            .inner
            .layout
            .dispatch_intent_async(LayoutShellIntent::FocusTerminal {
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
                if snap.peek.open {
                    let _ = self
                        .inner
                        .layout
                        .dispatch_intent_async(LayoutShellIntent::ClosePeek)
                        .await;
                }
                self.inner.workbench.focus_pane_if_present(&focused_pane_id);
                let _ = self.inner.workbench.sync_store_snapshot();
                (focused_pane_id, false)
            }
            _ => {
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
                        parse_layout_agent_state(&e.state)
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
                .mark_entry_detail_async(InboxMarkActionKind::Read, &entry)
                .await;
        }

        Ok(InboxJumpResultVm {
            jumped: true,
            core_id: core_id.to_owned(),
            terminal_id: terminal_id.to_owned(),
            pane_id,
            is_peek,
        })
    }

    /// Presses `keys` in the terminal of the question a card showed (ADR-0007). The Host checks
    /// that the agent still waits for that very question. Anything but `"Sent"` means nothing was
    /// pressed.
    pub async fn reply_async(
        &self,
        core_id: String,
        terminal_id: String,
        created_at: u64,
        turn: u64,
        blocked_at: u64,
        keys: Vec<String>,
    ) -> Result<String, ShellError> {
        let env = self
            .inner
            .workbench
            .local_environment()
            .ok_or_else(|| ShellError::Workbench(String::from("no local Host")))?;
        let request = InboxRequestToken {
            target: ConversationTarget {
                environment_id: env.snapshot().environment_id,
                core_id,
                terminal_id,
            },
            created_at,
            turn,
            blocked_at,
        };
        EnvironmentConversationTransport::new(env)
            .reply_inbox(request, keys)
            .await
            .map(|outcome| outcome.status.as_str().to_owned())
            .map_err(|err| ShellError::Workbench(err.to_string()))
    }

    /// Ends the program of an entry and takes the entry out of the list. A tab that shows it
    /// closes with it; a program that already ended counts as done.
    pub async fn end_entry_async(
        &self,
        core_id: &str,
        terminal_id: &str,
        computers: &ComputersManager,
        projection: &ShellProjectionController,
    ) -> Result<(), ShellError> {
        let home = projection.environment_of_terminal(core_id, terminal_id);
        if !self
            .inner
            .layout
            .end_placed_terminal(core_id, terminal_id)
            .await?
        {
            let (env, _) = computers
                .resolve_environment_client(home.as_deref().unwrap_or("local"))
                .await
                .map_err(|_| ShellError::not_connected())?;
            env.end_terminal(&env.snapshot().environment_id, core_id, terminal_id)
                .await
                .map_err(ShellError::from_environment)?;
        }
        self.inner
            .state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .entries_by_key
            .remove(&(core_id.to_owned(), terminal_id.to_owned()));
        self.publish_snapshot();
        if let Some(environment_id) = home {
            projection.remove_inbox_entry(&environment_id, core_id, terminal_id);
        }
        Ok(())
    }

    /// Marks an Inbox entry (`read`, `unread`, `snooze`, `unsnooze`, `mute`, `unmute`, `pin`,
    /// `unpin`).
    pub async fn mark_entry_async(
        &self,
        core_id: &str,
        terminal_id: &str,
        action_name: &str,
    ) -> Result<InboxSnapshotVm, ShellError> {
        let action = parse_mark_action(action_name).ok_or_else(|| {
            ShellError::InvalidIntent(format!("unknown inbox mark: {action_name}"))
        })?;
        let entry = {
            let st = self
                .inner
                .state
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            st.entries_by_key
                .get(&(core_id.to_owned(), terminal_id.to_owned()))
                .cloned()
                .or_else(|| {
                    st.entries_by_key
                        .values()
                        .find(|e| e.terminal_id == terminal_id)
                        .cloned()
                })
        }
        .ok_or_else(|| {
            ShellError::Workbench(format!("inbox entry not found: {core_id}/{terminal_id}"))
        })?;
        self.mark_entry_detail_async(action, &entry).await?;
        Ok(self.snapshot())
    }

    async fn mark_entry_detail_async(
        &self,
        action: InboxMarkActionKind,
        entry: &InboxEntryDetail,
    ) -> Result<(), ShellError> {
        if let Some(env) = self.inner.workbench.local_environment() {
            let target = InboxMarkTarget {
                environment_id: entry.environment_id.clone(),
                core_id: entry.core_id.clone(),
                terminal_id: entry.terminal_id.clone(),
                created_at: entry.created_at,
                turn: entry.turn,
                state: entry.state.clone(),
                since: entry.since,
            };
            let _ = env
                .mark_inbox(action, target)
                .await
                .map_err(|err| ShellError::Workbench(err.to_string()))?;
        }
        // Optimistically update local projection so UI reacts without waiting for a poll.
        {
            let mut st = self
                .inner
                .state
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            if let Some(stored) = st
                .entries_by_key
                .get_mut(&(entry.core_id.clone(), entry.terminal_id.clone()))
            {
                match action {
                    InboxMarkActionKind::Read => stored.mark.read = true,
                    InboxMarkActionKind::Unread => stored.mark.read = false,
                    InboxMarkActionKind::Mute => stored.mark.muted = true,
                    InboxMarkActionKind::Unmute => stored.mark.muted = false,
                    InboxMarkActionKind::Pin => stored.mark.pinned = true,
                    InboxMarkActionKind::Unpin => stored.mark.pinned = false,
                    InboxMarkActionKind::Snooze => {
                        stored.mark.snoozed_until = Some(u64::MAX);
                    }
                    InboxMarkActionKind::Unsnooze => stored.mark.snoozed_until = None,
                }
            }
        }
        let _ = self.publish_snapshot();
        Ok(())
    }

    fn currently_focused_terminal_id(&self) -> Option<String> {
        let layout_snap = self.inner.layout.snapshot();
        if layout_snap.peek.open && !layout_snap.peek.terminal_id.is_empty() {
            return Some(layout_snap.peek.terminal_id);
        }
        if let Some(pane) = layout_snap
            .panes
            .iter()
            .find(|p| p.focused && !p.terminal_id.is_empty())
        {
            return Some(pane.terminal_id.clone());
        }
        None
    }

    async fn run_stream_until_disconnect(
        &self,
        handle: &ConnectedCoreHandle,
        connected_rx: &mut watch::Receiver<Option<ConnectedCoreHandle>>,
        window_gate: &mut WindowWorkGate,
        shutdown: &tokio_util::sync::CancellationToken,
    ) -> bool {
        let resume_cursor = self
            .inner
            .state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .cursor
            .clone();

        let mut stream = match handle.env.stream_inbox(resume_cursor).await {
            Ok(s) => s,
            Err(err) => {
                tracing::debug!(error = %err, "StreamInbox open failed; falling back to GetInbox");
                if let Ok(snap) = handle.env.get_inbox_snapshot().await {
                    self.apply_snapshot(snap, None, true);
                }
                return false;
            }
        };

        loop {
            tokio::select! {
                () = shutdown.cancelled() => {
                    stream.close();
                    return false;
                }
                _ = window_gate.closed() => {
                    stream.close();
                    return false;
                }
                changed = connected_rx.changed() => {
                    stream.close();
                    return changed.is_ok();
                }
                next = stream.next_event() => match next {
                    Ok(Some(event)) => self.apply_stream_event(event),
                    Ok(None) => return false,
                    Err(err) => {
                        tracing::debug!(error = %err, "StreamInbox ended");
                        return false;
                    }
                }
            }
        }
    }

    fn apply_stream_event(&self, event: InboxStreamEvent) {
        match event {
            InboxStreamEvent::Snapshot { cursor, snapshot } => {
                self.apply_snapshot(*snapshot, cursor, true);
            }
            InboxStreamEvent::Entry { cursor, entry } => {
                let entry = *entry;
                {
                    let mut st = self
                        .inner
                        .state
                        .lock()
                        .unwrap_or_else(std::sync::PoisonError::into_inner);
                    st.connected = true;
                    if let Some(c) = cursor {
                        st.cursor = Some(c);
                    }
                    st.has_fallback = false;
                    st.fallback.clear();
                    let key = (entry.core_id.clone(), entry.terminal_id.clone());
                    let _ = st.entries_by_key.insert(key, entry);
                }
                let _ = self.publish_snapshot();
            }
            InboxStreamEvent::Removed {
                cursor,
                core_id,
                terminal_id,
                ..
            } => {
                {
                    let mut st = self
                        .inner
                        .state
                        .lock()
                        .unwrap_or_else(std::sync::PoisonError::into_inner);
                    if let Some(c) = cursor {
                        st.cursor = Some(c);
                    }
                    let _ = st.entries_by_key.remove(&(core_id, terminal_id));
                }
                let _ = self.publish_snapshot();
            }
            InboxStreamEvent::Resumed { cursor } => {
                let mut st = self
                    .inner
                    .state
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner);
                st.connected = true;
                if let Some(c) = cursor {
                    st.cursor = Some(c);
                }
            }
        }
    }

    fn apply_snapshot(
        &self,
        snapshot: InboxSnapshotInfo,
        cursor: Option<InboxCursorInfo>,
        connected: bool,
    ) {
        {
            let mut st = self
                .inner
                .state
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            st.connected = connected;
            if let Some(c) = cursor {
                st.cursor = Some(c);
            }
            st.entries_by_key.clear();
            for entry in snapshot.entries {
                let key = (entry.core_id.clone(), entry.terminal_id.clone());
                let _ = st.entries_by_key.insert(key, entry);
            }
            st.has_fallback = snapshot.has_fallback;
            st.fallback = snapshot.fallback;
            st.handoff = snapshot.handoff;
        }
        let _ = self.publish_snapshot();
    }

    fn publish_snapshot(&self) -> InboxSnapshotVm {
        let rev = self.inner.revision.fetch_add(1, Ordering::AcqRel) + 1;
        let vm = {
            let st = self
                .inner
                .state
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            project_inbox_vm(&st, rev)
        };
        let _ = self.inner.snapshot_tx.send_replace(vm.clone());
        vm
    }
}

fn is_entry_snoozed(entry: &InboxEntryDetail) -> bool {
    entry.mark.snoozed_until.is_some()
}

fn effective_group(entry: &InboxEntryDetail) -> &str {
    if is_entry_snoozed(entry) {
        "Snoozed"
    } else {
        entry.group.as_str()
    }
}

fn is_entry_unread(entry: &InboxEntryDetail) -> bool {
    if entry.group == "Idle" || entry.state == "Idle" {
        return false;
    }
    !entry.mark.read
}

fn pick_next_needs_you(
    entries_by_key: &BTreeMap<(String, String), InboxEntryDetail>,
    current_terminal: Option<&str>,
) -> Option<(String, String)> {
    let mut needs_you: Vec<&InboxEntryDetail> = entries_by_key
        .values()
        .filter(|e| e.group == "Needs you" && !e.mark.muted && !is_entry_snoozed(e))
        .collect();
    if needs_you.is_empty() {
        return None;
    }
    // Longest wait first (decision 0169), deterministic tie-break on terminal_id.
    needs_you.sort_by(|a, b| {
        a.since
            .unwrap_or(0)
            .cmp(&b.since.unwrap_or(0))
            .then_with(|| a.terminal_id.cmp(&b.terminal_id))
    });
    let chosen_idx = match current_terminal {
        Some(curr) => needs_you
            .iter()
            .position(|e| e.terminal_id == curr)
            .map_or(0, |idx| (idx + 1) % needs_you.len()),
        None => 0,
    };
    let chosen = needs_you.get(chosen_idx)?;
    Some((chosen.core_id.clone(), chosen.terminal_id.clone()))
}

fn project_inbox_vm(state: &InboxState, revision: u64) -> InboxSnapshotVm {
    let all_entries: Vec<&InboxEntryDetail> = state.entries_by_key.values().collect();
    let entry_keys: BTreeSet<(&str, &str)> = all_entries
        .iter()
        .map(|e| (e.core_id.as_str(), e.terminal_id.as_str()))
        .collect();

    // Map parent `(core_id, terminal_id)` -> direct children whenever the parent exists in Inbox.
    // Detached sub-agent helpers (`detached = true`) always nest under their parent row; only
    // non-detached entries serve as top-level roots (`arrangeInbox` parity).
    let mut children_by_parent: BTreeMap<(&str, &str), Vec<&InboxEntryDetail>> = BTreeMap::new();
    let mut top_level: Vec<&InboxEntryDetail> = Vec::new();
    for entry in &all_entries {
        let parent_key = entry
            .parent_core_id
            .as_deref()
            .zip(entry.parent_terminal_id.as_deref())
            .filter(|k| entry_keys.contains(k));
        if let Some(pk) = parent_key {
            children_by_parent.entry(pk).or_default().push(*entry);
        } else if !entry.detached || entry.group == "Needs you" {
            top_level.push(*entry);
        }
    }

    // Sort children by `since` descending, tie-break by terminal_id.
    for children in children_by_parent.values_mut() {
        children.sort_by(|a, b| {
            b.since
                .unwrap_or(0)
                .cmp(&a.since.unwrap_or(0))
                .then_with(|| a.terminal_id.cmp(&b.terminal_id))
        });
    }

    let needs_you_count = u32::try_from(
        all_entries
            .iter()
            .filter(|e| e.group == "Needs you" && !e.mark.muted && !is_entry_snoozed(e))
            .count(),
    )
    .unwrap_or(u32::MAX);

    let mut groups = Vec::new();
    let mut projected_entries = Vec::new();

    let mut group_order: Vec<&str> = GROUP_ORDER.to_vec();
    if top_level.iter().any(|e| effective_group(e) == "Snoozed") {
        group_order.push("Snoozed");
    }

    for group_label in group_order {
        let mut group_roots: Vec<&InboxEntryDetail> = top_level
            .iter()
            .copied()
            .filter(|e| effective_group(e) == group_label)
            .collect();
        if group_roots.is_empty() {
            continue;
        }
        group_roots.sort_by(|a, b| {
            b.mark
                .pinned
                .cmp(&a.mark.pinned)
                .then_with(|| b.since.unwrap_or(0).cmp(&a.since.unwrap_or(0)))
                .then_with(|| a.terminal_id.cmp(&b.terminal_id))
        });
        let collapsed = state.collapsed_groups.contains(group_label);
        groups.push(InboxGroupVm {
            label: group_label.to_owned(),
            count: u32::try_from(group_roots.len()).unwrap_or(u32::MAX),
            collapsed,
        });
        if !collapsed {
            let mut visited = BTreeSet::new();
            for root in group_roots {
                push_entry_tree(
                    root,
                    group_label,
                    0,
                    &children_by_parent,
                    &mut visited,
                    &mut projected_entries,
                );
            }
        }
    }

    let fallback = state
        .fallback
        .iter()
        .map(|f| InboxFallbackVm {
            environment_id: f.environment_id.clone(),
            core_id: f.core_id.clone(),
            terminal_id: f.terminal_id.clone(),
            title: f.title.clone(),
        })
        .collect();

    let (handoff_active, handoff_terminal_id, handoff_title, handoff_left_at, handoff_expires_at) =
        match state.handoff.as_ref() {
            Some(h) => (
                true,
                h.terminal_id.clone(),
                h.title.clone(),
                h.left_at,
                h.expires_at,
            ),
            None => (false, String::new(), String::new(), 0, 0),
        };

    InboxSnapshotVm {
        connected: state.connected,
        inbox_collapsed: state.inbox_collapsed,
        needs_you_count,
        has_fallback: state.has_fallback,
        fallback,
        groups,
        entries: projected_entries,
        handoff_active,
        handoff_terminal_id,
        handoff_title,
        handoff_left_at,
        handoff_expires_at,
        revision,
    }
}

fn push_entry_tree<'a>(
    entry: &'a InboxEntryDetail,
    group_label: &str,
    depth: u32,
    children_by_parent: &BTreeMap<(&'a str, &'a str), Vec<&'a InboxEntryDetail>>,
    visited: &mut BTreeSet<(&'a str, &'a str)>,
    out: &mut Vec<InboxEntryVm>,
) {
    let key = (entry.core_id.as_str(), entry.terminal_id.as_str());
    if !visited.insert(key) {
        return;
    }
    out.push(InboxEntryVm {
        environment_id: entry.environment_id.clone(),
        core_id: entry.core_id.clone(),
        terminal_id: entry.terminal_id.clone(),
        group: group_label.to_owned(),
        state: entry.state.clone(),
        title: entry.title.clone(),
        agent: entry.agent.clone(),
        kind: entry.kind.clone(),
        cwd: entry.cwd.clone(),
        parent_terminal_id: entry.parent_terminal_id.clone().unwrap_or_default(),
        depth,
        unread: is_entry_unread(entry),
        muted: entry.mark.muted,
        snoozed: is_entry_snoozed(entry),
        pinned: entry.mark.pinned,
        since: entry.since.unwrap_or(0),
        turn: entry.turn,
    });
    if let Some(children) = children_by_parent.get(&key) {
        for child in children {
            push_entry_tree(
                child,
                group_label,
                depth.saturating_add(1),
                children_by_parent,
                visited,
                out,
            );
        }
    }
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

    fn sample_entry(
        id: &str,
        group: &str,
        state: &str,
        since: u64,
        parent: Option<&str>,
    ) -> InboxEntryDetail {
        InboxEntryDetail {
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

    #[test]
    fn groups_orders_needs_you_nests_helpers_and_cycles_next() {
        let mut st = InboxState {
            connected: true,
            ..Default::default()
        };
        for entry in [
            sample_entry("ask-a", "Needs you", "Needs you", 1_000, None),
            sample_entry("ask-b", "Needs you", "Needs you", 2_000, None),
            sample_entry("build", "In progress", "In progress", 1_500, None),
            sample_entry("helper", "In progress", "In progress", 1_600, Some("build")),
            sample_entry(
                "grandchild",
                "In progress",
                "In progress",
                1_700,
                Some("helper"),
            ),
            sample_entry("shipped", "Done", "Done", 1_200, None),
            sample_entry("resting", "Idle", "Idle", 900, None),
        ] {
            st.entries_by_key
                .insert((entry.core_id.clone(), entry.terminal_id.clone()), entry);
        }

        let vm = project_inbox_vm(&st, 1);
        let group_labels: Vec<&str> = vm.groups.iter().map(|g| g.label.as_str()).collect();
        assert_eq!(
            group_labels,
            vec!["Needs you", "Done", "In progress", "Idle"]
        );
        assert_eq!(vm.needs_you_count, 2);

        // Newer Needs you first.
        let needs_you_titles: Vec<&str> = vm
            .entries
            .iter()
            .filter(|e| e.group == "Needs you")
            .map(|e| e.title.as_str())
            .collect();
        assert_eq!(needs_you_titles, vec!["ask-b", "ask-a"]);

        // Helper and grandchild nested with depth 1 and 2 under build.
        let in_progress: Vec<(&str, u32)> = vm
            .entries
            .iter()
            .filter(|e| e.group == "In progress")
            .map(|e| (e.title.as_str(), e.depth))
            .collect();
        assert_eq!(
            in_progress,
            vec![("build", 0), ("helper", 1), ("grandchild", 2)]
        );

        // Idle is never unread; others start unread.
        assert!(
            !vm.entries
                .iter()
                .find(|e| e.title == "resting")
                .unwrap()
                .unread
        );
        assert!(
            vm.entries
                .iter()
                .find(|e| e.title == "ask-b")
                .unwrap()
                .unread
        );

        // Cyclic Next starting from ask-b goes to ask-a, then wraps back to ask-b.
        assert_eq!(
            pick_next_needs_you(&st.entries_by_key, Some("ask-b")),
            Some((String::from("core-1"), String::from("ask-a")))
        );
        assert_eq!(
            pick_next_needs_you(&st.entries_by_key, Some("ask-a")),
            Some((String::from("core-1"), String::from("ask-b")))
        );
    }

    #[test]
    fn muted_and_snoozed_entries_excluded_from_needs_you_badge_and_next() {
        let mut st = InboxState {
            connected: true,
            ..Default::default()
        };
        let mut muted = sample_entry("quiet", "Needs you", "Needs you", 3_000, None);
        muted.mark.muted = true;
        let mut snoozed = sample_entry("later", "Needs you", "Needs you", 2_000, None);
        snoozed.mark.snoozed_until = Some(9_999_999);
        let active = sample_entry("ask", "Needs you", "Needs you", 1_000, None);

        for entry in [muted, snoozed, active] {
            st.entries_by_key
                .insert((entry.core_id.clone(), entry.terminal_id.clone()), entry);
        }

        let vm = project_inbox_vm(&st, 1);
        assert_eq!(vm.needs_you_count, 1);
        assert_eq!(
            pick_next_needs_you(&st.entries_by_key, None),
            Some((String::from("core-1"), String::from("ask")))
        );
        assert!(
            vm.groups
                .iter()
                .any(|g| g.label == "Snoozed" && g.count == 1)
        );
    }
}
