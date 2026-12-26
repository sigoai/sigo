//! Host side of the private Runtime channel.

mod config;
mod host;
mod rpc;

pub use config::RuntimeSupervisorConfig;
pub use rpc::{
    RuntimeExitClass, RuntimeStateBotPushSource, RuntimeUnavailable, RuntimeWakeSource,
    classify_runtime_exit, forward_streams, has_configured_work, has_webhook_endpoints,
    send_trailer_and_close, serve_runtime_requests,
};
