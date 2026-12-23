//! `SigoPaneImeView`: dedicated child `NSView` implementing `NSTextInputClient` for each
//! `sigo.pane` surface (SIGO-1052, ADR-0087 section 4, ADR-0013 single-commit semantics).
//!
//! Marked text is rendered by `sigo-terminal-renderer` at the VT cursor in the terminal font,
//! `firstRectForCharacterRange:actualRange:` answers from the live VT cursor in Cocoa screen
//! coordinates so the macOS candidate window follows the cursor, and every composition commits
//! exactly once with zero duplicate commits in vim or Claude Code.

use std::cell::{Cell, RefCell};
use std::sync::Arc;

use nsh_platform_macos::objc2::rc::Retained;
use nsh_platform_macos::objc2::runtime::{AnyObject, Sel};
use nsh_platform_macos::objc2::{
    DefinedClass, MainThreadMarker, MainThreadOnly, Message, define_class, msg_send,
};
use nsh_platform_macos::objc2_app_kit::{
    NSEvent, NSEventModifierFlags, NSMenuItem, NSTextInputClient, NSView,
};
use nsh_platform_macos::objc2_foundation::{
    NSArray, NSAttributedString, NSAttributedStringKey, NSNotFound, NSPoint, NSRange,
    NSRangePointer, NSRect, NSSize, NSString, NSUInteger,
};
use sigo_terminal_client::{KeyAction, KeyInput, KeyMods, OptionAsAlt, TerminalPane, keys};
use sigo_terminal_renderer::preedit::{PreeditComposition, cell_at_utf16_offset};

use crate::appkit::pane::render_thread::{CursorMetricsSnapshot, PaneRenderShared};

/// Captured key metadata during an active AppKit `keyDown:` -> `interpretKeyEvents:` call.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct ImeKeyContext {
    pub(crate) key_code: u16,
    pub(crate) mods: KeyMods,
    pub(crate) action: KeyAction,
}

/// Decision made at the entry of `keyDown:`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum KeyDownDecision {
    /// Forward unhandled Command (`SUPER`) shortcuts up the AppKit responder chain.
    ForwardToSuper,
    /// Encode Control or Option-as-Alt shortcuts directly when not composing.
    SendKeyDirect(ImeKeyContext),
    /// Hand the event to AppKit's `interpretKeyEvents:` (`NSTextInputContext`).
    InterpretWithIme,
}

/// Resulting action from `NSTextInputClient::insertText:replacementRange:`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum ImeCommitAction {
    /// Empty string outside composition: do nothing.
    Noop,
    /// Empty string ended composition: clear preedit overlay without writing to PTY.
    ClearPreeditOnly,
    /// Commit exact UTF-8 text directly to the PTY once (ADR-0013 single-commit semantics).
    CommitText { text: String, clear_preedit: bool },
    /// Plain single-ASCII keystroke outside composition: encode through `sigo-vt::KeyEncoder`.
    EncodeKey {
        key_ctx: ImeKeyContext,
        text: String,
    },
}

/// Local view-space rectangle (flipped top-left origin, in Cocoa points).
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct LocalRect {
    pub(crate) x: f64,
    pub(crate) y: f64,
    pub(crate) width: f64,
    pub(crate) height: f64,
}

/// Pure, unit-testable `NSTextInputClient` state machine enforcing single-commit semantics.
#[derive(Default, Debug)]
pub(crate) struct ImeSession {
    marked_text: Option<String>,
    marked_utf16_len: usize,
    selected_utf16: Option<(usize, usize)>,
    in_key_down: bool,
    was_composing_at_key_down: bool,
    handled_in_key_down: bool,
    current_key: Option<ImeKeyContext>,
}

impl ImeSession {
    pub(crate) fn begin_key_down(&mut self, ctx: ImeKeyContext) -> KeyDownDecision {
        if ctx.mods.contains(KeyMods::SUPER) {
            return KeyDownDecision::ForwardToSuper;
        }
        let composing = self.has_marked_text();
        // Control and Option-as-Alt bypass the IME when no composition is active.
        if !composing && (ctx.mods.contains(KeyMods::CTRL) || ctx.mods.contains(KeyMods::ALT)) {
            return KeyDownDecision::SendKeyDirect(ctx);
        }
        self.in_key_down = true;
        self.was_composing_at_key_down = composing;
        self.handled_in_key_down = false;
        self.current_key = Some(ctx);
        KeyDownDecision::InterpretWithIme
    }

    pub(crate) fn end_key_down(&mut self) {
        self.in_key_down = false;
        self.was_composing_at_key_down = false;
        self.handled_in_key_down = false;
        self.current_key = None;
    }

    pub(crate) fn set_marked_text(
        &mut self,
        text: String,
        sel_location: usize,
        sel_length: usize,
    ) -> Option<PreeditComposition> {
        if self.in_key_down {
            self.handled_in_key_down = true;
        }
        let utf16_len = text.encode_utf16().count();
        if utf16_len == 0 {
            self.marked_text = None;
            self.marked_utf16_len = 0;
            self.selected_utf16 = None;
            return None;
        }
        let loc = sel_location.min(utf16_len);
        let len = sel_length.min(utf16_len.saturating_sub(loc));
        self.marked_text = Some(text.clone());
        self.marked_utf16_len = utf16_len;
        self.selected_utf16 = Some((loc, len));
        Some(PreeditComposition::new(text, Some((loc, len))))
    }

    /// Clears marked text while preserving `was_composing_at_key_down` until `end_key_down` so an
    /// IME that calls `unmarkText` immediately before `insertText:` in the same `Return`/`Space`
    /// `keyDown:` still commits text once without leaking the confirming key.
    pub(crate) fn unmark_text(&mut self) -> bool {
        let had = self.marked_text.take().is_some();
        self.marked_utf16_len = 0;
        self.selected_utf16 = None;
        had
    }

    pub(crate) fn insert_text(&mut self, text: String) -> ImeCommitAction {
        let was_composing = self.has_marked_text() || self.was_composing_at_key_down;
        self.marked_text = None;
        self.marked_utf16_len = 0;
        self.selected_utf16 = None;
        if self.in_key_down {
            self.handled_in_key_down = true;
        }
        if text.is_empty() {
            return if was_composing {
                ImeCommitAction::ClearPreeditOnly
            } else {
                ImeCommitAction::Noop
            };
        }
        // Any IME commit, async insertion (candidate click/dictation/emoji picker), non-ASCII
        // character, or multi-character string goes directly as UTF-8 bytes exactly once.
        let direct_text =
            was_composing || !self.in_key_down || !text.is_ascii() || text.chars().count() > 1;
        if direct_text {
            return ImeCommitAction::CommitText {
                text,
                clear_preedit: was_composing,
            };
        }
        match self.current_key {
            Some(key_ctx) => ImeCommitAction::EncodeKey { key_ctx, text },
            None => ImeCommitAction::CommitText {
                text,
                clear_preedit: false,
            },
        }
    }

    /// Handles `doCommandBySelector:` for non-character keys (`Enter`, `Backspace`, `Escape`,
    /// arrows) only when no IME action occurred during this `keyDown:`.
    pub(crate) fn do_command_by_selector(&mut self) -> Option<ImeKeyContext> {
        if !self.in_key_down
            || self.handled_in_key_down
            || self.has_marked_text()
            || self.was_composing_at_key_down
        {
            return None;
        }
        self.handled_in_key_down = true;
        self.current_key
    }

    pub(crate) fn has_marked_text(&self) -> bool {
        self.marked_utf16_len > 0
    }

    pub(crate) fn marked_range(&self) -> Option<(usize, usize)> {
        self.has_marked_text().then_some((0, self.marked_utf16_len))
    }

    pub(crate) fn selected_range(&self) -> Option<(usize, usize)> {
        if self.has_marked_text() {
            self.selected_utf16.or(Some((self.marked_utf16_len, 0)))
        } else {
            None
        }
    }

    pub(crate) fn preedit_composition(&self) -> Option<PreeditComposition> {
        self.marked_text
            .as_ref()
            .filter(|t| !t.is_empty())
            .map(|text| PreeditComposition::new(text.clone(), self.selected_utf16))
    }

    pub(crate) fn attributed_substring(
        &self,
        location: usize,
        length: usize,
    ) -> Option<(String, usize, usize)> {
        let text = self.marked_text.as_deref()?;
        if location >= self.marked_utf16_len || length == 0 {
            return None;
        }
        let end = location.saturating_add(length).min(self.marked_utf16_len);
        let units: Vec<u16> = text.encode_utf16().collect();
        let slice = units.get(location..end)?;
        let substring = String::from_utf16_lossy(slice);
        Some((substring, location, end - location))
    }

    /// Computes the flipped view-local rectangle for `firstRectForCharacterRange:actualRange:`
    /// from the live VT cursor and cell metrics.
    pub(crate) fn local_rect_for_range(
        &self,
        location: usize,
        length: usize,
        metrics: CursorMetricsSnapshot,
    ) -> (LocalRect, (usize, usize)) {
        let comp = self.preedit_composition();
        let effective_loc = if comp.is_some() {
            location.min(self.marked_utf16_len)
        } else {
            0
        };
        let (col, row, span_cols) = cell_at_utf16_offset(
            comp.as_ref(),
            (metrics.cursor_col, metrics.cursor_row),
            metrics.cols.max(1),
            metrics.rows.max(1),
            effective_loc,
        );
        let cw = f64::from(metrics.cell_width_pt.max(1.0));
        let ch = f64::from(metrics.cell_height_pt.max(1.0));
        let rect = LocalRect {
            x: f64::from(metrics.padding.x) + f64::from(col) * cw,
            y: f64::from(metrics.padding.top) + f64::from(row) * ch,
            width: cw * f64::from(span_cols.max(1)),
            height: ch,
        };
        let actual_len = if comp.is_some() {
            length.min(self.marked_utf16_len.saturating_sub(effective_loc))
        } else {
            0
        };
        (rect, (effective_loc, actual_len))
    }
}

enum CompositionOwner {
    Live,
    Pending { pane_id: String, secure: bool },
}

pub(crate) struct ImeIvars {
    pane: RefCell<Option<Arc<TerminalPane>>>,
    shared: Arc<PaneRenderShared>,
    session: RefCell<ImeSession>,
    focus_on_attach: Cell<bool>,
    composition_owner: RefCell<Option<CompositionOwner>>,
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

fn extract_ns_text(obj: &AnyObject) -> String {
    if let Some(attr) = obj.downcast_ref::<NSAttributedString>() {
        return attr.string().to_string();
    }
    if let Some(ns_str) = obj.downcast_ref::<NSString>() {
        return ns_str.to_string();
    }
    String::new()
}

fn ns_range_not_found() -> NSRange {
    NSRange::new(NSNotFound.cast_unsigned(), 0)
}

define_class!(
    #[unsafe(super(NSView))]
    #[thread_kind = MainThreadOnly]
    #[name = "SigoDesktopPaneImeView"]
    #[ivars = ImeIvars]
    pub(crate) struct SigoPaneImeView;

    impl SigoPaneImeView {
        #[unsafe(method(acceptsFirstResponder))]
        fn accepts_first_responder(&self) -> bool {
            true
        }

        #[unsafe(method(isFlipped))]
        fn is_flipped(&self) -> bool {
            true
        }

        #[unsafe(method_id(hitTest:))]
        fn hit_test(&self, _point: NSPoint) -> Option<Retained<NSView>> {
            // Transparent to pointer, scroll, and drag-and-drop hit testing so `SigoPaneInputView`
            // receives all non-IME pointer events cleanly.
            None
        }

        #[unsafe(method(viewDidMoveToWindow))]
        fn did_move_to_window(&self) {
            // SAFETY: Invokes the superclass lifecycle method on the AppKit main thread.
            let _: () = unsafe { msg_send![super(self), viewDidMoveToWindow] };
            if self.window().is_some() && self.ivars().focus_on_attach.replace(false) {
                self.request_focus();
            }
        }

        #[unsafe(method(becomeFirstResponder))]
        fn become_first_responder(&self) -> bool {
            self.with_pane(|pane| pane.set_focused(true));
            true
        }

        #[unsafe(method(resignFirstResponder))]
        fn resign_first_responder(&self) -> bool {
            let unmarked = self.ivars().session.borrow_mut().unmark_text();
            if unmarked {
                self.ivars().shared.set_preedit(None);
            }
            self.with_pane(|pane| pane.set_focused(false));
            true
        }

        #[unsafe(method(keyDown:))]
        fn key_down(&self, event: &NSEvent) {
            self.handle_key_down(event);
        }

        /// Takes Command shortcuts before the menu bar while this terminal owns the keyboard.
        #[unsafe(method(performKeyEquivalent:))]
        fn perform_key_equivalent(&self, event: &NSEvent) -> bool {
            self.handle_key_equivalent(event)
        }

        /// Edit > Copy.
        #[unsafe(method(copy:))]
        fn copy_action(&self, _sender: Option<&AnyObject>) {
            self.copy_selection();
        }

        /// Edit > Paste.
        #[unsafe(method(paste:))]
        fn paste_action(&self, _sender: Option<&AnyObject>) {
            self.paste_clipboard();
        }

        #[unsafe(method(validateMenuItem:))]
        fn validate_menu_item(&self, item: &NSMenuItem) -> bool {
            self.validates_menu_action(item.action())
        }
    }

    // SAFETY: Every Objective-C method matches Apple's `NSTextInputClient` protocol signature.
    unsafe impl NSTextInputClient for SigoPaneImeView {
        #[unsafe(method(insertText:replacementRange:))]
        unsafe fn insert_text(&self, string: &AnyObject, _replacement_range: NSRange) {
            let text = extract_ns_text(string);
            if !text.is_empty() {
                let source = self
                    .ivars()
                    .pane
                    .borrow()
                    .as_ref()
                    .map(|pane| pane.pane_id().to_owned());
                if crate::scratch::capture_text(source.as_deref(), &text) {
                    let _ = self.ivars().session.borrow_mut().unmark_text();
                    self.ivars().shared.set_preedit(None);
                    return;
                }
            }
            let owns_composition = self.ivars().composition_owner.borrow_mut().take();
            let interpreting = self.ivars().session.borrow().current_key.is_some();
            let action = self.ivars().session.borrow_mut().insert_text(text);
            let owns_composition_is_pending = matches!(&owns_composition, Some(CompositionOwner::Pending { .. }));
            let route = owns_composition.or_else(|| self.composition_owner());
            if let Some(CompositionOwner::Pending { pane_id, secure }) = route {
                self.ivars().shared.set_preedit(None);
                // InterpretKeyEvents and a marked-text composition are explicit text sources.
                // An unowned async insertion can be paste or another AppKit service.
                if interpreting || owns_composition_is_pending {
                    match action {
                        ImeCommitAction::CommitText { text, .. } | ImeCommitAction::EncodeKey { text, .. } => {
                            if let Ok((_, layout)) = crate::layout_handles() {
                                self.with_pane(|pane| layout.commit_pending_text(&pane_id, &text, pane, secure));
                            }
                        }
                        _ => {}
                    }
                }
                super::resume_split_responder(&pane_id);
                return;
            }
            match action {
                ImeCommitAction::Noop => {}
                ImeCommitAction::ClearPreeditOnly => {
                    self.ivars().shared.set_preedit(None);
                }
                ImeCommitAction::CommitText {
                    text,
                    clear_preedit,
                } => {
                    if clear_preedit {
                        self.ivars().shared.set_preedit(None);
                    }
                    self.with_pane(|pane| {
                        if accepts_terminal_input(pane) {
                            let _ = pane.send_text(&text);
                        }
                    });
                }
                ImeCommitAction::EncodeKey { key_ctx, text } => {
                    self.send_encoded_key(key_ctx, &text);
                }
            }
        }

        #[unsafe(method(doCommandBySelector:))]
        unsafe fn do_command(&self, _selector: Sel) {
            let key_ctx = self.ivars().session.borrow_mut().do_command_by_selector();
            if let Some(ctx) = key_ctx {
                self.send_encoded_key(ctx, "");
            }
        }

        #[unsafe(method(setMarkedText:selectedRange:replacementRange:))]
        unsafe fn set_marked_text(
            &self,
            string: &AnyObject,
            selected_range: NSRange,
            _replacement_range: NSRange,
        ) {
            let text = extract_ns_text(string);
            if !text.is_empty() && self.ivars().composition_owner.borrow().is_none() {
                let owner = self.composition_owner().unwrap_or(CompositionOwner::Live);
                self.ivars().composition_owner.replace(Some(owner));
            }
            let preedit = self.ivars().session.borrow_mut().set_marked_text(
                text,
                selected_range.location,
                selected_range.length,
            );
            self.ivars().shared.set_preedit(preedit);
        }

        #[unsafe(method(unmarkText))]
        fn unmark_text(&self) {
            let unmarked = self.ivars().session.borrow_mut().unmark_text();
            if unmarked {
                self.ivars().shared.set_preedit(None);
            }
        }

        #[unsafe(method(selectedRange))]
        fn selected_range(&self) -> NSRange {
            match self.ivars().session.borrow().selected_range() {
                Some((loc, len)) => NSRange::new(loc, len),
                None => ns_range_not_found(),
            }
        }

        #[unsafe(method(markedRange))]
        fn marked_range(&self) -> NSRange {
            match self.ivars().session.borrow().marked_range() {
                Some((loc, len)) => NSRange::new(loc, len),
                None => ns_range_not_found(),
            }
        }

        #[unsafe(method(hasMarkedText))]
        fn has_marked_text(&self) -> bool {
            self.ivars().session.borrow().has_marked_text()
        }

        #[unsafe(method_id(attributedSubstringForProposedRange:actualRange:))]
        unsafe fn attributed_substring(
            &self,
            range: NSRange,
            actual_range: NSRangePointer,
        ) -> Option<Retained<NSAttributedString>> {
            let found = self
                .ivars()
                .session
                .borrow()
                .attributed_substring(range.location, range.length);
            found.map(|(substring, loc, len)| {
                if !actual_range.is_null() {
                    // SAFETY: Caller guarantees `actual_range` is a valid writable `NSRange` pointer when non-null.
                    unsafe {
                        *actual_range = NSRange::new(loc, len);
                    }
                }
                let ns_str = NSString::from_str(&substring);
                NSAttributedString::from_nsstring(&ns_str)
            })
        }

        #[unsafe(method_id(validAttributesForMarkedText))]
        fn valid_attributes(&self) -> Retained<NSArray<NSAttributedStringKey>> {
            NSArray::new()
        }

        #[unsafe(method(firstRectForCharacterRange:actualRange:))]
        unsafe fn first_rect(
            &self,
            range: NSRange,
            actual_range: NSRangePointer,
        ) -> NSRect {
            let metrics = self.ivars().shared.cursor_metrics();
            let (local_rect, (loc, len)) = self
                .ivars()
                .session
                .borrow()
                .local_rect_for_range(range.location, range.length, metrics);
            if !actual_range.is_null() {
                // SAFETY: Caller guarantees `actual_range` is a valid writable `NSRange` pointer when non-null.
                unsafe {
                    *actual_range = NSRange::new(loc, len);
                }
            }
            let local = NSRect::new(
                NSPoint::new(local_rect.x, local_rect.y),
                NSSize::new(local_rect.width, local_rect.height),
            );
            let in_window = self.convertRect_toView(local, None);
            match self.window() {
                Some(win) => win.convertRectToScreen(in_window),
                None => local,
            }
        }

        #[unsafe(method(characterIndexForPoint:))]
        fn character_index(&self, _point: NSPoint) -> NSUInteger {
            NSNotFound.cast_unsigned()
        }
    }
);

impl SigoPaneImeView {
    pub(crate) fn new(mtm: MainThreadMarker, shared: Arc<PaneRenderShared>) -> Retained<Self> {
        let this = Self::alloc(mtm).set_ivars(ImeIvars {
            pane: RefCell::new(None),
            shared,
            session: RefCell::new(ImeSession::default()),
            focus_on_attach: Cell::new(false),
            composition_owner: RefCell::new(None),
        });
        // SAFETY: `NSView`'s designated initializer `init`.
        unsafe { msg_send![super(this), init] }
    }

    /// Makes the terminal the keyboard responder when NSH attaches its native view.
    pub(crate) fn request_focus(&self) {
        if let Some(window) = self.window() {
            self.ivars().focus_on_attach.set(false);
            let pane = self.ivars().pane.borrow().clone();
            let scratch_target = pane
                .as_ref()
                .is_some_and(|pane| crate::scratch::scratch_pane_should_focus(pane.pane_id()));
            if let Some(pane) = pane
                && !scratch_target
                && let Ok((_, layout)) = crate::layout_handles()
                && layout.selected_pane().is_some_and(|id| {
                    pane.pane_id() != crate::layout::PEEK_PANE_ID && id != pane.pane_id()
                        || super::holds_split_composition(pane.pane_id())
                })
            {
                return;
            }
            window.makeFirstResponder(Some(self));
        } else {
            self.ivars().focus_on_attach.set(true);
        }
    }

    pub(crate) fn cancel_pending_focus(&self) {
        self.ivars().focus_on_attach.set(false);
    }

    pub(crate) fn set_pane(&self, pane: Option<Arc<TerminalPane>>) {
        let unmarked = self.ivars().session.borrow_mut().unmark_text();
        if unmarked {
            self.ivars().shared.set_preedit(None);
        }
        self.ivars().composition_owner.replace(None);
        *self.ivars().pane.borrow_mut() = pane;
    }

    fn composition_owner(&self) -> Option<CompositionOwner> {
        let pane = self.ivars().pane.borrow().clone()?;
        let (_, layout) = crate::layout_handles().ok()?;
        let pane_id = layout.pending_text_owner(pane.pane_id())?;
        Some(CompositionOwner::Pending {
            pane_id,
            secure: layout.pending_text_is_secure(&pane),
        })
    }

    pub(super) fn holds_composition_for(&self, id: &str) -> bool {
        self.ivars().session.borrow().has_marked_text()
            && matches!(&*self.ivars().composition_owner.borrow(),
                Some(CompositionOwner::Pending { pane_id, .. }) if pane_id == id)
    }

    pub(crate) fn handle_key_down(&self, event: &NSEvent) {
        if self.route_key(event) {
            return;
        }
        let ctx = ImeKeyContext {
            key_code: event.keyCode(),
            mods: mods_from_flags(event.modifierFlags()),
            action: if event.isARepeat() {
                KeyAction::Repeat
            } else {
                KeyAction::Press
            },
        };
        if ctx.key_code == 36
            && ctx.mods == KeyMods::SUPER
            && crate::scratch::capture_should_open_as_pane(
                self.ivars()
                    .pane
                    .borrow()
                    .as_ref()
                    .map(|pane| pane.pane_id().to_owned())
                    .as_deref(),
            )
        {
            crate::scratch::capture_open_as_pane();
            return;
        }
        // Release the `RefMut` guard before calling into AppKit (`interpretKeyEvents:`) or
        // `end_key_down()`, because `interpretKeyEvents:` synchronously re-enters
        // `NSTextInputClient` callbacks (`selectedRange`, `insertText:`, etc.).
        let decision = self.ivars().session.borrow_mut().begin_key_down(ctx);
        match decision {
            KeyDownDecision::ForwardToSuper => {
                // SAFETY: Forwards unhandled Command key events to `NSView`'s superclass `keyDown:`.
                let _: () = unsafe { msg_send![super(self), keyDown: event] };
            }
            KeyDownDecision::SendKeyDirect(key_ctx) => {
                self.send_encoded_key(key_ctx, "");
            }
            KeyDownDecision::InterpretWithIme => {
                if !self.ivars().session.borrow().has_marked_text() {
                    self.ivars().composition_owner.replace(None);
                }
                let events = NSArray::from_retained_slice(&[event.retain()]);
                self.interpretKeyEvents(&events);
                self.ivars().session.borrow_mut().end_key_down();
                if ctx.key_code == 53 && !self.ivars().session.borrow().has_marked_text() {
                    let owner = self.ivars().composition_owner.borrow_mut().take();
                    if let Some(CompositionOwner::Pending { pane_id, .. }) = owner {
                        super::resume_split_responder(&pane_id);
                    }
                }
            }
        }
    }

    fn send_encoded_key(&self, ctx: ImeKeyContext, text: &str) {
        let source = self
            .ivars()
            .pane
            .borrow()
            .as_ref()
            .map(|pane| pane.pane_id().to_owned());
        if crate::scratch::capture_should_claim(source.as_deref()) {
            if let Some(captured) = capture_key_text(ctx.key_code) {
                let _ = crate::scratch::capture_text(source.as_deref(), captured);
            }
            return;
        }
        let (key, unshifted) = keys::from_macos_keycode(ctx.key_code);
        self.with_pane(|pane| {
            if !accepts_terminal_input(pane) {
                return;
            }
            let _ = pane.send_key(
                &KeyInput {
                    action: ctx.action,
                    key,
                    mods: ctx.mods,
                    consumed_mods: KeyMods::NONE,
                    composing: false,
                    text,
                    unshifted_codepoint: unshifted,
                },
                OptionAsAlt::True,
            );
        });
    }

    /// The terminal this view types into.
    pub(super) fn terminal_pane(&self) -> Option<Arc<TerminalPane>> {
        self.ivars().pane.borrow().clone()
    }

    /// Whether an input method is composing, which then owns every key.
    pub(super) fn is_composing(&self) -> bool {
        self.ivars().session.borrow().has_marked_text()
    }

    fn with_pane(&self, f: impl FnOnce(&TerminalPane)) {
        let pane = self.terminal_pane();
        if let Some(pane) = pane {
            f(&pane);
        }
    }
}

/// Maps non-character keys routed through `doCommandBySelector:` to terminal bytes while Scratch
/// captures input during `opening` (`SIGO-1189`).
fn capture_key_text(key_code: u16) -> Option<&'static str> {
    match key_code {
        36 | 76 => Some("\r"),
        51 => Some("\u{7f}"),
        48 => Some("\t"),
        123 => Some("\u{1b}[D"),
        124 => Some("\u{1b}[C"),
        125 => Some("\u{1b}[B"),
        126 => Some("\u{1b}[A"),
        115 => Some("\u{1b}[H"),
        119 => Some("\u{1b}[F"),
        116 => Some("\u{1b}[5~"),
        121 => Some("\u{1b}[6~"),
        _ => None,
    }
}

pub(super) fn accepts_terminal_input(pane: &TerminalPane) -> bool {
    !crate::layout_handles()
        .is_ok_and(|(_, layout)| layout.blocks_pending_pane_input(pane.pane_id()))
}

/// Test-only (`--features automation`) main-thread bridge allowing Playwright E2E specs to invoke
/// real `NSTextInputClient` selectors on live `SigoPaneImeView` instances and inspect screen rects.
#[cfg(feature = "automation")]
pub(crate) mod automation_bridge {
    use std::collections::HashMap;
    use std::ffi::c_void;
    use std::ptr;
    use std::sync::{LazyLock, Mutex};

    use nsh_platform_macos::objc2::runtime::AnyObject;
    use nsh_platform_macos::objc2::{DefinedClass, MainThreadMarker, sel};
    use nsh_platform_macos::objc2_app_kit::NSTextInputClient;
    use nsh_platform_macos::objc2_foundation::{NSNotFound, NSRange, NSRect, NSString};
    use serde::{Deserialize, Serialize};
    use sigo_terminal_client::{KeyAction, KeyMods};

    use super::{ImeKeyContext, SigoPaneImeView};

    static LIVE_IME_VIEWS: LazyLock<Mutex<HashMap<String, usize>>> =
        LazyLock::new(|| Mutex::new(HashMap::new()));

    /// Registers a live main-thread `SigoPaneImeView` pointer for `pane_id`.
    pub(crate) fn register(pane_id: &str, view: &SigoPaneImeView) {
        let ptr_addr = ptr::from_ref(view) as usize;
        LIVE_IME_VIEWS
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .insert(pane_id.to_owned(), ptr_addr);
    }

    /// Unregisters `pane_id` before the owning `SigoPaneImeView` drops on the main thread.
    pub(crate) fn unregister(pane_id: &str, view: &SigoPaneImeView) {
        let ptr_addr = ptr::from_ref(view) as usize;
        let mut map = LIVE_IME_VIEWS
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if map.get(pane_id).copied() == Some(ptr_addr) {
            map.remove(pane_id);
        }
    }

    #[derive(Clone, Debug, Deserialize)]
    #[serde(tag = "action", rename_all = "camelCase")]
    pub(crate) enum ImeAutomationCommand {
        State,
        SetMarkedText {
            text: String,
            #[serde(default)]
            selection_location: usize,
            #[serde(default)]
            selection_length: usize,
        },
        UnmarkText,
        InsertText {
            text: String,
        },
        /// Simulates a full macOS Pinyin/WeType Return-confirm `keyDown:` calling optional
        /// `unmarkText`, `insertText:`, and a stray `doCommandBySelector:(insertNewline:)`.
        CommitWithStrayCommand {
            text: String,
            #[serde(default)]
            unmark_first: bool,
        },
        /// Simulates pressing Escape while composing (`setMarkedText("")` + `cancelOperation:`).
        CancelPreeditKey,
        FirstRect {
            #[serde(default)]
            location: usize,
            #[serde(default)]
            length: usize,
        },
    }

    #[derive(Clone, Debug, Serialize)]
    #[serde(rename_all = "camelCase")]
    pub(crate) struct RectJson {
        pub(crate) x: f64,
        pub(crate) y: f64,
        pub(crate) width: f64,
        pub(crate) height: f64,
    }

    impl From<NSRect> for RectJson {
        fn from(r: NSRect) -> Self {
            Self {
                x: r.origin.x,
                y: r.origin.y,
                width: r.size.width,
                height: r.size.height,
            }
        }
    }

    #[derive(Clone, Debug, Serialize)]
    #[serde(rename_all = "camelCase")]
    pub(crate) struct ImeAutomationSnapshot {
        pub(crate) has_marked_text: bool,
        pub(crate) marked_range: Option<[usize; 2]>,
        pub(crate) selected_range: Option<[usize; 2]>,
        pub(crate) preedit_text: String,
        pub(crate) cursor_col: u16,
        pub(crate) cursor_row: u16,
        pub(crate) cols: u16,
        pub(crate) rows: u16,
        pub(crate) cell_width_pt: f32,
        pub(crate) cell_height_pt: f32,
        pub(crate) first_rect_screen: RectJson,
        pub(crate) first_rect_local: RectJson,
        pub(crate) actual_range: [usize; 2],
        pub(crate) window_frame: Option<RectJson>,
    }

    fn run_on_main_thread<F: FnOnce() -> R + Send, R: Send>(f: F) -> Option<R> {
        unsafe extern "C" {
            static _dispatch_main_q: c_void;
            fn dispatch_sync_f(
                queue: *const c_void,
                context: *mut c_void,
                work: extern "C" fn(*mut c_void),
            );
        }
        struct Context<F, R> {
            func: Option<F>,
            result: Option<R>,
        }
        extern "C" fn trampoline<F: FnOnce() -> R, R>(ctx: *mut c_void) {
            // SAFETY: `ctx` points to the stack-pinned `Context<F, R>` valid for the duration of `dispatch_sync_f`.
            let state = unsafe { &mut *ctx.cast::<Context<F, R>>() };
            if let Some(f) = state.func.take() {
                state.result = Some(f());
            }
        }
        if MainThreadMarker::new().is_some() {
            return Some(f());
        }
        let mut ctx = Context {
            func: Some(f),
            result: None,
        };
        // SAFETY: `dispatch_sync_f` blocks until `trampoline` completes on `_dispatch_main_q`,
        // so `ctx` stays alive and exclusively borrowed for the entire call.
        unsafe {
            dispatch_sync_f(
                ptr::addr_of!(_dispatch_main_q),
                ptr::addr_of_mut!(ctx).cast::<c_void>(),
                trampoline::<F, R>,
            );
        }
        ctx.result
    }

    fn range_to_option(range: NSRange) -> Option<[usize; 2]> {
        if range.location == NSNotFound.cast_unsigned() {
            None
        } else {
            Some([range.location, range.length])
        }
    }

    /// Executes `command` against the live `SigoPaneImeView` for `pane_id` on the AppKit main thread.
    pub(crate) fn dispatch(
        pane_id: String,
        command: ImeAutomationCommand,
    ) -> Option<ImeAutomationSnapshot> {
        run_on_main_thread(move || {
            let ptr_addr = LIVE_IME_VIEWS
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .get(&pane_id)
                .copied()?;
            let view_ptr = ptr_addr as *const SigoPaneImeView;
            // SAFETY: `LIVE_IME_VIEWS` is only mutated on the main thread during attach/detach/drop,
            // and this closure executes synchronously on the main thread while the entry is present.
            let view = unsafe { &*view_ptr };

            let (mut query_loc, mut query_len) = (0_usize, 0_usize);
            match command {
                ImeAutomationCommand::State => {}
                ImeAutomationCommand::SetMarkedText {
                    text,
                    selection_location,
                    selection_length,
                } => {
                    let ns = NSString::from_str(&text);
                    let any: &AnyObject = &ns;
                    // SAFETY: `any` is a valid `NSString` matching `NSTextInputClient`.
                    unsafe {
                        view.setMarkedText_selectedRange_replacementRange(
                            any,
                            NSRange::new(selection_location, selection_length),
                            NSRange::new(NSNotFound.cast_unsigned(), 0),
                        );
                    }
                }
                ImeAutomationCommand::UnmarkText => {
                    view.unmarkText();
                }
                ImeAutomationCommand::InsertText { text } => {
                    let ns = NSString::from_str(&text);
                    let any: &AnyObject = &ns;
                    // SAFETY: `any` is a valid `NSString` matching `NSTextInputClient`.
                    unsafe {
                        view.insertText_replacementRange(
                            any,
                            NSRange::new(NSNotFound.cast_unsigned(), 0),
                        );
                    }
                }
                ImeAutomationCommand::CommitWithStrayCommand { text, unmark_first } => {
                    // Simulate macOS Return keyCode (0x24 = 36) confirming an active IME composition.
                    let _ = view
                        .ivars()
                        .session
                        .borrow_mut()
                        .begin_key_down(ImeKeyContext {
                            key_code: 36,
                            mods: KeyMods::NONE,
                            action: KeyAction::Press,
                        });
                    if unmark_first {
                        view.unmarkText();
                    }
                    let ns = NSString::from_str(&text);
                    let any: &AnyObject = &ns;
                    // SAFETY: `any` is a valid `NSString` matching `NSTextInputClient`.
                    unsafe {
                        view.insertText_replacementRange(
                            any,
                            NSRange::new(NSNotFound.cast_unsigned(), 0),
                        );
                    }
                    // SAFETY: `sel!(insertNewline:)` is a valid `NSResponder` command selector.
                    unsafe { view.doCommandBySelector(sel!(insertNewline:)) };
                    view.ivars().session.borrow_mut().end_key_down();
                }
                ImeAutomationCommand::CancelPreeditKey => {
                    // Simulate macOS Escape keyCode (0x35 = 53) canceling marked text.
                    let _ = view
                        .ivars()
                        .session
                        .borrow_mut()
                        .begin_key_down(ImeKeyContext {
                            key_code: 53,
                            mods: KeyMods::NONE,
                            action: KeyAction::Press,
                        });
                    let empty = NSString::from_str("");
                    let any: &AnyObject = &empty;
                    // SAFETY: `any` is a valid `NSString` matching `NSTextInputClient`.
                    unsafe {
                        view.setMarkedText_selectedRange_replacementRange(
                            any,
                            NSRange::new(0, 0),
                            NSRange::new(NSNotFound.cast_unsigned(), 0),
                        );
                    }
                    // SAFETY: `sel!(cancelOperation:)` is a valid `NSResponder` command selector.
                    unsafe { view.doCommandBySelector(sel!(cancelOperation:)) };
                    view.ivars().session.borrow_mut().end_key_down();
                }
                ImeAutomationCommand::FirstRect { location, length } => {
                    query_loc = location;
                    query_len = length;
                }
            }

            let mut actual = NSRange::new(0, 0);
            // SAFETY: `&mut actual` is a valid stack pointer for `actualRange:`.
            let screen_rect = unsafe {
                view.firstRectForCharacterRange_actualRange(
                    NSRange::new(query_loc, query_len),
                    ptr::addr_of_mut!(actual),
                )
            };
            let metrics = view.ivars().shared.cursor_metrics();
            let (local_rect, _) = view
                .ivars()
                .session
                .borrow()
                .local_rect_for_range(query_loc, query_len, metrics);
            let preedit_text = view
                .ivars()
                .shared
                .preedit()
                .map(|p| p.text)
                .unwrap_or_default();
            let window_frame = view.window().map(|win| RectJson::from(win.frame()));

            Some(ImeAutomationSnapshot {
                has_marked_text: view.hasMarkedText(),
                marked_range: range_to_option(view.markedRange()),
                selected_range: range_to_option(view.selectedRange()),
                preedit_text,
                cursor_col: metrics.cursor_col,
                cursor_row: metrics.cursor_row,
                cols: metrics.cols,
                rows: metrics.rows,
                cell_width_pt: metrics.cell_width_pt,
                cell_height_pt: metrics.cell_height_pt,
                first_rect_screen: RectJson::from(screen_rect),
                first_rect_local: RectJson {
                    x: local_rect.x,
                    y: local_rect.y,
                    width: local_rect.width,
                    height: local_rect.height,
                },
                actual_range: [actual.location, actual.length],
                window_frame,
            })
        })
        .flatten()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::appkit::pane::render_thread::GridPadding;

    fn press(key_code: u16, mods: KeyMods) -> ImeKeyContext {
        ImeKeyContext {
            key_code,
            mods,
            action: KeyAction::Press,
        }
    }

    #[test]
    fn pinyin_preedit_and_single_commit_suppresses_stray_return_command() {
        let mut ime = ImeSession::default();
        assert!(!ime.has_marked_text());
        assert_eq!(ime.marked_range(), None);
        assert_eq!(ime.selected_range(), None);

        // User types 'n', 'i' -> IME calls setMarkedText("ni", (2, 0)).
        assert_eq!(
            ime.begin_key_down(press(45, KeyMods::NONE)),
            KeyDownDecision::InterpretWithIme
        );
        let pre = ime
            .set_marked_text(String::from("ni"), 2, 0)
            .expect("marked text should exist");
        assert_eq!(pre.text, "ni");
        assert_eq!(pre.selection_utf16, Some((2, 0)));
        assert!(ime.has_marked_text());
        assert_eq!(ime.marked_range(), Some((0, 2)));
        assert_eq!(ime.selected_range(), Some((2, 0)));
        ime.end_key_down();

        // User presses Return (keyCode 36) to confirm "你好":
        // Simulate WeType / macOS Pinyin calling unmarkText -> insertText("你好") -> stray doCommandBySelector(insertNewline:).
        assert_eq!(
            ime.begin_key_down(press(36, KeyMods::NONE)),
            KeyDownDecision::InterpretWithIme
        );
        assert!(ime.unmark_text());
        assert!(!ime.has_marked_text());
        let commit = ime.insert_text(String::from("你好"));
        assert_eq!(
            commit,
            ImeCommitAction::CommitText {
                text: String::from("你好"),
                clear_preedit: true,
            }
        );
        // Stray doCommandBySelector in the same keyDown must be suppressed (zero duplicate newline in vim / Claude Code).
        assert_eq!(ime.do_command_by_selector(), None);
        ime.end_key_down();

        assert!(!ime.has_marked_text());
        assert_eq!(ime.marked_range(), None);
        assert_eq!(ime.selected_range(), None);
    }

    #[test]
    fn escape_canceling_preedit_clears_marked_text_without_leaking_escape_to_pty() {
        let mut ime = ImeSession::default();
        let _ = ime.set_marked_text(String::from("zhongwen"), 8, 0);
        assert!(ime.has_marked_text());

        // Press Escape (keyCode 53) while composing.
        assert_eq!(
            ime.begin_key_down(press(53, KeyMods::NONE)),
            KeyDownDecision::InterpretWithIme
        );
        assert!(ime.set_marked_text(String::new(), 0, 0).is_none());
        assert!(!ime.has_marked_text());
        // Stray cancelOperation: must NOT send ESC to vim/Claude Code!
        assert_eq!(ime.do_command_by_selector(), None);
        ime.end_key_down();

        // Pressing Escape again when NOT composing sends ESC normally.
        let esc = press(53, KeyMods::NONE);
        assert_eq!(ime.begin_key_down(esc), KeyDownDecision::InterpretWithIme);
        assert_eq!(ime.do_command_by_selector(), Some(esc));
        // Second doCommandBySelector in the same keyDown is ignored.
        assert_eq!(ime.do_command_by_selector(), None);
        ime.end_key_down();
    }

    #[test]
    fn ascii_ctrl_alt_super_and_dead_key_flows_follow_terminal_rules() {
        let mut ime = ImeSession::default();

        // Command+K passes up responder chain.
        assert_eq!(
            ime.begin_key_down(press(40, KeyMods::SUPER)),
            KeyDownDecision::ForwardToSuper
        );

        // Ctrl+C bypasses IME when not composing.
        let ctrl_c = press(8, KeyMods::CTRL);
        assert_eq!(
            ime.begin_key_down(ctrl_c),
            KeyDownDecision::SendKeyDirect(ctrl_c)
        );

        // Plain 'a' key encodes through sigo-vt KeyEncoder.
        let key_a = press(0, KeyMods::NONE);
        assert_eq!(ime.begin_key_down(key_a), KeyDownDecision::InterpretWithIme);
        assert_eq!(
            ime.insert_text(String::from("a")),
            ImeCommitAction::EncodeKey {
                key_ctx: key_a,
                text: String::from("a"),
            }
        );
        ime.end_key_down();

        // Dead key: Option+E sets marked "´", then 'e' commits "é" once as UTF-8 text.
        let _ = ime.set_marked_text(String::from("´"), 0, 1);
        assert_eq!(
            ime.begin_key_down(press(14, KeyMods::NONE)),
            KeyDownDecision::InterpretWithIme
        );
        assert_eq!(
            ime.insert_text(String::from("é")),
            ImeCommitAction::CommitText {
                text: String::from("é"),
                clear_preedit: true,
            }
        );
        ime.end_key_down();

        // Async insertText (e.g., clicking a candidate with mouse outside keyDown) commits once.
        assert_eq!(
            ime.insert_text(String::from("世界")),
            ImeCommitAction::CommitText {
                text: String::from("世界"),
                clear_preedit: false,
            }
        );
    }

    #[test]
    fn first_rect_tracks_vt_cursor_and_wrapped_preedit_utf16_offsets() {
        let mut ime = ImeSession::default();
        let metrics = CursorMetricsSnapshot {
            cursor_col: 4,
            cursor_row: 2,
            cols: 8,
            rows: 10,
            cell_width_pt: 8.5,
            cell_height_pt: 18.0,
            padding: GridPadding {
                x: 8,
                top: 8,
                bottom: 8,
            },
        };

        // Without preedit: rect matches VT cursor cell (4, 2).
        let (rect, actual) = ime.local_rect_for_range(0, 0, metrics);
        assert_eq!(
            rect,
            LocalRect {
                x: 42.0,
                y: 44.0,
                width: 8.5,
                height: 18.0
            }
        );
        assert_eq!(actual, (0, 0));

        // With CJK preedit "你好世界" starting at col 4 of an 8-col grid:
        // "你" -> (4, 2, w2), "好" -> (6, 2, w2), "世" -> wraps to (0, 3, w2), "界" -> (2, 3, w2).
        let _ = ime.set_marked_text(String::from("你好世界"), 2, 1);
        let (rect0, actual0) = ime.local_rect_for_range(0, 1, metrics);
        assert_eq!(
            rect0,
            LocalRect {
                x: 42.0,
                y: 44.0,
                width: 17.0,
                height: 18.0
            }
        );
        assert_eq!(actual0, (0, 1));

        let (rect2, actual2) = ime.local_rect_for_range(2, 1, metrics);
        assert_eq!(
            rect2,
            LocalRect {
                x: 8.0,
                y: 62.0,
                width: 17.0,
                height: 18.0
            }
        );
        assert_eq!(actual2, (2, 1));

        // attributedSubstring slices marked text cleanly.
        assert_eq!(
            ime.attributed_substring(1, 2),
            Some((String::from("好世"), 1, 2))
        );
    }

    #[test]
    fn ime_view_registers_all_required_ns_text_input_client_selectors() {
        use nsh_platform_macos::objc2::{ClassType, sel};

        let cls = SigoPaneImeView::class();
        let required = [
            sel!(acceptsFirstResponder),
            sel!(isFlipped),
            sel!(hitTest:),
            sel!(keyDown:),
            sel!(performKeyEquivalent:),
            sel!(copy:),
            sel!(paste:),
            sel!(validateMenuItem:),
            sel!(insertText:replacementRange:),
            sel!(doCommandBySelector:),
            sel!(setMarkedText:selectedRange:replacementRange:),
            sel!(unmarkText),
            sel!(selectedRange),
            sel!(markedRange),
            sel!(hasMarkedText),
            sel!(attributedSubstringForProposedRange:actualRange:),
            sel!(validAttributesForMarkedText),
            sel!(firstRectForCharacterRange:actualRange:),
            sel!(characterIndexForPoint:),
        ];
        for selector in required {
            assert!(
                cls.instance_method(selector).is_some(),
                "SigoPaneImeView missing Objective-C selector {selector}"
            );
        }
    }
}
