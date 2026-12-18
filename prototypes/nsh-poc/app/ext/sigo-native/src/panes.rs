//! Pane registry shared by the GPU renderer (render thread) and the input view (main thread).
use std::collections::HashMap;
use std::sync::{Arc, LazyLock};
use std::sync::atomic::Ordering;

use parking_lot::Mutex;
use poc_term::PaneCore;

static PANES: LazyLock<Mutex<HashMap<String, Arc<PaneCore>>>> = LazyLock::new(Default::default);
/// Render CPU time samples per pane (us), drained by `stats_json`.
pub static RENDER_US: LazyLock<Mutex<HashMap<String, Vec<u32>>>> = LazyLock::new(Default::default);
/// Gaps between consecutive renders of a pane (us) and the last render instant.
static GAPS: LazyLock<Mutex<HashMap<String, (Option<std::time::Instant>, Vec<u32>)>>> = LazyLock::new(Default::default);
static WINDOW_START: LazyLock<Mutex<std::time::Instant>> = LazyLock::new(|| Mutex::new(std::time::Instant::now()));

pub fn pane(id: &str) -> Arc<PaneCore> {
    let mut panes = PANES.lock();
    if let Some(p) = panes.get(id) {
        return Arc::clone(p);
    }
    let shell = std::env::var("SIGO_POC_SHELL").unwrap_or_else(|_| "/bin/zsh -f".into());
    let argv: Vec<&str> = shell.split_whitespace().collect();
    let core = PaneCore::spawn(&argv, 80, 24).expect("spawn pty");
    panes.insert(id.to_owned(), Arc::clone(&core));
    if let Some(cmd) = workload(id) {
        let c = Arc::clone(&core);
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(1500));
            c.send_text(&format!("{cmd}\r"));
        });
    }
    core
}

/// PoC throughput workloads (SIGO_POC_WORKLOAD = cjk | seq | htop | mixed), started in every pane.
fn workload(id: &str) -> Option<String> {
    let kind = std::env::var("SIGO_POC_WORKLOAD").ok()?;
    let dir = std::env::var("SIGO_POC_DIR").unwrap_or_else(|_| ".".into());
    let index: usize = id.rsplit('-').next().and_then(|n| n.parse().ok()).unwrap_or(0);
    let pick = match kind.as_str() {
        "mixed" => ["cjk", "seq", "htop"][index % 3],
        other => other,
    };
    Some(match pick {
        "cjk" => format!("while :; do cat {dir}/target/payloads/sgr-cjk-50mb.txt; done"),
        "seq" => "while :; do seq 1 2000000; done".to_owned(),
        "htop" => format!("python3 {dir}/scripts/htop-like.py 3600"),
        _ => return None,
    })
}

/// Terminal font size in points (SIGO_POC_FONT_PT, default 14 like the ADR-0019 runs).
pub fn font_pt() -> f32 {
    std::env::var("SIGO_POC_FONT_PT").ok().and_then(|v| v.parse().ok()).unwrap_or(14.0)
}

/// Render-thread work per display frame: all panes render serially on nsh's render thread, so
/// renders closer than 2 ms apart belong to the same frame and their CPU times add up.
static FRAME_US: LazyLock<Mutex<Vec<u32>>> = LazyLock::new(Default::default);
thread_local! {
    static FRAME_ACC: std::cell::Cell<(Option<std::time::Instant>, u32)> = const { std::cell::Cell::new((None, 0)) };
}

static SKIPS: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// A budget-skipped pane redraw: counts toward the frame's render-thread time but not the pane's updates.
fn add_frame_time(us: u32) {
    let start = std::time::Instant::now() - std::time::Duration::from_micros(u64::from(us));
    FRAME_ACC.with(|acc| {
        let (last_end, sum) = acc.get();
        match last_end {
            Some(end) if start.saturating_duration_since(end).as_micros() < 2000 => acc.set((Some(std::time::Instant::now()), sum + us)),
            _ => {
                if last_end.is_some() {
                    FRAME_US.lock().push(sum);
                }
                acc.set((Some(std::time::Instant::now()), us));
            }
        }
    });
}

pub fn record_skip(us: u32) {
    SKIPS.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    add_frame_time(us);
}

static CAPTURE_US: LazyLock<Mutex<Vec<u32>>> = LazyLock::new(Default::default);
/// Round 2 (`sigo.pane`): wall time from drawable acquire to present per pane frame, the acquire part,
/// and keystroke-written-to-PTY -> present for the first present after each key.
static PRESENT_US: LazyLock<Mutex<Vec<u32>>> = LazyLock::new(Default::default);
static ACQUIRE_US: LazyLock<Mutex<Vec<u32>>> = LazyLock::new(Default::default);
static KEY2PRESENT_US: LazyLock<Mutex<Vec<u32>>> = LazyLock::new(Default::default);

/// Round 3 samples: render CPU (thread CPU time inside `render`), whole pane-frame CPU on the render
/// thread, inline raster time (sync glyph mode), frames with a placeholder, submit batch size / time,
/// and time a recorded frame waited for the submitter.
static RENDER_CPU_US: LazyLock<Mutex<Vec<u32>>> = LazyLock::new(Default::default);
static FRAME_CPU_US: LazyLock<Mutex<Vec<u32>>> = LazyLock::new(Default::default);
static RASTER_US: LazyLock<Mutex<Vec<u32>>> = LazyLock::new(Default::default);
static SUBMIT_BATCH: LazyLock<Mutex<Vec<u32>>> = LazyLock::new(Default::default);
static SUBMIT_US: LazyLock<Mutex<Vec<u32>>> = LazyLock::new(Default::default);
static SUBMIT_WAIT_US: LazyLock<Mutex<Vec<u32>>> = LazyLock::new(Default::default);
static PLACEHOLDER_FRAMES: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
static ALL_FRAMES: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

pub fn record_round3(render_cpu: u32, frame_cpu: u32, raster: u32, placeholder: bool) {
    RENDER_CPU_US.lock().push(render_cpu);
    FRAME_CPU_US.lock().push(frame_cpu);
    if raster > 0 {
        RASTER_US.lock().push(raster);
    }
    ALL_FRAMES.fetch_add(1, Ordering::Relaxed);
    if placeholder {
        PLACEHOLDER_FRAMES.fetch_add(1, Ordering::Relaxed);
    }
}

static ACQ_FAIL: LazyLock<Mutex<std::collections::BTreeMap<String, u64>>> = LazyLock::new(Default::default);

pub fn record_acquire_fail(kind: &str) {
    *ACQ_FAIL.lock().entry(kind.to_owned()).or_default() += 1;
}

pub fn record_submit(batch: u32, us: u32) {
    SUBMIT_BATCH.lock().push(batch);
    SUBMIT_US.lock().push(us);
}

pub fn record_submit_wait(us: u32) {
    SUBMIT_WAIT_US.lock().push(us);
}

fn hist(v: &[u32]) -> serde_json::Value {
    let mut h = std::collections::BTreeMap::new();
    for &x in v {
        *h.entry(x).or_insert(0u32) += 1;
    }
    serde_json::json!(h.into_iter().map(|(k, n)| format!("{k}:{n}")).collect::<Vec<_>>())
}

pub fn record_present(us: u32, acquire_us: u32, core: &PaneCore) {
    PRESENT_US.lock().push(us);
    ACQUIRE_US.lock().push(acquire_us);
    let key = core.last_key_ns.swap(0, Ordering::Relaxed);
    if key != 0 {
        let d = poc_term::pane::now_ns().saturating_sub(key) / 1000;
        KEY2PRESENT_US.lock().push(d as u32);
    }
}

fn pct_json(v: &Mutex<Vec<u32>>) -> serde_json::Value {
    let mut v = v.lock().clone();
    v.sort_unstable();
    let p = |q: f64| v.get(((v.len() as f64 - 1.0) * q).round() as usize).copied().unwrap_or(0);
    serde_json::json!({ "n": v.len(), "p50us": p(0.5), "p95us": p(0.95), "p99us": p(0.99), "maxus": v.last().copied().unwrap_or(0) })
}

pub fn record(id: &str, us: u32, capture_us: u32) {
    CAPTURE_US.lock().push(capture_us);
    add_frame_time(us);
    RENDER_US.lock().entry(id.to_owned()).or_default().push(us);
    let now = std::time::Instant::now();
    let mut gaps = GAPS.lock();
    let e = gaps.entry(id.to_owned()).or_default();
    if let Some(last) = e.0 {
        e.1.push(now.duration_since(last).as_micros() as u32);
    }
    e.0 = Some(now);
}

pub fn reset_stats() {
    RENDER_US.lock().clear();
    for e in GAPS.lock().values_mut() {
        e.1.clear();
    }
    *WINDOW_START.lock() = std::time::Instant::now();
    FRAME_US.lock().clear();
    CAPTURE_US.lock().clear();
    PRESENT_US.lock().clear();
    ACQUIRE_US.lock().clear();
    KEY2PRESENT_US.lock().clear();
    SKIPS.store(0, std::sync::atomic::Ordering::Relaxed);
    for v in [&RENDER_CPU_US, &FRAME_CPU_US, &RASTER_US, &SUBMIT_BATCH, &SUBMIT_US, &SUBMIT_WAIT_US] {
        v.lock().clear();
    }
    PLACEHOLDER_FRAMES.store(0, Ordering::Relaxed);
    ALL_FRAMES.store(0, Ordering::Relaxed);
    let _ = poc_term::glyphcache::take_stats();
}

pub fn stats_json() -> String {
    let panes = PANES.lock();
    let times = RENDER_US.lock();
    let gaps = GAPS.lock();
    let secs = WINDOW_START.lock().elapsed().as_secs_f64();
    let mut out = serde_json::Map::new();
    out.insert("windowSecs".into(), serde_json::json!(secs));
    let mut f = FRAME_US.lock().clone();
    f.sort_unstable();
    let fp = |q: f64| f.get(((f.len() as f64 - 1.0) * q).round() as usize).copied().unwrap_or(0);
    let mut c = CAPTURE_US.lock().clone();
    c.sort_unstable();
    let cp = |q: f64| c.get(((c.len() as f64 - 1.0) * q).round() as usize).copied().unwrap_or(0);
    out.insert("present".into(), pct_json(&PRESENT_US));
    out.insert("acquire".into(), pct_json(&ACQUIRE_US));
    out.insert("keyToPresent".into(), pct_json(&KEY2PRESENT_US));
    out.insert("acquireFail".into(), serde_json::json!(std::mem::take(&mut *ACQ_FAIL.lock())));
    out.insert("renderCpu".into(), pct_json(&RENDER_CPU_US));
    out.insert("frameCpu".into(), pct_json(&FRAME_CPU_US));
    out.insert("rasterInline".into(), pct_json(&RASTER_US));
    out.insert("submitBatch".into(), pct_json(&SUBMIT_BATCH));
    out.insert("submit".into(), pct_json(&SUBMIT_US));
    out.insert("submitWait".into(), pct_json(&SUBMIT_WAIT_US));
    {
        let g = poc_term::glyphcache::take_stats();
        let ready = Mutex::new(g.ready_us.clone());
        out.insert(
            "glyphs".into(),
            serde_json::json!({
                "framesWithPlaceholder": PLACEHOLDER_FRAMES.swap(0, Ordering::Relaxed),
                "frames": ALL_FRAMES.swap(0, Ordering::Relaxed),
                "hits": g.hits,
                "misses": g.misses,
                "placeholderFramesPerGlyph": hist(&g.placeholder_frames),
                "readyLatency": pct_json(&ready),
                "prewarmGlyphs": g.prewarm_done,
                "prewarmMs": g.prewarm_ms,
            }),
        );
    }
    out.insert("skips".into(), serde_json::json!(SKIPS.load(std::sync::atomic::Ordering::Relaxed)));
    out.insert("capture".into(), serde_json::json!({ "n": c.len(), "p50us": cp(0.5), "p95us": cp(0.95), "maxus": c.last().copied().unwrap_or(0) }));
    out.insert(
        "renderThread".into(),
        serde_json::json!({ "frames": f.len(), "frameP50us": fp(0.5), "frameP95us": fp(0.95), "frameP99us": fp(0.99), "frameMaxus": f.last().copied().unwrap_or(0) }),
    );
    for (id, p) in panes.iter() {
        let mut t = times.get(id).cloned().unwrap_or_default();
        t.sort_unstable();
        let pct = |q: f64| t.get(((t.len() as f64 - 1.0) * q).round() as usize).copied().unwrap_or(0);
        let mut g = gaps.get(id).map(|e| e.1.clone()).unwrap_or_default();
        g.sort_unstable();
        let gp = |q: f64| g.get(((g.len() as f64 - 1.0) * q).round() as usize).copied().unwrap_or(0);
        out.insert(
            id.clone(),
            serde_json::json!({
                "bytesIn": p.bytes_in.load(Ordering::Relaxed),
                "frames": p.frames.load(Ordering::Relaxed),
                "renders": t.len(),
                "renderP50us": pct(0.5),
                "renderP95us": pct(0.95),
                "renderMaxus": t.last().copied().unwrap_or(0),
                "fps": t.len() as f64 / secs.max(0.001),
                "gapP50us": gp(0.5),
                "gapP95us": gp(0.95),
            }),
        );
    }
    serde_json::Value::Object(out).to_string()
}
