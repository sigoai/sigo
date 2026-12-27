//! Reads the simple commands out of a shell command line, so that a rule can look at what runs and
//! not at every word that is written.
//!
//! It is no shell: it expands nothing and errs on the side of finding a command. Text in quotes is
//! one word, and a word that a shell runs again (`sh -c '...'`, `$(...)`) is read as well.

/// Levels of `sh -c` and `$(...)` that are read.
const MAX_DEPTH: usize = 6;

/// Programs that run the text of an argument as a command line.
const RUNS_ITS_WORDS: &[&str] = &[
    "sh", "bash", "zsh", "dash", "ksh", "fish", "eval", "ssh", "su", "watch",
];

/// Programs that run the command named by their arguments.
const RUNS_THE_REST: &[&str] = &[
    "sudo", "doas", "env", "time", "nohup", "nice", "timeout", "command", "builtin", "exec",
    "xargs", "npx", "pnpx", "bunx", "uvx",
];

/// The words of one command, unquoted. The first is the name of the program without its folder.
pub(super) type Words = Vec<String>;

/// Every simple command in `line`.
pub(super) fn commands(line: &str) -> Vec<Words> {
    let mut found = Vec::new();
    read(line, 0, &mut found);
    found
}

fn read(line: &str, depth: usize, found: &mut Vec<Words>) {
    if depth > MAX_DEPTH {
        return;
    }
    let mut inner = Vec::new();
    for words in split(line, &mut inner) {
        let words = without_wrappers(&words);
        let Some(program) = words.first() else {
            continue;
        };
        if RUNS_ITS_WORDS.contains(&program.as_str()) {
            inner.extend(words.iter().skip(1).filter(|it| it.contains(' ')).cloned());
        }
        found.push(words);
    }
    for line in inner {
        read(&line, depth + 1, found);
    }
}

/// Drops assignments and the programs that only run another one, with their options.
fn without_wrappers(words: &Words) -> Words {
    let mut rest = words.as_slice();
    loop {
        rest = rest.trim_start_matches_by(is_assignment);
        let Some((first, others)) = rest.split_first() else {
            return Vec::new();
        };
        let name = first.rsplit('/').next().unwrap_or(first);
        let package_runner = matches!(name, "npm" | "pnpm" | "yarn" | "bun")
            && others
                .first()
                .is_some_and(|it| matches!(it.as_str(), "exec" | "dlx" | "x"));
        if !RUNS_THE_REST.contains(&name) && !package_runner {
            let mut words = rest.to_vec();
            if let Some(program) = words.first_mut() {
                name.clone_into(program);
            }
            return words;
        }
        rest = others
            .get(usize::from(package_runner)..)
            .unwrap_or_default();
        // An option may take a value (`timeout 10`, `sudo -u me`), which no command is named like.
        let mut takes_value = false;
        rest = rest.trim_start_matches_by(|word| {
            let is_value = std::mem::replace(
                &mut takes_value,
                matches!(word, "-u" | "-g" | "-n" | "-I" | "-p"),
            );
            is_value
                || word.starts_with('-')
                || is_assignment(word)
                || word.starts_with(|c: char| c.is_ascii_digit())
        });
    }
}

trait TrimBy {
    fn trim_start_matches_by(&self, drop: impl FnMut(&str) -> bool) -> &Self;
}

impl TrimBy for [String] {
    fn trim_start_matches_by(&self, mut drop: impl FnMut(&str) -> bool) -> &Self {
        let from = self.iter().take_while(|word| drop(word)).count();
        self.get(from..).unwrap_or_default()
    }
}

fn is_assignment(word: &str) -> bool {
    word.split_once('=').is_some_and(|(name, _)| {
        !name.is_empty() && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
    })
}

/// Splits `line` at everything that ends a command. The text of substitutions goes to `inner`, and
/// a `$` stays in the word it stood in, so that a rule sees that the word is not known. Where a
/// redirection goes is no word of the command: `git push origin 2>&1` names no branch.
fn split(line: &str, inner: &mut Vec<String>) -> Vec<Words> {
    let mut commands = Vec::new();
    let mut words: Words = Vec::new();
    let mut word: Option<String> = None;
    let mut redirects = false;
    let mut chars = line.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\\' => match chars.next() {
                Some('\n') | None => {}
                Some(c) => word.get_or_insert_default().push(c),
            },
            '\'' => {
                let word = word.get_or_insert_default();
                word.extend(chars.by_ref().take_while(|c| *c != '\''));
            }
            '"' => {
                let word = word.get_or_insert_default();
                while let Some(c) = chars.next() {
                    match c {
                        '"' => break,
                        '\\' => match chars.next() {
                            Some('\n') | None => {}
                            Some(c) => word.push(c),
                        },
                        '$' if chars.peek() == Some(&'(') => {
                            chars.next();
                            word.push('$');
                            inner.push(until_closed(&mut chars));
                        }
                        '`' => {
                            word.push('$');
                            inner.push(chars.by_ref().take_while(|c| *c != '`').collect());
                        }
                        c => word.push(c),
                    }
                }
            }
            '$' if chars.peek() == Some(&'(') => {
                chars.next();
                word.get_or_insert_default().push('$');
                inner.push(until_closed(&mut chars));
            }
            '`' => {
                word.get_or_insert_default().push('$');
                inner.push(chars.by_ref().take_while(|c| *c != '`').collect());
            }
            ' ' | '\t' | '\r' => end_word(&mut word, &mut words, &mut redirects),
            // `&>` redirects as well, and ends no command.
            '&' if chars.peek() == Some(&'>') => end_word(&mut word, &mut words, &mut redirects),
            '<' | '>' => {
                // The number of a stream, as in `2>`.
                word.take_if(|word| word.chars().all(|c| c.is_ascii_digit()));
                end_word(&mut word, &mut words, &mut redirects);
                while chars
                    .next_if(|c| matches!(c, '<' | '>' | '&' | '|'))
                    .is_some()
                {}
                // `<(...)` runs commands, which are read like any other.
                redirects = chars.peek() != Some(&'(');
            }
            '#' if word.is_none() => while chars.next_if(|c| *c != '\n').is_some() {},
            ';' | '&' | '|' | '\n' | '(' | ')' | '{' | '}' if ends_command(c, word.as_deref()) => {
                end_word(&mut word, &mut words, &mut redirects);
                redirects = false;
                if !words.is_empty() {
                    commands.push(std::mem::take(&mut words));
                }
            }
            c => word.get_or_insert_default().push(c),
        }
    }
    end_word(&mut word, &mut words, &mut redirects);
    if !words.is_empty() {
        commands.push(words);
    }
    commands
}

/// Adds the finished word to the command, unless it says where a redirection goes.
fn end_word(word: &mut Option<String>, words: &mut Words, redirects: &mut bool) {
    if let Some(word) = word.take()
        && !std::mem::take(redirects)
    {
        words.push(word);
    }
}

/// A brace groups commands only when it is a word of its own (`{ ls; }`, not `a.{js,ts}`).
fn ends_command(c: char, word: Option<&str>) -> bool {
    !matches!(c, '{' | '}') || word.is_none()
}

fn until_closed(chars: &mut impl Iterator<Item = char>) -> String {
    let mut open = 1;
    chars
        .take_while(|c| {
            match c {
                '(' => open += 1,
                ')' => open -= 1,
                _ => {}
            }
            open > 0
        })
        .collect()
}
