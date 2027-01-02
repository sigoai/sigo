//! The notes in the text of a `MEMORY.md`, and changes of one of them that leave the rest of the
//! file as it is. The owner writes in this file too, so a note is an item of a list or a paragraph.

use std::ops::Range;

const EMPTY: &str = "No saved notes yet.";

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Note {
    /// What it says: without the mark of the list, on one line.
    pub words: String,
    lines: Range<usize>,
}

/// Lines that left the file, with what is needed to put them back.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Removed {
    pub lines: String,
    /// The line with text above them. `None` at the top of the file.
    pub below: Option<String>,
}

fn one_line(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// The text after the mark of a list, or `None` when the line has no mark.
fn after_mark(line: &str) -> Option<&str> {
    let line = line.trim_start();
    let rest = line.strip_prefix(['-', '*', '+']).or_else(|| {
        let digits = line.trim_start_matches(|c: char| c.is_ascii_digit());
        let count = line.len() - digits.len();
        (1..=9)
            .contains(&count)
            .then(|| digits.strip_prefix(['.', ')']))
            .flatten()
    })?;
    rest.starts_with(char::is_whitespace).then_some(rest)
}

/// What the note says that someone wrote as `text`, with or without the mark of a list.
pub(crate) fn words(text: &str) -> String {
    let text = text.trim();
    let bare = text
        .strip_prefix(['-', '*', '+'])
        .filter(|rest| rest.starts_with(char::is_whitespace));
    one_line(bare.unwrap_or(text))
}

fn is_heading(line: &str) -> bool {
    let rest = line.trim_start().trim_start_matches('#');
    rest.len() < line.trim_start().len() && (rest.is_empty() || rest.starts_with([' ', '\t', '\r']))
}

fn is_rule(line: &str) -> bool {
    let line: String = line.split_whitespace().collect();
    line.len() >= 3
        && ['-', '*', '_', '=']
            .iter()
            .any(|mark| line.chars().all(|c| c == *mark))
}

fn is_fence(line: &str) -> bool {
    let line = line.trim_start();
    line.starts_with("```") || line.starts_with("~~~")
}

pub(crate) fn notes(text: &str) -> Vec<Note> {
    let mut found: Vec<(Vec<&str>, Range<usize>)> = Vec::new();
    let mut open = false;
    let mut at = 0;
    let all: Vec<&str> = text.split('\n').collect();
    let mut left = all.as_slice();
    while let Some((line, mut after)) = left.split_first() {
        let mut block = vec![*line];
        let mut apart = false;
        // A fence that is never closed hides nothing.
        if is_fence(line)
            && let Some(close) = after.iter().position(|line| is_fence(line))
        {
            let (fenced, rest) = after.split_at(close + 1);
            block.extend(fenced);
            after = rest;
        } else if let Some(rest) = after_mark(line).filter(|_| !is_rule(line)) {
            open = false;
            apart = rest.trim().is_empty();
            block = vec![rest];
        } else {
            apart =
                line.trim().is_empty() || line.trim() == EMPTY || is_heading(line) || is_rule(line);
        }
        let end = at + left.len() - after.len();
        if !apart {
            match found.last_mut() {
                Some((text, lines)) if open => {
                    text.append(&mut block);
                    lines.end = end;
                }
                _ => found.push((block, at..end)),
            }
        }
        open = !apart;
        at = end;
        left = after;
    }
    found
        .into_iter()
        .map(|(text, lines)| Note {
            words: one_line(&text.join(" ")),
            lines,
        })
        .collect()
}

/// Every note with the heading that it stands under.
pub(crate) fn placed(text: &str) -> Vec<(Option<String>, String)> {
    let lines: Vec<&str> = text.split('\n').collect();
    let (mut heading, mut from) = (None, 0);
    let mut placed = Vec::new();
    for note in notes(text) {
        let between = lines.get(from..note.lines.start).unwrap_or_default();
        if let Some(line) = between.iter().rfind(|line| is_heading(line)) {
            heading = Some(line.trim().to_owned());
        }
        from = note.lines.end;
        placed.push((heading.clone(), note.words));
    }
    placed
}

/// The words of the note that `asked` names: exactly, else without regard to case, to the mark of a
/// list and to a period at the end.
pub(crate) fn find(text: &str, asked: &str) -> Option<String> {
    let all = notes(text);
    let exact = one_line(asked);
    if let Some(note) = all.iter().find(|note| note.words == exact) {
        return Some(note.words.clone());
    }
    let loose = |text: &str| {
        let bare = one_line(after_mark(text).unwrap_or(text));
        bare.trim_end_matches(['.', '\u{3002}']).to_lowercase()
    };
    let asked = loose(asked);
    all.into_iter()
        .map(|note| note.words)
        .find(|words| loose(words) == asked)
}

/// Adds a note as the last item of the file.
pub(crate) fn add(text: &str, words: &str) -> String {
    let mut lines: Vec<&str> = text
        .split('\n')
        .filter(|line| line.trim() != EMPTY)
        .collect();
    while lines.last().is_some_and(|line| line.trim().is_empty()) {
        lines.pop();
    }
    if lines.is_empty() {
        lines.push("# Memory");
    }
    if lines.last().is_some_and(|line| is_heading(line)) {
        lines.push("");
    }
    format!("{}\n- {words}\n", lines.join("\n"))
}

/// Puts `new` in the place of every note that says `old`, and only there. `None` when no note does.
pub(crate) fn replace(text: &str, old: &str, new: &str) -> Option<(String, Removed)> {
    change(text, old, Some(new))
}

/// Takes every note out that says `old`. `None` when no note does.
pub(crate) fn remove(text: &str, old: &str) -> Option<(String, Removed)> {
    change(text, old, None)
}

/// Puts lines that were there before back in the place of the note that says `new`.
pub(crate) fn restore(text: &str, new: &str, old: &Removed) -> Option<(String, Removed)> {
    let at = notes(text)
        .into_iter()
        .find(|note| note.words == new)?
        .lines;
    let (_, removed) = remove(text, new)?;
    let mut lines: Vec<&str> = text.split('\n').collect();
    lines.splice(at, old.lines.split('\n'));
    // The same words may stand in the file a second time.
    let restored = lines.join("\n");
    let restored = remove(&restored, new).map_or(restored, |(text, _)| text);
    Some((restored, removed))
}

fn is_blank(line: &str) -> bool {
    line.trim().is_empty()
}

fn change(text: &str, old: &str, new: Option<&str>) -> Option<(String, Removed)> {
    let mut lines: Vec<&str> = text.split('\n').collect();
    let mut same: Vec<Note> = notes(text);
    same.retain(|note| note.words == old);
    let first = same.first()?.lines.clone();
    let (above, rest) = lines.split_at(first.start);
    let (taken, _) = rest.split_at(first.len());
    let removed = Removed {
        lines: taken.join("\n"),
        below: above
            .iter()
            .rfind(|line| !is_blank(line))
            .map(|line| (*line).to_owned()),
    };
    let line = new.map(|new| {
        let old = taken.first().copied().unwrap_or_default();
        let mark = after_mark(old).map_or("-", |rest| old.strip_suffix(rest).unwrap_or("-"));
        format!("{mark} {new}")
    });
    for Note { lines: range, .. } in same.iter().rev() {
        if let Some(line) = &line
            && *range == first
        {
            lines.splice(range.clone(), [line.as_str()]);
            continue;
        }
        let (above, rest) = lines.split_at(range.start);
        let (_, below) = rest.split_at(range.len());
        // Two blank lines would stay where the note stood apart. The last, empty piece of the text is
        // no line: it is the end of the line before it.
        let doubled = above.last().is_some_and(|line| is_blank(line))
            && below.len() > 1
            && below.first().is_some_and(|line| is_blank(line));
        lines.drain(range.start..range.end + usize::from(doubled));
    }
    Some((lines.join("\n"), removed))
}

/// Puts lines back below the line that they stood under, or at the end when that one is gone.
pub(crate) fn put_back(text: &str, removed: &Removed) -> String {
    let mut lines: Vec<&str> = text
        .split('\n')
        .filter(|line| line.trim() != EMPTY)
        .collect();
    while lines.last().is_some_and(|line| is_blank(line)) {
        lines.pop();
    }
    let at = removed.below.as_ref().map_or(0, |below| {
        let above = lines.iter().position(|line| line == below);
        above.map_or(lines.len(), |above| above + 1)
    });
    let is_item = |line: &str| after_mark(line).is_some();
    let back: Vec<&str> = removed.lines.split('\n').collect();
    let item = back.first().is_some_and(|line| is_item(line));
    let (above, below) = lines.split_at(at);
    // A paragraph right under other text would become a part of it, and a list stands apart from its
    // heading.
    let apart_above = above.last().is_some_and(|line| !(item && is_item(line)));
    // The blank line that stood there already serves for the new one.
    let below = match below.split_first() {
        Some((first, rest)) if apart_above && is_blank(first) => rest,
        _ => below,
    };
    let apart_below = below
        .first()
        .is_some_and(|line| !is_blank(line) && !is_item(line));
    let mut all = above.to_vec();
    all.extend(apart_above.then_some(""));
    all.extend(back);
    all.extend(apart_below.then_some(""));
    all.extend(below);
    format!("{}\n", all.join("\n"))
}

#[cfg(test)]
mod tests {
    use super::*;

    const BY_HAND: &str = "# Memory\n\nKen is away\nuntil January 12.\n\n## Work\n\n* Use pnpm,\n  never npm\n  1. Also in CI\n- \n---\n```sh\nmake ship\n```\n\nRelease on Fridays\n";

    fn said(text: &str) -> Vec<String> {
        notes(text).into_iter().map(|note| note.words).collect()
    }

    #[test]
    fn a_file_written_by_hand_has_its_lists_and_its_paragraphs_as_notes() {
        assert_eq!(
            said(BY_HAND),
            [
                "Ken is away until January 12.",
                "Use pnpm, never npm",
                "Also in CI",
                "```sh make ship ```",
                "Release on Fridays",
            ]
        );
        assert_eq!(said("# Memory\n\nNo saved notes yet.\n"), [""; 0]);
        assert_eq!(said("```\n- open\n"), ["```", "open"]);
    }

    #[test]
    fn a_change_of_one_note_leaves_every_other_line() {
        let (text, _) = replace(BY_HAND, "Use pnpm, never npm", "Use bun").unwrap();
        assert_eq!(
            text,
            BY_HAND.replace("* Use pnpm,\n  never npm", "* Use bun")
        );
        let (text, _) = remove(BY_HAND, "Ken is away until January 12.").unwrap();
        assert_eq!(
            text,
            BY_HAND.replace("Ken is away\nuntil January 12.\n\n", "")
        );
        assert_eq!(remove(BY_HAND, "Nobody said this"), None);
    }

    #[test]
    fn what_was_taken_out_goes_back_where_it_was() {
        for note in said(BY_HAND) {
            let (without, removed) = remove(BY_HAND, &note).unwrap();
            assert!(!said(&without).contains(&note));
            assert_eq!(said(&put_back(&without, &removed)), said(BY_HAND), "{note}");
        }
        let list = "# Memory\n\n- One\n- Two\n- Three\n";
        for note in ["One", "Two", "Three"] {
            let (without, removed) = remove(list, note).unwrap();
            assert_eq!(put_back(&without, &removed), list);
        }
        // The line above is gone too.
        let (without, removed) = remove(list, "Two").unwrap();
        let (without, _) = remove(&without, "One").unwrap();
        assert_eq!(put_back(&without, &removed), "# Memory\n\n- Three\n- Two\n");
    }

    #[test]
    fn a_note_is_found_by_its_words_and_the_same_note_twice_goes_at_once() {
        let text = "- Use pnpm.\n- Use pnpm.\n- Use tabs\n";
        assert_eq!(find(text, "- use  PNPM").as_deref(), Some("Use pnpm."));
        assert_eq!(find(text, "Use spaces"), None);
        assert_eq!(remove(text, "Use pnpm.").unwrap().0, "- Use tabs\n");
        assert_eq!(
            replace(text, "Use pnpm.", "Use bun").unwrap().0,
            "- Use bun\n- Use tabs\n"
        );
    }

    #[test]
    fn a_new_note_follows_the_last_one() {
        assert_eq!(add("", "Use pnpm"), "# Memory\n\n- Use pnpm\n");
        assert_eq!(
            add("# Memory\n\nNo saved notes yet.\n", "Use pnpm"),
            "# Memory\n\n- Use pnpm\n"
        );
        assert_eq!(
            add("# Memory\n\n- One\n\n\n", "Two"),
            "# Memory\n\n- One\n- Two\n"
        );
    }
}
