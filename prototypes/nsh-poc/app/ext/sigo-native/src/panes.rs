//! Pane registry shared by the GPU renderer (render thread) and the input view (main thread).
use std::collections::HashMap;
use std::sync::{Arc, LazyLock};
use std::sync::atomic::Ordering;

use parking_lot::Mutex;
use poc_term::PaneCore;

static PANES: LazyLock<Mutex<HashMap<String, Arc<PaneCore>>>> = LazyLock::new(Default::default);
/// Render CPU time samples per pane (us), drained by `stats_json`.
pub static RENDER_US: LazyLock<Mutex<HashMap<String, Vec<u32>>>> = LazyLock::new(Default::default);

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

pub fn record(id: &str, us: u32) {
    RENDER_US.lock().entry(id.to_owned()).or_default().push(us);
}

pub fn reset_stats() {
    RENDER_US.lock().clear();
}

pub fn stats_json() -> String {
    let panes = PANES.lock();
    let times = RENDER_US.lock();
    let mut out = serde_json::Map::new();
    for (id, p) in panes.iter() {
        let mut t = times.get(id).cloned().unwrap_or_default();
        t.sort_unstable();
        let pct = |q: f64| t.get(((t.len() as f64 - 1.0) * q).round() as usize).copied().unwrap_or(0);
        out.insert(
            id.clone(),
            serde_json::json!({
                "bytesIn": p.bytes_in.load(Ordering::Relaxed),
                "frames": p.frames.load(Ordering::Relaxed),
                "renders": t.len(),
                "renderP50us": pct(0.5),
                "renderP95us": pct(0.95),
                "renderMaxus": t.last().copied().unwrap_or(0),
            }),
        );
    }
    serde_json::Value::Object(out).to_string()
}
