//! Codex terminal screen state recognition (ADR-0086, SIGO-1035).
//!
//! Classifies a terminal viewport snapshot (`terminal.read(lines=0)`) into:
//! - [`ScreenState::Ready`]: normal input prompt (`›` / `❯` / `>` prompt line without a blocking
//!   dialog).
//! - [`ScreenState::RecognizedPrompt`]: recognized interactive approval/question prompt
//!   (safe for `AnswerQuestion`, not safe for `SendMessage` or `SetConfig`).
//! - [`ScreenState::NeedsTerminal`]: startup update prompt (such as `brew upgrade codex`),
//!   directory trust dialog, interactive picker (`/resume`, `/model`, etc.), sign-in flow, or
//!   unrecognized non-input screen.
//!
//! Input-line draft extraction extends this module in SIGO-1037.

use sigo_protocol::conversations::v1::NeedsTerminalReason;

use crate::conversations::adapter::ScreenState;

const ACTIVE_WINDOW_LINES: usize = 28;

/// Inspects a Codex terminal screen snapshot and classifies its input readiness.
pub fn detect_codex_screen(screen_text: &str) -> ScreenState {
    let window = trailing_non_empty_window(screen_text, ACTIVE_WINDOW_LINES);
    if window.is_empty() {
        return ScreenState::NeedsTerminal {
            reason: NeedsTerminalReason::UnrecognizedPrompt,
        };
    }

    if is_codex_trust_dialog(&window) {
        return ScreenState::NeedsTerminal {
            reason: NeedsTerminalReason::TrustDialog,
        };
    }
    if is_codex_update_prompt(&window) {
        return ScreenState::NeedsTerminal {
            reason: NeedsTerminalReason::UpdatePrompt,
        };
    }
    if is_codex_sign_in(&window) {
        return ScreenState::NeedsTerminal {
            reason: NeedsTerminalReason::SignIn,
        };
    }
    if is_codex_recognized_prompt(&window) {
        return ScreenState::RecognizedPrompt;
    }
    if is_codex_picker(&window) {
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

fn is_codex_trust_dialog(window: &str) -> bool {
    window.contains("Do you trust the contents of this directory?")
        || window.contains("Do you trust this directory?")
        || (window.contains("Do you trust")
            && (window.contains("Yes, continue") || window.contains("No, quit")))
}

fn is_codex_update_prompt(window: &str) -> bool {
    window.contains("brew upgrade codex")
        || window.contains("Skip until next version")
        || ((window.contains("Update available") || window.contains("New version available"))
            && (window.contains("Update now")
                || window.contains("Skip")
                || window.contains("Press enter to continue")))
}

fn is_codex_sign_in(window: &str) -> bool {
    window.contains("Sign in with ChatGPT")
        || window.contains("Provide your own API key")
        || window.contains("Sign in to Codex")
}

fn is_codex_recognized_prompt(window: &str) -> bool {
    window.contains("Would you like to run the following command?")
        || window.contains("Would you like to make the following edits?")
        || window.contains("Press enter to confirm or esc to cancel")
        || window.contains("Yes, proceed")
}

fn is_codex_picker(window: &str) -> bool {
    window.contains("Resume a previous session")
        || window.contains("Select Model")
        || window.contains("Select reasoning effort")
        || window.contains("Select approval")
        || (window.contains("Press enter to select") && window.contains("esc to cancel"))
        || (window.contains("↑/↓ to navigate") && window.contains("esc to cancel"))
}

fn is_blocking_interactive_footer(window: &str) -> bool {
    window.contains("esc to cancel")
        || window.contains("Esc to cancel")
        || window.contains("Press enter to continue")
        || window.contains("Enter to confirm")
}

fn has_normal_input_prompt(window: &str) -> bool {
    window.lines().any(is_codex_prompt_line)
}

fn is_codex_prompt_line(line: &str) -> bool {
    let trimmed = line.trim_start();
    let inner = trimmed
        .strip_prefix('│')
        .or_else(|| trimmed.strip_prefix('┃'))
        .map(str::trim_start)
        .unwrap_or(trimmed);

    let after = if let Some(rest) = inner.strip_prefix('›') {
        rest
    } else if let Some(rest) = inner.strip_prefix('❯') {
        rest
    } else if let Some(rest) = inner.strip_prefix('>') {
        rest
    } else {
        return false;
    };

    // Reject `>_ OpenAI Codex` banner headers (`>` followed immediately by `_`).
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
            .join("tests/fixtures/conversations/codex/0.177.4/screens")
            .join(name);
        std::fs::read_to_string(&path)
            .unwrap_or_else(|e| panic!("read fixture {}: {e}", path.display()))
    }

    #[test]
    fn classifies_recorded_codex_0_177_4_screen_fixtures() {
        assert_eq!(
            detect_codex_screen(&fixture("normal.txt")),
            ScreenState::Ready
        );
        assert_eq!(
            detect_codex_screen(&fixture("update_prompt.txt")),
            ScreenState::NeedsTerminal {
                reason: NeedsTerminalReason::UpdatePrompt,
            }
        );
        assert_eq!(
            detect_codex_screen(&fixture("trust_dialog.txt")),
            ScreenState::NeedsTerminal {
                reason: NeedsTerminalReason::TrustDialog,
            }
        );
        assert_eq!(
            detect_codex_screen(&fixture("picker.txt")),
            ScreenState::NeedsTerminal {
                reason: NeedsTerminalReason::Picker,
            }
        );
        assert_eq!(
            detect_codex_screen(&fixture("sign_in.txt")),
            ScreenState::NeedsTerminal {
                reason: NeedsTerminalReason::SignIn,
            }
        );
        assert_eq!(
            detect_codex_screen(&fixture("permission_prompt.txt")),
            ScreenState::RecognizedPrompt
        );
    }

    #[test]
    fn rejects_banner_header_without_prompt_as_needs_terminal() {
        let header_only = "╭────────────────────────────╮\n│ >_ OpenAI Codex (v0.177.4) │\n╰────────────────────────────╯\n";
        assert_eq!(
            detect_codex_screen(header_only),
            ScreenState::NeedsTerminal {
                reason: NeedsTerminalReason::UnrecognizedPrompt,
            }
        );
    }
}
