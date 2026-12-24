//! Browser types stay in the Web binding crate (ADR-0098).

use crate::support::{Fixture, dependencies};
use xtask::Rule;

const RULES: &[Rule] = &[Rule::BrowserBindings, Rule::MachineSansIo];

/// A fixture with a path stand-in for `web-sys`, and a `helper` that uses it.
fn fixture(name: &str) -> Fixture {
    let fixture = Fixture::new(name);
    fixture
        .workspace_dependencies(
            "helper = { path = \"vendor/helper\" }\nweb-sys = { path = \"vendor/web-sys\" }\n",
        )
        .write(
            "vendor/web-sys/Cargo.toml",
            "[package]\nname = \"web-sys\"\nversion = \"0.3.0\"\nedition = \"2024\"\n",
        )
        .write("vendor/web-sys/src/lib.rs", "")
        .write(
            "vendor/helper/Cargo.toml",
            "[package]\nname = \"helper\"\nversion = \"0.1.0\"\nedition = \"2024\"\n\n[dependencies]\nweb-sys.workspace = true\n",
        )
        .write("vendor/helper/src/lib.rs", "");
    fixture
}

const WASM_WEB_SYS: &str =
    "[target.'cfg(target_arch = \"wasm32\")'.dependencies]\nweb-sys.workspace = true\n";

#[test]
fn the_binding_crate_may_use_browser_crates() {
    let fixture = fixture("browser-pass");
    fixture.member("sigo-web-bindings", WASM_WEB_SYS);
    assert_eq!(fixture.violations(RULES), Vec::<String>::new());
}

#[test]
fn a_browser_dependency_of_the_renderer_fails_even_for_wasm_only() {
    let fixture = fixture("browser-renderer");
    fixture.member("sigo-terminal-renderer", WASM_WEB_SYS);
    assert_eq!(
        fixture.violations(RULES),
        [
            "crates/sigo-terminal-renderer/Cargo.toml:6: crate 'sigo-terminal-renderer' must not depend on browser crate 'web-sys': put the browser code in 'sigo-web-bindings' (ADR-0098)"
        ]
    );
}

#[test]
fn a_machine_crate_must_not_reach_a_browser_crate_through_another_crate() {
    let fixture = fixture("browser-machine");
    fixture.member("sigo-terminal-machine", &dependencies(&["helper"]));
    assert_eq!(
        fixture.violations(&[Rule::MachineSansIo]),
        [
            "crates/sigo-terminal-machine/Cargo.toml:6: machine crate 'sigo-terminal-machine' must stay sans-IO but reaches 'web-sys' through 'sigo-terminal-machine -> helper -> web-sys': remove the dependency, or move the I/O into a client crate that drives the machine (ADR-0087 section 10)"
        ]
    );
}
