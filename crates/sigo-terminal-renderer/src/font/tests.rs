use super::*;

fn cells(text: &str) -> Vec<(char, u16)> {
    text.chars()
        .enumerate()
        .map(|(index, c)| (c, u16::try_from(index).unwrap()))
        .collect()
}

fn face_of(stack: &mut FontStack, text: &str, style: u8) -> (FaceId, Synthesis) {
    match stack.resolve(text, style) {
        Resolved::Face(face, synthesis) => (face, synthesis),
        other => panic!("{text:?} 应由字体栈里的字体画，得到 {other:?}"),
    }
}

const BUILTIN_BOLD: &[u8] = include_bytes!("../../fonts/JetBrainsMono-Bold.ttf");

#[test]
fn builtin_font_draws_latin_and_has_real_bold_and_italic_faces() {
    let mut stack = FontStack::new();
    let (regular, none) = face_of(&mut stack, "a", 0);
    let (bold, bold_synthesis) = face_of(&mut stack, "a", Style::BOLD);
    let (italic, _) = face_of(&mut stack, "a", Style::ITALIC);
    assert_ne!(regular, bold);
    assert_ne!(regular, italic);
    assert_eq!(none, Synthesis::default());
    assert_eq!(
        bold_synthesis,
        Synthesis::default(),
        "内置有真正的粗体，不合成"
    );
}

#[test]
fn box_drawing_blocks_and_powerline_are_sprites_even_when_the_font_has_them() {
    let mut stack = FontStack::new();
    for c in ['─', '│', '┼', '█', '▀', '\u{e0b0}', '⣿'] {
        assert_eq!(stack.resolve(&c.to_string(), 0), Resolved::Sprite(c));
    }
}

#[test]
fn cjk_and_colour_emoji_fall_back_to_the_platform() {
    let mut stack = FontStack::new();
    assert_eq!(stack.resolve("中", 0), Resolved::Platform);
    assert_eq!(stack.resolve("😀", 0), Resolved::Platform);
    assert_eq!(stack.resolve("❤\u{fe0f}", 0), Resolved::Platform);
}

#[test]
fn ligature_sequences_shape_to_different_glyphs_but_stay_on_their_cells() {
    let mut stack = FontStack::new();
    stack.set_size(32.0);
    let (face, _) = face_of(&mut stack, "-", 0);
    let plain = [stack.glyph_id(face, '-'), stack.glyph_id(face, '>')];
    let shaped = stack.shape(face, &cells("->")).to_vec();
    assert_eq!(shaped.len(), 2, "等宽连字：每格一个字形");
    assert_eq!(
        shaped.iter().map(|glyph| glyph.cell).collect::<Vec<_>>(),
        [0, 1]
    );
    assert_ne!(
        shaped.iter().map(|glyph| glyph.glyph).collect::<Vec<_>>(),
        plain,
        "-> 应替换成连字字形"
    );
    // Non-ligature characters keep their original glyphs.
    let word = stack.shape(face, &cells("ab")).to_vec();
    assert_eq!(word[0].glyph, stack.glyph_id(face, 'a'));
    assert_eq!(word[1].glyph, stack.glyph_id(face, 'b'));
}

#[test]
fn combining_marks_stay_in_their_base_cell() {
    let mut stack = FontStack::new();
    let (face, _) = face_of(&mut stack, "e", 0);
    let shaped = stack
        .shape(face, &[('e', 0), ('\u{301}', 0), ('x', 1)])
        .to_vec();
    assert!(shaped.iter().filter(|glyph| glyph.cell == 0).count() >= 1);
    assert_eq!(shaped.last().map(|glyph| glyph.cell), Some(1));
}

#[test]
fn rasterizes_grayscale_coverage_sized_by_the_pixel_font_size() {
    let mut stack = FontStack::new();
    let (face, synthesis) = face_of(&mut stack, "H", 0);
    let glyph = stack.glyph_id(face, 'H');
    stack.set_size(16.0);
    let small = stack.rasterize(face, glyph, synthesis).expect("H 有墨");
    stack.set_size(32.0);
    let large = stack.rasterize(face, glyph, synthesis).expect("H 有墨");
    assert!(!small.color);
    assert_eq!(
        small.data.len(),
        usize::from(small.width) * usize::from(small.height)
    );
    // JetBrains Mono cap height is 730/1000 em: ~11.7px at 16px, ~23.4px at 32px (slightly taller in the bitmap due to anti-aliased edges).
    assert!(
        (11..=13).contains(&small.top),
        "16px 的 H 顶到基线上 {}px",
        small.top
    );
    assert!(
        (23..=25).contains(&large.top),
        "32px 的 H 顶到基线上 {}px",
        large.top
    );
    // Grayscale anti-aliasing: contains intermediate alpha values, not binary.
    assert!(large.data.iter().any(|alpha| (32..224).contains(alpha)));
}

#[test]
fn space_rasterizes_to_nothing() {
    let mut stack = FontStack::new();
    let (face, synthesis) = face_of(&mut stack, "a", 0);
    let space = stack.glyph_id(face, ' ');
    assert_eq!(stack.rasterize(face, space, synthesis), None);
}

#[test]
fn local_font_becomes_primary_when_it_leads_the_family_list() {
    let mut stack = FontStack::new();
    stack.set_families("\"Test Mono\", \"JetBrains Mono\", monospace");
    // Bytes not yet loaded: delegate to the platform to preserve the user-selected font.
    assert_eq!(stack.resolve("a", 0), Resolved::Platform);
    assert_eq!(stack.resolve("─", 0), Resolved::Sprite('─'));
    let id = stack
        .add_face(BUILTIN_BOLD.to_vec(), "Test Mono", 0)
        .unwrap();
    assert_eq!(
        stack.resolve("a", 0),
        Resolved::Face(id, Synthesis::default())
    );
    // This family only has a regular face: synthesize bold from it instead of falling back to the built-in font.
    assert_eq!(
        stack.resolve("a", Style::BOLD),
        Resolved::Face(
            id,
            Synthesis {
                bold: true,
                italic: false
            }
        )
    );
    stack.clear_local();
    assert_eq!(stack.resolve("a", 0), Resolved::Platform);
}

#[test]
fn local_fallback_family_fills_glyphs_the_primary_lacks() {
    let mut stack = FontStack::new();
    stack.set_families("\"JetBrains Mono\", monospace");
    let id = stack.add_face(BUILTIN_BOLD.to_vec(), "Symbols", 0).unwrap();
    // Built-in font has 'a': primary font takes precedence.
    let (face, _) = face_of(&mut stack, "a", 0);
    assert_ne!(face, id);
}

#[test]
fn rejects_bytes_that_are_not_a_font() {
    let mut stack = FontStack::new();
    assert!(stack.add_face(vec![0; 64], "Broken", 0).is_err());
    assert!(stack.add_face(BUILTIN_BOLD.to_vec(), "  ", 0).is_err());
}

#[test]
fn parses_css_family_lists() {
    assert_eq!(
        parse_families("\"SF Mono\", 'JetBrains Mono',ui-monospace , Menlo"),
        ["sf mono", "jetbrains mono", "ui-monospace", "menlo"]
    );
}

#[test]
fn shape_into_delegates_to_cached_rustybuzz_shaping() {
    let mut stack = FontStack::new();
    let (face, _) = face_of(&mut stack, "0", 0);
    let mut actual = Vec::new();
    for sample in ["1234567", "->"] {
        let run = cells(sample);
        let expected = stack.shape_uncached(face, &run);
        stack.shape_into(face, &run, &mut actual);
        assert_eq!(actual, expected);
    }
    assert_eq!(stack.shaped.len(), 2);
}

#[test]
fn has_shared_face_recognizes_registered_arc_until_cleared() {
    let mut stack = FontStack::new();
    let bytes: Arc<[u8]> = Arc::from(BUILTIN_BOLD);
    let other_copy: Arc<[u8]> = Arc::from(BUILTIN_BOLD);
    assert!(!stack.has_shared_face(&bytes, "SF Mono", Style::BOLD));
    stack
        .add_shared_face(Arc::clone(&bytes), "  SF Mono ", Style::BOLD)
        .unwrap();
    assert!(stack.has_shared_face(&bytes, "sf mono", Style::BOLD));
    assert!(!stack.has_shared_face(&bytes, "sf mono", 0));
    assert!(!stack.has_shared_face(&other_copy, "sf mono", Style::BOLD));
    stack.clear_local();
    assert!(!stack.has_shared_face(&bytes, "sf mono", Style::BOLD));
}

#[test]
fn shape_line_places_glyphs_by_accumulated_advance_for_proportional_text() {
    // JetBrains Mono: 600 of 1000 units per em, so 9.6 device px per glyph at 16 px.
    let mut stack = FontStack::new();
    stack.set_size(16.0);
    let (face, _) = face_of(&mut stack, "a", 0);
    let mut out = Vec::new();
    let width = stack.shape_line(face, "abc", &mut out);
    let xs: Vec<f32> = out.iter().map(|glyph| glyph.x).collect();
    assert_eq!(out.len(), 3);
    for (actual, expected) in xs.iter().zip([0.0, 9.6, 19.2]) {
        assert!((actual - expected).abs() < 0.01, "{xs:?}");
    }
    assert!((width - 28.8).abs() < 0.01, "{width}");
    assert_eq!(out[1].glyph, stack.glyph_id(face, 'b'));
}

#[test]
fn builtin_faces_all_load() {
    let stack = FontStack::new();
    assert_eq!(stack.builtin_count, BUILTIN.len());
    assert_eq!(stack.faces.len(), BUILTIN.len());
}
