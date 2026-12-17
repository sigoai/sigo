//! Claude Code terminal screen state recognition (ADR-0086, SIGO-1035).
//!
//! Classifies a terminal viewport snapshot (`terminal.read(lines=0)`) into:
//! - [`ScreenState::Ready`]: normal input prompt (`❯` / `>` prompt line without a blocking dialog).
//! - [`ScreenState::RecognizedPrompt`]: recognized interactive permission or question prompt
//!   (safe for `AnswerQuestion`, not safe for `SendMessage` or `SetConfig`).
//! - [`ScreenState::NeedsTerminal`]: update prompt, folder trust dialog, interactive picker
//!   (`/resume`, `/model`, etc.), sign-in flow, or unrecognized non-input screen.
//!
//! Input-line draft extraction extends this module in SIGO-1037.

use sigo_protocol::conversations::v1::NeedsTerminalReason;

use crate::conversations::adapter::ScreenState;

/// Number of trailing non-empty viewport lines inspected for active overlays/dialogs so earlier
/// conversation prose scrolled above the prompt does not trigger false positives.
const ACTIVE_WINDOW_LINES: usize = 28;

/// Inspects a Claude Code terminal screen snapshot and classifies its input readiness.
pub fn detect_claude_screen(screen_text: &str) -> ScreenState {
    let window = trailing_non_empty_window(screen_text, ACTIVE_WINDOW_LINES);
    if window.is_empty() {
        return ScreenState::NeedsTerminal {
            reason: NeedsTerminalReason::UnrecognizedPrompt,
        };
    }

    if is_claude_trust_dialog(&window) {
        return ScreenState::NeedsTerminal {
            reason: NeedsTerminalReason::TrustDialog,
        };
    }
    if is_claude_update_prompt(&window) {
        return ScreenState::NeedsTerminal {
            reason: NeedsTerminalReason::UpdatePrompt,
        };
    }
    if is_claude_sign_in(&window) {
        return ScreenState::NeedsTerminal {
            reason: NeedsTerminalReason::SignIn,
        };
    }
    if is_claude_recognized_prompt(&window) {
        return ScreenState::RecognizedPrompt;
    }
    if is_claude_picker(&window) {
        return ScreenState::NeedsTerminal {
            reason: NeedsTerminalReason::Picker,
        };
    }
    if is_blocking_interactive_footer(&window) {
        return ScreenState::NeedsTerminal {
            reason: NeedsTerminalReason::UnrecognizedPrompt,
        };
    }
    if has_normal_input_prompt(&window) {
        ScreenState::Ready
    } else {
        ScreenState::NeedsTerminal {
            reason: NeedsTerminalReason::UnrecognizedPrompt,
        }
    }
}

fn trailing_non_empty_window(screen_text: &str, max_lines: usize) -> String {
    let non_empty: Vec<&str> = screen_text
        .lines()
        .filter(|line| !line.trim().is_empty())
        .collect();
    let start = non_empty.len().saturating_sub(max_lines);
    non_empty[start..].join("\n")
}

fn is_claude_trust_dialog(window: &str) -> bool {
    window.contains("Do you trust the files in this folder?")
        || window.contains("Quick safety check: Is this a project you created or one you trust?")
        || window.contains("Yes, I trust this folder")
        || (window.contains("Do you trust") && window.contains("No, exit"))
}

fn is_claude_update_prompt(window: &str) -> bool {
    (window.contains("Update available") || window.contains("New version available"))
        && (window.contains("Update now")
            || window.contains("claude update")
            || window.contains("Skip")
            || window.contains("Enter to confirm"))
}

fn is_claude_sign_in(window: &str) -> bool {
    window.contains("Select login method")
        || window.contains("Claude account with subscription")
        || window.contains("Sign in to Claude")
        || window.contains("Log in with your Anthropic")
        || (window.contains("Paste code here if prompted") && window.contains("login"))
}

fn is_claude_recognized_prompt(window: &str) -> bool {
    window.contains("Do you want to proceed?")
        || window.contains("Do you want to make this edit")
        || window.contains("Do you want to create")
        || window.contains("Do you want to run")
        || window.contains("Yes, and don't ask again")
        || (window.contains("Tab/Arrow keys to navigate") && window.contains("Enter to select"))
        || (window.contains("Chat about this") && window.contains("Esc to cancel"))
}

fn is_claude_picker(window: &str) -> bool {
    window.contains("Resume Session")
        || window.contains("Select a session")
        || window.contains("Select model")
        || window.contains("Select theme")
        || window.contains("Select output style")
        || (window.contains("↑/↓ to navigate") && window.contains("Esc to cancel"))
        || (window.contains("Enter to select") && window.contains("Esc to cancel"))
}

fn is_blocking_interactive_footer(window: &str) -> bool {
    window.contains("Esc to cancel")
        || window.contains("esc to cancel")
        || window.contains("Enter to confirm")
        || window.contains("Press enter to continue")
}

fn has_normal_input_prompt(window: &str) -> bool {
    window.lines().any(is_claude_prompt_line)
}

fn is_claude_prompt_line(line: &str) -> bool {
    let trimmed = line.trim_start();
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

    if !after.is_empty() && !after.starts_with(char::is_whitespace) {
        return false;
    }

    let body = after.trim();
    if is_numbered_menu_choice(body) {
        return false;
    }
    if body.starts_with("Yes,") || body.starts_with("No,") || body == "Yes" || body == "No" {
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

    fn fixture(name: &str) -> String {
        let path = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("tests/fixtures/conversations/claude/2.1.345/screens")
            .join(name);
        std::fs::read_to_string(&path)
            .unwrap_or_else(|e| panic!("read fixture {}: {e}", path.display()))
    }

    #[test]
    fn classifies_recorded_claude_2_1_345_screen_fixtures() {
        assert_eq!(
            detect_claude_screen(&fixture("normal.txt")),
            ScreenState::Ready
        );
        assert_eq!(
            detect_claude_screen(&fixture("update_prompt.txt")),
            ScreenState::NeedsTerminal {
                reason: NeedsTerminalReason::UpdatePrompt,
            }
        );
        assert_eq!(
            detect_claude_screen(&fixture("trust_dialog.txt")),
            ScreenState::NeedsTerminal {
                reason: NeedsTerminalReason::TrustDialog,
            }
        );
        assert_eq!(
            detect_claude_screen(&fixture("picker.txt")),
            ScreenState::NeedsTerminal {
                reason: NeedsTerminalReason::Picker,
            }
        );
        assert_eq!(
            detect_claude_screen(&fixture("sign_in.txt")),
            ScreenState::NeedsTerminal {
                reason: NeedsTerminalReason::SignIn,
            }
        );
        assert_eq!(
            detect_claude_screen(&fixture("permission_prompt.txt")),
            ScreenState::RecognizedPrompt
        );
    }

    #[test]
    fn classifies_suggestion_prompt_as_ready_and_unknown_screen_as_needs_terminal() {
        let rule = "─".repeat(40);
        let suggestion_screen = format!("{rule}\n❯\u{00a0}run the tests\n{rule}\n");
        assert_eq!(detect_claude_screen(&suggestion_screen), ScreenState::Ready);

        assert_eq!(
            detect_claude_screen("Starting Claude Code...\n"),
            ScreenState::NeedsTerminal {
                reason: NeedsTerminalReason::UnrecognizedPrompt,
            }
        );
        assert_eq!(
            detect_claude_screen(""),
            ScreenState::NeedsTerminal {
                reason: NeedsTerminalReason::UnrecognizedPrompt,
            }
        );
    }
}
