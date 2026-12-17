//! ADR-0072 RPC engine over the Secure channel mux, and the only compiler of
//! `sigo/rpc/v1/rpc.proto` (ADR-0081). It sits between `sigo-channel` and `sigo-protocol`.

#![forbid(unsafe_code)]

mod client;
mod error;
mod framing;
mod server;
mod trace;
pub mod wire;

pub use client::{RpcCallOptions, RpcCallStream, RpcClient};
pub use error::RpcError;
pub use framing::{
    FRAME_MESSAGE, FRAME_TRAILER, ResponseFrame, decode_open_header, decode_response_frame,
    encode_message_frame, encode_open_header, encode_trailer_frame,
};
pub use server::{
    RpcContext, RpcHandlerFn, RpcRequestReader, RpcResponseWriter, RpcRouter, RpcServer,
    ServerPushStream,
};
pub use trace::{current_trace_id, in_rpc_span, new_trace_id, run_to_completion};
pub use wire::{OpenHeader, StatusCode, Trailer};
