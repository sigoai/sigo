//! Layer 3 and 4 crate roots keep their store and RPC modules private (ADR-0103).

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
        let Some((path, file)) = krate.production().find(|(path, _)| *path == lib) else {
            continue;
        };
        for item in &file.items {
            let mut check = |at, name: &str| {
                if matches!(name.trim_start_matches("r#"), "store" | "rpc") {
                    violations.push(Violation::new(
                        path,
                        line(at),
                        format!("Layer {layer} crate lib.rs must not export the '{name}' module; keep it private and re-export individual types or functions (ADR-0103 section 1)"),
                    ));
                }
            };
            match item {
                Item::Mod(module) if matches!(module.vis, Visibility::Public(_)) => {
                    check(module.mod_token.span, &module.ident.to_string());
                }
                Item::Use(item) if matches!(item.vis, Visibility::Public(_)) => {
                    imports("", &item.tree, &mut |_, source| {
                        if let Some(name) = source.rsplit("::").next() {
                            check(item.use_token.span, name);
                        }
                    });
                }
                _ => {}
            }
        }
    }
    violations
}
