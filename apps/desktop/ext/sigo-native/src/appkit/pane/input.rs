//! `SigoPaneInputView`: child `NSView` inside each `sigo.pane` for native pointer/wheel/selection/
//! link handling, `NSDraggingDestination` file drop, `EnableSecureEventInput`, and
//! `NSAccessibility` directly in Rust (ADR-0087 section 4, SIGO-1068).
//!
//! Its sibling `SigoPaneImeView` (`ime.rs`) is the window's first responder and owns every key and
//! the Edit menu's Copy and Paste; keys that reach this view are handed to it.

use std::cell::RefCell;
use std::sync::Arc;

use nsh_platform_macos::objc2::rc::Retained;
use nsh_platform_macos::objc2::runtime::AnyObject;
use nsh_platform_macos::objc2::{
    DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send,
};
use nsh_platform_macos::objc2_app_kit::{NSEvent, NSView};
use nsh_platform_macos::objc2_foundation::{NSRange, NSString};
use sigo_terminal_client::{KeyboardAccessMode, MouseButton, TerminalPane};

use crate::appkit::pane::accessibility;
use crate::appkit::pane::drag_drop::{
    NS_DRAG_OPERATION_COPY, NS_DRAG_OPERATION_NONE, dropped_paths_from_dragging_info,
    register_file_drag_types,
};
use crate::appkit::pane::ime::SigoPaneImeView;
use crate::appkit::pane::layer::SigoPaneSurfaceView;
use crate::appkit::pane::pointer::{
    CellMetricsCss, PressOutcome, handle_mouse_down, handle_mouse_dragged, handle_mouse_moved,
    handle_mouse_up, handle_scroll_wheel, right_press_for,
};
use crate::appkit::pane::render_thread::PaneRenderShared;

pub(crate) struct InputIvars {
    pane: RefCell<Option<Arc<TerminalPane>>>,
    shared: Arc<PaneRenderShared>,
    ime_view: RefCell<Option<Retained<SigoPaneImeView>>>,
}

define_class!(
    #[unsafe(super(NSView))]
    #[thread_kind = MainThreadOnly]
    #[name = "SigoDesktopPaneInputView"]
    #[ivars = InputIvars]
    pub(crate) struct SigoPaneInputView;

    impl SigoPaneInputView {
        #[unsafe(method(acceptsFirstResponder))]
        fn accepts_first_responder(&self) -> bool {
            true
        }

        #[unsafe(method(isFlipped))]
        fn is_flipped(&self) -> bool {
            true
        }

        #[unsafe(method(becomeFirstResponder))]
        fn become_first_responder(&self) -> bool {
            self.with_pane(|pane| {
                pane.set_focused(true);
                if let Ok((_, wb)) = crate::workbench_handles() {
                    let _ = wb
                        .interactions()
                        .sync_pane_security(true, pane.is_password_input());
                }
            });
            true
        }

        #[unsafe(method(resignFirstResponder))]
        fn resign_first_responder(&self) -> bool {
            self.with_pane(|pane| pane.set_focused(false));
            if let Ok((_, wb)) = crate::workbench_handles() {
                let _ = wb.interactions().sync_pane_security(false, false);
            }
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
            if let Some(window) = self.window() {
                self.with_pane(|pane| {
                    if let Ok((_, layout)) = crate::layout_handles() {
                        layout.focus_native_terminal(pane.pane_id());
                    }
                });
                let ime_view = self.ivars().ime_view.borrow().clone();
                if let Some(ime_view) = ime_view {
                    window.makeFirstResponder(Some(&ime_view));
                } else {
                    window.makeFirstResponder(Some(self));
                }
            }
            let cell = self.cell_metrics();
            let mut outcome = PressOutcome::Done;
            let mut pane_ref = None;
            self.with_pane(|pane| {
                pane.set_keyboard_access(KeyboardAccessMode::Input);
                outcome = handle_mouse_down(self, pane, event, MouseButton::Left, cell);
                pane_ref = Some(Arc::clone(pane));
            });
            match (outcome, pane_ref) {
                (PressOutcome::OpenLink(target), Some(pane)) => {
                    if let Ok((_, wb)) = crate::workbench_handles() {
                        let _ = wb.activate_pane_link(&pane, target);
                    }
                }
                (PressOutcome::ShowMenu, _) => {
                    if let Some(press) = right_press_for(event) {
                        self.show_menu(&press);
                    }
                }
                _ => {}
            }
        }

        #[unsafe(method(mouseDragged:))]
        fn mouse_dragged(&self, event: &NSEvent) {
            let cell = self.cell_metrics();
            self.with_pane(|pane| handle_mouse_dragged(self, pane, event, MouseButton::Left, cell));
        }

        #[unsafe(method(mouseUp:))]
        fn mouse_up(&self, event: &NSEvent) {
            let cell = self.cell_metrics();
            self.with_pane(|pane| {
                if handle_mouse_up(self, pane, event, MouseButton::Left, cell)
                    && let Ok((_, wb)) = crate::workbench_handles()
                    && wb.interactions().settings().copy_on_select
                {
                    let _ = wb.interactions().copy_selection(pane);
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
            let cell = self.cell_metrics();
            self.with_pane(|pane| handle_mouse_moved(self, pane, event, cell));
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
                    if let Ok((_, wb)) = crate::workbench_handles() {
                        handled = wb.drop_files_onto_pane(pane, &paths).is_ok();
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

        #[unsafe(method(keyDown:))]
        fn key_down(&self, event: &NSEvent) {
            let ime_view = self.ivars().ime_view.borrow().clone();
            if let Some(ime_view) = ime_view {
                ime_view.handle_key_down(event);
            }
        }
    }
);

impl SigoPaneInputView {
    pub(crate) fn new(mtm: MainThreadMarker, shared: Arc<PaneRenderShared>) -> Retained<Self> {
        let this = Self::alloc(mtm).set_ivars(InputIvars {
            pane: RefCell::new(None),
            shared,
            ime_view: RefCell::new(None),
        });
        // SAFETY: `NSView`'s designated initializer `init`.
        let view: Retained<Self> = unsafe { msg_send![super(this), init] };
        register_file_drag_types(&view);
        view
    }

    pub(crate) fn set_pane(&self, pane: Option<Arc<TerminalPane>>) {
        *self.ivars().pane.borrow_mut() = pane;
    }

    pub(crate) fn set_ime_view(&self, ime_view: Option<Retained<SigoPaneImeView>>) {
        *self.ivars().ime_view.borrow_mut() = ime_view;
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

    /// The middle of a terminal cell in this view's coordinates.
    #[cfg(feature = "automation")]
    pub(super) fn cell_center(
        &self,
        col: u16,
        row: u16,
    ) -> nsh_platform_macos::objc2_foundation::NSPoint {
        let cell = self.cell_metrics();
        nsh_platform_macos::objc2_foundation::NSPoint::new(
            f64::from(f32::from(cell.padding.x) + (f32::from(col) + 0.5) * cell.width),
            f64::from(f32::from(cell.padding.top) + (f32::from(row) + 0.5) * cell.height),
        )
    }

    fn with_pane(&self, f: impl FnOnce(&Arc<TerminalPane>)) {
        if let Some(pane) = self.ivars().pane.borrow().as_ref() {
            f(pane);
        }
    }
}
