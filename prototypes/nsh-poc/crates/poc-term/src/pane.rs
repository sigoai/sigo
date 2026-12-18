use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::Instant;

use parking_lot::Mutex;
use sigo_terminal_renderer::atlas::Atlas;
use sigo_terminal_renderer::color::Theme;
use sigo_terminal_renderer::font::{FaceId, FontStack};
use sigo_terminal_renderer::gpu::{GpuRenderer, GpuShared};
use sigo_terminal_renderer::grid::Grid;
use sigo_terminal_renderer::overlay::Overlay;
use sigo_terminal_renderer::packed::{self, Screen};
use sigo_terminal_renderer::scene::{CursorLook, Inputs, Metrics, Scene};
use sigo_terminal_renderer::GlyphPages;
use sigo_vt::{KeyEncoder, KeyInput, KeyModes, Terminal};

use crate::pty::Pty;
use crate::glyphcache::{AsyncRaster, SyncRaster};
use crate::raster::CoreTextRasterizer;
use sigo_terminal_renderer::atlas::{Bitmap, GlyphStyle, Rasterizer};

pub type Waker = Arc<dyn Fn() + Send + Sync>;

/// IME marked text shown at the cursor.
#[derive(Clone, Debug, Default)]
pub struct Preedit {
    pub text: String,
    /// Selected clause as char range.
    pub selected: Option<(usize, usize)>,
}

pub struct PaneState {
    pub vt: Terminal,
    pub encoder: KeyEncoder,
    pub modes: KeyModes,
    pub cols: u16,
    pub rows: u16,
    pub cursor: (u16, u16),
    pub preedit: Option<Preedit>,
    pub preedit_changed: bool,
    /// Cell size in points and padding, for IME rects.
    pub cell_pt: (f32, f32),
    pub pad_pt: f32,
}

/// Per-pane state shared between the PTY reader thread, the AppKit input view (main thread)
/// and the GPU renderer (nsh render thread).
pub struct PaneCore {
    pub state: Mutex<PaneState>,
    pub pty: Pty,
    pub dirty: AtomicBool,
    waker: Mutex<Option<Waker>>,
    pub bytes_in: AtomicU64,
    pub frames: AtomicU64,
    pub focused: AtomicBool,
    /// mach time (ns) of the last key written, for stage timing.
    pub last_key_ns: AtomicU64,
    /// Round 3: a glyph this pane drew as a placeholder is now in the shared glyph cache.
    pub glyphs_ready: Arc<AtomicBool>,
}

unsafe extern "C" {
    fn mach_absolute_time() -> u64;
}

/// mach absolute time (ticks == ns on Apple silicon), same clock as the key-to-pixel harness.
pub fn now_ns() -> u64 {
    // SAFETY: plain libc clock call.
    unsafe { mach_absolute_time() }
}

impl PaneCore {
    pub fn spawn(argv: &[&str], cols: u16, rows: u16) -> std::io::Result<Arc<Self>> {
        let home = std::env::var("HOME").unwrap_or_else(|_| "/tmp".into());
        let env = [
            ("TERM", "xterm-256color"),
            ("COLORTERM", "truecolor"),
            ("HOME", home.as_str()),
            ("LANG", "en_US.UTF-8"),
            ("PATH", "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"),
            ("PS1", "%# "),
        ];
        let pty = Pty::spawn(argv, &env, cols, rows, Some(&home))?;
        let vt = Terminal::new(cols, rows, 10_000).ok_or_else(|| std::io::Error::other("vt"))?;
        let core = Arc::new(Self {
            state: Mutex::new(PaneState {
                vt,
                encoder: KeyEncoder::new().ok_or_else(|| std::io::Error::other("encoder"))?,
                modes: KeyModes { alt_esc_prefix: true, ignore_keypad_with_numlock: true, ..Default::default() },
                cols,
                rows,
                cursor: (0, 0),
                preedit: None,
                preedit_changed: false,
                cell_pt: (8.0, 17.0),
                pad_pt: 4.0,
            }),
            pty,
            dirty: AtomicBool::new(true),
            waker: Mutex::new(None),
            bytes_in: AtomicU64::new(0),
            frames: AtomicU64::new(0),
            focused: AtomicBool::new(true),
            last_key_ns: AtomicU64::new(0),
            glyphs_ready: Arc::new(AtomicBool::new(false)),
        });
        let reader = Arc::clone(&core);
        std::thread::Builder::new().name("pty-reader".into()).spawn(move || reader.read_loop())?;
        Ok(core)
    }

    fn read_loop(&self) {
        const PARSE_SLICE: usize = 16 * 1024;
        let mut buf = vec![0u8; 256 * 1024];
        loop {
            let n = self.pty.read(&mut buf);
            if n <= 0 {
                if n < 0 && std::io::Error::last_os_error().kind() == std::io::ErrorKind::Interrupted {
                    continue;
                }
                return;
            }
            let bytes = &buf[..n as usize];
            // Parse in slices and hand the lock over fairly between them, so the render thread never
            // waits behind a whole 256 KiB read being parsed (seq/cjk floods otherwise stall frames).
            let mut answers = Vec::new();
            for chunk in bytes.chunks(PARSE_SLICE) {
                let mut st = self.state.lock();
                st.vt.write(chunk);
                answers.extend(st.vt.take_answers());
                parking_lot::MutexGuard::unlock_fair(st);
            }
            if !answers.is_empty() {
                self.pty.write_all(&answers);
            }
            self.bytes_in.fetch_add(n as u64, Ordering::Relaxed);
            self.dirty.store(true, Ordering::Release);
            self.wake();
        }
    }

    pub fn set_waker(&self, waker: Option<Waker>) {
        *self.waker.lock() = waker;
        self.wake();
    }

    pub fn wake(&self) {
        if let Some(w) = self.waker.lock().as_ref() {
            w();
        }
    }

    /// Text from IME commit or plain typing.
    pub fn send_text(&self, text: &str) {
        self.last_key_ns.store(now_ns(), Ordering::Relaxed);
        self.pty.write_all(text.as_bytes());
    }

    /// Encode a key with libghostty's encoder under the current terminal modes, write it to the PTY.
    pub fn send_key(&self, key: i32, mods: u16, text: &str, unshifted: u32) {
        let bytes = {
            let mut st = self.state.lock();
            let modes = st.modes;
            st.encoder.encode(&KeyInput { action: sigo_vt::Action::Press, key, mods, text, unshifted }, &modes)
        };
        if !bytes.is_empty() {
            self.last_key_ns.store(now_ns(), Ordering::Relaxed);
            self.pty.write_all(&bytes);
        }
    }

    pub fn set_preedit(&self, preedit: Option<Preedit>) {
        {
            let mut st = self.state.lock();
            st.preedit = preedit;
            st.preedit_changed = true;
        }
        self.dirty.store(true, Ordering::Release);
        self.wake();
    }

    /// Cursor cell rect in points relative to the pane's top-left (x, y, w, h).
    pub fn cursor_rect_pt(&self) -> (f32, f32, f32, f32) {
        let st = self.state.lock();
        let (cw, ch) = st.cell_pt;
        let pre_cols: f32 = st.preedit.as_ref().map(|p| p.text.chars().map(char_width).sum::<u16>() as f32).unwrap_or(0.0);
        (st.pad_pt + (f32::from(st.cursor.0) + pre_cols) * cw, st.pad_pt + f32::from(st.cursor.1) * ch, cw, ch)
    }
}

pub fn char_width(c: char) -> u16 {
    let u = c as u32;
    if (0x1100..=0x115F).contains(&u) || (0x2E80..=0xA4CF).contains(&u) || (0xAC00..=0xD7A3).contains(&u)
        || (0xF900..=0xFAFF).contains(&u) || (0xFE30..=0xFE4F).contains(&u) || (0xFF00..=0xFF60).contains(&u)
        || (0xFFE0..=0xFFE6).contains(&u) || (0x1F300..=0x1FAFF).contains(&u) || (0x20000..=0x3FFFD).contains(&u)
    {
        2
    } else {
        1
    }
}

/// Timing of one `render` call (CPU side on the render thread).
#[derive(Clone, Copy, Debug, Default)]
pub struct RenderStat {
    /// Thread CPU time spent in `render` (CLOCK_THREAD_CPUTIME_ID); wall minus CPU is time descheduled or blocked.
    pub cpu_us: u32,
    /// Time inside the platform rasterizer on this thread (sync glyph mode only).
    pub raster_us: u32,
    /// The frame drew at least one glyph placeholder (async glyph mode).
    pub placeholder: bool,
    pub capture_us: u32,
    pub scene_us: u32,
    pub total_us: u32,
    pub rows: u32,
}

struct Gpu {
    shared: GpuShared,
    pane: GpuRenderer,
    pages: GlyphPages,
    atlas: Atlas,
}

/// Lives on the render thread; draws one pane into a target texture.
pub struct PaneRenderer {
    core: Arc<PaneCore>,
    gpu: Option<Gpu>,
    grid: Grid,
    scene: Scene,
    fonts: FontStack,
    raster: Option<Raster>,
    theme: Theme,
    overlay: Overlay,
    metrics: Metrics,
    font_pt: f32,
    pad_pt: f32,
    scale: f32,
    size: (u32, u32),
    need_full: bool,
}

impl PaneRenderer {
    pub fn new(core: Arc<PaneCore>, font_pt: f32) -> Self {
        Self {
            core,
            gpu: None,
            grid: Grid::new(80, 24),
            scene: Scene::default(),
            fonts: FontStack::new(),
            raster: None,
            theme: Theme::default(),
            overlay: Overlay::default(),
            metrics: Metrics::default(),
            font_pt,
            pad_pt: 4.0,
            scale: 0.0,
            size: (0, 0),
            need_full: true,
        }
    }

    pub fn core(&self) -> &Arc<PaneCore> {
        &self.core
    }

    fn configure_font(&mut self, scale: f32) {
        self.scale = scale;
        self.fonts.set_size(self.font_pt * scale);
        self.fonts.set_families("jetbrains mono");
        let (asc, desc) = self.fonts.line_metrics(FaceId(0));
        let mut tmp = Vec::new();
        let m_width = self.fonts.shape_line(FaceId(0), "M", &mut tmp);
        self.metrics = Metrics {
            cell_width: (m_width / scale).ceil(),
            cell_height: ((asc + desc) / scale).ceil() + 2.0,
            baseline: (asc / scale).ceil() + 1.0,
            dpr: scale,
        };
        let (size_px, baseline_px) = (self.font_pt * scale, self.metrics.baseline * scale);
        self.raster = Some(if std::env::var("SIGO_POC_GLYPHS").as_deref() == Ok("sync") {
            Raster::Sync(SyncRaster { inner: CoreTextRasterizer::new(size_px, baseline_px), raster_us: 0, count: 0 })
        } else {
            let core = Arc::clone(&self.core);
            let (cw, ch) = self.metrics.device_cell();
            Raster::Async(AsyncRaster::new(
                size_px,
                baseline_px,
                cw.round() as u16,
                ch.round() as u16,
                Arc::clone(&self.core.glyphs_ready),
                Arc::new(move || {
                    core.dirty.store(true, Ordering::Release);
                    core.wake();
                }),
            ))
        });
        if let Some(gpu) = &mut self.gpu {
            gpu.atlas.reset();
        }
        self.need_full = true;
    }

    fn ensure_gpu(&mut self, device: &wgpu::Device, queue: &wgpu::Queue, format: wgpu::TextureFormat) {
        if self.gpu.is_some() {
            return;
        }
        let shared = GpuShared::new(device.clone(), queue.clone(), format);
        let pages = shared.glyph_pages();
        let pane = GpuRenderer::new(&shared, &pages);
        let (initial, limit) = shared.atlas_sizes();
        self.gpu = Some(Gpu { shared, pane, pages, atlas: Atlas::new(initial, limit) });
    }

    /// Draw into `view` (`width` x `height` device pixels at `scale`). Clears the target first.
    #[allow(clippy::too_many_arguments)]
    pub fn render(
        &mut self,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        format: wgpu::TextureFormat,
        view: &wgpu::TextureView,
        encoder: &mut wgpu::CommandEncoder,
        width: u32,
        height: u32,
        scale: f32,
        update: bool,
    ) -> RenderStat {
        let t0 = Instant::now();
        let cpu0 = thread_cpu_us();
        self.ensure_gpu(device, queue, format);
        if (scale - self.scale).abs() > f32::EPSILON {
            self.configure_font(scale);
        }
        let (cw, ch) = self.metrics.device_cell();
        let pad = self.pad_pt * scale;
        if (width, height) != self.size {
            self.size = (width, height);
            let cols = (((width as f32 - 2.0 * pad) / cw).floor() as u16).max(2);
            let rows = (((height as f32 - 2.0 * pad) / ch).floor() as u16).max(1);
            let mut st = self.core.state.lock();
            if (cols, rows) != (st.cols, st.rows) {
                st.vt.resize(cols, rows, cw as u32, ch as u32);
                st.cols = cols;
                st.rows = rows;
                self.core.pty.resize(cols, rows, (cols as f32 * cw) as u16, (rows as f32 * ch) as u16);
            }
            st.cell_pt = (self.metrics.cell_width, self.metrics.cell_height);
            st.pad_pt = self.pad_pt;
            self.need_full = true;
        }
        // Over the frame budget: draw last frame's scene again and leave the pane dirty for the next frame.
        if !update && !self.need_full && self.gpu.is_some() {
            self.draw(encoder, view, width, height);
            return RenderStat { total_us: t0.elapsed().as_micros() as u32, ..RenderStat::default() };
        }
        // Capture dirty rows into the renderer grid.
        let mut rows_applied = 0u32;
        self.core.dirty.store(false, Ordering::Release);
        {
            let mut st = self.core.state.lock();
            let force = std::mem::take(&mut self.need_full);
            let preedit = st.preedit_changed.then(|| st.preedit.clone());
            st.preedit_changed = false;
            let (cursor, modes);
            {
                let Some(cap) = st.vt.capture(force) else { return RenderStat::default() };
                packed::set_screen(
                    &mut self.grid,
                    &Screen {
                        cols: cap.cols,
                        rows: cap.rows,
                        cursor_x: cap.cursor_x,
                        cursor_y: cap.cursor_y,
                        cursor_flags: cap.cursor_flags,
                        cursor_style: cap.cursor_style,
                        modes: cap.modes,
                    },
                );
                let cols = usize::from(cap.cols);
                for &y in &cap.dirty_rows {
                    let y0 = usize::from(y);
                    let cells = &cap.cells[y0 * cols * 4..(y0 + 1) * cols * 4];
                    let extras = &cap.extras[y0 * 256..(y0 + 1) * 256];
                    let _ = packed::apply_packed_row(&mut self.grid, y, cells, extras);
                    rows_applied += 1;
                }
                cursor = (cap.cursor_x, cap.cursor_y);
                modes = (cap.modes, cap.kitty_flags, cap.key_flags);
            }
            st.cursor = cursor;
            // TRACKED_MODES order: 1 (DECCKM) bit0, 66 (DECNKM) bit1, ..., 1036 bit20, 67 bit18.
            st.modes.cursor_keys = modes.0 & 1 != 0;
            st.modes.keypad = modes.0 & 2 != 0;
            st.modes.kitty_flags = modes.1 as u8;
            st.modes.modify_other_keys_2 = modes.2 & 1 != 0;
            if let Some(pre) = preedit {
                let (words, text) = layout_preedit(pre.as_ref(), cursor, st.cols);
                let _ = self.overlay.set_preedit(&mut self.grid, &words, &text);
            }
        }
        let capture_us = t0.elapsed().as_micros() as u32;
        let t1 = Instant::now();
        let Some(gpu) = &mut self.gpu else { return RenderStat::default() };
        let Some(raster) = &mut self.raster else { return RenderStat::default() };
        if self.core.glyphs_ready.swap(false, Ordering::AcqRel) {
            // A glyph drawn as a placeholder is ready: rebuild every row from the cache (cheap, all hits).
            self.grid.invalidate();
        }
        let raster_before = raster.begin_frame();
        let cursor_look = CursorLook { focused: self.core.focused.load(Ordering::Relaxed), ..CursorLook::default() };
        let update = self.scene.update(
            &mut self.grid,
            &mut Inputs {
                theme: &self.theme,
                metrics: self.metrics,
                cursor: cursor_look,
                atlas: &mut gpu.atlas,
                fonts: &mut self.fonts,
                rasterizer: raster,
                overlay: &self.overlay,
            },
        );
        let (raster_us, placeholder) = raster.end_frame(raster_before);
        gpu.pane.upload_glyphs(&mut gpu.pages, &mut gpu.atlas, false);
        gpu.pane.upload_instances(&self.scene, &update);
        gpu.pane.upload_kitty(&self.metrics, false);
        self.draw(encoder, view, width, height);
        self.core.frames.fetch_add(1, Ordering::Relaxed);
        RenderStat {
            cpu_us: (thread_cpu_us() - cpu0) as u32,
            raster_us,
            placeholder,
            capture_us,
            scene_us: t1.elapsed().as_micros() as u32,
            total_us: t0.elapsed().as_micros() as u32,
            rows: rows_applied,
        }
    }

    fn draw(&mut self, encoder: &mut wgpu::CommandEncoder, view: &wgpu::TextureView, width: u32, height: u32) {
        let pad = self.pad_pt * self.scale;
        let Some(gpu) = &mut self.gpu else { return };
        let bg = self.theme.background;
        let clip = [0, 0, width, height];
        let ok = gpu.pane.prepare_draw(clip, [pad, pad], [0.0; 4], [1.0, 1.0], bg, &self.metrics);
        {
            let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("sigo pane"),
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view,
                    depth_slice: None,
                    resolve_target: None,
                    ops: wgpu::Operations {
                        load: wgpu::LoadOp::Clear(wgpu::Color {
                            r: f64::from(bg.0) / 255.0,
                            g: f64::from(bg.1) / 255.0,
                            b: f64::from(bg.2) / 255.0,
                            a: 1.0,
                        }),
                        store: wgpu::StoreOp::Store,
                    },
                })],
                depth_stencil_attachment: None,
                timestamp_writes: None,
                occlusion_query_set: None,
                multiview_mask: None,
            });
            if ok {
                gpu.pane.record_pane(&mut pass, clip);
            }
        }
    }

    pub fn take_error(&self) -> Option<String> {
        self.gpu.as_ref().and_then(|g| g.shared.take_error())
    }

    pub fn screen_text(&self) -> String {
        self.grid.screen_text()
    }
}

/// Preedit overlay records: 3 words per grapheme `[col, row, width | selected << 8 | char_count << 16]`.
fn layout_preedit(pre: Option<&Preedit>, cursor: (u16, u16), cols: u16) -> (Vec<u32>, String) {
    let Some(pre) = pre else { return (Vec::new(), String::new()) };
    let (mut col, mut row) = (u32::from(cursor.0), u32::from(cursor.1));
    let mut words = Vec::new();
    for (i, c) in pre.text.chars().enumerate() {
        let w = u32::from(char_width(c));
        if col + w > u32::from(cols) {
            col = 0;
            row += 1;
        }
        let sel = pre.selected.is_some_and(|(a, b)| i >= a && i < b) as u32;
        words.extend_from_slice(&[col, row, w | (sel << 8) | (1 << 16)]);
        col += w;
    }
    (words, pre.text.clone())
}

/// CPU time of the calling thread, microseconds.
pub fn thread_cpu_us() -> u64 {
    let mut ts = libc::timespec { tv_sec: 0, tv_nsec: 0 };
    // SAFETY: valid out pointer; CLOCK_THREAD_CPUTIME_ID is supported on macOS 10.12+.
    unsafe { libc::clock_gettime(libc::CLOCK_THREAD_CPUTIME_ID, &mut ts) };
    ts.tv_sec as u64 * 1_000_000 + ts.tv_nsec as u64 / 1000
}

/// Platform rasterizer of a pane: inline CoreText (round 2) or the shared async glyph cache (round 3).
enum Raster {
    Sync(SyncRaster),
    Async(AsyncRaster),
}

impl Raster {
    /// Returns the sync raster time so far, to diff in `end_frame`.
    fn begin_frame(&mut self) -> u64 {
        match self {
            Raster::Sync(r) => r.raster_us,
            Raster::Async(r) => {
                r.begin_frame();
                r.frames_with_placeholder.load(Ordering::Relaxed)
            }
        }
    }

    /// (raster microseconds on this thread, frame drew a placeholder).
    fn end_frame(&mut self, before: u64) -> (u32, bool) {
        match self {
            Raster::Sync(r) => ((r.raster_us - before) as u32, false),
            Raster::Async(r) => (0, r.frames_with_placeholder.load(Ordering::Relaxed) != before),
        }
    }
}

impl Rasterizer for Raster {
    fn rasterize(&mut self, text: &str, style: GlyphStyle, width: u16, height: u16) -> Option<Bitmap> {
        match self {
            Raster::Sync(r) => r.rasterize(text, style, width, height),
            Raster::Async(r) => r.rasterize(text, style, width, height),
        }
    }

    fn last_was_placeholder(&mut self) -> bool {
        match self {
            Raster::Sync(_) => false,
            Raster::Async(r) => r.last_was_placeholder(),
        }
    }
}
