//! Pure sans-IO workbench scene state machine (`WorkbenchSceneMachine`):
//! spaces, tabs, split-tree focus navigation, zoom, live divider drags, Terminal Peek,
//! undo-close history/toast, and macOS full-screen sidebar alignment (ADR-0087, SIGO-1053).

use alloc::borrow::ToOwned;
use alloc::collections::BTreeMap;
use alloc::format;
use alloc::string::String;
use alloc::vec;
use alloc::vec::Vec;
use sigo_types::id::{LayoutIntentId, PaneId, SpaceId, SplitChildId, SplitId, TabId, TerminalId};

use serde::{Deserialize, Serialize};

use crate::edit::{ClosedEntry, LayoutIntent};
use crate::model::{
    AgentState, LayoutModel, NormalizedRect, PaneContent, PaneNode, SpaceModel, SplitAxis,
    SplitChildSize, SplitDirection, SplitNode, TabModel, VersionedLayoutDocument, normalize_weight,
};
use crate::pane_resize::{PaneResizeSave, PaneResizeSession, PaneResizeStop};

/// Maximum closed entries kept in the Reopen Closed history stack.
pub const MAX_CLOSED_HISTORY: usize = 20;

/// Minimum fraction of a pair's combined weight that either side of a split divider may shrink to.
pub const MIN_SPLIT_FRACTION: f64 = 0.12;

/// Visual theme mode matching `DeskShell` / `TerminalPeek` design boards.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ThemeMode {
    #[default]
    Dark,
    Light,
}

/// Control mode for Terminal Peek (`Observing` vs `Controlled` — never `"read-only"`).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PeekControlMode {
    #[default]
    Observing,
    Controlled,
}

impl PeekControlMode {
    #[must_use]
    pub const fn label(self) -> &'static str {
        match self {
            Self::Observing => "Observing",
            Self::Controlled => "Controlled",
        }
    }
}

/// Viewport sizing mode for Terminal Peek (`TerminalPeek.dc.html` `peek=fitted`).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PeekFitMode {
    #[default]
    Fitted,
    ActualSize,
}

/// One breadcrumb entry when browsing a parent agent and its nested helper terminals in Peek.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PeekStackFrame {
    pub terminal_id: TerminalId,
    pub title: String,
    pub status: AgentState,
}

/// Active Terminal Peek session (`DP-064..071`, `TerminalPeek.dc.html`).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PeekSession {
    pub terminal_id: TerminalId,
    pub title: String,
    pub parent_terminal_id: Option<TerminalId>,
    pub parent_title: Option<String>,
    pub status: AgentState,
    pub control_mode: PeekControlMode,
    pub fit_mode: PeekFitMode,
    /// `true` until the first styled terminal frame arrives (`DP-067`, `DP-070`).
    pub loading: bool,
    /// `true` when the backing process has exited while retaining the last styled frame (`DP-066`, `DP-069`).
    pub exited: bool,
    pub exit_code: Option<i32>,
    /// Initial requested grid `(cols, rows)` set while staying `Observing` (`DP-064`).
    pub initial_cols: u16,
    pub initial_rows: u16,
    /// Ancestor frames when drilling into nested helper terminals (`DP-068`, `DP-071`).
    pub back_stack: Vec<PeekStackFrame>,
    /// Optional nested helper terminal IDs discovered under the current branch.
    pub helper_terminals: Vec<PeekStackFrame>,
    /// Whether the Peek action menu ("Copy terminal ID") is open.
    pub menu_open: bool,
}

impl PeekSession {
    /// Returns the `TerminalPeek` board state tag matching `TerminalPeek.dc.html`.
    #[must_use]
    pub fn board_state(&self) -> &'static str {
        if self.menu_open {
            "menu"
        } else if self.loading {
            "loading"
        } else if self.exited {
            "exited"
        } else if !self.back_stack.is_empty() || !self.helper_terminals.is_empty() {
            "nested"
        } else if self.control_mode == PeekControlMode::Controlled {
            "control"
        } else if self.fit_mode == PeekFitMode::Fitted {
            "fitted"
        } else {
            "observing"
        }
    }
}

/// Active live split-divider drag session (`DP-052`, `DP-073`, `DP-074`).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DividerDragSession {
    pub space_id: SpaceId,
    pub tab_id: TabId,
    pub split_id: SplitId,
    pub axis: SplitAxis,
    /// Index of the child immediately before the dragged divider (`0..children.len() - 1`).
    pub divider_index: usize,
    /// Snapshot of sibling `(id, weight)` at drag start.
    pub initial_weights: Vec<(SplitChildId, f64)>,
    /// Current live preview `(id, weight)` updated smoothly during drag.
    pub preview_weights: Vec<(SplitChildId, f64)>,
    /// `true` when the dragged pane is controlled (writer resizes real PTY); `false` when `Observing`
    /// viewer (preserves font size, fixed fit ratio, and underlying PTY size per `DP-073`).
    pub writer_mode: bool,
    /// Whether the current preview differs from its initial weights.
    pub dirty: bool,
}

impl DividerDragSession {
    /// Captures an isolated preview from the current split without mutating the scene.
    #[must_use]
    pub fn for_split(
        space_id: &SpaceId,
        tab_id: &TabId,
        root: &SplitNode,
        split_id: &SplitId,
        divider_index: usize,
        writer_mode: bool,
    ) -> Option<Self> {
        let (axis, children) = find_split_children(root, split_id)?;
        if divider_index >= children.len().saturating_sub(1) {
            return None;
        }
        let weights: Vec<(SplitChildId, f64)> = children
            .iter()
            .map(|c| (c.id(), normalize_weight(c.weight())))
            .collect();
        Some(Self {
            space_id: space_id.to_owned(),
            tab_id: tab_id.to_owned(),
            split_id: split_id.to_owned(),
            axis,
            divider_index,
            initial_weights: weights.clone(),
            preview_weights: weights,
            writer_mode,
            dirty: false,
        })
    }

    /// Updates `preview_weights` by applying a normalized `delta_fraction` across the container.
    ///
    /// Preserves the sum of the adjacent pair's weights and clamps both sides to at least
    /// `MIN_SPLIT_FRACTION` of the pair's sum.
    pub fn apply_delta(&mut self, delta_fraction: f64) {
        if !delta_fraction.is_finite() {
            return;
        }
        let left_idx = self.divider_index;
        let right_idx = left_idx + 1;
        if right_idx >= self.initial_weights.len() {
            return;
        }
        let total: f64 = self
            .initial_weights
            .iter()
            .map(|(_, w)| normalize_weight(*w))
            .sum();
        if total <= f64::EPSILON {
            return;
        }
        let (Some((_, left_weight)), Some((_, right_weight))) = (
            self.initial_weights.get(left_idx),
            self.initial_weights.get(right_idx),
        ) else {
            return;
        };
        let init_left = normalize_weight(*left_weight);
        let init_right = normalize_weight(*right_weight);
        let pair_sum = init_left + init_right;
        let min_side = pair_sum * MIN_SPLIT_FRACTION;
        let max_side = (pair_sum - min_side).max(min_side);

        let delta_weight = delta_fraction * total;
        let next_left = (init_left + delta_weight).clamp(min_side, max_side);
        let next_right = (pair_sum - next_left).max(min_side);

        if let Some(slot) = self.preview_weights.get_mut(left_idx) {
            slot.1 = next_left;
        }
        if let Some(slot) = self.preview_weights.get_mut(right_idx) {
            slot.1 = next_right;
        }
        self.dirty = (next_left - init_left).abs() > 1e-4;
    }

    /// Moves the divider by `step`, a share of the two sides together, from where it is now.
    /// Returns whether it moved.
    pub fn nudge(&mut self, step: f64) -> bool {
        let (Some((before, pair)), Some((initial, _))) = (
            pair_at(&self.preview_weights, self.divider_index),
            pair_at(&self.initial_weights, self.divider_index),
        ) else {
            return false;
        };
        let total: f64 = self
            .initial_weights
            .iter()
            .map(|(_, w)| normalize_weight(*w))
            .sum();
        self.apply_delta((before + step * pair - initial) / total);
        pair_at(&self.preview_weights, self.divider_index)
            .is_some_and(|(after, _)| (after - before).abs() > 1e-9)
    }

    /// Share of the side before the divider, `0.0..=1.0` of the two sides together.
    #[must_use]
    pub fn first_share(&self) -> Option<f64> {
        let (first, pair) = pair_at(&self.preview_weights, self.divider_index)?;
        Some(first / pair)
    }

    /// Converts the finished drag into a single `LayoutIntent::ResizeSplit` if weights changed.
    #[must_use]
    pub fn into_resize_intent(&self) -> Option<LayoutIntent> {
        if !self.dirty {
            return None;
        }
        let sizes = self
            .preview_weights
            .iter()
            .map(|(id, weight)| SplitChildSize {
                id: id.clone(),
                weight: normalize_weight(*weight),
            })
            .collect();
        Some(LayoutIntent::ResizeSplit {
            space_id: self.space_id.clone(),
            tab_id: self.tab_id.clone(),
            split_id: self.split_id.clone(),
            sizes,
        })
    }

    /// Whether live drag frames should presize/resize the underlying PTY (`DP-073` vs `DP-074`).
    #[must_use]
    pub const fn should_resize_pty(&self) -> bool {
        self.writer_mode
    }
}

/// Undo-close toast state matching `MainUndoClose.dc.html`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UndoToastState {
    /// Increases every time the notice is shown or its text changes, so a shell timer that
    /// expires an older notice cannot dismiss a newer one.
    pub seq: u64,
    /// Board variant: `"offer"`, `"several"`, `"space"`, `"fallback"`, `"partial"`, `"failed"`.
    pub variant: String,
    pub text: String,
    pub detail: Option<String>,
    pub can_undo: bool,
}

/// Window chrome layout metrics for macOS full-screen alignment (`DP-050`, `DeskShell.dc.html`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowChromeMetrics {
    pub full_screen: bool,
    /// Horizontal offset (points) of the sidebar toggle button (`84` windowed next to traffic
    /// lights; `12` in macOS native full screen, aligned directly with the Search icon).
    pub sidebar_toggle_x: u16,
    /// Horizontal offset (points) of the Search icon inside the sidebar.
    pub search_icon_x: u16,
    /// `true` when sidebar toggle aligns cleanly with Search in full screen (`DP-050`).
    pub sidebar_toggle_aligned_with_search: bool,
}

impl WindowChromeMetrics {
    #[must_use]
    pub const fn compute(full_screen: bool) -> Self {
        let search_icon_x = 12;
        let sidebar_toggle_x = if full_screen { search_icon_x } else { 84 };
        Self {
            full_screen,
            sidebar_toggle_x,
            search_icon_x,
            sidebar_toggle_aligned_with_search: full_screen && sidebar_toggle_x == search_icon_x,
        }
    }
}

/// Terminals that no pane shows any more because of these closes.
fn hidden_terminals(entries: &[ClosedEntry]) -> Vec<TerminalId> {
    let mut terminals: Vec<TerminalId> = Vec::new();
    for id in entries.iter().flat_map(ClosedEntry::hidden_terminals) {
        if !terminals.contains(&id) {
            terminals.push(id);
        }
    }
    terminals
}

/// Pure sans-IO state machine owning workbench navigation, focus, zoom, Peek, live divider drag,
/// undo-close stack, and window-chrome state.
#[derive(Clone, Debug)]
pub struct WorkbenchSceneMachine {
    document: VersionedLayoutDocument,
    active_space_id: Option<SpaceId>,
    recent_tabs_by_space: BTreeMap<SpaceId, Vec<TabId>>,
    focused_pane_by_tab: BTreeMap<TabId, PaneId>,
    zoomed_pane_id: Option<PaneId>,
    peek: Option<PeekSession>,
    divider_drag: Option<DividerDragSession>,
    pane_resize: Option<PaneResizeSession>,
    pane_resize_stop: PaneResizeStop,
    closed_history: Vec<ClosedEntry>,
    undo_toast: Option<UndoToastState>,
    /// Last `seq` handed to a notice; never reused within this machine.
    undo_toast_seq: u64,
    /// How many entries at the top of `closed_history` the current close notice counts: only
    /// the closes made in a row while it is showing, not the whole history.
    undo_streak: usize,
    /// How many entries at the top of `closed_history` still have their programs to end. They
    /// end when no notice is left, whichever notices came and went since they closed.
    unsettled: usize,
    /// Terminals whose close is settled, to be ended by the client.
    to_end: Vec<TerminalId>,
    /// Terminals the client is ending or ended. Their ids are never used again, so they stay here:
    /// the core can report one a moment longer.
    ending: Vec<TerminalId>,
    full_screen: bool,
    theme: ThemeMode,
    /// Window title stays `"Sigo"` even when panes are renamed (`DP-059`).
    window_title: String,
}

impl Default for WorkbenchSceneMachine {
    fn default() -> Self {
        Self::new()
    }
}

impl WorkbenchSceneMachine {
    #[must_use]
    pub fn new() -> Self {
        Self {
            document: VersionedLayoutDocument::default(),
            active_space_id: None,
            recent_tabs_by_space: BTreeMap::new(),
            focused_pane_by_tab: BTreeMap::new(),
            zoomed_pane_id: None,
            peek: None,
            divider_drag: None,
            pane_resize: None,
            pane_resize_stop: PaneResizeStop::default(),
            closed_history: Vec::new(),
            undo_toast: None,
            undo_toast_seq: 0,
            undo_streak: 0,
            unsettled: 0,
            to_end: Vec::new(),
            ending: Vec::new(),
            full_screen: false,
            theme: ThemeMode::Dark,
            window_title: String::from("Sigo"),
        }
    }

    /// Reconciles an authoritative versioned layout document from the Host daemon while preserving
    /// valid active space/tab/pane selection and clearing stale zoom/drag state.
    pub fn apply_document(&mut self, doc: VersionedLayoutDocument) {
        if self
            .pane_resize
            .as_ref()
            .is_some_and(|resize| !resize.is_saving() && resize.version != doc.version)
        {
            self.stop_pane_resize();
        }
        if let Some(space_id) = self.active_space_id.as_ref()
            && let Some(tab_id) = self.active_tab_id()
        {
            if let Some(next_tab) = doc.model.tab(space_id, tab_id) {
                if let Some(pane_id) = self.focused_pane_id()
                    && next_tab.root.find_pane(pane_id).is_none()
                    && let Some(previous_tab) = self.active_tab()
                    && let Some(next_pane) =
                        surviving_split_neighbor(&previous_tab.root, pane_id, &next_tab.root)
                {
                    self.focused_pane_by_tab
                        .insert(tab_id.to_owned(), next_pane.to_owned());
                }
            } else {
                let replacement = self
                    .document
                    .model
                    .space(space_id)
                    .zip(doc.model.space(space_id))
                    .and_then(|(previous, next)| self.tab_after_removal(previous, next, tab_id))
                    .cloned();
                if let Some(tab_id) = replacement {
                    let space_id = space_id.to_owned();
                    self.remember_tab(&space_id, &tab_id);
                }
                self.zoomed_pane_id = None;
                self.clear_live_resize();
            }
        }
        self.recent_tabs_by_space.retain(|space_id, tabs| {
            let Some(space) = doc.model.space(space_id) else {
                return false;
            };
            tabs.retain(|id| space.tabs.iter().any(|tab| &tab.id == id));
            !tabs.is_empty()
        });
        self.document = doc;
        self.reconcile_selection();
    }

    #[must_use]
    pub fn document(&self) -> &VersionedLayoutDocument {
        &self.document
    }

    #[must_use]
    pub fn model(&self) -> &LayoutModel {
        &self.document.model
    }

    #[must_use]
    pub fn active_space_id(&self) -> Option<&SpaceId> {
        self.active_space_id.as_ref()
    }

    #[must_use]
    pub fn active_tab_id(&self) -> Option<&TabId> {
        self.front_tab_in_space(self.active_space_id.as_ref()?)
    }

    /// The tab that shows when `space_id` comes to the front, once it has been there.
    #[must_use]
    pub fn front_tab_in_space(&self, space_id: &SpaceId) -> Option<&TabId> {
        self.recent_tabs_by_space.get(space_id)?.last()
    }

    #[must_use]
    pub fn focused_pane_id(&self) -> Option<&PaneId> {
        self.focused_pane_in_tab(self.active_tab_id()?)
    }

    #[must_use]
    pub fn focused_pane_in_tab(&self, tab_id: &TabId) -> Option<&PaneId> {
        self.focused_pane_by_tab.get(tab_id)
    }

    #[must_use]
    pub fn active_tab(&self) -> Option<&TabModel> {
        let space_id = self.active_space_id()?;
        let tab_id = self.active_tab_id()?;
        self.document.model.tab(space_id, tab_id)
    }

    #[must_use]
    pub fn focused_pane(&self) -> Option<&PaneNode> {
        let pane_id = self.focused_pane_id()?;
        self.active_tab()?.root.find_pane(pane_id)
    }

    #[must_use]
    pub fn zoomed_pane_id(&self) -> Option<&PaneId> {
        self.zoomed_pane_id.as_ref()
    }

    #[must_use]
    pub fn peek(&self) -> Option<&PeekSession> {
        self.peek.as_ref()
    }

    #[must_use]
    pub fn divider_drag(&self) -> Option<&DividerDragSession> {
        self.divider_drag.as_ref()
    }

    #[must_use]
    pub fn closed_history(&self) -> &[ClosedEntry] {
        &self.closed_history
    }

    #[must_use]
    pub fn undo_toast(&self) -> Option<&UndoToastState> {
        self.undo_toast.as_ref()
    }

    #[must_use]
    pub const fn theme(&self) -> ThemeMode {
        self.theme
    }

    pub fn set_theme(&mut self, theme: ThemeMode) {
        self.theme = theme;
    }

    #[must_use]
    pub fn window_title(&self) -> &str {
        &self.window_title
    }

    #[must_use]
    pub const fn chrome_metrics(&self) -> WindowChromeMetrics {
        WindowChromeMetrics::compute(self.full_screen)
    }

    pub fn set_full_screen(&mut self, full_screen: bool) -> WindowChromeMetrics {
        self.full_screen = full_screen;
        self.chrome_metrics()
    }

    /// Selects a Space and restores its last active tab and focused pane. Like every way to a place
    /// in the layout, it closes the Peek that covers the panes.
    pub fn select_space(&mut self, space_id: &SpaceId) -> bool {
        if self.document.model.space(space_id).is_none() {
            return false;
        }
        if self.active_space_id.as_ref() != Some(space_id) {
            self.zoomed_pane_id = None;
            self.clear_live_resize();
        }
        self.peek = None;
        self.active_space_id = Some(space_id.to_owned());
        self.reconcile_selection();
        true
    }

    /// Selects a Tab within the active Space (or locates its owning Space) and restores focus.
    pub fn select_tab(&mut self, space_id: &SpaceId, tab_id: &TabId) -> bool {
        if self.document.model.tab(space_id, tab_id).is_none() {
            return false;
        }
        if self.active_tab_id() != Some(tab_id) {
            self.zoomed_pane_id = None;
            self.clear_live_resize();
        }
        self.peek = None;
        self.active_space_id = Some(space_id.to_owned());
        self.remember_tab(space_id, tab_id);
        self.reconcile_selection();
        true
    }

    /// Navigates to the next or previous **available** tab in the active Space, skipping
    /// unavailable/empty tabs (`DP-077`) and restoring keyboard focus to its active terminal pane.
    pub fn step_tab(&mut self, delta: isize) -> Option<PaneId> {
        let space_id = self.active_space_id.clone()?;
        let space = self.document.model.space(&space_id)?;
        let available: Vec<&TabModel> = space.tabs.iter().filter(|t| t.is_available()).collect();
        if available.is_empty() {
            return None;
        }
        let current_tab_id = self.active_tab_id();
        let current_pos = available
            .iter()
            .position(|t| Some(&t.id) == current_tab_id)
            .unwrap_or(0);
        let next_pos = cyclic_step(current_pos, delta, available.len());
        let next_tab_id = available.get(next_pos)?.id.clone();
        self.select_tab(&space_id, &next_tab_id);
        self.focused_pane_id().cloned()
    }

    /// Focuses a pane by ID anywhere in the layout (switching Space/Tab if needed).
    pub fn focus_pane(&mut self, pane_id: &PaneId) -> bool {
        let Some((space, tab, _)) = self.document.model.locate_pane(pane_id) else {
            return false;
        };
        let space_id = space.id.clone();
        let tab_id = tab.id.clone();
        if self.active_tab_id() != Some(&tab_id) {
            self.clear_live_resize();
        }
        // Going to a pane that zoom hides brings the split back (Decision 0168).
        if self.zoomed_pane_id.as_ref() != Some(pane_id) {
            self.zoomed_pane_id = None;
        }
        self.peek = None;
        self.active_space_id = Some(space_id.clone());
        self.remember_tab(&space_id, &tab_id);
        self.focused_pane_by_tab.insert(tab_id, pane_id.to_owned());
        true
    }

    /// Focuses the first pane hosting `terminal_id`, switching Space/Tab as needed.
    pub fn focus_terminal(&mut self, terminal_id: &TerminalId) -> Option<PaneId> {
        let pane_id = self
            .document
            .model
            .locate_terminal(terminal_id)?
            .2
            .id
            .clone();
        self.focus_pane(&pane_id).then_some(pane_id)
    }

    /// Moves keyboard focus to the nearest pane in `direction` within the active tab.
    pub fn focus_pane_direction(&mut self, direction: SplitDirection) -> Option<PaneId> {
        let target_id = self.pane_toward(direction)?;
        self.focus_pane(&target_id).then_some(target_id)
    }

    /// The nearest pane in `direction` from the focused one, within the active tab.
    #[must_use]
    pub fn pane_toward(&self, direction: SplitDirection) -> Option<PaneId> {
        let tab = self.active_tab()?;
        let current_id = self.focused_pane_id()?;
        let mut rects = Vec::new();
        tab.root.layout_rects(NormalizedRect::UNIT, &mut rects);
        let (_, origin) = rects.iter().find(|(id, _)| id == current_id)?;
        let ox = origin.center_x();
        let oy = origin.center_y();

        let mut best: Option<(f64, PaneId)> = None;
        for (id, rect) in &rects {
            if id == current_id {
                continue;
            }
            let cx = rect.center_x();
            let cy = rect.center_y();
            let (primary, secondary) = match direction {
                SplitDirection::Left => (ox - cx, (oy - cy).abs()),
                SplitDirection::Right => (cx - ox, (oy - cy).abs()),
                SplitDirection::Up => (oy - cy, (ox - cx).abs()),
                SplitDirection::Down => (cy - oy, (ox - cx).abs()),
            };
            if primary <= 1e-4 {
                continue;
            }
            let score = primary + secondary * 2.0;
            if best
                .as_ref()
                .is_none_or(|(best_score, _)| score < *best_score)
            {
                best = Some((score, id.clone()));
            }
        }
        best.map(|(_, id)| id)
    }

    /// Cycles focus linearly (`delta = +1` next pane, `-1` previous pane) within the active tab.
    pub fn step_pane_focus(&mut self, delta: isize) -> Option<PaneId> {
        let tab = self.active_tab()?;
        let panes: Vec<PaneId> = tab.panes().into_iter().map(|p| p.id.clone()).collect();
        if panes.is_empty() {
            return None;
        }
        let current = self
            .focused_pane_id()
            .and_then(|id| panes.iter().position(|p| p == id))
            .unwrap_or(0);
        let next = cyclic_step(current, delta, panes.len());
        let target = panes.get(next)?.clone();
        self.focus_pane(&target).then_some(target)
    }

    /// Toggles zoom on the focused pane (`DP-076`). Preserves split tree & running processes.
    pub fn toggle_zoom_focused_pane(&mut self) -> Option<PaneId> {
        self.clear_live_resize();
        let focused = self.focused_pane_id()?.to_owned();
        let pane_count = self.active_tab().map_or(0, |t| t.panes().len());
        if pane_count <= 1 {
            self.zoomed_pane_id = None;
            return None;
        }
        if self.zoomed_pane_id.as_ref() == Some(&focused) {
            self.zoomed_pane_id = None;
        } else {
            self.zoomed_pane_id = Some(focused);
        }
        self.zoomed_pane_id.clone()
    }

    /// Shows the split tree again after creating and focusing a split.
    pub fn clear_pane_zoom(&mut self) {
        self.zoomed_pane_id = None;
    }

    /// Returns the terminal ID to copy for `Copy terminal ID` (`DP-049`):
    /// prefers an open Terminal Peek's terminal ID, otherwise the focused pane's terminal ID.
    #[must_use]
    pub fn active_copy_terminal_id(&self) -> Option<&TerminalId> {
        if let Some(peek) = &self.peek {
            return Some(&peek.terminal_id);
        }
        self.focused_pane()?.terminal_id()
    }

    /// Returns the list of pane IDs visible on screen right now (taking active tab & zoom into account).
    #[must_use]
    pub fn visible_pane_ids(&self) -> Vec<PaneId> {
        let Some(tab) = self.active_tab() else {
            return Vec::new();
        };
        if let Some(zoomed) = &self.zoomed_pane_id
            && tab.root.find_pane(zoomed).is_some()
        {
            return vec![zoomed.clone()];
        }
        tab.panes().into_iter().map(|p| p.id.clone()).collect()
    }

    /// Begins a live native split divider drag (`sigo.divider`).
    pub fn begin_divider_drag(
        &mut self,
        split_id: &SplitId,
        divider_index: usize,
        writer_mode: bool,
    ) -> bool {
        let (Some(space_id), Some(tab)) = (self.active_space_id(), self.active_tab()) else {
            return false;
        };
        let Some(drag) = DividerDragSession::for_split(
            space_id,
            &tab.id,
            &tab.root,
            split_id,
            divider_index,
            writer_mode,
        ) else {
            return false;
        };
        self.divider_drag = Some(drag);
        true
    }

    /// Updates the active live divider drag with normalized `delta_fraction`.
    pub fn update_divider_drag(&mut self, delta_fraction: f64) -> Option<&DividerDragSession> {
        let drag = self.divider_drag.as_mut()?;
        drag.apply_delta(delta_fraction);
        Some(drag)
    }

    fn clear_live_resize(&mut self) {
        self.divider_drag = None;
        self.pane_resize = None;
    }

    #[must_use]
    pub const fn pane_resize(&self) -> Option<&PaneResizeSession> {
        self.pane_resize.as_ref()
    }

    #[must_use]
    pub const fn pane_resize_stop(&self) -> &PaneResizeStop {
        &self.pane_resize_stop
    }

    fn stop_pane_resize(&mut self) {
        if let Some(resize) = self.pane_resize.take() {
            self.pane_resize_stop = PaneResizeStop {
                count: self.pane_resize_stop.count.wrapping_add(1),
                pane_id: Some(resize.pane_id),
            };
        }
    }

    /// Starts Resize mode on `pane_id` (the focused pane without one) and focuses it. Refuses when
    /// the tab shows no divider next to the pane.
    pub fn begin_pane_resize(&mut self, pane_id: Option<&PaneId>, writer_mode: bool) -> bool {
        if self.pane_resize.is_some() || self.zoomed_pane_id.is_some() {
            return false;
        }
        let version = self.document.version;
        let (Some(space_id), Some(tab), Some(pane_id)) = (
            self.active_space_id(),
            self.active_tab(),
            pane_id.or_else(|| self.focused_pane_id()),
        ) else {
            return false;
        };
        let Some(resize) = PaneResizeSession::start(space_id, tab, pane_id, version, writer_mode)
        else {
            return false;
        };
        let pane_id = resize.pane_id.clone();
        self.divider_drag = None;
        self.focus_pane(&pane_id);
        self.pane_resize = Some(resize);
        true
    }

    pub fn step_pane_resize(&mut self, direction: SplitDirection) -> bool {
        self.pane_resize
            .as_mut()
            .is_some_and(|resize| resize.step(direction))
    }

    /// Ends Resize mode and puts every divider back. Too late once the sizes are being saved.
    pub fn cancel_pane_resize(&mut self) -> bool {
        self.pane_resize
            .take_if(|resize| !resize.is_saving())
            .is_some()
    }

    /// Stops taking keys and returns what to save. The preview stays until
    /// [`Self::settle_pane_resize`], so the panes do not jump back while the core answers.
    pub fn begin_pane_resize_save(&mut self) -> Option<PaneResizeSave> {
        self.pane_resize.as_mut()?.begin_save()
    }

    /// Drops the preview after a save. A refused save counts as a layout change from elsewhere.
    pub fn settle_pane_resize(&mut self, saved: bool) {
        if !self
            .pane_resize
            .as_ref()
            .is_some_and(PaneResizeSession::is_saving)
        {
            return;
        }
        if saved {
            self.pane_resize = None;
        } else {
            self.stop_pane_resize();
        }
    }

    /// Finishes the live divider drag and returns a single `ResizeSplit` intent if weights changed.
    pub fn finish_divider_drag(&mut self) -> Option<LayoutIntent> {
        let drag = self.divider_drag.take()?;
        drag.into_resize_intent()
    }

    /// Opens Terminal Peek starting in `Observing` with header ready immediately (`DP-064..071`).
    #[expect(
        clippy::too_many_arguments,
        reason = "parameter struct waits for a second use"
    )]
    pub fn open_peek(
        &mut self,
        terminal_id: TerminalId,
        title: String,
        parent: Option<(TerminalId, String)>,
        status: AgentState,
        initial_cols: u16,
        initial_rows: u16,
        helpers: Vec<PeekStackFrame>,
    ) -> &PeekSession {
        let (parent_terminal_id, parent_title) = match parent {
            Some((id, name)) => (Some(id), Some(name)),
            None => (None, None),
        };
        self.peek.insert(PeekSession {
            terminal_id,
            title,
            parent_terminal_id,
            parent_title,
            status,
            control_mode: PeekControlMode::Observing,
            fit_mode: PeekFitMode::Fitted,
            loading: true,
            exited: false,
            exit_code: None,
            initial_cols: initial_cols.max(2),
            initial_rows: initial_rows.max(1),
            back_stack: Vec::new(),
            helper_terminals: helpers,
            menu_open: false,
        })
    }

    /// Marks the active Peek's first terminal frame as arrived.
    pub fn mark_peek_frame_arrived(&mut self) -> bool {
        let Some(peek) = self.peek.as_mut() else {
            return false;
        };
        let was_loading = peek.loading;
        peek.loading = false;
        was_loading
    }

    /// Transitions Terminal Peek from `Observing` to `Controlled` (`DP-065`).
    pub fn peek_take_control(&mut self) -> bool {
        let Some(peek) = self.peek.as_mut() else {
            return false;
        };
        peek.control_mode = PeekControlMode::Controlled;
        true
    }

    /// Marks the peeked process as exited while keeping Peek open with its last frame (`DP-066`, `DP-069`).
    pub fn peek_mark_exited(&mut self, exit_code: Option<i32>) -> bool {
        let Some(peek) = self.peek.as_mut() else {
            return false;
        };
        peek.exited = true;
        peek.exit_code = exit_code;
        peek.loading = false;
        peek.status = match exit_code {
            Some(0) | None => AgentState::Done,
            Some(_) => AgentState::Error,
        };
        true
    }

    /// Toggles Peek viewport fit mode (`Fitted` <-> `ActualSize`).
    pub fn peek_toggle_fit(&mut self) -> Option<PeekFitMode> {
        let peek = self.peek.as_mut()?;
        peek.fit_mode = match peek.fit_mode {
            PeekFitMode::Fitted => PeekFitMode::ActualSize,
            PeekFitMode::ActualSize => PeekFitMode::Fitted,
        };
        Some(peek.fit_mode)
    }

    /// Toggles the Peek "More actions" menu.
    pub fn peek_toggle_menu(&mut self) -> Option<bool> {
        let peek = self.peek.as_mut()?;
        peek.menu_open = !peek.menu_open;
        Some(peek.menu_open)
    }

    /// Drills into a nested helper terminal inside Peek (`DP-068`, `DP-071`).
    pub fn peek_browse_helper(
        &mut self,
        helper_terminal_id: TerminalId,
        helper_title: String,
        helper_status: AgentState,
    ) -> bool {
        let Some(peek) = self.peek.as_mut() else {
            return false;
        };
        let current_frame = PeekStackFrame {
            terminal_id: peek.terminal_id.clone(),
            title: peek.title.clone(),
            status: peek.status,
        };
        peek.back_stack.push(current_frame.clone());
        peek.parent_terminal_id = Some(current_frame.terminal_id);
        peek.parent_title = Some(current_frame.title);
        peek.terminal_id = helper_terminal_id;
        peek.title = helper_title;
        peek.status = helper_status;
        peek.control_mode = PeekControlMode::Observing;
        peek.loading = true;
        peek.exited = false;
        peek.exit_code = None;
        peek.menu_open = false;
        true
    }

    /// Returns from a nested helper terminal back to its parent in Peek (`DP-068`, `DP-071`).
    pub fn peek_navigate_parent(&mut self) -> bool {
        let Some(peek) = self.peek.as_mut() else {
            return false;
        };
        let Some(prev) = peek.back_stack.pop() else {
            return false;
        };
        peek.terminal_id = prev.terminal_id;
        peek.title = prev.title;
        peek.status = prev.status;
        peek.parent_terminal_id = peek.back_stack.last().map(|f| f.terminal_id.clone());
        peek.parent_title = peek.back_stack.last().map(|f| f.title.clone());
        peek.control_mode = PeekControlMode::Observing;
        peek.loading = false;
        peek.menu_open = false;
        true
    }

    /// Pins the currently peeked terminal into the active tab as a split pane (`DP-065`) and closes Peek.
    pub fn pin_peek_into_workbench(
        &mut self,
        intent_id: LayoutIntentId,
        direction: SplitDirection,
    ) -> Option<LayoutIntent> {
        let peek = self.peek.take()?;
        let space_id = self.active_space_id.clone()?;
        let tab_id = self.active_tab_id()?.to_owned();
        let pane_id = self.focused_pane_id()?.to_owned();
        Some(LayoutIntent::SplitPane {
            id: intent_id,
            space_id,
            tab_id,
            pane_id,
            terminal: peek.terminal_id,
            direction,
            title: (!peek.title.is_empty()).then_some(peek.title),
        })
    }

    /// Closes Terminal Peek and returns the focused pane ID that should reclaim keyboard focus.
    pub fn close_peek(&mut self) -> Option<PaneId> {
        self.peek = None;
        self.focused_pane_id().cloned()
    }

    /// Pushes a closed pane or tab onto the Reopen Closed undo stack (`DP-060`) and updates the
    /// `MainUndoClose` toast state.
    pub fn record_closed(&mut self, entry: ClosedEntry) {
        let in_streak = self
            .undo_toast
            .as_ref()
            .is_some_and(|t| t.variant == "offer" || t.variant == "several");
        self.closed_history.push(entry);
        self.unsettled += 1;
        self.undo_streak = if in_streak { self.undo_streak + 1 } else { 1 };
        self.trim_closed_history(MAX_CLOSED_HISTORY);
        self.show_streak_toast();
    }

    /// Adds to the close notice that the Space went away with its last tab.
    pub fn note_space_closed(&mut self, space_name: &str) {
        if let Some(toast) = self.undo_toast.as_mut() {
            toast.detail = Some(format!("It was the last tab, so {space_name} closed too."));
        }
    }

    /// Records the tabs of a Space that was closed as a whole, in the order they closed, under one
    /// notice. `agents` of its terminals are agents. [`Self::closed_space_len`] says how many
    /// entries bring the Space back.
    pub fn record_closed_space(
        &mut self,
        entries: Vec<ClosedEntry>,
        space_name: &str,
        agents: impl Fn(&TerminalId) -> bool,
    ) {
        let terminals = hidden_terminals(&entries);
        self.undo_streak = entries.len();
        self.unsettled += entries.len();
        self.closed_history.extend(entries);
        // A Space with more tabs than the history keeps still comes back whole.
        self.trim_closed_history(MAX_CLOSED_HISTORY.max(self.undo_streak));

        let (count, what) = match terminals.iter().filter(|id| agents(id)).count() {
            0 => (terminals.len(), "terminal"),
            count => (count, "agent"),
        };
        let text = match count {
            0 => format!("Closed {space_name}"),
            1 => format!("Closed {space_name} and its {what}"),
            count => format!("Closed {space_name} and its {count} {what}s"),
        };
        self.set_undo_toast("space", text, None, true);
    }

    /// Drops the oldest entries over `keep`. One that nobody could undo any more is settled.
    fn trim_closed_history(&mut self, keep: usize) {
        let extra = self.closed_history.len().saturating_sub(keep);
        let settled = self.closed_history.len() - self.unsettled;
        let dropped: Vec<ClosedEntry> = self.closed_history.drain(..extra).collect();
        self.unsettled = self.unsettled.min(self.closed_history.len());
        let unsettled = dropped.get(settled..).unwrap_or_default();
        self.to_end.extend(hidden_terminals(unsettled));
    }

    /// Settles the closes nobody undid: their programs are to end, and an ended program cannot
    /// come back, so they leave the history. A close that ended nothing, like that of a File
    /// pane, stays in it.
    fn settle_closes(&mut self) {
        let first = self.closed_history.len() - self.unsettled;
        self.unsettled = 0;
        for entry in self.closed_history.split_off(first) {
            let terminals = entry.hidden_terminals();
            if terminals.is_empty() {
                self.closed_history.push(entry);
            }
            for id in terminals {
                // Shown again in the meantime, from the sidebar or on another device.
                let shown = self.document.model.locate_terminal(&id).is_some()
                    || self
                        .peek
                        .as_ref()
                        .is_some_and(|peek| peek.terminal_id == id);
                if !shown {
                    self.to_end.push(id);
                }
            }
        }
    }

    /// Terminals of closes, from the close on. No list shows them any more.
    #[must_use]
    pub fn closing_terminals(&self) -> Vec<TerminalId> {
        let first = self.closed_history.len() - self.unsettled;
        let mut terminals = hidden_terminals(self.closed_history.get(first..).unwrap_or_default());
        terminals.extend(self.to_end.iter().chain(&self.ending).cloned());
        terminals
    }

    /// Hands over the terminals to end. Call [`Self::ending_failed`] for those that did not.
    pub fn start_ending(&mut self) -> Vec<TerminalId> {
        let terminals = core::mem::take(&mut self.to_end);
        self.ending.extend(terminals.iter().cloned());
        terminals
    }

    /// Puts `terminals` back on the lists, because ending them did not work.
    pub fn ending_failed(&mut self, terminals: &[TerminalId]) {
        self.ending.retain(|id| !terminals.contains(id));
        // The notice of a newer close can still be undone, so it stays.
        if terminals.is_empty() || self.undo_toast.is_some() {
            return;
        }
        let (text, detail) = match terminals.len() {
            1 => (String::from("Could not end 1 program"), "It may still run."),
            count => (
                format!("Could not end {count} programs"),
                "They may still run.",
            ),
        };
        self.set_undo_toast("stuck", text, Some(detail.to_owned()), false);
    }

    /// Entries that `Reopen Closed` restores together, while the notice of a closed Space shows.
    #[must_use]
    pub fn closed_space_len(&self) -> Option<usize> {
        self.undo_toast
            .as_ref()
            .is_some_and(|toast| toast.variant == "space")
            .then_some(self.undo_streak)
    }

    /// Shows the close notice for the current streak, or hides it when the streak is empty.
    fn show_streak_toast(&mut self) {
        if self.undo_streak == 0 {
            // Closes from before the ones that were undone can still be undone too.
            self.undo_streak = self.unsettled;
        }
        self.undo_streak = self.undo_streak.min(self.closed_history.len());
        let first = self.closed_history.len() - self.undo_streak;
        let streak = self.closed_history.get(first..).unwrap_or_default();
        let (variant, text) = match streak {
            [] => {
                self.undo_toast = None;
                return;
            }
            [only] if only.terminal_count() == 1 => ("offer", format!("Closed {}", only.label)),
            _ => {
                let count: usize = streak.iter().map(ClosedEntry::terminal_count).sum();
                ("several", format!("Closed {count} terminals"))
            }
        };
        self.set_undo_toast(variant, text, None, true);
    }

    fn set_undo_toast(
        &mut self,
        variant: &str,
        text: String,
        detail: Option<String>,
        can_undo: bool,
    ) {
        self.undo_toast_seq += 1;
        self.undo_toast = Some(UndoToastState {
            seq: self.undo_toast_seq,
            variant: variant.to_owned(),
            text,
            detail,
            can_undo,
        });
    }

    /// Replaces the closed-history stack (used when hydrating persisted history across restart).
    pub fn load_closed_history(&mut self, entries: Vec<ClosedEntry>) {
        self.closed_history = entries;
        self.undo_streak = 0;
        // What an earlier run closed runs on until it is opened again.
        self.unsettled = 0;
        if self.closed_history.len() > MAX_CLOSED_HISTORY {
            let drain = self.closed_history.len() - MAX_CLOSED_HISTORY;
            self.closed_history.drain(..drain);
        }
    }

    /// Pops the most recently closed entry for Reopen Closed (`⇧⌘T`).
    pub fn pop_closed(&mut self) -> Option<ClosedEntry> {
        let entry = self.closed_history.pop()?;
        self.undo_streak = self.undo_streak.saturating_sub(1);
        self.unsettled = self.unsettled.saturating_sub(1);
        Some(entry)
    }

    /// Records the user-facing toast result after attempting a Reopen Closed restore (`MainUndoClose`).
    pub fn record_restore_outcome(
        &mut self,
        entry: &ClosedEntry,
        restored: bool,
        moved: bool,
        exited: u32,
    ) {
        if restored && !moved && exited == 0 {
            // A full restore says nothing: the pane coming back is the feedback. The close
            // notice counts what is left of its streak, or goes away.
            self.show_streak_toast();
            return;
        }
        // Any other outcome replaces the close notice with a result notice and ends the streak.
        self.undo_streak = 0;
        if !restored {
            let can_undo = !self.closed_history.is_empty();
            self.set_undo_toast(
                "failed",
                format!("{} could not be opened again", entry.label),
                Some(String::from("It has ended in the meantime.")),
                can_undo,
            );
        } else if moved {
            self.set_undo_toast(
                "fallback",
                format!("{} is open again, on its own", entry.label),
                Some(String::from("The split it was in is gone.")),
                false,
            );
        } else {
            self.set_undo_toast(
                "partial",
                match entry
                    .terminal_count()
                    .saturating_sub(usize::try_from(exited).unwrap_or(usize::MAX))
                {
                    1 => String::from("1 terminal is open again"),
                    count => format!("{count} terminals are open again"),
                },
                Some(if exited == 1 {
                    String::from("One had ended.")
                } else {
                    format!("{exited} had ended.")
                }),
                false,
            );
        }
    }

    /// Records the result of opening a closed Space again: `open` of its terminals show again and
    /// `ended` had ended.
    pub fn record_space_restore_outcome(&mut self, open: usize, ended: usize) {
        self.undo_streak = 0;
        self.undo_toast = None;
        let had_ended = match ended {
            0 => {
                self.show_streak_toast();
                return;
            }
            1 => String::from("One had ended."),
            count => format!("{count} had ended."),
        };
        let (variant, text, detail) = match open {
            0 => (
                "failed",
                String::from("The Space could not be opened again"),
                String::from("Its terminals ended in the meantime."),
            ),
            1 => (
                "partial",
                String::from("1 terminal is open again"),
                had_ended,
            ),
            count => (
                "partial",
                format!("{count} terminals are open again"),
                had_ended,
            ),
        };
        let can_undo = open == 0 && !self.closed_history.is_empty();
        self.set_undo_toast(variant, text, Some(detail), can_undo);
    }

    /// Hides the notice, which settles every close that was not undone. With `Some(seq)` (a shell
    /// timer expiring), only the notice with that `seq` is hidden, so a timer started for an
    /// older notice never hides a newer one.
    pub fn dismiss_undo_toast(&mut self, seq: Option<u64>) {
        if let (Some(seq), Some(current)) = (seq, self.undo_toast.as_ref())
            && current.seq != seq
        {
            return;
        }
        self.undo_toast = None;
        self.undo_streak = 0;
        self.settle_closes();
    }

    fn remember_tab(&mut self, space_id: &SpaceId, tab_id: &TabId) {
        let history = self
            .recent_tabs_by_space
            .entry(space_id.to_owned())
            .or_default();
        if history.last().is_none_or(|id| id != tab_id) {
            history.retain(|id| id != tab_id);
            history.push(tab_id.to_owned());
        }
    }

    fn tab_after_removal<'a>(
        &self,
        previous: &SpaceModel,
        next: &'a SpaceModel,
        removed: &TabId,
    ) -> Option<&'a TabId> {
        let available = |id: &TabId| {
            next.tabs
                .iter()
                .find(|tab| tab.id == *id && tab.is_available())
        };
        let recent = self
            .recent_tabs_by_space
            .get(&previous.id)
            .and_then(|tabs| tabs.iter().rev().find_map(available));
        if let Some(tab) = recent {
            return Some(&tab.id);
        }
        let index = previous.tabs.iter().position(|tab| tab.id == *removed)?;
        previous
            .tabs
            .iter()
            .skip(index + 1)
            .chain(previous.tabs.iter().take(index).rev())
            .find_map(|tab| available(&tab.id))
            .map(|tab| &tab.id)
    }

    fn reconcile_selection(&mut self) {
        let spaces = &self.document.model.spaces;
        let Some(active_space) = self
            .active_space_id
            .as_ref()
            .and_then(|id| spaces.iter().find(|s| s.id == *id))
            .or_else(|| spaces.first())
        else {
            self.active_space_id = None;
            self.zoomed_pane_id = None;
            self.clear_live_resize();
            return;
        };
        let active_space_id = active_space.id.clone();
        self.active_space_id = Some(active_space_id.clone());

        let Some(chosen_tab) = self
            .active_tab_id()
            .and_then(|id| active_space.tabs.iter().find(|tab| tab.id == *id))
            .or_else(|| active_space.tabs.iter().find(|t| t.is_available()))
            .or_else(|| active_space.tabs.first())
        else {
            self.recent_tabs_by_space.remove(&active_space_id);
            self.zoomed_pane_id = None;
            self.clear_live_resize();
            return;
        };
        let chosen_tab_id = chosen_tab.id.clone();
        let panes = chosen_tab.panes();
        let chosen_pane_id = self
            .focused_pane_by_tab
            .get(&chosen_tab_id)
            .and_then(|pid| panes.iter().find(|p| p.id == *pid))
            .or_else(|| panes.first())
            .map(|p| p.id.clone());
        match chosen_pane_id {
            Some(pid) => {
                self.focused_pane_by_tab.insert(chosen_tab_id.clone(), pid);
            }
            None => {
                self.focused_pane_by_tab.remove(&chosen_tab_id);
            }
        }

        if let Some(zoomed) = &self.zoomed_pane_id
            && (panes.len() <= 1 || !panes.iter().any(|p| p.id == *zoomed))
        {
            self.zoomed_pane_id = None;
        }
        self.remember_tab(&active_space_id, &chosen_tab_id);
    }
}

fn surviving_split_neighbor<'a>(
    previous: &'a SplitNode,
    removed: &PaneId,
    next: &SplitNode,
) -> Option<&'a PaneId> {
    let SplitNode::Split { children, .. } = previous else {
        return None;
    };
    let (index, child) = children
        .iter()
        .enumerate()
        .find(|(_, child)| child.find_pane(removed).is_some())?;
    if let Some(neighbor) = surviving_split_neighbor(child, removed, next) {
        return Some(neighbor);
    }
    let mut before = Vec::new();
    let mut after = Vec::new();
    for child in children.iter().take(index) {
        child.collect_panes(&mut before);
    }
    for child in children.iter().skip(index + 1) {
        child.collect_panes(&mut after);
    }
    before.into_iter().rev().chain(after).find_map(|pane| {
        next.find_pane(&pane.id)
            .filter(|pane| !matches!(pane.content, PaneContent::Empty))
            .map(|_| &pane.id)
    })
}

/// Weight before the divider and of both its sides together.
fn pair_at(weights: &[(SplitChildId, f64)], divider_index: usize) -> Option<(f64, f64)> {
    let first = normalize_weight(weights.get(divider_index)?.1);
    let second = normalize_weight(weights.get(divider_index + 1)?.1);
    Some((first, first + second))
}

fn find_split_children<'a>(
    node: &'a SplitNode,
    split_id: &SplitId,
) -> Option<(SplitAxis, &'a [SplitNode])> {
    match node {
        SplitNode::Split {
            id, axis, children, ..
        } => {
            if id == split_id {
                return Some((*axis, children.as_slice()));
            }
            for child in children {
                if let Some(found) = find_split_children(child, split_id) {
                    return Some(found);
                }
            }
            None
        }
        SplitNode::Pane(_) | SplitNode::Unknown { .. } => None,
    }
}

/// `index` moved `delta` places around a ring of `len` items (`len > 0`), wrapping both ways.
fn cyclic_step(index: usize, delta: isize, len: usize) -> usize {
    let start = index % len;
    let step = delta.unsigned_abs() % len;
    if delta >= 0 {
        (start + step) % len
    } else {
        (start + len - step) % len
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::edit::{CloseDisposition, apply_layout_intent, capture_closed_entry};

    #[test]
    fn cyclic_step_wraps_both_ways_for_any_delta() {
        assert_eq!(cyclic_step(0, 1, 3), 1);
        assert_eq!(cyclic_step(2, 1, 3), 0);
        assert_eq!(cyclic_step(0, -1, 3), 2);
        assert_eq!(cyclic_step(1, -7, 3), 0);
        assert_eq!(cyclic_step(1, isize::MIN, 3), 2);
        assert_eq!(cyclic_step(1, isize::MAX, 3), 2);
    }

    fn sample_doc() -> VersionedLayoutDocument {
        let raw = json!({
            "spaces": [
                {
                    "id": "sp-1",
                    "name": "Engineering",
                    "folder": "/tmp/eng",
                    "tabs": [
                        {
                            "id": "tb-1",
                            "name": "Split",
                            "root": {
                                "id": "row-1",
                                "type": "row",
                                "children": [
                                    { "id": "p-left", "type": "block", "content": { "terminal": "t1" } },
                                    { "id": "p-right", "type": "block", "content": { "terminal": "t2" } }
                                ]
                            }
                        },
                        {
                            "id": "tb-empty",
                            "name": "Unavailable",
                            "root": { "id": "p-empty", "type": "block", "content": {} }
                        },
                        {
                            "id": "tb-2",
                            "name": "Second",
                            "root": { "id": "p-second", "type": "block", "content": { "terminal": "t3" } }
                        }
                    ]
                }
            ]
        });
        VersionedLayoutDocument::from_value(1, Some(raw)).unwrap()
    }

    #[test]
    fn tab_navigation_skips_unavailable_tabs_and_restores_focus() {
        let mut machine = WorkbenchSceneMachine::new();
        machine.apply_document(sample_doc());
        assert_eq!(machine.active_tab_id().map(TabId::as_str), Some("tb-1"));
        assert_eq!(
            machine.focused_pane_id().map(PaneId::as_str),
            Some("p-left")
        );

        // Step right skips `tb-empty` and lands on `tb-2` with `p-second` focused.
        assert_eq!(
            machine.step_tab(1).as_ref().map(PaneId::as_str),
            Some("p-second")
        );
        assert_eq!(machine.active_tab_id().map(TabId::as_str), Some("tb-2"));

        // Step right wraps back to `tb-1` and remembers `p-left`.
        assert_eq!(
            machine.step_tab(1).as_ref().map(PaneId::as_str),
            Some("p-left")
        );
        assert_eq!(machine.active_tab_id().map(TabId::as_str), Some("tb-1"));
    }

    #[test]
    fn a_tab_is_found_in_the_space_that_holds_it() {
        let raw = json!({
            "spaces": [
                { "id": "sp-1", "name": "One", "folder": "/tmp/one", "tabs": [{
                    "id": "tb-1", "name": "A",
                    "root": { "id": "p-1", "type": "block", "content": { "terminal": "t1" } }
                }] },
                { "id": "sp-2", "name": "Two", "folder": "/tmp/two", "tabs": [{
                    "id": "tb-2", "name": "B",
                    "root": { "id": "p-2", "type": "block", "content": { "terminal": "t2" } }
                }] }
            ]
        });
        let doc = VersionedLayoutDocument::from_value(1, Some(raw)).unwrap();
        let space_of = |tab: &str| {
            doc.model
                .space_of_tab(&tab.parse().unwrap())
                .map(|space| space.id.as_str())
        };
        assert_eq!(space_of("tb-2"), Some("sp-2"));
        assert_eq!(space_of("tb-gone"), None);
    }

    #[test]
    fn directional_focus_and_zoom_preserve_split_tree() {
        let mut machine = WorkbenchSceneMachine::new();
        machine.apply_document(sample_doc());

        assert_eq!(
            machine
                .focus_pane_direction(SplitDirection::Right)
                .as_ref()
                .map(PaneId::as_str),
            Some("p-right")
        );
        assert_eq!(
            machine.focused_pane_id().map(PaneId::as_str),
            Some("p-right")
        );

        // Zoom focuses solely on `p-right` while keeping both panes in the layout tree.
        assert_eq!(
            machine
                .toggle_zoom_focused_pane()
                .as_ref()
                .map(PaneId::as_str),
            Some("p-right")
        );
        assert_eq!(
            machine
                .visible_pane_ids()
                .iter()
                .map(PaneId::as_str)
                .collect::<Vec<_>>(),
            vec!["p-right"]
        );
        assert_eq!(machine.active_tab().unwrap().panes().len(), 2);

        // Second zoom toggle restores both panes cleanly.
        assert_eq!(machine.toggle_zoom_focused_pane(), None);
        assert_eq!(
            machine
                .visible_pane_ids()
                .iter()
                .map(PaneId::as_str)
                .collect::<Vec<_>>(),
            vec!["p-left", "p-right"]
        );
    }

    #[test]
    fn divider_drag_distinguishes_viewer_and_writer_and_emits_one_resize_on_release() {
        let mut machine = WorkbenchSceneMachine::new();
        machine.apply_document(sample_doc());

        assert!(machine.begin_divider_drag(&SplitId::from_static("row-1"), 0, true));
        let drag = machine.update_divider_drag(0.15).unwrap();
        assert!(drag.should_resize_pty());
        assert!((drag.preview_weights[0].1 - 1.3).abs() < 1e-6);
        assert!((drag.preview_weights[1].1 - 0.7).abs() < 1e-6);

        let intent = machine.finish_divider_drag().unwrap();
        assert!(matches!(intent, LayoutIntent::ResizeSplit { .. }));

        // Observing viewer drag suppresses PTY resize (`DP-073`).
        assert!(machine.begin_divider_drag(&SplitId::from_static("row-1"), 0, false));
        let viewer_drag = machine.update_divider_drag(-0.1).unwrap();
        assert!(!viewer_drag.should_resize_pty());
    }

    #[test]
    fn peek_lifecycle_covers_observing_loading_nested_exit_copy_and_pin() {
        let mut machine = WorkbenchSceneMachine::new();
        machine.apply_document(sample_doc());

        assert_eq!(
            machine.active_copy_terminal_id().map(TerminalId::as_str),
            Some("t1")
        );

        let peek = machine.open_peek(
            TerminalId::from_static("t-parent"),
            String::from("Codex review"),
            None,
            AgentState::InProgress,
            100,
            32,
            vec![PeekStackFrame {
                terminal_id: TerminalId::from_static("t-helper"),
                title: String::from("e2e shard 2"),
                status: AgentState::InProgress,
            }],
        );
        assert_eq!(peek.board_state(), "loading");
        assert_eq!(peek.control_mode, PeekControlMode::Observing);
        assert_eq!(
            machine.active_copy_terminal_id().map(TerminalId::as_str),
            Some("t-parent")
        );

        assert!(machine.mark_peek_frame_arrived());
        assert_eq!(machine.peek().unwrap().board_state(), "nested");

        assert!(machine.peek_browse_helper(
            TerminalId::from_static("t-helper"),
            String::from("e2e shard 2"),
            AgentState::InProgress,
        ));
        assert_eq!(
            machine.active_copy_terminal_id().map(TerminalId::as_str),
            Some("t-helper")
        );
        assert!(machine.peek_navigate_parent());
        assert_eq!(
            machine.active_copy_terminal_id().map(TerminalId::as_str),
            Some("t-parent")
        );

        assert!(machine.peek_mark_exited(Some(0)));
        assert_eq!(machine.peek().unwrap().board_state(), "exited");
        assert_eq!(machine.peek().unwrap().status, AgentState::Done);

        assert!(machine.peek_take_control());
        let pin = machine
            .pin_peek_into_workbench(
                LayoutIntentId::from_static("00000000-0000-4000-8000-000000000099"),
                SplitDirection::Right,
            )
            .unwrap();
        assert!(machine.peek().is_none());
        assert!(matches!(pin, LayoutIntent::SplitPane { .. }));
    }

    #[test]
    fn going_to_a_space_tab_or_terminal_closes_the_peek_over_it() {
        type Go = fn(&mut WorkbenchSceneMachine) -> bool;
        let ways: [(&str, Go); 4] = [
            ("the Space in front", |m| {
                m.select_space(&SpaceId::from_static("sp-1"))
            }),
            ("the tab in front", |m| {
                m.select_tab(&SpaceId::from_static("sp-1"), &TabId::from_static("tb-1"))
            }),
            ("the next tab", |m| m.step_tab(1).is_some()),
            ("a terminal", |m| {
                m.focus_terminal(&TerminalId::from_static("t1")).is_some()
            }),
        ];
        for (place, go) in ways {
            let mut machine = peeking();
            assert!(go(&mut machine), "{place} is there");
            assert!(machine.peek().is_none(), "{place} is still covered");
        }

        // Nothing to go to: the Peek stays.
        let mut machine = peeking();
        assert!(!machine.select_space(&SpaceId::from_static("gone")));
        assert!(!machine.select_tab(&SpaceId::from_static("sp-1"), &TabId::from_static("gone")));
        assert!(
            machine
                .focus_terminal(&TerminalId::from_static("gone"))
                .is_none()
        );
        // Another device changed the layout.
        machine.apply_document(sample_doc());
        assert!(machine.peek().is_some());
    }

    fn peeking() -> WorkbenchSceneMachine {
        let mut machine = WorkbenchSceneMachine::new();
        machine.apply_document(sample_doc());
        machine.open_peek(
            TerminalId::from_static("t-helper"),
            String::from("Helper"),
            None,
            AgentState::Idle,
            96,
            28,
            Vec::new(),
        );
        machine
    }

    #[test]
    fn fullscreen_aligns_sidebar_toggle_with_search_and_rename_preserves_window_title() {
        let mut machine = WorkbenchSceneMachine::new();
        machine.apply_document(sample_doc());

        let windowed = machine.chrome_metrics();
        assert_eq!(windowed.sidebar_toggle_x, 84);
        assert!(!windowed.sidebar_toggle_aligned_with_search);

        let fs = machine.set_full_screen(true);
        assert_eq!(fs.sidebar_toggle_x, fs.search_icon_x);
        assert!(fs.sidebar_toggle_aligned_with_search);

        // Renaming a pane leaves window_title untouched (`DP-059`).
        let outcome = apply_layout_intent(
            1,
            machine.document().raw.as_ref(),
            1,
            &LayoutIntent::RenamePane {
                space_id: SpaceId::from_static("sp-1"),
                tab_id: TabId::from_static("tb-1"),
                pane_id: PaneId::from_static("p-left"),
                name: String::from("Review API"),
            },
            None,
        );
        let crate::edit::PureEditOutcome::Settled {
            after: Some(after), ..
        } = outcome
        else {
            panic!("expected settled rename");
        };
        machine.apply_document(VersionedLayoutDocument::from_value(2, Some(after)).unwrap());
        assert_eq!(
            machine.focused_pane().unwrap().title.as_deref(),
            Some("Review API")
        );
        assert_eq!(machine.window_title(), "Sigo");
    }

    #[test]
    fn close_and_reopen_roundtrip_captures_history_and_toast() {
        let mut machine = WorkbenchSceneMachine::new();
        machine.apply_document(sample_doc());

        let entry = capture_closed_entry(
            machine.document().raw.as_ref().unwrap(),
            LayoutIntentId::from_static("00000000-0000-4000-8000-000000000010"),
            &SpaceId::from_static("sp-1"),
            &TabId::from_static("tb-1"),
            Some(&PaneId::from_static("p-right")),
            |_| None,
        )
        .unwrap();
        let closed = apply_layout_intent(
            1,
            machine.document().raw.as_ref(),
            1,
            &LayoutIntent::ClosePane {
                space_id: SpaceId::from_static("sp-1"),
                tab_id: TabId::from_static("tb-1"),
                pane_id: PaneId::from_static("p-right"),
                disposition: CloseDisposition::Keep,
            },
            None,
        );
        let crate::edit::PureEditOutcome::Settled {
            after: Some(after), ..
        } = closed
        else {
            panic!("expected close settled");
        };
        machine.apply_document(VersionedLayoutDocument::from_value(2, Some(after)).unwrap());
        machine.record_closed(entry);
        assert_eq!(machine.undo_toast().unwrap().variant, "offer");
        assert_eq!(machine.active_tab().unwrap().panes().len(), 1);

        let popped = machine.pop_closed().unwrap();
        let restored = apply_layout_intent(
            2,
            machine.document().raw.as_ref(),
            2,
            &LayoutIntent::RestoreClosed { entry: popped },
            None,
        );
        let crate::edit::PureEditOutcome::Settled {
            after: Some(after2),
            ..
        } = restored
        else {
            panic!("expected restore settled");
        };
        machine.apply_document(VersionedLayoutDocument::from_value(3, Some(after2)).unwrap());
        assert_eq!(machine.active_tab().unwrap().panes().len(), 2);
    }

    fn closed(label: &str, is_tab: bool) -> ClosedEntry {
        ClosedEntry {
            id: format!("restore-{label}").parse().unwrap(),
            label: label.to_owned(),
            is_tab,
            closed_space_json: String::from("{}"),
            pane_id: (!is_tab).then(|| format!("p-{label}").parse().unwrap()),
            focused_pane_id: None,
            space_index: 0,
            tab_index: 0,
            shared_terminals: Vec::new(),
        }
    }

    fn toast_text(machine: &WorkbenchSceneMachine) -> Option<&str> {
        machine.undo_toast().map(|t| t.text.as_str())
    }

    #[test]
    fn a_space_opened_again_says_what_had_ended() {
        let mut machine = WorkbenchSceneMachine::new();
        let after = |machine: &mut WorkbenchSceneMachine, open, ended| {
            machine
                .record_closed_space(vec![closed("a", true), closed("b", true)], "sigo", |_| true);
            assert_eq!(machine.closed_space_len(), Some(2));
            assert!(machine.pop_closed().is_some() && machine.pop_closed().is_some());
            machine.record_space_restore_outcome(open, ended);
            assert_eq!(machine.closed_space_len(), None);
            machine
                .undo_toast()
                .map(|toast| (toast.variant.clone(), toast.text.clone()))
        };
        assert_eq!(after(&mut machine, 2, 0), None);
        assert_eq!(
            after(&mut machine, 1, 1),
            Some(("partial".into(), "1 terminal is open again".into()))
        );
        assert_eq!(
            after(&mut machine, 0, 2),
            Some((
                "failed".into(),
                "The Space could not be opened again".into()
            ))
        );
    }

    #[test]
    fn undo_notice_counts_only_closes_made_while_it_shows() {
        let mut machine = WorkbenchSceneMachine::new();
        machine.load_closed_history(vec![closed("old-1", false), closed("old-2", true)]);
        assert_eq!(machine.undo_toast(), None);

        machine.record_closed(closed("zsh", false));
        assert_eq!(toast_text(&machine), Some("Closed zsh"));
        machine.record_closed(closed("Main", true));
        assert_eq!(toast_text(&machine), Some("Closed 2 terminals"));

        // Once the notice is gone, the next close starts a new count.
        machine.dismiss_undo_toast(None);
        machine.record_closed(closed("vim", false));
        assert_eq!(toast_text(&machine), Some("Closed vim"));
        assert_eq!(machine.closed_history().len(), 5);
    }

    #[test]
    fn notices_count_the_terminals_of_a_split() {
        let mut machine = WorkbenchSceneMachine::new();
        let pane = |id: &str| serde_json::json!({"type":"block","content":{"terminal":id}});
        let mut split = closed("Main", true);
        split.closed_space_json = serde_json::json!({
            "tabs": [{"root": {"type": "split", "children": [pane("t1"), pane("t2"), pane("t3")]}}]
        })
        .to_string();
        machine.record_closed(split);
        assert_eq!(toast_text(&machine), Some("Closed 3 terminals"));
        machine.record_closed(closed("zsh", false));
        assert_eq!(toast_text(&machine), Some("Closed 4 terminals"));
        machine.pop_closed().unwrap();
        let split = machine.pop_closed().unwrap();
        machine.record_restore_outcome(&split, true, false, 1);
        assert_eq!(toast_text(&machine), Some("2 terminals are open again"));
    }

    #[test]
    fn focusing_another_pane_ends_only_this_one() {
        let mut machine = WorkbenchSceneMachine::new();
        machine.apply_document(sample_doc());
        machine.zoomed_pane_id = Some(PaneId::from_static("p-left"));
        machine.focus_pane(&PaneId::from_static("p-left"));
        assert!(machine.zoomed_pane_id.is_some());
        machine.focus_pane(&PaneId::from_static("p-right"));
        assert_eq!(machine.zoomed_pane_id, None);
    }

    #[test]
    fn full_restore_counts_down_the_notice_then_hides_it() {
        let mut machine = WorkbenchSceneMachine::new();
        machine.load_closed_history(vec![closed("old", false)]);
        machine.record_closed(closed("a", false));
        machine.record_closed(closed("b", false));
        machine.record_closed(closed("c", false));
        assert_eq!(toast_text(&machine), Some("Closed 3 terminals"));

        let c = machine.pop_closed().unwrap();
        machine.record_restore_outcome(&c, true, false, 0);
        assert_eq!(toast_text(&machine), Some("Closed 2 terminals"));
        let b = machine.pop_closed().unwrap();
        machine.record_restore_outcome(&b, true, false, 0);
        assert_eq!(toast_text(&machine), Some("Closed a"));
        let a = machine.pop_closed().unwrap();
        machine.record_restore_outcome(&a, true, false, 0);
        assert_eq!(machine.undo_toast(), None);

        // Older history stays reachable by the key with no notice.
        let old = machine.pop_closed().unwrap();
        machine.record_restore_outcome(&old, true, false, 0);
        assert_eq!(machine.undo_toast(), None);
    }

    #[test]
    fn restore_problems_replace_the_close_notice() {
        let mut machine = WorkbenchSceneMachine::new();
        machine.record_closed(closed("a", false));
        machine.record_closed(closed("b", false));
        let b = machine.pop_closed().unwrap();
        machine.record_restore_outcome(&b, false, false, 0);
        let toast = machine.undo_toast().unwrap();
        assert_eq!(toast.variant, "failed");
        assert_eq!(toast.text, "b could not be opened again");
        assert!(toast.can_undo);

        // A close after a result notice starts its own count.
        machine.record_closed(closed("c", true));
        assert_eq!(toast_text(&machine), Some("Closed c"));
    }

    #[test]
    fn expiring_an_older_notice_keeps_the_newer_one() {
        let mut machine = WorkbenchSceneMachine::new();
        machine.record_closed(closed("a", false));
        let first = machine.undo_toast().unwrap().seq;
        machine.record_closed(closed("b", false));
        let second = machine.undo_toast().unwrap().seq;
        assert_ne!(first, second);

        machine.dismiss_undo_toast(Some(first));
        assert_eq!(machine.undo_toast().map(|t| t.seq), Some(second));
        machine.dismiss_undo_toast(Some(second));
        assert_eq!(machine.undo_toast(), None);

        // The streak ended with the notice.
        machine.record_closed(closed("c", false));
        assert_eq!(toast_text(&machine), Some("Closed c"));
    }

    /// A closed tab that showed `terminals`.
    fn closed_tab(label: &str, terminals: &[&str]) -> ClosedEntry {
        let panes: Vec<_> = terminals
            .iter()
            .map(|id| serde_json::json!({"type": "block", "content": {"terminal": id}}))
            .collect();
        ClosedEntry {
            closed_space_json: serde_json::json!({
                "tabs": [{"root": {"type": "split", "children": panes}}]
            })
            .to_string(),
            ..closed(label, true)
        }
    }

    #[test]
    fn a_close_ends_its_programs_when_its_notice_goes() {
        let mut machine = WorkbenchSceneMachine::new();
        machine.load_closed_history(vec![closed_tab("old", &["t0"])]);
        machine.record_closed(closed_tab("a", &["t1", "t2"]));
        let shown = machine.undo_toast().unwrap().seq;
        assert_eq!(
            machine.closing_terminals(),
            [TerminalId::from_static("t1"), TerminalId::from_static("t2")]
        );
        assert!(machine.start_ending().is_empty(), "it can still be undone");

        machine.dismiss_undo_toast(Some(shown + 1));
        assert!(machine.start_ending().is_empty(), "another notice");
        machine.dismiss_undo_toast(Some(shown));
        assert_eq!(
            machine.start_ending(),
            [TerminalId::from_static("t1"), TerminalId::from_static("t2")]
        );
        assert_eq!(
            machine.closing_terminals(),
            [TerminalId::from_static("t1"), TerminalId::from_static("t2")]
        );
        assert!(machine.start_ending().is_empty(), "only once");
        machine.ending_failed(&[TerminalId::from_static("t2")]);
        assert_eq!(
            machine.closing_terminals(),
            [TerminalId::from_static("t1")],
            "t2 is listed again"
        );
        machine.dismiss_undo_toast(None);
        assert_eq!(machine.undo_toast(), None);
        // What an earlier run closed still runs, so it can still be opened.
        assert_eq!(machine.closed_history().len(), 1);
    }

    #[test]
    fn what_is_undone_or_shown_again_does_not_end() {
        let mut machine = WorkbenchSceneMachine::new();
        machine.apply_document(sample_doc());
        let shown = machine.model().spaces[0].tabs[0].panes()[0]
            .terminal_id()
            .unwrap()
            .to_owned();
        machine.record_closed(closed_tab("again", &[shown.as_str()]));
        machine.record_closed(closed_tab("undone", &["t8"]));
        let undone = machine.pop_closed().unwrap();
        machine.record_restore_outcome(&undone, true, false, 0);
        // A File pane has no program, so it can be opened again later.
        machine.record_closed(closed("notes.md", false));
        machine.dismiss_undo_toast(None);
        assert_eq!(machine.start_ending().len(), 0);
        assert_eq!(machine.closed_history().len(), 1);
    }

    #[test]
    fn a_newer_notice_does_not_end_an_older_close_early() {
        let mut machine = WorkbenchSceneMachine::new();
        machine.record_closed(closed_tab("a", &["t1"]));
        let space = vec![closed_tab("b", &["t2"]), closed_tab("c", &["t3"])];
        machine.record_closed_space(space, "sigo", |id| id.as_str() == "t2");
        assert_eq!(toast_text(&machine), Some("Closed sigo and its agent"));
        assert_eq!(machine.start_ending().len(), 0);

        // With the Space back, the close before it is on offer again.
        assert!(machine.pop_closed().is_some() && machine.pop_closed().is_some());
        machine.record_space_restore_outcome(2, 0);
        assert_eq!(toast_text(&machine), Some("Closed a"));
        machine.dismiss_undo_toast(None);
        assert_eq!(machine.start_ending(), [TerminalId::from_static("t1")]);
    }

    #[test]
    fn a_close_pushed_out_of_the_history_ends_too() {
        let mut machine = WorkbenchSceneMachine::new();
        machine.load_closed_history(vec![closed_tab("old", &["t-old"])]);
        for n in 0..=MAX_CLOSED_HISTORY {
            machine.record_closed(closed_tab("tab", &[&format!("t{n}")]));
        }
        assert_eq!(machine.start_ending(), [TerminalId::from_static("t0")]);
        assert_eq!(machine.closed_history().len(), MAX_CLOSED_HISTORY);
    }

    #[test]
    fn a_program_that_did_not_end_is_said_unless_something_can_be_undone() {
        let mut machine = WorkbenchSceneMachine::new();
        machine.record_closed(closed_tab("a", &["t1"]));
        machine.dismiss_undo_toast(None);
        let ending = machine.start_ending();
        machine.record_closed(closed_tab("b", &["t2"]));
        machine.ending_failed(&ending);
        assert_eq!(toast_text(&machine), Some("Closed b"));

        machine.dismiss_undo_toast(None);
        let ending = machine.start_ending();
        machine.ending_failed(&ending);
        assert_eq!(toast_text(&machine), Some("Could not end 1 program"));
    }
}
