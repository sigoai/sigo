//! Typed Desktop keyboard preferences. The discriminants and field names match the
//! persisted v3 backup contract and the keymap package's tagged unions.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum KeyboardHost {
    Desktop,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum KeyboardPlatform {
    Macos,
    Windows,
    Linux,
    Other,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TerminalOptionMode {
    Native,
    LeftAlt,
    RightAlt,
    BothAlt,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum DesktopTerminalExit {
    F12,

    F9,

    Escape,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum ShortcutModifier {
    Control,

    Alt,

    Shift,

    Meta,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum BindingScope {
    Workbench,
    Terminal,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TerminalBindingScope {
    Terminal,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ShortcutTrigger {
    Character {
        key: String,
        modifiers: Vec<ShortcutModifier>,
    },
    Named {
        key: String,
        modifiers: Vec<ShortcutModifier>,
    },
    Physical {
        code: String,
        modifiers: Vec<ShortcutModifier>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum ShortcutOverride {
    Bind {
        action: String,
        scope: BindingScope,
        trigger: ShortcutTrigger,
        #[serde(skip_serializing_if = "Option::is_none")]
        aliases: Option<Vec<ShortcutTrigger>>,
        #[serde(skip_serializing_if = "Option::is_none")]
        allow_program_input: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none")]
        keep_default: Option<bool>,
    },
    Unbound {
        action: String,
        scope: BindingScope,
    },
    Disabled {
        action: String,
        scope: BindingScope,
    },
    Terminal {
        action: String,
        scope: TerminalBindingScope,
        triggers: Vec<ShortcutTrigger>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyboardPreferences {
    pub version: u32,
    pub host: KeyboardHost,
    pub platform: KeyboardPlatform,
    pub auto_copy: bool,
    pub bindings: Vec<ShortcutOverride>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub option_mode: Option<TerminalOptionMode>,
    /// Whether Command pressed twice shows all panes. Absent means it does.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub double_command: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub terminal_exit: Option<DesktopTerminalExit>,
}

impl Default for KeyboardPreferences {
    fn default() -> Self {
        Self {
            version: 3,
            host: KeyboardHost::Desktop,
            platform: KeyboardPlatform::Macos,
            auto_copy: false,
            bindings: Vec::new(),
            option_mode: None,
            double_command: None,
            terminal_exit: None,
        }
    }
}
