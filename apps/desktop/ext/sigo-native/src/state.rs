//! Shell view-model snapshots, typed intents, and test capability state for `sigo-native`.

use crate::binding_id::{JsId, OptionalJsId};
pub use crate::bindings::shell::snapshot::{
    PaneSummarySnapshot, ShellConnectionSnapshot, ShellSnapshot, ShellWindowSnapshot,
    TerminalSettingsSnapshot, TrayItemProjection, TrayProjection,
};
pub use sigo_shell_client::ShellIntent;
use sigo_shell_client::state::{self, Effect, ShellState, ShellView, WindowState};
use sigo_types::id::{PaneId, TerminalId};
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use sigo_environment_client::{ChannelError, EnvironmentClientError, ErrorKind};
use sigo_types::error::codes;
use thiserror::Error;
use tokio::sync::watch;

use crate::layout::refusal;
use crate::menu_probe::MenuItemId;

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
            window: WindowState::new(
                std::env::var("SIGO_TEST_REDUCED_MOTION")
                    .is_ok_and(|value| value == "1" || value.eq_ignore_ascii_case("true")),
            )
            .into(),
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

impl ShellView for InnerState {
    type Window = ShellWindowSnapshot;
    type Connection = ShellConnectionSnapshot;
    type Terminal = TerminalSettingsSnapshot;
    type Panes = Vec<PaneSummarySnapshot>;
    type Tray = TrayProjection;

    fn window(&self) -> &Self::Window {
        &self.snapshot.window
    }
    fn connection(&self) -> &Self::Connection {
        &self.snapshot.connection
    }
    fn terminal(&self) -> &Self::Terminal {
        &self.snapshot.terminal
    }
    fn panes(&self) -> &Self::Panes {
        &self.snapshot.panes
    }
    fn tray(&self) -> Self::Tray {
        TrayProjection::from(&self.hooks.tray)
    }
}

impl From<WindowState> for ShellWindowSnapshot {
    fn from(window: WindowState) -> Self {
        Self {
            window_title: window.window_title,
            status_label: window.status_label,
            counter: window.counter,
            reduced_motion: window.reduced_motion,
            open_at_login: window.open_at_login,
            last_external_url: window.last_external_url,
        }
    }
}

impl From<&ShellWindowSnapshot> for WindowState {
    fn from(window: &ShellWindowSnapshot) -> Self {
        Self {
            window_title: window.window_title.clone(),
            status_label: window.status_label.clone(),
            counter: window.counter,
            reduced_motion: window.reduced_motion,
            open_at_login: window.open_at_login,
            last_external_url: window.last_external_url.clone(),
        }
    }
}

/// Native shell snapshot and diagnostic hooks.
#[derive(Clone)]
pub struct ShellStore {
    inner: Arc<ShellState<InnerState>>,
    quit_tx: watch::Sender<bool>,
}

impl Default for ShellStore {
    fn default() -> Self {
        Self::new()
    }
}

impl ShellStore {
    pub fn new() -> Self {
        let initial = InnerState {
            snapshot: ShellSnapshot::default(),
            hooks: AutomationHooksState::default(),
        };
        Self {
            inner: Arc::new(ShellState::new(initial)),
            quit_tx: watch::channel(false).0,
        }
    }

    pub fn snapshot(&self) -> Result<ShellSnapshot, ShellError> {
        Ok(self.inner.read(|state| state.snapshot.clone()))
    }

    pub fn subscribe_window(&self) -> watch::Receiver<ShellWindowSnapshot> {
        self.inner.subscribe_window()
    }

    pub fn subscribe_connection(&self) -> watch::Receiver<ShellConnectionSnapshot> {
        self.inner.subscribe_connection()
    }

    pub fn subscribe_terminal(&self) -> watch::Receiver<TerminalSettingsSnapshot> {
        self.inner.subscribe_terminal()
    }

    pub fn subscribe_panes(&self) -> watch::Receiver<Vec<PaneSummarySnapshot>> {
        self.inner.subscribe_panes()
    }

    /// Subscribes to graceful app quit requests.
    pub fn subscribe_quit(&self) -> watch::Receiver<bool> {
        self.quit_tx.subscribe()
    }

    /// Returns the latest typed tray projection.
    #[must_use]
    pub fn tray_projection(&self) -> TrayProjection {
        self.inner.tray()
    }

    /// Subscribes to typed tray projection changes (notified only when displayed state changes).
    #[must_use]
    pub fn subscribe_tray_projection(&self) -> watch::Receiver<TrayProjection> {
        self.inner.subscribe_tray()
    }

    /// Requests graceful application exit.
    pub fn request_app_quit(&self) {
        let _ = self.quit_tx.send_replace(true);
    }

    /// Updates workbench projection fields (connection state, environment id, daemon pid, panes)
    /// atomically and broadcasts the new snapshot to NSH subscribers.
    pub fn update_workbench(
        &self,
        f: impl FnOnce(&mut ShellSnapshot),
    ) -> Result<ShellSnapshot, ShellError> {
        self.inner
            .update(|state| {
                f(&mut state.snapshot);
                state.snapshot.clone()
            })
            .ok_or(ShellError::StatePoisoned)
    }

    /// Convert the automation wire intent once, before applying it to the shell.
    pub fn dispatch(&self, intent: ShellIntent) -> Result<ShellSnapshot, ShellError> {
        if matches!(intent, ShellIntent::Reset) {
            return self
                .inner
                .update(|state| {
                    state.snapshot = ShellSnapshot::default();
                    state.hooks = AutomationHooksState::default();
                    state.snapshot.clone()
                })
                .ok_or(ShellError::StatePoisoned);
        }
        let command = intent.into_window_command().ok_or_else(|| {
            ShellError::InvalidIntent(String::from(
                "workbench intent must be dispatched through WorkbenchManager",
            ))
        })?;
        self.inner
            .update(|state| {
                let mut window = WindowState::from(&state.snapshot.window);
                match window
                    .apply(command)
                    .map_err(|error| ShellError::InvalidExternalUrl(error.0))?
                {
                    Some(Effect::Open(url)) => state.hooks.opened_urls.push(url),
                    Some(Effect::TrayClick(id)) => {
                        let item = id
                            .parse::<MenuItemId>()
                            .map_err(|error| ShellError::InvalidIntent(error.to_owned()))?;
                        state.hooks.tray.clicked_ids.push(item.into());
                    }
                    None => {}
                }
                state.snapshot.window = window.into();
                Ok(state.snapshot.clone())
            })
            .ok_or(ShellError::StatePoisoned)?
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
        self.with_hooks(|hooks| hooks.panes.get(pane_id).cloned())?
            .ok_or_else(|| ShellError::PaneNotFound(pane_id.to_string()))
    }

    /// Updates a pane grid snapshot (called by terminal pane mounts).
    pub fn set_pane_grid(&self, grid: PaneGridSnapshot) -> Result<(), ShellError> {
        self.with_hooks_mut(|hooks| {
            hooks.panes.insert(grid.pane_id.clone(), grid);
        })
    }

    /// Mutates tray state and publishes the typed projection only when displayed fields change.
    pub fn with_tray_mut(
        &self,
        f: impl FnOnce(&mut TraySnapshot),
    ) -> Result<TraySnapshot, ShellError> {
        self.with_hooks_mut(|hooks| {
            f(&mut hooks.tray);
            hooks.tray.clone()
        })
    }

    /// Runs a closure with mutable access to test capability hook state.
    pub fn with_hooks_mut<R>(
        &self,
        f: impl FnOnce(&mut AutomationHooksState) -> R,
    ) -> Result<R, ShellError> {
        self.inner
            .update(|state| f(&mut state.hooks))
            .ok_or(ShellError::StatePoisoned)
    }

    /// Runs a closure with read access to test capability hook state.
    pub fn with_hooks<R>(
        &self,
        f: impl FnOnce(&AutomationHooksState) -> R,
    ) -> Result<R, ShellError> {
        Ok(self.inner.read(|state| f(&state.hooks)))
    }
}

/// Validates a URL the app opens by itself, such as account sign-in and update pages: `http` and
/// `https` only (ADR-0087 section 5). Links the user clicks use [`validate_link_url`].
pub fn validate_external_url(url: &str) -> Result<(), ShellError> {
    state::validate_external_url(url).map_err(|error| ShellError::InvalidExternalUrl(error.0))
}

/// User-clicked links also support mail addresses.
pub fn validate_link_url(url: &str) -> Result<(), ShellError> {
    state::validate_link_url(url).map_err(|error| ShellError::InvalidExternalUrl(error.0))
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
