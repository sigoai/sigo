//! Who handles a pressed key, and whether produced text is a key press or committed text.

use crate::KeyMods;

/// Who handles a pressed key.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum KeyRoute {
    /// A Command chord: a shortcut of Sigo or the system, never typed text.
    Shortcut,
    /// Encode the key itself. The input method never sees it.
    Key,
    /// The input method decides; it reports text or leaves the key alone.
    Text,
}

/// Routes a key press. Control and Option chords skip the input method, except while it composes:
/// then it owns every key.
#[must_use]
pub const fn route_key(mods: KeyMods, composing: bool) -> KeyRoute {
    if mods.contains(KeyMods::SUPER) {
        KeyRoute::Shortcut
    } else if !composing && (mods.contains(KeyMods::CTRL) || mods.contains(KeyMods::ALT)) {
        KeyRoute::Key
    } else {
        KeyRoute::Text
    }
}

/// What to send for text the input method produced.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TextRoute {
    /// Empty text sends nothing.
    Nothing,
    /// Send the exact UTF-8 text once (ADR-0013).
    Commit,
    /// One plain ASCII character of the pressed key: encode the key, so that programs using the
    /// Kitty keyboard protocol get a key event.
    Key,
}

/// Routes produced text. `composed` means it ends a composition; `from_key` means a key press that
/// is being handled produced it, rather than a candidate click, dictation or the emoji picker.
#[must_use]
pub fn route_text(text: &str, composed: bool, from_key: bool) -> TextRoute {
    let mut characters = text.chars();
    let Some(first) = characters.next() else {
        return TextRoute::Nothing;
    };
    let one_ascii = first.is_ascii() && characters.next().is_none();
    if one_ascii && from_key && !composed {
        TextRoute::Key
    } else {
        TextRoute::Commit
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn control_and_option_chords_skip_the_input_method_unless_it_composes() {
        for mods in [KeyMods::CTRL, KeyMods::ALT] {
            assert_eq!(route_key(mods, false), KeyRoute::Key);
            assert_eq!(route_key(mods, true), KeyRoute::Text);
        }
        assert_eq!(route_key(KeyMods::SHIFT, false), KeyRoute::Text);
        for composing in [false, true] {
            let command = KeyMods::SUPER.union(KeyMods::CTRL);
            assert_eq!(route_key(command, composing), KeyRoute::Shortcut);
        }
    }

    #[test]
    fn only_a_plain_ascii_key_press_is_encoded_as_a_key() {
        assert_eq!(route_text("a", false, true), TextRoute::Key);
        assert_eq!(route_text("", true, true), TextRoute::Nothing);
        for (text, composed, from_key) in [
            // A candidate, Chinese punctuation, a raw "ni" kept by Enter, one letter committed the
            // same way, and the emoji picker.
            ("\u{4f60}\u{597d}", true, true),
            ("\u{3002}", false, true),
            ("ni", true, true),
            ("n", true, true),
            ("!", false, false),
        ] {
            assert_eq!(route_text(text, composed, from_key), TextRoute::Commit);
        }
    }
}
