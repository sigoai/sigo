//! Layer 3 domain crate roots expose a minimal facade, never their `store` or `rpc` modules
//! (ADR-0082).

use syn::{Item, Visibility};

use crate::Violation;
use crate::rules::layers;
use crate::source::{Sources, line};

/// Internal modules a Layer 3 crate root must not make public.
const INTERNAL_MODULES: &[&str] = &["store", "rpc"];

pub(crate) fn check(sources: &Sources) -> Vec<Violation> {
    let mut violations = Vec::new();
    for krate in sources
        .crates
        .iter()
        .filter(|krate| layers::layer(&krate.name) == Some(3))
    {
        let lib = format!("{}/src/lib.rs", krate.dir);
        let Some((path, file)) = krate.production().find(|(path, _)| *path == lib) else {
            continue;
        };
        for item in &file.items {
            let Item::Mod(module) = item else {
                continue;
            };
            let Visibility::Public(token) = &module.vis else {
                continue;
            };
            let name = module.ident.to_string();
            if INTERNAL_MODULES.contains(&name.as_str()) {
                violations.push(Violation::new(
                    path,
                    line(token.span),
                    format!(
                        "Layer 3 crate lib.rs must not export 'pub mod {name}': make the module private and re-export a minimal facade from lib.rs (ADR-0082)"
                    ),
                ));
            }
        }
    }
    violations
}
