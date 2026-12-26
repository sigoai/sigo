//! Host side of the private Runtime channel.

mod host;
mod rpc;

pub use rpc::{RuntimeStateBotPushSource, serve_runtime_requests};
