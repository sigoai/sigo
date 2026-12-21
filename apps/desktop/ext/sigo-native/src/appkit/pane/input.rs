//! `SigoPaneInputView`: child `NSView` inside each `sigo.pane` that owns keyboard focus, native
//! pointer/wheel/selection/link handling, clipboard copy/paste, `NSDraggingDestination` file drop,
//! `EnableSecureEventInput`, and `NSAccessibility` directly in Rust (ADR-0087 §4, SIGO-1068).
//!
//! All interaction logic lives in dedicated sibling submodules (`pointer.rs`, `clipboard.rs`,
//! `drag_drop.rs`, `secure_input.rs`, `accessibility.rs`); `SIGO-1052` attaches IME in `ime.rs`.

use std::cell::RefCell;
use std::sync::Arc;

use nsh_platform_macos::objc2::rc::Retained;
use nsh_platform_macos::objc2::runtime::AnyObject;
use nsh_platform_macos::objc2::{
    DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send,
};
use nsh_platform_macos::objc2_app_kit::{NSEvent, NSView};
use nsh_platform_macos::objc2_foundation::{NSRange, NSString};
use sigo_terminal_client::{
    CtrlVDecision, KeyAction, KeyInput, KeyMods, KeyboardAccessMode, MouseButton, TerminalPane,
    keys,
};

use crate::appkit::pane::accessibility;
use crate::appkit::pane::drag_drop::{
    NS_DRAG_OPERATION_COPY, NS_DRAG_OPERATION_NONE, dropped_paths_from_dragging_info,
    register_file_drag_types,
};
use crate::appkit::pane::ime::SigoPaneImeView;
use crate::appkit::pane::pointer::{
    CellMetricsCss, handle_mouse_down, handle_mouse_dragged, handle_mouse_moved, handle_mouse_up,
    handle_scroll_wheel, mods_from_flags,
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
            self.with_pane(|pane| handle_scroll_wheel(self, pane, event, cell));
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
            let mut activated_link = None;
            let mut pane_ref = None;
            self.with_pane(|pane| {
                pane.set_keyboard_access(KeyboardAccessMode::Input);
                activated_link = handle_mouse_down(self, pane, event, MouseButton::Left, cell);
                pane_ref = Some(pane.clone());
            });
            if let (Some(target), Some(pane)) = (activated_link, pane_ref)
                && let Ok((_, wb)) = crate::workbench_handles()
            {
                let _ = wb.activate_pane_link(&pane, target);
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
            self.with_pane(|pane| handle_mouse_up(self, pane, event, MouseButton::Left, cell));
        }

        #[unsafe(method(rightMouseDown:))]
        fn right_mouse_down(&self, event: &NSEvent) {
            let cell = self.cell_metrics();
            self.with_pane(|pane| {
                let _ = handle_mouse_down(self, pane, event, MouseButton::Right, cell);
            });
        }

        #[unsafe(method(rightMouseDragged:))]
        fn right_mouse_dragged(&self, event: &NSEvent) {
            let cell = self.cell_metrics();
            self.with_pane(|pane| handle_mouse_dragged(self, pane, event, MouseButton::Right, cell));
        }

        #[unsafe(method(rightMouseUp:))]
        fn right_mouse_up(&self, event: &NSEvent) {
            let cell = self.cell_metrics();
            self.with_pane(|pane| handle_mouse_up(self, pane, event, MouseButton::Right, cell));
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
            self.with_pane(|pane| handle_mouse_up(self, pane, event, MouseButton::Middle, cell));
        }

        #[unsafe(method(mouseMoved:))]
        fn mouse_moved(&self, event: &NSEvent) {
            let cell = self.cell_metrics();
            self.with_pane(|pane| handle_mouse_moved(self, pane, event, cell));
        }

        /// Native macOS Edit -> Copy menu action (`NT-02`, `DP-092`, `DP-093`).
        #[unsafe(method(copy:))]
        fn copy_action(&self, _sender: Option<&AnyObject>) {
            self.with_pane(|pane| {
                if let Ok((_, wb)) = crate::workbench_handles() {
                    let _ = wb.interactions().copy_selection(pane);
                }
            });
        }

        /// Native macOS Edit -> Paste menu action (`NT-03`, `DP-094`, `DP-095`, `DP-097`).
        #[unsafe(method(paste:))]
        fn paste_action(&self, _sender: Option<&AnyObject>) {
            self.with_pane(|pane| {
                if crate::scratch::capture_paste(Some(pane.pane_id())) {
                    return;
                }
                if let Ok((_, wb)) = crate::workbench_handles() {
                    let _ = wb.paste_into_pane(pane);
                }
            });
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
                return;
            }
            let mods = mods_from_flags(event.modifierFlags());
            let key_code = event.keyCode();
            let (key, unshifted) = keys::from_macos_keycode(key_code);
            let text = event
                .characters()
                .map(|s| s.to_string())
                .unwrap_or_default();
            let action = if event.isARepeat() {
                KeyAction::Repeat
            } else {
                KeyAction::Press
            };

            // 1. Handle terminal-scoped macOS Command shortcuts (`Cmd+C`, `Cmd+V`, `Cmd+F`,
            //    `Cmd+`/`Cmd=`/`Cmd-`/`Cmd+0`, `Cmd+R`).
            if mods.contains(KeyMods::SUPER) {
                if self.handle_command_shortcut(key_code, mods) {
                    return;
                }
                // Let unhandled Command-key application shortcuts pass through AppKit's responder chain.
                // SAFETY: Forwards unhandled Command key events to `NSView`'s superclass `keyDown:`.
                let _: () = unsafe { msg_send![super(self), keyDown: event] };
                return;
            }

            // 2. Exact `Shift+Escape` (no extra modifiers) exits terminal input to output review (`DP-101`).
            if key_code == 53 && mods == KeyMods::SHIFT {
                self.with_pane(|pane| {
                    pane.set_keyboard_access(KeyboardAccessMode::Output);
                    if let Ok((_, wb)) = crate::workbench_handles() {
                        let _ = wb.sync_snapshot();
                    }
                });
                return;
            }

            // 3. When in Output review mode, `Enter` re-enters terminal input (`DP-101`); other keys stay in Output mode.
            let mut in_output_mode = false;
            self.with_pane(|pane| {
                if pane.keyboard_access() == KeyboardAccessMode::Output {
                    in_output_mode = true;
                    if key_code == 36 && mods == KeyMods::NONE {
                        pane.set_keyboard_access(KeyboardAccessMode::Input);
                        if let Ok((_, wb)) = crate::workbench_handles() {
                            let _ = wb.sync_snapshot();
                        }
                    }
                }
            });
            if in_output_mode {
                return;
            }

            // 4. `Ctrl+V` policy: local terminals pass straight through to PTY; Remote machine aliases
            //    intercept for image paste (`DP-085..087`, `DP-089`).
            if key_code == 9 && mods == KeyMods::CTRL {
                let mut intercepted = false;
                self.with_pane(|pane| {
                    if pane.decide_ctrl_v(false) == CtrlVDecision::InterceptForRemoteImagePaste {
                        intercepted = true;
                        if let Ok((_, wb)) = crate::workbench_handles() {
                            let _ = wb.paste_into_pane(pane);
                        }
                    }
                });
                if intercepted {
                    return;
                }
            }

            // 5. Canonical native `sigo-vt::KeyEncoder` encoding with pane Option-as-Alt policy (`DP-102`).
            self.with_pane(|pane| {
                if !super::ime::accepts_terminal_input(pane) {
                    return;
                }
                let _ = pane.send_key_with_pane_option(&KeyInput {
                    action,
                    key,
                    mods,
                    consumed_mods: KeyMods::NONE,
                    composing: false,
                    text: &text,
                    unshifted_codepoint: unshifted,
                });
            });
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

    fn cell_metrics(&self) -> CellMetricsCss {
        self.ivars().shared.cell_metrics_css()
    }

    fn with_pane(&self, f: impl FnOnce(&Arc<TerminalPane>)) {
        if let Some(pane) = self.ivars().pane.borrow().as_ref() {
            f(pane);
        }
    }

    fn handle_command_shortcut(&self, key_code: u16, mods: KeyMods) -> bool {
        let only_cmd = mods == KeyMods::SUPER;
        let cmd_shift = mods == KeyMods::SUPER.union(KeyMods::SHIFT);
        let source = self
            .ivars()
            .pane
            .borrow()
            .as_ref()
            .map(|pane| pane.pane_id().to_owned());
        if crate::scratch::capture_should_claim(source.as_deref()) {
            let terminal_command = (only_cmd && matches!(key_code, 8 | 9 | 3 | 15 | 27 | 29))
                || (cmd_shift && key_code == 24)
                || (only_cmd && key_code == 24);
            if terminal_command {
                if key_code == 9 && only_cmd {
                    let _ = crate::scratch::capture_paste(source.as_deref());
                }
                return true;
            }
        }
        match key_code {
            // `Cmd+C`: copy selection when active (`NT-02`, `DP-092`, `DP-093`).
            8 if only_cmd => {
                let mut copied = false;
                self.with_pane(|pane| {
                    if pane.has_selection()
                        && let Ok((_, wb)) = crate::workbench_handles()
                    {
                        copied = wb.interactions().copy_selection(pane).is_some();
                    }
                });
                copied
            }
            // `Cmd+V`: paste clipboard (`NT-03`, `DP-094..097`).
            9 if only_cmd => {
                self.with_pane(|pane| {
                    if let Ok((_, wb)) = crate::workbench_handles() {
                        let _ = wb.paste_into_pane(pane);
                    }
                });
                true
            }
            // `Cmd+F`: open terminal search (`NT-04`, `DP-103`).
            3 if only_cmd => {
                self.with_pane(|pane| {
                    let _ = pane.open_search();
                    if let Ok((_, wb)) = crate::workbench_handles() {
                        let _ = wb.sync_snapshot();
                    }
                });
                true
            }
            // `Cmd+` / `Cmd=` (keycode 24): zoom terminal font in (`DP-080`, `NT-08`).
            24 if only_cmd || cmd_shift => {
                if let Ok((_, wb)) = crate::workbench_handles() {
                    let _ = wb.step_terminal_font_size(1);
                }
                true
            }
            // `Cmd-` (keycode 27): zoom terminal font out (`DP-080`, `NT-08`).
            27 if only_cmd => {
                if let Ok((_, wb)) = crate::workbench_handles() {
                    let _ = wb.step_terminal_font_size(-1);
                }
                true
            }
            // `Cmd+0` (keycode 29): reset terminal font size to 14 px (`DP-080`, `NT-08`).
            29 if only_cmd => {
                if let Ok((_, wb)) = crate::workbench_handles() {
                    let _ = wb.step_terminal_font_size(0);
                }
                true
            }
            // `Cmd+R` (keycode 15): trigger redraw SIGWINCH cycle (`DP-082`).
            15 if only_cmd => {
                self.with_pane(|pane| {
                    let _ = pane.trigger_redraw();
                });
                true
            }
            _ => false,
        }
    }
}
