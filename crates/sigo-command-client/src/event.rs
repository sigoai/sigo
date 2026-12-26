use crate::normalize_keystroke;
use serde::Deserialize;
use sigo_terminal_client::{KeyAction, KeyInput, KeyMods, keys};
use sigo_types::id::PaneId;
use std::collections::BTreeMap;

/// Key transition dispatched over the automation seam. Modifiers are normalized at the boundary.
#[derive(Debug, Clone, Deserialize)]
#[serde(from = "BrowserEvent")]
pub struct ShortcutKeyEvent {
    pub phase: String,
    pub key: String,
    pub code: String,
    pub modifiers: KeyMods,
    pub repeat: bool,
    pub composing: bool,
    pub focus: String,
    pub pane_id: Option<PaneId>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BrowserEvent {
    #[serde(default = "default_event_phase")]
    phase: String,
    key: String,
    #[serde(default)]
    code: String,
    #[serde(flatten)]
    modifiers: BTreeMap<String, bool>,
    #[serde(default)]
    repeat: bool,
    #[serde(default)]
    composing: bool,
    #[serde(default = "default_focus_surface")]
    focus: String,
    #[serde(default)]
    pane_id: Option<PaneId>,
}

fn default_event_phase() -> String {
    "keyDown".to_owned()
}

fn default_focus_surface() -> String {
    "terminal".to_owned()
}

impl From<BrowserEvent> for ShortcutKeyEvent {
    fn from(event: BrowserEvent) -> Self {
        let mut modifiers = KeyMods::NONE;
        for (name, bit) in [
            ("ctrl", KeyMods::CTRL),
            ("alt", KeyMods::ALT),
            ("shift", KeyMods::SHIFT),
            ("meta", KeyMods::SUPER),
        ] {
            if event.modifiers.get(name) == Some(&true) {
                modifiers = modifiers.union(bit);
            }
        }
        Self {
            phase: event.phase,
            key: event.key,
            code: event.code,
            modifiers,
            repeat: event.repeat,
            composing: event.composing,
            focus: event.focus,
            pane_id: event.pane_id,
        }
    }
}

pub fn event_to_canonical_keystroke(event: &ShortcutKeyEvent) -> String {
    let mut out = String::new();
    if event.modifiers.contains(KeyMods::CTRL) {
        out.push_str("ctrl+");
    }
    if event.modifiers.contains(KeyMods::ALT) {
        out.push_str("alt+");
    }
    if event.modifiers.contains(KeyMods::SHIFT) {
        out.push_str("shift+");
    }
    if event.modifiers.contains(KeyMods::SUPER) {
        out.push_str("cmd+");
    }
    let key = match event.key.as_str() {
        " " => String::from("space"),
        "+" => String::from("="),
        "ArrowUp" => String::from("up"),
        "ArrowDown" => String::from("down"),
        "ArrowLeft" => String::from("left"),
        "ArrowRight" => String::from("right"),
        other => other.to_ascii_lowercase(),
    };
    out.push_str(&key);
    normalize_keystroke(&out)
}

pub fn encode_and_send_terminal_key(
    pane: &sigo_terminal_client::TerminalPane,
    event: &ShortcutKeyEvent,
) -> bool {
    let mods = event.modifiers;
    let code_str = if event.code.is_empty() {
        event.key.as_str()
    } else {
        event.code.as_str()
    };
    let (key, unshifted) = key_from_dom_code_or_key(code_str, &event.key);
    let action = if event.repeat {
        KeyAction::Repeat
    } else {
        KeyAction::Press
    };
    let press_bytes = pane.send_key_with_pane_option(&KeyInput {
        action,
        key,
        mods,
        consumed_mods: KeyMods::NONE,
        composing: false,
        text: if event.modifiers.contains(KeyMods::CTRL) || event.modifiers.contains(KeyMods::SUPER)
        {
            ""
        } else {
            event.key.as_str()
        },
        unshifted_codepoint: unshifted,
    });
    // Emit matching key release for Kitty enhanced keyboard mode (`DP-114`).
    let release_bytes = pane.send_key_with_pane_option(&KeyInput {
        action: KeyAction::Release,
        key,
        mods,
        consumed_mods: KeyMods::NONE,
        composing: false,
        text: "",
        unshifted_codepoint: unshifted,
    });
    press_bytes > 0 || release_bytes > 0
}

fn key_from_dom_code_or_key(code: &str, key: &str) -> (i32, u32) {
    let macos_code = match code {
        "KeyA" | "a" | "A" => Some(0_u16),
        "KeyB" | "b" | "B" => Some(11),
        "KeyC" | "c" | "C" => Some(8),
        "KeyD" | "d" | "D" => Some(2),
        "KeyE" | "e" | "E" => Some(14),
        "KeyF" | "f" | "F" => Some(3),
        "KeyG" | "g" | "G" => Some(5),
        "KeyH" | "h" | "H" => Some(4),
        "KeyI" | "i" | "I" => Some(34),
        "KeyJ" | "j" | "J" => Some(38),
        "KeyK" | "k" | "K" => Some(40),
        "KeyL" | "l" | "L" => Some(37),
        "KeyM" | "m" | "M" => Some(46),
        "KeyN" | "n" | "N" => Some(45),
        "KeyO" | "o" | "O" => Some(31),
        "KeyP" | "p" | "P" => Some(35),
        "KeyQ" | "q" | "Q" => Some(12),
        "KeyR" | "r" | "R" => Some(15),
        "KeyS" | "s" | "S" => Some(1),
        "KeyT" | "t" | "T" => Some(17),
        "KeyU" | "u" | "U" => Some(32),
        "KeyV" | "v" | "V" => Some(9),
        "KeyW" | "w" | "W" => Some(13),
        "KeyX" | "x" | "X" => Some(7),
        "KeyY" | "y" | "Y" => Some(16),
        "KeyZ" | "z" | "Z" => Some(6),
        "Enter" => Some(36),
        "Escape" => Some(53),
        "Tab" => Some(48),
        "Space" | " " => Some(49),
        _ => None,
    };
    if let Some(kc) = macos_code {
        return keys::from_macos_keycode(kc);
    }
    let ch = key.chars().next().unwrap_or('\0') as u32;
    (0, ch)
}
