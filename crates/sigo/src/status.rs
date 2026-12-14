use serde::Serialize;

use crate::output::OutputWriter;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct StatusRecord {
    #[serde(rename = "type")]
    record_type: &'static str,
    holder: Option<serde_json::Value>,
    link: &'static str,
    service: Option<&'static str>,
    trusted_devices: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct OverviewRecord {
    #[serde(rename = "type")]
    record_type: &'static str,
    holder: Option<serde_json::Value>,
    link: &'static str,
    service: Option<&'static str>,
    trusted_devices: usize,
    cache_age_ms: Option<u64>,
    cache_updated_at: Option<&'static str>,
    needs_you: Option<Vec<String>>,
}

const NOT_LINKED_TEXT: &str =
    "This computer is not linked to an account. Run sigo computer link to link your account.";
const NOT_RUNNING_TEXT: &str = "Computer service is not running.";

pub fn run_status(output: &mut OutputWriter<'_>) {
    let text = format!("{NOT_LINKED_TEXT}\n{NOT_RUNNING_TEXT}");
    output.result(
        &StatusRecord {
            record_type: "status",
            holder: None,
            link: "not_linked",
            service: None,
            trusted_devices: 0,
        },
        &text,
    );
}

pub fn run_overview(output: &mut OutputWriter<'_>) {
    let text = [
        NOT_LINKED_TEXT,
        NOT_RUNNING_TEXT,
        "No cached update yet.",
        "",
        "No cached Agent state.",
        "",
        "sigo inbox   sigo status   sigo daemon run   sigo open   sigo --help",
    ]
    .join("\n");
    output.result(
        &OverviewRecord {
            record_type: "overview",
            holder: None,
            link: "not_linked",
            service: None,
            trusted_devices: 0,
            cache_age_ms: None,
            cache_updated_at: None,
            needs_you: None,
        },
        &text,
    );
}
