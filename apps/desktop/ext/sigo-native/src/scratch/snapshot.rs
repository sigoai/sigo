use super::{
    DEFAULT_HEIGHT_RATIO, DEFAULT_STAGE_HEIGHT, DEFAULT_STAGE_WIDTH, OptionalJsId, PaneId,
    SCRATCH_PANE_ID, ScratchPhase, ScratchSnapshot, compute_grid, pixels,
};

impl Default for ScratchSnapshot {
    fn default() -> Self {
        let (cols, rows) = compute_grid(
            DEFAULT_STAGE_WIDTH,
            DEFAULT_STAGE_HEIGHT * DEFAULT_HEIGHT_RATIO,
        );
        Self {
            open: false,
            phase: ScratchPhase::Hidden,
            pane_id: PaneId::from_static(SCRATCH_PANE_ID).into(),
            terminal_id: OptionalJsId::default(),
            root: String::new(),
            name: String::new(),
            heading: String::from("Scratch"),
            zoomed: false,
            focus_target: String::from("main-pane"),
            paste_menu_enabled: true,
            search_command_enabled: true,
            search_open: false,
            observing: false,
            paste_generation: 0,
            generation: 0,
            error: String::new(),
            recovery_action: String::new(),
            root_source: String::new(),
            space_id: OptionalJsId::default(),
            foreground_busy: false,
            can_open: false,
            disabled_reason: String::from("core_lost"),
            needs_space: false,
            open_as_pane_busy: false,
            height_ratio: DEFAULT_HEIGHT_RATIO,
            height_px: pixels((DEFAULT_STAGE_HEIGHT * DEFAULT_HEIGHT_RATIO).round()),
            stage_width_px: pixels(DEFAULT_STAGE_WIDTH),
            stage_height_px: pixels(DEFAULT_STAGE_HEIGHT),
            sheet_width_px: pixels(DEFAULT_STAGE_WIDTH),
            sheet_height_px: pixels((DEFAULT_STAGE_HEIGHT * DEFAULT_HEIGHT_RATIO).round()),
            cols,
            rows,
            pending_input_bytes: 0,
            has_live_session: false,
            revision: 0,
        }
    }
}
