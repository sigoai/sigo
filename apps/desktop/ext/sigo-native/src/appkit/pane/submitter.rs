//! Process-wide GPU device, shared glyph pool (`DeviceGlyphPool`), and single `wgpu::Queue`
//! submitter thread (ADR-0087 section 4, Gate 7 & Gate 8).
//!
//! Every pane renders its own `wgpu::CommandBuffer` in parallel on its dedicated render thread
//! and hands it to the single process-wide queue submitter. Focused-pane jobs (`immediate = true`)
//! submit and present with zero coalescing delay; unfocused-pane jobs batch within a 1 ms window
//! into a single `queue.submit`.

use std::sync::mpsc::{self, Receiver, SyncSender};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use sigo_terminal_renderer::gpu::GpuShared;
use sigo_terminal_renderer::shared_atlas::DeviceGlyphPool;
use sigo_terminal_renderer::wgpu;
use thiserror::Error;

use crate::appkit::ports::FrameMetrics;

/// Typed errors produced by native Metal pane rendering and queue submission.
#[derive(Debug, Clone, Error)]
pub(crate) enum PaneRenderError {
    #[error("metal adapter unavailable: {0}")]
    AdapterUnavailable(String),
    #[error("metal device unavailable: {0}")]
    DeviceUnavailable(String),
    #[error("failed to spawn render thread: {0}")]
    ThreadSpawn(String),
}

/// Non-sRGB surface format matching `sigo-terminal-renderer` gamma-space blending.
pub(crate) const SURFACE_FORMAT: wgpu::TextureFormat = wgpu::TextureFormat::Bgra8Unorm;

const QOS_CLASS_USER_INTERACTIVE: u32 = 0x21;
const QOS_CLASS_DEFAULT: u32 = 0x15;
const UNFOCUSED_COALESCE_WINDOW: Duration = Duration::from_micros(1_000);
const MAX_UNFOCUSED_BATCH: usize = 12;

/// Sets the macOS pthread QoS class for the current render or submitter thread (Gate 7).
pub(crate) fn set_current_thread_qos(interactive: bool) {
    unsafe extern "C" {
        fn pthread_set_qos_class_self_np(qos_class: u32, relative_priority: i32) -> i32;
    }
    let qos = if interactive {
        QOS_CLASS_USER_INTERACTIVE
    } else {
        QOS_CLASS_DEFAULT
    };
    // SAFETY: `pthread_set_qos_class_self_np` is a standard macOS libSystem function that only
    // updates the calling thread's QoS class.
    let _ = unsafe { pthread_set_qos_class_self_np(qos, 0) };
}

/// Per-pane submission acknowledgement so a pane never writes uniforms or instance buffers over
/// an unsubmitted frame.
#[derive(Default)]
pub(crate) struct FrameAck {
    done: Mutex<u64>,
    cv: Condvar,
}

impl FrameAck {
    pub(crate) fn wait_for(&self, target: u64) {
        let mut guard = self
            .done
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        while *guard < target {
            guard = self
                .cv
                .wait(guard)
                .unwrap_or_else(std::sync::PoisonError::into_inner);
        }
    }

    fn complete_one(&self) {
        let mut guard = self
            .done
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        *guard = guard.saturating_add(1);
        self.cv.notify_all();
    }
}

/// One finished pane command buffer waiting for the single process-wide queue submitter.
pub(crate) struct SubmitJob {
    pub(crate) cmd: wgpu::CommandBuffer,
    pub(crate) frame: wgpu::SurfaceTexture,
    pub(crate) ack: Arc<FrameAck>,
    pub(crate) immediate: bool,
    pub(crate) viewport: Option<(Arc<super::render_thread::PaneRenderShared>, u64)>,
    pub(crate) started_at: Instant,
    pub(crate) metrics: Arc<dyn FrameMetrics>,
}

/// The queue holds at most one batch. Only dedicated render threads wait for capacity.
/// Closing the input drains admitted frames, so a late producer cannot lose an acknowledgement.
struct SubmitQueue<T> {
    sender: Mutex<Option<SyncSender<T>>>,
}

impl<T> SubmitQueue<T> {
    fn new() -> (Self, Receiver<T>) {
        let (sender, receiver) = mpsc::sync_channel(MAX_UNFOCUSED_BATCH);
        (
            Self {
                sender: Mutex::new(Some(sender)),
            },
            receiver,
        )
    }

    fn enqueue(&self, job: T) -> bool {
        let sender = self
            .sender
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone();
        sender.is_some_and(|sender| sender.send(job).is_ok())
    }

    fn close(&self) {
        self.sender
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .take();
    }
}

/// Process-wide Metal/wgpu device, shared pipelines/glyph pool, and single queue submitter.
pub(crate) struct GpuContext {
    instance: wgpu::Instance,
    pool: DeviceGlyphPool,
    submission: Arc<Mutex<()>>,
    submit_tx: SubmitQueue<SubmitJob>,
    submit_thread: Mutex<Option<JoinHandle<()>>>,
}

static GPU_CONTEXT: OnceLock<Result<GpuContext, PaneRenderError>> = OnceLock::new();

impl GpuContext {
    /// Returns the lazily initialized process-wide Metal device, shared glyph pool, and queue submitter.
    pub(crate) fn global(rt: &tokio::runtime::Handle) -> Result<&'static Self, PaneRenderError> {
        let entry = GPU_CONTEXT.get_or_init(|| Self::init(rt));
        match entry {
            Ok(ctx) => Ok(ctx),
            Err(err) => Err(err.clone()),
        }
    }

    /// Gracefully stops and joins the process-wide queue submitter thread on app shutdown.
    pub(crate) fn shutdown_global() {
        if let Some(Ok(ctx)) = GPU_CONTEXT.get() {
            ctx.submit_tx.close();
            let handle = ctx
                .submit_thread
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .take();
            if let Some(handle) = handle {
                let _ = handle.join();
            }
        }
    }

    fn init(rt: &tokio::runtime::Handle) -> Result<Self, PaneRenderError> {
        let instance = wgpu::Instance::new(wgpu::InstanceDescriptor {
            backends: wgpu::Backends::METAL,
            ..wgpu::InstanceDescriptor::new_without_display_handle()
        });
        let (device, queue) = rt.block_on(async {
            let adapter = instance
                .request_adapter(&wgpu::RequestAdapterOptions {
                    power_preference: wgpu::PowerPreference::HighPerformance,
                    force_fallback_adapter: false,
                    compatible_surface: None,
                    apply_limit_buckets: false,
                })
                .await
                .map_err(|err| PaneRenderError::AdapterUnavailable(err.to_string()))?;
            adapter
                .request_device(&wgpu::DeviceDescriptor {
                    label: Some("sigo-desktop-panes"),
                    required_features: adapter.features() - wgpu::Features::all_experimental_mask(),
                    required_limits: adapter.limits(),
                    memory_hints: wgpu::MemoryHints::MemoryUsage,
                    ..Default::default()
                })
                .await
                .map_err(|err| PaneRenderError::DeviceUnavailable(err.to_string()))
        })?;

        let shared = GpuShared::new(device, queue, SURFACE_FORMAT);
        let submit_queue = shared.queue().clone();
        let pool = DeviceGlyphPool::new(shared);

        let submission = Arc::new(Mutex::new(()));
        let queue_submission = Arc::clone(&submission);
        let (submit_tx, submit_rx) = SubmitQueue::new();
        #[expect(
            clippy::disallowed_methods,
            reason = "ADR-0087 section 4: the single wgpu queue submitter thread; its owner joins it on drop"
        )]
        let handle = std::thread::Builder::new()
            .name(String::from("sigo-gpu-submitter"))
            .spawn(move || submit_loop(&submit_queue, &submit_rx, &queue_submission))
            .map_err(|err| PaneRenderError::ThreadSpawn(err.to_string()))?;

        Ok(Self {
            instance,
            pool,
            submission,
            submit_tx,
            submit_thread: Mutex::new(Some(handle)),
        })
    }

    pub(crate) fn instance(&self) -> &wgpu::Instance {
        &self.instance
    }

    pub(crate) fn pool(&self) -> &DeviceGlyphPool {
        &self.pool
    }

    pub(crate) fn configure_surface(
        &self,
        surface: &wgpu::Surface<'_>,
        config: &wgpu::SurfaceConfiguration,
    ) {
        // wgpu waits for an idle queue during configuration and rejects concurrent submissions.
        let _submission = self
            .submission
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        surface.configure(self.pool.shared().device(), config);
    }

    /// Enqueues a rendered pane frame on the single process-wide queue submitter.
    pub(crate) fn enqueue(&self, job: SubmitJob) -> bool {
        self.submit_tx.enqueue(job)
    }
}

fn submit_loop(queue: &wgpu::Queue, rx: &Receiver<SubmitJob>, submission: &Mutex<()>) {
    // Submitter handles focused immediate frames as well as unfocused batches, so run at
    // USER_INTERACTIVE QoS to guarantee zero scheduling delay on the echo path.
    set_current_thread_qos(true);
    while let Ok(first) = rx.recv() {
        let mut batch = Vec::with_capacity(MAX_UNFOCUSED_BATCH);
        let immediate = first.immediate;
        batch.push(first);

        if !immediate {
            let deadline = Instant::now() + UNFOCUSED_COALESCE_WINDOW;
            while batch.len() < MAX_UNFOCUSED_BATCH {
                let next = match rx.try_recv() {
                    Ok(job) => job,
                    Err(mpsc::TryRecvError::Disconnected) => break,
                    Err(mpsc::TryRecvError::Empty) => {
                        let Some(wait) = deadline.checked_duration_since(Instant::now()) else {
                            break;
                        };
                        let Ok(job) = rx.recv_timeout(wait) else {
                            break;
                        };
                        job
                    }
                };
                let immediate = next.immediate;
                batch.push(next);
                if immediate {
                    break;
                }
            }
        }

        flush_batch(queue, batch, submission);
    }
}

fn flush_batch(queue: &wgpu::Queue, batch: Vec<SubmitJob>, submission: &Mutex<()>) {
    let mut cmds = Vec::with_capacity(batch.len());
    let mut pending = Vec::with_capacity(batch.len());
    for job in batch {
        cmds.push(job.cmd);
        pending.push((
            job.frame,
            job.ack,
            job.started_at,
            job.metrics,
            job.viewport,
        ));
    }
    let _submission = submission
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    queue.submit(cmds);
    for (frame, ack, started_at, metrics, viewport) in pending {
        queue.present(frame);
        if let Some((shared, generation)) = viewport {
            shared
                .rendered_viewport_generation
                .store(generation, std::sync::atomic::Ordering::Release);
        }
        let elapsed_us = u32::try_from(started_at.elapsed().as_micros()).unwrap_or(u32::MAX);
        metrics.record_present(elapsed_us);
        ack.complete_one();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shutdown_drains_accepted_frames_and_rejects_late_submissions() {
        let (queue, rx) = SubmitQueue::new();
        for frame in 0..MAX_UNFOCUSED_BATCH {
            assert!(queue.enqueue(frame));
        }
        queue.close();
        assert!(!queue.enqueue(MAX_UNFOCUSED_BATCH));
        assert_eq!(
            rx.into_iter().collect::<Vec<_>>(),
            (0..MAX_UNFOCUSED_BATCH).collect::<Vec<_>>()
        );
    }
}
