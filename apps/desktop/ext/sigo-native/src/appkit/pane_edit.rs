//! Presents the first frame of a local pane edit without waiting for NSH or core.

use sigo_types::id::PaneId;
use std::cell::{Cell, RefCell};
use std::rc::Rc;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use dispatch2::DispatchQueue;
use nsh_core::JsonValue;
use nsh_platform_macos::objc2::rc::Retained;
use nsh_platform_macos::objc2_app_kit::{NSColor, NSTextField, NSView};
use nsh_platform_macos::objc2_foundation::{NSRect, NSString};
use nsh_platform_macos::{Components, NativeComponent};
use objc2_quartz_core::CATransaction;
use sigo_layout_client::{SolvedLayoutGeometry, StageRect};

use super::pane::resize_tx::{apply_solved_stage_geometry, pane_slot};

thread_local! {
    static MARKERS: RefCell<Vec<Rc<StageMarker>>> = const { RefCell::new(Vec::new()) };
    static HANDOFF: RefCell<StageHandoff> = const { RefCell::new(StageHandoff {
        frame: 0,
        owner: None,
        overlays: Vec::new(),
        hidden: Vec::new(),
    }) };
}

struct StageHandoff {
    frame: u64,
    owner: Option<Rc<StageMarker>>,
    overlays: Vec<Retained<NSView>>,
    hidden: Vec<(PaneId, Retained<NSView>)>,
}

impl StageHandoff {
    fn is_owned_by(&self, marker: &Rc<StageMarker>) -> bool {
        self.owner
            .as_ref()
            .is_some_and(|owner| Rc::ptr_eq(owner, marker))
    }

    fn clear_overlays(&mut self) {
        for overlay in self.overlays.drain(..) {
            overlay.removeFromSuperview();
        }
    }

    fn restore_visible(&mut self, visible: impl Fn(&PaneId) -> bool) {
        self.hidden.retain(|(id, view)| {
            if visible(id) {
                view.setHidden(false);
                return false;
            }
            // Once detached, the retained slot cannot obscure a pane in this stage.
            // SAFETY: The slot hierarchy is accessed only on the AppKit main queue.
            unsafe { view.superview().is_some() }
        });
    }
}

pub(crate) fn present(
    geometry: SolvedLayoutGeometry,
    waiting_pane_ids: Vec<PaneId>,
    closing_pane_ids: Vec<PaneId>,
    frame: u64,
    active: Arc<AtomicBool>,
) {
    DispatchQueue::main().exec_async(move || {
        if !active.load(Ordering::Acquire) {
            return;
        }
        let stage = MARKERS.with(|markers| {
            markers.borrow().iter().rev().find_map(|marker| {
                // NSH embeds native views in a layout slot. The slot and its stage parent are
                // accessed only on the AppKit main queue.
                // SAFETY: `superview` is read on the main queue (see above).
                let slot = unsafe { marker.view.superview() }?;
                // SAFETY: `superview` is read on the main queue (see above).
                let stage = unsafe { slot.superview() }?;
                (stage.window().is_some() && !stage.isHiddenOrHasHiddenAncestor())
                    .then(|| (stage, Rc::clone(marker)))
            })
        });
        let Some((stage, marker)) = stage else {
            return;
        };
        if marker.frame.get() >= frame
            || HANDOFF.with(|handoff| {
                let handoff = handoff.borrow();
                handoff.is_owned_by(&marker) && handoff.frame >= frame
            })
        {
            return;
        }
        CATransaction::begin();
        CATransaction::setDisableActions(true);
        HANDOFF.with(|handoff| {
            let mut handoff = handoff.borrow_mut();
            if !handoff.is_owned_by(&marker) {
                handoff.restore_visible(|_| true);
            }
            handoff.frame = frame;
            handoff.owner = Some(marker);
            handoff.clear_overlays();
            handoff.restore_visible(|id| {
                geometry
                    .panes
                    .iter()
                    .any(|pane| &pane.pane_id == id && pane.visible)
            });
            for id in closing_pane_ids {
                if let Some(view) = pane_slot(&id, &stage)
                    && !view.isHidden()
                {
                    view.setHidden(true);
                    handoff.hidden.push((id, view));
                }
            }
            super::divider::update_projected_dividers(&stage, &geometry);
            apply_solved_stage_geometry(&geometry, &stage, false);
            for divider in &geometry.dividers {
                if super::divider::live_divider_slot(&divider.split_id, divider.divider_index)
                    .is_some()
                {
                    continue;
                }
                let mtm = super::require_main_thread();
                let line = NSView::initWithFrame(mtm.alloc(), native_rect(divider.rect));
                line.setWantsLayer(true);
                if let Some(layer) = line.layer() {
                    layer.setBackgroundColor(Some(&NSColor::separatorColor().CGColor()));
                }
                stage.addSubview(&line);
                handoff.overlays.push(line);
            }

            for pane in geometry
                .panes
                .iter()
                .filter(|pane| pane.visible && waiting_pane_ids.contains(&pane.pane_id))
            {
                let mtm = super::require_main_thread();
                let placeholder = NSView::initWithFrame(mtm.alloc(), native_rect(pane.rect));
                placeholder.setWantsLayer(true);
                if let Some(layer) = placeholder.layer() {
                    layer.setBackgroundColor(Some(&NSColor::windowBackgroundColor().CGColor()));
                }
                let label = NSTextField::labelWithString(
                    &NSString::from_str("Waiting for terminal..."),
                    mtm,
                );
                let mut frame = label.frame();
                frame.origin.x = (pane.rect.width - frame.size.width) * 0.5;
                frame.origin.y = (pane.rect.height - frame.size.height) * 0.5;
                label.setFrame(frame);
                placeholder.addSubview(&label);
                stage.addSubview(&placeholder);
                handoff.overlays.push(placeholder);
            }
        });
        CATransaction::commit();
    });
}

fn native_rect(rect: StageRect) -> NSRect {
    NSRect::new(
        nsh_platform_macos::objc2_foundation::NSPoint::new(rect.x, rect.y),
        nsh_platform_macos::objc2_foundation::NSSize::new(rect.width, rect.height),
    )
}

struct StageMarker {
    view: Retained<NSView>,
    frame: Cell<u64>,
}

struct MarkerComponent(Rc<StageMarker>);

impl NativeComponent for MarkerComponent {
    fn view(&self) -> Retained<NSView> {
        self.0.view.clone()
    }

    fn set_prop(&mut self, name: &str, value: Option<&JsonValue>) {
        let Some(acknowledgement) = value.filter(|_| name == "frame") else {
            return;
        };
        let Some(frame) = acknowledgement.get("revision").and_then(JsonValue::as_u64) else {
            return;
        };
        let Some(visible) = acknowledgement
            .get("visiblePaneIds")
            .and_then(JsonValue::as_array)
        else {
            return;
        };
        if frame < self.0.frame.get() {
            return;
        }
        self.0.frame.set(frame);
        HANDOFF.with(|handoff| {
            let mut handoff = handoff.borrow_mut();
            if frame >= handoff.frame && handoff.is_owned_by(&self.0) {
                // NSH can commit a rejection before the corrective native frame runs.
                handoff.clear_overlays();
                handoff.restore_visible(|pane_id| {
                    visible
                        .iter()
                        .any(|id| id.as_str() == Some(pane_id.as_str()))
                });
            }
        });
    }
}

impl Drop for MarkerComponent {
    fn drop(&mut self) {
        MARKERS.with(|markers| {
            markers
                .borrow_mut()
                .retain(|marker| !Rc::ptr_eq(marker, &self.0));
        });
        HANDOFF.with(|handoff| {
            let mut handoff = handoff.borrow_mut();
            if handoff.is_owned_by(&self.0) {
                handoff.owner = None;
                handoff.clear_overlays();
                handoff.restore_visible(|_| true);
            }
        });
    }
}

pub(crate) fn register(components: &Components) {
    components.register(
        "sigo.stage-marker",
        Rc::new(|_context| {
            let mtm = super::require_main_thread();
            let marker = Rc::new(StageMarker {
                view: NSView::initWithFrame(mtm.alloc(), NSRect::ZERO),
                frame: Cell::new(0),
            });
            MARKERS.with(|markers| markers.borrow_mut().push(Rc::clone(&marker)));
            Box::new(MarkerComponent(marker))
        }),
    );
}
