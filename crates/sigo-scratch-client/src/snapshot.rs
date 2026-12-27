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

impl ScratchSnapshot {
    /// A capture belongs to the active sheet, never to its mounted terminal.
    pub fn capture_target(&self, source: Option<&PaneId>) -> Option<crate::CaptureTarget> {
        if !self.open {
            return None;
        }
        let claim = match self.phase {
            ScratchPhase::Opening => true,
            ScratchPhase::Ready => {
                self.focus_target == "scratch-input" && source != Some(&self.pane_id)
            }
            ScratchPhase::Error | ScratchPhase::CoreLost => self.focus_target == "scratch-input",
            ScratchPhase::Hidden | ScratchPhase::NeedsSpace => false,
        };
        claim.then_some(crate::CaptureTarget {
            generation: self.generation,
            paste_generation: self.paste_generation,
        })
    }

    pub fn capture_current(&self, generation: u64) -> bool {
        self.generation == generation && (self.open || self.phase == ScratchPhase::NeedsSpace)
    }

    pub fn owns_focus(&self) -> bool {
        self.open
            && self.phase == ScratchPhase::Ready
            && crate::owns_scratch_focus(&self.focus_target)
    }

    pub fn can_open_as_pane(&self, source: Option<&PaneId>) -> bool {
        source.is_none_or(crate::is_scratch_pane_id)
            && self.owns_focus()
            && self.placement == PlacementPhase::Idle
    }
}

#[cfg(test)]
mod capture_tests {
    use super::*;

    #[test]
    fn capture_excludes_the_sheet_terminal_and_rejects_obsolete_generations() {
        let snapshot = ScratchSnapshot {
            open: true,
            phase: ScratchPhase::Ready,
            focus_target: "scratch-input".to_owned(),
            generation: 4,
            paste_generation: 8,
            ..ScratchSnapshot::default()
        };
        assert!(snapshot.capture_target(Some(&snapshot.pane_id)).is_none());
        let target = snapshot.capture_target(None).unwrap();
        assert_eq!(target.generation, 4);
        assert_eq!(target.paste_generation, 8);
        assert!(snapshot.capture_current(4));
        assert!(!snapshot.capture_current(3));
        assert!(snapshot.can_open_as_pane(None));
        assert!(
            !ScratchSnapshot {
                placement: PlacementPhase::Placing,
                ..snapshot
            }
            .can_open_as_pane(None)
        );
    }
}
