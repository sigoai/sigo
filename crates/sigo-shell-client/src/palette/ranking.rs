use unicode_normalization::UnicodeNormalization;
use unicode_normalization::char::is_combining_mark;

use super::{Candidate, PaletteRowLabel, PaletteTextPart};

/// Found by the page that owns the item, in a way that the words alone do not show.
const PAGE_MATCH_SCORE: u16 = 50;
/// A Task that is found only with the name of a label stays below every other match.
const LABEL_MATCH_SCORE: u16 = 100;

/// What a person typed, as the words to look for. Every word must be there, in any order.
///
/// The words are compared in the form that `foldText` of `@sigo/commands` gives them, so a page and the
/// native rows find the same texts.
pub(super) struct PaletteWords {
    folded: String,
    words: Vec<String>,
}

impl PaletteWords {
    pub(super) fn parse(query: &str) -> Self {
        let words: Vec<String> = fold(query).split_whitespace().map(str::to_owned).collect();
        Self {
            folded: words.join(" "),
            words,
        }
    }

    pub(super) const fn is_empty(&self) -> bool {
        self.words.is_empty()
    }

    pub(super) fn are_in(&self, text: &str) -> bool {
        let folded = fold(text);
        self.words.iter().all(|word| folded.contains(word.as_str()))
    }

    /// The parts of `text` to mark: each word once, at the start of a word when it is at one.
    pub(super) fn mark(&self, text: &str) -> Vec<PaletteTextPart> {
        let folded = fold(text);
        let origins = origins(text);
        let mut marked = vec![false; text.len()];
        for word in &self.words {
            let Some(at) = place(&folded, word) else {
                continue;
            };
            let (Some((start, _)), Some((_, end))) =
                (origins.get(at), origins.get(at + word.len() - 1))
            else {
                continue;
            };
            if let Some(range) = marked.get_mut(*start..*end) {
                range.fill(true);
            }
        }
        let mut parts: Vec<PaletteTextPart> = Vec::new();
        for (at, character) in text.char_indices() {
            let hit = marked.get(at).copied().unwrap_or_default();
            match parts.last_mut() {
                Some(part) if part.hit == hit => part.text.push(character),
                _ => parts.push(PaletteTextPart {
                    text: character.to_string(),
                    hit,
                }),
            }
        }
        parts
    }

    fn title_score(&self, title: &str) -> Option<u16> {
        let folded = fold(title);
        if folded == self.folded {
            return Some(500);
        }
        if folded.starts_with(&self.folded) {
            return Some(420);
        }
        let mut score = 360;
        for word in &self.words {
            if !is_word_start(&folded, place(&folded, word)?) {
                score = 300;
            }
        }
        Some(score)
    }

    /// The labels that hold the words `title` lacks, or `None` when one is missing there too.
    fn labels_for(&self, title: &str, labels: &[PaletteRowLabel]) -> Option<Vec<PaletteRowLabel>> {
        let folded = fold(title);
        let names: Vec<String> = labels.iter().map(|label| fold(&label.name)).collect();
        let mut needed = vec![false; labels.len()];
        for word in &self.words {
            if folded.contains(word.as_str()) {
                continue;
            }
            let index = names.iter().position(|name| name.contains(word.as_str()))?;
            *needed.get_mut(index)? = true;
        }
        Some(
            labels
                .iter()
                .zip(needed)
                .filter(|(_, needed)| *needed)
                .map(|(label, _)| PaletteRowLabel {
                    text: self.mark(&label.name),
                    ..label.clone()
                })
                .collect(),
        )
    }
}

/// The form in which texts are compared. A final sigma depends on its neighbors, so it becomes a plain one.
fn fold(text: &str) -> String {
    text.nfkc()
        .collect::<String>()
        .to_lowercase()
        .replace('\u{3c2}', "\u{3c3}")
}

/// For each byte of the folded text, where the characters that it came from start and end in `text`.
fn origins(text: &str) -> Vec<(usize, usize)> {
    let mut origins = Vec::with_capacity(text.len());
    let mut characters = text.char_indices().peekable();
    while let Some((start, character)) = characters.next() {
        let mut end = start + character.len_utf8();
        while let Some((at, next)) = characters.next_if(|(_, next)| joins_previous(*next)) {
            end = at + next.len_utf8();
        }
        let length = text.get(start..end).map_or(0, |source| fold(source).len());
        origins.extend(std::iter::repeat_n((start, end), length));
    }
    origins
}

/// Marks, and the Hangul letters that end a syllable. Folding joins nothing else to the character before.
fn joins_previous(character: char) -> bool {
    std::iter::once(character)
        .nfkc()
        .next()
        .is_some_and(|first| is_combining_mark(first) || ('\u{1160}'..='\u{11ff}').contains(&first))
}

fn is_word_start(text: &str, at: usize) -> bool {
    text.get(..at)
        .and_then(|before| before.chars().next_back())
        .is_none_or(|character| !character.is_alphanumeric())
}

/// Where to take `word` as found: at the start of a word when it is at one, else at its first place.
fn place(folded: &str, word: &str) -> Option<usize> {
    let mut places = folded.match_indices(word).map(|(at, _)| at);
    places
        .clone()
        .find(|at| is_word_start(folded, *at))
        .or_else(|| places.next())
}

pub(super) fn plain_text(text: &str) -> Vec<PaletteTextPart> {
    vec![PaletteTextPart {
        text: text.to_owned(),
        hit: false,
    }]
}

/// Scores a candidate and marks its row. `None` when the query does not match.
pub(super) fn score_candidate(
    cand: &mut Candidate,
    query: &PaletteWords,
    recent_rank: Option<usize>,
) -> Option<u16> {
    let title_score = query.title_score(&cand.row.full_title);
    let pane_name = cand.pane_name.as_deref().filter(|name| query.are_in(name));
    let labels = query.labels_for(&cand.row.full_title, &cand.labels);
    let score = if let Some(score) = title_score {
        score
    } else if pane_name.is_some() {
        280
    } else if cand.search_fields.iter().any(|field| query.are_in(field)) {
        200
    } else if labels.is_some() {
        LABEL_MATCH_SCORE
    } else if cand.found_by_page {
        PAGE_MATCH_SCORE
    } else {
        return None;
    };

    if let Some(name) = pane_name {
        cand.row.meta_match = Some(query.mark(name));
    } else if score == 200 && query.are_in(&cand.row.meta) {
        cand.row.meta_match = Some(query.mark(&cand.row.meta));
    }
    if title_score.is_some() || labels.is_some() {
        cand.row.title = query.mark(&cand.row.full_title);
    }
    cand.row.labels = labels.unwrap_or_default();

    let kind_bonus = u16::from(20u8.saturating_sub(cand.kind_rank));
    let recent_bonus = recent_rank.map_or(0, |idx| {
        30u16.saturating_sub(u16::try_from(idx).unwrap_or(u16::MAX))
    });
    Some(score + kind_bonus + recent_bonus)
}
