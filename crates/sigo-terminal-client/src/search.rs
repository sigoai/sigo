//! Search in a Desktop pane: the shared rules of `sigo-terminal-input` over Ghostty's native search
//! (SIGO-1068, NT-04, DP-103).

use sigo_terminal_input::search::{MAX_LOADED_MATCHES, SearchController as Rules};
pub use sigo_terminal_input::search::{TerminalSearchSnapshot, ViewportMatchSpan};
use sigo_vt::{SearchResult, Terminal, VtError};

/// Per-pane terminal search backed by `sigo-vt::Terminal::search_with_limit`.
#[derive(Debug, Clone, Default)]
pub(crate) struct SearchController(Rules);

impl SearchController {
    /// Opens the search bar without clearing any existing query.
    pub(crate) fn open(&mut self) -> TerminalSearchSnapshot {
        self.0.open()
    }

    /// Closes the search bar and clears search state inside `vt`.
    pub(crate) fn close(&mut self, vt: &mut Terminal) -> Result<TerminalSearchSnapshot, VtError> {
        let closed = self.0.close();
        vt.clear_search()?;
        Ok(closed)
    }

    /// Updates query and/or case sensitivity and runs `sigo-vt` search across scrollback + screen.
    ///
    /// Returns the absolute target row to scroll into view (if a match was found).
    pub(crate) fn update_query(
        &mut self,
        vt: &mut Terminal,
        query: impl Into<String>,
        case_sensitive: bool,
    ) -> Result<Option<u64>, VtError> {
        self.0.set_query(query, case_sensitive);
        if !self.0.is_active() {
            vt.clear_search()?;
            return Ok(None);
        }
        let SearchResult { total, matches } = self.run(vt)?;
        Ok(self.0.found(matches, total))
    }

    /// Whether new output can change the matches.
    #[must_use]
    pub(crate) fn is_active(&self) -> bool {
        self.0.is_active()
    }

    /// Runs the search again after new output. The active match and the viewport stay.
    pub(crate) fn refresh(&mut self, vt: &mut Terminal) -> Result<(), VtError> {
        if self.0.is_active() {
            let SearchResult { total, matches } = self.run(vt)?;
            self.0.refreshed(matches, total);
        }
        Ok(())
    }

    /// Advances to the next match (wrapping around) and returns its absolute row for scroll-to-match.
    pub(crate) fn next_match(&mut self) -> Option<u64> {
        self.0.next_match()
    }

    /// Moves to the previous match (wrapping around) and returns its absolute row for scroll-to-match.
    pub(crate) fn prev_match(&mut self) -> Option<u64> {
        self.0.prev_match()
    }

    /// Projects matches visible inside `[viewport_top_abs_row, viewport_top_abs_row + viewport_rows)`
    /// along with the projected active match index.
    #[must_use]
    pub(crate) fn viewport_matches(
        &self,
        viewport_top_abs_row: u64,
        viewport_rows: u16,
        cols: u16,
    ) -> (Vec<ViewportMatchSpan>, Option<usize>) {
        self.0
            .viewport_matches(viewport_top_abs_row, viewport_rows, cols)
    }

    /// Returns the plain view-model snapshot for TSX search bar rendering.
    #[must_use]
    pub(crate) fn snapshot(&self) -> TerminalSearchSnapshot {
        self.0.snapshot()
    }

    fn run(&self, vt: &mut Terminal) -> Result<SearchResult, VtError> {
        vt.search_with_limit(self.0.query(), self.0.case_sensitive(), MAX_LOADED_MATCHES)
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
