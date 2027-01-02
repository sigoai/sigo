//! Tagged response frames and `OPEN.metadata` encoding (ADR-0072).

use prost::Message;

use crate::error::RpcError;
use crate::wire::{OpenHeader, StatusCode, Trailer};

/// Client and server decode the same message types. Keep the protobuf field loop
/// in one place per type, outside the generated handler and client futures.
#[inline(never)]
pub(crate) fn decode_message<M: Message + Default>(bytes: &[u8]) -> Result<M, prost::DecodeError> {
    M::decode(bytes)
}

/// Response frame prefix byte for a protobuf response message payload.
pub const FRAME_MESSAGE: u8 = 0x00;

/// Response frame prefix byte for the final protobuf `Trailer` payload.
pub const FRAME_TRAILER: u8 = 0x01;

/// Decoded RPC response frame (either a `0x00` payload or `0x01` trailer).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ResponseFrame {
    Message(Vec<u8>),
    Trailer(Trailer),
}

pub fn encode_open_header(header: &OpenHeader) -> Vec<u8> {
    header.encode_to_vec()
}

pub fn decode_open_header(bytes: &[u8]) -> Result<OpenHeader, RpcError> {
    if bytes.is_empty() {
        return Err(Trailer::error(
            StatusCode::InvalidArgument,
            "",
            "Missing RPC OpenHeader metadata.",
        )
        .into_rpc_error());
    }
    let header = OpenHeader::decode(bytes).map_err(|err| {
        Trailer::error(
            StatusCode::InvalidArgument,
            "",
            format!("Invalid RPC OpenHeader metadata: {err}"),
        )
        .into_rpc_error()
    })?;
    if header.method.is_empty() {
        return Err(Trailer::error(
            StatusCode::InvalidArgument,
            "",
            "Empty RPC method in OpenHeader.",
        )
        .into_rpc_error());
    }
    Ok(header)
}

pub fn encode_message_frame(payload: &[u8]) -> Vec<u8> {
    let mut frame = Vec::with_capacity(payload.len().saturating_add(1));
    frame.push(FRAME_MESSAGE);
    frame.extend_from_slice(payload);
    frame
}

pub fn encode_trailer_frame(trailer: &Trailer) -> Vec<u8> {
    let payload = trailer.encode_to_vec();
    let mut frame = Vec::with_capacity(payload.len().saturating_add(1));
    frame.push(FRAME_TRAILER);
    frame.extend_from_slice(&payload);
    frame
}

pub fn decode_response_frame(frame: &[u8]) -> Result<ResponseFrame, RpcError> {
    let Some((&tag, payload)) = frame.split_first() else {
        return Err(Trailer::error(
            StatusCode::Internal,
            "",
            "Received empty RPC response frame.",
        )
        .into_rpc_error());
    };
    match tag {
        FRAME_MESSAGE => Ok(ResponseFrame::Message(payload.to_vec())),
        FRAME_TRAILER => {
            let trailer = Trailer::decode(payload).map_err(|err| {
                Trailer::error(
                    StatusCode::Internal,
                    "",
                    format!("Failed to decode RPC Trailer: {err}"),
                )
                .into_rpc_error()
            })?;
            Ok(ResponseFrame::Trailer(trailer))
        }
        other => Err(Trailer::error(
            StatusCode::Internal,
            "",
            format!("Unknown RPC response frame tag: 0x{other:x}."),
        )
        .into_rpc_error()),
    }
}
