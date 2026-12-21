//! Shared terminal screen-inspection helpers used by Claude Code, Codex, and Antigravity
//! screen classifiers and draft readers (ADR-0086, SIGO-1035, SIGO-1036, SIGO-1037).

/// Number of trailing non-empty viewport lines inspected for active overlays/dialogs so earlier
/// conversation prose scrolled above the prompt does not trigger false positives.
pub(crate) const ACTIVE_WINDOW_LINES: usize = 28;

/// Returns up to `max_lines` trailing non-empty lines from `screen_text`.
pub(crate) fn trailing_non_empty_lines(screen_text: &str, max_lines: usize) -> Vec<&str> {
    let non_empty: Vec<&str> = screen_text
        .lines()
        .filter(|line| !line.trim().is_empty())
        .collect();
    let start = non_empty.len().saturating_sub(max_lines);
    non_empty[start..].to_vec()
}

/// Joins up to `max_lines` trailing non-empty lines from `screen_text` with `\n`.
pub(crate) fn trailing_non_empty_window(screen_text: &str, max_lines: usize) -> String {
    trailing_non_empty_lines(screen_text, max_lines).join("\n")
}

/// Returns true when the viewport window contains a generic interactive modal/picker footer.
pub(crate) fn is_blocking_interactive_footer(window: &str) -> bool {
    window.contains("Esc to cancel")
        || window.contains("esc to cancel")
        || window.contains("Enter to confirm")
        || window.contains("Press enter to continue")
}

/// Returns true when `body` starts with a numbered menu choice (`1. ...`, `2. ...`, etc.).
pub(crate) fn is_numbered_menu_choice(body: &str) -> bool {
    let bytes = body.as_bytes();
    let digit_end = bytes.iter().take_while(|b| b.is_ascii_digit()).count();
    digit_end > 0 && bytes.get(digit_end) == Some(&b'.')
}

/// Returns true when `line` is a horizontal rule (`─` or `━`, at least 8 characters wide).
pub(crate) fn is_horizontal_rule(line: &str) -> bool {
    let trimmed = line.trim();
    trimmed.chars().count() >= 8 && trimmed.chars().all(|c| c == '─' || c == '━')
}

/// Returns true when `line` consists purely of box-drawing border characters and spaces.
pub(crate) fn is_box_border_line(line: &str) -> bool {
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

/// Returns true when `text` starts with a dim/muted ANSI SGR sequence (placeholder/suggestion).
pub(crate) fn is_dim_ansi_prefix(text: &str) -> bool {
    let trimmed = text.trim_start_matches(' ');
    trimmed.starts_with("\x1b[2m")
        || trimmed.starts_with("\x1b[90m")
        || trimmed.starts_with("\x1b[38;5;24")
}

/// Strips optional leading/trailing vertical box-drawing sides (`│` or `┃`) and outer whitespace.
pub(crate) fn strip_box_sides(line: &str) -> &str {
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

/// Returns true when `line` is a normal interactive input prompt starting with one of `prefixes`
/// (optionally inside vertical box sides), rejecting banner headers (`>_`), numbered menu choices
/// (`> 1. ...`), and bare Yes/No dialog selections.
pub(crate) fn is_input_prompt_line(line: &str, prefixes: &[char]) -> bool {
    let trimmed = line.trim_start();
    let inner = trimmed
        .strip_prefix('│')
        .or_else(|| trimmed.strip_prefix('┃'))
        .map(str::trim_start)
        .unwrap_or(trimmed);

    let after = match prefixes.iter().find_map(|&p| inner.strip_prefix(p)) {
        Some(rest) => rest,
        None => return false,
    };

    // Prompt glyph must be either end-of-line or followed by whitespace (not `>>`, `>_`, or `>foo`).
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
