//! `sigo-vt` search controller: scrollback + viewport search, case sensitivity toggle, match
//! navigation, viewport highlight projection, and plain view-model snapshot (SIGO-1068, NT-04, DP-103).

use sigo_vt::{SearchMatch, Terminal, VtError};

const DEFAULT_MAX_MATCHES: u32 = 1_000;

/// Viewport-relative match span ready for `sigo-terminal-renderer::overlay::Span`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ViewportMatchSpan {
    pub start_row: u16,
    pub start_col: u16,
    pub end_row: u16,
    pub end_col: u16,
}

/// Plain acyclic search view-model snapshot (zero terminal bytes).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct TerminalSearchSnapshot {
    pub open: bool,
    pub query: String,
    pub case_sensitive: bool,
    pub total_matches: usize,
    pub loaded_matches: usize,
    /// 1-based active match index when matches exist, otherwise `0`.
    pub active_index_1based: usize,
    pub truncated: bool,
}

/// Per-pane terminal search controller backed by `sigo-vt::Terminal::search_with_limit`.
#[derive(Debug, Clone, Default)]
pub struct SearchController {
    open: bool,
    query: String,
    case_sensitive: bool,
    matches: Vec<SearchMatch>,
    total: usize,
    active_index: Option<usize>,
}

impl SearchController {
    /// Opens the search bar without clearing any existing query.
    pub fn open(&mut self) -> TerminalSearchSnapshot {
        self.open = true;
        self.snapshot()
    }

    /// Closes the search bar and clears search state inside `vt`.
    pub fn close(&mut self, vt: &mut Terminal) -> Result<TerminalSearchSnapshot, VtError> {
        self.open = false;
        self.query.clear();
        self.matches.clear();
        self.total = 0;
        self.active_index = None;
        vt.clear_search()?;
        Ok(self.snapshot())
    }

    /// Updates query and/or case sensitivity and runs `sigo-vt` search across scrollback + screen.
    ///
    /// Returns the absolute target row to scroll into view (if a match was found).
    pub fn update_query(
        &mut self,
        vt: &mut Terminal,
        query: impl Into<String>,
        case_sensitive: bool,
    ) -> Result<Option<u64>, VtError> {
        self.open = true;
        self.query = query.into();
        self.case_sensitive = case_sensitive;
        self.execute(vt)
    }

    /// Re-runs the active search (e.g. after new terminal output).
    pub fn refresh(&mut self, vt: &mut Terminal) -> Result<Option<u64>, VtError> {
        if !self.open || self.query.is_empty() {
            return Ok(None);
        }
        self.execute(vt)
    }

    /// Advances to the next match (wrapping around) and returns its absolute row for scroll-to-match.
    pub fn next_match(&mut self) -> Option<u64> {
        if self.matches.is_empty() {
            self.active_index = None;
            return None;
        }
        let next = match self.active_index {
            Some(idx) => (idx + 1) % self.matches.len(),
            None => 0,
        };
        self.active_index = Some(next);
        self.matches.get(next).map(|m| u64::from(m.start_row))
    }

    /// Moves to the previous match (wrapping around) and returns its absolute row for scroll-to-match.
    pub fn prev_match(&mut self) -> Option<u64> {
        if self.matches.is_empty() {
            self.active_index = None;
            return None;
        }
        let prev = match self.active_index {
            Some(0) | None => self.matches.len().saturating_sub(1),
            Some(idx) => idx - 1,
        };
        self.active_index = Some(prev);
        self.matches.get(prev).map(|m| u64::from(m.start_row))
    }

    /// Projects matches visible inside `[viewport_top_abs_row, viewport_top_abs_row + viewport_rows)`
    /// along with the projected active match index.
    #[must_use]
    pub fn viewport_matches(
        &self,
        viewport_top_abs_row: u64,
        viewport_rows: u16,
        cols: u16,
    ) -> (Vec<ViewportMatchSpan>, Option<usize>) {
        if !self.open || self.matches.is_empty() || viewport_rows == 0 || cols == 0 {
            return (Vec::new(), None);
        }
        let vp_end = viewport_top_abs_row.saturating_add(u64::from(viewport_rows));
        let max_col = cols.saturating_sub(1);
        let mut out = Vec::new();
        let mut projected_active = None;
        for (idx, m) in self.matches.iter().enumerate() {
            let sr = u64::from(m.start_row);
            let er = u64::from(m.end_row);
            if er < viewport_top_abs_row || sr >= vp_end {
                continue;
            }
            // Both rows are below `vp_end`, so their viewport-relative values fit `viewport_rows`.
            let vis_sr = u16::try_from(sr.saturating_sub(viewport_top_abs_row)).unwrap_or(u16::MAX);
            let vis_er = u16::try_from(
                er.min(vp_end.saturating_sub(1))
                    .saturating_sub(viewport_top_abs_row),
            )
            .unwrap_or(u16::MAX);
            let vis_sc = if sr < viewport_top_abs_row {
                0
            } else {
                u16::try_from(m.start_col).unwrap_or(max_col).min(max_col)
            };
            let vis_ec = if er >= vp_end {
                max_col
            } else {
                u16::try_from(m.end_col).unwrap_or(max_col).min(max_col)
            };
            if self.active_index == Some(idx) {
                projected_active = Some(out.len());
            }
            out.push(ViewportMatchSpan {
                start_row: vis_sr,
                start_col: vis_sc,
                end_row: vis_er,
                end_col: vis_ec,
            });
        }
        (out, projected_active)
    }

    /// Returns the plain view-model snapshot for TSX search bar rendering.
    #[must_use]
    pub fn snapshot(&self) -> TerminalSearchSnapshot {
        TerminalSearchSnapshot {
            open: self.open,
            query: self.query.clone(),
            case_sensitive: self.case_sensitive,
            total_matches: self.total,
            loaded_matches: self.matches.len(),
            active_index_1based: self.active_index.map_or(0, |idx| idx + 1),
            truncated: self.total > self.matches.len(),
        }
    }

    fn execute(&mut self, vt: &mut Terminal) -> Result<Option<u64>, VtError> {
        if self.query.is_empty() {
            self.matches.clear();
            self.total = 0;
            self.active_index = None;
            vt.clear_search()?;
            return Ok(None);
        }
        let mut result =
            vt.search_with_limit(&self.query, self.case_sensitive, DEFAULT_MAX_MATCHES)?;
        result.matches.sort_by_key(|m| (m.start_row, m.start_col));
        self.total = result.total;
        self.matches = result.matches;
        if self.matches.is_empty() {
            self.active_index = None;
            Ok(None)
        } else {
            self.active_index = Some(0);
            Ok(self.matches.first().map(|first| u64::from(first.start_row)))
        }
    }
}

#[cfg(test)]
mod tests {
    use sigo_vt::ScrollbackConfig;

    use super::*;

    #[test]
    fn searches_case_toggles_navigates_wraps_and_projects_viewport_matches() {
        let mut vt = Terminal::new(32, 4, ScrollbackConfig::default()).expect("terminal init");
        vt.feed(b"error loading settings\r\n");
        vt.feed(b"ok line\r\n");
        vt.feed(b"ERROR unable to open cache\r\n");

        let mut search = SearchController::default();
        let target = search
            .update_query(&mut vt, "error", false)
            .expect("insensitive search");
        assert_eq!(target, Some(0));
        let snap = search.snapshot();
        assert!(snap.open);
        assert_eq!(snap.total_matches, 2);
        assert_eq!(snap.active_index_1based, 1);

        // Next match moves to row 2 ("ERROR"), then wraps back to row 0.
        assert_eq!(search.next_match(), Some(2));
        assert_eq!(search.snapshot().active_index_1based, 2);
        assert_eq!(search.next_match(), Some(0));
        assert_eq!(search.prev_match(), Some(2));

        let (spans, active) = search.viewport_matches(0, 4, 32);
        assert_eq!(spans.len(), 2);
        assert_eq!(active, Some(1));

        // Case-sensitive search matches only "ERROR" on row 2.
        let cs_target = search
            .update_query(&mut vt, "ERROR", true)
            .expect("case-sensitive search");
        assert_eq!(cs_target, Some(2));
        assert_eq!(search.snapshot().total_matches, 1);

        let closed = search.close(&mut vt).expect("close search");
        assert!(!closed.open);
        assert_eq!(closed.total_matches, 0);
    }
}
