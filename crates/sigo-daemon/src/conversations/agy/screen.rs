//! Antigravity (`agy`) terminal screen state recognition (ADR-0086, SIGO-1033, SIGO-1035, SIGO-1036).
//!
//! Classifies a terminal viewport snapshot (`terminal.read(lines=0)`) into:
//! - [`ScreenState::Ready`]: normal input prompt (`❯` / `>` prompt line without a blocking dialog).
//! - [`ScreenState::PendingPermission`]: recognized `agy` permission confirmation box
//!   (`"Requesting permission for:"`, indented command block, question line, and numbered options
//!   `1. ...`, `2. ...`, ...) converted into a canonical [`PermissionEntry`] (decision 0131).
//! - [`ScreenState::NeedsTerminal`]: update prompt, folder trust dialog, `/resume` or model picker,
//!   sign-in flow, `Conversation already open`, unrecognized confirmation box, or any other
//!   non-input screen.
//!
//! Input-line draft extraction (SIGO-1037) extends this module cleanly.

use sigo_protocol::conversations::v1::{NeedsTerminalReason, PermissionEntry, PermissionOption};

use crate::conversations::adapter::ScreenState;
use crate::conversations::budget::truncate_chars;

const ACTIVE_WINDOW_LINES: usize = 28;
const PERMISSION_HEADER: &str = "Requesting permission for:";
const PERMISSION_QUESTION_MAX_CHARS: usize = 1024;
const PERMISSION_COMMAND_MAX_CHARS: usize = 4096;
const MAX_NUMBERED_OPTIONS: usize = 9;

/// Inspects a snapshot of an `agy` terminal screen and classifies its input readiness.
pub fn detect_agy_screen(screen_text: &str) -> ScreenState {
    let lines = trailing_non_empty_lines(screen_text, ACTIVE_WINDOW_LINES);
    if lines.is_empty() {
        return ScreenState::NeedsTerminal {
            reason: NeedsTerminalReason::UnrecognizedPrompt,
        };
    }

    match inspect_agy_permission_box(&lines) {
        PermissionBoxOutcome::Recognized(entry) => {
            return ScreenState::PendingPermission(entry);
        }
        PermissionBoxOutcome::Unrecognized => {
            return ScreenState::NeedsTerminal {
                reason: NeedsTerminalReason::UnrecognizedPrompt,
            };
        }
        PermissionBoxOutcome::Absent => {}
    }

    let window = lines.join("\n");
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

enum PermissionBoxOutcome {
    Recognized(Box<PermissionEntry>),
    Unrecognized,
    Absent,
}

fn trailing_non_empty_lines(screen_text: &str, max_lines: usize) -> Vec<&str> {
    let non_empty: Vec<&str> = screen_text
        .lines()
        .filter(|line| !line.trim().is_empty())
        .collect();
    let start = non_empty.len().saturating_sub(max_lines);
    non_empty[start..].to_vec()
}

fn strip_box_borders_preserve_indent(line: &str) -> &str {
    let mut s = line.trim_end();
    if let Some(rest) = s.trim_start().strip_prefix('│') {
        s = rest;
    } else if let Some(rest) = s.trim_start().strip_prefix('┃') {
        s = rest;
    }
    if let Some(rest) = s.strip_suffix('│').or_else(|| s.strip_suffix('┃')) {
        s = rest.trim_end();
    }
    s
}

fn is_box_border_line(line: &str) -> bool {
    let trimmed = line.trim();
    !trimmed.is_empty()
        && trimmed.chars().all(|ch| {
            matches!(
                ch,
                '╭' | '╮'
                    | '╰'
                    | '╯'
                    | '─'
                    | '━'
                    | '│'
                    | '┃'
                    | '┌'
                    | '┐'
                    | '└'
                    | '┘'
                    | ' '
            )
        })
}

fn is_permission_footer_line(line: &str) -> bool {
    if is_box_border_line(line) {
        return true;
    }
    let trimmed = strip_box_borders_preserve_indent(line).trim();
    let lower = trimmed.to_ascii_lowercase();
    lower.contains("esc to cancel")
        || trimmed.contains("↑/↓")
        || lower.contains("tab amend")
        || lower.contains("ctrl+g")
}

fn parse_numbered_option(line: &str) -> Option<(usize, String)> {
    let mut inner = strip_box_borders_preserve_indent(line).trim_start();
    // Strip optional cursor marker (`>`, `›`, or `❯`) followed by whitespace.
    for marker in ['>', '›', '❯'] {
        if let Some(rest) = inner.strip_prefix(marker)
            && rest.starts_with(char::is_whitespace)
        {
            inner = rest.trim_start();
            break;
        }
    }
    let digit_end = inner
        .as_bytes()
        .iter()
        .take_while(|b| b.is_ascii_digit())
        .count();
    if digit_end == 0 {
        return None;
    }
    let after_digits = &inner[digit_end..];
    let after_dot = after_digits.strip_prefix('.')?;
    if !after_dot.starts_with(char::is_whitespace) {
        return None;
    }
    let num = inner[..digit_end].parse::<usize>().ok()?;
    let text = after_dot.trim();
    if text.is_empty() {
        return None;
    }
    Some((num, text.to_owned()))
}

fn dedent_command_lines(raw_lines: &[&str]) -> String {
    let stripped: Vec<&str> = raw_lines
        .iter()
        .map(|line| strip_box_borders_preserve_indent(line))
        .filter(|line| !line.trim().is_empty())
        .collect();
    if stripped.is_empty() {
        return String::new();
    }
    let min_indent = stripped
        .iter()
        .map(|line| line.len() - line.trim_start_matches([' ', '\t']).len())
        .min()
        .unwrap_or(0);
    stripped
        .into_iter()
        .map(|line| line[min_indent.min(line.len())..].trim_end())
        .collect::<Vec<_>>()
        .join("\n")
}

fn inspect_agy_permission_box(lines: &[&str]) -> PermissionBoxOutcome {
    let header_idx = lines.iter().rposition(|line| {
        strip_box_borders_preserve_indent(line)
            .trim()
            .starts_with(PERMISSION_HEADER)
    });
    let fallback_question_idx = lines.iter().rposition(|line| {
        strip_box_borders_preserve_indent(line)
            .trim()
            .contains("Run this command?")
    });

    let Some(start_idx) = header_idx.or(fallback_question_idx) else {
        return PermissionBoxOutcome::Absent;
    };

    let tail = &lines[start_idx..];

    // If a normal input prompt appears after an earlier permission header, the prompt has already
    // closed and scrolled up; let normal classification handle the active prompt below it.
    if tail.iter().skip(1).any(|line| is_prompt_line(line)) {
        return PermissionBoxOutcome::Absent;
    }

    let Some(header_idx) = header_idx else {
        // Saw "Run this command?" without the expected "Requesting permission for:" header.
        return PermissionBoxOutcome::Unrecognized;
    };
    let tail = &lines[header_idx..];

    // Find the first numbered option (`1. ...`) after the header.
    let Some(first_opt_idx) =
        tail.iter().enumerate().skip(1).find_map(|(idx, line)| {
            matches!(parse_numbered_option(line), Some((1, _))).then_some(idx)
        })
    else {
        return PermissionBoxOutcome::Unrecognized;
    };

    // Collect strictly sequential numbered options 1..=k (2 <= k <= 9).
    let mut options = Vec::new();
    let mut cursor = first_opt_idx;
    while cursor < tail.len() {
        let Some((num, text)) = parse_numbered_option(tail[cursor]) else {
            break;
        };
        let expected = options.len() + 1;
        if num != expected || expected > MAX_NUMBERED_OPTIONS {
            return PermissionBoxOutcome::Unrecognized;
        }
        options.push(PermissionOption {
            key: num.to_string(),
            text,
        });
        cursor += 1;
    }
    if options.len() < 2 {
        return PermissionBoxOutcome::Unrecognized;
    }

    // All remaining lines after the numbered options must be recognized footer/border lines.
    let trailing = &tail[cursor..];
    if trailing.iter().any(|line| !is_permission_footer_line(line)) {
        return PermissionBoxOutcome::Unrecognized;
    }

    // Immediately preceding non-empty line before `1. ...` is the question (must end with `?`).
    if first_opt_idx < 2 {
        return PermissionBoxOutcome::Unrecognized;
    }
    let question = strip_box_borders_preserve_indent(tail[first_opt_idx - 1]).trim();
    if question.is_empty() || !question.ends_with('?') {
        return PermissionBoxOutcome::Unrecognized;
    }

    let mut command = dedent_command_lines(&tail[1..first_opt_idx - 1]);
    if command.is_empty() {
        let inline = strip_box_borders_preserve_indent(tail[0])
            .trim()
            .strip_prefix(PERMISSION_HEADER)
            .map(str::trim)
            .unwrap_or("");
        command = inline.to_owned();
    }
    if command.is_empty() {
        return PermissionBoxOutcome::Unrecognized;
    }

    let has_esc_cancel = trailing
        .iter()
        .any(|line| line.to_ascii_lowercase().contains("esc to cancel"));

    PermissionBoxOutcome::Recognized(Box::new(PermissionEntry {
        id: String::new(),
        tool_use_id: String::new(),
        question: truncate_chars(question, PERMISSION_QUESTION_MAX_CHARS),
        options,
        escape: has_esc_cancel.then(|| "Cancel".to_owned()),
        command: Some(truncate_chars(&command, PERMISSION_COMMAND_MAX_CHARS)),
        hunks: Vec::new(),
        has_hunks: false,
        added: None,
        removed: None,
        at: None,
        files: Vec::new(),
        has_files: false,
    }))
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
            detect_agy_screen(&fixture("permission_unrecognized.txt")),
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
    fn parses_recorded_agy_1_5_32_permission_command_box() {
        for name in ["permission_command.txt", "permission_prompt.txt"] {
            match detect_agy_screen(&fixture(name)) {
                ScreenState::PendingPermission(entry) => {
                    assert_eq!(entry.question, "Run this command?");
                    assert_eq!(entry.command.as_deref(), Some("touch probe.txt"));
                    assert_eq!(entry.escape.as_deref(), Some("Cancel"));
                    let pairs: Vec<(&str, &str)> = entry
                        .options
                        .iter()
                        .map(|o| (o.key.as_str(), o.text.as_str()))
                        .collect();
                    assert_eq!(
                        pairs,
                        vec![
                            ("1", "Yes, run command"),
                            (
                                "2",
                                "Yes, and always allow in this conversation for commands that start with 'touch'"
                            ),
                            (
                                "3",
                                "Yes, and always allow for commands that start with 'touch' (Persist to settings.json)"
                            ),
                            ("4", "No, cancel"),
                        ]
                    );
                }
                other => panic!("expected PendingPermission for {name}, got {other:?}"),
            }
        }
    }

    #[test]
    fn parses_multiline_command_and_moved_cursor_and_rejects_stale_scrollback() {
        let multiline = "\
Requesting permission for:
   curl 'https://example.com?a=1' \\
     && echo done

Run this command?
  1. Yes, run command
  2. Yes, and always allow in this conversation
> 3. No, cancel

  ↑/↓ Navigate · tab Amend
";
        match detect_agy_screen(multiline) {
            ScreenState::PendingPermission(entry) => {
                assert_eq!(entry.question, "Run this command?");
                assert_eq!(
                    entry.command.as_deref(),
                    Some("curl 'https://example.com?a=1' \\\n  && echo done")
                );
                assert_eq!(entry.escape, None);
                assert_eq!(entry.options.len(), 3);
                assert_eq!(entry.options[2].key, "3");
                assert_eq!(entry.options[2].text, "No, cancel");
            }
            other => panic!("expected PendingPermission for multiline command, got {other:?}"),
        }

        // Non-sequential option numbers must fall back to NeedsTerminal.
        let broken_numbering = "\
Requesting permission for:
   ls -la

Run this command?
> 1. Yes
  3. No
esc to cancel
";
        assert_eq!(
            detect_agy_screen(broken_numbering),
            ScreenState::NeedsTerminal {
                reason: NeedsTerminalReason::UnrecognizedPrompt,
            }
        );

        // Previous permission prompt scrolled up above a live normal prompt must be Ready.
        let scrolled_up = "\
Requesting permission for:
   touch probe.txt

Run this command?
> 1. Yes, run command
  2. No, cancel
User declined the tool call
╭──────────────────────────────╮
│ >                            │
╰──────────────────────────────╯
";
        assert_eq!(detect_agy_screen(scrolled_up), ScreenState::Ready);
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

fn is_agy_horizontal_rule(line: &str) -> bool {
    let trimmed = line.trim();
    trimmed.chars().count() >= 8 && trimmed.chars().all(|c| c == '─' || c == '━')
}

fn is_agy_dim_ansi_prefix(text: &str) -> bool {
    let trimmed = text.trim_start_matches(' ');
    trimmed.starts_with("\x1b[2m")
        || trimmed.starts_with("\x1b[90m")
        || trimmed.starts_with("\x1b[38;5;24")
}

fn is_agy_placeholder(body: &str) -> bool {
    if body.is_empty() {
        return true;
    }
    if body.starts_with("Try \"") && body.ends_with('"') {
        return true;
    }
    if body.starts_with("Type / for commands") {
        return true;
    }
    matches!(
        body,
        "Type a message..."
            | "Type a message…"
            | "Ask anything..."
            | "Ask anything…"
            | "Message Antigravity..."
            | "Message Antigravity…"
    )
}

fn strip_agy_box_sides(line: &str) -> &str {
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

/// Extracts real user-typed draft text from Antigravity's input line, returning `None` when the
/// screen is not at a normal input prompt or holds only empty/placeholder/dim text
/// (ADR-0086, SIGO-1037).
pub fn read_agy_input_draft(screen_text: &str) -> Option<String> {
    if detect_agy_screen(screen_text) != ScreenState::Ready {
        return None;
    }
    let lines: Vec<&str> = screen_text.lines().collect();
    let window_start = lines.len().saturating_sub(ACTIVE_WINDOW_LINES * 2);
    let prompt_rel = lines[window_start..]
        .iter()
        .rposition(|line| is_prompt_line(line))?;
    let prompt_idx = window_start + prompt_rel;

    let raw_line = strip_agy_box_sides(lines[prompt_idx]);
    let after = raw_line
        .strip_prefix('❯')
        .or_else(|| raw_line.strip_prefix('>'))?;

    if after.starts_with('\u{00a0}') || is_agy_dim_ansi_prefix(after) {
        return None;
    }

    let first = after.trim();
    let mut parts = Vec::new();
    if !first.is_empty() {
        if is_agy_placeholder(first) {
            return None;
        }
        parts.push(first);
    }

    let has_top_rule = prompt_idx > 0 && is_agy_horizontal_rule(lines[prompt_idx - 1]);
    if has_top_rule {
        for &next_line in &lines[prompt_idx + 1..] {
            if is_agy_horizontal_rule(next_line) {
                break;
            }
            let cont = strip_agy_box_sides(next_line);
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
mod draft_tests {
    use super::*;

    fn fixture(name: &str) -> String {
        let path = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("tests/fixtures/conversations/agy/1.5.32/screens")
            .join(name);
        std::fs::read_to_string(&path)
            .unwrap_or_else(|e| panic!("read fixture {}: {e}", path.display()))
    }

    #[test]
    fn reads_agy_input_draft_and_ignores_empty_and_placeholders() {
        assert_eq!(read_agy_input_draft(&fixture("normal.txt")), None);
        assert_eq!(
            read_agy_input_draft(&fixture("draft.txt")).as_deref(),
            Some("refactor the lock watcher before")
        );
        assert_eq!(read_agy_input_draft(&fixture("trust_dialog.txt")), None);
        assert_eq!(
            read_agy_input_draft(&fixture("permission_prompt.txt")),
            None
        );

        let boxed_placeholder = "╭──────────────────────────────╮\n│ > Type a message...          │\n╰──────────────────────────────╯\n";
        assert_eq!(read_agy_input_draft(boxed_placeholder), None);

        let boxed_draft = "╭──────────────────────────────╮\n│ > check presence lock        │\n╰──────────────────────────────╯\n";
        assert_eq!(
            read_agy_input_draft(boxed_draft).as_deref(),
            Some("check presence lock")
        );

        let dim = "────────────────────────────────────────\n❯ \x1b[2mAsk anything...\x1b[0m\n────────────────────────────────────────\n";
        assert_eq!(read_agy_input_draft(dim), None);
    }
}
