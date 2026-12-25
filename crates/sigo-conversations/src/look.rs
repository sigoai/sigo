//! What an agent's screen is waiting for: its message field, a list to choose from, or something
//! else (ADR-0102). One reader for every agent; what differs is in [`ScreenFacts`].

use crate::paint::Screen;

/// What is particular about one agent's screen.
#[derive(Debug)]
pub(crate) struct ScreenFacts {
    /// Marks the message field and the row a list is on.
    pub marks: &'static [char],
    /// Starts of a quiet text in the message field that is an example, not a suggestion.
    pub examples: &'static [&'static str],
    /// Quiet text in the message field is what the agent suggests to send next.
    pub suggests: bool,
    /// The line above a command that waits for permission.
    pub command_heads: &'static [&'static str],
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) enum Look {
    /// The message field is open.
    Ready {
        draft: Option<String>,
        suggestion: Option<String>,
        /// What one could write, as the agent words it: `Try "fix lint errors"`.
        example: Option<String>,
    },
    List(List),
    Panel {
        keys: Vec<Hint>,
        link: Option<String>,
    },
    /// Nothing Sigo knows. A screen that is being drawn looks like this too.
    Unknown {
        link: Option<String>,
    },
}

/// Rows with a cursor on one of them.
#[derive(Debug, Clone, PartialEq, Default)]
pub(crate) struct List {
    /// The text above the rows, a question where there is one.
    pub title: String,
    pub about: String,
    /// The command it is about, word for word.
    pub command: String,
    pub rows: Vec<Row>,
    /// Which row the cursor is on.
    pub at: usize,
    /// Rows are hidden above or below.
    pub cut: bool,
    pub hints: Vec<Hint>,
}

#[derive(Debug, Clone, PartialEq, Default)]
pub(crate) struct Row {
    pub number: Option<u32>,
    pub label: String,
    pub description: String,
    /// Set for a row with a checkbox.
    pub checked: Option<bool>,
}

/// A key from the hint line, in the agent's own words.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Hint {
    /// What presses it: `esc`, `ctrl+b`. Two keys in a row are joined by a space.
    pub key: String,
    pub words: String,
}

/// How many rows above the hint line a list and its text may take.
const LIST_REACH: usize = 60;
const ABOUT_ROWS: usize = 12;

impl List {
    /// Its hint line names only moving, choosing and leaving, and all of it is on the screen.
    pub(crate) fn is_plain(&self) -> bool {
        const MOVE: &[&str] = &["navigate", "move"];
        const CHOOSE: &[&str] = &["select", "confirm", "continue", "submit", "choose", "amend"];
        const LEAVE: &[&str] = &["cancel", "exit", "skip", "back", "go back", "close", "quit"];
        !self.cut
            && self.rows.len() > 1
            && self.rows.iter().all(|row| row.checked.is_none())
            && self.hints.iter().any(|hint| hint.key == "enter")
            && self.hints.iter().all(|hint| {
                let words = hint.words.to_lowercase();
                [MOVE, CHOOSE, LEAVE]
                    .iter()
                    .any(|known| known.contains(&words.as_str()))
            })
    }
}

/// Equal but for white space and where a narrow terminal cut or wrapped it.
pub(crate) fn same_words(shown: &str, whole: &str) -> bool {
    let bare = |text: &str| -> String { text.chars().filter(|c| !c.is_whitespace()).collect() };
    let (shown, whole) = (bare(shown), bare(whole));
    match shown.strip_suffix('\u{2026}') {
        Some(start) => start.chars().count() >= 8 && whole.starts_with(start),
        None => shown == whole,
    }
}

pub(crate) fn look(screen: &Screen, facts: &ScreenFacts) -> Look {
    let texts = screen.texts();
    let link = || find_link(&texts);
    let hint_rows = hint_rows(&texts);
    if let Some(field) = message_field(screen, &texts, facts, !hint_rows.is_empty()) {
        return field;
    }
    if hint_rows.is_empty() {
        return Look::Unknown { link: link() };
    }
    let first_hint = hint_rows.first().map_or(0, |(row, _)| *row);
    let hints = merge(hint_rows.into_iter().flat_map(|(_, hints)| hints));
    if let Some(mut list) = list_above(screen, &texts, first_hint, facts) {
        list.hints = hints;
        return Look::List(list);
    }
    Look::Panel {
        keys: hints,
        link: link(),
    }
}

fn merge(hints: impl Iterator<Item = Hint>) -> Vec<Hint> {
    let mut kept: Vec<Hint> = Vec::new();
    for hint in hints {
        if !kept.iter().any(|known| known.key == hint.key) {
            kept.push(hint);
        }
    }
    kept
}

fn is_rule(line: &str) -> bool {
    let line = line.trim();
    line.chars().count() >= 8 && line.chars().all(|c| matches!(c, '─' | '━' | '╌'))
}

/// The line without a box around it.
fn inside_box(line: &str) -> &str {
    let line = line.trim_end();
    let line = line.strip_suffix(['│', '┃']).unwrap_or(line).trim_end();
    let start = line.trim_start();
    start.strip_prefix(['│', '┃']).unwrap_or(line)
}

/// The text after the mark on a line that has one.
fn after_mark<'a>(line: &'a str, facts: &ScreenFacts) -> Option<&'a str> {
    let rest = inside_box(line).trim_start().strip_prefix(facts.marks)?;
    (rest.is_empty() || rest.starts_with(char::is_whitespace)).then_some(rest)
}

fn message_field(
    screen: &Screen,
    texts: &[String],
    facts: &ScreenFacts,
    hinted: bool,
) -> Option<Look> {
    let row = texts.iter().rposition(|line| {
        after_mark(line, facts).is_some_and(|rest| split_number(rest.trim_start()).is_none())
    })?;
    let ruled = row > 0
        && texts.get(row - 1).is_some_and(|line| is_rule(line))
        && texts.get(row + 1..)?.iter().any(|line| is_rule(line));
    let background = |at: usize| {
        screen
            .rows
            .get(at)
            .and_then(|spans| spans.first())
            .and_then(|span| span.style.background)
    };
    let below = texts.get(row + 1..).unwrap_or_default();
    let more = below
        .iter()
        .enumerate()
        .take_while(|(at, line)| {
            if ruled {
                !is_rule(line)
            } else {
                !line.trim().is_empty() && background(row + 1 + at) == background(row)
            }
        })
        .count();
    if !ruled {
        // Without a box around it the field is the last thing but the line about the model.
        let has_ground = background(row).is_some();
        let far = below
            .iter()
            .skip(more)
            .filter(|l| !l.trim().is_empty())
            .count()
            > 2;
        if hinted || far || (screen.cursor.is_some() && !has_ground) {
            return None;
        }
    }
    let elsewhere = match screen.cursor {
        Some((at, _)) => !(row..=row + more).contains(&at),
        // Plain text has no cursor. A list that is open further down shows that this is only an earlier message.
        None => below
            .iter()
            .skip(more)
            .any(|line| after_mark(line, facts).is_some()),
    };
    if elsewhere {
        return None;
    }
    let mut written = Vec::new();
    let mut quiet = String::new();
    for at in row..=row + more {
        let mut line = String::new();
        let mut marked = at != row;
        for span in screen.rows.get(at).into_iter().flatten() {
            let mut text = span.text.as_str();
            if !marked {
                let start = text
                    .trim_start()
                    .trim_start_matches(['│', '┃'])
                    .trim_start();
                let Some(rest) = start.strip_prefix(facts.marks) else {
                    continue;
                };
                marked = true;
                text = rest;
            }
            if span.style.is_quiet() {
                quiet.push_str(text);
            } else {
                line.push_str(text);
            }
        }
        let line = line.trim().trim_end_matches(['│', '┃']).trim_end();
        written.push(line.to_owned());
    }
    let draft = written.join("\n").trim().to_owned();
    let quiet = Some(quiet.trim().to_owned()).filter(|text| draft.is_empty() && !text.is_empty());
    let (example, suggestion): (Option<_>, Option<_>) = match quiet {
        Some(text) if facts.examples.iter().any(|start| text.starts_with(start)) => {
            (Some(text), None)
        }
        text => (None, text.filter(|_| facts.suggests)),
    };
    Some(Look::Ready {
        suggestion,
        example,
        draft: (!draft.is_empty()).then_some(draft),
    })
}

/// The lowest lines that name keys, at least one of which leaves or confirms.
fn hint_rows(texts: &[String]) -> Vec<(usize, Vec<Hint>)> {
    let mut rows = Vec::new();
    let bottom = texts
        .iter()
        .enumerate()
        .rev()
        .filter(|(_, line)| !line.trim().is_empty())
        .take(4);
    for (at, line) in bottom {
        // A narrow terminal wraps the line, so the part above belongs to it.
        if hides_more(line) {
            continue;
        }
        let mut hints = read_hints(inside_box(line));
        let next = texts.get(at + 1).map_or("", |next| next.trim());
        if let Some(last) = hints.last_mut()
            && !next.is_empty()
            && rows.is_empty()
            && read_hints(next).is_empty()
            && next.len() < 24
            && !line.trim_end().ends_with(['.', '?'])
        {
            last.words = format!("{} {next}", last.words.trim_start());
        }
        if !hints.is_empty() {
            rows.push((at, hints));
        }
    }
    rows.reverse();
    let decides = rows.iter().flat_map(|(_, hints)| hints).any(|hint| {
        let words = hint.words.to_lowercase();
        match hint.key.as_str() {
            "esc" => !words.starts_with("interrupt") && !words.starts_with("again"),
            "enter" => true,
            _ => false,
        }
    });
    if decides { rows } else { Vec::new() }
}

/// `esc to cancel`, `↑/↓ Navigate`, `ctrl+x r to report`, `Press enter to confirm or esc to cancel`.
fn read_hints(line: &str) -> Vec<Hint> {
    let line = line.trim();
    let line = line.strip_prefix("Keyboard:").unwrap_or(line);
    let mut hints = Vec::new();
    for part in line.split('·').flat_map(|part| part.split("  ")) {
        for part in part.split(" or ") {
            let part = part.trim();
            let part = part
                .strip_prefix("Press ")
                .or_else(|| part.strip_prefix("press "))
                .unwrap_or(part);
            let mut words = part.split_whitespace();
            let Some(keys) = words.next().and_then(key_names) else {
                continue;
            };
            let mut words: Vec<&str> = words.collect();
            let mut second = None;
            if let [chord, "to", ..] = words.as_slice()
                && chord.len() == 1
            {
                second = Some((*chord).to_owned());
                words.remove(0);
            }
            if words
                .first()
                .is_some_and(|word| matches!(*word, "to" | "for"))
            {
                words.remove(0);
            }
            if words.is_empty() && !matches!(keys.first().map(String::as_str), Some("esc")) {
                continue;
            }
            for key in keys {
                hints.push(Hint {
                    key: match &second {
                        Some(second) => format!("{key} {second}"),
                        None => key,
                    },
                    words: words.join(" "),
                });
            }
        }
    }
    hints
}

/// The keys one word of a hint line names: `↑/↓`, `Esc`, `⌃]`, `⇧→`, `s`.
fn key_names(word: &str) -> Option<Vec<String>> {
    if let Some(key) = key_name(word) {
        return Some(vec![key]);
    }
    if word.starts_with(['←', '→', '↑', '↓']) {
        return word
            .split('/')
            .flat_map(|part| {
                if part.chars().all(|c| "←→↑↓".contains(c)) {
                    part.chars().map(String::from).collect()
                } else {
                    vec![part.to_owned()]
                }
            })
            .map(|part| key_name(&part))
            .collect();
    }
    None
}

fn key_name(word: &str) -> Option<String> {
    let lower = word.to_lowercase();
    let named = match lower.as_str() {
        "esc" | "escape" => "esc",
        "enter" | "return" | "⏎" | "↵" => "enter",
        "tab" => "tab",
        "space" => "space",
        "backspace" => "backspace",
        "←" | "left" => "left",
        "→" | "right" => "right",
        "↑" | "up" => "up",
        "↓" | "down" => "down",
        "pgup" => "pageup",
        "pgdn" => "pagedown",
        _ => "",
    };
    if !named.is_empty() {
        return Some(named.to_owned());
    }
    for (mark, name) in [('⌃', "ctrl"), ('⇧', "shift"), ('⌥', "alt")] {
        if let Some(rest) = lower.strip_prefix(mark) {
            return key_name(rest).map(|key| format!("{name}+{key}"));
        }
    }
    for name in ["ctrl", "shift", "alt"] {
        if let Some(rest) = lower
            .strip_prefix(name)
            .and_then(|r| r.strip_prefix(['+', '-']))
        {
            return key_name(rest).map(|key| format!("{name}+{key}"));
        }
    }
    let mut chars = word.chars();
    if let (Some(only), None) = (chars.next(), chars.next())
        && (only.is_ascii_alphanumeric() || matches!(only, '?' | '/'))
    {
        return Some(only.to_string());
    }
    lower
        .strip_prefix('f')
        .is_some_and(|n| n.parse::<u8>().is_ok_and(|n| (1..=12).contains(&n)))
        .then_some(lower)
}

/// The digits of `3. Blue`, and what follows.
fn split_number(text: &str) -> Option<(u32, &str)> {
    let digits = text.bytes().take_while(u8::is_ascii_digit).count();
    let number = text.get(..digits)?.parse().ok()?;
    let rest = text.get(digits..)?.strip_prefix('.')?;
    (rest.is_empty() || rest.starts_with(' ')).then_some((number, rest))
}

fn indent(line: &str) -> usize {
    line.chars().take_while(|c| *c == ' ').count()
}

/// One line of a list, taken apart. `text_at` is the column its words start in.
struct Line {
    number: Option<u32>,
    checked: Option<bool>,
    label: String,
    description: String,
    text_at: usize,
    /// The column after the mark, where numbers stand.
    row_at: usize,
}

fn read_row(line: &str, facts: &ScreenFacts) -> Line {
    let line = inside_box(line);
    let marked = after_mark(line, facts);
    let rest = marked.unwrap_or(line);
    let row_at = line.chars().count() - rest.trim_start().chars().count();
    let mut text = rest.trim_start();
    let mut number = None;
    if let Some((n, after)) = split_number(text) {
        number = Some(n);
        text = after.trim_start();
    }
    let mut checked = None;
    for (mark, on) in [
        ("[ ]", false),
        ("[✔]", true),
        ("[x]", true),
        ("[X]", true),
        ("[✓]", true),
    ] {
        if let Some(after) = text.strip_prefix(mark) {
            checked = Some(on);
            text = after.trim_start();
            break;
        }
    }
    let text_at = line.chars().count() - text.chars().count();
    // A description stands in a column of its own, or after a dot.
    let (label, description) = text
        .split_once("  ")
        .or_else(|| number.and_then(|_| text.split_once(" · ")))
        .unwrap_or((text, ""));
    Line {
        number,
        checked,
        label: label.trim().trim_end_matches([' ', '✔', '▸']).to_owned(),
        description: description.trim().to_owned(),
        text_at,
        row_at,
    }
}

fn hides_more(line: &str) -> bool {
    let line = line.trim();
    matches!(line, "↑" | "↓") || (line.starts_with(['↑', '↓']) && line.ends_with(" more"))
}

fn list_above(screen: &Screen, texts: &[String], end: usize, facts: &ScreenFacts) -> Option<List> {
    let line_at = |at: usize| texts.get(at).map_or("", String::as_str);
    let start = end.saturating_sub(LIST_REACH);
    let cursor = (start..end)
        .rev()
        .take_while(|at| !is_rule(line_at(*at)) || line_at(*at).trim().starts_with('╌'))
        .find(|at| after_mark(line_at(*at), facts).is_some())?;
    let at_cursor = read_row(line_at(cursor), facts);
    // Rows without a number all start where the marked one does.
    let numbered = at_cursor.number.is_some()
        || (start..end).any(|at| {
            let row = read_row(line_at(at), facts);
            row.number.is_some() && at.abs_diff(cursor) < 4
        });
    let is_row = |at: usize| {
        let row = read_row(line_at(at), facts);
        if numbered {
            row.number.is_some() && row.row_at.abs_diff(at_cursor.row_at) <= 3
        } else {
            indent(line_at(at)) == at_cursor.row_at || at == cursor
        }
    };
    let belongs = |at: usize| {
        let line = line_at(at);
        !line.trim().is_empty()
            && !is_rule(line)
            && (is_row(at) || indent(line) >= at_cursor.row_at)
    };
    let mut first = cursor;
    while first > start && (belongs(first - 1) || hides_more(line_at(first - 1))) {
        first -= 1;
    }
    if numbered {
        // What stands above the first number is the text, whatever its indent.
        while first < cursor && !is_row(first) && !hides_more(line_at(first)) {
            first += 1;
        }
    }
    let mut last = cursor;
    while last + 1 < end && (belongs(last + 1) || hides_more(line_at(last + 1))) {
        last += 1;
    }
    // An unnumbered action after the rows, such as `Next`, may stand on its own.
    let mut list = List::default();
    let mut words_at = at_cursor.text_at;
    for at in first..=last {
        let line = line_at(at);
        if hides_more(line) {
            list.cut = true;
            continue;
        }
        let read = read_row(line, facts);
        let checkbox = list.rows.iter().any(|row| row.checked.is_some());
        let action = numbered && checkbox && read.number.is_none() && read.row_at < words_at;
        let folded = line.trim_start().starts_with('▸');
        if is_row(at) || action || folded || at == cursor {
            if at == cursor {
                list.at = list.rows.len();
            }
            if read.number.is_some() {
                words_at = read.text_at;
            }
            list.rows.push(Row {
                number: read.number,
                label: read.label.trim_start_matches(['▸', ' ']).to_owned(),
                description: read.description,
                checked: read.checked,
            });
        } else if let Some(row) = list.rows.last_mut() {
            // A quieter line below a row describes it; in the same style it goes on.
            let quiet = |at: usize| {
                screen
                    .rows
                    .get(at)
                    .and_then(|spans| spans.iter().rfind(|span| !span.text.trim().is_empty()))
                    .map(|span| (span.style.color, span.style.dim))
            };
            let words = line.trim();
            if !row.description.is_empty() {
                row.description = format!("{} {words}", row.description);
            } else if screen.cursor.is_some() && quiet(at) == quiet(at - 1) && at - 1 != cursor {
                row.label = format!("{} {words}", row.label);
            } else {
                words.clone_into(&mut row.description);
            }
        }
    }
    read_text_above(texts, first, facts, &mut list);
    Some(list)
}

/// The title, the text and the command above the first row.
fn read_text_above(texts: &[String], first: usize, facts: &ScreenFacts, list: &mut List) {
    let mut lines: Vec<&str> = Vec::new();
    let mut blanks = 0;
    let mut inner_rule = false;
    for line in texts.iter().take(first).rev() {
        let line = inside_box(line);
        if line.trim().is_empty() {
            blanks += 1;
            if blanks > 1 && !lines.is_empty() {
                break;
            }
            continue;
        }
        if line.trim().chars().all(|c| c == '╌') {
            inner_rule = true;
            blanks = 0;
            lines.push("");
            continue;
        }
        if is_rule(line) || lines.len() >= ABOUT_ROWS {
            break;
        }
        blanks = 0;
        lines.push(line);
    }
    lines.reverse();
    let is_command_head = |line: &&str| {
        facts
            .command_heads
            .iter()
            .any(|head| line.trim().starts_with(head))
    };
    let title = lines
        .iter()
        .rposition(|line| line.trim_end().ends_with('?'))
        .or_else(|| lines.iter().position(|line| line.contains('?')))
        .or_else(|| lines.iter().position(|line| !line.is_empty()));
    let Some(title) = title else {
        return;
    };
    lines
        .get(title)
        .map_or("", |line| line.trim())
        .clone_into(&mut list.title);
    let mut command = Vec::new();
    let mut about = Vec::new();
    let mut in_command = false;
    for (at, line) in lines.iter().enumerate() {
        if at == title || is_tab_bar(line) {
            in_command = false;
            continue;
        }
        if line.is_empty() {
            // Between two dashed rules.
            in_command = inner_rule && !in_command;
            continue;
        }
        if let Some(shell) = line.trim_start().strip_prefix("$ ") {
            command.push(shell.to_owned());
        } else if in_command {
            command.push(line.trim_end().to_owned());
        } else if is_command_head(line) {
            in_command = !inner_rule;
        } else {
            about.push(line.trim().to_owned());
        }
    }
    let shared = command
        .iter()
        .filter(|line| !line.is_empty())
        .map(|line| indent(line))
        .min()
        .unwrap_or(0);
    list.command = command
        .iter()
        .map(|line| line.get(shared..).unwrap_or_default())
        .collect::<Vec<_>>()
        .join("\n");
    list.about = about.join("\n");
}

/// Claude Code's row of questions: `Ask  Size ✔   Color   Submit`.
fn is_tab_bar(line: &str) -> bool {
    let line = line.trim();
    line.starts_with("Ask  ") || (line.starts_with('←') && line.ends_with('→'))
}

/// The address a sign-in shows.
fn find_link(texts: &[String]) -> Option<String> {
    let texts = texts.get(texts.len().saturating_sub(30)..)?;
    let signs_in = texts.iter().any(|line| {
        let line = line.to_lowercase();
        ["sign in", "log in", "login", "paste code"]
            .iter()
            .any(|words| line.contains(words))
    });
    if !signs_in {
        return None;
    }
    let at = texts.iter().rposition(|line| line.contains("https://"))?;
    let line = texts.get(at)?;
    let start = line.find("https://")?;
    let mut link = line.get(start..)?.trim_end().to_owned();
    if let Some(end) = link.find(char::is_whitespace) {
        link.truncate(end);
    } else if link.len() > 60 {
        // A long address goes on in the next lines.
        for next in texts.get(at + 1..).unwrap_or_default() {
            let next = next.trim();
            if next.is_empty() || next.contains(' ') {
                break;
            }
            link.push_str(next);
        }
    }
    Some(link)
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    pub(crate) const CLAUDE: ScreenFacts = ScreenFacts {
        marks: &['❯', '>'],
        examples: &["Try \""],
        suggests: true,
        command_heads: &[],
    };
    const CODEX: ScreenFacts = ScreenFacts {
        marks: &['›'],
        examples: &[],
        suggests: false,
        command_heads: &[],
    };
    const AGY: ScreenFacts = ScreenFacts {
        marks: &['>'],
        examples: &[],
        suggests: false,
        command_heads: &["Requesting permission for:"],
    };

    /// Painted screens recorded from the real agents (Claude Code 2.1.358, Codex 0.178.0,
    /// Antigravity 1.6.0), without personal data.
    fn seen(name: &str) -> Look {
        let raw = include_str!("../tests/fixtures/conversations/screens.json");
        let screens: serde_json::Value = serde_json::from_str(raw).unwrap();
        let facts = match &name[..2] {
            "cc" => &CLAUDE,
            "cx" => &CODEX,
            _ => &AGY,
        };
        look(&Screen::parse(screens[name].as_str().unwrap()), facts)
    }

    fn list(name: &str) -> List {
        match seen(name) {
            Look::List(list) => list,
            other => panic!("{name} is {other:?}"),
        }
    }

    fn labels(list: &List) -> Vec<&str> {
        list.rows.iter().map(|row| row.label.as_str()).collect()
    }

    #[test]
    fn an_open_message_field_is_ready() {
        for (name, example) in [
            ("cc-ready", Some("Try \"edit <filepath> to\u{2026}\"")),
            ("cc-ready-light", Some("Try \"refactor <filepath>\"")),
            ("cc-answered", None),
            ("cx-ready", None),
            ("cx-done", None),
            ("ag-ready", None),
            ("ag-question-done", None),
        ] {
            assert_eq!(
                seen(name),
                Look::Ready {
                    draft: None,
                    suggestion: None,
                    example: example.map(str::to_owned),
                },
                "{name}"
            );
        }
    }

    #[test]
    fn tells_a_draft_from_an_example_and_a_suggestion() {
        let field = |text: &str| {
            let rule = "─".repeat(40);
            look(
                &Screen::parse(&format!(
                    "done\r\n{rule}\r\n❯\u{a0}{text}\x1b[0m\r\n{rule}\r\n  ? for shortcuts"
                )),
                &CLAUDE,
            )
        };
        let ready = |draft: &str, suggestion: &str, example: &str| {
            let some = |text: &str| (!text.is_empty()).then(|| text.to_owned());
            Look::Ready {
                draft: some(draft),
                suggestion: some(suggestion),
                example: some(example),
            }
        };
        // Claude Code's dark theme dims them, its light theme draws them gray.
        for quiet in ["\x1b[2m", "\x1b[38;2;95;95;95m"] {
            let example = "Try \"fix lint errors\"";
            assert_eq!(field(&format!("{quiet}{example}")), ready("", "", example));
            assert_eq!(
                field(&format!("{quiet}run the tests")),
                ready("", "run the tests", "")
            );
            assert_eq!(
                field(&format!("\x1b[38;2;76;76;238m/effort  {quiet}[low|high]")),
                ready("/effort", "", "")
            );
        }
        assert_eq!(field("run the\r\n  tests"), ready("run the\ntests", "", ""));
        for typed in ["\x1b[38;2;0;0;0m", "\x1b[38;2;255;255;255m"] {
            assert_eq!(field(&format!("{typed}fix it")), ready("fix it", "", ""));
        }
    }

    #[test]
    fn plain_lists_only_move_choose_and_leave() {
        for (name, title, rows, at) in [
            (
                "cc-trust",
                "Trust this folder?",
                vec!["No, exit", "Yes, I trust this folder"],
                0,
            ),
            (
                "cx-permissions",
                "Update Model Permissions",
                vec![
                    "Ask for approval",
                    "Approve for me",
                    "Full Access",
                    "Read Only (current)",
                ],
                3,
            ),
        ] {
            let list = list(name);
            assert!(list.is_plain(), "{name}");
            assert_eq!(
                (list.title.as_str(), labels(&list), list.at),
                (title, rows, at)
            );
        }
        assert!(list("cx-start").is_plain());
        assert!(list("ag-start").is_plain());
        for name in [
            "cc-model",
            "cx-model",
            "ag-model",
            "cc-permission",
            "cc-ask1",
        ] {
            assert!(!list(name).is_plain(), "{name}");
        }
        for name in ["cc-status", "cc-effort", "cx-status"] {
            assert!(
                matches!(seen(name), Look::Panel { link: None, .. }),
                "{name}"
            );
        }
    }

    #[test]
    fn reads_a_permission_with_its_command() {
        let list = list("cc-permission");
        assert_eq!(list.title, "Do you want to proceed?");
        assert_eq!(list.command, "touch probe-file.txt");
        assert_eq!(
            labels(&list),
            [
                "Yes",
                "Yes, and always allow access to ~/work/app from this project",
                "Yes, and switch to auto mode",
                "No"
            ]
        );
    }

    #[test]
    fn reads_questions_with_boxes_descriptions_and_the_cursor() {
        let first = list("cc-ask1");
        assert_eq!(first.title, "Which checks should I run?");
        assert_eq!(first.rows[1].description, "Type into it");
        assert_eq!(first.rows[1].checked, Some(false));
        assert_eq!(labels(&first)[4], "Next");
        let ticked = list("ag-question-ticked");
        assert_eq!((ticked.at, ticked.rows[0].checked), (1, Some(true)));
        let codex = list("cx-ask-3");
        assert_eq!((codex.at, labels(&codex)[3]), (2, "Other"));
        assert_eq!(labels(&list("cc-review")), ["Submit answers", "Cancel"]);
    }

    #[test]
    fn names_the_keys_of_a_panel_in_the_agents_words() {
        let Look::Panel { keys, .. } = seen("cx-status") else {
            panic!("a panel");
        };
        assert!(keys.contains(&Hint {
            key: "u".into(),
            words: "usage settings".into()
        }));
        assert!(keys.contains(&Hint {
            key: "esc".into(),
            words: "close".into()
        }));
    }

    #[test]
    fn shows_the_address_of_a_sign_in() {
        let text = "Browser didn't open? Use the url below to sign in\r\n\r\n\
            https://claude.ai/oauth/authorize?code=true&client_id=9d1c250a-e61b-44d9-88ed-5944d1962f5e&re\r\n\
            sponse_type=code\r\n\r\nPaste code here if prompted > \r\n\r\nEsc to cancel";
        assert_eq!(
            look(&Screen::parse(text), &CLAUDE),
            Look::Panel {
                keys: vec![Hint { key: "esc".into(), words: "cancel".into() }],
                link: Some("https://claude.ai/oauth/authorize?code=true&client_id=9d1c250a-e61b-44d9-88ed-5944d1962f5e&response_type=code".into()),
            }
        );
    }
}
