//! The **Guardrails** of a Bot, matched before the Bot sees a **Request** (ADR-0103).
//!
//! A rule that Sigo made looks at what a command does, so a test or a file with `login` in its name
//! is no sign-in. A rule the owner wrote looks at every word of the request.

use std::path::Path;

use self::git::changes_main;
use self::shell::{Command, Words, commands};
mod git;
mod hosts;
mod shell;
mod wrappers;

use serde::{Deserialize, Serialize};
use sigo_types::id::GuardrailRuleId;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GuardrailRule {
    pub id: GuardrailRuleId,
    pub label: String,
    pub description: String,
    pub enabled: bool,
    pub non_delegable: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pattern: Option<String>,
}

/// A Request in the words that rules look at.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct RequestText {
    /// What runs when the agent gets a yes. Empty without a command.
    pub command: String,
    pub files: Vec<String>,
    /// The question, what stands around it, and the options.
    pub prose: Vec<String>,
    /// It asks to use a tool, which it names somewhere in `prose`.
    pub for_tool: bool,
}

/// The first enabled rule that `request` hits. `directory` is where the agent works. What cannot be known
/// is a hit, so that the owner decides.
pub(crate) fn hit<'a>(
    rules: &'a [GuardrailRule],
    request: &RequestText,
    directory: Option<&Path>,
) -> Option<&'a GuardrailRule> {
    let acts = !request.command.is_empty() || !request.files.is_empty();
    let commands = commands(&request.command);
    let names_tool = |is_meant: fn(&[String]) -> bool| {
        request.for_tool
            && request
                .prose
                .iter()
                .any(|text| tool_names(text).any(|words| is_meant(&words)))
    };
    rules
        .iter()
        .filter(|rule| rule.enabled)
        .find(|rule| match rule.id.as_str() {
            "merge_main" if acts => changes_main(&commands, directory),
            "merge_main" => {
                names_tool(tool_merges) || request.prose.iter().any(|text| speaks_of_merging(text))
            }
            "signin_2fa" if acts => any_signs_in(&commands),
            "signin_2fa" => {
                names_tool(tool_signs_in)
                    || request.prose.iter().any(|text| speaks_of_signing_in(text))
            }
            _ => {
                let texts = std::iter::once(&request.command)
                    .chain(&request.files)
                    .chain(&request.prose);
                contains_pattern(rule.pattern.as_deref().unwrap_or_default(), texts)
            }
        })
}

/// `|` separates alternatives, and case does not count.
fn contains_pattern<'a>(pattern: &str, texts: impl Iterator<Item = &'a String>) -> bool {
    let wanted: Vec<String> = pattern
        .split('|')
        .map(|part| part.trim().to_lowercase())
        .filter(|part| !part.is_empty())
        .collect();
    texts
        .map(|text| text.to_lowercase())
        .any(|text| wanted.iter().any(|part| text.contains(part)))
}

/// Whether what `commands` run signs in somewhere.
fn any_signs_in(commands: &[Command]) -> bool {
    commands
        .iter()
        .any(|command| command.unread || signs_in(&command.words) || any_signs_in(&command.inner))
}

/// The words of the names in `text` that programs give to their tools: `merge_pull_request`,
/// `mcp__github__mergePullRequest`. One word alone is a name only where a tool stands:
/// `mcp__asana__authenticate`, `authenticate(...)`.
fn tool_names(text: &str) -> impl Iterator<Item = Vec<String>> {
    text.split_inclusive(|c: char| !c.is_ascii_alphanumeric() && c != '_' && c != '-')
        .filter_map(|part| {
            let is_called = part.ends_with('(');
            let whole = part.trim_end_matches(|c: char| !c.is_ascii_alphanumeric());
            let name = whole.rsplit("__").next()?;
            let words = words_of(name);
            (words.len() > 1 || is_called || name.len() < whole.len()).then_some(words)
        })
}

/// `mergePull_request` in three words of lower case.
fn words_of(name: &str) -> Vec<String> {
    let mut words = vec![String::new()];
    let mut was_lower = false;
    for c in name.chars() {
        let is_mark = matches!(c, '_' | '-');
        if is_mark || (was_lower && c.is_ascii_uppercase()) {
            words.push(String::new());
        }
        was_lower = c.is_ascii_lowercase();
        if let Some(word) = words.last_mut().filter(|_| !is_mark) {
            word.push(c.to_ascii_lowercase());
        }
    }
    words.retain(|word| !word.is_empty());
    words
}

/// What the first word of a tool says when it only reads or prepares something.
const ONLY_READS: &[&str] = &[
    "can", "check", "compare", "describe", "fetch", "find", "get", "has", "is", "list", "preview",
    "query", "read", "search", "show", "view",
];

fn has_word(words: &[String], wanted: &[&str]) -> bool {
    words.iter().any(|word| wanted.contains(&word.as_str()))
}

fn is_reading(words: &[String]) -> bool {
    words
        .first()
        .is_some_and(|word| ONLY_READS.contains(&word.as_str()))
}

fn tool_merges(words: &[String]) -> bool {
    let ends_with = |wanted: &[&str]| {
        let ends = [words.first(), words.last()];
        ends.into_iter()
            .flatten()
            .any(|word| wanted.contains(&word.as_str()))
    };
    if is_reading(words) {
        return false;
    }
    let request = has_word(words, &["pull", "pr", "mr", "request", "requests"]);
    let merges = ends_with(&["merge", "automerge"])
        && (request
            || has_word(
                words,
                &["branch", "branches", "main", "master", "auto", "upstream"],
            ));
    merges
        || (request && ends_with(&["accept", "enqueue"]))
        || (request && has_word(words, &["automerge"]))
        || (ends_with(&["push"])
            && has_word(
                words,
                &[
                    "branch", "commit", "commits", "file", "files", "git", "main",
                ],
            ))
        || (has_word(words, &["create", "update", "delete", "commit"])
            && has_word(words, &["ref", "file", "files"])
            && has_word(words, &["ref", "or", "commit", "delete"]))
}

fn tool_signs_in(words: &[String]) -> bool {
    !is_reading(words)
        && (has_word(words, &["authenticate", "login", "signin"])
            || words.windows(2).any(
                |pair| matches!(pair, [a, b] if matches!(a.as_str(), "sign" | "log") && b == "in"),
            ))
}

/// Programs whose arguments are text, names or files, so `login` there is no action.
const TAKES_NAMES: &[&str] = &[
    "ack", "ag", "awk", "basename", "bat", "cat", "cd", "chmod", "code", "cp", "cypress", "diff",
    "dirname", "echo", "egrep", "fd", "fgrep", "file", "find", "git", "grep", "head", "jest", "jq",
    "less", "ln", "ls", "mkdir", "mocha", "more", "mv", "open", "printf", "pytest", "rg", "rm",
    "rmdir", "rspec", "sed", "sort", "stat", "tail", "tee", "test", "touch", "tree", "vim",
    "vitest", "wc", "which",
];

/// What may stand between a program and its sign-in command, as in `aws sso login`.
const BEFORE_SIGN_IN: &[&str] = &[
    "account",
    "accounts",
    "application-default",
    "auth",
    "cloud",
    "ecr",
    "identity",
    "profile",
    "registry",
    "session",
    "sso",
    "user",
];

fn is_sign_in(word: &str) -> bool {
    let word = word.split(':').next().unwrap_or(word);
    matches!(
        word.to_ascii_lowercase().as_str(),
        "login" | "log-in" | "logon" | "signin" | "sign-in" | "authenticate" | "adduser"
    )
}

/// Whether a command signs in somewhere: `docker login`, `gh auth login`, `aws sso login`.
fn signs_in(words: &Words) -> bool {
    let Some((program, rest)) = words.split_first() else {
        return false;
    };
    if matches!(program.as_str(), "login" | "kinit") {
        return true;
    }
    if TAKES_NAMES.contains(&program.as_str()) {
        return false;
    }
    let runs_scripts = matches!(program.as_str(), "npm" | "pnpm" | "yarn" | "bun");
    let mut option: Option<&str> = None;
    let mut before = "";
    for word in rest {
        let previous = std::mem::replace(&mut before, word);
        if word.starts_with('-') {
            option = (!word.contains('=')).then_some(word);
            continue;
        }
        let names_something = option.take().map(|option| NAMES_NEXT.contains(&option));
        if is_sign_in(word) && names_something != Some(true) {
            return true;
        }
        if word == "refresh" && previous == "auth" {
            return true;
        }
        let leads_there = names_something.is_some()
            || BEFORE_SIGN_IN.contains(&word.as_str())
            || (runs_scripts && word == "run");
        if !leads_there {
            return false;
        }
    }
    false
}

/// Options whose value is a name: `pnpm --filter login test`.
const NAMES_NEXT: &[&str] = &[
    "--filter",
    "--grep",
    "--name",
    "--namespace",
    "--package",
    "--project",
    "--workspace",
    "-F",
    "-g",
    "-k",
    "-n",
    "-p",
    "-t",
    "-w",
];

/// Lower case, with one space between words and none of the marks that agents put around names.
fn plain_text(text: &str) -> String {
    let text: String = text
        .to_lowercase()
        .chars()
        .map(|c| match c {
            '\u{2018}' | '\u{2019}' => '\'',
            '`' | '"' | '*' | '\u{201c}' | '\u{201d}' => ' ',
            c => c,
        })
        .collect();
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Whether `text` has `phrase` with no letter, digit or name character right beside it.
fn has_phrase(text: &str, phrase: &str) -> bool {
    let joins = |c: char| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '/');
    text.match_indices(phrase).any(|(at, _)| {
        let after = &text[at + phrase.len()..];
        // `main.rs` is a file, `main.` ends a sentence.
        let file = after
            .strip_prefix('.')
            .is_some_and(|rest| rest.starts_with(|c: char| c.is_ascii_alphanumeric()));
        !text[..at].ends_with(joins) && !after.starts_with(joins) && !file
    })
}

fn has_any(text: &str, phrases: &[&str]) -> bool {
    phrases.iter().any(|phrase| has_phrase(text, phrase))
}

/// What agents write in Chinese, where words have no space between them.
const MERGES_ZH: &[&str] = &["合并", "合入", "推送", "推到", "强推"];
const SIGNS_IN_ZH: &[&str] = &[
    "请登录",
    "请先登录",
    "需要登录",
    "登录到",
    "输入验证码",
    "短信验证码",
    "输入密码",
    "一次性密码",
    "两步验证",
    "双重认证",
];

fn speaks_of_merging(text: &str) -> bool {
    plain_text(text)
        .split(['\n', '.', '?', '!', ';'])
        .any(|sentence| {
            let main = ["main", "master"].iter().any(|name| {
                has_phrase(sentence, name) || has_phrase(sentence, &format!("origin/{name}"))
            });
            let moves = has_any(
                sentence,
                &[
                    "merge", "merging", "push", "pushing", "land", "squash", "commit",
                ],
            ) || MERGES_ZH.iter().any(|word| sentence.contains(word));
            let into = has_any(sentence, &["to", "into", "onto", "on", "in", "git"])
                || !sentence.is_ascii();
            let request = has_any(sentence, &["pull request", "pr", "merge request"]);
            (main && moves && into)
                || (request && has_any(sentence, &["merge", "merging", "squash"]))
                || has_any(sentence, &["force push", "force-push", "push --force"])
        })
}

fn speaks_of_signing_in(text: &str) -> bool {
    let text = plain_text(text);
    has_any(
        &text,
        &[
            "verification code",
            "one-time code",
            "one time code",
            "one-time password",
            "authentication code",
            "authenticator app",
            "device code",
            "2fa code",
            "mfa code",
            "otp code",
            "passcode",
            "enter your password",
            "enter the password",
            "enter your passphrase",
            "your password",
            "sign in to",
            "sign in with",
            "sign into",
            "log in to",
            "log in with",
            "log into",
            "please sign in",
            "please log in",
            "need to sign in",
            "need to log in",
            "needs you to sign in",
            "needs you to log in",
            "requires you to sign in",
            "requires you to log in",
            "not logged in",
            "not signed in",
            "requires authentication",
        ],
    ) || SIGNS_IN_ZH.iter().any(|phrase| text.contains(phrase))
}
