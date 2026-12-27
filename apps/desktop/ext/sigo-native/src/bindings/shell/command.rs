//! Typed commands accepted from the Desktop shell.

use crate::ShellError;
use crate::ShellIntent;
use crate::binding_id::JsId;
use crate::menu_probe::MenuItemId;
use crate::terminal_keys::TerminalScrollTarget;
use nsh_core::prelude::{JsObject, PropEnum};
use serde::{Deserialize, Serialize};
use sigo_types::id::{PaneId, TerminalId};

#[derive(Clone, Copy, Debug, PartialEq, Eq, PropEnum)]
pub enum JsTerminalScrollTarget {
    PageUp,
    PageDown,
    Top,
    Bottom,
}
impl From<JsTerminalScrollTarget> for TerminalScrollTarget {
    fn from(value: JsTerminalScrollTarget) -> Self {
        match value {
            JsTerminalScrollTarget::PageUp => Self::PageUp,
            JsTerminalScrollTarget::PageDown => Self::PageDown,
            JsTerminalScrollTarget::Top => Self::Top,
            JsTerminalScrollTarget::Bottom => Self::Bottom,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, PropEnum)]
#[serde(rename_all = "lowercase")]
pub enum TerminalOptionAsAlt {
    #[serde(rename = "false")]
    #[prop(rename = "false")]
    Off,
    Left,
    Right,
    #[serde(rename = "true")]
    #[prop(rename = "true")]
    Both,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, PropEnum)]
#[serde(rename_all = "lowercase")]
pub enum TerminalColorScheme {
    Sigo,
    Contrast,
    Paper,
    Theme,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, PropEnum)]
#[serde(rename_all = "lowercase")]
pub enum KeyboardAccess {
    Input,
    Output,
}

impl From<&str> for TerminalOptionAsAlt {
    fn from(value: &str) -> Self {
        match value {
            "false" => Self::Off,
            "left" => Self::Left,
            "right" => Self::Right,
            _ => Self::Both,
        }
    }
}

impl From<&str> for TerminalColorScheme {
    fn from(value: &str) -> Self {
        match value {
            "sigo" => Self::Sigo,
            "contrast" => Self::Contrast,
            "paper" => Self::Paper,
            _ => Self::Theme,
        }
    }
}

impl From<&str> for KeyboardAccess {
    fn from(value: &str) -> Self {
        match value {
            "output" => Self::Output,
            _ => Self::Input,
        }
    }
}

#[derive(Debug, JsObject)]
#[prop(tag = "type", exact)]
pub enum ShellCommand {
    SetStatusLabel {
        label: String,
    },
    IncrementCounter,
    SetWindowTitle {
        title: String,
    },
    SetReducedMotion {
        enabled: bool,
    },
    OpenExternal {
        url: String,
    },
    OpenLink {
        url: String,
    },
    TriggerTrayItem {
        id: JsId<MenuItemId>,
    },
    ConnectLocal {
        state_dir: Option<String>,
    },
    MountPane {
        pane_id: JsId<PaneId>,
        terminal_id: Option<JsId<TerminalId>>,
        cols: Option<u16>,
        rows: Option<u16>,
        visible: Option<bool>,
        focused: Option<bool>,
    },
    UnmountPane {
        pane_id: JsId<PaneId>,
    },
    FocusPane {
        pane_id: JsId<PaneId>,
    },
    SetPaneVisibility {
        pane_id: JsId<PaneId>,
        visible: bool,
    },
    SendPaneInput {
        pane_id: JsId<PaneId>,
        text: String,
    },
    SendPaneKey {
        pane_id: JsId<PaneId>,
        code: String,
        text: Option<String>,
        mods: Option<u16>,
    },
    ResizePane {
        pane_id: JsId<PaneId>,
        cols: u16,
        rows: u16,
    },
    CreateLocalTerminal {
        command: Option<String>,
        name: Option<String>,
    },
    SetPaneSearchOpen {
        pane_id: JsId<PaneId>,
        open: bool,
    },
    UpdatePaneSearch {
        pane_id: JsId<PaneId>,
        query: String,
        case_sensitive: bool,
    },
    NavigatePaneSearch {
        pane_id: JsId<PaneId>,
        direction: i16,
    },
    ScrollPaneToBottom {
        pane_id: JsId<PaneId>,
    },
    ScrollPane {
        pane_id: JsId<PaneId>,
        target: JsTerminalScrollTarget,
    },
    SetTerminalFont {
        family: Option<String>,
        size_px: Option<u16>,
    },
    StepTerminalFontSize {
        direction: i16,
    },
    SetTerminalOptionAsAlt {
        mode: TerminalOptionAsAlt,
    },
    SetTerminalColorScheme {
        scheme: TerminalColorScheme,
    },
    SetTerminalCopyOnSelect {
        enabled: bool,
    },
    SetSecureKeyboardEntry {
        enabled: bool,
    },
    RedrawPane {
        pane_id: JsId<PaneId>,
    },
    SetPaneKeyboardAccess {
        pane_id: JsId<PaneId>,
        mode: KeyboardAccess,
    },
    CloseFilePeek,
    TakeControl {
        pane_id: JsId<PaneId>,
    },
    LeaveTerminalView,
    Reset,
}
impl TryFrom<ShellCommand> for ShellIntent {
    type Error = ShellError;

    fn try_from(command: ShellCommand) -> Result<Self, Self::Error> {
        Ok(match command {
            ShellCommand::SetStatusLabel { label } => Self::SetStatusLabel { label },
            ShellCommand::IncrementCounter => Self::IncrementCounter,
            ShellCommand::SetWindowTitle { title } => Self::SetWindowTitle { title },
            ShellCommand::SetReducedMotion { enabled } => Self::SetReducedMotion { enabled },
            ShellCommand::OpenExternal { url } => Self::OpenExternal { url },
            ShellCommand::OpenLink { url } => Self::OpenLink { url },
            ShellCommand::TriggerTrayItem { id } => Self::TriggerTrayItem {
                id: id.into_inner().as_ref().to_owned(),
            },
            ShellCommand::ConnectLocal { state_dir } => Self::ConnectLocal { state_dir },
            ShellCommand::MountPane {
                pane_id,
                terminal_id,
                cols,
                rows,
                visible,
                focused,
            } => Self::MountPane {
                pane_id: pane_id.into_inner(),
                terminal_id: terminal_id.map(JsId::into_inner),
                cols,
                rows,
                visible,
                focused,
            },
            ShellCommand::UnmountPane { pane_id } => Self::UnmountPane {
                pane_id: pane_id.into_inner(),
            },
            ShellCommand::FocusPane { pane_id } => Self::FocusPane {
                pane_id: pane_id.into_inner(),
            },
            ShellCommand::SetPaneVisibility { pane_id, visible } => Self::SetPaneVisibility {
                pane_id: pane_id.into_inner(),
                visible,
            },
            ShellCommand::SendPaneInput { pane_id, text } => Self::SendPaneInput {
                pane_id: pane_id.into_inner(),
                text,
            },
            ShellCommand::SendPaneKey {
                pane_id,
                code,
                text,
                mods,
            } => Self::SendPaneKey {
                pane_id: pane_id.into_inner(),
                code,
                text,
                mods,
            },
            ShellCommand::ResizePane {
                pane_id,
                cols,
                rows,
            } => Self::ResizePane {
                pane_id: pane_id.into_inner(),
                cols,
                rows,
            },
            ShellCommand::CreateLocalTerminal { command, name } => {
                Self::CreateLocalTerminal { command, name }
            }
            ShellCommand::SetPaneSearchOpen { pane_id, open } => Self::SetPaneSearchOpen {
                pane_id: pane_id.into_inner(),
                open,
            },
            ShellCommand::UpdatePaneSearch {
                pane_id,
                query,
                case_sensitive,
            } => Self::UpdatePaneSearch {
                pane_id: pane_id.into_inner(),
                query,
                case_sensitive,
            },
            ShellCommand::NavigatePaneSearch { pane_id, direction } => Self::NavigatePaneSearch {
                pane_id: pane_id.into_inner(),
                direction: i8::try_from(direction).map_err(|_| {
                    ShellError::InvalidIntent("Use a direction between -128 and 127.".into())
                })?,
            },
            ShellCommand::ScrollPaneToBottom { pane_id } => Self::ScrollPaneToBottom {
                pane_id: pane_id.into_inner(),
            },
            ShellCommand::ScrollPane { pane_id, target } => Self::ScrollPane {
                pane_id: pane_id.into_inner(),
                target: target.into(),
            },
            ShellCommand::SetTerminalFont { family, size_px } => {
                Self::SetTerminalFont { family, size_px }
            }
            ShellCommand::StepTerminalFontSize { direction } => Self::StepTerminalFontSize {
                direction: i8::try_from(direction).map_err(|_| {
                    ShellError::InvalidIntent("Use a direction between -128 and 127.".into())
                })?,
            },
            ShellCommand::SetTerminalOptionAsAlt { mode } => Self::SetTerminalOptionAsAlt {
                mode: mode.js_name().to_owned(),
            },
            ShellCommand::SetTerminalColorScheme { scheme } => Self::SetTerminalColorScheme {
                scheme: scheme.js_name().to_owned(),
            },
            ShellCommand::SetTerminalCopyOnSelect { enabled } => {
                Self::SetTerminalCopyOnSelect { enabled }
            }
            ShellCommand::SetSecureKeyboardEntry { enabled } => {
                Self::SetSecureKeyboardEntry { enabled }
            }
            ShellCommand::RedrawPane { pane_id } => Self::RedrawPane {
                pane_id: pane_id.into_inner(),
            },
            ShellCommand::SetPaneKeyboardAccess { pane_id, mode } => Self::SetPaneKeyboardAccess {
                pane_id: pane_id.into_inner(),
                mode: mode.js_name().to_owned(),
            },
            ShellCommand::CloseFilePeek => Self::CloseFilePeek,
            ShellCommand::TakeControl { pane_id } => Self::TakeControl {
                pane_id: pane_id.into_inner(),
            },
            ShellCommand::LeaveTerminalView => Self::LeaveTerminalView,
            ShellCommand::Reset => Self::Reset,
        })
    }
}
