//! Agent apps, launch labels, and what may be sent from Chat.

/// `status.app` reported by Claude Code over OSC 7501.
pub const CLAUDE_CODE_APP: &str = "claude-code";
/// `status.app` reported by Codex over OSC 7501.
pub const CODEX_APP: &str = "codex";
/// `status.app` reported by Antigravity TUI.
pub const ANTIGRAVITY_APP: &str = "antigravity";
/// `status.app` reported by `OpenCode` over OSC 7501.
pub const OPENCODE_APP: &str = "opencode";
/// `status.app` reported by Pi over OSC 7501.
pub const PI_APP: &str = "pi";
/// Label attached to Codex terminals launched by Sigo with its hooks.
pub const CODEX_CHAT_LABEL: &str = "sigo.codex-chat";
/// Label attached to Claude Code terminals launched by Sigo with its hooks.
pub const CLAUDE_CHAT_LABEL: &str = "sigo.claude-chat";
/// Label attached to Pi terminals launched by Sigo with its report extension.
pub const PI_CHAT_LABEL: &str = "sigo.pi-chat";

/// Longest message accepted from the Chat composer.
const MAX_MESSAGE_CHARS: usize = 32_000;

/// Tabs and new lines are fine; other control and bidi formatting characters are not, so that a message cannot press
/// keys or show something else than it is.
pub(crate) fn may_be_typed(text: &str) -> bool {
    text.chars().count() <= MAX_MESSAGE_CHARS
        && !text.chars().any(|ch| {
            matches!(
                u32::from(ch),
                0x0000..=0x0008
                    | 0x000b..=0x001f
                    | 0x007f..=0x009f
                    | 0x061c
                    | 0x200e
                    | 0x200f
                    | 0x2028..=0x202e
                    | 0x2066..=0x2069
            )
        })
}

/// At most `max_chars` characters of `text`.
pub(crate) fn truncate_chars(text: &str, max_chars: usize) -> String {
    text.chars().take(max_chars).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_message_cannot_press_keys_or_turn_text_around() {
        assert!(may_be_typed("hello\nworld\t!"));
        assert!(may_be_typed("你好世界"));
        assert!(!may_be_typed("bad\x1b[31m"));
        assert!(!may_be_typed("bidi\u{202e}spoof"));
        assert!(!may_be_typed(&"x".repeat(MAX_MESSAGE_CHARS + 1)));
    }
}
