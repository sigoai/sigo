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

#[test]
fn std_io_threads_and_clocks_in_machine_source_fail_with_their_lines() {
    let fixture = Fixture::new("machine-source");
    fixture.member("sigo-layout-machine", "").write(
        "crates/sigo-layout-machine/src/lib.rs",
        "//! Fixture.\nuse std::{fs, time::Instant};\npub fn open() { let _ = std::net::TcpStream::connect(\"127.0.0.1:1\"); }\npub fn run() { let _ = std::thread::spawn(|| {}); }\npub fn tick() { let _ = Instant::now(); }\npub fn wall() { let _ = std::time::SystemTime::now(); }\n",
    );
    let message = |api: &str| {
        format!(
            "machine crate 'sigo-layout-machine' must stay sans-IO and cannot use {api} in production code: take the value as an input or event, and do the I/O in the client crate that drives the machine (ADR-0087 section 10)"
        )
    };
    assert_eq!(
        fixture.violations(RULES),
        [
            format!(
                "crates/sigo-layout-machine/src/lib.rs:2: {}",
                message("std::fs")
            ),
            format!(
                "crates/sigo-layout-machine/src/lib.rs:3: {}",
                message("std::net")
            ),
            format!(
                "crates/sigo-layout-machine/src/lib.rs:4: {}",
                message("std::thread")
            ),
            format!(
                "crates/sigo-layout-machine/src/lib.rs:5: {}",
                message("Instant::now")
            ),
            format!(
                "crates/sigo-layout-machine/src/lib.rs:6: {}",
                message("SystemTime::now")
            ),
        ]
    );
}

#[test]
fn machine_tests_and_other_crates_may_use_std_io() {
    let fixture = Fixture::new("machine-source-pass");
    fixture
        .member("sigo-layout-machine", "")
        .write(
            "crates/sigo-layout-machine/src/lib.rs",
            "//! Fixture.\npub fn pure(now: std::time::Duration) -> std::time::Duration { now }\n#[cfg(test)]\nmod tests {\n    fn read() { let _ = std::fs::read(\"x\"); }\n}\n",
        )
        .write(
            "crates/sigo-layout-machine/tests/io.rs",
            "fn read() { let _ = std::fs::read(\"x\"); }\n",
        )
        .member("sigo-layout-client", "")
        .write(
            "crates/sigo-layout-client/src/lib.rs",
            "//! Fixture.\npub fn read() { let _ = std::fs::read(\"x\"); }\n",
        );
    assert_eq!(fixture.violations(RULES), Vec::<String>::new());
}
