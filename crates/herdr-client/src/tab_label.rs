//! Tab display label and agent spinner stripping generated from the pinned `herdr-app` contract
//! (`defaults/mods/tabs/main.js`) matching `contexts/environment/src/tab-label.ts` & `shown-title.ts`.

use std::collections::BTreeMap;

use crate::labels::SIGO_PROMPT_LABEL;
use crate::programs::TerminalProgram;
use crate::types::herdr_app::{
    SPINNER_BRAILLE_END, SPINNER_BRAILLE_START, SPINNER_EXTRA_CHARS, SPINNER_HALF_CIRCLE_END,
    SPINNER_HALF_CIRCLE_START, SPINNER_MAX_PREFIX_CHARS, TAB_DEFAULT_LABEL, TAB_REJECT_SUBSTRINGS,
    TAB_STATUS_BADGE_PREFIXES, TAB_ZOOM_SUFFIX,
};

/// Minimal terminal facts needed to derive a tab display label.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TabLabelTerminal {
    pub address: String,
    pub title: String,
    pub program: Option<TerminalProgram>,
}

fn is_spinner_char(c: char) -> bool {
    let code = c as u32;
    (SPINNER_BRAILLE_START..=SPINNER_BRAILLE_END).contains(&code)
        || (SPINNER_HALF_CIRCLE_START..=SPINNER_HALF_CIRCLE_END).contains(&code)
        || SPINNER_EXTRA_CHARS.contains(&c)
}

fn is_spinner_token(token: &str) -> bool {
    !token.is_empty() && token.chars().all(is_spinner_char)
}

fn strip_leading_spinner(title: &str) -> &str {
    let rest = title.trim_start_matches(|c: char| c.is_whitespace() || is_spinner_char(c));
    let led = &title[..title.len() - rest.len()];
    if !rest.is_empty()
        && led.chars().any(is_spinner_char)
        && led.chars().last().is_some_and(char::is_whitespace)
    {
        return rest;
    }
    title
}

fn strip_leading_or_prefixed_spinner(title: &str) -> String {
    let after_leading = strip_leading_spinner(title);
    if after_leading.len() != title.len() {
        return after_leading.to_owned();
    }

    let mut parts = title.split(' ');
    if let (Some(prefix), Some(frame)) = (parts.next(), parts.next())
        && !prefix.is_empty()
        && prefix.chars().count() <= SPINNER_MAX_PREFIX_CHARS
        && !is_spinner_token(prefix)
        && is_spinner_token(frame)
    {
        let tail_joined = parts.collect::<Vec<_>>().join(" ");
        let tail = tail_joined.trim_start();
        return if tail.is_empty() {
            prefix.to_owned()
        } else {
            format!("{prefix} {tail}")
        };
    }

    title.to_owned()
}

/// Codex blinks `[ ! ]` and `[ . ]` before `Action Required` every second while waiting on the user.
fn strip_codex_attention_prefix(title: &str) -> &str {
    if let Some(rest) = title
        .strip_prefix("[ ! ] ")
        .or_else(|| title.strip_prefix("[ . ] "))
        && rest.starts_with("Action Required")
    {
        return rest;
    }
    title
}

fn split_ascii_word(input: &str) -> Option<(&str, &str)> {
    let len = input.bytes().take_while(u8::is_ascii_alphabetic).count();
    if len == 0 {
        return None;
    }
    Some((input.get(..len)?, input.get(len..)?))
}

fn strip_ascii_prefix_ignore_case<'a>(input: &'a str, prefix: &str) -> Option<&'a str> {
    let head = input.get(..prefix.len())?;
    head.eq_ignore_ascii_case(prefix)
        .then(|| input.get(prefix.len()..))
        .flatten()
}

fn has_non_spinner_content(text: &str) -> bool {
    text.chars()
        .any(|c| !c.is_whitespace() && !is_spinner_char(c))
}

/// Antigravity CLI prepends `⚑ <N> needs you · ` (or `need you`) while waiting on the user.
fn strip_antigravity_attention_prefix(title: &str) -> &str {
    let Some(after_flag) = title.strip_prefix('\u{2691}') else {
        return title;
    };
    let after_space = after_flag.trim_start();
    if after_space.len() == after_flag.len() {
        return title;
    }
    let digit_len = after_space.bytes().take_while(u8::is_ascii_digit).count();
    if digit_len == 0 {
        return title;
    }
    let Some(after_digits) = after_space.get(digit_len..) else {
        return title;
    };
    let after_digit_space = after_digits.trim_start();
    if after_digit_space.len() == after_digits.len() {
        return title;
    }
    let Some((word, after_word)) = split_ascii_word(after_digit_space) else {
        return title;
    };
    if !word.eq_ignore_ascii_case("needs") && !word.eq_ignore_ascii_case("need") {
        return title;
    }
    let after_word_space = after_word.trim_start();
    if after_word_space.len() == after_word.len() {
        return title;
    }
    let Some((you, after_you)) = split_ascii_word(after_word_space) else {
        return title;
    };
    if !you.eq_ignore_ascii_case("you") {
        return title;
    }
    let after_you_space = after_you.trim_start();
    let Some(after_dot) = after_you_space.strip_prefix('\u{00b7}') else {
        return title;
    };
    let rest = after_dot.trim_start();
    if rest.is_empty() {
        return title;
    }
    rest
}

fn strip_antigravity_separator(input: &str, allow_colon: bool, allow_dash: bool) -> Option<&str> {
    if allow_colon && let Some(after_colon) = input.strip_prefix(':') {
        let rest = after_colon.trim_start();
        return (rest.len() < after_colon.len() && has_non_spinner_content(rest)).then_some(rest);
    }
    let after_lead_space = input.trim_start();
    if after_lead_space.len() == input.len() {
        return None;
    }
    let after_sep = after_lead_space
        .strip_prefix('\u{00b7}')
        .or_else(|| after_lead_space.strip_prefix('|'))
        .or_else(|| {
            allow_dash
                .then(|| {
                    after_lead_space
                        .strip_prefix('-')
                        .or_else(|| after_lead_space.strip_prefix('\u{2013}'))
                        .or_else(|| after_lead_space.strip_prefix('\u{2014}'))
                })
                .flatten()
        })?;
    let rest = after_sep.trim_start();
    (rest.len() < after_sep.len() && has_non_spinner_content(rest)).then_some(rest)
}

/// Antigravity CLI prepends `Antigravity CLI · ` (or `Antigravity · `) to summarized session
/// titles, duplicating the agent mark in tabs, pane headers, and mobile navigation bars.
fn strip_antigravity_brand_prefix(title: &str) -> &str {
    const BRANDS: &[(&str, bool, bool)] = &[
        ("Antigravity CLI", true, true),
        ("Antigravity", false, true),
        ("agy", false, false),
    ];
    for &(brand, allow_colon, allow_dash) in BRANDS {
        if let Some(after_brand) = strip_ascii_prefix_ignore_case(title, brand)
            && let Some(rest) = strip_antigravity_separator(after_brand, allow_colon, allow_dash)
        {
            return rest;
        }
    }
    title
}

/// Strip leading, prefixed, and trailing agent spinner frames (braille dots, Claude Code stars,
/// and half-circles), Codex's blinking attention mark, and Antigravity's attention/brand prefixes,
/// while preserving bare spinner-only titles.
pub fn shown_title(title: &str) -> String {
    let after_codex = strip_leading_spinner(strip_codex_attention_prefix(title));
    let after_attention = strip_leading_spinner(strip_antigravity_attention_prefix(after_codex));
    let after_brand = strip_antigravity_brand_prefix(after_attention);
    let after_leading = strip_leading_or_prefixed_spinner(after_brand);
    let trimmed = after_leading.trim_end_matches(|c: char| c.is_whitespace() || is_spinner_char(c));
    let trailed = &after_leading[trimmed.len()..];
    if !trimmed.is_empty()
        && trailed.chars().any(is_spinner_char)
        && trailed.chars().next().is_some_and(char::is_whitespace)
    {
        return trimmed.to_owned();
    }
    after_leading
}

/// Whether a shown title is only an agent's default name or an inherited shell title.
/// Claude Code and Antigravity show these until they name the session, and may never name one
/// started with a short prompt or with terminal titles disabled.
pub fn is_unnamed_session(shown: &str) -> bool {
    let live = clean(shown);
    if live.is_empty() || looks_like_path(shown) || looks_like_user_at_host(&live) {
        return true;
    }
    matches!(
        live.to_ascii_lowercase().as_str(),
        "claude code" | "antigravity" | "antigravity cli" | "agy" | "new conversation"
    )
}

/// The title a session goes by: the terminal's own, or the first prompt while the agent has not
/// named the session.
pub fn session_title(title: &str, labels: &BTreeMap<String, String>) -> String {
    let shown = shown_title(title);
    match labels.get(SIGO_PROMPT_LABEL) {
        Some(prompt) if !prompt.is_empty() && is_unnamed_session(&shown) => prompt.clone(),
        _ => shown,
    }
}

fn is_opening_bracket_or_initial_quote(c: char) -> bool {
    matches!(
        c,
        '(' | '['
            | '{'
            | '\u{00ab}'
            | '\u{2018}'
            | '\u{201b}'
            | '\u{201c}'
            | '\u{201f}'
            | '\u{2039}'
            | '\u{3008}'
            | '\u{300a}'
            | '\u{300c}'
            | '\u{300e}'
            | '\u{3010}'
            | '\u{ff08}'
            | '\u{ff3b}'
            | '\u{ff5b}'
    )
}

/// Strip leading status symbols while preserving leading brackets or opening quotes
/// (matching `herdr-app` `defaults/mods/tabs/main.js` `clean()`).
fn clean(title: &str) -> String {
    let stripped = title.trim_start_matches(|c: char| {
        !(c.is_alphabetic() || c.is_numeric() || is_opening_bracket_or_initial_quote(c))
    });
    let without_badge = TAB_STATUS_BADGE_PREFIXES
        .iter()
        .find_map(|prefix| stripped.strip_prefix(prefix))
        .unwrap_or(stripped);
    without_badge.trim().to_owned()
}

fn looks_like_path(title: &str) -> bool {
    let stripped = title.trim_start_matches(|c: char| {
        !(c.is_alphabetic() || c.is_numeric() || c == '~' || c == '/')
    });
    if stripped.starts_with('~') || stripped.starts_with('/') {
        return true;
    }
    matches!(stripped.as_bytes(), [drive, b':', b'\\', ..] if drive.is_ascii_alphabetic())
}

/// Whether `live` starts with a shell `user@host` token (e.g. `alice@macbook:~/repo`), without
/// falsely rejecting titles that mention scoped packages (`@sigo/layout`) or handles (`@alice`).
fn looks_like_user_at_host(live: &str) -> bool {
    let first = live.split_whitespace().next().unwrap_or("");
    let Some((user, rest)) = first.split_once('@') else {
        return false;
    };
    !user.is_empty()
        && !rest.is_empty()
        && user
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.'))
        && rest
            .chars()
            .next()
            .is_some_and(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-'))
}

/// Extracts an informative display title for an agent terminal, or `None` when the raw terminal
/// title is empty, an unnamed default/shell title (such as `"Antigravity"`, `"Claude Code"`, a
/// path, or `user@host`), equal to the terminal address or program identity, or rejected.
#[must_use]
pub fn telling_agent_title(
    raw_title: &str,
    address: &str,
    program: &TerminalProgram,
) -> Option<String> {
    let title = shown_title(raw_title);
    let live = clean(&title);
    let has_rejected = TAB_REJECT_SUBSTRINGS.iter().any(|needle| {
        if *needle == "@" {
            looks_like_user_at_host(&live)
        } else {
            live.contains(needle)
        }
    });
    let telling = !live.is_empty()
        && live != address
        && live != program.name
        && !is_unnamed_session(&title)
        && !has_rejected
        && live.to_lowercase() != program.key;
    telling.then_some(live)
}

/// Derive a tab display label matching `herdr-app` `defaults/mods/tabs/main.js` and
/// `contexts/environment/src/tab-label.ts`.
pub fn tab_label(
    tab_name: Option<&str>,
    panes: &[String],
    terminals: &[TabLabelTerminal],
    zoomed: bool,
) -> String {
    let name = tab_name.unwrap_or("");
    let named = !name.is_empty();

    let lead: Option<TabLabelTerminal> = {
        let shown: Vec<TabLabelTerminal> = panes
            .iter()
            .map(|address| {
                terminals
                    .iter()
                    .find(|t| t.address == *address)
                    .cloned()
                    .unwrap_or_else(|| TabLabelTerminal {
                        address: address.clone(),
                        title: String::new(),
                        program: None,
                    })
            })
            .collect();
        shown
            .iter()
            .find(|pane| pane.program.as_ref().is_some_and(|p| p.agent))
            .cloned()
            .or_else(|| shown.into_iter().next())
    };

    let program = lead.as_ref().and_then(|l| l.program.as_ref());
    let base = if named {
        name.to_owned()
    } else {
        program.map_or_else(|| TAB_DEFAULT_LABEL.to_owned(), |p| p.name.clone())
    };

    let mut label = base;
    if let (Some(lead_term), Some(prog)) = (&lead, program)
        && prog.agent
        && (!named || name == prog.name)
        && let Some(live) = telling_agent_title(&lead_term.title, &lead_term.address, prog)
    {
        label = live;
    }

    if zoomed {
        format!("{label}{TAB_ZOOM_SUFFIX}")
    } else {
        label
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn agent_prog(key: &str, name: &str) -> TerminalProgram {
        TerminalProgram {
            key: key.into(),
            name: name.into(),
            agent: true,
        }
    }

    #[test]
    fn strips_spinners_and_derives_tab_labels_matching_herdr_app() {
        assert_eq!(shown_title("⠋ Working on tests"), "Working on tests");
        assert_eq!(shown_title("✳ Fixing bug"), "Fixing bug");
        assert_eq!(shown_title("CC ✻ Building"), "CC Building");
        assert_eq!(shown_title("Running checks ◐"), "Running checks");
        assert_eq!(shown_title("⠋⠙⠹"), "⠋⠙⠹");
        assert_eq!(shown_title("[ ! ] Action Required"), "Action Required");
        assert_eq!(
            shown_title("[ . ] Action Required - Bash"),
            "Action Required - Bash"
        );
        assert_eq!(shown_title("[ ! ] Keep unrelated"), "[ ! ] Keep unrelated");

        let terms = vec![TabLabelTerminal {
            address: "t1".into(),
            title: "✳ [ ! ] Fix layout roundtrip".into(),
            program: Some(agent_prog("claude", "Claude Code")),
        }];
        let panes = vec!["t1".to_owned()];

        // Unnamed tab follows agent's cleaned live title.
        assert_eq!(
            tab_label(None, &panes, &terms, false),
            "Fix layout roundtrip"
        );
        // Named after program still follows agent's live title, plus zoom suffix.
        assert_eq!(
            tab_label(Some("Claude Code"), &panes, &terms, true),
            "Fix layout roundtrip Z"
        );
        // Custom human tab name stays verbatim.
        assert_eq!(tab_label(Some("Release"), &panes, &terms, false), "Release");

        // Path-like or user@host titles fall back to program name.
        let path_terms = vec![TabLabelTerminal {
            address: "t1".into(),
            title: "✳ ~/repos/sigo".into(),
            program: Some(agent_prog("claude", "Claude Code")),
        }];
        assert_eq!(tab_label(None, &panes, &path_terms, false), "Claude Code");

        // Unrecognized terminal falls back to "Terminal".
        assert_eq!(tab_label(None, &[], &[], false), "Terminal");
    }

    #[test]
    fn a_session_claude_code_has_not_named_goes_by_its_first_prompt() {
        let labels = BTreeMap::from([(SIGO_PROMPT_LABEL.to_owned(), "What changed?".to_owned())]);
        assert_eq!(session_title("✳ Claude Code", &labels), "What changed?");
        assert_eq!(session_title("Antigravity", &labels), "What changed?");
        assert_eq!(session_title("agy", &labels), "What changed?");
        assert_eq!(session_title("", &labels), "What changed?");
        assert_eq!(session_title("~/repos/sigo", &labels), "What changed?");
        assert_eq!(
            session_title("jojo@macbook:~/repos", &labels),
            "What changed?"
        );
        assert_eq!(session_title("⠂ Fix login", &labels), "Fix login");
        assert_eq!(
            session_title("✳ Claude Code", &BTreeMap::new()),
            "Claude Code"
        );
    }

    #[test]
    fn rejects_user_at_host_without_rejecting_scoped_package_or_handle_titles() {
        let panes = vec!["t1".to_owned()];
        let user_host = vec![TabLabelTerminal {
            address: "t1".into(),
            title: "jojo@macbook: ~/repos/sigo".into(),
            program: Some(agent_prog("antigravity", "Antigravity")),
        }];
        assert_eq!(tab_label(None, &panes, &user_host, false), "Antigravity");

        let scoped_pkg = vec![TabLabelTerminal {
            address: "t1".into(),
            title: "Fix @sigo/layout build".into(),
            program: Some(agent_prog("antigravity", "Antigravity")),
        }];
        assert_eq!(
            tab_label(None, &panes, &scoped_pkg, false),
            "Fix @sigo/layout build"
        );

        for unnamed in [
            "",
            "Antigravity",
            "Antigravity CLI",
            "⚑ 1 needs you · Antigravity CLI",
            "Antigravity CLI · New Conversation",
            "Antigravity CLI · ⠋",
            "agy",
            "New Conversation",
        ] {
            let terms = vec![TabLabelTerminal {
                address: "t1".into(),
                title: unnamed.into(),
                program: Some(agent_prog("antigravity", "Antigravity")),
            }];
            assert_eq!(tab_label(None, &panes, &terms, false), "Antigravity");
            assert_eq!(
                telling_agent_title(unnamed, "t1", &agent_prog("antigravity", "Antigravity")),
                None
            );
        }
    }

    #[test]
    fn strips_antigravity_attention_and_brand_prefixes_without_corrupting_normal_titles() {
        assert_eq!(
            shown_title("Antigravity CLI · Test question tool multiple choice"),
            "Test question tool multiple choice"
        );
        assert_eq!(
            shown_title("⚑ 1 needs you · Antigravity CLI · Test question tool multiple choice"),
            "Test question tool multiple choice"
        );
        assert_eq!(
            shown_title("⚑ 2 need you · Antigravity CLI · Fix tests"),
            "Fix tests"
        );
        assert_eq!(
            shown_title("⚑ 1 needs you · Antigravity CLI"),
            "Antigravity CLI"
        );
        assert_eq!(shown_title("Antigravity · Fix tests"), "Fix tests");
        assert_eq!(shown_title("Antigravity - Fix tests"), "Fix tests");
        assert_eq!(shown_title("Antigravity | Fix tests"), "Fix tests");
        assert_eq!(shown_title("Antigravity CLI - Fix tests"), "Fix tests");
        assert_eq!(shown_title("Antigravity CLI: Fix tests"), "Fix tests");
        assert_eq!(shown_title("AGY · Fix tests"), "Fix tests");
        assert_eq!(shown_title("agy | Fix tests"), "Fix tests");
        assert_eq!(shown_title("⠋ Antigravity CLI · Fix tests ◐"), "Fix tests");
        assert_eq!(shown_title("Antigravity CLI · ⠋ Fix tests"), "Fix tests");
        assert_eq!(shown_title("Antigravity CLI · ⠋"), "Antigravity CLI");
        assert_eq!(shown_title("Antigravity CLI · "), "Antigravity CLI");
        assert_eq!(
            shown_title("Antigravity CLI · 去掉手机版标题前缀"),
            "去掉手机版标题前缀"
        );

        // Bare names and prose starting with Antigravity stay intact.
        assert_eq!(shown_title("Antigravity"), "Antigravity");
        assert_eq!(shown_title("Antigravity CLI"), "Antigravity CLI");
        assert_eq!(
            shown_title("Antigravity tab title fix"),
            "Antigravity tab title fix"
        );
        assert_eq!(shown_title("Antigravity-ACP fix"), "Antigravity-ACP fix");
        assert_eq!(
            shown_title("Antigravity: fix tab title"),
            "Antigravity: fix tab title"
        );

        let labels = BTreeMap::from([(SIGO_PROMPT_LABEL.to_owned(), "What changed?".to_owned())]);
        assert_eq!(
            session_title("⚑ 1 needs you · Antigravity CLI", &labels),
            "What changed?"
        );
        assert_eq!(
            session_title("Antigravity CLI · New Conversation", &labels),
            "What changed?"
        );
        assert_eq!(
            session_title("Antigravity CLI · Fix login", &labels),
            "Fix login"
        );
    }
}
