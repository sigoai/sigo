//! Shell view-model snapshots, typed intents, and test capability state for `sigo-native`.

use crate::binding_id::{JsId, OptionalJsId};
pub use crate::bindings::shell::snapshot::{
    PaneSummarySnapshot, ShellConnectionSnapshot, ShellSnapshot, ShellWindowSnapshot,
    TerminalSettingsSnapshot, TrayItemProjection, TrayProjection,
};
use sigo_types::id::{PaneId, TerminalId};
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::{Arc, RwLock};

use serde::{Deserialize, Serialize};
use sigo_environment_client::{ChannelError, EnvironmentClientError, ErrorKind};
use sigo_types::error::codes;
use thiserror::Error;
use tokio::sync::watch;

use crate::layout::refusal;
use crate::menu_probe::MenuItemId;

use crate::terminal_keys::TerminalScrollTarget;

/// Typed failure categories for native `Open as pane` split placement so UI recovery copy never
/// depends on matching error text.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SplitPlacementFailure {
    /// The layout changed before the split could be applied to the target pane.
    TargetChanged,
    /// Transport or ambiguous outcome: reconnect and check the layout before retrying.
    OutcomeUnconfirmed,
    /// Other layout rejection; select an open pane in the target Space and retry.
    Rejected,
}

/// Typed errors returned by `sigo-native` shell and composition root operations.
#[derive(Debug, Error)]
pub enum ShellError {
    /// Failed to initialize the owned Tokio runtime.
    #[error("failed to initialize sigo-native Tokio runtime: {0}")]
    RuntimeInit(String),

    /// Invalid or unrecognized typed intent payload.
    #[error("invalid shell intent: {0}")]
    InvalidIntent(String),

    /// An external URL failed scheme validation (ADR-0087 section 5).
    #[error("external URL scheme is not allowed: {0}")]
    InvalidExternalUrl(String),

    /// Requested pane is not currently mounted in the desktop shell.
    #[error("pane not mounted: {0}")]
    PaneNotFound(String),

    /// Web surface is not currently mounted in the desktop shell.
    #[error("web surface is not mounted")]
    WebViewNotMounted,

    /// Workbench environment or terminal client operation failed.
    #[error("workbench error: {0}")]
    Workbench(String),

    /// Supervision keeps the underlying Environment or workbench error available to callers.
    #[error("workbench error: {0}")]
    Supervisor(#[from] sigo_desktop_supervisor::supervisor::SupervisorError),

    /// A typed split placement failure for `Open as pane`.
    #[error("split placement failed: {detail}")]
    SplitPlacement {
        kind: SplitPlacementFailure,
        detail: String,
    },

    /// A finished sentence that the shell shows as it is. It names the next step.
    #[error("{0}")]
    Notice(String),

    /// User cancelled a native confirmation sheet before contacting the Service.
    #[error("action cancelled by user")]
    ActionCancelled,

    /// Operation requires an active Account session.
    #[error("account session required: {0}")]
    Unauthenticated(String),

    /// Account client or Service operation failed.
    #[error("account operation failed: {0}")]
    Account(String),

    /// Internal state lock was poisoned.
    #[error("sigo-native state lock poisoned")]
    StatePoisoned,
}

impl ShellError {
    /// Keeps the sentence the Host wrote, and says plainly when there was no answer.
    pub(crate) fn from_environment(computer: &str, error: EnvironmentClientError) -> Self {
        Self::Notice(match error {
            old if old.is_unknown_call() => String::from("Update Sigo on that computer first."),
            late if late.is_deadline() => {
                String::from("The computer did not answer in time. Look before you try again.")
            }
            EnvironmentClientError::Channel(
                ChannelError::DeviceRevoked | ChannelError::PermissionDenied(_),
            ) => String::from("The computer does not let this device do that."),
            EnvironmentClientError::Call(call)
                if call.domain.kind == ErrorKind::PermissionDenied
                    && call.domain_code().is_none() =>
            {
                String::from("The computer does not let this device do that.")
            }
            EnvironmentClientError::Call(call) if !call.is_unanswered() => match call.code() {
                code @ (codes::CONTROL_DENIED | codes::CORE_UNAVAILABLE) => {
                    refusal(computer, code, &call.domain.message)
                }
                _ => call.domain.message,
            },
            _ => String::from("The computer did not answer. Try again."),
        })
    }
}

impl Default for ShellSnapshot {
    fn default() -> Self {
        Self {
            window: ShellWindowSnapshot {
                window_title: String::from("Sigo"),
                status_label: String::from("Workbench ready"),
                counter: 0,
                reduced_motion: std::env::var("SIGO_TEST_REDUCED_MOTION")
                    .is_ok_and(|value| value == "1" || value.eq_ignore_ascii_case("true")),
                open_at_login: false,
                last_external_url: String::new(),
            },
            runtime_ready: true,
            automation_active: cfg!(feature = "automation"),
            connection: ShellConnectionSnapshot {
                connection_state: crate::bindings::labels::ConnectionLabel::Disconnected,
                environment_id: OptionalJsId::default(),
                daemon_pid: 0,
            },
            terminal: TerminalSettingsSnapshot {
                terminal_font_family: String::from("JetBrains Mono"),
                terminal_font_size_px: 14,
                terminal_option_as_alt: "true".into(),
                terminal_color_scheme: "theme".into(),
                terminal_copy_on_select: false,
                secure_keyboard_entry: false,
                secure_keyboard_entry_manual: false,
            },
            panes: Vec::new(),
        }
    }
}

/// Typed intents dispatched from TSX or the test-only automation seam.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum ShellIntent {
    /// Update the status label displayed by the shell.
    SetStatusLabel {
        /// New English status label text.
        label: String,
    },
    /// Increment the reactive demo counter.
    IncrementCounter,
    /// Update the window title.
    SetWindowTitle {
        /// New window title.
        title: String,
    },
    /// Toggle reduced motion emulation.
    SetReducedMotion {
        /// Whether reduced motion should be enabled.
        enabled: bool,
    },
    /// Request opening an external URL (`http` / `https` only).
    OpenExternal {
        /// Target URL.
        url: String,
    },
    /// Opens a link the user clicked (`http`, `https`, or `mailto`).
    OpenLink {
        /// Target URL.
        url: String,
    },
    /// Trigger a tray menu action by item identifier.
    TriggerTrayItem {
        /// Tray menu item identifier.
        id: JsId<MenuItemId>,
    },
    /// Connect to the local Host daemon (optional `stateDir` override) and mount discovered terminals.
    ConnectLocal {
        /// Optional override for `SIGO_STATE_DIR`.
        #[serde(rename = "stateDir")]
        state_dir: Option<String>,
    },
    /// Mount a local terminal into a named pane slot.
    MountPane {
        #[serde(rename = "paneId")]
        pane_id: PaneId,
        #[serde(rename = "terminalId")]
        terminal_id: Option<TerminalId>,
        cols: Option<u16>,
        rows: Option<u16>,
        visible: Option<bool>,
        focused: Option<bool>,
    },
    /// Unmount a terminal pane and join its render thread.
    UnmountPane {
        #[serde(rename = "paneId")]
        pane_id: PaneId,
    },
    /// Focus a mounted pane (switches render QoS and active focus state).
    FocusPane {
        #[serde(rename = "paneId")]
        pane_id: PaneId,
    },
    /// Show or hide a mounted pane (hidden panes perform 0 GPU renders while VT keeps feeding).
    SetPaneVisibility {
        #[serde(rename = "paneId")]
        pane_id: PaneId,
        visible: bool,
    },
    /// Send UTF-8 input text directly to a mounted terminal pane.
    SendPaneInput {
        #[serde(rename = "paneId")]
        pane_id: PaneId,
        text: String,
    },
    /// Encode and send a W3C key event through `sigo-vt::KeyEncoder` to a mounted terminal pane.
    SendPaneKey {
        #[serde(rename = "paneId")]
        pane_id: PaneId,
        code: String,
        text: Option<String>,
        mods: Option<u16>,
    },
    /// Resize a mounted terminal pane explicitly.
    ResizePane {
        #[serde(rename = "paneId")]
        pane_id: PaneId,
        cols: u16,
        rows: u16,
    },
    /// Create a new local terminal via `LayoutService/EditLayout` and mount it.
    CreateLocalTerminal {
        command: Option<String>,
        name: Option<String>,
    },
    /// Open or close in-pane terminal search (`Cmd+F` / `Esc`, `NT-04`, `DP-103`).
    SetPaneSearchOpen {
        #[serde(rename = "paneId")]
        pane_id: PaneId,
        open: bool,
    },
    /// Update search query and case sensitivity for a pane (`NT-04`).
    UpdatePaneSearch {
        #[serde(rename = "paneId")]
        pane_id: PaneId,
        query: String,
        #[serde(rename = "caseSensitive")]
        case_sensitive: bool,
    },
    /// Navigate to next or previous search match (`direction > 0` next, `direction < 0` prev).
    NavigatePaneSearch {
        #[serde(rename = "paneId")]
        pane_id: PaneId,
        direction: i8,
    },
    /// Snap a pane's scrollback viewport back to live bottom ("Back to latest", `NT-01`).
    ScrollPaneToBottom {
        #[serde(rename = "paneId")]
        pane_id: PaneId,
    },
    /// Move a pane's scrollback viewport (`"pageUp" | "pageDown" | "top" | "bottom"`).
    ScrollPane {
        #[serde(rename = "paneId")]
        pane_id: PaneId,
        target: TerminalScrollTarget,
    },
    /// Update terminal font family and/or size across all mounted panes (`NT-08`, `DP-080`).
    SetTerminalFont {
        family: Option<String>,
        #[serde(rename = "sizePx")]
        size_px: Option<u16>,
    },
    /// Zoom terminal font (`direction`: `1` = increase, `-1` = decrease, `0` = reset to 14 px).
    StepTerminalFontSize { direction: i8 },
    /// Update macOS Option-as-Alt mode (`"false" | "left" | "right" | "true"`, `DP-102`).
    SetTerminalOptionAsAlt { mode: String },
    /// Choose terminal colors (`"sigo" | "contrast" | "paper" | "theme"`).
    SetTerminalColorScheme { scheme: String },
    /// Turn copy on select on or off for every terminal.
    SetTerminalCopyOnSelect { enabled: bool },
    /// Toggle manual macOS Secure Keyboard Entry (`NT-10`).
    SetSecureKeyboardEntry { enabled: bool },
    /// Trigger one redraw `SIGWINCH` cycle on a controlled pane (`DP-082`).
    RedrawPane {
        #[serde(rename = "paneId")]
        pane_id: PaneId,
    },
    /// Set keyboard access mode (`"input"` or `"output"`, `DP-101`).
    SetPaneKeyboardAccess {
        #[serde(rename = "paneId")]
        pane_id: PaneId,
        mode: String,
    },
    /// Close active File Peek (`DP-083`).
    CloseFilePeek,
    /// Explicitly take write control of an `Observing` pane (`SIGO-1056`).
    TakeControl {
        #[serde(rename = "paneId")]
        pane_id: PaneId,
    },
    /// Leave the terminal workbench view, releasing all mounts and viewer presence immediately (`DP-075`).
    LeaveTerminalView,
    /// Reset mutable shell and test-capability state to initial defaults.
    Reset,
}

/// Grid text snapshot for a mounted terminal pane (populated when `sigo-terminal-client` mounts panes).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaneGridSnapshot {
    /// Stable pane identifier.
    pub pane_id: PaneId,
    /// Terminal column count.
    pub cols: u16,
    /// Terminal row count.
    pub rows: u16,
    /// Visible grid rows without trailing control sequences.
    pub lines: Vec<String>,
    /// Joined grid text separated by newlines.
    pub text: String,
}

/// The `last_take` word of [`PaneMetricsSnapshot`].
pub(crate) fn last_take_label(pane: &sigo_terminal_client::TerminalPane) -> String {
    use sigo_terminal_client::TakeOutcome;
    match pane.control_snapshot().last_take_outcome {
        TakeOutcome::None => "none",
        TakeOutcome::Taken => "taken",
        TakeOutcome::Conflict => "conflict",
        TakeOutcome::Unavailable => "unavailable",
    }
    .to_owned()
}

/// Live render and stream metrics for a mounted pane (exposed via test-only automation seam).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaneMetricsSnapshot {
    pub pane_id: PaneId,
    pub terminal_id: OptionalJsId<TerminalId>,
    pub cols: u16,
    pub rows: u16,
    pub visible: bool,
    pub focused: bool,
    pub control_state: String,
    /// Host daemon's answer to the pane's last control take, kept across remounts: `none`, `taken`,
    /// `conflict` or `unavailable`.
    pub last_take: String,
    pub render_count: u64,
    pub render_thread_alive: bool,
    pub last_present_us: u32,
    /// Number of times `sigo.pane` mounted/attached for this `pane_id` (SIGO-1117 zero-rebuild).
    #[serde(default)]
    pub mount_count: u64,
    /// Number of times a dedicated render thread spawned for this `pane_id` (SIGO-1117 zero-rebuild).
    #[serde(default)]
    pub render_thread_spawn_count: u64,
    pub output_bytes: u64,
    pub input_bytes: u64,
}

/// Stable action keys carried by tray projection items.
pub mod tray_action {
    use crate::bindings::shell::snapshot::TrayItemAction;
    pub const NONE: TrayItemAction = TrayItemAction::None;
    pub const OPEN_WINDOW: TrayItemAction = TrayItemAction::OpenWindow;
    pub const TURN_OFF: TrayItemAction = TrayItemAction::TurnOff;
    pub const TURN_ON: TrayItemAction = TrayItemAction::TurnOn;
    pub const RECONNECT: TrayItemAction = TrayItemAction::Reconnect;
    pub const SIGN_IN: TrayItemAction = TrayItemAction::SignIn;
    pub const NEW_AGENT: TrayItemAction = TrayItemAction::NewAgent;
    pub const UPDATE_DOWNLOAD: TrayItemAction = TrayItemAction::UpdateDownload;
    pub const UPDATE_INSTALL: TrayItemAction = TrayItemAction::UpdateInstall;
    pub const UPDATE_OPEN_DOWNLOAD: TrayItemAction = TrayItemAction::UpdateOpenDownload;
    pub const QUIT: TrayItemAction = TrayItemAction::Quit;
}

impl Default for TrayProjection {
    fn default() -> Self {
        Self {
            status: String::from("idle"),
            dimmed: true,
            items: vec![
                TrayItemProjection {
                    id: MenuItemId::from_static("open-sigo").into(),
                    label: String::from("Open Sigo"),
                    enabled: true,
                    action: tray_action::OPEN_WINDOW,
                },
                TrayItemProjection {
                    id: MenuItemId::from_static("quit-sigo").into(),
                    label: String::from("Quit Sigo"),
                    enabled: true,
                    action: tray_action::QUIT,
                },
            ],
        }
    }
}

impl From<&TraySnapshot> for TrayProjection {
    fn from(snapshot: &TraySnapshot) -> Self {
        Self {
            status: snapshot.status.clone(),
            dimmed: snapshot.dimmed,
            items: snapshot.items.clone(),
        }
    }
}

/// Current tray probe snapshot (displayed projection plus automation diagnostics).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TraySnapshot {
    /// Current tray status indicator (`"idle"`, `"attention"`, `"offline"`).
    pub status: String,
    /// The terminals of this computer are off, or not there yet.
    pub dimmed: bool,
    /// Ordered menu labels matching `trayLabels()` in the Electron fixture.
    pub labels: Vec<String>,
    /// Structured menu items.
    pub items: Vec<TrayItemProjection>,
    /// Ordered log of clicked tray item ids.
    pub clicked_ids: Vec<JsId<MenuItemId>>,
}

impl Default for TraySnapshot {
    fn default() -> Self {
        let items = TrayProjection::default().items;
        let labels = items.iter().map(|item| item.label.clone()).collect();
        Self {
            status: String::from("idle"),
            dimmed: true,
            labels,
            items,
            clicked_ids: Vec::new(),
        }
    }
}

/// Hook registry for pluggable pane grid queries and Web surface script evaluation.
#[derive(Debug, Default)]
pub struct AutomationHooksState {
    /// Optional registered pane snapshots keyed by pane id.
    pub panes: BTreeMap<PaneId, PaneGridSnapshot>,
    /// Optional registered Web surface evaluation results (populated by `sigo.webview` in later tickets).
    pub web_surface_mounted: bool,
    /// Test-mode isolated keychain entries (never touches macOS Keychain).
    pub test_keychain: BTreeMap<String, String>,
    /// Captured `openExternal` and `openLink` URLs in invocation order.
    pub opened_urls: Vec<String>,
    /// Captured `/usr/bin/open` arguments of local file actions in invocation order.
    pub local_file_opens: Vec<Vec<String>>,
    /// Answer of the file picker of `Insert file...`; `None` cancels it.
    pub open_panel_file: Option<PathBuf>,
    /// Tray status and menu items probe state.
    pub tray: TraySnapshot,
}

#[derive(Debug)]
struct InnerState {
    snapshot: ShellSnapshot,
    hooks: AutomationHooksState,
}

/// Thread-safe shell state store with a `tokio::sync::watch` publisher for reactive NSH updates.
#[derive(Clone)]
pub struct ShellStore {
    inner: Arc<RwLock<InnerState>>,
    window_tx: watch::Sender<ShellWindowSnapshot>,
    connection_tx: watch::Sender<ShellConnectionSnapshot>,
    terminal_tx: watch::Sender<TerminalSettingsSnapshot>,
    panes_tx: watch::Sender<Vec<PaneSummarySnapshot>>,
    quit_tx: watch::Sender<bool>,
    tray_projection_tx: watch::Sender<TrayProjection>,
}

fn publish_changed<T: Clone + PartialEq>(sender: &watch::Sender<T>, next: &T) {
    sender.send_if_modified(|last| {
        if last == next {
            return false;
        }
        last.clone_from(next);
        true
    });
}

impl Default for ShellStore {
    fn default() -> Self {
        Self::new()
    }
}

impl ShellStore {
    /// Creates a new shell store initialized with default snapshot and capability hooks.
    pub fn new() -> Self {
        let snapshot = ShellSnapshot::default();
        let (window_tx, _) = watch::channel(snapshot.window.clone());
        let (connection_tx, _) = watch::channel(snapshot.connection.clone());
        let (terminal_tx, _) = watch::channel(snapshot.terminal.clone());
        let (panes_tx, _) = watch::channel(snapshot.panes.clone());
        let (quit_tx, _) = watch::channel(false);
        let hooks = AutomationHooksState::default();
        let (tray_projection_tx, _) = watch::channel(TrayProjection::from(&hooks.tray));
        Self {
            inner: Arc::new(RwLock::new(InnerState { snapshot, hooks })),
            window_tx,
            connection_tx,
            terminal_tx,
            panes_tx,
            quit_tx,
            tray_projection_tx,
        }
    }

    /// Returns the latest view-model snapshot.
    pub fn snapshot(&self) -> Result<ShellSnapshot, ShellError> {
        let guard = self.inner.read().map_err(|_| ShellError::StatePoisoned)?;
        Ok(guard.snapshot.clone())
    }

    pub fn subscribe_window(&self) -> watch::Receiver<ShellWindowSnapshot> {
        self.window_tx.subscribe()
    }

    pub fn subscribe_connection(&self) -> watch::Receiver<ShellConnectionSnapshot> {
        self.connection_tx.subscribe()
    }

    pub fn subscribe_terminal(&self) -> watch::Receiver<TerminalSettingsSnapshot> {
        self.terminal_tx.subscribe()
    }

    pub fn subscribe_panes(&self) -> watch::Receiver<Vec<PaneSummarySnapshot>> {
        self.panes_tx.subscribe()
    }

    // Publish under the write guard so concurrent updates cannot arrive out of order.
    fn publish(&self, snapshot: &ShellSnapshot) {
        publish_changed(&self.window_tx, &snapshot.window);
        publish_changed(&self.connection_tx, &snapshot.connection);
        publish_changed(&self.terminal_tx, &snapshot.terminal);
        publish_changed(&self.panes_tx, &snapshot.panes);
    }

    /// Subscribes to graceful app quit requests.
    pub fn subscribe_quit(&self) -> watch::Receiver<bool> {
        self.quit_tx.subscribe()
    }

    /// Returns the latest typed tray projection.
    #[must_use]
    pub fn tray_projection(&self) -> TrayProjection {
        self.tray_projection_tx.borrow().clone()
    }

    /// Subscribes to typed tray projection changes (notified only when displayed state changes).
    #[must_use]
    pub fn subscribe_tray_projection(&self) -> watch::Receiver<TrayProjection> {
        self.tray_projection_tx.subscribe()
    }

    /// Requests graceful application exit.
    pub fn request_app_quit(&self) {
        let _ = self.quit_tx.send_replace(true);
    }

    /// Seeds initial snapshot fields at boot.
    pub fn seed_initial_workbench(
        &self,
        f: impl FnOnce(&mut ShellSnapshot),
    ) -> Result<(), ShellError> {
        let mut guard = self.inner.write().map_err(|_| ShellError::StatePoisoned)?;
        f(&mut guard.snapshot);
        self.publish(&guard.snapshot);
        Ok(())
    }

    /// Updates workbench projection fields (connection state, environment id, daemon pid, panes)
    /// atomically and broadcasts the new snapshot to NSH subscribers.
    pub fn update_workbench(
        &self,
        f: impl FnOnce(&mut ShellSnapshot),
    ) -> Result<ShellSnapshot, ShellError> {
        let mut guard = self.inner.write().map_err(|_| ShellError::StatePoisoned)?;
        f(&mut guard.snapshot);
        self.publish(&guard.snapshot);
        Ok(guard.snapshot.clone())
    }

    /// Applies a pure shell intent and broadcasts the updated snapshot to NSH subscribers.
    pub fn dispatch(&self, intent: ShellIntent) -> Result<ShellSnapshot, ShellError> {
        let mut guard = self.inner.write().map_err(|_| ShellError::StatePoisoned)?;
        match intent {
            ShellIntent::SetStatusLabel { label } => {
                guard.snapshot.window.status_label = label;
            }
            ShellIntent::IncrementCounter => {
                guard.snapshot.window.counter = guard.snapshot.window.counter.saturating_add(1);
            }
            ShellIntent::SetWindowTitle { title } => {
                guard.snapshot.window.window_title = title;
            }
            ShellIntent::SetReducedMotion { enabled } => {
                guard.snapshot.window.reduced_motion = enabled;
            }
            ShellIntent::OpenExternal { url } => {
                validate_external_url(&url)?;
                guard.hooks.opened_urls.push(url.clone());
                guard.snapshot.window.last_external_url = url;
            }
            ShellIntent::OpenLink { url } => {
                validate_link_url(&url)?;
                guard.hooks.opened_urls.push(url.clone());
                guard.snapshot.window.last_external_url = url;
            }
            ShellIntent::TriggerTrayItem { id } => {
                guard.hooks.tray.clicked_ids.push(id.clone());
                guard.snapshot.window.status_label = format!("Tray action: {}", id.as_str());
            }
            ShellIntent::Reset => {
                guard.snapshot = ShellSnapshot::default();
                guard.hooks = AutomationHooksState::default();
                let projection = TrayProjection::from(&guard.hooks.tray);
                self.publish_tray_projection(projection);
            }
            ShellIntent::ConnectLocal { .. }
            | ShellIntent::MountPane { .. }
            | ShellIntent::UnmountPane { .. }
            | ShellIntent::FocusPane { .. }
            | ShellIntent::SetPaneVisibility { .. }
            | ShellIntent::SendPaneInput { .. }
            | ShellIntent::SendPaneKey { .. }
            | ShellIntent::ResizePane { .. }
            | ShellIntent::CreateLocalTerminal { .. }
            | ShellIntent::SetPaneSearchOpen { .. }
            | ShellIntent::UpdatePaneSearch { .. }
            | ShellIntent::NavigatePaneSearch { .. }
            | ShellIntent::ScrollPaneToBottom { .. }
            | ShellIntent::SetTerminalFont { .. }
            | ShellIntent::StepTerminalFontSize { .. }
            | ShellIntent::SetTerminalOptionAsAlt { .. }
            | ShellIntent::SetTerminalColorScheme { .. }
            | ShellIntent::SetTerminalCopyOnSelect { .. }
            | ShellIntent::SetSecureKeyboardEntry { .. }
            | ShellIntent::RedrawPane { .. }
            | ShellIntent::ScrollPane { .. }
            | ShellIntent::SetPaneKeyboardAccess { .. }
            | ShellIntent::CloseFilePeek
            | ShellIntent::TakeControl { .. }
            | ShellIntent::LeaveTerminalView => {
                return Err(ShellError::InvalidIntent(String::from(
                    "workbench intent must be dispatched through WorkbenchManager",
                )));
            }
        }
        self.publish(&guard.snapshot);
        Ok(guard.snapshot.clone())
    }

    /// Parses a JSON-encoded `ShellIntent` and dispatches it.
    pub fn dispatch_json(&self, intent_json: &str) -> Result<ShellSnapshot, ShellError> {
        let intent: ShellIntent = serde_json::from_str(intent_json).map_err(|err| {
            ShellError::InvalidIntent(format!("{err} Refresh the workbench and try again."))
        })?;
        self.dispatch(intent)
    }

    /// Reads a pane grid snapshot by pane identifier.
    pub fn pane_grid_text(&self, pane_id: &PaneId) -> Result<PaneGridSnapshot, ShellError> {
        let guard = self.inner.read().map_err(|_| ShellError::StatePoisoned)?;
        guard
            .hooks
            .panes
            .get(pane_id)
            .cloned()
            .ok_or_else(|| ShellError::PaneNotFound(pane_id.to_string()))
    }

    /// Updates a pane grid snapshot (called by terminal pane mounts).
    pub fn set_pane_grid(&self, grid: PaneGridSnapshot) -> Result<(), ShellError> {
        let mut guard = self.inner.write().map_err(|_| ShellError::StatePoisoned)?;
        guard.hooks.panes.insert(grid.pane_id.clone(), grid);
        Ok(())
    }

    /// Mutates tray state and publishes the typed projection only when displayed fields change.
    pub fn with_tray_mut(
        &self,
        f: impl FnOnce(&mut TraySnapshot),
    ) -> Result<TraySnapshot, ShellError> {
        let mut guard = self.inner.write().map_err(|_| ShellError::StatePoisoned)?;
        f(&mut guard.hooks.tray);
        let tray = guard.hooks.tray.clone();
        self.publish_tray_projection(TrayProjection::from(&tray));
        Ok(tray)
    }

    fn publish_tray_projection(&self, projection: TrayProjection) {
        let _ = self.tray_projection_tx.send_if_modified(|current| {
            if *current == projection {
                false
            } else {
                *current = projection;
                true
            }
        });
    }

    /// Runs a closure with mutable access to test capability hook state.
    pub fn with_hooks_mut<R>(
        &self,
        f: impl FnOnce(&mut AutomationHooksState) -> R,
    ) -> Result<R, ShellError> {
        let mut guard = self.inner.write().map_err(|_| ShellError::StatePoisoned)?;
        Ok(f(&mut guard.hooks))
    }

    /// Runs a closure with read access to test capability hook state.
    pub fn with_hooks<R>(
        &self,
        f: impl FnOnce(&AutomationHooksState) -> R,
    ) -> Result<R, ShellError> {
        let guard = self.inner.read().map_err(|_| ShellError::StatePoisoned)?;
        Ok(f(&guard.hooks))
    }
}

/// Validates a URL the app opens by itself, such as account sign-in and update pages: `http` and
/// `https` only (ADR-0087 section 5). Links the user clicks use [`validate_link_url`].
pub fn validate_external_url(url: &str) -> Result<(), ShellError> {
    let trimmed = url.trim();
    if trimmed.starts_with("https://") || trimmed.starts_with("http://") {
        Ok(())
    } else {
        Err(ShellError::InvalidExternalUrl(trimmed.to_owned()))
    }
}

/// Validates a link the user clicked in a terminal or Web surface: `http`, `https`, or `mailto`
/// (ADR-0087 section 5).
pub fn validate_link_url(url: &str) -> Result<(), ShellError> {
    if sigo_terminal_client::is_allowed_link_url(url) {
        Ok(())
    } else {
        Err(ShellError::InvalidExternalUrl(url.trim().to_owned()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_clicked_links_may_open_mail() {
        let store = ShellStore::new();
        let mail = || String::from("mailto:a@b.c");
        assert!(matches!(
            store.dispatch(ShellIntent::OpenExternal { url: mail() }),
            Err(ShellError::InvalidExternalUrl(_))
        ));
        store
            .dispatch(ShellIntent::OpenLink { url: mail() })
            .expect("clicked mail link opens");
        for url in [
            "javascript:alert(1)",
            "file:///etc/passwd",
            "data:text/html,hi",
        ] {
            assert!(matches!(
                store.dispatch(ShellIntent::OpenLink {
                    url: url.to_owned()
                }),
                Err(ShellError::InvalidExternalUrl(_))
            ));
        }
        let urls = store.with_hooks(|hooks| hooks.opened_urls.clone()).unwrap();
        assert_eq!(urls, [mail()]);
    }
}
