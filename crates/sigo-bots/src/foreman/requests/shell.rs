//! Reads the simple commands out of a shell command line, so that a rule can look at what runs and
//! not at every word that is written.
//!
//! It is no shell: it expands nothing and errs on the side of finding a command. Text in quotes is
//! one word, and a word that a shell runs again (`sh -c '...'`, `$(...)`) is read as well.

use super::wrappers::unwrap;

/// Levels of `sh -c`, `$(...)` and programs that run others that are read.
const MAX_DEPTH: usize = 8;

/// The words of one command, unquoted. The first is the name of the program without its folder.
pub(super) type Words = Vec<String>;

/// One command of a line.
#[derive(Debug, Clone, Default)]
pub(super) struct Command {
    pub words: Words,
    /// It runs only when every command before it in its list succeeded (`a && b`).
    pub after_success: bool,
    /// It does not run in the directory of the shell, but on another machine or with another
    /// repository.
    pub elsewhere: bool,
    /// Something in it was nested too deep to be read.
    pub unread: bool,
    /// What it runs itself, or what was run to write its words.
    pub inner: Vec<Self>,
}

/// Every command in `line`, in their order.
pub(super) fn commands(line: &str) -> Vec<Command> {
    read(line, 0)
}

pub(super) fn read(line: &str, depth: usize) -> Vec<Command> {
    if depth > MAX_DEPTH {
        return vec![unread()];
    }
    split(line)
        .into_iter()
        .map(|raw| {
            let mut command = unwrap(&raw.words, depth);
            let substituted = raw.inner.iter().flat_map(|line| read(line, depth + 1));
            command.inner.splice(0..0, substituted);
            command.after_success = raw.after_success;
            command
        })
        .collect()
}

pub(super) fn unread() -> Command {
    Command {
        unread: true,
        ..Command::default()
    }
}

pub(super) fn is_too_deep(depth: usize) -> bool {
    depth > MAX_DEPTH
}

/// One command as it is written, with the text of its substitutions.
#[derive(Default)]
struct Raw {
    words: Words,
    after_success: bool,
    inner: Vec<String>,
}

/// Collects the commands of a line and how they are joined.
struct Lines {
    done: Vec<Raw>,
    now: Raw,
    word: Option<String>,
    /// The next word says where a redirection goes.
    redirects: bool,
    /// Only `&&` joined the commands of this list so far.
    is_chain: bool,
}

impl Lines {
    /// Adds the finished word to the command, unless it says where a redirection goes.
    fn end_word(&mut self) {
        if let Some(word) = self.word.take()
            && !std::mem::take(&mut self.redirects)
        {
            self.now.words.push(word);
        }
    }

    /// Ends the command. Says whether there was one.
    fn end_command(&mut self) -> bool {
        self.end_word();
        self.redirects = false;
        let is_one = !self.now.words.is_empty() || !self.now.inner.is_empty();
        if is_one {
            // `! a && b` runs `b` when `a` failed.
            self.is_chain &= self.now.words.first().is_none_or(|word| word != "!");
            self.done.push(std::mem::take(&mut self.now));
        }
        is_one
    }

    fn push(&mut self, c: char) {
        self.word.get_or_insert_default().push(c);
    }

    fn substitute(&mut self, line: String) {
        self.push('$');
        self.now.inner.push(line);
    }
}

/// Splits `line` at everything that ends a command. A substitution leaves a `$` in the word it stood in,
/// so that a rule sees that the word is not known. Where a redirection goes is no word of the command:
/// `git push origin 2>&1` names no branch.
fn split(line: &str) -> Vec<Raw> {
    let mut lines = Lines {
        done: Vec::new(),
        now: Raw::default(),
        word: None,
        redirects: false,
        is_chain: true,
    };
    let mut chars = line.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\\' => match chars.next() {
                Some('\n') | None => {}
                Some(c) => lines.push(c),
            },
            '\'' => {
                let word = lines.word.get_or_insert_default();
                word.extend(chars.by_ref().take_while(|c| *c != '\''));
            }
            '"' => {
                lines.word.get_or_insert_default();
                while let Some(c) = chars.next() {
                    match c {
                        '"' => break,
                        '\\' => match chars.next() {
                            Some('\n') | None => {}
                            Some(c) => lines.push(c),
                        },
                        '$' if chars.next_if_eq(&'(').is_some() => {
                            lines.substitute(until_closed(&mut chars));
                        }
                        '`' => {
                            lines.substitute(chars.by_ref().take_while(|c| *c != '`').collect());
                        }
                        c => lines.push(c),
                    }
                }
            }
            '$' if chars.next_if_eq(&'(').is_some() => lines.substitute(until_closed(&mut chars)),
            '`' => lines.substitute(chars.by_ref().take_while(|c| *c != '`').collect()),
            ' ' | '\t' | '\r' => lines.end_word(),
            // `&>` redirects as well, and ends no command.
            '&' if chars.peek() == Some(&'>') => lines.end_word(),
            '<' | '>' => {
                // The number of a stream, as in `2>`.
                lines
                    .word
                    .take_if(|word| word.chars().all(|c| c.is_ascii_digit()));
                lines.end_word();
                while chars
                    .next_if(|c| matches!(c, '<' | '>' | '&' | '|'))
                    .is_some()
                {}
                // `<(...)` runs commands, which are read like any other.
                lines.redirects = chars.peek() != Some(&'(');
            }
            '#' if lines.word.is_none() => while chars.next_if(|c| *c != '\n').is_some() {},
            '&' if chars.next_if_eq(&'&').is_some() => {
                lines.end_command();
                lines.now.after_success = lines.is_chain;
            }
            '&' | '|' => {
                chars.next_if(|c| matches!(c, '&' | '|'));
                lines.end_command();
                lines.is_chain = false;
                lines.now.after_success = false;
            }
            ';' | '\n' => {
                // A line can end after `&&`.
                if lines.end_command() {
                    lines.is_chain = true;
                }
            }
            '(' => {
                lines.end_command();
            }
            ')' => {
                lines.end_command();
                // What a subshell did to its own directory is over.
                lines.is_chain = false;
                lines.now.after_success = false;
            }
            // A brace groups commands only when it is a word of its own (`{ ls; }`, not `a.{js,ts}`).
            '{' if lines.word.is_none() && chars.peek().is_none_or(|next| next.is_whitespace()) => {
                lines.end_command();
            }
            '}' if lines.word.is_none() => {
                lines.end_command();
                lines.is_chain = false;
                lines.now.after_success = false;
            }
            c => lines.push(c),
        }
    }
    lines.end_command();
    lines.done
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
