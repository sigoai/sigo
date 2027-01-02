//! Finding words in a text, whatever their case or width (Design Decision 0281, ADR-0065).
//!
//! `words.ts` of `@sigo/commands` is the same rule. Both pass the cases in
//! `contexts/tasks/fixtures/match-tasks.json`.

use unicode_normalization::UnicodeNormalization;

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
#[must_use]
pub fn fold(text: &str) -> String {
    text.nfkc()
        .collect::<String>()
        .to_lowercase()
        .replace('\u{3c2}', "\u{3c3}")
}

#[cfg(test)]
mod tests {
    use super::{SearchWords, fold};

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
        assert!(missing("\u{3bf}\u{3b4}\u{3bf}\u{3c2} 39\u{3000}TELE").is_empty());
        assert_eq!(missing("tele bug"), ["bug"]);
    }

    #[test]
    fn a_phrase_keeps_its_words_together() {
        let phrase = SearchWords::phrase("  Sign   OUT ");
        assert_eq!(phrase.iter().collect::<Vec<_>>(), ["sign out"]);
        assert!(SearchWords::phrase(" \u{3000}").is_empty());
    }
}
