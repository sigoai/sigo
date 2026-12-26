//! Makes characters visible that would let shown text read differently from the text it stands for.
//!
//! The Web client applies the same rule to MCP tool text in
//! `contexts/connectors/src/contract/display-text.ts`. Both are tested against
//! `packages/golden-vectors/vectors/text/hidden-characters.json`.

use std::borrow::Cow;

/// Whether `c` draws nothing, or changes how its neighbors are drawn. `previous` decides the two
/// joiners: they are ordinary inside emoji and several scripts, and hidden after ASCII.
fn is_hidden(previous: Option<char>, c: char) -> bool {
    match c {
        '\n' | '\t' => false,
        '\u{200c}' | '\u{200d}' => previous.is_none_or(|p| p.is_ascii()),
        // Soft hyphen, blank letters, and characters with no width.
        '\u{ad}'
        | '\u{34f}'
        | '\u{115f}'
        | '\u{1160}'
        | '\u{180e}'
        | '\u{200b}'
        | '\u{2060}'..='\u{2064}'
        | '\u{3164}'
        | '\u{feff}'
        | '\u{ffa0}'
        // Direction controls.
        | '\u{61c}'
        | '\u{200e}'
        | '\u{200f}'
        | '\u{202a}'..='\u{202e}'
        | '\u{2066}'..='\u{2069}'
        // Line breaks that not every client draws as one.
        | '\u{2028}'
        | '\u{2029}'
        // Tag characters.
        | '\u{e0000}'..='\u{e007f}' => true,
        _ => c.is_control(),
    }
}

/// Replaces every hidden character of `text` with its code point, as in `\u{202e}`.
#[must_use]
pub fn reveal_hidden_characters(text: &str) -> Cow<'_, str> {
    if !has_hidden_characters(text) {
        return Cow::Borrowed(text);
    }
    let mut out = String::with_capacity(text.len() + 16);
    let mut previous = None;
    for c in text.chars() {
        if is_hidden(previous, c) {
            out.extend(c.escape_unicode());
        } else {
            out.push(c);
        }
        previous = Some(c);
    }
    Cow::Owned(out)
}

/// Whether `text` holds a character that [`reveal_hidden_characters`] would replace.
#[must_use]
pub fn has_hidden_characters(text: &str) -> bool {
    let mut previous = None;
    text.chars().any(|c| {
        let hidden = is_hidden(previous, c);
        previous = Some(c);
        hidden
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    fn vectors() -> Value {
        serde_json::from_str(include_str!(
            "../../../packages/golden-vectors/vectors/text/hidden-characters.json"
        ))
        .unwrap()
    }

    #[test]
    fn hides_exactly_the_shared_set_of_characters() {
        let vectors = vectors();
        let ranges: Vec<_> = vectors["hidden"]
            .as_array()
            .unwrap()
            .iter()
            .map(|range| range["first"].as_u64().unwrap()..=range["last"].as_u64().unwrap())
            .collect();
        for c in '\0'..=char::MAX {
            let expected = ranges.iter().any(|range| range.contains(&u64::from(c)));
            // After a letter that is not ASCII, the joiners are ordinary.
            assert_eq!(is_hidden(Some('\u{e9}'), c), expected, "{c:?}");
        }
    }

    #[test]
    fn shows_hidden_characters_as_code_points_and_leaves_the_rest() {
        for example in vectors()["examples"].as_array().unwrap() {
            let shown = reveal_hidden_characters(example["text"].as_str().unwrap());
            assert_eq!(shown, example["shown"].as_str().unwrap());
        }
    }
}
