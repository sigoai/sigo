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
