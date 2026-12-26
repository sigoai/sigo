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

use std::ffi::c_void;
use std::sync::atomic::{AtomicBool, AtomicU8, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, LazyLock, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use nsh_core::JsonValue;
use sigo_terminal_client::{DefaultColors, TerminalPane, WakeSink};
use sigo_terminal_renderer::color::{Rgb, Theme};
use sigo_terminal_renderer::gpu::GpuRenderer;
use sigo_terminal_renderer::gpu_kitty::ImageStamp;
use sigo_terminal_renderer::grid::Grid;
use sigo_terminal_renderer::overlay::{LinkSpan, Overlay, Scrollbar, Span};
use sigo_terminal_renderer::packed;
use sigo_terminal_renderer::preedit::{PreeditComposition, apply_preedit};
use sigo_terminal_renderer::scene::{CursorLook, CursorStyle, Inputs, Metrics, Scene};
use sigo_terminal_renderer::shared_atlas::{GlyphAtlasKey, SharedGlyphEntry, measure_cell_metrics};
use sigo_terminal_renderer::wgpu;

use crate::appkit::glyph_cache::{AsyncGlyphCache, GlyphFontMetrics};
use crate::appkit::pane::pointer::CellMetricsCss;
use crate::appkit::pane::submitter::{
    FrameAck, GpuContext, PaneRenderError, SURFACE_FORMAT, SubmitJob, set_current_thread_qos,
};
use crate::appkit::pane::viewport::PaneViewport;
use crate::numeric::{f32_from_u32, f32_from_u64, saturating_u32};
use crate::workbench::{CursorLine, PaneRenderMetrics};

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

/// How long a hidden pane keeps the frames it is not showing, so going back and forth between two
/// tabs allocates nothing.
const KEEP_SPARE_FRAMES: Duration = Duration::from_secs(1);

/// The surface size of a pane that let its spare frames go. A full-window frame is 44 MB on a 5K
/// display, and a layer has three.
const NO_SPARE_FRAMES: (u32, u32) = (1, 1);

/// Frames a pane may present before its window is on screen. A window's drawables are not recycled
/// until it is composited, so this must stay below `CAMetalLayer.maximumDrawableCount` (3).
const OPENING_FRAMES: u8 = 2;

/// State shared between the main-thread `SigoPaneSurfaceView`/`SigoPaneImeView` and the pane's render thread.
pub(crate) struct PaneRenderShared {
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
    pub(crate) fn new() -> Self {
        Self {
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

    pub(crate) fn set_cursor_metrics(&self, metrics: CursorMetricsSnapshot) {
        *self
            .cursor_metrics
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = metrics;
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
        self.prop_visible.load(Ordering::Acquire)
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
        metrics: Arc<PaneRenderMetrics>,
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

struct AliveGuard(Arc<PaneRenderMetrics>);

impl Drop for AliveGuard {
    fn drop(&mut self) {
        self.0.record_thread_exit();
    }
}

fn surface_configuration(
    width: u32,
    height: u32,
    present_mode: wgpu::PresentMode,
) -> wgpu::SurfaceConfiguration {
    wgpu::SurfaceConfiguration {
        usage: wgpu::TextureUsages::RENDER_ATTACHMENT,
        format: SURFACE_FORMAT,
        color_space: wgpu::SurfaceColorSpace::Srgb,
        width,
        height,
        present_mode,
        desired_maximum_frame_latency: FRAME_LATENCY,
        alpha_mode: wgpu::CompositeAlphaMode::Opaque,
        view_formats: vec![],
    }
}

fn present_mode() -> wgpu::PresentMode {
    match std::env::var("SIGO_PRESENT_MODE").as_deref() {
        Ok("fifo") => wgpu::PresentMode::Fifo,
        _ => wgpu::PresentMode::Immediate,
    }
}

fn effective_period_us(focused: bool, display_period_us: u32) -> u32 {
    if focused {
        display_period_us.max(1_000)
    } else {
        display_period_us.max(UNFOCUSED_PERIOD_US).max(1_000)
    }
}

fn aligned_pacing_deadline(
    now: Instant,
    last_present: Instant,
    period: Duration,
    epoch: Instant,
    focused: bool,
    has_pending_key: bool,
) -> Option<Instant> {
    if focused && has_pending_key {
        return None;
    }
    let min_next = last_present + period;
    if !focused {
        if min_next <= now {
            return None;
        }
        let period_ns = period.as_nanos().max(1);
        let soft_next = last_present
            + Duration::from_nanos(u64::try_from((period_ns * 3) / 4).unwrap_or(u64::MAX));
        let base = if now >= soft_next { now } else { soft_next };
        let since_epoch = base.saturating_duration_since(epoch).as_nanos();
        let slot = since_epoch.div_ceil(period_ns);
        let aligned =
            epoch + Duration::from_nanos(u64::try_from(slot * period_ns).unwrap_or(u64::MAX));
        return (aligned > now).then_some(aligned);
    }
    (min_next > now).then_some(min_next)
}

fn render_loop(
    pane: &Arc<TerminalPane>,
    shared: &Arc<PaneRenderShared>,
    metrics_sink: &Arc<PaneRenderMetrics>,
    layer: &LayerHandle,
    rt_handle: &tokio::runtime::Handle,
) {
    metrics_sink.record_thread_spawn();
    let _alive = AliveGuard(Arc::clone(metrics_sink));

    let mut last_qos_focused = pane.is_focused();
    set_current_thread_qos(last_qos_focused);

    let gpu = match GpuContext::global(rt_handle) {
        Ok(ctx) => ctx,
        Err(err) => {
            tracing::error!(pane_id = pane.pane_id(), error = %err, "failed to initialize Metal GPU context");
            return;
        }
    };

    // SAFETY: `layer.0` is the pane's `CAMetalLayer`, owned by `SigoPaneSurfaceView`, which stays
    // alive until `PaneRenderHandle::drop` joins this thread.
    let surface = match unsafe {
        gpu.instance()
            .create_surface_unsafe(wgpu::SurfaceTargetUnsafe::CoreAnimationLayer(layer.0))
    } {
        Ok(s) => s,
        Err(err) => {
            tracing::error!(pane_id = pane.pane_id(), error = %err, "failed to create CAMetalLayer wgpu surface");
            return;
        }
    };

    let mode = present_mode();
    let epoch = *PACE_EPOCH;
    let mut last_rendered_theme = shared.theme();
    let mut overlay = Overlay::default();
    let initial_dpr = f32::from_bits(shared.scale_bits.load(Ordering::Acquire)).max(1.0);
    let initial_font = pane.font();
    let initial_metrics =
        measure_cell_metrics(&initial_font.family, initial_font.size_px, initial_dpr);
    let (init_cell_w, init_cell_h) = initial_metrics.slot();
    let wake_shared = Arc::clone(shared);
    let mut rasterizer = AsyncGlyphCache::global().pane_rasterizer(
        GlyphFontMetrics {
            size_px: initial_font.size_px * initial_metrics.dpr,
            baseline_px: initial_metrics.baseline * initial_metrics.dpr,
            cell_w_px: init_cell_w,
            row_h_px: init_cell_h,
        },
        Arc::clone(&shared.glyphs_ready),
        Arc::clone(&shared.glyphs_pending),
        Arc::new(move || wake_shared.signal()),
    );
    let mut grid = Grid::new(80, 24);
    let mut scene = Scene::default();
    let mut gpu_pane: Option<(GlyphAtlasKey, GpuRenderer, Arc<Mutex<SharedGlyphEntry>>)> = None;
    let ack = Arc::new(FrameAck::default());
    let mut submitted_frames = 0_u64;
    let mut kitty_frame = 0_u32;
    let mut configured = (0_u32, 0_u32);
    let mut last_target = None;
    let mut last_metrics: Option<Metrics> = None;
    let mut last_present: Option<Instant> = None;
    let mut last_rendered_gen = 0_u64;
    let mut last_preedit_gen = u64::MAX;
    let mut last_preedit_cursor = (u16::MAX, u16::MAX, 0_u16, 0_u16);
    let mut was_hidden = true;
    let mut hidden_since: Option<Instant> = None;
    let mut sync_hold_since: Option<Instant> = None;

    loop {
        // Park cleanly when idle or hidden so idle panes run at 0 FPS and hidden panes do 0 renders.
        let mut let_go = false;
        {
            let mut wake = shared
                .wake
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            while !shared.quit.load(Ordering::Acquire) {
                let visible = shared.effective_visible(pane);
                let glyphs_batch_ready = shared.glyphs_ready.load(Ordering::Acquire)
                    && shared.glyphs_pending.load(Ordering::Acquire) == 0;
                let dirty = pane.dirty_generation() != last_rendered_gen
                    || shared.preedit_generation() != last_preedit_gen
                    || shared.theme() != last_rendered_theme
                    || glyphs_batch_ready
                    || shared.viewport_frame_pending()
                    || was_hidden;
                if *wake && visible && dirty {
                    break;
                }
                if visible {
                    hidden_since = None;
                } else {
                    was_hidden = true;
                    if configured != (0, 0) && configured != NO_SPARE_FRAMES {
                        let since = *hidden_since.get_or_insert_with(Instant::now);
                        let left = KEEP_SPARE_FRAMES.saturating_sub(since.elapsed());
                        if left.is_zero() {
                            let_go = true;
                            break;
                        }
                        *wake = false;
                        (wake, _) = shared
                            .cv
                            .wait_timeout(wake, left)
                            .unwrap_or_else(std::sync::PoisonError::into_inner);
                        continue;
                    }
                }
                *wake = false;
                wake = shared
                    .cv
                    .wait(wake)
                    .unwrap_or_else(std::sync::PoisonError::into_inner);
            }
            *wake = false;
        }
        if shared.quit.load(Ordering::Acquire) {
            break;
        }
        if let_go {
            // A new size makes the layer drop the frames it has to spare. The one it shows stays
            // until the next is presented, so the pane comes back with it.
            ack.wait_for(submitted_frames);
            let (width, height) = NO_SPARE_FRAMES;
            gpu.configure_surface(&surface, &surface_configuration(width, height, mode));
            configured = NO_SPARE_FRAMES;
            hidden_since = None;
            continue;
        }
        if !shared.effective_visible(pane) {
            was_hidden = true;
            continue;
        }

        let mut focused = pane.is_focused();
        if focused != last_qos_focused {
            last_qos_focused = focused;
            set_current_thread_qos(focused);
        }

        let display_us = shared.period_us.load(Ordering::Acquire);
        let period = Duration::from_micros(u64::from(effective_period_us(focused, display_us)));
        let batch_ready = shared.glyphs_ready.load(Ordering::Acquire)
            && shared.glyphs_pending.load(Ordering::Acquire) == 0;
        let has_key = pane.has_pending_key_echo()
            || shared.preedit_generation() != last_preedit_gen
            || batch_ready;
        if !was_hidden && !shared.viewport_frame_pending() && !has_key && shared.vsync_active() {
            // Scrolling: draw on the next display refresh after this frame became due, focused or
            // not, so every scrolled frame lands on the same display phase.
            let due_tick = shared.vsync_seq();
            let timed_out = shared.wait_until(Instant::now() + period * 2, || {
                shared.vsync_seq() != due_tick
                    || !shared.vsync_active()
                    || shared.viewport_frame_pending()
                    || shared.quit.load(Ordering::Acquire)
                    || !shared.effective_visible(pane)
                    || pane.has_pending_key_echo()
            });
            shared.clear_wake();
            if timed_out {
                // The link stopped ticking without pausing (window covered, screen asleep).
                shared.set_vsync_active(false);
            }
            if shared.quit.load(Ordering::Acquire) {
                break;
            }
            if !shared.effective_visible(pane) {
                was_hidden = true;
                continue;
            }
        } else if !was_hidden
            && !shared.viewport_frame_pending()
            && let Some(last) = last_present
            && let Some(deadline) =
                aligned_pacing_deadline(Instant::now(), last, period, epoch, focused, has_key)
        {
            let _ = shared.wait_until(deadline, || {
                let ready_now = shared.glyphs_ready.load(Ordering::Acquire)
                    && shared.glyphs_pending.load(Ordering::Acquire) == 0;
                shared.viewport_frame_pending()
                    || shared.vsync_active()
                    || shared.quit.load(Ordering::Acquire)
                    || !shared.effective_visible(pane)
                    || (!focused && pane.is_focused())
                    || (focused
                        && (pane.has_pending_key_echo()
                            || shared.preedit_generation() != last_preedit_gen
                            || ready_now))
            });
            shared.clear_wake();
            if shared.quit.load(Ordering::Acquire) {
                break;
            }
            if !shared.effective_visible(pane) {
                was_hidden = true;
                continue;
            }
            focused = pane.is_focused();
            if focused != last_qos_focused {
                last_qos_focused = focused;
                set_current_thread_qos(focused);
            }
        }

        let viewport_generation = shared.viewport_generation.load(Ordering::Acquire);
        let viewport_changed =
            viewport_generation != shared.rendered_viewport_generation.load(Ordering::Acquire);
        let width = shared.width.load(Ordering::Acquire);
        let height = shared.height.load(Ordering::Acquire);
        if width == 0 || height == 0 {
            continue;
        }
        let dpr = f32::from_bits(shared.scale_bits.load(Ordering::Acquire)).max(1.0);
        let live_font = pane.font();
        let cell_metrics = measure_cell_metrics(&live_font.family, live_font.size_px, dpr);
        shared.set_cell_metrics(cell_metrics.cell_width, cell_metrics.cell_height);
        let metrics_changed = last_metrics != Some(cell_metrics);
        last_metrics = Some(cell_metrics);

        let (cell_w_px, cell_h_px) = cell_metrics.slot();
        rasterizer.update_metrics(GlyphFontMetrics {
            size_px: live_font.size_px * cell_metrics.dpr,
            baseline_px: cell_metrics.baseline * cell_metrics.dpr,
            cell_w_px,
            row_h_px: cell_h_px,
        });
        let (cell_width, cell_height) = cell_metrics.device_cell();
        let padding = shared.padding();
        let device = |points: u16| saturating_u32(f64::from((f32::from(points) * dpr).round()));
        let (inset_x, inset_top) = (device(padding.x), device(padding.top));
        let viewport = PaneViewport {
            width,
            height,
            insets: (
                inset_x.saturating_mul(2),
                inset_top.saturating_add(device(padding.bottom)),
            ),
            cell: (cell_width, cell_height),
            cell_px: (cell_w_px, cell_h_px),
            dpr,
        };
        metrics_sink.record_viewport(viewport);
        let grid_target = viewport.grid();
        let divider_locked =
            crate::workbench_handles().is_ok_and(|(_, wb)| wb.is_viewer_fit_locked());
        let target = (grid_target, cell_w_px, cell_h_px);
        // A divider preview owns the viewport until it commits.
        if !divider_locked && last_target != Some(target) {
            // The first grid mounts the pane; while it observes, a grid only sizes its next take.
            pane.resize(grid_target.cols, grid_target.rows, cell_w_px, cell_h_px);
            last_target = Some(target);
        }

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
        let theme_changed = theme != last_rendered_theme;
        let force_full = was_hidden || metrics_changed;
        let captured_gen = pane.dirty_generation();
        let mut sync_active = false;
        let mut alternate_screen = false;
        let mut captured_cursor = (0_u16, 0_u16, grid.cols(), grid.rows());
        let mut captured_kitty_placements: Vec<u32> = Vec::new();
        let mut captured_kitty_uploads = Vec::new();
        let mut captured_kitty_cleared = false;
        let mut captured_kitty_offset = 0_i32;
        let mut captured_sub_row_px = 0.0_f32;
        let mut captured_password_input = false;
        let prev_overlay = overlay.clone();
        let capture_ok = pane.with_render_frame(force_full, |state, extras| {
            sync_active = state.modes.synchronized_output();
            alternate_screen = state.screen.is_alternate();
            captured_cursor = (state.cursor.x, state.cursor.y, state.cols, state.rows);
            captured_password_input = extras.password_input;
            let visibility = state.cursor.visibility;
            let cursor_flags =
                u32::from(visibility.in_viewport()) | (u32::from(visibility.is_visible()) << 1);
            let raw_cursor_style = match state.cursor.style {
                sigo_terminal_client::CursorStyle::Bar => 0,
                sigo_terminal_client::CursorStyle::Block => 1,
                sigo_terminal_client::CursorStyle::Underline => 2,
                sigo_terminal_client::CursorStyle::BlockHollow => 3,
            };
            let screen = packed::Screen {
                cols: state.cols,
                rows: state.rows,
                cursor_x: state.cursor.x,
                cursor_y: state.cursor.y,
                cursor_flags,
                cursor_style: raw_cursor_style,
                modes: state.modes.bits(),
            };
            let grid_resized = state.cols.max(1) != grid.cols() || state.rows.max(1) != grid.rows();
            packed::set_screen(&mut grid, &screen);
            if force_full || state.full || grid_resized {
                for row in 0..state.rows {
                    if let Some(cells) = state.row_cells(row) {
                        let extras_row = state.row_extras(row).unwrap_or(&[]);
                        let _ = packed::apply_packed_row(&mut grid, row, cells, extras_row);
                    }
                }
            } else {
                for &row in &state.dirty_rows {
                    if let Some(cells) = state.row_cells(row) {
                        let extras_row = state.row_extras(row).unwrap_or(&[]);
                        let _ = packed::apply_packed_row(&mut grid, row, cells, extras_row);
                    }
                }
            }

            // Populate interactive overlay (selection, hovered link, search matches, scrollbar,
            // and native fractional sub-row scrollback).
            overlay.selection = extras.selection.map(|s| Span {
                start_row: s.start_row,
                start_col: s.start_col,
                end_row: s.end_row,
                end_col: s.end_col,
                rectangle: s.rectangle,
            });
            overlay.link = extras.hovered_link.as_ref().map(|link| LinkSpan {
                row: link.row,
                start_col: link.start_col,
                end_col: link.end_col,
            });
            overlay.set_match_spans(
                extras
                    .search_matches
                    .iter()
                    .map(|m| Span {
                        start_row: m.start_row,
                        start_col: m.start_col,
                        end_row: m.end_row,
                        end_col: m.end_col,
                        rectangle: false,
                    })
                    .collect(),
                extras.active_search_match,
            );
            let (origin_x, origin_y) = (f32::from(padding.x), f32::from(padding.top));
            let viewport_w_css = f32_from_u32(width) / dpr;
            let viewport_h_css = f32_from_u32(height) / dpr;
            let total = extras.scrollback.total_rows;
            let len = extras.scrollback.visible_rows;
            overlay.scrollbar = if total > len && len > 0 {
                let max_offset = total - len;
                let track_top = 4.0_f32;
                let track_height = (viewport_h_css - 8.0).max(16.0);
                let ratio = (f32_from_u64(len) / f32_from_u64(total)).clamp(0.05, 1.0);
                let thumb_height = (track_height * ratio).max(24.0).min(track_height);
                let progress = (f32_from_u64(extras.scrollback.viewport_offset)
                    / f32_from_u64(max_offset))
                .clamp(0.0, 1.0);
                let thumb_top = track_top + progress * (track_height - thumb_height);
                Some(Scrollbar {
                    left: (viewport_w_css - 10.0).max(0.0) - origin_x,
                    track_top: track_top - origin_y,
                    track_height,
                    thumb_top: thumb_top - origin_y,
                    thumb_height,
                    opacity: if extras.scrollback.at_bottom {
                        0.35
                    } else {
                        1.0
                    },
                    scrolled: !extras.scrollback.at_bottom,
                })
            } else {
                None
            };
            let decoded_above = extras.above_row.as_ref().and_then(|above| {
                packed::decode_packed_cells(&mut grid, above.cols, &above.cells, &above.extras).ok()
            });
            overlay.set_native_above_row(
                state.cols,
                decoded_above,
                extras.scrollback.sub_row * cell_metrics.cell_height,
                cell_metrics.cell_height,
            );
            captured_sub_row_px = overlay.scroll();
            if !overlay.same_cells(&prev_overlay) {
                grid.invalidate();
            }

            captured_kitty_placements = state.raw_placements.to_vec();
            captured_kitty_uploads.clone_from(&extras.kitty_uploads);
            captured_kitty_cleared = extras.kitty_cleared;
            captured_kitty_offset = extras.kitty_scroll_offset;
        });
        if capture_ok.is_err() {
            continue;
        }
        if focused && let Ok((_, wb)) = crate::workbench_handles() {
            let _ = wb
                .interactions()
                .sync_pane_security(true, captured_password_input);
        }

        shared.set_cursor_metrics(CursorMetricsSnapshot {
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
        if preedit_gen != last_preedit_gen
            || (captured_cursor != last_preedit_cursor && !overlay.preedit().is_empty())
        {
            let preedit = shared.preedit();
            apply_preedit(
                &mut overlay,
                &mut grid,
                preedit.as_ref(),
                (captured_cursor.0, captured_cursor.1),
            );
            last_preedit_gen = preedit_gen;
            last_preedit_cursor = captured_cursor;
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
        if sync_active {
            let started = *sync_hold_since.get_or_insert_with(Instant::now);
            if started.elapsed() < SYNC_OUTPUT_MAX_HOLD {
                continue;
            }
        } else {
            sync_hold_since = None;
        }

        let atlas_key = GlyphAtlasKey::new(&live_font.family, live_font.size_px, cell_metrics);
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

        // Update Kitty graphics textures & placements (`NT-07`).
        kitty_frame = kitty_frame.wrapping_add(1);
        if captured_kitty_cleared {
            renderer.clear_kitty();
        }
        for upload in &captured_kitty_uploads {
            renderer.set_kitty_image(
                upload.image_id,
                ImageStamp {
                    generation: upload.generation,
                    frame: kitty_frame,
                },
                upload.data.width,
                upload.data.height,
                &upload.data.rgba,
            );
        }
        renderer.set_kitty_placements(&captured_kitty_placements, kitty_frame);
        renderer.set_kitty_offset(captured_kitty_offset);
        renderer.upload_kitty(&cell_metrics, metrics_changed || atlas_switched);
        renderer.set_scroll(captured_sub_row_px);

        if (width, height) != configured {
            let validation = gpu
                .pool()
                .shared()
                .device()
                .push_error_scope(wgpu::ErrorFilter::Validation);
            gpu.configure_surface(&surface, &surface_configuration(width, height, mode));
            if let Some(error) = rt_handle.block_on(validation.pop()) {
                tracing::warn!(pane_id = pane.pane_id(), %error, "Metal surface configuration failed");
                configured = (0, 0);
                std::thread::sleep(period);
                shared.signal();
                continue;
            }
            configured = (width, height);
        }

        let t0 = Instant::now();
        let frame = match surface.get_current_texture() {
            wgpu::CurrentSurfaceTexture::Success(f)
            | wgpu::CurrentSurfaceTexture::Suboptimal(f) => f,
            wgpu::CurrentSurfaceTexture::Outdated | wgpu::CurrentSurfaceTexture::Lost => {
                configured = (0, 0);
                shared.signal();
                continue;
            }
            _ => {
                std::thread::sleep(period);
                shared.signal();
                continue;
            }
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
                    view: &view,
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

        if !shared.effective_visible(pane) {
            was_hidden = true;
            shared.signal();
            continue;
        }
        let job = SubmitJob {
            cmd: encoder.finish(),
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
        last_present = Some(Instant::now());
        last_rendered_gen = captured_gen;
        last_rendered_theme = theme;
        was_hidden = false;
        if (tw, th) != (width, height) {
            configured = (0, 0);
        }
    }

    // Drain any in-flight submitted frame before dropping `wgpu::Surface` so the process-wide
    // queue submitter never presents a `SurfaceTexture` whose `CAMetalLayer` was deallocated.
    ack.wait_for(submitted_frames);
}

#[cfg(test)]
mod tests {
    use super::*;
    use sigo_terminal_renderer::grid::{Cell, Color};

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
