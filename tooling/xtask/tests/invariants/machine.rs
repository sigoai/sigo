//! Machine crates stay sans-IO in the resolved dependency graph (ADR-0087 section 10).

use crate::support::{Fixture, dependencies};
use xtask::Rule;

const RULES: &[Rule] = &[Rule::MachineSansIo];

/// A fixture with path stand-ins for `tokio` and `nsh-core`, and a `helper` that uses `tokio`.
fn fixture(name: &str) -> Fixture {
    let fixture = Fixture::new(name);
    fixture
        .workspace_dependencies(
            "helper = { path = \"vendor/helper\" }\nnsh-core = { path = \"vendor/nsh-core\" }\ntokio = { path = \"vendor/tokio\" }\n",
        )
        .write("vendor/tokio/Cargo.toml", "[package]\nname = \"tokio\"\nversion = \"1.0.0\"\nedition = \"2024\"\n")
        .write("vendor/tokio/src/lib.rs", "")
        .write("vendor/nsh-core/Cargo.toml", "[package]\nname = \"nsh-core\"\nversion = \"0.10.1\"\nedition = \"2024\"\n")
        .write("vendor/nsh-core/src/lib.rs", "")
        .write(
            "vendor/helper/Cargo.toml",
            "[package]\nname = \"helper\"\nversion = \"0.1.0\"\nedition = \"2024\"\n\n[dependencies]\ntokio.workspace = true\n",
        )
        .write("vendor/helper/src/lib.rs", "");
    fixture
}

#[test]
fn a_transitive_io_crate_fails_at_the_direct_dependency() {
    let fixture = fixture("machine-transitive");
    fixture.member(
        "sigo-terminal-machine",
        &dependencies(&["sigo-types", "helper"]),
    );
    assert_eq!(
        fixture.violations(RULES),
        [
            "crates/sigo-terminal-machine/Cargo.toml:7: machine crate 'sigo-terminal-machine' must stay sans-IO but reaches 'tokio' through 'sigo-terminal-machine -> helper -> tokio': remove the dependency, or move the I/O into a client crate that drives the machine (ADR-0087 section 10)"
        ]
    );
}

#[test]
fn a_direct_nsh_dependency_fails() {
    let fixture = fixture("machine-nsh");
    fixture.member("sigo-layout-machine", &dependencies(&["nsh-core"]));
    assert_eq!(
        fixture.violations(RULES),
        [
            "crates/sigo-layout-machine/Cargo.toml:6: machine crate 'sigo-layout-machine' must stay sans-IO but reaches 'nsh-core' through 'sigo-layout-machine -> nsh-core': remove the dependency, or move the I/O into a client crate that drives the machine (ADR-0087 section 10)"
        ]
    );
}

#[test]
fn dev_dependencies_and_other_crates_may_use_io() {
    let fixture = fixture("machine-dev");
    fixture
        .member(
            "sigo-environment-machine",
            "[dev-dependencies]\ntokio.workspace = true\n",
        )
        .member("sigo-environment-client", &dependencies(&["tokio"]));
    assert_eq!(fixture.violations(RULES), Vec::<String>::new());
}
