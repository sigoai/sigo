//! In-memory session pair shared by the RPC tests.
#![allow(dead_code)] // Each test target uses a different part of this module.

use sigo_channel::carrier::memory_carrier_pair;
use sigo_channel::limits::MAX_SECURE_CHANNEL_FRAME;
use sigo_channel::mux_frames::{StreamOptions, StreamPriority};
use sigo_channel::session::{MuxSession, MuxStream, SessionOptions, SessionRole};
use sigo_rpc::{OpenHeader, ResponseFrame, decode_response_frame, encode_open_header};

pub const METHOD: &str = "/sigo.test.v1.Test/Call";

/// Returns the client session and the server session.
pub fn session_pair() -> (MuxSession, MuxSession) {
    let (client, server) = memory_carrier_pair(MAX_SECURE_CHANNEL_FRAME);
    (
        MuxSession::open_local(client, SessionRole::Initiator, SessionOptions::default()),
        MuxSession::open_local(server, SessionRole::Responder, SessionOptions::default()),
    )
}

/// Sends one empty request on a raw stream. `RpcClient` enforces the deadline by itself, so it
/// cannot show what the server sent.
pub async fn open_raw_call(client: &MuxSession, deadline_ms: u64, trace_id: &str) -> MuxStream {
    let metadata = encode_open_header(&OpenHeader {
        method: METHOD.into(),
        deadline_ms,
        trace_id: trace_id.into(),
    });
    let stream = client
        .open_stream(StreamOptions::new(StreamPriority::Control).with_metadata(metadata))
        .unwrap();
    stream.send(Vec::new()).await.unwrap();
    stream.close();
    stream
}

/// Reads every response frame up to the server's half-close.
pub async fn read_frames(stream: &MuxStream) -> Vec<ResponseFrame> {
    let mut frames = Vec::new();
    while let Some(raw) = stream.recv().await.unwrap() {
        frames.push(decode_response_frame(&raw).unwrap());
    }
    frames
}
