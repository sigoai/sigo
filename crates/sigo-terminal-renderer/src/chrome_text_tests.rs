use super::*;
use crate::atlas::Atlas;

const RED: Rgba = [255, 0, 0, 255];

/// Platform fallback stand-in: every cluster is a 10 px wide coverage box with a 12 px advance; records what it was asked for.
#[derive(Default)]
struct FakePlatform {
    rasterized: Vec<(String, bool, f32)>,
}

impl UiPlatform for FakePlatform {
    fn advance(&mut self, _text: &str, _bold: bool, _size: f32) -> f32 {
        12.0
    }

    fn rasterize(&mut self, text: &str, bold: bool, size: f32) -> Option<Bitmap> {
        self.rasterized.push((text.to_owned(), bold, size));
        Some(Bitmap {
            width: 10,
            height: 10,
            left: 1,
            top: 9,
            color: false,
            foreground: None,
            data: vec![255; 100],
        })
    }
}

fn run(text: &str) -> TextRun<'_> {
    TextRun {
        text,
        size: 16.0,
        bold: false,
        color: RED,
        x: 10.0,
        baseline: 20.0,
        clip: [0.0, 1000.0],
    }
}

fn lay(text: &mut UiText, run: &TextRun<'_>) -> (Vec<GlyphInstance>, f32) {
    let mut atlas = Atlas::new(256, 1024);
    let mut out = Vec::new();
    let width = text
        .layout(&mut FakePlatform::default(), &mut atlas, run, &mut out)
        .unwrap();
    (out, width)
}

#[test]
fn title_runs_draw_inter_from_the_glyph_atlas_as_glyph_instances() {
    let mut text = UiText::new();
    let mut atlas = Atlas::new(256, 1024);
    let mut platform = FakePlatform::default();
    let mut out = Vec::new();
    text.layout(&mut platform, &mut atlas, &run("HH"), &mut out)
        .unwrap();
    assert_eq!(out.len(), 2);
    // Inter's H advances 1522 units of 2048 per em: 11.89 device px at 16 px (JetBrains Mono would be 9.6).
    assert!(
        (out[1].rect[0] - out[0].rect[0] - 11.89).abs() <= 1.0,
        "{out:?}"
    );
    // Capital H sits on the baseline.
    assert!(out[0].rect[1] < 20.0 && (out[0].rect[1] + out[0].rect[3] - 20.0).abs() <= 1.0);
    assert_eq!(out[0].color, 0xff00_00ff);
    assert_eq!(out[0].flags, 0);
    assert_eq!(out[0].slot, out[1].slot, "one atlas slot per glyph id");
    assert_eq!(atlas.take_uploads().len(), 1);
    text.layout(&mut platform, &mut atlas, &run("HH"), &mut out)
        .unwrap();
    assert!(
        atlas.take_uploads().is_empty(),
        "cached glyphs are not uploaded again"
    );
    assert!(
        platform.rasterized.is_empty(),
        "Latin never reaches the platform"
    );
}

#[test]
fn ui_text_is_proportional() {
    let mut text = UiText::new();
    let narrow = text.measure(&mut FakePlatform::default(), "iiii", false, 16.0);
    let wide = text.measure(&mut FakePlatform::default(), "MMMM", false, 16.0);
    assert!(wide > narrow * 2.0, "{narrow} vs {wide}");
}

#[test]
fn each_size_gets_its_own_atlas_entries() {
    let mut text = UiText::new();
    let mut atlas = Atlas::new(256, 1024);
    let mut platform = FakePlatform::default();
    let mut body = Vec::new();
    text.layout(&mut platform, &mut atlas, &run("H"), &mut body)
        .unwrap();
    let mut small_run = run("H");
    small_run.size = 11.0;
    let mut small = Vec::new();
    text.layout(&mut platform, &mut atlas, &small_run, &mut small)
        .unwrap();
    assert_ne!(body[0].slot, small[0].slot);
    assert!(small[0].rect[3] < body[0].rect[3]);
}

#[test]
fn clusters_the_fonts_cannot_draw_go_to_the_platform_rasterizer() {
    let mut text = UiText::new();
    let mut atlas = Atlas::new(256, 1024);
    let mut platform = FakePlatform::default();
    let mut out = Vec::new();
    let mut cjk = run("A中B");
    cjk.bold = true;
    let width = text
        .layout(&mut platform, &mut atlas, &cjk, &mut out)
        .unwrap();
    assert_eq!(platform.rasterized, vec![("中".to_owned(), true, 16.0)]);
    assert_eq!(out.len(), 3);
    // The platform glyph sits at the pen after "A" with its bitmap offset, and "B" follows its 12 px advance.
    let a = text.measure(&mut FakePlatform::default(), "A", true, 16.0);
    assert_eq!(out[1].rect[0], (10.0 + a + 1.0).round());
    assert_eq!(out[1].rect[1], 20.0 - 9.0);
    assert!((out[2].rect[0] - (10.0 + a + 12.0)).abs() <= 2.0);
    let measured = text.measure(&mut FakePlatform::default(), "A中B", true, 16.0);
    assert!((measured - width).abs() < 0.001);
    // Cached: a second layout does not rasterize again.
    text.layout(&mut platform, &mut atlas, &cjk, &mut out)
        .unwrap();
    assert_eq!(platform.rasterized.len(), 1);
}

#[test]
fn emoji_sequences_reach_the_platform_as_one_cluster() {
    let mut text = UiText::new();
    let mut atlas = Atlas::new(256, 1024);
    let mut platform = FakePlatform::default();
    let mut out = Vec::new();
    text.layout(&mut platform, &mut atlas, &run("👍🏽 ok"), &mut out)
        .unwrap();
    assert_eq!(platform.rasterized[0].0, "👍🏽");
    assert_eq!(platform.rasterized.len(), 1);
}

#[test]
fn glyphs_are_cropped_to_the_horizontal_clip() {
    let mut text = UiText::new();
    let (full, _) = lay(&mut text, &run("HHHH"));
    let right = full[1].rect[0] + 3.0;
    let mut narrow = run("HHHH");
    narrow.clip = [full[0].rect[0] + 1.0, right];
    let (clipped, _) = lay(&mut text, &narrow);
    assert_eq!(clipped.len(), 2, "glyphs past the clip are dropped");
    // First glyph loses its leftmost column, second keeps three columns.
    assert_eq!(clipped[0].rect[0], full[0].rect[0] + 1.0);
    assert_eq!(clipped[0].rect[2], full[0].rect[2] - 1.0);
    assert_eq!(clipped[0].slot[0] & 0xffff, (full[0].slot[0] & 0xffff) + 1);
    assert_eq!(clipped[0].slot[1] & 0xffff, (full[0].slot[1] & 0xffff) - 1);
    assert_eq!(clipped[1].rect[2], 3.0);
    assert_eq!(clipped[1].slot[1] & 0xffff, 3);
    for glyph in &clipped {
        assert!(glyph.rect[0] >= narrow.clip[0] && glyph.rect[0] + glyph.rect[2] <= right);
    }
}

#[test]
fn weight_600_draws_inter_semibold_and_alpha_scales_coverage() {
    let mut text = UiText::new();
    let mut atlas = Atlas::new(256, 1024);
    let mut platform = FakePlatform::default();
    let mut regular = Vec::new();
    text.layout(&mut platform, &mut atlas, &run("H"), &mut regular)
        .unwrap();
    let mut heavy = run("H");
    heavy.bold = true;
    heavy.color = [0, 0, 0, 128];
    let mut bold = Vec::new();
    text.layout(&mut platform, &mut atlas, &heavy, &mut bold)
        .unwrap();
    assert_ne!(
        regular[0].slot, bold[0].slot,
        "bold glyph is a separate atlas entry"
    );
    assert_eq!(bold[0].color, 0x8000_0000);
    // SemiBold H is wider than Regular H (1527 vs 1522 units).
    assert!(
        text.measure(&mut platform, "HHHH", true, 16.0)
            > text.measure(&mut platform, "HHHH", false, 16.0)
    );
}

#[test]
fn measured_width_matches_the_laid_out_advance() {
    let mut text = UiText::new();
    let (_, laid) = lay(&mut text, &run("Title"));
    assert!(
        (text.measure(&mut FakePlatform::default(), "Title", false, 16.0) - laid).abs() < 0.001
    );
}

#[test]
fn vertical_metrics_are_inter_line_metrics() {
    let mut text = UiText::new();
    let (ascent, descent) = text.metrics(16.0);
    // Inter hhea: ascender 1984, descender -494 units of 2048 per em.
    assert!((ascent - 15.5).abs() < 0.01, "{ascent}");
    assert!((descent - 3.86).abs() < 0.01, "{descent}");
}
