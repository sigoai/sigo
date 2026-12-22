//! `SigoPaneSurfaceView`: AppKit `NSView` subclass backed by its own `CAMetalLayer`.
//!
//! Tracks drawable geometry, backing scale, display refresh period, and window visibility /
//! miniaturization / occlusion state so hidden or minimized panes perform 0 GPU renders.
//! Reserves the live-resize `CATransaction` extension point for `SIGO-1053` (`pane/resize_tx.rs`).

use std::cell::{Cell, RefCell};
use std::sync::Arc;
use std::sync::atomic::Ordering;

use nsh_platform_macos::objc2::rc::Retained;
use nsh_platform_macos::objc2::runtime::{AnyObject, Sel};
use nsh_platform_macos::objc2::{
    DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send, sel,
};
use nsh_platform_macos::objc2_app_kit::{
    NSView, NSWindow, NSWindowDidChangeOcclusionStateNotification,
    NSWindowDidDeminiaturizeNotification, NSWindowDidEnterFullScreenNotification,
    NSWindowDidExitFullScreenNotification, NSWindowDidMiniaturizeNotification,
    NSWindowOcclusionState,
};
use nsh_platform_macos::objc2_foundation::{NSNotification, NSNotificationCenter, NSSize};
use objc2_quartz_core::{CALayer, CAMetalLayer, kCAGravityTopLeft};

use crate::appkit::pane::render_thread::PaneRenderShared;
use crate::appkit::pane::resize_tx;
use crate::appkit::pane::vsync::ScrollVsync;
use crate::numeric::{narrow_f32, saturating_u32};

pub(crate) struct SurfaceIvars {
    shared: Arc<PaneRenderShared>,
    /// Scroll display link for the window this view is in; replaced when it moves windows.
    vsync: RefCell<Option<ScrollVsync>>,
    /// Highest refresh rate of the screen the window is on, in Hz.
    max_hz: Cell<f32>,
}

define_class!(
    #[unsafe(super(NSView))]
    #[thread_kind = MainThreadOnly]
    #[name = "SigoDesktopPaneSurfaceView"]
    #[ivars = SurfaceIvars]
    pub(crate) struct SigoPaneSurfaceView;

    impl SigoPaneSurfaceView {
        #[unsafe(method(isFlipped))]
        fn is_flipped(&self) -> bool {
            true
        }

        #[unsafe(method(isOpaque))]
        fn is_opaque(&self) -> bool {
            true
        }

        #[unsafe(method(wantsUpdateLayer))]
        fn wants_update_layer(&self) -> bool {
            true
        }

        #[unsafe(method_id(makeBackingLayer))]
        fn make_backing_layer(&self) -> Retained<CALayer> {
            let layer = CAMetalLayer::new();
            layer.setOpaque(true);
            layer.setNeedsDisplayOnBoundsChange(false);
            // SAFETY: `kCAGravityTopLeft` is an immutable QuartzCore constant string.
            layer.setContentsGravity(unsafe { kCAGravityTopLeft });
            Retained::into_super(layer)
        }

        #[unsafe(method(setFrameSize:))]
        fn set_frame_size(&self, size: NSSize) {
            // SAFETY: Invokes `NSView`'s superclass `setFrameSize:`.
            let _: () = unsafe { msg_send![super(self), setFrameSize: size] };
            self.sync_geometry_inner(false);
            resize_tx::present_for_live_resize(self, &self.ivars().shared, self.inLiveResize());
        }

        #[unsafe(method(viewDidChangeBackingProperties))]
        fn did_change_backing(&self) {
            self.sync_geometry_inner(false);
        }

        #[unsafe(method(viewWillMoveToWindow:))]
        fn will_move_to_window(&self, new_window: Option<&NSWindow>) {
            self.unregister_window_observers();
            self.stop_scroll_vsync();
            // SAFETY: Invokes `NSView`'s superclass `viewWillMoveToWindow:`.
            let _: () = unsafe { msg_send![super(self), viewWillMoveToWindow: new_window] };
        }

        #[unsafe(method(viewDidMoveToWindow))]
        fn did_move_to_window(&self) {
            self.register_window_observers();
            self.sync_geometry_inner(false);
        }

        #[unsafe(method(viewDidHide))]
        fn did_hide(&self) {
            self.ivars().shared.set_window_visible(false);
        }

        #[unsafe(method(viewDidUnhide))]
        fn did_unhide(&self) {
            self.sync_geometry_inner(true);
        }

        #[unsafe(method(sigoWindowVisibilityChanged:))]
        fn window_visibility_changed(&self, _notification: &NSNotification) {
            self.sync_geometry_inner(true);
        }

        #[unsafe(method(sigoWindowDidEnterFullScreen:))]
        fn window_did_enter_full_screen(&self, _notification: &NSNotification) {
            if let Ok((_, layout)) = crate::layout_handles() {
                layout.set_full_screen_from_window(true);
            }
            self.sync_geometry_inner(false);
        }

        #[unsafe(method(sigoWindowDidExitFullScreen:))]
        fn window_did_exit_full_screen(&self, _notification: &NSNotification) {
            if let Ok((_, layout)) = crate::layout_handles() {
                layout.set_full_screen_from_window(false);
            }
            self.sync_geometry_inner(false);
        }
    }
);

impl SigoPaneSurfaceView {
    pub(crate) fn new(mtm: MainThreadMarker, shared: Arc<PaneRenderShared>) -> Retained<Self> {
        let this = Self::alloc(mtm).set_ivars(SurfaceIvars {
            shared,
            vsync: RefCell::new(None),
            max_hz: Cell::new(60.0),
        });
        // SAFETY: `NSView`'s designated initializer `init`.
        let this: Retained<Self> = unsafe { msg_send![super(this), init] };
        this.setWantsLayer(true);
        this
    }

    /// Paces frames to the display while a wheel or trackpad scroll runs. The link is created
    /// lazily for the current window and pauses itself once frames stop.
    pub(crate) fn start_scroll_vsync(&self) {
        if self.window().is_none() {
            return;
        }
        let ivars = self.ivars();
        let mut vsync = ivars.vsync.borrow_mut();
        vsync
            .get_or_insert_with(|| ScrollVsync::new(self.mtm(), self, Arc::clone(&ivars.shared)))
            .start(ivars.max_hz.get());
    }

    pub(crate) fn stop_scroll_vsync(&self) {
        self.ivars().vsync.borrow_mut().take();
    }

    pub(crate) fn metal_layer(&self) -> Option<Retained<CAMetalLayer>> {
        self.layer()
            .and_then(|layer| layer.downcast::<CAMetalLayer>().ok())
    }

    pub(crate) fn unregister_window_observers(&self) {
        let center = NSNotificationCenter::defaultCenter();
        // SAFETY: `self` is a valid Objective-C object registered with `defaultCenter`.
        unsafe {
            center.removeObserver(self);
        }
    }

    fn register_window_observers(&self) {
        let Some(window) = self.window() else {
            return;
        };
        let center = NSNotificationCenter::defaultCenter();
        let selector: Sel = sel!(sigoWindowVisibilityChanged:);
        // `self` implements every selector below and unregisters in `viewWillMoveToWindow:` and
        // `PaneComponent::drop` before deallocation.
        // SAFETY: `self` responds to the selector and is removed as observer before it is freed.
        unsafe {
            center.addObserver_selector_name_object(
                self,
                selector,
                Some(NSWindowDidChangeOcclusionStateNotification),
                Some(&*window),
            );
        }
        // SAFETY: `self` responds to the selector and is removed as observer before it is freed.
        unsafe {
            center.addObserver_selector_name_object(
                self,
                selector,
                Some(NSWindowDidMiniaturizeNotification),
                Some(&*window),
            );
        }
        // SAFETY: `self` responds to the selector and is removed as observer before it is freed.
        unsafe {
            center.addObserver_selector_name_object(
                self,
                selector,
                Some(NSWindowDidDeminiaturizeNotification),
                Some(&*window),
            );
        }
        // SAFETY: `self` responds to the selector and is removed as observer before it is freed.
        unsafe {
            center.addObserver_selector_name_object(
                self,
                sel!(sigoWindowDidEnterFullScreen:),
                Some(NSWindowDidEnterFullScreenNotification),
                Some(&*window),
            );
        }
        // SAFETY: `self` responds to the selector and is removed as observer before it is freed.
        unsafe {
            center.addObserver_selector_name_object(
                self,
                sel!(sigoWindowDidExitFullScreen:),
                Some(NSWindowDidExitFullScreenNotification),
                Some(&*window),
            );
        }
    }

    /// Synchronizes drawable dimensions, scale factor, display refresh period, and window
    /// visibility with the pane's render thread.
    pub(crate) fn sync_geometry(&self) {
        self.sync_geometry_inner(false);
    }

    pub(crate) fn viewport_generation(&self) -> u64 {
        self.ivars()
            .shared
            .viewport_generation
            .load(Ordering::Acquire)
    }

    pub(crate) fn has_rendered_viewport(&self, generation: u64) -> bool {
        self.ivars()
            .shared
            .rendered_viewport_generation
            .load(Ordering::Acquire)
            >= generation
    }

    pub(crate) fn request_viewport_frame(&self) {
        self.ivars().shared.request_viewport_frame();
    }

    fn sync_geometry_inner(&self, check_occlusion: bool) {
        let shared = &self.ivars().shared;
        let bounds = self.bounds();
        let (scale, hz, win_visible) = match self.window() {
            Some(window) => {
                let scale = window.backingScaleFactor();
                let miniaturized = window.isMiniaturized();
                let occluded = check_occlusion
                    && (!window.isVisible()
                        || !window
                            .occlusionState()
                            .contains(NSWindowOcclusionState::Visible));
                // SAFETY: `NSWindow.screen` and `NSScreen.maximumFramesPerSecond` are standard
                // AppKit properties available on macOS 12+.
                let screen: Option<Retained<AnyObject>> = unsafe { msg_send![&*window, screen] };
                let hz: isize = screen.map_or(60, |s| {
                    // SAFETY: `maximumFramesPerSecond` returns `NSInteger` on `NSScreen`.
                    unsafe { msg_send![&*s, maximumFramesPerSecond] }
                });
                let visible = !self.isHiddenOrHasHiddenAncestor() && !miniaturized && !occluded;
                (scale, hz.max(30), visible)
            }
            None => (2.0, 60, false),
        };
        if let Some(layer) = self.metal_layer() {
            layer.setContentsScale(scale);
        }
        let width = saturating_u32((bounds.size.width * scale).round());
        let height = saturating_u32((bounds.size.height * scale).round());
        // `hz` is at least 30, so the period always fits; 60 Hz is the fallback.
        let period_us = u32::try_from(1_000_000 / hz).unwrap_or(16_666);
        self.ivars()
            .max_hz
            .set(u16::try_from(hz).map_or(60.0, f32::from));
        shared.set_window_visible(win_visible);
        shared.set_geometry(width, height, narrow_f32(scale), period_us);
    }
}
