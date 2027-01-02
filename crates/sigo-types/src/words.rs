//! Finding words in a text, whatever their case or width (Design Decision 0281, ADR-0065).
//!
//! `words.ts` of `@sigo/commands` is the same rule. Both pass the cases in
//! `contexts/tasks/fixtures/match-tasks.json`.

use unicode_normalization::{IsNormalized, UnicodeNormalization, is_nfkc_quick};

/// What to look for in a text, folded. Every part must be there, in any order.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SearchWords(Vec<String>);

impl SearchWords {
    /// Each word of `text`. None when it has no words and so asks for nothing.
    #[must_use]
    pub fn split(text: &str) -> Self {
        Self(fold(text).split_whitespace().map(str::to_owned).collect())
    }

    /// All of `text` as it stands, with single spaces.
    #[must_use]
    pub fn phrase(text: &str) -> Self {
        let Self(words) = Self::split(text);
        Self(if words.is_empty() {
            words
        } else {
            vec![words.join(" ")]
        })
    }

    #[must_use]
    pub const fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    pub fn iter(&self) -> impl Iterator<Item = &str> {
        self.0.iter().map(String::as_str)
    }

    /// The words that none of these folded texts holds. Without one, the texts together are a match.
    pub fn missing_from(&self, folded: &[String]) -> impl Iterator<Item = &str> {
        self.iter()
            .filter(|word| !folded.iter().any(|text| text.contains(word)))
    }
}

/// The form in which texts are compared. A final sigma depends on its neighbors, so it becomes a plain one.
/// Folding a folded text changes nothing, so a query may come here normalized or not.
#[must_use]
pub fn fold(text: &str) -> String {
    let mut folded = String::with_capacity(text.len());
    // Nothing joins over the end of a line, so one rare character costs no more than its line.
    for line in text.split_inclusive('\n') {
        let start = folded.len();
        if push_plain(&mut folded, line).is_none() {
            folded.truncate(start);
            folded.push_str(&fold_any(line));
        }
    }
    folded
}

fn fold_any(text: &str) -> String {
    let lower = text
        .nfkc()
        .collect::<String>()
        .to_lowercase()
        .replace('\u{3c2}', "\u{3c3}");
    // Some letters have a character together with their mark only in lower case.
    if is_nfkc_quick(lower.chars()) == IsNormalized::Yes {
        lower
    } else {
        lower.nfkc().collect()
    }
}

/// Appends the folded form of a text that folding hardly changes, which nearly every text is. That takes a tenth of
/// the time. `None` when `text` holds another character. `isPlainText` of `words.ts` knows the same characters.
fn push_plain(folded: &mut String, text: &str) -> Option<()> {
    let mut rest = text;
    while !rest.is_empty() {
        let ascii = rest.bytes().take_while(u8::is_ascii).count();
        let start = folded.len();
        folded.push_str(rest.get(..ascii)?);
        folded.get_mut(start..)?.make_ascii_lowercase();
        rest = rest.get(ascii..)?;

        let end = rest
            .bytes()
            .position(|byte| byte.is_ascii())
            .unwrap_or(rest.len());
        let (others, after) = rest.split_at_checked(end)?;
        let mut kept = 0;
        for (at, character) in others.char_indices() {
            if stays(character) {
                continue;
            }
            folded.push_str(others.get(kept..at)?);
            kept = at + character.len_utf8();
            match character {
                '\u{a0}' | '\u{3000}' => folded.push(' '),
                '\u{2026}' => folded.push_str("..."),
                '\u{ff01}'..='\u{ff20}' | '\u{ff3b}'..='\u{ff40}' | '\u{ff5b}'..='\u{ff5e}' => {
                    folded.push(char::from_u32(u32::from(character) - 0xfee0)?);
                }
                _ => return None,
            }
        }
        folded.push_str(others.get(kept..)?);
        rest = after;
    }
    Some(())
}

/// Characters beyond ASCII that folding leaves alone, whatever stands next to them.
const fn stays(character: char) -> bool {
    matches!(character,
        '\u{4e00}'..='\u{9fff}'
        | '\u{3001}'..='\u{3029}' | '\u{3041}'..='\u{3096}' | '\u{30a1}'..='\u{30fe}'
        | '\u{3400}'..='\u{4dbf}' | '\u{ac00}'..='\u{d7a3}'
        | '\u{a7}' | '\u{ab}' | '\u{b0}' | '\u{b1}' | '\u{b7}' | '\u{bb}' | '\u{d7}'
        | '\u{df}'..='\u{ff}' | '\u{430}'..='\u{45f}'
        | '\u{200d}' | '\u{2010}' | '\u{2012}'..='\u{2016}' | '\u{2018}'..='\u{2022}'
        | '\u{2190}'..='\u{21ff}' | '\u{2500}'..='\u{27bf}' | '\u{fe0f}'
        | '\u{1f000}'..='\u{1f0ff}' | '\u{1f1a0}'..='\u{1f1ff}' | '\u{1f260}'..='\u{1fbef}')
}

#[cfg(test)]
mod tests {
    use proptest::prelude::*;
    use unicode_normalization::UnicodeNormalization;

    use super::{SearchWords, fold, push_plain};
    use crate::test_support::PropTier;

    /// What `fold` is, without a shorter way for any text.
    fn defined(text: &str) -> String {
        text.nfkc()
            .collect::<String>()
            .to_lowercase()
            .replace('\u{3c2}', "\u{3c3}")
            .nfkc()
            .collect()
    }

    #[test]
    fn every_character_folds_as_defined() {
        let mut plain = 0;
        // The planes in between have no characters.
        for character in ('\0'..='\u{323af}').chain('\u{e0000}'..='\u{e01ef}') {
            // After letters that could join it, before a mark, and over a line.
            let text = format!(
                "J{character}\u{1100}\u{1161}{character}\u{30c}\n{character}\u{2026}\n\u{ff21}"
            );
            let folded = fold(&text);
            assert_eq!(folded, defined(&text), "{text:?}");
            assert_eq!(fold(&folded), folded, "{text:?}");
            plain += usize::from(push_plain(&mut String::new(), &character.to_string()).is_some());
        }
        // Without the shorter way, the rest of this test proves nothing.
        assert!(plain > 40_000, "{plain}");
    }

    proptest! {
        #![proptest_config(crate::proptest_config!(PropTier::Unit))]

        #[test]
        fn any_text_folds_as_defined(
            text in "([ -~]|[\u{80}-\u{17f}]|[\u{300}-\u{345}]|[\u{391}-\u{45f}]|[\u{1100}-\u{11ff}]|[\u{2000}-\u{2126}]|[\u{3000}-\u{33ff}]|[\u{4e00}-\u{4eff}]|[\u{ac00}-\u{acff}]|[\u{fb00}-\u{fb06}]|[\u{ff00}-\u{ffef}]|[\u{1f100}-\u{1f9ff}]|\n|\\PC){0,40}",
        ) {
            prop_assert_eq!(fold(&text), defined(&text));
        }
    }

    #[test]
    fn words_are_found_together_in_several_texts() {
        let texts = [
            fold("PAY-39"),
            fold("\u{ff34}elegram \u{39f}\u{394}\u{39f}\u{3a3}"),
        ];
        let missing = |query| -> Vec<String> {
            SearchWords::split(query)
                .missing_from(&texts)
                .map(str::to_owned)
                .collect()
        };
        assert_eq!(
            missing("\u{3bf}\u{3b4}\u{3bf}\u{3c2} 39\u{3000}TELE"),
            Vec::<String>::new()
        );
        assert_eq!(missing("tele bug"), ["bug"]);
    }

    #[test]
    fn a_phrase_keeps_its_words_together() {
        let phrase = SearchWords::phrase("  Sign   OUT ");
        assert_eq!(phrase.iter().collect::<Vec<_>>(), ["sign out"]);
        assert!(SearchWords::phrase(" \u{3000}").is_empty());
    }
}
