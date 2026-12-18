//! PROTOTYPE (SIGO-1041 round 3): process-wide async glyph cache for platform (CoreText) glyphs.
//!
//! Render threads never rasterize CJK / emoji themselves. A cache miss queues an urgent job for the
//! raster workers and the pane draws a placeholder (the blank cell) for that frame; the worker wakes
//! the pane when the bitmap is ready and the pane rebuilds its rows from the cache. A background thread
//! pre-rasterizes a common CJK set (`common-cjk.txt`: CJK punctuation, kana, fullwidth forms, GB2312
//! level 1, JIS X 0208 level 1, KS X 1001 hangul) as soon as the first pane knows its font metrics.
//! Every pane shares the cache, so 12 panes rasterize each glyph once instead of 12 times.
//!
//! Stats (drained by `take_stats`): placeholder frames per glyph per pane (how many presented frames
//! showed the placeholder before the real glyph), enqueue -> ready latency, cache hits / misses.
use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, LazyLock, Mutex};
use std::time::Instant;

use sigo_terminal_renderer::atlas::{Bitmap, GlyphStyle, Rasterizer};

use crate::raster::CoreTextRasterizer;

static COMMON: &str = include_str!("common-cjk.txt");

#[derive(Clone, PartialEq, Eq, Hash, Debug)]
struct Key {
    text: Box<str>,
    style: u8,
    width: u16,
    height: u16,
    /// Font size and baseline in device pixels (f32 bits): the cache is shared across panes and scales.
    size: u32,
    baseline: u32,
}

enum Slot {
    Ready(Option<Arc<Bitmap>>),
    /// Wakers of the panes that drew a placeholder for this glyph.
    Pending(Vec<(usize, Arc<dyn Fn() + Send + Sync>)>),
}

struct Job {
    key: Key,
    queued: Instant,
}

struct Service {
    map: Mutex<HashMap<Key, Slot>>,
    urgent: Mutex<VecDeque<Job>>,
    cv: Condvar,
    prewarmed: Mutex<Vec<(u32, u32)>>,
    stats: Mutex<Stats>,
}

#[derive(Default, Clone)]
pub struct Stats {
    pub hits: u64,
    pub misses: u64,
    /// Placeholder frames per glyph per pane, recorded when the pane first draws the real glyph.
    pub placeholder_frames: Vec<u32>,
    /// Enqueue -> bitmap ready, microseconds.
    pub ready_us: Vec<u32>,
    pub prewarm_done: u64,
    pub prewarm_ms: Option<u64>,
}

static SERVICE: LazyLock<Arc<Service>> = LazyLock::new(|| {
    let svc = Arc::new(Service {
        map: Mutex::new(HashMap::new()),
        urgent: Mutex::new(VecDeque::new()),
        cv: Condvar::new(),
        prewarmed: Mutex::new(Vec::new()),
        stats: Mutex::new(Stats::default()),
    });
    let workers = std::env::var("SIGO_POC_GLYPH_WORKERS").ok().and_then(|v| v.parse().ok()).unwrap_or(2usize);
    for i in 0..workers {
        let s = Arc::clone(&svc);
        std::thread::Builder::new().name(format!("sigo-glyph-{i}")).spawn(move || urgent_worker(&s)).expect("glyph worker");
    }
    svc
});

unsafe extern "C" {
    fn pthread_set_qos_class_self_np(qos_class: u32, relative_priority: i32) -> i32;
}
const QOS_CLASS_USER_INTERACTIVE: u32 = 0x21;
const QOS_CLASS_UTILITY: u32 = 0x11;

fn set_qos(class: u32) {
    // SAFETY: plain libSystem call on the current thread.
    unsafe {
        pthread_set_qos_class_self_np(class, 0);
    }
}

fn raster_for<'a>(cache: &'a mut HashMap<(u32, u32), CoreTextRasterizer>, key: &Key) -> &'a mut CoreTextRasterizer {
    cache
        .entry((key.size, key.baseline))
        .or_insert_with(|| CoreTextRasterizer::new(f32::from_bits(key.size), f32::from_bits(key.baseline)))
}

fn finish(svc: &Service, key: Key, bitmap: Option<Bitmap>, queued: Option<Instant>) {
    let waiters = {
        let mut map = svc.map.lock().unwrap();
        match map.insert(key, Slot::Ready(bitmap.map(Arc::new))) {
            Some(Slot::Pending(w)) => w,
            _ => Vec::new(),
        }
    };
    if let Some(q) = queued {
        svc.stats.lock().unwrap().ready_us.push(q.elapsed().as_micros() as u32);
    }
    for (_, wake) in waiters {
        wake();
    }
}

/// Urgent workers: glyphs a pane is waiting for right now (user-interactive QoS, like render threads).
fn urgent_worker(svc: &Service) {
    set_qos(QOS_CLASS_USER_INTERACTIVE);
    let mut rasters = HashMap::new();
    loop {
        let job = {
            let mut q = svc.urgent.lock().unwrap();
            loop {
                if let Some(j) = q.pop_front() {
                    break j;
                }
                q = svc.cv.wait(q).unwrap();
            }
        };
        let r = raster_for(&mut rasters, &job.key);
        let bitmap = r.rasterize(&job.key.text, GlyphStyle(job.key.style), job.key.width, job.key.height);
        finish(svc, job.key, bitmap, Some(job.queued));
    }
}

/// Background pre-rasterization of the common CJK set at one font size (utility QoS, one thread).
fn prewarm(svc: Arc<Service>, size: u32, baseline: u32, cell_w: u16, row_h: u16) {
    std::thread::Builder::new()
        .name("sigo-glyph-prewarm".into())
        .spawn(move || {
            set_qos(QOS_CLASS_UTILITY);
            let t0 = Instant::now();
            let mut rasters = HashMap::new();
            let mut done = 0u64;
            for c in COMMON.chars() {
                let cells = u16::from(crate::pane::char_width(c));
                // Same slot width the scene asks for: the glyph's cells plus one spare cell (glyphs.rs place_single).
                let key = Key { text: c.to_string().into(), style: 0, width: cell_w * (cells + 1), height: row_h, size, baseline };
                if svc.map.lock().unwrap().contains_key(&key) {
                    continue;
                }
                let r = raster_for(&mut rasters, &key);
                let bitmap = r.rasterize(&key.text, GlyphStyle(0), key.width, key.height);
                {
                    let mut map = svc.map.lock().unwrap();
                    if map.contains_key(&key) {
                        continue; // an urgent worker got there first (its waiters are woken by it)
                    }
                    map.insert(key, Slot::Ready(bitmap.map(Arc::new)));
                }
                done += 1;
            }
            let mut st = svc.stats.lock().unwrap();
            st.prewarm_done = done;
            st.prewarm_ms = Some(t0.elapsed().as_millis() as u64);
            eprintln!("[sigo-poc] glyph prewarm: {done} glyphs in {} ms", t0.elapsed().as_millis());
        })
        .expect("prewarm thread");
}

pub fn take_stats() -> Stats {
    let mut st = SERVICE.stats.lock().unwrap();
    let out = st.clone();
    st.hits = 0;
    st.misses = 0;
    st.placeholder_frames.clear();
    st.ready_us.clear();
    out
}

/// Per-pane rasterizer front-end used by the scene on the pane's render thread.
pub struct AsyncRaster {
    id: usize,
    size: u32,
    baseline: u32,
    wake: Arc<dyn Fn() + Send + Sync>,
    placeholder: bool,
    frame: u64,
    /// Glyphs this pane has drawn as a placeholder: (frames shown, last frame counted).
    pending: HashMap<Key, (u32, u64)>,
    /// Frames of this pane that contained at least one placeholder.
    pub frames_with_placeholder: Arc<AtomicU64>,
    in_frame: bool,
}

impl AsyncRaster {
    /// `ready` is set and `wake` called when a glyph this pane waited for becomes available.
    pub fn new(size_px: f32, baseline: f32, cell_w: u16, row_h: u16, ready: Arc<AtomicBool>, wake: Arc<dyn Fn() + Send + Sync>) -> Self {
        let svc = Arc::clone(&SERVICE);
        let (size, baseline) = (size_px.to_bits(), baseline.to_bits());
        if std::env::var("SIGO_POC_PREWARM").as_deref() != Ok("0") {
            let mut done = svc.prewarmed.lock().unwrap();
            if !done.contains(&(size, baseline)) {
                done.push((size, baseline));
                prewarm(Arc::clone(&svc), size, baseline, cell_w, row_h);
            }
        }
        static NEXT: AtomicU64 = AtomicU64::new(1);
        let id = NEXT.fetch_add(1, Ordering::Relaxed) as usize;
        let w2 = Arc::clone(&wake);
        let notify: Arc<dyn Fn() + Send + Sync> = Arc::new(move || {
            ready.store(true, Ordering::Release);
            w2();
        });
        Self {
            id,
            size,
            baseline,
            wake: notify,
            placeholder: false,
            frame: 0,
            pending: HashMap::new(),
            frames_with_placeholder: Arc::new(AtomicU64::new(0)),
            in_frame: false,
        }
    }

    /// Call once per scene update (one presented frame).
    pub fn begin_frame(&mut self) {
        self.frame += 1;
        self.in_frame = false;
    }
}

impl Rasterizer for AsyncRaster {
    fn rasterize(&mut self, text: &str, style: GlyphStyle, width: u16, height: u16) -> Option<Bitmap> {
        let key = Key { text: text.into(), style: style.0, width, height, size: self.size, baseline: self.baseline };
        let svc = &*SERVICE;
        let mut map = svc.map.lock().unwrap();
        match map.get_mut(&key) {
            Some(Slot::Ready(bitmap)) => {
                let out = bitmap.as_deref().cloned();
                drop(map);
                self.placeholder = false;
                let mut st = svc.stats.lock().unwrap();
                st.hits += 1;
                if let Some((frames, _)) = self.pending.remove(&key) {
                    st.placeholder_frames.push(frames);
                }
                out
            }
            Some(Slot::Pending(waiters)) => {
                if !waiters.iter().any(|(id, _)| *id == self.id) {
                    waiters.push((self.id, Arc::clone(&self.wake)));
                }
                drop(map);
                self.mark_placeholder(key);
                None
            }
            None => {
                map.insert(key.clone(), Slot::Pending(vec![(self.id, Arc::clone(&self.wake))]));
                drop(map);
                svc.urgent.lock().unwrap().push_back(Job { key: key.clone(), queued: Instant::now() });
                svc.cv.notify_one();
                svc.stats.lock().unwrap().misses += 1;
                self.mark_placeholder(key);
                None
            }
        }
    }

    fn last_was_placeholder(&mut self) -> bool {
        self.placeholder
    }
}

impl AsyncRaster {
    fn mark_placeholder(&mut self, key: Key) {
        self.placeholder = true;
        if !self.in_frame {
            self.in_frame = true;
            self.frames_with_placeholder.fetch_add(1, Ordering::Relaxed);
        }
        let frame = self.frame;
        let e = self.pending.entry(key).or_insert((0, 0));
        if e.1 != frame {
            e.0 += 1;
            e.1 = frame;
        }
    }
}

/// Synchronous CoreText rasterizer on the render thread (round-2 behavior, `SIGO_POC_GLYPHS=sync`),
/// timed so the cost of inline rasterization shows up in the stats.
pub struct SyncRaster {
    pub inner: CoreTextRasterizer,
    pub raster_us: u64,
    pub count: u64,
}

impl Rasterizer for SyncRaster {
    fn rasterize(&mut self, text: &str, style: GlyphStyle, width: u16, height: u16) -> Option<Bitmap> {
        let t = Instant::now();
        let out = self.inner.rasterize(text, style, width, height);
        self.raster_us += t.elapsed().as_micros() as u64;
        self.count += 1;
        out
    }
}
