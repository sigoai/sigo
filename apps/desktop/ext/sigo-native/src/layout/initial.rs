use super::PaneResizeVm;
use crate::binding_id::OptionalJsId;
use crate::bindings::labels::ResolvedScheme;
use crate::bindings::layout::snapshot::{
    AgentAvailabilityVm, LayoutShellSnapshot, PeekSnapshotVm, UndoToastVm, WorktreePickerVm,
};
use sigo_environment_client::{AgentAvailabilityInfo, AgentPresetAvailabilityInfo};

impl Default for AgentAvailabilityVm {
    fn default() -> Self {
        Self {
            claude: String::from("unspecified"),
            codex: String::from("unspecified"),
            opencode: String::from("unspecified"),
            antigravity: String::from("unspecified"),
        }
    }
}

fn map_preset_availability(state: AgentPresetAvailabilityInfo) -> String {
    match state {
        AgentPresetAvailabilityInfo::Available => String::from("available"),
        AgentPresetAvailabilityInfo::Missing => String::from("missing"),
        AgentPresetAvailabilityInfo::Unspecified => String::from("unspecified"),
    }
}

impl From<AgentAvailabilityInfo> for AgentAvailabilityVm {
    fn from(info: AgentAvailabilityInfo) -> Self {
        Self {
            claude: map_preset_availability(info.claude),
            codex: map_preset_availability(info.codex),
            opencode: map_preset_availability(info.opencode),
            antigravity: map_preset_availability(info.antigravity),
        }
    }
}

impl Default for LayoutShellSnapshot {
    fn default() -> Self {
        Self {
            connected: false,
            environment_id: OptionalJsId::default(),
            core_id: OptionalJsId::default(),
            version: 0,
            window_title: String::from("Sigo"),
            theme: ResolvedScheme::Dark,
            full_screen: false,
            sidebar_toggle_x: 84,
            search_icon_x: 12,
            sidebar_toggle_aligned_with_search: false,
            active_space_id: OptionalJsId::default(),
            active_tab_id: OptionalJsId::default(),
            focused_pane_id: OptionalJsId::default(),
            waiting_pane_ids: Vec::new(),
            pending_input_recovery_ids: Vec::new(),
            closing_pane_ids: Vec::new(),
            pane_edit_frame: 0,
            pane_edit_notice: String::new(),
            pane_edit_notice_id: 0,
            zoomed_pane_id: OptionalJsId::default(),
            focus_directions: Vec::new(),
            spaces: Vec::new(),
            tabs: Vec::new(),
            panes: Vec::new(),
            stage_panes: Vec::new(),
            kept_panes: Vec::new(),
            stage_dividers: Vec::new(),
            stage_gap: sigo_layout_client::PANE_GAP,
            pane_resize: PaneResizeVm::default(),
            peek: PeekSnapshotVm::default(),
            undo_toast: UndoToastVm::default(),
            close_question: None,
            closing_terminal_ids: Vec::new(),
            worktree_picker: WorktreePickerVm::default(),
            closed_history_len: 0,
            edit_write_count: 0,
            live_resize_present_count: 0,
            last_copied_terminal_id: OptionalJsId::default(),
        }
    }
}
