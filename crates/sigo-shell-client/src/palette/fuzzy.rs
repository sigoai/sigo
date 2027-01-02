//! Scattered letters in a title, such as `sw` in `sigo-web` (ADR-0065).
//!
//! `alignFuzzy` of `@sigo/commands` is the same alignment. Both pass the cases in
//! `packages/commands/fixtures/match-titles.json`.

const MATCH: i32 = 16;
const GAP_START: i32 = -3;
const GAP_EXTENSION: i32 = -1;
const CONSECUTIVE: i32 = 4;
const FIRST_LETTER_FACTOR: i32 = 2;

/// One letter of a folded title.
pub(super) struct Letter {
    pub(super) folded: char,
    /// How good a place it is to start a word. Zero inside of one.
    pub(super) bonus: i32,
}

/// What a letter is worth as the start of a word, after the character that stands before it.
pub(super) fn start_bonus(previous: Option<char>, own: char) -> i32 {
    if is_white(own) || is_path(own) || is_delimiter(own) {
        return 0;
    }
    match previous {
        None => 10,
        Some(previous) if is_white(previous) => 10,
        Some(previous) if is_path(previous) => 9,
        Some(previous) if is_delimiter(previous) => 8,
        Some(previous)
            if own.is_ascii_uppercase()
                && (previous.is_ascii_lowercase() || previous.is_ascii_digit()) =>
        {
            7
        }
        Some(_) => 0,
    }
}

const fn is_white(character: char) -> bool {
    matches!(character, ' ' | '\t' | '\n' | '\r' | '\u{3000}')
}

const fn is_path(character: char) -> bool {
    matches!(character, '/' | '\\')
}

const fn is_delimiter(character: char) -> bool {
    matches!(
        character,
        '-' | '_' | '.' | ':' | ',' | ';' | '#' | '@' | '(' | ')' | '[' | ']'
    )
}

/// The best place found so far for a needle letter, and the column of the letter before it.
type Cell = Option<(i32, usize)>;

/// The columns of `title` that hold the letters of `needle` in order, aligned as well as they can be.
pub(super) fn align(needle: &[char], title: &[Letter]) -> Option<Vec<usize>> {
    let mut letters = title.iter();
    if needle.is_empty()
        || !needle
            .iter()
            .all(|letter| letters.any(|at| at.folded == *letter))
    {
        return None;
    }
    let mut rows: Vec<Vec<Cell>> = Vec::with_capacity(needle.len());
    for letter in needle {
        let row = next_row(rows.last(), *letter, title);
        rows.push(row);
    }
    let mut best: Cell = None;
    for (column, cell) in rows.last()?.iter().enumerate() {
        if let Some((score, _)) = cell
            && best.is_none_or(|(highest, _)| *score > highest)
        {
            best = Some((*score, column));
        }
    }
    let (_, mut column) = best?;
    let mut columns = Vec::with_capacity(needle.len());
    for row in rows.iter().rev() {
        columns.push(column);
        column = row.get(column).copied().flatten()?.1;
    }
    columns.reverse();
    Some(columns)
}

fn next_row(previous: Option<&Vec<Cell>>, letter: char, title: &[Letter]) -> Vec<Cell> {
    let Some(previous) = previous else {
        return title
            .iter()
            .map(|at| (at.folded == letter).then_some((MATCH + at.bonus * FIRST_LETTER_FACTOR, 0)))
            .collect();
    };
    let score_at = |column: Option<usize>| {
        let column = column?;
        let (score, _) = previous.get(column).copied().flatten()?;
        Some((score, column))
    };
    // The best letter before, when at least one other stands in between.
    let mut carry: Cell = None;
    title
        .iter()
        .enumerate()
        .map(|(column, at)| {
            let opened =
                score_at(column.checked_sub(2)).map(|(score, from)| (score + GAP_START, from));
            let extended = carry.map(|(score, from)| (score + GAP_EXTENSION, from));
            carry = better(opened, extended);
            if at.folded != letter {
                return None;
            }
            let next =
                score_at(column.checked_sub(1)).map(|(score, from)| (score + CONSECUTIVE, from));
            better(next, carry).map(|(score, from)| (score + MATCH + at.bonus, from))
        })
        .collect()
}

/// The higher of two, and the first of two that are equal.
fn better(first: Cell, second: Cell) -> Cell {
    match (first, second) {
        (Some(a), Some(b)) => Some(if a.0 >= b.0 { a } else { b }),
        (first, second) => first.or(second),
    }
}
