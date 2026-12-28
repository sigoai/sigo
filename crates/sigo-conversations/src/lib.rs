//! Layer 3 Conversations domain: one Chat state for every agent terminal, computed here and drawn by clients
//! (ADR-0102, ADR-0082 sections 1 and 3).

mod adapter;
mod agy;
mod attempt_rpc;
mod chat;
mod chats;
mod claude;
mod codex;
mod commands;
mod constants;
mod detail;
mod fold;
mod hooks;
mod images;
mod keys;
mod lending;
mod limits;
mod lists;
mod log;
mod look;
mod model;
mod paint;
mod phase;
mod ports;
mod proc_files;
mod proto;
mod query;
mod reader;
mod record;
mod rpc;
mod screen;
mod service;
mod session;
#[cfg(test)]
mod tests;
mod updates;
mod words;
mod worker;

/// Display name for an agent whose conversation was resolved by a Chat adapter.
pub fn agent_name(app: &str) -> Option<&'static str> {
    adapter::adapter(app).map(|adapter| adapter.name)
}

pub use adapter::{AdapterPaths, TerminalFacts};
pub use attempt_rpc::AttemptTerminals;
pub use chats::Chats;
pub use claude::claude_first_prompt;
pub use constants::{
    ANTIGRAVITY_APP, CLAUDE_CHAT_LABEL, CLAUDE_CODE_APP, CODEX_APP, CODEX_CHAT_LABEL,
};
pub use hooks::{AgentChatHook, prepare_agent_chat_hook, shell_quote};
pub use images::{terminal_image_extension, terminal_image_path_argument};
pub use ports::{
    AccessPort, AttemptPort, CallerContextPort, ChatTerminal, InboxPort, InputFailure,
    NativeCallerInput, NativeCallerPane, TerminalPort, resolve_claude_home, schema_plan,
};
pub use screen::{AgentPrompt, AgentScreen, asks_silently, read_agent_screen};
pub use service::{
    CallerContext, CallerConversation, caller_context, caller_conversation, conversation_id,
};
