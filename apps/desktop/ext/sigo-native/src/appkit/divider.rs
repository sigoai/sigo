//! Sigo-owned `sigo.divider` native AppKit split-divider drag handle (ADR-0087 section 4, Gate 8 & 9,
//! SIGO-1117).
//!
//! Handles pointer drag (`mouseDown:`, `mouseDragged:`, `mouseUp:`), double-click equalize, adjacent
//! pane hover suppression, and resize cursor rects directly in Rust on the AppKit main thread with
//! **zero QuickJS commits per frame**. Live geometry is solved in `sigo-layout-machine`, applied
//! directly to flat-stage `NSView` frames, and presented inside one main-thread `CATransaction`
//! (`presentsWithTransaction = YES`); layout persistence and PTY presize commit once on `mouseUp:`.

use sigo_types::id::SplitId;
use std::cell::RefCell;
use std::collections::BTreeMap;
use std::rc::Rc;
use std::sync::atomic::{AtomicBool, Ordering};

use dispatch2::DispatchQueue;
use nsh_core::JsonValue;
use nsh_platform_macos::objc2::rc::Retained;
use nsh_platform_macos::objc2::{
    AnyThread, DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send,
};
use nsh_platform_macos::objc2_app_kit::{
    NSApplication, NSCursor, NSEvent, NSTrackingArea, NSTrackingAreaOptions, NSView,
};
use nsh_platform_macos::objc2_foundation::{NSPoint, NSRect};
use nsh_platform_macos::{ComponentContext, Components, NativeComponent};

use sigo_layout_client::StageSize;

use crate::appkit::pane::resize_tx;
use crate::layout::NativeDividerDrag;

/// Registered NSH native component tag consumed by `nativeComponent("sigo.divider", ...)`.
pub(crate) const NAME: &str = "sigo.divider";

/// Global flag set while a native `sigo.divider` drag is active so adjacent `sigo.pane` views
/// suppress hover highlights and pointer cursor churn during drag (SIGO-1117).
static DIVIDER_DRAG_ACTIVE: AtomicBool = AtomicBool::new(false);

/// Returns `true` while a native `sigo.divider` drag is in progress.
#[must_use]
pub(crate) fn is_drag_active() -> bool {
    DIVIDER_DRAG_ACTIVE.load(Ordering::Acquire)
}

thread_local! {
    /// Main-thread registry of live `SigoDividerView` instances keyed by `(split_id, divider_index)`
    /// so `resize_tx::apply_solved_geometry_for_live_resize` can reposition dividers synchronously.
    static LIVE_DIVIDERS: RefCell<BTreeMap<(SplitId, usize), Retained<SigoDividerView>>> =
        const { RefCell::new(BTreeMap::new()) };
}

/// Looks up the NSH layout slot that hosts a live divider.
pub(crate) fn live_divider_slot(
    split_id: &SplitId,
    divider_index: usize,
) -> Option<Retained<NSView>> {
    LIVE_DIVIDERS.with(|cell| {
        cell.borrow()
            .get(&(split_id.to_owned(), divider_index))
            .and_then(|view| view.slot_view())
    })
}

/// The flat pane stage, found through any divider on it.
pub(crate) fn live_stage_view() -> Option<Retained<NSView>> {
    LIVE_DIVIDERS.with(|cell| cell.borrow().values().find_map(|view| view.stage_view()))
}

/// Hides dividers removed from the projected stage until NSH applies the same layout.
pub(crate) fn update_projected_dividers(
    stage: &NSView,
    geometry: &sigo_layout_client::SolvedLayoutGeometry,
) {
    LIVE_DIVIDERS.with(|cell| {
        for ((split_id, index), divider) in cell.borrow().iter() {
            let Some(slot) = divider.slot_view() else {
                continue;
            };
            // SAFETY: The registered divider and its parent are accessed on the AppKit main thread.
            if (unsafe { slot.superview() })
                .is_some_and(|parent| std::ptr::eq(&raw const *parent, stage))
            {
                slot.setHidden(geometry.divider(split_id, *index).is_none());
            }
        }
    });
}

fn register_divider(split_id: &SplitId, divider_index: usize, view: Retained<SigoDividerView>) {
    LIVE_DIVIDERS.with(|cell| {
        cell.borrow_mut()
            .insert((split_id.to_owned(), divider_index), view);
    });
}

fn unregister_divider(split_id: &SplitId, divider_index: usize) {
    LIVE_DIVIDERS.with(|cell| {
        cell.borrow_mut()
            .remove(&(split_id.to_owned(), divider_index));
    });
}

#[derive(Default)]
struct DividerDragState {
    split_id: Option<SplitId>,
    vertical_split: bool,
    divider_index: usize,
    start_point: NSPoint,
    cursor_released_at: Option<NSPoint>,
    drag: Option<NativeDividerDrag>,
}

pub(crate) struct DividerIvars {
    state: RefCell<DividerDragState>,
    _context: ComponentContext,
}

define_class!(
    #[unsafe(super(NSView))]
    #[thread_kind = MainThreadOnly]
    #[name = "SigoDesktopSplitDividerView"]
    #[ivars = DividerIvars]
    pub(crate) struct SigoDividerView;

    impl SigoDividerView {
        #[unsafe(method(isFlipped))]
        fn is_flipped(&self) -> bool {
            true
        }

        #[unsafe(method(acceptsFirstMouse:))]
        fn accepts_first_mouse(&self, _event: Option<&NSEvent>) -> bool {
            true
        }

        #[unsafe(method(resetCursorRects))]
        fn reset_cursor_rects(&self) {
            if self.ivars().state.borrow().cursor_released_at.is_none() {
                self.addCursorRect_cursor(self.bounds(), &self.resize_cursor());
            }
        }

        #[unsafe(method(mouseEntered:))]
        fn mouse_entered(&self, _event: &NSEvent) {
            self.update_hover_cursor();
        }

        #[unsafe(method(mouseMoved:))]
        fn mouse_moved(&self, _event: &NSEvent) {
            self.update_hover_cursor();
        }

        #[unsafe(method(cursorUpdate:))]
        fn cursor_update(&self, _event: &NSEvent) {
            self.update_hover_cursor();
        }

        #[unsafe(method(mouseExited:))]
        fn mouse_exited(&self, _event: &NSEvent) {
            let mut state = self.ivars().state.borrow_mut();
            if state.drag.is_some() || state.cursor_released_at == Some(NSEvent::mouseLocation()) {
                return;
            }
            let was_released = state.cursor_released_at.take().is_some();
            drop(state);
            if was_released && let Some(window) = self.window() {
                window.invalidateCursorRectsForView(self);
            }
            if NSCursor::currentCursor() == self.resize_cursor() {
                NSCursor::arrowCursor().set();
            }
        }

        #[unsafe(method(mouseDown:))]
        fn mouse_down(&self, event: &NSEvent) {
            let Some(split_id) = self.ivars().state.borrow().split_id.clone() else { return };
            if is_drag_active() {
                return;
            }

            // Double-click equalizes all children of this split container (SIGO-1117).
            if event.clickCount() >= 2 {
                if let Ok((spawner, layout)) = crate::layout_handles() {
                    layout.handle_native_divider_double_click(split_id, &spawner);
                }
                return;
            }

            let Some(stage) = self.stage_view() else {
                return;
            };
            let stage_size = stage.bounds().size;
            let divider_index = self.ivars().state.borrow().divider_index;
            let Ok((_, layout)) = crate::layout_handles() else {
                return;
            };
            let Some(drag) = layout.begin_native_divider_drag(
                &split_id,
                divider_index,
                StageSize::new(stage_size.width, stage_size.height),
            ) else {
                return;
            };

            let mut state = self.ivars().state.borrow_mut();
            state.start_point = event.locationInWindow();
            state.drag = Some(drag);
            state.cursor_released_at = None;
            drop(state);
            self.resize_cursor().set();
            DIVIDER_DRAG_ACTIVE.store(true, Ordering::Release);
        }

        #[unsafe(method(mouseDragged:))]
        fn mouse_dragged(&self, event: &NSEvent) {
            self.apply_pointer_position(event.locationInWindow());
        }

        #[unsafe(method(mouseUp:))]
        fn mouse_up(&self, event: &NSEvent) {
            self.apply_pointer_position(event.locationInWindow());
            let (drag, split_id, index) = {
                let mut state = self.ivars().state.borrow_mut();
                (state.drag.take(), state.split_id.clone(), state.divider_index)
            };
            self.release_resize_cursor(event.locationInWindow());
            let Some(drag) = drag else {
                return;
            };

            let Ok((spawner, layout)) = crate::layout_handles() else {
                DIVIDER_DRAG_ACTIVE.store(false, Ordering::Release);
                return;
            };

            spawner.spawn_tracked(async move {
                layout.finish_native_divider_drag(&drag).await;
                DispatchQueue::main().exec_async(move || {
                    DIVIDER_DRAG_ACTIVE.store(false, Ordering::Release);
                    if let Some(solved) = layout.settled_divider_geometry(&drag)
                        && let Some(split) = split_id.as_ref()
                        && let Some(slot) = live_divider_slot(split, index)
                        // SAFETY: This callback runs on the AppKit main queue.
                        && let Some(stage) = (unsafe { slot.superview() })
                    {
                        resize_tx::apply_solved_geometry_for_live_resize(&solved, &stage);
                        resize_tx::resume_grid_sync(&solved, &stage);
                    }
                });
            });
        }
    }
);

impl SigoDividerView {
    fn resize_cursor(&self) -> Retained<NSCursor> {
        // The newer directional cursor APIs require macOS 15.
        #[expect(
            deprecated,
            reason = "macOS 14 target predates the replacement cursor APIs"
        )]
        if self.ivars().state.borrow().vertical_split {
            NSCursor::resizeUpDownCursor()
        } else {
            NSCursor::resizeLeftRightCursor()
        }
    }

    fn update_hover_cursor(&self) {
        if self.ivars().state.borrow().cursor_released_at.is_none() {
            self.resize_cursor().set();
        }
    }

    fn release_resize_cursor(&self, point_in_window: NSPoint) {
        let location = NSEvent::mouseLocation();
        let point = self.convertPoint_fromView(point_in_window, None);
        self.ivars().state.borrow_mut().cursor_released_at =
            self.mouse_inRect(point, self.bounds()).then_some(location);
        self.discardCursorRects();
        NSCursor::arrowCursor().set();

        if let Some(window) = self.window() {
            window.invalidateCursorRectsForView(self);
            let window_number = window.windowNumber();
            // Reassert the arrow after AppKit unwinds mouse tracking. A new
            // gesture or a move to a different view owns its own cursor.
            DispatchQueue::main().exec_async(move || {
                if NSEvent::mouseLocation() == location
                    && NSEvent::pressedMouseButtons() & 1 == 0
                    && MainThreadMarker::new().is_some_and(|mtm| {
                        NSApplication::sharedApplication(mtm)
                            .keyWindow()
                            .is_some_and(|key| key.windowNumber() == window_number)
                    })
                {
                    NSCursor::arrowCursor().set();
                }
            });
        }
    }

    fn apply_pointer_position(&self, point: NSPoint) {
        let Some(stage) = self.stage_view() else {
            return;
        };
        let solved = {
            let mut state = self.ivars().state.borrow_mut();
            let delta = if state.vertical_split {
                state.start_point.y - point.y
            } else {
                point.x - state.start_point.x
            };
            let Some(drag) = state.drag.as_mut() else {
                return;
            };
            drag.update(delta)
        };
        resize_tx::apply_solved_geometry_for_live_resize(&solved, &stage);
    }

    fn slot_view(&self) -> Option<Retained<NSView>> {
        // SAFETY: The view is main-thread-only.
        unsafe { self.superview() }
    }

    fn stage_view(&self) -> Option<Retained<NSView>> {
        // NSH fills the divider's own layout slot with this native view. The flat
        // stage is the parent of that slot, alongside the pane slots.
        let slot = self.slot_view()?;
        // SAFETY: The slot is accessed on the AppKit main thread.
        unsafe { slot.superview() }
    }

    fn new(mtm: MainThreadMarker, context: ComponentContext) -> Retained<Self> {
        let this = Self::alloc(mtm).set_ivars(DividerIvars {
            state: RefCell::new(DividerDragState::default()),
            _context: context,
        });
        // SAFETY: Invokes `NSView`'s designated initializer `init`.
        let this: Retained<Self> = unsafe { msg_send![super(this), init] };
        this.setWantsLayer(true);
        let options = NSTrackingAreaOptions::MouseEnteredAndExited
            | NSTrackingAreaOptions::MouseMoved
            | NSTrackingAreaOptions::CursorUpdate
            | NSTrackingAreaOptions::ActiveInKeyWindow
            | NSTrackingAreaOptions::InVisibleRect;
        // SAFETY: The view owns the tracking area and implements its pointer callbacks.
        let tracking = unsafe {
            NSTrackingArea::initWithRect_options_owner_userInfo(
                NSTrackingArea::alloc(),
                NSRect::ZERO,
                options,
                Some(&this),
                None,
            )
        };
        this.addTrackingArea(&tracking);
        this
    }
}

struct DividerComponent {
    view: Retained<SigoDividerView>,
}

impl Drop for DividerComponent {
    fn drop(&mut self) {
        let (split_id, divider_index, was_dragging) = {
            let mut st = self.view.ivars().state.borrow_mut();
            let was = st.drag.take().is_some();
            (st.split_id.clone(), st.divider_index, was)
        };
        if was_dragging {
            DIVIDER_DRAG_ACTIVE.store(false, Ordering::Release);
        }
        if let Some(split) = split_id.as_ref() {
            unregister_divider(split, divider_index);
        }
    }
}

impl NativeComponent for DividerComponent {
    fn view(&self) -> Retained<NSView> {
        Retained::into_super(self.view.clone())
    }

    fn set_prop(&mut self, name: &str, value: Option<&JsonValue>) {
        let (prev_split, prev_idx, next_split, next_idx) = {
            let mut st = self.view.ivars().state.borrow_mut();
            let prev_split = st.split_id.clone();
            let prev_idx = st.divider_index;
            match name {
                "splitId" => {
                    st.split_id = value
                        .and_then(JsonValue::as_str)
                        .and_then(|v| v.parse().ok());
                }
                "axis" => {
                    st.vertical_split = value.and_then(JsonValue::as_str) == Some("column");
                }
                "dividerIndex" => {
                    st.divider_index = value
                        .and_then(JsonValue::as_u64)
                        .and_then(|index| usize::try_from(index).ok())
                        .unwrap_or(0);
                }
                _ => {}
            }
            (prev_split, prev_idx, st.split_id.clone(), st.divider_index)
        };
        if prev_split != next_split || prev_idx != next_idx {
            if let Some(split) = prev_split.as_ref() {
                unregister_divider(split, prev_idx);
            }
            if let Some(split) = next_split.as_ref() {
                register_divider(split, next_idx, self.view.clone());
            }
        }
    }
}

/// Registers the Sigo-owned `sigo.divider` native component with NSH's macOS backend.
pub(crate) fn register(components: &Components) {
    components.register(
        NAME,
        Rc::new(|cx: ComponentContext| -> Box<dyn NativeComponent> {
            let mtm = crate::appkit::require_main_thread();
            Box::new(DividerComponent {
                view: SigoDividerView::new(mtm, cx),
            })
        }),
    );
}
