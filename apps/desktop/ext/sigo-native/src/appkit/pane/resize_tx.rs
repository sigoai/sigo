//! Synchronized `CATransaction` live-resize presentation (`presentsWithTransaction = YES`) for
//! `sigo.pane` (ADR-0087 section 4, Gate 8, `DP-052`, `DP-050`, SIGO-1117).
//!
//! During a live window resize (`inLiveResize`) or native `sigo.divider` drag, this module enables
//! `CAMetalLayer.presentsWithTransaction = YES`, synchronizes AppKit `NSView` frames and drawable
//! bounds inside one main-thread `CATransaction` without crossing QuickJS per frame, waits briefly
//! for the pane render thread to present a frame matching the new bounds (0 blank/stretched/stale
//! frames), and restores `presentsWithTransaction = NO` after commit so idle keystroke echo keeps
//! Gate 8's lowest latency.

use sigo_types::id::PaneId;
use std::cell::RefCell;
use std::collections::{BTreeMap, HashSet};
use std::ptr;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

use nsh_platform_macos::objc2::Message;
use nsh_platform_macos::objc2::rc::Retained;
use nsh_platform_macos::objc2_app_kit::NSView;
use nsh_platform_macos::objc2_foundation::{NSPoint, NSRect, NSSize};
use objc2_quartz_core::{CAMetalLayer, CATransaction};
use sigo_layout_client::{DIVIDER_HIT_SLOP, SolvedLayoutGeometry, SplitAxis};

use crate::appkit::pane::layer::SigoPaneSurfaceView;
use crate::appkit::pane::render_thread::PaneRenderShared;

/// Maximum main-thread wait for a synchronized live-resize frame before committing `CATransaction`.
const LIVE_RESIZE_WAIT_BUDGET: Duration = Duration::from_millis(8);

/// Maximum ancestor hops walked from `SigoPaneSurfaceView` to the flat stage `NSView`.
const MAX_STAGE_ANCESTOR_HOPS: usize = 12;

thread_local! {
    /// Main-thread registry of active `sigo.pane` surface views keyed by `pane_id`.
    static LIVE_SURFACES: RefCell<BTreeMap<PaneId, Retained<SigoPaneSurfaceView>>> =
        const { RefCell::new(BTreeMap::new()) };
}

/// Registers an active `SigoPaneSurfaceView` on the AppKit main thread for live-resize coordination.
pub(crate) fn register_surface(pane_id: &PaneId, view: Retained<SigoPaneSurfaceView>) {
    LIVE_SURFACES.with(|cell| {
        cell.borrow_mut().insert(pane_id.to_owned(), view);
    });
}

/// Unregisters `view` before its owning `PaneComponent` drops.
pub(crate) fn unregister_surface(pane_id: &PaneId, view: &Retained<SigoPaneSurfaceView>) {
    LIVE_SURFACES.with(|cell| {
        remove_own(&mut cell.borrow_mut(), pane_id, view);
    });
}

/// Removes `view` from a registry keyed by `pane_id`, and leaves a newer view of the same pane.
pub(crate) fn remove_own<T: Message>(
    registry: &mut BTreeMap<PaneId, Retained<T>>,
    pane_id: &PaneId,
    view: &Retained<T>,
) {
    if registry
        .get(pane_id)
        .is_some_and(|current| ptr::eq(Retained::as_ptr(current), Retained::as_ptr(view)))
    {
        registry.remove(pane_id);
    }
}

/// Performs a `CATransaction`-synchronized present on `surface` when `in_live_resize` is active.
///
/// Called from `SigoPaneSurfaceView::setFrameSize:` during live window resize.
pub(crate) fn present_for_live_resize(
    surface: &SigoPaneSurfaceView,
    shared: &PaneRenderShared,
    in_live_resize: bool,
) {
    if !in_live_resize {
        return;
    }
    let layer = surface.metal_layer();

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

    if let Some(layout) = shared.ports.layout() {
        layout.record_resize();
    }
}

/// Applies Rust-solved flat pane and divider rectangles directly to AppKit `NSView` frames and
/// synchronously presents all visible `sigo.pane` Metal layers inside one main-thread
/// `CATransaction`, with zero QuickJS commits per frame (ADR-0087 section 4, SIGO-1117).
pub(crate) fn apply_solved_geometry_for_live_resize(
    solved: &SolvedLayoutGeometry,
    stage_view: &NSView,
) {
    apply_solved_stage_geometry(solved, stage_view, true);
}

pub(crate) fn apply_solved_stage_geometry(
    solved: &SolvedLayoutGeometry,
    stage_view: &NSView,
    synchronize: bool,
) {
    let deadline = Instant::now() + LIVE_RESIZE_WAIT_BUDGET;
    let stage_ptr = ptr::from_ref(stage_view).addr();

    CATransaction::begin();
    CATransaction::setDisableActions(true);
    let mut pending = Vec::new();
    let mut moved = false;
    let mut layout = None;

    for pane_rect in &solved.panes {
        if !pane_rect.visible {
            continue;
        }
        let surface = LIVE_SURFACES.with(|cell| cell.borrow().get(&pane_rect.pane_id).cloned());
        if let Some(surface) = surface
            && !surface.isHiddenOrHasHiddenAncestor()
        {
            if layout.is_none() {
                layout = surface.ports().layout();
            }
            let target_frame = NSRect::new(
                NSPoint::new(pane_rect.rect.x, pane_rect.rect.y),
                NSSize::new(pane_rect.rect.width, pane_rect.rect.height),
            );
            if let Some(chain) = pane_slot_chain(&surface, stage_ptr)
                && let Some(slot) = chain.last()
            {
                let old_frame = slot.frame();
                if old_frame == target_frame {
                    continue;
                }
                moved = true;
                let layer = if synchronize && old_frame.size != target_frame.size {
                    Some(surface.metal_layer().clone())
                } else {
                    None
                };
                if let Some(layer) = &layer {
                    layer.setPresentsWithTransaction(true);
                }
                resize_pane_slot_chain(&chain, old_frame, target_frame);
                if let Some(layer) = layer {
                    pending.push(PendingPresent {
                        generation: surface.viewport_generation(),
                        surface,
                        layer,
                    });
                }
            }
        }
    }

    for div_rect in &solved.dividers {
        if let Some(slot) =
            crate::appkit::divider::live_divider_slot(&div_rect.split_id, div_rect.divider_index)
            // SAFETY: The slot is accessed on the AppKit main thread.
            && (unsafe { slot.superview() })
                .is_some_and(|parent| Retained::as_ptr(&parent) as usize == stage_ptr)
        {
            // `DividerStageSlot` gives the slot the same frame (Decision 0276).
            let (slop_x, slop_y) = match div_rect.axis {
                SplitAxis::Row => (DIVIDER_HIT_SLOP, 0.0),
                SplitAxis::Column => (0.0, DIVIDER_HIT_SLOP),
            };
            let frame = NSRect::new(
                NSPoint::new(div_rect.rect.x - slop_x, div_rect.rect.y - slop_y),
                NSSize::new(
                    div_rect.rect.width + 2.0 * slop_x,
                    div_rect.rect.height + 2.0 * slop_y,
                ),
            );
            if slot.frame() != frame {
                slot.setFrame(frame);
                moved = true;
            }
        }
    }

    // All resized surfaces can draw concurrently. Bound the wait for the whole transaction.
    while pending
        .iter()
        .any(|p| !p.surface.has_rendered_viewport(p.generation))
        && Instant::now() < deadline
    {
        std::thread::yield_now();
    }
    CATransaction::commit();

    for present in pending {
        present.layer.setPresentsWithTransaction(false);
    }

    if synchronize
        && moved
        && let Some(layout) = layout
    {
        layout.record_resize();
    }
}

/// Wakes the renderers once at release so they can resize their PTYs from actual viewport dimensions.
pub(crate) fn resume_grid_sync(solved: &SolvedLayoutGeometry, stage_view: &NSView) {
    let stage_ptr = ptr::from_ref(stage_view).addr();
    LIVE_SURFACES.with(|cell| {
        let surfaces = cell.borrow();
        for pane in solved.panes.iter().filter(|pane| pane.visible) {
            if let Some(surface) = surfaces.get(&pane.pane_id)
                && pane_slot_chain(surface, stage_ptr).is_some()
            {
                surface.request_viewport_frame();
            }
        }
    });
}

struct PendingPresent {
    surface: Retained<SigoPaneSurfaceView>,
    layer: Retained<CAMetalLayer>,
    generation: u64,
}

/// Collects the native view and its wrappers up to the flat pane slot.
pub(crate) fn pane_slot(pane_id: &PaneId, stage_view: &NSView) -> Option<Retained<NSView>> {
    let stage_ptr = ptr::from_ref(stage_view).addr();
    let surface = LIVE_SURFACES.with(|cell| cell.borrow().get(pane_id).cloned())?;
    pane_slot_chain(&surface, stage_ptr)?.pop()
}

fn pane_slot_chain(
    surface: &Retained<SigoPaneSurfaceView>,
    stage_ptr: usize,
) -> Option<Vec<Retained<NSView>>> {
    let surface_ns: Retained<NSView> = Retained::into_super(surface.clone());
    let mut chain = vec![surface_ns];
    for _ in 0..MAX_STAGE_ANCESTOR_HOPS {
        // SAFETY: Called on the AppKit main thread on a live `NSView` hierarchy.
        let parent = unsafe { chain.last()?.superview() }?;
        if Retained::as_ptr(&parent) as usize == stage_ptr {
            return Some(chain);
        }
        chain.push(parent);
    }
    None
}

fn resize_pane_slot_chain(
    chain: &[Retained<NSView>],
    old_slot_frame: NSRect,
    new_slot_frame: NSRect,
) {
    let Some(slot_view) = chain.last() else {
        return;
    };
    let dw = new_slot_frame.size.width - old_slot_frame.size.width;
    let dh = new_slot_frame.size.height - old_slot_frame.size.height;

    slot_view.setFrame(new_slot_frame);

    if dw.abs() < 0.01 && dh.abs() < 0.01 {
        return;
    }

    let chain_ptrs: HashSet<usize> = chain.iter().map(|v| Retained::as_ptr(v) as usize).collect();

    // Update intermediate wrappers from the slot's direct child down to `SigoPaneSurfaceView`,
    // plus full-width sibling chrome rows (e.g., `pane-chrome-header`).
    for pair in chain.windows(2).rev() {
        let [view, parent] = pair else {
            continue;
        };
        let f = view.frame();
        let next_w = (f.size.width + dw).max(1.0);
        let next_h = (f.size.height + dh).max(1.0);
        view.setFrame(NSRect::new(f.origin, NSSize::new(next_w, next_h)));

        let subviews = parent.subviews();
        for sub in &subviews {
            let sub_ptr = Retained::as_ptr(&sub) as usize;
            if chain_ptrs.contains(&sub_ptr) {
                continue;
            }
            let sf = sub.frame();
            if (sf.size.width - old_slot_frame.size.width).abs() <= 6.0 {
                let sw = (sf.size.width + dw).max(1.0);
                sub.setFrame(NSRect::new(sf.origin, NSSize::new(sw, sf.size.height)));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use nsh_platform_macos::objc2_foundation::NSObject;

    #[test]
    fn a_replaced_view_leaves_the_registry_entry_of_the_next_one() {
        let (replaced, current) = (NSObject::new(), NSObject::new());
        let mut registry = BTreeMap::from([(PaneId::from_static("p1"), current.clone())]);
        remove_own(&mut registry, &PaneId::from_static("p1"), &replaced);
        assert!(registry.contains_key("p1"));
        remove_own(&mut registry, &PaneId::from_static("p1"), &current);
        assert!(registry.is_empty());
    }
}
