//! Convert redacted core diagnostics at the RPC boundary.

use sigo_protocol::environment::v1::{CoreLogEntry, GetCoreLogResponse};

pub(crate) fn wire_log(log: &sigo_logging::CoreLog) -> GetCoreLogResponse {
    GetCoreLogResponse {
        entries: log.entries().into_iter().map(wire_entry).collect(),
    }
}

fn wire_entry(entry: sigo_logging::CoreLogEntry) -> CoreLogEntry {
    CoreLogEntry {
        at_ms: entry.at_ms,
        kind: entry.kind,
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
