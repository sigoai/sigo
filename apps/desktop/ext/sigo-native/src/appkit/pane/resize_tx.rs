//! Synchronized `CATransaction` live-resize presentation (`presentsWithTransaction = YES`) for
//! `sigo.pane` (ADR-0087 section 4, Gate 8, `DP-052`, `DP-050`).
//!
//! During a live window resize (`inLiveResize`) or native `sigo.divider` drag, this module enables
//! `CAMetalLayer.presentsWithTransaction = YES`, synchronizes drawable bounds inside the active
//! main-thread `CATransaction`, waits briefly for the pane render thread to present a frame matching
//! the new bounds (0 blank/stretched/stale frames), and restores `presentsWithTransaction = NO`
//! after commit so idle keystroke echo keeps Gate 8's lowest latency.

use std::cell::RefCell;
use std::collections::BTreeMap;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

use nsh_platform_macos::objc2::rc::Retained;
use objc2_quartz_core::CATransaction;

use crate::appkit::pane::layer::SigoPaneSurfaceView;
use crate::appkit::pane::render_thread::PaneRenderShared;

/// Maximum main-thread wait for a synchronized live-resize frame before committing `CATransaction`.
const LIVE_RESIZE_WAIT_BUDGET: Duration = Duration::from_millis(8);

thread_local! {
    /// Main-thread registry of active `sigo.pane` surface views keyed by `pane_id`.
    static LIVE_SURFACES: RefCell<BTreeMap<String, Retained<SigoPaneSurfaceView>>> =
        const { RefCell::new(BTreeMap::new()) };
}

/// Registers an active `SigoPaneSurfaceView` on the AppKit main thread for live-resize coordination.
pub(crate) fn register_surface(pane_id: &str, view: Retained<SigoPaneSurfaceView>) {
    LIVE_SURFACES.with(|cell| {
        cell.borrow_mut().insert(pane_id.to_owned(), view);
    });
}

/// Unregisters a `SigoPaneSurfaceView` before its owning `PaneComponent` drops.
pub(crate) fn unregister_surface(pane_id: &str) {
    LIVE_SURFACES.with(|cell| {
        cell.borrow_mut().remove(pane_id);
    });
}

/// Performs a `CATransaction`-synchronized present on `surface` when `in_live_resize` is active.
///
/// Called from `SigoPaneSurfaceView::setFrameSize:` during live window resize and from
/// `sigo.divider::mouseDragged:` during native divider drags.
pub(crate) fn present_for_live_resize(
    surface: &SigoPaneSurfaceView,
    shared: &PaneRenderShared,
    in_live_resize: bool,
) {
    let Some(layer) = surface.metal_layer() else {
        return;
    };
    if !in_live_resize {
        layer.setPresentsWithTransaction(false);
        return;
    }

    let before_seq = shared.presented_seq.load(Ordering::Acquire);
    CATransaction::begin();
    CATransaction::setDisableActions(true);
    layer.setPresentsWithTransaction(true);
    shared.signal();

    let deadline = Instant::now() + LIVE_RESIZE_WAIT_BUDGET;
    while shared.presented_seq.load(Ordering::Acquire) == before_seq && Instant::now() < deadline {
        std::thread::yield_now();
    }

    CATransaction::commit();
    layer.setPresentsWithTransaction(false);

    if let Ok((_, layout)) = crate::layout_handles() {
        let _ = layout.record_live_resize_present();
    }
}

/// Synchronizes all currently visible `sigo.pane` surfaces inside one main-thread `CATransaction`
/// during a native `sigo.divider` drag (`DP-052`, Gate 8).
pub(crate) fn present_all_for_live_resize() {
    let views: Vec<Retained<SigoPaneSurfaceView>> = LIVE_SURFACES.with(|cell| {
        cell.borrow()
            .values()
            .filter(|v| !v.isHiddenOrHasHiddenAncestor())
            .cloned()
            .collect()
    });
    if views.is_empty() {
        return;
    }

    CATransaction::begin();
    CATransaction::setDisableActions(true);
    for view in &views {
        if let Some(layer) = view.metal_layer() {
            layer.setPresentsWithTransaction(true);
        }
        view.sync_geometry_for_live_resize();
    }
    CATransaction::commit();
    for view in &views {
        if let Some(layer) = view.metal_layer() {
            layer.setPresentsWithTransaction(false);
        }
    }
    if let Ok((_, layout)) = crate::layout_handles() {
        let _ = layout.record_live_resize_present();
    }
}
