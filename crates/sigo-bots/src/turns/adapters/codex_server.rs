//! The `codex app-server` of this Runtime, and its threads (ADR-0032).
//!
//! All conversations with Codex share one process, because Codex renews the sign-in of the owner once
//! for each process and not across them. Each conversation has a thread with its own tools. The process
//! ends when it had no thread for a while.
use std::collections::HashMap;
use std::process::ExitStatus;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{Value, json};
use sigo_types::id::CliSessionId;
use sigo_types::sync::MutexExt;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::{Child, ChildStdout};
use tokio::sync::{Notify, mpsc, oneshot};
use tokio::task::JoinSet;
use tokio::time::{Instant, timeout};
use uuid::Uuid;

use super::launch::{PrivateDirectory, provider_command};
use super::mcp_bridge::CliMcpBridge;
use super::session::{END_LIMIT, Errors, Launch, write_input};
use super::{CliTurnDeadlines, codex, deadline_message, kill_child_group, parse_resets_at};

/// The servers that run, by their program.
pub(crate) struct CodexServers {
    /// `None` once the Runtime shuts down.
    running: Mutex<Option<HashMap<String, Used>>>,
    /// Held while one starts, so that two conversations do not start two.
    starting: tokio::sync::Mutex<()>,
    pub(crate) started: Arc<Notify>,
}

struct Used {
    server: Arc<Server>,
    last: Instant,
}

impl CodexServers {
    pub(crate) fn new() -> Self {
        Self {
            running: Mutex::new(Some(HashMap::new())),
            starting: tokio::sync::Mutex::default(),
            started: Arc::default(),
        }
    }

    async fn get(&self, launch: &Launch) -> std::io::Result<Arc<Server>> {
        let _one = self.starting.lock().await;
        let program = &launch.executable_path;
        {
            let mut running = self.running.lock_unpoisoned();
            let running = running.as_mut().ok_or_else(ended)?;
            if let Some(used) = running.get_mut(program)
                && used.server.takes_threads()
            {
                used.last = Instant::now();
                return Ok(Arc::clone(&used.server));
            }
        }
        let server = Arc::new(Server::start(launch).await?);
        if let Some(running) = self.running.lock_unpoisoned().as_mut() {
            let used = Used {
                server: Arc::clone(&server),
                last: Instant::now(),
            };
            running.insert(program.clone(), used);
            self.started.notify_one();
        }
        Ok(server)
    }

    pub(crate) fn any_runs(&self) -> bool {
        let running = self.running.lock_unpoisoned();
        running.as_ref().is_some_and(|all| !all.is_empty())
    }

    /// Ends those that have had no thread for `idle`, and lets go of those that take no more.
    pub(crate) fn let_go(&self, idle: Duration) {
        let mut running = self.running.lock_unpoisoned();
        let gone: Vec<_> = running
            .iter_mut()
            .flat_map(|all| {
                all.extract_if(|_, used| {
                    let has_threads = Arc::strong_count(&used.server) > 1;
                    if has_threads {
                        used.last = Instant::now();
                    }
                    !used.server.takes_threads() || (!has_threads && used.last.elapsed() >= idle)
                })
            })
            .collect();
        drop(running);
        drop(gone);
    }

    /// Each ends with its last thread.
    pub(crate) fn shutdown(&self) {
        let all = self.running.lock_unpoisoned().take();
        drop(all);
    }

    /// Opens the thread `resume`, or a new one. Codex asks no model for it. `bridge` has its tools.
    pub(super) async fn open(
        &self,
        launch: &Launch,
        resume: Option<&CliSessionId>,
        bridge: Option<&CliMcpBridge>,
    ) -> std::io::Result<CodexThread> {
        let wait_ms = CliTurnDeadlines::from_env().first_event_ms;
        let opening = async {
            let server = self.get(launch).await?;
            match Arc::clone(&server).open(launch, resume, bridge).await {
                // Another conversation ended it meanwhile.
                Err(_) if server.was_killed() => {
                    self.get(launch).await?.open(launch, resume, bridge).await
                }
                opened => opened,
            }
        };
        timeout(Duration::from_millis(wait_ms), opening)
            .await
            .unwrap_or_else(|_| Err(std::io::Error::other(deadline_message(false, wait_ms))))
    }
}

type Answer = oneshot::Receiver<std::io::Result<Value>>;

struct Opened {
    id: CliSessionId,
    events: mpsc::UnboundedReceiver<Value>,
}

/// Who waits for the answer to a request.
enum Waiting {
    Call(oneshot::Sender<std::io::Result<Value>>),
    /// The events of a thread can follow its answer at once, so the reader takes it up.
    Thread(oneshot::Sender<std::io::Result<Opened>>),
    /// A message for the turn that runs in the thread. Only a refusal matters here.
    Message {
        thread: CliSessionId,
        id: Uuid,
    },
}

/// The ID of the limit that holds for the plan. A model can have one of its own.
const PLAN_LIMIT: &str = "codex";

#[derive(Debug, Default, PartialEq, Eq)]
pub(super) struct MetLimit {
    pub(super) resets_at: Option<i64>,
    /// The plan goes on with other models.
    pub(super) is_of_model: bool,
}

/// Without a limit that is used up, it is the one of the plan, and nobody knows when it ends.
fn met_limit(limits: &HashMap<String, Value>) -> MetLimit {
    let end = |limit: &Value| {
        let windows = [&limit["primary"], &limit["secondary"]].into_iter();
        let used_up = windows.filter(|window| window["usedPercent"].as_f64() >= Some(100.0));
        let ends: Vec<_> = used_up.map(parse_resets_at).collect();
        let is_met = !ends.is_empty() || !limit["rateLimitReachedType"].is_null();
        // Each of them has to end.
        is_met.then(|| ends.into_iter().flatten().max())
    };
    if let Some(resets_at) = limits.get(PLAN_LIMIT).and_then(end) {
        return MetLimit {
            resets_at,
            is_of_model: false,
        };
    }
    let of_model = limits.values().find_map(end);
    MetLimit {
        resets_at: of_model.flatten(),
        is_of_model: of_model.is_some(),
    }
}

#[derive(Default)]
struct Wires {
    waiting: HashMap<u64, Waiting>,
    /// From their opening until Codex says that it closed them.
    threads: HashMap<String, mpsc::UnboundedSender<Value>>,
    /// Tool servers that are not of Sigo and that Codex started for a thread before its answer came.
    foreign: HashMap<String, String>,
    /// What is used of each limit of the account, by its ID.
    limits: HashMap<String, Value>,
}

/// What the reader of the output and the callers share.
struct Connection {
    input: mpsc::UnboundedSender<String>,
    /// `None` once the process is gone.
    wires: Mutex<Option<Wires>>,
    closed: Notify,
    next_id: AtomicU64,
}

impl Connection {
    fn send(&self, message: &Value) {
        // A server that is gone is noticed at the end of its output.
        let _ = self.input.send(format!("{message}\n"));
    }

    fn ask(&self, method: &str, params: &Value, waiting: Option<Waiting>) -> std::io::Result<()> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        if let Some(waiting) = waiting {
            let mut wires = self.wires.lock_unpoisoned();
            let wires = wires.as_mut().ok_or_else(ended)?;
            wires.waiting.insert(id, waiting);
        }
        self.send(&json!({ "id": id, "method": method, "params": params }));
        Ok(())
    }

    async fn call(&self, method: &str, params: &Value) -> std::io::Result<Value> {
        self.begin_call(method, params)?
            .await
            .map_err(|_| ended())?
    }

    fn begin_call(&self, method: &str, params: &Value) -> std::io::Result<Answer> {
        let (answer, answered) = oneshot::channel();
        self.ask(method, params, Some(Waiting::Call(answer)))?;
        Ok(answered)
    }

    fn close_thread(&self, id: &str) {
        let _ = self.ask("thread/unsubscribe", &json!({ "threadId": id }), None);
    }

    async fn read(self: Arc<Self>, mut stdout: BufReader<ChildStdout>) {
        let mut line = Vec::new();
        while stdout
            .read_until(b'\n', &mut line)
            .await
            .is_ok_and(|read| read > 0)
        {
            if let Ok(message) = serde_json::from_slice(&line) {
                self.take(message);
            }
            line.clear();
        }
        *self.wires.lock_unpoisoned() = None;
        self.closed.notify_waiters();
    }

    fn take(&self, message: Value) {
        let event = &message;
        let mut wires = self.wires.lock_unpoisoned();
        let Some(wires) = wires.as_mut() else {
            return;
        };
        let Some(method) = event["method"].as_str() else {
            self.take_answer(wires, message);
            return;
        };
        if let Some(id) = message.get("id") {
            // Nobody can answer a question of Codex here, and Sigo gives no permission.
            let error = json!({ "code": -32601, "message": "Nobody can answer this." });
            self.send(&json!({ "id": id, "error": error }));
        }
        let params = &event["params"];
        if method == "account/rateLimits/updated" {
            let limit = &params["rateLimits"];
            let id = limit["limitId"].as_str().unwrap_or(PLAN_LIMIT);
            wires.limits.insert(id.to_owned(), limit.clone());
        }
        let Some(thread) = params["threadId"].as_str() else {
            return;
        };
        if method == "thread/closed" {
            wires.threads.remove(thread);
            self.closed.notify_waiters();
        } else if let Some(events) = wires.threads.get(thread) {
            // Nobody reads the events of a thread that is being closed.
            let _ = events.send(message);
        } else if let Some(name) = codex::foreign_server(&message) {
            wires.foreign.insert(thread.to_owned(), name.to_owned());
        }
    }

    fn take_answer(&self, wires: &mut Wires, mut message: Value) {
        let waiting = message
            .get("id")
            .and_then(Value::as_u64)
            .and_then(|id| wires.waiting.remove(&id));
        let Some(waiting) = waiting else {
            return;
        };
        let refused = message.pointer("/error/message").and_then(Value::as_str);
        let answer = match refused {
            Some(error) => Err(std::io::Error::other(error.to_owned())),
            None => Ok(taken(&mut message, "result")),
        };
        match waiting {
            Waiting::Call(caller) => {
                let _ = caller.send(answer);
            }
            Waiting::Message { thread, id } => {
                if answer.is_err()
                    && let Some(events) = wires.threads.get(thread.as_str())
                {
                    let _ = events.send(codex::refusal(id));
                }
            }
            Waiting::Thread(caller) => {
                let opened = answer.and_then(|answer| {
                    let id = answer.pointer("/thread/id").and_then(Value::as_str);
                    let id: CliSessionId = id
                        .and_then(|id| id.parse().ok())
                        .ok_or_else(|| std::io::Error::other("It named no thread."))?;
                    // Unbounded: a slow conversation must not hold up the others, and a turn has an end.
                    let (sender, events) = mpsc::unbounded_channel();
                    wires.threads.insert(id.to_string(), sender);
                    if let Some(name) = wires.foreign.remove(id.as_str()) {
                        self.close_thread(id.as_str());
                        let started = format!("It started the MCP server \"{name}\".");
                        return Err(std::io::Error::other(started));
                    }
                    Ok(Opened { id, events })
                });
                // Who asked for it may have been stopped.
                if let Err(Ok(opened)) = caller.send(opened) {
                    self.close_thread(opened.id.as_str());
                }
            }
        }
    }

    /// Waits until Codex has closed the thread, or is gone. It writes no session file of it any more.
    async fn until_closed(&self, id: &CliSessionId) {
        loop {
            let closed = self.closed.notified();
            tokio::pin!(closed);
            closed.as_mut().enable();
            let is_open = self
                .wires
                .lock_unpoisoned()
                .as_ref()
                .is_some_and(|wires| wires.threads.contains_key(id.as_str()));
            if !is_open {
                return;
            }
            closed.await;
        }
    }
}

fn taken(object: &mut Value, key: &str) -> Value {
    object.get_mut(key).map(Value::take).unwrap_or_default()
}

fn ended() -> std::io::Error {
    std::io::Error::other("Codex ended.")
}

pub(super) struct Server {
    connection: Arc<Connection>,
    /// `None` only while the server is dropped.
    process: tokio::sync::Mutex<Option<Process>>,
    leader: Option<u32>,
    /// No new thread goes to it, and those it has end with their turns.
    retired: AtomicBool,
    /// Sigo ended it by force, for all its threads.
    killed: AtomicBool,
    _reader: JoinSet<()>,
    directory: PrivateDirectory,
}

struct Process {
    child: Child,
    #[cfg(unix)]
    guard: Child,
    errors: Errors,
    /// Dropped, it closes the input, and the server ends by itself.
    writer: JoinSet<()>,
}

impl Server {
    async fn start(launch: &Launch) -> std::io::Result<Self> {
        let server = Self::spawn(launch, None)?;
        let config = server.initialize().await?;
        if config.get("model_catalog_json").is_none_or(Value::is_null) {
            return Ok(server);
        }
        // The models of the owner's own Codex setup can have other tools. The setting cannot be taken
        // back, so the one that Codex comes with takes its place.
        let args = ["debug", "models", "--bundled"].map(str::to_owned);
        let listed = provider_command(&launch.executable_path, &args, None)
            .stdin(std::process::Stdio::null())
            .output()
            .await?;
        if !listed.status.success() {
            return Err(std::io::Error::other("It does not list its models."));
        }
        let server = Self::spawn(launch, Some(&listed.stdout))?;
        server.initialize().await?;
        Ok(server)
    }

    fn spawn(launch: &Launch, models: Option<&[u8]>) -> std::io::Result<Self> {
        let directory = PrivateDirectory::create(&launch.state_dir)?;
        let mut args = codex::server_args();
        if let Some(models) = models {
            let file = directory.0.join("models.json");
            std::fs::write(&file, models)?;
            args.extend([
                "-c".to_owned(),
                format!("model_catalog_json={}", json!(file)),
            ]);
        }
        let mut command = provider_command(&launch.executable_path, &args, None);
        command.envs(codex::SERVER_ENVIRONMENT);
        let mut child = command.current_dir(&directory.0).spawn()?;
        let missing = || std::io::Error::other("Codex has no pipes.");
        let stdin = child.stdin.take().ok_or_else(missing)?;
        let stdout = child.stdout.take().ok_or_else(missing)?;
        let stderr = child.stderr.take().ok_or_else(missing)?;
        let leader = child.id();
        #[cfg(unix)]
        let guard = super::launch::guard(leader.ok_or_else(ended)?)?;
        // Unbounded: each line is asked for by a caller who waits for its effect.
        let (input, lines) = mpsc::unbounded_channel();
        let connection = Arc::new(Connection {
            input,
            wires: Mutex::new(Some(Wires::default())),
            closed: Notify::new(),
            next_id: AtomicU64::new(1),
        });
        let (mut writer, mut reader) = (JoinSet::new(), JoinSet::new());
        writer.spawn(write_input(stdin, lines));
        reader.spawn(Arc::clone(&connection).read(BufReader::new(stdout)));
        Ok(Self {
            connection,
            process: tokio::sync::Mutex::new(Some(Process {
                child,
                #[cfg(unix)]
                guard,
                errors: Errors::read(stderr),
                writer,
            })),
            leader,
            retired: AtomicBool::new(false),
            killed: AtomicBool::new(false),
            _reader: reader,
            directory,
        })
    }

    /// Returns the settings that are in force.
    async fn initialize(&self) -> std::io::Result<Value> {
        let client = json!({ "name": "sigo", "version": env!("CARGO_PKG_VERSION") });
        let capabilities = json!({ "experimentalApi": true });
        let params = json!({ "clientInfo": client, "capabilities": capabilities });
        let hello = match self.connection.call("initialize", &params).await {
            Ok(hello) => hello,
            // It does not start with a setting that it does not know, and says so on stderr.
            Err(error) => {
                let (_, said) = self.ended().await;
                let said = said.into_iter().next_back();
                return Err(said.map_or(error, std::io::Error::other));
            }
        };
        codex::check_version(&hello)?;
        self.connection.send(&json!({ "method": "initialized" }));
        self.config().await
    }

    async fn config(&self) -> std::io::Result<Value> {
        let params = json!({ "cwd": self.directory.0, "excludeOrigins": true });
        let mut read = self.connection.call("config/read", &params).await?;
        Ok(taken(&mut read, "config"))
    }

    async fn open(
        self: Arc<Self>,
        launch: &Launch,
        resume: Option<&CliSessionId>,
        bridge: Option<&CliMcpBridge>,
    ) -> std::io::Result<CodexThread> {
        // Read each time, because the owner can add a tool server while this one runs.
        let config = self.config().await?;
        let models = if codex::needs_models(launch, &config) {
            let all = json!({ "includeHidden": true });
            taken(&mut self.connection.call("model/list", &all).await?, "data")
        } else {
            Value::Null
        };
        let directory = &self.directory.0;
        let mut params = codex::thread_params(launch, &config, &models, bridge, directory);
        let method = match resume {
            Some(id) => {
                // Codex would go on in the thread that it still has, with the tools of before.
                self.connection.until_closed(id).await;
                if let Some(params) = params.as_object_mut() {
                    params.insert("threadId".to_owned(), json!(id.as_str()));
                    params.insert("excludeTurns".to_owned(), json!(true));
                }
                "thread/resume"
            }
            None => "thread/start",
        };
        let (answer, answered) = oneshot::channel();
        self.connection
            .ask(method, &params, Some(Waiting::Thread(answer)))?;
        let opened = answered.await.map_err(|_| ended())?;
        let what = if resume.is_some() { "resume" } else { "start" };
        let opened = opened
            .map_err(|error| std::io::Error::other(format!("It cannot {what} a thread: {error}")));
        let Opened { id, events } = opened?;
        Ok(CodexThread {
            server: self,
            id,
            events,
            turn: None,
            beginning: None,
            is_closed: false,
        })
    }

    fn takes_threads(&self) -> bool {
        !self.retired.load(Ordering::Relaxed) && self.is_running()
    }

    fn kill(&self) {
        self.retired.store(true, Ordering::Relaxed);
        // Before the threads read that it is gone.
        self.killed.store(true, Ordering::SeqCst);
        // Once its output has ended, its number can belong to another process.
        kill_child_group(self.leader.filter(|_| self.is_running()));
    }

    fn was_killed(&self) -> bool {
        self.killed.load(Ordering::SeqCst)
    }

    fn is_running(&self) -> bool {
        self.connection.wires.lock_unpoisoned().is_some()
    }

    /// How it ended and the last lines that it wrote, once its output is at its end.
    async fn ended(&self) -> (Option<ExitStatus>, Vec<String>) {
        let mut process = self.process.lock().await;
        let Some(process) = process.as_mut() else {
            return (None, Vec::new());
        };
        let status = timeout(END_LIMIT, process.child.wait()).await;
        let said = process.errors.take().await;
        (status.ok().and_then(Result::ok), said)
    }
}

impl Drop for Server {
    /// Codex ends by itself once its input is closed. Ended by force while it renews the sign-in, it
    /// would lose the new one (openai/codex#62688).
    fn drop(&mut self) {
        let Some(mut process) = self.process.get_mut().take() else {
            return;
        };
        let leader = self.leader;
        let end = async move {
            drop(process.writer);
            let is_over = timeout(END_LIMIT, process.child.wait()).await.is_ok();
            #[cfg(unix)]
            let _ = process.guard.kill().await;
            if !is_over {
                kill_child_group(leader);
            }
        };
        match tokio::runtime::Handle::try_current() {
            Ok(runtime) => drop(runtime.spawn(end)),
            // Dropped, its parts end it at once.
            Err(_) => drop(end),
        }
    }
}

/// A conversation with Codex. Dropped, it is closed.
pub(super) struct CodexThread {
    server: Arc<Server>,
    pub(super) id: CliSessionId,
    /// What Codex says of it, until the server is gone.
    pub(super) events: mpsc::UnboundedReceiver<Value>,
    /// The turn that runs.
    pub(super) turn: Option<String>,
    /// The turn that Codex was asked to begin, until it says so.
    beginning: Option<Answer>,
    is_closed: bool,
}

impl CodexThread {
    /// Whether it can take a turn, and the next one should go to it.
    pub(super) fn is_ready(&self) -> bool {
        !self.events.is_closed() && self.server.takes_threads()
    }

    /// May be dropped. To close the thread then ends the turn all the same.
    pub(super) async fn start_turn(&mut self, input: Value) -> std::io::Result<()> {
        let params = json!({ "threadId": self.id.as_str(), "environments": [], "input": input });
        self.beginning = Some(self.server.connection.begin_call("turn/start", &params)?);
        let wait_ms = CliTurnDeadlines::from_env().first_event_ms;
        let begun = timeout(Duration::from_millis(wait_ms), self.has_begun()).await;
        begun.unwrap_or_else(|_| {
            // Another turn must not wait as long for a server that answers nothing.
            self.retire_server();
            Err(std::io::Error::other(deadline_message(false, wait_ms)))
        })
    }

    async fn has_begun(&mut self) -> std::io::Result<()> {
        let Some(beginning) = &mut self.beginning else {
            return Ok(());
        };
        let begun = beginning.await.map_err(|_| ended()).flatten();
        self.beginning = None;
        self.turn = begun?
            .pointer("/turn/id")
            .and_then(Value::as_str)
            .map(ToOwned::to_owned);
        Ok(())
    }

    /// Sends a message into the turn that runs. Codex repeats `id` when the model gets it.
    pub(super) fn send(&self, input: &Value, id: Uuid) {
        let params = json!({
            "threadId": self.id.as_str(),
            "expectedTurnId": self.turn,
            "clientUserMessageId": id.to_string(),
            "input": input,
        });
        let thread = self.id.clone();
        let waiting = Waiting::Message { thread, id };
        // Without a server the turn is over, and its message goes to the next one.
        let _ = self
            .server
            .connection
            .ask("turn/steer", &params, Some(waiting));
    }

    /// Codex then says that the turn is over, as `interrupted`.
    pub(super) fn interrupt(&self) {
        if let Some(turn) = &self.turn {
            let params = json!({ "threadId": self.id.as_str(), "turnId": turn });
            let _ = self.server.connection.ask("turn/interrupt", &params, None);
        }
    }

    /// What is known of the limit that a turn of this thread has met.
    pub(super) fn met_limit(&self) -> MetLimit {
        let wires = self.server.connection.wires.lock_unpoisoned();
        wires
            .as_ref()
            .map(|wires| met_limit(&wires.limits))
            .unwrap_or_default()
    }

    /// The owner has to sign in again or uses another account, which a server that runs does not see.
    pub(super) fn retire_server(&self) {
        self.server.retired.store(true, Ordering::Relaxed);
    }

    /// Ends the process, also for the other conversations: it did what it must not be able to do.
    pub(super) fn kill_server(&self) {
        self.server.kill();
    }

    /// Whether Sigo ended the process by force, which another conversation can be the reason for.
    pub(super) fn server_was_killed(&self) -> bool {
        self.server.was_killed()
    }

    pub(super) async fn server_ended(&self) -> (Option<ExitStatus>, Vec<String>) {
        self.server.ended().await
    }

    fn begin_to_close(&mut self) {
        if !std::mem::replace(&mut self.is_closed, true) {
            self.interrupt();
            self.server.connection.close_thread(self.id.as_str());
        }
    }

    /// Returns once Codex writes no session file of it any more.
    pub(super) async fn close(mut self) {
        let closed = async {
            // A turn has its name from here, and without it nobody can end it.
            let _ = self.has_begun().await;
            self.begin_to_close();
            self.server.connection.until_closed(&self.id).await;
        };
        if timeout(END_LIMIT, closed).await.is_err() {
            self.server.kill();
            self.server.ended().await;
        }
    }
}

impl Drop for CodexThread {
    fn drop(&mut self) {
        self.begin_to_close();
    }
}

#[cfg(all(test, unix))]
mod tests {
    use std::os::unix::fs::PermissionsExt;
    use std::path::PathBuf;

    use super::super::prompt::Prompt;
    use super::super::session::{CliSession, SessionEvent};
    use super::*;
    use crate::turns::provider::{BrainToolSpec, FailureCode, ProviderStepOutcome};

    struct Folder(PathBuf);

    impl Drop for Folder {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    /// A conversation with a Codex whose turns are runs of `turn`.
    fn conversation(turn: &str) -> (Folder, Launch) {
        let folder = std::env::temp_dir().join(format!("sigo-codex-{}", Uuid::new_v4()));
        std::fs::create_dir(&folder).unwrap();
        let server = include_str!("../../../tests/test_bench/codex_app_server.py");
        for (name, text) in [("codex", server), ("turn", turn)] {
            let program = folder.join(name);
            std::fs::write(&program, text).unwrap();
            std::fs::set_permissions(program, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        let launch = Launch {
            adapter: "codex-app-server".to_owned(),
            executable_path: folder.join("codex").to_string_lossy().into_owned(),
            model_id: "default".parse().unwrap(),
            effort: None,
            system_prompt: "Answer.".to_owned(),
            tools: vec![BrainToolSpec {
                name: "bot_read".to_owned(),
                description: String::new(),
                parameters: json!({ "type": "object" }),
            }],
            persists: true,
            state_dir: folder.clone(),
        };
        (Folder(folder), launch)
    }

    async fn ends(session: &mut CliSession) -> ProviderStepOutcome {
        loop {
            if let SessionEvent::Ended(outcome) = session.next_event().await {
                return outcome;
            }
        }
    }

    const ASKS_A_TOOL: &str = r#"#!/bin/sh
cat > /dev/null
cd "$(dirname "$0")"
tool='{"type":"mcpToolCall","server":"sigo","tool":"bot_read"}'
echo '{"method":"item/started","params":{"item":'"$tool"'}}'
while [ ! -e late ] && [ ! -e go ]; do sleep 0.02; done
echo '{"method":"item/completed","params":{"item":'"$tool"'}}'
echo '{"method":"item/completed","params":{"item":{"type":"agentMessage","text":"Both."}}}'
"#;

    #[tokio::test]
    async fn a_message_joins_a_turn_while_a_tool_runs() {
        let (_folder, launch) = conversation(ASKS_A_TOOL);
        let servers = Arc::new(CodexServers::new());
        let mut session = CliSession::new(launch, &servers);
        session
            .start_turn(None, &Prompt::from("Look it up"), None)
            .await
            .unwrap();
        assert!(!session.takes_messages(), "no tool runs yet");
        while !session.takes_messages() {
            let heard = timeout(Duration::from_secs(1), session.next_event()).await;
            assert!(!matches!(heard, Ok(SessionEvent::Ended(_))));
        }
        session.send("late".parse().unwrap(), &Prompt::from("And this"));
        let taken = session.next_event().await;
        assert!(matches!(taken, SessionEvent::Taken(from) if from.as_str() == "late"));
        assert!(!session.takes_messages(), "the answer is being written");
        let ProviderStepOutcome::Completed { text, .. } = ends(&mut session).await else {
            panic!("the turn failed");
        };
        assert_eq!(text, "Both.");
        assert!(session.is_ready(), "the thread goes on");
    }

    #[tokio::test]
    async fn a_stop_ends_the_thread_and_not_the_server() {
        let (_folder, launch) = conversation(ASKS_A_TOOL);
        let servers = Arc::new(CodexServers::new());
        let mut other = CliSession::new(launch.clone(), &servers);
        other.prepare(None).await.unwrap();
        let mut session = CliSession::new(launch.clone(), &servers);
        let prompt = Prompt::from("Look it up");
        session.start_turn(None, &prompt, None).await.unwrap();
        session.stop();
        let outcome = ends(&mut session).await;
        assert!(matches!(
            outcome,
            ProviderStepOutcome::Aborted {
                cli_session_id: None,
                ..
            }
        ));
        assert!(!session.is_ready() && other.goes_on(&launch, None));

        // The server stays while it has a thread, and goes soon after the last one.
        servers.let_go(Duration::ZERO);
        assert!(servers.any_runs() && other.is_ready());
        other.close().await;
        servers.let_go(Duration::from_secs(60));
        assert!(servers.any_runs());
        servers.let_go(Duration::ZERO);
        assert!(!servers.any_runs());
    }

    #[test]
    fn a_limit_is_of_the_plan_unless_only_a_model_has_used_up_its_own() {
        let limit = |id: Value, primary: i64, secondary: i64| {
            json!({ "limitId": id, "rateLimitReachedType": null,
                "primary": { "usedPercent": primary, "resetsAt": 1_800_000_000 },
                "secondary": { "usedPercent": secondary, "resetsAt": 1_900_000_000 } })
        };
        let met = |limits: &[(&str, Value)]| {
            let limits = limits
                .iter()
                .map(|(id, limit)| ((*id).to_owned(), limit.clone()));
            let MetLimit {
                resets_at,
                is_of_model,
            } = met_limit(&limits.collect());
            (resets_at, is_of_model)
        };
        let plan = |primary, secondary| ("codex", limit(Value::Null, primary, secondary));
        let model = ("codex_fast", limit(json!("codex_fast"), 100, 3));
        assert_eq!(met(&[plan(100, 40)]), (Some(1_800_000_000_000), false));
        assert_eq!(met(&[plan(100, 100)]), (Some(1_900_000_000_000), false));
        assert_eq!(
            met(&[plan(80, 40), model.clone()]),
            (Some(1_800_000_000_000), true)
        );
        assert_eq!(
            met(&[plan(40, 100), model]),
            (Some(1_900_000_000_000), false)
        );
        assert_eq!(met(&[plan(80, 40)]), (None, false));
        assert_eq!(met(&[]), (None, false));
    }

    #[tokio::test]
    async fn an_unexpected_tool_ends_the_server_for_every_thread() {
        let (_folder, launch) = conversation(
            "#!/bin/sh\ncat > /dev/null\n\
             echo '{\"method\":\"item/started\",\"params\":{\"item\":{\"type\":\"commandExecution\"}}}'\n\
             sleep 20\n",
        );
        let servers = Arc::new(CodexServers::new());
        let mut other = CliSession::new(launch.clone(), &servers);
        other.prepare(None).await.unwrap();
        let mut session = CliSession::new(launch, &servers);
        let prompt = Prompt::from("Look it up");
        session.start_turn(None, &prompt, None).await.unwrap();
        let ProviderStepOutcome::Failed(failure) = ends(&mut session).await else {
            panic!("the turn went on");
        };
        assert_eq!(failure.failure_code, FailureCode::UnexpectedTool);
        assert!(!other.is_ready());
    }

    #[tokio::test]
    async fn a_thread_is_opened_again_only_after_it_was_closed() {
        let (_folder, launch) = conversation("#!/bin/sh\ncat > /dev/null\n");
        let servers = Arc::new(CodexServers::new());
        let mut session = CliSession::new(launch.clone(), &servers);
        let prompt = Prompt::from("Hello");
        session.start_turn(None, &prompt, None).await.unwrap();
        let ProviderStepOutcome::Completed { cli_session_id, .. } = ends(&mut session).await else {
            panic!("the turn failed");
        };
        // Dropped without a wait. The fake refuses a thread that is open.
        drop(session);
        let mut again = CliSession::new(launch, &servers);
        again.prepare(cli_session_id.as_ref()).await.unwrap();
        assert!(again.is_ready());
    }
}
