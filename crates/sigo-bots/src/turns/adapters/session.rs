//! One session with a subscription CLI (ADR-0032, ADR-0133).
//!
//! A [`CliSession`] takes one turn after another: [`start_turn`](CliSession::start_turn), and then
//! [`next_event`](CliSession::next_event) until [`SessionEvent::Ended`]. [`stop`](CliSession::stop)
//! ends the turn early, and the session goes on. While [`takes_messages`](CliSession::takes_messages),
//! a message can be [sent](CliSession::send) into the turn that runs. To close the session is to drop it, or to await
//! [`close`](CliSession::close) when its process has to be gone.
//!
//! Callers do not see what runs behind it. Claude Code keeps one process for all turns and reads
//! them from its input. Codex and Antigravity get a process for each turn, which resumes the session.
use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::process::ExitStatus;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::Value;
use sigo_types::id::{CliSessionId, ModelId, TurnId};
use sigo_types::sync::MutexExt;
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, ChildStdout};
use tokio::sync::mpsc;
use tokio::task::JoinSet;
use tokio::time::{Instant, sleep_until, timeout};

use super::launch::{PrivateDirectory, provider_command};
use super::mcp_bridge::{CliMcpBridge, McpToolExecutor};
use super::prompt::Prompt;
use super::{
    CliExit, CliOutput, CliTurnDeadlines, MAX_CLAUDE_EVENT_BYTES, STDERR_TAIL_LINES,
    UNEXPECTED_TOOL, build_cli_args, claude, codex, deadline_message, denied_message,
    keep_no_session, kill_child_group, signal_child, unexpected_tool,
};
use crate::turns::provider::{
    BrainToolSpec, ProviderStepOutcome, ProviderStreamEvent, ResolvedBrainTarget,
};

/// How long a CLI may take to end a turn that was stopped, or to exit after its last output.
const END_LIMIT: Duration = Duration::from_secs(3);
/// How long a CLI that answered may take to turn to a message that it has not taken yet.
const TAKE_LIMIT: Duration = Duration::from_secs(10);

/// What a process of a CLI is started with. Another value needs another process.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Launch {
    pub adapter: String,
    pub executable_path: String,
    pub model_id: ModelId,
    pub effort: Option<String>,
    /// The bridge of a process offers these for as long as the process lives.
    pub tools: Vec<BrainToolSpec>,
    /// Whether the CLI may write the session to a file, which it needs to resume it.
    pub persists: bool,
    pub state_dir: PathBuf,
}

impl Launch {
    /// `None` for a model that no CLI runs.
    pub(crate) fn of(
        target: &ResolvedBrainTarget,
        tools: Vec<BrainToolSpec>,
        persists: bool,
        state_dir: &Path,
    ) -> Option<Self> {
        let ResolvedBrainTarget::SubscriptionCli {
            adapter,
            executable_path,
            model_id,
            effort,
            ..
        } = target
        else {
            return None;
        };
        Some(Self {
            adapter: adapter.clone(),
            executable_path: executable_path.clone(),
            model_id: model_id.clone(),
            effort: effort.clone(),
            tools,
            persists,
            state_dir: state_dir.to_owned(),
        })
    }

    fn is_claude(&self) -> bool {
        self.adapter == "claude-agent-sdk"
    }

    /// Whether one process takes all turns of a session.
    fn streams_input(&self) -> bool {
        self.is_claude()
    }
}

/// What a session does in a turn, in order. `Ended` is the last one.
pub(crate) enum SessionEvent {
    /// The CLI writes to this session from now on.
    Session(CliSessionId),
    /// The CLI confirmed what was [sent](CliSession::send) under this name: the model reads it in this
    /// turn. What it writes from now on can answer it.
    Taken(TurnId),
    Progress(ProviderStreamEvent),
    Ended(ProviderStepOutcome),
}

pub(crate) struct CliSession {
    launch: Launch,
    /// What the running process holds.
    id: Option<CliSessionId>,
    process: Option<Process>,
    turn: Turn,
}

impl CliSession {
    /// Starts nothing yet.
    pub(crate) fn new(launch: Launch) -> Self {
        Self {
            launch,
            id: None,
            process: None,
            turn: Turn::new(None, false),
        }
    }

    /// Starts the process before there is a turn for it. Without one that takes all turns of a session
    /// nothing is started.
    pub(crate) async fn start_ahead(launch: Launch) -> std::io::Result<Option<Self>> {
        if !launch.streams_input() {
            return Ok(None);
        }
        let mut session = Self::new(launch);
        let process = Process::start(&session.launch, None, &Prompt::default()).await?;
        session.process = Some(process);
        Ok(Some(session))
    }

    /// Whether the next turn of the session `id` can go on in the process that runs. One that was
    /// started ahead has none yet and takes the first turn of a new session.
    pub(crate) fn goes_on(&mut self, launch: &Launch, id: Option<&CliSessionId>) -> bool {
        self.launch == *launch && self.id.as_ref() == id && self.is_ready()
    }

    /// Whether a process waits for another turn.
    pub(crate) fn is_ready(&mut self) -> bool {
        let process = self.process.as_mut();
        process.is_some_and(|process| matches!(process.child.try_wait(), Ok(None)))
    }

    /// Hands a turn to the CLI. `prompt` is what the session `resume` does not hold yet, or everything
    /// without one. `tools` runs the calls of this turn and of no other.
    pub(super) async fn start_turn(
        &mut self,
        resume: Option<&CliSessionId>,
        prompt: &Prompt,
        tools: Option<Arc<dyn McpToolExecutor>>,
    ) -> std::io::Result<()> {
        if self.launch.is_claude() {
            let declared = self.launch.tools.iter().map(|tool| tool.name.as_str());
            let denied = claude::owner_denials(&declared.collect()).await?;
            if !denied.is_empty() {
                return Err(std::io::Error::other(denied_message(&denied)));
            }
        }
        let goes_on = self.process.is_some();
        self.turn = Turn::new(resume.cloned(), goes_on);
        self.id = resume.cloned();
        let process = match &mut self.process {
            Some(process) => process,
            none => none.insert(Process::start(&self.launch, resume, prompt).await?),
        };
        if let Some(bridge) = &process.bridge {
            let begun = bridge.begin_turn(tools).await;
            if goes_on && begun.is_err() {
                self.turn.over = Some(Over::Broken);
                return Ok(());
            }
            begun?;
        }
        process.say(match self.launch.adapter.as_str() {
            "claude-agent-sdk" => claude::user_message(prompt, uuid::Uuid::new_v4()),
            "codex-app-server" => codex::prompt_text(prompt),
            _ => String::new(),
        });
        if !self.launch.streams_input() {
            process.input = None;
        }
        Ok(())
    }

    /// Whether a message that is sent now most likely reaches the model before it writes its answer:
    /// the CLI can take one, and a tool runs. While an answer is being written it is `false`, because
    /// both CLIs then write the answer again. Always `false` for a CLI that takes no message in a turn.
    pub(crate) fn takes_messages(&self) -> bool {
        self.process.is_some()
            && self.turn.over.is_none()
            && self.turn.stopped_at.is_none()
            && self.launch.is_claude()
            && self.turn.phase == Phase::TakenUp
            && self.turn.output.claude.has_open_tool()
    }

    /// Sends a message into the turn that runs, once. `from` names it until [`SessionEvent::Taken`].
    ///
    /// The tool can end before the CLI reads the message. The CLI then takes it right after the answer,
    /// and the turn goes on until that is done: both texts are in its outcome, in their order. When the
    /// turn ends without `Taken`, the model never read the message in it, and the session is closed, so
    /// that it cannot do so later. The caller then gives it to another turn.
    pub(super) fn send(&mut self, from: TurnId, message: &Prompt) {
        let Some(process) = &self.process else {
            return;
        };
        let id = uuid::Uuid::new_v4();
        self.turn.sent.push((id, from));
        process.say(claude::user_message(message, id));
    }

    /// Asks the CLI to end the turn now. Events still come until `Ended`.
    pub(crate) fn stop(&mut self) {
        let Some(process) = &mut self.process else {
            return;
        };
        if self.turn.stopped_at.is_some() {
            return;
        }
        self.turn.stopped_at = Some(Instant::now());
        if self.turn.over.is_some() {
            return;
        }
        if !self.launch.streams_input() {
            signal_child(process.child.id(), &self.launch.adapter);
            self.turn.over = Some(Over::Exits);
        } else if self.turn.phase == Phase::TakenUp {
            self.turn.interrupt(process);
        }
        // Claude Code confirms an interrupt that comes before it took up the turn, and then runs the
        // turn. So it is sent once the turn has begun.
    }

    /// The next thing that happened in the turn. It may be dropped and called again, and nothing is
    /// lost. Not to be called after `Ended`.
    pub(crate) async fn next_event(&mut self) -> SessionEvent {
        loop {
            if let Some(id) = self.turn.began.take() {
                return SessionEvent::Session(id);
            }
            if let Some(from) = self.turn.taken.pop_front() {
                return SessionEvent::Taken(from);
            }
            if let Some(event) = self.turn.output.events.pop_front() {
                self.turn.saw_tool |= matches!(event, ProviderStreamEvent::ToolStarted { .. });
                return SessionEvent::Progress(event);
            }
            if self.turn.over.is_some() {
                let unfinished = self.turn.output.claude.finish_tools();
                if !unfinished.is_empty() {
                    self.turn.output.events.extend(unfinished);
                    continue;
                }
                return SessionEvent::Ended(self.end_turn().await);
            }
            self.read().await;
        }
    }

    /// Ends the process, and returns once it is gone and writes no session file any more. What it
    /// wrote before its last event is complete.
    pub(crate) async fn close(mut self) {
        if let Some(mut process) = self.process.take() {
            process.end(Duration::ZERO).await;
        }
    }

    async fn read(&mut self) {
        let Some(process) = &mut self.process else {
            self.turn.over = Some(Over::Broken);
            return;
        };
        let (at, late) = self.turn.deadline();
        let read = tokio::select! {
            biased;
            read = process.stdout.read_until(b'\n', &mut process.line) => Some(read),
            () = sleep_until(at) => None,
        };
        match read {
            None => {
                self.turn.timed_out = late;
                self.turn.over = Some(Over::Broken);
            }
            Some(Err(_)) => self.turn.over = Some(Over::Exits),
            Some(Ok(_)) if process.line.is_empty() => self.turn.over = Some(Over::Exits),
            Some(Ok(_)) => {
                let line = std::mem::take(&mut process.line);
                self.turn.heard_at = Instant::now();
                self.turn.take_line(&line, &self.launch, process);
            }
        }
    }

    async fn end_turn(&mut self) -> ProviderStepOutcome {
        let mut exit = CliExit::default();
        if let Some(process) = &mut self.process {
            if let Some(bridge) = &process.bridge {
                // A CLI that crashed may not have told of its call.
                self.turn.saw_tool |= bridge.ran_tool();
                bridge.end_turn().await;
            }
            let stays = matches!(self.turn.over, Some(Over::Answered))
                && self.launch.streams_input()
                && self.turn.sent.is_empty()
                && self.turn.output.can_go_on(self.turn.stopped_at.is_some())
                && process.directory.clear().is_ok();
            if stays {
                process.errors.lines.lock_unpoisoned().clear();
            } else {
                let may_exit = matches!(self.turn.over, Some(Over::Exits));
                let grace = if may_exit { END_LIMIT } else { Duration::ZERO };
                exit.status = process.end(grace).await;
                exit.output_tail = process.errors.take().await;
                self.process = None;
            }
        }
        exit.can_start_again = self.turn.goes_on && !self.turn.saw_tool;
        exit.timed_out = self.turn.timed_out.take();
        exit.stopped = self.turn.stopped_at.is_some();
        exit.session_stays = self.process.is_some();
        let mut output = std::mem::take(&mut self.turn.output);
        if !self.turn.sent.is_empty() {
            // Its file can hold what the model did not read.
            output.captured_session_id = None;
        }
        self.id.clone_from(&output.captured_session_id);
        output.finish(&self.launch, exit)
    }
}

/// Why no more output belongs to a turn.
enum Over {
    /// The CLI said that it is done.
    Answered,
    /// It ends by itself.
    Exits,
    /// It has to be ended.
    Broken,
}

/// How far a CLI that streams its input came with a turn.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Phase {
    Sent,
    TakenUp,
    Done,
}

struct Turn {
    output: CliOutput,
    /// The process had a turn before this one.
    goes_on: bool,
    saw_tool: bool,
    began: Option<CliSessionId>,
    phase: Phase,
    heard_at: Instant,
    timed_out: Option<(&'static str, String)>,
    stopped_at: Option<Instant>,
    /// The ID of the request to interrupt the turn, until the CLI answered it.
    interrupt: Option<String>,
    over: Option<Over>,
    /// What the CLI has not confirmed, in order, with the ID that its event has.
    sent: Vec<(uuid::Uuid, TurnId)>,
    taken: VecDeque<TurnId>,
}

impl Turn {
    fn new(resume: Option<CliSessionId>, goes_on: bool) -> Self {
        Self {
            output: CliOutput {
                captured_session_id: resume,
                ..CliOutput::default()
            },
            goes_on,
            saw_tool: false,
            began: None,
            phase: Phase::Sent,
            heard_at: Instant::now(),
            timed_out: None,
            stopped_at: None,
            interrupt: None,
            over: None,
            sent: Vec::new(),
            taken: VecDeque::new(),
        }
    }

    /// When to give up, and what to say then.
    fn deadline(&self) -> (Instant, Option<(&'static str, String)>) {
        if let Some(at) = self.stopped_at {
            return (at + END_LIMIT, None);
        }
        if self.phase == Phase::Done {
            return (self.heard_at + TAKE_LIMIT, None);
        }
        let deadlines = CliTurnDeadlines::from_env();
        let is_idle = self.output.saw_first_content_event;
        let (code, wait_ms) = if is_idle {
            ("idle_timeout", deadlines.idle_ms)
        } else {
            ("first_event_timeout", deadlines.first_event_ms)
        };
        let message = deadline_message(is_idle, wait_ms);
        let at = self.heard_at + Duration::from_millis(wait_ms);
        (at, Some((code, message)))
    }

    fn interrupt(&mut self, process: &Process) {
        let id = uuid::Uuid::new_v4().to_string();
        process.say(claude::interrupt(&id));
        self.interrupt = Some(id);
    }

    fn breaks(&mut self, code: &'static str, message: &str) {
        self.output.terminal_error = Some((code, message.to_owned(), false, None));
        self.over = Some(Over::Broken);
    }

    fn take_line(&mut self, line: &[u8], launch: &Launch, process: &Process) {
        let is_claude = launch.is_claude();
        let text = String::from_utf8_lossy(line);
        let text = text.trim();
        if text.is_empty() {
            return;
        }
        let event = serde_json::from_str::<Value>(text).ok();
        let event = event.filter(|_| !is_claude || line.len() <= MAX_CLAUDE_EVENT_BYTES);
        let Some(event) = event else {
            if is_claude {
                let message = "Claude CLI produced an invalid or oversized stream event.";
                self.breaks("model_error", message);
            } else {
                self.output.saw_first_content_event = true;
                self.output.say(text);
            }
            return;
        };
        let claude_event = event.get("type").and_then(Value::as_str);
        let claude_event = claude_event.filter(|_| is_claude);
        if claude_event == Some("control_response") {
            let answered = event
                .pointer("/response/request_id")
                .and_then(Value::as_str);
            if answered.is_some() && answered == self.interrupt.as_deref() {
                self.interrupt = None;
                self.ends_with_its_result();
            }
            return;
        }

        let session = ["session_id", "cliSessionId", "thread_id", "conversation_id"]
            .iter()
            .find_map(|name| event.get(name))
            .and_then(Value::as_str)
            .and_then(|id| id.parse::<CliSessionId>().ok())
            .filter(|id| !id.as_str().is_empty());
        if session.is_some() && session != self.output.captured_session_id {
            self.began.clone_from(&session);
            self.output.captured_session_id = session;
        }
        let allowed = launch.tools.iter().map(|tool| tool.name.as_str()).collect();
        if unexpected_tool(&launch.adapter, &event, &allowed) {
            let message =
                "The agent used a tool outside this turn. Choose another model and try again.";
            self.breaks(UNEXPECTED_TOOL, message);
            return;
        }
        if self.output.accept_antigravity(&event) {
            return;
        }
        if !self.output.accept_event(&event, is_claude, &allowed) {
            self.over = Some(Over::Broken);
            return;
        }
        if is_claude
            && let Some(id) = claude::taken_up(&event)
            && let Some(at) = self.sent.iter().position(|(sent, _)| *sent == id)
        {
            self.taken.push_back(self.sent.remove(at).1);
            if !self.output.accumulated_text.is_empty() {
                self.output.before_next_text = "\n\n";
            }
            self.output.terminal_done = false;
        }
        let subtype = event.get("subtype").and_then(Value::as_str);
        if claude_event == Some("system") && subtype == Some("init") {
            self.phase = Phase::TakenUp;
            if self.stopped_at.is_some() && self.interrupt.is_none() {
                self.interrupt(process);
            }
        }
        if claude_event == Some("result") {
            self.phase = Phase::Done;
            self.ends_with_its_result();
        }
    }

    /// An answer to an interrupt that is still to come would be read in the next turn.
    fn ends_with_its_result(&mut self) {
        // Without an error Claude Code goes on with the messages that came too late for the answer.
        let goes_on = !self.sent.is_empty()
            && self.stopped_at.is_none()
            && self.output.terminal_error.is_none();
        if self.phase == Phase::Done && self.interrupt.is_none() && !goes_on {
            self.over = Some(Over::Answered);
        }
    }
}

/// A CLI that runs, and everything that lives as long as it does.
struct Process {
    child: Child,
    /// Ends the CLI when this Runtime is killed.
    #[cfg(unix)]
    guard: Option<Child>,
    /// Without it the CLI reads the end of its input.
    input: Option<mpsc::UnboundedSender<String>>,
    _writer: JoinSet<()>,
    stdout: BufReader<ChildStdout>,
    line: Vec<u8>,
    errors: Errors,
    bridge: Option<CliMcpBridge>,
    directory: PrivateDirectory,
}

impl Process {
    async fn start(
        launch: &Launch,
        resume: Option<&CliSessionId>,
        prompt: &Prompt,
    ) -> std::io::Result<Self> {
        let directory = PrivateDirectory::create(&launch.state_dir)?;
        let bridge = if launch.tools.is_empty() {
            None
        } else {
            Some(CliMcpBridge::start(launch.tools.clone(), directory.bridge_config()).await?)
        };
        let mut args = build_cli_args(launch, resume, bridge.as_ref(), prompt);
        if launch.adapter == "codex-app-server" {
            codex::write_pictures(prompt, &directory.0).await?;
        }
        if !launch.persists {
            keep_no_session(&launch.adapter, &mut args)?;
        }
        let mut command = provider_command(&launch.executable_path, &args, bridge.as_ref());
        if launch.is_claude() {
            claude::set_environment(&mut command, &directory.0);
        }
        let mut child = command.current_dir(&directory.0).spawn()?;
        let missing = || std::io::Error::other("The CLI has no pipes.");
        let stdin = child.stdin.take().ok_or_else(missing)?;
        let stdout = child.stdout.take().ok_or_else(missing)?;
        let stderr = child.stderr.take().ok_or_else(missing)?;
        // Unbounded: a turn has its prompt, its stop and what the owner says meanwhile, and one turn
        // runs at a time.
        let (input, lines) = mpsc::unbounded_channel();
        let mut writer = JoinSet::new();
        writer.spawn(write_input(stdin, lines));
        #[cfg_attr(not(unix), expect(unused_mut, reason = "only Unix has a guard"))]
        let mut process = Self {
            child,
            #[cfg(unix)]
            guard: None,
            input: Some(input),
            _writer: writer,
            stdout: BufReader::new(stdout),
            line: Vec::new(),
            errors: Errors::read(stderr),
            bridge,
            directory,
        };
        #[cfg(unix)]
        if let Some(leader) = process.child.id() {
            process.guard = Some(super::launch::guard(leader)?);
        }
        Ok(process)
    }

    /// Pictures do not fit into the pipe. Written beside the reading, they hold up neither a stop nor
    /// a deadline when the CLI does not read them.
    fn say(&self, input: String) {
        if let Some(lines) = &self.input {
            // A CLI that is gone is noticed at the end of its output.
            let _ = lines.send(input);
        }
    }

    /// Waits until the process is gone, and ends it after `grace`.
    async fn end(&mut self, grace: Duration) -> Option<ExitStatus> {
        if let Ok(status) = timeout(grace, self.child.wait()).await {
            return status.ok();
        }
        kill_child_group(self.child.id());
        let _ = self.child.start_kill();
        self.child.wait().await.ok()
    }
}

impl Drop for Process {
    fn drop(&mut self) {
        #[cfg(unix)]
        drop(self.guard.take());
        // `None` once its exit was seen.
        kill_child_group(self.child.id());
    }
}

async fn write_input(mut stdin: ChildStdin, mut lines: mpsc::UnboundedReceiver<String>) {
    while let Some(line) = lines.recv().await {
        if stdin.write_all(line.as_bytes()).await.is_err() {
            return;
        }
    }
}

/// The last lines that a CLI wrote to stderr. They are read all the time, or the CLI would wait.
struct Errors {
    lines: Arc<Mutex<VecDeque<String>>>,
    reader: JoinSet<()>,
}

impl Errors {
    fn read(stderr: impl AsyncRead + Send + Unpin + 'static) -> Self {
        let lines = Arc::<Mutex<VecDeque<String>>>::default();
        let mut reader = JoinSet::new();
        let kept = Arc::clone(&lines);
        reader.spawn(async move {
            let mut stderr = BufReader::new(stderr);
            let mut line = Vec::new();
            while stderr
                .read_until(b'\n', &mut line)
                .await
                .is_ok_and(|n| n > 0)
            {
                let text = String::from_utf8_lossy(&line).trim_end().to_owned();
                line.clear();
                if !text.is_empty() {
                    let mut kept = kept.lock_unpoisoned();
                    if kept.len() == STDERR_TAIL_LINES {
                        kept.pop_front();
                    }
                    kept.push_back(text);
                }
            }
        });
        Self { lines, reader }
    }

    /// After the end of the process.
    async fn take(&mut self) -> Vec<String> {
        let _ = timeout(Duration::from_millis(500), self.reader.join_next()).await;
        self.lines.lock_unpoisoned().drain(..).collect()
    }
}
