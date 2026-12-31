//! `SigoPaneInputView`: child `NSView` inside each `sigo.pane` for native pointer/wheel/selection/
//! link handling, `NSDraggingDestination` file drop, and
//! `NSAccessibility` directly in Rust (ADR-0087 section 4, SIGO-1068).
//!
//! Its sibling `SigoPaneImeView` (`ime.rs`) is the window's first responder and owns every key and
//! the Edit menu's Copy and Paste.

use std::cell::{Cell, RefCell};
use std::ptr::NonNull;
use std::sync::Arc;

use block2::RcBlock;
use dispatch2::DispatchQueue;
use nsh_platform_macos::objc2::rc::{Retained, Weak};
use nsh_platform_macos::objc2::runtime::AnyObject;
use nsh_platform_macos::objc2::{
    DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send,
};
use nsh_platform_macos::objc2_app_kit::{NSEvent, NSEventMask, NSTrackingAreaOptions, NSView};
use nsh_platform_macos::objc2_foundation::{NSPoint, NSRange, NSString};
use sigo_terminal_client::{
    DetectedLink, KeyMods, KeyboardAccessMode, LinkPointer, LinkTarget, MouseButton, TerminalPane,
    opens_links,
};

use crate::appkit::pane::accessibility;
use crate::appkit::pane::drag_drop::{
    NS_DRAG_OPERATION_COPY, NS_DRAG_OPERATION_NONE, dropped_paths_from_dragging_info,
    register_file_drag_types,
};
use crate::appkit::pane::layer::SigoPaneSurfaceView;
use crate::appkit::pane::pointer::{
    CellMetricsCss, PressOutcome, handle_mouse_down, handle_mouse_dragged, handle_mouse_moved,
    handle_mouse_up, handle_scroll_wheel, mods_from_flags, right_press_for,
    set_pointing_hand_cursor, window_point,
};
use crate::appkit::pane::render_thread::PaneRenderShared;

pub(crate) struct InputIvars {
    pane: RefCell<Option<Arc<TerminalPane>>>,
    shared: Arc<PaneRenderShared>,
    links: RefCell<LinkPointer>,
    /// Where the pointer is in the window, while it is over the pane, and the keys held there.
    pointer: Cell<Option<(NSPoint, KeyMods)>>,
    /// Hears Command go down and up while the pointer rests over this pane.
    modifiers: RefCell<Option<ModifierMonitor>>,
}

/// A local event monitor that ends with this value.
struct ModifierMonitor(Retained<AnyObject>);

impl Drop for ModifierMonitor {
    fn drop(&mut self) {
        // SAFETY: `addLocalMonitorForEventsMatchingMask:handler:` returned this monitor, and it is
        // removed once.
        unsafe { NSEvent::removeMonitor(&self.0) };
    }
}

define_class!(
    #[unsafe(super(NSView))]
    #[thread_kind = MainThreadOnly]
    #[name = "SigoDesktopPaneInputView"]
    #[ivars = InputIvars]
    pub(crate) struct SigoPaneInputView;

    impl SigoPaneInputView {
            #[unsafe(method(isFlipped))]
        fn is_flipped(&self) -> bool {
            true
        }

        #[unsafe(method(scrollWheel:))]
        fn scroll_wheel(&self, event: &NSEvent) {
            let cell = self.cell_metrics();
            let mut moved = false;
            self.with_pane(|pane| moved = handle_scroll_wheel(self, pane, event, cell));
            if !moved {
                return;
            }
            // SAFETY: `superview` is read on the main thread and returns a retained view; the input
            // view lives inside its `SigoPaneSurfaceView` for its whole life.
            let superview = unsafe { self.superview() };
            if let Some(surface) =
                superview.and_then(|view| view.downcast::<SigoPaneSurfaceView>().ok())
            {
                surface.start_scroll_vsync();
            }
        }

        #[unsafe(method(mouseDown:))]
        fn mouse_down(&self, event: &NSEvent) {
            let cell = self.cell_metrics();
            let mut outcome = PressOutcome::Done;
            self.with_pane(|pane| {
                if let Some(layout) = self.ivars().shared.ports.layout() {
                    layout.focus_terminal(pane.pane_id());
                }
                super::request_focus(super::FocusRequest::Explicit(pane.pane_id().clone()));
                pane.set_keyboard_access(KeyboardAccessMode::Input);
                let link = self.link_under(pane, event);
                if !self.ivars().links.borrow_mut().press(link) {
                    outcome = handle_mouse_down(self, pane, event, MouseButton::Left, cell);
                }
            });
            if matches!(outcome, PressOutcome::ShowMenu)
                && let Some(press) = right_press_for(event)
            {
                self.show_menu(&press);
            }
        }

        #[unsafe(method(mouseDragged:))]
        fn mouse_dragged(&self, event: &NSEvent) {
            let cell = self.cell_metrics();
            self.with_pane(|pane| {
                if self.ivars().links.borrow().pressed() {
                    let over = self.link_under(pane, event);
                    self.ivars().links.borrow_mut().drag(over.as_ref());
                } else {
                    handle_mouse_dragged(self, pane, event, MouseButton::Left, cell);
                }
            });
        }

        #[unsafe(method(mouseUp:))]
        fn mouse_up(&self, event: &NSEvent) {
            let cell = self.cell_metrics();
            self.with_pane(|pane| {
                if self.ivars().links.borrow().pressed() {
                    let over = self.link_under(pane, event);
                    let target = self.ivars().links.borrow_mut().release(over.as_ref());
                    if let Some(target) = target
                        && let Some(port) = self.ivars().shared.ports.pane()
                    {
                        port.activate_link(pane, target);
                    }
                    return;
                }
                if handle_mouse_up(self, pane, event, MouseButton::Left, cell)
                    && let Some(port) = self.ivars().shared.ports.pane()
                {
                    port.copy(pane, true);
                }
            });
        }

        #[unsafe(method(rightMouseDown:))]
        fn right_mouse_down(&self, event: &NSEvent) {
            let cell = self.cell_metrics();
            let mut outcome = PressOutcome::Done;
            self.with_pane(|pane| {
                outcome = handle_mouse_down(self, pane, event, MouseButton::Right, cell);
            });
            if matches!(outcome, PressOutcome::ShowMenu) {
                self.show_menu(event);
            }
        }

        #[unsafe(method(rightMouseDragged:))]
        fn right_mouse_dragged(&self, event: &NSEvent) {
            let cell = self.cell_metrics();
            self.with_pane(|pane| handle_mouse_dragged(self, pane, event, MouseButton::Right, cell));
        }

        #[unsafe(method(rightMouseUp:))]
        fn right_mouse_up(&self, event: &NSEvent) {
            let cell = self.cell_metrics();
            self.with_pane(|pane| {
                handle_mouse_up(self, pane, event, MouseButton::Right, cell);
            });
        }

        #[unsafe(method(otherMouseDown:))]
        fn other_mouse_down(&self, event: &NSEvent) {
            let cell = self.cell_metrics();
            self.with_pane(|pane| {
                let _ = handle_mouse_down(self, pane, event, MouseButton::Middle, cell);
            });
        }

        #[unsafe(method(otherMouseDragged:))]
        fn other_mouse_dragged(&self, event: &NSEvent) {
            let cell = self.cell_metrics();
            self.with_pane(|pane| {
                handle_mouse_dragged(self, pane, event, MouseButton::Middle, cell);
            });
        }

        #[unsafe(method(otherMouseUp:))]
        fn other_mouse_up(&self, event: &NSEvent) {
            let cell = self.cell_metrics();
            self.with_pane(|pane| {
                handle_mouse_up(self, pane, event, MouseButton::Middle, cell);
            });
        }

        #[unsafe(method(mouseMoved:))]
        fn mouse_moved(&self, event: &NSEvent) {
            // The layout can still be settling after the primary mouse button is up.
            if crate::appkit::divider::is_drag_active() && NSEvent::pressedMouseButtons() & 1 != 0 {
                return;
            }
            // A tracking area ignores what is drawn over the pane, such as File Peek.
            let at = event.locationInWindow();
            if !self.is_hit(at) {
                self.leave_links();
                return;
            }
            let mods = mods_from_flags(event.modifierFlags());
            self.ivars().pointer.set(Some((at, mods)));
            self.watch_modifiers();
            let on_link = self.refresh_links();
            // The program does not see the pointer on a link that a click would open.
            if !(on_link && opens_links(mods)) {
                let cell = self.cell_metrics();
                self.with_pane(|pane| handle_mouse_moved(self, pane, event, cell));
            }
        }

        #[unsafe(method(mouseExited:))]
        fn mouse_exited(&self, _event: &NSEvent) {
            self.leave_links();
        }

        /// `NSDraggingDestination`: accept file URL drops (`NT-09`, `DP-098`, `DP-099`).
        #[unsafe(method(draggingEntered:))]
        fn dragging_entered(&self, sender: &AnyObject) -> usize {
            if dropped_paths_from_dragging_info(sender).is_empty() {
                NS_DRAG_OPERATION_NONE
            } else {
                NS_DRAG_OPERATION_COPY
            }
        }

        #[unsafe(method(prepareForDragOperation:))]
        fn prepare_for_drag_operation(&self, sender: &AnyObject) -> bool {
            !dropped_paths_from_dragging_info(sender).is_empty()
        }

        #[unsafe(method(performDragOperation:))]
        fn perform_drag_operation(&self, sender: &AnyObject) -> bool {
            let paths = dropped_paths_from_dragging_info(sender);
            if paths.is_empty() {
                false
            } else {
                let mut handled = false;
                self.with_pane(|pane| {
                    if let Some(port) = self.ivars().shared.ports.pane() {
                        handled = port.drop_files(pane, &paths);
                    }
                });
                handled
            }
        }

        /// `NSAccessibility` overrides exposing `sigo-vt` text & cursor directly from Rust (`NT-11`).
        #[unsafe(method(isAccessibilityElement))]
        fn is_accessibility_element(&self) -> bool {
            true
        }

        #[unsafe(method_id(accessibilityRole))]
        fn accessibility_role(&self) -> Retained<NSString> {
            accessibility::ax_role()
        }

        #[unsafe(method_id(accessibilityRoleDescription))]
        fn accessibility_role_description(&self) -> Retained<NSString> {
            accessibility::ax_role_description()
        }

        #[unsafe(method_id(accessibilityLabel))]
        fn accessibility_label(&self) -> Retained<NSString> {
            let guard = self.ivars().pane.borrow();
            accessibility::ax_label(guard.as_deref())
        }

        #[unsafe(method_id(accessibilityValue))]
        fn accessibility_value(&self) -> Retained<NSString> {
            let guard = self.ivars().pane.borrow();
            accessibility::ax_value(guard.as_deref())
        }

        #[unsafe(method_id(accessibilitySelectedText))]
        fn accessibility_selected_text(&self) -> Retained<NSString> {
            let guard = self.ivars().pane.borrow();
            accessibility::ax_selected_text(guard.as_deref())
        }

        #[unsafe(method(accessibilitySelectedTextRange))]
        fn accessibility_selected_text_range(&self) -> NSRange {
            let guard = self.ivars().pane.borrow();
            accessibility::ax_selected_text_range(guard.as_deref())
        }

        #[unsafe(method(accessibilityNumberOfCharacters))]
        fn accessibility_number_of_characters(&self) -> isize {
            let guard = self.ivars().pane.borrow();
            accessibility::ax_number_of_characters(guard.as_deref())
        }

        #[unsafe(method(accessibilityInsertionPointLineNumber))]
        fn accessibility_insertion_point_line_number(&self) -> isize {
            let guard = self.ivars().pane.borrow();
            accessibility::ax_insertion_point_line_number(guard.as_deref())
        }

    }
);

impl SigoPaneInputView {
    pub(crate) fn new(mtm: MainThreadMarker, shared: Arc<PaneRenderShared>) -> Retained<Self> {
        let this = Self::alloc(mtm).set_ivars(InputIvars {
            pane: RefCell::new(None),
            shared,
            links: RefCell::default(),
            pointer: Cell::default(),
            modifiers: RefCell::default(),
        });
        // SAFETY: `NSView`'s designated initializer `init`.
        let view: Retained<Self> = unsafe { msg_send![super(this), init] };
        register_file_drag_types(&view);
        crate::appkit::track_pointer(&view, NSTrackingAreaOptions::empty());
        view
    }

    pub(crate) fn set_pane(&self, pane: Option<Arc<TerminalPane>>) {
        *self.ivars().pane.borrow_mut() = pane;
        self.ivars().links.take();
        self.ivars().pointer.take();
        self.ivars().modifiers.take();
    }

    /// Whether AppKit gives a click at `at` in the window to this view.
    fn is_hit(&self, at: NSPoint) -> bool {
        let Some(content) = self.window().and_then(|window| window.contentView()) else {
            return false;
        };
        // SAFETY: `superview` is read on the main thread and returns a retained view.
        let frame = unsafe { content.superview() };
        let at = frame.map_or(at, |frame| frame.convertPoint_fromView(at, None));
        let own: *const NSView = &raw const **self;
        content
            .hitTest(at)
            .is_some_and(|hit| std::ptr::eq(Retained::as_ptr(&hit), own))
    }

    /// The link that a left button event with Command is on.
    fn link_under(&self, pane: &TerminalPane, event: &NSEvent) -> Option<DetectedLink> {
        if !opens_links(mods_from_flags(event.modifierFlags())) {
            return None;
        }
        let point = window_point(self, pane, event.locationInWindow(), self.cell_metrics());
        pane.link_at(point.col, point.row)
    }

    /// Shows the link under the resting pointer for the held keys. Returns whether there is one.
    fn refresh_links(&self) -> bool {
        let mut shown = false;
        self.with_pane(|pane| {
            let Some((at, mods)) = self.ivars().pointer.get() else {
                return;
            };
            let mut links = self.ivars().links.borrow_mut();
            if links.pressed() {
                return;
            }
            let point = window_point(self, pane, at, self.cell_metrics());
            let hover = links.hover(pane, point, mods);
            drop(links);
            shown = hover.link.is_some();
            pane.set_hovered_link(hover.link);
            set_pointing_hand_cursor(shown);
            if let Some(target) = hover.ask {
                self.ask_for_file(pane, target);
            }
        });
        shown
    }

    /// Asks whether the file exists, and shows its link if the pointer still waits for it.
    fn ask_for_file(&self, pane: &TerminalPane, target: LinkTarget) {
        let Some(port) = self.ivars().shared.ports.pane() else {
            return;
        };
        let file = target.clone();
        let pane_id = pane.pane_id().clone();
        port.check_file(
            pane,
            file,
            Box::new(move |found| {
                DispatchQueue::main().exec_async(move || {
                    if let Some(view) = super::live_input_view(&pane_id)
                        && view.ivars().links.borrow_mut().answered(&target, found)
                    {
                        view.refresh_links();
                    }
                });
            }),
        );
    }

    fn leave_links(&self) {
        self.ivars().modifiers.take();
        if self.ivars().pointer.take().is_none() {
            return;
        }
        self.ivars().links.borrow_mut().leave();
        self.with_pane(|pane| pane.clear_hover());
    }

    fn watch_modifiers(&self) {
        if self.ivars().modifiers.borrow().is_some() {
            return;
        }
        let view = Weak::new(self);
        let handler = RcBlock::new(move |event: NonNull<NSEvent>| -> *mut NSEvent {
            if let Some(view) = view.load() {
                // SAFETY: AppKit passes a valid event for the duration of the call.
                let flags = unsafe { event.as_ref() }.modifierFlags();
                if let Some((at, _)) = view.ivars().pointer.get() {
                    let held = (at, mods_from_flags(flags));
                    view.ivars().pointer.set(Some(held));
                    view.refresh_links();
                }
            }
            event.as_ptr()
        });
        // SAFETY: The block returns the event it got.
        let monitor = unsafe {
            NSEvent::addLocalMonitorForEventsMatchingMask_handler(
                NSEventMask::FlagsChanged,
                &handler,
            )
        };
        *self.ivars().modifiers.borrow_mut() = monitor.map(ModifierMonitor);
    }

    /// Gives a right press to NSH, whose `onContextMenu` opens the pane menu. Only the outermost
    /// `NshView` of a window takes mouse events; the ones between it and the terminal drop them.
    fn show_menu(&self, press: &NSEvent) {
        // SAFETY: `superview` is read on the main thread and returns a retained view.
        let outer = |view: &NSView| unsafe { view.superview() };
        let root = std::iter::successors(outer(self), |view| outer(view))
            .filter(|view| view.class().name() == c"NshView")
            .last();
        if let Some(root) = root {
            root.rightMouseDown(press);
        }
    }

    fn cell_metrics(&self) -> CellMetricsCss {
        self.ivars().shared.cell_metrics_css()
    }

    /// The middle of a terminal cell, where it is drawn, in this view's coordinates.
    #[cfg(feature = "automation")]
    pub(super) fn cell_center(&self, col: u16, row: u16) -> NSPoint {
        let cell = self.cell_metrics();
        let mut sub_row = 0.0;
        self.with_pane(|pane| sub_row = pane.scrollback_snapshot().sub_row);
        NSPoint::new(
            f64::from(f32::from(cell.padding.x) + (f32::from(col) + 0.5) * cell.width),
            f64::from(f32::from(cell.padding.top) + (f32::from(row) + sub_row + 0.5) * cell.height),
        )
    }

    /// The link that the pane underlines.
    #[cfg(feature = "automation")]
    pub(super) fn shown_link(&self) -> Option<DetectedLink> {
        self.ivars().pane.borrow().as_ref()?.hovered_link()
    }

    fn with_pane(&self, f: impl FnOnce(&Arc<TerminalPane>)) {
        if let Some(pane) = self.ivars().pane.borrow().as_ref() {
            f(pane);
        }
    }
}
