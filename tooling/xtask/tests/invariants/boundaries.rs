//! Boundary rules against production source (ADR-0103 sections 6 and 8).

use crate::support::Fixture;
use xtask::Rule;

const BASELINE: &str = "tooling/xtask/boundaries.toml";
const FILE: &str = "crates/sigo-files/src/lib.rs";

fn fixture(name: &str) -> Fixture {
    let fixture = Fixture::new(name);
    fixture.member("sigo-files", "").write(BASELINE, "");
    fixture
}

fn violations(fixture: &Fixture) -> Vec<String> {
    fixture.violations(&[Rule::Boundaries])
}

#[test]
fn unbounded_channels_require_a_reason_at_the_creation_site() {
    let fixture = fixture("boundaries-unbounded");
    fixture.write(
        FILE,
        r"
fn open() {
    // Unbounded: At most one completion per request.
    let _ = mpsc::unbounded_channel();
    // Unbounded:
    let _ = tokio::sync::mpsc::unbounded_channel::<u8>();
    let _ = mpsc::unbounded_channel();
    let _ = mpsc::channel(8);
}
#[cfg(test)]
fn test_only() { mpsc::unbounded_channel(); }
",
    );
    let errors = violations(&fixture);
    assert_eq!(errors.len(), 2, "{errors:?}");
    for line in [6, 7] {
        assert!(
            errors
                .iter()
                .any(|error| error.starts_with(&format!("{FILE}:{line}:"))
                    && error.contains("// Unbounded:")),
            "{errors:?}"
        );
    }
}

#[test]
fn channel_aliases_and_standard_channels_need_reasons_too() {
    let fixture = fixture("boundaries-channel-alias");
    fixture.write(
        FILE,
        r"
use std::sync::mpsc::{self, channel as queue};
use tokio::sync::mpsc::unbounded_channel as open;
fn run() {
    let _ = mpsc::channel();
    let _ = queue();
    let _ = open();
    // Unbounded: One operation can produce only one result.
    let _ =
        std::sync::mpsc::channel::<u8>();
    let _ = tokio::sync::mpsc::channel(4);
}
",
    );
    assert_eq!(violations(&fixture).len(), 3);
}

#[test]
fn visible_signatures_and_fields_use_typed_ids() {
    let fixture = fixture("boundaries-ids");
    fixture.write(FILE, r"
pub struct Session { pub core_id: String, pub(crate) terminal_id: std::string::String, private_id: String }
impl Session {
    pub fn open<'a>(&self, mut core_id: &'a str) {}
    fn local(&self, core_id: &str) {}
}
pub(crate) fn send(terminal_id: &str, id: String, device_id: DeviceId) {}
pub trait Reader { fn read(&self, file_id: String); }
mod rpc { pub fn decode(core_id: &str) {} }
mod rows { pub struct Row { pub core_id: String } }
mod domain { pub fn parse(session_id: &str) {} }
");
    fixture
        .member("sigo-cli", "")
        .write(
            "crates/sigo-cli/src/args.rs",
            "pub fn parse(env_id: &str) {}",
        )
        .write(
            "crates/sigo-cli/src/store.rs",
            "pub fn save(env_id: &str) {}",
        )
        .write(
            "crates/sigo-files/src/rpc/mod.rs",
            "pub fn decode(core_id: &str) {}",
        );
    let errors = violations(&fixture);
    assert_eq!(errors.len(), 7, "{errors:?}");
    assert!(errors.iter().all(|error| error.contains("newtype")));
}

#[test]
fn blocking_work_including_wrappers_belongs_to_store() {
    let fixture = fixture("boundaries-blocking");
    let source = r"
use tokio::task::spawn_blocking as offload;
fn spawn_blocking_tracked() {
    offload(work);
    tasks.spawn_blocking_on(work, runtime);
    tokio::task::spawn_blocking(work);
    runner.spawn_blocking_tracked(work);
}
#[cfg(test)]
fn allowed() { tokio::task::spawn_blocking(work); }
";
    fixture
        .write(FILE, source)
        .member("sigo-store", "")
        .write("crates/sigo-store/src/lib.rs", source);
    let errors = violations(&fixture);
    assert_eq!(errors.len(), 6, "{errors:?}");
    assert!(errors.iter().all(|error| error.contains("sigo-store")));
}

#[test]
fn host_and_runtime_keep_wire_types_in_adapters_and_conversions() {
    let fixture = fixture("boundaries-wire");
    let source = r"
use sigo_protocol::{self as proto, bots::v1::Request as Input};
fn decode(_: Input) -> proto::bots::v1::Response {}
fn encode(_: sigo_protocol::bots::v1::Request) {}
mod rpc { use sigo_protocol::bots::v1::Request; }
mod proto { use sigo_protocol::bots::v1::Request; }
#[cfg(test)]
mod tests { use sigo_protocol::bots::v1::Request; }
";
    fixture
        .member("sigo-bots", "")
        .write(FILE, source)
        .write("crates/sigo-bots/src/lib.rs", source)
        .write(
            "crates/sigo-bots/src/tasks/rpc.rs",
            "use sigo_protocol::bots::v1::Request;",
        )
        .write(
            "crates/sigo-bots/src/conversions.rs",
            "use sigo_protocol::bots::v1::Request;",
        );
    let errors = violations(&fixture);
    for name in ["sigo-bots", "sigo-files"] {
        for line in [2, 3, 4] {
            assert!(
                errors.iter().any(|error| error
                    .starts_with(&format!("crates/{name}/src/lib.rs:{line}:"))
                    && error.contains("sigo_protocol")),
                "{errors:?}"
            );
        }
    }
    assert_eq!(errors.len(), 8, "{errors:?}");
}

#[test]
fn trailer_is_restricted_even_in_conversion_modules() {
    let fixture = fixture("boundaries-trailer");
    fixture
        .write(
            FILE,
            r"
use sigo_rpc::{self as transport, Trailer as Status};
fn fail() -> Status { transport::Trailer::error() }
fn handle(_: sigo_rpc::Trailer) {}
mod rpc { fn handle(_: sigo_rpc::Trailer) {} }
",
        )
        .write("crates/sigo-files/src/proto.rs", "use sigo_rpc::Trailer;")
        .write(
            "crates/sigo-files/src/bots_rpc.rs",
            "use sigo_rpc::Trailer;",
        )
        .member("sigo-rpc", "")
        .write("crates/sigo-rpc/src/lib.rs", "use sigo_rpc::Trailer;");
    let errors = violations(&fixture);
    assert_eq!(errors.len(), 5, "{errors:?}");
    assert!(
        errors
            .iter()
            .all(|error| error.contains("Trailer") && error.contains("RPC"))
    );
}

#[test]
fn a_committed_baseline_can_only_shrink_and_must_match_the_code() {
    let fixture = fixture("boundaries-ratchet");
    let entry = |count| {
        format!("[blocking.sigo-files]\nticket = \"SIGO-1238\"\n\"src/lib.rs\" = {count}\n")
    };
    let source = "fn run() { tokio::task::spawn_blocking(work); }\n";
    fixture.write(FILE, source).write(BASELINE, &entry(1));
    assert_eq!(violations(&fixture), Vec::<String>::new());
    let git = |args: &[&str]| {
        let result = std::process::Command::new("git")
            .args(args)
            .current_dir(fixture.root())
            .output()
            .unwrap();
        assert!(result.status.success(), "{result:?}");
    };
    git(&["init", "-q"]);
    git(&["add", "--", BASELINE]);
    git(&[
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=fixture@example.invalid",
        "-c",
        "commit.gpgsign=false",
        "commit",
        "-qm",
        "initial baseline",
    ]);
    fixture
        .write(FILE, &source.repeat(2))
        .write(BASELINE, &entry(2));
    let errors = violations(&fixture);
    assert!(
        errors
            .iter()
            .any(|error| error.contains("committed limit 1")),
        "{errors:?}"
    );
    fixture.write(FILE, "").write(BASELINE, &entry(1));
    assert!(
        violations(&fixture)
            .iter()
            .any(|error| error.contains("stale"))
    );
    fixture.write(BASELINE, "");
    assert_eq!(violations(&fixture), Vec::<String>::new());
    fixture
        .write("crates/sigo-files/src/new.rs", source)
        .write(BASELINE, &entry(1).replace("lib.rs", "new.rs"));
    assert!(
        violations(&fixture)
            .iter()
            .any(|error| error.contains("committed limit 0"))
    );
    fixture.write(BASELINE, &entry(1).replace("SIGO-1238", "later"));
    assert!(
        violations(&fixture)
            .iter()
            .any(|error| error.contains("ticket"))
    );
}

#[test]
fn nested_imports_do_not_hide_wire_types_in_sibling_modules() {
    let fixture = fixture("boundaries-scopes");
    fixture.write(
        FILE,
        r"
use sigo_rpc::Trailer as Failure;
use sigo_protocol::bots::v1::Request as Input;
mod rpc {
    use another::Failure;
    use another::Input;
    fn adapt(_: Failure, _: Input) {}
}
fn run(_: Input) -> Failure {}
use sigo_protocol::bots::v1::*;
extern crate sigo_protocol as wire;
fn work(_: wire::Request) {}
",
    );
    let errors = violations(&fixture);
    for line in [2, 3, 9, 10, 11, 12] {
        assert!(
            errors
                .iter()
                .any(|error| error.starts_with(&format!("{FILE}:{line}:"))),
            "{errors:?}"
        );
    }
    assert_eq!(errors.len(), 7, "{errors:?}");
}

#[test]
fn a_reason_covers_only_one_channel_and_blocking_imports_are_checked() {
    let fixture = fixture("boundaries-import");
    fixture.write(
        FILE,
        r"
use tokio::task::spawn_blocking as offload;
use sigo_rpc::wire::Trailer as Error;
fn run() {
    // Unbounded: There is one pending signal per session.
    let _ = (mpsc::unbounded_channel(), mpsc::unbounded_channel());
    // Unbounded: One pending signal.
    let _ = mpsc::unbounded_channel();
}
",
    );
    let errors = violations(&fixture);
    assert_eq!(errors.len(), 3, "{errors:?}");
    for line in [2, 3, 6] {
        assert!(
            errors
                .iter()
                .any(|error| error.starts_with(&format!("{FILE}:{line}:"))),
            "{errors:?}"
        );
    }
}

#[test]
fn glob_imports_do_not_hide_standard_channels_or_trailers() {
    let fixture = fixture("boundaries-glob");
    fixture.write(
        FILE,
        r"
use std::sync::mpsc::*;
use sigo_rpc::*;
fn run() -> Trailer { let _ = channel(); }
",
    );
    let errors = violations(&fixture);
    assert_eq!(errors.len(), 2, "{errors:?}");
    assert!(errors.iter().any(|error| error.contains("Trailer")));
    assert!(errors.iter().any(|error| error.contains("// Unbounded:")));
}
