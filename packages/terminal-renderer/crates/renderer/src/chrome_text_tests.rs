use super::*;
use crate::atlas::Atlas;
use crate::font::FontStack;

const RED: Rgba = [255, 0, 0, 255];

fn stack() -> FontStack {
    let mut fonts = FontStack::new();
    fonts.set_size(16.0);
    fonts
}

fn run(text: &str) -> TextRun<'_> {
    TextRun {
        text,
        bold: false,
        color: RED,
        x: 10.0,
        baseline: 20.0,
        clip: [0.0, 1000.0],
    }
}

#[test]
fn title_run_is_drawn_from_the_shared_glyph_atlas_as_glyph_instances() {
    let mut fonts = stack();
    let mut atlas = Atlas::new(256, 1024);
    let mut out = Vec::new();
    layout_text(&mut fonts, &mut atlas, &run("HH"), &mut out).unwrap();
    assert_eq!(out.len(), 2);
    // Pen advance: JetBrains Mono is 9.6 device px per glyph at 16 px.
    assert!(
        (out[1].rect[0] - out[0].rect[0] - 9.6).abs() <= 1.0,
        "{out:?}"
    );
    // Capital H sits on the baseline.
    assert!(out[0].rect[1] < 20.0 && (out[0].rect[1] + out[0].rect[3] - 20.0).abs() <= 1.0);
    // Red, opaque coverage glyph.
    assert_eq!(out[0].color, 0xff00_00ff);
    assert_eq!(out[0].flags, 0);
    assert_eq!(out[0].slot, out[1].slot, "one atlas slot per glyph id");
    let uploads = atlas.take_uploads();
    assert_eq!(uploads.len(), 1);
    assert!(!uploads[0].color);
    layout_text(&mut fonts, &mut atlas, &run("HH"), &mut out).unwrap();
    assert!(
        atlas.take_uploads().is_empty(),
        "cached glyphs are not uploaded again"
    );
}

#[test]
fn glyphs_are_cropped_to_the_horizontal_clip() {
    let mut fonts = stack();
    let mut atlas = Atlas::new(256, 1024);
    let mut full = Vec::new();
    layout_text(&mut fonts, &mut atlas, &run("HHHH"), &mut full).unwrap();
    let right = full[1].rect[0] + 3.0;
    let mut clipped = Vec::new();
    let mut narrow = run("HHHH");
    narrow.clip = [full[0].rect[0] + 1.0, right];
    layout_text(&mut fonts, &mut atlas, &narrow, &mut clipped).unwrap();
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
fn weight_600_draws_the_bold_face_and_alpha_scales_coverage() {
    let mut fonts = stack();
    let mut atlas = Atlas::new(256, 1024);
    let mut regular = Vec::new();
    layout_text(&mut fonts, &mut atlas, &run("H"), &mut regular).unwrap();
    let mut bold = Vec::new();
    let mut heavy = run("H");
    heavy.bold = true;
    heavy.color = [0, 0, 0, 128];
    layout_text(&mut fonts, &mut atlas, &heavy, &mut bold).unwrap();
    assert_ne!(
        regular[0].slot, bold[0].slot,
        "bold glyph is a separate atlas entry"
    );
    assert_eq!(bold[0].color, 0x8000_0000);
}

#[test]
fn measured_width_matches_the_laid_out_advance() {
    let mut fonts = stack();
    let mut atlas = Atlas::new(256, 1024);
    let mut out = Vec::new();
    let laid = layout_text(&mut fonts, &mut atlas, &run("Title"), &mut out).unwrap();
    assert!((measure_text(&mut fonts, "Title", false) - laid).abs() < 0.001);
    assert!((laid - 48.0).abs() < 0.01, "5 glyphs x 9.6 px: {laid}");
}
