use sigo_types::words::{SearchWords, fold};
use unicode_normalization::UnicodeNormalization;
use unicode_normalization::char::is_combining_mark;

use super::fuzzy::{Letter, align, start_bonus};
use super::{Candidate, PaletteRowLabel, PaletteTextPart, PaletteWebResultKind};

/// How a candidate was found, the best first.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Found {
    ExactTitle,
    TitleStart,
    /// Every word at the start of a word of the title.
    WordStarts,
    InTitle,
    PaneName,
    SearchField,
    /// The letters in order, each run of them at the start of a word, such as `sw` in `sigo-web`.
    Initials,
    /// A Task that needs the name of a label stays below every other match of a title.
    Label,
    ScatteredLetters,
    /// By the page that owns the item, in a way that the text alone does not show.
    ByPage,
}

impl Found {
    /// Up to 50 points for the kind and for recent use come on top.
    const fn score(self) -> u16 {
        match self {
            Self::ExactTitle => 500,
            Self::TitleStart => 420,
            Self::WordStarts => 360,
            Self::InTitle => 300,
            Self::PaneName => 280,
            Self::SearchField => 200,
            Self::Initials => 140,
            Self::Label => 100,
            Self::ScatteredLetters => 80,
            Self::ByPage => 20,
        }
    }
}

/// What a person typed, in the forms that the kinds of items are searched by (ADR-0065).
pub(super) struct PaletteWords {
    /// For a Task: every word, in any order.
    task: TitleQuery,
    /// For every other item: the query as it stands, or its words when it holds CJK text.
    other: TitleQuery,
    /// The letters to find scattered over a title. Empty with CJK text, which has no word initials.
    letters: Vec<char>,
}

struct TitleQuery {
    folded: String,
    words: SearchWords,
}

impl PaletteWords {
    pub(super) fn parse(query: &str) -> Self {
        let words = SearchWords::split(query);
        let folded = words.iter().collect::<Vec<_>>().join(" ");
        let is_cjk = folded.chars().any(is_cjk);
        Self {
            letters: if is_cjk {
                Vec::new()
            } else {
                words.iter().flat_map(str::chars).collect()
            },
            other: TitleQuery {
                words: if is_cjk {
                    words.clone()
                } else {
                    SearchWords::phrase(query)
                },
                folded: folded.clone(),
            },
            task: TitleQuery { folded, words },
        }
    }

    pub(super) const fn is_empty(&self) -> bool {
        self.task.words.is_empty()
    }

    /// The marked title of a row that is no Task, found by it or by one of the other `fields`.
    pub(super) fn mark_row(&self, title: &str, fields: &[&str]) -> Option<Vec<PaletteTextPart>> {
        let words = &self.other;
        if words.is_in(title) || fields.iter().any(|field| words.is_in(field)) {
            return Some(words.mark(title));
        }
        self.find_letters(title).map(|(_, title)| title)
    }

    /// The parts of `title` that hold the letters, and how well they stand.
    fn find_letters(&self, title: &str) -> Option<(Found, Vec<PaletteTextPart>)> {
        let origins = origins(title);
        let mut letters = Vec::new();
        let mut sources = Vec::new();
        for (at, folded) in fold(title).char_indices() {
            let source = *origins.get(at)?;
            let own = title.get(source.0..)?.chars().next()?;
            let previous = title.get(..source.0)?.chars().next_back();
            letters.push(Letter {
                folded,
                bonus: start_bonus(previous, own),
            });
            sources.push(source);
        }
        let columns = align(&self.letters, &letters)?;
        let mut marked = vec![false; title.len()];
        let mut at_starts = true;
        let mut previous = None;
        for column in columns {
            let (start, end) = *sources.get(column)?;
            marked.get_mut(start..end)?.fill(true);
            let goes_on = column.checked_sub(1).is_some_and(|at| previous == Some(at));
            at_starts &= goes_on || letters.get(column)?.bonus > 0;
            previous = Some(column);
        }
        let found = if at_starts {
            Found::Initials
        } else {
            Found::ScatteredLetters
        };
        Some((found, parts(title, &marked)))
    }
}

impl TitleQuery {
    fn is_in(&self, text: &str) -> bool {
        self.words.missing_from(&[fold(text)]).next().is_none()
    }

    /// The parts of `text` to mark: each word once, at the start of a word when it is at one.
    fn mark(&self, text: &str) -> Vec<PaletteTextPart> {
        let folded = fold(text);
        let origins = origins(text);
        let mut marked = vec![false; text.len()];
        for word in self.words.iter() {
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
        parts(text, &marked)
    }

    fn find_in_title(&self, title: &str) -> Option<Found> {
        let folded = fold(title);
        if folded == self.folded {
            return Some(Found::ExactTitle);
        }
        if folded.starts_with(&self.folded) {
            return Some(Found::TitleStart);
        }
        let mut found = Found::WordStarts;
        for word in self.words.iter() {
            if !is_word_start(&folded, place(&folded, word)?) {
                found = Found::InTitle;
            }
        }
        Some(found)
    }

    /// The labels that hold the words `title` lacks, or `None` when one is missing there too.
    fn labels_for(&self, title: &str, labels: &[PaletteRowLabel]) -> Option<Vec<PaletteRowLabel>> {
        let names: Vec<String> = labels.iter().map(|label| fold(&label.name)).collect();
        let mut needed = vec![false; labels.len()];
        for word in self.words.missing_from(&[fold(title)]) {
            let index = names.iter().position(|name| name.contains(word))?;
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

/// The scripts that `matchText` of `@sigo/commands` splits into words: Han, Hiragana, Katakana and Hangul.
const fn is_cjk(character: char) -> bool {
    matches!(character,
        '\u{1100}'..='\u{11ff}'
        | '\u{2e80}'..='\u{2fdf}'
        | '\u{3005}' | '\u{3007}' | '\u{3021}'..='\u{302f}' | '\u{3038}'..='\u{303b}'
        | '\u{3041}'..='\u{3096}' | '\u{309d}'..='\u{309f}'
        | '\u{30a1}'..='\u{30fa}' | '\u{30fd}'..='\u{30ff}' | '\u{31f0}'..='\u{31ff}'
        | '\u{3400}'..='\u{4dbf}' | '\u{4e00}'..='\u{9fff}'
        | '\u{a960}'..='\u{a97f}' | '\u{ac00}'..='\u{d7ff}' | '\u{f900}'..='\u{faff}'
        | '\u{16ff0}'..='\u{16ff1}' | '\u{1aff0}'..='\u{1b16f}' | '\u{20000}'..='\u{323af}')
}

fn parts(text: &str, marked: &[bool]) -> Vec<PaletteTextPart> {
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
    let found = if cand.web_kind == Some(PaletteWebResultKind::Task) {
        find_task(cand, &query.task)
    } else {
        find_other(cand, query)
    };
    let found = found.or_else(|| cand.found_by_page.then_some(Found::ByPage))?;

    let kind_bonus = u16::from(20u8.saturating_sub(cand.kind_rank));
    let recent_bonus = recent_rank.map_or(0, |idx| {
        30u16.saturating_sub(u16::try_from(idx).unwrap_or(u16::MAX))
    });
    Some(found.score() + kind_bonus + recent_bonus)
}

/// A Task is found by its number, its title and its labels, and by nothing else.
fn find_task(cand: &mut Candidate, query: &TitleQuery) -> Option<Found> {
    let labels = query.labels_for(&cand.row.full_title, &cand.labels)?;
    cand.row.title = query.mark(&cand.row.full_title);
    cand.row.labels = labels;
    query
        .find_in_title(&cand.row.full_title)
        .or(Some(Found::Label))
}

fn find_other(cand: &mut Candidate, query: &PaletteWords) -> Option<Found> {
    let words = &query.other;
    let in_title = words.find_in_title(&cand.row.full_title);
    if in_title.is_some() {
        cand.row.title = words.mark(&cand.row.full_title);
    }
    let pane_name = cand.pane_name.as_deref().filter(|name| words.is_in(name));
    if let Some(name) = pane_name {
        cand.row.meta_match = Some(words.mark(name));
        return in_title.or(Some(Found::PaneName));
    }
    if in_title.is_some() {
        return in_title;
    }
    if cand.search_fields.iter().any(|field| words.is_in(field)) {
        if words.is_in(&cand.row.meta) {
            cand.row.meta_match = Some(words.mark(&cand.row.meta));
        }
        return Some(Found::SearchField);
    }
    let (found, title) = query.find_letters(&cand.row.full_title)?;
    cand.row.title = title;
    Some(found)
}
