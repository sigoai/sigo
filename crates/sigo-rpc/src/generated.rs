//! Support for the code that `crates/sigo-protocol/build.rs` generates. Not meant for direct use.
//!
//! Everything here that does not name a message type is shared by all methods, which keeps the
//! generated code small.

use crate::server::{RpcHandlerFuture, RpcRequestReader, RpcResponseWriter};
use crate::trace::run_to_completion;
use crate::wire::Trailer;
use sigo_types::BoxFuture;

pub use crate::server::decode_request;
pub use prost::Message;

/// Share one protobuf encoder per message type across client and server calls.
#[inline(never)]
pub fn encode_message<M: Message>(message: &M) -> Vec<u8> {
    message.encode_to_vec()
}

/// Reads the only request message of a unary or server-streaming call.
pub async fn read_request(requests: &RpcRequestReader) -> Result<Vec<u8>, Trailer> {
    requests.recv_single_bytes().await
}

/// Checks the capability again, decodes the request, and returns the future of the handler.
///
/// Both the function and its future are boxed. A call pays one more allocation, and the executable
/// holds the code around the handler once instead of once per method.
pub type StartHandler<R> =
    Box<dyn FnOnce(Vec<u8>) -> Result<BoxFuture<'static, Result<R, Trailer>>, Trailer> + Send>;

/// Serves a unary call. The handler returns the encoded response.
pub fn unary(
    requests: RpcRequestReader,
    responses: RpcResponseWriter,
    start: StartHandler<Vec<u8>>,
) -> RpcHandlerFuture {
    Box::pin(async move {
        let request = read_request(&requests).await?;
        let reply = start(request)?.await?;
        responses.send_single_bytes(&reply).await
    })
}

/// Serves a unary call whose handler has `runs_to_completion`.
pub fn unary_to_completion(
    requests: RpcRequestReader,
    responses: RpcResponseWriter,
    start: StartHandler<Vec<u8>>,
) -> RpcHandlerFuture {
    Box::pin(async move {
        let request = read_request(&requests).await?;
        let reply = run_to_completion(start(request)?).await?;
        responses.send_single_bytes(&reply).await
    })
}

/// Serves a server-streaming call. The handler sends its own responses.
pub fn server_stream(requests: RpcRequestReader, start: StartHandler<()>) -> RpcHandlerFuture {
    Box::pin(async move {
        let request = read_request(&requests).await?;
        start(request)?.await
    })
}

/// Sends the only response message of a client-streaming call.
pub async fn send_response(responses: &RpcResponseWriter, reply: &[u8]) -> Result<(), Trailer> {
    responses.send_single_bytes(reply).await
}
