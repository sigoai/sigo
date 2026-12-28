//! Turns the Markdown of a model into blocks that Lark shows as they were meant.
//!
//! Lark reads its own tags in Markdown: `<at id=all></at>` notifies a whole group, and an unknown
//! person or a picture makes it refuse the card. So the text is read once and written again, and
//! outside code nothing is left that Lark could take for a tag or a picture.

use std::{collections::HashMap, fmt::Write};

use markdown::{
    Constructs, ParseOptions,
    mdast::{AlignKind, List, Node, Table},
    unist::Position,
};

/// A piece that is only cut when it does not fit in a card alone.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Block {
    pub shape: Shape,
    /// Its words, for the preview of a card.
    pub plain: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) enum Shape {
    Heading(String),
    Text(String),
    Code { language: String, code: String },
    Table { head: String, rows: Vec<String> },
}

impl Block {
    pub(super) fn markdown(&self) -> String {
        match &self.shape {
            Shape::Heading(text) | Shape::Text(text) => text.clone(),
            Shape::Code { language, code } => {
                let fence = fence(code);
                format!("{fence}{language}\n{code}\n{fence}")
            }
            Shape::Table { head, rows } => format!("{head}\n{}", rows.join("\n")),
        }
    }
}

/// Longer than any row of backticks in the code, so that nothing in it ends the block.
pub(super) fn fence(code: &str) -> String {
    "`".repeat((longest_ticks(code) + 1).max(3))
}

fn longest_ticks(text: &str) -> usize {
    text.split(|c| c != '`').map(str::len).max().unwrap_or(0)
}

fn options() -> ParseOptions {
    ParseOptions {
        constructs: Constructs {
            gfm_strikethrough: true,
            gfm_table: true,
            gfm_task_list_item: true,
            ..Constructs::default()
        },
        // `~5 minutes` means about five.
        gfm_strikethrough_single_tilde: false,
        ..ParseOptions::default()
    }
}

pub(super) fn blocks(source: &str) -> Vec<Block> {
    let Ok(root) = markdown::to_mdast(source, &options()) else {
        return vec![Block {
            shape: Shape::Text(literal(source)),
            plain: source.to_owned(),
        }];
    };
    let mut links = HashMap::new();
    collect_links(&root, &mut links);
    let mut writer = Writer {
        source,
        links,
        blocks: Vec::new(),
        list: String::new(),
    };
    writer.children(&root);
    writer.blocks
}

fn collect_links(node: &Node, links: &mut HashMap<String, String>) {
    if let Node::Definition(definition) = node {
        links
            .entry(definition.identifier.clone())
            .or_insert_with(|| definition.url.clone());
    }
    for child in node.children().into_iter().flatten() {
        collect_links(child, links);
    }
}

/// Every character that could mean something, as an entity.
pub(super) fn literal(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        if "<>&`*_[]()!|~\\#".contains(c) {
            let _ = write!(out, "&#{};", u32::from(c));
        } else {
            out.push(c);
        }
    }
    out
}

/// The entities of [`literal`] and [`text`] as the characters they stand for.
pub(super) fn plain(markdown: &str) -> String {
    let mut out = String::with_capacity(markdown.len());
    let mut rest = markdown;
    while let Some((before, entity)) = rest.split_once("&#") {
        out.push_str(before);
        let named = entity
            .split_once(';')
            .and_then(|(code, after)| Some((char::from_u32(code.parse().ok()?)?, after)));
        if let Some((c, after)) = named {
            out.push(c);
            rest = after;
        } else {
            out.push_str("&#");
            rest = entity;
        }
    }
    out + rest
}

/// Text as its author wrote it, with its own escapes, and without what starts a tag or code.
fn text(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut chars = raw.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '<' => out.push_str("&#60;"),
            '`' => out.push_str("&#96;"),
            '\\' => match chars.next() {
                Some('<') => out.push_str("&#60;"),
                Some('`') => out.push_str("&#96;"),
                next => {
                    out.push('\\');
                    out.extend(next);
                }
            },
            '\n' => {
                out.push('\n');
                // The signs of the list or the quote around it.
                while chars.next_if(|c| matches!(c, ' ' | '\t' | '>')).is_some() {}
            }
            _ => out.push(c),
        }
    }
    out
}

/// An address that Lark opens, written so that it cannot end its link early.
fn address(url: &str) -> Option<String> {
    let url = url::Url::parse(url).ok()?;
    if !matches!(url.scheme(), "http" | "https") {
        return None;
    }
    let mut out = String::new();
    for c in url.as_str().chars() {
        match c {
            '(' | ')' | '<' | '>' | '`' | '|' | '\\' | '*' => {
                let _ = write!(out, "%{:02X}", u32::from(c));
            }
            _ => out.push(c),
        }
    }
    Some(out)
}

fn push_link(out: &mut String, label: &str, url: &str) {
    if out.ends_with('!') && !out.ends_with("\\!") {
        // Together they would be a picture.
        out.pop();
        out.push_str("&#33;");
    }
    let label = if label.trim().is_empty() { url } else { label };
    let _ = write!(out, "[{label}]({url})");
}

fn code_span(value: &str) -> String {
    let value = value.replace('\n', " ");
    let ticks = "`".repeat(longest_ticks(&value) + 1);
    let edge = |c: char| c == '`' || c == ' ';
    let pad = if value.starts_with(edge) && value.ends_with(edge)
        || value.starts_with('`')
        || value.ends_with('`')
    {
        " "
    } else {
        ""
    };
    format!("{ticks}{pad}{value}{pad}{ticks}")
}

fn is_line_break(html: &str) -> bool {
    let html = html.trim();
    ["<br>", "<br/>", "<br />"]
        .iter()
        .any(|tag| html.eq_ignore_ascii_case(tag))
}

/// The first word of what stands behind a fence, if it can be a language.
fn language(info: Option<&String>) -> String {
    info.filter(|name| {
        name.len() <= 30
            && name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'#' | b'-' | b'_' | b'.'))
    })
    .cloned()
    .unwrap_or_default()
}

/// Takes away the indentation that all lines share with the first, since four spaces mean code.
pub(super) fn dedent(text: &str) -> String {
    let shared = text.len() - text.trim_start_matches(' ').len();
    text.lines()
        .map(|line| {
            let own = line.len() - line.trim_start_matches(' ').len();
            line.get(own.min(shared)..).unwrap_or_default()
        })
        .collect::<Vec<_>>()
        .join("\n")
}

#[derive(Clone, Copy, Default)]
struct Style {
    bold: bool,
    italic: bool,
    link: bool,
}

struct Writer<'a> {
    source: &'a str,
    links: HashMap<String, String>,
    blocks: Vec<Block>,
    /// The items of the list so far. Code, tables and quotes in it stand between two lists,
    /// because Lark knows them only at the beginning of a line.
    list: String,
}

impl Writer<'_> {
    fn children(&mut self, node: &Node) {
        for child in node.children().into_iter().flatten() {
            self.block(child);
        }
    }

    fn push(&mut self, shape: Shape, plain: String) {
        self.blocks.push(Block { shape, plain });
    }

    fn push_text(&mut self, text: String, plain: String) {
        if !text.trim().is_empty() {
            self.push(Shape::Text(text), plain);
        }
    }

    fn block(&mut self, node: &Node) {
        match node {
            Node::Heading(heading) => {
                let words = self.inline(&heading.children, Style::default());
                let words = words.replace('\n', " ");
                if !words.trim().is_empty() {
                    // Lark's first three sizes are far larger than the text of a chat.
                    let level = if heading.depth == 1 { "####" } else { "#####" };
                    self.push(
                        Shape::Heading(format!("{level} {}", words.trim())),
                        node.to_string(),
                    );
                }
            }
            Node::Paragraph(paragraph) => {
                let words = self.inline(&paragraph.children, Style::default());
                self.push_text(words, node.to_string());
            }
            Node::Code(code) => self.push(
                Shape::Code {
                    language: language(code.lang.as_ref()),
                    code: code.value.clone(),
                },
                code.value.clone(),
            ),
            Node::Table(table) => self.table(table, node.to_string()),
            Node::List(list) => {
                let outer = std::mem::take(&mut self.list);
                self.items(list, 0);
                self.end_list();
                self.list = outer;
            }
            Node::Blockquote(_) => self.quote(node),
            Node::ThematicBreak(_) => self.push_text("---".to_owned(), String::new()),
            Node::Html(html) if is_line_break(&html.value) => {}
            // Without its tags it is Markdown again.
            Node::Html(html) => self
                .blocks
                .extend(blocks(&html.value.replace('<', "&#60;"))),
            Node::Definition(_) => {}
            _ => self.children(node),
        }
    }

    fn quote(&mut self, node: &Node) {
        let before = std::mem::take(&mut self.blocks);
        self.children(node);
        let inner = std::mem::replace(&mut self.blocks, before);
        let mut quoted: Option<(String, String)> = None;
        for block in inner {
            let (Shape::Heading(text) | Shape::Text(text)) = &block.shape else {
                if let Some((text, plain)) = quoted.take() {
                    self.push_text(text, plain);
                }
                self.blocks.push(block);
                continue;
            };
            let lines = text
                .lines()
                .map(|line| format!("> {line}"))
                .collect::<Vec<_>>()
                .join("\n");
            quoted = Some(match quoted {
                Some((before, plain)) => (format!("{before}\n>\n{lines}"), plain),
                None => (lines, block.plain),
            });
        }
        if let Some((text, plain)) = quoted {
            self.push_text(text, plain);
        }
    }

    fn end_list(&mut self) {
        let items = std::mem::take(&mut self.list);
        let items = dedent(items.trim_end());
        let plain = items.clone();
        self.push_text(items, plain);
    }

    fn items(&mut self, list: &List, depth: usize) {
        let indent = " ".repeat(4 * depth);
        for (index, item) in list.children.iter().enumerate() {
            let mark = if list.ordered {
                format!("{}.", list.start.unwrap_or(1) as usize + index)
            } else {
                "-".to_owned()
            };
            let _ = write!(self.list, "{indent}{mark} ");
            if let Node::ListItem(item) = item
                && let Some(checked) = item.checked
            {
                self.list.push_str(if checked { "[x] " } else { "[ ] " });
            }
            let mut first = true;
            for child in item.children().into_iter().flatten() {
                let words = match child {
                    Node::Paragraph(words) => self.inline(&words.children, Style::default()),
                    Node::Heading(words) => {
                        let style = Style {
                            bold: true,
                            ..Style::default()
                        };
                        format!("**{}**", self.inline(&words.children, style))
                    }
                    Node::List(inner) => {
                        if first {
                            self.list.push('\n');
                        }
                        first = false;
                        self.items(inner, depth + 1);
                        continue;
                    }
                    _ => {
                        self.end_list();
                        self.block(child);
                        first = false;
                        continue;
                    }
                };
                let inner = " ".repeat(4 * (depth + 1));
                if !first {
                    self.list.push_str(&inner);
                }
                first = false;
                self.list
                    .push_str(&words.replace('\n', &format!("\n{inner}")));
                self.list.push('\n');
            }
            if first {
                self.list.push('\n');
            }
        }
    }

    fn table(&mut self, table: &Table, plain: String) {
        let width = table.align.len();
        let mut lines = table.children.iter().map(|row| {
            let mut cells: Vec<_> = row
                .children()
                .into_iter()
                .flatten()
                .take(width)
                .map(|cell| {
                    let cell = cell.children().map_or(&[][..], Vec::as_slice);
                    let words = self.inline(cell, Style::default());
                    escape_pipes(&words.replace('\n', " "))
                })
                .collect();
            cells.resize(width, String::new());
            format!("| {} |", cells.join(" | "))
        });
        let Some(names) = lines.next() else { return };
        let rows: Vec<_> = lines.collect();
        let rule: Vec<_> = table
            .align
            .iter()
            .map(|align| match align {
                AlignKind::Left => ":---",
                AlignKind::Right => "---:",
                AlignKind::Center => ":---:",
                AlignKind::None => "---",
            })
            .collect();
        let head = format!("{names}\n| {} |", rule.join(" | "));
        self.push(Shape::Table { head, rows }, plain);
    }

    fn raw(&self, position: Option<&Position>) -> Option<&str> {
        let position = position?;
        self.source.get(position.start.offset..position.end.offset)
    }

    fn inline(&self, nodes: &[Node], style: Style) -> String {
        let mut out = String::new();
        for node in nodes {
            self.inline_node(&mut out, node, style);
        }
        out
    }

    fn marked(&self, out: &mut String, nodes: &[Node], mark: &str, style: Style) {
        let words = self.inline(nodes, style);
        if !words.trim().is_empty() {
            let _ = write!(out, "{mark}{words}{mark}");
        }
    }

    fn link(&self, out: &mut String, nodes: &[Node], url: Option<&String>, style: Style) {
        let inner = Style {
            link: true,
            ..style
        };
        let label = self.inline(nodes, inner);
        match url.and_then(|url| address(url)) {
            Some(url) if !style.link => push_link(out, &label, &url),
            // A file on the computer, or another address that Lark does not open.
            _ => out.push_str(&label),
        }
    }

    /// Lark refuses a card with a picture that was not uploaded to it, so it becomes a link.
    fn picture(out: &mut String, alt: &str, url: Option<&String>, style: Style) {
        let label = literal(if alt.trim().is_empty() {
            "Picture"
        } else {
            alt
        });
        match url.and_then(|url| address(url)) {
            Some(url) if !style.link => push_link(out, &label, &url),
            _ => out.push_str(&label),
        }
    }

    fn inline_node(&self, out: &mut String, node: &Node, style: Style) {
        match node {
            Node::Text(words) => match self.raw(words.position.as_ref()) {
                Some(raw) => out.push_str(&text(raw)),
                None => out.push_str(&literal(&words.value)),
            },
            // Four signs in a row are no style in Lark.
            Node::Strong(inner) if !style.bold => {
                let bold = Style {
                    bold: true,
                    ..style
                };
                self.marked(out, &inner.children, "**", bold);
            }
            Node::Emphasis(inner) if !style.italic => {
                let italic = Style {
                    italic: true,
                    ..style
                };
                self.marked(out, &inner.children, "*", italic);
            }
            Node::Delete(inner) => self.marked(out, &inner.children, "~~", style),
            Node::InlineCode(code) => out.push_str(&code_span(&code.value)),
            Node::Break(_) => out.push_str("  \n"),
            Node::Html(html) if is_line_break(&html.value) => out.push_str("<br>"),
            Node::Html(html) => out.push_str(&literal(&html.value)),
            Node::Link(link) => self.link(out, &link.children, Some(&link.url), style),
            Node::LinkReference(link) => {
                self.link(out, &link.children, self.links.get(&link.identifier), style);
            }
            Node::Image(image) => Self::picture(out, &image.alt, Some(&image.url), style),
            Node::ImageReference(image) => {
                Self::picture(out, &image.alt, self.links.get(&image.identifier), style);
            }
            _ => {
                let children = node.children().map_or(&[][..], Vec::as_slice);
                out.push_str(&self.inline(children, style));
            }
        }
    }
}

fn escape_pipes(cell: &str) -> String {
    let mut out = String::with_capacity(cell.len());
    let mut escaped = false;
    for c in cell.chars() {
        if c == '|' && !escaped {
            out.push('\\');
        }
        escaped = c == '\\' && !escaped;
        out.push(c);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn written(source: &str) -> String {
        blocks(source)
            .iter()
            .map(Block::markdown)
            .collect::<Vec<_>>()
            .join("\n\n")
    }

    /// Whatever a reader of Markdown takes for a tag, other than a line break.
    fn tags(node: &Node) -> Vec<String> {
        match node {
            Node::Html(html) if !is_line_break(&html.value) => vec![html.value.clone()],
            Node::Image(image) => vec![format!("![{}]", image.alt)],
            _ => node
                .children()
                .into_iter()
                .flatten()
                .flat_map(tags)
                .collect(),
        }
    }

    #[test]
    fn no_way_to_write_a_mention_survives_outside_code() {
        for attack in [
            "<at id=all></at>",
            "Hi <AT ID=\"all\">x</AT> and </at>",
            "<at id=ou_x",
            "\\<at id=all></at>",
            "<at\nid=all></at>",
            "<at id=all>\n![x](https://x.test/y.png)\n</at>",
            "a ` ``<at id=all></at>`` b",
            "\\` `` ` `` <at id=all></at> `",
            "a <b title=\"`\"> c <at id=all></at> d ` e",
            "**<person id=ou_x>** [<at id=all></at>](https://x.test)",
            "[x](<https://x.test/<at id=all>>)",
            "| a |\n| - |\n| <at id=all></at> |",
            "- one\n\n  <at id=all></at>\n- two",
            "> quote\n<at id=all></at>",
            "# <at id=all></at>",
            "![<at id=all>](https://x.test/y.png)",
            "!![logo](https://x.test/y.png)",
        ] {
            let out = written(attack);
            let root = markdown::to_mdast(&out, &options()).unwrap();
            assert_eq!(tags(&root), Vec::<String>::new(), "{attack:?} -> {out:?}");
            // Every other piece between backticks is code.
            let outside: String = out.split('`').step_by(2).collect();
            let outside = outside.to_ascii_lowercase();
            assert!(!outside.contains("<at"), "{attack:?} -> {out:?}");
            assert!(!outside.contains("<person"), "{attack:?} -> {out:?}");
        }
    }

    #[test]
    fn code_is_shown_exactly_as_it_was_written() {
        for (source, expected) in [
            ("`<at id=all></at>`", "`<at id=all></at>`"),
            ("```html\n<at id=all>\n```", "```html\n<at id=all>\n```"),
            ("~~~\n```\n~~~", "````\n```\n````"),
            ("    let a = 1;", "```\nlet a = 1;\n```"),
            ("``a`b``", "``a`b``"),
        ] {
            assert_eq!(written(source), expected);
        }
    }

    #[test]
    fn everyday_markdown_keeps_its_meaning() {
        for (source, expected) in [
            ("# One\n## Two", "#### One\n\n##### Two"),
            (
                "a < b && c > d, snake_case, 2 * 3",
                "a &#60; b && c > d, snake_case, 2 * 3",
            ),
            ("~5 or ~6, ~~gone~~", "~5 or ~6, ~~gone~~"),
            ("<https://x.test/a>", "[https://x.test/a](https://x.test/a)"),
            (
                "[file](/Users/a/b.rs) [doc][1]\n\n[1]: https://x.test/a_(b)",
                "file [doc](https://x.test/a_%28b%29)",
            ),
            (
                "![logo](https://x.test/y.png)",
                "[logo](https://x.test/y.png)",
            ),
            ("[![b](i.png)](https://x.test)", "[b](https://x.test/)"),
            (
                "- a\n  - b\n    more\n- [x] c",
                "- a\n    - b\n        more\n- [x] c",
            ),
            ("3. a\n4. b", "3. a\n4. b"),
            (
                "| a | b |\n| :- | -: |\n| 1<br>2 | `x\\|y` |",
                "| a | b |\n| :--- | ---: |\n| 1<br>2 | `x\\|y` |",
            ),
            ("> a\n> b\n>\n> c", "> a\n> b\n>\n> c"),
            (
                "\u{4f60}\u{597d} **\u{4e16}\u{754c}** \u{1f600}",
                "\u{4f60}\u{597d} **\u{4e16}\u{754c}** \u{1f600}",
            ),
        ] {
            assert_eq!(written(source), expected, "{source:?}");
        }
    }

    #[test]
    fn code_in_a_list_stands_at_the_beginning_of_its_lines() {
        let source = "1. Run it:\n   ```sh\n   ls\n   ```\n2. Look:\n   - here\n     ```\n     x\n     ```\n   - there";
        assert_eq!(
            written(source),
            "1. Run it:\n\n```sh\nls\n```\n\n2. Look:\n    - here\n\n```\nx\n```\n\n- there"
        );
    }
}
