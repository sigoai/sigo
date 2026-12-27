use crate::{
    RegisteredKeyBinding, ShortcutKeyEvent, ShortcutScope, ShortcutWhen, ShortcutsSnapshot,
    normalize_keystroke,
};

pub enum KeyOwner {
    Ime,
    QuickSwitchRelease,
    Release,
    Diagnostic,
    Palette,
    Binding(RegisteredKeyBinding),
    Editor,
    Terminal,
    None,
}

#[must_use]
pub fn key_owner(snap: &ShortcutsSnapshot, event: &ShortcutKeyEvent, keystroke: &str) -> KeyOwner {
    if event.composing {
        return KeyOwner::Ime;
    }
    if event.phase == "keyUp" {
        return if matches!(event.key.as_str(), "Meta" | "Command" | "Super")
            && snap.palette.open
            && snap.palette_scope_stack.last().map(String::as_str) == Some("spaces")
        {
            KeyOwner::QuickSwitchRelease
        } else {
            KeyOwner::Release
        };
    }
    if event.focus == "diagnostic" || snap.diagnostic.focused {
        return KeyOwner::Diagnostic;
    }
    if snap.palette.open {
        return KeyOwner::Palette;
    }
    route_binding(snap, event, keystroke)
}

#[must_use]
pub fn route_binding(
    snap: &ShortcutsSnapshot,
    event: &ShortcutKeyEvent,
    keystroke: &str,
) -> KeyOwner {
    let is_editing = matches!(
        event.focus.as_str(),
        "editor" | "textInput" | "webviewEditor" | "paletteSearch"
    );
    if let Some(binding) = find_matching_binding(snap, keystroke, &event.focus, is_editing) {
        return KeyOwner::Binding(binding);
    }
    if is_editing {
        KeyOwner::Editor
    } else if event.focus == "terminal" {
        KeyOwner::Terminal
    } else {
        KeyOwner::None
    }
}

fn find_matching_binding(
    snap: &ShortcutsSnapshot,
    keystroke: &str,
    focus: &str,
    is_editing: bool,
) -> Option<RegisteredKeyBinding> {
    snap.registered_bindings.iter().find_map(|binding| {
        if normalize_keystroke(&binding.keystroke) != keystroke {
            return None;
        }
        if binding.when == ShortcutWhen::Terminal
            || (is_editing && binding.when == ShortcutWhen::NotEditing)
        {
            return None;
        }
        let scope_ok = match binding.scope {
            ShortcutScope::Workbench => focus != "terminal",
            ShortcutScope::Terminal => focus == "terminal",
            ShortcutScope::Application => true,
        };
        if !scope_ok {
            return None;
        }
        Some(binding.clone())
    })
}

use crate::{DiagnosticContext, MenuItemId, is_macos_reserved_keystroke};
use sigo_terminal_client::KeyMods;
use sigo_types::id::SpaceId;

/// The native adapter supplies only whether it reserves this chord for page zoom.
#[must_use]
pub fn diagnostic_press(
    snap: &ShortcutsSnapshot,
    event: &ShortcutKeyEvent,
    keystroke: &str,
    reserved_by_host: bool,
) -> (String, String, bool) {
    if event.key == "Escape" && event.modifiers == KeyMods::SHIFT {
        (
            String::from("app"),
            String::from("Back to output area"),
            snap.diagnostic_context == DiagnosticContext::TerminalInput,
        )
    } else if is_macos_reserved_keystroke(keystroke)
        || (snap.diagnostic_context != DiagnosticContext::TerminalInput && reserved_by_host)
    {
        (String::from("host"), String::from("Handled by host"), false)
    } else if let Some(binding) = snap
        .registered_bindings
        .iter()
        .find(|b| normalize_keystroke(&b.keystroke) == keystroke)
    {
        let scope_matches = binding.scope == ShortcutScope::Application
            || (binding.scope == ShortcutScope::Workbench
                && snap.diagnostic_context == DiagnosticContext::Workbench)
            || (binding.scope == ShortcutScope::Terminal
                && snap.diagnostic_context == DiagnosticContext::TerminalInput);
        (String::from("app"), binding.action.clone(), scope_matches)
    } else {
        (
            String::from("terminal"),
            String::from("Passed to terminal"),
            snap.diagnostic_context == DiagnosticContext::TerminalInput,
        )
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MenuAvailability {
    Stale,
    Unavailable,
    Enabled,
}

#[must_use]
pub fn menu_availability(
    snapshot: &ShortcutsSnapshot,
    item: &MenuItemId,
    expected_generation: Option<u64>,
    expected_space: Option<&SpaceId>,
    active_space: Option<&SpaceId>,
) -> MenuAvailability {
    if expected_generation.is_some_and(|expected| expected != snapshot.menu_generation)
        || expected_space.is_some_and(|expected| Some(expected) != active_space)
    {
        return MenuAvailability::Stale;
    }
    let disabled_by_palette = snapshot.palette.open
        && !matches!(
            item.as_ref(),
            "command-palette" | "search-commands" | "search-spaces" | "keyboard-settings"
        );
    if disabled_by_palette
        || snapshot
            .menu_items
            .iter()
            .any(|entry| entry.id == *item && !entry.enabled)
    {
        return MenuAvailability::Unavailable;
    }
    MenuAvailability::Enabled
}
