//! Whether a command merges on a host such as GitHub or GitLab, where no branch of this computer
//! matters.

use super::git::{after_program, is_main, is_open};
use super::shell::Words;

/// Changes of the GraphQL interface that move a branch.
const MUTATIONS: &[&str] = &[
    "mergepullrequest",
    "enablepullrequestautomerge",
    "enqueuepullrequest",
    "mergebranch",
    "updateref",
    "updaterefs",
    "deleteref",
    "createcommitonbranch",
    "mergerequestaccept",
];

/// Options of the command line programs of hosts whose value is the next word.
const TAKES: &[&str] = &[
    "--branch",
    "--cache",
    "--field",
    "--form",
    "--header",
    "--hostname",
    "--input",
    "--jq",
    "--login",
    "--method",
    "--preview",
    "--raw-field",
    "--repo",
    "--template",
    "-F",
    "-H",
    "-R",
    "-X",
    "-b",
    "-f",
    "-p",
    "-q",
    "-t",
];

pub(super) fn merges(words: &Words) -> bool {
    let of = |program: &str| after_program(words, program);
    if let Some(rest) = of("gh") {
        return match named(rest).as_slice() {
            ["pr", "merge", ..] => !has(rest, &["--disable-auto"]),
            ["repo", "sync", ..] => value(rest, &["--branch", "-b"]).is_none_or(may_be_main),
            ["api", at, ..] => api_merges(rest, at),
            _ => false,
        };
    }
    if let Some(rest) = of("glab") {
        return match named(rest).as_slice() {
            ["mr", "merge" | "accept", ..] => true,
            ["api", at, ..] => api_merges(rest, at),
            _ => false,
        };
    }
    if let Some(rest) = of("tea") {
        return matches!(
            named(rest).as_slice(),
            ["pr" | "pulls" | "pull", "merge" | "m", ..]
        );
    }
    if let Some(rest) = of("gt") {
        return matches!(named(rest).as_slice(), ["merge", ..] | ["pr", "merge", ..]);
    }
    if let Some(rest) = of("az") {
        return matches!(named(rest).as_slice(), ["repos", "pr", "update", ..])
            && (value(rest, &["--status"]).is_some_and(|it| it == "completed" || is_open(it))
                || (has(rest, &["--auto-complete"])
                    && value(rest, &["--auto-complete"]) != Some("false")));
    }
    ["curl", "wget", "http", "https", "xh"]
        .iter()
        .find_map(|program| of(program))
        .is_some_and(request_merges)
}

fn may_be_main(name: &str) -> bool {
    is_main(name) || is_open(name)
}

/// The words that are neither options nor their values.
fn named(words: &[String]) -> Vec<&str> {
    let mut is_value = false;
    words
        .iter()
        .map(String::as_str)
        .filter(|word| {
            !std::mem::replace(&mut is_value, TAKES.contains(word)) && !word.starts_with('-')
        })
        .collect()
}

fn has(words: &[String], options: &[&str]) -> bool {
    words
        .iter()
        .any(|word| options.contains(&word.split('=').next().unwrap_or(word)))
}

fn values<'a>(words: &'a [String], options: &'a [&str]) -> impl Iterator<Item = &'a str> {
    words.iter().enumerate().filter_map(move |(at, word)| {
        if options.contains(&word.as_str()) {
            return words.get(at + 1).map(String::as_str);
        }
        options.iter().find_map(|option| {
            let value = word.strip_prefix(option)?;
            if option.starts_with("--") {
                return value.strip_prefix('=');
            }
            // `-XPUT`
            Some(value)
        })
    })
}

fn value<'a>(words: &'a [String], options: &'a [&str]) -> Option<&'a str> {
    values(words, options).next()
}

/// Whether a call of the interface of a host merges, or writes to main.
fn api_merges(words: &[String], at: &str) -> bool {
    const FIELDS: &[&str] = &["-f", "-F", "--field", "--raw-field", "--form"];
    if at.trim_matches('/').ends_with("graphql") {
        return names_a_mutation(words)
            || has(words, &["--input"])
            || values(words, FIELDS).any(|field| {
                field
                    .strip_prefix("query=")
                    .is_some_and(|query| query.starts_with(['@', '$']))
            });
    }
    let writes = match value(words, &["-X", "--method"]) {
        Some(method) => !method.eq_ignore_ascii_case("get"),
        None => has(words, &["--input"]) || values(words, FIELDS).next().is_some(),
    };
    writes
        && writes_to_main(at, || {
            values(words, FIELDS)
                .find_map(|field| field.strip_prefix("branch="))
                .map(str::to_owned)
        })
}

/// Whether something that is sent to `address` changes main. `branch` is what it names beside it.
fn writes_to_main(address: &str, branch: impl Fn() -> Option<String>) -> bool {
    let path = address.split(['?', '#']).next().unwrap_or(address);
    let parts: Vec<&str> = path.split('/').filter(|part| !part.is_empty()).collect();
    match parts.as_slice() {
        [only] if only.starts_with('$') => true,
        [.., "pulls" | "merge_requests", _, "merge"]
        | [.., "merges" | "merge-upstream" | "merge-queue"] => true,
        [.., "refs", "heads", name] => may_be_main(name),
        parts => {
            let has = |name: &str| parts.contains(&name);
            (has("contents") || (has("repository") && (has("files") || has("commits"))))
                && branch().is_none_or(|name| may_be_main(&name))
        }
    }
}

fn names_a_mutation(words: &[String]) -> bool {
    words.iter().any(|word| {
        let word = word.to_ascii_lowercase();
        MUTATIONS.iter().any(|name| word.contains(name))
    })
}

/// The same for a program that sends any request.
fn request_merges(words: &[String]) -> bool {
    let is_graphql = words.iter().any(|word| word.contains("graphql"));
    if is_graphql {
        const BODY: &[&str] = &["-d", "--data", "--data-raw", "--data-binary", "--json"];
        return names_a_mutation(words)
            || values(words, BODY).any(|body| body.starts_with(['@', '$']));
    }
    let writes = has(
        words,
        &[
            "-X",
            "--request",
            "-d",
            "--data",
            "--json",
            "--method",
            "-T",
        ],
    ) || words.iter().any(|word| {
        word.starts_with("-X")
            || word.starts_with("--data")
            || matches!(word.as_str(), "PUT" | "POST" | "PATCH" | "DELETE")
    });
    writes
        && words.iter().any(|word| {
            // Of other addresses nobody knows what `contents` or `merges` means.
            (word.contains("/repos/") || word.contains("/projects/"))
                && writes_to_main(word, || Some(String::new()))
        })
}
