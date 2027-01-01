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
    /// Whether Command pressed twice shows all panes. Absent means it does.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub double_command: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub terminal_exit: Option<DesktopTerminalExit>,
}

impl Default for KeyboardPreferences {
    fn default() -> Self {
        client::KeyboardPreferences::default().into()
    }
}

use sigo_command_client as client;

/// TSX and the command client have the same closed sets of names. Each match is exhaustive, so a
/// variant that only one of the two has does not compile.
macro_rules! same_variants {
    ($name:ident { $($variant:ident),+ $(,)? }) => {
        impl From<$name> for client::$name {
            fn from(value: $name) -> Self {
                match value {
                    $($name::$variant => Self::$variant,)+
                }
            }
        }

        impl From<client::$name> for $name {
            fn from(value: client::$name) -> Self {
                match value {
                    $(client::$name::$variant => Self::$variant,)+
                }
            }
        }
    };
}

same_variants!(KeyboardHost { Desktop });
same_variants!(KeyboardPlatform {
    Macos,
    Windows,
    Linux,
    Other
});
same_variants!(TerminalOptionMode {
    Native,
    LeftAlt,
    RightAlt,
    BothAlt
});
same_variants!(DesktopTerminalExit { F12, F9, Escape });
same_variants!(ShortcutModifier {
    Control,
    Alt,
    Shift,
    Meta
});
same_variants!(BindingScope {
    Workbench,
    Terminal
});
same_variants!(TerminalBindingScope { Terminal });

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
            double_command: value.double_command,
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
            double_command: value.double_command,
            terminal_exit: value.terminal_exit.map(Into::into),
        }
    }
}
