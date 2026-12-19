//! Sigo-owned `sigo.divider` native AppKit split-divider drag handle (ADR-0087 section 4, Gate 8 & 9,
//! SIGO-1117).
//!
//! Handles pointer drag (`mouseDown:`, `mouseDragged:`, `mouseUp:`), double-click equalize, adjacent
//! pane hover suppression, and resize cursor rects directly in Rust on the AppKit main thread with
//! **zero QuickJS commits per frame**. Live geometry is solved in `sigo-layout-machine`, applied
//! directly to flat-stage `NSView` frames, and presented inside one main-thread `CATransaction`
//! (`presentsWithTransaction = YES`); layout persistence and PTY presize commit once on `mouseUp:`.

use std::cell::RefCell;
use std::collections::BTreeMap;
use std::rc::Rc;
use std::sync::atomic::{AtomicBool, Ordering};

use nsh_core::JsonValue;
use nsh_platform_macos::objc2::rc::Retained;
use nsh_platform_macos::objc2::{
    DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send,
};
use nsh_platform_macos::objc2_app_kit::{NSCursor, NSEvent, NSView};
use nsh_platform_macos::objc2_foundation::NSPoint;
use nsh_platform_macos::{ComponentContext, Components, NativeComponent};

use crate::appkit::pane::resize_tx;

/// Registered NSH native component tag consumed by `nativeComponent("sigo.divider", ...)`.
pub const NAME: &str = "sigo.divider";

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
    static LIVE_DIVIDERS: RefCell<BTreeMap<(String, usize), Retained<SigoDividerView>>> =
        const { RefCell::new(BTreeMap::new()) };
}

/// Looks up a live `SigoDividerView` on the AppKit main thread by `(split_id, divider_index)`.
pub(crate) fn live_divider_view(split_id: &str, divider_index: usize) -> Option<Retained<NSView>> {
    LIVE_DIVIDERS.with(|cell| {
        cell.borrow()
            .get(&(split_id.to_owned(), divider_index))
            .map(|v| Retained::into_super(v.clone()))
    })
}

fn register_divider(split_id: &str, divider_index: usize, view: Retained<SigoDividerView>) {
    if split_id.is_empty() {
        return;
    }
    LIVE_DIVIDERS.with(|cell| {
        cell.borrow_mut()
            .insert((split_id.to_owned(), divider_index), view);
    });
}

fn unregister_divider(split_id: &str, divider_index: usize) {
    if split_id.is_empty() {
        return;
    }
    LIVE_DIVIDERS.with(|cell| {
        cell.borrow_mut()
            .remove(&(split_id.to_owned(), divider_index));
    });
}

#[derive(Default)]
struct DividerDragState {
    split_id: String,
    vertical_split: bool,
    divider_index: usize,
    dragging: bool,
    start_point: NSPoint,
    container_extent: f64,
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
            let vertical = self.ivars().state.borrow().vertical_split;
            // macOS 14 deployment target (nsh.json LSMinimumSystemVersion = 14.0) precedes
            // macOS 15's `rowResizeCursorInDirections:` / `columnResizeCursorInDirections:`.
            #[allow(deprecated)]
            let cursor = if vertical {
                NSCursor::resizeUpDownCursor()
            } else {
                NSCursor::resizeLeftRightCursor()
            };
            self.addCursorRect_cursor(self.bounds(), &cursor);
        }

        #[unsafe(method(mouseDown:))]
        fn mouse_down(&self, event: &NSEvent) {
            let split_id = self.ivars().state.borrow().split_id.clone();
            if split_id.is_empty() {
                return;
            }

            // Double-click equalizes all children of this split container (SIGO-1117).
            if event.clickCount() >= 2 {
                if let Ok((spawner, layout)) = crate::layout_handles() {
                    layout.handle_native_divider_double_click(split_id, &spawner);
                }
                return;
            }

            let point = event.locationInWindow();
            // SAFETY: Called on the AppKit main thread inside `mouseDown:` on a live `NSView`.
            let parent = unsafe { self.superview() };
            let (stage_w, stage_h, fallback_extent) = parent
                .as_ref()
                .map(|parent| {
                    let b = parent.bounds();
                    let w = b.size.width.max(1.0);
                    let h = b.size.height.max(1.0);
                    let ext = if self.ivars().state.borrow().vertical_split {
                        h
                    } else {
                        w
                    };
                    (w, h, ext)
                })
                .unwrap_or((1120.0, 740.0, 600.0));

            let divider_index = self.ivars().state.borrow().divider_index;
            let solved_extent = crate::layout_handles()
                .ok()
                .and_then(|(_, layout)| {
                    layout.handle_native_divider_drag_start(
                        &split_id,
                        divider_index,
                        stage_w,
                        stage_h,
                    )
                })
                .unwrap_or(fallback_extent);

            {
                let mut st = self.ivars().state.borrow_mut();
                st.dragging = true;
                st.start_point = point;
                st.container_extent = solved_extent.max(1.0);
            }
            DIVIDER_DRAG_ACTIVE.store(true, Ordering::Release);
        }

        #[unsafe(method(mouseDragged:))]
        fn mouse_dragged(&self, event: &NSEvent) {
            let point = event.locationInWindow();
            let delta_fraction = {
                let st = self.ivars().state.borrow();
                if !st.dragging || st.container_extent <= 0.0 {
                    return;
                }
                let delta_px = if st.vertical_split {
                    // Window coordinates increase upward in AppKit; invert for flipped top-down splits.
                    st.start_point.y - point.y
                } else {
                    point.x - st.start_point.x
                };
                delta_px / st.container_extent
            };

            if let Ok((_, layout)) = crate::layout_handles()
                && let Some(solved) = layout.handle_native_divider_drag_update(delta_fraction)
            {
                // SAFETY: Called on the AppKit main thread on a live `NSView`.
                let stage_view = unsafe { self.superview() };
                resize_tx::apply_solved_geometry_for_live_resize(&solved, stage_view.as_deref());
            }
        }

        #[unsafe(method(mouseUp:))]
        fn mouse_up(&self, _event: &NSEvent) {
            let was_dragging = {
                let mut st = self.ivars().state.borrow_mut();
                let was = st.dragging;
                st.dragging = false;
                was
            };
            if !was_dragging {
                return;
            }
            DIVIDER_DRAG_ACTIVE.store(false, Ordering::Release);

            if let Ok((spawner, layout)) = crate::layout_handles() {
                layout.handle_native_divider_drag_end(&spawner);
            }
        }
    }
);

impl SigoDividerView {
    fn new(mtm: MainThreadMarker, context: ComponentContext) -> Retained<Self> {
        let this = Self::alloc(mtm).set_ivars(DividerIvars {
            state: RefCell::new(DividerDragState::default()),
            _context: context,
        });
        // SAFETY: Invokes `NSView`'s designated initializer `init`.
        let this: Retained<Self> = unsafe { msg_send![super(this), init] };
        this.setWantsLayer(true);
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
            let was = st.dragging;
            st.dragging = false;
            (st.split_id.clone(), st.divider_index, was)
        };
        if was_dragging {
            DIVIDER_DRAG_ACTIVE.store(false, Ordering::Release);
        }
        unregister_divider(&split_id, divider_index);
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
                    st.split_id = value.and_then(JsonValue::as_str).unwrap_or("").to_owned();
                }
                "axis" => {
                    st.vertical_split = value.and_then(JsonValue::as_str) == Some("column");
                }
                "dividerIndex" => {
                    st.divider_index = value.and_then(JsonValue::as_u64).unwrap_or(0) as usize;
                }
                _ => {}
            }
            (prev_split, prev_idx, st.split_id.clone(), st.divider_index)
        };
        if prev_split != next_split || prev_idx != next_idx {
            unregister_divider(&prev_split, prev_idx);
            register_divider(&next_split, next_idx, self.view.clone());
        }
    }
}

/// Registers the Sigo-owned `sigo.divider` native component with NSH's macOS backend.
pub fn register(components: &Components) {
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
