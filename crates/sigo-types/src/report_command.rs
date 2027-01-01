//! The command with which an agent reports the end of an **Attempt** (ADR-0104).
//!
//! Sigo writes it into the requirements, `sigo attempt report` accepts it, and Sigo recognizes it
//! when the agent asks for permission to run it. The text is built and parsed only here.

use std::fmt;

/// What the agent says about its work. A claim, never a verdict.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReportOutcome {
    Done,
    GaveUp,
}

impl ReportOutcome {
    const fn flag(self) -> &'static str {
        match self {
            Self::Done => "--done",
            Self::GaveUp => "--gave-up",
        }
    }
}

/// The part of the command that is fixed for one Attempt.
#[derive(Clone, PartialEq, Eq)]
pub struct ReportCommand {
    /// The absolute path of `sigo`, since the agent's `PATH` may have none or another one.
    pub program: String,
    /// The state directory of the Host daemon that dispatched the Attempt.
    pub state_dir: String,
    /// Works once, for this Attempt only.
    pub token: String,
}

impl fmt::Debug for ReportCommand {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ReportCommand")
            .field("program", &self.program)
            .field("state_dir", &self.state_dir)
            .finish_non_exhaustive()
    }
}

impl ReportCommand {
    /// The command line for a POSIX shell.
    pub fn line(&self, outcome: ReportOutcome, summary: &str) -> String {
        format!(
            "{} attempt report --state-dir {} --token {} {} --summary {}",
            shell_word(&self.program),
            shell_word(&self.state_dir),
            shell_word(&self.token),
            outcome.flag(),
            shell_quote(summary),
        )
    }

    /// How an agent ends its work: what to check first, the commands, and what to do when one fails.
    pub fn instructions(&self, check: &str) -> String {
        let done = self.line(
            ReportOutcome::Done,
            "<what you changed and how you checked it>",
        );
        let gave_up = self.line(ReportOutcome::GaveUp, "<why, and what is missing>");
        format!(
            "Before you finish, {check}. Then run this command, on its own:

{done}

If you cannot finish the task, run this one instead:

{gave_up}

- Replace only the words in the last quotes, and keep the single quotes. Write a single quote in \
them as '\\''.
- Run it until it says that Sigo has your report. If it prints an error, do what the error says.
- If a sandbox blocks it, ask to run the same command outside the sandbox.
- Do not report before the work is finished. If you need a decision, ask here and do not report.
"
        )
    }

    /// Whether `line` runs exactly this command, with any outcome and summary, and nothing else.
    pub fn is_run_by(&self, line: &str) -> bool {
        parse_report_line(line).is_some_and(|run| run.command == *self)
    }
}

/// A report command as an agent typed it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReportLine {
    pub command: ReportCommand,
    pub outcome: ReportOutcome,
    pub summary: String,
}

/// Reads a shell command line that is one report command and nothing else.
///
/// `None` for everything a shell could read as more than that: a second command, a redirection, a
/// variable, a substitution, a pattern or a comment. The options may come in any order.
pub fn parse_report_line(line: &str) -> Option<ReportLine> {
    let mut words = plain_words(line)?.into_iter();
    let program = words.next()?;
    if !program.starts_with('/') || words.next()? != "attempt" || words.next()? != "report" {
        return None;
    }
    let (mut state_dir, mut token, mut summary, mut outcome) = (None, None, None, None);
    while let Some(option) = words.next() {
        let repeated = match option.as_str() {
            "--state-dir" => state_dir.replace(words.next()?).is_some(),
            "--token" => token.replace(words.next()?).is_some(),
            "--summary" => summary.replace(words.next()?).is_some(),
            "--done" => outcome.replace(ReportOutcome::Done).is_some(),
            "--gave-up" => outcome.replace(ReportOutcome::GaveUp).is_some(),
            _ => return None,
        };
        if repeated {
            return None;
        }
    }
    Some(ReportLine {
        command: ReportCommand {
            program,
            state_dir: state_dir?,
            token: token?,
        },
        outcome: outcome?,
        summary: summary?,
    })
}

/// Quotes `text` as one word of a POSIX shell.
pub fn shell_quote(text: &str) -> String {
    format!("'{}'", text.replace('\'', r"'\''"))
}

/// Characters that mean only themselves in every shell, anywhere in a word.
const fn is_plain(c: char) -> bool {
    c.is_ascii_alphanumeric() || matches!(c, '/' | '.' | '_' | '-' | ',' | ':' | '+' | '@' | '%')
}

/// `text` as one word of a POSIX shell, quoted only where it has to be.
pub fn shell_word(text: &str) -> String {
    if !text.is_empty() && text.chars().all(is_plain) {
        text.to_owned()
    } else {
        shell_quote(text)
    }
}

/// Splits a command line into words, if a shell would do nothing but split and unquote it.
fn plain_words(line: &str) -> Option<Vec<String>> {
    let mut words = Vec::new();
    let mut word: Option<String> = None;
    let mut chars = line.trim_matches([' ', '\t', '\n']).chars();
    while let Some(c) = chars.next() {
        match c {
            ' ' | '\t' => words.extend(word.take()),
            '\'' => {
                let word = word.get_or_insert_default();
                loop {
                    match chars.next()? {
                        '\'' => break,
                        c => word.push(c),
                    }
                }
            }
            '"' => {
                let word = word.get_or_insert_default();
                loop {
                    match chars.next()? {
                        '"' => break,
                        '$' | '`' => return None,
                        '\\' => match chars.next()? {
                            c @ ('$' | '`' | '"' | '\\') => word.push(c),
                            // A shell drops an escaped line break and keeps any other backslash.
                            '\n' => return None,
                            c => word.extend(['\\', c]),
                        },
                        c => word.push(c),
                    }
                }
            }
            '\\' => match chars.next()? {
                '\n' => return None,
                c => word.get_or_insert_default().push(c),
            },
            c if is_plain(c) => word.get_or_insert_default().push(c),
            _ => return None,
        }
    }
    words.extend(word);
    Some(words)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn command() -> ReportCommand {
        ReportCommand {
            program: "/opt/sigo/bin/sigo".to_owned(),
            state_dir: "/Users/ann/My Files/.sigo-host".to_owned(),
            token: "sgr_0123".to_owned(),
        }
    }

    #[test]
    fn the_line_is_what_a_person_would_type() {
        assert_eq!(
            command().line(ReportOutcome::Done, "It's fixed; tests pass"),
            r"/opt/sigo/bin/sigo attempt report --state-dir '/Users/ann/My Files/.sigo-host' --token sgr_0123 --done --summary 'It'\''s fixed; tests pass'"
        );
    }

    #[test]
    fn a_built_line_is_recognized_with_its_summary() {
        for summary in [
            "",
            "plain",
            "It's \"done\" && $HOME `x` \\ \u{4fee}\u{597d}\u{4e86}",
            "two\nlines # and > more",
        ] {
            for outcome in [ReportOutcome::Done, ReportOutcome::GaveUp] {
                let line = command().line(outcome, summary);
                let parsed = parse_report_line(&line).unwrap();
                assert_eq!(parsed.command, command());
                assert_eq!(
                    (parsed.outcome, parsed.summary.as_str()),
                    (outcome, summary)
                );
                assert!(command().is_run_by(&line));
            }
        }
    }

    #[test]
    fn other_ways_to_write_the_same_command_are_recognized() {
        let summary = |line: &str| parse_report_line(line).map(|parsed| parsed.summary);
        let start = "/s attempt report --token t --state-dir /d";
        for (rest, expected) in [
            (
                r#"--done --summary "all \"good\" \\ \n""#,
                r#"all "good" \ \n"#,
            ),
            (r"--summary done --done", "done"),
            (r"--done  --summary a\ b  ", "a b"),
            (r#"--done --summary 'a'"b"c"#, "abc"),
        ] {
            assert_eq!(
                summary(&format!("{start} {rest}")).as_deref(),
                Some(expected),
                "{rest}"
            );
        }
    }

    #[test]
    fn anything_a_shell_could_read_as_more_is_refused() {
        let line = command().line(ReportOutcome::Done, "ok");
        for after in [
            " && rm -rf x",
            "; ls",
            " | cat",
            " > /tmp/x",
            " < x",
            " &",
            "\nls",
            " $(ls)",
            " `ls`",
            " $HOME",
            " *",
            " ~",
            " # x",
            " {a,b}",
            " (ls)",
            " !!",
            " extra",
            " --done",
            " --gave-up",
            " --token other",
            " --help",
            " \\\nls",
            " 'open",
            " \"open",
            " \r",
        ] {
            assert_eq!(
                parse_report_line(&format!("{line}{after}")),
                None,
                "{after:?}"
            );
        }
        for before in ["X=1 ", "sudo ", "cd /x && ", "! ", "\\\n"] {
            assert_eq!(
                parse_report_line(&format!("{before}{line}")),
                None,
                "{before:?}"
            );
        }
        for text in [
            "",
            "/s",
            "sigo attempt report --state-dir /d --token t --done --summary x",
            "/s attempt reports --state-dir /d --token t --done --summary x",
            "/s attempt report --token t --done --summary x",
            "/s attempt report --state-dir /d --token t --summary x",
            "/s attempt report --state-dir /d --token t --done",
            "/s attempt report --state-dir /d --token t --done --summary",
            "/s attempt report --state-dir /d --token t --done --summary \"$(id)\"",
            "/s attempt report --state-dir /d --token t --done --summary \"`id`\"",
        ] {
            assert_eq!(parse_report_line(text), None, "{text:?}");
        }
    }

    #[test]
    fn the_command_of_another_attempt_is_not_this_one() {
        let line = command().line(ReportOutcome::Done, "ok");
        let changes: [fn(&mut ReportCommand); 3] = [
            |other| other.token = "sgr_9".to_owned(),
            |other| other.program = "/tmp/sigo".to_owned(),
            |other| other.state_dir = "/tmp".to_owned(),
        ];
        for change in changes {
            let mut other = command();
            change(&mut other);
            assert!(!other.is_run_by(&line), "{other:?}");
        }
    }

    #[test]
    fn debug_output_does_not_show_the_token() {
        assert!(!format!("{:?}", command()).contains("sgr_0123"));
    }
}
