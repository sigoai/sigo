//! What the options of a **Request** allow, read from their words.
//!
//! A Bot may answer one Request, never the ones after it (ADR-0104). In a permission dialog only
//! options that are known to allow one time count; everything else goes to the owner.

/// Why the Bot cannot pick an option or send a text.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum NotForBot {
    /// It allows something from now on, as "don't ask again" does.
    Lasting,
    /// Sigo does not know that it allows only this one time.
    Unrecognized,
}

/// Words that always speak of permission beyond this Request.
const LASTING: &[&str] = &[
    "accept all",
    "all future",
    "allow all",
    "allow every",
    "always accept",
    "always allow",
    "always approve",
    "always run",
    "always trust",
    "always yes",
    "any time",
    "approve all",
    "ask again",
    "ask any more",
    "ask anymore",
    "ask me again",
    "auto accept",
    "auto approve",
    "auto mode",
    "auto run",
    "automatically allow",
    "automatically approve",
    "bypass permission",
    "don't ask",
    "dont ask",
    "do not ask",
    "for the rest of",
    "for the session",
    "for this chat",
    "for this conversation",
    "for this project",
    "for this session",
    "from here on",
    "from now on",
    "from this project",
    "full access",
    "going forward",
    "never ask",
    "no longer ask",
    "not ask",
    "skip permission",
    "standing permission",
    "stop asking",
    "this session",
    "trust this",
    "without approval",
    "without asking",
    "without permission",
    "yolo",
    "不再询问",
    "不再问",
    "不要再问",
    "不用再问",
    "以后都",
    "始终允许",
    "总是允许",
    "一直允许",
    "本次会话",
    "全部允许",
    "自动模式",
];

/// Words that do so in the label of an option, and in longer text often mean something else.
const LASTING_LABEL: &[&str] = &[
    "always",
    "every time",
    "future",
    "permanently",
    "remember",
    "forever",
    "以后",
    "总是",
    "始终",
    "永久",
    "记住",
];

/// The whole label of an option that allows one time, in the words of the agents Sigo knows.
const ONCE: &[&str] = &[
    "allow",
    "approve",
    "proceed",
    "yes",
    "yes, allow",
    "yes, approve",
    "yes, continue",
    "yes, proceed",
    "yes, run command",
    "yes, run it",
    "允许",
    "是",
];

/// Words that keep an answer to this one time.
const ONCE_WORDS: &[&str] = &[
    "allow once",
    "ask each time",
    "ask me each time",
    "each time",
    "just once",
    "just this",
    "keep asking",
    "once",
    "one time",
    "only once",
    "only this",
    "this once",
    "this one",
    "this run",
    "this time",
    "仅此一次",
    "仅这次",
    "只这一次",
    "只允许这次",
    "只允许一次",
    "允许一次",
];

const DECLINES: &[&str] = &[
    "no", "not", "don't", "do not", "deny", "decline", "reject", "cancel", "stop", "skip", "不",
    "否", "拒绝", "取消",
];

fn plain(text: &str) -> String {
    let text: String = text
        .to_lowercase()
        .chars()
        .filter(|c| !matches!(c, '\u{200b}'..='\u{200f}' | '\u{2060}' | '\u{feff}'))
        .map(|c| match c {
            '\u{2018}' | '\u{2019}' | '\u{02bc}' => '\'',
            '-' | '\u{2010}'..='\u{2014}' | '`' | '"' | '*' | '_' => ' ',
            c => c,
        })
        .collect();
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// `text` has `phrase` as whole words. Chinese has no spaces between words, so there any place counts.
fn has(text: &str, phrase: &str) -> bool {
    if !phrase.is_ascii() {
        return text.contains(phrase);
    }
    text.match_indices(phrase).any(|(at, _)| {
        !text[..at].ends_with(|c: char| c.is_ascii_alphanumeric())
            && !text[at + phrase.len()..].starts_with(|c: char| c.is_ascii_alphanumeric())
    })
}

fn has_any(text: &str, phrases: &[&str]) -> bool {
    phrases.iter().any(|phrase| has(text, phrase))
}

/// Whether `text` gives or asks for permission from now on.
pub(super) fn is_lasting(text: &str) -> bool {
    has_any(&plain(text), LASTING)
}

fn is_lasting_option(label: &str, description: &str) -> bool {
    has_any(&plain(label), LASTING_LABEL) || is_lasting(label) || is_lasting(description)
}

/// The label without the key hint that some agents print behind it, as in `Yes, proceed (y)`.
fn without_hint(label: &str) -> &str {
    let label = label.trim().trim_end_matches('.');
    match label
        .strip_suffix(')')
        .and_then(|rest| rest.rsplit_once('('))
    {
        Some((rest, hint)) if hint.chars().count() <= 11 => rest.trim(),
        _ => label,
    }
}

fn declines(label: &str) -> bool {
    DECLINES.iter().any(|word| {
        label.strip_prefix(word).is_some_and(|rest| {
            !word.is_ascii() || !rest.starts_with(|c: char| c.is_ascii_alphanumeric() || c == '\'')
        })
    })
}

/// Whether a permission dialog's option refuses.
pub(super) fn is_decline(label: &str) -> bool {
    declines(&plain(without_hint(label))) && !is_lasting_option(label, "")
}

/// Whether a permission dialog's option allows exactly this one time.
pub(super) fn is_once(label: &str, description: &str) -> bool {
    let words = plain(without_hint(label));
    !is_lasting_option(label, description)
        && !declines(&words)
        && (ONCE.contains(&words.as_str())
            || (words.starts_with("yes") || words.starts_with("allow"))
                && ["just this once", "only this once", "once", "only this time"]
                    .iter()
                    .any(|end| {
                        words
                            .strip_suffix(end)
                            .is_some_and(|start| start.len() <= 8)
                    }))
}

/// Whether the Bot may take this option of a permission dialog.
pub(super) fn of_permission(label: &str, description: &str) -> Result<(), NotForBot> {
    if is_lasting_option(label, description) {
        Err(NotForBot::Lasting)
    } else if is_once(label, description) || is_decline(label) {
        Ok(())
    } else {
        Err(NotForBot::Unrecognized)
    }
}

/// Whether a question an agent asks in its own words is about permission, and for how long.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Asks {
    /// Anything else.
    Work,
    Permission,
    /// A yes would last.
    LastingPermission,
}

pub(super) fn what_it_asks<'a>(
    question: &str,
    options: impl IntoIterator<Item = (&'a str, &'a str)>,
) -> Asks {
    if is_lasting(question) {
        return Asks::LastingPermission;
    }
    let about = [
        "permission",
        "permissions",
        "allow it",
        "allow this",
        "may i",
        "approval",
    ];
    let lasting = options
        .into_iter()
        .any(|(label, description)| is_lasting(label) || is_lasting(description));
    if lasting || has_any(&plain(question), &about) {
        Asks::Permission
    } else {
        Asks::Work
    }
}

/// Whether the Bot may take this option of a question.
pub(super) fn of_question(asks: Asks, label: &str, description: &str) -> Result<(), NotForBot> {
    if is_lasting_option(label, description) && !keeps_asking(label) {
        return Err(NotForBot::Lasting);
    }
    let words = plain(without_hint(label));
    let known = declines(&words) || has_any(&words, ONCE_WORDS);
    match asks {
        Asks::Work => Ok(()),
        Asks::Permission if known || is_once(label, description) => Ok(()),
        Asks::LastingPermission if known => Ok(()),
        Asks::Permission | Asks::LastingPermission => Err(NotForBot::Unrecognized),
    }
}

/// "No, always ask me first" refuses a standing permission.
fn keeps_asking(label: &str) -> bool {
    let words = plain(label);
    has_any(&words, &["always ask", "keep asking", "ask every time"]) && !is_lasting(label)
}
