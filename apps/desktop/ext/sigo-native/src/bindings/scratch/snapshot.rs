use crate::binding_id::OptionalJsId;
use nsh_core::prelude::{JsObject, PropEnum};
use serde::{Deserialize, Serialize};
use sigo_types::id::{PaneId, SpaceId, TabId, TerminalId};

/// Acyclic, read-only Scratch sheet view-model exposed to NSH TSX via `SigoScratch.snapshot()`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
#[expect(
    clippy::struct_excessive_bools,
    reason = "flat NSH TSX bridge snapshot: each flag is an independent display fact; reshaping it changes the TSX contract (SIGO-1176 follow-up)"
)]
pub struct ScratchSnapshot {
    /// `true` while the sheet is visible (including `opening`, `core_lost`, and `error`).
    pub open: bool,
    /// `"hidden" | "opening" | "ready" | "core_lost" | "error" | "needs_space"`.
    pub phase: ScratchPhase,
    pub pane_id: OptionalJsId<PaneId>,
    pub terminal_id: OptionalJsId<TerminalId>,
    /// Canonical Files root path (empty before the first Host resolution).
    pub root: String,
    /// Short root name (`repo`).
    pub name: String,
    /// `Scratch` heading suffix derived from the short root name.
    pub heading: String,
    pub zoomed: bool,
    /// `"main-pane"` | `"scratch-input"` | `"scratch-header"` | `"scratch-search"` | `"sidebar"`.
    pub focus_target: String,
    /// Whether the native Edit -> Paste menu item is enabled for the current focus target (`DP-091`).
    pub paste_menu_enabled: bool,
    /// Whether Command palette `"Search terminal"` is enabled for the current focus target (`DP-091`).
    pub search_command_enabled: bool,
    pub search_open: bool,
    pub observing: bool,
    pub paste_generation: u64,
    /// Current generation; advances on every open, hide, root switch, core loss, retry, placement.
    pub generation: u64,
    /// Actionable error copy (placement/summon/recovery); empty when no error.
    pub error: String,
    /// `"" | "retry" | "reconnect" | "retry_open_as_pane" | "choose_space"`.
    pub recovery_action: String,
    /// `"terminal" | "file" | "space" | "retained" | "workspace_space"`.
    pub root_source: String,
    /// Target Space ID for Workspace `Open as pane` reveal (`SIGO-1191`).
    pub space_id: OptionalJsId<SpaceId>,
    /// Whether the hidden Scratch for the current root has an active foreground process.
    pub foreground_busy: bool,
    /// Runtime menu state: whether Scratch can open right now.
    pub can_open: bool,
    /// `"" | "offline" | "core_lost" | "no_root"`.
    pub disabled_reason: String,
    /// `true` when no usable Files root exists and the Space chooser should be shown (`SIGO-1191`).
    pub needs_space: bool,
    /// `true` while `Open as pane` is awaiting the layout edit.
    pub open_as_pane_busy: bool,
    /// Remembered default/dragged height ratio (`0.4` default, bounded to the stage).
    pub height_ratio: f32,
    /// Remembered non-zoomed sheet height in points.
    pub height_px: u32,
    pub stage_width_px: u32,
    pub stage_height_px: u32,
    pub sheet_width_px: u32,
    pub sheet_height_px: u32,
    /// Scratch-only PTY grid matching the sheet geometry contract (`SIGO-1190`).
    pub cols: u16,
    pub rows: u16,
    /// Bytes of input gated while `opening` and flushed into the ready Scratch PTY.
    pub pending_input_bytes: u32,
    /// Whether the current root has a live cached Scratch session.
    pub has_live_session: bool,
    pub revision: u64,
}

/// Outcome of the native `Open as pane` flow (`SIGO-1189`; `SIGO-1191` binds the UI).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct OpenAsPaneOutcome {
    pub ok: bool,
    pub space_id: OptionalJsId<SpaceId>,
    pub tab_id: OptionalJsId<TabId>,
    pub pane_id: OptionalJsId<PaneId>,
    pub terminal_id: OptionalJsId<TerminalId>,
    pub error: String,
    pub recovery_action: String,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, PropEnum)]
#[serde(rename_all = "camelCase")]
pub enum ScratchPhase {
    #[default]
    Hidden,
    Opening,
    Ready,
    #[serde(rename = "core_lost")]
    #[prop(rename = "core_lost")]
    CoreLost,
    Error,
    #[serde(rename = "needs_space")]
    #[prop(rename = "needs_space")]
    NeedsSpace,
}
