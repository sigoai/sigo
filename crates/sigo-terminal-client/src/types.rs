//! Pure domain types, view-model snapshots, and typed errors for `sigo-terminal-client`.
//!
//! Terminal bytes never appear in `TerminalViewModel`; only metadata and dimensions cross into
//! UI signals (ADR-0087 section 2).

use sigo_environment_client::EnvironmentClientError;
use sigo_records::records::{TerminalReference, UnmountReason};
use sigo_vt::{ScrollbackConfig, VtError};
use thiserror::Error;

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

    /// Stream closed before `Hello` completed or while mounting.
    #[error("terminal records stream is closed")]
    StreamClosed,

    /// Duplicate pane identifier already mounted in this session.
    #[error("pane already mounted: {0}")]
    DuplicatePane(String),

    /// Requested pane identifier is not mounted.
    #[error("pane not mounted: {0}")]
    PaneNotFound(String),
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

/// Configuration for mounting a terminal pane on a [`crate::TerminalSession`].
#[derive(Debug, Clone)]
pub struct TerminalPaneConfig {
    /// Stable UI pane identifier (e.g. `"pane-0"`).
    pub pane_id: String,
    /// Target terminal address in the Host daemon.
    pub address: TerminalAddress,
    /// Initial column count.
    pub cols: u16,
    /// Initial row count.
    pub rows: u16,
    /// Optional initial cell width in device pixels.
    pub cell_width_px: u16,
    /// Optional initial cell height in device pixels.
    pub cell_height_px: u16,
    /// Whether the pane starts visible.
    pub visible: bool,
    /// Whether the pane starts focused.
    pub focused: bool,
    /// Whether the pane automatically takes write control once mounted.
    pub auto_take: bool,
    /// Scrollback limits passed to `sigo-vt::Terminal`.
    pub scrollback: ScrollbackConfig,
}

impl TerminalPaneConfig {
    /// Creates a standard visible, focused pane config with default scrollback.
    #[must_use]
    pub fn new(pane_id: impl Into<String>, address: TerminalAddress, cols: u16, rows: u16) -> Self {
        Self {
            pane_id: pane_id.into(),
            address,
            cols: cols.max(1),
            rows: rows.max(1),
            cell_width_px: 0,
            cell_height_px: 0,
            visible: true,
            focused: true,
            auto_take: true,
            scrollback: ScrollbackConfig::default(),
        }
    }
}

/// Plain acyclic view-model snapshot for one terminal pane (never contains raw terminal bytes).
#[derive(Debug, Clone, PartialEq, Eq)]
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
    pub synchronized_output: bool,
    pub bell_count: u64,
    pub output_bytes: u64,
    pub input_bytes: u64,
    /// Number of times this pane resumed its stream across reconnects.
    pub resumed_count: u32,
    /// Whether user input is currently gated (e.g. while local core or Host daemon is disconnected).
    pub input_gated: bool,
    pub unmounted_reason: Option<UnmountReason>,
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

/// Callback invoked by [`crate::TerminalPane`] when a visible pane has new frames to draw.
///
/// Never called while the pane is hidden (ADR-0087 section 4).
pub trait WakeSink: Send + Sync {
    /// Signals the pane's render thread to wake up and draw.
    fn wake(&self);
}
