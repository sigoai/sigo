use super::*;

/// Read one point from a coverage bitmap.
fn at(image: &[u8], width: u16, x: u16, y: u16) -> u8 {
    image[usize::from(y) * usize::from(width) + usize::from(x)]
}

fn draw_ok(c: char, width: u16, height: u16) -> Vec<u8> {
    let image = draw(c, width, height).unwrap_or_else(|| panic!("{c:?} 应按几何图形画"));
    assert_eq!(image.len(), usize::from(width) * usize::from(height));
    image
}

/// Number of inked pixels in a row.
fn row_ink(image: &[u8], width: u16, y: u16) -> usize {
    (0..width).filter(|x| at(image, width, *x, y) > 127).count()
}

fn column_ink(image: &[u8], width: u16, height: u16, x: u16) -> usize {
    (0..height)
        .filter(|y| at(image, width, x, *y) > 127)
        .count()
}

#[test]
fn ordinary_text_is_not_a_sprite() {
    assert!(!is_sprite('a'));
    assert!(!is_sprite('中'));
    assert!(draw('a', 8, 16).is_none());
}

#[test]
fn light_horizontal_line_spans_the_whole_cell_so_neighbours_join() {
    let image = draw_ok('─', 9, 18);
    let inked: Vec<u16> = (0..18).filter(|y| row_ink(&image, 9, *y) > 0).collect();
    // 1px line is centered and spans the full row from left edge to right edge.
    assert_eq!(inked, [8]);
    assert_eq!(row_ink(&image, 9, 8), 9);
}

#[test]
fn vertical_line_reaches_top_and_bottom_edges() {
    let image = draw_ok('│', 9, 18);
    let inked: Vec<u16> = (0..9)
        .filter(|x| column_ink(&image, 9, 18, *x) > 0)
        .collect();
    assert_eq!(inked, [4]);
    assert_eq!(column_ink(&image, 9, 18, 4), 18);
}

#[test]
fn heavy_lines_are_thicker_than_light_ones_and_scale_with_the_cell() {
    let light = draw_ok('─', 18, 36);
    let heavy = draw_ok('━', 18, 36);
    let rows = |image: &[u8]| (0..36).filter(|y| row_ink(image, 18, *y) > 0).count();
    assert_eq!(rows(&light), 2, "2x DPR 下细线 2px");
    assert_eq!(rows(&heavy), 4);
}

#[test]
fn cross_fills_the_centre_and_all_four_edges() {
    let image = draw_ok('┼', 9, 18);
    assert!(at(&image, 9, 0, 8) > 127);
    assert!(at(&image, 9, 8, 8) > 127);
    assert!(at(&image, 9, 4, 0) > 127);
    assert!(at(&image, 9, 4, 17) > 127);
    assert_eq!(at(&image, 9, 0, 0), 0);
}

#[test]
fn corner_only_reaches_the_edges_it_names() {
    let image = draw_ok('┌', 9, 18);
    // Strokes on the right and bottom edges; none on the left or top.
    assert!(at(&image, 9, 8, 8) > 127);
    assert!(at(&image, 9, 4, 17) > 127);
    assert_eq!(at(&image, 9, 0, 8), 0);
    assert_eq!(at(&image, 9, 4, 0), 0);
}

#[test]
fn double_horizontal_line_is_two_separate_strokes() {
    let image = draw_ok('═', 9, 18);
    let inked: Vec<u16> = (0..18).filter(|y| row_ink(&image, 9, *y) > 0).collect();
    assert_eq!(inked.len(), 2, "两条 1px 的线：{inked:?}");
    assert!(inked[1] - inked[0] >= 2, "两条线之间有空隙：{inked:?}");
    assert!(inked.iter().all(|y| row_ink(&image, 9, *y) == 9));
}

#[test]
fn double_corner_keeps_the_outer_stroke_continuous() {
    let image = draw_ok('╔', 18, 36);
    // Outer stroke: from right edge along top to left, then down to bottom; inner stroke sits inside with a gap between.
    let outer_row = (0..36).find(|y| row_ink(&image, 18, *y) > 0).unwrap();
    let outer_col = (0..18)
        .find(|x| column_ink(&image, 18, 36, *x) > 0)
        .unwrap();
    assert!(at(&image, 18, 17, outer_row) > 127);
    assert!(at(&image, 18, outer_col, 35) > 127);
    assert!(at(&image, 18, outer_col, outer_row) > 127);
    // Immediately inside the outer stroke is a gap.
    assert_eq!(at(&image, 18, 17, outer_row + 2), 0);
    assert_eq!(at(&image, 18, outer_col + 2, 35), 0);
}

#[test]
fn half_blocks_tile_the_cell_without_overlap_or_gap() {
    for (width, height) in [(9, 17), (8, 16), (17, 35)] {
        let upper = draw_ok('▀', width, height);
        let lower = draw_ok('▄', width, height);
        for y in 0..height {
            for x in 0..width {
                let sum = u16::from(at(&upper, width, x, y)) + u16::from(at(&lower, width, x, y));
                assert_eq!(sum, 255, "({x},{y}) 在 {width}×{height}");
            }
        }
    }
    assert!(draw_ok('█', 9, 17).iter().all(|alpha| *alpha == 255));
}

#[test]
fn eighth_blocks_grow_from_their_edge() {
    let one = draw_ok('▁', 8, 16);
    assert_eq!(
        (0..16)
            .filter(|y| row_ink(&one, 8, *y) == 8)
            .collect::<Vec<_>>(),
        [14, 15]
    );
    let left = draw_ok('▏', 8, 16);
    assert_eq!(
        (0..8)
            .filter(|x| column_ink(&left, 8, 16, *x) == 16)
            .collect::<Vec<_>>(),
        [0]
    );
}

#[test]
fn shades_are_uniform_partial_coverage() {
    let light = draw_ok('░', 8, 16);
    let medium = draw_ok('▒', 8, 16);
    let dark = draw_ok('▓', 8, 16);
    let mean = |image: &[u8]| image.iter().map(|alpha| u32::from(*alpha)).sum::<u32>() / 128;
    assert!((60..=68).contains(&mean(&light)), "{}", mean(&light));
    assert!((124..=132).contains(&mean(&medium)));
    assert!((187..=195).contains(&mean(&dark)));
}

#[test]
fn quadrants_cover_their_corners() {
    let image = draw_ok('▚', 8, 16);
    assert_eq!(at(&image, 8, 0, 0), 255);
    assert_eq!(at(&image, 8, 7, 15), 255);
    assert_eq!(at(&image, 8, 7, 0), 0);
    assert_eq!(at(&image, 8, 0, 15), 0);
}

#[test]
fn powerline_arrow_is_a_solid_triangle_pointing_right() {
    let image = draw_ok('\u{e0b0}', 10, 20);
    // Entire left column is inked (with anti-aliasing on top/bottom diagonal ends), middle is full coverage, and tip is at middle-right.
    assert!((0..20).all(|y| at(&image, 10, 0, y) > 0));
    assert!((3..17).all(|y| at(&image, 10, 0, y) == 255));
    assert!(at(&image, 10, 9, 9) > 0 || at(&image, 10, 9, 10) > 0);
    assert_eq!(at(&image, 10, 9, 0), 0);
    assert_eq!(at(&image, 10, 9, 19), 0);
    // Vertically symmetric.
    for y in 0..10 {
        for x in 0..10 {
            let top = i16::from(at(&image, 10, x, y));
            let bottom = i16::from(at(&image, 10, x, 19 - y));
            assert!((top - bottom).abs() <= 1, "({x},{y})");
        }
    }
    let left = draw_ok('\u{e0b2}', 10, 20);
    assert!((3..17).all(|y| at(&left, 10, 9, y) == 255));
    assert_eq!(at(&left, 10, 0, 0), 0);
}

#[test]
fn powerline_thin_chevron_leaves_the_inside_empty() {
    let image = draw_ok('\u{e0b1}', 10, 20);
    assert_eq!(at(&image, 10, 1, 10), 0, "细箭头里面是空的");
    assert!(at(&image, 10, 0, 0) > 0);
}

#[test]
fn rounded_corner_curves_between_its_two_edges() {
    let image = draw_ok('╭', 18, 36);
    // Connects middle-right to middle-bottom; top-left corner is empty.
    assert!(row_ink(&image, 18, 17) > 0 || row_ink(&image, 18, 18) > 0);
    assert!(at(&image, 18, 17, 17) > 0 || at(&image, 18, 17, 18) > 0);
    assert!(at(&image, 18, 8, 35) > 0 || at(&image, 18, 9, 35) > 0);
    assert_eq!(at(&image, 18, 0, 0), 0);
    assert_eq!(at(&image, 18, 0, 17), 0);
}

#[test]
fn braille_draws_one_dot_per_set_bit() {
    let empty = draw_ok('\u{2800}', 10, 20);
    assert!(empty.iter().all(|alpha| *alpha == 0));
    let first = draw_ok('\u{2801}', 10, 20); // Dot 1: upper-left
    let ink: Vec<(u16, u16)> = (0..20)
        .flat_map(|y| (0..10).map(move |x| (x, y)))
        .filter(|(x, y)| at(&first, 10, *x, *y) > 127)
        .collect();
    assert_ne!(ink, Vec::<(u16, u16)>::new());
    assert!(ink.iter().all(|(x, y)| *x < 5 && *y < 5), "{ink:?}");
    let full = draw_ok('\u{28ff}', 10, 20);
    let quarters = [(0, 0), (5, 0), (0, 15), (5, 15)];
    for (x0, y0) in quarters {
        let any = (y0..y0 + 5).any(|y| (x0..x0 + 5).any(|x| at(&full, 10, x, y) > 127));
        assert!(any, "({x0},{y0}) 那一块应有点");
    }
}
