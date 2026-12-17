//! Support for the code that `crates/sigo-protocol/build.rs` generates. Not meant for direct use.
//!
//! Everything here that does not name a message type is shared by all methods, which keeps the
//! generated code small.

use sigo_channel::carrier::BoxFuture;

use crate::server::{RpcRequestReader, RpcResponseWriter};
use crate::trace::run_to_completion;
use crate::wire::Trailer;

pub use crate::server::decode_request;
pub use prost::Message;

/// Reads the only request message of a unary or server-streaming call.
pub async fn read_request(requests: &RpcRequestReader) -> Result<Vec<u8>, Trailer> {
    requests.recv_single_bytes().await
}

/// Sends the only response message of a unary or client-streaming call.
pub async fn send_response(responses: &RpcResponseWriter, reply: &[u8]) -> Result<(), Trailer> {
    responses.send_single_bytes(reply).await
}

/// Runs a handler with `runs_to_completion`. It takes a boxed future so that only one task type
/// exists for all such methods.
pub async fn complete(
    work: BoxFuture<'static, Result<Vec<u8>, Trailer>>,
) -> Result<Vec<u8>, Trailer> {
    run_to_completion(work).await
}
