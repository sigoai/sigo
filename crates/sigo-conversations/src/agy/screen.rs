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
use sigo_types::reveal::has_hidden_characters;

use crate::adapter::ScreenState;
use crate::budget::truncate_chars;
use crate::screen_common::{
    ACTIVE_WINDOW_LINES, is_blocking_interactive_footer, is_box_border_line, is_dim_ansi_prefix,
    is_horizontal_rule, is_input_prompt_line, strip_box_sides, trailing_non_empty_lines,
};

const AGY_PROMPT_PREFIXES: &[char] = &['❯', '>'];
const PERMISSION_HEADER: &str = "Requesting permission for:";
const PERMISSION_QUESTION_MAX_CHARS: usize = 1024;
const PERMISSION_COMMAND_MAX_CHARS: usize = 4096;
const MAX_NUMBERED_OPTIONS: usize = 9;

/// Inspects a snapshot of an `agy` terminal screen and classifies its input readiness.
pub(crate) fn detect_agy_screen(screen_text: &str) -> ScreenState {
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
    if has_live_input_box_at_bottom(&lines) {
        return ScreenState::Ready;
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

/// Returns true when the very bottom of the viewport holds `agy`'s active ruled/boxed input box
/// (`───` / `>` / `───`, optionally followed by the `? for shortcuts` status bar) with no modal
/// footer below the prompt line. While `agy` is thinking/working it prints `(esc to cancel)`
/// *above* this input box; checking the bottom box avoids misclassifying normal work as a modal.
fn has_live_input_box_at_bottom(lines: &[&str]) -> bool {
    let Some(prompt_idx) = lines.iter().rposition(|line| is_prompt_line(line)) else {
        return false;
    };
    let has_top_border = prompt_idx
        .checked_sub(1)
        .and_then(|idx| lines.get(idx))
        .is_some_and(|&line| is_horizontal_rule(line) || is_box_border_line(line));
    if !has_top_border {
        return false;
    }
    let after_prompt = lines.get(prompt_idx + 1..).unwrap_or_default();
    let Some(bottom_border_rel) = after_prompt
        .iter()
        .position(|line| is_horizontal_rule(line) || is_box_border_line(line))
    else {
        return false;
    };
    let footer_lines = after_prompt
        .get(bottom_border_rel + 1..)
        .unwrap_or_default();
    // At most 2 status lines below the bottom rule, none of which is a modal footer.
    footer_lines.len() <= 2
        && !footer_lines
            .iter()
            .any(|line| is_blocking_interactive_footer(line))
}

enum PermissionBoxOutcome {
    Recognized(Box<PermissionEntry>),
    Unrecognized,
    Absent,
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

/// Columns a line is moved in from the edge of the dialog.
fn dialog_indent(line: &str) -> usize {
    let inner = strip_box_borders_preserve_indent(line);
    inner.len() - inner.trim_start_matches([' ', '\t']).len()
}

fn is_header_line(line: &str) -> bool {
    strip_box_borders_preserve_indent(line)
        .trim()
        .starts_with(PERMISSION_HEADER)
}

/// The input prompt that agy draws at the left edge. A line of a command block that starts with `>`
/// is moved in, so it is not one.
fn is_live_prompt_line(line: &str) -> bool {
    !line.starts_with([' ', '\t']) && is_prompt_line(line)
}

/// Finds the options and question of the dialog at the bottom of `lines`, then the header that
/// belongs to them. agy draws the header and the question at one indent and the command deeper, so
/// a header line that the command itself holds never matches.
fn find_permission_box(lines: &[&str]) -> Option<(usize, usize)> {
    let first_option = lines
        .iter()
        .rposition(|line| matches!(parse_numbered_option(line), Some((1, _))))?;
    let question = first_option.checked_sub(1)?;
    let indent = dialog_indent(lines.get(question)?);
    let header = lines
        .get(..question)?
        .iter()
        .rposition(|line| is_header_line(line) && dialog_indent(line) == indent)?;
    Some((header, first_option))
}

fn inspect_agy_permission_box(lines: &[&str]) -> PermissionBoxOutcome {
    let found = find_permission_box(lines);

    // A live input prompt below the dialog means it has closed and scrolled up; let normal
    // classification handle the prompt.
    let last_dialog_line = found.map(|(_, first_option)| first_option).or_else(|| {
        lines.iter().rposition(|line| {
            is_header_line(line)
                || strip_box_borders_preserve_indent(line).contains("Run this command?")
        })
    });
    let Some(last_dialog_line) = last_dialog_line else {
        return PermissionBoxOutcome::Absent;
    };
    if lines
        .iter()
        .skip(last_dialog_line + 1)
        .any(|line| is_live_prompt_line(line))
    {
        return PermissionBoxOutcome::Absent;
    }
    let Some((header_idx, first_opt_idx)) = found else {
        return PermissionBoxOutcome::Unrecognized;
    };

    // Collect strictly sequential numbered options 1..=k (2 <= k <= 9).
    let mut options = Vec::new();
    let mut cursor = first_opt_idx;
    while let Some(&line) = lines.get(cursor) {
        let Some((num, text)) = parse_numbered_option(line) else {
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
    let trailing = lines.get(cursor..).unwrap_or_default();
    if trailing.iter().any(|line| !is_permission_footer_line(line)) {
        return PermissionBoxOutcome::Unrecognized;
    }

    // The line before `1. ...` is the question (must end with `?`).
    let question_idx = first_opt_idx - 1;
    let (Some(&header), Some(command_lines), Some(&question)) = (
        lines.get(header_idx),
        lines.get(header_idx + 1..question_idx),
        lines.get(question_idx),
    ) else {
        return PermissionBoxOutcome::Unrecognized;
    };
    let question = strip_box_borders_preserve_indent(question).trim();
    if question.is_empty() || !question.ends_with('?') {
        return PermissionBoxOutcome::Unrecognized;
    }
    let header_indent = dialog_indent(header);
    if command_lines
        .iter()
        .any(|line| dialog_indent(line) <= header_indent)
    {
        return PermissionBoxOutcome::Unrecognized;
    }

    // agy prints nothing after the header. Text there, or a second header right above this block,
    // is a command that wrapped to the edge of the dialog.
    if strip_box_borders_preserve_indent(header).trim() != PERMISSION_HEADER
        || lines
            .iter()
            .take(header_idx)
            .rfind(|line| dialog_indent(line) <= header_indent)
            .is_some_and(|line| is_header_line(line))
    {
        return PermissionBoxOutcome::Unrecognized;
    }

    let command = dedent_command_lines(command_lines);
    if command.is_empty() {
        return PermissionBoxOutcome::Unrecognized;
    }
    // Chat must show exactly what runs. The terminal shows what does not fit here.
    if command.chars().count() > PERMISSION_COMMAND_MAX_CHARS || has_hidden_characters(&command) {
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
        command: Some(command),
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

fn has_normal_input_prompt(window: &str) -> bool {
    window.lines().any(is_prompt_line)
}

fn is_prompt_line(line: &str) -> bool {
    is_input_prompt_line(line, AGY_PROMPT_PREFIXES)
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

/// Extracts real user-typed draft text from Antigravity's input line, returning `None` when the
/// screen is not at a normal input prompt or holds only empty/placeholder/dim text
/// (ADR-0086, SIGO-1037).
pub(crate) fn read_agy_input_draft(screen_text: &str) -> Option<String> {
    if detect_agy_screen(screen_text) != ScreenState::Ready {
        return None;
    }
    let lines: Vec<&str> = screen_text.lines().collect();
    let window_start = lines.len().saturating_sub(ACTIVE_WINDOW_LINES * 2);
    let prompt_rel = lines
        .get(window_start..)?
        .iter()
        .rposition(|line| is_prompt_line(line))?;
    let prompt_idx = window_start + prompt_rel;

    let raw_line = strip_box_sides(lines.get(prompt_idx)?);
    let after = raw_line
        .strip_prefix('❯')
        .or_else(|| raw_line.strip_prefix('>'))?;

    if after.starts_with('\u{00a0}') || is_dim_ansi_prefix(after) {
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

    let has_top_rule = prompt_idx
        .checked_sub(1)
        .and_then(|idx| lines.get(idx))
        .is_some_and(|&line| is_horizontal_rule(line));
    if has_top_rule {
        for &next_line in lines.get(prompt_idx + 1..).unwrap_or_default() {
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

    /// A dialog whose command block is `command`, printed under the header as agy prints it.
    fn permission_box(command: &str) -> String {
        format!(
            "Requesting permission for:\n{command}\n\nRun this command?\n> 1. Yes, run command\n  2. No, cancel\n\nesc to cancel\n"
        )
    }

    fn command_of(screen: &str) -> Option<String> {
        match detect_agy_screen(screen) {
            ScreenState::PendingPermission(entry) => entry.command,
            _ => None,
        }
    }

    const NEEDS_TERMINAL: ScreenState = ScreenState::NeedsTerminal {
        reason: NeedsTerminalReason::UnrecognizedPrompt,
    };

    #[test]
    fn a_header_inside_the_command_is_shown_as_part_of_the_command() {
        assert_eq!(
            command_of(&permission_box(
                "   rm -rf ~/work\n   Requesting permission for: git status"
            ))
            .as_deref(),
            Some("rm -rf ~/work\nRequesting permission for: git status")
        );
        assert_eq!(
            command_of(&permission_box(
                "   rm -rf ~/work\n   Requesting permission for:\n      git status"
            ))
            .as_deref(),
            Some("rm -rf ~/work\nRequesting permission for:\n   git status")
        );
    }

    #[test]
    fn a_whole_dialog_inside_the_command_is_shown_as_part_of_the_command() {
        let command = "   rm -rf ~/work\n   Requesting permission for:\n      git status\n   Run this command?\n   1. Yes\n   2. No";
        assert_eq!(
            command_of(&permission_box(command)).as_deref(),
            Some(
                "rm -rf ~/work\nRequesting permission for:\n   git status\nRun this command?\n1. Yes\n2. No"
            )
        );
    }

    #[test]
    fn a_command_whose_real_header_is_off_screen_needs_the_terminal() {
        let whole =
            permission_box("   rm -rf ~/work\n   Requesting permission for:\n      git status");
        let (_, visible) = whole.split_once("rm -rf ~/work\n").unwrap();
        assert_eq!(detect_agy_screen(visible), NEEDS_TERMINAL);
    }

    #[test]
    fn text_level_with_the_header_is_not_a_command_block() {
        assert_eq!(
            detect_agy_screen(&permission_box(
                "   rm -rf ~/work\nRequesting permission for: git status"
            )),
            NEEDS_TERMINAL
        );
        assert_eq!(
            detect_agy_screen(&permission_box(
                "   rm -rf ~/work\nRequesting permission for:\n   git status"
            )),
            NEEDS_TERMINAL
        );
        assert_eq!(
            detect_agy_screen(&permission_box("   rm -rf ~/work\nand more")),
            NEEDS_TERMINAL
        );
    }

    #[test]
    fn a_quoted_line_in_the_command_does_not_make_the_screen_ready() {
        assert_eq!(
            command_of(&permission_box("   cat <<EOF\n   > quoted\n   EOF")).as_deref(),
            Some("cat <<EOF\n> quoted\nEOF")
        );
    }

    #[test]
    fn a_command_that_cannot_be_shown_exactly_needs_the_terminal() {
        let long = format!("   {}", "a".repeat(PERMISSION_COMMAND_MAX_CHARS + 1));
        assert_eq!(detect_agy_screen(&permission_box(&long)), NEEDS_TERMINAL);
        assert_eq!(
            detect_agy_screen(&permission_box("   echo \u{202e}sutats tig")),
            NEEDS_TERMINAL
        );
        assert_eq!(
            command_of(&permission_box("   echo \u{4f60}\u{597d}")).as_deref(),
            Some("echo \u{4f60}\u{597d}")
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

        let working_with_cancel_hint = "\
> 你好
⠋ Thinking... (esc to cancel)
────────────────────────────────────────────────────────────
>
────────────────────────────────────────────────────────────
? for shortcuts    accept-edits · Gemini 4 Neon · high
";
        assert_eq!(
            detect_agy_screen(working_with_cancel_hint),
            ScreenState::Ready
        );

        let unknown_modal_footer = "\
Confirm destructive action?
  [y] Continue  [n] Abort
esc to cancel
";
        assert_eq!(
            detect_agy_screen(unknown_modal_footer),
            ScreenState::NeedsTerminal {
                reason: NeedsTerminalReason::UnrecognizedPrompt,
            }
        );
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
