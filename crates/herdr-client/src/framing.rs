//! Wire framing for `herdr-core` plain NDJSON and 9-byte little-endian framed modes.

use crate::error::{CoreProtocolError, CoreRpcError};
use crate::types::{CoreErrorKind, Display};
use serde::Serialize;
use serde_json::Value;
use sigo_types::id::CoreId;

/// Maximum wire message / frame payload length accepted by `herdr-core` (4 MiB).
pub const MAX_MESSAGE_BYTES: usize = 4 * 1024 * 1024;
/// Framed header length: `[channel: u32 LE][kind: u8][length: u32 LE]`.
pub const HEADER_BYTES: usize = 9;
/// Control channel carrying JSON-RPC 2.0 requests, responses, and channel-0 notifications.
pub const CONTROL_CHANNEL: u32 = 0;

/// Wire frame kinds in `herdr-core` framed mode.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum FrameKind {
    Data,
    Credit,
    Close,
    Resize,
    Focus,
    Facts,
    AutomaticInput,
    SizeControl,
    Unknown(u8),
}

impl FrameKind {
    pub const fn to_u8(self) -> u8 {
        match self {
            Self::Data => 0,
            Self::Credit => 1,
            Self::Close => 2,
            Self::Resize => 3,
            Self::Focus => 4,
            Self::Facts => 5,
            Self::AutomaticInput => 6,
            Self::SizeControl => 7,
            Self::Unknown(raw) => raw,
        }
    }

    pub const fn from_u8(raw: u8) -> Self {
        match raw {
            0 => Self::Data,
            1 => Self::Credit,
            2 => Self::Close,
            3 => Self::Resize,
            4 => Self::Focus,
            5 => Self::Facts,
            6 => Self::AutomaticInput,
            7 => Self::SizeControl,
            other => Self::Unknown(other),
        }
    }
}

/// One decoded frame from a framed `herdr-core` socket.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CoreFrame {
    pub channel: u32,
    pub kind: FrameKind,
    pub payload: Vec<u8>,
}

/// Encode a single 9-byte little-endian frame header followed by `payload`.
pub fn encode_frame(
    channel: u32,
    kind: FrameKind,
    payload: &[u8],
) -> Result<Vec<u8>, CoreProtocolError> {
    if payload.len() > MAX_MESSAGE_BYTES {
        return Err(CoreProtocolError::new("Core frame exceeds limit."));
    }
    let payload_len = u32::try_from(payload.len())
        .map_err(|err| CoreProtocolError::new("Core frame exceeds limit.").with_source(err))?;
    let mut out = Vec::with_capacity(HEADER_BYTES + payload.len());
    out.extend_from_slice(&channel.to_le_bytes());
    out.push(kind.to_u8());
    out.extend_from_slice(&payload_len.to_le_bytes());
    out.extend_from_slice(payload);
    Ok(out)
}

/// Drain complete framed messages from `buffer` in place, leaving any partial trailing bytes buffered.
pub fn drain_frames(buffer: &mut Vec<u8>) -> Result<Vec<CoreFrame>, CoreProtocolError> {
    let mut frames = Vec::new();
    let mut offset = 0usize;
    while let Some((header, rest)) = buffer
        .get(offset..)
        .and_then(<[u8]>::split_first_chunk::<HEADER_BYTES>)
    {
        let [c0, c1, c2, c3, kind, l0, l1, l2, l3] = *header;
        let channel = u32::from_le_bytes([c0, c1, c2, c3]);
        let kind = FrameKind::from_u8(kind);
        let length = u32::from_le_bytes([l0, l1, l2, l3]) as usize;
        if length > MAX_MESSAGE_BYTES {
            buffer.drain(..offset);
            return Err(CoreProtocolError::new("Core frame exceeds limit."));
        }
        let Some(payload) = rest.get(..length) else {
            break;
        };
        let total = HEADER_BYTES + length;
        let payload = payload.to_vec();
        frames.push(CoreFrame {
            channel,
            kind,
            payload,
        });
        offset += total;
    }
    if offset > 0 {
        buffer.drain(..offset);
    }
    Ok(frames)
}

/// Drain complete `\n`-terminated NDJSON lines from `buffer` in place (plain mode).
/// Blank/whitespace-only lines are skipped; trailing incomplete bytes remain buffered.
pub fn drain_lines(buffer: &mut Vec<u8>) -> Result<Vec<Vec<u8>>, CoreProtocolError> {
    let mut lines = Vec::new();
    let mut offset = 0usize;
    while let Some(line) = buffer.get(offset..).and_then(|rest| {
        let rel = rest.iter().position(|&b| b == b'\n')?;
        rest.get(..rel)
    }) {
        let rel = line.len();
        if line.len() > MAX_MESSAGE_BYTES {
            buffer.drain(..offset);
            return Err(CoreProtocolError::new("Core line exceeds limit."));
        }
        if line.iter().any(|&b| b != b' ' && b != b'\t' && b != b'\r') {
            lines.push(line.to_vec());
        }
        offset += rel + 1;
    }
    if offset > 0 {
        buffer.drain(..offset);
    }
    if buffer.len() > MAX_MESSAGE_BYTES {
        return Err(CoreProtocolError::new("Core line exceeds limit."));
    }
    Ok(lines)
}

/// Cross-frame NDJSON line reassembler for framed `events.subscribe` channels.
///
/// `herdr-core` streams newline-delimited JSON on event channels, coalescing multiple events into
/// one frame during bursts or splitting a single JSON line across frames under byte-credit limits.
#[derive(Clone, Debug, Default)]
pub struct JsonLines {
    rest: Vec<u8>,
}

impl JsonLines {
    pub fn new() -> Self {
        Self { rest: Vec::new() }
    }

    /// Push the next frame payload and return all completed non-blank lines (without `\n`).
    pub fn push(&mut self, chunk: &[u8]) -> Result<Vec<Vec<u8>>, CoreProtocolError> {
        self.rest.extend_from_slice(chunk);
        drain_lines(&mut self.rest)
    }

    /// Buffered incomplete trailing bytes (useful for diagnostics or handoff).
    pub fn buffered(&self) -> &[u8] {
        &self.rest
    }
}

/// Terminal grid dimensions in cells.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct Grid {
    pub cols: u16,
    pub rows: u16,
}

/// Encode a 4-byte little-endian `CREDIT` frame payload.
pub fn encode_credit_payload(bytes: u32) -> [u8; 4] {
    bytes.to_le_bytes()
}

/// Decode a 4-byte little-endian `CREDIT` frame payload.
pub fn decode_credit_payload(payload: &[u8]) -> Result<u32, CoreProtocolError> {
    let Ok(bytes) = <[u8; 4]>::try_from(payload) else {
        return Err(CoreProtocolError::new(format!(
            "Invalid CREDIT frame length {}.",
            payload.len()
        )));
    };
    Ok(u32::from_le_bytes(bytes))
}

/// Encode a 4-byte little-endian `RESIZE` frame payload (`[cols: u16 LE][rows: u16 LE]`).
pub fn encode_resize_payload(grid: Grid) -> [u8; 4] {
    let cols = grid.cols.to_le_bytes();
    let rows = grid.rows.to_le_bytes();
    [cols[0], cols[1], rows[0], rows[1]]
}

/// Decode a 4-byte little-endian `RESIZE` frame payload.
pub fn decode_resize_payload(payload: &[u8]) -> Result<Grid, CoreProtocolError> {
    let &[c0, c1, r0, r1] = payload else {
        return Err(CoreProtocolError::new(format!(
            "Invalid RESIZE frame length {}.",
            payload.len()
        )));
    };
    let cols = u16::from_le_bytes([c0, c1]);
    let rows = u16::from_le_bytes([r0, r1]);
    if cols == 0 || rows == 0 {
        return Err(CoreProtocolError::new("Invalid core grid."));
    }
    Ok(Grid { cols, rows })
}

/// Encode a 5-byte little-endian `SIZE_CONTROL` frame payload (`[cols: u16 LE][rows: u16 LE][flag: u8]`).
pub fn encode_size_control_payload(grid: Grid, active: bool) -> [u8; 5] {
    let cols = grid.cols.to_le_bytes();
    let rows = grid.rows.to_le_bytes();
    [cols[0], cols[1], rows[0], rows[1], u8::from(active)]
}

/// Decode a 5-byte little-endian `SIZE_CONTROL` frame payload.
pub fn decode_size_control_payload(payload: &[u8]) -> Result<(Grid, bool), CoreProtocolError> {
    let &[c0, c1, r0, r1, flag @ (0 | 1)] = payload else {
        return Err(CoreProtocolError::new("Invalid SIZE_CONTROL frame."));
    };
    let cols = u16::from_le_bytes([c0, c1]);
    let rows = u16::from_le_bytes([r0, r1]);
    if cols == 0 || rows == 0 {
        return Err(CoreProtocolError::new("Invalid core grid."));
    }
    Ok((Grid { cols, rows }, flag == 1))
}

/// Encode a `FACTS` display payload as JSON.
pub fn encode_facts_payload(display: &Display) -> Result<Vec<u8>, CoreProtocolError> {
    serde_json::to_vec(display)
        .map_err(|err| CoreProtocolError::new(err.to_string()).with_source(err))
}

/// Handshake identity negotiated via `hello`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HandshakeIdentity {
    pub id: CoreId,
    pub name: Option<String>,
    pub version: Option<String>,
    pub framed: bool,
    pub size_control: bool,
    pub features: Vec<String>,
    pub methods: Vec<String>,
}

/// Parse and validate a `hello` RPC result while tolerating unknown fields and older minimal cores.
pub fn parse_handshake_result(result: &Value) -> Result<HandshakeIdentity, CoreProtocolError> {
    let obj = result
        .as_object()
        .ok_or_else(|| CoreProtocolError::new("Unsupported core handshake."))?;
    let generation = obj
        .get("generation")
        .and_then(Value::as_u64)
        .ok_or_else(|| CoreProtocolError::new("Unsupported core handshake."))?;
    if generation != 1 {
        return Err(CoreProtocolError::new("Unsupported core handshake."));
    }
    let core = obj
        .get("core")
        .and_then(Value::as_object)
        .ok_or_else(|| CoreProtocolError::new("Unsupported core handshake."))?;
    let id = core
        .get("id")
        .and_then(Value::as_str)
        .and_then(|s| s.parse().ok())
        .ok_or_else(|| CoreProtocolError::new("Unsupported core handshake."))?;
    let name = core
        .get("name")
        .and_then(Value::as_str)
        .map(ToOwned::to_owned);
    let version = obj
        .get("version")
        .and_then(Value::as_str)
        .map(ToOwned::to_owned);
    let framed = obj.get("framed").and_then(Value::as_bool).unwrap_or(false);

    let features = match obj.get("features") {
        None | Some(Value::Null) => Vec::new(),
        Some(Value::Array(items)) => {
            let mut parsed = Vec::with_capacity(items.len());
            for item in items {
                let s = item
                    .as_str()
                    .ok_or_else(|| CoreProtocolError::new("Invalid core features."))?;
                parsed.push(s.to_owned());
            }
            parsed
        }
        Some(_) => return Err(CoreProtocolError::new("Invalid core features.")),
    };

    let methods = match obj.get("methods") {
        Some(Value::Array(items)) => items
            .iter()
            .filter_map(Value::as_str)
            .map(ToOwned::to_owned)
            .collect(),
        _ => Vec::new(),
    };

    let size_control = features.iter().any(|f| f == "size_control");
    Ok(HandshakeIdentity {
        id,
        name,
        version,
        framed,
        size_control,
        features,
        methods,
    })
}

/// Encode a JSON-RPC 2.0 request envelope.
pub fn encode_json_rpc_request<P: Serialize>(
    id: u64,
    method: &str,
    params: &P,
) -> Result<Vec<u8>, CoreProtocolError> {
    #[derive(Serialize)]
    struct Request<'a, T: Serialize> {
        jsonrpc: &'static str,
        id: u64,
        method: &'a str,
        params: &'a T,
    }
    let req = Request {
        jsonrpc: "2.0",
        id,
        method,
        params,
    };
    serde_json::to_vec(&req).map_err(|err| CoreProtocolError::new(err.to_string()).with_source(err))
}

/// Decoded JSON-RPC 2.0 message arriving on channel 0 or an event channel.
#[derive(Clone, Debug, PartialEq)]
pub enum JsonRpcIncoming {
    Result { id: u64, result: Value },
    Error { id: u64, error: CoreRpcError },
    Notification { method: String, params: Value },
}

/// Parse one JSON-RPC 2.0 reply or notification payload.
pub fn parse_json_rpc_message(payload: &[u8]) -> Result<JsonRpcIncoming, CoreProtocolError> {
    let parsed: Value = serde_json::from_slice(payload).map_err(|err| {
        CoreProtocolError::new(format!("Invalid core JSON-RPC message: {err}")).with_source(err)
    })?;
    let obj = parsed
        .as_object()
        .ok_or_else(|| CoreProtocolError::new("Invalid core JSON-RPC message."))?;

    if let Some(id_val) = obj.get("id").and_then(Value::as_u64) {
        if obj.get("jsonrpc").and_then(Value::as_str) != Some("2.0") {
            return Err(CoreProtocolError::new("Invalid core RPC reply."));
        }
        if let Some(err_val) = obj.get("error") {
            let err_obj = err_val.as_object();
            let rpc_code = err_obj.and_then(|o| o.get("code")).and_then(Value::as_i64);
            let message = err_obj
                .and_then(|o| o.get("message"))
                .and_then(Value::as_str)
                .unwrap_or("Core RPC failed.")
                .to_owned();
            let data = err_obj.and_then(|o| o.get("data")).cloned();
            let kind_str = data
                .as_ref()
                .and_then(Value::as_object)
                .and_then(|d| d.get("kind"))
                .and_then(Value::as_str)
                .unwrap_or("unknown");
            return Ok(JsonRpcIncoming::Error {
                id: id_val,
                error: CoreRpcError {
                    kind: CoreErrorKind::from(kind_str),
                    rpc_code,
                    message,
                    data,
                },
            });
        }
        let result = obj
            .get("result")
            .cloned()
            .ok_or_else(|| CoreProtocolError::new("Missing core RPC result."))?;
        return Ok(JsonRpcIncoming::Result { id: id_val, result });
    }

    if let Some(method) = obj.get("method").and_then(Value::as_str) {
        let params = obj.get("params").cloned().unwrap_or(Value::Null);
        return Ok(JsonRpcIncoming::Notification {
            method: method.to_owned(),
            params,
        });
    }

    Err(CoreProtocolError::new("Invalid core JSON-RPC envelope."))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn encodes_and_decodes_nine_byte_le_frames_across_split_chunks() {
        let f1 = encode_frame(0, FrameKind::Data, b"{\"ok\":true}").unwrap();
        let f2 = encode_frame(7, FrameKind::Credit, &encode_credit_payload(4096)).unwrap();
        let f3 = encode_frame(7, FrameKind::Close, &[]).unwrap();
        assert_eq!(&f1[..9], &[0, 0, 0, 0, 0, 11, 0, 0, 0]);
        assert_eq!(&f2[..9], &[7, 0, 0, 0, 1, 4, 0, 0, 0]);

        let mut wire = Vec::new();
        wire.extend_from_slice(&f1);
        wire.extend_from_slice(&f2);
        wire.extend_from_slice(&f3);

        // Feed byte-by-byte to prove streaming incremental reassembly.
        let mut buf = Vec::new();
        let mut decoded = Vec::new();
        for &byte in &wire {
            buf.push(byte);
            decoded.extend(drain_frames(&mut buf).unwrap());
        }
        assert_eq!(buf, Vec::<u8>::new());
        assert_eq!(decoded.len(), 3);
        assert_eq!(decoded[0].channel, 0);
        assert_eq!(decoded[0].kind, FrameKind::Data);
        assert_eq!(decoded[0].payload, b"{\"ok\":true}");
        assert_eq!(decoded[1].channel, 7);
        assert_eq!(decoded[1].kind, FrameKind::Credit);
        assert_eq!(decode_credit_payload(&decoded[1].payload).unwrap(), 4096);
        assert_eq!(decoded[2].channel, 7);
        assert_eq!(decoded[2].kind, FrameKind::Close);
        assert_eq!(decoded[2].payload, Vec::<u8>::new());
    }

    #[test]
    fn rejects_oversized_frame_header() {
        let mut buf = Vec::new();
        buf.extend_from_slice(&0u32.to_le_bytes());
        buf.push(FrameKind::Data.to_u8());
        buf.extend_from_slice(&(u32::try_from(MAX_MESSAGE_BYTES).unwrap() + 1).to_le_bytes());
        assert!(drain_frames(&mut buf).is_err());
    }

    #[test]
    fn malformed_control_payloads_fail_without_panicking() {
        for payload in [&[][..], &[1, 0, 0], &[1, 0, 0, 0, 0]] {
            assert!(decode_credit_payload(payload).is_err(), "{payload:?}");
            assert!(decode_resize_payload(payload).is_err(), "{payload:?}");
        }
        for payload in [
            &[][..],
            &[80, 0, 24, 0],
            &[80, 0, 24, 0, 2],
            &[80, 0, 24, 0, 1, 0],
        ] {
            assert!(decode_size_control_payload(payload).is_err(), "{payload:?}");
        }
        assert_eq!(
            decode_size_control_payload(&[80, 0, 24, 0, 1]).unwrap(),
            (Grid { cols: 80, rows: 24 }, true)
        );
    }

    #[test]
    fn truncated_frame_stays_buffered_until_its_payload_arrives() {
        let frame = encode_frame(3, FrameKind::Data, b"abc").unwrap();
        let (head, tail) = frame.split_at(frame.len() - 1);
        let mut buf = head.to_vec();
        assert_eq!(drain_frames(&mut buf).unwrap(), Vec::<CoreFrame>::new());
        assert_eq!(buf, head);
        buf.extend_from_slice(tail);
        let frames = drain_frames(&mut buf).unwrap();
        assert_eq!(frames.len(), 1);
        assert_eq!(frames[0].payload, b"abc");
        assert_eq!(buf, Vec::<u8>::new());
    }

    #[test]
    fn json_lines_reassembles_across_frame_boundaries_and_skips_blank_lines() {
        let mut lines = JsonLines::new();
        assert_eq!(
            lines
                .push(b"{\"method\":\"event\",\"params\":{\"seq\":1")
                .unwrap(),
            Vec::<Vec<u8>>::new()
        );
        assert_ne!(lines.buffered(), Vec::<u8>::new());

        let batch = lines
            .push(b"}}\n  \r\n{\"method\":\"heartbeat\"}\n{\"method\":\"event\"")
            .unwrap();
        assert_eq!(batch.len(), 2);
        assert_eq!(batch[0], b"{\"method\":\"event\",\"params\":{\"seq\":1}}");
        assert_eq!(batch[1], b"{\"method\":\"heartbeat\"}");

        let final_batch = lines.push(b",\"params\":{\"seq\":2}}\n").unwrap();
        assert_eq!(final_batch.len(), 1);
        assert_eq!(
            final_batch[0],
            b"{\"method\":\"event\",\"params\":{\"seq\":2}}"
        );
        assert_eq!(lines.buffered(), Vec::<u8>::new());
    }

    #[test]
    fn resize_and_size_control_payload_roundtrip() {
        let grid = Grid {
            cols: 132,
            rows: 43,
        };
        assert_eq!(
            decode_resize_payload(&encode_resize_payload(grid)).unwrap(),
            grid
        );
        assert_eq!(
            decode_size_control_payload(&encode_size_control_payload(grid, true)).unwrap(),
            (grid, true)
        );
        assert!(decode_resize_payload(&[0, 0, 24, 0]).is_err());
        assert!(decode_size_control_payload(&[80, 0, 24, 0, 2]).is_err());
    }

    #[test]
    fn parses_rpc_error_with_known_and_unknown_error_kinds() {
        let conflict = parse_json_rpc_message(
            br#"{"jsonrpc":"2.0","id":9,"error":{"code":-32000,"message":"conflict","data":{"kind":"conflict"}}}"#,
        )
        .unwrap();
        match conflict {
            JsonRpcIncoming::Error { id, error } => {
                assert_eq!(id, 9);
                assert!(error.is_conflict());
                assert_eq!(error.rpc_code, Some(-32000));
            }
            other => panic!("expected error, got {other:?}"),
        }

        let future = parse_json_rpc_message(
            br#"{"jsonrpc":"2.0","id":10,"error":{"code":-32099,"message":"slow down","data":{"kind":"rate_limited","retry_ms":500}}}"#,
        )
        .unwrap();
        match future {
            JsonRpcIncoming::Error { id, error } => {
                assert_eq!(id, 10);
                assert_eq!(error.kind, CoreErrorKind::Unknown("rate_limited".into()));
            }
            other => panic!("expected error, got {other:?}"),
        }
    }

    #[test]
    fn parses_handshake_tolerating_extra_fields_and_detecting_size_control() {
        let identity = parse_handshake_result(&json!({
            "generation": 1,
            "version": "0.2.0",
            "core": { "id": "core-abc", "name": "workstation", "future_core_flag": true },
            "framed": true,
            "features": ["size_control", "future_feature"],
            "methods": ["hello", "terminal.list"],
            "extra_top_level": 123
        }))
        .unwrap();
        assert_eq!(identity.id.as_str(), "core-abc");
        assert_eq!(identity.name.as_deref(), Some("workstation"));
        assert!(identity.framed);
        assert!(identity.size_control);
    }
}
