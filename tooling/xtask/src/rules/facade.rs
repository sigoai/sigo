//! Layer 3 and 4 crate roots keep their store and RPC modules private (ADR-0103).

use std::collections::{BTreeMap, BTreeSet};

use syn::{Item, Visibility};

use super::{boundaries::imports, layers};
use crate::Violation;
use crate::source::{Sources, line};

pub(crate) fn check(sources: &Sources) -> Vec<Violation> {
    let mut violations = Vec::new();
    for krate in &sources.crates {
        let Some(layer @ (3 | 4)) = layers::layer(&krate.name) else {
            continue;
        };
        let lib = format!("{}/src/lib.rs", krate.dir);
        let mut modules = Modules::default();
        for (path, file) in krate.production() {
            let Some(relative) = path.strip_prefix(&format!("{}/src/", krate.dir)) else {
                continue;
            };
            let module = relative
                .trim_end_matches(".rs")
                .split('/')
                .filter(|part| !matches!(*part, "lib" | "mod"))
                .collect::<Vec<_>>()
                .join("::");
            modules.collect(&module, &file.items);
        }
        for export in modules
            .0
            .get("")
            .into_iter()
            .flatten()
            .filter(|entry| entry.public)
        {
            if let Some(name) = modules.hidden(&export.source, &mut BTreeSet::new()) {
                violations.push(Violation::new(
                    &lib,
                    export.line,
                    format!("Layer {layer} crate lib.rs must not export the '{name}' module; keep it private and re-export individual types or functions (ADR-0103 section 1)"),
                ));
            }
        }
    }
    violations
}

#[derive(Default)]
struct Modules(BTreeMap<String, Vec<Binding>>);

struct Binding {
    name: String,
    source: String,
    public: bool,
    line: usize,
}

impl Modules {
    fn collect(&mut self, module: &str, items: &[Item]) {
        for item in items {
            match item {
                Item::Mod(item) => {
                    let name = item.ident.to_string();
                    let source = qualify(module, &name);
                    if let Some((_, items)) = &item.content {
                        self.collect(&source, items);
                    }
                    self.0.entry(module.into()).or_default().push(Binding {
                        name,
                        source,
                        public: matches!(item.vis, Visibility::Public(_)),
                        line: line(item.mod_token.span),
                    });
                }
                Item::Use(item) => imports("", &item.tree, &mut |name, path| {
                    let mut source = qualify(module, &path);
                    if name == "*" {
                        source.push_str("::*");
                    }
                    self.0.entry(module.into()).or_default().push(Binding {
                        name,
                        source,
                        public: matches!(item.vis, Visibility::Public(_)),
                        line: line(item.use_token.span),
                    });
                }),
                _ => {}
            }
        }
    }

    // A module in a qualified path may itself be imported under another name.
    fn resolve_module(&self, path: &str, seen: &mut BTreeSet<String>) -> Option<String> {
        if path.is_empty() || self.0.contains_key(path) {
            return Some(path.to_owned());
        }
        if !seen.insert(path.to_owned()) {
            return None;
        }
        let (parent, name) = path.rsplit_once("::").unwrap_or(("", path));
        let parent = self.resolve_module(parent, seen)?;
        let binding = self
            .0
            .get(&parent)?
            .iter()
            .find(|entry| entry.name == name)?;
        self.resolve_module(&binding.source, seen)
    }

    // Resolve only the final symbol. Re-exporting rpc::Client is allowed, even through
    // an alias of rpc. A glob exposes the public bindings in its source module.
    fn hidden(&self, path: &str, seen: &mut BTreeSet<String>) -> Option<&'static str> {
        let (module, name) = path.rsplit_once("::").unwrap_or(("", path));
        match name.trim_start_matches("r#") {
            "rpc" => return Some("rpc"),
            "store" => return Some("store"),
            _ => {}
        }
        if !seen.insert(path.to_owned()) {
            return None;
        }
        if name != "*" && self.0.contains_key(path) {
            return self.hidden(&format!("{path}::*"), seen);
        }
        let module = self.resolve_module(module, &mut BTreeSet::new())?;
        self.0.get(&module)?.iter().find_map(|entry| {
            if name == "*" && entry.public || name != "*" && name == entry.name {
                return self.hidden(&entry.source, seen);
            }
            if name != "*" && entry.name == "*" {
                let source = entry.source.trim_end_matches("::*");
                return self.hidden(&format!("{source}::{name}"), seen);
            }
            None
        })
    }
}

fn qualify(module: &str, path: &str) -> String {
    let mut parts: Vec<_> = module.split("::").filter(|part| !part.is_empty()).collect();
    for part in path.split("::") {
        match part {
            "crate" => parts.clear(),
            "self" => {}
            "super" => {
                parts.pop();
            }
            _ => parts.push(part),
        }
    }
    parts.join("::")
}
