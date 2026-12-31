use super::{
    AboveViewportRow, Arc, CaptureScope, CellSize, DefaultColors, GridSize, KITTY_MAX_BYTES,
    KITTY_MAX_SIDE, KittyImageData, Ordering, PaneAccessibilitySnapshot, PaneCore, PaneFrameExtras,
    PaneGridText, REDRAW_SETTLE, RenderState, TerminalAction, TerminalClientError, TerminalEvent,
    TerminalFontSettings, TerminalPane, detect_link_at, extract_selection_text,
};

impl TerminalPane {
    /// Updates font family and size (`NT-08`, `DP-080`), waking the render thread so cell metrics,
    /// shared glyph atlas, and presize update immediately.
    pub fn set_font(&self, settings: TerminalFontSettings) {
        let normalized = TerminalFontSettings::normalized(settings.family, settings.size_px);
        let changed = {
            let mut core = self.lock_core();
            if core.font == normalized {
                false
            } else {
                core.font = normalized;
                core.next_capture = CaptureScope::Full;
                self.publish_view_model_locked(&core);
                true
            }
        };
        if changed {
            self.mark_dirty_and_wake();
        }
    }

    /// Returns current font settings for this pane.
    #[must_use]
    pub fn font(&self) -> TerminalFontSettings {
        self.lock_core().font.clone()
    }

    /// Triggers one row-shrink and restore `SIGWINCH` cycle on a controlled PTY (`DP-082`). Any
    /// thread may call it. Returns whether the cycle started: a pane without control, or with a
    /// single row, has none.
    pub fn trigger_redraw(self: &Arc<Self>) -> bool {
        let seq = {
            let mut core = self.lock_core();
            let actions = core.machine.transition(TerminalEvent::RedrawRequested);
            let Some(&TerminalAction::SendResize { seq, .. }) = actions.first() else {
                return false;
            };
            if !self.dispatch_locked(&core, actions) {
                return false;
            }
            seq
        };
        let pane = Arc::downgrade(self);
        self.tasks.spawn_after(REDRAW_SETTLE, move || {
            if let Some(pane) = pane.upgrade() {
                pane.settle_redraw(seq);
            }
        });
        true
    }

    fn settle_redraw(&self, seq: u32) {
        let mut core = self.lock_core();
        let actions = core
            .machine
            .transition(TerminalEvent::RedrawSettled { seq });
        self.dispatch_locked(&core, actions);
    }

    /// Reports the grid that fits the pane's viewport. The first one mounts the pane (ADR-0095). In
    /// control it resizes the PTY and the local VT; while Observing it only sizes the next take.
    pub fn resize(&self, cols: u16, rows: u16, cell_width_px: u16, cell_height_px: u16) {
        let grid = GridSize::new(cols, rows);
        let cell = (cell_width_px > 0 && cell_height_px > 0).then_some(CellSize {
            width: cell_width_px,
            height: cell_height_px,
        });
        {
            let mut core = self.lock_core();
            let recell = cell.is_some() && core.vt_cell != cell;
            if recell {
                core.vt_cell = cell;
            }
            let event = if core.machine.awaits_first_mount() {
                TerminalEvent::MountRequested {
                    grid,
                    cell,
                    visible: core.machine.is_visible(),
                }
            } else {
                TerminalEvent::GridResized { grid, cell }
            };
            let actions = core.machine.transition(event);
            if !core.fit_vt() && recell {
                let same = core.vt_grid;
                core.resize_vt(same);
            }
            self.publish_view_model_locked(&core);
            self.dispatch_locked(&core, actions);
        }
        self.mark_dirty_and_wake();
    }

    /// The grid that fits the pane's viewport, as last reported to [`Self::resize`].
    #[must_use]
    pub fn viewport_grid(&self) -> Option<GridSize> {
        self.lock_core().machine.grid()
    }

    /// Whether the pane waits for its first measured grid, which mounts it.
    #[must_use]
    pub fn awaits_first_mount(&self) -> bool {
        self.lock_core().machine.awaits_first_mount()
    }

    /// Reports the default colors core answers to programs (OSC 10/11/12), so light and dark
    /// appearance reaches programs such as Codex. Repeating the same colors sends nothing.
    pub fn set_default_colors(&self, colors: DefaultColors) {
        let mut core = self.lock_core();
        let actions = core
            .machine
            .transition(TerminalEvent::DefaultColorsChanged { colors });
        self.dispatch_locked(&core, actions);
    }

    /// Captures the current VT [`RenderState`] under lock for GPU scene building (`sigo-native`).
    pub fn with_render_state<R>(
        &self,
        force_full: bool,
        f: impl FnOnce(&RenderState<'_>) -> R,
    ) -> Result<R, TerminalClientError> {
        self.with_render_frame(force_full, |state, _extras| f(state))
    }

    /// Pixels of Kitty image `id` for the GPU, or `None` once the program removed it. The renderer
    /// asks for the images it draws and does not hold, so a frame it skips loses no pixels.
    pub fn kitty_image(&self, id: u32) -> Option<KittyImageData> {
        self.lock_core()
            .vt
            .kitty_image(id, KITTY_MAX_SIDE, KITTY_MAX_BYTES)
    }

    /// Captures the current VT [`RenderState`] plus complete interactive [`PaneFrameExtras`]
    /// (selection, hovered link, search matches, sub-row scroll above-row,
    /// font settings, password input flag) under one lock acquisition (`SIGO-1068`).
    pub fn with_render_frame<R>(
        &self,
        force_full: bool,
        f: impl FnOnce(&RenderState<'_>, &PaneFrameExtras) -> R,
    ) -> Result<R, TerminalClientError> {
        let mut core = self.lock_core();
        self.apply_pending_scroll_locked(&mut core);
        let sb_snap = {
            let PaneCore { vt, scrollback, .. } = &mut *core;
            scrollback.sync(vt)
        };
        let above_row = if sb_snap.sub_row > 0.0 && sb_snap.viewport_offset > 0 {
            let prev_idx = u32::try_from(sb_snap.viewport_offset - 1).ok();
            prev_idx.and_then(|idx| {
                core.vt
                    .read_history(idx, 1)
                    .ok()
                    .map(|chunk| AboveViewportRow {
                        cols: chunk.cols,
                        cells: chunk.cells.to_vec(),
                        extras: chunk.extras.to_vec(),
                    })
            })
        } else {
            None
        };

        let effective_full = force_full || core.next_capture == CaptureScope::Full;
        core.next_capture = CaptureScope::Dirty;

        let (result, sync_out, password_input, vt_modes, trimmed, placement_count) = {
            let PaneCore {
                vt,
                selection,
                search,
                font,
                hovered_link,
                fallback_cwd,
                ..
            } = &mut *core;
            let state = vt.capture(effective_full)?;
            // New output can replace the link under a pointer that does not move.
            hovered_link.take_if(|link| {
                detect_link_at(&state, link.start_col, link.row, fallback_cwd.as_deref()).as_ref()
                    != Some(link)
            });
            let sync_out = state.modes.synchronized_output();
            let password_input = state.cursor.password_input;
            let alt_screen = state.screen.is_alternate();
            let vt_modes = state.input_modes();
            let trimmed = state.scrollback_trimmed;
            let placement_count = state.placements.len();
            let selection_span =
                selection.viewport_span(sb_snap.viewport_offset, state.rows, state.cols);
            let (search_matches, active_search_match) =
                search.viewport_matches(sb_snap.viewport_offset, state.rows, state.cols);
            let kitty_scroll_offset = i32::try_from(sb_snap.rows_from_bottom).unwrap_or(i32::MAX);

            let extras = PaneFrameExtras {
                font: font.clone(),
                scrollback: sb_snap,
                selection: selection_span,
                hovered_link: hovered_link.clone(),
                search_matches,
                active_search_match,
                above_row,
                kitty_scroll_offset,
                password_input,
                alt_screen,
            };
            let result = f(&state, &extras);
            (
                result,
                sync_out,
                password_input,
                vt_modes,
                trimmed,
                placement_count,
            )
        };

        let mut vm_changed = false;
        // Reflow after a resize can drop rows without any output.
        core.scrollback.note_trimmed(trimmed);
        if core.scrollback.snapshot().history_boundary != sb_snap.history_boundary {
            vm_changed = true;
        }
        if core.synchronized_output != sync_out {
            core.synchronized_output = sync_out;
            vm_changed = true;
        }
        if core.password_input != password_input {
            core.password_input = password_input;
            vm_changed = true;
        }
        if core.kitty_placement_count != placement_count {
            core.kitty_placement_count = placement_count;
            vm_changed = true;
        }
        if vm_changed {
            self.publish_view_model_locked(&core);
        }
        self.note_vt_modes_locked(&mut core, vt_modes);
        self.pending_key_echo.store(false, Ordering::Release);
        Ok(result)
    }

    /// Extracts plain visible grid lines for the test-only automation seam (`pane.gridText`).
    pub fn grid_text(&self) -> Result<PaneGridText, TerminalClientError> {
        let mut core = self.lock_core();
        let state = core.vt.capture(true)?;
        let cols = state.cols;
        let rows = state.rows;
        let mut lines = Vec::with_capacity(usize::from(rows));
        for row in 0..rows {
            lines.push(state.row_text(row));
        }
        drop(state);
        core.next_capture = CaptureScope::Full;
        let text = lines.join("\n");
        Ok(PaneGridText {
            pane_id: self.pane_id.clone(),
            cols,
            rows,
            lines,
            text,
        })
    }

    /// Builds a macOS `NSAccessibility` snapshot directly from `sigo-vt` in Rust (`NT-11`, zero JS).
    pub fn accessibility_snapshot(&self) -> Result<PaneAccessibilitySnapshot, TerminalClientError> {
        let mut core = self.lock_core();
        let state = core.vt.capture(true)?;
        let rows = state.rows;
        let cursor_col = state.cursor.x;
        let cursor_row = state.cursor.y;
        let password_input = state.cursor.password_input;
        let mut visible_lines = Vec::with_capacity(usize::from(rows));
        for row in 0..rows {
            visible_lines.push(state.row_text(row));
        }
        drop(state);
        core.next_capture = CaptureScope::Full;

        let value = visible_lines.join("\n");
        let selected_text = core
            .selection
            .range()
            .map(|r| extract_selection_text(&mut core.vt, r))
            .unwrap_or_default();

        // Compute UTF-16 range for NSAccessibilitySelectedTextRange: selected substring if found,
        // otherwise zero-length insertion caret at cursor row/col.
        let selected_range_utf16 = if !selected_text.is_empty()
            && let Some(byte_pos) = value.find(&selected_text)
        {
            let start = value[..byte_pos].encode_utf16().count();
            let len = selected_text.encode_utf16().count();
            (start, len)
        } else {
            let mut offset = 0usize;
            for (idx, line) in visible_lines.iter().enumerate() {
                if idx == usize::from(cursor_row) {
                    let prefix_chars = usize::from(cursor_col);
                    let col_utf16: usize =
                        line.chars().take(prefix_chars).map(char::len_utf16).sum();
                    offset += col_utf16;
                    break;
                }
                offset += line.encode_utf16().count() + 1;
            }
            (offset, 0)
        };

        let label = if core.title.trim().is_empty() {
            String::from("Terminal screen")
        } else {
            core.title.clone()
        };

        Ok(PaneAccessibilitySnapshot {
            pane_id: self.pane_id.clone(),
            label,
            role_description: "Terminal screen",
            visible_lines,
            value,
            cursor_col,
            cursor_row,
            selected_text,
            selected_range_utf16,
            keyboard_access: core.keyboard_access.label(),
            password_input,
        })
    }
}
