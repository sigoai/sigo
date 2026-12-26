//! Typed Desktop keyboard preferences. The discriminants and field names match the
//! persisted v3 backup contract and the keymap package's tagged unions.

use nsh_core::prelude::{JsObject, PropEnum};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, PropEnum)]
#[serde(rename_all = "camelCase")]
pub enum KeyboardHost {
    Desktop,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, PropEnum)]
#[serde(rename_all = "camelCase")]
pub enum KeyboardPlatform {
    Macos,
    Windows,
    Linux,
    Other,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, PropEnum)]
#[serde(rename_all = "camelCase")]
pub enum TerminalOptionMode {
    Native,
    LeftAlt,
    RightAlt,
    BothAlt,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, PropEnum)]
pub enum DesktopTerminalExit {
    #[prop(rename = "F12")]
    F12,
    #[prop(rename = "F9")]
    F9,
    #[prop(rename = "Escape")]
    Escape,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, PropEnum)]
pub enum ShortcutModifier {
    #[prop(rename = "Control")]
    Control,
    #[prop(rename = "Alt")]
    Alt,
    #[prop(rename = "Shift")]
    Shift,
    #[prop(rename = "Meta")]
    Meta,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, PropEnum)]
#[serde(rename_all = "camelCase")]
pub enum BindingScope {
    Workbench,
    Terminal,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, PropEnum)]
#[serde(rename_all = "camelCase")]
pub enum TerminalBindingScope {
    Terminal,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(tag = "kind", rename_all = "camelCase")]
#[prop(tag = "kind")]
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

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[prop(tag = "kind")]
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

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct KeyboardPreferences {
    pub version: u32,
    pub host: KeyboardHost,
    pub platform: KeyboardPlatform,
    pub auto_copy: bool,
    pub bindings: Vec<ShortcutOverride>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub option_mode: Option<TerminalOptionMode>,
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
            terminal_exit: None,
        }
    }
}

use sigo_command_client as client;

impl From<KeyboardHost> for client::KeyboardHost {
    fn from(value: KeyboardHost) -> Self {
        match value {
            KeyboardHost::Desktop => Self::Desktop,
        }
    }
}

impl From<client::KeyboardHost> for KeyboardHost {
    fn from(value: client::KeyboardHost) -> Self {
        match value {
            client::KeyboardHost::Desktop => Self::Desktop,
        }
    }
}

impl From<KeyboardPlatform> for client::KeyboardPlatform {
    fn from(value: KeyboardPlatform) -> Self {
        match value {
            KeyboardPlatform::Macos => Self::Macos,
            KeyboardPlatform::Windows => Self::Windows,
            KeyboardPlatform::Linux => Self::Linux,
            KeyboardPlatform::Other => Self::Other,
        }
    }
}

impl From<client::KeyboardPlatform> for KeyboardPlatform {
    fn from(value: client::KeyboardPlatform) -> Self {
        match value {
            client::KeyboardPlatform::Macos => Self::Macos,
            client::KeyboardPlatform::Windows => Self::Windows,
            client::KeyboardPlatform::Linux => Self::Linux,
            client::KeyboardPlatform::Other => Self::Other,
        }
    }
}

impl From<TerminalOptionMode> for client::TerminalOptionMode {
    fn from(value: TerminalOptionMode) -> Self {
        match value {
            TerminalOptionMode::Native => Self::Native,
            TerminalOptionMode::LeftAlt => Self::LeftAlt,
            TerminalOptionMode::RightAlt => Self::RightAlt,
            TerminalOptionMode::BothAlt => Self::BothAlt,
        }
    }
}

impl From<client::TerminalOptionMode> for TerminalOptionMode {
    fn from(value: client::TerminalOptionMode) -> Self {
        match value {
            client::TerminalOptionMode::Native => Self::Native,
            client::TerminalOptionMode::LeftAlt => Self::LeftAlt,
            client::TerminalOptionMode::RightAlt => Self::RightAlt,
            client::TerminalOptionMode::BothAlt => Self::BothAlt,
        }
    }
}

impl From<DesktopTerminalExit> for client::DesktopTerminalExit {
    fn from(value: DesktopTerminalExit) -> Self {
        match value {
            DesktopTerminalExit::F12 => Self::F12,
            DesktopTerminalExit::F9 => Self::F9,
            DesktopTerminalExit::Escape => Self::Escape,
        }
    }
}

impl From<client::DesktopTerminalExit> for DesktopTerminalExit {
    fn from(value: client::DesktopTerminalExit) -> Self {
        match value {
            client::DesktopTerminalExit::F12 => Self::F12,
            client::DesktopTerminalExit::F9 => Self::F9,
            client::DesktopTerminalExit::Escape => Self::Escape,
        }
    }
}

impl From<ShortcutModifier> for client::ShortcutModifier {
    fn from(value: ShortcutModifier) -> Self {
        match value {
            ShortcutModifier::Control => Self::Control,
            ShortcutModifier::Alt => Self::Alt,
            ShortcutModifier::Shift => Self::Shift,
            ShortcutModifier::Meta => Self::Meta,
        }
    }
}

impl From<client::ShortcutModifier> for ShortcutModifier {
    fn from(value: client::ShortcutModifier) -> Self {
        match value {
            client::ShortcutModifier::Control => Self::Control,
            client::ShortcutModifier::Alt => Self::Alt,
            client::ShortcutModifier::Shift => Self::Shift,
            client::ShortcutModifier::Meta => Self::Meta,
        }
    }
}

impl From<BindingScope> for client::BindingScope {
    fn from(value: BindingScope) -> Self {
        match value {
            BindingScope::Workbench => Self::Workbench,
            BindingScope::Terminal => Self::Terminal,
        }
    }
}

impl From<client::BindingScope> for BindingScope {
    fn from(value: client::BindingScope) -> Self {
        match value {
            client::BindingScope::Workbench => Self::Workbench,
            client::BindingScope::Terminal => Self::Terminal,
        }
    }
}

impl From<TerminalBindingScope> for client::TerminalBindingScope {
    fn from(value: TerminalBindingScope) -> Self {
        match value {
            TerminalBindingScope::Terminal => Self::Terminal,
        }
    }
}

impl From<client::TerminalBindingScope> for TerminalBindingScope {
    fn from(value: client::TerminalBindingScope) -> Self {
        match value {
            client::TerminalBindingScope::Terminal => Self::Terminal,
        }
    }
}

impl From<ShortcutTrigger> for client::ShortcutTrigger {
    fn from(value: ShortcutTrigger) -> Self {
        match value {
            ShortcutTrigger::Character { key, modifiers } => Self::Character {
                key,
                modifiers: modifiers.into_iter().map(Into::into).collect(),
            },
            ShortcutTrigger::Named { key, modifiers } => Self::Named {
                key,
                modifiers: modifiers.into_iter().map(Into::into).collect(),
            },
            ShortcutTrigger::Physical { code, modifiers } => Self::Physical {
                code,
                modifiers: modifiers.into_iter().map(Into::into).collect(),
            },
        }
    }
}

impl From<client::ShortcutTrigger> for ShortcutTrigger {
    fn from(value: client::ShortcutTrigger) -> Self {
        match value {
            client::ShortcutTrigger::Character { key, modifiers } => Self::Character {
                key,
                modifiers: modifiers.into_iter().map(Into::into).collect(),
            },
            client::ShortcutTrigger::Named { key, modifiers } => Self::Named {
                key,
                modifiers: modifiers.into_iter().map(Into::into).collect(),
            },
            client::ShortcutTrigger::Physical { code, modifiers } => Self::Physical {
                code,
                modifiers: modifiers.into_iter().map(Into::into).collect(),
            },
        }
    }
}

impl From<ShortcutOverride> for client::ShortcutOverride {
    fn from(value: ShortcutOverride) -> Self {
        match value {
            ShortcutOverride::Bind {
                action,
                scope,
                trigger,
                aliases,
                allow_program_input,
                keep_default,
            } => Self::Bind {
                action,
                scope: scope.into(),
                trigger: trigger.into(),
                aliases: aliases.map(|items| items.into_iter().map(Into::into).collect()),
                allow_program_input,
                keep_default,
            },
            ShortcutOverride::Unbound { action, scope } => Self::Unbound {
                action,
                scope: scope.into(),
            },
            ShortcutOverride::Disabled { action, scope } => Self::Disabled {
                action,
                scope: scope.into(),
            },
            ShortcutOverride::Terminal {
                action,
                scope,
                triggers,
            } => Self::Terminal {
                action,
                scope: scope.into(),
                triggers: triggers.into_iter().map(Into::into).collect(),
            },
        }
    }
}

impl From<client::ShortcutOverride> for ShortcutOverride {
    fn from(value: client::ShortcutOverride) -> Self {
        match value {
            client::ShortcutOverride::Bind {
                action,
                scope,
                trigger,
                aliases,
                allow_program_input,
                keep_default,
            } => Self::Bind {
                action,
                scope: scope.into(),
                trigger: trigger.into(),
                aliases: aliases.map(|items| items.into_iter().map(Into::into).collect()),
                allow_program_input,
                keep_default,
            },
            client::ShortcutOverride::Unbound { action, scope } => Self::Unbound {
                action,
                scope: scope.into(),
            },
            client::ShortcutOverride::Disabled { action, scope } => Self::Disabled {
                action,
                scope: scope.into(),
            },
            client::ShortcutOverride::Terminal {
                action,
                scope,
                triggers,
            } => Self::Terminal {
                action,
                scope: scope.into(),
                triggers: triggers.into_iter().map(Into::into).collect(),
            },
        }
    }
}

impl From<KeyboardPreferences> for client::KeyboardPreferences {
    fn from(value: KeyboardPreferences) -> Self {
        Self {
            version: value.version,
            host: value.host.into(),
            platform: value.platform.into(),
            auto_copy: value.auto_copy,
            bindings: value.bindings.into_iter().map(Into::into).collect(),
            option_mode: value.option_mode.map(Into::into),
            terminal_exit: value.terminal_exit.map(Into::into),
        }
    }
}

impl From<client::KeyboardPreferences> for KeyboardPreferences {
    fn from(value: client::KeyboardPreferences) -> Self {
        Self {
            version: value.version,
            host: value.host.into(),
            platform: value.platform.into(),
            auto_copy: value.auto_copy,
            bindings: value.bindings.into_iter().map(Into::into).collect(),
            option_mode: value.option_mode.map(Into::into),
            terminal_exit: value.terminal_exit.map(Into::into),
        }
    }
}
