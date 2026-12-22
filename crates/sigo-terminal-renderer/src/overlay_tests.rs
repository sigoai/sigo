// Interactive overlay layer: scene draws selection, link underline, scrollbar, cursor blink, preedit,
// and scrollback history by layer. Expected values follow CanvasRenderer (ghostty-web 0.4.0
// renderCellBackground / renderCellText / renderScrollbar / renderCursor) and terminal-view's
// preedit overlay rather than recomputing from the implementation.
use super::*;
use crate::atlas::{Atlas, Bitmap, GlyphStyle, Rasterizer};
use crate::color::{Rgb, Theme};
use crate::font::FontStack;
use crate::grid::{Grid, attrs};
use crate::scene::{CURSOR_INSTANCES, CursorLook, Inputs, Instance, Metrics, Scene, flags, pack};
use crate::test_screen::{DEFAULT, Screen};

struct Solid;

impl Rasterizer for Solid {
    fn rasterize(&mut self, _: &str, _: GlyphStyle, width: u16, height: u16) -> Option<Bitmap> {
        Some(Bitmap {
            width,
            height,
            left: 0,
            top: 0,
            color: false,
            foreground: None,
            data: vec![255; usize::from(width) * usize::from(height)],
        })
    }
}

fn theme() -> Theme {
    Theme {
        foreground: Rgb(0xf0, 0xf0, 0xf0),
        background: Rgb(0x10, 0x10, 0x10),
        cursor: Rgb(0xaa, 0xbb, 0xcc),
        ..Theme::default()
    }
}

const METRICS: Metrics = Metrics {
    cell_width: 10.0,
    cell_height: 20.0,
    baseline: 15.0,
    dpr: 1.0,
};

/// 3 cols x 2 rows: row 0 is "abc", row 1 is empty; cursor at (1, 1).
fn grid() -> Grid {
    let mut grid = Grid::new(1, 1);
    let screen = Screen::new(3, 2)
        .cursor((1, 1, 0b011), 0)
        .line(0, &[(0, DEFAULT, DEFAULT, &[(1, "a"), (1, "b"), (1, "c")])])
        .line(1, &[(0, DEFAULT, DEFAULT, &[(1, ""), (1, ""), (1, "")])]);
    screen.apply(&mut grid);
    grid
}

fn render(grid: &mut Grid, overlay: &Overlay) -> Scene {
    let mut scene = Scene::default();
    let mut atlas = Atlas::new(256, 1024);
    let mut fonts = FontStack::new();
    let theme = theme();
    scene.update(
        grid,
        &mut Inputs {
            theme: &theme,
            metrics: METRICS,
            cursor: CursorLook::default(),
            atlas: &mut atlas,
            fonts: &mut fonts,
            rasterizer: &mut Solid,
            overlay,
        },
    );
    scene
}

/// Non-empty overlay instances at the end of the scene (flags != 0).
fn layer(scene: &Scene) -> Vec<Instance> {
    let cells = 3 * 2 + CURSOR_INSTANCES;
    scene.instances()[cells..]
        .iter()
        .copied()
        .filter(|instance| instance.flags != 0)
        .collect()
}

fn cursor(scene: &Scene) -> Vec<Instance> {
    scene.instances()[6..6 + CURSOR_INSTANCES]
        .iter()
        .copied()
        .filter(|instance| instance.flags != 0)
        .collect()
}

#[test]
fn selected_cells_use_the_selection_colors() {
    let mut grid = grid();
    // Cross-row selection: from row 0 col 1 to row 1 col 0.
    let overlay = Overlay {
        selection_colors: SelectionColors {
            background: Rgb(0xd4, 0xd4, 0xd4),
            foreground: Rgb(0x1e, 0x1e, 0x1e),
        },
        selection: Some(Span {
            start_row: 0,
            start_col: 1,
            end_row: 1,
            end_col: 0,
            rectangle: false,
        }),
        ..Overlay::default()
    };
    let scene = render(&mut grid, &overlay);
    let cells = scene.instances();
    assert_eq!(cells[0].bg, pack(Rgb(0x10, 0x10, 0x10), 255));
    assert_eq!(cells[1].bg, pack(Rgb(0xd4, 0xd4, 0xd4), 255));
    assert_eq!(cells[1].fg, pack(Rgb(0x1e, 0x1e, 0x1e), 255));
    assert_eq!(cells[2].bg, pack(Rgb(0xd4, 0xd4, 0xd4), 255));
    assert_eq!(cells[3].bg, pack(Rgb(0xd4, 0xd4, 0xd4), 255));
    assert_eq!(cells[4].bg, pack(Rgb(0x10, 0x10, 0x10), 255));
}

#[test]
fn hovered_link_is_underlined_in_the_link_color() {
    let mut grid = grid();
    let overlay = Overlay {
        link: Some(LinkSpan {
            row: 0,
            start_col: 1,
            end_col: 2,
        }),
        ..Overlay::default()
    };
    let scene = render(&mut grid, &overlay);
    // 1px line 2px below the baseline in CanvasRenderer's #4A90E2, covering cols 1-2.
    assert_eq!(
        layer(&scene),
        [Instance {
            rect: [10.0, 16.5, 20.0, 1.0],
            fg: pack(Rgb(0x4a, 0x90, 0xe2), 255),
            bg: pack(Rgb(0x4a, 0x90, 0xe2), 255),
            flags: flags::SOLID,
            pad: 0,
        }]
    );
}

#[test]
fn scrollbar_erases_a_strip_then_draws_a_capsule_thumb() {
    let mut grid = grid();
    let overlay = Overlay {
        scrollbar: Some(Scrollbar {
            left: 18.0,
            track_top: 4.0,
            track_height: 32.0,
            thumb_top: 10.0,
            thumb_height: 20.0,
            opacity: 1.0,
            scrolled: false,
        }),
        ..Overlay::default()
    };
    let scene = render(&mut grid, &overlay);
    let rects: Vec<_> = layer(&scene).iter().map(|instance| instance.rect).collect();
    // Erase strip: 2px either side of the 6px bar, full height; no track; the thumb is the bar's width.
    assert_eq!(rects, [[16.0, 0.0, 10.0, 40.0], [18.0, 10.0, 6.0, 20.0]]);
    let colors: Vec<_> = layer(&scene).iter().map(|instance| instance.fg).collect();
    // Over #101010 (16), composite rgba(128,128,128,0.3): 16*0.7 + 128*0.3 = 49.6 -> 0x32.
    assert_eq!(
        colors,
        [
            pack(Rgb(0x10, 0x10, 0x10), 255),
            pack(Rgb(0x32, 0x32, 0x32), 255)
        ]
    );
    // The thumb is a capsule antialiased over the pane background.
    let thumb = layer(&scene)[1];
    assert_eq!(thumb.flags, flags::PINNED | flags::CAPSULE);
    assert_eq!(thumb.bg, pack(Rgb(0x10, 0x10, 0x10), 255));
}

#[test]
fn hidden_scrollbar_draws_nothing() {
    let mut grid = grid();
    let overlay = Overlay {
        scrollbar: Some(Scrollbar {
            left: 18.0,
            track_top: 4.0,
            track_height: 32.0,
            thumb_top: 10.0,
            thumb_height: 20.0,
            opacity: 0.0,
            scrolled: false,
        }),
        ..Overlay::default()
    };
    assert_eq!(layer(&render(&mut grid, &overlay)), Vec::<Instance>::new());
}

#[test]
fn blink_off_hides_only_the_cursor() {
    let mut grid = grid();
    let shown = render(&mut grid, &Overlay::default());
    assert_eq!(cursor(&shown).len(), 1);
    let mut grid = self::grid();
    let overlay = Overlay {
        cursor_on: false,
        ..Overlay::default()
    };
    let hidden = render(&mut grid, &overlay);
    assert_eq!(cursor(&hidden), Vec::<Instance>::new());
    assert_eq!(hidden.instances()[..6], shown.instances()[..6]);
}

#[test]
fn history_rows_push_the_screen_down_and_hide_the_cursor() {
    let mut grid = grid();
    let mut overlay = Overlay::default();
    // One history row "xy" + trailing blank cell: red text, inverse.
    let meta = |width: u32, chars: u32| u32::from(attrs::INVERSE) | width << 8 | chars << 16;
    overlay
        .set_history(
            &mut grid,
            1,
            3,
            &[
                0x00ff_0000,
                0x0000_0000,
                meta(1, 1),
                0x00ff_0000,
                0x0000_0000,
                meta(1, 1),
                0x00ff_0000,
                0x0000_0000,
                meta(1, 0),
            ],
            "xy",
        )
        .unwrap();
    let scene = render(&mut grid, &overlay);
    let cells = scene.instances();
    // Viewport row 0 is history: after inverse, background is red and text shows through.
    assert_eq!(cells[0].bg, pack(Rgb(0xff, 0, 0), 255));
    // Screen row 0 shifts down to viewport row 1; screen row 1 is pushed out of viewport. Glyphs
    // follow rows: viewport row 0 has history x, y; row 1 has screen a, b, c.
    assert_eq!(cells[3].rect[1], 20.0);
    let rows_of_glyphs: Vec<bool> = scene
        .glyphs()
        .iter()
        .map(|glyph| glyph.rect[1] >= 20.0)
        .collect();
    assert_eq!(rows_of_glyphs, [false, false, true, true, true]);
    assert_eq!(cursor(&scene), Vec::<Instance>::new());
}

#[test]
fn bad_history_payloads_are_rejected() {
    let mut grid = grid();
    let mut overlay = Overlay::default();
    // Non-zero rows with zero cols is invalid.
    assert!(overlay.set_history(&mut grid, 1, 0, &[], "").is_err());
    // Cell count does not match rows * cols.
    assert!(
        overlay
            .set_history(&mut grid, 1, 3, &[0, 0, 1 << 8], "")
            .is_err()
    );
    // Text is shorter than the sum of declared char counts.
    assert!(
        overlay
            .set_history(
                &mut grid,
                1,
                3,
                &[0, 0, 1 << 8 | 1 << 16, 0, 0, 1 << 8, 0, 0, 1 << 8],
                ""
            )
            .is_err()
    );
    // Width exceeds 2.
    assert!(
        overlay
            .set_history(
                &mut grid,
                1,
                3,
                &[0, 0, 3 << 8, 0, 0, 1 << 8, 0, 0, 1 << 8],
                ""
            )
            .is_err()
    );
    assert_eq!(overlay.history_rows(), 0);
}

#[test]
fn mismatched_history_dimensions_are_accepted_and_self_heal_when_grid_resizes() {
    // Grid starts at 4x1 while overlay carries 2 rows of 3-col history (simulating a resize race).
    let mut grid = Grid::new(4, 1);
    let mut overlay = Overlay::default();
    let (words, text) = history(&["pq", "xy"]);
    overlay.set_history(&mut grid, 2, 3, &words, &text).unwrap();
    // While cols mismatch, history rows render blank without error.
    assert!(overlay.row(&grid, 0).is_none());
    // Once grid resizes to 3x2, both packed history rows render immediately without another push.
    grid.reshape(3, 2);
    assert_eq!(overlay.viewport_text(&grid), "pq\nxy");
}

#[test]
fn preedit_cells_cover_the_cursor_cells_with_text_underline_and_selection() {
    let mut grid = grid();
    let mut overlay = Overlay::default();
    // The 2-cell CJK character takes 2 cols starting at cursor (1, 1); IME-selected "a" wraps past the bottom row and is not drawn (out-of-bounds rows are dropped).
    overlay
        .set_preedit(
            &mut grid,
            &[1, 1, 2 | 1 << 16, 0, 2, 1 | 1 << 8 | 1 << 16],
            "中a",
        )
        .unwrap();
    let scene = render(&mut grid, &overlay);
    let layer = layer(&scene);
    // First cell: terminal background, foreground text, 2px foreground underline at bottom.
    assert_eq!(layer[0].rect, [10.0, 20.0, 20.0, 20.0]);
    assert_eq!(layer[0].flags, flags::SOLID);
    assert_eq!(layer[0].fg, pack(Rgb(0x10, 0x10, 0x10), 255));
    // Glyphs draw over the overlay layer (separate glyph instance group since SIGO-184), foreground color, aligned to cell top-left.
    let glyphs = scene.overlay_glyphs();
    assert_eq!(glyphs.len(), 1);
    assert_eq!(glyphs[0].rect[..2], [10.0, 20.0]);
    assert_eq!(glyphs[0].color, pack(Rgb(0xf0, 0xf0, 0xf0), 255));
    assert_eq!(layer[1].rect, [10.0, 38.0, 20.0, 2.0]);
    assert_eq!(layer[1].fg, pack(Rgb(0xf0, 0xf0, 0xf0), 255));
    assert_eq!(layer.len(), 2);

    // Selected clause uses inverted colors: foreground background, background color for text and underline.
    let mut grid = self::grid();
    overlay
        .set_preedit(&mut grid, &[0, 0, 1 | 1 << 8 | 1 << 16], "a")
        .unwrap();
    let scene = render(&mut grid, &overlay);
    let layer = self::layer(&scene);
    assert_eq!(
        layer[0].fg,
        pack(Rgb(0xf0, 0xf0, 0xf0), 255),
        "字格底是前景色"
    );
    assert_eq!(
        scene.overlay_glyphs()[0].color,
        pack(Rgb(0x10, 0x10, 0x10), 255)
    );
    assert_eq!(layer[1].fg, pack(Rgb(0x10, 0x10, 0x10), 255));
}

#[test]
fn layer_capacity_grows_without_disturbing_the_cells() {
    let mut grid = grid();
    let mut overlay = Overlay::default();
    let words: Vec<u32> = (0..40).flat_map(|_| [0, 0, 1 | 1 << 16]).collect();
    overlay
        .set_preedit(&mut grid, &words, &"a".repeat(40))
        .unwrap();
    let scene = render(&mut grid, &overlay);
    assert_eq!(layer(&scene).len(), 80);
    assert_eq!(scene.overlay_glyphs().len(), 40);
    assert_eq!(scene.glyphs().len(), 3, "屏幕字形不受图层扩容影响");
}

#[test]
fn viewport_text_reads_history_on_top_then_screen() {
    // Scrolled back 1 row: viewport = history "xy" + screen row 0 "abc" (screen row 1 pushed out); at bottom, it is screen text.
    let mut grid = grid();
    let mut overlay = Overlay::default();
    assert_eq!(overlay.viewport_text(&grid), "abc");
    let meta = |chars: u32| 1 << 8 | chars << 16;
    overlay
        .set_history(
            &mut grid,
            1,
            3,
            &[0, 0, meta(1), 0, 0, meta(1), 0, 0, meta(0)],
            "xy",
        )
        .unwrap();
    assert_eq!(overlay.viewport_text(&grid), "xy\nabc");
}

#[test]
fn predicted_echo_draws_text_with_a_thin_underline_and_moves_the_cursor() {
    // Cursor at (1, 1); predicted "x" lands on the cursor cell, moving the predicted cursor to (2, 1).
    let mut grid = grid();
    let mut overlay = Overlay::default();
    overlay
        .set_prediction(&mut grid, &[1, 1, 1 | 1 << 16], "x", Some((2, 1)))
        .unwrap();
    let scene = render(&mut grid, &overlay);
    let layer = layer(&scene);
    // Cell background uses terminal background (covering underlying cells and original cursor), with a 1px foreground thin line at bottom.
    assert_eq!(layer[0].rect, [10.0, 20.0, 10.0, 20.0]);
    assert_eq!(layer[0].fg, pack(Rgb(0x10, 0x10, 0x10), 255));
    assert_eq!(layer[1].rect, [10.0, 39.0, 10.0, 1.0]);
    assert_eq!(layer[1].fg, pack(Rgb(0xf0, 0xf0, 0xf0), 255));
    assert_eq!(layer.len(), 2);
    let glyphs = scene.overlay_glyphs();
    assert_eq!(glyphs.len(), 1);
    // Glyph lands inside the predicted cell (font stack aligns glyphs to baseline; vertically only check it stays within the row).
    assert_eq!(glyphs[0].rect[0], 10.0);
    assert!((20.0..40.0).contains(&glyphs[0].rect[1]));
    assert_eq!(glyphs[0].color, pack(Rgb(0xf0, 0xf0, 0xf0), 255));
    // Cursor draws at the predicted cursor (solid block, hollow box when unfocused; check only top-left here).
    let cursor = cursor(&scene);
    assert_ne!(cursor, Vec::<Instance>::new());
    assert_eq!(cursor[0].rect[..2], [20.0, 20.0]);
    // Rendered viewport text includes predicted characters.
    assert_eq!(overlay.viewport_text(&grid), "abc\n x");
}

#[test]
fn predicted_echo_is_not_drawn_while_reading_history_and_clears() {
    let mut grid = grid();
    let mut overlay = Overlay::default();
    overlay
        .set_prediction(&mut grid, &[1, 1, 1 | 1 << 16], "x", Some((2, 1)))
        .unwrap();
    let meta = |chars: u32| 1 << 8 | chars << 16;
    overlay
        .set_history(
            &mut grid,
            1,
            3,
            &[0, 0, meta(1), 0, 0, meta(1), 0, 0, meta(0)],
            "xy",
        )
        .unwrap();
    let scene = render(&mut grid, &overlay);
    assert_eq!(layer(&scene), Vec::<Instance>::new());
    assert_eq!(scene.overlay_glyphs(), []);

    let mut grid = self::grid();
    overlay.set_prediction(&mut grid, &[], "", None).unwrap();
    overlay.set_history(&mut grid, 0, 0, &[], "").unwrap();
    let scene = render(&mut grid, &overlay);
    assert_eq!(layer(&scene), Vec::<Instance>::new());
    assert_eq!(
        cursor(&scene)[0].rect[..2],
        [10.0, 20.0],
        "光标回到网格光标"
    );
}

#[test]
fn bad_prediction_payloads_are_rejected() {
    let mut grid = grid();
    let mut overlay = Overlay::default();
    assert!(
        overlay
            .set_prediction(&mut grid, &[0, 0], "x", None)
            .is_err()
    );
    assert!(
        overlay
            .set_prediction(&mut grid, &[0, 0, 1 | 2 << 16], "x", None)
            .is_err()
    );
    assert!(
        overlay
            .set_prediction(&mut grid, &[0, 0, 1 | 1 << 16], "xy", None)
            .is_err()
    );
}

// -- SIGO-192: sub-row smooth scrolling, rectangular selection, search highlights --

/// One history row: one char in each of the first two cells, red foreground (default background).
fn history_line(text: &str) -> (Vec<u32>, String) {
    let meta = |chars: u32| 1 << 8 | chars << 16;
    let mut words = Vec::new();
    for c in text.chars().take(3) {
        let _ = c;
        words.extend([0x00ff_0000, 0, meta(1)]);
    }
    for _ in text.chars().count()..3 {
        words.extend([0x00ff_0000, 0, meta(0)]);
    }
    (words, text.chars().take(3).collect())
}

fn history(lines: &[&str]) -> (Vec<u32>, String) {
    let mut words = Vec::new();
    let mut text = String::new();
    for line in lines {
        let (w, t) = history_line(line);
        words.extend(w);
        text.push_str(&t);
    }
    (words, text)
}

#[test]
fn partial_row_scroll_draws_the_row_above_and_reports_the_shift() {
    let mut grid = grid();
    let mut overlay = Overlay::default();
    // Scrolled back 1 row plus 5px up: pushes an extra row above ("pq"), viewport row 0 is history "xy", row 1 is screen row 0.
    let (words, text) = history(&["pq", "xy"]);
    overlay.set_history(&mut grid, 2, 3, &words, &text).unwrap();
    overlay.set_scroll(5.0, METRICS.cell_height);
    let scene = render(&mut grid, &overlay);
    assert_eq!(overlay.scroll(), 5.0);
    let cells = scene.instances();
    assert_eq!(cells[0].rect[1], 0.0);
    assert_eq!(cells[3].rect[1], 20.0);
    // Viewport row 1 is screen "abc", row 0 is history "xy" (3 glyphs, excluding the row above row 0).
    assert_eq!(overlay.viewport_text(&grid), "xy\nabc");
    // The row above is drawn one cell above the viewport (exposing its bottom 5px after shifting down 5px).
    let above = &cells[scene.above_range()];
    assert_eq!(above.len(), 3);
    #[expect(
        clippy::float_cmp,
        reason = "row offsets are whole pixel multiples of the 20 px cell, exact in f32"
    )]
    let above_at_row_offset = above
        .iter()
        .all(|cell| cell.rect[1] == -20.0 && cell.rect[3] == 20.0);
    assert!(above_at_row_offset);
    let above_glyphs = scene
        .glyphs()
        .iter()
        .filter(|glyph| glyph.rect[1] < 0.0)
        .count();
    assert_eq!(above_glyphs, 2);
    assert_eq!(cursor(&scene), Vec::<Instance>::new());
}

#[test]
fn partial_row_scroll_at_the_bottom_keeps_the_screen_in_place() {
    let mut grid = grid();
    let mut overlay = Overlay::default();
    // Just scrolled up 8px from the bottom: only pushes the row above; both screen rows stay in place.
    let (words, text) = history(&["pq"]);
    overlay.set_history(&mut grid, 1, 3, &words, &text).unwrap();
    overlay.set_scroll(8.0, METRICS.cell_height);
    let scene = render(&mut grid, &overlay);
    assert_eq!(overlay.viewport_text(&grid), "abc");
    assert_eq!(scene.instances()[0].rect[1], 0.0);
    assert!(scene.glyphs().iter().any(|glyph| glyph.rect[1] < 0.0));
    assert_eq!(cursor(&scene), Vec::<Instance>::new());
}

#[test]
fn scroll_is_clamped_below_one_row_and_dropped_without_history() {
    let mut grid = grid();
    let mut overlay = Overlay::default();
    overlay.set_scroll(25.0, METRICS.cell_height);
    // No row above to draw: does not scroll.
    assert_eq!(overlay.scroll(), 0.0);
    let (words, text) = history(&["pq"]);
    overlay.set_history(&mut grid, 1, 3, &words, &text).unwrap();
    overlay.set_scroll(25.0, METRICS.cell_height);
    assert!(overlay.scroll() < METRICS.cell_height);
    overlay.set_scroll(-3.0, METRICS.cell_height);
    assert_eq!(overlay.scroll(), 0.0);
}

#[test]
fn scrollbar_stays_put_while_the_content_shifts() {
    let mut grid = grid();
    let overlay = Overlay {
        scrollbar: Some(Scrollbar {
            left: 18.0,
            track_top: 4.0,
            track_height: 32.0,
            thumb_top: 10.0,
            thumb_height: 20.0,
            opacity: 1.0,
            scrolled: true,
        }),
        ..Overlay::default()
    };
    let scene = render(&mut grid, &overlay);
    assert!(
        layer(&scene)
            .iter()
            .all(|instance| instance.flags & flags::PINNED != 0)
    );
}

#[test]
fn rectangle_selection_highlights_the_same_columns_on_every_row() {
    let mut grid = grid();
    let overlay = Overlay {
        selection: Some(Span {
            start_row: 0,
            start_col: 1,
            end_row: 1,
            end_col: 1,
            rectangle: true,
        }),
        ..Overlay::default()
    };
    let scene = render(&mut grid, &overlay);
    let cells = scene.instances();
    let selected = pack(SelectionColors::default().background, 255);
    let picked: Vec<bool> = cells[..6].iter().map(|cell| cell.bg == selected).collect();
    assert_eq!(picked, [false, true, false, false, true, false]);
}

#[test]
fn search_matches_use_ghostty_highlight_colors_and_the_active_one_stands_out() {
    let mut grid = grid();
    let mut overlay = Overlay::default();
    // Two matches: row 0 col 0, row 0 col 2; the second is the active match.
    overlay
        .set_matches(&[0, 0, 0, 0, 0, 2, 0, 2], Some(1))
        .unwrap();
    let scene = render(&mut grid, &overlay);
    let cells = scene.instances();
    assert_eq!(cells[0].bg, pack(Rgb(0xff, 0xe0, 0x82), 255));
    assert_eq!(cells[0].fg, pack(Rgb(0, 0, 0), 255));
    assert_eq!(cells[1].bg, pack(Rgb(0x10, 0x10, 0x10), 255));
    assert_eq!(cells[2].bg, pack(Rgb(0xf2, 0xa5, 0x7e), 255));
    assert!(overlay.set_matches(&[0, 0, 0], None).is_err());
}
