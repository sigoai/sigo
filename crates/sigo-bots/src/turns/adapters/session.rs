//! One session with a subscription CLI (ADR-0032, ADR-0133).
//!
//! A [`CliSession`] takes one turn after another: [`start_turn`](CliSession::start_turn), and then
//! [`next_event`](CliSession::next_event) until [`SessionEvent::Ended`]. [`stop`](CliSession::stop)
//! ends the turn early, and the session goes on. While [`takes_messages`](CliSession::takes_messages),
//! a message can be [sent](CliSession::send) into the turn that runs. To close the session is to drop it, or to await
//! [`close`](CliSession::close) when its process has to be gone.
//!
//! Callers do not see what runs behind it. Claude Code keeps one process for all turns and reads
//! them from its input. Codex has a thread in the one server that all its sessions share. Antigravity
//! gets a process for each turn, which resumes the session.
use std::collections::VecDeque;
use std::path::PathBuf;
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

use super::claude::{ForeignCalls, ForeignTool};
use super::codex_server::{CodexServers, CodexThread};
use super::launch::{PrivateDirectory, provider_command};
use super::mcp_bridge::{CliMcpBridge, McpToolExecutor};
use super::prompt::Prompt;
use super::{
    CliExit, CliOutput, CliTurnDeadlines, MAX_CLAUDE_EVENT_BYTES, STDERR_TAIL_LINES, WhenLost,
    build_cli_args, claude, codex, deadline_message, denied_message, keep_no_session,
    kill_child_group, shows_text_as_written, signal_child, unexpected_tool,
};
use crate::turns::provider::{
    BrainToolSpec, FailureCode, ProviderStepOutcome, ProviderStreamEvent,
};

/// How long a CLI may take to end a turn that was stopped, or to exit after its last output.
pub(super) const END_LIMIT: Duration = Duration::from_secs(3);
/// How long a CLI that answered may take to turn to a message that it has not taken yet.
const TAKE_LIMIT: Duration = Duration::from_secs(10);

const UNREACHED_WORDS: &str = "The model could not be reached for several minutes. Check the \
    network of this computer, then try again.";
const UNEXPECTED_TOOL_WORDS: &str =
    "The agent used a tool outside this turn. Choose another model and try again.";

/// What a process of a CLI is started with. Another value needs another process.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Launch {
    pub adapter: String,
    pub executable_path: String,
    pub model_id: ModelId,
    pub effort: Option<String>,
    /// What stands above every message of a thread of Codex. Empty for the others.
    pub system_prompt: String,
    /// The bridge of a process offers these for as long as the process lives.
    pub tools: Vec<BrainToolSpec>,
    /// Whether the CLI may write the session to a file, which it needs to resume it.
    pub persists: bool,
    pub state_dir: PathBuf,
}

impl Launch {
    /// What a CLI is started with of the system prompt. The others than Codex read it in the prompt. Their
    /// process goes on when it changes, as it does with each note in Memory.
    pub(crate) fn instructions(adapter: &str, system_prompt: String) -> String {
        if adapter == "codex-app-server" {
            system_prompt
        } else {
            String::new()
        }
    }

    fn is_claude(&self) -> bool {
        self.adapter == "claude-agent-sdk"
    }

    pub(crate) fn is_codex(&self) -> bool {
        self.adapter == "codex-app-server"
    }

    /// Whether one process takes all turns of a session.
    fn streams_input(&self) -> bool {
        self.is_claude()
    }
}

/// What holds the session between its turns.
enum Running {
    Process(Box<Process>),
    Codex {
        thread: CodexThread,
        bridge: Option<CliMcpBridge>,
    },
}

impl Running {
    async fn start(
        launch: &Launch,
        servers: &CodexServers,
        resume: Option<&CliSessionId>,
        prompt: &Prompt,
    ) -> std::io::Result<Self> {
        if !launch.is_codex() {
            let process = Process::start(launch, resume, prompt).await?;
            return Ok(Self::Process(Box::new(process)));
        }
        let bridge = if launch.tools.is_empty() {
            None
        } else {
            Some(CliMcpBridge::start(launch.tools.clone(), None).await?)
        };
        let thread = servers.open(launch, resume, bridge.as_ref()).await?;
        Ok(Self::Codex { thread, bridge })
    }

    fn bridge(&self) -> Option<&CliMcpBridge> {
        match self {
            Self::Process(process) => process.bridge.as_ref(),
            Self::Codex { bridge, .. } => bridge.as_ref(),
        }
    }

    fn is_ready(&mut self) -> bool {
        match self {
            Self::Process(process) => matches!(process.child.try_wait(), Ok(None)),
            Self::Codex { thread, .. } => thread.is_ready(),
        }
    }

    async fn close(self) {
        match self {
            Self::Process(mut process) => drop(process.end(Duration::ZERO).await),
            Self::Codex { thread, .. } => thread.close().await,
        }
    }
}

enum Heard {
    Line(Vec<u8>),
    Event(Value),
    End,
}

impl Running {
    /// May be dropped and called again, and nothing is lost.
    async fn hear(&mut self) -> Heard {
        match self {
            Self::Process(process) => {
                let read = process.stdout.read_until(b'\n', &mut process.line).await;
                if read.is_err() || process.line.is_empty() {
                    return Heard::End;
                }
                Heard::Line(std::mem::take(&mut process.line))
            }
            Self::Codex { thread, .. } => {
                thread.events.recv().await.map_or(Heard::End, Heard::Event)
            }
        }
    }
}

/// What a session does in a turn, in order. `Ended` is the last one.
pub(crate) enum SessionEvent {
    /// The CLI writes to this session from now on.
    Session(CliSessionId),
    /// The CLI confirmed what was [sent](CliSession::send) under this name: the model reads it in this
    /// turn. What it writes from now on can answer it.
    Taken(TurnId),
    /// From now on the session [takes messages](CliSession::takes_messages), also one that came before.
    Open,
    Progress(ProviderStreamEvent),
    Ended(ProviderStepOutcome),
}

pub(crate) struct CliSession {
    launch: Launch,
    servers: Arc<CodexServers>,
    /// The session that is held. None before the first turn of a new one.
    id: Option<CliSessionId>,
    running: Option<Running>,
    /// What runs has had a turn.
    was_used: bool,
    turn: Turn,
}

impl CliSession {
    /// Starts nothing yet.
    pub(crate) fn new(launch: Launch, servers: &Arc<CodexServers>) -> Self {
        Self {
            launch,
            servers: Arc::clone(servers),
            id: None,
            running: None,
            was_used: false,
            turn: Turn::new(None, false),
        }
    }

    /// Whether the next turn of the session `id` can go on in what runs. `None` is a new session, so
    /// only one that was prepared and had no turn yet can take it.
    pub(crate) fn goes_on(&mut self, launch: &Launch, id: Option<&CliSessionId>) -> bool {
        self.launch == *launch && self.id.as_ref() == id && self.is_ready()
    }

    /// Whether a process of its own runs for a turn that nobody has asked for yet.
    pub(crate) fn is_ahead(&self) -> bool {
        !self.was_used && matches!(self.running, Some(Running::Process(_)))
    }

    /// Whether what runs waits for another turn.
    pub(crate) fn is_ready(&mut self) -> bool {
        self.running.as_mut().is_some_and(Running::is_ready)
    }

    /// Gets ready for a turn that may come, without a model. Nothing happens for a CLI that has a
    /// process for each turn. Returns the session that Codex writes to from now on, which has no turn
    /// yet that could tell of it. Claude Code writes none before its first turn.
    pub(crate) async fn prepare(
        &mut self,
        resume: Option<&CliSessionId>,
    ) -> std::io::Result<Option<CliSessionId>> {
        if !self.launch.is_codex() && !self.launch.streams_input() {
            return Ok(None);
        }
        let nothing = Prompt::nothing();
        let running = Running::start(&self.launch, &self.servers, resume, &nothing).await?;
        let opened = match &running {
            Running::Codex { thread, .. } => Some(thread.id.clone()),
            Running::Process(_) => None,
        };
        self.running = Some(running);
        self.id = resume.cloned();
        Ok(opened)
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
        let goes_on = self.running.is_some();
        self.was_used = true;
        self.turn = Turn::new(resume.cloned(), goes_on);
        self.id = resume.cloned();
        let running = match &mut self.running {
            Some(running) => running,
            none => none.insert(Running::start(&self.launch, &self.servers, resume, prompt).await?),
        };
        if let Some(bridge) = running.bridge() {
            let begun = bridge.begin_turn(tools).await;
            if goes_on && begun.is_err() {
                self.turn.over = Some(Over::Broken);
                return Ok(());
            }
            begun?;
        }
        match running {
            Running::Process(process) => {
                if self.launch.is_claude() {
                    process.say(claude::user_message(prompt, uuid::Uuid::new_v4()));
                }
                if !self.launch.streams_input() {
                    process.input = None;
                }
            }
            Running::Codex { thread, .. } => {
                self.turn.output.captured_session_id = Some(thread.id.clone());
                self.turn.began = Some(thread.id.clone());
                let begun = thread.start_turn(codex::turn_input(prompt)).await;
                if (goes_on || thread.server_was_killed()) && begun.is_err() {
                    self.turn.over = Some(Over::Broken);
                    return Ok(());
                }
                begun?;
            }
        }
        Ok(())
    }

    /// Whether a message that is sent now most likely reaches the model before it writes its answer:
    /// the CLI can take one, and a tool runs. While an answer is being written it is `false`, because
    /// both CLIs then write the answer again. Always `false` for a CLI that takes no message in a turn.
    pub(crate) fn takes_messages(&self) -> bool {
        if self.turn.over.is_some() || self.turn.stopped_at.is_some() {
            return false;
        }
        match &self.running {
            Some(Running::Codex { .. }) => self.turn.output.open_calls > 0,
            Some(Running::Process(_)) => {
                self.launch.is_claude()
                    && self.turn.phase == Phase::TakenUp
                    && self.turn.output.claude.has_open_tool()
            }
            None => false,
        }
    }

    /// Sends a message into the turn that runs, once. `from` names it until [`SessionEvent::Taken`].
    ///
    /// The tool can end before the CLI reads the message. The CLI then takes it right after the answer,
    /// and the turn goes on until that is done: both texts are in its outcome, in their order. When the
    /// turn ends without `Taken`, the model never read the message in it, and the session is closed, so
    /// that it cannot do so later. The caller then gives it to another turn.
    pub(super) fn send(&mut self, from: TurnId, message: &Prompt) {
        let id = uuid::Uuid::new_v4();
        match &self.running {
            Some(Running::Process(process)) => process.say(claude::user_message(message, id)),
            Some(Running::Codex { thread, .. }) => thread.send(&codex::turn_input(message), id),
            None => return,
        }
        self.turn.sent.push((id, from));
    }

    /// Asks the CLI to end the turn now. Events still come until `Ended`.
    pub(crate) fn stop(&mut self) {
        let Some(running) = &mut self.running else {
            return;
        };
        if self.turn.stopped_at.is_some() {
            return;
        }
        self.turn.stopped_at = Some(Instant::now());
        if self.turn.over.is_some() {
            return;
        }
        match running {
            Running::Codex { thread, .. } => thread.interrupt(),
            Running::Process(process) if !self.launch.streams_input() => {
                signal_child(process.child.id());
                self.turn.over = Some(Over::Exits);
            }
            Running::Process(process) if self.turn.phase == Phase::TakenUp => {
                self.turn.interrupt(process);
            }
            Running::Process(_) => {}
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
                self.turn.saw_tool |= matches!(event, ProviderStreamEvent::ToolStarted);
                self.turn.said_something |= matches!(event, ProviderStreamEvent::TextDelta(_));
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
            let was_open = self.takes_messages();
            self.read().await;
            if !was_open && self.takes_messages() {
                return SessionEvent::Open;
            }
        }
    }

    /// Ends the process, and returns once it is gone and writes no session file any more. What it
    /// wrote before its last event is complete.
    pub(crate) async fn close(mut self) {
        if let Some(running) = self.running.take() {
            running.close().await;
        }
    }

    async fn read(&mut self) {
        let Some(running) = &mut self.running else {
            self.turn.over = Some(Over::Broken);
            return;
        };
        let (at, late) = self.turn.deadline();
        let heard = tokio::select! {
            biased;
            heard = running.hear() => heard,
            () = sleep_until(at) => {
                self.turn.timed_out = late;
                self.turn.over = Some(Over::Broken);
                return;
            }
        };
        self.turn.heard_at = Instant::now();
        match (heard, running) {
            (Heard::Line(line), Running::Process(process)) => {
                self.turn.take_line(&line, &self.launch, process);
            }
            (Heard::Event(event), Running::Codex { thread, .. }) => {
                self.turn.take_codex(&event, &self.launch, thread);
            }
            _ => self.turn.over = Some(Over::Exits),
        }
    }

    async fn end_turn(&mut self) -> ProviderStepOutcome {
        let mut exit = CliExit::default();
        if self.turn.foreign.any_open() {
            self.turn
                .breaks(FailureCode::UnexpectedTool, UNEXPECTED_TOOL_WORDS);
        }
        if let Some(mut running) = self.running.take() {
            if let Some(bridge) = running.bridge() {
                // A CLI that crashed may not have told of its call.
                self.turn.saw_tool |= bridge.end_turn().await;
            }
            if self.turn.can_go_on(&running, &self.launch) {
                self.running = Some(running);
            } else {
                self.turn.end(&mut running, &mut exit).await;
                running.close().await;
            }
        }
        let was_read = self.turn.said_something && shows_text_as_written(&self.launch.adapter);
        let did_nothing = !self.turn.saw_tool && !was_read;
        exit.when_lost = match exit.when_lost {
            // It says nothing about this turn, so that one starts again also when its session was new.
            WhenLost::EndedByAnother if !did_nothing => WhenLost::EndedByAnother,
            WhenLost::EndedByAnother => WhenLost::StartsAgain,
            _ if self.turn.goes_on && did_nothing => WhenLost::StartsAgain,
            _ => WhenLost::Fails,
        };
        exit.timed_out = self.turn.timed_out.take();
        exit.stopped = self.turn.stopped_at.is_some();
        exit.session_stays = self.running.is_some();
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
    said_something: bool,
    foreign: Box<ForeignCalls>,
    began: Option<CliSessionId>,
    phase: Phase,
    heard_at: Instant,
    timed_out: Option<(FailureCode, String)>,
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
            said_something: false,
            foreign: Box::default(),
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
    fn deadline(&self) -> (Instant, Option<(FailureCode, String)>) {
        if let Some(at) = self.stopped_at {
            return (at + END_LIMIT, None);
        }
        if self.phase == Phase::Done {
            return (self.heard_at + TAKE_LIMIT, None);
        }
        let deadlines = CliTurnDeadlines::from_env();
        let is_idle = self.output.saw_first_content_event;
        let (code, wait_ms) = if is_idle {
            (FailureCode::IdleTimeout, deadlines.idle_ms)
        } else {
            (FailureCode::FirstEventTimeout, deadlines.first_event_ms)
        };
        let message = deadline_message(is_idle, wait_ms);
        let at = self.heard_at + Duration::from_millis(wait_ms);
        if let Some(unreachable) = &self.output.unreachable {
            let gives_up = unreachable.since + deadlines.unreachable;
            if gives_up < at {
                return (
                    gives_up,
                    Some((FailureCode::ModelError, UNREACHED_WORDS.to_owned())),
                );
            }
        }
        (at, Some((code, message)))
    }

    fn interrupt(&mut self, process: &Process) {
        let id = uuid::Uuid::new_v4().to_string();
        process.say(claude::interrupt(&id));
        self.interrupt = Some(id);
    }

    /// Whether the session holds the whole turn, and what runs can take the next one.
    fn can_go_on(&self, running: &Running, launch: &Launch) -> bool {
        let stopped = self.stopped_at.is_some();
        let answered = matches!(self.over, Some(Over::Answered)) && self.sent.is_empty();
        if !answered || !self.output.can_go_on(stopped) {
            return false;
        }
        match running {
            Running::Process(process) => {
                let goes_on = launch.streams_input() && process.directory.clear().is_ok();
                if goes_on {
                    process.errors.lines.lock_unpoisoned().clear();
                }
                goes_on
            }
            // Codex forgets what it wrote of a message that was stopped, and what a tool gave back.
            Running::Codex { .. } => !stopped,
        }
    }

    /// Ends what runs, as far as the turn has to know how it ended.
    async fn end(&self, running: &mut Running, exit: &mut CliExit) {
        let exits = matches!(self.over, Some(Over::Exits));
        match running {
            Running::Process(process) => {
                let grace = if exits { END_LIMIT } else { Duration::ZERO };
                exit.status = process.end(grace).await;
                exit.output_tail = process.errors.take().await;
            }
            Running::Codex { thread, .. } => {
                if thread.server_was_killed() {
                    exit.when_lost = WhenLost::EndedByAnother;
                }
                match &self.output.terminal_error {
                    Some((FailureCode::UnexpectedTool, ..)) => thread.kill_server(),
                    Some((FailureCode::AuthFailed | FailureCode::LimitReached, ..)) => {
                        thread.retire_server();
                    }
                    _ if exits => (exit.status, exit.output_tail) = thread.server_ended().await,
                    _ => {}
                }
            }
        }
    }

    /// The CLI took the message that was sent with `id`.
    fn takes_up(&mut self, id: uuid::Uuid) {
        if let Some(at) = self.sent.iter().position(|(sent, _)| *sent == id) {
            self.taken.push_back(self.sent.remove(at).1);
            self.output.answers_another_message();
            self.output.terminal_done = false;
        }
    }

    fn take_codex(&mut self, event: &Value, launch: &Launch, thread: &CodexThread) {
        let allowed = launch.tools.iter().map(|tool| tool.name.as_str()).collect();
        let meaning = self
            .output
            .accept_codex(event, thread.turn.as_deref(), &allowed);
        match meaning {
            codex::Meaning::GoesOn => {}
            codex::Meaning::Taken(id) => self.takes_up(id),
            codex::Meaning::Refused(id) => self.sent.retain(|(sent, _)| *sent != id),
            codex::Meaning::UnexpectedTool => {
                self.breaks(FailureCode::UnexpectedTool, UNEXPECTED_TOOL_WORDS);
            }
            codex::Meaning::Over => {
                if let Some((FailureCode::LimitReached, .., resets_at)) =
                    &mut self.output.terminal_error
                {
                    let met = thread.met_limit();
                    *resets_at = met.resets_at;
                    self.output.met_limit = met;
                }
                self.over = Some(Over::Answered);
            }
        }
    }

    fn breaks(&mut self, code: FailureCode, message: &str) {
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
                self.breaks(FailureCode::ModelError, message);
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
        let foreign = if is_claude {
            self.foreign.observe(&event, &allowed)
        } else {
            ForeignTool::Nothing
        };
        if foreign == ForeignTool::Ran || unexpected_tool(&launch.adapter, &event, &allowed) {
            self.breaks(FailureCode::UnexpectedTool, UNEXPECTED_TOOL_WORDS);
            return;
        }
        // The Bot does nothing with such a tool, so its name is no progress.
        if foreign == ForeignTool::Wanted && claude_event == Some("stream_event") {
            self.output.saw_first_content_event = true;
            return;
        }
        if self.output.accept_antigravity(&event) {
            return;
        }
        if !self.output.accept_event(&event, is_claude, &allowed) {
            self.over = Some(Over::Broken);
            return;
        }
        if is_claude && let Some(id) = claude::taken_up(&event) {
            self.takes_up(id);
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
        let mut directory = PrivateDirectory::create(&launch.state_dir)?;
        if launch.is_claude() {
            directory.of_claude();
        }
        let bridge = if launch.tools.is_empty() {
            None
        } else {
            Some(CliMcpBridge::start(launch.tools.clone(), Some(directory.bridge_config())).await?)
        };
        let mut args = build_cli_args(launch, resume, bridge.as_ref(), prompt);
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
        // One turn runs at a time.
        // Unbounded: a turn has its prompt, its stop and what the owner says meanwhile.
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

pub(super) async fn write_input(mut stdin: ChildStdin, mut lines: mpsc::UnboundedReceiver<String>) {
    while let Some(line) = lines.recv().await {
        if stdin.write_all(line.as_bytes()).await.is_err() {
            return;
        }
    }
}

/// The last lines that a CLI wrote to stderr. They are read all the time, or the CLI would wait.
pub(super) struct Errors {
    lines: Arc<Mutex<VecDeque<String>>>,
    reader: JoinSet<()>,
}

impl Errors {
    pub(super) fn read(stderr: impl AsyncRead + Send + Unpin + 'static) -> Self {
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
    pub(super) async fn take(&mut self) -> Vec<String> {
        let _ = timeout(Duration::from_millis(500), self.reader.join_next()).await;
        self.lines.lock_unpoisoned().drain(..).collect()
    }
}
