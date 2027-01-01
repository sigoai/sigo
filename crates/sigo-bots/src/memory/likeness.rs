//! Whether two texts say the same thing, by their words alone. It sees another order, other small
//! words and a plural, and a part of a longer text. It does not see another language or a synonym.

use std::collections::BTreeSet;

/// Words that say nothing about what a note is about.
const SMALL: &[&str] = &[
    "a", "an", "and", "are", "at", "be", "by", "for", "from", "in", "is", "it", "of", "on", "or",
    "that", "the", "this", "till", "to", "until", "was", "were", "will", "with",
];

pub(super) type Words = BTreeSet<String>;

fn is_cjk(c: char) -> bool {
    matches!(c, '\u{3040}'..='\u{30ff}' | '\u{3400}'..='\u{9fff}' | '\u{ac00}'..='\u{d7af}' | '\u{f900}'..='\u{faff}')
}

/// The words of a text. A script without spaces counts in pairs of characters.
pub(super) fn words(text: &str) -> Words {
    let mut all = Words::new();
    let mut run = String::new();
    let mut cjk = false;
    for c in text.chars().chain([' ']) {
        if !run.is_empty() && (!c.is_alphanumeric() || is_cjk(c) != cjk) {
            if cjk {
                let chars: Vec<char> = run.chars().collect();
                all.extend(chars.windows(2.min(chars.len())).map(String::from_iter));
            } else {
                let bare = run.strip_suffix('s').filter(|bare| bare.len() > 2);
                all.insert(bare.unwrap_or(&run).to_owned());
            }
            run.clear();
        }
        if c.is_alphanumeric() {
            cjk = is_cjk(c);
            run.extend(c.to_lowercase());
        }
    }
    let telling: Words = all
        .iter()
        .filter(|word| !SMALL.contains(&word.as_str()))
        .cloned()
        .collect();
    if telling.is_empty() { all } else { telling }
}

/// Whether at least `tenths` of `part` is in `whole`. Nothing is in nothing.
pub(super) fn holds(whole: &Words, part: &Words, tenths: usize) -> bool {
    !part.is_empty() && part.intersection(whole).count() * 10 >= part.len() * tenths
}
