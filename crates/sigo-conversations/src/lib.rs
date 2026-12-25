//! Layer 3 Conversations domain: Claude/Codex/Antigravity transcript tailing, unified Chat
//! adapters, and Chat view RPC (ADR-0086, ADR-0082 sections 1 and 3).

mod adapter;
mod agy;
mod budget;
mod claude;
mod claude_screen;
mod codex;
mod codex_screen;
mod commands;
mod constants;
mod hooks;
mod images;
mod ports;
mod proc_files;
mod question_name;
mod raw_watch;
mod rpc;
mod screen_common;
mod tail;

pub use adapter::{
    AdapterPaths, AnswerContext, AnswerOutcome, BoxFuture, ChatAdapter, ChatAdapterRegistry,
    FeedEvent, OpenFeed, OpenQuestion, ReadFeedRequest, ResolvedConversation, ResolvedSession,
    ResolvedWithAdapter, ScreenState, StopAction, TerminalFacts, VersionRange,
    default_detect_open_question, permission_entry_allows_key, version_within,
};
pub use agy::AgyAdapter;
pub use agy::resolve::resolve_agy_home;
pub use claude::{ClaudeAdapter, claude_first_prompt};
pub use codex::CodexAdapter;
pub use constants::*;
pub use hooks::{AgentChatHook, prepare_agent_chat_hook, shell_quote};
pub use images::{terminal_image_extension, terminal_image_path_argument};
pub use ports::{
    AnswerClaim, AnswerKeyFailure, CallerContextPort, ChatHandlerHolder, ConversationAccessPort,
    ConversationCaller, ConversationCatalog, Conversations, ConversationsConfig, InboxSeenPort,
    NativeCallerInput, NativeCallerPane, PortFuture, TerminalInputPort, TerminalStatusSnapshot,
    schema_plan,
};
pub use question_name::question_name;
pub use raw_watch::{RawDirectoryWatcher, RawFsEvent};
pub use rpc::resolve_claude_home;
