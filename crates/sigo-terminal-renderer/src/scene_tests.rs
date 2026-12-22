use super::*;
use crate::atlas::{Bitmap, GlyphStyle};
use crate::glyphs::{GlyphInstance, glyph_flags};
use crate::overlay::{FIXED_LAYER_INSTANCES, Overlay};
use crate::test_screen::{DEFAULT, Screen};

/// Overlay slots the scene reserves: the fixed layer rounded up to a power of two.
const LAYER: usize = FIXED_LAYER_INSTANCES.next_power_of_two();

/// Test platform rasterizer: records drawn grapheme clusters and requested bitmap dimensions; the color test glyph emits a color bitmap, others emit coverage.
/// Ink occupies only the left 2/3 of the width (the scene grants one extra cell of width; trimming trailing empty columns should match the character's own cells).
#[derive(Default)]
struct Platform(Vec<(String, u16, u16)>);

impl Rasterizer for Platform {
    fn rasterize(&mut self, text: &str, _: GlyphStyle, width: u16, height: u16) -> Option<Bitmap> {
        self.0.push((text.to_owned(), width, height));
        let color = text == "彩";
        let channels = if color { 4 } else { 1 };
        let ink = usize::from(width - width / 3);
        let mut data = Vec::new();
        for _ in 0..height {
            for x in 0..usize::from(width) {
                data.extend(std::iter::repeat_n(if x < ink { 255 } else { 0 }, channels));
            }
        }
        Some(Bitmap {
            width,
            height,
            left: 0,
            top: 0,
            color,
            foreground: None,
            data,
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
    dpr: 2.0,
};

fn grid() -> Grid {
    let mut grid = Grid::new(1, 1);
    let screen = Screen::new(3, 2)
        .cursor((1, 0, 0b011), 0)
        .line(
            0,
            &[(
                attrs::UNDERLINE,
                &[1, 1],
                DEFAULT,
                &[(1, "a"), (1, " "), (1, "b")],
            )],
        )
        .line(
            1,
            &[(0, DEFAULT, &[2, 9, 8, 7], &[(2, "中"), (0, ""), (1, "")])],
        );
    screen.apply(&mut grid);
    grid
}

/// Single-line text grid (default colors).
fn text_grid(text: &[(u8, &str)]) -> Grid {
    let mut grid = Grid::new(1, 1);
    let screen = Screen::new(u16::try_from(text.len()).unwrap(), 1)
        .cursor((0, 0, 0), 0)
        .line(0, &[(0, DEFAULT, DEFAULT, text)]);
    screen.apply(&mut grid);
    grid
}

struct Fixture {
    atlas: Atlas,
    fonts: FontStack,
    platform: Platform,
}

impl Fixture {
    fn new() -> Self {
        Self::with_atlas(Atlas::new(256, 1024))
    }

    fn with_atlas(atlas: Atlas) -> Self {
        let mut fonts = FontStack::new();
        fonts.set_size(32.0);
        Self {
            atlas,
            fonts,
            platform: Platform::default(),
        }
    }

    fn update(&mut self, scene: &mut Scene, grid: &mut Grid, cursor: CursorLook) -> Update {
        let theme = theme();
        scene.update(
            grid,
            &mut Inputs {
                theme: &theme,
                metrics: METRICS,
                cursor,
                atlas: &mut self.atlas,
                fonts: &mut self.fonts,
                rasterizer: &mut self.platform,
                overlay: &Overlay::default(),
            },
        )
    }
}

fn update(scene: &mut Scene, grid: &mut Grid, fixture: &mut Fixture, cursor: CursorLook) -> Update {
    fixture.update(scene, grid, cursor)
}

#[test]
fn first_update_lays_out_every_cell_in_device_pixels() {
    let mut grid = grid();
    let mut fixture = Fixture::new();
    let mut scene = Scene::default();
    let result = update(&mut scene, &mut grid, &mut fixture, CursorLook::default());
    assert!(result.resized);
    assert!(result.glyphs);
    // Initial build without sub-row scrolling: includes cells + cursor + overlay; when resized, the GPU uploads all instances in one batch.
    assert_eq!(result.ranges, vec![0..6 + CURSOR_INSTANCES + LAYER]);
    let cells = scene.instances();
    // Row 0: red text (default xterm red when no palette is set), default background showing theme surface, with underline.
    assert_eq!(cells[0].rect, [0.0, 0.0, 20.0, 40.0]);
    assert_eq!(cells[0].flags, flags::UNDERLINE);
    assert_eq!(cells[0].fg, pack(Rgb(0xcd, 0x00, 0x00), 255));
    assert_eq!(cells[0].bg, pack(Rgb(0x10, 0x10, 0x10), 255));
    assert_eq!(cells[1].flags, flags::UNDERLINE);
    assert_eq!(cells[2].rect, [40.0, 0.0, 20.0, 40.0]);
    // Row 1: wide character spans two cells, trailing cell is not drawn; truecolor background.
    assert_eq!(cells[3].rect, [0.0, 40.0, 40.0, 40.0]);
    assert_eq!(cells[3].bg, pack(Rgb(9, 8, 7), 255));
    assert_eq!(cells[4], Instance::default());
    // Cursor: focused solid block at (1, 0).
    let cursor = &cells[6];
    assert_eq!(cursor.rect, [20.0, 0.0, 20.0, 40.0]);
    assert_eq!(cursor.flags, flags::SOLID);
    assert_eq!(cursor.fg, pack(Rgb(0xaa, 0xbb, 0xcc), 255));
    assert_eq!(cells[7..], [Instance::default(); 3 + LAYER + 3]);
}

#[test]
fn letters_become_font_glyphs_on_their_cells_and_spaces_draw_nothing() {
    let mut grid = grid();
    let mut fixture = Fixture::new();
    let mut scene = Scene::default();
    update(&mut scene, &mut grid, &mut fixture, CursorLook::default());
    let glyphs = scene.glyphs();
    // a, b (font) + wide CJK glyph (platform rasterizer, two cells wide).
    assert_eq!(glyphs.len(), 3, "{glyphs:?}");
    let [a, b, wide] = [glyphs[0], glyphs[1], glyphs[2]];
    // Baseline is at 15px * DPR 2 = 30 inside the cell; lowercase 'a' has height ~0.55 em (~17px at 32px), sitting above the baseline.
    let a_bottom = a.rect[1] + a.rect[3];
    assert!((29.0..=32.0).contains(&a_bottom), "a 的底边贴着基线：{a:?}");
    assert!(
        (12.0..=15.0).contains(&a.rect[1]),
        "a 的顶在基线上约 17px：{a:?}"
    );
    assert!(
        a.rect[0] >= 0.0 && a.rect[0] + a.rect[2] <= 20.0,
        "a 在第 0 格内：{a:?}"
    );
    assert_eq!(a.color, pack(Rgb(0xcd, 0x00, 0x00), 255));
    assert!(b.rect[0] >= 40.0 && b.rect[0] < 60.0, "b 在第 2 格：{b:?}");
    assert_eq!(
        wide.rect,
        [0.0, 40.0, 40.0, 40.0],
        "宽字符贴着两格的左上角，右边多给的空列裁掉"
    );
    assert_eq!(wide.flags, 0);
    assert_eq!(
        fixture.platform.0,
        [("中".to_owned(), 60, 40)],
        "多给一格宽，越出格子的部分也能画"
    );
}

#[test]
fn ligatures_keep_one_glyph_per_cell() {
    let mut grid = text_grid(&[(1, "-"), (1, ">"), (1, "x")]);
    let mut fixture = Fixture::new();
    let mut scene = Scene::default();
    update(&mut scene, &mut grid, &mut fixture, CursorLook::default());
    let glyphs = scene.glyphs();
    // JetBrains Mono's `->` ligature is "blank placeholder + two-cell ligature glyph": ink spans from cell 0 to cell 1, and 'x' stays in cell 2.
    let (ligature, rest): (Vec<&GlyphInstance>, Vec<&GlyphInstance>) =
        glyphs.iter().partition(|glyph| glyph.rect[0] < 40.0);
    let left = ligature
        .iter()
        .map(|glyph| glyph.rect[0])
        .fold(f32::MAX, f32::min);
    let right = ligature
        .iter()
        .map(|glyph| glyph.rect[0] + glyph.rect[2])
        .fold(0.0, f32::max);
    assert!(
        left < 10.0 && right > 30.0,
        "连字墨迹横跨前两格：{ligature:?}"
    );
    assert_eq!(rest.len(), 1);
    assert!(rest[0].rect[0] >= 40.0);
}

#[test]
fn box_drawing_fills_whole_cells_so_lines_join_across_cells() {
    // Cell width 10.5 * DPR 2 = 21px, grid lines for three cells at 0, 21, 42, 63: geometric glyphs are drawn at each cell's actual width.
    let mut grid = text_grid(&[(1, "─"), (1, "─"), (1, "┐")]);
    let mut fixture = Fixture::new();
    let mut scene = Scene::default();
    let theme = theme();
    scene.update(
        &mut grid,
        &mut Inputs {
            theme: &theme,
            metrics: Metrics {
                cell_width: 10.5,
                ..METRICS
            },
            cursor: CursorLook::default(),
            atlas: &mut fixture.atlas,
            fonts: &mut fixture.fonts,
            rasterizer: &mut fixture.platform,
            overlay: &Overlay::default(),
        },
    );
    let rects: Vec<[f32; 4]> = scene.glyphs().iter().map(|glyph| glyph.rect).collect();
    assert_eq!(
        rects,
        [
            [0.0, 0.0, 21.0, 40.0],
            [21.0, 0.0, 21.0, 40.0],
            [42.0, 0.0, 21.0, 40.0]
        ]
    );
    assert!(fixture.platform.0.is_empty(), "几何字形不走平台光栅器");
}

#[test]
fn colour_glyphs_are_flagged_for_the_colour_page() {
    let mut grid = text_grid(&[(2, "彩"), (0, "")]);
    let mut fixture = Fixture::new();
    let mut scene = Scene::default();
    update(&mut scene, &mut grid, &mut fixture, CursorLook::default());
    assert_eq!(scene.glyphs()[0].flags, glyph_flags::COLOR);
}

#[test]
fn later_updates_only_touch_dirty_rows_and_changed_cursor() {
    let mut grid = grid();
    let mut fixture = Fixture::new();
    let mut scene = Scene::default();
    update(&mut scene, &mut grid, &mut fixture, CursorLook::default());
    let delta = Screen::new(3, 2)
        .cursor((1, 0, 0b011), 0)
        .line(1, &[(0, DEFAULT, DEFAULT, &[(1, "x"), (1, ""), (1, "")])]);
    delta.apply(&mut grid);
    let result = update(&mut scene, &mut grid, &mut fixture, CursorLook::default());
    assert!(!result.resized);
    assert!(result.glyphs);
    // Row 0 is clean, cursor and overlay are unchanged, and no sub-row scrolling: upload only row 1 (3..6), and glyph range covers only row 1 (2..3).
    assert_eq!(result.ranges, vec![3..6]);
    assert_eq!(result.glyph_ranges, vec![2..3]);
    assert!(!result.overlay_glyphs);

    // Grid, cursor, and overlay all unchanged: zero instance ranges, zero glyph ranges, and zero overlay glyph re-uploads.
    let idle = update(&mut scene, &mut grid, &mut fixture, CursorLook::default());
    assert_eq!(idle.ranges, Vec::<Range<usize>>::new());
    assert_eq!(idle.glyph_ranges, Vec::<Range<usize>>::new());
    assert!(!idle.glyphs, "无变化时不重传字形");
    assert!(!idle.overlay_glyphs, "无变化时不重传图层字形");

    // Losing focus only changes cursor appearance: upload only cursor + overlay slots without rebuilding glyphs.
    let unfocused = update(
        &mut scene,
        &mut grid,
        &mut fixture,
        CursorLook {
            focused: false,
            ..CursorLook::default()
        },
    );
    assert_eq!(unfocused.ranges, vec![6..6 + CURSOR_INSTANCES + LAYER]);
    assert!(!unfocused.glyphs);
}

#[test]
fn incremental_glyph_update_handles_length_changes_and_word_ligatures() {
    let mut grid = Grid::new(1, 1);
    Screen::new(6, 2)
        .cursor((0, 0, 0), 0)
        .line(
            0,
            &[(
                0,
                DEFAULT,
                DEFAULT,
                &[(1, "a"), (1, " "), (1, "-"), (1, ">"), (1, " "), (1, "b")],
            )],
        )
        .line(
            1,
            &[(
                0,
                DEFAULT,
                DEFAULT,
                &[(1, "x"), (1, "y"), (1, " "), (1, " "), (1, " "), (1, " ")],
            )],
        )
        .apply(&mut grid);
    let mut fixture = Fixture::new();
    let mut scene = Scene::default();
    update(&mut scene, &mut grid, &mut fixture, CursorLook::default());
    let row0_count = scene.glyphs().len() - 2;
    assert!(row0_count >= 3, "第 0 行含 a、-> 连字和 b");

    // Shortening row 0's glyph count must shift row 1's x/y glyphs forward intact, matching a full-screen rebuild.
    Screen::new(6, 2)
        .cursor((0, 0, 0), 0)
        .line(
            0,
            &[(
                0,
                DEFAULT,
                DEFAULT,
                &[(1, "z"), (1, " "), (1, " "), (1, " "), (1, " "), (1, " ")],
            )],
        )
        .apply(&mut grid);
    let delta = update(&mut scene, &mut grid, &mut fixture, CursorLook::default());
    assert!(delta.glyphs);
    assert_eq!(delta.glyph_ranges, vec![0..3]);
    let incremental = scene.glyphs().to_vec();

    let mut fresh = Scene::default();
    grid.invalidate();
    update(&mut fresh, &mut grid, &mut fixture, CursorLook::default());
    assert_eq!(incremental, fresh.glyphs());
}

#[test]
fn cursor_styles_match_the_canvas_renderer_geometry() {
    let mut fixture = Fixture::new();
    let mut rects = |look| {
        let mut grid = grid();
        let mut scene = Scene::default();
        update(&mut scene, &mut grid, &mut fixture, look);
        scene.instances()[6..]
            .iter()
            .filter(|instance| instance.flags == flags::SOLID)
            .map(|instance| instance.rect)
            .collect::<Vec<_>>()
    };
    let focused = |style| CursorLook {
        style,
        focused: true,
    };
    // Cell width 10, height 20 (CSS), DPR 2; underline height max(2, floor(3)) = 3, bar width max(2, floor(1.5)) = 2.
    assert_eq!(
        rects(focused(CursorStyle::Underline)),
        [[20.0, 34.0, 20.0, 6.0]]
    );
    assert_eq!(rects(focused(CursorStyle::Bar)), [[20.0, 0.0, 4.0, 40.0]]);
    assert_eq!(
        rects(CursorLook {
            style: CursorStyle::Bar,
            focused: false
        }),
        [
            [20.0, 0.0, 20.0, 2.0],
            [20.0, 38.0, 20.0, 2.0],
            [20.0, 2.0, 2.0, 36.0],
            [38.0, 2.0, 2.0, 36.0]
        ]
    );
}

#[test]
fn hidden_cursor_draws_nothing() {
    let mut grid = Grid::new(1, 1);
    let screen = Screen::new(1, 1)
        .cursor((0, 0, 0b010), 0)
        .line(0, &[(0, DEFAULT, DEFAULT, &[(1, "")])]);
    screen.apply(&mut grid);
    let mut fixture = Fixture::new();
    let mut scene = Scene::default();
    update(&mut scene, &mut grid, &mut fixture, CursorLook::default());
    assert!(
        scene.instances()[1..]
            .iter()
            .all(|instance| instance.flags == 0)
    );
}

#[test]
fn full_atlas_is_recycled_and_the_screen_rebuilt() {
    let mut grid = grid();
    // Atlas with capacity for only one wide glyph: recycle and retry when full, omit glyphs that still do not fit without panicking, and clear grid dirty flags.
    let mut fixture = Fixture::with_atlas(Atlas::new(40, 40));
    let mut scene = Scene::default();
    let result = update(&mut scene, &mut grid, &mut fixture, CursorLook::default());
    assert_eq!(result.ranges, vec![0..10 + LAYER]);
    assert!(!grid.needs_full());
    assert!(scene.glyphs().len() < 3);
}

/// Rough benchmark (excluded from CI): time for one full rebuild of a 240x70 colored text screen. `cargo test --release -- --ignored --nocapture bench`
#[test]
#[ignore = "benchmark: run with `cargo test --release -- --ignored --nocapture bench`"]
fn bench_full_rebuild_240x70() {
    let line: Vec<(u8, String)> = (0..240)
        .map(|index| {
            (
                1,
                ((b'!' + u8::try_from(index % 90).unwrap()) as char).to_string(),
            )
        })
        .collect();
    let cells: Vec<(u8, &str)> = line.iter().map(|(w, t)| (*w, t.as_str())).collect();
    let mut screen = Screen::new(240, 70).cursor((0, 0, 0), 0);
    for y in 0..70 {
        screen = screen.line(y, &[(0, &[1, 2], DEFAULT, &cells)]);
    }
    let mut grid = Grid::new(1, 1);
    screen.apply(&mut grid);
    let mut fixture = Fixture::new();
    let mut scene = Scene::default();
    update(&mut scene, &mut grid, &mut fixture, CursorLook::default());
    let begin = std::time::Instant::now();
    for _ in 0..50 {
        grid.invalidate();
        update(&mut scene, &mut grid, &mut fixture, CursorLook::default());
    }
    println!("整屏重建 {:?}/次", begin.elapsed() / 50);
}

#[test]
fn underline_styles_ride_on_the_instance_flags() {
    // Packed rows on the local rendering path carry underline styles (left by SIGO-288): single underline only sets the UNDERLINE bit; other styles are encoded in bits 8-10.
    let mut grid = Grid::new(1, 1);
    crate::packed::set_screen(
        &mut grid,
        &crate::packed::Screen {
            cols: 6,
            rows: 1,
            cursor_x: 0,
            cursor_y: 0,
            cursor_flags: 0,
            cursor_style: 0,
            modes: 0,
        },
    );
    let styles = [1u32, 2, 3, 4, 5, 0];
    let cells: Vec<u32> = styles
        .iter()
        .flat_map(|&style| {
            let underline = if style == 0 { 0 } else { 4 | (style << 13) };
            ['x' as u32, 0, 0, underline]
        })
        .collect();
    crate::packed::apply_packed_row(&mut grid, 0, &cells, &[0; 256]).unwrap();
    let mut fixture = Fixture::new();
    let mut scene = Scene::default();
    update(&mut scene, &mut grid, &mut fixture, CursorLook::default());
    let flags: Vec<u32> = scene.instances()[..6]
        .iter()
        .map(|cell| cell.flags)
        .collect();
    assert_eq!(
        flags,
        vec![
            flags::UNDERLINE,
            flags::UNDERLINE | flags::UNDERLINE_DOUBLE,
            flags::UNDERLINE | flags::UNDERLINE_CURLY,
            flags::UNDERLINE | flags::UNDERLINE_DOTTED,
            flags::UNDERLINE | flags::UNDERLINE_DASHED,
            0,
        ]
    );
}

#[test]
fn terminal_shaders_validate() {
    use wgpu::naga;
    for source in [include_str!("shader.wgsl"), include_str!("glyph.wgsl")] {
        let module = naga::front::wgsl::parse_str(source).expect("terminal shader parses");
        naga::valid::Validator::new(
            naga::valid::ValidationFlags::all(),
            naga::valid::Capabilities::all(),
        )
        .validate(&module)
        .expect("terminal shader validates");
    }
}
