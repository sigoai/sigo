//! Convert redacted core diagnostics at the RPC boundary.

pub(crate) fn wire_entry(
    entry: sigo_logging::CoreLogEntry,
) -> sigo_protocol::environment::v1::CoreLogEntry {
    sigo_protocol::environment::v1::CoreLogEntry {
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
