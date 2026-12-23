//! What a focused native terminal does with a shortcut, decided from the bindings TSX synchronized.
//!
//! NSH treats a hosted native view as a text editor, so it never fires `when: "notEditing"`
//! bindings while a terminal has the keyboard. The terminal is not an editor: it matches those
//! bindings here instead.

use serde::{Deserialize, Serialize};
use sigo_terminal_client::TerminalPane;

use crate::shortcuts::{RegisteredKeyBindingVm, normalize_keystroke};

/// `when` of a binding that only a focused native terminal takes.
pub const TERMINAL_ONLY_WHEN: &str = "terminal";

/// Where a scrollback shortcut moves the viewport.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TerminalScrollTarget {
    PageUp,
    PageDown,
    Top,
    Bottom,
}

impl TerminalScrollTarget {
    /// Moves `pane`'s viewport.
    pub fn apply(self, pane: &TerminalPane) {
        let page = isize::try_from(pane.view_model().rows.saturating_sub(1).max(1)).unwrap_or(1);
        let _ = match self {
            Self::PageUp => pane.scroll_by_rows(-page),
            Self::PageDown => pane.scroll_by_rows(page),
            Self::Top => pane.scroll_to_top(),
            Self::Bottom => pane.scroll_to_bottom(),
        };
    }
}

/// A command the terminal runs on itself, without a QuickJS round trip.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TerminalKeyCommand {
    Copy,
    Paste,
    Search,
    /// The next (`1`) or previous (`-1`) match of the open search.
    StepSearch(i8),
    Redraw,
    StepFont(i8),
    Scroll(TerminalScrollTarget),
    /// Line editing: the readline bytes sent while the program keeps the legacy keyboard protocol.
    Edit(&'static [u8]),
}

impl TerminalKeyCommand {
    fn from_action(action: &str) -> Option<Self> {
        Some(match action {
            "copy" => Self::Copy,
            "paste" => Self::Paste,
            "terminal-search" => Self::Search,
            "redraw-terminal" => Self::Redraw,
            "font-increase" => Self::StepFont(1),
            "font-decrease" => Self::StepFont(-1),
            "font-reset" => Self::StepFont(0),
            "scroll-page-up" => Self::Scroll(TerminalScrollTarget::PageUp),
            "scroll-page-down" => Self::Scroll(TerminalScrollTarget::PageDown),
            "scroll-top" => Self::Scroll(TerminalScrollTarget::Top),
            "scroll-bottom" => Self::Scroll(TerminalScrollTarget::Bottom),
            "word-left" => Self::Edit(b"\x1bb"),
            "word-right" => Self::Edit(b"\x1bf"),
            "delete-word" => Self::Edit(b"\x17"),
            "line-start" => Self::Edit(b"\x01"),
            "line-end" => Self::Edit(b"\x05"),
            "delete-line" => Self::Edit(b"\x15"),
            _ => return None,
        })
    }

    /// Whether holding the key runs the command again.
    #[must_use]
    pub fn repeats(self) -> bool {
        matches!(
            self,
            Self::StepSearch(_) | Self::StepFont(_) | Self::Scroll(_) | Self::Edit(_)
        )
    }
}

/// Owner of a key pressed in a focused native terminal.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TerminalKeyRoute {
    /// The terminal runs it.
    Terminal(TerminalKeyCommand),
    /// TSX runs this workbench command.
    Workbench { action: String, repeat: bool },
    /// The user handed the shortcut to the program.
    Program,
    /// No binding.
    Unbound,
}

/// Resolves `keystroke` for a focused terminal, whose own search may be open.
#[must_use]
pub fn resolve_terminal_key(
    keystroke: &str,
    search_open: bool,
    bindings: &[RegisteredKeyBindingVm],
    passes: &[String],
) -> TerminalKeyRoute {
    // macOS fixes Copy and Paste, so they are never in the configurable table.
    match keystroke {
        "cmd+c" => return TerminalKeyRoute::Terminal(TerminalKeyCommand::Copy),
        "cmd+v" => return TerminalKeyRoute::Terminal(TerminalKeyCommand::Paste),
        // Fixed as well: the Search keys of the catalog that a terminal can take.
        "cmd+g" if search_open => {
            return TerminalKeyRoute::Terminal(TerminalKeyCommand::StepSearch(1));
        }
        "shift+cmd+g" if search_open => {
            return TerminalKeyRoute::Terminal(TerminalKeyCommand::StepSearch(-1));
        }
        _ => {}
    }
    let binding = bindings.iter().find(|binding| {
        binding.scope != "workbench" && normalize_keystroke(&binding.keystroke) == keystroke
    });
    if let Some(binding) = binding {
        return TerminalKeyCommand::from_action(&binding.action).map_or_else(
            || TerminalKeyRoute::Workbench {
                action: binding.action.clone(),
                repeat: binding.repeat,
            },
            TerminalKeyRoute::Terminal,
        );
    }
    if passes
        .iter()
        .any(|pass| normalize_keystroke(pass) == keystroke)
    {
        return TerminalKeyRoute::Program;
    }
    TerminalKeyRoute::Unbound
}

#[cfg(test)]
mod tests {
    use super::*;

    fn binding(action: &str, keystroke: &str, scope: &str) -> RegisteredKeyBindingVm {
        RegisteredKeyBindingVm {
            action: action.to_owned(),
            keystroke: keystroke.to_owned(),
            when: String::from("notEditing"),
            repeat: false,
            scope: scope.to_owned(),
            label: String::new(),
        }
    }

    #[test]
    fn copy_and_paste_belong_to_the_terminal_without_a_configured_binding() {
        assert_eq!(
            resolve_terminal_key("cmd+c", false, &[], &[]),
            TerminalKeyRoute::Terminal(TerminalKeyCommand::Copy)
        );
        assert_eq!(
            resolve_terminal_key("cmd+v", false, &[], &[]),
            TerminalKeyRoute::Terminal(TerminalKeyCommand::Paste)
        );
    }

    #[test]
    fn terminal_commands_stay_native_and_workbench_commands_go_to_tsx() {
        let bindings = [
            binding("font-increase", "cmd+plus", "terminal"),
            binding("line-start", "cmd+left", "terminal"),
            binding("toggle-sidebar", "cmd+b", "application"),
        ];
        assert_eq!(
            resolve_terminal_key("cmd+=", false, &bindings, &[]),
            TerminalKeyRoute::Terminal(TerminalKeyCommand::StepFont(1))
        );
        assert_eq!(
            resolve_terminal_key("cmd+left", false, &bindings, &[]),
            TerminalKeyRoute::Terminal(TerminalKeyCommand::Edit(b"\x01"))
        );
        assert_eq!(
            resolve_terminal_key("cmd+b", false, &bindings, &[]),
            TerminalKeyRoute::Workbench {
                action: String::from("toggle-sidebar"),
                repeat: false
            }
        );
        assert_eq!(
            resolve_terminal_key("cmd+i", false, &bindings, &[]),
            TerminalKeyRoute::Unbound
        );
    }

    #[test]
    fn a_shortcut_handed_to_the_terminal_reaches_the_program() {
        let passes = [String::from("cmd+b")];
        let workbench_only = [binding("toggle-sidebar", "cmd+b", "workbench")];
        assert_eq!(
            resolve_terminal_key("cmd+b", false, &workbench_only, &passes),
            TerminalKeyRoute::Program
        );
        // A live terminal binding wins over the default chord it replaced.
        let rebound = [binding("new-tab", "cmd+b", "terminal")];
        assert_eq!(
            resolve_terminal_key("cmd+b", false, &rebound, &passes),
            TerminalKeyRoute::Workbench {
                action: String::from("new-tab"),
                repeat: false
            }
        );
    }

    #[test]
    fn an_open_search_takes_its_keys_and_a_closed_one_leaves_them() {
        let next = TerminalKeyRoute::Terminal(TerminalKeyCommand::StepSearch(1));
        let previous = TerminalKeyRoute::Terminal(TerminalKeyCommand::StepSearch(-1));
        assert_eq!(resolve_terminal_key("cmd+g", true, &[], &[]), next);
        assert_eq!(
            resolve_terminal_key("shift+cmd+g", true, &[], &[]),
            previous
        );
        assert_eq!(
            resolve_terminal_key("cmd+g", false, &[], &[]),
            TerminalKeyRoute::Unbound
        );
        // Shift+Enter searches back only in the search field; here it is program input.
        assert_eq!(
            resolve_terminal_key("shift+enter", true, &[], &[]),
            TerminalKeyRoute::Unbound
        );

        // The keys are fixed, so they win over a rebound Command only while the search is open.
        let rebound = [binding("toggle-sidebar", "cmd+g", "application")];
        assert_eq!(resolve_terminal_key("cmd+g", true, &rebound, &[]), next);
        assert_eq!(
            resolve_terminal_key("cmd+g", false, &rebound, &[]),
            TerminalKeyRoute::Workbench {
                action: String::from("toggle-sidebar"),
                repeat: false
            }
        );
    }
}
