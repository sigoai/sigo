//! Asks an agent's own program one thing in a process of its own, which ends right after (ADR-0099).

use std::convert::Infallible;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use sigo_platform::host::current_user;
use sigo_platform::process::{Signal, executable_path, signal_process_group};
use tokio::io::{AsyncBufReadExt as _, AsyncReadExt as _, AsyncWriteExt as _, BufReader};
use tokio::process::{Child, ChildStdin, ChildStdout};
use tokio::runtime::Handle;
use tokio::time::{sleep, timeout};
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

use crate::adapter::TerminalFacts;

/// Well below the 20 seconds a client waits, together with [`FINDS_WITHIN`].
pub(crate) const ANSWERS_WITHIN: Duration = Duration::from_secs(10);
/// How long the person's shells may take together to say where a program is.
const FINDS_WITHIN: Duration = Duration::from_secs(5);
/// How long a process may take to end by itself once it is told to.
const ENDS_WITHIN: Duration = Duration::from_secs(4);
const MOST_BYTES: u64 = 16 * 1024 * 1024;

#[derive(Debug, thiserror::Error)]
pub(crate) enum QueryFailed {
    #[error("Could not start the agent.")]
    DidNotStart,
    #[error("Could not start the agent.")]
    Spawn(#[source] std::io::Error),
    /// It ended without an answer.
    #[error("The agent did not answer.")]
    NoAnswer,
    #[error("The agent did not answer.")]
    Read(#[source] std::io::Error),
    #[error("The agent did not answer in time.")]
    TookTooLong,
}

impl QueryFailed {
    /// One sentence for the person. It never has anything of what the program wrote.
    pub(crate) fn words(&self, agent: &str) -> String {
        match self {
            Self::DidNotStart | Self::Spawn(_) => {
                format!("Sigo could not start {agent} to ask for them.")
            }
            Self::NoAnswer | Self::Read(_) => format!("{agent} did not list them."),
            Self::TookTooLong => format!("{agent} did not answer in time."),
        }
    }
}

/// Runs the questions of one Host daemon, so that none of their processes outlives it.
pub(crate) struct Queries {
    /// The Host daemon waits for these when it ends.
    tasks: TaskTracker,
    stops: CancellationToken,
}

impl Queries {
    pub(crate) fn new(tasks: TaskTracker, stops: CancellationToken) -> Self {
        Self { tasks, stops }
    }

    /// Starts `command`, writes `input` and gives each line it prints to `answer` until that has one. The process and
    /// everything it started end after that, whatever happened. It blocks at most `within`, on a thread for that.
    pub(crate) fn ask<T>(
        &self,
        command: Command,
        input: &str,
        within: Duration,
        answer: impl FnMut(&str) -> Option<T>,
    ) -> Result<T, QueryFailed> {
        Handle::current().block_on(async {
            let mut child = tokio::process::Command::from(command)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .process_group(0)
                .kill_on_drop(true)
                .spawn()
                .map_err(QueryFailed::Spawn)?;
            let (stdin, stdout) = (child.stdin.take(), child.stdout.take());
            let answered = match (stdin, stdout) {
                (Some(stdin), Some(stdout)) => tokio::select! {
                    answered = converse(stdin, stdout, input, answer) => answered,
                    () = sleep(within) => Err(QueryFailed::TookTooLong),
                    () = self.stops.cancelled() => Err(QueryFailed::NoAnswer),
                },
                _ => Err(QueryFailed::DidNotStart),
            };
            // The answer does not wait for the end.
            self.tasks.spawn(end(child));
            answered
        })
    }
}

async fn converse<T>(
    mut stdin: ChildStdin,
    stdout: ChildStdout,
    input: &str,
    mut answer: impl FnMut(&str) -> Option<T>,
) -> Result<T, QueryFailed> {
    let ask = async {
        // A program that ended does not read; what it printed says more.
        let _ = stdin.write_all(input.as_bytes()).await;
        // Its input stays open, because some end with it before they answered.
        std::future::pending::<Infallible>().await
    };
    let listen = async {
        let mut reader = BufReader::new(stdout.take(MOST_BYTES));
        let mut line = Vec::new();
        while reader
            .read_until(b'\n', &mut line)
            .await
            .map_err(QueryFailed::Read)?
            > 0
        {
            if let Some(answer) = answer(&String::from_utf8_lossy(&line)) {
                return Ok(answer);
            }
            line.clear();
        }
        Err(QueryFailed::NoAnswer)
    };
    tokio::select! {
        never = ask => match never {},
        heard = listen => heard,
    }
}

/// An agent cleans up what it wrote about itself when it is asked to end, so it is killed only when it does not.
async fn end(mut child: Child) {
    let Some(group) = child.id() else {
        return;
    };
    let _ = signal_process_group(group, Signal::Terminate);
    let _ = timeout(ENDS_WITHIN, child.wait()).await;
    // What it started may still run.
    let _ = signal_process_group(group, Signal::Kill);
    let _ = child.wait().await;
}

/// Programs that run an agent which is a script.
const INTERPRETERS: &[&str] = &[
    "node", "nodejs", "bun", "deno", "python", "python3", "env", "sh", "bash", "dash", "zsh",
    "fish",
];

impl Queries {
    /// The agent's program: the one that runs in the terminal, else the first one that the daemon or a new terminal of
    /// the person finds. It reads files and may start a shell, so it blocks.
    pub(crate) fn find_program(&self, terminal: &TerminalFacts, names: &[&str]) -> Option<PathBuf> {
        running_program(terminal, names)
            .or_else(|| {
                path_folders()
                    .iter()
                    .flat_map(|folder| names.iter().map(move |name| folder.join(name)))
                    .find(|path| path.is_file())
            })
            .or_else(|| self.ask_shell(&login_shell(), None, names))
    }

    /// The Host daemon runs as a service, without the `PATH` of the person's terminals. A login shell is asked first, as
    /// for the discovery of agents (ADR-0057), then one that is interactive too: a `PATH` from `.zshrc` is only in that.
    fn ask_shell(&self, shell: &Path, home: Option<&Path>, names: &[&str]) -> Option<PathBuf> {
        const MARK: &str = "sigo-program:";
        let look: Vec<String> = names
            .iter()
            .map(|name| format!("command -v {name}"))
            .collect();
        // Another shell looks, because an interactive one may have an alias with the agent's name.
        let look = format!(
            "exec /bin/sh -c 'printf \"{MARK}%s\\n\" \"$({})\"'",
            look.join(" || ")
        );
        let until = Instant::now() + FINDS_WITHIN;
        [["-l"].as_slice(), &["-l", "-i"]]
            .into_iter()
            .find_map(|kind| {
                let mut command = Command::new(shell);
                command.args(kind).args(["-c", &look]);
                if let Some(home) = home {
                    command.env("HOME", home).env_remove("ZDOTDIR");
                }
                let left = until.saturating_duration_since(Instant::now());
                self.ask(command, "", left, |line| {
                    let path = PathBuf::from(line.trim().split_once(MARK)?.1);
                    Some((path.is_absolute() && path.is_file()).then_some(path))
                })
                .ok()
                .flatten()
            })
    }
}

/// The program that runs in the terminal, when that is one of `names`.
fn running_program(terminal: &TerminalFacts, names: &[&str]) -> Option<PathBuf> {
    let argv = &terminal.argv;
    let is_one = |path: &Path, of: &[&str]| {
        path.file_name()
            .is_some_and(|name| of.iter().any(|one| name == *one))
    };
    let first = argv.first().map(Path::new);
    let own = terminal.pid.and_then(executable_path).filter(|path| {
        // The file can have another name than the command: Claude Code's is its version.
        let called = first.is_some_and(|first| is_one(first, names));
        is_one(path, names) || (called && !is_one(path, INTERPRETERS))
    });
    let script = argv
        .iter()
        .skip(1)
        .find(|arg| !arg.starts_with('-'))
        .filter(|_| first.is_some_and(|first| is_one(first, INTERPRETERS)))
        .map(Path::new);
    // Sigo starts an agent through the login shell, with its command line as one argument.
    let launched = argv
        .iter()
        .position(|arg| arg == "sigo-agent")
        .and_then(|at| argv.get(at + 1))
        .and_then(|line| line.split_whitespace().next())
        .map(|word| Path::new(word.trim_matches(['\'', '"'])));
    own.or_else(|| {
        [first, script, launched]
            .into_iter()
            .flatten()
            .find(|path| path.is_absolute() && is_one(path, names) && path.is_file())
            .map(Path::to_owned)
    })
}

/// The person's shell, as for the discovery of agents.
fn login_shell() -> PathBuf {
    let of_the_account = current_user().ok().flatten().map(|user| user.shell);
    of_the_account
        .into_iter()
        .chain(std::env::var_os("SHELL").map(PathBuf::from))
        .find(|shell| shell.is_absolute())
        .unwrap_or_else(|| "/bin/sh".into())
}

fn path_folders() -> Vec<PathBuf> {
    let path = std::env::var_os("PATH").unwrap_or_default();
    std::env::split_paths(&path)
        .filter(|folder| folder.is_absolute())
        .collect()
}

/// A command that runs `program` in `folder`. A script finds the interpreter that was installed beside it.
pub(crate) fn command(program: &Path, folder: &Path) -> Command {
    let mut command = Command::new(program);
    command.current_dir(folder);
    let beside = program.parent().map(Path::to_owned);
    if let Ok(path) = std::env::join_paths(beside.into_iter().chain(path_folders())) {
        command.env("PATH", path);
    }
    command
}

#[cfg(test)]
mod tests {
    use std::os::unix::fs::PermissionsExt as _;

    use super::*;
    use sigo_platform::process::is_process_alive;

    fn shell(script: &str) -> Command {
        let mut command = Command::new("/bin/sh");
        command.args(["-c", script]);
        command
    }

    /// Runs `act` as the Host daemon runs a lister, and then ends as the daemon does.
    async fn queries<T: Send + 'static>(act: impl FnOnce(&Queries) -> T + Send + 'static) -> T {
        let tasks = TaskTracker::new();
        let queries = Queries::new(tasks.clone(), CancellationToken::new());
        let done = crate::worker::run(&CancellationToken::new(), move |_| act(&queries))
            .await
            .unwrap();
        tasks.close();
        tasks.wait().await;
        done
    }

    fn seconds(count: u64) -> Duration {
        Duration::from_secs(count)
    }

    #[tokio::test]
    async fn takes_the_first_line_that_answers() {
        let got = queries(|queries| {
            let command = shell("read word; echo no; echo \"yes $word\"; echo yes again; cat");
            queries.ask(command, "please\n", seconds(5), |line| {
                line.starts_with("yes").then(|| line.trim().to_owned())
            })
        })
        .await;
        assert_eq!(got.unwrap(), "yes please");
    }

    #[tokio::test]
    async fn a_large_answer_fits() {
        let got = queries(|queries| {
            let command = shell("head -c 3000000 /dev/zero | tr '\\0' x; echo; cat");
            queries.ask(command, "", seconds(20), |line| Some(line.len()))
        })
        .await;
        assert_eq!(got.unwrap(), 3_000_001);
    }

    #[tokio::test]
    async fn says_why_there_is_no_answer() {
        let ask =
            |command| queries(move |queries| queries.ask(command, "", seconds(5), |_| None::<()>));
        let failed = ask(Command::new("/nowhere/agent")).await.unwrap_err();
        let source = std::error::Error::source(&failed).unwrap();
        assert_eq!(
            source.downcast_ref::<std::io::Error>().unwrap().kind(),
            std::io::ErrorKind::NotFound
        );
        assert_eq!(
            failed.words("Codex"),
            "Sigo could not start Codex to ask for them."
        );
        let failed = ask(shell("echo no; exit 3")).await.unwrap_err();
        assert!(matches!(failed, QueryFailed::NoAnswer));
    }

    #[tokio::test]
    async fn leaves_no_process_after_an_answer_or_a_timeout_or_when_it_will_not_end() {
        for (script, answers) in [
            ("sleep 600 & echo $$ $!; cat", true),
            ("sleep 600 & echo $$ $!; wait", false),
            (
                "trap '' TERM; sleep 600 & echo $$ $!; while :; do sleep 1; done",
                false,
            ),
        ] {
            let (pids, got) = queries(move |queries| {
                let mut pids = Vec::new();
                let got = queries.ask(shell(script), "", seconds(2), |line| {
                    let words = line.split_whitespace();
                    pids.extend(words.map(|pid| pid.parse::<u32>().unwrap()));
                    answers.then_some(())
                });
                (pids, got)
            })
            .await;
            if answers {
                got.unwrap();
            } else {
                assert!(matches!(got, Err(QueryFailed::TookTooLong)), "{script}");
            }
            assert_eq!(pids.len(), 2, "{script}");
            // The system takes a moment to clear away a child whose parent ended first.
            let until = Instant::now() + seconds(5);
            while pids.iter().any(|pid| is_process_alive(*pid)) {
                assert!(Instant::now() < until, "still runs: {script}");
                sleep(Duration::from_millis(20)).await;
            }
        }
    }

    fn running(argv: &[&str], pid: Option<u32>) -> TerminalFacts {
        TerminalFacts {
            argv: argv.iter().map(|&arg| arg.to_owned()).collect(),
            pid,
            ..TerminalFacts::default()
        }
    }

    async fn found(terminal: TerminalFacts, name: &'static str) -> Option<PathBuf> {
        queries(move |queries| queries.find_program(&terminal, &[name])).await
    }

    /// A name that no machine has, so nothing but the terminal can lead to it.
    const AGENT: &str = "sigo-test-agent";

    #[tokio::test]
    async fn finds_the_program_the_terminal_runs_also_as_a_script_and_behind_the_login_shell() {
        let dir = crate::log::tests::TestDir::new();
        let program = dir.join(AGENT);
        std::fs::write(&program, "").unwrap();
        let path = program.to_str().unwrap();
        let launched = format!("'{path}' --continue");
        for argv in [
            [path, "--continue"].as_slice(),
            &["node", path, "--continue"],
            &["/usr/bin/node", "--no-warnings", path],
            &["/bin/sh", "-c", "exec", "sigo-agent", &launched],
        ] {
            let found = found(running(argv, None), AGENT).await;
            assert_eq!(found.as_ref(), Some(&program), "{argv:?}");
        }
        for argv in [
            // Another program, though its path is absolute.
            [path].as_slice(),
            &["node", path],
            // A file that the agent was given is not its program.
            &["vim", path],
        ] {
            let name = if argv.contains(&"vim") {
                AGENT
            } else {
                "sigo-test-other"
            };
            assert_eq!(found(running(argv, None), name).await, None, "{argv:?}");
        }
    }

    #[tokio::test]
    async fn an_agent_started_by_its_bare_name_is_the_file_that_its_process_runs() {
        // This test stands in for the agent: its file has another name than the command, as Claude Code's has.
        let own = std::env::current_exe().unwrap().canonicalize().unwrap();
        let pid = Some(std::process::id());
        let program = found(running(&[AGENT, "--continue"], pid), AGENT).await;
        assert_eq!(program.unwrap().canonicalize().unwrap(), own);
        // Something else runs in the terminal.
        assert_eq!(found(running(&["vim"], pid), AGENT).await, None);
    }

    #[tokio::test]
    async fn the_interpreter_of_an_agent_is_not_the_agent() {
        let mut child = Command::new("/bin/sh")
            .args(["-c", "read word"])
            .stdin(Stdio::piped())
            .spawn()
            .unwrap();
        // Some agents that are scripts give their process their own name.
        let program = found(running(&[AGENT], Some(child.id())), AGENT).await;
        child.kill().unwrap();
        child.wait().unwrap();
        assert_eq!(program, None);
    }

    #[tokio::test]
    async fn a_new_terminal_of_the_person_finds_it_also_with_a_path_from_zshrc() {
        let zsh = Path::new("/bin/zsh");
        if !zsh.exists() {
            return;
        }
        for settings in [".zprofile", ".zshrc"] {
            let home = crate::log::tests::TestDir::new();
            let program = home.join("tools").join(AGENT);
            std::fs::create_dir_all(home.join("tools")).unwrap();
            std::fs::write(&program, "").unwrap();
            std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).unwrap();
            // An alias with its name, and what such a file likes to print.
            let words = format!(
                "echo Welcome; printf 'no line end'; alias {AGENT}='{AGENT} --more'\nexport PATH=\"$HOME/tools:$PATH\"\n"
            );
            std::fs::write(home.join(settings), words).unwrap();
            let folder = home.join("");
            let found =
                queries(move |queries| queries.ask_shell(zsh, Some(&folder), &[AGENT])).await;
            assert_eq!(found.as_ref(), Some(&program), "{settings}");
        }
    }
}
