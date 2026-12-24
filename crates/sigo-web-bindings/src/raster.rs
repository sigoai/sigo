//! Draws the glyphs the built-in fonts lack (CJK, emoji) with the browser's fonts. Ported from the
//! wasm target of `origin/feat/electron`.

use js_sys::{Object, Reflect};
use sigo_terminal_renderer::atlas::{Bitmap, GlyphStyle, Rasterizer};
use sigo_terminal_renderer::font::premultiply;
use sigo_terminal_renderer::scene::Metrics;
use wasm_bindgen::prelude::*;
use web_sys::{OffscreenCanvas, OffscreenCanvasRenderingContext2d};

/// White text is drawn, so a darker opaque pixel can only come from a color glyph.
const COLOR_THRESHOLD: u8 = 224;
const OPAQUE_ENOUGH: u8 = 32;

pub(crate) struct CanvasRasterizer {
    canvas: OffscreenCanvas,
    context: OffscreenCanvasRenderingContext2d,
    family: String,
    size: f32,
    metrics: Metrics,
}

impl CanvasRasterizer {
    pub(crate) fn new(family: String, size: f32, metrics: Metrics) -> Result<Self, JsValue> {
        let canvas = OffscreenCanvas::new(64, 64)?;
        // Every new glyph is read back, so keep the canvas on the CPU.
        let options = Object::new();
        Reflect::set(&options, &"willReadFrequently".into(), &JsValue::TRUE)?;
        let context = canvas
            .get_context_with_context_options("2d", &options)?
            .ok_or("no 2d context")?
            .dyn_into::<OffscreenCanvasRenderingContext2d>()?;
        // Chromium on macOS thickens canvas text by default; this gives grayscale antialiasing.
        Reflect::set(
            &context,
            &"textRendering".into(),
            &"geometricPrecision".into(),
        )?;
        Ok(Self {
            canvas,
            context,
            family,
            size,
            metrics,
        })
    }

    fn read_pixels(&self, text: &str, style: GlyphStyle, w: u32, h: u32) -> Option<Vec<u8>> {
        let context = &self.context;
        let dpr = f64::from(self.metrics.dpr);
        context.set_transform(1.0, 0.0, 0.0, 1.0, 0.0, 0.0).ok()?;
        context.clear_rect(0.0, 0.0, f64::from(w), f64::from(h));
        context.set_transform(dpr, 0.0, 0.0, dpr, 0.0, 0.0).ok()?;
        let italic = if style.italic() { "italic " } else { "" };
        let bold = if style.bold() { "bold " } else { "" };
        context.set_font(&format!("{italic}{bold}{}px {}", self.size, self.family));
        context.set_text_baseline("alphabetic");
        context.set_fill_style_str("#ffffff");
        context
            .fill_text(text, 0.0, f64::from(self.metrics.baseline))
            .ok()?;
        let image = context
            .get_image_data(0.0, 0.0, f64::from(w), f64::from(h))
            .ok()?;
        Some(image.data().0)
    }
}

impl Rasterizer for CanvasRasterizer {
    fn rasterize(
        &mut self,
        text: &str,
        style: GlyphStyle,
        width: u16,
        height: u16,
    ) -> Option<Bitmap> {
        let (w, h) = (u32::from(width), u32::from(height));
        if self.canvas.width() < w || self.canvas.height() < h {
            self.canvas.set_width(self.canvas.width().max(w));
            self.canvas.set_height(self.canvas.height().max(h));
        }
        let mut rgba = self.read_pixels(text, style, w, h)?;
        let (pixels, _) = rgba.as_chunks::<4>();
        let color = pixels.iter().any(|&[red, green, blue, alpha]| {
            alpha > OPAQUE_ENOUGH && red.min(green).min(blue) < COLOR_THRESHOLD
        });
        let data = if color {
            premultiply(&mut rgba);
            rgba
        } else {
            pixels.iter().map(|&[.., alpha]| alpha).collect()
        };
        if !color && data.iter().all(|alpha| *alpha == 0) {
            return None;
        }
        Some(Bitmap {
            width,
            height,
            left: 0,
            top: 0,
            color,
            data,
            foreground: None,
        })
    }
}
