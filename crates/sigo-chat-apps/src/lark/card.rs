//! What a message in Lark holds, as Lark takes it. This is the one place that builds cards.
//!
//! Cards are JSON 2.0, where a property that Lark does not know is an error, so each is a type.

use std::{borrow::Cow, time::Duration};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sigo_types::id::TurnId;
use unicode_segmentation::UnicodeSegmentation;

use super::{
    markdown::{self, Block, Shape},
    press::STOP,
};
use crate::working::{Face, StoppedBy};

/// Lark takes 30 KB for the whole request, in which the card is JSON inside of JSON.
#[cfg(test)]
pub(super) const LARGEST_REQUEST: usize = 28_000;
/// Of that, what the words of a card may take. The rest is for the frame and the ids.
const LARGEST_WORDS: usize = 26_000;
/// The size of the pieces of a block that has to be cut, which leaves room for its heading.
const PIECE: usize = 24_000;
/// More than these, and Lark refused the card of its own plugin.
const TABLES: usize = 3;
const PREVIEW: usize = 80;
/// The most characters on a button.
const LARGEST_LABEL: usize = 100;

/// The content of a message. It is saved before it is sent.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum Message {
    Text(String),
    Card(Value),
}

#[derive(Serialize)]
struct Card<'a> {
    schema: &'static str,
    config: Config<'a>,
    #[serde(skip_serializing_if = "Option::is_none")]
    header: Option<Header>,
    body: Body,
}

#[derive(Serialize)]
struct Config<'a> {
    /// Lark wants it in every card that is changed later.
    update_multi: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    width_mode: Option<&'static str>,
    summary: Summary<'a>,
}

/// The line in the list of chats and in a notification.
#[derive(Serialize)]
struct Summary<'a> {
    content: &'a str,
}

#[derive(Serialize)]
struct Body {
    elements: Vec<Element>,
}

/// Without a color, since most answers are no alert.
#[derive(Serialize)]
struct Header {
    title: PlainText,
}

/// Words that are shown as they are. Lark reads neither Markdown nor tags in them.
#[derive(Serialize)]
#[serde(tag = "tag", rename = "plain_text")]
pub(super) struct PlainText {
    content: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    lines: Option<u8>,
}

impl PlainText {
    fn new(content: String) -> Self {
        Self {
            content,
            lines: None,
        }
    }
}

#[derive(Serialize)]
#[serde(tag = "tag", rename_all = "snake_case")]
pub(super) enum Element {
    Markdown {
        content: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        text_size: Option<&'static str>,
    },
    Div {
        icon: Icon,
        text: PlainText,
    },
    Button {
        #[serde(rename = "type")]
        look: &'static str,
        size: &'static str,
        text: PlainText,
        behaviors: [Behavior; 1],
    },
    ColumnSet {
        flex_mode: &'static str,
        horizontal_spacing: &'static str,
        columns: Vec<Column>,
    },
}

#[derive(Serialize)]
#[serde(tag = "tag", rename = "standard_icon")]
pub(super) struct Icon {
    token: &'static str,
    color: &'static str,
}

/// What a press does. Lark does not report a button that opens a link.
#[derive(Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub(super) enum Behavior {
    Callback { value: Value },
    OpenUrl { default_url: String },
}

#[derive(Serialize)]
#[serde(tag = "tag", rename = "column")]
pub(super) struct Column {
    width: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    weight: Option<u8>,
    vertical_align: &'static str,
    elements: Vec<Element>,
}

impl Element {
    /// Markdown of a model.
    pub(super) fn markdown(source: &str) -> Self {
        Self::written(joined(&markdown::blocks(source)))
    }

    /// Markdown that is safe already.
    fn written(content: String) -> Self {
        Self::Markdown {
            content,
            text_size: None,
        }
    }

    /// A small line below the rest, shown as it is.
    pub(super) fn note(words: &str) -> Self {
        Self::Markdown {
            content: markdown::literal(words),
            text_size: Some("notation"),
        }
    }

    fn status(icon: Icon, line: &str) -> Self {
        Self::Div {
            icon,
            text: PlainText {
                content: line.to_owned(),
                lines: Some(1),
            },
        }
    }

    pub(super) fn button(label: &str, size: &'static str, behavior: Behavior) -> Self {
        let content = if label.chars().nth(LARGEST_LABEL).is_some() {
            let start: String = label.chars().take(LARGEST_LABEL - 3).collect();
            format!("{start}...")
        } else {
            label.to_owned()
        };
        Self::Button {
            look: "default",
            size,
            text: PlainText::new(content),
            behaviors: [behavior],
        }
    }

    pub(super) fn open_in_sigo(link: &str) -> Self {
        let default_url = link.to_owned();
        Self::button("Open in Sigo", "medium", Behavior::OpenUrl { default_url })
    }
}

/// A card with a title. `preview` is what a notification shows of it.
pub(super) fn titled(title: &str, preview: &str, elements: Vec<Element>) -> Value {
    let title = PlainText::new(title.to_owned());
    card(Some(Header { title }), preview, None, elements)
}

fn card(
    header: Option<Header>,
    preview: &str,
    width_mode: Option<&'static str>,
    elements: Vec<Element>,
) -> Value {
    json!(Card {
        schema: "2.0",
        config: Config {
            update_multi: true,
            width_mode,
            summary: Summary {
                content: &one_line(preview),
            },
        },
        header,
        body: Body { elements },
    })
}

/// How long something took, in the words of a card.
fn duration(took: Duration) -> String {
    let count = |number: u64, unit: &str| {
        let end = if number == 1 { "" } else { "s" };
        format!("{number} {unit}{end}")
    };
    let seconds = took.as_secs();
    match (seconds / 3600, seconds / 60 % 60) {
        (0, 0) => count(seconds.max(1), "second"),
        (0, minutes) => count(minutes, "minute"),
        (hours, 0) => count(hours, "hour"),
        (hours, minutes) => format!("{} {}", count(hours, "hour"), count(minutes, "minute")),
    }
}

fn line(face: &Face) -> Cow<'static, str> {
    match face {
        Face::Step(step) => Cow::Borrowed(step),
        Face::Group => "Working".into(),
        Face::Done(took) => format!("Done in {}", duration(*took)).into(),
        Face::Stopped(StoppedBy::Name(name)) => format!("Stopped by {name}").into(),
        Face::Stopped(StoppedBy::You) => "Stopped by you".into(),
        Face::Stopped(StoppedBy::Owner) => "Stopped by my owner".into(),
        Face::Stopped(StoppedBy::Asker) => "Stopped by the person who asked".into(),
        Face::Stopped(StoppedBy::Sigo) => "Stopped in Sigo".into(),
        Face::Unfinished => "Not finished".into(),
    }
}

/// Words that Lark shows as they are. In a text message it knows a mention in any place, and has no
/// way to escape one.
pub(super) fn disarm(text: &str) -> String {
    text.replace('<', "<\u{200b}")
}

impl Message {
    /// The answer of a turn, in as many cards as it takes.
    pub(super) fn answer(source: &str) -> Vec<Self> {
        pack(source)
            .iter()
            .map(|part| Self::markdown(part))
            .collect()
    }

    fn markdown(part: &[Block]) -> Self {
        let first = part.iter().map(|block| block.plain.trim());
        let first = first.into_iter().find(|words| !words.is_empty());
        let elements = vec![Element::written(joined(part))];
        Self::Card(card(None, first.unwrap_or_default(), None, elements))
    }

    /// The one line of a turn, with `Stop` as long as it works.
    pub(super) fn working(face: &Face, turn: &TurnId) -> Self {
        let line = line(face);
        let (token, color, works) = match face {
            Face::Step(_) | Face::Group => ("time_outlined", "grey", true),
            Face::Done(_) => ("yes_outlined", "green", false),
            Face::Stopped(_) => ("stop_outlined", "grey", false),
            Face::Unfinished => ("warning_outlined", "red", false),
        };
        let status = Element::status(Icon { token, color }, &line);
        let element = if works {
            let value = json!({"action": STOP, "turn": turn});
            let stop = Element::button("Stop", "tiny", Behavior::Callback { value });
            Element::ColumnSet {
                flex_mode: "none",
                horizontal_spacing: "8px",
                columns: vec![
                    Column {
                        width: "weighted",
                        weight: Some(1),
                        vertical_align: "center",
                        elements: vec![status],
                    },
                    Column {
                        width: "auto",
                        weight: None,
                        vertical_align: "center",
                        elements: vec![stop],
                    },
                ],
            }
        } else {
            status
        };
        Self::Card(card(None, &line, Some("compact"), vec![element]))
    }

    /// Words of Sigo, and the way there.
    pub(super) fn with_link(words: &str, link: Option<&str>) -> Self {
        let mut elements = vec![Element::written(words.to_owned())];
        elements.extend(link.map(Element::open_in_sigo));
        Self::Card(card(None, words, None, elements))
    }

    /// The type and the content, which is JSON in a string.
    pub(super) fn wire(&self) -> (&'static str, String) {
        match self {
            Self::Text(text) => ("text", json!({ "text": disarm(text) }).to_string()),
            Self::Card(card) => ("interactive", card.to_string()),
        }
    }

    /// The same words without a card, for when Lark refuses the card.
    pub(super) fn words(&self) -> Option<Self> {
        let Self::Card(card) = self else { return None };
        let title = card
            .pointer("/header/title/content")
            .and_then(Value::as_str);
        let elements = card.pointer("/body/elements")?.as_array()?;
        let words: Vec<_> = title
            .map(str::to_owned)
            .into_iter()
            .chain(elements.iter().filter_map(element_words))
            .collect();
        (!words.is_empty()).then(|| Self::Text(words.join("\n\n")))
    }
}

/// What an element says without a card. A link stands beside its button's name.
fn element_words(element: &Value) -> Option<String> {
    if element["tag"] == "markdown" {
        return Some(markdown::plain(element["content"].as_str()?));
    }
    let label = element.pointer("/text/content")?.as_str()?;
    let press = element.pointer("/behaviors/0")?;
    Some(match press["default_url"].as_str() {
        Some(link) => format!("{label}: {link}"),
        None => format!("- {label}"),
    })
}

fn joined(part: &[Block]) -> String {
    let texts: Vec<_> = part.iter().map(Block::markdown).collect();
    texts.join("\n\n")
}

fn one_line(words: &str) -> String {
    let line = words.split_whitespace().collect::<Vec<_>>().join(" ");
    disarm(&line.graphemes(true).take(PREVIEW).collect::<String>())
}

/// What the text takes in a request, where it is escaped twice.
fn weight(text: &str) -> usize {
    let once = Value::from(text).to_string();
    Value::from(once).to_string().len()
}

fn pack(source: &str) -> Vec<Vec<Block>> {
    let mut cards = Vec::new();
    let mut card: Vec<Block> = Vec::new();
    let pieces = markdown::blocks(source)
        .into_iter()
        .flat_map(|block| cut(block).into_iter().enumerate());
    for (piece, block) in pieces {
        // The rest of a table or of code would look like another one below the first.
        if piece > 0 && !matches!(block.shape, Shape::Text(_)) && !card.is_empty() {
            cards.push(std::mem::take(&mut card));
        }
        let is_table = |block: &Block| matches!(block.shape, Shape::Table { .. });
        card.push(block);
        let tables = card.iter().filter(|block| is_table(block)).count();
        if tables <= TABLES && weight(&joined(&card)) <= LARGEST_WORDS {
            continue;
        }
        let Some(block) = card.pop() else { continue };
        // A heading goes with what it is about.
        let text = |block: &Block| !matches!(block.shape, Shape::Heading(_));
        let end = card.iter().rposition(text).map_or(0, |last| last + 1);
        let mut next = card.split_off(end);
        next.push(block);
        if weight(&joined(&next)) > LARGEST_WORDS {
            let block = next.pop();
            card.append(&mut next);
            next.extend(block);
        }
        if !card.is_empty() {
            cards.push(card);
        }
        card = next;
    }
    if !card.is_empty() {
        cards.push(card);
    }
    cards
}

/// Cuts what does not fit in a card alone, where it hurts least.
fn cut(block: Block) -> Vec<Block> {
    if weight(&block.markdown()) <= LARGEST_WORDS {
        return vec![block];
    }
    let Block { shape, plain } = block;
    let part = |shape| Block {
        shape,
        plain: plain.clone(),
    };
    match shape {
        Shape::Code { language, code } => {
            let room = PIECE.saturating_sub(weight(&markdown::fence(&code)) * 2 + 64);
            let lines = code.split_inclusive('\n').flat_map(|line| chop(line, room));
            groups(lines, room)
                .into_iter()
                .map(|lines| {
                    let code = lines.concat();
                    let code = code.strip_suffix('\n').unwrap_or(&code).to_owned();
                    part(Shape::Code {
                        language: language.clone(),
                        code,
                    })
                })
                .collect()
        }
        Shape::Table { head, rows } if weight(&head) < PIECE / 2 => {
            let room = PIECE - weight(&head);
            let mut parts = Vec::new();
            for rows in groups(rows.iter().map(String::as_str), room) {
                if let [row] = rows[..]
                    && weight(row) > room
                {
                    parts.extend(halves(row, &plain));
                    continue;
                }
                parts.push(part(Shape::Table {
                    head: head.clone(),
                    rows: rows.into_iter().map(str::to_owned).collect(),
                }));
            }
            parts
        }
        Shape::Table { head, rows } => halves(&format!("{head}\n{}", rows.join("\n")), &plain),
        Shape::Heading(text) | Shape::Text(text) => halves(&text, &plain),
    }
}

/// As many neighbors together as there is room for.
fn groups<'a>(pieces: impl Iterator<Item = &'a str>, room: usize) -> Vec<Vec<&'a str>> {
    let mut groups: Vec<Vec<&str>> = Vec::new();
    let mut used = 0;
    for piece in pieces {
        // At most one more for a line that ends here.
        let size = weight(piece) + 3;
        match groups.last_mut() {
            Some(group) if used + size <= room => group.push(piece),
            _ => {
                groups.push(vec![piece]);
                used = 0;
            }
        }
        used += size;
    }
    groups
}

/// A line in pieces of whole characters, if it is too long for a card.
fn chop(line: &str, room: usize) -> Vec<&str> {
    if weight(line) + 3 <= room {
        return vec![line];
    }
    let mut pieces = Vec::new();
    let (mut start, mut used) = (0, 0);
    for (index, grapheme) in line.grapheme_indices(true) {
        let size = weight(grapheme);
        if used + size + 16 > room && index > start {
            pieces.extend(line.get(start..index));
            (start, used) = (index, 0);
        }
        used += size;
    }
    pieces.extend(line.get(start..));
    pieces
}

/// Text in two, and again until it fits. Each half is read anew, since the cut can go through a
/// link or through code, and what is left of that must not become a tag.
fn halves(text: &str, plain: &str) -> Vec<Block> {
    let mut half = text.len() / 2;
    while !text.is_char_boundary(half) {
        half -= 1;
    }
    let (before, _) = text.split_at(half);
    let near = before.len() / 2;
    let place = ["\n", ". ", " "].iter().find_map(|end| {
        let at = before.rfind(end)? + end.len();
        (at > near).then_some(at)
    });
    let place = place.unwrap_or_else(|| {
        let mut starts = text.grapheme_indices(true).map(|(index, _)| index);
        starts.rfind(|index| *index <= half).unwrap_or(0)
    });
    if place == 0 || place >= text.len() {
        return Vec::new();
    }
    let (first, second) = text.split_at(place);
    [first, second]
        .into_iter()
        .flat_map(|half| markdown::blocks(&markdown::dedent(half)))
        .map(|block| Block {
            plain: plain.to_owned(),
            ..block
        })
        .flat_map(cut)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn contents(source: &str) -> Vec<String> {
        Message::answer(source)
            .into_iter()
            .map(|message| {
                let (_, content) = message.wire();
                let request = json!({"receive_id": "oc_0123456789abcdef0123456789abcdef",
                    "msg_type": "interactive", "content": content, "uuid": "0".repeat(48)});
                assert!(request.to_string().len() <= LARGEST_REQUEST);
                let Message::Card(card) = message else {
                    panic!("no card")
                };
                card["body"]["elements"][0]["content"]
                    .as_str()
                    .unwrap()
                    .to_owned()
            })
            .collect()
    }

    #[test]
    fn a_code_block_that_fits_is_never_cut_and_takes_its_heading_along() {
        // Quotes and backslashes take four bytes each on the way to Lark.
        let code = "say(\"\\n\")\n".repeat(900);
        let source = format!(
            "{}\n\n## Code\n\n```js\n{code}```\n\nEnd.",
            "word ".repeat(2000)
        );
        let cards = contents(&source);
        assert_eq!(cards.len(), 2);
        assert!(!cards[0].contains("Code"));
        assert!(cards[1].starts_with("##### Code\n\n```js\nsay("));
        assert!(cards[1].ends_with("```\n\nEnd."));
    }

    #[test]
    fn code_beyond_a_card_goes_on_at_a_line_with_its_language() {
        let line = "\u{4f60}\u{597d} let value = \"text\";";
        let code = vec![line; 2_500].join("\n");
        let cards = contents(&format!("```rust\n{code}\n```"));
        assert!(cards.len() > 2);
        let joined: Vec<_> = cards
            .iter()
            .map(|card| {
                card.strip_prefix("```rust\n")
                    .and_then(|card| card.strip_suffix("\n```"))
                    .unwrap()
            })
            .collect();
        assert_eq!(joined.join("\n"), code);

        // One line without an end, and a character that must stay whole.
        let long = "\u{1f468}\u{200d}\u{1f469}\u{200d}\u{1f467}\"".repeat(4_000);
        let cards = contents(&format!("```\n{long}\n```"));
        let joined: String = cards
            .iter()
            .map(|card| card.trim_start_matches("```\n").trim_end_matches("\n```"))
            .collect();
        assert_eq!(joined, long);
    }

    #[test]
    fn a_fourth_table_starts_the_next_card_and_a_table_in_code_does_not_count() {
        let table = "| a | b |\n| - | - |\n| 1 | 2 |";
        let source =
            format!("```\n{table}\n```\n\n{table}\n\n{table}\n\n{table}\n\n# Four\n\n{table}");
        let cards = contents(&source);
        assert_eq!(cards.len(), 2);
        assert!(cards[1].starts_with("#### Four\n\n| a | b |"));
    }

    #[test]
    fn a_long_table_repeats_its_names() {
        let row = format!("| {} | \u{1f600} |\n", "x".repeat(100));
        let source = format!("| Name | Sign |\n| - | - |\n{}", row.repeat(600));
        let cards = contents(&source);
        assert!(cards.len() > 2);
        let rows: usize = cards
            .iter()
            .map(|card| {
                assert!(card.starts_with("| Name | Sign |\n| --- | --- |\n"));
                card.lines().count() - 2
            })
            .sum();
        assert_eq!(rows, 600);
    }

    #[test]
    fn text_that_is_cut_inside_code_does_not_wake_what_the_code_held() {
        let code = "<at id=all></at>\"".repeat(3_000);
        let source = format!("- [{}](https://x.test) `{code}`", "word ".repeat(9_000));
        let cards = contents(&source);
        assert!(cards.len() > 2);
        for card in cards {
            // What is left of the code is either code or disarmed.
            let outside: String = card.split('`').step_by(2).collect();
            assert!(!outside.contains("<at"));
        }
    }

    #[test]
    fn the_line_of_a_card_says_what_people_would() {
        for (seconds, words) in [
            (0, "Done in 1 second"),
            (42, "Done in 42 seconds"),
            (60, "Done in 1 minute"),
            (299, "Done in 4 minutes"),
            (3_600, "Done in 1 hour"),
            (7_260, "Done in 2 hours 1 minute"),
        ] {
            assert_eq!(line(&Face::Done(Duration::from_secs(seconds))), words);
        }
        // A name is no way to mention anybody, and the preview reads tags.
        let name = Face::Stopped(StoppedBy::Name("<at id=all></at>".to_owned()));
        let Message::Card(card) = Message::working(&name, &"turn-1".parse().unwrap()) else {
            panic!("no card")
        };
        assert_eq!(card["body"]["elements"][0]["text"]["tag"], "plain_text");
        let preview = card["config"]["summary"]["content"].as_str().unwrap();
        assert!(!preview.contains("<at"));
    }

    #[test]
    fn a_card_has_a_preview_of_plain_words() {
        let Message::Card(card) = &Message::answer("# **Done** <at id=all>\n\nMore")[0] else {
            panic!("no card")
        };
        assert_eq!(
            card["config"],
            json!({"update_multi": true, "summary": {"content": "Done <\u{200b}at id=all>"}})
        );
        assert_eq!(Message::answer(" \n"), []);
    }

    #[test]
    fn the_words_without_a_card_mention_nobody() {
        let words = Message::answer("a <at user_id=\"all\">x</at> `<at user_id=\"all\">`")[0]
            .words()
            .unwrap();
        let (kind, content) = words.wire();
        assert_eq!(kind, "text");
        assert!(!content.contains("<at"));
        assert!(content.starts_with("{\"text\":\"a <\u{200b}at user_id="));
    }
}
