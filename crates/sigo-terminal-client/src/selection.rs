//! Selected text of a Desktop pane: the shared rules of `sigo-terminal-input` over native history and
//! screen rows (SIGO-1068, NT-02, DP-092, DP-093).

pub use sigo_terminal_input::selection::{AbsCellPos, SelectionMode, ViewportSelectionSpan};
use sigo_terminal_input::selection::{RowBlock, TextRow, TextRows, selection_text};
pub(crate) use sigo_terminal_input::selection::{SelectionRange, SelectionState};
use sigo_vt::{ScrollViewport, Terminal};

/// Reads rows a screenful at a time and keeps the last one: neighbours are asked for next.
pub(crate) struct VtRows<'a> {
    vt: &'a mut Terminal,
    kept: RowBlock,
}

impl<'a> VtRows<'a> {
    pub(crate) fn new(vt: &'a mut Terminal) -> Self {
        Self {
            vt,
            kept: RowBlock::default(),
        }
    }

    fn load(&mut self, abs_row: u64) {
        let scrollbar = self.vt.scrollbar();
        let history = scrollbar.total.saturating_sub(scrollbar.len);
        self.kept.rows.clear();
        if abs_row >= history {
            self.kept.first = history;
            self.load_screen(scrollbar.is_at_bottom(), scrollbar.offset);
            return;
        }
        self.kept.first = abs_row - abs_row % scrollbar.len.max(1);
        let count = u32::try_from(scrollbar.len.min(history - self.kept.first)).unwrap_or(u32::MAX);
        let chunk = u32::try_from(self.kept.first)
            .ok()
            .and_then(|first| self.vt.read_history(first, count).ok());
        if let Some(chunk) = chunk {
            self.kept
                .rows
                .extend((0..chunk.rows).filter_map(|row| chunk.row(row).map(TextRow::from)));
        }
    }

    /// The capture shows the viewport, so a viewport in history goes to the bottom for it and back.
    fn load_screen(&mut self, at_bottom: bool, offset: u64) {
        if !at_bottom {
            self.vt.scroll_viewport(ScrollViewport::Bottom);
        }
        if let Ok(state) = self.vt.capture(true) {
            self.kept
                .rows
                .extend((0..state.rows).filter_map(|row| state.row(row).map(TextRow::from)));
        }
        if !at_bottom {
            self.vt.scroll_viewport(ScrollViewport::Row(
                usize::try_from(offset).unwrap_or(usize::MAX),
            ));
        }
    }
}

impl TextRows for VtRows<'_> {
    fn row(&mut self, abs_row: u64) -> Option<TextRow> {
        if self.kept.get(abs_row).is_none() {
            self.load(abs_row);
        }
        self.kept.get(abs_row).cloned()
    }
}

/// Extracts UTF-8 text for `range` directly from `vt` (covering both scrollback history and live
/// viewport rows, joining soft-wrapped lines without artificial newlines).
pub(crate) fn extract_selection_text(vt: &mut Terminal, range: SelectionRange) -> String {
    let (start, end) = range.ordered();
    let mut source = VtRows::new(vt);
    let rows: Vec<TextRow> = (start.abs_row..=end.abs_row)
        .map_while(|abs_row| source.row(abs_row))
        .collect();
    selection_text(range, &rows)
}

#[cfg(test)]
mod tests {
    use sigo_terminal_input::selection::{line_span, word_bounds_in_row, word_span};
    use sigo_vt::{ScrollViewport, ScrollbackConfig};

    use super::*;

    #[test]
    fn extracts_multiline_reverse_cjk_wrapped_and_rectangular_selections() {
        let mut vt = Terminal::new(20, 4, ScrollbackConfig::default()).expect("terminal init");
        vt.feed("hello world\r\nsecond line\r\n中文ab\r\n".as_bytes());

        // Forward multiline drag: "world\nsecond".
        let multi = SelectionRange {
            anchor: AbsCellPos { abs_row: 0, col: 6 },
            focus: AbsCellPos { abs_row: 1, col: 5 },
            mode: SelectionMode::Char,
        };
        assert_eq!(extract_selection_text(&mut vt, multi), "world\nsecond");

        // Reverse drag produces identical text.
        let reverse = SelectionRange {
            anchor: AbsCellPos {
                abs_row: 0,
                col: 10,
            },
            focus: AbsCellPos { abs_row: 0, col: 6 },
            mode: SelectionMode::Char,
        };
        assert_eq!(extract_selection_text(&mut vt, reverse), "world");

        // CJK wide chars have no extra spaces between characters.
        let cjk = SelectionRange {
            anchor: AbsCellPos { abs_row: 2, col: 0 },
            focus: AbsCellPos { abs_row: 2, col: 5 },
            mode: SelectionMode::Char,
        };
        assert_eq!(extract_selection_text(&mut vt, cjk), "中文ab");

        // Rectangular selection extracts columns 0..=4 on rows 0..=1.
        let rect = SelectionRange {
            anchor: AbsCellPos { abs_row: 0, col: 0 },
            focus: AbsCellPos { abs_row: 1, col: 4 },
            mode: SelectionMode::Rectangle,
        };
        assert_eq!(extract_selection_text(&mut vt, rect), "hello\nsecon");
    }

    #[test]
    fn double_click_word_bounds_and_scrollback_selection_work() {
        let mut vt = Terminal::new(24, 4, ScrollbackConfig::default()).expect("terminal init");
        vt.feed(b"foo bar-baz qux\r\n");
        for i in 0..8 {
            vt.feed(format!("hist-{i}\r\n").as_bytes());
        }

        // Scroll to top (row 0 = "foo bar-baz qux") and verify word bounds + extraction.
        vt.scroll_viewport(ScrollViewport::Top);
        let cap = vt.capture(true).expect("capture top");
        let row0 = cap.row_cells_decoded(0);
        drop(cap);
        assert_eq!(word_bounds_in_row(&row0, 6), (4, 10));

        let word = SelectionRange {
            anchor: AbsCellPos { abs_row: 0, col: 4 },
            focus: AbsCellPos {
                abs_row: 0,
                col: 10,
            },
            mode: SelectionMode::Word,
        };
        assert_eq!(extract_selection_text(&mut vt, word), "bar-baz");
    }

    #[test]
    fn words_and_lines_continue_across_soft_wraps() {
        let mut vt = Terminal::new(8, 6, ScrollbackConfig::default()).expect("terminal init");
        // 8 columns: "run abcd" "efghijkl" "mn end", then a wide character that does not fit.
        vt.feed("run abcdefghijklmn end\r\n1234567中文\r\nlast".as_bytes());
        let at = |abs_row, col| AbsCellPos { abs_row, col };
        let mut rows = VtRows::new(&mut vt);
        let word = (at(0, 4), at(2, 1));
        for pos in [at(0, 5), at(1, 3), at(2, 0)] {
            assert_eq!(word_span(&mut rows, pos), word, "{pos:?}");
        }
        assert_eq!(word_span(&mut rows, at(0, 1)), (at(0, 0), at(0, 2)));
        assert_eq!(word_span(&mut rows, at(4, 0)), (at(4, 0), at(4, 3)));
        assert_eq!(line_span(&mut rows, 1, 7), (at(0, 0), at(2, 7)));
        assert_eq!(line_span(&mut rows, 5, 7), (at(5, 0), at(5, 7)));

        let text = |vt: &mut Terminal, (anchor, focus), mode| {
            extract_selection_text(
                vt,
                SelectionRange {
                    anchor,
                    focus,
                    mode,
                },
            )
        };
        assert_eq!(text(&mut vt, word, SelectionMode::Word), "abcdefghijklmn");
        let wide = (at(3, 0), at(4, 7));
        assert_eq!(text(&mut vt, wide, SelectionMode::Line), "1234567中文");
    }

    #[test]
    fn a_selection_longer_than_the_screen_keeps_all_of_its_history() {
        let mut vt = Terminal::new(20, 4, ScrollbackConfig::default()).expect("terminal init");
        let lines: Vec<String> = (0..40).map(|line| format!("line-{line:02}")).collect();
        vt.feed(lines.join("\r\n").as_bytes());
        vt.scroll_viewport(ScrollViewport::Row(5));
        let all = SelectionRange {
            anchor: AbsCellPos { abs_row: 0, col: 0 },
            focus: AbsCellPos {
                abs_row: 39,
                col: 19,
            },
            mode: SelectionMode::Char,
        };
        assert_eq!(extract_selection_text(&mut vt, all), lines.join("\n"));
        assert_eq!(vt.scrollbar().offset, 5);
    }
}
