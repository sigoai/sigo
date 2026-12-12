//! Wasm target: draws page `<canvas>` elements on the main thread with WebGPU (ADR-0018/0028, main-thread submission). See `src/core.ts` on the JS side.
//!
//! One [`WebDevice`] per renderer module (one GPUDevice, one pipeline set); panes ([`WebRenderer`]) all open on a
//! single surface ([`WebSurface`], ADR-0028, SIGO-286) and draw onto the same canvas. Falls back to WebGL2 when WebGPU
//! is unavailable: the GL context is bound to the canvas, one GL context per surface ([`WebSurface::create_webgl2`],
//! SIGO-292), hosting all panes and the shared glyph atlas.
//!
//! Glyphs are shaped and rasterized by the Rust font stack ([`crate::font`], SIGO-184: built-in JetBrains Mono +
//! local fonts passed from the main thread via `queryLocalFonts`; geometric glyphs are drawn per cell); grapheme
//! clusters missing from the font stack (CJK, color emoji, local fonts whose bytes cannot be read) are rasterized
//! on an OffscreenCanvas 2D using the browser font stack and read back into the atlas (color ones go to color pages).

use std::cell::RefCell;
use std::rc::{Rc, Weak};
use std::sync::Arc;

use js_sys::{Function, Object, Promise, Reflect};
use wasm_bindgen::prelude::*;
use web_sys::{HtmlCanvasElement, OffscreenCanvas, OffscreenCanvasRenderingContext2d};

use crate::atlas::{Atlas, Bitmap, GlyphStyle, Rasterizer};
use crate::chrome::ChromeOp;
use crate::color::{Rgb, Theme};
use crate::font::{FontStack, premultiply};
use crate::gpu::{GpuRenderer, GpuShared, request_device, sanitize_scale};
use crate::gpu_chrome::{ChromeDraw, ChromeLayer};
use crate::gpu_glyphs::GlyphPages;
use crate::gpu_kitty::ImageStamp;
use crate::grid::Grid;
use crate::overlay::{LinkSpan, Overlay, Scrollbar, SelectionColors, Span};
use crate::scene::{CursorLook, CursorStyle, Inputs, Metrics, Scene};
use crate::web_chrome::{is_colored, rgba, vector_icon, with_ui_text};

fn js_error(message: impl std::fmt::Display) -> JsError {
    JsError::new(&message.to_string())
}

fn js_value_error(value: JsValue) -> JsError {
    js_error(value.as_string().unwrap_or_else(|| format!("{value:?}")))
}

fn clamp_u16(value: u32) -> u16 {
    u16::try_from(value).unwrap_or(u16::MAX)
}

fn method(target: &JsValue, name: &str) -> Result<Function, JsError> {
    Reflect::get(target, &name.into())
        .map_err(js_value_error)?
        .dyn_into::<Function>()
        .map_err(|_| js_error(format!("缺少方法 {name}")))
}

/// Browser's preferred canvas format (`navigator.gpu.getPreferredCanvasFormat()`).
fn preferred_format() -> Result<(wgpu::TextureFormat, &'static str), JsError> {
    let navigator = Reflect::get(&js_sys::global(), &"navigator".into()).map_err(js_value_error)?;
    let gpu = Reflect::get(&navigator, &"gpu".into()).map_err(js_value_error)?;
    if gpu.is_undefined() {
        return Err(js_error("没有 WebGPU（navigator.gpu）"));
    }
    let name = method(&gpu, "getPreferredCanvasFormat")?
        .call0(&gpu)
        .map_err(js_value_error)?;
    Ok(match name.as_string().as_deref() {
        Some("rgba8unorm") => (wgpu::TextureFormat::Rgba8Unorm, "rgba8unorm"),
        _ => (wgpu::TextureFormat::Bgra8Unorm, "bgra8unorm"),
    })
}

/// A WebGPU canvas: manages `GPUCanvasContext` directly instead of wgpu's `Surface`--wgpu resets the canvas
/// width/height on every `configure`, whereas the single-canvas surface requires keeping canvas pixel dimensions
/// unchanged while dragging windows or split dividers (no stretched frames); size is fixed at creation and replaced when growing.
///
/// The canvas is an in-page `<canvas>` (main-thread submission, ADR-0028).
struct CanvasTarget {
    canvas: JsValue,
    context: JsValue,
    get_current_texture: Function,
}

/// Pixel width and height of the canvas.
fn canvas_size(canvas: &JsValue) -> (u32, u32) {
    let read = |name: &str| {
        Reflect::get(canvas, &name.into())
            .ok()
            .and_then(|value| value.as_f64())
            .map_or(1, |value| value.max(1.0) as u32)
    };
    (read("width"), read("height"))
}

impl CanvasTarget {
    /// premultiplied: the single canvas is transparent outside panes, showing the page underneath.
    fn new(canvas: JsValue, device: &wgpu::Device, format: &str) -> Result<Self, JsError> {
        let get_context = method(&canvas, "getContext")?;
        let context = get_context
            .call1(&canvas, &"webgpu".into())
            .map_err(js_value_error)?;
        if context.is_null() || context.is_undefined() {
            return Err(js_error("画布取不到 webgpu 上下文"));
        }
        let raw_device = device
            .as_webgpu()
            .ok_or_else(|| js_error("设备不在 WebGPU 后端上"))?;
        let configuration = Object::new();
        Reflect::set(&configuration, &"device".into(), raw_device).map_err(js_value_error)?;
        Reflect::set(&configuration, &"format".into(), &format.into()).map_err(js_value_error)?;
        Reflect::set(&configuration, &"alphaMode".into(), &"premultiplied".into())
            .map_err(js_value_error)?;
        Reflect::set(
            &configuration,
            &"usage".into(),
            &f64::from(wgpu::TextureUsages::RENDER_ATTACHMENT.bits()).into(),
        )
        .map_err(js_value_error)?;
        method(&context, "configure")?
            .call1(&context, &configuration)
            .map_err(js_value_error)?;
        let get_current_texture = method(&context, "getCurrentTexture")?;
        Ok(Self {
            canvas,
            context,
            get_current_texture,
        })
    }

    /// Current frame's surface texture wrapped as a wgpu texture.
    fn current(
        &self,
        device: &wgpu::Device,
        format: wgpu::TextureFormat,
    ) -> Result<wgpu::Texture, JsError> {
        let texture = self
            .get_current_texture
            .call0(&self.context)
            .map_err(js_value_error)?
            .unchecked_into::<wgpu::webgpu::GpuTexture>();
        let (width, height) = canvas_size(&self.canvas);
        Ok(device.create_texture_from_webgpu_handle(
            texture,
            &wgpu::TextureDescriptor {
                label: Some("canvas"),
                size: wgpu::Extent3d {
                    width,
                    height,
                    depth_or_array_layers: 1,
                },
                mip_level_count: 1,
                sample_count: 1,
                dimension: wgpu::TextureDimension::D2,
                format,
                usage: wgpu::TextureUsages::RENDER_ATTACHMENT,
                view_formats: &[],
            },
            None,
        ))
    }
}

struct CanvasRasterizer {
    canvas: OffscreenCanvas,
    context: OffscreenCanvasRenderingContext2d,
    font_family: String,
    font_size: f32,
    baseline: f32,
    dpr: f32,
}

impl CanvasRasterizer {
    fn new() -> Result<Self, JsValue> {
        let canvas = OffscreenCanvas::new(64, 64)?;
        // Every new glyph reads pixels back: willReadFrequently keeps the canvas on the CPU so readback skips waiting on the GPU.
        let options = Object::new();
        Reflect::set(&options, &"willReadFrequently".into(), &JsValue::TRUE)?;
        let context = canvas
            .get_context_with_context_options("2d", &options)?
            .ok_or_else(|| JsValue::from_str("取不到 2d 上下文"))?
            .dyn_into::<OffscreenCanvasRenderingContext2d>()?;
        // Chromium on macOS thickens canvas text via CoreText stroke dilation by default; the existing renderer turns
        // it off on visible canvases with `-webkit-font-smoothing: antialiased`. Offscreen canvases have no CSS styles,
        // so geometricPrecision yields the same grayscale antialiasing (measured ink values match antialiased byte-for-byte);
        // browsers that do not recognize this property ignore it.
        Reflect::set(
            &context,
            &"textRendering".into(),
            &"geometricPrecision".into(),
        )?;
        Ok(Self {
            canvas,
            context,
            font_family: "monospace".into(),
            font_size: 15.0,
            baseline: 13.0,
            dpr: 1.0,
        })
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
        let context = &self.context;
        let dpr = f64::from(self.dpr);
        let _ = context.set_transform(1.0, 0.0, 0.0, 1.0, 0.0, 0.0);
        context.clear_rect(0.0, 0.0, f64::from(w), f64::from(h));
        // Same as CanvasRenderer: canvas is scaled by DPR, font is in CSS pixels, baseline at cell `baseline`.
        let _ = context.set_transform(dpr, 0.0, 0.0, dpr, 0.0, 0.0);
        let italic = if style.italic() { "italic " } else { "" };
        let bold = if style.bold() { "bold " } else { "" };
        context.set_font(&format!(
            "{italic}{bold}{}px {}",
            self.font_size, self.font_family
        ));
        context.set_text_baseline("alphabetic");
        context.set_text_align("left");
        context.set_fill_style_str("#ffffff");
        context
            .fill_text(text, 0.0, f64::from(self.baseline))
            .ok()?;
        let image = context
            .get_image_data(0.0, 0.0, f64::from(w), f64::from(h))
            .ok()?;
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
            width,
            height,
            left: 0,
            top: 0,
            color,
            data,
        })
    }
}

fn install_panic_hook() {
    static HOOK: std::sync::Once = std::sync::Once::new();
    HOOK.call_once(|| {
        std::panic::set_hook(Box::new(|info| {
            web_sys::console::error_1(&format!("渲染器 panic：{info}").into());
        }));
    });
}

/// WebGPU device for the renderer module: all panes share the device, queue, pipelines, and glyph atlas registry (SIGO-187, SIGO-462).
#[wasm_bindgen]
pub struct WebDevice {
    shared: GpuShared,
    format_name: &'static str,
    /// Device-wide glyph atlas registry: all WebGPU surfaces on this device share glyph pages and font caches by [`GlyphSetKey`].
    registry: Rc<RefCell<Registry>>,
    /// Staging queue for merging multiple surfaces in the same batch into one `queue.submit` (`None` outside batch mode).
    pending_submits: Rc<RefCell<Option<Vec<wgpu::CommandBuffer>>>>,
}

#[wasm_bindgen]
impl WebDevice {
    /// Create the WebGPU device and pipelines; rejects if no WebGPU adapter is available (caller falls back to WebGL2).
    pub async fn create() -> Result<WebDevice, JsError> {
        install_panic_hook();
        let instance = wgpu::Instance::new(wgpu::InstanceDescriptor {
            backends: wgpu::Backends::BROWSER_WEBGPU,
            ..wgpu::InstanceDescriptor::new_without_display_handle()
        });
        let (format, format_name) = preferred_format()?;
        let (_adapter, device, queue) = request_device(&instance, None).await.map_err(js_error)?;
        Ok(WebDevice {
            shared: GpuShared::new(device, queue, format),
            format_name,
            registry: Rc::default(),
            pending_submits: Rc::new(RefCell::new(None)),
        })
    }

    /// Single canvas (SIGO-286): create a shared surface on this device for a `<canvas>` where all panes draw.
    pub fn surface(&self, canvas: JsValue) -> Result<WebSurface, JsError> {
        let target = CanvasTarget::new(canvas, self.shared.device(), self.format_name)?;
        Ok(WebSurface {
            shared: self.shared.clone(),
            target: SurfaceTarget::Canvas {
                target,
                format_name: self.format_name,
            },
            registry: Rc::clone(&self.registry),
            frame: None,
            pending_submits: Some(Rc::clone(&self.pending_submits)),
            chrome: self.shared.chrome(),
        })
    }

    /// Start a draw batch: `finish()` on surfaces of this device stages command buffers until [`Self::end_batch`] submits them together.
    #[wasm_bindgen(js_name = beginBatch)]
    pub fn begin_batch(&self) {
        let mut slot = self.pending_submits.borrow_mut();
        if slot.is_none() {
            *slot = Some(Vec::new());
        }
    }

    /// End the draw batch and submit all staged command buffers at once.
    #[wasm_bindgen(js_name = endBatch)]
    pub fn end_batch(&self) {
        if let Some(buffers) = self.pending_submits.borrow_mut().take()
            && !buffers.is_empty()
        {
            self.shared.queue().submit(buffers);
        }
    }

    /// Take any error reported by the device (validation error, device lost), or `undefined` if none. Errors apply to all panes sharing the device.
    #[wasm_bindgen(js_name = takeError)]
    pub fn take_error(&self) -> Option<String> {
        self.shared.take_error()
    }

    /// Resolves when all submitted GPU work has finished (used to measure true per-frame duration).
    #[wasm_bindgen(js_name = gpuIdle)]
    pub fn gpu_idle(&self) -> Promise {
        gpu_idle(&self.shared)
    }
}

fn gpu_idle(shared: &GpuShared) -> Promise {
    match shared.queue().as_webgpu() {
        Some(queue) => queue.on_submitted_work_done().unchecked_into(),
        // WebGL2: submission executes synchronously into the GL command stream with no completion signal to await.
        None => Promise::resolve(&JsValue::UNDEFINED),
    }
}

/// A local font file (read on the main thread via `queryLocalFonts`), registered once per renderer module so panes share the same bytes.
#[wasm_bindgen]
pub struct LocalFont {
    bytes: Arc<[u8]>,
    family: String,
    style: u8,
}

#[wasm_bindgen]
impl LocalFont {
    #[wasm_bindgen(constructor)]
    pub fn new(bytes: Vec<u8>, family: String, style: u8) -> LocalFont {
        LocalFont {
            bytes: Arc::from(bytes),
            family,
            style,
        }
    }
}

/// A pane on the single canvas: owns no canvas of its own and draws into the shared surface via [`WebSurface::draw_pane`].
#[wasm_bindgen]
pub struct WebRenderer {
    gpu: Rc<RefCell<GpuRenderer>>,
    grid: Grid,
    alternate_screen: bool,
    scene: Scene,
    /// Glyph atlas, font stack, and browser glyph rasterizer: shared by panes with identical glyph metrics in `registry` (SIGO-286, SIGO-462).
    glyphs: Option<Rc<RefCell<GlyphCache>>>,
    /// Device-level (WebGPU) or surface-level (WebGL2) atlas registry: panes with identical glyph metrics share one atlas.
    registry: Rc<RefCell<Registry>>,
    /// Atlas reset count when the scene was last built: rebuild the whole screen if another pane cleared the atlas.
    glyph_generation: u64,
    /// Just switched to another atlas: rebuild the glyph bind group on the next frame.
    glyphs_switched: bool,
    theme: Theme,
    metrics: Metrics,
    cursor: CursorLook,
    overlay: Overlay,
    /// Metrics the kitty placement geometry was last built with (SIGO-304).
    kitty_metrics: Option<Metrics>,
}

impl WebRenderer {
    fn new(shared: &GpuShared, registry: Rc<RefCell<Registry>>) -> Result<WebRenderer, JsError> {
        let gpu = Rc::new(RefCell::new(GpuRenderer::new(
            shared,
            shared.empty_glyph_pages(),
        )));
        Ok(WebRenderer {
            gpu,
            grid: Grid::default(),
            alternate_screen: false,
            scene: Scene::default(),
            glyphs: None,
            registry,
            glyph_generation: 0,
            glyphs_switched: false,
            theme: Theme::default(),
            metrics: Metrics::default(),
            cursor: CursorLook::default(),
            overlay: Overlay::default(),
            kitty_metrics: None,
        })
    }

    fn ensure_glyphs(&mut self) -> Result<Rc<RefCell<GlyphCache>>, JsError> {
        if let Some(glyphs) = &self.glyphs {
            return Ok(Rc::clone(glyphs));
        }
        let shared = self.gpu.borrow().shared().clone();
        let glyphs = Rc::new(RefCell::new(GlyphCache::new(&shared, None)?));
        self.glyphs = Some(Rc::clone(&glyphs));
        self.glyphs_switched = true;
        Ok(glyphs)
    }
}

#[wasm_bindgen]
impl WebRenderer {
    /// Font and cell metrics (CSS pixels, measured by the terminal view) and DPR. Switches to a shared atlas matching these
    /// metrics (creating one if missing) and redraws the full screen on change.
    /// Returns true if switched to a newly created atlas so the caller knows to register local fonts on it.
    #[wasm_bindgen(js_name = setMetrics)]
    pub fn set_metrics(
        &mut self,
        cell_width: f32,
        cell_height: f32,
        baseline: f32,
        dpr: f32,
        font_size: f32,
        font_family: String,
    ) -> Result<bool, JsError> {
        let metrics = Metrics {
            cell_width,
            cell_height,
            baseline,
            dpr,
        };
        let key = GlyphSetKey {
            metrics,
            font_size,
            font_family,
        };
        if metrics == self.metrics
            && self
                .glyphs
                .as_ref()
                .is_some_and(|glyphs| glyphs.borrow().key.as_ref() == Some(&key))
        {
            return Ok(false);
        }
        self.metrics = metrics;
        self.grid.invalidate();
        let shared = self.gpu.borrow().shared().clone();
        let (glyphs, fresh) = self.registry.borrow_mut().glyphs(key, &shared)?;
        self.glyphs = Some(glyphs);
        self.glyphs_switched = true;
        Ok(fresh)
    }

    /// Begin syncing local-font batch `generation` onto this pane's shared glyph cache.
    /// Returns `false` when the shared cache already holds `generation` so new panes joining an existing shared atlas neither
    /// duplicate font faces nor clear the shared atlas; otherwise clears prior local faces, resets the atlas once, and returns `true`.
    #[wasm_bindgen(js_name = beginLocalFonts)]
    pub fn begin_local_fonts(&mut self, generation: u32) -> Result<bool, JsError> {
        let glyphs = self.ensure_glyphs()?;
        let mut glyphs = glyphs.borrow_mut();
        if glyphs.local_font_generation == generation {
            return Ok(false);
        }
        glyphs.local_font_generation = generation;
        glyphs.fonts.clear_local();
        glyphs.atlas.reset();
        self.grid.invalidate();
        Ok(true)
    }

    /// Register a local font ([`LocalFont`] created once in the renderer module; bytes are shared across panes). Errors if the font is unusable (caller skips it).
    #[wasm_bindgen(js_name = addFont)]
    pub fn add_font(&mut self, font: &LocalFont) -> Result<(), JsError> {
        let glyphs = self.ensure_glyphs()?;
        let mut glyphs = glyphs.borrow_mut();
        if glyphs
            .fonts
            .has_shared_face(&font.bytes, &font.family, font.style)
        {
            return Ok(());
        }
        glyphs
            .fonts
            .add_shared_face(Arc::clone(&font.bytes), &font.family, font.style)
            .map_err(js_error)?;
        glyphs.atlas.reset();
        self.grid.invalidate();
        Ok(())
    }

    /// Remove all local fonts (re-registered by the main thread when font settings change).
    #[wasm_bindgen(js_name = clearFonts)]
    pub fn clear_fonts(&mut self) {
        let Some(glyphs) = &self.glyphs else {
            return;
        };
        let mut glyphs = glyphs.borrow_mut();
        glyphs.local_font_generation = 0;
        glyphs.fonts.clear_local();
        glyphs.atlas.reset();
        self.grid.invalidate();
    }

    /// Theme colors (0xRRGGBB): default foreground, pane background, cursor color, and 16-color palette. Like the view's screen model,
    /// 0 for foreground or palette entries means "not provided by theme" and uses defaults (foreground 0xcccccc, xterm 16 colors).
    #[wasm_bindgen(js_name = setTheme)]
    pub fn set_theme(&mut self, foreground: u32, background: u32, cursor: u32, palette: &[u32]) {
        let mut theme = Theme {
            foreground: Rgb::from_u32(if foreground == 0 {
                0xcccccc
            } else {
                foreground
            }),
            background: Rgb::from_u32(background),
            cursor: Rgb::from_u32(cursor),
            ..Theme::default()
        };
        for (slot, value) in theme.palette.iter_mut().zip(palette) {
            if *value != 0 {
                *slot = Rgb::from_u32(*value);
            }
        }
        if theme != self.theme {
            self.theme = theme;
            self.grid.invalidate();
        }
    }

    /// For events that change glyphs (such as font load completion): clear the atlas and re-rasterize the whole screen.
    #[wasm_bindgen(js_name = resetGlyphs)]
    pub fn reset_glyphs(&mut self) {
        if let Some(glyphs) = &self.glyphs {
            glyphs.borrow_mut().atlas.reset();
        }
        self.grid.invalidate();
    }

    /// Cursor appearance: 0 block, 1 bar, 2 underline; draws a hollow outline when unfocused.
    #[wasm_bindgen(js_name = setCursor)]
    pub fn set_cursor(&mut self, style: u8, focused: bool) {
        let style = match style {
            1 => CursorStyle::Bar,
            2 => CursorStyle::Underline,
            _ => CursorStyle::Block,
        };
        self.cursor = CursorLook { style, focused };
    }

    /// Selection background and foreground colors (0xRRGGBB, theme's selectionBackground / selectionForeground).
    #[wasm_bindgen(js_name = setSelectionColors)]
    pub fn set_selection_colors(&mut self, background: u32, foreground: u32) {
        let colors = SelectionColors {
            background: Rgb::from_u32(background),
            foreground: Rgb::from_u32(foreground),
        };
        if colors != self.overlay.selection_colors {
            self.overlay.selection_colors = colors;
            self.grid.invalidate();
        }
    }

    /// Cursor blink phase (on/off): updates only the cursor instance without rebuilding cells (cursor instance is independent of cells; see scene.rs).
    #[wasm_bindgen(js_name = setCursorBlink)]
    pub fn set_cursor_blink(&mut self, on: bool) {
        self.overlay.cursor_on = on;
    }

    /// Interactive overlay (SIGO-185, pushed as a whole from the main-thread terminal view): scrollback history
    /// (`history_rows` rows x `history_cols` cols; cell encoding in [`Overlay::set_history`]), selection `[start_row, start_col, end_row, end_col]`,
    /// hovered link `[row, start_col, end_col]`, scrollbar `[left, track_top, track_height, thumb_top, thumb_height, opacity, scrolled 0/1]`
    /// (CSS pixels), and preedit string (encoding in [`Overlay::set_preedit`]). Empty arrays omit that item. Rejects the whole call on invalid input.
    #[wasm_bindgen(js_name = setOverlay)]
    #[allow(clippy::too_many_arguments)]
    pub fn set_overlay(
        &mut self,
        history_rows: u16,
        history_cols: u16,
        history: &[u32],
        history_text: String,
        selection: &[u32],
        link: &[u32],
        scrollbar: &[f32],
        preedit: &[u32],
        preedit_text: String,
    ) -> Result<(), JsError> {
        // Optional 5th element indicates rectangular selection (SIGO-192).
        let span = |start_row, start_col, end_row, end_col, rectangle| Span {
            start_row: clamp_u16(start_row),
            start_col: clamp_u16(start_col),
            end_row: clamp_u16(end_row),
            end_col: clamp_u16(end_col),
            rectangle,
        };
        let selection = match *selection {
            [] => None,
            [start_row, start_col, end_row, end_col] => {
                Some(span(start_row, start_col, end_row, end_col, false))
            }
            [start_row, start_col, end_row, end_col, rectangle] => {
                Some(span(start_row, start_col, end_row, end_col, rectangle != 0))
            }
            _ => return Err(js_error("选区须为 4 或 5 个数")),
        };
        let link = match *link {
            [] => None,
            [row, start_col, end_col] => Some(LinkSpan {
                row: clamp_u16(row),
                start_col: clamp_u16(start_col),
                end_col: clamp_u16(end_col),
            }),
            _ => return Err(js_error("链接须为 3 个数")),
        };
        let scrollbar = match *scrollbar {
            [] => None,
            [
                left,
                track_top,
                track_height,
                thumb_top,
                thumb_height,
                opacity,
                scrolled,
            ] => Some(Scrollbar {
                left,
                track_top,
                track_height,
                thumb_top,
                thumb_height,
                opacity: opacity.clamp(0.0, 1.0),
                scrolled: scrolled > 0.0,
            }),
            _ => return Err(js_error("滚动条须为 7 个数")),
        };
        let mut next = self.overlay.clone();
        next.set_history(
            &mut self.grid,
            history_rows,
            history_cols,
            history,
            &history_text,
        )
        .map_err(js_error)?;
        next.set_preedit(&mut self.grid, preedit, &preedit_text)
            .map_err(js_error)?;
        next.selection = selection;
        next.link = link;
        next.scrollbar = scrollbar;
        // History and selection change cell appearance themselves, requiring a full-screen rebuild; link, scrollbar, and preedit
        // live in the overlay and are rewritten every frame. Skip rebuilding when history content is unchanged (only sub-row
        // scroll, link, or scrollbar changed, SIGO-192): most scrolling frames only update the shader translation.
        if !next.same_cells(&self.overlay) {
            self.grid.invalidate();
        }
        self.overlay = next;
        Ok(())
    }

    /// Sub-row scroll (SIGO-192): scrolls the viewport upward by `pixels` CSS pixels above the current history (less than one row;
    /// no-op if there is no row above). Call after [`Self::set_overlay`]. Only updates shader translation; rebuilds screen when entering/leaving between-rows state.
    #[wasm_bindgen(js_name = setScroll)]
    pub fn set_scroll(&mut self, pixels: f32) {
        let before = self.overlay.between_rows();
        self.overlay.set_scroll(pixels, self.metrics.cell_height);
        if before != self.overlay.between_rows() {
            self.grid.invalidate();
        }
        self.gpu.borrow_mut().set_scroll(self.overlay.scroll());
    }

    /// Search matches (SIGO-192): each `[start_row, start_col, end_row, end_col]` (viewport coords); `active` is current index (negative = none).
    /// Matches alter cell colors, so changes trigger a full-screen rebuild. Preserves prior state and errors on invalid input.
    #[wasm_bindgen(js_name = setMatches)]
    pub fn set_matches(&mut self, matches: &[u32], active: i32) -> Result<(), JsError> {
        let mut next = self.overlay.clone();
        next.set_matches(matches, usize::try_from(active).ok())
            .map_err(js_error)?;
        if !next.same_cells(&self.overlay) {
            self.grid.invalidate();
        }
        self.overlay = next;
        Ok(())
    }

    /// Predictive echo (SIGO-191, pushed from main-thread terminal view with the overlay): each glyph `[col, row, width | len << 16]`,
    /// concatenated text, and `cursor` as `[col, row]` (empty = leave cursor unchanged). Updates only overlay and cursor instances without rebuilding cells. Preserves prior state and errors on invalid input.
    #[wasm_bindgen(js_name = setPrediction)]
    pub fn set_prediction(
        &mut self,
        cells: &[u32],
        text: String,
        cursor: &[u32],
    ) -> Result<(), JsError> {
        let cursor = match *cursor {
            [] => None,
            [col, row] => Some((clamp_u16(col), clamp_u16(row))),
            _ => return Err(js_error("预测光标须为 2 个数")),
        };
        self.overlay
            .set_prediction(&mut self.grid, cells, &text, cursor)
            .map_err(js_error)
    }

    /// Screen SAB header (SIGO-285): grid size, cursor, mode bits, and active screen. Followed by per-row `applyRow`.
    #[wasm_bindgen(js_name = setScreen)]
    #[allow(clippy::too_many_arguments)]
    pub fn set_screen(
        &mut self,
        cols: u16,
        rows: u16,
        cursor_x: u16,
        cursor_y: u16,
        cursor_flags: u32,
        cursor_style: u32,
        modes: u32,
        alternate_screen: bool,
    ) {
        self.alternate_screen = alternate_screen;
        crate::packed::set_screen(
            &mut self.grid,
            &crate::packed::Screen {
                cols,
                rows,
                cursor_x,
                cursor_y,
                cursor_flags,
                cursor_style,
                modes,
            },
        );
    }

    /// One packed row from the screen SAB (cols * 4 u32s) and its extra area; errors on invalid input.
    #[wasm_bindgen(js_name = applyRow)]
    pub fn apply_row(&mut self, y: u16, cells: &[u32], extras: &[u32]) -> Result<(), JsError> {
        crate::packed::apply_packed_row(&mut self.grid, y, cells, extras).map_err(js_error)
    }

    /// Batch-write multiple packed rows to reduce JS-to-wasm boundary crossings and extra-area copies during full-screen scrolling; errors on invalid input.
    #[wasm_bindgen(js_name = applyRows)]
    pub fn apply_rows(
        &mut self,
        rows: &[u16],
        cells: &[u32],
        extras: &[u32],
        extra_spans: &[u32],
    ) -> Result<(), JsError> {
        crate::packed::apply_packed_rows(&mut self.grid, rows, cells, extras, extra_spans)
            .map_err(js_error)
    }

    pub fn cols(&self) -> u16 {
        self.grid.cols()
    }

    /// Text drawn on the viewport (top rows are history when scrolled back; trailing spaces per row and trailing blank rows trimmed): read by acceptance/dev probes to inspect what was drawn.
    pub fn text(&self) -> String {
        self.overlay.viewport_text(&self.grid)
    }

    pub fn rows(&self) -> u16 {
        self.grid.rows()
    }

    /// Prepare this frame's scene: rebuild dirty rows and upload only changed instances and newly rasterized glyphs (does not draw).
    /// On a single surface, prepare all panes before drawing them together.
    /// Returns true if this pane filled and cleared the shared atlas during preparation (other panes sharing the atlas must check `glyphsStale`).
    pub fn prepare(&mut self) -> Result<bool, JsError> {
        let glyphs = self.ensure_glyphs()?;
        let mut glyphs = glyphs.borrow_mut();
        let before_generation = glyphs.atlas.generation();
        if before_generation != self.glyph_generation {
            // Shared atlas was cleared by another pane: cell slot references in this pane are now stale.
            self.grid.invalidate();
        }
        let GlyphCache {
            atlas,
            fonts,
            rasterizer,
            pages,
            ..
        } = &mut *glyphs;
        let update = self.scene.update(
            &mut self.grid,
            &mut Inputs {
                theme: &self.theme,
                metrics: self.metrics,
                cursor: self.cursor,
                atlas,
                fonts,
                rasterizer,
                overlay: &self.overlay,
            },
        );
        let mut gpu = self.gpu.borrow_mut();
        gpu.upload_glyphs(pages, atlas, std::mem::take(&mut self.glyphs_switched));
        gpu.upload_instances(&self.scene, &update);
        let metrics_changed = self.kitty_metrics != Some(self.metrics);
        self.kitty_metrics = Some(self.metrics);
        gpu.upload_kitty(&self.metrics, metrics_changed);
        let after_generation = atlas.generation();
        self.glyph_generation = after_generation;
        Ok(after_generation != before_generation)
    }

    /// Pixels of kitty image `id` (8-bit straight-alpha RGBA, `width` x `height`; SIGO-304). `generation` and `frame` come from the
    /// parser worker: placements draw only with matching pixels, and pixels sent for `frame` survive placements read for older frames.
    #[wasm_bindgen(js_name = setKittyImage)]
    pub fn set_kitty_image(
        &mut self,
        id: u32,
        generation: u32,
        frame: u32,
        width: u32,
        height: u32,
        rgba: &[u8],
    ) {
        self.gpu.borrow_mut().set_kitty_image(
            id,
            ImageStamp { generation, frame },
            width,
            height,
            rgba,
        );
    }

    /// Kitty placements read with screen SAB frame `frame` (packed words, layout in `gpu_kitty`).
    #[wasm_bindgen(js_name = setKittyPlacements)]
    pub fn set_kitty_placements(&mut self, words: &[u32], frame: u32) {
        self.gpu.borrow_mut().set_kitty_placements(words, frame);
    }

    /// Drop every kitty image texture and placement (screen SAB replaced).
    #[wasm_bindgen(js_name = clearKitty)]
    pub fn clear_kitty(&mut self) {
        self.gpu.borrow_mut().clear_kitty();
    }

    /// Lines the view is scrolled back into history: kitty placements move with the text.
    #[wasm_bindgen(js_name = setKittyOffset)]
    pub fn set_kitty_offset(&mut self, offset: i32) {
        self.gpu.borrow_mut().set_kitty_offset(offset);
    }

    /// Shared atlas was cleared again after scene preparation (another pane filled the atlas in the same frame): must prepare again.
    #[wasm_bindgen(js_name = glyphsStale)]
    pub fn glyphs_stale(&self) -> bool {
        self.glyphs
            .as_ref()
            .is_some_and(|glyphs| glyphs.borrow().atlas.generation() != self.glyph_generation)
    }

    /// Take any error reported by this pane's device, or `undefined` if none.
    #[wasm_bindgen(js_name = takeError)]
    pub fn take_error(&self) -> Option<String> {
        self.gpu.borrow().shared().take_error()
    }

    /// Resolves when all submitted GPU work on this pane's device has finished.
    #[wasm_bindgen(js_name = gpuIdle)]
    pub fn gpu_idle(&self) -> Promise {
        gpu_idle(self.gpu.borrow().shared())
    }
}

/// Acquire the current frame texture for a WebGL2 surface; reconfigures and skips this frame (`None`) if outdated.
fn acquire(
    surface: &wgpu::Surface<'static>,
    config: &wgpu::SurfaceConfiguration,
    device: &wgpu::Device,
) -> Result<Option<wgpu::SurfaceTexture>, JsError> {
    match surface.get_current_texture() {
        wgpu::CurrentSurfaceTexture::Success(frame)
        | wgpu::CurrentSurfaceTexture::Suboptimal(frame) => Ok(Some(frame)),
        wgpu::CurrentSurfaceTexture::Outdated | wgpu::CurrentSurfaceTexture::Lost => {
            surface.configure(device, config);
            Ok(None)
        }
        wgpu::CurrentSurfaceTexture::Timeout | wgpu::CurrentSurfaceTexture::Occluded => Ok(None),
        wgpu::CurrentSurfaceTexture::Validation => Err(js_error("画布纹理校验失败")),
    }
}

/// Identity of a glyph atlas: only panes with identical cell metrics, font size, and font family share it.
#[derive(Clone, PartialEq)]
struct GlyphSetKey {
    metrics: Metrics,
    font_size: f32,
    font_family: String,
}

/// Glyph atlas (CPU slots + two GPU texture pages), font stack, and browser glyph rasterizer.
struct GlyphCache {
    key: Option<GlyphSetKey>,
    local_font_generation: u32,
    atlas: Atlas,
    fonts: FontStack,
    rasterizer: CanvasRasterizer,
    pages: GlyphPages,
}

impl GlyphCache {
    fn new(shared: &GpuShared, key: Option<GlyphSetKey>) -> Result<Self, JsError> {
        let (atlas_initial, atlas_limit) = shared.atlas_sizes();
        let mut cache = Self {
            key: None,
            local_font_generation: 0,
            atlas: Atlas::new(atlas_initial, atlas_limit),
            fonts: FontStack::new(),
            rasterizer: CanvasRasterizer::new().map_err(|error| js_error(format!("{error:?}")))?,
            pages: shared.glyph_pages(),
        };
        if let Some(key) = key {
            cache.configure(key);
        }
        Ok(cache)
    }

    /// Reconfigure for new metrics and font settings, clearing the atlas.
    fn configure(&mut self, key: GlyphSetKey) {
        let raster = &mut self.rasterizer;
        raster.font_size = key.font_size;
        raster.font_family.clone_from(&key.font_family);
        raster.baseline = key.metrics.baseline;
        raster.dpr = key.metrics.dpr;
        self.fonts.set_size(key.font_size * key.metrics.dpr);
        self.fonts.set_families(&key.font_family);
        self.atlas.reset();
        self.key = Some(key);
    }
}

/// Surface-level atlas registry: looks up the shared atlas by [`GlyphSetKey`]; released automatically via weak refs when no panes use it.
#[derive(Default)]
struct Registry {
    caches: Vec<Weak<RefCell<GlyphCache>>>,
}

impl Registry {
    /// Shared atlas for this key; creates a new one if missing (second return value is true).
    fn glyphs(
        &mut self,
        key: GlyphSetKey,
        shared: &GpuShared,
    ) -> Result<(Rc<RefCell<GlyphCache>>, bool), JsError> {
        self.caches.retain(|cache| cache.strong_count() > 0);
        for cache in &self.caches {
            if let Some(cache) = cache.upgrade()
                && cache.borrow().key.as_ref() == Some(&key)
            {
                return Ok((cache, false));
            }
        }
        let cache = Rc::new(RefCell::new(GlyphCache::new(shared, Some(key))?));
        self.caches.push(Rc::downgrade(&cache));
        Ok((cache, true))
    }
}

/// Backing target for the single surface.
enum SurfaceTarget {
    /// WebGPU: manages `GPUCanvasContext` directly (premultiplied, transparent outside panes); replaces the canvas on resize.
    Canvas {
        target: CanvasTarget,
        format_name: &'static str,
    },
    /// WebGL2 fallback: one GL context draws all panes; size is set via [`WebSurface::resize`].
    Gl {
        surface: wgpu::Surface<'static>,
        config: wgpu::SurfaceConfiguration,
    },
}

/// Pending pane draw to be recorded into the shared `RenderPass`.
struct PendingDraw {
    gpu: Rc<RefCell<GpuRenderer>>,
    clip: [u32; 4],
}

/// Frame in progress: surface texture, command encoder, and list of panes to merge into one pass.
struct SurfaceFrame {
    view: wgpu::TextureView,
    encoder: wgpu::CommandEncoder,
    size: (u32, u32),
    /// WebGL2: must be presented after drawing; WebGPU canvases present automatically when the task yields.
    present: Option<wgpu::SurfaceTexture>,
    draws: Vec<PendingDraw>,
    /// Native pane chrome (title bars, divider accent lines, SIGO-529) recorded after the panes in the same pass.
    chrome: Option<ChromeDraw>,
    cleared: bool,
}

impl SurfaceFrame {
    /// Merge pending pane draws into a single `RenderPass` (clears to transparent on first flush; `Load` only in the rare case of a repeated draw of the same pane).
    fn flush(&mut self) {
        let load = if self.cleared {
            wgpu::LoadOp::Load
        } else {
            self.cleared = true;
            wgpu::LoadOp::Clear(wgpu::Color::TRANSPARENT)
        };
        let mut pass = self.encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
            label: Some("terminal surface"),
            color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                view: &self.view,
                depth_slice: None,
                resolve_target: None,
                ops: wgpu::Operations {
                    load,
                    store: wgpu::StoreOp::Store,
                },
            })],
            depth_stencil_attachment: None,
            timestamp_writes: None,
            occlusion_query_set: None,
            multiview_mask: None,
        });
        for draw in self.draws.drain(..) {
            draw.gpu.borrow().record_pane(&mut pass, draw.clip);
        }
        if let Some(chrome) = self.chrome.take() {
            chrome.record(&mut pass, self.size);
        }
    }

    /// Record pending draws, immediately submit the command buffer, and swap to a fresh encoder: only triggered when
    /// the same pane is drawn twice in one frame, preventing subsequent `queue.write_buffer` calls from overwriting uniform/backdrop data from the first draw before submission.
    fn submit_partial(&mut self, shared: &GpuShared) {
        self.flush();
        let next = shared
            .device()
            .create_command_encoder(&wgpu::CommandEncoderDescriptor {
                label: Some("terminal surface"),
            });
        let completed = std::mem::replace(&mut self.encoder, next).finish();
        shared.queue().submit([completed]);
    }
}

/// Single-canvas surface (ADR-0028, SIGO-286): all main-area panes draw on the same canvas and GPU context, sharing
/// atlases among panes with identical glyph metrics.
/// Frame lifecycle: [`Self::begin`] acquires the frame texture -> each pane calls [`WebRenderer::prepare`], then
/// [`Self::draw_pane`] writes updated uniforms/backdrop and registers its clip rect -> [`Self::finish`] clears to
/// transparent and draws all panes in one `RenderPass`, submitting once.
#[wasm_bindgen]
pub struct WebSurface {
    shared: GpuShared,
    target: SurfaceTarget,
    registry: Rc<RefCell<Registry>>,
    frame: Option<SurfaceFrame>,
    pending_submits: Option<Rc<RefCell<Option<Vec<wgpu::CommandBuffer>>>>>,
    /// Native pane chrome: icon definitions, sprite page, UI text glyph atlas, and this frame's ops (SIGO-529).
    chrome: ChromeLayer,
}

#[wasm_bindgen]
impl WebSurface {
    /// WebGL2 fallback: create one GL device on this `<canvas>` shared by all panes.
    #[wasm_bindgen(js_name = createWebgl2)]
    pub async fn create_webgl2(canvas: JsValue) -> Result<WebSurface, JsError> {
        install_panic_hook();
        let (width, height) = canvas_size(&canvas);
        let instance = wgpu::Instance::new(wgpu::InstanceDescriptor {
            backends: wgpu::Backends::GL,
            ..wgpu::InstanceDescriptor::new_without_display_handle()
        });
        let target = wgpu::SurfaceTarget::Canvas(
            canvas
                .dyn_into::<HtmlCanvasElement>()
                .map_err(|_| js_error("须为 <canvas>"))?,
        );
        let surface = instance
            .create_surface(target)
            .map_err(|error| js_error(format!("取不到 WebGL2 画布：{error}")))?;
        let (adapter, device, queue) = request_device(&instance, Some(&surface))
            .await
            .map_err(js_error)?;
        let capabilities = surface.get_capabilities(&adapter);
        let format = capabilities
            .formats
            .iter()
            .copied()
            .find(|format| !format.is_srgb())
            .or_else(|| capabilities.formats.first().copied())
            .ok_or_else(|| js_error("WebGL2 画布没有可用格式"))?;
        let mut config = surface
            .get_default_config(&adapter, width, height)
            .ok_or_else(|| js_error("WebGL2 画布不能配置"))?;
        config.format = format;
        config.view_formats = vec![];
        if capabilities
            .alpha_modes
            .contains(&wgpu::CompositeAlphaMode::PreMultiplied)
        {
            config.alpha_mode = wgpu::CompositeAlphaMode::PreMultiplied;
        }
        surface.configure(&device, &config);
        let shared = GpuShared::new(device, queue, format);
        Ok(WebSurface {
            chrome: shared.chrome(),
            shared,
            target: SurfaceTarget::Gl { surface, config },
            registry: Rc::default(),
            frame: None,
            pending_submits: None,
        })
    }

    /// Backend name: `webgpu` or `webgl2`.
    pub fn backend(&self) -> String {
        match self.target {
            SurfaceTarget::Canvas { .. } => "webgpu",
            SurfaceTarget::Gl { .. } => "webgl2",
        }
        .into()
    }

    /// Open a pane on this surface (sharing device, pipelines, and atlas registry).
    pub fn pane(&self) -> Result<WebRenderer, JsError> {
        WebRenderer::new(&self.shared, Rc::clone(&self.registry))
    }

    /// Swap the canvas (WebGPU): the main thread creates a new canvas at the updated pixel size and passes it in.
    #[wasm_bindgen(js_name = setCanvas)]
    pub fn set_canvas(&mut self, canvas: JsValue) -> Result<(), JsError> {
        match &mut self.target {
            SurfaceTarget::Canvas {
                target,
                format_name,
            } => {
                *target = CanvasTarget::new(canvas, self.shared.device(), format_name)?;
                Ok(())
            }
            SurfaceTarget::Gl { .. } => Err(js_error("WebGL2 画面不换画布，改用 resize")),
        }
    }

    /// Change canvas pixel dimensions (WebGL2): reconfigures the `Surface`.
    pub fn resize(&mut self, width: u32, height: u32) -> Result<(), JsError> {
        match &mut self.target {
            SurfaceTarget::Gl { surface, config } => {
                let (width, height) = (width.max(1), height.max(1));
                if config.width != width || config.height != height {
                    config.width = width;
                    config.height = height;
                    surface.configure(self.shared.device(), config);
                }
                Ok(())
            }
            SurfaceTarget::Canvas { .. } => Err(js_error("WebGPU 画面换尺寸要换画布")),
        }
    }

    /// Begin a frame: acquires the surface texture and creates a command encoder (screen clear is merged into the sole `RenderPass` in [`Self::finish`]).
    /// Returns false when a WebGL2 surface is outdated (skip this frame and draw on the next).
    pub fn begin(&mut self) -> Result<bool, JsError> {
        let device = self.shared.device();
        let (texture, present) = match &mut self.target {
            SurfaceTarget::Canvas { target, .. } => {
                (target.current(device, self.shared.format())?, None)
            }
            SurfaceTarget::Gl { surface, config } => {
                let Some(frame) = acquire(surface, config, device)? else {
                    return Ok(false);
                };
                (frame.texture.clone(), Some(frame))
            }
        };
        let view = texture.create_view(&wgpu::TextureViewDescriptor::default());
        let encoder = device.create_command_encoder(&wgpu::CommandEncoderDescriptor {
            label: Some("terminal surface"),
        });
        self.frame = Some(SurfaceFrame {
            view,
            encoder,
            size: (texture.width(), texture.height()),
            present,
            draws: Vec::new(),
            chrome: None,
            cleared: false,
        });
        self.chrome.discard();
        Ok(true)
    }

    /// Register a pane in this frame's clip rect (`x, y, width, height` in device pixels, clipped to surface bounds) with
    /// grid origin at `origin_x, origin_y` (device pixels), corner radii (`tl, tr, br, bl` in device pixels), and visual content scale (`scale_x, scale_y`).
    /// The pane must already be prepared via [`WebRenderer::prepare`] and belong to this surface.
    #[wasm_bindgen(js_name = drawPane)]
    #[allow(clippy::too_many_arguments)]
    pub fn draw_pane(
        &mut self,
        pane: &mut WebRenderer,
        x: i32,
        y: i32,
        width: u32,
        height: u32,
        origin_x: f32,
        origin_y: f32,
        radius_tl: f32,
        radius_tr: f32,
        radius_br: f32,
        radius_bl: f32,
        scale_x: f32,
        scale_y: f32,
    ) -> Result<(), JsError> {
        let Some(frame) = &mut self.frame else {
            return Err(js_error("画面还没开始这一帧"));
        };
        let (limit_x, limit_y) = (i64::from(frame.size.0), i64::from(frame.size.1));
        let raw_x0 = i64::from(x);
        let raw_y0 = i64::from(y);
        let raw_x1 = raw_x0 + i64::from(width);
        let raw_y1 = raw_y0 + i64::from(height);
        let x0 = raw_x0.clamp(0, limit_x);
        let y0 = raw_y0.clamp(0, limit_y);
        let x1 = raw_x1.clamp(0, limit_x);
        let y1 = raw_y1.clamp(0, limit_y);
        let clip_val = |value: i64| u32::try_from(value).unwrap_or(0);
        let clip = [
            clip_val(x0),
            clip_val(y0),
            clip_val(x1 - x0),
            clip_val(y1 - y0),
        ];
        if clip[2] == 0 || clip[3] == 0 {
            return Ok(());
        }
        let scale = sanitize_scale([scale_x, scale_y]);
        // When the top-left of the clip rect is clipped by the surface edge, shift the scaled grid origin so in-bounds content stays in place.
        let origin = [
            origin_x * scale[0] - (x0 - raw_x0) as f32,
            origin_y * scale[1] - (y0 - raw_y0) as f32,
        ];
        // Drop corner rounding on any edge clipped against the surface boundary to avoid phantom rounded corners on clipped edges.
        let clipped_left = x0 > raw_x0;
        let clipped_top = y0 > raw_y0;
        let clipped_right = x1 < raw_x1;
        let clipped_bottom = y1 < raw_y1;
        let radius = [
            if clipped_left || clipped_top {
                0.0
            } else {
                radius_tl
            },
            if clipped_right || clipped_top {
                0.0
            } else {
                radius_tr
            },
            if clipped_right || clipped_bottom {
                0.0
            } else {
                radius_br
            },
            if clipped_left || clipped_bottom {
                0.0
            } else {
                radius_bl
            },
        ];
        // Guard: if the same pane is drawn twice in one frame, submit the current encoder and create a new one before overwriting its uniform/backdrop.
        if frame
            .draws
            .iter()
            .any(|draw| Rc::ptr_eq(&draw.gpu, &pane.gpu))
        {
            frame.submit_partial(&self.shared);
        }
        let background = if pane.alternate_screen {
            pane.theme.alternate_screen_background(&pane.grid)
        } else {
            pane.theme.background
        };
        if pane.gpu.borrow_mut().prepare_draw(
            clip,
            origin,
            radius,
            scale,
            background,
            &pane.metrics,
        ) {
            frame.draws.push(PendingDraw {
                gpu: Rc::clone(&pane.gpu),
                clip,
            });
        }
        Ok(())
    }

    /// Define (or replace) vector icon `id` for title bar chrome (SIGO-529); see [`crate::web_chrome::vector_icon`] for the shape.
    #[wasm_bindgen(js_name = defineIcon)]
    pub fn define_icon(&mut self, id: u32, icon: JsValue) -> Result<(), JsError> {
        self.chrome.define_icon(id, vector_icon(&icon)?);
        Ok(())
    }

    /// Drop all cached chrome sprites and text glyphs (design tokens, UI font, or DPR changed).
    #[wasm_bindgen(js_name = clearChrome)]
    pub fn clear_chrome(&mut self) {
        self.chrome.clear_sprites();
    }

    /// Draw a rounded rect above the panes this frame (device pixels): corner radii `tl, tr, br, bl`, `0xRRGGBBAA` fill, and an inside stroke.
    #[wasm_bindgen(js_name = chromeRect)]
    #[allow(clippy::too_many_arguments)]
    pub fn chrome_rect(
        &mut self,
        x: f32,
        y: f32,
        width: f32,
        height: f32,
        radius_tl: f32,
        radius_tr: f32,
        radius_br: f32,
        radius_bl: f32,
        fill: u32,
        stroke: u32,
        stroke_width: f32,
    ) {
        self.chrome.push(ChromeOp::Rect {
            rect: [x, y, width, height],
            radius: [radius_tl, radius_tr, radius_br, radius_bl],
            fill: rgba(fill),
            stroke: rgba(stroke),
            stroke_width,
        });
    }

    /// Draw a UI text run above the panes this frame through the glyph atlas: `size` device pixels, weight 600 when `bold`, `0xRRGGBBAA`
    /// color, pen at `x` / `baseline`, clipped to `[clip_left, clip_right)` (device pixels).
    #[wasm_bindgen(js_name = chromeText)]
    #[allow(clippy::too_many_arguments)]
    pub fn chrome_text(
        &mut self,
        text: String,
        size: f32,
        bold: bool,
        color: u32,
        x: f32,
        baseline: f32,
        clip_left: f32,
        clip_right: f32,
    ) {
        self.chrome.push(ChromeOp::Text {
            text,
            size,
            bold,
            color: rgba(color),
            x,
            baseline,
            clip: [clip_left, clip_right],
        });
    }

    /// Draw defined icon `id` above the panes this frame: `size` device pixels square at `x, y`, `currentColor` = `tint` (`0xRRGGBBAA`).
    #[wasm_bindgen(js_name = chromeIcon)]
    pub fn chrome_icon(&mut self, id: u32, x: f32, y: f32, size: u32, tint: u32) {
        self.chrome.push(ChromeOp::Icon {
            icon: id,
            x,
            y,
            size,
            tint: rgba(tint),
        });
    }

    /// Record the merged single `RenderPass` and submit this frame (in WebGPU batch mode, stages until `endBatch`; WebGL2 submits and presents immediately).
    pub fn finish(&mut self) {
        let Some(mut frame) = self.frame.take() else {
            self.chrome.discard();
            return;
        };
        let (chrome, shared) = (&mut self.chrome, &self.shared);
        frame.chrome = with_ui_text(|engine| {
            chrome.prepare(
                shared.device(),
                shared.queue(),
                frame.size,
                &mut engine.text,
                &mut engine.platform,
            )
        })
        .unwrap_or_else(|error| {
            web_sys::console::error_1(&error);
            chrome.discard();
            None
        });
        if !frame.cleared || !frame.draws.is_empty() || frame.chrome.is_some() {
            frame.flush();
        }
        let command = frame.encoder.finish();
        if frame.present.is_none()
            && let Some(pending) = &self.pending_submits
            && let Some(buffers) = pending.borrow_mut().as_mut()
        {
            buffers.push(command);
            return;
        }
        self.shared.queue().submit([command]);
        if let Some(present) = frame.present {
            self.shared.queue().present(present);
        }
    }

    /// Take any error reported by the device, or `undefined` if none.
    #[wasm_bindgen(js_name = takeError)]
    pub fn take_error(&self) -> Option<String> {
        self.shared.take_error()
    }

    /// Resolves when all submitted GPU work has finished.
    #[wasm_bindgen(js_name = gpuIdle)]
    pub fn gpu_idle(&self) -> Promise {
        gpu_idle(&self.shared)
    }
}
