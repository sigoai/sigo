use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;
use crate::{DEFAULT_FONT_FAMILY, DEFAULT_FONT_SIZE_PX, OptionAsAlt, TerminalFontSettings};

/// Persisted terminal text, color, and input settings (`DP-080`, `DP-102`, `NT-08`, `NT-10`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PersistedTerminalSettings {
    pub font_family: String,
    pub font_size_px: f32,
    /// `"false"` (native), `"left"`, `"right"`, `"true"` (both sides as Alt).
    pub option_as_alt: String,
    pub secure_keyboard_entry_manual: bool,
    /// `"sigo"`, `"contrast"`, `"paper"`, or `"theme"`.
    pub color_scheme: String,
    pub copy_on_select: bool,
}

/// Terminal color choices, matching `TERMINAL_SCHEME_NAMES` in `@sigo/design-tokens`.
pub(super) const COLOR_SCHEMES: [&str; 4] = ["sigo", "contrast", "paper", "theme"];

impl Default for PersistedTerminalSettings {
    fn default() -> Self {
        Self {
            font_family: String::from(DEFAULT_FONT_FAMILY),
            font_size_px: DEFAULT_FONT_SIZE_PX,
            option_as_alt: String::from("true"),
            secure_keyboard_entry_manual: false,
            color_scheme: String::from("theme"),
            copy_on_select: false,
        }
    }
}

impl PersistedTerminalSettings {
    #[must_use]
    pub fn font_settings(&self) -> TerminalFontSettings {
        TerminalFontSettings::normalized(self.font_family.clone(), self.font_size_px)
    }

    #[must_use]
    pub fn option_as_alt_mode(&self) -> OptionAsAlt {
        parse_option_as_alt(&self.option_as_alt)
    }
}

/// Parses canonical string representation of macOS Option-as-Alt mode (`TerminalOptionSettings`).
#[must_use]
pub fn parse_option_as_alt(raw: &str) -> OptionAsAlt {
    match raw.trim().to_ascii_lowercase().as_str() {
        "false" | "native" | "none" => OptionAsAlt::False,
        "left" | "leftalt" | "left_alt" => OptionAsAlt::Left,
        "right" | "rightalt" | "right_alt" => OptionAsAlt::Right,
        _ => OptionAsAlt::True,
    }
}

/// Formats `OptionAsAlt` as canonical string.
#[must_use]
pub const fn format_option_as_alt(mode: OptionAsAlt) -> &'static str {
    match mode {
        OptionAsAlt::False => "false",
        OptionAsAlt::Left => "left",
        OptionAsAlt::Right => "right",
        OptionAsAlt::True => "true",
    }
}

pub(super) fn load_settings_file(path: &Path) -> Option<PersistedTerminalSettings> {
    let raw = fs::read_to_string(path).ok()?;
    serde_json::from_str(&raw).ok()
}

pub(super) fn save_settings(path: &Path, settings: &PersistedTerminalSettings) {
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(json) = serde_json::to_string_pretty(settings)
        && fs::write(path, json).is_ok()
    {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
        }
    }
}
