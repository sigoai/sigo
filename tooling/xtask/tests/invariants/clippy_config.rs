//! A crate-level `clippy.toml` keeps every root `clippy.toml` entry (ADR-0096 section 8).

use crate::support::Fixture;
use xtask::Rule;

const RULES: &[Rule] = &[Rule::ClippyConfig];

const ROOT: &str = "allow-unwrap-in-tests = true\nfuture-size-threshold = 8192\ndisallowed-methods = [\n  { path = \"tokio::spawn\", reason = \"detached task\" },\n  { path = \"std::thread::spawn\", reason = \"threads have owners\" },\n]\n";

fn fixture(name: &str, krate: &str) -> Fixture {
    let fixture = Fixture::new(name);
    fixture
        .write("clippy.toml", ROOT)
        .member("sigo-terminal-machine", "")
        .write("crates/sigo-terminal-machine/clippy.toml", krate);
    fixture
}

#[test]
fn a_crate_config_that_extends_the_root_passes() {
    let fixture = fixture(
        "clippy-config-superset",
        "allow-unwrap-in-tests = true\nfuture-size-threshold = 8192\ndisallowed-methods = [\n  { reason = \"detached task\", path = \"tokio::spawn\" },\n  { path = \"std::thread::spawn\", reason = \"threads have owners\" },\n]\ndisallowed-types = [{ path = \"sigo_types::time::SystemClock\", reason = \"inject time\" }]\n",
    );
    assert_eq!(fixture.violations(RULES), Vec::<String>::new());
}

#[test]
fn a_missing_key_fails_at_the_crate_config() {
    let fixture = fixture(
        "clippy-config-missing-key",
        "allow-unwrap-in-tests = true\n\ndisallowed-methods = [\n  { path = \"tokio::spawn\", reason = \"detached task\" },\n  { path = \"std::thread::spawn\", reason = \"threads have owners\" },\n]\n",
    );
    assert_eq!(
        fixture.violations(RULES),
        [
            "crates/sigo-terminal-machine/clippy.toml:1: clippy.toml replaces the root clippy.toml for the crates below it but lacks root entry 'future-size-threshold = 8192': clippy reads only the nearest clippy.toml, so copy every root entry into it (ADR-0096 section 8)"
        ]
    );
}

#[test]
fn a_missing_array_element_and_a_changed_value_fail_at_their_keys() {
    let fixture = fixture(
        "clippy-config-drift",
        "allow-unwrap-in-tests = false\nfuture-size-threshold = 8192\ndisallowed-methods = [\n  { path = \"tokio::spawn\", reason = \"detached task\" },\n]\n",
    );
    assert_eq!(
        fixture.violations(RULES),
        [
            "crates/sigo-terminal-machine/clippy.toml:1: clippy.toml sets 'allow-unwrap-in-tests = false' where the root clippy.toml sets 'allow-unwrap-in-tests = true': keep the root value, since clippy reads only the nearest clippy.toml (ADR-0096 section 8)",
            "crates/sigo-terminal-machine/clippy.toml:3: clippy.toml replaces the root clippy.toml for the crates below it but lacks root entry 'disallowed-methods' element '{ path = \"std::thread::spawn\", reason = \"threads have owners\" }': clippy reads only the nearest clippy.toml, so copy every root entry into it (ADR-0096 section 8)",
        ]
    );
}

#[test]
fn a_config_in_a_parent_directory_is_reported_once() {
    let fixture = Fixture::new("clippy-config-parent");
    fixture
        .write("clippy.toml", "future-size-threshold = 8192\n")
        .write("crates/clippy.toml", "")
        .member("sigo-terminal-machine", "");
    assert_eq!(
        fixture.violations(RULES),
        [
            "crates/clippy.toml:1: clippy.toml replaces the root clippy.toml for the crates below it but lacks root entry 'future-size-threshold = 8192': clippy reads only the nearest clippy.toml, so copy every root entry into it (ADR-0096 section 8)"
        ]
    );
}
