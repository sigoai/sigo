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
//! Input-line draft extraction (ADR-0086, SIGO-1037) reads user-typed text from the prompt line
//! while ignoring empty prompts and placeholder/dim text.

use sigo_protocol::conversations::v1::NeedsTerminalReason;

use crate::adapter::ScreenState;
use crate::screen_common::{
    ACTIVE_WINDOW_LINES, has_open_panel, is_blocking_interactive_footer, is_box_border_line,
    is_dim_ansi_prefix, is_horizontal_rule, is_input_prompt_line, strip_box_sides,
    trailing_non_empty_window,
};

const CODEX_PROMPT_PREFIXES: &[char] = &['›', '❯', '>'];

/// Inspects a Codex terminal screen snapshot and classifies its input readiness.
pub(crate) fn detect_codex_screen(screen_text: &str) -> ScreenState {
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
    if is_codex_picker(&window) || has_open_panel(screen_text) {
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

fn has_normal_input_prompt(window: &str) -> bool {
    window.lines().any(is_codex_prompt_line)
}

fn is_codex_prompt_line(line: &str) -> bool {
    is_input_prompt_line(line, CODEX_PROMPT_PREFIXES)
}

fn is_codex_placeholder(body: &str) -> bool {
    if body.is_empty() {
        return true;
    }
    if body.starts_with("Try \"") && body.ends_with('"') {
        return true;
    }
    matches!(
        body,
        "Ask Codex to do anything"
            | "Ask Codex anything"
            | "Type a message..."
            | "Type a message…"
            | "Write tests for @filename"
            | "Explain this codebase"
            | "Summarize recent commits"
            | "Find and fix a bug in @filename"
            | "Improve documentation in @filename"
            | "Implement {feature}"
    )
}

fn is_codex_status_line(line: &str) -> bool {
    let trimmed = line.trim();
    trimmed.contains("? for shortcuts")
        || trimmed.contains("context left")
        || trimmed.contains("% left")
        || trimmed.contains("tab to queue")
        || trimmed.contains("esc to interrupt")
}

fn is_codex_horizontal_border(line: &str) -> bool {
    is_horizontal_rule(line) || is_box_border_line(line)
}

/// Extracts real user-typed draft text from Codex's input line (including multiline drafts),
/// returning `None` when the screen is not at a normal input prompt or holds only
/// empty/placeholder/dim text (ADR-0086, SIGO-1037).
pub(crate) fn read_codex_input_draft(screen_text: &str) -> Option<String> {
    if detect_codex_screen(screen_text) != ScreenState::Ready {
        return None;
    }
    let lines: Vec<&str> = screen_text.lines().collect();
    let window_start = lines.len().saturating_sub(ACTIVE_WINDOW_LINES * 2);
    let prompt_rel = lines
        .get(window_start..)?
        .iter()
        .rposition(|line| is_codex_prompt_line(line))?;
    let prompt_idx = window_start + prompt_rel;

    let raw_line = strip_box_sides(lines.get(prompt_idx)?);
    let after = raw_line
        .strip_prefix('›')
        .or_else(|| raw_line.strip_prefix('❯'))
        .or_else(|| raw_line.strip_prefix('>'))?;

    if after.starts_with('\u{00a0}') || is_dim_ansi_prefix(after) {
        return None;
    }

    let first = after.trim();
    let mut parts = Vec::new();
    if !first.is_empty() {
        if is_codex_placeholder(first) {
            return None;
        }
        parts.push(first);
    }

    let has_top_border = prompt_idx
        .checked_sub(1)
        .and_then(|idx| lines.get(idx))
        .is_some_and(|&line| is_codex_horizontal_border(line));
    let below_prompt = lines.get(prompt_idx + 1..).unwrap_or_default();
    if has_top_border {
        for &next_line in below_prompt {
            if is_codex_horizontal_border(next_line) {
                break;
            }
            let cont = strip_box_sides(next_line);
            if !cont.is_empty() && !is_codex_status_line(cont) {
                parts.push(cont);
            }
        }
    } else if !parts.is_empty() {
        for &next_line in below_prompt {
            if next_line.trim().is_empty() || is_codex_horizontal_border(next_line) {
                break;
            }
            let cont = strip_box_sides(next_line);
            if cont.is_empty() || is_codex_status_line(cont) {
                break;
            }
            parts.push(cont);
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
            .join("tests/fixtures/conversations/codex/0.177.4/screens")
            .join(name);
        std::fs::read_to_string(&path)
            .unwrap_or_else(|e| panic!("read fixture {}: {e}", path.display()))
    }

    #[test]
    fn an_open_panel_needs_the_terminal_and_past_messages_are_no_draft() {
        for screen in [
            include_str!("../tests/fixtures/conversations/codex/0.178.0/screens/status_panel.txt"),
            include_str!("../tests/fixtures/conversations/codex/0.178.0/screens/diff_panel.txt"),
        ] {
            assert_eq!(
                detect_codex_screen(screen),
                ScreenState::NeedsTerminal {
                    reason: NeedsTerminalReason::Picker,
                }
            );
            assert_eq!(read_codex_input_draft(screen), None);
        }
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

    #[test]
    fn reads_codex_input_draft_and_ignores_empty_and_placeholders() {
        assert_eq!(read_codex_input_draft(&fixture("normal.txt")), None);
        assert_eq!(
            read_codex_input_draft(&fixture("draft.txt")).as_deref(),
            Some("check the rollout parser edge case")
        );
        assert_eq!(read_codex_input_draft(&fixture("update_prompt.txt")), None);
        assert_eq!(
            read_codex_input_draft(&fixture("permission_prompt.txt")),
            None
        );

        let placeholder = "› Ask Codex to do anything\n\n  gpt-5.4 · ? for shortcuts\n";
        assert_eq!(read_codex_input_draft(placeholder), None);

        let dim = "› \x1b[2mWrite tests for @filename\x1b[0m\n";
        assert_eq!(read_codex_input_draft(dim), None);

        let multiline_unboxed = "\
╭──────────────────────────────────────────╮
│ >_ OpenAI Codex (v0.177.4)               │
╰──────────────────────────────────────────╯

› first line of draft
  second line of draft
  third line of draft

  gpt-5.4 · ? for shortcuts
";
        assert_eq!(
            read_codex_input_draft(multiline_unboxed).as_deref(),
            Some("first line of draft\nsecond line of draft\nthird line of draft")
        );

        let multiline_adjacent_status = "\
› line one
  line two
  gpt-5.4 · ? for shortcuts
";
        assert_eq!(
            read_codex_input_draft(multiline_adjacent_status).as_deref(),
            Some("line one\nline two")
        );

        let multiline_boxed = "\
────────────────────────────────────────
› boxed line one
  boxed line two
────────────────────────────────────────
";
        assert_eq!(
            read_codex_input_draft(multiline_boxed).as_deref(),
            Some("boxed line one\nboxed line two")
        );
    }
}
