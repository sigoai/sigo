//! What the window, the menu bar and the test automation ask the Desktop shell to do.

use serde::{Deserialize, Serialize};
use sigo_terminal_client::TerminalScrollTarget;
use sigo_types::id::{PaneId, TerminalId};

use crate::state::WindowCommand;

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

impl ShellIntent {
    /// The change to the window that it asks for. `None` for one about the workbench.
    #[must_use]
    pub fn into_window_command(self) -> Option<WindowCommand> {
        Some(match self {
            Self::SetStatusLabel { label } => WindowCommand::Status(label),
            Self::IncrementCounter => WindowCommand::Increment,
            Self::SetWindowTitle { title } => WindowCommand::Title(title),
            Self::SetReducedMotion { enabled } => WindowCommand::ReducedMotion(enabled),
            Self::OpenExternal { url } => WindowCommand::External(url),
            Self::OpenLink { url } => WindowCommand::Link(url),
            Self::TriggerTrayItem { id } => WindowCommand::TrayItem(id),
            _ => return None,
        })
    }
}
