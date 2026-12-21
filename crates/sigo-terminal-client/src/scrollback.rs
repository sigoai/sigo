//! Sub-row inertial scrollback state, follow-bottom pinning, and scrollbar geometry (SIGO-1068, NT-01, DP-081).

use sigo_vt::{ScrollViewport, ScrollbarMetrics, Terminal};

use crate::numeric::{lossy_f64, narrow_f32, saturating_isize, saturating_u32, saturating_u64};

/// Result of handling a wheel or trackpad scroll gesture on a terminal pane.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WheelScrollAction {
    /// Local scrollback offset or sub-row pixel position changed; no PTY bytes emitted.
    LocalScroll {
        offset_rows_from_bottom: u64,
        sub_row_px_hundredths: u32,
        at_bottom: bool,
    },
    /// Alternate screen active with mouse tracking disabled: emit negotiated navigation keys to PTY.
    SendKeys(Vec<u8>),
    /// Gesture had no effect (e.g. already at top/bottom with zero scrollback).
    NoOp,
}

/// Pure scrollbar geometry in CSS pixels ready for `sigo-terminal-renderer::overlay::Scrollbar`.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ScrollbarGeometry {
    pub left: f32,
    pub track_top: f32,
    pub track_height: f32,
    pub thumb_top: f32,
    pub thumb_height: f32,
    pub opacity: f32,
    pub scrolled: bool,
}

/// Snapshot of scrollback state for view models and rendering.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ScrollbackSnapshot {
    pub total_rows: u64,
    pub viewport_offset: u64,
    pub visible_rows: u64,
    pub rows_from_bottom: u64,
    pub sub_row_px: f32,
    pub at_bottom: bool,
    pub follow_bottom: bool,
}

/// Per-pane inertial scrollback controller with fractional sub-row pixel accumulation.
#[derive(Debug, Clone)]
pub struct ScrollbackState {
    /// Fractional upward pixel scroll in `[0.0, cell_height_css)` between integer rows.
    sub_row_px: f32,
    /// Accumulated fractional pixel remainder for precise trackpad / mouse-wheel scrolling.
    pixel_accum: f32,
    /// Whether new output or typing snaps to the live bottom.
    follow_bottom: bool,
    /// Last observed scrollbar metrics from `sigo-vt::Terminal`.
    metrics: ScrollbarMetrics,
}

impl Default for ScrollbackState {
    fn default() -> Self {
        Self {
            sub_row_px: 0.0,
            pixel_accum: 0.0,
            follow_bottom: true,
            metrics: ScrollbarMetrics::default(),
        }
    }
}

impl ScrollbackState {
    /// Synchronizes metrics from `vt` after output feed or resize.
    pub fn sync(&mut self, vt: &mut Terminal) -> ScrollbackSnapshot {
        if self.follow_bottom {
            vt.scroll_viewport(ScrollViewport::Bottom);
            self.sub_row_px = 0.0;
            self.pixel_accum = 0.0;
        }
        self.metrics = vt.scrollbar();
        self.snapshot()
    }

    /// Snaps back to the live active area (called on user keyboard input or "Back to latest").
    /// Returns `true` if the viewport moved.
    pub fn snap_to_bottom(&mut self, vt: &mut Terminal) -> bool {
        let was_scrolled = !self.metrics.is_at_bottom() || self.sub_row_px > 0.0;
        self.follow_bottom = true;
        self.sub_row_px = 0.0;
        self.pixel_accum = 0.0;
        vt.scroll_viewport(ScrollViewport::Bottom);
        self.metrics = vt.scrollbar();
        was_scrolled
    }

    /// Jumps to the oldest scrollback row.
    pub fn scroll_to_top(&mut self, vt: &mut Terminal) -> ScrollbackSnapshot {
        self.sub_row_px = 0.0;
        self.pixel_accum = 0.0;
        vt.scroll_viewport(ScrollViewport::Top);
        self.metrics = vt.scrollbar();
        self.follow_bottom = self.metrics.is_at_bottom();
        self.snapshot()
    }

    /// Scrolls the viewport so `abs_row` (0 = oldest scrollback row) is near the top/center.
    pub fn scroll_to_row(&mut self, vt: &mut Terminal, abs_row: u64) -> ScrollbackSnapshot {
        self.sub_row_px = 0.0;
        self.pixel_accum = 0.0;
        let max_offset = self.metrics.total.saturating_sub(self.metrics.len);
        let target = usize::try_from(abs_row.min(max_offset)).unwrap_or(usize::MAX);
        vt.scroll_viewport(ScrollViewport::Row(target));
        self.metrics = vt.scrollbar();
        self.follow_bottom = self.metrics.is_at_bottom();
        self.snapshot()
    }

    /// Scrolls by signed integer rows (negative = up into history, positive = down toward bottom).
    pub fn scroll_by_rows(&mut self, vt: &mut Terminal, delta_rows: isize) -> ScrollbackSnapshot {
        if delta_rows == 0 {
            self.metrics = vt.scrollbar();
            return self.snapshot();
        }
        self.sub_row_px = 0.0;
        self.pixel_accum = 0.0;
        vt.scroll_viewport(ScrollViewport::Delta(delta_rows));
        self.metrics = vt.scrollbar();
        self.follow_bottom = self.metrics.is_at_bottom();
        self.snapshot()
    }

    /// Handles a trackpad/mouse wheel gesture in CSS pixels (`delta_y_px > 0` scrolls UP into
    /// scrollback history, matching macOS AppKit `NSEvent.scrollingDeltaY` positive = content moves
    /// down / view scrolls up; `delta_y_px < 0` scrolls DOWN toward the latest bottom).
    ///
    /// On alternate screen (e.g. `less`, `vim`, `htop`) without mouse reporting, converts scroll
    /// deltas into negotiated arrow keys instead of scrolling primary scrollback (`DP-081`).
    pub fn apply_wheel_delta(
        &mut self,
        vt: &mut Terminal,
        delta_y_px: f32,
        cell_height_css: f32,
        alt_screen: bool,
        cursor_keys_app: bool,
        kitty_flags: u8,
    ) -> WheelScrollAction {
        if !delta_y_px.is_finite() || delta_y_px == 0.0 {
            return WheelScrollAction::NoOp;
        }
        let row_h = if cell_height_css.is_finite() && cell_height_css >= 4.0 {
            cell_height_css
        } else {
            16.0
        };

        if alt_screen {
            self.pixel_accum += delta_y_px;
            let whole_steps = (self.pixel_accum / row_h).trunc();
            let steps = saturating_isize(whole_steps);
            if steps == 0 {
                return WheelScrollAction::NoOp;
            }
            self.pixel_accum -= whole_steps * row_h;
            let keys = encode_alt_screen_wheel_keys(steps, cursor_keys_app, kitty_flags);
            return WheelScrollAction::SendKeys(keys);
        }

        self.metrics = vt.scrollbar();
        let max_scrollback = self.metrics.total.saturating_sub(self.metrics.len);
        if max_scrollback == 0 {
            self.sub_row_px = 0.0;
            self.pixel_accum = 0.0;
            self.follow_bottom = true;
            return WheelScrollAction::NoOp;
        }

        // Convert current position to continuous pixels scrolled UP from bottom.
        let current_rows_from_bottom = max_scrollback.saturating_sub(self.metrics.offset);
        let current_px_from_bottom =
            lossy_f64(current_rows_from_bottom) * f64::from(row_h) + f64::from(self.sub_row_px);
        let max_px = lossy_f64(max_scrollback) * f64::from(row_h);
        let next_px = (current_px_from_bottom + f64::from(delta_y_px)).clamp(0.0, max_px);

        let whole_rows_from_bottom = saturating_u64((next_px / f64::from(row_h)).floor());
        let mut frac_px =
            narrow_f32(next_px - lossy_f64(whole_rows_from_bottom) * f64::from(row_h));
        if whole_rows_from_bottom >= max_scrollback || frac_px < 0.25 {
            frac_px = 0.0;
        } else if frac_px >= row_h * 0.999 {
            frac_px = row_h * 0.999;
        }

        let target_offset = max_scrollback.saturating_sub(whole_rows_from_bottom);
        if target_offset != self.metrics.offset {
            if target_offset >= max_scrollback {
                vt.scroll_viewport(ScrollViewport::Bottom);
            } else {
                vt.scroll_viewport(ScrollViewport::Row(
                    usize::try_from(target_offset).unwrap_or(usize::MAX),
                ));
            }
            self.metrics = vt.scrollbar();
        }
        self.sub_row_px = if self.metrics.offset == 0 {
            0.0
        } else {
            frac_px
        };
        let at_bottom = self.metrics.is_at_bottom() && self.sub_row_px == 0.0;
        self.follow_bottom = at_bottom;

        WheelScrollAction::LocalScroll {
            offset_rows_from_bottom: max_scrollback.saturating_sub(self.metrics.offset),
            sub_row_px_hundredths: saturating_u32((self.sub_row_px * 100.0).round()),
            at_bottom,
        }
    }

    /// Current scrollback snapshot.
    #[must_use]
    pub fn snapshot(&self) -> ScrollbackSnapshot {
        let max_offset = self.metrics.total.saturating_sub(self.metrics.len);
        let rows_from_bottom = max_offset.saturating_sub(self.metrics.offset);
        let at_bottom = rows_from_bottom == 0 && self.sub_row_px == 0.0;
        ScrollbackSnapshot {
            total_rows: self.metrics.total,
            viewport_offset: self.metrics.offset,
            visible_rows: self.metrics.len,
            rows_from_bottom,
            sub_row_px: self.sub_row_px,
            at_bottom,
            follow_bottom: self.follow_bottom,
        }
    }

    /// Computes scrollbar overlay geometry in CSS pixels when scrollback exists.
    #[must_use]
    pub fn scrollbar_geometry(
        &self,
        viewport_width_css: f32,
        viewport_height_css: f32,
    ) -> Option<ScrollbarGeometry> {
        let total = self.metrics.total;
        let len = self.metrics.len;
        if total <= len || len == 0 || viewport_width_css < 20.0 || viewport_height_css < 20.0 {
            return None;
        }
        let max_offset = total - len;
        let scrolled = !self.metrics.is_at_bottom() || self.sub_row_px > 0.0;
        let track_top = 4.0_f32;
        let track_height = (viewport_height_css - 8.0).max(16.0);
        let ratio = narrow_f32(lossy_f64(len) / lossy_f64(total)).clamp(0.05, 1.0);
        let thumb_height = (track_height * ratio).max(24.0).min(track_height);
        let progress =
            narrow_f32(lossy_f64(self.metrics.offset) / lossy_f64(max_offset)).clamp(0.0, 1.0);
        let thumb_top = track_top + progress * (track_height - thumb_height);
        let left = (viewport_width_css - 10.0).max(0.0);
        Some(ScrollbarGeometry {
            left,
            track_top,
            track_height,
            thumb_top,
            thumb_height,
            opacity: if scrolled { 1.0 } else { 0.35 },
            scrolled,
        })
    }
}

/// Encodes alternate-screen wheel ticks as Up/Down arrow sequences (DP-081).
#[must_use]
pub fn encode_alt_screen_wheel_keys(
    delta_rows: isize,
    cursor_keys_app: bool,
    kitty_flags: u8,
) -> Vec<u8> {
    let count = delta_rows.unsigned_abs().clamp(1, 10);
    let up = delta_rows > 0;
    let seq: &[u8] = if (kitty_flags & 1) != 0 {
        // Kitty disambiguate mode keeps standard CSI A / CSI B for plain arrows.
        if up { b"\x1b[A" } else { b"\x1b[B" }
    } else if cursor_keys_app {
        if up { b"\x1bOA" } else { b"\x1bOB" }
    } else if up {
        b"\x1b[A"
    } else {
        b"\x1b[B"
    };
    let mut out = Vec::with_capacity(seq.len() * count);
    for _ in 0..count {
        out.extend_from_slice(seq);
    }
    out
}

#[cfg(test)]
mod tests {
    use sigo_vt::ScrollbackConfig;

    use super::*;

    fn seeded_terminal(lines: usize) -> Terminal {
        let mut vt = Terminal::new(40, 5, ScrollbackConfig::default()).expect("terminal init");
        for i in 0..lines {
            vt.feed(format!("line-{i:03}\r\n").as_bytes());
        }
        vt
    }

    #[test]
    fn inertial_scroll_accumulates_sub_row_pixels_detaches_and_snaps_on_input() {
        let mut vt = seeded_terminal(40);
        let mut sb = ScrollbackState::default();
        let initial = sb.sync(&mut vt);
        assert!(initial.at_bottom);
        assert!(initial.follow_bottom);

        // Scroll up 2.5 rows (40 px with 16 px rows).
        let action = sb.apply_wheel_delta(&mut vt, 40.0, 16.0, false, false, 0);
        assert!(matches!(
            action,
            WheelScrollAction::LocalScroll {
                offset_rows_from_bottom: 2,
                sub_row_px_hundredths: 800,
                at_bottom: false,
            }
        ));
        let snap = sb.snapshot();
        assert!(!snap.at_bottom);
        assert!(!snap.follow_bottom);
        assert_eq!(snap.rows_from_bottom, 2);
        assert!((snap.sub_row_px - 8.0).abs() < 0.01);

        // New output does NOT force snap while user is reading history.
        vt.feed(b"new-output\r\n");
        let after_output = sb.sync(&mut vt);
        assert!(!after_output.follow_bottom);

        // User typing snaps back to bottom cleanly.
        assert!(sb.snap_to_bottom(&mut vt));
        let at_bottom = sb.snapshot();
        assert!(at_bottom.at_bottom);
        assert!(at_bottom.follow_bottom);
        assert_eq!(at_bottom.sub_row_px, 0.0);
    }

    #[test]
    fn alt_screen_wheel_emits_negotiated_arrow_keys_instead_of_scrolling_primary() {
        let mut vt = seeded_terminal(20);
        let mut sb = ScrollbackState::default();
        let _ = sb.sync(&mut vt);

        // Alternate screen with DECCKM sends SS3 A (up) / SS3 B (down).
        let up = sb.apply_wheel_delta(&mut vt, 32.0, 16.0, true, true, 0);
        assert_eq!(up, WheelScrollAction::SendKeys(b"\x1bOA\x1bOA".to_vec()));

        let down = sb.apply_wheel_delta(&mut vt, -16.0, 16.0, true, false, 1);
        assert_eq!(down, WheelScrollAction::SendKeys(b"\x1b[B".to_vec()));

        // Primary scrollback stays pinned at bottom.
        assert!(sb.snapshot().at_bottom);
    }
}
