//! What `OpenCode`'s screen is waiting for. It draws its message field and its dialogs behind a bar on the left, and
//! shows only by a color which choice the cursor is on.

use crate::look::{Hint, List, Look, Row, read_hints, split_number};
use crate::paint::{Screen, Span, Style};

const BAR: char = '\u{2503}';
/// Closes the bar of the message field.
const FOOT: char = '\u{2579}';
const PERMISSION: &str = "\u{25b3} Permission required";
const QUESTIONS: &str = "Questions";
/// `Always allow` says what it allows only while the cursor is on it.
const ALWAYS: &str = "Always allow";
const PERMISSION_CHOICES: &[&str] = &["Allow once", ALWAYS, "Reject"];
/// The first word of the line below the text while the field takes a command for the shell.
const SHELL: &str = "Shell";

pub(crate) fn look(screen: &Screen) -> Look {
    read(screen).unwrap_or(Look::Unknown { link: None })
}

/// What stands behind the bar in one row, and how the bar looks. A wide terminal has a column with facts to the right
/// of it, on the ground of the page.
fn behind_bar(row: &[Span]) -> Option<(Style, Vec<Span>)> {
    let at = row.iter().position(|span| !span.text.trim().is_empty())?;
    let first = row.get(at)?;
    let rest = first.text.trim_start().strip_prefix(BAR)?;
    let page = row.first()?.style.background;
    let mut spans = Vec::new();
    if !rest.is_empty() {
        spans.push(Span {
            text: rest.to_owned(),
            style: first.style,
        });
    }
    let after = row.get(at + 1..).unwrap_or_default();
    let has_ground = after
        .first()
        .is_some_and(|span| span.style.background != page);
    spans.extend(
        after
            .iter()
            .take_while(|span| !has_ground || span.style.background != page)
            .cloned(),
    );
    Some((first.style, spans))
}

fn text_of(row: &[Span]) -> String {
    let text: String = row.iter().map(|span| span.text.as_str()).collect();
    text.trim_end().to_owned()
}

fn read(screen: &Screen) -> Option<Look> {
    let rows: Vec<_> = screen.rows.iter().map(|row| behind_bar(row)).collect();
    let bottom = rows.iter().rposition(Option::is_some)?;
    let (bar, _) = rows.get(bottom)?.as_ref()?;
    let block: Vec<&[Span]> = rows
        .get(..=bottom)?
        .iter()
        .rev()
        .map_while(|row| row.as_ref().filter(|(style, _)| style == bar))
        .map(|(_, spans)| spans.as_slice())
        .collect();
    let top = bottom + 1 - block.len();
    let block: Vec<&[Span]> = block.into_iter().rev().collect();
    let below = screen.rows.get(bottom + 1).map(|row| text_of(row));
    if below.is_some_and(|below| below.trim_start().starts_with(FOOT)) {
        return message_field(screen, &block, top);
    }
    // A message of the person has the same bar. It is not the last thing on the screen while the field is open.
    dialog(&block)
}

/// The lines of the text, and below them one about the agent and its model.
fn message_field(screen: &Screen, block: &[&[Span]], top: usize) -> Option<Look> {
    let about = block.iter().rposition(|row| !text_of(row).is_empty())?;
    let covered = Look::Panel {
        keys: vec![Hint {
            key: "esc".to_owned(),
            words: "close".to_owned(),
        }],
        link: None,
    };
    let inside = screen
        .cursor
        .is_none_or(|(at, _)| !screen.cursor_hidden && (top..top + about).contains(&at));
    if !inside || text_of(block.get(about)?).trim_start().starts_with(SHELL) {
        return Some(covered);
    }
    let mut written = Vec::new();
    let mut quiet = String::new();
    for row in block.get(..about)? {
        let mut line = String::new();
        for span in *row {
            if span.style.is_quiet() {
                quiet.push_str(&span.text);
            } else {
                line.push_str(&span.text);
            }
        }
        written.push(line.trim().to_owned());
    }
    let some = |text: &str| Some(text.trim().to_owned()).filter(|text| !text.is_empty());
    let draft = some(&written.join("\n"));
    Some(Look::Ready {
        suggestion: None,
        example: some(&quiet).filter(|_| draft.is_none()),
        draft,
    })
}

/// `Build · Claude Sonnet Anthropic`: the agent, the model and, in gray, who provides it.
pub(super) fn model(screen: &Screen) -> Option<String> {
    let foot = screen
        .rows
        .iter()
        .rposition(|row| text_of(row).trim_start().starts_with(FOOT))?;
    let (_, about) = behind_bar(screen.rows.get(foot.checked_sub(1)?)?)?;
    let mut spans = about.iter().skip_while(|span| span.text.trim() != "\u{b7}");
    spans.next()?;
    let model = spans.find(|span| !span.text.trim().is_empty())?;
    (!model.style.is_quiet()).then(|| model.text.trim().to_owned())
}

fn dialog(block: &[&[Span]]) -> Option<Look> {
    let texts: Vec<String> = block.iter().map(|row| text_of(row)).collect();
    let first = texts.iter().position(|text| !text.is_empty())?;
    let last = texts.iter().rposition(|text| !text.is_empty())?;
    let hints = read_hints(texts.get(last)?);
    let list = if texts.get(first)?.trim() == PERMISSION {
        permission(block, &texts, first)
    } else {
        question(block, &texts, first, last)
    };
    if let Some(list) = list {
        return Some(Look::List(List { hints, ..list }));
    }
    let leaves = |hint: &Hint| matches!(hint.key.as_str(), "enter" | "esc");
    hints.iter().any(leaves).then_some(Look::Panel {
        keys: hints,
        link: None,
    })
}

/// The choices of a row, and whether the cursor is on them: that one stands on another ground.
fn choices_in(row: &[Span]) -> Option<Vec<(&str, bool)>> {
    let ground = row.first()?.style.background;
    let choices: Vec<(&str, bool)> = row
        .iter()
        .flat_map(|span| {
            let on = span.style.background != ground;
            span.text.split("  ").map(move |text| (text.trim(), on))
        })
        .filter(|(text, _)| PERMISSION_CHOICES.contains(text))
        .collect();
    (choices.len() > 1).then_some(choices)
}

/// The choices stand next to each other below what they are about.
fn permission(block: &[&[Span]], texts: &[String], first: usize) -> Option<List> {
    let (at, choices) = block
        .iter()
        .enumerate()
        .rev()
        .find_map(|(at, row)| Some((at, choices_in(row)?)))?;
    let about: Vec<&str> = texts
        .get(first + 1..at)?
        .iter()
        .map(|line| line.trim())
        .filter(|line| !line.is_empty())
        .collect();
    // `$ ls -a`, or `→ Edit notes.txt` above the change.
    let command = about.first().and_then(|line| line.strip_prefix("$ "));
    let title = about.first().map_or("", |line| {
        line.trim_start_matches(|c: char| !c.is_alphanumeric())
    });
    Some(List {
        title: if command.is_some() { "" } else { title }.to_owned(),
        command: command.map_or_else(String::new, |start| {
            let rest = about.iter().skip(1).copied();
            std::iter::once(start)
                .chain(rest)
                .collect::<Vec<_>>()
                .join("\n")
        }),
        // A narrow or low terminal shows only a part of it.
        partial: true,
        at: choices.iter().position(|(_, on)| *on)?,
        rows: choices
            .iter()
            .map(|(label, _)| Row {
                label: (*label).to_owned(),
                untold: *label == ALWAYS,
                ..Default::default()
            })
            .collect(),
        across: true,
        ..Default::default()
    })
}

/// A question, and its choices with numbers. The number that the cursor is on has the color of its words.
fn question(block: &[&[Span]], texts: &[String], first: usize, last: usize) -> Option<List> {
    let number = |at: usize| Some(split_number(texts.get(at)?.trim_start())?.0);
    // The question can have lines with numbers too, so the choices count from below.
    let mut starts: Vec<usize> = Vec::new();
    for at in (first..last).rev() {
        let next = starts.last().and_then(|at| number(*at));
        if number(at).is_some_and(|found| next.is_none_or(|next| found + 1 == next)) {
            starts.push(at);
        }
        if number(at) == Some(1) && !starts.is_empty() {
            break;
        }
    }
    starts.reverse();
    let start = *starts.first()?;
    let mut on = Vec::new();
    let mut rows = Vec::new();
    for (place, at) in starts.iter().enumerate() {
        let (number, words) = split_number(texts.get(*at)?.trim_start())?;
        let words = words.trim_start();
        let (checked, label) = ["[ ]", "[\u{2713}]"]
            .iter()
            .find_map(|mark| Some((Some(!mark.contains(' ')), words.strip_prefix(mark)?)))
            .unwrap_or((None, words));
        let end = starts.get(place + 1).copied().unwrap_or(last);
        let description: Vec<&str> = texts
            .get(at + 1..end)?
            .iter()
            .map(|line| line.trim())
            .filter(|line| !line.is_empty())
            .collect();
        let mut colors = block
            .get(*at)?
            .iter()
            .filter(|span| !span.text.trim().is_empty())
            .map(|span| span.style.color);
        if colors.next() == colors.next_back() {
            on.push(place);
        }
        rows.push(Row {
            number: Some(number),
            label: label.trim().to_owned(),
            description: description.join(" "),
            checked,
            ..Default::default()
        });
    }
    // None while the person writes an own answer.
    let [at] = on.as_slice() else {
        return None;
    };
    let mut above = first;
    if texts.get(above)?.trim() == QUESTIONS {
        above += 1;
    }
    // With several questions a row names them: `Color  Sizes  Submit`.
    if let Some(tabs) =
        (above..start).find(|at| texts.get(*at).is_some_and(|line| !line.is_empty()))
        && texts.get(tabs)?.ends_with("  Submit")
    {
        above = tabs + 1;
    }
    let title: Vec<&str> = texts
        .get(above..start)?
        .iter()
        .map(|line| line.trim())
        .filter(|line| !line.is_empty())
        .collect();
    Some(List {
        title: title.join(" "),
        cut: rows.first()?.number != Some(1),
        at: *at,
        rows,
        ..Default::default()
    })
}
