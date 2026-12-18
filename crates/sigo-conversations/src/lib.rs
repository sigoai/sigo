//! Layer 3 Conversations domain: Claude/Codex transcript tailing, Chat view RPC, and the ACP
//! Chat bridge (`sigo chat`) in one crate (ADR-0012, ADR-0082 sections 1 and 3).

#![forbid(unsafe_code)]

mod bridge;
mod budget;
mod chat_bridge;
mod chat_cli;
mod claude;
mod codex;
mod commands;
mod constants;
mod feed;
mod hooks;
mod images;
mod ports;
mod rpc;
mod tail;
mod time;

pub use chat_bridge::{
    BridgeAgent, BridgeMessage, BridgeOutputFn, BridgeRequest, BridgeUnavailable,
    ChatBridgeOptions, bridge_agent_at, bridge_agent_for_app, is_valid_conversation_id,
    lookup_bridge_agent, run_chat_bridge,
};
pub use chat_cli::{ChatCliOutput, ChatCommand, run_chat_command};
pub use constants::*;
pub use hooks::{AgentChatHook, prepare_agent_chat_hook, shell_quote};
pub use images::{terminal_image_extension, terminal_image_path_argument};
pub use ports::{
    AnswerClaim, AnswerKeyFailure, CallerContextPort, ChatHandlerHolder, ConversationAccessPort,
    ConversationCaller, ConversationCatalog, Conversations, ConversationsConfig, InboxSeenPort,
    NativeCallerInput, NativeCallerPane, PortFuture, TerminalFacts, TerminalInputPort, schema_plan,
};
pub use rpc::resolve_claude_home;
