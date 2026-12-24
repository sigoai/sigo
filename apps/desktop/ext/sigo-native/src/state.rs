//! Shell view-model snapshots, typed intents, and test capability state for `sigo-native`.

use std::collections::BTreeMap;
use std::sync::{Arc, RwLock};

use nsh_core::prelude::JsObject;
use serde::{Deserialize, Serialize};
use sigo_environment_client::EnvironmentClientError;
use sigo_layout_client::LayoutClientError;
use thiserror::Error;
use tokio::sync::watch;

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

    /// An external URL failed scheme validation (`http` and `https` only per ADR-0087 section 5).
    #[error("external URL must use http or https scheme: {0}")]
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

    /// A typed split placement failure for `Open as pane`.
    #[error("split placement failed: {detail}")]
    SplitPlacement {
        kind: SplitPlacementFailure,
        detail: String,
    },

    /// A finished sentence that the shell shows as it is.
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
    pub(crate) fn not_connected() -> Self {
        Self::Notice(String::from("This computer is not connected."))
    }

    /// Keeps the sentence the Host wrote, and says plainly when there was no answer.
    pub(crate) fn from_environment(error: EnvironmentClientError) -> Self {
        Self::Notice(match error {
            old if old.is_unknown_call() => String::from("Update Sigo on that computer first."),
            EnvironmentClientError::Domain { message, .. } => message,
            EnvironmentClientError::DeadlineExceeded => {
                String::from("The computer did not answer in time. Look before you try again.")
            }
            EnvironmentClientError::DeviceRevoked | EnvironmentClientError::PermissionDenied(_) => {
                String::from("The computer does not let this device do that.")
            }
            _ => String::from("The computer did not answer. Try again."),
        })
    }

    pub(crate) fn from_layout(error: LayoutClientError) -> Self {
        Self::Notice(match error {
            LayoutClientError::Domain { message, .. } => message,
            LayoutClientError::ConflictExhausted { .. } => {
                String::from("The layout changed meanwhile. Try again.")
            }
            _ => String::from("The computer did not answer. Try again."),
        })
    }
}

/// Acyclic view-model summary for one mounted terminal pane (zero terminal bytes).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
#[expect(
    clippy::struct_excessive_bools,
    reason = "flat NSH TSX bridge snapshot: each flag is an independent display fact; reshaping it changes the TSX contract (SIGO-1176 follow-up)"
)]
pub struct PaneSummarySnapshot {
    /// Stable UI pane identifier (e.g. `"pane-0"`).
    pub pane_id: String,
    /// Backing terminal identifier in `herdr-core`.
    pub terminal_id: String,
    /// Coalesced terminal title.
    pub title: String,
    /// Current terminal columns.
    pub cols: u16,
    /// Current terminal rows.
    pub rows: u16,
    /// Whether the pane surface is visible (hidden panes perform 0 GPU renders).
    pub visible: bool,
    /// Whether this pane currently holds focus.
    pub focused: bool,
    /// Canonical control state label (`Mounting`, `Observing`, `Taking`, `Controlled`, `Unmounted`).
    pub control_state: String,
    /// Whether this pane is suppressing input while the terminal reconnects.
    pub input_gated: bool,
    /// Display name of the other holder when `Observing` (empty when none or controlled).
    pub other_holder: String,
    /// Display names of other viewers currently observing this terminal (`DP-075`).
    pub viewers: Vec<String>,
    /// Canonical observer presence label (e.g. `"iPhone is observing"`), or empty when alone.
    pub viewer_presence_label: String,
    /// Rows currently scrolled back from live bottom (`0` = pinned at latest).
    pub scrollback_rows_from_bottom: u64,
    /// True when the viewport is pinned to the live bottom.
    pub at_bottom: bool,
    /// Whether the in-pane search bar is open.
    pub search_open: bool,
    /// Current search query string.
    pub search_query: String,
    /// Whether terminal search is case sensitive.
    pub search_case_sensitive: bool,
    /// Total search matches found across scrollback + screen.
    pub search_match_total: u32,
    /// 1-based active search match index (`0` when no matches).
    pub search_active_index: u32,
    /// Current terminal font family.
    pub font_family: String,
    /// Current terminal font size in CSS pixels (`10..=20`).
    pub font_size_px: u16,
    /// Whether the VT currently reports password/no-echo input (`NT-10`).
    pub password_input: bool,
    /// Active keyboard access mode (`"input"` or `"output"`, `DP-101`).
    pub keyboard_access: String,
    /// Whether this pane targets a Remote machine (`hc machine` alias).
    pub is_remote_machine: bool,
    /// Active Kitty graphics placements currently tracked in `sigo-vt`.
    pub kitty_placement_count: u32,
}

/// Acyclic, read-only view-model snapshot exposed from Rust to NSH TSX as a reactive signal.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
#[expect(
    clippy::struct_excessive_bools,
    reason = "flat NSH TSX bridge snapshot: each flag is an independent display fact; reshaping it changes the TSX contract (SIGO-1176 follow-up)"
)]
pub struct ShellSnapshot {
    /// Window title shown in the desktop shell.
    pub window_title: String,
    /// Current status copy displayed in the shell skeleton.
    pub status_label: String,
    /// Monotonically increasing intent counter proving live Rust-to-TSX reactivity.
    pub counter: u32,
    /// Snapshot revision incremented on every state mutation.
    pub revision: u64,
    /// Whether reduced motion mode is active.
    pub reduced_motion: bool,
    /// Whether login-item auto-launch is enabled (or stubbed in test mode).
    pub open_at_login: bool,
    /// Most recent external URL captured or opened, or empty when none.
    pub last_external_url: String,
    /// Whether the owned Tokio runtime is ready.
    pub runtime_ready: bool,
    /// Whether the test-only automation seam is compiled in and active.
    pub automation_active: bool,
    /// Local environment connection state (`disconnected`, `connecting`, `connected`, `reconnecting`, `failed`).
    pub connection_state: String,
    /// Connected local environment identifier, or empty while disconnected.
    pub environment_id: String,
    /// Connected Host daemon PID, or `0` while disconnected.
    pub daemon_pid: u64,
    /// Global terminal font family (`NT-08`, `DP-080`).
    pub terminal_font_family: String,
    /// Global terminal font size in CSS pixels (`10..=20`, `NT-08`, `DP-080`).
    pub terminal_font_size_px: u16,
    /// macOS Option-as-Alt mode (`"false"`, `"left"`, `"right"`, `"true"`, `DP-102`).
    pub terminal_option_as_alt: String,
    /// Terminal colors (`"sigo"`, `"contrast"`, `"paper"`, or `"theme"` to follow the app theme).
    pub terminal_color_scheme: String,
    /// Whether finishing a mouse selection in a terminal copies it.
    pub terminal_copy_on_select: bool,
    /// Whether macOS Secure Keyboard Entry is currently active (`NT-10`).
    pub secure_keyboard_entry: bool,
    /// Whether the user turned Secure Keyboard Entry on, focused terminal or not.
    pub secure_keyboard_entry_manual: bool,
    /// Whether File Peek is open (`DP-083`, `DP-084`).
    pub file_peek_open: bool,
    /// Resolved path currently shown in File Peek (empty when closed).
    pub file_peek_path: String,
    /// Whether File Peek permits "Open externally" (true only for local files, `DP-083`).
    pub file_peek_can_open_externally: bool,
    /// Mounted terminal panes rendered by `sigo.pane` components.
    pub panes: Vec<PaneSummarySnapshot>,
}

impl Default for ShellSnapshot {
    fn default() -> Self {
        Self {
            window_title: String::from("Sigo"),
            status_label: String::from("Workbench ready"),
            counter: 0,
            revision: 0,
            reduced_motion: std::env::var("SIGO_TEST_REDUCED_MOTION")
                .is_ok_and(|value| value == "1" || value.eq_ignore_ascii_case("true")),
            open_at_login: false,
            last_external_url: String::new(),
            runtime_ready: true,
            automation_active: cfg!(feature = "automation"),
            connection_state: String::from("disconnected"),
            environment_id: String::new(),
            daemon_pid: 0,
            terminal_font_family: String::from("JetBrains Mono"),
            terminal_font_size_px: 14,
            terminal_option_as_alt: String::from("true"),
            terminal_color_scheme: String::from("theme"),
            terminal_copy_on_select: false,
            secure_keyboard_entry: false,
            secure_keyboard_entry_manual: false,
            file_peek_open: false,
            file_peek_path: String::new(),
            file_peek_can_open_externally: false,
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
    /// Reveal a local Space folder in macOS Finder (`SIGO-1105`).
    RevealInFinder {
        /// Local filesystem path to reveal.
        path: String,
    },
    /// Update login-item auto-launch preference.
    SetLoginItem {
        /// Whether Sigo opens at login.
        open_at_login: bool,
    },
    /// Request quitting the app (captured by quit dialog stub in test mode).
    RequestQuit {
        /// Optional reason describing why quit confirmation was triggered.
        reason: Option<String>,
    },
    /// Trigger a tray menu action by item identifier.
    TriggerTrayItem {
        /// Tray menu item identifier.
        id: String,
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
        pane_id: String,
        #[serde(rename = "terminalId")]
        terminal_id: Option<String>,
        cols: Option<u16>,
        rows: Option<u16>,
        visible: Option<bool>,
        focused: Option<bool>,
        #[serde(rename = "autoTake", default)]
        auto_take: Option<bool>,
    },
    /// Unmount a terminal pane and join its render thread.
    UnmountPane {
        #[serde(rename = "paneId")]
        pane_id: String,
    },
    /// Focus a mounted pane (switches render QoS and active focus state).
    FocusPane {
        #[serde(rename = "paneId")]
        pane_id: String,
    },
    /// Show or hide a mounted pane (hidden panes perform 0 GPU renders while VT keeps feeding).
    SetPaneVisibility {
        #[serde(rename = "paneId")]
        pane_id: String,
        visible: bool,
    },
    /// Send UTF-8 input text directly to a mounted terminal pane.
    SendPaneInput {
        #[serde(rename = "paneId")]
        pane_id: String,
        text: String,
    },
    /// Encode and send a W3C key event through `sigo-vt::KeyEncoder` to a mounted terminal pane.
    SendPaneKey {
        #[serde(rename = "paneId")]
        pane_id: String,
        code: String,
        text: Option<String>,
        mods: Option<u16>,
    },
    /// Resize a mounted terminal pane explicitly.
    ResizePane {
        #[serde(rename = "paneId")]
        pane_id: String,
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
        pane_id: String,
        open: bool,
    },
    /// Update search query and case sensitivity for a pane (`NT-04`).
    UpdatePaneSearch {
        #[serde(rename = "paneId")]
        pane_id: String,
        query: String,
        #[serde(rename = "caseSensitive")]
        case_sensitive: bool,
    },
    /// Navigate to next or previous search match (`direction > 0` next, `direction < 0` prev).
    NavigatePaneSearch {
        #[serde(rename = "paneId")]
        pane_id: String,
        direction: i8,
    },
    /// Snap a pane's scrollback viewport back to live bottom ("Back to latest", `NT-01`).
    ScrollPaneToBottom {
        #[serde(rename = "paneId")]
        pane_id: String,
    },
    /// Move a pane's scrollback viewport (`"pageUp" | "pageDown" | "top" | "bottom"`).
    ScrollPane {
        #[serde(rename = "paneId")]
        pane_id: String,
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
        pane_id: String,
    },
    /// Set keyboard access mode (`"input"` or `"output"`, `DP-101`).
    SetPaneKeyboardAccess {
        #[serde(rename = "paneId")]
        pane_id: String,
        mode: String,
    },
    /// Close active File Peek (`DP-083`).
    CloseFilePeek,
    /// Open the active local File Peek target externally (`DP-083`).
    OpenFilePeekExternally,
    /// Explicitly take write control of an `Observing` pane (`SIGO-1056`).
    TakeControl {
        #[serde(rename = "paneId")]
        pane_id: String,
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
    pub pane_id: String,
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
    pub pane_id: String,
    pub terminal_id: String,
    pub cols: u16,
    pub rows: u16,
    pub visible: bool,
    pub focused: bool,
    pub control_state: String,
    /// Host daemon's answer to the last control take on this mount: `none`, `taken`, `conflict` or
    /// `unavailable`.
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

/// Captured quit dialog prompt for test-mode confirmation assertions.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuitDialogRecord {
    /// Monotonic prompt identifier.
    pub id: u64,
    /// Reason or prompt text shown to the user.
    pub reason: String,
    /// Recorded user answer (`"quit"` or `"cancel"`), or `None` while pending.
    pub answer: Option<String>,
}

/// Stable action keys carried by tray projection items.
pub mod tray_action {
    pub const NONE: &str = "none";
    pub const OPEN_WINDOW: &str = "open-window";
    pub const GO_OFFLINE: &str = "go-offline";
    pub const GO_ONLINE: &str = "go-online";
    pub const UPDATE_DOWNLOAD: &str = "update-download";
    pub const UPDATE_INSTALL: &str = "update-install";
    pub const UPDATE_OPEN_DOWNLOAD: &str = "update-open-download";
    pub const QUIT: &str = "quit";
}

/// One displayed tray menu item in the typed latest-value projection.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct TrayItemProjection {
    /// Stable menu item identifier.
    pub id: String,
    /// Visible menu label.
    pub label: String,
    /// Whether the item is enabled.
    pub enabled: bool,
    /// Canonical action key dispatched for a click on this displayed item.
    pub action: String,
}

/// Typed latest-value tray projection; excludes revisions, labels cache and click diagnostics.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct TrayProjection {
    /// Current tray status line shown in the menu and tooltip.
    pub status: String,
    /// Ordered displayed menu items.
    pub items: Vec<TrayItemProjection>,
}

impl Default for TrayProjection {
    fn default() -> Self {
        Self {
            status: String::from("idle"),
            items: vec![
                TrayItemProjection {
                    id: String::from("open-sigo"),
                    label: String::from("Open Sigo"),
                    enabled: true,
                    action: String::from(tray_action::OPEN_WINDOW),
                },
                TrayItemProjection {
                    id: String::from("quit-sigo"),
                    label: String::from("Quit Sigo"),
                    enabled: true,
                    action: String::from(tray_action::QUIT),
                },
            ],
        }
    }
}

impl From<&TraySnapshot> for TrayProjection {
    fn from(snapshot: &TraySnapshot) -> Self {
        Self {
            status: snapshot.status.clone(),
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
    /// Ordered menu labels matching `trayLabels()` in the Electron fixture.
    pub labels: Vec<String>,
    /// Structured menu items.
    pub items: Vec<TrayItemProjection>,
    /// Ordered log of clicked tray item ids.
    pub clicked_ids: Vec<String>,
}

impl Default for TraySnapshot {
    fn default() -> Self {
        let items = vec![
            TrayItemProjection {
                id: String::from("open-sigo"),
                label: String::from("Open Sigo"),
                enabled: true,
                action: String::from(tray_action::OPEN_WINDOW),
            },
            TrayItemProjection {
                id: String::from("quit-sigo"),
                label: String::from("Quit Sigo"),
                enabled: true,
                action: String::from(tray_action::QUIT),
            },
        ];
        let labels = items.iter().map(|item| item.label.clone()).collect();
        Self {
            status: String::from("idle"),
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
    pub panes: BTreeMap<String, PaneGridSnapshot>,
    /// Optional registered Web surface evaluation results (populated by `sigo.webview` in later tickets).
    pub web_surface_mounted: bool,
    /// Test-mode isolated keychain entries (never touches macOS Keychain).
    pub test_keychain: BTreeMap<String, String>,
    /// Captured `openExternal` URLs in invocation order.
    pub opened_urls: Vec<String>,
    /// Captured quit confirmation prompts.
    pub quit_dialogs: Vec<QuitDialogRecord>,
    /// Tray status and menu items probe state.
    pub tray: TraySnapshot,
    /// Next quit dialog sequence id.
    pub next_quit_dialog_id: u64,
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
    snapshot_tx: watch::Sender<ShellSnapshot>,
    quit_tx: watch::Sender<bool>,
    tray_projection_tx: watch::Sender<TrayProjection>,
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
        let (snapshot_tx, _) = watch::channel(snapshot.clone());
        let (quit_tx, _) = watch::channel(false);
        let hooks = AutomationHooksState::default();
        let (tray_projection_tx, _) = watch::channel(TrayProjection::from(&hooks.tray));
        Self {
            inner: Arc::new(RwLock::new(InnerState { snapshot, hooks })),
            snapshot_tx,
            quit_tx,
            tray_projection_tx,
        }
    }

    /// Returns the latest view-model snapshot.
    pub fn snapshot(&self) -> Result<ShellSnapshot, ShellError> {
        let guard = self.inner.read().map_err(|_| ShellError::StatePoisoned)?;
        Ok(guard.snapshot.clone())
    }

    /// Subscribes to future view-model snapshot updates.
    pub fn subscribe_snapshots(&self) -> watch::Receiver<ShellSnapshot> {
        self.snapshot_tx.subscribe()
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

    /// Seeds initial snapshot fields at boot without bumping `revision` from `0`.
    pub fn seed_initial_workbench(
        &self,
        f: impl FnOnce(&mut ShellSnapshot),
    ) -> Result<(), ShellError> {
        let mut guard = self.inner.write().map_err(|_| ShellError::StatePoisoned)?;
        f(&mut guard.snapshot);
        let updated = guard.snapshot.clone();
        drop(guard);
        let _ = self.snapshot_tx.send_replace(updated);
        Ok(())
    }

    /// Updates workbench projection fields (connection state, environment id, daemon pid, panes)
    /// atomically and broadcasts the new snapshot to NSH subscribers.
    pub fn update_workbench(
        &self,
        f: impl FnOnce(&mut ShellSnapshot),
    ) -> Result<ShellSnapshot, ShellError> {
        let mut guard = self.inner.write().map_err(|_| ShellError::StatePoisoned)?;
        let before = guard.snapshot.clone();
        f(&mut guard.snapshot);
        if guard.snapshot == before {
            return Ok(before);
        }
        guard.snapshot.revision = guard.snapshot.revision.saturating_add(1);
        let updated = guard.snapshot.clone();
        drop(guard);
        let _ = self.snapshot_tx.send_replace(updated.clone());
        Ok(updated)
    }

    /// Applies a pure shell intent and broadcasts the updated snapshot to NSH subscribers.
    pub fn dispatch(&self, intent: ShellIntent) -> Result<ShellSnapshot, ShellError> {
        let mut guard = self.inner.write().map_err(|_| ShellError::StatePoisoned)?;
        match intent {
            ShellIntent::SetStatusLabel { label } => {
                guard.snapshot.status_label = label;
            }
            ShellIntent::IncrementCounter => {
                guard.snapshot.counter = guard.snapshot.counter.saturating_add(1);
            }
            ShellIntent::SetWindowTitle { title } => {
                guard.snapshot.window_title = title;
            }
            ShellIntent::SetReducedMotion { enabled } => {
                guard.snapshot.reduced_motion = enabled;
            }
            ShellIntent::OpenExternal { url } => {
                validate_external_url(&url)?;
                guard.hooks.opened_urls.push(url.clone());
                guard.snapshot.last_external_url = url;
            }
            ShellIntent::RevealInFinder { path } => {
                let normalized = validate_local_finder_path(&path)?;
                let recorded = format!("file://{normalized}");
                guard.hooks.opened_urls.push(recorded.clone());
                guard.snapshot.last_external_url = recorded;
                #[cfg(all(target_os = "macos", not(test)))]
                if !guard.snapshot.automation_active {
                    let _ = std::process::Command::new("/usr/bin/open")
                        .arg(normalized)
                        .spawn();
                }
            }
            ShellIntent::SetLoginItem { open_at_login } => {
                guard.snapshot.open_at_login = open_at_login;
            }
            ShellIntent::RequestQuit { reason } => {
                guard.hooks.next_quit_dialog_id = guard.hooks.next_quit_dialog_id.saturating_add(1);
                let id = guard.hooks.next_quit_dialog_id;
                guard.hooks.quit_dialogs.push(QuitDialogRecord {
                    id,
                    reason: reason.unwrap_or_else(|| String::from("Quit Sigo?")),
                    answer: None,
                });
            }
            ShellIntent::TriggerTrayItem { id } => {
                guard.hooks.tray.clicked_ids.push(id.clone());
                guard.snapshot.status_label = format!("Tray action: {id}");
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
            | ShellIntent::OpenFilePeekExternally
            | ShellIntent::TakeControl { .. }
            | ShellIntent::LeaveTerminalView => {
                return Err(ShellError::InvalidIntent(String::from(
                    "workbench intent must be dispatched through WorkbenchManager",
                )));
            }
        }
        guard.snapshot.revision = guard.snapshot.revision.saturating_add(1);
        let updated = guard.snapshot.clone();
        drop(guard);
        let _ = self.snapshot_tx.send_replace(updated.clone());
        Ok(updated)
    }

    /// Parses a JSON-encoded `ShellIntent` and dispatches it.
    pub fn dispatch_json(&self, intent_json: &str) -> Result<ShellSnapshot, ShellError> {
        let intent: ShellIntent = serde_json::from_str(intent_json)
            .map_err(|err| ShellError::InvalidIntent(err.to_string()))?;
        self.dispatch(intent)
    }

    /// Reads a pane grid snapshot by pane identifier.
    pub fn pane_grid_text(&self, pane_id: &str) -> Result<PaneGridSnapshot, ShellError> {
        let guard = self.inner.read().map_err(|_| ShellError::StatePoisoned)?;
        guard
            .hooks
            .panes
            .get(pane_id)
            .cloned()
            .ok_or_else(|| ShellError::PaneNotFound(pane_id.to_owned()))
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

/// Validates that an external URL uses `http://` or `https://` only (ADR-0087 section 5).
pub fn validate_external_url(url: &str) -> Result<(), ShellError> {
    let trimmed = url.trim();
    if trimmed.starts_with("https://") || trimmed.starts_with("http://") {
        Ok(())
    } else {
        Err(ShellError::InvalidExternalUrl(trimmed.to_owned()))
    }
}

/// Validates a local filesystem path before revealing it in Finder (`SIGO-1105`).
pub fn validate_local_finder_path(path: &str) -> Result<String, ShellError> {
    let trimmed = path.trim();
    if trimmed.is_empty() || trimmed.contains('\0') {
        return Err(ShellError::InvalidIntent(String::from(
            "Finder path must be a non-empty local path",
        )));
    }
    Ok(trimmed.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reveal_in_finder_records_local_path_in_automation_mode() {
        let store = ShellStore::new();
        let snap = store
            .dispatch(ShellIntent::RevealInFinder {
                path: String::from("/Users/dev/sigo"),
            })
            .expect("valid path should succeed");
        assert_eq!(snap.last_external_url, "file:///Users/dev/sigo");
        let urls = store
            .with_hooks(|hooks| hooks.opened_urls.clone())
            .expect("hooks readable");
        assert_eq!(urls, vec![String::from("file:///Users/dev/sigo")]);
    }

    #[test]
    fn reveal_in_finder_rejects_empty_or_nul_path() {
        let store = ShellStore::new();
        assert!(
            store
                .dispatch(ShellIntent::RevealInFinder {
                    path: String::from("   "),
                })
                .is_err()
        );
        assert!(
            store
                .dispatch(ShellIntent::RevealInFinder {
                    path: String::from("/Users/dev\0/bad"),
                })
                .is_err()
        );
    }
}
