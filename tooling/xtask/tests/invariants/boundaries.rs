//! Boundary rules against production source (ADR-0107 sections 6 and 8).

use crate::support::Fixture;
use xtask::Rule;

const FILE: &str = "crates/sigo-files/src/lib.rs";

fn fixture(name: &str) -> Fixture {
    let fixture = Fixture::new(name);
    fixture.member("sigo-files", "");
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
fn signatures_and_fields_use_typed_ids() {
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
    assert_eq!(errors.len(), 9, "{errors:?}");
    assert!(errors.iter().all(|error| error.contains("newtype")));
}

#[test]
fn private_signatures_and_enum_fields_reject_optional_strings() {
    let fixture = fixture("boundaries-private-ids");
    fixture.write(
        FILE,
        r"
struct State { pub(super) session_id: Option<String> }
pub enum Action { Open { core_id: String }, Close { pane_id: std::option::Option<String> } }
fn close(terminal_id: Option<&str>) {}
impl State { fn activate(&self, space_id: Option<String>) {} }
trait Reader { fn read(file_id: String); }
impl Reader for State { fn read(file_id: String) {} }
struct Parsed { core_id: Option<CoreId>, text: Option<String> }
mod rpc { enum Wire { Show { core_id: Option<String> } } }
mod rows { struct Row { core_id: Option<String> } }
",
    );
    let errors = violations(&fixture);
    assert_eq!(errors.len(), 7, "{errors:?}");
    assert!(errors.iter().all(|error| error.contains("newtype")));
}

#[test]
fn wire_fields_do_not_exempt_nearby_domain_fields_or_signatures() {
    let fixture = fixture("boundaries-wire-ids");
    fixture.write(
        FILE,
        r#"
#[derive(prost::Message)]
struct Persisted {
    #[prost(string, tag = "1")]
    core_id: String,
    session_id: String,
    #[prost(string, tag = "2")]
    pub account_id: String,
}
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct Notice {
    #[serde(default)]
    request_id: Option<String>,
    local_id: Option<String>,
}
impl Notice { fn read(&self, file_id: &str) {} }
#[derive(Serialize)]
pub struct Domain { #[serde(default)] pub core_id: Option<String> }
#[derive(Deserialize)]
struct State { device_id: String }
#[derive(JsObject)]
struct NonNative { pane_id: String }
"#,
    );
    fixture.member("sigo-native", "").write(
        "crates/sigo-native/src/lib.rs",
        "struct State { pane_id: String } #[derive(JsObject)] struct Row { pane_id: String }",
    );
    let errors = violations(&fixture);
    assert_eq!(errors.len(), 9, "{errors:?}");
    assert!(errors.iter().all(|error| error.contains("newtype")));
    assert!(errors.iter().any(|error| error.contains("request_id")));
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
fn boxed_future_aliases_have_one_owner() {
    let fixture = fixture("boundaries-future");
    fixture.write(FILE, r"
use sigo_types::BoxFuture as Shared;
use std::{future::Future as Work, pin::Pin as Fixed};
type Alias<'a, T> = Shared<'a, T>;
type Duplicate<T> = std::pin::Pin<Box<dyn std::future::Future<Output = T> + Send>>;
type Renamed<'a> = Fixed<Box<dyn Work<Output = ()> + Send + 'a>>;
type Callback = Box<dyn Fn() -> Shared<'static, ()>>;
#[cfg(test)] type TestFuture = Shared<'static, ()>;
")
    .write("crates/sigo-types/src/lib.rs", "pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;")
    .member("sigo-rpc", "")
    .write("crates/sigo-rpc/src/lib.rs", "use sigo_types::BoxFuture; pub type RawStreamFuture = BoxFuture<'static, ()>; pub type RpcHandlerFuture = BoxFuture<'static, Result<(), Trailer>>;");
    let errors = violations(&fixture);
    assert_eq!(errors.len(), 3, "{errors:?}");
    assert!(
        errors
            .iter()
            .all(|error| error.contains("sigo_types::BoxFuture"))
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

#[test]
fn attempts_cannot_import_bots() {
    let fixture = Fixture::new("attempts-bots");
    fixture.member("sigo-attempts", "").write(
        "crates/sigo-attempts/src/lib.rs",
        "use sigo_bots as supervisor;",
    );
    let errors = violations(&fixture);
    assert_eq!(errors.len(), 1, "{errors:?}");
    assert!(errors[0].contains("sigo-attempts must not import sigo_bots"));
}
