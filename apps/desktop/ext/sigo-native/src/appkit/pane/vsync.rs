//! Display-linked frame pacing for wheel and trackpad scrolling.
//!
//! While a scroll gesture or its inertia runs, a `CADisplayLink` on the pane's surface view ticks
//! the render thread once per display refresh, so every scrolled frame lands on the same phase of
//! the display and ProMotion screens are asked for their highest rate. The link pauses itself once
//! frames stop, so an idle pane costs no main-thread wakeups.

use std::cell::Cell;
use std::sync::Arc;
use std::sync::atomic::Ordering;

use nsh_platform_macos::objc2::rc::Retained;
use nsh_platform_macos::objc2::runtime::NSObject;
use nsh_platform_macos::objc2::{
    DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send, sel,
};
use nsh_platform_macos::objc2_app_kit::NSView;
use nsh_platform_macos::objc2_foundation::{NSObjectProtocol, NSRunLoop, NSRunLoopCommonModes};
use objc2_quartz_core::{CADisplayLink, CAFrameRateRange};

use crate::appkit::pane::render_thread::PaneRenderShared;

/// Display refreshes without a newly presented frame before the link pauses itself.
const IDLE_TICKS_BEFORE_PAUSE: u32 = 24;

pub(crate) struct TickerIvars {
    shared: Arc<PaneRenderShared>,
    idle_ticks: Cell<u32>,
    last_presented: Cell<u64>,
}

define_class!(
    /// Display link target: ticks the pane's render thread and pauses when frames stop.
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = TickerIvars]
    #[name = "SigoDesktopPaneVsyncTicker"]
    struct VsyncTicker;

    unsafe impl NSObjectProtocol for VsyncTicker {}

    impl VsyncTicker {
        #[unsafe(method(tick:))]
        fn tick(&self, link: &CADisplayLink) {
            let ivars = self.ivars();
            ivars.shared.vsync_tick();
            let presented = ivars.shared.presented_seq.load(Ordering::Acquire);
            if presented == ivars.last_presented.replace(presented) {
                let idle = ivars.idle_ticks.get() + 1;
                ivars.idle_ticks.set(idle);
                if idle >= IDLE_TICKS_BEFORE_PAUSE {
                    link.setPaused(true);
                    ivars.shared.set_vsync_active(false);
                }
            } else {
                ivars.idle_ticks.set(0);
            }
        }
    }
);

/// A pane surface's scroll display link. Invalidated on drop, which releases its target.
pub(crate) struct ScrollVsync {
    link: Retained<CADisplayLink>,
    ticker: Retained<VsyncTicker>,
}

impl ScrollVsync {
    /// Creates a paused link that follows the screen `view` is on.
    pub(crate) fn new(mtm: MainThreadMarker, view: &NSView, shared: Arc<PaneRenderShared>) -> Self {
        let ticker = VsyncTicker::alloc(mtm).set_ivars(TickerIvars {
            shared,
            idle_ticks: Cell::new(0),
            last_presented: Cell::new(0),
        });
        // SAFETY: `NSObject`'s designated initializer.
        let ticker: Retained<VsyncTicker> = unsafe { msg_send![super(ticker), init] };
        // SAFETY: `tick:` takes the display link, as the selector requires; the link retains its
        // target until `invalidate`.
        let link = unsafe { view.displayLinkWithTarget_selector(&ticker, sel!(tick:)) };
        link.setPaused(true);
        // SAFETY: the main run loop exists while the app runs.
        unsafe { link.addToRunLoop_forMode(&NSRunLoop::mainRunLoop(), NSRunLoopCommonModes) };
        Self { link, ticker }
    }

    /// Starts or keeps ticking for a scroll event, at the screen's highest refresh rate.
    pub(crate) fn start(&self, max_hz: f32) {
        let ivars = self.ticker.ivars();
        ivars.idle_ticks.set(0);
        if self.link.isPaused() {
            let max = max_hz.max(1.0);
            self.link.setPreferredFrameRateRange(CAFrameRateRange {
                minimum: (max / 2.0).min(60.0),
                maximum: max,
                preferred: max,
            });
            ivars.shared.set_vsync_active(true);
            self.link.setPaused(false);
        }
    }
}

impl Drop for ScrollVsync {
    fn drop(&mut self) {
        self.ticker.ivars().shared.set_vsync_active(false);
        self.link.invalidate();
    }
}
