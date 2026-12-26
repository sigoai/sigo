use sigo_types::id::{PaneId, SpaceId, TerminalId};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PlacementPhase {
    Idle,
    Placing,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Controls {
    pub paste_menu_enabled: bool,
    pub search_command_enabled: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Availability {
    pub can_open: bool,
    pub foreground_busy: bool,
    pub has_live_session: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ScratchSnapshot {
    pub open: bool,
    pub phase: ScratchPhase,
    pub pane_id: PaneId,
    pub terminal_id: Option<TerminalId>,
    pub root: String,
    pub name: String,
    pub heading: String,
    pub zoomed: bool,
    pub focus_target: String,
    pub controls: Controls,
    pub search_open: bool,
    pub paste_generation: u64,
    pub generation: u64,
    pub error: String,
    pub recovery_action: String,
    pub root_source: String,
    pub space_id: Option<SpaceId>,
    pub availability: Availability,
    pub placement: PlacementPhase,
    pub disabled_reason: String,
    pub height_ratio: f32,
    pub height_px: u32,
    pub stage_width_px: u32,
    pub stage_height_px: u32,
    pub sheet_width_px: u32,
    pub sheet_height_px: u32,
    pub cols: u16,
    pub rows: u16,
    pub pending_input_bytes: u32,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum ScratchPhase {
    #[default]
    Hidden,
    Opening,
    Ready,
    CoreLost,
    Error,
    NeedsSpace,
}

impl Default for ScratchSnapshot {
    fn default() -> Self {
        crate::core::ScratchCore::default().snapshot()
    }
}
