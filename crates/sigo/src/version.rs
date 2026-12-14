use serde::Serialize;

use crate::output::OutputWriter;

pub const VERSION: &str = env!("CARGO_PKG_VERSION");

#[derive(Serialize)]
struct VersionRecord {
    #[serde(rename = "type")]
    record_type: &'static str,
    version: &'static str,
    signed: bool,
}

pub fn run(output: &mut OutputWriter<'_>) {
    output.result(
        &VersionRecord {
            record_type: "version",
            version: VERSION,
            signed: false,
        },
        VERSION,
    );
}
