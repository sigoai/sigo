//! CoreText fallback rasterizer for graphemes missing from the bundled JetBrains Mono (CJK, emoji).
//! PROTOTYPE replacement for the wasm Canvas2D rasterizer.
use core_foundation::attributed_string::CFMutableAttributedString;
use core_foundation::base::TCFType;
use core_foundation::string::CFString;
use core_graphics::base::{kCGImageAlphaNone, kCGImageAlphaPremultipliedLast};
use core_graphics::color_space::CGColorSpace;
use core_graphics::context::CGContext;
use core_text::font::CTFont;
use core_text::line::CTLine;
use core_text::string_attributes::kCTFontAttributeName;
use sigo_terminal_renderer::atlas::{Bitmap, GlyphStyle, Rasterizer};

pub struct CoreTextRasterizer {
    font: CTFont,
    bold: CTFont,
    pub baseline: f32,
    pub size_px: f32,
}

// SAFETY: used from one thread (the render thread) at a time.
unsafe impl Send for CoreTextRasterizer {}

impl CoreTextRasterizer {
    pub fn new(size_px: f32, baseline: f32) -> Self {
        let font = core_text::font::new_from_name("Menlo", f64::from(size_px)).expect("Menlo");
        let bold = core_text::font::new_from_name("Menlo-Bold", f64::from(size_px)).unwrap_or_else(|_| font.clone());
        Self { font, bold, baseline, size_px }
    }
}

fn is_color(text: &str) -> bool {
    text.chars().any(|c| (c as u32) >= 0x1F000 || ((c as u32) >= 0x2600 && (c as u32) < 0x27C0))
}

impl Rasterizer for CoreTextRasterizer {
    fn rasterize(&mut self, text: &str, style: GlyphStyle, width: u16, height: u16) -> Option<Bitmap> {
        let (w, h) = (usize::from(width), usize::from(height));
        if w == 0 || h == 0 {
            return None;
        }
        let color = is_color(text);
        let font = if style.bold() { &self.bold } else { &self.font };
        let mut attr = CFMutableAttributedString::new();
        let s = CFString::new(text);
        attr.replace_str(&s, core_foundation::base::CFRange::init(0, 0));
        let len = attr.char_len();
        // SAFETY: valid attribute key and CTFont value.
        unsafe {
            attr.set_attribute(core_foundation::base::CFRange::init(0, len), kCTFontAttributeName, font);
        }
        let line = CTLine::new_with_attributed_string(attr.as_concrete_TypeRef());
        let (space, info, bpr) = if color {
            (CGColorSpace::create_device_rgb(), kCGImageAlphaPremultipliedLast, w * 4)
        } else {
            (CGColorSpace::create_device_gray(), kCGImageAlphaNone, w)
        };
        let mut ctx = CGContext::create_bitmap_context(None, w, h, 8, bpr, &space, info);
        if color {
            ctx.clear_rect(core_graphics::geometry::CGRect::new(
                &core_graphics::geometry::CGPoint::new(0.0, 0.0),
                &core_graphics::geometry::CGSize::new(w as f64, h as f64),
            ));
        } else {
            // CTLine draws in its default black foreground: draw black on white, then invert to coverage.
            ctx.set_gray_fill_color(1.0, 1.0);
            ctx.fill_rect(core_graphics::geometry::CGRect::new(
                &core_graphics::geometry::CGPoint::new(0.0, 0.0),
                &core_graphics::geometry::CGSize::new(w as f64, h as f64),
            ));
        }
        ctx.set_should_antialias(true);
        ctx.set_text_position(0.0, f64::from(h as f32 - self.baseline));
        line.draw(&ctx);
        let mut data = ctx.data().to_vec();
        if !color {
            for b in &mut data {
                *b = 255 - *b;
            }
        }
        if data.iter().all(|&b| b == 0) {
            return None;
        }
        Some(Bitmap { width, height, left: 0, top: 0, color, data })
    }
}
