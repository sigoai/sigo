//! Search in a terminal: matches in absolute rows, navigation, and the highlights of the viewport
//! (NT-04, DP-103). The clients run the search itself in Ghostty.

use alloc::string::String;
use alloc::vec::Vec;

/// Most matches a client loads. The total counts all of them.
pub const MAX_LOADED_MATCHES: u32 = 1_000;

/// A search match in screen coordinates (0-based inclusive row/col endpoints).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SearchMatch {
    pub start_row: u32,
    pub start_col: u32,
    pub end_row: u32,
    pub end_col: u32,
}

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

/// The search of one pane.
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

    /// Closes the search bar and forgets the search.
    pub fn close(&mut self) -> TerminalSearchSnapshot {
        *self = Self::default();
        self.snapshot()
    }

    /// Whether there is something to look for.
    #[must_use]
    pub fn is_active(&self) -> bool {
        self.open && !self.query.is_empty()
    }

    #[must_use]
    pub fn query(&self) -> &str {
        &self.query
    }

    #[must_use]
    pub fn case_sensitive(&self) -> bool {
        self.case_sensitive
    }

    /// Starts a search for `query`. Its matches come with [`Self::found`].
    pub fn set_query(&mut self, query: impl Into<String>, case_sensitive: bool) {
        self.open = true;
        self.query = query.into();
        self.case_sensitive = case_sensitive;
        self.matches.clear();
        self.total = 0;
        self.active_index = None;
    }

    /// The matches of a new search, `total` counting also the ones left out. Returns the absolute row
    /// of the first one, to scroll into view.
    pub fn found(&mut self, matches: Vec<SearchMatch>, total: usize) -> Option<u64> {
        self.replace(matches, total);
        let first = self.matches.first()?;
        self.active_index = Some(0);
        Some(u64::from(first.start_row))
    }

    /// The matches of the same search after more output. The active match stays the active one, or the
    /// next one takes its place when it is gone. Nothing scrolls: the user may be reading.
    pub fn refreshed(&mut self, matches: Vec<SearchMatch>, total: usize) {
        let position = |found: &SearchMatch| (found.start_row, found.start_col);
        let active = self
            .active_index
            .and_then(|index| self.matches.get(index))
            .map(position);
        self.replace(matches, total);
        let Some(last) = self.matches.len().checked_sub(1) else {
            return;
        };
        self.active_index = Some(active.map_or(0, |active| {
            self.matches
                .partition_point(|found| position(found) < active)
                .min(last)
        }));
    }

    fn replace(&mut self, mut matches: Vec<SearchMatch>, total: usize) {
        matches.sort_by_key(|found| (found.start_row, found.start_col));
        self.matches = matches;
        self.total = total;
        self.active_index = None;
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
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(start_row: u32) -> SearchMatch {
        SearchMatch {
            start_row,
            start_col: 2,
            end_row: start_row,
            end_col: 6,
        }
    }

    #[test]
    fn new_output_keeps_the_active_match() {
        let mut search = SearchController::default();
        search.set_query("error", false);
        assert_eq!(search.found([at(9), at(4), at(7)].into(), 3), Some(4));
        assert_eq!(search.next_match(), Some(7));

        search.refreshed([at(12), at(9), at(4), at(7)].into(), 4);
        let snapshot = search.snapshot();
        assert_eq!(
            (snapshot.active_index_1based, snapshot.total_matches),
            (2, 4)
        );

        // The program erased row 7: the next match takes over.
        search.refreshed([at(4), at(9), at(12)].into(), 3);
        assert_eq!(search.snapshot().active_index_1based, 2);
        assert_eq!(search.prev_match(), Some(4));

        search.refreshed(Vec::new(), 0);
        assert_eq!(search.snapshot().active_index_1based, 0);
        assert_eq!(search.next_match(), None);
        search.refreshed([at(20)].into(), 1);
        assert_eq!(search.snapshot().active_index_1based, 1);
    }
}
