//! Antigravity (`agy`) terminal screen state recognition (ADR-0086, SIGO-1033, SIGO-1035).
//!
//! Classifies a terminal viewport snapshot (`terminal.read(lines=0)`) into:
//! - [`ScreenState::Ready`]: normal input prompt (`❯` / `>` prompt line without a blocking dialog).
//! - [`ScreenState::NeedsTerminal`]: update prompt, folder trust dialog, `/resume` or model picker,
//!   sign-in flow, `Conversation already open`, permission prompt (upgraded to
//!   [`ScreenState::PendingPermission`] in SIGO-1036), or any unrecognized non-input screen.
//!
//! Permission request parsing (SIGO-1036) and input-line draft extraction (SIGO-1037) extend this
//! module cleanly.

use sigo_protocol::conversations::v1::NeedsTerminalReason;

use crate::conversations::adapter::ScreenState;

const ACTIVE_WINDOW_LINES: usize = 28;

/// Inspects a snapshot of an `agy` terminal screen and classifies its input readiness.
pub fn detect_agy_screen(screen_text: &str) -> ScreenState {
    let window = trailing_non_empty_window(screen_text, ACTIVE_WINDOW_LINES);
    if window.is_empty() {
        return ScreenState::NeedsTerminal {
            reason: NeedsTerminalReason::UnrecognizedPrompt,
        };
    }

    // SIGO-1036 upgrades recognized permission prompts here to `ScreenState::PendingPermission`.
    if window.contains("Requesting permission for:") || window.contains("Run this command?") {
        return ScreenState::NeedsTerminal {
            reason: NeedsTerminalReason::UnrecognizedPrompt,
        };
    }
    if is_agy_trust_dialog(&window) {
        return ScreenState::NeedsTerminal {
            reason: NeedsTerminalReason::TrustDialog,
        };
    }
    if is_agy_update_prompt(&window) {
        return ScreenState::NeedsTerminal {
            reason: NeedsTerminalReason::UpdatePrompt,
        };
    }
    if is_agy_sign_in(&window) {
        return ScreenState::NeedsTerminal {
            reason: NeedsTerminalReason::SignIn,
        };
    }
    if window.contains("Conversation already open") {
        return ScreenState::NeedsTerminal {
            reason: NeedsTerminalReason::UnrecognizedPrompt,
        };
    }
    if is_agy_picker(&window) {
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

fn is_agy_trust_dialog(window: &str) -> bool {
    window.contains("Do you trust the contents of this project?")
        || window.contains("Yes, I trust this folder")
}

fn is_agy_update_prompt(window: &str) -> bool {
    window.contains("Update available") || window.contains("New version available")
}

fn is_agy_sign_in(window: &str) -> bool {
    window.contains("Sign in to Antigravity")
        || window.contains("Sign in with Google")
        || window.contains("Please sign in to continue")
        || window.contains("Not signed in")
}

fn is_agy_picker(window: &str) -> bool {
    window.contains("↑/↓ Navigate")
        || window.contains("Select a conversation")
        || window.contains("Select model")
        || window.contains("Select mode")
        || (window.contains("Conversation history") && window.contains("esc to cancel"))
}

fn is_blocking_interactive_footer(window: &str) -> bool {
    window.contains("esc to cancel")
        || window.contains("Esc to cancel")
        || window.contains("Enter to confirm")
        || window.contains("Press enter to continue")
}

fn has_normal_input_prompt(window: &str) -> bool {
    window.lines().any(is_prompt_line)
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
            .join("tests/fixtures/conversations/agy/1.5.32/screens")
            .join(name);
        std::fs::read_to_string(&path)
            .unwrap_or_else(|e| panic!("read fixture {}: {e}", path.display()))
    }

    #[test]
    fn classifies_recorded_agy_1_5_32_screen_fixtures() {
        assert_eq!(
            detect_agy_screen(&fixture("normal.txt")),
            ScreenState::Ready
        );
        assert_eq!(
            detect_agy_screen(&fixture("update_prompt.txt")),
            ScreenState::NeedsTerminal {
                reason: NeedsTerminalReason::UpdatePrompt,
            }
        );
        assert_eq!(
            detect_agy_screen(&fixture("trust_dialog.txt")),
            ScreenState::NeedsTerminal {
                reason: NeedsTerminalReason::TrustDialog,
            }
        );
        assert_eq!(
            detect_agy_screen(&fixture("picker.txt")),
            ScreenState::NeedsTerminal {
                reason: NeedsTerminalReason::Picker,
            }
        );
        assert_eq!(
            detect_agy_screen(&fixture("sign_in.txt")),
            ScreenState::NeedsTerminal {
                reason: NeedsTerminalReason::SignIn,
            }
        );
        assert_eq!(
            detect_agy_screen(&fixture("permission_prompt.txt")),
            ScreenState::NeedsTerminal {
                reason: NeedsTerminalReason::UnrecognizedPrompt,
            }
        );
        assert_eq!(
            detect_agy_screen(&fixture("conversation_already_open.txt")),
            ScreenState::NeedsTerminal {
                reason: NeedsTerminalReason::UnrecognizedPrompt,
            }
        );
    }

    #[test]
    fn recognizes_boxed_input_and_rejects_loading_screen() {
        let boxed = "╭──────────────────────────────╮\n│ > Type a message...          │\n╰──────────────────────────────╯\n";
        assert_eq!(detect_agy_screen(boxed), ScreenState::Ready);

        let loading = "Starting Antigravity CLI...\n";
        assert_eq!(
            detect_agy_screen(loading),
            ScreenState::NeedsTerminal {
                reason: NeedsTerminalReason::UnrecognizedPrompt,
            }
        );
    }
}
