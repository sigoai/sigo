//! Sigo-owned `sigo.divider` native AppKit split-divider drag handle (ADR-0087 section 4, Gate 8 & 9).
//!
//! Handles pointer drag (`mouseDown:`, `mouseDragged:`, `mouseUp:`) and resize cursor rects
//! directly in Rust on the AppKit main thread without passing continuous per-frame drag events
//! through QuickJS. Live geometry updates present affected `sigo.pane` Metal layers inside
//! `CATransaction` (`presentsWithTransaction = YES`), and layout persistence commits once on release.

use std::cell::RefCell;
use std::rc::Rc;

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
    context: ComponentContext,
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
            let point = event.locationInWindow();
            // SAFETY: Called on the AppKit main thread inside `mouseDown:` on a live `NSView`.
            let parent = unsafe { self.superview() };
            let extent = parent
                .map(|parent| {
                    let b = parent.bounds();
                    if self.ivars().state.borrow().vertical_split {
                        b.size.height.max(1.0)
                    } else {
                        b.size.width.max(1.0)
                    }
                })
                .unwrap_or(600.0);

            let (split_id, divider_index) = {
                let mut st = self.ivars().state.borrow_mut();
                st.dragging = true;
                st.start_point = point;
                st.container_extent = extent;
                (st.split_id.clone(), st.divider_index)
            };

            if !split_id.is_empty()
                && let Ok((_, layout)) = crate::layout_handles()
            {
                let _ = layout.handle_native_divider_drag_start(&split_id, divider_index);
            }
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

            if let Ok((_, layout)) = crate::layout_handles() {
                layout.handle_native_divider_drag_update(delta_fraction);
                resize_tx::present_all_for_live_resize();
            }
        }

        #[unsafe(method(mouseUp:))]
        fn mouse_up(&self, _event: &NSEvent) {
            let split_id = {
                let mut st = self.ivars().state.borrow_mut();
                if !st.dragging {
                    return;
                }
                st.dragging = false;
                st.split_id.clone()
            };

            if let Ok((rt_handle, layout)) = crate::layout_handles() {
                layout.handle_native_divider_drag_end(&rt_handle);
            }
            self.ivars()
                .context
                .emit("dragEnd", serde_json::json!({ "splitId": split_id }));
        }
    }
);

impl SigoDividerView {
    fn new(mtm: MainThreadMarker, context: ComponentContext) -> Retained<Self> {
        let this = Self::alloc(mtm).set_ivars(DividerIvars {
            state: RefCell::new(DividerDragState::default()),
            context,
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

impl NativeComponent for DividerComponent {
    fn view(&self) -> Retained<NSView> {
        Retained::into_super(self.view.clone())
    }

    fn set_prop(&mut self, name: &str, value: Option<&JsonValue>) {
        let mut st = self.view.ivars().state.borrow_mut();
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
    }
}

/// Registers the Sigo-owned `sigo.divider` native component with NSH's macOS backend.
pub fn register(components: &Components) {
    components.register(
        NAME,
        Rc::new(|cx: ComponentContext| -> Box<dyn NativeComponent> {
            let mtm = match MainThreadMarker::new() {
                Some(marker) => marker,
                None => {
                    // SAFETY: NSH invokes `NativeComponent` factories strictly on the AppKit main thread.
                    unsafe { MainThreadMarker::new_unchecked() }
                }
            };
            Box::new(DividerComponent {
                view: SigoDividerView::new(mtm, cx),
            })
        }),
    );
}
