//! Geometric glyphs (SIGO-184): box drawing (U+2500-257F), block elements (U+2580-259F), Powerline separators (U+E0B0-E0BF), and
//! Braille (U+2800-28FF) are drawn directly as coverage at the cell's device-pixel size instead of using font glyphs. Font glyphs for these
//! use the font's own metrics and often miss the cell by 1-2px, breaking TUI borders; drawing to cell bounds guarantees adjacent cells join cleanly.
//!
//! Stroke width: light is max(1, round(cell_width / 8)) (~1px at 1x, ~2px at 2x), heavy is 2x; double is two light strokes separated by an equal-width gap.
//! Centered stroke positions are independent of underlines outside [`super`] and only guarantee that strokes of the same kind align across adjacent cells.

use crate::numeric::{clamp_to_index, f32_from_i32, saturating_i32};

/// Returns true if this character is drawn as a geometric sprite.
pub fn is_sprite(c: char) -> bool {
    matches!(c, '\u{2500}'..='\u{259f}' | '\u{2800}'..='\u{28ff}' | '\u{e0b0}'..='\u{e0bf}')
}

/// Draw a geometric glyph: returns row-major `width x height` coverage, or `None` if not a geometric glyph.
pub fn draw(c: char, width: u16, height: u16) -> Option<Vec<u8>> {
    if !is_sprite(c) || width == 0 || height == 0 {
        return None;
    }
    let mut canvas = Canvas::new(width, height);
    let code = u32::from(c);
    match code {
        0x2500..=0x257f => box_drawing(&mut canvas, code),
        0x2580..=0x259f => block(&mut canvas, code),
        0x2800..=0x28ff => braille(&mut canvas, u8::try_from(code - 0x2800).unwrap_or(u8::MAX)),
        _ => powerline(&mut canvas, code),
    }
    Some(canvas.data)
}

struct Canvas {
    width: i32,
    height: i32,
    data: Vec<u8>,
}

impl Canvas {
    fn new(width: u16, height: u16) -> Self {
        Self {
            width: i32::from(width),
            height: i32::from(height),
            data: vec![0; usize::from(width) * usize::from(height)],
        }
    }

    fn w(&self) -> f32 {
        f32_from_i32(self.width)
    }

    fn h(&self) -> f32 {
        f32_from_i32(self.height)
    }

    /// Light stroke width (device pixels).
    fn light(&self) -> i32 {
        saturating_i32((f32_from_i32(self.width) / 8.0).round()).max(1)
    }

    /// Set rectangle `[x0, x1) x [y0, y1)` to `alpha` (clipped to the canvas).
    fn set_rect(&mut self, x0: i32, y0: i32, x1: i32, y1: i32, alpha: u8) {
        let (x0, x1) = (x0.clamp(0, self.width), x1.clamp(0, self.width));
        let (y0, y1) = (y0.clamp(0, self.height), y1.clamp(0, self.height));
        for y in y0..y1 {
            let row = clamp_to_index(y * self.width);
            if let Some(span) = self
                .data
                .get_mut(row + clamp_to_index(x0)..row + clamp_to_index(x1))
            {
                span.fill(alpha);
            }
        }
    }

    fn fill_rect(&mut self, x0: i32, y0: i32, x1: i32, y1: i32) {
        self.set_rect(x0, y0, x1, y1, 255);
    }

    /// Fill by shape predicate: 4x4 supersampling per pixel for anti-aliased coverage, keeping the max with existing values.
    fn fill_shape(&mut self, inside: impl Fn(f32, f32) -> bool) {
        const SAMPLES: i32 = 4;
        for y in 0..self.height {
            for x in 0..self.width {
                let mut hits = 0u32;
                for sy in 0..SAMPLES {
                    for sx in 0..SAMPLES {
                        let px = f32_from_i32(x) + (f32_from_i32(sx) + 0.5) / f32_from_i32(SAMPLES);
                        let py = f32_from_i32(y) + (f32_from_i32(sy) + 0.5) / f32_from_i32(SAMPLES);
                        hits += u32::from(inside(px, py));
                    }
                }
                if hits == 0 {
                    continue;
                }
                let alpha = u8::try_from((hits * 255 + 8) / (SAMPLES * SAMPLES).unsigned_abs())
                    .unwrap_or(u8::MAX);
                if let Some(slot) = self.data.get_mut(clamp_to_index(y * self.width + x)) {
                    *slot = (*slot).max(alpha);
                }
            }
        }
    }
}

// ---------- Box drawing ----------

/// Stroke on one side: none, light, heavy, or double.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Line {
    None,
    Light,
    Heavy,
    Double,
}

use Line::{Double as D, Heavy as H, Light as L, None as N};

/// Four directions (up, right, down, left) for U+2500-254B, U+2550-256C, and U+2574-257F. Dashes, arcs, and diagonals are drawn separately.
fn box_lines(code: u32) -> Option<[Line; 4]> {
    const TABLE: [[Line; 4]; 0x80] = {
        let mut table = [[N, N, N, N]; 0x80];
        // up, right, down, left
        table[0x00] = [N, L, N, L];
        table[0x01] = [N, H, N, H];
        table[0x02] = [L, N, L, N];
        table[0x03] = [H, N, H, N];
        table[0x0c] = [N, L, L, N];
        table[0x0d] = [N, H, L, N];
        table[0x0e] = [N, L, H, N];
        table[0x0f] = [N, H, H, N];
        table[0x10] = [N, N, L, L];
        table[0x11] = [N, N, L, H];
        table[0x12] = [N, N, H, L];
        table[0x13] = [N, N, H, H];
        table[0x14] = [L, L, N, N];
        table[0x15] = [L, H, N, N];
        table[0x16] = [H, L, N, N];
        table[0x17] = [H, H, N, N];
        table[0x18] = [L, N, N, L];
        table[0x19] = [L, N, N, H];
        table[0x1a] = [H, N, N, L];
        table[0x1b] = [H, N, N, H];
        table[0x1c] = [L, L, L, N];
        table[0x1d] = [L, H, L, N];
        table[0x1e] = [H, L, L, N];
        table[0x1f] = [L, L, H, N];
        table[0x20] = [H, L, H, N];
        table[0x21] = [H, H, L, N];
        table[0x22] = [L, H, H, N];
        table[0x23] = [H, H, H, N];
        table[0x24] = [L, N, L, L];
        table[0x25] = [L, N, L, H];
        table[0x26] = [H, N, L, L];
        table[0x27] = [L, N, H, L];
        table[0x28] = [H, N, H, L];
        table[0x29] = [H, N, L, H];
        table[0x2a] = [L, N, H, H];
        table[0x2b] = [H, N, H, H];
        table[0x2c] = [N, L, L, L];
        table[0x2d] = [N, L, L, H];
        table[0x2e] = [N, H, L, L];
        table[0x2f] = [N, H, L, H];
        table[0x30] = [N, L, H, L];
        table[0x31] = [N, L, H, H];
        table[0x32] = [N, H, H, L];
        table[0x33] = [N, H, H, H];
        table[0x34] = [L, L, N, L];
        table[0x35] = [L, L, N, H];
        table[0x36] = [L, H, N, L];
        table[0x37] = [L, H, N, H];
        table[0x38] = [H, L, N, L];
        table[0x39] = [H, L, N, H];
        table[0x3a] = [H, H, N, L];
        table[0x3b] = [H, H, N, H];
        table[0x3c] = [L, L, L, L];
        table[0x3d] = [L, L, L, H];
        table[0x3e] = [L, H, L, L];
        table[0x3f] = [L, H, L, H];
        table[0x40] = [H, L, L, L];
        table[0x41] = [L, L, H, L];
        table[0x42] = [H, L, H, L];
        table[0x43] = [H, L, L, H];
        table[0x44] = [H, H, L, L];
        table[0x45] = [L, L, H, H];
        table[0x46] = [L, H, H, L];
        table[0x47] = [H, H, L, H];
        table[0x48] = [L, H, H, H];
        table[0x49] = [H, L, H, H];
        table[0x4a] = [H, H, H, L];
        table[0x4b] = [H, H, H, H];
        table[0x50] = [N, D, N, D];
        table[0x51] = [D, N, D, N];
        table[0x52] = [N, D, L, N];
        table[0x53] = [N, L, D, N];
        table[0x54] = [N, D, D, N];
        table[0x55] = [N, N, L, D];
        table[0x56] = [N, N, D, L];
        table[0x57] = [N, N, D, D];
        table[0x58] = [L, D, N, N];
        table[0x59] = [D, L, N, N];
        table[0x5a] = [D, D, N, N];
        table[0x5b] = [L, N, N, D];
        table[0x5c] = [D, N, N, L];
        table[0x5d] = [D, N, N, D];
        table[0x5e] = [L, D, L, N];
        table[0x5f] = [D, L, D, N];
        table[0x60] = [D, D, D, N];
        table[0x61] = [L, N, L, D];
        table[0x62] = [D, N, D, L];
        table[0x63] = [D, N, D, D];
        table[0x64] = [N, D, L, D];
        table[0x65] = [N, L, D, L];
        table[0x66] = [N, D, D, D];
        table[0x67] = [L, D, N, D];
        table[0x68] = [D, L, N, L];
        table[0x69] = [D, D, N, D];
        table[0x6a] = [L, D, L, D];
        table[0x6b] = [D, L, D, L];
        table[0x6c] = [D, D, D, D];
        table[0x74] = [N, N, N, L];
        table[0x75] = [L, N, N, N];
        table[0x76] = [N, L, N, N];
        table[0x77] = [N, N, L, N];
        table[0x78] = [N, N, N, H];
        table[0x79] = [H, N, N, N];
        table[0x7a] = [N, H, N, N];
        table[0x7b] = [N, N, H, N];
        table[0x7c] = [N, H, N, L];
        table[0x7d] = [L, N, H, N];
        table[0x7e] = [N, L, N, H];
        table[0x7f] = [H, N, L, N];
        table
    };
    let lines = *TABLE.get((code - 0x2500) as usize)?;
    (lines != [N, N, N, N]).then_some(lines)
}

fn box_drawing(canvas: &mut Canvas, code: u32) {
    let light = canvas.light();
    match code {
        // Dashed lines: 3 segments for ┄┅┆┇, 4 for ┈┉┊┋, 2 for ╌╍╎╏.
        0x2504..=0x250b | 0x254c..=0x254f => {
            let (count, offset) = match code {
                0x2504..=0x2507 => (3, code - 0x2504),
                0x2508..=0x250b => (4, code - 0x2508),
                _ => (2, code - 0x254c),
            };
            let thickness = if offset % 2 == 1 { light * 2 } else { light };
            dashes(canvas, count, thickness, offset >= 2);
        }
        0x256d..=0x2570 => arc(canvas, code, light),
        0x2571..=0x2573 => {
            let (w, h, half) = (canvas.w(), canvas.h(), f32_from_i32(light) / 2.0);
            let length = (w * w + h * h).sqrt();
            // Distance to the diagonal (point-to-line): ╱ connects top-right to bottom-left, ╲ connects top-left to bottom-right.
            let rising = move |x: f32, y: f32| (h * x + w * y - w * h).abs() / length <= half;
            let falling = move |x: f32, y: f32| (h * x - w * y).abs() / length <= half;
            match code {
                0x2571 => canvas.fill_shape(rising),
                0x2572 => canvas.fill_shape(falling),
                _ => canvas.fill_shape(|x, y| rising(x, y) || falling(x, y)),
            }
        }
        _ => {
            if let Some(lines) = box_lines(code) {
                lines_with_junction(canvas, lines, light);
            }
        }
    }
}

fn thickness(line: Line, light: i32) -> i32 {
    match line {
        N => 0,
        L => light,
        H => light * 2,
        D => light * 3,
    }
}

/// Draw strokes from each cell edge to the center where they meet. Double lines are drawn as triple-width solid strokes first, then carved out in the middle, and single lines are overlaid last
/// (so a single line passes through a double line's gap, e.g. the vertical stroke of ╒ connects to the upper horizontal stroke).
fn lines_with_junction(canvas: &mut Canvas, lines: [Line; 4], light: i32) {
    let (width, height) = (canvas.width, canvas.height);
    let [up, right, down, left] = lines;
    // Center span width for vertical strokes and height for horizontal strokes: strokes extend into this region to join cleanly.
    let vertical = thickness(up, light).max(thickness(down, light));
    let horizontal = thickness(left, light).max(thickness(right, light));
    let band = |extent: i32, size: i32| ((extent - size) / 2, (extent - size) / 2 + size);
    let draw = |canvas: &mut Canvas, direction: usize, size: i32| {
        let (y0, y1) = band(height, size);
        let (x0, x1) = band(width, size);
        let (cx0, cx1) = band(width, if vertical > 0 { vertical } else { size });
        let (cy0, cy1) = band(height, if horizontal > 0 { horizontal } else { size });
        match direction {
            0 => canvas.fill_rect(x0, 0, x1, cy1),
            1 => canvas.fill_rect(cx0, y0, width, y1),
            2 => canvas.fill_rect(x0, cy0, x1, height),
            _ => canvas.fill_rect(0, y0, cx1, y1),
        }
    };
    for (direction, line) in lines.iter().enumerate() {
        if *line == D {
            draw(canvas, direction, light * 3);
        }
    }
    let (gx0, gx1) = band(width, light);
    let (gy0, gy1) = band(height, light);
    for (direction, line) in lines.iter().enumerate() {
        if *line != D {
            continue;
        }
        match direction {
            0 => canvas.set_rect(gx0, 0, gx1, gy1, 0),
            1 => canvas.set_rect(gx0, gy0, width, gy1, 0),
            2 => canvas.set_rect(gx0, gy0, gx1, height, 0),
            _ => canvas.set_rect(0, gy0, gx1, gy1, 0),
        }
    }
    for (direction, line) in lines.iter().enumerate() {
        if matches!(line, L | H) {
            draw(canvas, direction, thickness(*line, light));
        }
    }
}

/// Dashed line: `count` equal segments separated by gaps, each centered in its slice (keeps dash rhythm continuous across adjacent cells).
fn dashes(canvas: &mut Canvas, count: i32, size: i32, vertical: bool) {
    let extent = if vertical { canvas.h() } else { canvas.w() };
    let across = if vertical {
        canvas.width
    } else {
        canvas.height
    };
    let part = extent / f32_from_i32(count);
    let gap = (part / 3.0).round().max(1.0);
    let (c0, c1) = ((across - size) / 2, (across - size) / 2 + size);
    for index in 0..count {
        let start = saturating_i32((f32_from_i32(index) * part + gap / 2.0).round());
        let end = saturating_i32((f32_from_i32(index + 1) * part - gap / 2.0).round());
        if vertical {
            canvas.fill_rect(c0, start, c1, end);
        } else {
            canvas.fill_rect(start, c0, end, c1);
        }
    }
}

/// Rounded corners ╭╮╯╰: a quarter-circle arc joins two half-lines, with radius equal to half of the smaller cell dimension.
fn arc(canvas: &mut Canvas, code: u32, light: i32) {
    let (width, height) = (canvas.width, canvas.height);
    let x0 = (width - light) / 2;
    let y0 = (height - light) / 2;
    let xc = f32_from_i32(x0) + f32_from_i32(light) / 2.0;
    let yc = f32_from_i32(y0) + f32_from_i32(light) / 2.0;
    let radius = (canvas.w().min(canvas.h()) / 2.0).max(1.0);
    // Offset the circle center by radius in the direction the two strokes extend.
    let (sx, sy): (f32, f32) = match code {
        0x256d => (1.0, 1.0),
        0x256e => (-1.0, 1.0),
        0x256f => (-1.0, -1.0),
        _ => (1.0, -1.0),
    };
    let (ox, oy) = (xc + sx * radius, yc + sy * radius);
    let half = f32_from_i32(light) / 2.0;
    canvas.fill_shape(|x, y| {
        let (dx, dy) = (x - ox, y - oy);
        // Keep only the quadrant of the arc facing the cell center.
        if dx * sx > 0.0 || dy * sy > 0.0 {
            return false;
        }
        ((dx * dx + dy * dy).sqrt() - radius).abs() <= half
    });
    // Straight segments from the arc endpoints to the cell edges.
    let horizontal_from = saturating_i32(ox.round()).clamp(0, width);
    if sx > 0.0 {
        canvas.fill_rect(horizontal_from, y0, width, y0 + light);
    } else {
        canvas.fill_rect(0, y0, horizontal_from, y0 + light);
    }
    let vertical_from = saturating_i32(oy.round()).clamp(0, height);
    if sy > 0.0 {
        canvas.fill_rect(x0, vertical_from, x0 + light, height);
    } else {
        canvas.fill_rect(x0, 0, x0 + light, vertical_from);
    }
}

// ---------- Block elements ----------

/// Eighths of a block element; callers pass a code-point distance in `1..=8`.
fn eighths(distance: u32) -> i32 {
    i32::try_from(distance).unwrap_or(8)
}

fn block(canvas: &mut Canvas, code: u32) {
    let (width, height) = (canvas.width, canvas.height);
    // Lower k/8 starts at height - round(height * k / 8), so upper and lower halves complement each other without overlap or gaps even at odd heights.
    let lower =
        |k: i32| height - saturating_i32((f32_from_i32(height) * f32_from_i32(k) / 8.0).round());
    let left = |k: i32| saturating_i32((f32_from_i32(width) * f32_from_i32(k) / 8.0).round());
    let (mid_x, mid_y) = (left(4), lower(4));
    match code {
        0x2580 => canvas.fill_rect(0, 0, width, mid_y),
        0x2581..=0x2588 => canvas.fill_rect(0, lower(eighths(code - 0x2580)), width, height),
        0x2589..=0x258f => canvas.fill_rect(0, 0, left(eighths(0x2590 - code)), height),
        0x2590 => canvas.fill_rect(mid_x, 0, width, height),
        0x2591..=0x2593 => {
            let alpha = match code {
                0x2591 => 64,
                0x2592 => 128,
                _ => 191,
            };
            canvas.set_rect(0, 0, width, height, alpha);
        }
        0x2594 => canvas.fill_rect(0, 0, width, height - lower(1)),
        0x2595 => canvas.fill_rect(width - left(1), 0, width, height),
        _ => {
            // Quadrants: upper-left, upper-right, lower-left, lower-right.
            let [ul, ur, ll, lr] = match code {
                0x2596 => [false, false, true, false],
                0x2597 => [false, false, false, true],
                0x2598 => [true, false, false, false],
                0x2599 => [true, false, true, true],
                0x259a => [true, false, false, true],
                0x259b => [true, true, true, false],
                0x259c => [true, true, false, true],
                0x259d => [false, true, false, false],
                0x259e => [false, true, true, false],
                _ => [false, true, true, true],
            };
            if ul {
                canvas.fill_rect(0, 0, mid_x, mid_y);
            }
            if ur {
                canvas.fill_rect(mid_x, 0, width, mid_y);
            }
            if ll {
                canvas.fill_rect(0, mid_y, mid_x, height);
            }
            if lr {
                canvas.fill_rect(mid_x, mid_y, width, height);
            }
        }
    }
}

// ---------- Braille ----------

/// Eight dots in 2 columns x 4 rows: bits 0-2 in top 3 rows of left column, bits 3-5 in top 3 rows of right column, bits 6/7 in bottom row of left/right columns.
fn braille(canvas: &mut Canvas, bits: u8) {
    const DOTS: [(f32, f32); 8] = [
        (0.0, 0.0),
        (0.0, 1.0),
        (0.0, 2.0),
        (1.0, 0.0),
        (1.0, 1.0),
        (1.0, 2.0),
        (0.0, 3.0),
        (1.0, 3.0),
    ];
    let (w, h) = (canvas.w(), canvas.h());
    let radius = (w / 4.0).min(h / 8.0) * 0.7;
    for (bit, (col, row)) in DOTS.iter().enumerate() {
        if bits & (1 << bit) == 0 {
            continue;
        }
        let cx = w * (col * 2.0 + 1.0) / 4.0;
        let cy = h * (row * 2.0 + 1.0) / 8.0;
        canvas.fill_shape(|x, y| (x - cx).powi(2) + (y - cy).powi(2) <= radius * radius);
    }
}

// ---------- Powerline ----------

fn powerline(canvas: &mut Canvas, code: u32) {
    let (w, h) = (canvas.w(), canvas.h());
    let half = f32_from_i32(canvas.light()) / 2.0;
    let middle = h / 2.0;
    // Distance to segment (x0, y0)-(x1, y1) within half stroke width.
    let near = move |x: f32, y: f32, (x0, y0): (f32, f32), (x1, y1): (f32, f32)| {
        let (dx, dy) = (x1 - x0, y1 - y0);
        let t = (((x - x0) * dx + (y - y0) * dy) / (dx * dx + dy * dy)).clamp(0.0, 1.0);
        let (px, py) = (x0 + t * dx - x, y0 + t * dy - y);
        (px * px + py * py).sqrt() <= half
    };
    // Normalized radius of ellipse (x - cx)^2 / rx^2 + (y - middle)^2 / ry^2.
    let ellipse = move |x: f32, y: f32, cx: f32| {
        (((x - cx) / w).powi(2) + ((y - middle) / middle).powi(2)).sqrt()
    };
    match code {
        0xe0b0 => canvas.fill_shape(|x, y| x / w <= 1.0 - (y - middle).abs() / middle),
        0xe0b2 => canvas.fill_shape(|x, y| (w - x) / w <= 1.0 - (y - middle).abs() / middle),
        0xe0b1 => canvas.fill_shape(|x, y| {
            near(x, y, (0.0, 0.0), (w, middle)) || near(x, y, (w, middle), (0.0, h))
        }),
        0xe0b3 => canvas.fill_shape(|x, y| {
            near(x, y, (w, 0.0), (0.0, middle)) || near(x, y, (0.0, middle), (w, h))
        }),
        0xe0b4 => canvas.fill_shape(|x, y| ellipse(x, y, 0.0) <= 1.0),
        0xe0b6 => canvas.fill_shape(|x, y| ellipse(x, y, w) <= 1.0),
        0xe0b5 => {
            canvas.fill_shape(|x, y| ((ellipse(x, y, 0.0) - 1.0) * w.min(middle)).abs() <= half);
        }
        0xe0b7 => {
            canvas.fill_shape(|x, y| ((ellipse(x, y, w) - 1.0) * w.min(middle)).abs() <= half);
        }
        0xe0b8 => canvas.fill_shape(|x, y| x / w <= y / h),
        0xe0ba => canvas.fill_shape(|x, y| (w - x) / w <= y / h),
        0xe0bc => canvas.fill_shape(|x, y| x / w + y / h <= 1.0),
        0xe0be => canvas.fill_shape(|x, y| (w - x) / w + y / h <= 1.0),
        0xe0b9 | 0xe0bf => canvas.fill_shape(|x, y| near(x, y, (0.0, 0.0), (w, h))),
        _ => canvas.fill_shape(|x, y| near(x, y, (w, 0.0), (0.0, h))),
    }
}

#[cfg(test)]
#[path = "sprite_tests.rs"]
mod tests;
