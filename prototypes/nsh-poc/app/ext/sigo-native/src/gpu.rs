//! `sigo/pane` GPU renderer on nsh-gpu (v0.10): `poc-term`'s PaneRenderer (sigo-terminal-renderer
//! over native libghostty-vt) draws into the frame target on nsh's render thread. The PTY reader
//! wakes the view through `GpuWaker` (0 FPS when idle).
use std::sync::Arc;

use nsh_core::JsonValue;
use nsh_gpu::{GpuContext, GpuFrame, GpuRenderer, GpuWaker};
use poc_term::PaneRenderer;

/// Per-frame render-thread budget shared by every pane of the window (nsh renders all GPU views of
/// a window serially on one render thread). 0 disables it (SIGO_POC_FRAME_BUDGET_US).
fn budget_us() -> u32 {
    static B: std::sync::LazyLock<u32> =
        std::sync::LazyLock::new(|| std::env::var("SIGO_POC_FRAME_BUDGET_US").ok().and_then(|v| v.parse().ok()).unwrap_or(0));
    *B
}

thread_local! {
    /// (last render end, microseconds spent in this frame so far)
    static FRAME: std::cell::Cell<(Option<std::time::Instant>, u32)> = const { std::cell::Cell::new((None, 0)) };
}

#[derive(Default)]
pub struct PaneGpu {
    skipped: u32,
    id: Option<String>,
    renderer: Option<PaneRenderer>,
    waker: Option<GpuWaker>,
}

impl PaneGpu {
    fn attach(&self) {
        if let (Some(r), Some(w)) = (&self.renderer, &self.waker) {
            let w = w.clone();
            r.core().set_waker(Some(Arc::new(move || w.wake())));
        }
    }
}

impl GpuRenderer for PaneGpu {
    fn prepare(&mut self, cx: &GpuContext<'_>) {
        self.waker = Some(cx.waker());
        self.attach();
    }

    fn set_prop(&mut self, name: &str, value: Option<&JsonValue>) {
        if name == "paneId" {
            self.id = value.and_then(JsonValue::as_str).map(str::to_owned);
            if let Some(id) = &self.id {
                let font = crate::panes::font_pt();
                self.renderer = Some(PaneRenderer::new(crate::panes::pane(id), font));
                self.attach();
            }
        }
    }

    fn render(&mut self, frame: &mut GpuFrame<'_>) {
        let (Some(r), Some(id)) = (&mut self.renderer, &self.id) else { return };
        let device = frame.device().clone();
        let queue = frame.queue().clone();
        let target = frame.target().clone();
        let format = frame.format();
        let (w, h, scale) = (frame.width(), frame.height(), frame.scale());
        let budget = budget_us();
        let now = std::time::Instant::now();
        let spent = FRAME.with(|f| {
            let (last, spent) = f.get();
            // Renders more than 2 ms after the previous one start a new display frame.
            if last.is_none_or(|l| now.duration_since(l).as_micros() > 2000) { 0 } else { spent }
        });
        // A pane skipped twice in a row updates regardless, so every pane keeps >= 1/3 of the rate.
        let update = budget == 0 || spent < budget || self.skipped >= 2;
        let stat = r.render(&device, &queue, format, &target, frame.encoder(), w, h, scale, update);
        FRAME.with(|f| f.set((Some(std::time::Instant::now()), spent + stat.total_us)));
        if update {
            self.skipped = 0;
            crate::panes::record(id, stat.total_us, stat.capture_us);
        } else {
            self.skipped += 1;
            crate::panes::record_skip(stat.total_us);
            r.core().wake();
        }
    }
}

impl Drop for PaneGpu {
    fn drop(&mut self) {
        if let Some(r) = &self.renderer {
            r.core().set_waker(None);
        }
    }
}
