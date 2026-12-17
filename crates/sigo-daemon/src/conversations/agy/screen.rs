//! Antigravity (`agy`) terminal screen readiness detection (ADR-0086, SIGO-1033).
//!
//! Basic normal-input check before sending messages from Chat. Full "Needs the terminal" state
//! streaming, permission request parsing, and input-line draft extraction extend this module in
//! SIGO-1035, SIGO-1036, and SIGO-1037.

use crate::conversations::adapter::ScreenState;

/// Inspects a snapshot of an `agy` terminal screen and reports whether the TUI is at its normal
/// input prompt (`ScreenState::Ready`) or in a blocking dialog/prompt that must not receive blind
/// keystrokes.
pub fn detect_agy_screen(screen_text: &str) -> ScreenState {
    if screen_text.contains("Requesting permission for:")
        || screen_text.contains("Run this command?")
    {
        return ScreenState::NeedsTerminal {
            reason: "permission_prompt".to_owned(),
        };
    }
    if screen_text.contains("Do you trust the contents of this project?")
        || screen_text.contains("Yes, I trust this folder")
    {
        return ScreenState::NeedsTerminal {
            reason: "trust_dialog".to_owned(),
        };
    }
    if screen_text.contains("Conversation already open") {
        return ScreenState::NeedsTerminal {
            reason: "conversation_already_open".to_owned(),
        };
    }
    if screen_text.contains("↑/↓ Navigate") || screen_text.contains("Select a conversation") {
        return ScreenState::NeedsTerminal {
            reason: "picker".to_owned(),
        };
    }
    if screen_text.contains("Update available") || screen_text.contains("New version available") {
        return ScreenState::NeedsTerminal {
            reason: "update_prompt".to_owned(),
        };
    }
    if has_normal_input_prompt(screen_text) {
        ScreenState::Ready
    } else {
        ScreenState::NeedsTerminal {
            reason: "not_at_input_prompt".to_owned(),
        }
    }
}

fn has_normal_input_prompt(screen_text: &str) -> bool {
    screen_text.lines().any(is_prompt_line)
}

fn is_prompt_line(line: &str) -> bool {
    let trimmed = line.trim_start();
    // Strip optional box-drawing left border (`│` or `┃`) used by Ink input frames.
    let inner = trimmed
        .strip_prefix('│')
        .or_else(|| trimmed.strip_prefix('┃'))
        .map(str::trim_start)
        .unwrap_or(trimmed);

    let after = if let Some(rest) = inner.strip_prefix('❯') {
        rest
    } else if let Some(rest) = inner.strip_prefix('>') {
        rest
    } else {
        return false;
    };

    // Prompt glyph must be either end-of-line or followed by whitespace (not `>>` or `>foo`).
    if !after.is_empty() && !after.starts_with(char::is_whitespace) {
        return false;
    }

    let body = after.trim();
    // Reject numbered menu selections like `> 1. Yes, run command` or dialog choices.
    if is_numbered_menu_choice(body) {
        return false;
    }
    if body.starts_with("Yes,") || body.starts_with("No,") {
        return false;
    }
    true
}

fn is_numbered_menu_choice(body: &str) -> bool {
    let bytes = body.as_bytes();
    let digit_end = bytes.iter().take_while(|b| b.is_ascii_digit()).count();
    digit_end > 0 && bytes.get(digit_end) == Some(&b'.')
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognizes_normal_input_prompt_screens() {
        let plain = "────────────────────────────────────────\n❯ \n────────────────────────────────────────\n  Gemini · Fast  ? for shortcuts\n";
        assert_eq!(detect_agy_screen(plain), ScreenState::Ready);

        let boxed = "╭──────────────────────────────╮\n│ > Type a message...          │\n╰──────────────────────────────╯\n";
        assert_eq!(detect_agy_screen(boxed), ScreenState::Ready);
    }

    #[test]
    fn blocks_permission_trust_picker_and_unknown_screens() {
        let perm = "Requesting permission for:\n   touch probe.txt\n\nRun this command?\n> 1. Yes, run command\n  4. No, cancel\nesc to cancel\n";
        assert!(matches!(
            detect_agy_screen(perm),
            ScreenState::NeedsTerminal { reason } if reason == "permission_prompt"
        ));

        let trust =
            "Do you trust the contents of this project?\n> Yes, I trust this folder\n  No, exit\n";
        assert!(matches!(
            detect_agy_screen(trust),
            ScreenState::NeedsTerminal { reason } if reason == "trust_dialog"
        ));

        let already_open = "Conversation already open in another terminal. Use /fork.\n";
        assert!(matches!(
            detect_agy_screen(already_open),
            ScreenState::NeedsTerminal { reason } if reason == "conversation_already_open"
        ));

        let loading = "Starting Antigravity CLI...\n";
        assert!(matches!(
            detect_agy_screen(loading),
            ScreenState::NeedsTerminal { reason } if reason == "not_at_input_prompt"
        ));
    }
}
