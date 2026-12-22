//! Production code has no crate-level or module-level exemption from the zero-panic lints or
//! `indexing_slicing` (ADR-0080, ADR-0096 section 5); a proven exception is a local `expect` on
//! the one item.

use syn::visit::{self, Visit};
use syn::{AttrStyle, Attribute};

use crate::Violation;
use crate::source::{Sources, line, lint_levels};

/// Lints that may not be lowered for a whole crate or module.
const PANIC_LINTS: &[&str] = &[
    "unwrap_used",
    "expect_used",
    "panic",
    "unreachable",
    "indexing_slicing",
];

pub(crate) fn check(sources: &Sources) -> Vec<Violation> {
    let mut violations = Vec::new();
    for krate in &sources.crates {
        for (path, file) in krate.production() {
            let mut finder = Finder {
                path,
                violations: &mut violations,
            };
            finder.visit_file(file);
        }
    }
    violations
}

struct Finder<'a> {
    path: &'a str,
    violations: &'a mut Vec<Violation>,
}

impl Finder<'_> {
    fn check(&mut self, attr: &Attribute) {
        for (level, lints) in lint_levels(attr) {
            if level != "allow" && level != "expect" {
                continue;
            }
            let mut banned: Vec<&str> = lints
                .iter()
                .map(String::as_str)
                .filter(|lint| {
                    let name = lint.strip_prefix("clippy::").unwrap_or(lint);
                    PANIC_LINTS.contains(&name)
                })
                .collect();
            if banned.is_empty() {
                continue;
            }
            banned.sort_unstable();
            let written = match attr.style {
                AttrStyle::Inner(_) => format!("#![{level}(...)]"),
                AttrStyle::Outer => format!("#[{level}(...)] on a module"),
            };
            self.violations.push(Violation::new(
                self.path,
                line(attr.pound_token.span),
                format!(
                    "production code must not declare {written} for {}: put a #[expect(<lint>, reason = \"<proof>\")] on the single item that needs it, or remove the panic (ADR-0080, ADR-0096 section 5)",
                    banned.join(", ")
                ),
            ));
        }
    }
}

impl<'ast> Visit<'ast> for Finder<'_> {
    fn visit_file(&mut self, file: &'ast syn::File) {
        for attr in &file.attrs {
            self.check(attr);
        }
        visit::visit_file(self, file);
    }

    fn visit_item_mod(&mut self, module: &'ast syn::ItemMod) {
        for attr in &module.attrs {
            self.check(attr);
        }
        visit::visit_item_mod(self, module);
    }
}
