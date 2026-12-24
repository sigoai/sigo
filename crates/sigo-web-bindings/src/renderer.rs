//! `TerminalRenderer` for JavaScript: one pane on one canvas.

use std::sync::Once;

use sigo_terminal_renderer::GlyphPages;
use sigo_terminal_renderer::atlas::Atlas;
use sigo_terminal_renderer::color::{Rgb, Theme};
use sigo_terminal_renderer::font::FontStack;
use sigo_terminal_renderer::gpu::{GpuRenderer, GpuShared, request_device};
use sigo_terminal_renderer::gpu_kitty::ImageStamp;
use sigo_terminal_renderer::grid::Grid;
use sigo_terminal_renderer::overlay::{LinkSpan, Overlay, Span};
use sigo_terminal_renderer::packed::{Screen, apply_packed_row, set_screen};
use sigo_terminal_renderer::preedit::{PreeditComposition, apply_preedit};
use sigo_terminal_renderer::scene::{CursorLook, Inputs, Metrics, Scene};
use sigo_terminal_renderer::shared_atlas::measure_cell_metrics;
use wasm_bindgen::prelude::*;
use web_sys::{HtmlCanvasElement, WebGl2RenderingContext, WebglLoseContext};

use crate::raster::CanvasRasterizer;

/// Words per packed cell and per row of extras, from `@sigo/terminal-vt/layout`.
const CELL_WORDS: usize = 4;
const EXTRA_WORDS: usize = 256;

/// GPU API to draw with.
#[wasm_bindgen]
#[derive(Clone, Copy)]
pub enum RendererBackend {
    WebGpu = "webgpu",
    WebGl2 = "webgl2",
}

fn fail(message: impl std::fmt::Display) -> JsError {
    JsError::new(&message.to_string())
}

fn install_panic_hook() {
    static HOOK: Once = Once::new();
    HOOK.call_once(|| {
        std::panic::set_hook(Box::new(|info| {
            web_sys::console::error_1(&format!("terminal engine panic: {info}").into());
        }));
    });
}

/// Reads the header fields the renderer needs, in the slot order of `INFO` in
/// `@sigo/terminal-vt/layout`.
fn screen_header(info: &[u32]) -> Option<Screen> {
    let &[
        cols,
        rows,
        _dirty_rows,
        _full,
        cursor_x,
        cursor_y,
        cursor_flags,
        cursor_style,
        modes,
        ..,
    ] = info
    else {
        return None;
    };
    Some(Screen {
        cols: u16::try_from(cols).ok()?,
        rows: u16::try_from(rows).ok()?,
        cursor_x: u16::try_from(cursor_x).ok()?,
        cursor_y: u16::try_from(cursor_y).ok()?,
        cursor_flags,
        cursor_style,
        modes,
    })
}

/// Draws one terminal pane on one canvas. All sizes are device pixels.
#[wasm_bindgen]
pub struct TerminalRenderer {
    canvas: HtmlCanvasElement,
    backend: RendererBackend,
    surface: wgpu::Surface<'static>,
    config: wgpu::SurfaceConfiguration,
    shared: GpuShared,
    gpu: GpuRenderer,
    pages: GlyphPages,
    /// The glyph pages still have to be bound for the first frame.
    pages_unbound: bool,
    atlas: Atlas,
    fonts: FontStack,
    rasterizer: CanvasRasterizer,
    grid: Grid,
    scene: Scene,
    overlay: Overlay,
    /// The last `setMatches` argument, to see changes.
    matches: Vec<u16>,
    preedit: Option<PreeditComposition>,
    /// Counts `setPlacements` calls.
    image_frame: u32,
    focused: bool,
    theme: Theme,
    metrics: Metrics,
}

#[wasm_bindgen]
impl TerminalRenderer {
    /// Creates a renderer for a canvas whose `width` and `height` are already set. A canvas that
    /// once gave out a WebGPU context never gives out a WebGL2 one, so choose the backend first
    /// (`preferredBackend`). `fontSize` is in CSS pixels; `dpr` is the device pixel ratio. Call
    /// `free()` when the pane closes, and hold the renderer until then: garbage collection frees it
    /// too, and a freed renderer blanks its canvas.
    pub async fn create(
        canvas: HtmlCanvasElement,
        backend: RendererBackend,
        #[wasm_bindgen(js_name = fontFamily)] font_family: String,
        #[wasm_bindgen(js_name = fontSize)] font_size: f32,
        dpr: f32,
    ) -> Result<TerminalRenderer, JsError> {
        install_panic_hook();
        let backends = match backend {
            RendererBackend::WebGpu => wgpu::Backends::BROWSER_WEBGPU,
            RendererBackend::WebGl2 => wgpu::Backends::GL,
            RendererBackend::__Invalid => return Err(fail("unknown renderer backend")),
        };
        let instance = wgpu::Instance::new(wgpu::InstanceDescriptor {
            backends,
            ..wgpu::InstanceDescriptor::new_without_display_handle()
        });
        let (width, height) = (canvas.width().max(1), canvas.height().max(1));
        let surface = instance
            .create_surface(wgpu::SurfaceTarget::Canvas(canvas.clone()))
            .map_err(fail)?;
        let (adapter, device, queue) = request_device(&instance, Some(&surface))
            .await
            .map_err(fail)?;
        let mut config = surface
            .get_default_config(&adapter, width, height)
            .ok_or_else(|| fail("the canvas has no supported configuration"))?;
        // The shaders blend in gamma space, so the target must not be sRGB.
        config.format = surface
            .get_capabilities(&adapter)
            .formats
            .into_iter()
            .find(|format| !format.is_srgb())
            .unwrap_or(config.format);
        config.view_formats = Vec::new();
        surface.configure(&device, &config);

        let shared = GpuShared::new(device, queue, config.format);
        let metrics = measure_cell_metrics(&font_family, font_size, dpr);
        let mut fonts = FontStack::new();
        fonts.set_families(&font_family);
        fonts.set_size(font_size * metrics.dpr);
        let (initial, limit) = shared.atlas_sizes();
        let pages = shared.glyph_pages();
        Ok(Self {
            canvas,
            backend,
            gpu: GpuRenderer::new(&shared, &pages),
            pages,
            pages_unbound: true,
            atlas: Atlas::new(initial, limit),
            fonts,
            rasterizer: CanvasRasterizer::new(font_family, font_size, metrics)
                .map_err(|error| fail(format!("{error:?}")))?,
            grid: Grid::default(),
            scene: Scene::default(),
            overlay: Overlay::default(),
            matches: Vec::new(),
            preedit: None,
            image_frame: 0,
            focused: false,
            theme: Theme::default(),
            metrics,
            surface,
            config,
            shared,
        })
    }

    #[wasm_bindgen(getter, js_name = cellWidth)]
    pub fn cell_width(&self) -> f32 {
        self.metrics.device_cell().0
    }

    #[wasm_bindgen(getter, js_name = cellHeight)]
    pub fn cell_height(&self) -> f32 {
        self.metrics.device_cell().1
    }

    /// Sets the colors, as `0xRRGGBB`. `palette` holds the 16 ANSI colors.
    #[wasm_bindgen(js_name = setTheme)]
    pub fn set_theme(
        &mut self,
        foreground: u32,
        background: u32,
        cursor: u32,
        palette: &[u32],
    ) -> Result<(), JsError> {
        let palette: [u32; 16] = palette
            .try_into()
            .map_err(|_| fail("the palette needs 16 colors"))?;
        self.theme = Theme {
            foreground: Rgb::from_u32(foreground),
            background: Rgb::from_u32(background),
            cursor: Rgb::from_u32(cursor),
            palette: palette.map(Rgb::from_u32),
        };
        self.grid.invalidate();
        Ok(())
    }

    /// Resizes the canvas, up to the largest side the GPU can draw. It is blank until the next
    /// `draw()`, so draw in the same task.
    pub fn resize(&mut self, width: u32, height: u32) {
        let largest = self.shared.device().limits().max_texture_dimension_2d;
        self.config.width = width.clamp(1, largest);
        self.config.height = height.clamp(1, largest);
        self.surface.configure(self.shared.device(), &self.config);
        self.grid.invalidate();
    }

    /// Applies a `ScreenUpdate` from the parser: the header, and the changed rows packed back to
    /// back in `cells` and `extras`.
    #[wasm_bindgen(js_name = applyScreen)]
    pub fn apply_screen(
        &mut self,
        info: &[u32],
        rows: &[u16],
        cells: &[u32],
        extras: &[u32],
    ) -> Result<(), JsError> {
        let screen = screen_header(info).ok_or_else(|| fail("invalid screen header"))?;
        let row_words = usize::from(screen.cols.max(1)) * CELL_WORDS;
        if cells.len() != rows.len() * row_words || extras.len() != rows.len() * EXTRA_WORDS {
            return Err(fail("the packed rows do not match the screen size"));
        }
        set_screen(&mut self.grid, &screen);
        let (extras, _) = extras.as_chunks::<EXTRA_WORDS>();
        let packed = cells.chunks_exact(row_words).zip(extras);
        for (&y, (cells, extras)) in rows.iter().zip(packed) {
            apply_packed_row(&mut self.grid, y, cells, extras).map_err(fail)?;
        }
        if self.preedit.is_some() {
            self.place_preedit();
        }
        Ok(())
    }

    /// Pixels of one image (Kitty graphics protocol): RGBA with straight alpha. Send them before
    /// the first `setPlacements` that shows this generation of the image.
    #[wasm_bindgen(js_name = setImage)]
    pub fn set_image(&mut self, id: u32, generation: u32, width: u32, height: u32, rgba: &[u8]) {
        let stamp = ImageStamp {
            generation,
            frame: self.image_frame.wrapping_add(1),
        };
        self.gpu.set_kitty_image(id, stamp, width, height, rgba);
    }

    /// Shows the images at the parser's packed `placements`, and forgets the pixels of all others.
    /// `offset` is how many rows the first drawn row is above the program's first screen row.
    #[wasm_bindgen(js_name = setPlacements)]
    pub fn set_placements(&mut self, placements: &[u32], offset: i32) {
        self.image_frame = self.image_frame.wrapping_add(1);
        self.gpu.set_kitty_placements(placements, self.image_frame);
        self.gpu.set_kitty_offset(offset);
    }

    /// Shows the text an input method is composing at the cursor; empty text removes it. `start` and
    /// `length` are its selected clause in UTF-16 units, or the caret when `length` is 0.
    #[wasm_bindgen(js_name = setPreedit)]
    pub fn set_preedit(&mut self, text: String, start: usize, length: usize) {
        self.preedit =
            (!text.is_empty()).then(|| PreeditComposition::new(text, Some((start, length))));
        self.place_preedit();
    }

    /// Shows the selected cells, as `TerminalSelection.visible` gives them; none removes them.
    #[wasm_bindgen(js_name = setSelection)]
    pub fn set_selection(&mut self, span: &[u16]) {
        let selection = match *span {
            [start_row, start_col, end_row, end_col, rectangle] => Some(Span {
                start_row,
                start_col,
                end_row,
                end_col,
                rectangle: rectangle != 0,
            }),
            _ => None,
        };
        if self.overlay.selection != selection {
            self.overlay.selection = selection;
            // Marked cells have other colors, and the scene rebuilds only changed rows.
            self.grid.invalidate();
        }
    }

    /// Shows search matches, as `SearchMatches.visible` gives them.
    #[wasm_bindgen(js_name = setMatches)]
    pub fn set_matches(&mut self, matches: &[u16]) {
        if self.matches == matches {
            return;
        }
        matches.clone_into(&mut self.matches);
        self.grid.invalidate();
        let (active, spans) = matches.split_first().unwrap_or((&u16::MAX, &[]));
        let (spans, _) = spans.as_chunks::<4>();
        let spans = spans
            .iter()
            .map(|&[start_row, start_col, end_row, end_col]| Span {
                start_row,
                start_col,
                end_row,
                end_col,
                rectangle: false,
            })
            .collect();
        self.overlay
            .set_match_spans(spans, Some(usize::from(*active)));
    }

    /// Underlines a link on one row; both columns belong to it.
    #[wasm_bindgen(js_name = setLink)]
    pub fn set_link(
        &mut self,
        row: u16,
        #[wasm_bindgen(js_name = startCol)] start_col: u16,
        #[wasm_bindgen(js_name = endCol)] end_col: u16,
    ) {
        self.overlay.link = Some(LinkSpan {
            row,
            start_col,
            end_col,
        });
    }

    /// Underlines no link.
    #[wasm_bindgen(js_name = clearLink)]
    pub fn clear_link(&mut self) {
        self.overlay.link = None;
    }

    /// Whether typing goes to this pane: the cursor is solid, and hollow otherwise.
    #[wasm_bindgen(js_name = setFocused)]
    pub fn set_focused(&mut self, focused: bool) {
        self.focused = focused;
    }

    /// Draws one frame now, without waiting for an animation frame. Returns `false` when the canvas
    /// had no texture to draw to; draw again later. Throws on a GPU error, including one the
    /// previous frame caused; create a new renderer on a new canvas then.
    pub fn draw(&mut self) -> Result<bool, JsError> {
        if let Some(error) = self.shared.take_error() {
            return Err(fail(error));
        }
        let frame = match self.surface.get_current_texture() {
            wgpu::CurrentSurfaceTexture::Success(frame)
            | wgpu::CurrentSurfaceTexture::Suboptimal(frame) => frame,
            wgpu::CurrentSurfaceTexture::Validation => {
                return Err(fail("the canvas configuration is invalid"));
            }
            _ => {
                self.surface.configure(self.shared.device(), &self.config);
                return Ok(false);
            }
        };
        let clip = [0, 0, self.config.width, self.config.height];
        let ready = self.upload(clip);
        let view = frame
            .texture
            .create_view(&wgpu::TextureViewDescriptor::default());
        let mut encoder = self
            .shared
            .device()
            .create_command_encoder(&wgpu::CommandEncoderDescriptor::default());
        {
            let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("terminal pane"),
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: &view,
                    depth_slice: None,
                    resolve_target: None,
                    ops: wgpu::Operations {
                        load: wgpu::LoadOp::Clear(wgpu::Color::BLACK),
                        store: wgpu::StoreOp::Store,
                    },
                })],
                depth_stencil_attachment: None,
                timestamp_writes: None,
                occlusion_query_set: None,
                multiview_mask: None,
            });
            if ready {
                self.gpu.record_pane(&mut pass, clip);
            }
        }
        self.shared.queue().submit([encoder.finish()]);
        self.shared.queue().present(frame);
        Ok(true)
    }
}

/// Gives the GPU back now. wgpu leaves the device and the context to the garbage collector, and a
/// page that has 16 live WebGL2 contexts loses the oldest one, which can be a pane still in use.
impl Drop for TerminalRenderer {
    fn drop(&mut self) {
        self.shared.device().destroy();
        if matches!(self.backend, RendererBackend::WebGl2) {
            lose_context(&self.canvas);
        }
    }
}

fn lose_context(canvas: &HtmlCanvasElement) {
    let extension = canvas
        .get_context("webgl2")
        .ok()
        .flatten()
        .and_then(|context| context.dyn_into::<WebGl2RenderingContext>().ok())
        .and_then(|context| context.get_extension("WEBGL_lose_context").ok().flatten());
    if let Some(extension) = extension {
        // `getExtension` returns a plain object, so there is no class to check.
        extension
            .unchecked_into::<WebglLoseContext>()
            .lose_context();
    }
}

impl TerminalRenderer {
    fn place_preedit(&mut self) {
        let cursor = self.grid.cursor();
        apply_preedit(
            &mut self.overlay,
            &mut self.grid,
            self.preedit.as_ref(),
            (cursor.x, cursor.y),
        );
    }

    /// Rebuilds the changed rows and uploads them. Returns whether there is anything to draw.
    fn upload(&mut self, clip: [u32; 4]) -> bool {
        let update = self.scene.update(
            &mut self.grid,
            &mut Inputs {
                theme: &self.theme,
                metrics: self.metrics,
                cursor: CursorLook {
                    focused: self.focused,
                    ..CursorLook::default()
                },
                atlas: &mut self.atlas,
                fonts: &mut self.fonts,
                rasterizer: &mut self.rasterizer,
                overlay: &self.overlay,
            },
        );
        let switched = std::mem::take(&mut self.pages_unbound);
        self.gpu
            .upload_glyphs(&mut self.pages, &mut self.atlas, switched);
        self.gpu.upload_instances(&self.scene, &update);
        self.gpu.upload_kitty(&self.metrics, false);
        self.gpu.prepare_draw(
            clip,
            [0.0; 2],
            [0.0; 4],
            [1.0; 2],
            self.theme.background,
            &self.metrics,
        )
    }
}
