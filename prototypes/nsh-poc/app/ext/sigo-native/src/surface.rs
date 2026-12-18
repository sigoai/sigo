//! PROTOTYPE (SIGO-1041 round 2): `sigo.pane`, a Sigo-owned nsh `NativeComponent` per pane that
//! bypasses `gpuView`. Its AppKit view is backed by its own `CAMetalLayer`, and a dedicated render
//! thread per pane presents a wgpu surface on that layer as soon as the PTY reader wakes it (no
//! main-thread CADisplayLink tick, no IOSurface hand-off). Panes build their scenes on their own
//! threads, so 12 panes render in parallel. The round-1 `NSTextInputClient` view is kept as a child
//! view filling the pane, so IME behaves as before.
//!
//! Present pacing: an idle pane renders immediately on wake; under a flood a pane renders at most
//! once per display refresh period (the refresh rate of the window's screen), so throughput work is
//! capped at the display rate while a keystroke on a quiet pane goes straight to the glass.
//! Env: SIGO_POC_PRESENT = immediate (default; CAMetalLayer displaySyncEnabled = NO) | fifo,
//! SIGO_POC_FRAME_LATENCY (wgpu desired_maximum_frame_latency, default 2).
use std::cell::RefCell;
use std::rc::Rc;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Condvar, LazyLock, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use nsh_core::{FocusDirection, JsonValue};
use nsh_platform_macos::{
    ComponentContext, NativeComponent,
    objc2::{DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send, rc::Retained, runtime::AnyObject, Message},
    objc2_app_kit::{NSAutoresizingMaskOptions, NSResponder, NSView},
    objc2_foundation::NSSize,
};
use objc2_quartz_core::{CALayer, CAMetalLayer};
use poc_term::{PaneCore, PaneRenderer};

use crate::input::InputView;

pub const NAME: &str = "sigo.pane";
const FORMAT: wgpu::TextureFormat = wgpu::TextureFormat::Bgra8Unorm;

/// One Metal device for every pane (wgpu devices and queues are thread-safe; encoding runs in parallel).
struct Gpu {
    instance: wgpu::Instance,
    device: wgpu::Device,
    queue: wgpu::Queue,
}

static GPU: LazyLock<Gpu> = LazyLock::new(|| {
    let instance = wgpu::Instance::new(wgpu::InstanceDescriptor {
        backends: wgpu::Backends::METAL,
        ..wgpu::InstanceDescriptor::new_without_display_handle()
    });
    let adapter = pollster::block_on(instance.request_adapter(&wgpu::RequestAdapterOptions {
        power_preference: wgpu::PowerPreference::HighPerformance,
        ..Default::default()
    }))
    .expect("metal adapter");
    let (device, queue) = pollster::block_on(adapter.request_device(&wgpu::DeviceDescriptor {
        label: Some("sigo panes"),
        required_features: adapter.features() - wgpu::Features::all_experimental_mask(),
        required_limits: adapter.limits(),
        memory_hints: wgpu::MemoryHints::MemoryUsage,
        ..Default::default()
    }))
    .expect("metal device");
    Gpu { instance, device, queue }
});

fn present_mode() -> wgpu::PresentMode {
    match std::env::var("SIGO_POC_PRESENT").as_deref() {
        Ok("fifo") => wgpu::PresentMode::Fifo,
        _ => wgpu::PresentMode::Immediate,
    }
}

fn frame_latency() -> u32 {
    std::env::var("SIGO_POC_FRAME_LATENCY").ok().and_then(|v| v.parse().ok()).unwrap_or(2)
}

/// State shared between the pane's AppKit view (main thread) and its render thread.
struct Shared {
    wake: Mutex<bool>,
    cv: Condvar,
    quit: AtomicBool,
    /// Drawable size in device pixels and the backing scale (f32 bits).
    width: AtomicU32,
    height: AtomicU32,
    scale: AtomicU32,
    /// Display refresh period of the window's screen, microseconds.
    period_us: AtomicU32,
}

impl Shared {
    fn signal(&self) {
        *self.wake.lock().unwrap() = true;
        self.cv.notify_one();
    }
}

/// The layer pointer moves to the render thread only to create the wgpu surface there; the view keeps
/// the layer alive until the thread has been joined.
struct LayerPtr(*mut std::ffi::c_void);
// SAFETY: the pointer is only used by wgpu's Metal surface, which is documented as usable from any
// thread; the owning view outlives the render thread (joined in `Drop`).
unsafe impl Send for LayerPtr {}

pub struct SurfaceIvars {
    shared: Arc<Shared>,
}

define_class!(
    #[unsafe(super(NSView))]
    #[thread_kind = MainThreadOnly]
    #[name = "SigoPaneSurfaceView"]
    #[ivars = SurfaceIvars]
    pub struct SurfaceView;

    impl SurfaceView {
        #[unsafe(method(isFlipped))]
        fn is_flipped(&self) -> bool { true }

        #[unsafe(method(isOpaque))]
        fn is_opaque(&self) -> bool { true }

        #[unsafe(method(wantsUpdateLayer))]
        fn wants_update_layer(&self) -> bool { true }

        #[unsafe(method_id(makeBackingLayer))]
        fn make_backing_layer(&self) -> Retained<CALayer> {
            let layer = CAMetalLayer::new();
            layer.setOpaque(true);
            Retained::into_super(layer)
        }

        #[unsafe(method(setFrameSize:))]
        fn set_frame_size(&self, size: NSSize) {
            // SAFETY: NSView's own implementation.
            let _: () = unsafe { msg_send![super(self), setFrameSize: size] };
            self.sync_size();
        }

        #[unsafe(method(viewDidChangeBackingProperties))]
        fn did_change_backing(&self) {
            self.sync_size();
        }

        #[unsafe(method(viewDidMoveToWindow))]
        fn did_move_to_window(&self) {
            self.sync_size();
        }
    }
);

impl SurfaceView {
    fn new(mtm: MainThreadMarker, shared: Arc<Shared>) -> Retained<Self> {
        let this = Self::alloc(mtm).set_ivars(SurfaceIvars { shared });
        // SAFETY: NSView's designated initializer.
        let this: Retained<Self> = unsafe { msg_send![super(this), init] };
        this.setWantsLayer(true);
        this
    }

    fn metal_layer(&self) -> Option<Retained<CAMetalLayer>> {
        self.layer().and_then(|l| l.downcast::<CAMetalLayer>().ok())
    }

    /// Push the drawable size, scale and refresh period to the render thread.
    fn sync_size(&self) {
        let shared = &self.ivars().shared;
        let bounds = self.bounds();
        let (scale, hz) = match self.window() {
            Some(w) => {
                let scale = w.backingScaleFactor();
                // SAFETY: NSWindow.screen and NSScreen.maximumFramesPerSecond (macOS 12+).
                let screen: Option<Retained<AnyObject>> = unsafe { msg_send![&*w, screen] };
                let hz: isize = screen.map_or(60, |s| unsafe { msg_send![&*s, maximumFramesPerSecond] });
                (scale, hz.max(30))
            }
            None => (2.0, 60),
        };
        if let Some(layer) = self.metal_layer() {
            layer.setContentsScale(scale);
        }
        let w = (bounds.size.width * scale).round().max(0.0) as u32;
        let h = (bounds.size.height * scale).round().max(0.0) as u32;
        shared.width.store(w, Ordering::Release);
        shared.height.store(h, Ordering::Release);
        shared.scale.store((scale as f32).to_bits(), Ordering::Release);
        shared.period_us.store((1_000_000 / hz) as u32, Ordering::Release);
        shared.signal();
    }
}

struct PaneSurface {
    view: Retained<SurfaceView>,
    input: Retained<InputView>,
    shared: Arc<Shared>,
    thread: RefCell<Option<JoinHandle<()>>>,
    pane: Option<Arc<PaneCore>>,
}

impl PaneSurface {
    fn new(mtm: MainThreadMarker) -> Self {
        let shared = Arc::new(Shared {
            wake: Mutex::new(false),
            cv: Condvar::new(),
            quit: AtomicBool::new(false),
            width: AtomicU32::new(0),
            height: AtomicU32::new(0),
            scale: AtomicU32::new(2.0f32.to_bits()),
            period_us: AtomicU32::new(8_333),
        });
        let view = SurfaceView::new(mtm, Arc::clone(&shared));
        let input = InputView::new(mtm);
        input.setFrame(view.bounds());
        input.setAutoresizingMask(NSAutoresizingMaskOptions::ViewWidthSizable | NSAutoresizingMaskOptions::ViewHeightSizable);
        view.addSubview(&input);
        Self { view, input, shared, thread: RefCell::new(None), pane: None }
    }

    fn start(&mut self, id: String, core: Arc<PaneCore>) {
        self.stop();
        self.shared.quit.store(false, Ordering::Release);
        let Some(layer) = self.view.metal_layer() else { return };
        let layer_ptr = LayerPtr(Retained::as_ptr(&layer) as *mut std::ffi::c_void);
        let shared = Arc::clone(&self.shared);
        {
            let s = Arc::clone(&shared);
            core.set_waker(Some(Arc::new(move || s.signal())));
        }
        let handle = std::thread::Builder::new()
            .name(format!("sigo-render-{id}"))
            .spawn(move || render_loop(id, core, shared, layer_ptr))
            .expect("render thread");
        *self.thread.borrow_mut() = Some(handle);
    }

    fn stop(&self) {
        if let Some(t) = self.thread.borrow_mut().take() {
            if let Some(p) = &self.pane {
                p.set_waker(None);
            }
            self.shared.quit.store(true, Ordering::Release);
            self.shared.signal();
            let _ = t.join();
        }
    }

    fn focus_input(&self) {
        if let Some(w) = self.view.window() {
            let responder: &NSResponder = &self.input;
            w.makeFirstResponder(Some(responder));
        }
    }
}

impl Drop for PaneSurface {
    fn drop(&mut self) {
        self.stop();
    }
}

impl NativeComponent for PaneSurface {
    fn view(&self) -> Retained<NSView> {
        Retained::into_super(self.view.clone())
    }

    fn set_prop(&mut self, name: &str, value: Option<&JsonValue>) {
        if name != "paneId" {
            return;
        }
        let Some(id) = value.and_then(JsonValue::as_str).map(str::to_owned) else { return };
        let core = crate::panes::pane(&id);
        self.input.set_pane(Some(Arc::clone(&core)));
        self.pane = Some(Arc::clone(&core));
        self.start(id, core);
    }

    fn command(&mut self, name: &str, _args: &JsonValue) {
        if name == "focus" {
            if std::env::var("SIGO_POC_ACTIVATE").is_ok_and(|v| v == "1") {
                // Benchmark only: bring the PoC to the front so the HID key-to-pixel harness can type into it.
                let mtm = MainThreadMarker::new().expect("main thread");
                #[allow(deprecated)]
                nsh_platform_macos::objc2_app_kit::NSApplication::sharedApplication(mtm).activateIgnoringOtherApps(true);
                if let Some(w) = self.view.window() {
                    w.makeKeyAndOrderFront(None);
                }
            }
            self.focus_input();
        }
    }

    fn focus(&mut self, _direction: FocusDirection) -> bool {
        self.focus_input();
        true
    }
}

/// The pane's render thread: wait for a wake, pace to the display period, render, present.
fn render_loop(id: String, core: Arc<PaneCore>, shared: Arc<Shared>, layer: LayerPtr) {
    // Render threads run at the user-interactive QoS class (macOS guidance for threads that produce frames
    // the user is waiting on), so a loaded machine does not deschedule them mid-frame. SIGO_POC_QOS=0 opts out.
    if std::env::var("SIGO_POC_QOS").as_deref() != Ok("0") {
        unsafe extern "C" {
            fn pthread_set_qos_class_self_np(qos_class: u32, relative_priority: i32) -> i32;
        }
        const QOS_CLASS_USER_INTERACTIVE: u32 = 0x21;
        // SAFETY: plain libSystem call on the current thread.
        let rc = unsafe { pthread_set_qos_class_self_np(QOS_CLASS_USER_INTERACTIVE, 0) };
        eprintln!("[sigo-poc] {id}: render thread qos user-interactive rc={rc}");
    }
    let gpu = &*GPU;
    // SAFETY: `layer` is the view's CAMetalLayer, alive until this thread is joined.
    let surface = match unsafe { gpu.instance.create_surface_unsafe(wgpu::SurfaceTargetUnsafe::CoreAnimationLayer(layer.0)) } {
        Ok(s) => s,
        Err(e) => {
            eprintln!("[sigo-poc] {id}: surface failed: {e}");
            return;
        }
    };
    let mode = present_mode();
    let latency = frame_latency();
    let mut renderer = PaneRenderer::new(Arc::clone(&core), crate::panes::font_pt());
    let mut configured = (0u32, 0u32);
    let mut last_present: Option<Instant> = None;
    loop {
        {
            let mut w = shared.wake.lock().unwrap();
            while !*w && !shared.quit.load(Ordering::Acquire) {
                w = shared.cv.wait(w).unwrap();
            }
            *w = false;
        }
        if shared.quit.load(Ordering::Acquire) {
            break;
        }
        // Pace: at most one present per refresh period. A pane that has been quiet for a period renders
        // at once (the keystroke echo path); wakes that arrive while waiting fold into this frame.
        let period = Duration::from_micros(u64::from(shared.period_us.load(Ordering::Acquire)));
        if let Some(last) = last_present {
            let next = last + period;
            let now = Instant::now();
            if next > now {
                std::thread::sleep(next - now);
                *shared.wake.lock().unwrap() = false;
            }
        }
        let (w, h) = (shared.width.load(Ordering::Acquire), shared.height.load(Ordering::Acquire));
        let scale = f32::from_bits(shared.scale.load(Ordering::Acquire));
        if w == 0 || h == 0 {
            continue;
        }
        if (w, h) != configured {
            surface.configure(
                &gpu.device,
                &wgpu::SurfaceConfiguration {
                    usage: wgpu::TextureUsages::RENDER_ATTACHMENT,
                    format: FORMAT,
                    color_space: wgpu::SurfaceColorSpace::Srgb,
                    width: w,
                    height: h,
                    present_mode: mode,
                    desired_maximum_frame_latency: latency,
                    alpha_mode: wgpu::CompositeAlphaMode::Opaque,
                    view_formats: vec![],
                },
            );
            configured = (w, h);
        }
        let t0 = Instant::now();
        let frame = match surface.get_current_texture() {
            wgpu::CurrentSurfaceTexture::Success(f) | wgpu::CurrentSurfaceTexture::Suboptimal(f) => f,
            wgpu::CurrentSurfaceTexture::Outdated | wgpu::CurrentSurfaceTexture::Lost => {
                configured = (0, 0);
                shared.signal();
                continue;
            }
            _ => {
                shared.signal();
                continue;
            }
        };
        let acquire_us = t0.elapsed().as_micros() as u32;
        let view = frame.texture.create_view(&wgpu::TextureViewDescriptor::default());
        let mut encoder = gpu.device.create_command_encoder(&wgpu::CommandEncoderDescriptor { label: Some("sigo pane") });
        let stat = renderer.render(&gpu.device, &gpu.queue, FORMAT, &view, &mut encoder, w, h, scale, true);
        gpu.queue.submit([encoder.finish()]);
        gpu.queue.present(frame);
        let now = Instant::now();
        last_present = Some(now);
        crate::panes::record(&id, stat.total_us, stat.capture_us);
        crate::panes::record_present(now.duration_since(t0).as_micros() as u32, acquire_us, &core);
        if let Some(e) = renderer.take_error() {
            eprintln!("[sigo-poc] {id}: gpu error: {e}");
        }
    }
}

/// Make the key window's (first) WKWebView first responder, on the main thread.
pub fn focus_web_view() {
    let work = || {
        let mtm = MainThreadMarker::new().expect("main queue");
        let app = nsh_platform_macos::objc2_app_kit::NSApplication::sharedApplication(mtm);
        let Some(window) = app.keyWindow().or_else(|| app.mainWindow()) else { return };
        let Some(root) = window.contentView() else { return };
        let Some(wk) = nsh_platform_macos::objc2::runtime::AnyClass::get(c"WKWebView") else { return };
        fn find(v: &NSView, wk: &nsh_platform_macos::objc2::runtime::AnyClass) -> Option<Retained<NSView>> {
            if nsh_platform_macos::objc2_foundation::NSObjectProtocol::isKindOfClass(v, wk) {
                return Some(v.retain());
            }
            v.subviews().iter().find_map(|s| find(&s, wk))
        }
        if let Some(web) = find(&root, wk) {
            let responder: &NSResponder = &web;
            let ok = window.makeFirstResponder(Some(responder));
            eprintln!("[sigo-poc] focus_web {} hidden={} makeFirstResponder={ok}", web.class().name().to_string_lossy(), web.isHiddenOrHasHiddenAncestor());
        } else {
            eprintln!("[sigo-poc] focus_web: no visible WKWebView");
        }
    };
    if MainThreadMarker::new().is_some() {
        work();
    } else {
        dispatch2::DispatchQueue::main().exec_async(work);
    }
}

pub fn register(components: &nsh_platform_macos::Components) {
    components.register(
        NAME,
        Rc::new(|_cx: ComponentContext| -> Box<dyn NativeComponent> {
            let mtm = MainThreadMarker::new().expect("views are made on the main thread");
            Box::new(PaneSurface::new(mtm))
        }),
    );
}
