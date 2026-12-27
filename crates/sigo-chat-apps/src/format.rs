//! Telegram accepts plain text with native entities. Offsets count UTF-16 units,
//! so literal Markdown punctuation and HTML never need a second escaping pass.

use markdown::{ParseOptions, mdast::Node};
use serde::{Deserialize, Serialize};
use std::fmt::Write;
use unicode_segmentation::UnicodeSegmentation;

const LIMIT: usize = 4096;

#[derive(Default, Serialize, Deserialize)]
pub(crate) struct Part {
    pub text: String,
    #[serde(skip_serializing_if = "Vec::is_empty", default)]
    pub entities: Vec<Entity>,
}

#[derive(Clone, Serialize, Deserialize)]
pub(crate) struct Entity {
    #[serde(rename = "type")]
    kind: String,
    offset: usize,
    length: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    language: Option<String>,
}

pub(crate) fn render(source: &str) -> Vec<Part> {
    let mut part = Part::default();
    match markdown::to_mdast(source, &ParseOptions::default()) {
        Ok(root) => part.node(&root, 0),
        Err(_) => part.text.push_str(source),
    }
    part.split()
}

// Prefer block and line boundaries. Overlong spans are clipped into complete
// entities on each side, even when one code block fills several messages.
fn split_at(text: &str) -> usize {
    let mut width = 0;
    let mut end = 0;
    for grapheme in text.graphemes(true) {
        width += grapheme.encode_utf16().count();
        if width > LIMIT {
            break;
        }
        end += grapheme.len();
    }
    if end == text.len() {
        return end;
    }
    if end == 0 {
        // One pathological grapheme can exceed the whole message.
        return text.chars().take(LIMIT / 2).map(char::len_utf8).sum();
    }
    let prefix = text.get(..end).unwrap_or_default();
    prefix
        .rfind("\n\n")
        .or_else(|| prefix.rfind('\n'))
        .or_else(|| prefix.rfind(char::is_whitespace))
        .filter(|&index| index > 0)
        .unwrap_or(end)
}

impl Part {
    fn split(self) -> Vec<Self> {
        let mut parts = Vec::new();
        let mut remaining = self.text.as_str();
        let mut offset = 0;
        while !remaining.is_empty() {
            let end = split_at(remaining);
            let Some(text) = remaining.get(..end) else {
                break;
            };
            let length = text.encode_utf16().count();
            if !text.trim().is_empty() {
                let entities = self
                    .entities
                    .iter()
                    .filter_map(|entity| {
                        let start = entity.offset.max(offset);
                        let end = (entity.offset + entity.length).min(offset + length);
                        (start < end).then(|| Entity {
                            offset: start - offset,
                            length: end - start,
                            ..entity.clone()
                        })
                    })
                    .collect();
                parts.push(Self {
                    text: text.to_owned(),
                    entities,
                });
            }
            let tail = remaining.get(end..).unwrap_or_default();
            remaining = tail.trim_start_matches('\n');
            offset += length + tail.len() - remaining.len();
        }
        parts
    }

    fn node(&mut self, node: &Node, depth: usize) {
        match node {
            Node::Text(text) => self.text.push_str(&text.value),
            Node::Html(html) => self.text.push_str(&html.value),
            Node::Break(_) => self.text.push('\n'),
            Node::ThematicBreak(_) => self.text.push_str("---"),
            Node::Image(image) => self.text.push_str(&image.alt),
            Node::List(list) => {
                for (index, item) in list.children.iter().enumerate() {
                    if index > 0 {
                        self.text.push('\n');
                    }
                    self.text.push_str(&"  ".repeat(depth));
                    if list.ordered {
                        let number = list.start.unwrap_or(1) as usize + index;
                        let _ = write!(self.text, "{number}. ");
                    } else {
                        self.text.push_str("- ");
                    }
                    self.node(item, depth + 1);
                }
            }
            Node::Strong(_) | Node::Heading(_) => self.styled(node, depth, "bold", None),
            Node::Emphasis(_) => self.styled(node, depth, "italic", None),
            Node::Link(link)
                if url::Url::parse(&link.url)
                    .is_ok_and(|url| matches!(url.scheme(), "http" | "https")) =>
            {
                self.styled(node, depth, "text_link", Some(link.url.clone()));
            }
            Node::Code(_) => self.styled(node, depth, "pre", None),
            Node::InlineCode(_) => self.styled(node, depth, "code", None),
            _ => self.children(node, depth),
        }
    }

    fn children(&mut self, node: &Node, depth: usize) {
        let Some(children) = node.children() else {
            return;
        };
        for (index, child) in children.iter().enumerate() {
            if index > 0
                && matches!(
                    node,
                    Node::Root(_) | Node::ListItem(_) | Node::Blockquote(_)
                )
            {
                self.text.push_str(if matches!(node, Node::Root(_)) {
                    "\n\n"
                } else {
                    "\n"
                });
            }
            self.node(child, depth);
        }
    }

    fn styled(&mut self, node: &Node, depth: usize, kind: &str, url: Option<String>) {
        let start = self.text.len();
        let first_entity = self.entities.len();
        let language = match node {
            Node::Code(code) => {
                self.text.push_str(&code.value);
                code.lang.clone()
            }
            Node::InlineCode(code) => {
                self.text.push_str(&code.value);
                None
            }
            _ => {
                self.children(node, depth);
                None
            }
        };
        let Some(text) = self.text.get(start..) else {
            return;
        };
        if text.trim().is_empty()
            || self
                .entities
                .iter()
                .skip(first_entity)
                .any(|entity| matches!(entity.kind.as_str(), "code" | "pre"))
        {
            return;
        }
        self.entities.push(Entity {
            kind: kind.to_owned(),
            offset: self
                .text
                .get(..start)
                .unwrap_or_default()
                .encode_utf16()
                .count(),
            length: text.encode_utf16().count(),
            url,
            language,
        });
    }
}

#[cfg(test)]
mod tests {
    use super::render;
    use serde_json::json;

    #[test]
    fn long_replies_keep_blocks_and_lists_together_and_rebase_entities() {
        let source = format!(
            "{}\n\n```rust\nfn main() {{}}\n```\n\n- one\n- **two**",
            "a".repeat(4090)
        );
        let parts = serde_json::to_value(render(&source)).unwrap();
        assert_eq!(parts[0]["text"], "a".repeat(4090));
        assert_eq!(parts[1]["text"], "fn main() {}\n\n- one\n- two");
        assert_eq!(
            parts[1]["entities"],
            json!([
                {"type":"pre","offset":0,"length":12,"language":"rust"},
                {"type":"bold","offset":22,"length":3}
            ])
        );

        let source = format!("**{}**", "😀".repeat(4097));
        let parts = serde_json::to_value(render(&source)).unwrap();
        assert_eq!(parts.as_array().unwrap().len(), 3);
        for (part, length) in parts.as_array().unwrap().iter().zip([4096, 4096, 2]) {
            assert_eq!(
                part["text"].as_str().unwrap().encode_utf16().count(),
                length
            );
            assert_eq!(
                part["entities"],
                json!([{"type":"bold","offset":0,"length":length}])
            );
        }
    }

    #[test]
    fn oversized_code_and_lists_split_at_lines_without_losing_formatting() {
        let line = "a".repeat(3000);
        let source = format!("```rust\n{line}\n{line}\n```\n\n- {line}\n- {line}");
        let parts = serde_json::to_value(render(&source)).unwrap();
        assert_eq!(parts.as_array().unwrap().len(), 4);
        for part in parts.as_array().unwrap().iter().take(2) {
            assert_eq!(part["text"], line);
            assert_eq!(
                part["entities"],
                json!([{"type":"pre","offset":0,"length":3000,"language":"rust"}])
            );
        }
        assert_eq!(parts[2]["text"], format!("- {line}"));
        assert_eq!(parts[3]["text"], format!("- {line}"));
    }

    #[test]
    fn markdown_uses_native_telegram_entities_and_literal_text() {
        let cases = [
            (
                "**bold**",
                "bold",
                json!([{"type":"bold","offset":0,"length":4}]),
            ),
            (
                "*italic*",
                "italic",
                json!([{"type":"italic","offset":0,"length":6}]),
            ),
            (
                "😀 **好**",
                "😀 好",
                json!([{"type":"bold","offset":3,"length":1}]),
            ),
            (
                "`x < y`",
                "x < y",
                json!([{"type":"code","offset":0,"length":5}]),
            ),
            (
                "```rust\nlet a = 1;\n```",
                "let a = 1;",
                json!([{"type":"pre","offset":0,"length":10,"language":"rust"}]),
            ),
            (
                "[docs](https://example.org/?a=1&b=2)",
                "docs",
                json!([{"type":"text_link","offset":0,"length":4,"url":"https://example.org/?a=1&b=2"}]),
            ),
            ("- one\n- two", "- one\n- two", json!([])),
            ("3. one\n4. two", "3. one\n4. two", json!([])),
            (
                r"\*literal\* & <a> #+-.!",
                "*literal* & <a> #+-.!",
                json!([]),
            ),
        ];
        for (source, text, entities) in cases {
            let parts = serde_json::to_value(render(source)).unwrap();
            assert_eq!(parts.as_array().unwrap().len(), 1);
            assert_eq!(parts[0]["text"], text, "{source}");
            assert_eq!(
                parts[0]
                    .get("entities")
                    .cloned()
                    .unwrap_or_else(|| json!([])),
                entities,
                "{source}"
            );
        }
    }
}
