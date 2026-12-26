use crate::binding_id::OptionalJsId;
use nsh_core::prelude::{JsObject, PropEnum};
use serde::{Deserialize, Serialize};
use sigo_types::id::{PaneId, SpaceId, TabId, TerminalId};

/// Acyclic, read-only Scratch sheet view-model exposed to NSH TSX via `SigoScratch.snapshot()`.
#[derive(Debug, Clone, PartialEq, Serialize, JsObject)]
#[serde(rename_all = "camelCase")]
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
    #[serde(flatten)]
    pub controls: ScratchControls,
    pub search_open: bool,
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
    #[serde(flatten)]
    pub availability: ScratchAvailability,
    /// `"" | "offline" | "core_lost" | "no_root"`.
    pub disabled_reason: String,
    #[serde(skip)]
    pub placement: ScratchPlacement,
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
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct ScratchControls {
    pub paste_menu_enabled: bool,
    pub search_command_enabled: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct ScratchAvailability {
    pub can_open: bool,
    pub foreground_busy: bool,
    pub has_live_session: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum ScratchPlacement {
    Idle,
    Placing,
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

impl Default for ScratchSnapshot {
    fn default() -> Self {
        sigo_scratch_client::ScratchSnapshot::default().into()
    }
}

impl From<sigo_scratch_client::ScratchSnapshot> for ScratchSnapshot {
    fn from(snapshot: sigo_scratch_client::ScratchSnapshot) -> Self {
        use sigo_scratch_client::ScratchPhase as Phase;
        Self {
            open: snapshot.open,
            phase: match snapshot.phase {
                Phase::Hidden => ScratchPhase::Hidden,
                Phase::Opening => ScratchPhase::Opening,
                Phase::Ready => ScratchPhase::Ready,
                Phase::CoreLost => ScratchPhase::CoreLost,
                Phase::Error => ScratchPhase::Error,
                Phase::NeedsSpace => ScratchPhase::NeedsSpace,
            },
            pane_id: snapshot.pane_id.into(),
            terminal_id: snapshot.terminal_id.into(),
            root: snapshot.root,
            name: snapshot.name,
            heading: snapshot.heading,
            zoomed: snapshot.zoomed,
            focus_target: snapshot.focus_target,
            controls: ScratchControls {
                paste_menu_enabled: snapshot.controls.paste_menu_enabled,
                search_command_enabled: snapshot.controls.search_command_enabled,
            },
            search_open: snapshot.search_open,
            paste_generation: snapshot.paste_generation,
            generation: snapshot.generation,
            error: snapshot.error,
            recovery_action: snapshot.recovery_action,
            root_source: snapshot.root_source,
            space_id: snapshot.space_id.into(),
            availability: ScratchAvailability {
                foreground_busy: snapshot.availability.foreground_busy,
                can_open: snapshot.availability.can_open,
                has_live_session: snapshot.availability.has_live_session,
            },
            disabled_reason: snapshot.disabled_reason,
            placement: match snapshot.placement {
                sigo_scratch_client::PlacementPhase::Idle => ScratchPlacement::Idle,
                sigo_scratch_client::PlacementPhase::Placing => ScratchPlacement::Placing,
            },
            height_ratio: snapshot.height_ratio,
            height_px: snapshot.height_px,
            stage_width_px: snapshot.stage_width_px,
            stage_height_px: snapshot.stage_height_px,
            sheet_width_px: snapshot.sheet_width_px,
            sheet_height_px: snapshot.sheet_height_px,
            cols: snapshot.cols,
            rows: snapshot.rows,
            pending_input_bytes: snapshot.pending_input_bytes,
        }
    }
}

impl From<sigo_scratch_client::OpenAsPaneOutcome> for OpenAsPaneOutcome {
    fn from(outcome: sigo_scratch_client::OpenAsPaneOutcome) -> Self {
        Self {
            ok: outcome.ok,
            space_id: outcome.space_id.into(),
            tab_id: outcome.tab_id.into(),
            pane_id: outcome.pane_id.into(),
            terminal_id: outcome.terminal_id.into(),
            error: outcome.error,
            recovery_action: outcome.recovery_action,
        }
    }
}
