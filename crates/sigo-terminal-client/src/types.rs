//! Pure domain types, view-model snapshots, and typed errors for `sigo-terminal-client`.
//!
//! Terminal bytes never appear in `TerminalViewModel`; only metadata and dimensions cross into
//! UI signals (ADR-0087 section 2).

use sigo_environment_client::EnvironmentClientError;
use sigo_records::records::{FileUploadStatus, PasteResult, TerminalReference, UnmountReason};
use sigo_terminal_machine::{GridSize, TakePolicy, ViewerPresence};
use sigo_vt::{KittyImageData, ScrollbackConfig, VtError};
use thiserror::Error;

use crate::links::DetectedLink;
use crate::scrollback::{HistoryBoundary, ScrollbackSnapshot};
use crate::search::{TerminalSearchSnapshot, ViewportMatchSpan};
use crate::selection::ViewportSelectionSpan;

/// Minimum supported terminal font size in CSS pixels (`DP-080`).
pub const MIN_FONT_SIZE_PX: f32 = 10.0;
/// Maximum supported terminal font size in CSS pixels (`DP-080`).
pub const MAX_FONT_SIZE_PX: f32 = 20.0;
/// Default terminal font size in CSS pixels (`DP-080`, `DeskAppearance.dc.html`).
pub const DEFAULT_FONT_SIZE_PX: f32 = 14.0;
/// Default bundled monospace font family.
pub const DEFAULT_FONT_FAMILY: &str = "JetBrains Mono";

/// Typed errors returned by `sigo-terminal-client`.
#[derive(Debug, Error)]
pub enum TerminalClientError {
    /// Failed to initialize or operate `sigo-vt`.
    #[error("terminal VT error: {0}")]
    Vt(#[from] VtError),

    /// Underlying environment client or stream transport error.
    #[error("terminal stream transport error: {0}")]
    Environment(#[from] EnvironmentClientError),

    /// Timed out waiting for rev-7 `DownstreamRecord::Hello` on the records stream.
    #[error("timed out waiting for TerminalRecords Hello handshake")]
    HelloTimeout,

    /// The Host daemon speaks another terminal records revision. The Environment hello normally
    /// stops such a peer first, with its update action (ADR-0095).
    #[error("terminal records revision {daemon} is not supported; this client speaks {client}")]
    RecordsRevision { daemon: u16, client: u16 },

    /// Stream closed before `Hello` completed or while mounting.
    #[error("terminal records stream is closed")]
    StreamClosed,

    /// Duplicate pane identifier already mounted in this session.
    #[error("pane already mounted: {0}")]
    DuplicatePane(String),

    /// Requested pane identifier is not mounted.
    #[error("pane not mounted: {0}")]
    PaneNotFound(String),

    /// Invalid or empty binary upload payload.
    #[error("invalid terminal upload payload: {0}")]
    InvalidPayload(String),
}

/// Identifies a terminal hosted by a local or remote core.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct TerminalAddress {
    pub environment_id: String,
    pub core_id: String,
    pub terminal_id: String,
}

impl TerminalAddress {
    pub(crate) fn to_record_reference(&self) -> TerminalReference {
        TerminalReference {
            environment_id: self.environment_id.clone(),
            core_id: self.core_id.clone(),
            address: self.terminal_id.clone(),
        }
    }
}

/// Terminal font configuration applied live across panes (`NT-08`, `DP-080`).
#[derive(Debug, Clone, PartialEq)]
pub struct TerminalFontSettings {
    pub family: String,
    pub size_px: f32,
}

impl Default for TerminalFontSettings {
    fn default() -> Self {
        Self {
            family: String::from(DEFAULT_FONT_FAMILY),
            size_px: DEFAULT_FONT_SIZE_PX,
        }
    }
}

impl TerminalFontSettings {
    /// Normalizes font family and clamps font size into `[MIN_FONT_SIZE_PX, MAX_FONT_SIZE_PX]`.
    #[must_use]
    pub fn normalized(family: impl Into<String>, size_px: f32) -> Self {
        let raw_family = family.into();
        let trimmed = raw_family.trim();
        let family = if trimmed.is_empty() {
            String::from(DEFAULT_FONT_FAMILY)
        } else {
            trimmed.to_owned()
        };
        let size = if size_px.is_finite() {
            size_px.round().clamp(MIN_FONT_SIZE_PX, MAX_FONT_SIZE_PX)
        } else {
            DEFAULT_FONT_SIZE_PX
        };
        Self {
            family,
            size_px: size,
        }
    }

    /// Steps font size up by 2 px (or 1 px when within 1 px of max), matching `DP-080`.
    #[must_use]
    pub fn zoom_in(&self) -> Self {
        Self::normalized(
            self.family.clone(),
            (self.size_px + 2.0).min(MAX_FONT_SIZE_PX),
        )
    }

    /// Steps font size down by 2 px, clamped at `MIN_FONT_SIZE_PX`.
    #[must_use]
    pub fn zoom_out(&self) -> Self {
        Self::normalized(
            self.family.clone(),
            (self.size_px - 2.0).max(MIN_FONT_SIZE_PX),
        )
    }

    /// Resets font size to `DEFAULT_FONT_SIZE_PX` while keeping the selected family.
    #[must_use]
    pub fn reset_size(&self) -> Self {
        Self::normalized(self.family.clone(), DEFAULT_FONT_SIZE_PX)
    }
}

/// Terminal keyboard access mode (`DP-101`): typing into PTY vs reviewing output region.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum KeyboardAccessMode {
    /// Keyboard events encode straight to the PTY.
    #[default]
    Input,
    /// User pressed `Shift+Escape` to return focus to the output region (`Enter` re-enters `Input`).
    Output,
}

impl KeyboardAccessMode {
    /// Canonical string label for view-model snapshots.
    #[must_use]
    pub const fn label(self) -> &'static str {
        match self {
            Self::Input => "input",
            Self::Output => "output",
        }
    }
}

/// Configuration for mounting a terminal pane on a [`crate::TerminalSession`].
#[derive(Debug, Clone)]
pub struct TerminalPaneConfig {
    /// Stable UI pane identifier (e.g. `"pane-0"`).
    pub pane_id: String,
    /// Target terminal address in the Host daemon.
    pub address: TerminalAddress,
    /// Grid measured from the pane's viewport, or `None` when the layout has not measured it
    /// yet. Control is never taken at a placeholder grid (ADR-0095): an opened pane without one
    /// takes control once [`crate::TerminalPane::resize`] or
    /// [`crate::TerminalPane::measure_viewport`] reports it.
    pub grid: Option<GridSize>,
    /// Optional initial cell width in device pixels.
    pub cell_width_px: u16,
    /// Optional initial cell height in device pixels.
    pub cell_height_px: u16,
    /// Whether the pane starts visible.
    pub visible: bool,
    /// Whether the pane starts focused.
    pub focused: bool,
    /// Whether the pane takes write control once mounted or stays `Observing`.
    pub take: TakePolicy,
    /// Whether this terminal is hosted on a Remote machine target (`hc machine` alias).
    pub is_remote_machine: bool,
    /// Optional fallback working directory when OSC 7 has not been emitted by the shell yet.
    pub fallback_cwd: Option<String>,
    /// Initial font settings.
    pub font: TerminalFontSettings,
    /// Scrollback limits passed to `sigo-vt::Terminal`.
    pub scrollback: ScrollbackConfig,
}

impl TerminalPaneConfig {
    /// Creates a standard visible, focused pane config with default scrollback.
    #[must_use]
    pub fn new(
        pane_id: impl Into<String>,
        address: TerminalAddress,
        grid: impl Into<Option<GridSize>>,
    ) -> Self {
        Self {
            pane_id: pane_id.into(),
            address,
            grid: grid.into(),
            cell_width_px: 0,
            cell_height_px: 0,
            visible: true,
            focused: true,
            take: TakePolicy::Auto,
            is_remote_machine: false,
            fallback_cwd: None,
            font: TerminalFontSettings::default(),
            scrollback: ScrollbackConfig::default(),
        }
    }
}

/// Plain acyclic view-model snapshot for one terminal pane (never contains raw terminal bytes).
#[derive(Debug, Clone, PartialEq, Eq)]
#[expect(
    clippy::struct_excessive_bools,
    reason = "read model published to the Desktop bridge: each flag is an independent display fact (SIGO-1176 follow-up)"
)]
pub struct TerminalViewModel {
    pub pane_id: String,
    pub terminal_id: String,
    pub title: String,
    pub cols: u16,
    pub rows: u16,
    pub visible: bool,
    pub focused: bool,
    pub control_state: &'static str,
    pub other_holder: Option<String>,
    pub viewers: Vec<ViewerPresence>,
    pub viewer_presence_label: Option<String>,
    pub synchronized_output: bool,
    pub bell_count: u64,
    pub output_bytes: u64,
    pub input_bytes: u64,
    /// Number of times this pane resumed its stream across reconnects.
    pub resumed_count: u32,
    /// Whether user input is currently gated (e.g. while local core or Host daemon is disconnected).
    pub input_gated: bool,
    pub unmounted_reason: Option<UnmountReason>,
    pub scrollback_rows_from_bottom: u64,
    pub at_bottom: bool,
    /// Set while the oldest retained row is at the top of the viewport.
    pub history_boundary: Option<HistoryBoundary>,
    pub search: TerminalSearchSnapshot,
    pub font_family: String,
    pub font_size_px: u16,
    pub password_input: bool,
    pub keyboard_access: &'static str,
    pub is_remote_machine: bool,
    pub kitty_placement_count: usize,
}

/// Visible grid text snapshot used by the feature-gated automation seam (`pane.gridText`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PaneGridText {
    pub pane_id: String,
    pub cols: u16,
    pub rows: u16,
    pub lines: Vec<String>,
    pub text: String,
}

/// Native accessibility tree snapshot read directly by macOS `NSAccessibility` (`NT-11`, zero JS).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PaneAccessibilitySnapshot {
    pub pane_id: String,
    pub label: String,
    pub role_description: &'static str,
    pub visible_lines: Vec<String>,
    pub value: String,
    pub cursor_col: u16,
    pub cursor_row: u16,
    pub selected_text: String,
    /// UTF-16 start offset and length within `value` for `NSAccessibilitySelectedTextRange`.
    pub selected_range_utf16: (usize, usize),
    pub keyboard_access: &'static str,
    pub password_input: bool,
}

/// Packed row just above viewport row 0 for fractional sub-row scrolling (`NT-01`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AboveViewportRow {
    pub cols: u16,
    pub cells: Vec<u32>,
    pub extras: Vec<u32>,
}

/// One Kitty image uploaded or refreshed for GPU texture caching (`NT-07`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KittyImageUpload {
    pub image_id: u32,
    pub generation: u32,
    pub data: KittyImageData,
}

/// Render-ready interactive overlay and Kitty graphics snapshot captured alongside `RenderState`.
#[derive(Debug, Clone)]
pub struct PaneFrameExtras {
    pub font: TerminalFontSettings,
    pub scrollback: ScrollbackSnapshot,
    pub selection: Option<ViewportSelectionSpan>,
    pub hovered_link: Option<DetectedLink>,
    pub search_matches: Vec<ViewportMatchSpan>,
    pub active_search_match: Option<usize>,
    pub above_row: Option<AboveViewportRow>,
    pub kitty_scroll_offset: i32,
    pub kitty_uploads: Vec<KittyImageUpload>,
    pub kitty_cleared: bool,
    pub password_input: bool,
    pub alt_screen: bool,
}

/// Recorded result of an asynchronous `UpstreamRecord::FileUpload` or `UpstreamRecord::Image` paste.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum UploadReceipt {
    Paste {
        paste_id: u32,
        result: PasteResult,
    },
    File {
        paste_id: u32,
        status: FileUploadStatus,
    },
}

/// Callback invoked by [`crate::TerminalPane`] when a visible pane has new frames to draw.
///
/// Never called while the pane is hidden (ADR-0087 section 4).
pub trait WakeSink: Send + Sync {
    /// Signals the pane's render thread to wake up and draw.
    fn wake(&self);
}
