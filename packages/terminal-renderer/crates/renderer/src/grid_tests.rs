// Grid dirty rows and text reading: inputs are hand-written in the @sigo/terminal-vt packed-cell format (test_screen.rs) and written to the grid via packed.rs.
use super::*;
use crate::test_screen::{DEFAULT, Screen};

#[test]
fn later_reads_mark_only_changed_rows_and_cursor_rows_dirty() {
    let mut grid = Grid::new(1, 1);
    Screen::new(2, 4)
        .cursor((0, 0, 0b011), 0)
        .line(0, &[(0, DEFAULT, DEFAULT, &[(1, "a"), (1, "b")])])
        .line(1, &[(0, DEFAULT, DEFAULT, &[(1, "c"), (1, "d")])])
        .line(2, &[(0, DEFAULT, DEFAULT, &[(1, ""), (1, "")])])
        .line(3, &[(0, DEFAULT, DEFAULT, &[(1, ""), (1, "")])])
        .apply(&mut grid);
    assert!(grid.needs_full());
    grid.clear_dirty();

    Screen::new(2, 4)
        .cursor((1, 3, 0b001), 0)
        .line(2, &[(0, DEFAULT, DEFAULT, &[(1, "x"), (1, "👍🏽")])])
        .apply(&mut grid);
    assert!(!grid.needs_full());
    // Row 2 has content changes; the cursor moved from row 0 to row 3, so both rows need redraw; row 1 is unchanged.
    assert_eq!(
        (0..4).map(|y| grid.is_dirty(y)).collect::<Vec<_>>(),
        [true, false, true, true]
    );
    assert_eq!(grid.text(grid.row(2)[1].text), TextRef::Cluster("👍🏽"));
    assert_eq!(grid.text(grid.row(1)[0].text), TextRef::Char('c'));
    assert_eq!(grid.cursor().shape, CursorShape::Bar);
}

#[test]
fn screen_text_reads_rows_like_terminal_read() {
    // Same format as `hc read`: trim trailing spaces per row, skip wide-character trailing cells, and drop trailing blank lines.
    let mut grid = Grid::new(1, 1);
    Screen::new(4, 4)
        .cursor((0, 0, 0b011), 0)
        .line(
            0,
            &[(0, DEFAULT, DEFAULT, &[(1, "a"), (1, ""), (1, "b"), (1, "")])],
        )
        .line(
            1,
            &[(
                0,
                DEFAULT,
                DEFAULT,
                &[(2, "中"), (0, ""), (1, "é"), (1, "")],
            )],
        )
        .apply(&mut grid);
    assert_eq!(grid.screen_text(), "a b\n中é");
}
