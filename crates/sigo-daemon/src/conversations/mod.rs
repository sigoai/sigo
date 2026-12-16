//! Rust Conversations channel and Claude Code / Codex transcript + hook feeds
//! (ADR-0012, ADR-0027, ADR-0072, SIGO-845).

pub mod bridge;
pub mod budget;
pub mod claude;
pub mod codex;
pub mod commands;
pub mod hooks;
pub mod images;
pub mod rpc;
pub mod tail;

pub use rpc::{register_conversations_handlers, register_conversations_handlers_for_caller};

/// `status.app` reported by Claude Code over OSC 7501.
pub const CLAUDE_CODE_APP: &str = "claude-code";
/// `status.app` reported by Codex over OSC 7501.
pub const CODEX_APP: &str = "codex";
/// `status.app` reported by Antigravity TUI.
pub const ANTIGRAVITY_APP: &str = "antigravity";
/// `status.app` reported by Antigravity Chat bridge.
pub const AGY_BRIDGE_APP: &str = "agy";
/// Label attached to Codex terminals launched by Sigo with the SessionStart/PermissionRequest hook.
pub const CODEX_CHAT_LABEL: &str = "sigo.codex-chat";
/// Label attached to Claude Code terminals launched by Sigo with the PermissionRequest hook.
pub const CLAUDE_CHAT_LABEL: &str = "sigo.claude-chat";

/// Maximum keys one conversation `answer` request may press (decision 0131).
pub const ANSWER_MAX_KEYS: usize = 4;
/// Maximum questions carried in one `ConversationAsk` (decision 0141).
pub const ASK_MAX_QUESTIONS: usize = 8;
/// Maximum files listed in one `PermissionEntry` (decision 0141).
pub const PERMISSION_MAX_FILES: usize = 50;
/// Allowlisted keys for conversation `answer` (`QUICK_REPLY_KEYS + ["shift+left"]`).
pub const ANSWER_KEYS: &[&str] = &[
    "1",
    "2",
    "3",
    "4",
    "5",
    "6",
    "7",
    "8",
    "9",
    "enter",
    "esc",
    "shift+left",
];

/// Validates the key list of a conversation `answer` request (`1..=4` allowlisted keys).
pub fn is_valid_answer_keys(keys: &[String]) -> bool {
    !keys.is_empty()
        && keys.len() <= ANSWER_MAX_KEYS
        && keys.iter().all(|key| ANSWER_KEYS.contains(&key.as_str()))
}

/// Entries returned when a conversation is opened.
pub const CONVERSATIONS_OPEN_LATEST_COUNT: usize = 200;
/// Entries returned per `older` page.
pub const CONVERSATIONS_OLDER_PAGE_COUNT: usize = 100;
/// Max simultaneously open subscriptions per channel.
pub const CONVERSATIONS_MAX_SUBSCRIPTIONS: usize = 8;
/// Longest message accepted from the Chat composer.
pub const MAX_CONVERSATION_MESSAGE_CHARS: usize = 32_000;

/// Validates Chat composer message text (mirrors `conversationMessageTextSchema`):
/// 1..=32_000 chars, non-empty after trim, tabs & newlines allowed, all other control and bidi
/// formatting characters rejected so input cannot smuggle terminal keystrokes.
pub fn is_valid_conversation_message_text(text: &str) -> bool {
    let char_count = text.chars().count();
    if char_count == 0 || char_count > MAX_CONVERSATION_MESSAGE_CHARS {
        return false;
    }
    if text.trim().is_empty() {
        return false;
    }
    !text.chars().any(is_disallowed_message_char)
}

fn is_disallowed_message_char(ch: char) -> bool {
    let code = ch as u32;
    matches!(
        code,
        0x0000..=0x0008
            | 0x000b..=0x001f
            | 0x007f..=0x009f
            | 0x061c
            | 0x200e
            | 0x200f
            | 0x2028..=0x202e
            | 0x2066..=0x2069
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_conversation_message_text() {
        assert!(is_valid_conversation_message_text("hello\nworld\t!"));
        assert!(is_valid_conversation_message_text("你好世界"));
        assert!(!is_valid_conversation_message_text(""));
        assert!(!is_valid_conversation_message_text("   \n\t "));
        assert!(!is_valid_conversation_message_text("bad\x1b[31m"));
        assert!(!is_valid_conversation_message_text("bidi\u{202e}spoof"));
    }
}
