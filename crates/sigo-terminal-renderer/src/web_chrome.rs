//! Wasm glue for native pane chrome (SIGO-529): the browser fallback rasterizer for UI text clusters the bundled fonts cannot draw (CJK,
//! color emoji), the page-wide UI text engine shared by layout measurement and drawing, and the decoder for vector icon definitions.

use std::cell::RefCell;

use js_sys::{Array, Float32Array, Object, Reflect};
use swash::zeno::{Cap, Join};
use wasm_bindgen::prelude::*;
use web_sys::{OffscreenCanvas, OffscreenCanvasRenderingContext2d};

use crate::atlas::Bitmap;
use crate::chrome::{LinearGradient, Paint, Rgba, VectorIcon, VectorLayer};
use crate::chrome_text::{UiPlatform, UiText};
use crate::font::premultiply;

/// Transparent margin around a fallback cluster so antialiasing and overhanging ink are kept whole.
const PAD: f64 = 2.0;

/// Unpack `0xRRGGBBAA`.
pub fn rgba(value: u32) -> Rgba {
    value.to_be_bytes()
}

/// Draws fallback clusters on an OffscreenCanvas 2D in the UI font family (white, read back as coverage or premultiplied color), like the
/// terminal's platform glyph rasterizer.
pub struct CanvasUiPlatform {
    canvas: OffscreenCanvas,
    context: OffscreenCanvasRenderingContext2d,
    family: String,
}

impl CanvasUiPlatform {
    fn new() -> Result<Self, JsValue> {
        let canvas = OffscreenCanvas::new(64, 64)?;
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
        Ok(Self {
            canvas,
            context,
            family: "system-ui, sans-serif".into(),
        })
    }

    fn font(&self, bold: bool, size: f32) {
        let weight = if bold { 600 } else { 400 };
        self.context
            .set_font(&format!("{weight} {size}px {}", self.family));
    }
}

/// Whether pixels drawn in white are colored (emoji): any opaque pixel whose color is noticeably non-white.
pub(crate) fn is_colored(rgba: &[u8]) -> bool {
    rgba.as_chunks::<4>().0.iter().any(|pixel| {
        let [r, g, b, a] = *pixel;
        a > 32 && (r.min(g).min(b) < 224)
    })
}

impl UiPlatform for CanvasUiPlatform {
    fn advance(&mut self, text: &str, bold: bool, size: f32) -> f32 {
        self.font(bold, size);
        self.context
            .measure_text(text)
            .map_or(0.0, |metrics| metrics.width() as f32)
    }

    fn rasterize(&mut self, text: &str, bold: bool, size: f32) -> Option<Bitmap> {
        let context = &self.context;
        let _ = context.set_transform(1.0, 0.0, 0.0, 1.0, 0.0, 0.0);
        self.font(bold, size);
        context.set_text_baseline("alphabetic");
        context.set_text_align("left");
        let metrics = context.measure_text(text).ok()?;
        let overhang = metrics.actual_bounding_box_left().max(0.0).ceil();
        let ascent = metrics.actual_bounding_box_ascent().max(0.0).ceil();
        let descent = metrics.actual_bounding_box_descent().max(0.0).ceil();
        let width =
            (metrics.width().max(metrics.actual_bounding_box_right()) + overhang + 2.0 * PAD)
                .ceil();
        let height = (ascent + descent + 2.0 * PAD).ceil();
        if !(width >= 1.0 && height >= 1.0) || width > 1024.0 || height > 1024.0 {
            return None;
        }
        let (w, h) = (width as u32, height as u32);
        if self.canvas.width() < w || self.canvas.height() < h {
            self.canvas.set_width(self.canvas.width().max(w));
            self.canvas.set_height(self.canvas.height().max(h));
            // Resizing resets the context state.
            self.font(bold, size);
            context.set_text_baseline("alphabetic");
            context.set_text_align("left");
        }
        context.clear_rect(0.0, 0.0, width, height);
        context.set_fill_style_str("#ffffff");
        let pen_x = PAD + overhang;
        let pen_y = PAD + ascent;
        context.fill_text(text, pen_x, pen_y).ok()?;
        let image = context.get_image_data(0.0, 0.0, width, height).ok()?;
        let mut rgba = image.data().0;
        let color = is_colored(&rgba);
        let data = if color {
            premultiply(&mut rgba);
            rgba
        } else {
            rgba.as_chunks::<4>()
                .0
                .iter()
                .map(|pixel| pixel[3])
                .collect()
        };
        if !color && data.iter().all(|alpha| *alpha == 0) {
            return None;
        }
        Some(Bitmap {
            width: u16::try_from(w).ok()?,
            height: u16::try_from(h).ok()?,
            left: -(pen_x as i16),
            top: pen_y as i16,
            color,
            data,
        })
    }
}

/// The page's UI text engine (main thread only): layout measurement and every surface's chrome text use the same fonts and fallback.
pub struct UiTextEngine {
    pub text: UiText,
    pub platform: CanvasUiPlatform,
}

thread_local! {
    static UI_TEXT: RefCell<Option<UiTextEngine>> = const { RefCell::new(None) };
}

/// Run `f` with the page's UI text engine (created on first use).
pub fn with_ui_text<T>(f: impl FnOnce(&mut UiTextEngine) -> T) -> Result<T, JsValue> {
    UI_TEXT.with(|cell| {
        let mut slot = cell.borrow_mut();
        if slot.is_none() {
            *slot = Some(UiTextEngine {
                text: UiText::new(),
                platform: CanvasUiPlatform::new()?,
            });
        }
        let engine = slot
            .as_mut()
            .ok_or_else(|| JsValue::from_str("UI text engine unavailable"))?;
        Ok(f(engine))
    })
}

/// Advance width (CSS pixels) of a title bar run at `size` CSS pixels, exactly as the renderer lays it out (SIGO-529).
#[wasm_bindgen(js_name = chromeTextWidth)]
pub fn chrome_text_width(text: &str, bold: bool, size: f32) -> Result<f32, JsError> {
    with_ui_text(|engine| engine.text.measure(&mut engine.platform, text, bold, size))
        .map_err(|error| JsError::new(&format!("{error:?}")))
}

/// UI font ascent and descent (CSS pixels, both positive) at `size` CSS pixels.
#[wasm_bindgen(js_name = chromeTextMetrics)]
pub fn chrome_text_metrics(size: f32) -> Result<Float32Array, JsError> {
    let (ascent, descent) = with_ui_text(|engine| engine.text.metrics(size))
        .map_err(|error| JsError::new(&format!("{error:?}")))?;
    Ok(Float32Array::from(&[ascent, descent][..]))
}

/// CSS font-family list the platform fallback draws uncovered clusters (CJK, emoji) with: the UI font tokens.
#[wasm_bindgen(js_name = setChromeFallbackFamily)]
pub fn set_chrome_fallback_family(family: &str) -> Result<(), JsError> {
    with_ui_text(|engine| {
        // Fallback glyphs cached in the previous family are dropped when surfaces clear their chrome with the new tokens.
        engine.platform.family.clear();
        engine.platform.family.push_str(family);
    })
    .map_err(|error| JsError::new(&format!("{error:?}")))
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
