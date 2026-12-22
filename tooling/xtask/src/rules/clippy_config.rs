//! A `clippy.toml` below the workspace root keeps every root entry (ADR-0097 section 8).
//!
//! Clippy reads only the `clippy.toml` nearest to a crate's manifest, so a crate-level file
//! replaces the root one instead of extending it. It may add keys and array elements, never drop or
//! change a root entry.

use std::collections::BTreeSet;
use std::path::Path;

use toml_edit::{Item, Table, Value};

use crate::Violation;
use crate::manifest::Toml;
use crate::metadata::Workspace;

const ROOT_CONFIG: &str = "clippy.toml";
/// File names clippy looks for in each directory.
const NAMES: [&str; 2] = ["clippy.toml", ".clippy.toml"];

pub(crate) fn check(workspace: &Workspace) -> Vec<Violation> {
    let root = workspace.root.as_path();
    if !root.join(ROOT_CONFIG).exists() {
        return Vec::new();
    }
    let base = match Toml::load(root, ROOT_CONFIG) {
        Ok(base) => base,
        Err(violation) => return vec![violation],
    };
    let configs: BTreeSet<String> = workspace
        .members
        .iter()
        .flat_map(|member| configs_above(root, &member.dir))
        .collect();
    configs
        .iter()
        .flat_map(|path| match Toml::load(root, path) {
            Ok(config) => missing_entries(&base, &config),
            Err(violation) => vec![violation],
        })
        .collect()
}

/// Every config file from `dir` up to, but not including, the workspace root.
fn configs_above(root: &Path, dir: &str) -> Vec<String> {
    let mut found = Vec::new();
    let mut current = Some(dir);
    while let Some(dir) = current.filter(|dir| !dir.is_empty()) {
        found.extend(
            NAMES
                .iter()
                .map(|name| format!("{dir}/{name}"))
                .filter(|path| root.join(path).is_file()),
        );
        current = dir.rsplit_once('/').map(|(parent, _)| parent);
    }
    found
}

fn missing_entries(base: &Toml, config: &Toml) -> Vec<Violation> {
    let table = config.root();
    base.root()
        .iter()
        .filter_map(|(key, item)| item.as_value().map(|value| (key, value)))
        .flat_map(|(key, value)| entry_violations(config, table, key, value))
        .collect()
}

fn entry_violations(config: &Toml, table: &Table, key: &str, root: &Value) -> Vec<Violation> {
    let path = config.path.as_str();
    let Some(local) = table.get(key).and_then(Item::as_value) else {
        return vec![missing(path, 1, &format!("'{key} = {}'", canonical(root)))];
    };
    let line = config.key_line(table, key);
    match (root, local) {
        (Value::Array(root), Value::Array(local)) => {
            let present: BTreeSet<String> = local.iter().map(canonical).collect();
            root.iter()
                .map(canonical)
                .filter(|element| !present.contains(element))
                .map(|element| missing(path, line, &format!("'{key}' element '{element}'")))
                .collect()
        }
        _ if canonical(root) == canonical(local) => Vec::new(),
        _ => vec![Violation::new(
            path,
            line,
            format!(
                "clippy.toml sets '{key} = {}' where the root clippy.toml sets '{key} = {}': keep the root value, since clippy reads only the nearest clippy.toml (ADR-0097 section 8)",
                canonical(local),
                canonical(root)
            ),
        )],
    }
}

fn missing(path: &str, line: usize, entry: &str) -> Violation {
    Violation::new(
        path,
        line,
        format!(
            "clippy.toml replaces the root clippy.toml for the crates below it but lacks root entry {entry}: clippy reads only the nearest clippy.toml, so copy every root entry into it (ADR-0097 section 8)"
        ),
    )
}

/// The value without comments or layout; inline table keys sorted.
fn canonical(value: &Value) -> String {
    match value {
        Value::Array(array) => {
            let elements: Vec<String> = array.iter().map(canonical).collect();
            format!("[{}]", elements.join(", "))
        }
        Value::InlineTable(table) => {
            let mut entries: Vec<String> = table
                .iter()
                .map(|(key, value)| format!("{key} = {}", canonical(value)))
                .collect();
            entries.sort();
            format!("{{ {} }}", entries.join(", "))
        }
        Value::String(string) => format!("{:?}", string.value()),
        Value::Integer(integer) => integer.value().to_string(),
        Value::Float(float) => float.value().to_string(),
        Value::Boolean(boolean) => boolean.value().to_string(),
        Value::Datetime(datetime) => datetime.value().to_string(),
    }
}
