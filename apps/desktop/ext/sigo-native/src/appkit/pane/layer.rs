//! `SigoPaneSurfaceView`: AppKit `NSView` subclass that hosts its own `CAMetalLayer`.
//!
//! Tracks drawable geometry, backing scale, display refresh period, and window visibility /
//! miniaturization / occlusion state so hidden or minimized panes perform 0 GPU renders.
//! Reserves the live-resize `CATransaction` extension point for `SIGO-1053` (`pane/resize_tx.rs`).

use std::cell::{Cell, RefCell};
use std::sync::Arc;
use std::sync::atomic::Ordering;

use nsh_platform_macos::objc2::rc::Retained;
use nsh_platform_macos::objc2::runtime::{AnyObject, ProtocolObject};
use nsh_platform_macos::objc2::{
    AnyThread, DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send, sel,
};
use nsh_platform_macos::objc2_app_kit::{
    NSView, NSWindow, NSWindowDidChangeOcclusionStateNotification,
    NSWindowDidChangeScreenNotification, NSWindowDidDeminiaturizeNotification,
    NSWindowDidEnterFullScreenNotification, NSWindowDidExitFullScreenNotification,
    NSWindowDidMiniaturizeNotification, NSWindowDidMoveNotification, NSWindowOcclusionState,
};
use nsh_platform_macos::objc2_foundation::{
    NSNotification, NSNotificationCenter, NSObject, NSObjectProtocol, NSPoint, NSSize,
};
use objc2_quartz_core::{CALayer, CALayerDelegate, CAMetalLayer, CATransaction, kCAGravityTopLeft};

use crate::appkit::pane::render_thread::{PaneRenderShared, WindowVisibility};
use crate::appkit::pane::resize_tx;
use crate::appkit::pane::vsync::ScrollVsync;
use crate::numeric::{narrow_f32, saturating_u32};

define_class!(
    /// Delegate of a pane's `CAMetalLayer`. It names no window, so wgpu does not refuse a drawable
    /// while the window is still opening: [`PaneRenderShared`] alone decides when a pane may draw,
    /// and lets the first frame be ready when the window appears.
    #[unsafe(super(NSObject))]
    #[name = "SigoDesktopPaneMetalLayerDelegate"]
    struct MetalLayerDelegate;

    unsafe impl NSObjectProtocol for MetalLayerDelegate {}
    unsafe impl CALayerDelegate for MetalLayerDelegate {}

    impl MetalLayerDelegate {
        #[unsafe(method_id(window))]
        fn window(&self) -> Option<Retained<NSWindow>> {
            None
        }
    }
);

impl MetalLayerDelegate {
    fn new() -> Retained<Self> {
        // SAFETY: `NSObject`'s designated initializer `init`.
        unsafe { msg_send![Self::alloc(), init] }
    }
}

/// What made the view recompute its geometry and visibility.
#[derive(Clone, Copy)]
enum ViewChange {
    /// The view joined a window. One that is not shown yet is about to open.
    MovedToWindow,
    /// Size, scale, or full-screen mode changed. This never makes a covered window visible.
    Geometry,
    /// AppKit reported that the window or view was shown, covered, hidden, or minimized.
    Visibility,
}

pub(crate) struct SurfaceIvars {
    shared: Arc<PaneRenderShared>,
    metal_layer: Retained<CAMetalLayer>,
    /// `CALayer.delegate` is weak.
    _metal_delegate: Retained<MetalLayerDelegate>,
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
            let layer = CALayer::new();
            layer.setOpaque(true);
            layer.addSublayer(&self.ivars().metal_layer);
            layer
        }

        #[unsafe(method(setFrameOrigin:))]
        fn set_frame_origin(&self, point: NSPoint) {
            // SAFETY: Invokes the superclass implementation with the AppKit point ABI.
            let _: () = unsafe { msg_send![super(self), setFrameOrigin: point] };
            self.update_ime_position();
        }

        #[unsafe(method(sigoWindowMoved:))]
        fn window_moved(&self, _notification: &NSNotification) {
            self.update_ime_position();
        }

        #[unsafe(method(setFrameSize:))]
        fn set_frame_size(&self, size: NSSize) {
            // SAFETY: Invokes `NSView`'s superclass `setFrameSize:`.
            let _: () = unsafe { msg_send![super(self), setFrameSize: size] };
            self.sync_geometry_after(ViewChange::Geometry);
            resize_tx::present_for_live_resize(self, &self.ivars().shared, self.inLiveResize());
        }

        #[unsafe(method(viewDidChangeBackingProperties))]
        fn did_change_backing(&self) {
            self.sync_geometry_after(ViewChange::Geometry);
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
            self.sync_geometry_after(ViewChange::MovedToWindow);
        }

        #[unsafe(method(viewDidHide))]
        fn did_hide(&self) {
            self.ivars()
                .shared
                .set_window_visibility(WindowVisibility::Hidden);
        }

        #[unsafe(method(viewDidUnhide))]
        fn did_unhide(&self) {
            self.sync_geometry_after(ViewChange::Visibility);
            super::resume_pending_focus();
        }

        #[unsafe(method(sigoWindowVisibilityChanged:))]
        fn window_visibility_changed(&self, _notification: &NSNotification) {
            self.sync_geometry_after(ViewChange::Visibility);
        }

        #[unsafe(method(sigoWindowDidEnterFullScreen:))]
        fn window_did_enter_full_screen(&self, _notification: &NSNotification) {
            if let Some(layout) = self.ivars().shared.ports.layout() {
                layout.full_screen(true);
            }
            self.sync_geometry_after(ViewChange::Geometry);
        }

        #[unsafe(method(sigoWindowDidExitFullScreen:))]
        fn window_did_exit_full_screen(&self, _notification: &NSNotification) {
            if let Some(layout) = self.ivars().shared.ports.layout() {
                layout.full_screen(false);
            }
            self.sync_geometry_after(ViewChange::Geometry);
        }
    }
);

impl SigoPaneSurfaceView {
    pub(crate) fn new(mtm: MainThreadMarker, shared: Arc<PaneRenderShared>) -> Retained<Self> {
        let metal_layer = CAMetalLayer::new();
        metal_layer.setOpaque(true);
        metal_layer.setNeedsDisplayOnBoundsChange(false);
        // SAFETY: `kCAGravityTopLeft` is an immutable QuartzCore constant string.
        metal_layer.setContentsGravity(unsafe { kCAGravityTopLeft });
        // Input and IME views are drawn above the terminal.
        metal_layer.setZPosition(-1.0);
        let metal_delegate = MetalLayerDelegate::new();
        metal_layer.setDelegate(Some(ProtocolObject::from_ref(&*metal_delegate)));
        let this = Self::alloc(mtm).set_ivars(SurfaceIvars {
            shared,
            metal_layer,
            _metal_delegate: metal_delegate,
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

    pub(crate) fn metal_layer(&self) -> &Retained<CAMetalLayer> {
        &self.ivars().metal_layer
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
        let visibility = sel!(sigoWindowVisibilityChanged:);
        let moved = sel!(sigoWindowMoved:);
        // SAFETY: Each selector is implemented by this view. Observers are removed before the
        // view changes windows or drops.
        unsafe {
            for (name, selector) in [
                (NSWindowDidMoveNotification, moved),
                (NSWindowDidChangeScreenNotification, moved),
                (NSWindowDidChangeOcclusionStateNotification, visibility),
                (NSWindowDidMiniaturizeNotification, visibility),
                (NSWindowDidDeminiaturizeNotification, visibility),
                (
                    NSWindowDidEnterFullScreenNotification,
                    sel!(sigoWindowDidEnterFullScreen:),
                ),
                (
                    NSWindowDidExitFullScreenNotification,
                    sel!(sigoWindowDidExitFullScreen:),
                ),
            ] {
                center.addObserver_selector_name_object(self, selector, Some(name), Some(&*window));
            }
        }
    }

    /// Synchronizes drawable dimensions, scale factor, display refresh period, and window
    /// visibility with the pane's render thread.
    pub(super) fn ports(&self) -> &crate::appkit::ports::Registration {
        &self.ivars().shared.ports
    }

    pub(crate) fn sync_geometry(&self) {
        self.sync_geometry_after(ViewChange::Geometry);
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

    fn update_ime_position(&self) {
        if let Some(view) = self
            .window()
            .and_then(|window| window.firstResponder())
            .and_then(|first| first.downcast::<super::ime::SigoPaneImeView>().ok())
            && view.isDescendantOf(self)
        {
            view.invalidate_coordinates();
        }
    }

    fn sync_geometry_after(&self, change: ViewChange) {
        let shared = &self.ivars().shared;
        let bounds = self.bounds();
        let (scale, hz, visibility) = match self.window() {
            Some(window) => {
                let scale = window.backingScaleFactor();
                let on_screen = window.isVisible()
                    && window
                        .occlusionState()
                        .contains(NSWindowOcclusionState::Visible);
                // SAFETY: `NSWindow.screen` and `NSScreen.maximumFramesPerSecond` are standard
                // AppKit properties available on macOS 12+.
                let screen: Option<Retained<AnyObject>> = unsafe { msg_send![&*window, screen] };
                let hz: isize = screen.map_or(60, |s| {
                    // SAFETY: `maximumFramesPerSecond` returns `NSInteger` on `NSScreen`.
                    unsafe { msg_send![&*s, maximumFramesPerSecond] }
                });
                let opening = match change {
                    ViewChange::MovedToWindow => !window.isVisible(),
                    ViewChange::Geometry => shared.window_is_opening(),
                    ViewChange::Visibility => false,
                };
                let visibility = if self.isHiddenOrHasHiddenAncestor() || window.isMiniaturized() {
                    WindowVisibility::Hidden
                } else if on_screen {
                    WindowVisibility::OnScreen
                } else if opening {
                    WindowVisibility::Opening
                } else {
                    WindowVisibility::Hidden
                };
                (scale, hz.max(30), visibility)
            }
            None => (2.0, 60, WindowVisibility::Hidden),
        };
        let layer = self.metal_layer();
        CATransaction::begin();
        CATransaction::setDisableActions(true);
        layer.setFrame(bounds);
        layer.setContentsScale(scale);
        CATransaction::commit();
        let width = saturating_u32((bounds.size.width * scale).round());
        let height = saturating_u32((bounds.size.height * scale).round());
        // `hz` is at least 30, so the period always fits; 60 Hz is the fallback.
        let period_us = u32::try_from(1_000_000 / hz).unwrap_or(16_666);
        self.ivars()
            .max_hz
            .set(u16::try_from(hz).map_or(60.0, f32::from));
        shared.set_window_visibility(visibility);
        shared.set_geometry(width, height, narrow_f32(scale), period_us);
        self.update_ime_position();
    }
}
