//! Test bench for a Bot and the agents it looks after: a fake agent and a fake Bot brain that follow scripts, on a
//! `herdr-core` of their own. No test here reaches a real agent, a real model or the user's own core.
//!
//! ```ignore
//! #[test]
//! fn an_agent_asks() {
//!     test_bench::isolated(an_agent_asks, async |bench| {
//!         let agent = bench.next_agent([Step::ask("Which size?", &["Small", "Large"]), Step::Stop]);
//!         // Start `claude` through the product, answer, then read what the agent saw.
//!         agent.event("answered").await;
//!     });
//! }
//! ```
//!
//! [`isolated`] runs the body in a second process of the same test binary, whose environment names only the bench:
//! `HOME`, `PATH`, `HC_SOCKET` and `SIGO_STATE_DIR` point into one folder under `/tmp`. So a service that runs inside
//! the test and reads its own environment cannot find anything of the user either.
//!
//! The crate `sigo` uses this file too, through `#[path]`, for tests with a real Host daemon.
#![allow(
    dead_code,
    reason = "shared by several test targets; each target uses a different subset"
)]

use std::collections::BTreeMap;
use std::ffi::OsString;
use std::fs;
use std::io::{BufRead, BufReader};
use std::os::unix::fs::PermissionsExt;
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use sigo_platform::process::{Signal, signal_process, signal_process_group};
use sigo_types::report_command::{ReportOutcome, parse_report_line};
use uuid::Uuid;

/// Set only in the second process.
const ROOT: &str = "SIGO_TEST_BENCH_ROOT";
/// Every agent Sigo knows, so that a login shell never finds a real one first.
const AGENTS: &[&str] = &["claude", "codex", "agy", "antigravity", "opencode"];
const SYSTEM_PATH: &str = "/usr/bin:/bin:/usr/sbin:/sbin";
/// Below the time after which nextest ends a test, so that the bench can say what happened.
const BODY_LIMIT: Duration = Duration::from_secs(100);
const WAIT_LIMIT: Duration = Duration::from_secs(40);
/// For a process that was told to end.
const GONE_WITHIN: Duration = Duration::from_secs(5);

/// Ends everything that belongs to the bench when its standard input closes, which also happens when the test is
/// killed. The programs of terminals end with their core.
const REAPER: &str = r#"
trap '' HUP INT TERM
read -r _
pkill -KILL -f "$SIGO_TEST_BENCH_ROOT"
"$SIGO_TEST_HC" server stop
for group in "$SIGO_TEST_BENCH_ROOT"/groups/*; do
  [ -e "$group" ] && kill -KILL -"${group##*/}"
done
pkill -KILL -f "$SIGO_TEST_BENCH_ROOT"
rm -rf "$SIGO_TEST_BENCH_ROOT"
"#;

/// Runs `body` on a bench of its own. `test` is the `#[test]` function that calls this.
///
/// Without `hc` it fails in CI and prints a notice elsewhere; `pnpm rust:check` repeats that notice.
pub(crate) fn isolated<T: Fn()>(_test: T, body: impl AsyncFnOnce(TestBench)) {
    if let Some(root) = std::env::var_os(ROOT) {
        let bench = TestBench { root: root.into() };
        fs::write(bench.root.join("ran"), "").unwrap();
        tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .enable_all()
            .build()
            .unwrap()
            .block_on(async {
                let refused = bench.root.join("refused");
                Box::pin(body(bench)).await;
                let refused = fs::read_to_string(refused).unwrap_or_default();
                assert!(refused.is_empty(), "a fake refused to run: {refused}");
            });
        return;
    }
    let Some(hc) = find_hc() else {
        return;
    };
    let (_, name) = std::any::type_name::<T>().split_once("::").unwrap();
    let house = House::build(hc);
    let mut inner = Command::new(std::env::current_exe().unwrap())
        .args(["--exact", name, "--nocapture", "--test-threads=1"])
        // Skips nothing. It marks the process, so that the reaper finds it.
        .arg("--skip")
        .arg(&house.root)
        .env_clear()
        .envs(&house.env)
        .stdin(Stdio::null())
        .spawn()
        .unwrap();
    let deadline = Instant::now() + BODY_LIMIT;
    let status = loop {
        if let Some(status) = inner.try_wait().unwrap() {
            break Some(status);
        }
        if Instant::now() > deadline {
            let _ = inner.kill();
            let _ = inner.wait();
            break None;
        }
        std::thread::sleep(Duration::from_millis(10));
    };
    let ran = house.root.join("ran").exists();
    if !status.is_some_and(|status| status.success()) {
        eprintln!("What the bench held at the end:\n{}", held(&house.root));
    }
    drop(house);
    assert!(ran, "{name} did not run on the bench: {status:?}");
    match status {
        Some(status) => assert!(status.success(), "{name} failed on the bench, see above"),
        None => panic!("{name} took longer than {BODY_LIMIT:?}"),
    }
}

/// What tells why a test failed: refusals of the fakes, the stored work, and the logs. It goes with the bench, and
/// a failure that comes only on another computer cannot be looked at again.
fn held(root: &Path) -> String {
    const READ: &str = r#"
import glob, os, sqlite3, sys
root = sys.argv[1]
for path in [root + "/refused", *sorted(glob.glob(root + "/state/logs/*.log"))]:
    if os.path.exists(path):
        print("==", path, *open(path, errors="replace").readlines()[-60:], sep="\n")
store = root + "/state/bots.sqlite"
if os.path.exists(store):
    rows = sqlite3.connect(store)
    for table in ["attempt_history", "attempt_effects", "attempt_launches", "bot_turns"]:
        print("==", table)
        try:
            for row in rows.execute(f"SELECT * FROM {table}"):
                print(str(row)[:600])
        except sqlite3.Error as error:
            print(error)
"#;
    let read = Command::new("python3")
        .args(["-c", READ])
        .arg(root)
        .stdin(Stdio::null())
        .output();
    match read {
        Ok(read) => format!(
            "{}{}",
            String::from_utf8_lossy(&read.stdout),
            String::from_utf8_lossy(&read.stderr)
        ),
        Err(error) => error.to_string(),
    }
}

/// `hc` to test with. Without one it fails in CI and prints a notice elsewhere.
pub(crate) fn find_hc() -> Option<PathBuf> {
    if let Some(named) = std::env::var_os("SIGO_TEST_HC").filter(|named| !named.is_empty()) {
        let named = PathBuf::from(named);
        assert!(
            named.is_file(),
            "SIGO_TEST_HC names no file: {}",
            named.display()
        );
        return Some(named);
    }
    let path = std::env::var_os("PATH").unwrap_or_default();
    let found = std::env::split_paths(&path)
        .map(|folder| folder.join("hc"))
        .find(|hc| hc.is_file());
    if found.is_none() {
        assert!(
            std::env::var_os("CI").is_none(),
            "CI needs SIGO_TEST_HC or `hc` on PATH for the test bench"
        );
        eprintln!("[SKIP] hc not found: this test did NOT run. Install hc or set SIGO_TEST_HC.");
    }
    found
}

/// The folder, the core and the environment of one bench, and the process that ends them.
struct House {
    root: PathBuf,
    env: BTreeMap<&'static str, OsString>,
    core_pid: u32,
    reaper: Child,
}

impl House {
    fn build(hc: PathBuf) -> Self {
        // Short, because the path of a Unix socket is limited.
        let id = Uuid::new_v4().simple().to_string();
        let root = PathBuf::from(format!("/tmp/sigo-tb-{}", &id[..12]));
        fs::create_dir(&root).unwrap();
        fs::set_permissions(&root, fs::Permissions::from_mode(0o700)).unwrap();
        let at = |name: &str| root.join(name).into_os_string();
        let bin = root.join("bin");
        let mut env: BTreeMap<&'static str, OsString> = BTreeMap::from([
            (ROOT, root.clone().into()),
            ("SIGO_TEST_HC", hc.into()),
            ("PATH", format!("{}:{SYSTEM_PATH}", bin.display()).into()),
            ("HOME", at("home")),
            ("SHELL", "/bin/bash".into()),
            ("USER", "bench".into()),
            ("LANG", "C.UTF-8".into()),
            ("TMPDIR", at("tmp")),
            ("XDG_RUNTIME_DIR", at("xdg")),
            ("XDG_STATE_HOME", at("xdg")),
            ("XDG_CONFIG_HOME", at("xdg")),
            ("XDG_DATA_HOME", at("xdg")),
            ("XDG_CACHE_HOME", at("xdg")),
            ("HC_SOCKET", at("hc.sock")),
            ("SIGO_CORE_SOCKETS", "[]".into()),
            ("SIGO_STATE_DIR", at("state")),
            ("SIGO_PORT", "0".into()),
            ("SIGO_CLI_UNREACHABLE_TIMEOUT_MS", "4000".into()),
        ]);
        // What the test binary itself needs to run and to report.
        for name in [
            "CI",
            "RUST_BACKTRACE",
            "LLVM_PROFILE_FILE",
            "DYLD_FALLBACK_LIBRARY_PATH",
            "LD_LIBRARY_PATH",
        ] {
            env.extend(std::env::var_os(name).map(|value| (name, value)));
        }
        let reaper = Command::new("/bin/sh")
            .args(["-c", REAPER])
            .env_clear()
            .envs(&env)
            .current_dir("/")
            .process_group(0)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let mut house = Self {
            root,
            env,
            core_pid: 0,
            reaper,
        };
        house.furnish(&bin);
        house.core_pid = house.start_core();
        house
    }

    fn furnish(&self, bin: &Path) {
        for folder in [
            "bin", "home", "tmp", "xdg", "state", "groups", "agent", "brain", "repos",
        ] {
            sigo_store::ensure_private_dir(&self.root.join(folder)).unwrap();
        }
        fs::write(
            bin.join("codex_app_server.py"),
            include_str!("codex_app_server.py"),
        )
        .unwrap();
        for agent in AGENTS {
            write_program(&bin.join(agent), include_str!("fakes.py"));
        }
        // A login shell can put the system's folders in front again.
        let home = self.root.join("home");
        for profile in [".profile", ".bash_profile", ".zprofile"] {
            let line = format!("export PATH=\"{}:$PATH\"\n", bin.display());
            fs::write(home.join(profile), line).unwrap();
        }
        fs::write(
            home.join(".gitconfig"),
            "[user]\n\tname = Bench\n\temail = bench@example.com\n[init]\n\tdefaultBranch = main\n",
        )
        .unwrap();
    }

    fn start_core(&self) -> u32 {
        let started = Command::new(&self.env["SIGO_TEST_HC"])
            .args(["--json", "server", "start"])
            .env_clear()
            .envs(&self.env)
            .output()
            .unwrap();
        assert!(
            started.status.success(),
            "hc server start: {}",
            String::from_utf8_lossy(&started.stderr)
        );
        let started: Value = serde_json::from_slice(&started.stdout).unwrap();
        u32::try_from(started["pid"].as_u64().unwrap()).unwrap()
    }
}

impl Drop for House {
    fn drop(&mut self) {
        drop(self.reaper.stdin.take());
        let _ = self.reaper.wait();
        // The reaper has told them all to end by now. A core that stops is still listed for a moment.
        let deadline = Instant::now() + GONE_WITHIN;
        let left = loop {
            let left = processes()
                .into_iter()
                .filter(|(pid, command)| {
                    *pid == self.core_pid || command.contains(self.root.to_str().unwrap())
                })
                .collect::<Vec<_>>();
            if left.is_empty() || Instant::now() > deadline {
                break left;
            }
            std::thread::sleep(Duration::from_millis(50));
        };
        if !std::thread::panicking() {
            assert!(left.is_empty(), "the bench left processes: {left:?}");
            assert!(!self.root.exists(), "{} is left", self.root.display());
        }
    }
}

/// The core of the bench out of reach. It comes back when this goes, also when a test fails, so that
/// the bench can stop it.
pub(crate) struct CoreAway {
    socket: String,
}

impl CoreAway {
    pub(crate) fn new() -> Self {
        let socket = std::env::var("HC_SOCKET").unwrap();
        fs::rename(&socket, format!("{socket}.away")).unwrap();
        Self { socket }
    }
}

impl Drop for CoreAway {
    fn drop(&mut self) {
        fs::rename(format!("{}.away", self.socket), &self.socket).unwrap();
    }
}

/// Every process of the computer, with its command line.
pub(crate) fn processes() -> Vec<(u32, String)> {
    let listed = Command::new("ps")
        .args(["-axww", "-o", "pid=,command="])
        .output()
        .unwrap();
    String::from_utf8_lossy(&listed.stdout)
        .lines()
        .filter_map(|line| {
            let (pid, command) = line.trim().split_once(' ')?;
            Some((pid.parse().ok()?, command.to_owned()))
        })
        .collect()
}

pub(crate) fn write_program(path: &Path, text: &str) {
    fs::write(path, text).unwrap();
    fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
}

/// What the fake agent does next. After the last step it stops and stays open.
#[derive(Debug, Clone)]
pub(crate) enum Step {
    Say(String),
    /// Writes a whole file, by its path in the working directory.
    Edit {
        path: String,
        content: String,
    },
    /// Reads the files that the latest message with report commands lists, and writes down what they
    /// hold and their mode as the event `read`.
    ReadFiles,
    /// Runs a shell command as the agent's Bash tool, such as the command that reports a result.
    Run(String),
    /// Runs the report command from the latest message that has one, as `Run` does, with these words as the summary.
    Report {
        done: bool,
        summary: String,
    },
    /// Asks whether it may run the report command from its first message, with `then` after it.
    ReportPermission {
        summary: String,
        then: String,
    },
    /// Asks with `AskUserQuestion` and waits. Each option is a label and a description.
    Ask {
        question: String,
        options: Vec<(String, String)>,
    },
    /// Asks whether it may run a command and waits. It never runs the command.
    Permission {
        command: String,
        description: String,
    },
    /// Ends the turn without a report. The next message that reaches the terminal starts the next step.
    Stop,
    /// Like `Stop`, but the agent says `Idle` instead of `Done`.
    Idle,
    /// Keeps `Working`, writes nothing and reads nothing until [`FakeAgent::wake`].
    Quiet,
    /// From now on its screen is full of colors, and it draws all of it again in every new size.
    FillScreen,
    Exit(i32),
}

impl Step {
    pub(crate) fn edit(path: &str, content: &str) -> Self {
        Self::Edit {
            path: path.to_owned(),
            content: content.to_owned(),
        }
    }

    pub(crate) fn commit(message: &str) -> Self {
        let message = message.replace('\'', r"'\''");
        Self::run(&format!("git add -A && git commit -q -m '{message}'"))
    }

    pub(crate) fn run(command: &str) -> Self {
        Self::Run(command.to_owned())
    }

    pub(crate) fn report_done(summary: &str) -> Self {
        Self::Report {
            done: true,
            summary: summary.to_owned(),
        }
    }

    pub(crate) fn report_gave_up(summary: &str) -> Self {
        Self::Report {
            done: false,
            summary: summary.to_owned(),
        }
    }

    pub(crate) fn ask(question: &str, options: &[&str]) -> Self {
        Self::Ask {
            question: question.to_owned(),
            options: options
                .iter()
                .map(|label| ((*label).to_owned(), String::new()))
                .collect(),
        }
    }

    pub(crate) fn permission(command: &str, description: &str) -> Self {
        Self::Permission {
            command: command.to_owned(),
            description: description.to_owned(),
        }
    }

    fn to_json(&self) -> Value {
        match self {
            Self::Say(text) => json!({ "do": "say", "text": text }),
            Self::Edit { path, content } => {
                json!({ "do": "edit", "path": path, "content": content })
            }
            Self::ReadFiles => json!({ "do": "read_files" }),
            Self::Run(command) => json!({ "do": "run", "command": command }),
            Self::Report { done, summary } => {
                json!({ "do": "report", "done": done, "summary": summary })
            }
            Self::ReportPermission { summary, then } => {
                json!({ "do": "report_permission", "summary": summary, "then": then })
            }
            Self::Ask { question, options } => {
                let options: Vec<Value> = options
                    .iter()
                    .map(|(label, description)| json!({ "label": label, "description": description }))
                    .collect();
                json!({ "do": "ask", "question": question, "options": options })
            }
            Self::Permission {
                command,
                description,
            } => json!({ "do": "permission", "command": command, "description": description }),
            Self::Stop => json!({ "do": "stop" }),
            Self::Idle => json!({ "do": "stop", "state": "idle" }),
            Self::Quiet => json!({ "do": "quiet" }),
            Self::FillScreen => json!({ "do": "fill_screen" }),
            Self::Exit(code) => json!({ "do": "exit", "code": code }),
        }
    }
}

/// When a CLI takes up the messages that came while a tool ran.
#[derive(Debug, Clone, Copy)]
pub(crate) enum Takes {
    /// With the result of the tool.
    Now,
    /// The model was asked already. Claude Code takes them after the answer. Codex cuts off the answer
    /// after the next [`Reply::write`], and writes another one.
    Later,
    /// It ends after the answer.
    Never,
}

/// What one call of the fake Bot brain does: the tools it calls, then what it says.
#[derive(Debug, Clone, Default)]
pub(crate) struct Reply {
    when: String,
    steps: Vec<Value>,
    offers: Vec<String>,
}

impl Reply {
    /// Answers the first prompt that contains `words`. A prompt holds the whole conversation, so name words that are
    /// new in it.
    pub(crate) fn when(words: &str) -> Self {
        Self {
            when: words.to_owned(),
            steps: Vec::new(),
            offers: Vec::new(),
        }
    }

    /// An argument `{"copy": pattern}` becomes what the group in the last match of the pattern in the prompt caught, as
    /// a model copies an ID.
    #[expect(
        clippy::needless_pass_by_value,
        reason = "callers write the arguments with json!"
    )]
    pub(crate) fn call(mut self, tool: &str, arguments: Value) -> Self {
        self.steps
            .push(json!({ "do": "call", "tool": tool, "arguments": arguments }));
        self
    }

    /// Ends with an error, as a model that is overloaded.
    pub(crate) fn fail(mut self) -> Self {
        self.steps.push(json!({ "do": "fail" }));
        self
    }

    /// Ends with the words and the kind of a used up plan, written down from Codex.
    pub(crate) fn meet_a_limit(mut self) -> Self {
        self.steps.push(json!({
            "do": "fail", "why": "You've hit your usage limit.", "info": "usageLimitExceeded",
        }));
        self
    }

    /// Calls a tool that is not one of Sigo. `ends` is how the program says that the call ended, see `calls_foreign` in
    /// `fakes.py`. Codex calls its own tools by the type of their items, and knows only `ran` and `refused`.
    pub(crate) fn call_foreign(mut self, tool: &str, ends: &str) -> Self {
        self.steps
            .push(json!({ "do": "foreign", "tool": tool, "ends": ends }));
        self
    }

    /// The program itself offers this tool to the model. Only for Claude Code.
    pub(crate) fn offer(mut self, tool: &str) -> Self {
        self.offers.push(tool.to_owned());
        self
    }

    /// More of an answer, as a model streams it.
    pub(crate) fn write(mut self, text: &str) -> Self {
        self.steps.push(json!({ "do": "write", "text": text }));
        self
    }

    /// The connection to the model breaks, and the answer begins again. Only for Codex.
    pub(crate) fn reconnect(mut self) -> Self {
        self.steps.push(json!({ "do": "reconnect" }));
        self
    }

    /// Two tries to reach the model fail, and the program goes on trying.
    pub(crate) fn lose_network(mut self) -> Self {
        self.steps.push(json!({ "do": "lose_network" }));
        self
    }

    /// Ends the program without a word, as a crash.
    pub(crate) fn die(mut self) -> Self {
        self.steps.push(json!({ "do": "die" }));
        self
    }

    /// How many tokens the last request of this turn had, and the window of the model.
    pub(crate) fn fill(mut self, input: u32, window: u32) -> Self {
        self.steps
            .push(json!({ "do": "fill", "input": input, "window": window }));
        self
    }

    /// Calls a tool that runs until this many messages came for the turn.
    #[expect(
        clippy::needless_pass_by_value,
        reason = "callers write the arguments with json!"
    )]
    pub(crate) fn work(
        mut self,
        tool: &str,
        arguments: Value,
        messages: u32,
        takes: Takes,
    ) -> Self {
        let takes = match takes {
            Takes::Now => "now",
            Takes::Later => "later",
            Takes::Never => "never",
        };
        self.steps.push(json!({
            "do": "work", "tool": tool, "arguments": arguments, "messages": messages, "takes": takes,
        }));
        self
    }

    /// Does nothing until [`Script::wake`] or a stop of the turn, as a model that hangs.
    pub(crate) fn hang(mut self) -> Self {
        self.steps.push(json!({ "do": "hang" }));
        self
    }

    /// Runs a command of its own, which no Bot may. Only for Codex.
    pub(crate) fn run_command(mut self) -> Self {
        self.steps.push(json!({ "do": "run_command" }));
        self
    }

    pub(crate) fn say(mut self, text: &str) -> Self {
        self.steps.push(json!({ "do": "say", "text": text }));
        self
    }
}

/// The bench as the body of a test sees it. Its environment is the one of the process.
pub(crate) struct TestBench {
    root: PathBuf,
}

impl TestBench {
    pub(crate) fn root(&self) -> &Path {
        &self.root
    }

    pub(crate) fn state_dir(&self) -> PathBuf {
        self.root.join("state")
    }

    /// The fake Bot brain, for a model access that resolves to the Codex command line program.
    pub(crate) fn brain_program(&self) -> PathBuf {
        self.root.join("bin/codex")
    }

    /// The same for Claude Code.
    pub(crate) fn claude_brain_program(&self) -> PathBuf {
        self.root.join("bin/claude")
    }

    /// The process IDs of `claude --print`, in the order they started.
    pub(crate) fn started_brains(&self) -> Vec<u32> {
        let started = fs::read_to_string(self.root.join("started")).unwrap_or_default();
        started.lines().map(|pid| pid.parse().unwrap()).collect()
    }

    /// Scripts the next `claude` that starts and has no script yet. Several take their scripts in this order.
    pub(crate) fn next_agent(&self, steps: impl IntoIterator<Item = Step>) -> Script {
        let steps: Vec<Value> = steps.into_iter().map(|step| step.to_json()).collect();
        self.script("agent", &json!(steps))
    }

    /// Scripts one call of the brain. A Bot turn calls it once, and again after a decision that the turn waited for.
    pub(crate) fn brain_replies(&self, reply: &Reply) -> Script {
        self.script(
            "brain",
            &json!({ "when": reply.when, "steps": reply.steps, "offers": reply.offers }),
        )
    }

    fn script(&self, folder: &str, script: &Value) -> Script {
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        let number = NEXT.fetch_add(1, Ordering::Relaxed);
        let base = self.root.join(folder).join(format!("{number:04}"));
        // A fake must not find half a script.
        fs::write(base.with_extension("new"), script.to_string()).unwrap();
        fs::rename(base.with_extension("new"), base.with_extension("json")).unwrap();
        Script { base }
    }

    /// A repository with one commit on `main`.
    pub(crate) fn repo(&self, name: &str) -> PathBuf {
        let repo = self.root.join("repos").join(name);
        fs::create_dir(&repo).unwrap();
        fs::write(repo.join("README.md"), format!("# {name}\n")).unwrap();
        run(&repo, "git", &["init", "-q"]);
        run(&repo, "git", &["add", "-A"]);
        run(&repo, "git", &["commit", "-q", "-m", "init"]);
        repo
    }

    /// Runs `hc` against the core of the bench.
    pub(crate) fn hc(&self, args: &[&str]) -> String {
        run(&self.root, &std::env::var("SIGO_TEST_HC").unwrap(), args)
    }

    /// Every terminal of the bench, also finished ones.
    pub(crate) fn terminals(&self) -> Vec<Value> {
        let listed: Value = serde_json::from_str(&self.hc(&["--json", "ls", "--all"])).unwrap();
        let listed = listed["terminals"].as_array().unwrap().iter();
        // The list is short; the labels are in the whole record.
        listed
            .map(|terminal| self.terminal(terminal["address"].as_str().unwrap()))
            .collect()
    }

    /// One terminal as the core reports it.
    pub(crate) fn terminal(&self, address: &str) -> Value {
        serde_json::from_str(&self.hc(&["--json", "get", address])).unwrap()
    }

    /// Starts an agent in a terminal the way a person does. Returns the address of the terminal.
    pub(crate) fn start_agent_by_hand(&self, cwd: &Path, prompt: &str) -> String {
        let started = self.hc(&[
            "--json",
            "run",
            "--bg",
            "--no-parent",
            "--cwd",
            cwd.to_str().unwrap(),
            "claude",
            prompt,
        ]);
        let started: Value = serde_json::from_str(&started).unwrap();
        started["address"].as_str().unwrap().to_owned()
    }

    /// Puts a terminal of `columns` by `rows` on `address`, as a person does, until it is dropped. The
    /// program there gets that size.
    pub(crate) fn attach(&self, address: &str, columns: u16, rows: u16) -> Attached {
        const IN_A_TERMINAL: &str = r#"
import fcntl, os, pty, struct, sys, termios
columns, rows, *command = sys.argv[1:]
child, terminal = pty.fork()
if child == 0:
    fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack("HHHH", int(rows), int(columns), 0, 0))
    os.execv(command[0], command)
while os.read(terminal, 65536):
    pass
"#;
        let child = Command::new("python3")
            .args(["-c", IN_A_TERMINAL])
            .args([columns.to_string(), rows.to_string()])
            .args([&std::env::var("SIGO_TEST_HC").unwrap(), "attach", address])
            .env("TERM", "xterm-256color")
            .current_dir(&self.root)
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        Attached(child)
    }

    /// Stands in for a command that agents run, and records its calls. It ends with `code`.
    pub(crate) fn stub_command(&self, name: &str, code: i32) -> StubCommand {
        let program = self.root.join("bin").join(name);
        let calls = self.root.join(format!("{name}.calls"));
        let script = format!(
            "#!/bin/sh\nprintf '%s\\t%s\\n' \"$PWD\" \"$*\" >> '{}'\nexit {code}\n",
            calls.display()
        );
        write_program(&program, &script);
        StubCommand { program, calls }
    }

    /// Starts `sigo daemon run` on the bench. It ends with the bench at the latest.
    pub(crate) fn start_daemon(&self, sigo: &Path) -> Daemon {
        self.start_daemon_with(sigo, &[])
    }

    /// Like [`Self::start_daemon`], with these variables in its environment.
    pub(crate) fn start_daemon_with(&self, sigo: &Path, env: &[(&str, &Path)]) -> Daemon {
        let mut child = Command::new(sigo)
            .args(["daemon", "run"])
            .envs(env.iter().copied())
            .process_group(0)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let group = self.root.join("groups").join(child.id().to_string());
        fs::write(&group, "").unwrap();
        let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
        let ready = lines
            .by_ref()
            .map_while(Result::ok)
            .any(|line| line.starts_with("Listening on "));
        assert!(ready, "the daemon ended before it was ready");
        std::thread::spawn(move || lines.map_while(Result::ok).for_each(drop));
        Daemon { child, group }
    }
}

/// Runs a program to its end and returns what it wrote.
fn run(cwd: &Path, program: &str, args: &[&str]) -> String {
    let ran = Command::new(program)
        .args(args)
        .current_dir(cwd)
        .stdin(Stdio::null())
        .output()
        .unwrap();
    assert!(
        ran.status.success(),
        "{program} {args:?}: {}",
        String::from_utf8_lossy(&ran.stderr)
    );
    String::from_utf8(ran.stdout).unwrap()
}

/// The script of one fake, and what that fake did with it.
#[derive(Debug, Clone)]
pub(crate) struct Script {
    base: PathBuf,
}

impl Script {
    /// Everything it logged. `event` names the kind; `fakes.py` shows the other fields.
    pub(crate) fn events(&self) -> Vec<Value> {
        let log = fs::read_to_string(self.base.with_extension("jsonl")).unwrap_or_default();
        log.split_inclusive('\n')
            .filter(|line| line.ends_with('\n'))
            .map(|line| serde_json::from_str(line).unwrap())
            .collect()
    }

    fn named(&self, event: &str) -> Vec<Value> {
        let mut events = self.events();
        events.retain(|logged| logged["event"] == event);
        events
    }

    /// Waits for the first event with this name.
    pub(crate) async fn event(&self, event: &str) -> Value {
        self.nth_event(event, 1).await
    }

    /// Waits until this event was logged `count` times, and returns the last of them.
    pub(crate) async fn nth_event(&self, event: &str, count: usize) -> Value {
        let deadline = Instant::now() + WAIT_LIMIT;
        loop {
            if let Some(found) = self.named(event).into_iter().nth(count - 1) {
                return found;
            }
            assert!(
                Instant::now() < deadline,
                "no `{event}` number {count}, only {:?}",
                self.events()
            );
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }

    /// The token in the report command that the agent was given first.
    pub(crate) async fn report_token(&self) -> String {
        token_in(self.event("started").await["prompt"].as_str().unwrap())
    }

    /// Ends [`Step::Quiet`] and [`Reply::hang`].
    pub(crate) fn wake(&self) {
        fs::write(self.base.with_extension("wake"), "").unwrap();
    }
}

/// The token in the report commands of a message to an agent.
pub(crate) fn token_in(message: &str) -> String {
    let lines: Vec<_> = message.lines().filter_map(parse_report_line).collect();
    let outcomes: Vec<_> = lines.iter().map(|line| line.outcome).collect();
    assert_eq!(outcomes, [ReportOutcome::Done, ReportOutcome::GaveUp]);
    assert_eq!(lines[0].command, lines[1].command);
    lines[0].command.token.clone()
}

/// Kills a program, and returns once it is gone or waits as a zombie until its parent looks. On a busy
/// computer that takes longer than any short sleep.
pub(crate) async fn kill(pid: u32) {
    signal_process(pid, Signal::Kill).unwrap();
    eventually("the end of a killed program", async || {
        let status = Command::new("/bin/ps")
            .args(["-o", "stat=", "-p", &pid.to_string()])
            .output()
            .unwrap();
        let status = String::from_utf8_lossy(&status.stdout).trim().to_owned();
        (status.is_empty() || status.starts_with('Z')).then_some(())
    })
    .await;
}

/// Asks again and again until there is an answer.
pub(crate) async fn eventually<T>(what: &str, mut ask: impl AsyncFnMut() -> Option<T>) -> T {
    let deadline = Instant::now() + WAIT_LIMIT;
    loop {
        if let Some(answer) = ask().await {
            return answer;
        }
        assert!(Instant::now() < deadline, "timed out waiting for {what}");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

pub(crate) struct StubCommand {
    program: PathBuf,
    calls: PathBuf,
}

impl StubCommand {
    /// The command line with these arguments, for [`Step::run`].
    pub(crate) fn line(&self, args: &str) -> String {
        format!("{} {args}", self.program.display())
    }

    /// The working directory and the arguments of every call.
    pub(crate) fn calls(&self) -> Vec<(PathBuf, String)> {
        fs::read_to_string(&self.calls)
            .unwrap_or_default()
            .lines()
            .map(|line| line.split_once('\t').unwrap())
            .map(|(cwd, args)| (PathBuf::from(cwd), args.to_owned()))
            .collect()
    }
}

/// What [`TestBench::attach`] started.
pub(crate) struct Attached(Child);

impl Drop for Attached {
    fn drop(&mut self) {
        // Its terminal closes with it, which ends `hc attach`.
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

/// A real `sigo daemon run` in a process group of its own, with the Runtime it starts.
pub(crate) struct Daemon {
    child: Child,
    group: PathBuf,
}

impl Daemon {
    pub(crate) fn pid(&self) -> u32 {
        self.child.id()
    }

    /// Asks it to end, as a service manager does.
    pub(crate) fn stop(mut self) {
        let _ = signal_process(self.pid(), Signal::Terminate);
        let deadline = Instant::now() + WAIT_LIMIT;
        while self.child.try_wait().unwrap().is_none() {
            assert!(Instant::now() < deadline, "the daemon did not stop");
            std::thread::sleep(Duration::from_millis(20));
        }
    }
}

impl Drop for Daemon {
    fn drop(&mut self) {
        let _ = signal_process_group(self.pid(), Signal::Kill);
        let _ = self.child.wait();
        let _ = fs::remove_file(&self.group);
    }
}
