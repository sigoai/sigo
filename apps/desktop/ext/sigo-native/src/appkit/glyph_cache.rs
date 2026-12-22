//! Process-wide off-render-thread CoreText async glyph cache for CJK and emoji (SIGO-1052, ADR-0087 section 4).
//!
//! Render threads never invoke CoreText directly. On a cache miss, [`PaneGlyphRasterizer`] queues
//! an urgent rasterization job (`QOS_CLASS_USER_INTERACTIVE`), returns `None`, and reports
//! `last_was_placeholder() == true` so `sigo-terminal-renderer` never caches a placeholder in the
//! GPU atlas. When the worker finishes, it wakes every pane waiting on that glyph so the glyph
//! resolves on the very next frame (`<= 1` placeholder frame). A background pre-rasterization
//! worker (`QOS_CLASS_UTILITY`) warms the common CJK character set (`common-cjk.txt`).
//!
//! All worker and prewarm threads are owned by [`AsyncGlyphCache`] and joined cleanly on shutdown
//! or drop (ADR-0087 section 3).

use std::collections::{HashMap, VecDeque};
use std::ffi::c_void;
use std::ptr::{self, NonNull};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::thread::JoinHandle;
use std::time::Instant;

use objc2_core_foundation::{
    CFArray, CFAttributedString, CFData, CFDictionary, CFMutableAttributedString, CFRange,
    CFRetained, CFString, CFType, CGFloat, kCFBooleanTrue,
};
use objc2_core_graphics::{CGBitmapContextCreate, CGColorSpace, CGContext, CGImageAlphaInfo};
use objc2_core_text::{
    CTFont, CTFontSymbolicTraits, CTFontTableOptions, CTLine, CTRun, kCTFontAttributeName,
    kCTForegroundColorFromContextAttributeName,
};
use read_fonts::{
    tables::sbix::{HeaderFlags, Sbix},
    types::{GlyphId, Tag},
};
use sigo_terminal_renderer::atlas::{Bitmap, GlyphStyle, Rasterizer};
use sigo_terminal_renderer::preedit::terminal_char_width;

static COMMON_CJK: &str = include_str!("common-cjk.txt");

const QOS_CLASS_USER_INTERACTIVE: u32 = 0x21;
const QOS_CLASS_UTILITY: u32 = 0x11;
const DEFAULT_URGENT_WORKERS: usize = 4;

/// Sets the macOS pthread QoS class on the current worker thread.
fn set_worker_qos(qos_class: u32) {
    unsafe extern "C" {
        fn pthread_set_qos_class_self_np(qos_class: u32, relative_priority: i32) -> i32;
    }
    // SAFETY: `pthread_set_qos_class_self_np` is a standard macOS libSystem call affecting only
    // the calling thread's QoS class.
    let _ = unsafe { pthread_set_qos_class_self_np(qos_class, 0) };
}

/// Cache key identifying a rasterized platform glyph across all panes sharing font metrics.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
struct CacheKey {
    text: Box<str>,
    style: u8,
    height: u16,
    size_bits: u32,
    baseline_bits: u32,
}

/// Parameters passed to a rasterization backend on a worker thread.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct RasterRequest {
    pub(crate) text: Box<str>,
    pub(crate) style: GlyphStyle,
    pub(crate) width: u16,
    pub(crate) height: u16,
    pub(crate) size_bits: u32,
    pub(crate) baseline_bits: u32,
}

/// Thread-local rasterizer state owned exclusively by one glyph worker thread.
pub(crate) trait WorkerRasterizer: Send {
    fn prime(&mut self) {}
    fn rasterize_request(&mut self, req: &RasterRequest) -> Option<Bitmap>;
}

/// Factory creating one thread-local [`WorkerRasterizer`] per worker thread.
type WorkerFactory = Arc<dyn Fn() -> Box<dyn WorkerRasterizer> + Send + Sync>;

/// Device-pixel font metrics used to key off-thread CoreText rasterization and prewarming.
#[derive(Clone, Copy, Debug, PartialEq)]
#[expect(
    clippy::struct_field_names,
    reason = "the `_px` suffix names the device-pixel unit of each metric; CoreText works in points"
)]
pub(crate) struct GlyphFontMetrics {
    pub size_px: f32,
    pub baseline_px: f32,
    pub cell_w_px: u16,
    pub row_h_px: u16,
}

/// Snapshot of process-wide async glyph cache telemetry (exposed to test automation).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct GlyphCacheStats {
    pub hits: u64,
    pub misses: u64,
    pub placeholder_frames_max: u32,
    pub placeholder_frames_total: u64,
    pub glyphs_resolved: u64,
    pub cached_entries: u64,
    pub prewarm_done: u64,
    pub prewarm_ms: Option<u64>,
    pub ready_us_max: u32,
}

enum Slot {
    Ready(Option<Arc<Bitmap>>),
    Pending(Vec<(u64, Arc<dyn Fn() + Send + Sync>)>),
}

struct UrgentJob {
    key: CacheKey,
    width: u16,
    queued_at: Instant,
}

struct CacheInner {
    map: Mutex<HashMap<CacheKey, Slot>>,
    urgent: Mutex<VecDeque<UrgentJob>>,
    cv: Condvar,
    urgent_in_flight: AtomicU64,
    prewarm_cv: Condvar,
    quit: AtomicBool,
    prewarmed: Mutex<Vec<(u32, u32, u16)>>,
    stats: Mutex<GlyphCacheStats>,
    factory: WorkerFactory,
}

/// Process-wide off-render-thread glyph rasterization cache with owned worker threads.
pub(crate) struct AsyncGlyphCache {
    inner: Arc<CacheInner>,
    workers: Mutex<Vec<JoinHandle<()>>>,
    prewarm_threads: Mutex<Vec<JoinHandle<()>>>,
}

static GLOBAL_CACHE: OnceLock<Arc<AsyncGlyphCache>> = OnceLock::new();

impl AsyncGlyphCache {
    /// Returns the process-wide CoreText async glyph cache.
    #[must_use]
    pub(crate) fn global() -> &'static Arc<Self> {
        GLOBAL_CACHE.get_or_init(|| {
            let workers = std::env::var("SIGO_GLYPH_WORKERS")
                .ok()
                .and_then(|v| v.parse::<usize>().ok())
                .filter(|&n| n > 0 && n <= 8)
                .unwrap_or(DEFAULT_URGENT_WORKERS);
            Arc::new(Self::with_factory(
                workers,
                Arc::new(|| Box::new(CoreTextWorker::default())),
            ))
        })
    }

    /// Gracefully stops and joins all global urgent and prewarm glyph worker threads.
    pub(crate) fn shutdown_global() {
        if let Some(cache) = GLOBAL_CACHE.get() {
            cache.shutdown();
        }
    }

    /// Returns a snapshot of current global glyph cache statistics.
    #[cfg(feature = "automation")]
    #[must_use]
    pub(crate) fn global_stats() -> GlyphCacheStats {
        GLOBAL_CACHE
            .get()
            .map_or_else(GlyphCacheStats::default, |cache| cache.stats())
    }

    pub(crate) fn with_factory(worker_count: usize, factory: WorkerFactory) -> Self {
        let inner = Arc::new(CacheInner {
            map: Mutex::new(HashMap::new()),
            urgent: Mutex::new(VecDeque::new()),
            cv: Condvar::new(),
            urgent_in_flight: AtomicU64::new(0),
            prewarm_cv: Condvar::new(),
            quit: AtomicBool::new(false),
            prewarmed: Mutex::new(Vec::new()),
            stats: Mutex::new(GlyphCacheStats::default()),
            factory,
        });
        let count = worker_count.max(1);
        let mut workers = Vec::with_capacity(count);
        for index in 0..count {
            let worker_inner = Arc::clone(&inner);
            let prime_fonts = index == 0;
            #[expect(
                clippy::disallowed_methods,
                reason = "ADR-0087 section 3: sigo-native owns the glyph workers; GlyphCache joins them on drop"
            )]
            match std::thread::Builder::new()
                .name(format!("sigo-glyph-{index}"))
                .spawn(move || urgent_worker_loop(&worker_inner, prime_fonts))
            {
                Ok(handle) => workers.push(handle),
                Err(err) => {
                    tracing::error!(index, error = %err, "failed to spawn glyph worker thread");
                }
            }
        }
        Self {
            inner,
            workers: Mutex::new(workers),
            prewarm_threads: Mutex::new(Vec::new()),
        }
    }

    /// Starts background pre-rasterization of the common CJK set for the given font metrics once.
    pub(crate) fn ensure_prewarm(&self, metrics: GlyphFontMetrics) {
        if std::env::var("SIGO_GLYPH_PREWARM").as_deref() == Ok("0") {
            return;
        }
        self.ensure_prewarm_chars(
            COMMON_CJK,
            metrics.size_px,
            metrics.baseline_px,
            metrics.cell_w_px,
            metrics.row_h_px,
        );
    }

    pub(crate) fn ensure_prewarm_chars(
        &self,
        charset: &'static str,
        size_px: f32,
        baseline_px: f32,
        cell_w_px: u16,
        row_h_px: u16,
    ) {
        if self.inner.quit.load(Ordering::Acquire) || cell_w_px == 0 || row_h_px == 0 {
            return;
        }
        let key = (size_px.to_bits(), baseline_px.to_bits(), row_h_px);
        {
            let mut done = self
                .inner
                .prewarmed
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            if done.contains(&key) {
                return;
            }
            done.push(key);
        }
        let inner = Arc::clone(&self.inner);
        #[expect(
            clippy::disallowed_methods,
            reason = "ADR-0087 section 3: sigo-native owns the prewarm thread; GlyphCache joins it on drop"
        )]
        match std::thread::Builder::new()
            .name(String::from("sigo-glyph-prewarm"))
            .spawn(move || prewarm_loop(&inner, charset, key.0, key.1, cell_w_px, row_h_px))
        {
            Ok(handle) => {
                self.prewarm_threads
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner)
                    .push(handle);
            }
            Err(err) => {
                tracing::error!(error = %err, "failed to spawn CJK glyph prewarm thread");
            }
        }
    }

    /// Creates a per-pane [`PaneGlyphRasterizer`] front-end bound to this shared cache.
    pub(crate) fn pane_rasterizer(
        self: &Arc<Self>,
        metrics: GlyphFontMetrics,
        glyphs_ready: Arc<AtomicBool>,
        glyphs_pending: Arc<AtomicU64>,
        wake: Arc<dyn Fn() + Send + Sync>,
    ) -> PaneGlyphRasterizer {
        self.ensure_prewarm(metrics);
        self.pane_rasterizer_no_prewarm(
            metrics.size_px,
            metrics.baseline_px,
            glyphs_ready,
            glyphs_pending,
            wake,
        )
    }

    pub(crate) fn pane_rasterizer_no_prewarm(
        self: &Arc<Self>,
        size_px: f32,
        baseline_px: f32,
        glyphs_ready: Arc<AtomicBool>,
        glyphs_pending: Arc<AtomicU64>,
        wake: Arc<dyn Fn() + Send + Sync>,
    ) -> PaneGlyphRasterizer {
        static NEXT_PANE_ID: AtomicU64 = AtomicU64::new(1);
        let pane_id = NEXT_PANE_ID.fetch_add(1, Ordering::Relaxed);
        let pending_cb = Arc::clone(&glyphs_pending);
        let wake_cb: Arc<dyn Fn() + Send + Sync> = Arc::new(move || {
            let prev = pending_cb.try_update(Ordering::AcqRel, Ordering::Acquire, |n| {
                Some(n.saturating_sub(1))
            });
            glyphs_ready.store(true, Ordering::Release);
            // Wake immediately when the final pending glyph in the current batch completes so
            // multi-glyph CJK/emoji bursts resolve in one frame instead of causing thundering-herd
            // intermediate placeholder frames.
            if prev.unwrap_or(1) <= 1 {
                wake();
            }
        });
        PaneGlyphRasterizer {
            cache: Arc::clone(self),
            pane_id,
            size_bits: size_px.to_bits(),
            baseline_bits: baseline_px.to_bits(),
            glyphs_pending,
            wake: wake_cb,
            last_placeholder: false,
            frame: 0,
            had_placeholder_this_frame: false,
            pending: HashMap::new(),
        }
    }

    /// Returns a snapshot of current glyph cache telemetry.
    #[cfg(any(test, feature = "automation"))]
    #[must_use]
    pub(crate) fn stats(&self) -> GlyphCacheStats {
        let mut snapshot = self
            .inner
            .stats
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone();
        let cached = self
            .inner
            .map
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .values()
            .filter(|slot| matches!(slot, Slot::Ready(_)))
            .count() as u64;
        snapshot.cached_entries = cached;
        snapshot
    }

    /// Stops and synchronously joins all urgent worker and background prewarm threads.
    pub(crate) fn shutdown(&self) {
        self.inner.quit.store(true, Ordering::Release);
        {
            let _guard = self
                .inner
                .urgent
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            self.inner.cv.notify_all();
            self.inner.prewarm_cv.notify_all();
        }
        let workers = std::mem::take(
            &mut *self
                .workers
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner),
        );
        for handle in workers {
            let _ = handle.join();
        }
        let prewarms = std::mem::take(
            &mut *self
                .prewarm_threads
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner),
        );
        for handle in prewarms {
            let _ = handle.join();
        }
    }
}

impl Drop for AsyncGlyphCache {
    fn drop(&mut self) {
        self.shutdown();
    }
}

fn complete_urgent_job(
    inner: &CacheInner,
    key: CacheKey,
    bitmap: Option<Bitmap>,
    queued_at: Instant,
) {
    let waiters = {
        let mut map = inner
            .map
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        match map.insert(key, Slot::Ready(bitmap.map(Arc::new))) {
            Some(Slot::Pending(w)) => w,
            _ => Vec::new(),
        }
    };
    let elapsed_us = u32::try_from(queued_at.elapsed().as_micros()).unwrap_or(u32::MAX);
    {
        let mut stats = inner
            .stats
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        stats.ready_us_max = stats.ready_us_max.max(elapsed_us);
    }
    if inner.urgent_in_flight.fetch_sub(1, Ordering::AcqRel) <= 1 {
        let _guard = inner
            .urgent
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        inner.prewarm_cv.notify_all();
    }
    for (_, wake) in waiters {
        wake();
    }
}

fn urgent_worker_loop(inner: &CacheInner, prime_fonts: bool) {
    set_worker_qos(QOS_CLASS_USER_INTERACTIVE);
    let mut rasterizer = (inner.factory)();
    if prime_fonts && !inner.quit.load(Ordering::Acquire) {
        rasterizer.prime();
    }
    loop {
        let job = {
            let mut queue = inner
                .urgent
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            loop {
                if inner.quit.load(Ordering::Acquire) {
                    return;
                }
                if let Some(next) = queue.pop_front() {
                    break next;
                }
                queue = inner
                    .cv
                    .wait(queue)
                    .unwrap_or_else(std::sync::PoisonError::into_inner);
            }
        };
        let req = RasterRequest {
            text: job.key.text.clone(),
            style: GlyphStyle(job.key.style),
            width: job.width,
            height: job.key.height,
            size_bits: job.key.size_bits,
            baseline_bits: job.key.baseline_bits,
        };
        let bitmap = rasterizer.rasterize_request(&req);
        complete_urgent_job(inner, job.key, bitmap, job.queued_at);
    }
}

fn prewarm_loop(
    inner: &CacheInner,
    charset: &str,
    size_bits: u32,
    baseline_bits: u32,
    cell_w_px: u16,
    row_h_px: u16,
) {
    set_worker_qos(QOS_CLASS_UTILITY);
    let started = Instant::now();
    let mut rasterizer = (inner.factory)();
    let mut done = 0_u64;
    let mut unflushed = 0_u64;
    let mut utf8 = [0_u8; 4];

    for ch in charset.chars() {
        if inner.quit.load(Ordering::Acquire) {
            break;
        }
        // Pause background prewarm whenever urgent pane glyphs are in flight so urgent workers
        // never contend with utility prewarm inside CoreText's global font registry locks.
        if inner.urgent_in_flight.load(Ordering::Acquire) > 0 {
            let mut queue = inner
                .urgent
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            while !inner.quit.load(Ordering::Acquire)
                && inner.urgent_in_flight.load(Ordering::Acquire) > 0
            {
                queue = inner
                    .prewarm_cv
                    .wait(queue)
                    .unwrap_or_else(std::sync::PoisonError::into_inner);
            }
            if inner.quit.load(Ordering::Acquire) {
                break;
            }
        }
        let text = ch.encode_utf8(&mut utf8);
        let key = CacheKey {
            text: text.into(),
            style: 0,
            height: row_h_px,
            size_bits,
            baseline_bits,
        };
        let already_present = inner
            .map
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .contains_key(&key);
        if already_present {
            continue;
        }
        let cells = u16::from(terminal_char_width(ch).max(1));
        let width = cell_w_px.saturating_mul(cells.saturating_add(1)).max(1);
        let req = RasterRequest {
            text: key.text.clone(),
            style: GlyphStyle(0),
            width,
            height: row_h_px,
            size_bits,
            baseline_bits,
        };
        let bitmap = rasterizer.rasterize_request(&req);
        {
            let mut map = inner
                .map
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            if map.contains_key(&key) {
                // An urgent worker owns this slot and wakes its waiters on completion.
                continue;
            }
            map.insert(key, Slot::Ready(bitmap.map(Arc::new)));
        }
        done = done.saturating_add(1);
        unflushed = unflushed.saturating_add(1);
        if unflushed >= 32 {
            let mut stats = inner
                .stats
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            stats.prewarm_done = stats.prewarm_done.saturating_add(unflushed);
            unflushed = 0;
        }
    }

    let elapsed_ms = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
    let mut stats = inner
        .stats
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    stats.prewarm_done = stats.prewarm_done.saturating_add(unflushed);
    stats.prewarm_ms = Some(elapsed_ms);
}

/// Per-pane [`Rasterizer`] front-end executed on the pane's render thread.
///
/// Never runs CoreText inline; misses queue urgent work on [`AsyncGlyphCache`] and signal
/// [`Rasterizer::last_was_placeholder`] so the atlas never caches a placeholder.
pub(crate) struct PaneGlyphRasterizer {
    cache: Arc<AsyncGlyphCache>,
    pane_id: u64,
    size_bits: u32,
    baseline_bits: u32,
    glyphs_pending: Arc<AtomicU64>,
    wake: Arc<dyn Fn() + Send + Sync>,
    last_placeholder: bool,
    frame: u64,
    had_placeholder_this_frame: bool,
    pending: HashMap<CacheKey, (u32, u64)>,
}

impl PaneGlyphRasterizer {
    /// Updates font metrics when DPR or font size changes.
    pub(crate) fn update_metrics(&mut self, metrics: GlyphFontMetrics) {
        let new_size = metrics.size_px.to_bits();
        let new_base = metrics.baseline_px.to_bits();
        if (self.size_bits, self.baseline_bits) != (new_size, new_base) {
            self.size_bits = new_size;
            self.baseline_bits = new_base;
            self.pending.clear();
            self.cache.ensure_prewarm(metrics);
        }
    }

    /// Marks the start of a new rendered frame for placeholder-frame accounting.
    pub(crate) fn begin_frame(&mut self) {
        self.frame = self.frame.saturating_add(1);
        self.had_placeholder_this_frame = false;
        self.last_placeholder = false;
    }

    /// Returns `true` if any glyph missed during the current frame.
    #[cfg(test)]
    #[must_use]
    pub(crate) fn had_placeholder_this_frame(&self) -> bool {
        self.had_placeholder_this_frame
    }

    fn record_placeholder(&mut self, key: CacheKey) {
        self.last_placeholder = true;
        self.had_placeholder_this_frame = true;
        let frame = self.frame;
        let entry = self.pending.entry(key).or_insert((0, 0));
        if entry.1 != frame {
            entry.0 = entry.0.saturating_add(1);
            entry.1 = frame;
        }
    }
}

impl Rasterizer for PaneGlyphRasterizer {
    fn rasterize(
        &mut self,
        text: &str,
        style: GlyphStyle,
        width: u16,
        height: u16,
    ) -> Option<Bitmap> {
        let key = CacheKey {
            text: text.into(),
            style: style.0,
            height,
            size_bits: self.size_bits,
            baseline_bits: self.baseline_bits,
        };
        let inner = &self.cache.inner;
        let mut map = inner
            .map
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        match map.get_mut(&key) {
            Some(Slot::Ready(bitmap)) => {
                let out = bitmap.as_deref().cloned();
                drop(map);
                self.last_placeholder = false;
                let mut stats = inner
                    .stats
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner);
                stats.hits = stats.hits.saturating_add(1);
                if let Some((frames, _)) = self.pending.remove(&key) {
                    stats.placeholder_frames_max = stats.placeholder_frames_max.max(frames);
                    stats.placeholder_frames_total = stats
                        .placeholder_frames_total
                        .saturating_add(u64::from(frames));
                    stats.glyphs_resolved = stats.glyphs_resolved.saturating_add(1);
                }
                out
            }
            Some(Slot::Pending(waiters)) => {
                if !waiters.iter().any(|(id, _)| *id == self.pane_id) {
                    self.glyphs_pending.fetch_add(1, Ordering::AcqRel);
                    waiters.push((self.pane_id, Arc::clone(&self.wake)));
                }
                drop(map);
                self.record_placeholder(key);
                None
            }
            None => {
                self.glyphs_pending.fetch_add(1, Ordering::AcqRel);
                inner.urgent_in_flight.fetch_add(1, Ordering::AcqRel);
                map.insert(
                    key.clone(),
                    Slot::Pending(vec![(self.pane_id, Arc::clone(&self.wake))]),
                );
                drop(map);
                {
                    let mut queue = inner
                        .urgent
                        .lock()
                        .unwrap_or_else(std::sync::PoisonError::into_inner);
                    queue.push_back(UrgentJob {
                        key: key.clone(),
                        width,
                        queued_at: Instant::now(),
                    });
                    inner.cv.notify_one();
                }
                {
                    let mut stats = inner
                        .stats
                        .lock()
                        .unwrap_or_else(std::sync::PoisonError::into_inner);
                    stats.misses = stats.misses.saturating_add(1);
                }
                self.record_placeholder(key);
                None
            }
        }
    }

    fn last_was_placeholder(&mut self) -> bool {
        self.last_placeholder
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum GlyphPaint {
    Coverage,
    Color,
    Probe,
}

struct BitmapStrikes {
    data: CFRetained<CFData>,
    glyph_count: u16,
}

impl BitmapStrikes {
    fn from_font(font: &CTFont) -> Option<Self> {
        // SAFETY: The font is a live CoreText object; the glyph count is a plain value.
        let glyph_count = u16::try_from(unsafe { font.glyph_count() }).ok()?;
        // SAFETY: The font is a live CoreText object and the table is immutable data.
        let data =
            unsafe { font.table(u32::from_be_bytes(*b"sbix"), CTFontTableOptions::NoOptions) }?;
        Some(Self { data, glyph_count })
    }

    fn has_fixed_bitmap(&self, glyph: u16) -> bool {
        // SAFETY: CoreText returns immutable table data retained by this object.
        let bytes = unsafe { self.data.as_bytes_unchecked() };
        let Ok(table) = Sbix::read(bytes.into(), self.glyph_count) else {
            return false;
        };
        !table.strike_offsets().is_empty()
            && !table.flags().contains(HeaderFlags::DRAW_OUTLINES)
            && table.strikes().iter().all(|strike| {
                strike
                    .and_then(|strike| strike.glyph_data(GlyphId::new(u32::from(glyph))))
                    .is_ok_and(|data| {
                        data.is_some_and(|bitmap| {
                            !bitmap.data().is_empty()
                                && [Tag::new(b"png "), Tag::new(b"jpg "), Tag::new(b"tiff")]
                                    .contains(&bitmap.graphic_type())
                        })
                    })
            })
    }
}

/// CoreText + CoreGraphics rasterizer owned by one worker thread (caches `CTFont` per pixel size).
#[derive(Default)]
pub(crate) struct CoreTextWorker {
    fonts: HashMap<u32, (CFRetained<CTFont>, CFRetained<CTFont>)>,
    bitmap_strikes: HashMap<String, Option<BitmapStrikes>>,
}

// SAFETY: `CoreTextWorker` is created and used exclusively on a single worker thread.
unsafe impl Send for CoreTextWorker {}

impl CoreTextWorker {
    fn paint_for_line(&mut self, line: &CTLine) -> Option<GlyphPaint> {
        // SAFETY: The line is a live CoreText object.
        let glyph_runs = unsafe { line.glyph_runs() };
        // SAFETY: CoreText documents that the immutable array contains CTRun objects.
        let runs: CFRetained<CFArray<CTRun>> = unsafe { CFRetained::cast_unchecked(glyph_runs) };
        let mut paint = GlyphPaint::Coverage;
        // SAFETY: The array and its runs remain immutable while the line is alive.
        for run in unsafe { runs.iter_unchecked() } {
            // SAFETY: The run is retained by the live line.
            let run_attributes = unsafe { run.attributes() };
            // SAFETY: CoreText supplies an immutable attribute dictionary with CFString keys.
            let attributes: CFRetained<CFDictionary<CFString, CFType>> =
                unsafe { CFRetained::cast_unchecked(run_attributes) };
            // SAFETY: The dictionary is immutable and the font attribute key is a CoreText constant.
            let font = unsafe { attributes.get_unchecked(kCTFontAttributeName) }?
                .downcast_ref::<CTFont>()?;
            // SAFETY: The font and run are both retained by CoreText for this line.
            let traits = unsafe { font.symbolic_traits() };
            if !traits.contains(CTFontSymbolicTraits::TraitColorGlyphs) {
                continue;
            }
            // A single actual bitmap glyph can be drawn without probing. Mixed runs or
            // formats with foreground-dependent layers must be checked by drawing.
            // SAFETY: The live run provides its glyph count.
            if runs.len() != 1 || unsafe { run.glyph_count() } != 1 {
                return Some(GlyphPaint::Probe);
            }
            let mut glyph = 0;
            // SAFETY: The range selects the one glyph and the destination is sized for it.
            unsafe {
                run.glyphs(
                    CFRange {
                        location: 0,
                        length: 1,
                    },
                    NonNull::from(&mut glyph),
                );
            }
            // SAFETY: The live font returns its retained PostScript name.
            let name = unsafe { font.post_script_name() }.to_string();
            let strikes = self
                .bitmap_strikes
                .entry(name)
                .or_insert_with(|| BitmapStrikes::from_font(font));
            paint = if strikes
                .as_ref()
                .is_some_and(|strikes| strikes.has_fixed_bitmap(glyph))
            {
                GlyphPaint::Color
            } else {
                GlyphPaint::Probe
            };
        }
        Some(paint)
    }

    fn font_for(&mut self, size_bits: u32, bold: bool) -> &CTFont {
        let pair = self.fonts.entry(size_bits).or_insert_with(|| {
            let size = CGFloat::from(f32::from_bits(size_bits).max(4.0));
            let regular_name = CFString::from_static_str("Menlo");
            let bold_name = CFString::from_static_str("Menlo-Bold");
            // SAFETY: Valid `CFString` font names and null transform matrix (`CTFontCreateWithName`).
            let regular = unsafe { CTFont::with_name(&regular_name, size, ptr::null()) };
            // SAFETY: Valid `CFString` font name and null transform matrix (`CTFontCreateWithName`).
            let bold_font = unsafe { CTFont::with_name(&bold_name, size, ptr::null()) };
            (regular, bold_font)
        });
        if bold { &pair.1 } else { &pair.0 }
    }

    pub(crate) fn rasterize_glyph(
        &mut self,
        text: &str,
        style: GlyphStyle,
        width: u16,
        height: u16,
        size_bits: u32,
        baseline_px: f32,
    ) -> Option<Bitmap> {
        let (w, h) = (usize::from(width), usize::from(height));
        if w == 0 || h == 0 || text.is_empty() {
            return None;
        }
        let font = self.font_for(size_bits, style.bold());

        let attr = CFMutableAttributedString::new(None, 0)?;
        let cf_text = CFString::from_str(text);
        // SAFETY: `attr` is a freshly created mutable attributed string; replacing range `(0, 0)`
        // inserts `cf_text` cleanly.
        unsafe {
            CFMutableAttributedString::replace_string(
                Some(&attr),
                CFRange {
                    location: 0,
                    length: 0,
                },
                Some(&cf_text),
            );
        }
        let cf_attr_ref: &CFAttributedString = &attr;
        let utf16_len = cf_attr_ref.length();
        if utf16_len <= 0 {
            return None;
        }
        let font_value: &CFType = font;
        let range = CFRange {
            location: 0,
            length: utf16_len,
        };
        // The range covers the fresh attributed string. Both keys are CoreText constants, and the
        // attribute values are live CF objects.
        // SAFETY: Sets the font attribute over the whole fresh string (see above).
        unsafe {
            CFMutableAttributedString::set_attribute(
                Some(&attr),
                range,
                Some(kCTFontAttributeName),
                Some(font_value),
            );
        }
        // SAFETY: Sets the foreground-from-context attribute over the whole fresh string.
        unsafe {
            CFMutableAttributedString::set_attribute(
                Some(&attr),
                range,
                Some(kCTForegroundColorFromContextAttributeName),
                kCFBooleanTrue.map(|value| -> &CFType { value }),
            );
        }
        // SAFETY: `cf_attr_ref` is a valid `CFAttributedString`.
        let line = unsafe { CTLine::with_attributed_string(cf_attr_ref) };
        let paint = self.paint_for_line(&line).unwrap_or(GlyphPaint::Probe);
        let (color, data, foreground) = match paint {
            GlyphPaint::Coverage => (
                false,
                draw_glyph(&line, w, h, baseline_px, false, 0.0)?,
                None,
            ),
            GlyphPaint::Color => (true, draw_glyph(&line, w, h, baseline_px, true, 0.0)?, None),
            GlyphPaint::Probe => {
                let black = draw_glyph(&line, w, h, baseline_px, true, 0.0)?;
                let white = draw_glyph(&line, w, h, baseline_px, true, 1.0)?;
                let foreground: Vec<u8> = black
                    .as_chunks::<4>()
                    .0
                    .iter()
                    .zip(white.as_chunks::<4>().0)
                    .map(|(&[r, g, b, a], &[wr, wg, wb, _])| {
                        // With grayscale antialiasing, black shows the fixed contribution.
                        // Against white, each channel also carries the foreground weight.
                        wr.saturating_sub(r)
                            .min(wg.saturating_sub(g))
                            .min(wb.saturating_sub(b))
                            .min(a.saturating_sub(r.max(g).max(b)))
                    })
                    .collect();
                if foreground.iter().all(|&weight| weight == 0) {
                    (true, black, None)
                } else if black.as_chunks::<4>().0.iter().zip(&foreground).all(
                    |(&[r, g, b, a], &weight)| {
                        r == 0 && g == 0 && b == 0 && a.abs_diff(weight) <= 1
                    },
                ) {
                    (false, foreground, None)
                } else {
                    (true, black, Some(foreground))
                }
            }
        };
        data.iter().any(|&byte| byte != 0).then_some(Bitmap {
            width,
            height,
            left: 0,
            top: 0,
            color,
            data,
            foreground,
        })
    }
}

fn draw_glyph(
    line: &CTLine,
    w: usize,
    h: usize,
    baseline_px: f32,
    color: bool,
    foreground: CGFloat,
) -> Option<Vec<u8>> {
    let (space, bitmap_info, bytes_per_row, mut data) = if color {
        (
            CGColorSpace::new_device_rgb()?,
            CGImageAlphaInfo::PremultipliedLast.0,
            w.checked_mul(4)?,
            vec![0_u8; w.checked_mul(h)?.checked_mul(4)?],
        )
    } else {
        (
            CGColorSpace::new_device_gray()?,
            CGImageAlphaInfo::None.0,
            w,
            vec![255_u8; w.checked_mul(h)?],
        )
    };

    // SAFETY: `data` has exact size `bytes_per_row * h` and outlives `ctx` because `ctx` is
    // dropped before `data` is inspected or moved.
    let ctx = unsafe {
        CGBitmapContextCreate(
            data.as_mut_ptr().cast::<c_void>(),
            w,
            h,
            8,
            bytes_per_row,
            Some(&space),
            bitmap_info,
        )
    }?;

    if color {
        CGContext::set_rgb_fill_color(Some(&ctx), foreground, foreground, foreground, 1.0);
        CGContext::set_should_smooth_fonts(Some(&ctx), false);
    } else {
        // The grayscale buffer starts white. Draw in black and invert to coverage.
        CGContext::set_gray_fill_color(Some(&ctx), 0.0, 1.0);
    }
    CGContext::set_should_antialias(Some(&ctx), true);
    CGContext::set_text_position(
        Some(&ctx),
        0.0,
        CGFloat::from(crate::numeric::f32_from_usize(h) - baseline_px),
    );
    // SAFETY: `line` and `ctx` are valid CoreText/CoreGraphics objects on the current thread.
    unsafe {
        line.draw(&ctx);
    }
    drop(ctx);

    if !color {
        for byte in &mut data {
            *byte = 255 - *byte;
        }
    }
    Some(data)
}

impl WorkerRasterizer for CoreTextWorker {
    fn prime(&mut self) {
        // Warm CoreText's process-wide CJK (SC/JP/KR/Ext) and Apple Color Emoji font cascades off
        // the render thread so the first CJK/emoji frame never pays cold font-file open latency.
        let size_bits = 26.0_f32.to_bits();
        for sample in ["中", "あ", "한", "龘", "🚀"] {
            let _ = self.rasterize_glyph(sample, GlyphStyle(0), 32, 32, size_bits, 24.0);
        }
    }

    fn rasterize_request(&mut self, req: &RasterRequest) -> Option<Bitmap> {
        self.rasterize_glyph(
            &req.text,
            req.style,
            req.width,
            req.height,
            req.size_bits,
            f32::from_bits(req.baseline_bits),
        )
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Barrier;
    use std::sync::atomic::AtomicUsize;
    use std::time::Duration;

    use sigo_terminal_renderer::atlas::Atlas;
    use sigo_terminal_renderer::color::Theme;
    use sigo_terminal_renderer::font::FontStack;
    use sigo_terminal_renderer::grid::Grid;
    use sigo_terminal_renderer::overlay::Overlay;
    use sigo_terminal_renderer::packed::{self, Screen};
    use sigo_terminal_renderer::scene::{CursorLook, Inputs, Metrics, Scene};

    use super::*;

    struct MockWorker {
        calls: Arc<AtomicUsize>,
        gate: Option<Arc<Barrier>>,
    }

    impl WorkerRasterizer for MockWorker {
        fn rasterize_request(&mut self, req: &RasterRequest) -> Option<Bitmap> {
            self.calls.fetch_add(1, Ordering::AcqRel);
            if let Some(barrier) = &self.gate {
                barrier.wait();
            }
            Some(Bitmap {
                width: req.width,
                height: req.height,
                left: 0,
                top: 0,
                color: false,
                data: vec![255; usize::from(req.width) * usize::from(req.height)],
                foreground: None,
            })
        }
    }

    fn wait_until(cond: impl Fn() -> bool) {
        let deadline = Instant::now() + Duration::from_secs(5);
        while !cond() {
            assert!(
                Instant::now() < deadline,
                "timed out waiting for async glyph"
            );
            std::thread::sleep(Duration::from_millis(2));
        }
    }

    #[test]
    fn miss_draws_placeholder_once_never_caches_in_atlas_and_wakes_pane() {
        let calls = Arc::new(AtomicUsize::new(0));
        let calls_c = Arc::clone(&calls);
        let cache = Arc::new(AsyncGlyphCache::with_factory(
            1,
            Arc::new(move || {
                Box::new(MockWorker {
                    calls: Arc::clone(&calls_c),
                    gate: None,
                })
            }),
        ));
        let ready = Arc::new(AtomicBool::new(false));
        let wakes = Arc::new(AtomicUsize::new(0));
        let wakes_c = Arc::clone(&wakes);
        let mut raster = cache.pane_rasterizer_no_prewarm(
            26.0,
            20.0,
            Arc::clone(&ready),
            Arc::new(AtomicU64::new(0)),
            Arc::new(move || {
                wakes_c.fetch_add(1, Ordering::AcqRel);
            }),
        );

        let mut grid = Grid::new(4, 1);
        packed::set_screen(
            &mut grid,
            &Screen {
                cols: 4,
                rows: 1,
                cursor_x: 0,
                cursor_y: 0,
                cursor_flags: 0b11,
                cursor_style: 1,
                modes: 0,
            },
        );
        // Cell 0..2: "中" (U+4E2D, width 2).
        let row_cells: [u32; 16] = [
            0x4E2D,
            0,
            0,
            2, // col 0: wide CJK
            0,
            0,
            0,
            0, // col 1: continuation
            u32::from(b' '),
            0,
            0,
            1,
            u32::from(b' '),
            0,
            0,
            1,
        ];
        packed::apply_packed_row(&mut grid, 0, &row_cells, &[]).unwrap();

        let theme = Theme::default();
        let overlay = Overlay::default();
        let metrics = Metrics {
            cell_width: 10.0,
            cell_height: 20.0,
            baseline: 15.0,
            dpr: 1.0,
        };
        let mut atlas = Atlas::new(256, 1024);
        let mut fonts = FontStack::new();
        let mut scene = Scene::default();

        // Frame 1: miss -> placeholder, NOT cached in atlas.
        raster.begin_frame();
        scene.update(
            &mut grid,
            &mut Inputs {
                theme: &theme,
                metrics,
                cursor: CursorLook::default(),
                atlas: &mut atlas,
                fonts: &mut fonts,
                rasterizer: &mut raster,
                overlay: &overlay,
            },
        );
        assert!(raster.had_placeholder_this_frame());
        assert_eq!(scene.glyphs(), []);
        assert!(atlas.take_uploads().is_empty());

        // Worker completes and wakes pane.
        wait_until(|| ready.load(Ordering::Acquire));
        assert!(wakes.load(Ordering::Acquire) >= 1);

        // Frame 2: invalidate and rebuild -> cache hit -> real glyph cached in atlas!
        grid.invalidate();
        raster.begin_frame();
        scene.update(
            &mut grid,
            &mut Inputs {
                theme: &theme,
                metrics,
                cursor: CursorLook::default(),
                atlas: &mut atlas,
                fonts: &mut fonts,
                rasterizer: &mut raster,
                overlay: &overlay,
            },
        );
        assert!(!raster.had_placeholder_this_frame());
        assert_eq!(scene.glyphs().len(), 1);
        assert_eq!(atlas.take_uploads().len(), 1);
        assert_eq!(calls.load(Ordering::Acquire), 1);

        let stats = cache.stats();
        assert_eq!(stats.misses, 1);
        assert_eq!(stats.hits, 1);
        assert_eq!(stats.placeholder_frames_max, 1);
        assert_eq!(stats.glyphs_resolved, 1);
        assert_eq!(stats.cached_entries, 1);

        cache.shutdown();
    }

    #[test]
    fn multiple_panes_share_single_rasterization_and_all_are_woken() {
        let calls = Arc::new(AtomicUsize::new(0));
        let barrier = Arc::new(Barrier::new(2));
        let calls_c = Arc::clone(&calls);
        let barrier_c = Arc::clone(&barrier);
        let cache = Arc::new(AsyncGlyphCache::with_factory(
            1,
            Arc::new(move || {
                Box::new(MockWorker {
                    calls: Arc::clone(&calls_c),
                    gate: Some(Arc::clone(&barrier_c)),
                })
            }),
        ));

        let ready_a = Arc::new(AtomicBool::new(false));
        let ready_b = Arc::new(AtomicBool::new(false));
        let mut pane_a = cache.pane_rasterizer_no_prewarm(
            26.0,
            20.0,
            Arc::clone(&ready_a),
            Arc::new(AtomicU64::new(0)),
            Arc::new(|| {}),
        );
        let mut pane_b = cache.pane_rasterizer_no_prewarm(
            26.0,
            20.0,
            Arc::clone(&ready_b),
            Arc::new(AtomicU64::new(0)),
            Arc::new(|| {}),
        );

        pane_a.begin_frame();
        assert!(pane_a.rasterize("漢", GlyphStyle(0), 24, 20).is_none());
        assert!(pane_a.last_was_placeholder());

        pane_b.begin_frame();
        assert!(pane_b.rasterize("漢", GlyphStyle(0), 25, 20).is_none());
        assert!(pane_b.last_was_placeholder());

        // Release worker barrier so both waiting panes wake up.
        barrier.wait();
        wait_until(|| ready_a.load(Ordering::Acquire) && ready_b.load(Ordering::Acquire));

        pane_a.begin_frame();
        assert!(pane_a.rasterize("漢", GlyphStyle(0), 24, 20).is_some());
        assert!(!pane_a.last_was_placeholder());

        pane_b.begin_frame();
        assert!(pane_b.rasterize("漢", GlyphStyle(0), 25, 20).is_some());
        assert!(!pane_b.last_was_placeholder());

        assert_eq!(calls.load(Ordering::Acquire), 1);
        assert_eq!(cache.stats().placeholder_frames_max, 1);
        cache.shutdown();
    }

    #[test]
    fn background_prewarm_populates_common_cjk_for_zero_placeholder_hit_and_joins_cleanly() {
        let calls = Arc::new(AtomicUsize::new(0));
        let calls_c = Arc::clone(&calls);
        let cache = Arc::new(AsyncGlyphCache::with_factory(
            1,
            Arc::new(move || {
                Box::new(MockWorker {
                    calls: Arc::clone(&calls_c),
                    gate: None,
                })
            }),
        ));
        cache.ensure_prewarm_chars("你好世界", 26.0, 20.0, 10, 20);
        wait_until(|| cache.stats().prewarm_done == 4);

        let mut pane = cache.pane_rasterizer_no_prewarm(
            26.0,
            20.0,
            Arc::new(AtomicBool::new(false)),
            Arc::new(AtomicU64::new(0)),
            Arc::new(|| {}),
        );
        pane.begin_frame();
        let bmp = pane.rasterize("你", GlyphStyle(0), 30, 20);
        assert!(bmp.is_some());
        assert!(!pane.last_was_placeholder());
        assert!(!pane.had_placeholder_this_frame());
        assert_eq!(cache.stats().misses, 0);
        assert_eq!(cache.stats().hits, 1);
        assert_eq!(cache.stats().placeholder_frames_max, 0);

        // Shutdown joins both urgent and prewarm threads without hanging.
        cache.shutdown();
    }

    #[test]
    fn batch_miss_coalesces_wakeup_until_all_pending_glyphs_complete() {
        let calls = Arc::new(AtomicUsize::new(0));
        let calls_c = Arc::clone(&calls);
        let cache = Arc::new(AsyncGlyphCache::with_factory(
            2,
            Arc::new(move || {
                Box::new(MockWorker {
                    calls: Arc::clone(&calls_c),
                    gate: None,
                })
            }),
        ));
        let ready = Arc::new(AtomicBool::new(false));
        let pending = Arc::new(AtomicU64::new(0));
        let wakes = Arc::new(AtomicUsize::new(0));
        let wakes_c = Arc::clone(&wakes);
        let mut pane = cache.pane_rasterizer_no_prewarm(
            26.0,
            20.0,
            Arc::clone(&ready),
            Arc::clone(&pending),
            Arc::new(move || {
                wakes_c.fetch_add(1, Ordering::AcqRel);
            }),
        );

        pane.begin_frame();
        for glyph in ["龘", "靐", "齉", "🚀", "🔥", "🎉"] {
            assert!(pane.rasterize(glyph, GlyphStyle(0), 32, 20).is_none());
            assert!(pane.last_was_placeholder());
        }

        wait_until(|| ready.load(Ordering::Acquire) && pending.load(Ordering::Acquire) == 0);
        assert!(wakes.load(Ordering::Acquire) >= 1);

        pane.begin_frame();
        for glyph in ["龘", "靐", "齉", "🚀", "🔥", "🎉"] {
            assert!(pane.rasterize(glyph, GlyphStyle(0), 32, 20).is_some());
            assert!(!pane.last_was_placeholder());
        }
        let stats = cache.stats();
        assert_eq!(stats.glyphs_resolved, 6);
        assert_eq!(stats.placeholder_frames_max, 1);
        cache.shutdown();
    }

    #[test]
    fn coretext_worker_returns_coverage_for_the_git_dirty_marker() {
        let marker = CoreTextWorker::default()
            .rasterize_glyph("✗", GlyphStyle(0), 24, 34, 26.0_f32.to_bits(), 24.0)
            .expect("the Git dirty marker should rasterize");
        assert!(!marker.color, "the marker must inherit the ANSI foreground");
        assert_eq!(marker.data.len(), 24 * 34);
        assert!(marker.data.iter().any(|&alpha| alpha > 128));
    }

    #[test]
    fn coretext_worker_honors_presentation_and_preserves_mixed_foregrounds() {
        let mut worker = CoreTextWorker::default();
        let mut rasterize = |text| {
            worker
                .rasterize_glyph(text, GlyphStyle(0), 64, 48, 26.0_f32.to_bits(), 30.0)
                .expect("the CoreText cluster should rasterize")
        };
        assert!(!rasterize("❤\u{FE0E}").color);
        for text in ["❤\u{FE0F}", "👩‍💻"] {
            let emoji = rasterize(text);
            assert!(emoji.color);
            assert!(emoji.foreground.is_none());
        }

        let mixed = rasterize("🚀\u{0301}");
        assert!(mixed.color);
        assert!(
            mixed
                .data
                .as_chunks::<4>()
                .0
                .iter()
                .any(|[r, g, b, _]| r != g || g != b),
            "the rocket must keep its intrinsic color"
        );
        let foreground = mixed
            .foreground
            .expect("the accent must inherit the foreground");
        assert_eq!(foreground.len(), 64 * 48);
        assert!(foreground.into_iter().any(|weight| weight > 32));
    }

    #[test]
    fn coretext_worker_rasterizes_cjk_and_color_emoji_and_skips_blank_space() {
        let mut worker = CoreTextWorker::default();
        let size_bits = 26.0_f32.to_bits();

        let cjk = worker
            .rasterize_glyph("中", GlyphStyle(0), 48, 34, size_bits, 24.0)
            .expect("CJK glyph should rasterize");
        assert!(!cjk.color);
        assert_eq!(cjk.data.len(), 48 * 34);
        assert!(cjk.data.iter().any(|&v| v > 128));

        let bold_cjk = worker
            .rasterize_glyph("漢", GlyphStyle(GlyphStyle::BOLD), 48, 34, size_bits, 24.0)
            .expect("bold CJK glyph should rasterize");
        assert!(!bold_cjk.color);
        assert!(bold_cjk.data.iter().any(|&v| v > 128));

        let emoji = worker
            .rasterize_glyph("🚀", GlyphStyle(0), 48, 34, size_bits, 24.0)
            .expect("color emoji should rasterize");
        assert!(emoji.color);
        assert_eq!(emoji.data.len(), 48 * 34 * 4);
        assert!(emoji.data.as_chunks::<4>().0.iter().any(|px| px[3] > 0));

        // Plain space is fully transparent -> returns None.
        assert!(
            worker
                .rasterize_glyph(" ", GlyphStyle(0), 24, 34, size_bits, 24.0)
                .is_none()
        );
    }
}
