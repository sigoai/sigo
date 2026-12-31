//! What an agent's screen is waiting for: its message field, a list to choose from, or something
//! else (ADR-0102). One reader for every agent; what differs is in [`ScreenFacts`].

use sigo_types::reveal::has_hidden_characters;

use crate::paint::Screen;

/// What is particular about one agent's screen.
#[derive(Debug)]
pub(crate) struct ScreenFacts {
    pub field: Field,
    /// Marks the row a list is on, and the message field of [`Field::Marked`].
    pub marks: &'static [char],
    /// Starts of a quiet text in the message field that is an example, not a suggestion.
    pub examples: &'static [&'static str],
    /// Quiet text in the message field is what the agent suggests to send next.
    pub suggests: bool,
    /// The line above a command that waits for permission, and the question below it.
    pub command_box: Option<(&'static str, &'static str)>,
}

/// How an agent draws its message field.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Field {
    /// A mark stands before the text.
    Marked,
    /// The text stands between two rules, without a mark (Pi).
    BetweenRules,
    /// It and the dialogs stand behind a bar (`OpenCode`), which has a reader of its own.
    BehindBar,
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
    /// Some of what it is about is not in `about` or `command`.
    pub partial: bool,
    pub rows: Vec<Row>,
    /// Which row the cursor is on.
    pub at: usize,
    /// Rows are hidden above or below.
    pub cut: bool,
    /// The rows stand next to each other, so left and right move the cursor.
    pub across: bool,
    pub hints: Vec<Hint>,
}

#[derive(Debug, Clone, PartialEq, Default)]
pub(crate) struct Row {
    pub number: Option<u32>,
    pub label: String,
    pub description: String,
    /// Set for a row with a checkbox.
    pub checked: Option<bool>,
    /// The agent tells only while the cursor is on it what it allows, so no card offers it.
    pub untold: bool,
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
/// How much text a list without a frame may have.
const ABOUT_ROWS: usize = 12;
/// The longest command a card shows.
const COMMAND_MAX_CHARS: usize = 4096;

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

/// Whether a card can show this text exactly. The agent's own screen shows what does not fit here.
pub(crate) fn is_showable(text: &str) -> bool {
    text.chars().count() <= COMMAND_MAX_CHARS && !has_hidden_characters(text)
}

/// Without its white space, which depends on how wide a terminal is.
pub(crate) fn bare(text: &str) -> String {
    text.chars().filter(|c| !c.is_whitespace()).collect()
}

/// Equal but for white space and where a narrow terminal cut or wrapped it.
pub(crate) fn same_words(shown: &str, whole: &str) -> bool {
    let (shown, whole) = (bare(shown), bare(whole));
    match shown.strip_suffix('\u{2026}') {
        Some(start) => start.chars().count() >= 8 && whole.starts_with(start),
        None => shown == whole,
    }
}

pub(crate) fn look(screen: &Screen, facts: &ScreenFacts) -> Look {
    if facts.field == Field::BehindBar {
        return crate::opencode::look(screen);
    }
    let texts = screen.texts();
    let link = || find_link(&texts);
    let hint_rows = hint_rows(&texts);
    let field = match facts.field {
        Field::Marked => message_field(screen, &texts, facts, !hint_rows.is_empty()),
        Field::BetweenRules => field_between_rules(screen, &texts),
        Field::BehindBar => None,
    };
    if let Some(field) = field {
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

/// The text between the two lowest rules. Pi's dialogs stand there too, after a blank line. The upper rule can say what
/// Pi does, `── ⠴ Working ────`, and both can count the lines that do not fit.
fn field_between_rules(screen: &Screen, texts: &[String]) -> Option<Look> {
    let is_edge = |line: &str| line.starts_with("──") && line.ends_with("──");
    let mut edges = (0..texts.len())
        .rev()
        .filter(|at| texts.get(*at).is_some_and(|line| is_edge(line)));
    let (below, above) = (edges.next()?, edges.next()?);
    let width = |at: usize| texts.get(at).map(|line| line.chars().count());
    let field = texts.get(above + 1..below)?;
    let dialog = field.len() > 1 && field.first()?.trim().is_empty();
    let elsewhere = screen
        .cursor
        .is_some_and(|(at, _)| !(above + 1..below).contains(&at));
    if field.is_empty() || dialog || elsewhere || width(above) != width(below) {
        return None;
    }
    let draft: Vec<&str> = field.iter().map(|line| line.trim_end()).collect();
    let draft = draft.join("\n").trim().to_owned();
    Some(Look::Ready {
        draft: (!draft.is_empty()).then_some(draft),
        suggestion: None,
        example: None,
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
        if hides_more(line) || scrolls_back(line) {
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
pub(crate) fn read_hints(line: &str) -> Vec<Hint> {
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

/// The keys one word of a hint line names: `↑/↓`, `escape/ctrl+c`, `Esc`, `⌃]`, `⇧→`, `s`.
fn key_names(word: &str) -> Option<Vec<String>> {
    if let Some(key) = key_name(word) {
        return Some(vec![key]);
    }
    if word.starts_with(['←', '→', '↑', '↓']) || word.to_lowercase().starts_with("escape/")
    {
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

pub(crate) fn key_name(word: &str) -> Option<String> {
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
pub(crate) fn split_number(text: &str) -> Option<(u32, &str)> {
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

/// Codex says so while its conversation is scrolled up and its message field stays open:
/// `↓ Back to bottom · esc` above the field, `esc latest` below it.
fn scrolls_back(line: &str) -> bool {
    line.trim_end().ends_with("ottom · esc")
        || line.split('·').any(|part| part.trim() == "esc latest")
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
                untold: false,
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
    if let Some(command_box) = facts.command_box {
        match read_command_box(texts, first, command_box) {
            CommandBox::Whole { question, command } => {
                list.title = question;
                list.command = command;
                return Some(list);
            }
            // Its rows would answer for a command that nobody was shown.
            CommandBox::Unclear => return None,
            CommandBox::None => {}
        }
    }
    read_text_above(texts, first, at_cursor.row_at, &mut list);
    // What it asks permission for stands in its box, or nobody knows.
    list.partial |= facts.command_box.is_some();
    Some(list)
}

/// What stands above the rows of an agent that shows commands in a box of its own.
enum CommandBox {
    /// It asks about something else.
    None,
    Whole {
        question: String,
        command: String,
    },
    /// It asks about a command that is not on the screen from its first to its last character.
    Unclear,
}

/// The agent writes the head and the question at one indent and the command deeper, so a head or a
/// whole dialog inside the command is never taken for the agent's own.
fn read_command_box(texts: &[String], first: usize, (head, asks): (&str, &str)) -> CommandBox {
    let above: Vec<&str> = texts
        .iter()
        .take(first)
        .map(|line| inside_box(line).trim_end())
        .filter(|line| !line.is_empty())
        .collect();
    let Some((question, above)) = above.split_last() else {
        return CommandBox::None;
    };
    let is_head = |line: &str| line.trim_start().starts_with(head);
    let edge = indent(question);
    let read = || {
        let at = above
            .iter()
            .rposition(|line| is_head(line) && indent(line) == edge)?;
        let command = above.get(at + 1..)?;
        // The agent writes nothing behind the head. Text there, or another head right above, is a
        // command that wrapped to the edge of the dialog.
        let wrapped = above.get(at)?.trim() != head
            || command.iter().any(|line| indent(line) <= edge)
            || above
                .iter()
                .take(at)
                .rfind(|line| indent(line) <= edge)
                .is_some_and(|line| is_head(line));
        let command = without_indent(command);
        (question.ends_with('?') && !wrapped && !command.is_empty() && is_showable(&command))
            .then_some(command)
    };
    if let Some(command) = read() {
        return CommandBox::Whole {
            question: question.trim().to_owned(),
            command,
        };
    }
    // Only the agent itself draws a rule at the edge.
    let heads = above
        .iter()
        .rev()
        .take(LIST_REACH)
        .take_while(|line| !is_frame(line))
        .any(|line| is_head(line));
    if heads || question.contains(asks) {
        CommandBox::Unclear
    } else {
        CommandBox::None
    }
}

/// A rule at the edge of the screen. The agent moves in what it quotes, so a command cannot draw one.
fn is_frame(line: &str) -> bool {
    is_rule(line) && !line.starts_with(' ')
}

fn without_indent(lines: &[&str]) -> String {
    let filled = || lines.iter().filter(|line| !line.trim().is_empty());
    let shared = filled().map(|line| indent(line)).min().unwrap_or(0);
    filled()
        .map(|line| line.get(shared..).unwrap_or_default().trim_end())
        .collect::<Vec<_>>()
        .join("\n")
}

/// The title, the text and the command above the first row, whose words start at `row_at`.
fn read_text_above(texts: &[String], first: usize, row_at: usize, list: &mut List) {
    let line_at = |at: usize| texts.get(at).map_or("", |line| inside_box(line));
    let is_dashed = |line: &str| is_frame(line) && line.starts_with('\u{254c}');
    let start = first.saturating_sub(LIST_REACH);
    let mut lines: Vec<&str> = Vec::new();
    let mut boxed = None;
    let mut framed = false;
    let mut blanks = 0;
    // Until its start is found.
    list.partial = true;
    let mut at = first;
    while at > start {
        at -= 1;
        let line = line_at(at);
        if line.trim().is_empty() {
            blanks += 1;
            if blanks > 1 && !lines.is_empty() {
                // Two blank lines in what the agent quotes look the same as the end of it.
                list.partial = lines.iter().all(|line| indent(line) > row_at)
                    || (start..at).any(|at| is_frame(line_at(at)));
                break;
            }
            continue;
        }
        blanks = 0;
        if boxed.is_none() && is_dashed(line) {
            // The command stands between two dashed rules.
            let top = (start..at)
                .rev()
                .take_while(|at| !is_frame(line_at(*at)) || is_dashed(line_at(*at)))
                .find(|at| is_dashed(line_at(*at)));
            let Some(top) = top else { break };
            let command: Vec<&str> = (top + 1..at).map(line_at).collect();
            boxed = Some(without_indent(&command));
            at = top;
            continue;
        }
        if is_rule(line) {
            framed = is_frame(line);
            list.partial = !framed;
            break;
        }
        lines.push(line);
    }
    if !framed && lines.len() > ABOUT_ROWS {
        lines.truncate(ABOUT_ROWS);
        list.partial = true;
    }
    lines.reverse();
    // Without a box, the command goes from its `$` to the rows. Its other lines stand deeper.
    let shell = lines
        .iter()
        .position(|line| line.trim_start().starts_with("$ ") && indent(line) <= row_at)
        .filter(|_| boxed.is_none());
    if let Some(shell) = shell {
        let command = lines.split_off(shell);
        let rest = without_indent(command.get(1..).unwrap_or_default());
        let start = command.first().map_or("", |line| line.trim());
        format!("{}\n{rest}", start.strip_prefix("$ ").unwrap_or(start))
            .trim_end()
            .clone_into(&mut list.command);
        // The question above it is the start of the dialog.
        list.partial = !lines
            .iter()
            .any(|line| line.trim_end().ends_with('?') && indent(line) <= row_at);
    } else if let Some(command) = boxed {
        list.command = command;
    }
    let title = lines
        .iter()
        .rposition(|line| line.trim_end().ends_with('?'))
        .or_else(|| lines.iter().position(|line| line.contains('?')))
        .or(if lines.is_empty() { None } else { Some(0) });
    let Some(title) = title else {
        return;
    };
    lines
        .get(title)
        .map_or("", |line| line.trim())
        .clone_into(&mut list.title);
    list.about = lines
        .iter()
        .enumerate()
        .filter(|(at, line)| *at != title && !is_tab_bar(line))
        .map(|(_, line)| line.trim())
        .collect::<Vec<_>>()
        .join("\n");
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
        field: Field::Marked,
        marks: &['❯', '>'],
        examples: &["Try \""],
        suggests: true,
        command_box: None,
    };
    const AGY: ScreenFacts = ScreenFacts {
        field: Field::Marked,
        marks: &['>'],
        examples: &[],
        suggests: false,
        command_box: Some(("Requesting permission for:", "Run this command?")),
    };

    /// Painted screens recorded from the real agents (Claude Code 2.1.358, Codex 0.178.0,
    /// Antigravity 1.6.0), without personal data.
    fn seen(name: &str) -> Look {
        let raw = include_str!("../tests/fixtures/conversations/screens.json");
        let screens: serde_json::Value = serde_json::from_str(raw).unwrap();
        let facts = match &name[..2] {
            "cc" => &CLAUDE,
            "cx" => &crate::codex::ADAPTER.screen,
            "pi" => &crate::pi::ADAPTER.screen,
            "oc" => &crate::opencode::ADAPTER.screen,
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

    /// Codex 0.178.0 draws these lines while its conversation is scrolled up.
    #[test]
    fn a_message_field_stays_open_while_the_conversation_is_scrolled_up() {
        let field = |mark: &str, text: &str, above: &str, below: &str| {
            look(
                &Screen::parse(&format!(
                    "row 19\r\n{above}\r\n\r\n\x1b[48;2;243;243;243m{mark} {text}\x1b[0m\r\n\r\n  \
                     GPT-6.3-Astra ultra · ~/work/app\r\n  {below}\x1b[4;3H"
                )),
                &crate::codex::ADAPTER.screen,
            )
        };
        let ready = |draft: Option<&str>| Look::Ready {
            draft: draft.map(str::to_owned),
            suggestion: None,
            example: None,
        };
        for mark in ["›", "»"] {
            for (above, empty, written) in [
                ("", "? for shortcuts", "? for shortcuts"),
                (
                    "        ↓ Back to bottom · esc ",
                    "enter/esc latest · ? shortcuts",
                    "esc latest",
                ),
                (
                    " New activity · ↓ Back to bottom · esc",
                    "New activity · enter/esc latest",
                    "New activity · esc latest",
                ),
                (" ↓ Bottom · esc", "enter/esc latest", "esc latest"),
            ] {
                let placeholder = "\x1b[2mAsk Codex to do anything";
                assert_eq!(field(mark, placeholder, above, empty), ready(None));
                assert_eq!(field(mark, "fix it", above, written), ready(Some("fix it")));
            }
        }
        // A key that decides something still opens the panel.
        assert!(matches!(
            field("›", "text", "", "enter confirm · esc cancel"),
            Look::List(_) | Look::Panel { .. }
        ));
    }

    /// Claude Code and Antigravity draw a rule above and below the field, and keys around it mean nothing for it.
    #[test]
    fn a_message_field_between_rules_is_open_whatever_keys_stand_around_it() {
        let rule = "─".repeat(40);
        for facts in [&crate::claude::ADAPTER.screen, &crate::agy::ADAPTER.screen] {
            let mark = facts.marks[0];
            let screen = Screen::parse(&format!(
                "row 19\r\n  ↓ Back to bottom · esc\r\n{rule}\r\n{mark} \r\n{rule}\r\n  esc to cancel"
            ));
            assert!(matches!(
                look(&screen, facts),
                Look::Ready { draft: None, .. }
            ));
        }
    }

    #[test]
    fn pi_writes_between_two_rules_and_shows_its_dialogs_there_too() {
        let ready = |draft: Option<&str>| Look::Ready {
            draft: draft.map(str::to_owned),
            suggestion: None,
            example: None,
        };
        for name in ["start", "done", "working", "scrolled", "aborted"] {
            assert_eq!(seen(&format!("pi-{name}")), ready(None), "{name}");
        }
        assert_eq!(seen("pi-draft"), ready(Some("hello world")));
        assert_eq!(seen("pi-commands"), ready(Some("/")));
        let choose = list("pi-choose");
        assert_eq!(choose.title, "Which color do you want?");
        assert_eq!(labels(&choose), ["Red", "Green", "Blue"]);
        let sure = list("pi-sure");
        assert_eq!(sure.title, "Delete it?");
        assert_eq!(sure.about, "This removes notes.txt.");
        assert_eq!(labels(&sure), ["Yes", "No"]);
        // These have a field of their own, or keys that do more. Only Pi's own screen shows that.
        for name in ["name-it", "model", "thinking", "resume", "tree"] {
            let look = seen(&format!("pi-{name}"));
            let answerable = match &look {
                Look::Ready { .. } => true,
                Look::List(list) => list.is_plain(),
                Look::Panel { .. } | Look::Unknown { .. } => false,
            };
            assert!(!answerable, "{name} is {look:?}");
        }
    }

    #[test]
    fn opencode_writes_behind_a_bar() {
        let ready = |draft: Option<&str>, example: Option<&str>| Look::Ready {
            draft: draft.map(str::to_owned),
            suggestion: None,
            example: example.map(str::to_owned),
        };
        let example = Some("Ask anything\u{2026} \"Fix broken tests\"");
        assert_eq!(seen("oc-start"), ready(None, example));
        for name in ["done", "working", "scrolled", "rejected"] {
            assert_eq!(seen(&format!("oc-{name}")), ready(None, None), "{name}");
        }
        assert_eq!(seen("oc-draft"), ready(Some("hi you"), None));
        assert_eq!(seen("oc-commands"), ready(Some("/"), None));
        // Words written now would go to the list that lies over the field.
        assert!(matches!(seen("oc-models"), Look::Panel { .. }));
    }

    #[test]
    fn opencode_asks_behind_a_bar_and_marks_a_choice_only_by_its_color() {
        for name in ["oc-permission-shell", "oc-wide-permission"] {
            let shell = list(name);
            assert_eq!(shell.command, "ls -a", "{name}");
            assert_eq!(labels(&shell), ["Allow once", "Always allow", "Reject"]);
            assert_eq!((shell.at, shell.across, shell.partial), (0, true, true));
            let untold: Vec<bool> = shell.rows.iter().map(|row| row.untold).collect();
            assert_eq!(untold, [false, true, false]);
            assert!(!shell.is_plain());
        }
        for name in ["edit", "write"] {
            let file = list(&format!("oc-permission-{name}"));
            assert_eq!(
                (file.title.as_str(), file.command.as_str()),
                ("Edit notes.txt", "")
            );
        }
        assert_eq!(list("oc-permission-always").at, 1);

        let color = list("oc-question-1");
        assert_eq!(color.title, "Which color do you want?");
        assert_eq!(labels(&color), ["Red", "Green", "Type your own answer"]);
        assert_eq!(color.rows[0].description, "Warm");
        assert_eq!((color.at, color.rows[0].checked), (0, None));
        let sizes = list("oc-question-2-ticked");
        assert_eq!(sizes.title, "Which sizes should I make?");
        assert_eq!((sizes.at, sizes.rows[0].checked), (0, Some(true)));
        assert_eq!(sizes.rows[1].checked, Some(false));
        for (name, words) in [("confirm", "submit"), ("own", "submit")] {
            let Look::Panel { keys, .. } = seen(&format!("oc-question-{name}")) else {
                panic!("{name}");
            };
            assert_eq!(
                (keys[0].key.as_str(), keys[0].words.as_str()),
                ("enter", words)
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
