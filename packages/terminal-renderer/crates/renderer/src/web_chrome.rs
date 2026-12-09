//! Wasm glue for native pane chrome (SIGO-529): the browser text rasterizer for title bar runs (the UI font stack, e.g. the system font, is
//! only reachable through the browser) and the decoder for vector icon definitions passed from JS.

use js_sys::{Array, Object, Reflect};
use swash::zeno::{Cap, Join};
use wasm_bindgen::prelude::*;
use web_sys::{OffscreenCanvas, OffscreenCanvasRenderingContext2d};

use crate::chrome::{LinearGradient, Paint, Rgba, Sprite, TextRaster, VectorIcon, VectorLayer};
use crate::font::premultiply;

/// Transparent margin around each text run so antialiasing and overhanging glyphs are kept whole.
const TEXT_PAD: f64 = 2.0;

/// Unpack `0xRRGGBBAA`.
pub fn rgba(value: u32) -> Rgba {
    value.to_be_bytes()
}

/// Draws title bar runs on an OffscreenCanvas 2D with the browser font stack and reads them back as premultiplied sprites.
pub struct CanvasText {
    canvas: OffscreenCanvas,
    context: OffscreenCanvasRenderingContext2d,
}

impl CanvasText {
    pub fn new() -> Result<Self, JsValue> {
        let canvas = OffscreenCanvas::new(256, 64)?;
        let options = Object::new();
        Reflect::set(&options, &"willReadFrequently".into(), &JsValue::TRUE)?;
        let context = canvas
            .get_context_with_context_options("2d", &options)?
            .ok_or_else(|| JsValue::from_str("2d context unavailable"))?
            .dyn_into::<OffscreenCanvasRenderingContext2d>()?;
        // Same grayscale antialiasing as the terminal's canvas glyph rasterizer (see CanvasRasterizer).
        Reflect::set(
            &context,
            &"textRendering".into(),
            &"geometricPrecision".into(),
        )?;
        Ok(Self { canvas, context })
    }
}

impl TextRaster for CanvasText {
    fn rasterize(&mut self, text: &str, font: &str, color: Rgba) -> Option<Sprite> {
        let context = &self.context;
        let _ = context.set_transform(1.0, 0.0, 0.0, 1.0, 0.0, 0.0);
        context.set_font(font);
        context.set_text_baseline("alphabetic");
        context.set_text_align("left");
        let metrics = context.measure_text(text).ok()?;
        let overhang = metrics.actual_bounding_box_left().max(0.0).ceil();
        let ascent = metrics
            .font_bounding_box_ascent()
            .max(metrics.actual_bounding_box_ascent())
            .ceil();
        let descent = metrics
            .font_bounding_box_descent()
            .max(metrics.actual_bounding_box_descent())
            .ceil();
        let width =
            (metrics.width().max(metrics.actual_bounding_box_right()) + overhang + 2.0 * TEXT_PAD)
                .ceil();
        let height = (ascent + descent + 2.0 * TEXT_PAD).ceil();
        if !(width >= 1.0 && height >= 1.0) || width > 8192.0 || height > 1024.0 {
            return None;
        }
        let (w, h) = (width as u32, height as u32);
        if self.canvas.width() < w || self.canvas.height() < h {
            self.canvas.set_width(self.canvas.width().max(w));
            self.canvas.set_height(self.canvas.height().max(h));
            // Resizing resets the context state.
            context.set_font(font);
            context.set_text_baseline("alphabetic");
            context.set_text_align("left");
        }
        context.clear_rect(0.0, 0.0, width, height);
        let [r, g, b, a] = color;
        context.set_fill_style_str(&format!("rgba({r}, {g}, {b}, {})", f64::from(a) / 255.0));
        let pen_x = TEXT_PAD + overhang;
        let pen_y = TEXT_PAD + ascent;
        context.fill_text(text, pen_x, pen_y).ok()?;
        let image = context.get_image_data(0.0, 0.0, width, height).ok()?;
        let mut data = image.data().0;
        if data.as_chunks::<4>().0.iter().all(|pixel| pixel[3] == 0) {
            return None;
        }
        premultiply(&mut data);
        Some(Sprite {
            width: u16::try_from(w).ok()?,
            height: u16::try_from(h).ok()?,
            left: -(pen_x as i32),
            top: -(pen_y as i32),
            data,
        })
    }
}

fn get(value: &JsValue, key: &str) -> JsValue {
    Reflect::get(value, &JsValue::from_str(key)).unwrap_or(JsValue::UNDEFINED)
}

fn number(value: &JsValue, key: &str) -> f32 {
    get(value, key).as_f64().unwrap_or(0.0) as f32
}

fn point(value: &JsValue) -> [f32; 2] {
    let array = Array::from(value);
    [
        array.get(0).as_f64().unwrap_or(0.0) as f32,
        array.get(1).as_f64().unwrap_or(0.0) as f32,
    ]
}

/// Paint: `0xRRGGBBAA`, `"current"`, or `{ from: [x, y], to: [x, y], stops: [[offset, 0xRRGGBBAA], ...] }`.
fn paint(value: JsValue) -> Option<Paint> {
    if let Some(color) = value.as_f64() {
        return Some(Paint::Solid(rgba(color as u32)));
    }
    if value.as_string().as_deref() == Some("current") {
        return Some(Paint::Current);
    }
    if !value.is_object() {
        return None;
    }
    let stops = Array::from(&get(&value, "stops"))
        .iter()
        .map(|stop| {
            let pair = Array::from(&stop);
            (
                pair.get(0).as_f64().unwrap_or(0.0) as f32,
                rgba(pair.get(1).as_f64().unwrap_or(0.0) as u32),
            )
        })
        .collect();
    Some(Paint::Linear(LinearGradient {
        from: point(&get(&value, "from")),
        to: point(&get(&value, "to")),
        stops,
    }))
}

/// Decode a vector icon definition: `{ viewBox: [x, y, w, h], layers: [{ path, fill?, evenOdd?, stroke?, strokeWidth?, cap?, join?, blur?, clip? }] }`
/// with `cap` one of `butt|round|square` and `join` one of `miter|round|bevel`.
pub fn vector_icon(value: &JsValue) -> Result<VectorIcon, JsError> {
    let view_box = Array::from(&get(value, "viewBox"));
    if view_box.length() != 4 {
        return Err(JsError::new("icon viewBox needs four numbers"));
    }
    let view_box = [0, 1, 2, 3].map(|index| view_box.get(index).as_f64().unwrap_or(0.0) as f32);
    let layers = Array::from(&get(value, "layers"))
        .iter()
        .filter_map(|layer| {
            let path = get(&layer, "path").as_string()?;
            let cap = match get(&layer, "cap").as_string().as_deref() {
                Some("round") => Cap::Round,
                Some("square") => Cap::Square,
                _ => Cap::Butt,
            };
            let join = match get(&layer, "join").as_string().as_deref() {
                Some("round") => Join::Round,
                Some("bevel") => Join::Bevel,
                _ => Join::Miter,
            };
            Some(VectorLayer {
                path,
                fill: paint(get(&layer, "fill")),
                even_odd: get(&layer, "evenOdd").as_bool().unwrap_or(false),
                stroke: paint(get(&layer, "stroke")),
                stroke_width: number(&layer, "strokeWidth"),
                cap,
                join,
                blur: number(&layer, "blur"),
                clip: get(&layer, "clip").as_string(),
            })
        })
        .collect();
    Ok(VectorIcon { view_box, layers })
}
