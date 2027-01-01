use super::{
    AbsCellPos, CaptureScope, CellPoints, DetectedLink, MouseInput, MouseRouteOutcome, Ordering,
    PaneCore, ScrollbackSnapshot, ScrollbackState, SelectionMode, Terminal, TerminalClientError,
    TerminalEvent, TerminalPane, TerminalSearchSnapshot, VtRows, WheelInput, WheelMotion,
    WheelPointer, detect_link_at, extract_selection_text, line_span, mouse_modes, saturating_u16,
    word_span,
};

/// A pointer position on the grid as it is drawn.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct GridPoint {
    /// Points from the top left corner of viewport cell `(0, 0)`, never negative.
    pub x: f32,
    pub y: f32,
    pub col: u16,
    /// Viewport row; `-1` is the partly visible row above the viewport during sub-row scrolling.
    pub row: i32,
}

impl TerminalPane {
    /// Handles one parsed wheel or trackpad event (`NT-01`, `DP-081`, `NT-06`) without touching
    /// the VT lock: local scrollback motion is applied with the next frame, and program-bound
    /// motion becomes pointer input that never takes control. Returns what the event did.
    pub fn handle_wheel(&self, input: &WheelInput, pointer: WheelPointer) -> WheelMotion {
        let (motion, bytes) = self.lock_wheel().handle(input, pointer);
        match motion {
            WheelMotion::Scroll { rows } => {
                self.pending_scroll.add(rows);
                self.mark_dirty_and_wake();
            }
            WheelMotion::Report { .. } | WheelMotion::CursorKeys { .. } => {
                self.send_pointer_bytes(&bytes);
            }
            WheelMotion::None => {}
        }
        motion
    }

    /// Applies wheel scrolling still waiting for a frame and returns the resulting snapshot. The
    /// render thread does this as part of every frame; automation calls it to observe a gesture.
    pub fn apply_pending_scroll(&self) -> ScrollbackSnapshot {
        let mut core = self.lock_core();
        self.apply_pending_scroll_locked(&mut core);
        core.scrollback.snapshot()
    }

    /// Scrolls viewport by signed integer rows (negative = up into scrollback, positive = down).
    pub fn scroll_by_rows(&self, delta_rows: isize) -> ScrollbackSnapshot {
        let snap = {
            let mut core = self.lock_core();
            let snap = self.navigate_locked(&mut core, |sb, vt| sb.scroll_by_rows(vt, delta_rows));
            core.next_capture = CaptureScope::Full;
            self.publish_view_model_locked(&core);
            snap
        };
        self.mark_dirty_and_wake();
        snap
    }

    /// Jumps to the oldest scrollback row.
    pub fn scroll_to_top(&self) -> ScrollbackSnapshot {
        let snap = {
            let mut core = self.lock_core();
            let snap = self.navigate_locked(&mut core, ScrollbackState::scroll_to_top);
            core.next_capture = CaptureScope::Full;
            self.publish_view_model_locked(&core);
            snap
        };
        self.mark_dirty_and_wake();
        snap
    }

    /// Snaps back to the live bottom ("Back to latest" pill or follow-bottom).
    pub fn scroll_to_bottom(&self) -> ScrollbackSnapshot {
        let snap = {
            let mut core = self.lock_core();
            let _ = self.snap_to_bottom_locked(&mut core);
            core.next_capture = CaptureScope::Full;
            self.publish_view_model_locked(&core);
            core.scrollback.snapshot()
        };
        self.mark_dirty_and_wake();
        snap
    }

    /// Returns the current scrollback snapshot.
    #[must_use]
    pub fn scrollback_snapshot(&self) -> ScrollbackSnapshot {
        self.lock_core().scrollback.snapshot()
    }

    /// Routes a pointer event through `MouseController` against live VT modes (`NT-06`).
    ///
    /// A press is user attention and takes control when Observing, whether the program or this
    /// client handles it (GLOSSARY "Take control"); hover, drag, and release never do.
    ///
    /// A left press that the program takes ends the local selection, so a later copy cannot repeat it.
    pub fn handle_mouse_event(&self, input: &MouseInput) -> MouseRouteOutcome {
        let outcome = {
            let mut core = self.lock_core();
            let modes = mouse_modes(core.vt_modes, core.vt_grid);
            core.mouse.handle_event(input, &modes)
        };
        let pressed = input.action == sigo_vt::MouseAction::Press;
        match &outcome {
            MouseRouteOutcome::ReportToPty(bytes) if pressed => {
                let _ = self.send_input_bytes(bytes);
            }
            MouseRouteOutcome::ReportToPty(bytes) => self.send_pointer_bytes(bytes),
            _ if pressed => self.request_take(),
            _ => {}
        }
        if pressed
            && input.button == Some(sigo_vt::MouseButton::Left)
            && outcome != MouseRouteOutcome::HandleLocally
        {
            self.clear_selection();
        }
        outcome
    }

    /// Finds what is drawn at `(x, y)`, in points from the grid's top left corner. During sub-row
    /// scrolling the grid is drawn shifted down, with part of the row above it at the top.
    #[must_use]
    pub fn grid_point(&self, x: f32, y: f32, cell: CellPoints) -> GridPoint {
        let height = cell.height.max(1.0);
        let shift = self.scrollback_snapshot().sub_row * height;
        let (x, y) = (x.max(0.0), y.max(0.0) - shift);
        GridPoint {
            x,
            y: y.max(0.0),
            col: saturating_u16((x / cell.width.max(1.0)).floor()),
            row: if y < 0.0 {
                -1
            } else {
                i32::from(saturating_u16((y / height).floor()))
            },
        }
    }

    /// Handles a press at viewport cell `(col, row)` with granularity `mode` (`NT-02`). A word or line is
    /// selected at once; characters only once the pointer drags to another cell.
    pub fn begin_selection(&self, col: u16, row: i32, mode: SelectionMode) {
        {
            let mut core = self.lock_core();
            let sb = core.vt.scrollbar();
            let abs_row = sb.offset.saturating_add_signed(i64::from(row));
            let pos = AbsCellPos { abs_row, col };
            match mode {
                SelectionMode::Word => {
                    let (start, end) = word_span(&mut VtRows::new(&mut core.vt), pos);
                    core.selection.begin_span(start, end, mode);
                }
                SelectionMode::Line => {
                    let last_col = core.vt_grid.cols.saturating_sub(1);
                    let (start, end) = line_span(&mut VtRows::new(&mut core.vt), abs_row, last_col);
                    core.selection.begin_span(start, end, mode);
                }
                SelectionMode::Char | SelectionMode::Rectangle => {
                    core.selection.begin(pos, mode);
                }
            }
            core.next_capture = CaptureScope::Full;
        }
        self.mark_dirty_and_wake();
    }

    /// Updates an active pointer drag selection to viewport cell `(col, row)`.
    pub fn update_selection(&self, col: u16, row: i32) {
        {
            let mut core = self.lock_core();
            if !core.selection.is_dragging() {
                return;
            }
            let sb = core.vt.scrollbar();
            let abs_row = sb.offset.saturating_add_signed(i64::from(row));
            core.selection.update(AbsCellPos { abs_row, col });
            core.next_capture = CaptureScope::Full;
        }
        self.mark_dirty_and_wake();
    }

    /// Completes an active drag selection. Returns `false` when the user only clicked.
    pub fn finish_selection(&self) -> bool {
        self.lock_core().selection.finish()
    }

    /// Sets an explicit selection in viewport coordinates (used by tests & automation).
    pub fn select_viewport_range(
        &self,
        start_col: u16,
        start_row: u16,
        end_col: u16,
        end_row: u16,
        rectangle: bool,
    ) {
        {
            let mut core = self.lock_core();
            let sb = core.vt.scrollbar();
            let anchor = AbsCellPos {
                abs_row: sb.offset.saturating_add(u64::from(start_row)),
                col: start_col,
            };
            let focus = AbsCellPos {
                abs_row: sb.offset.saturating_add(u64::from(end_row)),
                col: end_col,
            };
            let mode = if rectangle {
                SelectionMode::Rectangle
            } else {
                SelectionMode::Char
            };
            core.selection.set_span(anchor, focus, mode);
            core.next_capture = CaptureScope::Full;
        }
        self.mark_dirty_and_wake();
    }

    /// Clears any active selection. Returns `true` if one existed.
    pub fn clear_selection(&self) -> bool {
        let cleared = {
            let mut core = self.lock_core();
            let cleared = core.selection.clear();
            if cleared {
                core.next_capture = CaptureScope::Full;
            }
            cleared
        };
        if cleared {
            self.mark_dirty_and_wake();
        }
        cleared
    }

    /// Returns `true` if a selection is currently active.
    #[must_use]
    pub fn has_selection(&self) -> bool {
        self.lock_core().selection.is_active()
    }

    /// Extracts the selected UTF-8 text across wrapped lines, CJK wide chars, and scrollback (`NT-02`).
    #[must_use]
    pub fn selected_text(&self) -> Option<String> {
        let mut core = self.lock_core();
        let range = core.selection.range()?;
        let text = extract_selection_text(&mut core.vt, range);
        core.next_capture = CaptureScope::Full;
        Some(text)
    }

    /// Opens in-pane terminal search (`Cmd+F`, `NT-04`, `DP-103`).
    pub fn open_search(&self) -> TerminalSearchSnapshot {
        let snap = {
            let mut core = self.lock_core();
            let snap = core.search.open();
            self.publish_view_model_locked(&core);
            snap
        };
        self.mark_dirty_and_wake();
        snap
    }

    /// Closes in-pane terminal search and clears highlights (`Esc`, `NT-04`, `DP-103`).
    pub fn close_search(&self) -> Result<TerminalSearchSnapshot, TerminalClientError> {
        let snap = {
            let mut core = self.lock_core();
            let snap = {
                let PaneCore { vt, search, .. } = &mut *core;
                search.close(vt)?
            };
            core.next_capture = CaptureScope::Full;
            self.publish_view_model_locked(&core);
            snap
        };
        self.mark_dirty_and_wake();
        Ok(snap)
    }

    /// Closes the search if it is open. Returns `false` when there is none, so the key that asked
    /// can go to the program.
    pub fn dismiss_search(&self) -> bool {
        if !self.search_snapshot().open {
            return false;
        }
        if let Err(error) = self.close_search() {
            tracing::warn!(%error, "terminal search did not clear");
        }
        true
    }

    /// Runs `sigo-vt` search across scrollback + viewport and scrolls the first match into view.
    pub fn set_search_query(
        &self,
        query: &str,
        case_sensitive: bool,
    ) -> Result<TerminalSearchSnapshot, TerminalClientError> {
        let snap = {
            let mut core = self.lock_core();
            let target_row = {
                let PaneCore { vt, search, .. } = &mut *core;
                search.update_query(vt, query, case_sensitive)?
            };
            if let Some(row) = target_row {
                let _ = self.navigate_locked(&mut core, |sb, vt| sb.scroll_to_row(vt, row));
            }
            core.next_capture = CaptureScope::Full;
            self.publish_view_model_locked(&core);
            core.search.snapshot()
        };
        self.mark_dirty_and_wake();
        Ok(snap)
    }

    /// Moves to the next search match and scrolls it into view.
    pub fn search_next(&self) -> TerminalSearchSnapshot {
        let snap = {
            let mut core = self.lock_core();
            if let Some(row) = core.search.next_match() {
                let _ = self.navigate_locked(&mut core, |sb, vt| sb.scroll_to_row(vt, row));
                core.next_capture = CaptureScope::Full;
            }
            self.publish_view_model_locked(&core);
            core.search.snapshot()
        };
        self.mark_dirty_and_wake();
        snap
    }

    /// Moves to the previous search match and scrolls it into view.
    pub fn search_prev(&self) -> TerminalSearchSnapshot {
        let snap = {
            let mut core = self.lock_core();
            if let Some(row) = core.search.prev_match() {
                let _ = self.navigate_locked(&mut core, |sb, vt| sb.scroll_to_row(vt, row));
                core.next_capture = CaptureScope::Full;
            }
            self.publish_view_model_locked(&core);
            core.search.snapshot()
        };
        self.mark_dirty_and_wake();
        snap
    }

    /// Returns the current search snapshot.
    #[must_use]
    pub fn search_snapshot(&self) -> TerminalSearchSnapshot {
        self.lock_core().search.snapshot()
    }

    /// Hit-tests `(col, row)` in the current viewport for OSC 8 links, URLs, or file paths (`NT-05`).
    #[must_use]
    pub fn link_at(&self, col: u16, row: i32) -> Option<DetectedLink> {
        let mut core = self.lock_core();
        let fallback_cwd = core.fallback_cwd.clone();
        let detected = core.vt.capture(true).ok().and_then(|state| {
            detect_link_at(
                &state,
                col,
                u16::try_from(row).ok()?,
                fallback_cwd.as_deref(),
            )
        });
        core.next_capture = CaptureScope::Full;
        detected
    }

    /// Underlines the link at viewport cell `(col, row)`, if there is one.
    pub fn hover_at(&self, col: u16, row: i32) -> Option<DetectedLink> {
        let detected = self.link_at(col, row);
        self.set_hovered_link(detected.clone());
        detected
    }

    /// Underlines `link`, or nothing, and wakes the renderer if that changed.
    pub fn set_hovered_link(&self, link: Option<DetectedLink>) {
        let changed = {
            let mut core = self.lock_core();
            let changed = core.hovered_link != link;
            core.hovered_link = link;
            changed
        };
        if changed {
            self.mark_dirty_and_wake();
        }
    }

    /// The link that is underlined.
    #[must_use]
    pub fn hovered_link(&self) -> Option<DetectedLink> {
        self.lock_core().hovered_link.clone()
    }

    /// Whether the program asked for mouse events, as Claude Code and vim do.
    #[must_use]
    pub fn program_tracks_mouse(&self) -> bool {
        let core = self.lock_core();
        core.vt_modes.modes.mouse_tracking() != crate::MouseTracking::None
    }

    /// Clears the hovered link underline.
    pub fn clear_hover(&self) {
        self.set_hovered_link(None);
    }

    /// Sends pointer-derived report bytes (wheel, hover, drag, release). Unlike typed input it never
    /// takes control, never snaps scrollback, and is not a keystroke awaiting echo.
    fn send_pointer_bytes(&self, bytes: &[u8]) {
        if bytes.is_empty() || self.input_gated.load(Ordering::Acquire) {
            return;
        }
        let mut core = self.lock_core();
        let actions = core.machine.transition(TerminalEvent::PointerInput {
            data: bytes.to_vec(),
        });
        if !actions.is_empty() {
            self.input_bytes
                .fetch_add(bytes.len() as u64, Ordering::Relaxed);
        }
        self.dispatch_locked(&core, actions);
    }

    /// Snaps scrollback to the live bottom, discarding wheel motion not yet applied.
    pub(super) fn snap_to_bottom_locked(&self, core: &mut PaneCore) -> bool {
        self.navigate_locked(core, ScrollbackState::snap_to_bottom)
    }

    /// Runs an explicit scrollback navigation. Wheel motion not yet applied is discarded so it
    /// cannot move the viewport away from where the user just asked to go.
    fn navigate_locked<R>(
        &self,
        core: &mut PaneCore,
        navigate: impl FnOnce(&mut ScrollbackState, &mut Terminal) -> R,
    ) -> R {
        self.pending_scroll.clear();
        let PaneCore { vt, scrollback, .. } = core;
        navigate(scrollback, vt)
    }

    pub(super) fn apply_pending_scroll_locked(&self, core: &mut PaneCore) {
        let rows = self.pending_scroll.take();
        if rows == 0.0 {
            return;
        }
        let before = core.scrollback.snapshot();
        let after = {
            let PaneCore { vt, scrollback, .. } = &mut *core;
            scrollback.scroll_by(vt, rows)
        };
        if after == before {
            return;
        }
        core.next_capture = CaptureScope::Full;
        if (after.rows_from_bottom, after.at_bottom) != (before.rows_from_bottom, before.at_bottom)
        {
            self.publish_view_model_locked(core);
        }
    }
}
