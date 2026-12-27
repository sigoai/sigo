//! Connection log entries of the Host daemon (`CoreManagementService/GetCoreLog`) as NSH TSX and
//! the automation seam both read them.

pub use crate::bindings::computer::snapshot::CoreLogEntryVm;
use sigo_environment_client::CoreLogEntryInfo;

impl From<CoreLogEntryInfo> for CoreLogEntryVm {
    fn from(entry: CoreLogEntryInfo) -> Self {
        Self {
            at_ms: entry.at_ms,
            kind: entry.kind.as_str().into(),
            detail: entry.detail,
            scope: entry.scope,
            stage: entry.stage,
            code: entry.code,
            duration_ms: entry.duration_ms,
            attempt: entry.attempt,
            generation: entry.generation,
            outcome: entry.outcome,
        }
    }
}

/// Maps the log in the order the Host daemon keeps it: oldest first.
pub(crate) fn core_log_entries(entries: Vec<CoreLogEntryInfo>) -> Vec<CoreLogEntryVm> {
    entries.into_iter().map(CoreLogEntryVm::from).collect()
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn entries_keep_their_order_and_serialize_with_the_automation_field_names() {
        let entry = |at_ms, attempt| CoreLogEntryInfo {
            at_ms,
            kind: String::from("unreachable"),
            detail: String::from("/tmp/core.sock"),
            scope: Some(String::from("local_core")),
            stage: Some(String::from("connect")),
            code: Some(String::from("connect_failed")),
            duration_ms: Some(12),
            attempt,
            generation: None,
            outcome: Some(String::from("failed")),
        };

        let mapped = core_log_entries(vec![entry(1_000, None), entry(2_000, Some(3))]);

        assert_eq!(
            json!(mapped),
            json!([
                {
                    "atMs": 1_000, "kind": "unreachable", "detail": "/tmp/core.sock",
                    "scope": "local_core", "stage": "connect", "code": "connect_failed",
                    "durationMs": 12, "attempt": null, "generation": null, "outcome": "failed",
                },
                {
                    "atMs": 2_000, "kind": "unreachable", "detail": "/tmp/core.sock",
                    "scope": "local_core", "stage": "connect", "code": "connect_failed",
                    "durationMs": 12, "attempt": 3, "generation": null, "outcome": "failed",
                },
            ])
        );
    }
}
