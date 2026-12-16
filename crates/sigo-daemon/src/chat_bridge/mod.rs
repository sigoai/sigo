//! Rust ACP Chat bridge (`sigo chat <agent>`) and Unix socket protocol
//! (ADR-0012, SIGO-498, SIGO-512, SIGO-860).

pub mod acp;
pub mod protocol;
pub mod runner;
pub mod store;
pub mod tty;

pub use protocol::{
    BridgeAgent, BridgeMessage, BridgeRequest, BridgeUnavailable, bridge_agent_at,
    bridge_agent_for_app, lookup_bridge_agent,
};
pub use runner::{BridgeOutputFn, ChatBridgeOptions, run_chat_bridge};

/// Validates a `--conversation <id>` identifier (`^[\w-]{1,64}$`).
pub fn is_valid_conversation_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}
