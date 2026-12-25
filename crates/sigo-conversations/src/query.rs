//! Asks an agent's own program one thing in a process of its own, which ends right after (ADR-0099).

use std::convert::Infallible;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Duration;

use sigo_platform::process::{Signal, signal_process_group};
use tokio::io::{AsyncBufReadExt as _, AsyncReadExt as _, AsyncWriteExt as _, BufReader};
use tokio::process::{Child, ChildStdin, ChildStdout};
use tokio::runtime::Handle;
use tokio::time::{sleep, timeout};
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

/// Well below the 20 seconds a client waits, together with [`FINDS_WITHIN`].
pub(crate) const ANSWERS_WITHIN: Duration = Duration::from_secs(10);
/// How long the person's login shell may take to say where a program is.
const FINDS_WITHIN: Duration = Duration::from_secs(5);
/// How long a process may take to end by itself once it is told to.
const ENDS_WITHIN: Duration = Duration::from_secs(4);
const MOST_BYTES: u64 = 16 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum QueryFailed {
    DidNotStart,
    /// It ended without an answer.
    NoAnswer,
    TookTooLong,
}

impl QueryFailed {
    /// One sentence for the person. It never has anything of what the program wrote.
    pub(crate) fn words(self, agent: &str) -> String {
        match self {
            Self::DidNotStart => format!("Sigo could not start {agent} to ask for them."),
            Self::NoAnswer => format!("{agent} did not list them."),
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
                .map_err(|_| QueryFailed::DidNotStart)?;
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
        while matches!(reader.read_until(b'\n', &mut line).await, Ok(read) if read > 0) {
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

impl Queries {
    /// The agent's program: the one of the terminal when its arguments name it by its path, else the one the daemon or a new
    /// terminal of the person finds.
    pub(crate) fn find_program(&self, argv: &[String], names: &[&str]) -> Option<PathBuf> {
        // Sigo starts an agent through the login shell, with its command line as one argument.
        let launched = argv
            .iter()
            .position(|arg| arg == "sigo-agent")
            .and_then(|at| argv.get(at + 1))
            .and_then(|line| line.split_whitespace().next())
            .map(|word| word.trim_matches(['\'', '"']));
        let named = argv.first().map(String::as_str).into_iter().chain(launched);
        for path in named.map(Path::new) {
            if path.is_absolute() && names.iter().any(|name| path.ends_with(name)) && path.is_file()
            {
                return Some(path.to_owned());
            }
        }
        path_folders()
            .iter()
            .flat_map(|folder| names.iter().map(move |name| folder.join(name)))
            .find(|path| path.is_file())
            .or_else(|| self.ask_login_shell(names))
    }

    /// The Host daemon runs as a service, without the `PATH` of the person's terminals.
    fn ask_login_shell(&self, names: &[&str]) -> Option<PathBuf> {
        const MARK: &str = "sigo-program:";
        let shell = std::env::var_os("SHELL")
            .filter(|shell| Path::new(shell).is_absolute())
            .unwrap_or_else(|| "/bin/sh".into());
        let look: Vec<String> = names
            .iter()
            .map(|name| format!("command -v {name}"))
            .collect();
        let mut command = Command::new(shell);
        command.args([
            "-l",
            "-c",
            &format!("printf '{MARK}%s\\n' \"$({})\"", look.join(" || ")),
        ]);
        self.ask(command, "", FINDS_WITHIN, |line| {
            let path = PathBuf::from(line.trim().split_once(MARK)?.1);
            Some((path.is_absolute() && path.is_file()).then_some(path))
        })
        .ok()
        .flatten()
    }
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
    use std::time::Instant;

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
        let done = tokio::task::spawn_blocking(move || act(&queries))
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
        assert_eq!(got.as_deref(), Ok("yes please"));
    }

    #[tokio::test]
    async fn a_large_answer_fits() {
        let got = queries(|queries| {
            let command = shell("head -c 3000000 /dev/zero | tr '\\0' x; echo; cat");
            queries.ask(command, "", seconds(20), |line| Some(line.len()))
        })
        .await;
        assert_eq!(got, Ok(3_000_001));
    }

    #[tokio::test]
    async fn says_why_there_is_no_answer() {
        for (command, why) in [
            (Command::new("/nowhere/agent"), QueryFailed::DidNotStart),
            (shell("echo no; exit 3"), QueryFailed::NoAnswer),
        ] {
            let got = queries(|queries| queries.ask(command, "", seconds(5), |_| None::<()>)).await;
            assert_eq!(got, Err(why));
        }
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
            let want = if answers {
                Ok(())
            } else {
                Err(QueryFailed::TookTooLong)
            };
            assert_eq!((got, pids.len()), (want, 2), "{script}");
            // The system takes a moment to clear away a child whose parent ended first.
            let until = Instant::now() + seconds(5);
            while pids.iter().any(|pid| is_process_alive(*pid)) {
                assert!(Instant::now() < until, "still runs: {script}");
                sleep(Duration::from_millis(20)).await;
            }
        }
    }

    #[tokio::test]
    async fn finds_the_program_the_terminal_runs_also_behind_the_login_shell() {
        let dir = crate::log::tests::TestDir::new();
        let program = dir.join("claude");
        std::fs::write(&program, "").unwrap();
        let path = program.to_str().unwrap().to_owned();
        let launched = format!("'{path}' --continue");
        for args in [
            vec![path.as_str(), "--continue"],
            vec!["/bin/sh", "-c", "exec", "sigo-agent", launched.as_str()],
        ] {
            let args: Vec<String> = args.into_iter().map(str::to_owned).collect();
            let found = queries(move |queries| queries.find_program(&args, &["claude"])).await;
            assert_eq!(found.as_ref(), Some(&program));
        }
        // Another program, though its path is absolute.
        let found =
            queries(move |queries| queries.find_program(&[path], &["surely-not-installed"])).await;
        assert_eq!(found, None);
    }
}
