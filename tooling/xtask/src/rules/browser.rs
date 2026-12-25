//! Only `sigo-web-bindings` names browser types, so the crates it shares with Desktop stay
//! platform-neutral (ADR-0098).

use crate::Violation;
use crate::metadata::Workspace;
use crate::rules::machine::BROWSER_CRATES;

const BINDING_CRATE: &str = "sigo-web-bindings";

pub(crate) fn check(workspace: &Workspace) -> Vec<Violation> {
    let mut violations = Vec::new();
    for member in &workspace.members {
        let name = member.package.name.as_str();
        if name == BINDING_CRATE {
            continue;
        }
        for browser in BROWSER_CRATES {
            // Every dependency kind counts.
            let depends = member
                .package
                .dependencies
                .iter()
                .any(|dependency| dependency.name == *browser);
            if depends {
                violations.push(Violation::new(
                    member.manifest.path.as_str(),
                    member.manifest.dependency_line(browser),
                    format!(
                        "crate '{name}' must not depend on browser crate '{browser}': put the browser code in '{BINDING_CRATE}' (ADR-0098)"
                    ),
                ));
            }
        }
    }
    violations
}
