//! `sigo.input`: a transparent AppKit view over each pane that owns keyboard focus and implements
//! `NSTextInputClient` itself (ADR-0086 section 4): marked text is drawn by the GPU renderer at the
//! cursor in the terminal font, `firstRectForCharacterRange` places the candidate window at the
//! cursor, and a composition commits exactly once. Keys go straight to the PTY from the main thread.
//! This is the `unsafe` quarantine module (ADR-0086 section 3).
use std::cell::{Cell, RefCell};
use std::rc::Rc;
use std::sync::Arc;
use std::sync::atomic::Ordering;

use nsh_core::JsonValue;
use nsh_platform_macos::{
    ComponentContext, NativeComponent,
    objc2::{
        DefinedClass, MainThreadMarker, MainThreadOnly, Message, define_class, msg_send,
        rc::Retained,
        runtime::{AnyObject, Sel},
    },
    objc2_app_kit::{NSEvent, NSEventModifierFlags, NSResponder, NSTextInputClient, NSView},
    objc2_foundation::{NSArray, NSAttributedString, NSPoint, NSRange, NSRect, NSSize, NSString, NSNotFound},
};
use poc_term::PaneCore;
use poc_term::pane::Preedit;
use sigo_vt_sys_consts::*;

mod sigo_vt_sys_consts {
    pub const MODS_SHIFT: u16 = 1;
    pub const MODS_CTRL: u16 = 2;
    pub const MODS_ALT: u16 = 4;
    pub const MODS_SUPER: u16 = 8;
}

pub const NAME: &str = "sigo.input";

#[derive(Default)]
pub struct Ivars {
    pane: RefCell<Option<Arc<PaneCore>>>,
    in_key: Cell<bool>,
    key_code: Cell<u16>,
    mods: Cell<u16>,
    marked: Cell<bool>,
    marked_len: Cell<usize>,
}

fn mods_of(flags: NSEventModifierFlags) -> u16 {
    let mut m = 0;
    if flags.contains(NSEventModifierFlags::Shift) { m |= MODS_SHIFT; }
    if flags.contains(NSEventModifierFlags::Control) { m |= MODS_CTRL; }
    if flags.contains(NSEventModifierFlags::Option) { m |= MODS_ALT; }
    if flags.contains(NSEventModifierFlags::Command) { m |= MODS_SUPER; }
    m
}

/// `NSString` or `NSAttributedString` from AppKit's text input calls.
fn string_of(obj: &AnyObject) -> String {
    if let Some(a) = obj.downcast_ref::<NSAttributedString>() {
        return a.string().to_string();
    }
    if let Some(s) = obj.downcast_ref::<NSString>() {
        return s.to_string();
    }
    String::new()
}

define_class!(
    #[unsafe(super(NSView))]
    #[thread_kind = MainThreadOnly]
    #[name = "SigoPaneInputView"]
    #[ivars = Ivars]
    pub struct InputView;

    impl InputView {
        #[unsafe(method(acceptsFirstResponder))]
        fn accepts_first_responder(&self) -> bool { true }

        #[unsafe(method(isFlipped))]
        fn is_flipped(&self) -> bool { true }

        #[unsafe(method(becomeFirstResponder))]
        fn become_first_responder(&self) -> bool {
            self.with_pane(|p| { p.focused.store(true, Ordering::Relaxed); p.dirty.store(true, Ordering::Release); p.wake(); });
            true
        }

        #[unsafe(method(resignFirstResponder))]
        fn resign_first_responder(&self) -> bool {
            self.with_pane(|p| { p.focused.store(false, Ordering::Relaxed); p.dirty.store(true, Ordering::Release); p.wake(); });
            true
        }

        #[unsafe(method(mouseDown:))]
        fn mouse_down(&self, _event: &NSEvent) {
            if let Some(w) = self.window() {
                w.makeFirstResponder(Some(self));
            }
        }

        #[unsafe(method(keyDown:))]
        fn key_down(&self, event: &NSEvent) {
            let mods = mods_of(event.modifierFlags());
            let code = event.keyCode();
            self.ivars().key_code.set(code);
            self.ivars().mods.set(mods);
            if mods & MODS_SUPER != 0 {
                return;
            }
            let composing = self.ivars().marked.get();
            // Control and Option (as Alt) bypass the IME when nothing is being composed.
            if !composing && mods & (MODS_CTRL | MODS_ALT) != 0 {
                let (key, unshifted) = sigo_vt::keys::mac_key(code);
                self.with_pane(|p| p.send_key(key, mods, "", unshifted));
                return;
            }
            self.ivars().in_key.set(true);
            let events = NSArray::from_retained_slice(&[event.retain()]);
            self.interpretKeyEvents(&events);
            self.ivars().in_key.set(false);
        }
    }

    // SAFETY: every selector has the NSTextInputClient signature.
    unsafe impl NSTextInputClient for InputView {
        #[unsafe(method(insertText:replacementRange:))]
        unsafe fn insert_text(&self, text: &AnyObject, _range: NSRange) {
            let s = string_of(text);
            let was_composing = self.ivars().marked.replace(false);
            self.ivars().marked_len.set(0);
            self.with_pane(|p| {
                if was_composing {
                    p.set_preedit(None);
                    p.send_text(&s);
                } else if self.ivars().in_key.get() {
                    let (key, unshifted) = sigo_vt::keys::mac_key(self.ivars().key_code.get());
                    p.send_key(key, self.ivars().mods.get(), &s, unshifted);
                } else {
                    p.send_text(&s);
                }
            });
        }

        #[unsafe(method(doCommandBySelector:))]
        unsafe fn command(&self, _selector: Sel) {
            if !self.ivars().in_key.get() || self.ivars().marked.get() {
                return;
            }
            let (key, unshifted) = sigo_vt::keys::mac_key(self.ivars().key_code.get());
            let mods = self.ivars().mods.get();
            self.with_pane(|p| p.send_key(key, mods, "", unshifted));
        }

        #[unsafe(method(setMarkedText:selectedRange:replacementRange:))]
        unsafe fn set_marked(&self, text: &AnyObject, selection: NSRange, _range: NSRange) {
            let s = string_of(text);
            let len = s.encode_utf16().count();
            if len == 0 {
                self.ivars().marked.set(false);
                self.ivars().marked_len.set(0);
                self.with_pane(|p| p.set_preedit(None));
                return;
            }
            self.ivars().marked.set(true);
            self.ivars().marked_len.set(len);
            let sel = (selection.length > 0).then_some((selection.location, selection.location + selection.length));
            self.with_pane(|p| p.set_preedit(Some(Preedit { text: s.clone(), selected: sel })));
        }

        #[unsafe(method(unmarkText))]
        fn unmark(&self) {
            self.ivars().marked.set(false);
            self.ivars().marked_len.set(0);
            self.with_pane(|p| p.set_preedit(None));
        }

        #[unsafe(method(selectedRange))]
        fn selection(&self) -> NSRange { NSRange::new(NSNotFound as usize, 0) }

        #[unsafe(method(markedRange))]
        fn marked_range(&self) -> NSRange {
            if self.ivars().marked.get() { NSRange::new(0, self.ivars().marked_len.get()) }
            else { NSRange::new(NSNotFound as usize, 0) }
        }

        #[unsafe(method(hasMarkedText))]
        fn has_marked(&self) -> bool { self.ivars().marked.get() }

        #[unsafe(method_id(attributedSubstringForProposedRange:actualRange:))]
        unsafe fn substring(&self, _range: NSRange, _actual: *mut NSRange) -> Option<Retained<NSAttributedString>> { None }

        #[unsafe(method_id(validAttributesForMarkedText))]
        fn attributes(&self) -> Retained<NSArray<NSString>> { NSArray::new() }

        #[unsafe(method(firstRectForCharacterRange:actualRange:))]
        unsafe fn first_rect(&self, _range: NSRange, _actual: *mut NSRange) -> NSRect {
            let Some(pane) = self.ivars().pane.borrow().clone() else { return NSRect::ZERO };
            let (x, y, w, h) = pane.cursor_rect_pt();
            let local = NSRect::new(NSPoint::new(f64::from(x), f64::from(y)), NSSize::new(f64::from(w), f64::from(h)));
            let in_window = self.convertRect_toView(local, None);
            match self.window() {
                Some(win) => win.convertRectToScreen(in_window),
                None => NSRect::ZERO,
            }
        }

        #[unsafe(method(characterIndexForPoint:))]
        fn character_index(&self, _point: NSPoint) -> usize { NSNotFound as usize }
    }
);

impl InputView {
    pub fn new(mtm: MainThreadMarker) -> Retained<Self> {
        let this = Self::alloc(mtm).set_ivars(Ivars::default());
        // SAFETY: NSView's designated initializer.
        unsafe { msg_send![super(this), init] }
    }

    pub fn set_pane(&self, pane: Option<Arc<PaneCore>>) {
        *self.ivars().pane.borrow_mut() = pane;
    }

    fn with_pane(&self, f: impl FnOnce(&PaneCore)) {
        if let Some(p) = self.ivars().pane.borrow().as_ref() {
            f(p);
        }
    }
}

struct PaneInput(Retained<InputView>);

impl NativeComponent for PaneInput {
    fn view(&self) -> Retained<NSView> {
        Retained::into_super(self.0.clone())
    }

    fn set_prop(&mut self, name: &str, value: Option<&JsonValue>) {
        if name == "paneId" {
            let pane = value.and_then(JsonValue::as_str).map(crate::panes::pane);
            *self.0.ivars().pane.borrow_mut() = pane;
        }
    }

    fn command(&mut self, name: &str, _args: &JsonValue) {
        if name == "focus" {
            if std::env::var("SIGO_POC_ACTIVATE").is_ok_and(|v| v == "1") {
                // Benchmark only: bring the PoC to the front so the HID key-to-pixel harness can type into it.
                let mtm = MainThreadMarker::new().expect("main thread");
                #[allow(deprecated)]
                nsh_platform_macos::objc2_app_kit::NSApplication::sharedApplication(mtm).activateIgnoringOtherApps(true);
                if let Some(w) = self.0.window() {
                    w.makeKeyAndOrderFront(None);
                }
            }
            if let Some(w) = self.0.window() {
                let responder: &NSResponder = &self.0;
                w.makeFirstResponder(Some(responder));
            }
        }
    }
}

pub fn register(components: &nsh_platform_macos::Components) {
    components.register(
        NAME,
        Rc::new(|_cx: ComponentContext| -> Box<dyn NativeComponent> {
            let mtm = MainThreadMarker::new().expect("views are made on the main thread");
            Box::new(PaneInput(InputView::new(mtm)))
        }),
    );
}
