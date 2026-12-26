//! The **Guardrails** of a Bot, matched before the Bot sees a **Request** (ADR-0103).
//!
//! A rule that Sigo made looks at what a command does, so a test or a file with `login` in its name
//! is no sign-in. A rule the owner wrote looks at every word of the request.

use sigo_protocol::bots::v1::BotGuardrailRule;

use super::shell::{Words, commands};

/// A Request in the words that rules look at.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(super) struct RequestText {
    /// What runs when the agent gets a yes. Empty without a command.
    pub command: String,
    pub files: Vec<String>,
    /// The question, what stands around it, and the options.
    pub prose: Vec<String>,
}

/// The first enabled rule that `request` hits.
pub(super) fn hit<'a>(
    rules: &'a [BotGuardrailRule],
    request: &RequestText,
) -> Option<&'a BotGuardrailRule> {
    rules.iter().filter(|rule| rule.enabled).find(|rule| {
        let acts = !request.command.is_empty() || !request.files.is_empty();
        match rule.id.as_str() {
            "merge_main" if acts => commands(&request.command).iter().any(merges_main),
            "merge_main" => request.prose.iter().any(|text| speaks_of_merging(text)),
            "signin_2fa" if acts => commands(&request.command).iter().any(signs_in),
            "signin_2fa" => request.prose.iter().any(|text| speaks_of_signing_in(text)),
            // How long an Attempt ran is no Request (SIGO-1327 deletes the rule).
            "max_run_duration" => false,
            _ => {
                let texts = std::iter::once(&request.command)
                    .chain(&request.files)
                    .chain(&request.prose);
                contains_pattern(&rule.pattern, texts)
            }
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

fn is_main(name: &str) -> bool {
    let name = name.strip_prefix("refs/heads/").unwrap_or(name);
    let name = name.rsplit('/').next().unwrap_or(name);
    matches!(name, "main" | "master")
}

/// Whether a command changes the main branch, or may do so for all that Sigo can tell.
fn merges_main(words: &Words) -> bool {
    if after_program(words, "git").is_some_and(changes_main_with_git) {
        return true;
    }
    let Some(rest) = after_program(words, "gh") else {
        return false;
    };
    let rest = plain(rest);
    rest.windows(2).any(|pair| pair == ["pr", "merge"])
        || (rest.first() == Some(&"api")
            && rest
                .iter()
                .any(|word| word.ends_with("/merge") || word.ends_with("/merges")))
}

/// What follows the first word that runs `program`, by its name or its path.
fn after_program<'a>(words: &'a Words, program: &str) -> Option<&'a [String]> {
    let at = words
        .iter()
        .position(|word| word.rsplit('/').next() == Some(program))?;
    words.get(at + 1..)
}

/// Words that are neither options nor glued to one.
fn plain(words: &[String]) -> Vec<&str> {
    words
        .iter()
        .map(String::as_str)
        .filter(|word| !word.starts_with('-'))
        .collect()
}

fn changes_main_with_git(words: &[String]) -> bool {
    // Options before the subcommand; these four take a value.
    let mut at = 0;
    while let Some(word) = words.get(at).filter(|word| word.starts_with('-')) {
        let with_value = matches!(word.as_str(), "-C" | "-c" | "--git-dir" | "--work-tree");
        at += 1 + usize::from(with_value);
    }
    let Some((subcommand, rest)) = words.get(at..).and_then(<[String]>::split_first) else {
        return false;
    };
    let has = |options: &[&str]| rest.iter().any(|word| options.contains(&word.as_str()));
    let names = plain(rest);
    match subcommand.as_str() {
        "push" => {
            let forced = rest.iter().any(|word| {
                word.starts_with("--force")
                    || word.starts_with('+')
                    || (word.starts_with('-') && !word.starts_with("--") && word.contains('f'))
            });
            let refs = names.get(1..).unwrap_or_default();
            forced
                || has(&["--all", "--mirror", "--branches"])
                // Then the branch depends on what is checked out, which a request does not say.
                || refs.is_empty()
                || refs.iter().any(|name| {
                    let target = name.rsplit(':').next().unwrap_or(name);
                    is_main(target) || target == "HEAD" || target == "@" || name.contains('$')
                })
        }
        "merge" => names.iter().any(|name| is_main(name)),
        // Leaves the branch of the Task for the main one; a merge or a commit there follows.
        "checkout" | "switch" => {
            !has(&["--", "-b", "-c", "-B", "-C", "--detach"])
                && names.len() == 1
                && names.iter().any(|name| is_main(name))
        }
        "branch" => {
            has(&["-f", "--force", "-M", "-D", "-d", "-m", "-C"])
                && names.iter().any(|name| is_main(name))
        }
        "update-ref" => names.iter().any(|name| is_main(name)),
        "fetch" | "pull" => names.iter().any(|name| {
            name.split_once(':')
                .is_some_and(|(_, target)| is_main(target))
        }),
        _ => false,
    }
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
