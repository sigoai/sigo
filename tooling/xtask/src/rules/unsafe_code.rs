//! `unsafe` is opted into only at the quarantine: a reasoned `expect(unsafe_code)` at the
//! allowlisted crate roots and module declarations (ADR-0096 section 3).

use syn::Attribute;
use syn::visit::{self, Visit};

use crate::Violation;
use crate::source::{Sources, line, lint_levels};

/// Where an `expect(unsafe_code)` sits in a file.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Position<'a> {
    /// An inner attribute of the file: the crate root when the file is `lib.rs` or `main.rs`.
    FileRoot,
    /// An attribute on `mod <name>`.
    Module(&'a str),
    /// Anywhere else: an item, impl, block or expression.
    Item,
}

/// The quarantine: the only places `unsafe_code` may be lowered.
const ALLOWLIST: &[(&str, Position<'static>)] = &[
    ("crates/sigo-platform/src/lib.rs", Position::FileRoot),
    ("crates/sigo-vt-sys/src/lib.rs", Position::FileRoot),
    // The musl `mimalloc` global allocator, under `cfg_attr`.
    ("crates/sigo/src/main.rs", Position::FileRoot),
    // AppKit bridging; `web_surface` reaches WebKit through `appkit::webview`.
    (
        "apps/desktop/ext/sigo-native/src/lib.rs",
        Position::Module("appkit"),
    ),
];

const FIX: &str = "move the unsafe code into crates/sigo-platform behind a safe function and call that; a new quarantine needs an ADR decision and an entry in ALLOWLIST in tooling/xtask/src/rules/unsafe_code.rs (ADR-0096 section 3)";

pub(crate) fn check(sources: &Sources) -> Vec<Violation> {
    let mut violations = Vec::new();
    for krate in &sources.crates {
        for file in &krate.files {
            let mut finder = Finder {
                path: &file.path,
                violations: &mut violations,
            };
            finder.visit_file(&file.ast);
        }
    }
    violations
}

struct Finder<'a> {
    path: &'a str,
    violations: &'a mut Vec<Violation>,
}

impl Finder<'_> {
    fn check(&mut self, attr: &Attribute, position: Position<'_>) {
        for (level, lints) in lint_levels(attr) {
            if !lints.iter().any(|lint| lint == "unsafe_code") {
                continue;
            }
            let message = match level.as_str() {
                "allow" | "warn" => format!(
                    "`{level}(unsafe_code)` is not allowed: the quarantine uses `expect(unsafe_code, reason = \"...\")` so a stale opt-in fails the build; {FIX}"
                ),
                "expect"
                    if !ALLOWLIST
                        .iter()
                        .any(|&(path, allowed)| path == self.path && allowed == position) =>
                {
                    format!(
                        "`expect(unsafe_code)` is allowed only at the unsafe quarantine (the sigo-platform and sigo-vt-sys crate roots, the sigo-native `appkit` module, the musl allocator in crates/sigo/src/main.rs): {FIX}"
                    )
                }
                _ => continue,
            };
            self.violations.push(Violation::new(
                self.path,
                line(attr.pound_token.span),
                message,
            ));
        }
    }
}

impl<'ast> Visit<'ast> for Finder<'_> {
    fn visit_file(&mut self, file: &'ast syn::File) {
        for attr in &file.attrs {
            self.check(attr, Position::FileRoot);
        }
        for item in &file.items {
            self.visit_item(item);
        }
    }

    fn visit_item_mod(&mut self, module: &'ast syn::ItemMod) {
        let name = module.ident.to_string();
        for attr in &module.attrs {
            self.check(attr, Position::Module(&name));
        }
        if let Some((_, items)) = &module.content {
            for item in items {
                self.visit_item(item);
            }
        }
    }

    fn visit_attribute(&mut self, attr: &'ast Attribute) {
        self.check(attr, Position::Item);
        visit::visit_attribute(self, attr);
    }
}
