//! Claude Code terminal screen state recognition (ADR-0086, SIGO-1035).
//!
//! Classifies a terminal viewport snapshot (`terminal.read(lines=0)`) into:
//! - [`ScreenState::Ready`]: normal input prompt (`❯` / `>` prompt line without a blocking dialog).
//! - [`ScreenState::RecognizedPrompt`]: recognized interactive permission or question prompt
//!   (safe for `AnswerQuestion`, not safe for `SendMessage` or `SetConfig`).
//! - [`ScreenState::NeedsTerminal`]: update prompt, folder trust dialog, interactive picker
//!   (`/resume`, `/model`, etc.), sign-in flow, or unrecognized non-input screen.
//!
//! Input-line draft extraction (ADR-0086, SIGO-1037) reads user-typed text from the prompt line
//! while ignoring empty prompts, example placeholders (`Try "..."`), and dim suggestions.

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

fn is_horizontal_rule(line: &str) -> bool {
    let trimmed = line.trim();
    trimmed.chars().count() >= 8 && trimmed.chars().all(|c| c == '─' || c == '━')
}

fn is_dim_ansi_prefix(text: &str) -> bool {
    let trimmed = text.trim_start_matches(' ');
    trimmed.starts_with("\x1b[2m")
        || trimmed.starts_with("\x1b[90m")
        || trimmed.starts_with("\x1b[38;5;24")
}

fn is_claude_placeholder(body: &str) -> bool {
    if body.is_empty() {
        return true;
    }
    if body.starts_with("Try \"") && body.ends_with('"') {
        return true;
    }
    matches!(
        body,
        "Type a message..."
            | "Type a message…"
            | "Message Claude..."
            | "Message Claude…"
            | "Ask anything..."
            | "Ask anything…"
    )
}

fn strip_box_sides(line: &str) -> &str {
    let trimmed = line.trim();
    let stripped = trimmed
        .strip_prefix('│')
        .or_else(|| trimmed.strip_prefix('┃'))
        .unwrap_or(trimmed);
    let stripped = stripped
        .strip_suffix('│')
        .or_else(|| stripped.strip_suffix('┃'))
        .unwrap_or(stripped);
    stripped.trim()
}

/// Extracts real user-typed draft text from Claude Code's input line, returning `None` when the
/// screen is not at a normal input prompt or holds only empty/placeholder/suggestion text
/// (ADR-0086, SIGO-1037).
pub fn read_claude_input_draft(screen_text: &str) -> Option<String> {
    if detect_claude_screen(screen_text) != ScreenState::Ready {
        return None;
    }
    let lines: Vec<&str> = screen_text.lines().collect();
    let window_start = lines.len().saturating_sub(ACTIVE_WINDOW_LINES * 2);
    let prompt_rel = lines[window_start..]
        .iter()
        .rposition(|line| is_claude_prompt_line(line))?;
    let prompt_idx = window_start + prompt_rel;

    let raw_line = strip_box_sides(lines[prompt_idx]);
    let after = raw_line
        .strip_prefix('❯')
        .or_else(|| raw_line.strip_prefix('>'))?;

    // Claude Code separates dim next-message suggestions with NBSP (`\u{00a0}`) or ANSI dim.
    if after.starts_with('\u{00a0}') || is_dim_ansi_prefix(after) {
        return None;
    }

    let first = after.trim();
    let mut parts = Vec::new();
    if !first.is_empty() {
        if is_claude_placeholder(first) {
            return None;
        }
        parts.push(first);
    }

    // If the prompt sits inside horizontal input box rules, include any continuation lines until
    // the closing rule.
    let has_top_rule = prompt_idx > 0 && is_horizontal_rule(lines[prompt_idx - 1]);
    if has_top_rule {
        for &next_line in &lines[prompt_idx + 1..] {
            if is_horizontal_rule(next_line) {
                break;
            }
            let cont = strip_box_sides(next_line);
            if !cont.is_empty() {
                parts.push(cont);
            }
        }
    }

    if parts.is_empty() {
        None
    } else {
        Some(parts.join("\n"))
    }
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

    #[test]
    fn reads_claude_input_draft_and_ignores_empty_placeholder_and_suggestion() {
        assert_eq!(read_claude_input_draft(&fixture("normal.txt")), None);
        assert_eq!(
            read_claude_input_draft(&fixture("draft.txt")).as_deref(),
            Some("fix the flaky retry test before")
        );
        assert_eq!(read_claude_input_draft(&fixture("update_prompt.txt")), None);
        assert_eq!(
            read_claude_input_draft(&fixture("permission_prompt.txt")),
            None
        );

        let rule = "─".repeat(40);
        let suggestion = format!("{rule}\n❯\u{00a0}run the tests\n{rule}\n");
        assert_eq!(read_claude_input_draft(&suggestion), None);

        let example = format!("{rule}\n❯ Try \"fix lint errors\"\n{rule}\n");
        assert_eq!(read_claude_input_draft(&example), None);

        let dim_ansi = format!("{rule}\n❯ \x1b[2mrun the tests\x1b[0m\n{rule}\n");
        assert_eq!(read_claude_input_draft(&dim_ansi), None);

        let multiline = format!("{rule}\n❯ first line\n  second line\n{rule}\n");
        assert_eq!(
            read_claude_input_draft(&multiline).as_deref(),
            Some("first line\nsecond line")
        );
    }
}
