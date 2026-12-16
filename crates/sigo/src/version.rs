use serde::Serialize;

use crate::output::OutputWriter;
use crate::update::{current_app_version, is_signed_release};

pub const VERSION: &str = env!("CARGO_PKG_VERSION");

#[derive(Serialize)]
struct VersionRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    version: &'a str,
    signed: bool,
}

pub fn run(output: &mut OutputWriter<'_>) {
    let version = current_app_version();
    output.result(
        &VersionRecord {
            record_type: "version",
            version: &version,
            signed: is_signed_release(),
        },
        &version,
    );
}
