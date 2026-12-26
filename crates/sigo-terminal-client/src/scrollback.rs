//! Local scrollback viewport: fractional row position, follow-bottom pinning (NT-01, DP-081).
//!
//! The position is kept in rows, not pixels, so it survives font-size changes and needs no cell
//! metrics. The renderer multiplies [`ScrollbackSnapshot::sub_row`] by its row height.

use sigo_vt::{ScrollViewport, ScrollbarMetrics, Terminal};

use crate::numeric::{lossy_f64, narrow_f32, saturating_u64};

/// Positions this close to a row boundary count as on it (absorbs floating-point noise).
const ROW_EPSILON: f64 = 1e-4;

/// What the user reached by scrolling to the oldest retained row.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HistoryBoundary {
    /// Nothing older was dropped on this device.
    Earliest,
    /// Older rows were dropped at the local retention limit.
    Trimmed,
}

impl HistoryBoundary {
    /// Stable label for view models.
    #[must_use]
    pub fn label(self) -> &'static str {
        match self {
            Self::Earliest => "earliest",
            Self::Trimmed => "trimmed",
        }
    }
}

/// Snapshot of scrollback state for view models and rendering.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ScrollbackSnapshot {
    pub total_rows: u64,
    pub viewport_offset: u64,
    pub visible_rows: u64,
    pub rows_from_bottom: u64,
    /// Fraction of a row in `[0, 1)` the viewport is scrolled up past `rows_from_bottom`.
    pub sub_row: f32,
    pub at_bottom: bool,
    pub follow_bottom: bool,
    /// Set while the oldest retained row is at the top. `None` without scrollable history, which
    /// includes the alternate screen.
    pub history_boundary: Option<HistoryBoundary>,
}

/// Per-pane scrollback viewport controller.
#[derive(Debug, Clone)]
pub(crate) struct ScrollbackState {
    /// Fraction of a row in `[0, 1)` scrolled up past the integer viewport offset.
    sub_row: f32,
    /// Whether new output or typing snaps to the live bottom.
    follow_bottom: bool,
    /// Last observed scrollbar metrics from `sigo-vt::Terminal`.
    metrics: ScrollbarMetrics,
    /// Whether the VT dropped rows at its retention limit, as of the latest capture.
    trimmed: bool,
}

impl Default for ScrollbackState {
    fn default() -> Self {
        Self {
            sub_row: 0.0,
            follow_bottom: true,
            metrics: ScrollbarMetrics::default(),
            trimmed: false,
        }
    }
}

impl ScrollbackState {
    /// Synchronizes metrics from `vt` after output feed or resize.
    pub(crate) fn sync(&mut self, vt: &mut Terminal) -> ScrollbackSnapshot {
        if self.follow_bottom {
            vt.scroll_viewport(ScrollViewport::Bottom);
            self.sub_row = 0.0;
        }
        self.metrics = vt.scrollbar();
        self.snapshot()
    }

    /// Records whether the captured VT has dropped rows at its retention limit.
    pub(crate) fn note_trimmed(&mut self, trimmed: bool) {
        self.trimmed = trimmed;
    }

    /// Snaps back to the live active area (called on user keyboard input or "Back to latest").
    /// Returns `true` if the viewport moved.
    pub(crate) fn snap_to_bottom(&mut self, vt: &mut Terminal) -> bool {
        let was_scrolled = !self.metrics.is_at_bottom() || self.sub_row > 0.0;
        self.follow_bottom = true;
        self.sub_row = 0.0;
        vt.scroll_viewport(ScrollViewport::Bottom);
        self.metrics = vt.scrollbar();
        was_scrolled
    }

    /// Jumps to the oldest scrollback row.
    pub(crate) fn scroll_to_top(&mut self, vt: &mut Terminal) -> ScrollbackSnapshot {
        self.sub_row = 0.0;
        vt.scroll_viewport(ScrollViewport::Top);
        self.metrics = vt.scrollbar();
        self.follow_bottom = self.metrics.is_at_bottom();
        self.snapshot()
    }

    /// Scrolls the viewport so `abs_row` (0 = oldest scrollback row) is near the top/center.
    pub(crate) fn scroll_to_row(&mut self, vt: &mut Terminal, abs_row: u64) -> ScrollbackSnapshot {
        self.sub_row = 0.0;
        let max_offset = self.metrics.total.saturating_sub(self.metrics.len);
        let target = usize::try_from(abs_row.min(max_offset)).unwrap_or(usize::MAX);
        vt.scroll_viewport(ScrollViewport::Row(target));
        self.metrics = vt.scrollbar();
        self.follow_bottom = self.metrics.is_at_bottom();
        self.snapshot()
    }

    /// Scrolls by signed integer rows (negative = up into history, positive = down toward bottom).
    pub(crate) fn scroll_by_rows(
        &mut self,
        vt: &mut Terminal,
        delta_rows: isize,
    ) -> ScrollbackSnapshot {
        if delta_rows == 0 {
            self.metrics = vt.scrollbar();
            return self.snapshot();
        }
        self.sub_row = 0.0;
        vt.scroll_viewport(ScrollViewport::Delta(delta_rows));
        self.metrics = vt.scrollbar();
        self.follow_bottom = self.metrics.is_at_bottom();
        self.snapshot()
    }

    /// Moves the viewport continuously by `rows` (positive: up into older history, as a wheel up),
    /// keeping the fraction of a row for smooth trackpad scrolling. Clamped to the history.
    pub(crate) fn scroll_by(&mut self, vt: &mut Terminal, rows: f64) -> ScrollbackSnapshot {
        self.metrics = vt.scrollbar();
        if !rows.is_finite() || rows == 0.0 {
            return self.snapshot();
        }
        let max_scrollback = self.metrics.total.saturating_sub(self.metrics.len);
        if max_scrollback == 0 {
            self.sub_row = 0.0;
            self.follow_bottom = true;
            return self.snapshot();
        }

        let current =
            lossy_f64(max_scrollback.saturating_sub(self.metrics.offset)) + f64::from(self.sub_row);
        let next = (current + rows).clamp(0.0, lossy_f64(max_scrollback));
        let mut whole = next.floor();
        let mut fraction = next - whole;
        if fraction > 1.0 - ROW_EPSILON {
            whole += 1.0;
            fraction = 0.0;
        } else if fraction < ROW_EPSILON {
            fraction = 0.0;
        }
        let whole_rows = saturating_u64(whole).min(max_scrollback);
        if whole_rows == max_scrollback {
            // The oldest row is at the top: there is no row above to show part of.
            fraction = 0.0;
        }

        let target_offset = max_scrollback - whole_rows;
        if target_offset != self.metrics.offset {
            if whole_rows == 0 {
                vt.scroll_viewport(ScrollViewport::Bottom);
            } else {
                vt.scroll_viewport(ScrollViewport::Row(
                    usize::try_from(target_offset).unwrap_or(usize::MAX),
                ));
            }
            self.metrics = vt.scrollbar();
        }
        self.sub_row = narrow_f32(fraction);
        self.follow_bottom = self.metrics.is_at_bottom() && self.sub_row == 0.0;
        self.snapshot()
    }

    /// Current scrollback snapshot.
    #[must_use]
    pub(crate) fn snapshot(&self) -> ScrollbackSnapshot {
        let max_offset = self.metrics.total.saturating_sub(self.metrics.len);
        let rows_from_bottom = max_offset.saturating_sub(self.metrics.offset);
        let at_bottom = rows_from_bottom == 0 && self.sub_row == 0.0;
        let at_top = max_offset > 0 && self.metrics.offset == 0;
        let history_boundary = at_top.then_some(if self.trimmed {
            HistoryBoundary::Trimmed
        } else {
            HistoryBoundary::Earliest
        });
        ScrollbackSnapshot {
            total_rows: self.metrics.total,
            viewport_offset: self.metrics.offset,
            visible_rows: self.metrics.len,
            rows_from_bottom,
            sub_row: self.sub_row,
            at_bottom,
            follow_bottom: self.follow_bottom,
            history_boundary,
        }
    }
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
    fn continuous_scroll_keeps_row_fractions_detaches_and_snaps_on_input() {
        let mut vt = seeded_terminal(40);
        let mut sb = ScrollbackState::default();
        let initial = sb.sync(&mut vt);
        assert!(initial.at_bottom);
        assert!(initial.follow_bottom);

        let snap = sb.scroll_by(&mut vt, 2.5);
        assert_eq!(snap.rows_from_bottom, 2);
        assert!((snap.sub_row - 0.5).abs() < 1e-6);
        assert!(!snap.at_bottom);
        assert!(!snap.follow_bottom);

        // Many small moves land exactly where one large move would.
        for _ in 0..10 {
            let _ = sb.scroll_by(&mut vt, 0.05);
        }
        let snap = sb.snapshot();
        assert_eq!(snap.rows_from_bottom, 3);
        assert_eq!(snap.sub_row, 0.0);

        // New output does not move the viewport while reading history.
        vt.feed(b"new-output\r\n");
        assert!(!sb.sync(&mut vt).follow_bottom);

        // Typing snaps back to the live bottom.
        assert!(sb.snap_to_bottom(&mut vt));
        let at_bottom = sb.snapshot();
        assert!(at_bottom.at_bottom);
        assert!(at_bottom.follow_bottom);
        assert_eq!(at_bottom.sub_row, 0.0);
    }

    #[test]
    fn continuous_scroll_clamps_at_both_ends_without_a_partial_row() {
        let mut vt = seeded_terminal(40);
        let mut sb = ScrollbackState::default();
        let _ = sb.sync(&mut vt);

        let top = sb.scroll_by(&mut vt, 1_000.5);
        assert_eq!(top.viewport_offset, 0);
        assert_eq!(top.sub_row, 0.0);

        let bottom = sb.scroll_by(&mut vt, -2_000.0);
        assert!(bottom.at_bottom);
        assert!(bottom.follow_bottom);
    }

    #[test]
    fn continuous_scroll_without_history_stays_pinned() {
        let mut vt = seeded_terminal(2);
        let mut sb = ScrollbackState::default();
        let _ = sb.sync(&mut vt);
        let snap = sb.scroll_by(&mut vt, 3.0);
        assert!(snap.at_bottom);
        assert!(snap.follow_bottom);
    }
}
