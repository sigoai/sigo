//! Host side of the private Runtime channel.

mod host;
mod rpc;

pub use rpc::{
    RuntimeStateBotPushSource, has_configured_work, has_webhook_endpoints, serve_runtime_requests,
};
