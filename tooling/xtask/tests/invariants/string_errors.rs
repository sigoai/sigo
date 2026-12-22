//! Production code returns typed errors, not `Result<_, String>` (ADR-0080).

use crate::support::Fixture;
use xtask::Rule;

const RULES: &[Rule] = &[Rule::StringErrors];
const DOC: &str = "//! Fixture.\n";
const MESSAGE: &str = "production code must not return Result<..., String>: return a typed error (a `thiserror` enum) so callers can match on it (ADR-0080)";

/// A fixture whose `sigo-store` crate has the given files under `crates/sigo-store/`.
fn store(name: &str, files: &[(&str, &str)]) -> Fixture {
    let fixture = Fixture::new(name);
    fixture.member("sigo-store", "");
    for (path, contents) in files {
        fixture.write(&format!("crates/sigo-store/{path}"), contents);
    }
    fixture
}

fn lines(fixture: &Fixture) -> Vec<String> {
    fixture
        .violations(RULES)
        .iter()
        .map(|violation| violation.split(": ").next().unwrap_or_default().to_owned())
        .collect()
}

#[test]
fn a_string_error_in_production_fails_with_its_line_and_fix() {
    let fixture = store(
        "string-errors-lib",
        &[(
            "src/lib.rs",
            &format!("{DOC}pub fn load() -> Result<(), String> {{ Ok(()) }}\n"),
        )],
    );
    assert_eq!(
        fixture.violations(RULES),
        [format!("crates/sigo-store/src/lib.rs:2: {MESSAGE}")]
    );
}

#[test]
fn qualified_multiline_commented_and_turbofish_forms_fail() {
    let fixture = store(
        "string-errors-forms",
        &[
            (
                "src/lib.rs",
                &format!(
                    "{DOC}pub mod db;\npub fn a() -> std::result::Result<(), std::string::String> {{ Ok(()) }}\npub fn b() -> Result<(), /* failure */ String> {{ Ok(()) }}\npub fn c() {{ let _ = Result::<(), alloc::string::\nString>::Ok(()); }}\n"
                ),
            ),
            (
                "src/db.rs",
                "pub fn load() -> Result<\n    Option<String>,\n    String,\n> {\n    Ok(None)\n}\n",
            ),
        ],
    );
    assert_eq!(
        lines(&fixture),
        [
            "crates/sigo-store/src/db.rs:1",
            "crates/sigo-store/src/lib.rs:3",
            "crates/sigo-store/src/lib.rs:4",
            "crates/sigo-store/src/lib.rs:5",
        ]
    );
}

#[test]
fn test_only_items_files_and_targets_pass() {
    let fixture = store(
        "string-errors-tests",
        &[
            (
                "src/lib.rs",
                &format!(
                    "{DOC}pub mod db;\n#[cfg(test)]\nmod lib_tests;\n#[cfg(test)]\nmod tests {{\n    fn helper() -> Result<(), String> {{ Ok(()) }}\n}}\n#[cfg(all(test, unix))]\nmod unix_tests {{\n    fn helper() -> Result<Option<String>, String> {{ Ok(None) }}\n}}\n#[cfg(all(test, not(windows)))]\nmod other_tests {{\n    fn helper() -> Result<(), String> {{ Ok(()) }}\n}}\npub fn run() {{\n    #[cfg(test)]\n    fn local() -> Result<(), String> {{ Ok(()) }}\n}}\n"
                ),
            ),
            (
                "src/db.rs",
                "pub fn open() {}\n#[cfg(test)]\n#[path = \"db_tests.rs\"]\nmod tests;\n#[cfg(test)]\nmod prop_tests;\n",
            ),
            (
                "src/lib_tests.rs",
                "fn helper() -> Result<(), String> { Ok(()) }\n",
            ),
            (
                "src/db_tests.rs",
                "fn helper() -> Result<(), String> { Ok(()) }\n",
            ),
            (
                "src/db/prop_tests.rs",
                "fn helper() -> Result<(), String> { Ok(()) }\n",
            ),
            (
                "tests/db.rs",
                "fn helper() -> Result<(), String> { Ok(()) }\n",
            ),
        ],
    );
    assert_eq!(fixture.violations(RULES), Vec::<String>::new());
}

#[test]
fn production_cfgs_that_mention_test_still_fail() {
    let fixture = store(
        "string-errors-cfgs",
        &[(
            "src/lib.rs",
            &format!(
                "{DOC}#[cfg(not(test))]\npub fn a() -> Result<(), String> {{ Ok(()) }}\n#[cfg(all(unix, not(test)))]\npub fn b() -> Result<(), String> {{ Ok(()) }}\n#[cfg(any(test, unix))]\npub fn c() -> Result<(), String> {{ Ok(()) }}\n"
            ),
        )],
    );
    assert_eq!(
        lines(&fixture),
        [
            "crates/sigo-store/src/lib.rs:3",
            "crates/sigo-store/src/lib.rs:5",
            "crates/sigo-store/src/lib.rs:7",
        ]
    );
}

#[test]
fn string_ok_types_other_errors_comments_and_literals_pass() {
    let fixture = store(
        "string-errors-pass",
        &[(
            "src/lib.rs",
            &format!(
                "{DOC}pub fn a() -> Result<Option<String>, &'static str> {{ Ok(None) }}\npub fn b() -> Option<Result<String, ()>> {{ None }}\npub fn c() -> std::io::Result<String> {{ Ok(String::new()) }}\n// pub fn old() -> Result<(), String> {{ Ok(()) }}\n/* pub fn old() -> Result<(), String> */\nconst TEXT: &str = \"Result<(), String>\";\nconst RAW: &str = r#\"Result<Option<String>, String>\"#;\n"
            ),
        )],
    );
    assert_eq!(fixture.violations(RULES), Vec::<String>::new());
}

#[test]
fn module_paths_resolve_like_rustc_inside_inline_modules() {
    // rustc: `#[path]` on an inline module renames its directory; `#[path]` inside an inline module
    // is relative to that module's directory, which for a non-mod-rs file starts at the file stem.
    let fixture = store(
        "string-errors-inline-paths",
        &[
            (
                "src/lib.rs",
                &format!(
                    "{DOC}pub mod db;\n#[cfg(test)]\n#[path = \"fixtures\"]\nmod helpers {{\n    mod data;\n    #[path = \"extra.rs\"]\n    mod more;\n}}\n"
                ),
            ),
            (
                "src/db.rs",
                "pub fn open() {}\n#[cfg(test)]\nmod inline {\n    #[path = \"cases.rs\"]\n    mod cases;\n}\n",
            ),
            (
                "src/fixtures/data.rs",
                "fn helper() -> Result<(), String> { Ok(()) }\n",
            ),
            (
                "src/fixtures/extra.rs",
                "fn helper() -> Result<(), String> { Ok(()) }\n",
            ),
            (
                "src/db/inline/cases.rs",
                "fn helper() -> Result<(), String> { Ok(()) }\n",
            ),
        ],
    );
    assert_eq!(fixture.violations(RULES), Vec::<String>::new());
}
