//! Shortcuts of a focused terminal: `SigoPaneImeView` is the window's first responder, so it
//! decides whether a key is a Sigo command or program input before the IME sees it.

use nsh_platform_macos::objc2::runtime::Sel;
use nsh_platform_macos::objc2::sel;
use nsh_platform_macos::objc2_app_kit::{NSEvent, NSEventModifierFlags, NSResponder};
use sigo_terminal_client::{
    CtrlVDecision, KeyAction, KeyInput, KeyMods, KeyboardAccessMode, TerminalPane, keys,
};

use crate::appkit::pane::ime::{SigoPaneImeView, accepts_terminal_input};
use crate::appkit::pane::pointer::mods_from_flags;
use crate::shortcuts::normalize_keystroke;
use crate::terminal_keys::{TerminalKeyCommand, TerminalKeyRoute};

const KEY_ENTER: u16 = 36;
const KEY_ESCAPE: u16 = 53;
const KEY_V: u16 = 9;

impl SigoPaneImeView {
    /// `performKeyEquivalent:` visits every view of the window, so only the focused terminal answers.
    pub(super) fn handle_key_equivalent(&self, event: &NSEvent) -> bool {
        if !event
            .modifierFlags()
            .contains(NSEventModifierFlags::Command)
        {
            return false;
        }
        let responder: &NSResponder = self;
        let focused = self
            .window()
            .and_then(|window| window.firstResponder())
            .is_some_and(|first| std::ptr::eq(responder, &raw const *first));
        focused && self.route_key(event)
    }

    /// Runs the Sigo command of `event`, or returns `false` for program input.
    pub(super) fn route_key(&self, event: &NSEvent) -> bool {
        // An input method owns every key while it composes.
        if self.is_composing() {
            return false;
        }
        let Some(pane) = self.terminal_pane() else {
            return false;
        };
        let mods = mods_from_flags(event.modifierFlags());
        let key_code = event.keyCode();
        // While Scratch claims this terminal's input, no key may reach or change this pane.
        let claimed = crate::scratch::capture_should_claim(Some(pane.pane_id()));

        // Exact Shift+Escape leaves terminal input to review output (`DP-101`).
        if key_code == KEY_ESCAPE && mods == KeyMods::SHIFT {
            if !claimed {
                set_keyboard_access(&pane, KeyboardAccessMode::Output);
            }
            return true;
        }

        let route = keystroke(event)
            .and_then(|stroke| {
                crate::shortcuts_handle().ok().map(|shortcuts| {
                    shortcuts.terminal_key_route(&stroke, pane.search_snapshot().open)
                })
            })
            .unwrap_or(TerminalKeyRoute::Unbound);
        match route {
            TerminalKeyRoute::Terminal(command) => {
                if !event.isARepeat() || command.repeats() {
                    if claimed {
                        self.run_claimed_command(&pane, command);
                    } else {
                        self.run_terminal_command(&pane, command, event);
                    }
                }
                return true;
            }
            TerminalKeyRoute::Workbench { action, repeat } => {
                if (!event.isARepeat() || repeat)
                    && let Ok(shortcuts) = crate::shortcuts_handle()
                {
                    shortcuts.request_terminal_command(action);
                }
                return true;
            }
            TerminalKeyRoute::Program | TerminalKeyRoute::Unbound => {}
        }

        // `handle_key_down` hands program input to Scratch.
        if claimed {
            return false;
        }

        // An open search takes one Escape even when the terminal has the keyboard, so that closing
        // it cannot interrupt an agent (decision 0083).
        if key_code == KEY_ESCAPE && mods == KeyMods::NONE && pane.dismiss_search() {
            sync_workbench();
            return true;
        }

        // Output review keeps every program key; Enter resumes input.
        if pane.keyboard_access() == KeyboardAccessMode::Output {
            if mods.contains(KeyMods::SUPER) {
                return false;
            }
            if key_code == KEY_ENTER && mods == KeyMods::NONE {
                set_keyboard_access(&pane, KeyboardAccessMode::Input);
            }
            return true;
        }

        if route == TerminalKeyRoute::Program && mods.contains(KeyMods::SUPER) {
            send_command_key(&pane, event);
            return true;
        }

        // A Remote machine cannot read this Mac's pasteboard, so Ctrl+V uploads the image
        // (`DP-085..087`, `DP-089`).
        if key_code == KEY_V
            && mods == KeyMods::CTRL
            && pane.decide_ctrl_v(false) == CtrlVDecision::InterceptForRemoteImagePaste
        {
            self.paste_clipboard();
            return true;
        }
        false
    }

    pub(super) fn copy_selection(&self) -> bool {
        self.terminal_pane().is_some_and(|pane| {
            crate::workbench_handles().is_ok_and(|(_, workbench)| {
                workbench.interactions().copy_selection(&pane).is_some()
            })
        })
    }

    pub(super) fn paste_clipboard(&self) {
        if self.is_composing() {
            return;
        }
        let Some(pane) = self.terminal_pane() else {
            return;
        };
        if crate::scratch::capture_paste(Some(pane.pane_id())) {
            return;
        }
        if let Ok((_, workbench)) = crate::workbench_handles()
            && let Err(error) = workbench.paste_into_pane(&pane)
        {
            tracing::warn!(%error, "terminal paste failed");
        }
    }

    pub(super) fn validates_menu_action(&self, action: Option<Sel>) -> bool {
        let Some(pane) = self.terminal_pane() else {
            return false;
        };
        if action == Some(sel!(copy:)) {
            pane.has_selection()
        } else if action == Some(sel!(paste:)) {
            !self.is_composing()
                && (crate::scratch::capture_should_claim(Some(pane.pane_id()))
                    || accepts_terminal_input(&pane))
        } else {
            true
        }
    }

    /// Sends typed input to Scratch; the other commands have no target until it is ready.
    fn run_claimed_command(&self, pane: &TerminalPane, command: TerminalKeyCommand) {
        match command {
            TerminalKeyCommand::Paste => self.paste_clipboard(),
            TerminalKeyCommand::Edit(edit) => {
                if let Ok(text) = std::str::from_utf8(edit.readline_bytes()) {
                    let _ = crate::scratch::capture_text(Some(pane.pane_id()), text);
                }
            }
            TerminalKeyCommand::Copy
            | TerminalKeyCommand::Search
            | TerminalKeyCommand::StepSearch(_)
            | TerminalKeyCommand::Redraw
            | TerminalKeyCommand::StepFont(_)
            | TerminalKeyCommand::Scroll(_) => {}
        }
    }

    fn run_terminal_command(
        &self,
        pane: &TerminalPane,
        command: TerminalKeyCommand,
        event: &NSEvent,
    ) {
        match command {
            // Without a selection the program may want the chord (Kitty keyboard, `DP-092`).
            TerminalKeyCommand::Copy => {
                if !self.copy_selection() {
                    send_command_key(pane, event);
                }
            }
            TerminalKeyCommand::Paste => self.paste_clipboard(),
            TerminalKeyCommand::Search => {
                let _ = pane.open_search();
                sync_workbench();
            }
            TerminalKeyCommand::StepSearch(direction) => {
                let _ = if direction < 0 {
                    pane.search_prev()
                } else {
                    pane.search_next()
                };
                sync_workbench();
            }
            TerminalKeyCommand::Redraw => {
                let _ = pane.trigger_redraw();
            }
            TerminalKeyCommand::StepFont(direction) => {
                if let Ok((_, workbench)) = crate::workbench_handles() {
                    let _ = workbench.step_terminal_font_size(direction);
                }
            }
            TerminalKeyCommand::Scroll(target) => {
                target.apply(pane);
                sync_workbench();
            }
            TerminalKeyCommand::Edit(edit) => {
                if types_into(pane) {
                    let _ = pane.send_edit_key(edit, &key_input(event));
                }
            }
        }
    }
}

/// Encodes a Command chord; the legacy protocol has no bytes for one, so nothing is sent.
fn send_command_key(pane: &TerminalPane, event: &NSEvent) {
    if types_into(pane) {
        let _ = pane.send_key_with_pane_option(&key_input(event));
    }
}

fn types_into(pane: &TerminalPane) -> bool {
    pane.keyboard_access() == KeyboardAccessMode::Input && accepts_terminal_input(pane)
}

fn set_keyboard_access(pane: &TerminalPane, mode: KeyboardAccessMode) {
    pane.set_keyboard_access(mode);
    sync_workbench();
}

fn sync_workbench() {
    if let Ok((_, workbench)) = crate::workbench_handles() {
        let _ = workbench.sync_snapshot();
    }
}

fn key_input(event: &NSEvent) -> KeyInput<'static> {
    let (key, unshifted_codepoint) = keys::from_macos_keycode(event.keyCode());
    KeyInput {
        action: if event.isARepeat() {
            KeyAction::Repeat
        } else {
            KeyAction::Press
        },
        key,
        mods: mods_from_flags(event.modifierFlags()),
        consumed_mods: KeyMods::NONE,
        composing: false,
        text: "",
        unshifted_codepoint,
    }
}

/// Canonical keystroke of `event`, matching NSH's own rule: the letter the layout types, the US
/// digit row under Command or Control, and the US key where the layout types no ASCII.
pub(crate) fn keystroke(event: &NSEvent) -> Option<String> {
    let flags = event.modifierFlags();
    let mut stroke = String::new();
    for (flag, name) in [
        (NSEventModifierFlags::Control, "ctrl+"),
        (NSEventModifierFlags::Option, "alt+"),
        (NSEventModifierFlags::Shift, "shift+"),
        (NSEventModifierFlags::Command, "cmd+"),
    ] {
        if flags.contains(flag) {
            stroke.push_str(name);
        }
    }
    if let Some(name) = named_key(event.keyCode()) {
        stroke.push_str(name);
        return Some(stroke);
    }
    let held = flags.contains(NSEventModifierFlags::Command)
        || flags.contains(NSEventModifierFlags::Control);
    let us_key =
        char::from_u32(keys::from_macos_keycode(event.keyCode()).1).filter(char::is_ascii_graphic);
    let first = |text: Option<String>| text.and_then(|text| text.chars().next());
    let delivered = first(
        event
            .charactersIgnoringModifiers()
            .map(|text| text.to_string()),
    );
    let character = us_key
        .filter(|key| held && key.is_ascii_digit())
        .or_else(|| delivered.filter(char::is_ascii_alphabetic))
        .or_else(|| {
            let typed = if flags.contains(NSEventModifierFlags::Shift) {
                first(
                    event
                        .charactersByApplyingModifiers(NSEventModifierFlags::empty())
                        .map(|text| text.to_string()),
                )
            } else {
                delivered
            };
            typed.filter(char::is_ascii_graphic)
        })
        .or(us_key)?;
    // `+` is the keystroke separator; its key is `=`.
    stroke.push(if character == '+' {
        '='
    } else {
        character.to_ascii_lowercase()
    });
    Some(normalize_keystroke(&stroke))
}

fn named_key(key_code: u16) -> Option<&'static str> {
    Some(match key_code {
        36 | 76 => "enter",
        48 => "tab",
        49 => "space",
        51 => "backspace",
        53 => "escape",
        115 => "home",
        116 => "pageup",
        117 => "delete",
        119 => "end",
        121 => "pagedown",
        123 => "left",
        124 => "right",
        125 => "down",
        126 => "up",
        122 => "f1",
        120 => "f2",
        99 => "f3",
        118 => "f4",
        96 => "f5",
        97 => "f6",
        98 => "f7",
        100 => "f8",
        101 => "f9",
        109 => "f10",
        103 => "f11",
        111 => "f12",
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use nsh_platform_macos::objc2_app_kit::NSEventType;
    use nsh_platform_macos::objc2_foundation::{NSPoint, NSString};

    fn stroke(text: &str, key_code: u16, flags: NSEventModifierFlags) -> Option<String> {
        let text = NSString::from_str(text);
        let event = NSEvent::keyEventWithType_location_modifierFlags_timestamp_windowNumber_context_characters_charactersIgnoringModifiers_isARepeat_keyCode(
            NSEventType::KeyDown,
            NSPoint::new(0.0, 0.0),
            flags,
            0.0,
            0,
            None,
            &text,
            &text,
            false,
            key_code,
        )
        .unwrap();
        keystroke(&event)
    }

    #[test]
    fn keystrokes_follow_the_layout_letter_and_fall_back_to_the_us_key() {
        let command = NSEventModifierFlags::Command;
        assert_eq!(stroke("v", 9, command).as_deref(), Some("cmd+v"));
        // Dvorak types `k` on the US V key.
        assert_eq!(stroke("k", 9, command).as_deref(), Some("cmd+k"));
        // A Cyrillic layout types no ASCII letter there.
        assert_eq!(stroke("\u{43c}", 9, command).as_deref(), Some("cmd+v"));
        assert_eq!(
            stroke("T", 17, command | NSEventModifierFlags::Shift).as_deref(),
            Some("shift+cmd+t")
        );
        // AZERTY types `&` on the 1 key.
        assert_eq!(stroke("&", 18, command).as_deref(), Some("cmd+1"));
        assert_eq!(
            stroke("\u{f702}", 123, command).as_deref(),
            Some("cmd+left")
        );
        assert_eq!(stroke("+", 69, command).as_deref(), Some("cmd+="));
    }
}
