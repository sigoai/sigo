use super::command::{KeyboardAccess, TerminalColorScheme, TerminalOptionAsAlt};
use crate::binding_id::{JsId, OptionalJsId};
use crate::bindings::labels::{ConnectionLabel, ControlLabel};
use crate::menu_probe::MenuItemId;
use nsh_core::prelude::{JsObject, PropEnum};
use serde::{Deserialize, Serialize};
use sigo_types::id::{EnvironmentId, PaneId, TerminalId};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct PaneInputSnapshot {
    /// Whether this pane is suppressing input while the terminal reconnects.
    pub input_gated: bool,
    /// Whether the VT currently reports password/no-echo input (`NT-10`).
    pub password_input: bool,
    /// Active keyboard access mode (`"input"` or `"output"`, `DP-101`).
    pub keyboard_access: KeyboardAccess,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct PaneViewportSnapshot {
    /// Rows currently scrolled back from live bottom (`0` = pinned at latest).
    pub scrollback_rows_from_bottom: u64,
    /// True when the viewport is pinned to the live bottom.
    pub at_bottom: bool,
    /// Notice for the top of local history: `"earliest"`, `"trimmed"` once older rows were dropped
    /// at the retention limit, or empty away from the top and without scrollable history.
    pub history_boundary: HistoryEdge,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct PaneSearchSnapshot {
    /// Whether the in-pane search bar is open.
    #[serde(rename = "searchOpen")]
    pub open: bool,
    /// Current search query string.
    #[serde(rename = "searchQuery")]
    pub query: String,
    /// Whether terminal search is case sensitive.
    #[serde(rename = "searchCaseSensitive")]
    pub case_sensitive: bool,
    /// Total search matches found across scrollback + screen.
    #[serde(rename = "searchMatchTotal")]
    pub match_total: u32,
    /// 1-based active search match index (`0` when no matches).
    #[serde(rename = "searchActiveIndex")]
    pub active_index: u32,
}

#[cfg(test)]
impl PaneSummarySnapshot {
    pub(crate) fn mounted(pane_id: PaneId, terminal_id: TerminalId) -> Self {
        Self {
            pane_id: pane_id.into(),
            terminal_id: terminal_id.into(),
            mount_key: 1,
            title: String::new(),
            cols: 80,
            rows: 24,
            visible: true,
            focused: true,
            control_state: ControlLabel::default(),
            input: PaneInputSnapshot {
                input_gated: false,
                password_input: false,
                keyboard_access: KeyboardAccess::Input,
            },
            other_holder: String::new(),
            viewers: Vec::new(),
            viewer_presence_label: String::new(),
            viewport: PaneViewportSnapshot {
                scrollback_rows_from_bottom: 0,
                at_bottom: true,
                history_boundary: HistoryEdge::None,
            },
            search: PaneSearchSnapshot {
                open: false,
                query: String::new(),
                case_sensitive: false,
                match_total: 0,
                active_index: 0,
            },
            font_family: String::new(),
            font_size_px: 14,
            is_remote_machine: false,
            kitty_placement_count: 0,
        }
    }
}

/// Acyclic view-model summary for one mounted terminal pane (zero terminal bytes).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct PaneSummarySnapshot {
    /// Stable UI pane identifier (e.g. `"pane-0"`).
    pub pane_id: JsId<PaneId>,
    /// Backing terminal identifier in `herdr-core`.
    pub terminal_id: JsId<TerminalId>,
    /// Changes each time a terminal is mounted into this pane, even the same terminal id.
    pub mount_key: u32,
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
    pub control_state: ControlLabel,
    #[serde(flatten)]
    pub input: PaneInputSnapshot,
    /// Display name of the other holder when `Observing` (empty when none or controlled).
    pub other_holder: String,
    /// Display names of other viewers currently observing this terminal (`DP-075`).
    pub viewers: Vec<String>,
    /// Canonical observer presence label (e.g. `"iPhone is observing"`), or empty when alone.
    pub viewer_presence_label: String,
    #[serde(flatten)]
    pub viewport: PaneViewportSnapshot,
    #[serde(flatten)]
    pub search: PaneSearchSnapshot,
    /// Current terminal font family.
    pub font_family: String,
    /// Current terminal font size in CSS pixels (`10..=20`).
    pub font_size_px: u16,
    /// Whether this pane targets a Remote machine (`hc machine` alias).
    pub is_remote_machine: bool,
    /// Active Kitty graphics placements currently tracked in `sigo-vt`.
    pub kitty_placement_count: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct ShellWindowSnapshot {
    /// Window title shown in the desktop shell.
    pub window_title: String,
    /// Current status copy displayed in the shell skeleton.
    pub status_label: String,
    /// Monotonically increasing intent counter proving live Rust-to-TSX reactivity.
    pub counter: u32,
    /// Whether reduced motion mode is active.
    pub reduced_motion: bool,
    /// Whether login-item auto-launch is enabled (or stubbed in test mode).
    pub open_at_login: bool,
    /// Most recent external URL captured or opened, or empty when none.
    pub last_external_url: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct ShellConnectionSnapshot {
    /// Local environment connection state (`disconnected`, `connecting`, `connected`, `reconnecting`, `failed`).
    pub connection_state: ConnectionLabel,
    /// Connected local environment identifier, or empty while disconnected.
    pub environment_id: OptionalJsId<EnvironmentId>,
    /// Connected Host daemon PID, or `0` while disconnected.
    pub daemon_pid: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct TerminalSettingsSnapshot {
    /// Global terminal font family (`NT-08`, `DP-080`).
    pub terminal_font_family: String,
    /// Global terminal font size in CSS pixels (`10..=20`, `NT-08`, `DP-080`).
    pub terminal_font_size_px: u16,
    /// macOS Option-as-Alt mode (`"false"`, `"left"`, `"right"`, `"true"`, `DP-102`).
    pub terminal_option_as_alt: TerminalOptionAsAlt,
    /// Terminal colors (`"sigo"`, `"contrast"`, `"paper"`, or `"theme"` to follow the app theme).
    pub terminal_color_scheme: TerminalColorScheme,
    /// Whether finishing a mouse selection in a terminal copies it.
    pub terminal_copy_on_select: bool,
    /// Whether macOS Secure Keyboard Entry is currently active (`NT-10`).
    pub secure_keyboard_entry: bool,
    /// Whether the user turned Secure Keyboard Entry on, focused terminal or not.
    pub secure_keyboard_entry_manual: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct ShellSnapshot {
    /// Whether the owned Tokio runtime is ready.
    pub runtime_ready: bool,
    /// Whether the test-only automation seam is compiled in and active.
    pub automation_active: bool,
    #[serde(flatten)]
    pub window: ShellWindowSnapshot,
    #[serde(flatten)]
    pub connection: ShellConnectionSnapshot,
    #[serde(flatten)]
    pub terminal: TerminalSettingsSnapshot,
    pub panes: Vec<PaneSummarySnapshot>,
}

/// One displayed tray menu item in the typed latest-value projection.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct TrayItemProjection {
    /// Stable menu item identifier.
    pub id: JsId<MenuItemId>,
    /// Visible menu label.
    pub label: String,
    /// Whether the item is enabled.
    pub enabled: bool,
    /// Canonical action key dispatched for a click on this displayed item.
    pub action: TrayItemAction,
}

/// Typed latest-value tray projection; excludes revisions, labels cache and click diagnostics.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct TrayProjection {
    /// Current tray status line shown in the menu and tooltip.
    pub status: String,
    /// The terminals of this computer are off, or not there yet.
    pub dimmed: bool,
    /// Ordered displayed menu items.
    pub items: Vec<TrayItemProjection>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, PropEnum)]
#[serde(rename_all = "kebab-case")]
pub enum TrayItemAction {
    None,
    #[prop(rename = "open-window")]
    OpenWindow,
    #[prop(rename = "turn-off")]
    TurnOff,
    #[prop(rename = "turn-on")]
    TurnOn,
    Reconnect,
    #[prop(rename = "sign-in")]
    SignIn,
    #[prop(rename = "new-agent")]
    NewAgent,
    #[prop(rename = "update-download")]
    UpdateDownload,
    #[prop(rename = "update-install")]
    UpdateInstall,
    #[prop(rename = "update-open-download")]
    UpdateOpenDownload,
    Quit,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, PropEnum)]
#[serde(rename_all = "lowercase")]
pub enum HistoryEdge {
    #[prop(rename = "")]
    #[serde(rename = "")]
    None,
    Earliest,
    Trimmed,
}

impl From<Option<sigo_terminal_client::HistoryBoundary>> for HistoryEdge {
    fn from(boundary: Option<sigo_terminal_client::HistoryBoundary>) -> Self {
        use sigo_terminal_client::HistoryBoundary;
        match boundary {
            None => Self::None,
            Some(HistoryBoundary::Earliest) => Self::Earliest,
            Some(HistoryBoundary::Trimmed) => Self::Trimmed,
        }
    }
}
