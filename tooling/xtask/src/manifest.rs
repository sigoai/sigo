//! Cargo manifests and other TOML files parsed with spans, so violations carry line numbers.

use std::fs;
use std::ops::Range;
use std::path::Path;

use toml_edit::{ImDocument, Item, Table, TableLike};

use crate::Violation;

const DEPENDENCY_TABLES: [&str; 3] = ["dependencies", "dev-dependencies", "build-dependencies"];

/// A parsed TOML file and its path relative to the workspace root.
pub(crate) struct Toml {
    pub(crate) path: String,
    doc: ImDocument<String>,
}

/// One entry of a `[dependencies]`-style table, including `target.*` tables.
pub(crate) struct DependencyEntry<'a> {
    /// The key in the manifest (the local name, which a `package` field may rename).
    pub(crate) key: &'a str,
    /// The table entry (`"1"`, `{ workspace = true }`, or a `[dependencies.<key>]` table).
    pub(crate) item: &'a Item,
    pub(crate) line: usize,
}

impl Toml {
    /// Reads and parses `root/path`; a missing or malformed file is a violation at that file.
    pub(crate) fn load(root: &Path, path: &str) -> Result<Self, Violation> {
        let text = fs::read_to_string(root.join(path))
            .map_err(|error| Violation::new(path, 1, format!("cannot read {path}: {error}")))?;
        Self::parse(path, &text)
    }

    pub(crate) fn parse(path: &str, text: &str) -> Result<Self, Violation> {
        let doc = ImDocument::parse(text.to_owned()).map_err(|error| {
            let line = line_at(text, error.span());
            Violation::new(path, line, format!("{path} is not valid TOML: {error}"))
        })?;
        Ok(Self {
            path: path.to_owned(),
            doc,
        })
    }

    pub(crate) fn root(&self) -> &Table {
        self.doc.as_table()
    }

    /// 1-based line of a byte span in this file; 1 when the span is unknown.
    pub(crate) fn line(&self, span: Option<Range<usize>>) -> usize {
        line_at(self.doc.raw(), span)
    }

    /// Line of `key` in `table`, falling back to the table header.
    pub(crate) fn key_line(&self, table: &dyn TableLike, key: &str) -> usize {
        table
            .get_key_value(key)
            .and_then(|(key, item)| key.span().or_else(|| item.span()))
            .map_or(1, |span| self.line(Some(span)))
    }

    /// Every entry of every dependency table, sorted by line.
    pub(crate) fn dependency_entries(&self) -> Vec<DependencyEntry<'_>> {
        let root = self.root();
        let mut tables: Vec<&dyn TableLike> = dependency_tables(root);
        if let Some(targets) = root.get("target").and_then(Item::as_table_like) {
            for (_, target) in targets.iter() {
                if let Some(target) = target.as_table_like() {
                    tables.extend(dependency_tables(target));
                }
            }
        }
        let mut entries: Vec<DependencyEntry<'_>> = tables
            .into_iter()
            .flat_map(|table| {
                table.iter().map(move |(key, item)| DependencyEntry {
                    key,
                    item,
                    line: self.key_line(table, key),
                })
            })
            .collect();
        entries.sort_by_key(|entry| entry.line);
        entries
    }

    /// Line of the first dependency entry naming package `name`, renamed or not; 1 when absent.
    pub(crate) fn dependency_line(&self, name: &str) -> usize {
        self.dependency_entries()
            .into_iter()
            .find(|entry| entry.package() == name)
            .map_or(1, |entry| entry.line)
    }
}

impl DependencyEntry<'_> {
    /// The package this entry resolves to: its `package` field, or else its key.
    pub(crate) fn package(&self) -> &str {
        self.item
            .as_table_like()
            .and_then(|table| table.get("package"))
            .and_then(Item::as_str)
            .unwrap_or(self.key)
    }

    /// True for `{ workspace = true }` and its dotted or subtable spellings.
    pub(crate) fn inherits_workspace(&self) -> bool {
        self.item
            .as_table_like()
            .and_then(|table| table.get("workspace"))
            .and_then(Item::as_bool)
            == Some(true)
    }
}

/// 1-based line of the start of `span` in `text`; 1 when the span is unknown.
pub(crate) fn line_at(text: &str, span: Option<Range<usize>>) -> usize {
    span.and_then(|span| text.get(..span.start))
        .map_or(1, |before| before.matches('\n').count() + 1)
}

fn dependency_tables(table: &dyn TableLike) -> Vec<&dyn TableLike> {
    DEPENDENCY_TABLES
        .iter()
        .filter_map(|name| table.get(name).and_then(Item::as_table_like))
        .collect()
}
