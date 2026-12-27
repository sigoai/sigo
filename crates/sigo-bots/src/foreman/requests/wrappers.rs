//! Finds the command behind the words and programs that only run another one: `then`, `sudo`,
//! `timeout 10`, `sh -c`, `docker exec box`.

use super::shell::{Command, Words, is_too_deep, read, unread};

/// Words of the shell that stand before a command.
const KEYWORDS: &[&str] = &[
    "!", "and", "begin", "coproc", "do", "elif", "else", "if", "not", "or", "then", "until",
    "while",
];

/// Words that begin a list of names or a test, which runs nothing.
const NO_COMMAND: &[&str] = &["[", "[[", "case", "for", "function", "select", "test"];

/// How a program names the command that it runs.
struct Wrapper {
    /// Options with a value of their own in the next word.
    takes: &'static [&'static str],
    /// Options whose value is a command line.
    line: &'static [&'static str],
    /// Words between the options and the command.
    before: usize,
    /// The words that are left are a line for a shell, and not one command.
    is_line: bool,
    /// The command does not run in this directory on this machine.
    elsewhere: bool,
}

const PLAIN: Wrapper = Wrapper {
    takes: &[],
    line: &[],
    before: 0,
    is_line: false,
    elsewhere: false,
};

const fn takes(takes: &'static [&'static str]) -> Wrapper {
    Wrapper { takes, ..PLAIN }
}

const IN_CONTAINER: Wrapper = Wrapper {
    takes: &[
        "--add-host",
        "--annotation",
        "--cap-add",
        "--cap-drop",
        "--cpus",
        "--detach-keys",
        "--device",
        "--dns",
        "--entrypoint",
        "--env",
        "--env-file",
        "--gpus",
        "--group-add",
        "--hostname",
        "--index",
        "--ip",
        "--label",
        "--link",
        "--log-driver",
        "--log-opt",
        "--memory",
        "--mount",
        "--name",
        "--network",
        "--pid",
        "--platform",
        "--pull",
        "--publish",
        "--restart",
        "--runtime",
        "--security-opt",
        "--shm-size",
        "--stop-signal",
        "--tmpfs",
        "--ulimit",
        "--user",
        "--volume",
        "--volumes-from",
        "--workdir",
        "-a",
        "-c",
        "-e",
        "-h",
        "-l",
        "-m",
        "-p",
        "-u",
        "-v",
        "-w",
    ],
    before: 1,
    elsewhere: true,
    ..PLAIN
};

/// The words before the command of a program that runs others, and how it takes its options.
fn wrapper(name: &str, rest: &[String]) -> Option<(usize, Wrapper)> {
    let own = match name {
        "sudo" => takes(&[
            "-u",
            "-g",
            "-h",
            "-p",
            "-C",
            "-T",
            "-U",
            "-D",
            "-R",
            "-r",
            "-t",
            "--user",
            "--group",
            "--host",
            "--prompt",
            "--close-from",
            "--command-timeout",
            "--other-user",
            "--chdir",
            "--chroot",
            "--role",
            "--type",
        ]),
        "doas" => takes(&["-u", "-C"]),
        "env" => Wrapper {
            line: &["-S", "--split-string"],
            ..takes(&["-u", "-C", "-P", "--unset", "--chdir"])
        },
        "time" => takes(&["-f", "-o", "--format", "--output"]),
        "nice" => takes(&["-n", "--adjustment"]),
        "ionice" => takes(&["-c", "-n", "-p", "--class", "--classdata"]),
        "timeout" | "gtimeout" => Wrapper {
            before: 1,
            ..takes(&["-k", "-s", "--kill-after", "--signal"])
        },
        "flock" => Wrapper {
            before: 1,
            ..takes(&["-w", "-E", "--timeout", "--conflict-exit-code"])
        },
        "stdbuf" => takes(&["-i", "-o", "-e", "--input", "--output", "--error"]),
        "caffeinate" => takes(&["-t", "-w"]),
        "exec" => takes(&["-a"]),
        "script" => Wrapper {
            line: &["-c", "--command"],
            before: 1,
            ..takes(&["-t", "-E", "-I", "-O", "-B", "-T", "-m", "-o"])
        },
        "nix-shell" => Wrapper {
            line: &["--run", "--command"],
            ..takes(&["-p", "-I"])
        },
        "xargs" | "parallel" => takes(&[
            "-I",
            "-J",
            "-L",
            "-n",
            "-P",
            "-R",
            "-S",
            "-s",
            "-d",
            "-a",
            "-E",
            "-j",
            "--max-args",
            "--max-procs",
            "--delimiter",
            "--arg-file",
            "--max-lines",
            "--jobs",
        ]),
        "npx" | "pnpx" | "bunx" | "uvx" => Wrapper {
            line: &["-c", "--call"],
            ..takes(&["-p", "--package", "--from", "--with", "--python"])
        },
        "setsid" | "noglob" | "nocorrect" | "nohup" | "command" | "builtin" | "unbuffer"
        | "arch" | "rtk" => PLAIN,
        "eval" => Wrapper {
            is_line: true,
            ..PLAIN
        },
        "watch" => Wrapper {
            is_line: true,
            ..takes(&["-n", "--interval"])
        },
        "sh" | "bash" | "zsh" | "dash" | "ksh" | "fish" => Wrapper {
            // A script that is no text of the request follows, with its arguments.
            before: usize::MAX,
            ..takes(&["-o", "-O", "--rcfile", "--init-file"])
        },
        "su" => Wrapper {
            line: &["-c", "--command"],
            before: usize::MAX,
            ..takes(&["-s", "-g", "-G", "-w"])
        },
        "ssh" => Wrapper {
            before: 1,
            is_line: true,
            elsewhere: true,
            ..takes(&[
                "-B", "-b", "-c", "-D", "-E", "-e", "-F", "-I", "-i", "-J", "-L", "-l", "-m", "-O",
                "-o", "-p", "-Q", "-R", "-S", "-W", "-w",
            ])
        },
        "vagrant" => Wrapper {
            line: &["-c", "--command"],
            before: usize::MAX,
            elsewhere: true,
            ..PLAIN
        },
        _ => return subcommand(name, rest),
    };
    Some((0, own))
}

/// The same for programs that run a command only behind one of their subcommands.
fn subcommand(name: &str, rest: &[String]) -> Option<(usize, Wrapper)> {
    // `pnpm --filter web exec`: where the subcommand is.
    let global: &[&str] = match name {
        "npm" | "pnpm" | "yarn" | "bun" => &["--filter", "-F", "--dir", "-C", "--prefix", "-w"],
        "docker" | "podman" | "nerdctl" => &["--context", "-c", "-H", "--host", "--config", "-l"],
        _ => &["--project", "--directory", "-p", "-c", "--config"],
    };
    let at = after_options(rest, global)?;
    let first = rest.get(at)?.as_str();
    let next = at + 1;
    Some(match (name, first) {
        ("npm" | "pnpm" | "yarn" | "bun", "exec" | "dlx" | "x") => (
            next,
            Wrapper {
                line: &["-c", "--call"],
                ..takes(&["-p", "--package", "--filter", "-F"])
            },
        ),
        ("uv" | "poetry" | "pipenv" | "pdm" | "rye", "run") => (
            next,
            takes(&[
                "--with",
                "--python",
                "-p",
                "--extra",
                "--group",
                "--package",
                "--project",
                "--directory",
                "--env-file",
                "--index-url",
                "--with-requirements",
            ]),
        ),
        ("bundle" | "asdf" | "rbenv" | "pyenv" | "nodenv", "exec") => (next, PLAIN),
        ("direnv", "exec") => (next, Wrapper { before: 1, ..PLAIN }),
        ("docker" | "podman" | "nerdctl", "exec" | "run") => (next, IN_CONTAINER),
        ("docker" | "podman" | "nerdctl", "container") => {
            matches!(rest.get(next)?.as_str(), "exec" | "run")
                .then_some((next + 1, IN_CONTAINER))?
        }
        ("docker" | "podman" | "nerdctl", "compose") => {
            let compose = rest.get(next..)?;
            let at = after_options(
                compose,
                &[
                    "-f",
                    "--file",
                    "-p",
                    "--project-name",
                    "--profile",
                    "--env-file",
                ],
            )?;
            matches!(compose.get(at)?.as_str(), "exec" | "run")
                .then_some((next + at + 1, IN_CONTAINER))?
        }
        _ => return None,
    })
}

/// Programs that run what stands behind `--`, on this machine and elsewhere.
const RUNS_AFTER_DASHES: &[&str] = &[
    "aws-vault",
    "chamber",
    "direnv",
    "doppler",
    "dotenv",
    "infisical",
    "mise",
    "nix",
    "op",
    "teller",
];
const RUNS_ELSEWHERE_AFTER_DASHES: &[&str] = &[
    "devcontainer",
    "gcloud",
    "kubectl",
    "lima",
    "limactl",
    "oc",
    "orb",
    "wsl",
];

/// Where the first word is that is no option and no value of one.
fn after_options(words: &[String], takes: &[&str]) -> Option<usize> {
    let mut is_value = false;
    words.iter().position(|word| {
        let skip = std::mem::replace(&mut is_value, takes.contains(&word.as_str()));
        !skip && !word.starts_with('-')
    })
}

/// The command that `words` run in the end. Its `inner` has the other commands that they run.
pub(super) fn unwrap(words: &[String], depth: usize) -> Command {
    let mut elsewhere = false;
    let mut inner = Vec::new();
    let mut rest = words;
    let words = loop {
        while let Some(first) = rest.first() {
            if let Some((name, _)) = assignment(first) {
                elsewhere |= moves_git(name);
            } else if !KEYWORDS.contains(&first.as_str()) {
                break;
            }
            rest = rest.get(1..).unwrap_or_default();
        }
        let Some((first, others)) = rest.split_first() else {
            break Vec::new();
        };
        let name = first.rsplit('/').next().unwrap_or(first);
        if NO_COMMAND.contains(&name)
            // It only looks a program up.
            || (name == "command" && others.first().is_some_and(|it| it == "-v" || it == "-V"))
        {
            break Vec::new();
        }
        let Some((from, wrapper)) = wrapper(name, others) else {
            inner.extend(run_by(name, others, depth));
            let mut words: Words = rest.to_vec();
            if let Some(program) = words.first_mut() {
                name.clone_into(program);
            }
            break words;
        };
        let before = others.get(..from).unwrap_or_default();
        let others = others.get(from..).unwrap_or_default();
        let is_shell = matches!(name, "sh" | "bash" | "zsh" | "dash" | "ksh" | "fish");
        let taken = options(&wrapper, others, is_shell);
        inner.extend(taken.lines.iter().flat_map(|line| read(line, depth + 1)));
        rest = others.get(taken.end..).unwrap_or_default();
        elsewhere |= wrapper.elsewhere
            || others
                .iter()
                .take(taken.end)
                .chain(before)
                .any(|word| MOVES.contains(&word.split('=').next().unwrap_or(word)));
        if wrapper.is_line {
            inner.extend(read(&rest.join(" "), depth + 1));
            break Vec::new();
        }
        // They add what they read, which nobody knows here.
        if matches!(name, "xargs" | "parallel") && !rest.is_empty() {
            let mut words = rest.to_vec();
            words.push("$".to_owned());
            if is_too_deep(depth) {
                inner.push(unread());
            } else {
                inner.push(unwrap(&words, depth + 1));
            }
            break Vec::new();
        }
    };
    for command in &mut inner {
        command.elsewhere |= elsewhere;
    }
    Command {
        words,
        elsewhere,
        inner,
        ..Command::default()
    }
}

struct Taken {
    /// Where the command begins.
    end: usize,
    /// Command lines among the options.
    lines: Vec<String>,
}

fn options(wrapper: &Wrapper, words: &[String], is_shell: bool) -> Taken {
    let mut lines = Vec::new();
    let mut before = wrapper.before;
    let mut at = 0;
    while let Some(word) = words.get(at) {
        let value = words.get(at + 1);
        let long = word.split_once('=');
        if word == "--" {
            at += 1;
            if before == 0 {
                break;
            }
            continue;
        }
        if wrapper.line.contains(&word.as_str())
            // `bash -lc '...'`
            || (is_shell && is_cluster_with(word, 'c'))
        {
            lines.extend(value.cloned());
            at += 2;
        } else if let Some((_, line)) =
            long.filter(|(name, _)| word.starts_with("--") && wrapper.line.contains(name))
        {
            lines.push(line.to_owned());
            at += 1;
        } else if wrapper.takes.contains(&word.as_str()) || ends_with_taker(wrapper, word) {
            at += 2;
        } else if word.starts_with('-') || assignment(word).is_some() {
            at += 1;
        } else if before > 0 {
            before -= 1;
            at += 1;
            // `flock file -c '...'`
            if before == 0
                && let (Some("-c"), Some(line)) =
                    (words.get(at).map(String::as_str), words.get(at + 1))
            {
                lines.push(line.clone());
                at += 2;
            }
        } else {
            break;
        }
    }
    Taken { end: at, lines }
}

/// `-Eu` in `sudo -Eu me`: the last of several letters takes the next word.
fn ends_with_taker(wrapper: &Wrapper, word: &str) -> bool {
    let takes = |flag: char| {
        wrapper
            .takes
            .iter()
            .any(|it| it.strip_prefix('-') == Some(flag.encode_utf8(&mut [0; 4])))
    };
    let Some(flags) = word.strip_prefix('-').filter(|it| !it.starts_with('-')) else {
        return false;
    };
    let mut flags = flags.chars().rev();
    flags.next().is_some_and(takes) && !flags.any(takes)
}

/// Options that send a program to another directory.
const MOVES: &[&str] = &[
    "-C",
    "-D",
    "--chdir",
    "--cwd",
    "--dir",
    "--directory",
    "--prefix",
];

/// What a program runs that is no wrapper: `find -exec`, and everything behind `--`.
fn run_by(name: &str, words: &[String], depth: usize) -> Vec<Command> {
    let mut found: Vec<Command> = Vec::new();
    let run = |words: &[String], elsewhere: bool| {
        let mut command = if is_too_deep(depth) {
            unread()
        } else {
            unwrap(words, depth + 1)
        };
        command.elsewhere |= elsewhere;
        command
    };
    if name == "find" {
        let mut rest = words;
        while let Some(at) = rest
            .iter()
            .position(|word| matches!(word.as_str(), "-exec" | "-execdir" | "-ok" | "-okdir"))
        {
            rest = rest.get(at + 1..).unwrap_or_default();
            let end = rest.iter().position(|word| word == ";" || word == "+");
            let (its, others) = rest.split_at(end.unwrap_or(rest.len()));
            found.push(run(its, true));
            rest = others;
        }
    }
    if name == "git" {
        // Commands that Git runs, in the middle of its own work.
        for line in words.windows(2).filter_map(|pair| match pair {
            [option, line] if option == "-x" || option == "--exec" => Some(line.as_str()),
            [_, word] => word.strip_prefix("--exec="),
            _ => None,
        }) {
            found.extend(read(line, depth + 1));
        }
        let runs = words.iter().enumerate().position(|(at, word)| {
            let before = at.checked_sub(1).and_then(|at| words.get(at));
            word == "foreach" || (word == "run" && before.is_some_and(|it| it == "bisect"))
        });
        if let Some(at) = runs {
            let line = words.get(at + 1..).unwrap_or_default().join(" ");
            found.extend(read(&line, depth + 1).into_iter().map(|command| Command {
                elsewhere: true,
                ..command
            }));
        }
        return found;
    }
    let elsewhere = RUNS_ELSEWHERE_AFTER_DASHES.contains(&name);
    if (elsewhere || RUNS_AFTER_DASHES.contains(&name))
        && let Some(at) = words.iter().position(|word| word == "--")
    {
        found.push(run(words.get(at + 1..).unwrap_or_default(), elsewhere));
    }
    found
}

/// Whether `name`, or the assignment `name=...`, sends Git to another repository or other settings.
pub(super) fn moves_git(name: &str) -> bool {
    [
        "GIT_DIR",
        "GIT_WORK_TREE",
        "GIT_COMMON_DIR",
        "GIT_NAMESPACE",
        "GIT_CONFIG",
    ]
    .iter()
    .any(|it| name.starts_with(it))
}

/// One dash and letters, with `letter` among them.
fn is_cluster_with(word: &str, letter: char) -> bool {
    word.strip_prefix('-')
        .is_some_and(|flags| !flags.starts_with('-') && flags.contains(letter))
}

/// The two sides of `NAME=value`.
pub(super) fn assignment(word: &str) -> Option<(&str, &str)> {
    word.split_once('=').filter(|(name, _)| {
        !name.is_empty()
            && !name.starts_with(|c: char| c.is_ascii_digit())
            && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
    })
}
