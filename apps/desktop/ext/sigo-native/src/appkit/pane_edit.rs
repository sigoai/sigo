//! Presents the first frame of a local pane edit without waiting for NSH or core.

use std::cell::RefCell;
use std::rc::Rc;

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
    static MARKERS: RefCell<Vec<Retained<NSView>>> = const { RefCell::new(Vec::new()) };
    static HANDOFF: RefCell<StageHandoff> = const { RefCell::new(StageHandoff {
        overlays: Vec::new(),
        hidden: None,
    }) };
}

struct StageHandoff {
    overlays: Vec<Retained<NSView>>,
    hidden: Option<(String, Retained<NSView>)>,
}

impl StageHandoff {
    fn clear_overlays(&mut self) {
        for overlay in self.overlays.drain(..) {
            overlay.removeFromSuperview();
        }
    }
}

pub(crate) fn present(
    geometry: SolvedLayoutGeometry,
    waiting_pane_ids: Vec<String>,
    closing_pane_id: Option<String>,
) {
    DispatchQueue::main().exec_async(move || {
        let stage = MARKERS.with(|markers| {
            markers.borrow().iter().rev().find_map(|marker| {
                // SAFETY: NSH embeds native views in a layout slot. The slot and its stage
                // parent are accessed only on the AppKit main queue.
                let stage = unsafe { marker.superview()?.superview() }?;
                (stage.window().is_some() && !stage.isHiddenOrHasHiddenAncestor()).then_some(stage)
            })
        });
        let Some(stage) = stage else { return };
        CATransaction::begin();
        CATransaction::setDisableActions(true);
        HANDOFF.with(|handoff| {
            let mut handoff = handoff.borrow_mut();
            handoff.clear_overlays();
            if let Some((id, hidden)) = handoff.hidden.take()
                && geometry
                    .panes
                    .iter()
                    .any(|pane| pane.pane_id == id && pane.visible)
            {
                hidden.setHidden(false);
            }
            if let Some(id) = closing_pane_id
                && let Some(view) = pane_slot(&id, &stage)
            {
                view.setHidden(true);
                handoff.hidden = Some((id, view));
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

struct StageMarker(Retained<NSView>);

impl NativeComponent for StageMarker {
    fn view(&self) -> Retained<NSView> {
        self.0.clone()
    }

    fn set_prop(&mut self, name: &str, _value: Option<&JsonValue>) {
        if name == "revision" {
            HANDOFF.with(|handoff| handoff.borrow_mut().clear_overlays());
        }
    }
}

impl Drop for StageMarker {
    fn drop(&mut self) {
        MARKERS.with(|markers| {
            markers
                .borrow_mut()
                .retain(|view| !std::ptr::eq(&**view, &*self.0))
        });
        HANDOFF.with(|handoff| {
            let mut handoff = handoff.borrow_mut();
            handoff.clear_overlays();
            if let Some((_, hidden)) = handoff.hidden.take() {
                hidden.setHidden(false);
            }
        });
    }
}

pub(crate) fn register(components: &Components) {
    components.register(
        "sigo.stage-marker",
        Rc::new(|_context| {
            let mtm = super::require_main_thread();
            let marker = NSView::initWithFrame(mtm.alloc(), NSRect::ZERO);
            MARKERS.with(|markers| markers.borrow_mut().push(marker.clone()));
            Box::new(StageMarker(marker))
        }),
    );
}
