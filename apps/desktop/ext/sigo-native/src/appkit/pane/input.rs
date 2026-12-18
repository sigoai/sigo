//! `SigoPaneInputView`: child `NSView` inside each `sigo.pane` that owns keyboard focus and
//! encodes native macOS key events through `sigo-vt::KeyEncoder` straight into the terminal pane.
//!
//! Isolated as a dedicated child `NSView` so `SIGO-1052` can attach full `NSTextInputClient`
//! IME preedit/candidate placement (`pane/ime.rs`) and `SIGO-1068` can add pointer/clipboard/
//! drag-drop/secure-input/accessibility handlers without modifying the Metal layer view.

use std::cell::RefCell;
use std::sync::Arc;

use nsh_platform_macos::objc2::rc::Retained;
use nsh_platform_macos::objc2::{
    DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send,
};
use nsh_platform_macos::objc2_app_kit::{NSEvent, NSEventModifierFlags, NSView};
use sigo_terminal_client::{KeyAction, KeyInput, KeyMods, OptionAsAlt, TerminalPane, keys};

use crate::appkit::pane::ime::SigoPaneImeView;

#[derive(Default)]
pub(crate) struct InputIvars {
    pane: RefCell<Option<Arc<TerminalPane>>>,
    ime_view: RefCell<Option<Retained<SigoPaneImeView>>>,
}

fn mods_from_flags(flags: NSEventModifierFlags) -> KeyMods {
    let mut mods = KeyMods::NONE;
    if flags.contains(NSEventModifierFlags::Shift) {
        mods = mods.union(KeyMods::SHIFT);
    }
    if flags.contains(NSEventModifierFlags::Control) {
        mods = mods.union(KeyMods::CTRL);
    }
    if flags.contains(NSEventModifierFlags::Option) {
        mods = mods.union(KeyMods::ALT);
    }
    if flags.contains(NSEventModifierFlags::Command) {
        mods = mods.union(KeyMods::SUPER);
    }
    mods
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
            self.with_pane(|pane| pane.set_focused(true));
            true
        }

        #[unsafe(method(resignFirstResponder))]
        fn resign_first_responder(&self) -> bool {
            self.with_pane(|pane| pane.set_focused(false));
            true
        }

        #[unsafe(method(mouseDown:))]
        fn mouse_down(&self, _event: &NSEvent) {
            if let Some(window) = self.window() {
                if let Some(ime_view) = self.ivars().ime_view.borrow().as_ref() {
                    window.makeFirstResponder(Some(ime_view));
                } else {
                    window.makeFirstResponder(Some(self));
                }
            }
        }

        #[unsafe(method(keyDown:))]
        fn key_down(&self, event: &NSEvent) {
            if let Some(ime_view) = self.ivars().ime_view.borrow().as_ref() {
                ime_view.handle_key_down(event);
                return;
            }
            let mods = mods_from_flags(event.modifierFlags());
            // Let Command-key application shortcuts pass through AppKit's responder chain.
            if mods.contains(KeyMods::SUPER) {
                // SAFETY: Forwards unhandled Command key events to `NSView`'s superclass `keyDown:`.
                let _: () = unsafe { msg_send![super(self), keyDown: event] };
                return;
            }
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
            self.with_pane(|pane| {
                let _ = pane.send_key(
                    &KeyInput {
                        action,
                        key,
                        mods,
                        consumed_mods: KeyMods::NONE,
                        composing: false,
                        text: &text,
                        unshifted_codepoint: unshifted,
                    },
                    OptionAsAlt::True,
                );
            });
        }
    }
);

impl SigoPaneInputView {
    pub(crate) fn new(mtm: MainThreadMarker) -> Retained<Self> {
        let this = Self::alloc(mtm).set_ivars(InputIvars::default());
        // SAFETY: `NSView`'s designated initializer `init`.
        unsafe { msg_send![super(this), init] }
    }

    pub(crate) fn set_pane(&self, pane: Option<Arc<TerminalPane>>) {
        *self.ivars().pane.borrow_mut() = pane;
    }

    pub(crate) fn set_ime_view(&self, ime_view: Option<Retained<SigoPaneImeView>>) {
        *self.ivars().ime_view.borrow_mut() = ime_view;
    }

    fn with_pane(&self, f: impl FnOnce(&TerminalPane)) {
        if let Some(pane) = self.ivars().pane.borrow().as_ref() {
            f(pane);
        }
    }
}
