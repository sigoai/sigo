/// Editor keystrokes that MUST NEVER be registered with `when: "always"` so TipTap / native text
/// fields keep formatting and editing shortcuts (ADR-0087 Gate 4, SIGO-1057, SIGO-1059).
pub const EDITOR_PROTECTED_KEYSTROKES: &[&str] = &[
    "cmd+b",
    "cmd+i",
    "cmd+u",
    "cmd+z",
    "shift+cmd+z",
    "cmd+a",
    "cmd+c",
    "cmd+v",
    "cmd+x",
];

/// macOS platform-reserved keystrokes that NSH `keymap.bind` rejects and cannot be configured.
pub const MACOS_RESERVED_KEYSTROKES: &[&str] =
    &["cmd+q", "cmd+h", "alt+cmd+h", "cmd+m", "ctrl+cmd+f"];

/// Checks whether a canonical NSH keystroke is an editor-protected shortcut that must NEVER be
/// registered with `when: "always"` (ADR-0087 Gate 4).
#[must_use]
pub fn is_editor_protected_keystroke(keystroke: &str) -> bool {
    let normalized = normalize_keystroke(keystroke);
    EDITOR_PROTECTED_KEYSTROKES.contains(&normalized.as_str())
}

/// Checks whether a canonical NSH keystroke is platform-reserved by macOS and NSH (`keymap.bind` throws).
#[must_use]
pub fn is_macos_reserved_keystroke(keystroke: &str) -> bool {
    let normalized = normalize_keystroke(keystroke);
    MACOS_RESERVED_KEYSTROKES.contains(&normalized.as_str())
}

/// Normalizes an NSH keystroke into canonical `ctrl+alt+shift+cmd+<key>` order.
#[must_use]
pub fn normalize_keystroke(raw: &str) -> String {
    let lower = raw.trim().to_ascii_lowercase();
    if lower.is_empty() {
        return String::new();
    }
    let parts: Vec<&str> = lower.split('+').collect();
    let Some((&key_part, mod_parts)) = parts.split_last() else {
        return String::new();
    };
    let mut ctrl = false;
    let mut alt = false;
    let mut shift = false;
    let mut cmd = false;
    for part in mod_parts {
        match *part {
            "ctrl" | "control" => ctrl = true,
            "alt" | "option" | "opt" => alt = true,
            "shift" => shift = true,
            "cmd" | "command" | "meta" | "super" | "mod" | "cmdorctrl" => cmd = true,
            _ => {}
        }
    }
    let mut out = String::new();
    if ctrl {
        out.push_str("ctrl+");
    }
    if alt {
        out.push_str("alt+");
    }
    if shift {
        out.push_str("shift+");
    }
    if cmd {
        out.push_str("cmd+");
    }
    let normalized_key = match key_part {
        "plus" => "=",
        "return" => "enter",
        "esc" => "escape",
        "arrowup" => "up",
        "arrowdown" => "down",
        "arrowleft" => "left",
        "arrowright" => "right",
        other => other,
    };
    out.push_str(normalized_key);
    out
}
