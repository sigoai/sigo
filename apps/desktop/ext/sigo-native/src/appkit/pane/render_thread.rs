//! Per-visible-pane render thread driving `sigo-terminal-renderer` into a dedicated `CAMetalLayer`
//! (ADR-0087 section 4, Gate 7 & Gate 8).
//!
//! - Focused pane runs at `USER_INTERACTIVE` QoS (full display refresh rate, 0 ms keystroke bypass).
//! - Unfocused panes run at `DEFAULT` QoS (coarse 30 Hz grid aligned for batched queue submit).
//! - Hidden, occluded, or minimized panes park without acquiring drawables (0 GPU renders) while
//!   `sigo-terminal-client` continues feeding `sigo-vt`.
//! - First frame after becoming visible draws a full snapshot of the latest VT state.
//! - Idle panes park indefinitely (0 FPS).
//! - Dropping [`PaneRenderHandle`] signals shutdown and joins the render thread cleanly.

mod capture;
mod drawable;
mod geometry;
mod pacing;

use std::ffi::c_void;
use std::sync::atomic::{AtomicBool, AtomicU8, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, LazyLock, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use nsh_core::JsonValue;
use sigo_terminal_client::{DefaultColors, TerminalPane, WakeSink};
use sigo_terminal_renderer::color::{Rgb, Theme};
use sigo_terminal_renderer::gpu::GpuRenderer;
use sigo_terminal_renderer::grid::Grid;
use sigo_terminal_renderer::overlay::Overlay;
use sigo_terminal_renderer::preedit::{PreeditComposition, apply_preedit};
use sigo_terminal_renderer::scene::{CursorLook, CursorStyle, Inputs, Scene};
use sigo_terminal_renderer::shared_atlas::{GlyphAtlasKey, SharedGlyphEntry, measure_cell_metrics};
use sigo_terminal_renderer::wgpu;

use crate::appkit::glyph_cache::{AsyncGlyphCache, GlyphFontMetrics};
use crate::appkit::pane::pointer::CellMetricsCss;
use crate::appkit::pane::submitter::{
    FrameAck, GpuContext, PaneRenderError, SURFACE_FORMAT, SubmitJob,
};
use crate::appkit::pane::viewport::PaneViewport;
use crate::appkit::ports::{FrameMetrics, Registration};
use crate::numeric::{f32_from_u32, saturating_u32};
use sigo_shell_client::explainer_ready::CursorLine;

const UNFOCUSED_PERIOD_US: u32 = 33_333;
const FRAME_LATENCY: u32 = 2;
const SYNC_OUTPUT_MAX_HOLD: Duration = Duration::from_millis(100);
const GLYPH_BATCH_MAX_WAIT: Duration = Duration::from_millis(32);

/// Room around the cell grid in points, the same at the left and right.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct GridPadding {
    pub(crate) x: u16,
    pub(crate) top: u16,
    pub(crate) bottom: u16,
}

static PACE_EPOCH: LazyLock<Instant> = LazyLock::new(Instant::now);

/// Opaque pointer to the pane's `CAMetalLayer`, owned by `SigoPaneSurfaceView` until the render
/// thread is joined in `Drop`.
pub(crate) struct LayerHandle(*mut c_void);

impl LayerHandle {
    pub(crate) fn new(ptr: *mut c_void) -> Self {
        Self(ptr)
    }
}

// SAFETY: `CAMetalLayer` pointer is consumed solely by wgpu's thread-safe Metal surface creation
// while `PaneComponent::drop` guarantees the render thread is joined before the owning view drops.
unsafe impl Send for LayerHandle {}

/// Snapshot of live VT cursor position and cell metrics (in Cocoa points) for IME candidate
/// window placement (`firstRectForCharacterRange:actualRange:`).
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct CursorMetricsSnapshot {
    pub(crate) cursor_col: u16,
    pub(crate) cursor_row: u16,
    pub(crate) cols: u16,
    pub(crate) rows: u16,
    pub(crate) cell_width_pt: f32,
    pub(crate) cell_height_pt: f32,
    pub(crate) padding: GridPadding,
}

impl Default for CursorMetricsSnapshot {
    fn default() -> Self {
        Self {
            cursor_col: 0,
            cursor_row: 0,
            cols: 80,
            rows: 24,
            cell_width_pt: 8.0,
            cell_height_pt: 17.0,
            padding: GridPadding::default(),
        }
    }
}

/// Where the pane's window is, as last reported by AppKit on the main thread.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub(crate) enum WindowVisibility {
    /// Hidden, minimized, or fully covered: the pane draws nothing.
    Hidden,
    /// The window is about to appear. The pane may prepare [`OPENING_FRAMES`] frames, so the
    /// window shows terminal content from its first composited frame.
    Opening,
    /// At least part of the window is on a display.
    OnScreen,
}

/// Frames a pane may present before its window is on screen. A window's drawables are not recycled
/// until it is composited, so this must stay below `CAMetalLayer.maximumDrawableCount` (3).
const OPENING_FRAMES: u8 = 2;

/// State shared between the main-thread `SigoPaneSurfaceView`/`SigoPaneImeView` and the pane's render thread.
pub(crate) struct PaneRenderShared {
    pub(super) ports: Registration,
    wake: Mutex<bool>,
    cv: Condvar,
    quit: AtomicBool,
    prop_visible: AtomicBool,
    window_visibility: AtomicU8,
    /// Frames presented since the window started opening.
    opening_frames: AtomicU8,
    width: AtomicU32,
    height: AtomicU32,
    scale_bits: AtomicU32,
    period_us: AtomicU32,
    /// A scroll display link is ticking: frames wait for the next display refresh.
    vsync_active: AtomicBool,
    /// Display refreshes ticked by the scroll display link.
    vsync_seq: AtomicU64,
    /// Incremented after each submitted frame for `CATransaction` live-resize handshakes (`SIGO-1053`).
    pub(crate) presented_seq: AtomicU64,
    pub(crate) viewport_generation: AtomicU64,
    pub(crate) rendered_viewport_generation: AtomicU64,
    cell_width_css_bits: AtomicU32,
    cell_height_css_bits: AtomicU32,
    padding: Mutex<GridPadding>,
    glyphs_ready: Arc<AtomicBool>,
    glyphs_pending: Arc<AtomicU64>,
    theme: Mutex<Theme>,
    preedit: Mutex<Option<PreeditComposition>>,
    preedit_gen: AtomicU64,
    cursor_metrics: Mutex<CursorMetricsSnapshot>,
}

impl PaneRenderShared {
    #[cfg(test)]
    pub(crate) fn new() -> Self {
        Self::with_ports(Registration::default())
    }

    pub(super) fn with_ports(ports: Registration) -> Self {
        Self {
            ports,
            wake: Mutex::new(false),
            cv: Condvar::new(),
            quit: AtomicBool::new(false),
            prop_visible: AtomicBool::new(true),
            window_visibility: AtomicU8::new(WindowVisibility::Hidden as u8),
            opening_frames: AtomicU8::new(0),
            width: AtomicU32::new(0),
            height: AtomicU32::new(0),
            scale_bits: AtomicU32::new(2.0_f32.to_bits()),
            period_us: AtomicU32::new(8_333),
            vsync_active: AtomicBool::new(false),
            vsync_seq: AtomicU64::new(0),
            presented_seq: AtomicU64::new(0),
            viewport_generation: AtomicU64::new(0),
            rendered_viewport_generation: AtomicU64::new(0),
            cell_width_css_bits: AtomicU32::new(8.4_f32.to_bits()),
            cell_height_css_bits: AtomicU32::new(18.0_f32.to_bits()),
            padding: Mutex::new(GridPadding::default()),
            glyphs_ready: Arc::new(AtomicBool::new(false)),
            glyphs_pending: Arc::new(AtomicU64::new(0)),
            theme: Mutex::new(Theme::default()),
            preedit: Mutex::new(None),
            preedit_gen: AtomicU64::new(0),
            cursor_metrics: Mutex::new(CursorMetricsSnapshot::default()),
        }
    }

    pub(crate) fn set_cell_metrics(&self, width_css: f32, height_css: f32) {
        self.cell_width_css_bits
            .store(width_css.max(1.0).to_bits(), Ordering::Release);
        self.cell_height_css_bits
            .store(height_css.max(1.0).to_bits(), Ordering::Release);
    }

    pub(crate) fn cell_metrics_css(&self) -> CellMetricsCss {
        CellMetricsCss {
            width: f32::from_bits(self.cell_width_css_bits.load(Ordering::Acquire)).max(1.0),
            height: f32::from_bits(self.cell_height_css_bits.load(Ordering::Acquire)).max(1.0),
            padding: self.padding(),
        }
    }

    pub(crate) fn padding(&self) -> GridPadding {
        *self
            .padding
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    pub(crate) fn set_padding(&self, next: GridPadding) {
        let previous = std::mem::replace(
            &mut *self
                .padding
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner),
            next,
        );
        if previous != next {
            self.request_viewport_frame();
        }
    }

    pub(crate) fn set_palette(&self, palette: &JsonValue) {
        let Some(theme) = terminal_theme(palette) else {
            return;
        };
        {
            let mut current = self
                .theme
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            if *current == theme {
                return;
            }
            *current = theme;
        }
        self.signal();
    }

    fn theme(&self) -> Theme {
        self.theme
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
    }

    pub(crate) fn set_preedit(&self, preedit: Option<PreeditComposition>) {
        let mut guard = self
            .preedit
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if *guard == preedit {
            return;
        }
        *guard = preedit;
        drop(guard);
        self.preedit_gen.fetch_add(1, Ordering::AcqRel);
        self.signal();
    }

    pub(crate) fn preedit(&self) -> Option<PreeditComposition> {
        self.preedit
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
    }

    pub(crate) fn preedit_generation(&self) -> u64 {
        self.preedit_gen.load(Ordering::Acquire)
    }

    fn set_cursor_metrics(&self, metrics: CursorMetricsSnapshot) -> bool {
        let mut current = self
            .cursor_metrics
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if *current == metrics {
            return false;
        }
        *current = metrics;
        true
    }

    pub(crate) fn cursor_metrics(&self) -> CursorMetricsSnapshot {
        *self
            .cursor_metrics
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    pub(crate) fn signal(&self) {
        let mut wake = self
            .wake
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        *wake = true;
        self.cv.notify_one();
    }

    /// Waits on the wake condition until `done` holds or `deadline` passes, without clearing the
    /// wake flag. Returns `true` when the deadline passed first.
    fn wait_until(&self, deadline: Instant, mut done: impl FnMut() -> bool) -> bool {
        let mut wake = self
            .wake
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        loop {
            if done() {
                return false;
            }
            let now = Instant::now();
            if now >= deadline {
                return true;
            }
            wake = self
                .cv
                .wait_timeout(wake, deadline - now)
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .0;
        }
    }

    fn clear_wake(&self) {
        *self
            .wake
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = false;
    }

    /// One display refresh from the scroll display link (main thread).
    pub(crate) fn vsync_tick(&self) {
        self.vsync_seq.fetch_add(1, Ordering::AcqRel);
        self.signal();
    }

    pub(crate) fn set_vsync_active(&self, active: bool) {
        if self.vsync_active.swap(active, Ordering::AcqRel) != active {
            self.signal();
        }
    }

    fn vsync_active(&self) -> bool {
        self.vsync_active.load(Ordering::Acquire)
    }

    fn vsync_seq(&self) -> u64 {
        self.vsync_seq.load(Ordering::Acquire)
    }

    pub(super) fn prop_visible(&self) -> bool {
        self.prop_visible.load(Ordering::Acquire)
    }

    pub(crate) fn set_prop_visible(&self, visible: bool) {
        let prev = self.prop_visible.swap(visible, Ordering::AcqRel);
        if visible != prev {
            // Visible transitions wake a parked render loop; hidden transitions wake any pacing
            // wait so hidden panes park immediately with zero further frame submissions.
            self.signal();
        }
    }

    pub(crate) fn set_window_visibility(&self, visibility: WindowVisibility) {
        let next = visibility as u8;
        let prev = self.window_visibility.swap(next, Ordering::AcqRel);
        if next != prev {
            if visibility == WindowVisibility::Opening {
                self.opening_frames.store(0, Ordering::Release);
            }
            self.signal();
        }
    }

    pub(crate) fn window_is_opening(&self) -> bool {
        self.window_visibility.load(Ordering::Acquire) == WindowVisibility::Opening as u8
    }

    fn window_accepts_frames(&self) -> bool {
        let visibility = self.window_visibility.load(Ordering::Acquire);
        visibility == WindowVisibility::OnScreen as u8
            || (visibility == WindowVisibility::Opening as u8
                && self.opening_frames.load(Ordering::Acquire) < OPENING_FRAMES)
    }

    /// Counts a presented frame against the opening budget.
    fn record_opening_frame(&self) {
        if self.window_is_opening() {
            self.opening_frames.fetch_add(1, Ordering::AcqRel);
        }
    }

    pub(crate) fn set_geometry(&self, width: u32, height: u32, scale: f32, period_us: u32) {
        let old_width = self.width.swap(width, Ordering::AcqRel);
        let old_height = self.height.swap(height, Ordering::AcqRel);
        let old_scale = self.scale_bits.swap(scale.to_bits(), Ordering::AcqRel);
        self.period_us
            .store(period_us.max(1_000), Ordering::Release);
        if width > 0
            && height > 0
            && (old_width != width || old_height != height || old_scale != scale.to_bits())
        {
            self.request_viewport_frame();
        }
    }

    pub(crate) fn request_viewport_frame(&self) {
        self.viewport_generation.fetch_add(1, Ordering::AcqRel);
        self.signal();
    }

    fn viewport_frame_pending(&self) -> bool {
        self.viewport_generation.load(Ordering::Acquire)
            != self.rendered_viewport_generation.load(Ordering::Acquire)
    }

    pub(crate) fn effective_visible(&self, pane: &TerminalPane) -> bool {
        self.prop_visible()
            && self.window_accepts_frames()
            && pane.is_drawn()
            && self.width.load(Ordering::Acquire) > 0
            && self.height.load(Ordering::Acquire) > 0
    }
}

/// Parses an opaque `#RRGGBB` color.
fn hex_color(value: &JsonValue) -> Option<u32> {
    let hex = value.as_str()?.strip_prefix('#')?;
    if hex.len() != 6 {
        return None;
    }
    u32::from_str_radix(hex, 16).ok()
}

/// Parses the `defaultColors` prop; the cursor is drawn in the foreground color.
pub(crate) fn parse_default_colors(value: &JsonValue) -> Option<DefaultColors> {
    let foreground = hex_color(value.get("foreground")?)?;
    Some(DefaultColors {
        foreground,
        background: hex_color(value.get("background")?)?,
        cursor: foreground,
    })
}

fn terminal_theme(palette: &JsonValue) -> Option<Theme> {
    let rgb = |value: &JsonValue| hex_color(value).map(Rgb::from_u32);

    let foreground = rgb(palette.get("foreground")?)?;
    let background = rgb(palette.get("background")?)?;
    let ansi: &[JsonValue; 16] = palette
        .get("ansi")?
        .as_array()?
        .as_slice()
        .try_into()
        .ok()?;
    let mut colors = [Rgb::BLACK; 16];
    for (color, value) in colors.iter_mut().zip(ansi) {
        *color = rgb(value)?;
    }
    Some(Theme {
        foreground,
        background,
        cursor: foreground,
        palette: colors,
    })
}

struct SharedWakeSink(Arc<PaneRenderShared>);

impl WakeSink for SharedWakeSink {
    fn wake(&self) {
        self.0.signal();
    }
}

/// Owned handle to one pane's dedicated render thread; joins cleanly on `Drop`.
pub(crate) struct PaneRenderHandle {
    pane: Arc<TerminalPane>,
    shared: Arc<PaneRenderShared>,
    wake_sink: Arc<dyn WakeSink>,
    thread: Option<JoinHandle<()>>,
}

impl PaneRenderHandle {
    pub(crate) fn spawn(
        pane: Arc<TerminalPane>,
        shared: Arc<PaneRenderShared>,
        metrics: Arc<dyn FrameMetrics>,
        layer: LayerHandle,
        rt_handle: tokio::runtime::Handle,
    ) -> Result<Self, PaneRenderError> {
        shared.quit.store(false, Ordering::Release);
        let wake_sink: Arc<dyn WakeSink> = Arc::new(SharedWakeSink(Arc::clone(&shared)));
        pane.set_wake_sink(Arc::clone(&wake_sink));
        let thread_name = format!("sigo-render-{}", pane.pane_id());
        let thread_pane = Arc::clone(&pane);
        let thread_shared = Arc::clone(&shared);
        #[expect(
            clippy::disallowed_methods,
            reason = "ADR-0087 section 4: each visible pane owns one render thread; PaneRenderHandle joins it on drop"
        )]
        let handle = std::thread::Builder::new()
            .name(thread_name)
            .spawn(move || render_loop(&thread_pane, &thread_shared, &metrics, &layer, &rt_handle))
            .map_err(|err| PaneRenderError::ThreadSpawn(err.to_string()))?;
        Ok(Self {
            pane,
            shared,
            wake_sink,
            thread: Some(handle),
        })
    }
}

impl Drop for PaneRenderHandle {
    fn drop(&mut self) {
        self.pane.clear_wake_sink(&self.wake_sink);
        self.shared.quit.store(true, Ordering::Release);
        self.shared.signal();
        if let Some(handle) = self.thread.take() {
            let _ = handle.join();
        }
    }
}

struct AliveGuard(Arc<dyn FrameMetrics>);

impl Drop for AliveGuard {
    fn drop(&mut self) {
        self.0.record_thread_exit();
    }
}

fn present_mode() -> wgpu::PresentMode {
    match std::env::var("SIGO_PRESENT_MODE").as_deref() {
        Ok("fifo") => wgpu::PresentMode::Fifo,
        _ => wgpu::PresentMode::Immediate,
    }
}

fn initial_rasterizer(
    pane: &TerminalPane,
    shared: &Arc<PaneRenderShared>,
) -> crate::appkit::glyph_cache::PaneGlyphRasterizer {
    let initial_dpr = f32::from_bits(shared.scale_bits.load(Ordering::Acquire)).max(1.0);
    let initial_font = pane.font();
    let initial_metrics =
        measure_cell_metrics(&initial_font.family, initial_font.size_px, initial_dpr);
    let (init_cell_w, init_cell_h) = initial_metrics.slot();
    let wake_shared = Arc::clone(shared);
    AsyncGlyphCache::global().pane_rasterizer(
        GlyphFontMetrics {
            size_px: initial_font.size_px * initial_metrics.dpr,
            baseline_px: initial_metrics.baseline * initial_metrics.dpr,
            cell_w_px: init_cell_w,
            row_h_px: init_cell_h,
        },
        Arc::clone(&shared.glyphs_ready),
        Arc::clone(&shared.glyphs_pending),
        Arc::new(move || wake_shared.signal()),
    )
}

fn open_surface(
    pane: &TerminalPane,
    gpu: &GpuContext,
    layer: &LayerHandle,
) -> Option<wgpu::Surface<'static>> {
    // SAFETY: `layer.0` is the pane's `CAMetalLayer`, owned by `SigoPaneSurfaceView`, which stays
    // alive until `PaneRenderHandle::drop` joins this thread.
    match unsafe {
        gpu.instance()
            .create_surface_unsafe(wgpu::SurfaceTargetUnsafe::CoreAnimationLayer(layer.0))
    } {
        Ok(s) => Some(s),
        Err(err) => {
            tracing::error!(pane_id = %pane.pane_id(), error = %err, "failed to create CAMetalLayer wgpu surface");
            None
        }
    }
}

fn render_loop(
    pane: &Arc<TerminalPane>,
    shared: &Arc<PaneRenderShared>,
    metrics_sink: &Arc<dyn FrameMetrics>,
    layer: &LayerHandle,
    rt_handle: &tokio::runtime::Handle,
) {
    metrics_sink.record_thread_spawn();
    let _alive = AliveGuard(Arc::clone(metrics_sink));

    let mut pacing = pacing::Pacing::new(pane, shared);

    let gpu = match GpuContext::global(rt_handle) {
        Ok(ctx) => ctx,
        Err(err) => {
            tracing::error!(pane_id = %pane.pane_id(), error = %err, "failed to initialize Metal GPU context");
            return;
        }
    };

    let Some(surface) = open_surface(pane, gpu, layer) else {
        return;
    };
    let mut overlay = Overlay::default();
    let mut rasterizer = initial_rasterizer(pane, shared);
    let mut grid = Grid::new(80, 24);
    let mut scene = Scene::default();
    let mut gpu_pane: Option<(GlyphAtlasKey, GpuRenderer, Arc<Mutex<SharedGlyphEntry>>)> = None;
    let ack = Arc::new(FrameAck::default());
    let mut submitted_frames = 0_u64;
    let mut kitty_frame = 0_u32;
    let mut drawable = drawable::Drawable::new(gpu, &surface, rt_handle);
    let mut last_target = None;
    let mut last_metrics = None;
    let mut last_preedit_cursor = (u16::MAX, u16::MAX, 0_u16, 0_u16);
    let mut sync_hold_since: Option<Instant> = None;

    while let Some(next) = pacing.next(shared, pane, drawable.has_spare_frames()) {
        let frame_request = match next {
            pacing::Next::Draw(request) => request,
            pacing::Next::ReleaseSpareFrames => {
                ack.wait_for(submitted_frames);
                drawable.release_spare_frames();
                continue;
            }
        };
        let focused = frame_request.focused;
        let period = frame_request.period;
        let Some(geometry) = geometry::measure(
            shared,
            pane,
            metrics_sink.as_ref(),
            &mut last_metrics,
            &mut last_target,
        ) else {
            continue;
        };
        let geometry::FrameGeometry {
            viewport,
            padding,
            cell_metrics,
            metrics_changed,
            viewport_changed,
            viewport_generation,
            atlas_key,
            glyph_metrics,
            inset_top,
        } = geometry;
        rasterizer.update_metrics(glyph_metrics);
        let (width, height) = (viewport.width, viewport.height);
        let inset_x = viewport.insets.0 / 2;
        // Wait for our previous submitted frame before mutating shared uniform/instance buffers.
        ack.wait_for(submitted_frames);

        // If the previous frame drew placeholder(s) for urgent off-thread CoreText glyphs that are
        // still finishing under heavy host load, allow a brief bounded wait until the batch clears
        // so each missing glyph shows a placeholder for at most one frame (ADR-0087 section 4).
        if shared.glyphs_pending.load(Ordering::Acquire) > 0 {
            let _ = shared.wait_until(Instant::now() + GLYPH_BATCH_MAX_WAIT, || {
                shared.quit.load(Ordering::Acquire)
                    || shared.glyphs_pending.load(Ordering::Acquire) == 0
            });
        }

        let theme = shared.theme();
        let theme_changed = theme != pacing.last_rendered_theme;
        let force_full = pacing.was_hidden || metrics_changed;
        let captured_gen = pane.dirty_generation();
        let Some(frame) = capture::capture(
            pane,
            &mut grid,
            &mut overlay,
            force_full,
            viewport,
            padding,
            cell_metrics.cell_height,
        ) else {
            continue;
        };
        if focused && let Some(port) = shared.ports.pane() {
            port.sync_security(true, frame.captured_password_input);
        }

        let captured_cursor = frame.captured_cursor;
        let cursor_changed = shared.set_cursor_metrics(CursorMetricsSnapshot {
            cursor_col: captured_cursor.0,
            cursor_row: captured_cursor.1,
            cols: captured_cursor.2.max(1),
            rows: captured_cursor.3.max(1),
            cell_width_pt: cell_metrics.cell_width,
            cell_height_pt: cell_metrics.cell_height,
            padding,
        });
        let line_top =
            f32::from(padding.top) + f32::from(captured_cursor.1) * cell_metrics.cell_height;
        metrics_sink.record_cursor_line(CursorLine {
            top: saturating_u32(f64::from(line_top.floor())),
            bottom: saturating_u32(f64::from((line_top + cell_metrics.cell_height).ceil())),
        });

        let preedit_gen = shared.preedit_generation();
        if preedit_gen != pacing.last_preedit_gen
            || (captured_cursor != last_preedit_cursor && !overlay.preedit().is_empty())
        {
            let preedit = shared.preedit();
            apply_preedit(
                &mut overlay,
                &mut grid,
                preedit.as_ref(),
                (captured_cursor.0, captured_cursor.1),
            );
            pacing.last_preedit_gen = preedit_gen;
            last_preedit_cursor = captured_cursor;
        }

        if cursor_changed && !overlay.preedit().is_empty() {
            let id = pane.pane_id().clone();
            dispatch2::DispatchQueue::main()
                .exec_async(move || super::invalidate_ime_coordinates(&id));
        }

        if theme_changed {
            grid.invalidate();
        }

        if shared.glyphs_ready.swap(false, Ordering::AcqRel) {
            // An off-thread CoreText glyph completed: rebuild rows so placeholders resolve on this frame.
            grid.invalidate();
        }

        // DEC mode 2026 synchronized-output gating (Gate 8): hold partial synchronized updates
        // briefly until the application finishes its atomic frame.
        if frame.sync_active {
            let started = *sync_hold_since.get_or_insert_with(Instant::now);
            if started.elapsed() < SYNC_OUTPUT_MAX_HOLD {
                continue;
            }
        } else {
            sync_hold_since = None;
        }

        let mut atlas_switched = false;
        if gpu_pane.as_ref().is_none_or(|(k, _, _)| k != &atlas_key) {
            let (renderer, entry) = gpu.pool().create_pane(atlas_key.clone());
            gpu_pane = Some((atlas_key, renderer, entry));
            atlas_switched = true;
            scene = Scene::default();
            grid.invalidate();
        }
        let Some((_, renderer, shared_entry)) = gpu_pane.as_mut() else {
            continue;
        };

        kitty_frame = kitty_frame.wrapping_add(1);
        frame.upload(
            pane,
            renderer,
            kitty_frame,
            &cell_metrics,
            metrics_changed || atlas_switched,
        );
        let alternate_screen = frame.alternate_screen;
        let Some((t0, frame)) = drawable.acquire(pane, shared, width, height, period) else {
            continue;
        };
        let tw = frame.texture.width();
        let th = frame.texture.height();
        let view = frame
            .texture
            .create_view(&wgpu::TextureViewDescriptor::default());

        let cursor_look = CursorLook {
            style: CursorStyle::Block,
            focused,
        };
        {
            let mut entry = shared_entry
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let SharedGlyphEntry {
                atlas,
                pages,
                fonts,
            } = &mut *entry;
            rasterizer.begin_frame();
            let update = scene.update(
                &mut grid,
                &mut Inputs {
                    theme: &theme,
                    metrics: cell_metrics,
                    cursor: cursor_look,
                    overlay: &overlay,
                    fonts,
                    atlas,
                    rasterizer: &mut rasterizer,
                },
            );
            renderer.upload_glyphs(pages, atlas, atlas_switched);
            renderer.upload_instances(&scene, &update);
        }

        let clip = [0, 0, tw, th];
        let backdrop = if alternate_screen {
            theme.alternate_screen_background(&grid)
        } else {
            theme.background
        };
        let _ = renderer.prepare_draw(
            clip,
            [f32_from_u32(inset_x), f32_from_u32(inset_top)],
            [0.0; 4],
            [1.0, 1.0],
            backdrop,
            &cell_metrics,
        );

        let cmd = encode_frame(gpu, renderer, &view, clip, &theme);
        if !shared.effective_visible(pane) {
            pacing.was_hidden = true;
            shared.signal();
            continue;
        }
        let job = SubmitJob {
            cmd,
            frame,
            ack: Arc::clone(&ack),
            immediate: focused || viewport_changed,
            viewport: viewport_changed.then(|| (Arc::clone(shared), viewport_generation)),
            started_at: t0,
            metrics: Arc::clone(metrics_sink),
        };
        submitted_frames = submitted_frames.saturating_add(1);
        if !gpu.enqueue(job) {
            submitted_frames = submitted_frames.saturating_sub(1);
            break;
        }
        shared.record_opening_frame();
        shared.presented_seq.fetch_add(1, Ordering::Release);
        pacing.presented(captured_gen, theme);
        if (tw, th) != (width, height) {
            drawable.configured = (0, 0);
        }
    }

    // Drain any in-flight submitted frame before dropping `wgpu::Surface` so the process-wide
    // queue submitter never presents a `SurfaceTexture` whose `CAMetalLayer` was deallocated.
    ack.wait_for(submitted_frames);
}

fn encode_frame(
    gpu: &GpuContext,
    renderer: &GpuRenderer,
    view: &wgpu::TextureView,
    clip: [u32; 4],
    theme: &Theme,
) -> wgpu::CommandBuffer {
    let mut encoder =
        gpu.pool()
            .shared()
            .device()
            .create_command_encoder(&wgpu::CommandEncoderDescriptor {
                label: Some("sigo-pane-render"),
            });
    {
        let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
            label: Some("sigo-pane-pass"),
            color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                view,
                resolve_target: None,
                ops: wgpu::Operations {
                    load: wgpu::LoadOp::Clear(wgpu::Color {
                        r: f64::from(theme.background.0) / 255.0,
                        g: f64::from(theme.background.1) / 255.0,
                        b: f64::from(theme.background.2) / 255.0,
                        a: 1.0,
                    }),
                    store: wgpu::StoreOp::Store,
                },
                depth_slice: None,
            })],
            depth_stencil_attachment: None,
            timestamp_writes: None,
            occlusion_query_set: None,
            multiview_mask: None,
        });
        renderer.record_pane(&mut pass, clip);
    }

    encoder.finish()
}

#[cfg(test)]
mod tests {
    use super::*;
    use sigo_terminal_renderer::grid::{Cell, Color};
    use sigo_terminal_renderer::scene::Metrics;

    #[test]
    fn fractional_cells_fill_the_viewport_between_the_insets() {
        for dpr in [1_u16, 2] {
            let metrics = Metrics {
                cell_width: 8.4,
                dpr: f32::from(dpr),
                ..Metrics::default()
            };
            let width = 1086 * dpr;
            let inset = 8 * dpr;
            let (cell_width, _) = metrics.device_cell();
            let cols = PaneViewport {
                width: u32::from(width),
                height: 1,
                insets: (u32::from(inset) * 2, 0),
                cell: (cell_width, 1.0),
                cell_px: (0, 0),
                dpr: 1.0,
            }
            .grid()
            .cols;
            let right =
                i32::from(width) - i32::from(inset) - metrics.column_edge(usize::from(cols));
            assert_eq!(cols, 127);
            // The right inset is at least the left one and never fits another cell.
            assert!(right >= i32::from(inset));
            assert!(f64::from(right) < f64::from((f32::from(inset) + cell_width).ceil()));
        }
    }

    #[test]
    fn light_palette_wakes_an_idle_pane_and_colors_default_and_ansi_cells() {
        let shared = PaneRenderShared::new();
        let mut palette = serde_json::json!({
            "background": "#FCFCFD",
            "foreground": "#27272A",
            "ansi": [
                "#27272A", "#B91C1C", "#15803D", "#B45309", "#1D4ED8", "#A21CAF", "#0E7490",
                "#A1A1AA", "#6B6B75", "#991B1B", "#166534", "#92400E", "#1E40AF", "#86198F",
                "#155E75", "#D4D4D8"
            ]
        });

        shared.set_palette(&palette);
        assert!(*shared.wake.lock().unwrap());
        let light = shared.theme();
        let paint = light.paint(&Cell::BLANK);
        assert_eq!(paint.background, Rgb(252, 252, 253));
        assert_eq!(paint.text, Rgb(39, 39, 42));
        assert_eq!(light.cursor, paint.text);
        let red = Cell {
            fg: Color::Palette(1),
            ..Cell::BLANK
        };
        assert_eq!(light.paint(&red).text, Rgb(185, 28, 28));

        *shared.wake.lock().unwrap() = false;
        shared.set_palette(&palette);
        assert!(!*shared.wake.lock().unwrap());

        palette["foreground"] = serde_json::json!("invalid");
        shared.set_palette(&palette);
        assert_eq!(shared.theme(), light);
        assert!(!*shared.wake.lock().unwrap());
    }

    #[test]
    fn default_colors_parse_opaque_hex_and_reject_malformed_values() {
        assert_eq!(
            parse_default_colors(
                &serde_json::json!({ "foreground": "#27272A", "background": "#ffffff" })
            ),
            Some(DefaultColors {
                foreground: 0x0027_272a,
                background: 0x00ff_ffff,
                cursor: 0x0027_272a,
            })
        );
        for background in ["#ffffffff", "ffffff", "#fff"] {
            assert_eq!(
                parse_default_colors(
                    &serde_json::json!({ "foreground": "#27272A", "background": background })
                ),
                None
            );
        }
    }

    #[test]
    fn visibility_transitions_wake_the_render_loop_in_both_directions() {
        let shared = PaneRenderShared::new();
        *shared.wake.lock().unwrap() = false;

        shared.set_window_visibility(WindowVisibility::OnScreen);
        assert!(*shared.wake.lock().unwrap());
        *shared.wake.lock().unwrap() = false;
        shared.set_window_visibility(WindowVisibility::OnScreen);
        assert!(!*shared.wake.lock().unwrap());

        shared.set_window_visibility(WindowVisibility::Hidden);
        assert!(*shared.wake.lock().unwrap());
        *shared.wake.lock().unwrap() = false;
        shared.set_prop_visible(false);
        assert!(*shared.wake.lock().unwrap());
        *shared.wake.lock().unwrap() = false;
        shared.set_prop_visible(true);
        assert!(*shared.wake.lock().unwrap());
    }

    #[test]
    fn an_opening_window_accepts_a_bounded_number_of_frames_until_it_is_on_screen() {
        let shared = PaneRenderShared::new();
        assert!(!shared.window_accepts_frames());

        shared.set_window_visibility(WindowVisibility::Opening);
        assert!(shared.window_accepts_frames());
        shared.record_opening_frame();
        assert!(shared.window_accepts_frames());
        // Geometry updates while opening do not refill the budget.
        shared.set_window_visibility(WindowVisibility::Opening);
        shared.record_opening_frame();
        assert!(!shared.window_accepts_frames());

        shared.set_window_visibility(WindowVisibility::OnScreen);
        shared.record_opening_frame();
        assert!(shared.window_accepts_frames());
        shared.set_window_visibility(WindowVisibility::Hidden);
        assert!(!shared.window_accepts_frames());
    }
}
