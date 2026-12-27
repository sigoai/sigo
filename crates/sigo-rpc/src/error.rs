use std::collections::HashMap;

use sigo_channel::error::MuxError;
use thiserror::Error;

/// Error returned by ADR-0072 RPC calls over mux streams.
#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum RpcError {
    #[error("RPC failed with status {status:?} ({domain_code}): {message}")]
    Status {
        status: i32,
        domain_code: String,
        message: String,
        details: HashMap<String, String>,
    },
    #[error("RPC call cancelled.")]
    Cancelled,
    #[error("RPC deadline exceeded.")]
    DeadlineExceeded,
    #[error("RPC protocol error: {0}")]
    Protocol(String),
    #[error("RPC protocol error: failed to decode response protobuf: {0}")]
    Decode(#[source] prost::DecodeError),
    #[error("{0}")]
    Mux(#[from] MuxError),
}
