//! Encoded replay-cursor identifiers (`v1.<base64url>`) and epoch time helper.

use sigo_types::id::{DaemonId, StreamId};
use std::time::{SystemTime, UNIX_EPOCH};

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD as BASE64_URL;

const REPLAY_CURSOR_PREFIX: &str = "v1.";

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub(crate) struct WireReplayCursor {
    d: String,
    s: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    p: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    c: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct DecodedCursor {
    pub(crate) daemon_id: DaemonId,
    pub(crate) stream_id: StreamId,
    pub(crate) pty: Option<(u32, u64)>,
}

pub(crate) fn encode_cursor_id(
    daemon_id: &DaemonId,
    stream_id: &StreamId,
    pty: Option<(u32, u64)>,
) -> String {
    let payload = WireReplayCursor {
        d: daemon_id.to_string(),
        s: stream_id.to_string(),
        p: pty.map(|(p, _)| p),
        c: pty.map(|(_, c)| c),
    };
    let json = serde_json::to_vec(&payload).unwrap_or_default();
    format!("{REPLAY_CURSOR_PREFIX}{}", BASE64_URL.encode(json))
}

pub(crate) fn decode_cursor_id(id: &str) -> Option<DecodedCursor> {
    let raw = id.strip_prefix(REPLAY_CURSOR_PREFIX)?;
    let bytes = BASE64_URL.decode(raw).ok()?;
    let parsed: WireReplayCursor = serde_json::from_slice(&bytes).ok()?;
    if parsed.d.is_empty() || parsed.s.is_empty() || parsed.p.is_some() != parsed.c.is_some() {
        return None;
    }
    Some(DecodedCursor {
        daemon_id: parsed.d.parse().ok()?,
        stream_id: parsed.s.parse().ok()?,
        pty: parsed.p.zip(parsed.c),
    })
}

pub(crate) fn now_epoch_ms() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(1.0, |d| d.as_secs_f64() * 1_000.0)
}
