//! Chat from a terminal to a client and back, with a stand-in that draws and takes keys as Claude Code 2.1.358 does. Its
//! message field can also be that of Codex 0.179.0.

use std::fmt::Write as _;
use std::fs;
use std::io::Write as _;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use crate::ChatTerminal;
use crate::chat::{
    ChatQuestionAnswer, ChatRefusalCode, ChatRequest, ChatRequestKind, ChatRow, ChatStatus,
    ChatUnavailableReason, Input, Kind, StatusPhase as Phase,
};
use herdr_client::types::{AgentStatusState, BlockedKind};
use sigo_types::BoxFuture;
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

use crate::adapter::{AdapterPaths, TerminalFacts};
use crate::chats::{Chats, Lease};
use crate::constants::CLAUDE_CHAT_LABEL;
use crate::hooks::claude_permission_path;
use crate::log::tests::TestDir;
use crate::ports::{
    AccessPort, CallerContextPort, InboxPort, InputFailure, NativeCallerInput, TerminalPort,
};
use crate::session::{SETTLES_WITHIN, Typist};
use crate::updates::Snapshot;

const SESSION: &str = "f0fe98ac-0000-4000-8000-00000000000a";
const OTHER_SESSION: &str = "f0fe98ac-0000-4000-8000-00000000000c";
const CHAT_TOKEN: &str = "f0fe98ac-0000-4000-8000-00000000000b";

#[derive(Clone)]
struct Ask {
    text: &'static str,
    several: bool,
    options: &'static [&'static str],
}

#[derive(Default, Clone)]
struct Given {
    ticked: Vec<usize>,
    own: String,
}

enum Open {
    Field,
    Ask {
        asks: Vec<Ask>,
        given: Vec<Given>,
        page: usize,
        at: usize,
    },
    Permission {
        at: usize,
        amend: Option<String>,
    },
    Effort {
        at: usize,
    },
    Config,
}

const PERMISSION: &[&str] = &["Yes", "Yes, and switch to auto mode", "No"];

#[expect(
    clippy::struct_excessive_bools,
    reason = "each is one thing that a test switches"
)]
struct State {
    open: Open,
    draft: String,
    reports: AgentStatusState,
    since: i64,
    pressed: Vec<String>,
    /// What the agent was told: answers and messages.
    got: Vec<String>,
    effort: usize,
    /// How many options fit on the screen.
    fits: usize,
    /// It does not react to an interrupt.
    stubborn: bool,
    /// It draws nothing new after a key.
    frozen: Option<String>,
    /// Its message field is the one of Codex.
    codex: bool,
    /// Sigo started it with the hook that reports what it asks.
    hooked: bool,
    /// Core does not know the process of the agent yet.
    unnamed: bool,
    /// It exits after so many more looks at the screen, and its shell stays.
    exits_after: Option<u32>,
    /// The core gives no whole screen.
    unpainted: bool,
    /// `Enter` is lost, and the dialog is drawn again.
    loses_enter: bool,
    /// What the next looks show instead, while the agent draws itself again.
    redraws: Vec<String>,
}

struct Claude {
    home: TestDir,
    state: Mutex<State>,
    told: Mutex<Vec<mpsc::Sender<()>>>,
}

impl Claude {
    fn new() -> Arc<Self> {
        let home = TestDir::new();
        fs::create_dir_all(home.join("sessions")).unwrap();
        fs::create_dir_all(home.join("projects/-repo")).unwrap();
        fs::write(
            home.join("sessions/7.json"),
            format!(r#"{{"sessionId":"{SESSION}","version":"2.1.358","startedAt":5}}"#),
        )
        .unwrap();
        Arc::new(Self {
            home,
            state: Mutex::new(State {
                open: Open::Field,
                draft: String::new(),
                reports: AgentStatusState::Idle,
                since: 1,
                pressed: Vec::new(),
                got: Vec::new(),
                effort: 1,
                fits: 9,
                stubborn: false,
                frozen: None,
                codex: false,
                hooked: false,
                unnamed: false,
                exits_after: None,
                unpainted: false,
                loses_enter: false,
                redraws: Vec::new(),
            }),
            told: Mutex::default(),
        })
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap()
    }

    fn paths(&self) -> AdapterPaths {
        AdapterPaths {
            claude_home: self.home.to_path_buf(),
            codex_home: self.home.join("codex"),
            agy_home: self.home.join("agy"),
            opencode_data: self.home.join("opencode"),
            opencode_config: self.home.join("opencode-config"),
            reports: self.home.join("reports"),
        }
    }

    /// What the hook saves before the dialog shows. The screen wraps and moves in the same words.
    fn hook_reports(&self, command: &str) {
        self.state().hooked = true;
        let report = format!(
            r#"{{"hook_event_name":"PermissionRequest","session_id":"{SESSION}","tool_name":"Bash","tool_input":{{"command":"{command}","description":"Make a file"}}}}"#
        );
        let path = claude_permission_path(&self.paths().reports, CHAT_TOKEN).unwrap();
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        // As the hook does it.
        let written = path.with_extension("tmp");
        fs::write(&written, report).unwrap();
        fs::rename(written, path).unwrap();
    }

    /// Appends a record to the transcript, as the agent does.
    fn writes(&self, id: &str, role: &str, content: &str) {
        let path = self.home.join(format!("projects/-repo/{SESSION}.jsonl"));
        let mut file = fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(path)
            .unwrap();
        writeln!(
            file,
            r#"{{"type":"{role}","uuid":"{id}","timestamp":"2099-01-01T00:00:00.000Z","message":{{"id":"m-{id}","role":"{role}","content":{content}}}}}"#
        )
        .unwrap();
    }

    fn reports(&self, state: AgentStatusState) {
        let mut now = self.state();
        now.reports = state;
        now.since += 1;
        drop(now);
        for told in self.told.lock().unwrap().iter() {
            let _ = told.try_send(());
        }
    }

    fn asks(&self, asks: &[Ask]) {
        let questions: Vec<String> = asks
            .iter()
            .map(|ask| {
                let options: Vec<String> = ask
                    .options
                    .iter()
                    .map(|label| format!(r#"{{"label":"{label}","description":""}}"#))
                    .collect();
                format!(
                    r#"{{"question":"{}","header":"H","multiSelect":{},"options":[{}]}}"#,
                    ask.text,
                    ask.several,
                    options.join(",")
                )
            })
            .collect();
        self.writes(
            "ask",
            "assistant",
            &format!(
                r#"[{{"type":"tool_use","id":"use-ask","name":"AskUserQuestion","input":{{"questions":[{}]}}}}]"#,
                questions.join(",")
            ),
        );
        self.state().open = Open::Ask {
            asks: asks.to_vec(),
            given: vec![Given::default(); asks.len()],
            page: 0,
            at: 0,
        };
        self.reports(AgentStatusState::Blocked);
    }
}

/// What the empty field shows, painted as in Claude Code's light theme.
const EXAMPLE: &str = "Try \"fix lint errors\"";

fn field(draft: &str) -> String {
    let example = format!("\x1b[38;2;95;95;95m{EXAMPLE}\x1b[0m");
    let draft = if draft.is_empty() { &example } else { draft };
    let rule = "\u{2500}".repeat(40);
    format!("{rule}\n\u{276f}\u{a0}{draft}\n{rule}\n  ? for shortcuts")
}

/// Rows with the cursor, as many as fit.
fn rows(labels: &[String], at: usize, fits: usize) -> String {
    let from = at.saturating_sub(fits.saturating_sub(1));
    let mut out = String::new();
    if from > 0 {
        let _ = writeln!(out, "  \u{2191} {from} more");
    }
    for (place, label) in labels.iter().enumerate().skip(from).take(fits) {
        let mark = if place == at { '\u{276f}' } else { ' ' };
        let _ = writeln!(out, "  {mark} {label}");
    }
    let left = labels.len().saturating_sub(from + fits);
    if left > 0 {
        let _ = writeln!(out, "  \u{2193} {left} more");
    }
    out
}

impl State {
    fn screen(&self) -> String {
        if let Some(frozen) = &self.frozen {
            return frozen.clone();
        }
        let rule = "\u{2500}".repeat(40);
        match &self.open {
            Open::Field if self.codex => {
                format!(
                    "\u{203a} {}\n\n  GPT-6.3-Astra low \u{b7} ~/work/app",
                    self.draft
                )
            }
            Open::Field => field(&self.draft),
            Open::Ask {
                asks,
                given,
                page,
                at,
            } => {
                let Some(ask) = asks.get(*page) else {
                    let labels = ["1. Submit answers", "2. Cancel"].map(str::to_owned);
                    return format!(
                        "{rule}\n  Ask  A \u{2714}   Submit\n\n  A:  x\n\n{}\n  \u{2191}/\u{2193} to navigate \u{b7} enter to select \u{b7} esc to cancel",
                        rows(&labels, *at, 9)
                    );
                };
                let given = &given[*page];
                let mut labels: Vec<String> = ask
                    .options
                    .iter()
                    .chain([&if given.own.is_empty() {
                        "Type something else"
                    } else {
                        "own words"
                    }])
                    .enumerate()
                    .map(|(place, label)| {
                        let tick = match (ask.several, given.ticked.contains(&place)) {
                            (true, true) => "[\u{2714}] ",
                            (true, false) => "[ ] ",
                            (false, _) => "",
                        };
                        format!("{}. {tick}{label}", place + 1)
                    })
                    .collect();
                if ask.several {
                    labels.push("   Next".to_owned());
                }
                let hint = if ask.several {
                    "space to toggle"
                } else {
                    "enter to select"
                };
                format!(
                    "{rule}\n  Ask  A   B   Submit\n\n  {}\n{}\n  \u{2191}/\u{2193} to navigate \u{b7} {hint} \u{b7} esc to cancel",
                    ask.text,
                    rows(&labels, *at, self.fits)
                )
            }
            Open::Permission { at, amend } => {
                let labels: Vec<String> = PERMISSION
                    .iter()
                    .enumerate()
                    .map(|(place, label)| match amend {
                        Some(_) if place == *at => {
                            format!(
                                "{}. {label}, and tell Claude what to do differently",
                                place + 1
                            )
                        }
                        _ => format!("{}. {label}", place + 1),
                    })
                    .collect();
                let dashes = "\u{254c}".repeat(40);
                format!(
                    "{rule}\n Bash command\n Make a file\n\n{dashes}\n touch probe\n{dashes}\n\n Do you want to proceed?\n{}\n esc to cancel \u{b7} tab to amend",
                    rows(&labels, *at, 9)
                )
            }
            Open::Effort { at } => {
                let mark = [1, 9, 18][*at];
                format!(
                    "{rule}\n  Effort\n\n  Faster      Smarter\n  {}\u{25b2}{}\n  low   medium   high\n\n  \u{2190}/\u{2192} to adjust \u{b7} s to use this session only \u{b7} esc to cancel",
                    "\u{2500}".repeat(mark),
                    "\u{2500}".repeat(20 - mark)
                )
            }
            Open::Config => {
                format!("{rule}\n  Config\n\n  Theme  dark\n\n  / to search \u{b7} esc to close")
            }
        }
    }

    fn goes_on(&mut self) {
        self.open = Open::Field;
        self.reports = AgentStatusState::Working;
        self.since += 1;
    }

    fn key(&mut self, key: &str) {
        self.pressed.push(key.to_owned());
        if self.frozen.is_some() {
            return;
        }
        if self.loses_enter && key == "enter" {
            self.redraws = vec![String::new(); 3];
            return;
        }
        let step = |at: usize, count: usize| match key {
            "down" => (at + 1).min(count - 1),
            "up" => at.saturating_sub(1),
            _ => at,
        };
        match &mut self.open {
            Open::Field => match key {
                "ctrl+u" => self.draft.clear(),
                "enter" if self.codex && self.completes() => {}
                "enter" if !self.draft.is_empty() => {
                    let message = std::mem::take(&mut self.draft).trim_end().to_owned();
                    self.takes(message);
                }
                _ => {}
            },
            Open::Ask {
                asks,
                given,
                page,
                at,
            } => {
                let Some(ask) = asks.get(*page) else {
                    *at = step(*at, 2);
                    if key == "enter" {
                        let all: Vec<String> = asks
                            .iter()
                            .zip(given.iter())
                            .map(|(ask, given)| {
                                let mut words: Vec<&str> = given
                                    .ticked
                                    .iter()
                                    .filter_map(|at| ask.options.get(*at).copied())
                                    .collect();
                                if !given.own.is_empty() {
                                    words.push(&given.own);
                                }
                                words.join("+")
                            })
                            .collect();
                        self.got.push(all.join("|"));
                        self.goes_on();
                    }
                    return;
                };
                let count = ask.options.len() + 1 + usize::from(ask.several);
                *at = step(*at, count);
                let next = ask.several && *at + 1 == count;
                match key {
                    "space" if ask.several => {
                        let ticked = &mut given[*page].ticked;
                        if ticked.contains(at) {
                            ticked.retain(|it| it != at);
                        } else {
                            ticked.push(*at);
                            ticked.sort_unstable();
                        }
                    }
                    "enter" if ask.several && !next => {}
                    "enter" => {
                        if !ask.several && *at < ask.options.len() {
                            given[*page].ticked = vec![*at];
                        }
                        *page += 1;
                        *at = 0;
                    }
                    _ => {}
                }
            }
            Open::Permission { at, amend } => match (key, &amend) {
                ("tab", None) => *amend = Some(String::new()),
                ("enter", _) => {
                    let said = amend.take().unwrap_or_default();
                    let got = format!("{}{said}", PERMISSION[*at]);
                    self.got.push(got);
                    self.goes_on();
                }
                _ => *at = step(*at, PERMISSION.len()),
            },
            Open::Effort { at } => match key {
                "right" => *at = (*at + 1).min(2),
                "left" => *at = at.saturating_sub(1),
                "s" => {
                    self.effort = *at;
                    self.open = Open::Field;
                }
                "esc" => self.open = Open::Field,
                _ => {}
            },
            Open::Config => {
                if key == "esc" {
                    self.open = Open::Field;
                }
            }
        }
    }

    /// Codex lists skills and files while the text ends in `$` or `@` and a word. `Enter` takes the first of them, which
    /// for a file can be another one than was typed.
    fn completes(&mut self) -> bool {
        let start = self
            .draft
            .rfind(char::is_whitespace)
            .map_or(0, |space| space + 1);
        let completed = match self.draft.get(start..start + 1) {
            Some("$") => format!("{} ", &self.draft[start..]),
            Some("@") => "@Spreadsheets ".to_owned(),
            _ => return false,
        };
        self.draft.replace_range(start.., &completed);
        true
    }

    fn takes(&mut self, message: String) {
        match message.as_str() {
            "/effort" => self.open = Open::Effort { at: self.effort },
            "/config" => self.open = Open::Config,
            _ => {
                self.got.push(message);
                self.goes_on();
            }
        }
    }

    fn paste(&mut self, text: &str) {
        match &mut self.open {
            Open::Field => self.draft.push_str(text),
            Open::Ask {
                asks,
                given,
                page,
                at,
            } if asks.get(*page).is_some_and(|ask| ask.options.len() == *at) => {
                text.clone_into(&mut given[*page].own);
            }
            Open::Permission {
                amend: Some(said), ..
            } => {
                *said = format!(": {text}");
            }
            _ => {}
        }
    }
}

impl TerminalPort for Claude {
    fn environment_id(&self) -> BoxFuture<'_, sigo_types::id::EnvironmentId> {
        Box::pin(std::future::ready("env".parse().unwrap()))
    }

    fn facts<'a>(&'a self, _: &'a ChatTerminal) -> BoxFuture<'a, Option<TerminalFacts>> {
        let state = self.state();
        let facts = TerminalFacts {
            live: true,
            app: (state.exits_after != Some(0))
                .then(|| if state.codex { "codex" } else { "claude-code" }.to_owned()),
            blocked_kind: matches!(state.open, Open::Permission { .. })
                .then_some(BlockedKind::Permission),
            state: Some(state.reports.clone()),
            state_ms: state.since,
            pid: (!state.codex && !state.unnamed).then_some(7),
            labels: state
                .hooked
                .then(|| (CLAUDE_CHAT_LABEL.to_owned(), CHAT_TOKEN.to_owned()))
                .into_iter()
                .collect(),
            ..Default::default()
        };
        Box::pin(std::future::ready(Some(facts)))
    }

    fn paint<'a>(&'a self, _: &'a ChatTerminal) -> BoxFuture<'a, Option<String>> {
        let mut state = self.state();
        if state.unpainted {
            return Box::pin(std::future::ready(None));
        }
        if !state.redraws.is_empty() {
            let shown = state.redraws.remove(0).replace('\n', "\r\n");
            return Box::pin(std::future::ready(Some(shown)));
        }
        let screen = match &mut state.exits_after {
            Some(0) => "$ ".to_owned(),
            left => {
                *left = left.map(|looks| looks - 1);
                state.screen()
            }
        };
        Box::pin(std::future::ready(Some(screen.replace('\n', "\r\n"))))
    }

    fn text<'a>(&'a self, _: &'a ChatTerminal, _: u32) -> BoxFuture<'a, Option<String>> {
        unreachable!("an open conversation is read from its files")
    }

    fn keys<'a>(
        &'a self,
        _: &'a ChatTerminal,
        keys: Vec<String>,
    ) -> BoxFuture<'a, Result<(), InputFailure>> {
        let mut state = self.state();
        for key in keys {
            state.key(&key);
        }
        Box::pin(std::future::ready(Ok(())))
    }

    fn send<'a>(
        &'a self,
        _: &'a ChatTerminal,
        text: String,
        force: bool,
    ) -> BoxFuture<'a, Result<Option<bool>, InputFailure>> {
        let mut state = self.state();
        if state.reports == AgentStatusState::Blocked && !force {
            return Box::pin(std::future::ready(Err(InputFailure::Blocked)));
        }
        state.paste(&text);
        state.key("enter");
        let started = state.reports == AgentStatusState::Working;
        Box::pin(async move {
            // Core watches for a turn before it says that there is none.
            if !started {
                tokio::time::sleep(Duration::from_secs(5)).await;
            }
            Ok(Some(started))
        })
    }

    fn stop<'a>(&'a self, _: &'a ChatTerminal) -> BoxFuture<'a, Result<bool, InputFailure>> {
        let mut state = self.state();
        if !state.stubborn {
            state.reports = AgentStatusState::Idle;
            state.since += 1;
        }
        Box::pin(std::future::ready(Ok(!state.stubborn)))
    }

    fn changes<'a>(&'a self, _: &'a ChatTerminal) -> BoxFuture<'a, mpsc::Receiver<()>> {
        let (told, receiver) = mpsc::channel(1);
        self.told.lock().unwrap().push(told);
        Box::pin(std::future::ready(receiver))
    }

    fn save_image<'a>(
        &'a self,
        _: &'a ChatTerminal,
        _: &'a str,
        _: &'a [u8],
    ) -> BoxFuture<'a, Result<String, InputFailure>> {
        Box::pin(std::future::ready(Err(InputFailure::Unavailable)))
    }
}

struct Nobody;

impl InboxPort for Nobody {
    fn answering<'a>(
        &'a self,
        _: &'a ChatTerminal,
        _: &'a sigo_types::id::WorkbenchSession,
    ) -> BoxFuture<'a, Box<dyn Send + 'a>> {
        Box::pin(async {
            let nothing: Box<dyn Send> = Box::new(());
            nothing
        })
    }
    fn typed<'a>(
        &'a self,
        _: &'a ChatTerminal,
        _: &'a sigo_types::id::WorkbenchSession,
    ) -> BoxFuture<'a, ()> {
        Box::pin(std::future::ready(()))
    }
    fn answered<'a>(
        &'a self,
        _: &'a ChatTerminal,
        _: u64,
        _: u64,
        _: &'a sigo_types::id::WorkbenchSession,
    ) -> BoxFuture<'a, ()> {
        Box::pin(std::future::ready(()))
    }
}

impl AccessPort for Nobody {
    fn may_type<'a>(&'a self, _: &'a sigo_types::id::WorkbenchSession) -> BoxFuture<'a, bool> {
        Box::pin(std::future::ready(true))
    }
    fn device_name<'a>(&'a self, _: &'a sigo_types::id::WorkbenchSession) -> BoxFuture<'a, String> {
        Box::pin(std::future::ready("MacBook Pro".to_owned()))
    }
}

impl CallerContextPort for Nobody {
    fn native_caller_input(
        &self,
        _: sigo_types::peer::PeerCredentials,
    ) -> BoxFuture<'_, NativeCallerInput> {
        Box::pin(std::future::ready(NativeCallerInput::default()))
    }
}

struct View {
    chats: Chats,
    lease: Lease,
    tasks: TaskTracker,
}

fn terminal() -> ChatTerminal {
    ChatTerminal {
        environment_id: "env".parse().unwrap(),
        core_id: "core".parse().unwrap(),
        terminal_id: "t1".parse().unwrap(),
    }
}

fn open(claude: &Arc<Claude>) -> View {
    let tasks = TaskTracker::new();
    let chats = Chats::new(
        Arc::<Claude>::clone(claude),
        Arc::new(Nobody),
        Arc::new(Nobody),
        Arc::new(Nobody),
        claude.paths(),
        tasks.clone(),
        CancellationToken::new(),
    );
    View {
        lease: chats.lease(&terminal()),
        chats,
        tasks,
    }
}

impl View {
    /// Waits until the state is as `found` wants it.
    async fn until<T>(&mut self, found: impl Fn(&Snapshot) -> Option<T>) -> T {
        let shown = &mut self.lease.shown;
        let wait = async {
            loop {
                if let Some(found) = shown.borrow_and_update().as_deref().and_then(&found) {
                    return found;
                }
                shown.changed().await.unwrap();
            }
        };
        match tokio::time::timeout(Duration::from_secs(10), wait).await {
            Ok(found) => found,
            Err(elapsed) => panic!("{elapsed}: it stayed at {:?}", self.lease.shown.borrow()),
        }
    }

    fn now(&self) -> Snapshot {
        self.lease.shown.borrow().as_deref().unwrap().clone()
    }

    async fn request(&mut self) -> ChatRequest {
        self.until(|now| asked(&now.status)).await
    }

    async fn working(&mut self) {
        self.until(|now| matches!(now.status.phase, Phase::Working(_)).then_some(()))
            .await;
    }

    async fn answer(
        &self,
        request: &ChatRequest,
        answers: &[(&[&str], &str)],
    ) -> Result<(), ChatRefusalCode> {
        self.answer_as("MacBook Pro", request, answers, true).await
    }

    /// Sends a message of a Bot for the conversation `only`.
    async fn send_only_to(&self, only: &str, text: &str) -> Result<(), ChatRefusalCode> {
        let (id, only) = ("s1".parse().unwrap(), only.parse().unwrap());
        let by = Typist::Bot { only: Some(&only) };
        self.lease
            .with(async |session| session.send(&id, text, &[], by).await)
            .await
            .map_err(|refusal| refusal.code)
    }

    async fn answer_as(
        &self,
        device: &str,
        request: &ChatRequest,
        answers: &[(&[&str], &str)],
        replace_draft: bool,
    ) -> Result<(), ChatRefusalCode> {
        let answers: Vec<ChatQuestionAnswer> = request
            .questions
            .iter()
            .zip(answers)
            .map(|(question, (options, text))| ChatQuestionAnswer {
                question_id: question.id.clone(),
                option_ids: options.iter().map(|id| id.parse().unwrap()).collect(),
                text: (*text).to_owned(),
            })
            .collect();
        self.lease
            .with(async |session| {
                let by = Typist::Person { replace_draft };
                let answered = session.answer(&request.id, Ok(&answers), device, by).await;
                answered.map(|_| ())
            })
            .await
            .map_err(|refusal| refusal.code)
    }

    async fn send(
        &self,
        id: &str,
        text: &str,
        replace: bool,
    ) -> Result<(), (ChatRefusalCode, String)> {
        let by = Typist::Person {
            replace_draft: replace,
        };
        self.lease
            .with(async |session| session.send(&id.parse().unwrap(), text, &[], by).await)
            .await
            .map_err(|refusal| (refusal.code, refusal.draft))
    }
}

fn asked(status: &ChatStatus) -> Option<ChatRequest> {
    match &status.phase {
        Phase::Asking(request) => Some(request.clone()),
        _ => None,
    }
}

fn you(row: &ChatRow) -> Option<(&str, &str)> {
    match &row.kind {
        Kind::You(you) => Some((&you.text, you.send_id.as_ref()?.as_str())),
        _ => None,
    }
}

const SIZE: Ask = Ask {
    text: "Which size?",
    several: false,
    options: &["Small", "Medium", "Large", "Huge"],
};
const CHECKS: Ask = Ask {
    text: "Which checks should I run?",
    several: true,
    options: &["Lint", "Types", "Tests"],
};

#[tokio::test(flavor = "multi_thread")]
async fn a_message_goes_in_and_its_row_comes_back() {
    let claude = Claude::new();
    let mut view = open(&claude);
    let example = view
        .until(|now| match &now.status.phase {
            Phase::NotStarted(new) => Some(new.example.clone()),
            _ => None,
        })
        .await;
    assert_eq!(example, EXAMPLE);
    view.send("s1", "Add a retry", false).await.unwrap();
    assert_eq!(claude.state().got, ["Add a retry"]);
    view.working().await;
    claude.writes("u1", "user", r#""Add a retry""#);
    let row = view.until(|now| now.rows.first().cloned()).await;
    assert_eq!(you(&row), Some(("Add a retry", "s1")));

    claude.writes("a1", "assistant", r#"[{"type":"text","text":"Done."}]"#);
    claude.reports(AgentStatusState::Idle);
    view.until(|now| {
        let ended = now.rows.last().is_some_and(|row| row.end.is_some());
        (ended && matches!(now.status.phase, Phase::Idle(_))).then_some(())
    })
    .await;
}

/// The list that Codex opens for `$` and `@` takes the `Enter` that should send (SIGO-1302). A second `Enter` is no way
/// out: by then the list has changed the text.
#[tokio::test(flavor = "multi_thread")]
async fn a_message_for_codex_that_ends_in_a_skill_or_a_file_goes_in_as_written() {
    for message in [
        "$design",
        "please run $design-review",
        "look at @READ",
        "reply with the single word ok @READ",
        "$design alpha beta",
    ] {
        for working in [false, true] {
            let codex = Claude::new();
            codex.state().codex = true;
            if working {
                codex.reports(AgentStatusState::Working);
            }
            let view = open(&codex);
            view.send("s1", message, false).await.unwrap();
            let state = codex.state();
            assert_eq!(state.got, [message], "{message}, working: {working}");
            assert_eq!(state.pressed, ["enter"], "{message}, working: {working}");
        }
    }
}

/// An agent reads a command only at the start of a message (SIGO-1304).
#[tokio::test(flavor = "multi_thread")]
async fn a_command_or_skill_goes_before_the_pictures_and_words_after_them() {
    let pictures = ["'/tmp/a b.png'".to_owned(), "'/tmp/c.png'".to_owned()];
    for (text, typed) in [
        (
            "/design a logo",
            "/design a logo '/tmp/a b.png' '/tmp/c.png'",
        ),
        (
            "$design a logo",
            "$design a logo '/tmp/a b.png' '/tmp/c.png'",
        ),
        ("Like these", "'/tmp/a b.png' '/tmp/c.png' Like these"),
        ("", "'/tmp/a b.png' '/tmp/c.png'"),
    ] {
        let claude = Claude::new();
        let mut view = open(&claude);
        view.lease
            .with(async |session| {
                let by = Typist::Person {
                    replace_draft: false,
                };
                session
                    .send(&"s1".parse().unwrap(), text, &pictures, by)
                    .await
            })
            .await
            .unwrap();
        assert_eq!(claude.state().got, [typed]);
        // Its row has the words and the pictures apart, and is the one that was sent.
        let content = if let Some(args) = typed.strip_prefix("/design ") {
            format!("<command-name>/design</command-name><command-args>{args}</command-args>")
        } else {
            typed.to_owned()
        };
        claude.writes("u1", "user", &serde_json::Value::from(content).to_string());
        let row = view.until(|now| now.rows.first().cloned()).await;
        let Kind::You(you) = row.kind else {
            panic!("the message has a row");
        };
        assert_eq!(
            (you.text.as_str(), you.send_id.as_ref().unwrap().as_str()),
            (text, "s1")
        );
        assert_eq!(you.images, ["/tmp/a b.png", "/tmp/c.png"]);
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_draft_in_the_terminal_is_not_lost_by_accident() {
    let claude = Claude::new();
    claude.state().draft = "half a thought".to_owned();
    let view = open(&claude);
    assert_eq!(
        view.send("s1", "Mine", false).await,
        Err((ChatRefusalCode::Draft, "half a thought".to_owned()))
    );
    assert_eq!(claude.state().got, [""; 0]);
    view.send("s1", "Mine", true).await.unwrap();
    assert_eq!(claude.state().got, ["Mine"]);
}

#[tokio::test(flavor = "multi_thread")]
async fn questions_are_answered_together_also_in_a_small_terminal() {
    for fits in [9, 1] {
        let claude = Claude::new();
        claude.state().fits = fits;
        claude.writes("u1", "user", r#""Go""#);
        claude.asks(&[SIZE, CHECKS]);
        let mut view = open(&claude);
        let request = view.request().await;
        assert_eq!(request.kind, ChatRequestKind::Question);
        let texts: Vec<&str> = request.questions.iter().map(|q| q.text.as_str()).collect();
        assert_eq!(texts, ["Which size?", "Which checks should I run?"]);
        view.answer(&request, &[(&["3"], ""), (&["1", "3"], "")])
            .await
            .unwrap_or_else(|code| panic!("{fits}: {code:?} {}", claude.state().screen()));
        assert_eq!(claude.state().got, ["Large|Lint+Tests"], "{fits}");
        // The record still has the question open, and it does not come back.
        view.working().await;
        let answered = view.until(|now| now.status.answered.clone()).await;
        assert_eq!(
            (answered.answer.as_str(), answered.device.as_str()),
            ("Large, Lint, Tests", "MacBook Pro")
        );
        assert_eq!(
            view.answer(&request, &[(&["1"], ""), (&["1"], "")]).await,
            Err(ChatRefusalCode::Stale)
        );
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn own_words_go_to_the_last_row_of_a_question() {
    let claude = Claude::new();
    claude.writes("u1", "user", r#""Go""#);
    claude.asks(&[SIZE]);
    let mut view = open(&claude);
    let request = view.request().await;
    view.answer(&request, &[(&[], "\u{4e2d}\u{53f7}, please")])
        .await
        .unwrap();
    assert_eq!(claude.state().got, ["\u{4e2d}\u{53f7}, please"]);
}

#[tokio::test(flavor = "multi_thread")]
async fn nothing_is_typed_into_the_shell_that_an_agent_leaves_behind() {
    let claude = Claude::new();
    claude.writes("u1", "user", r#""Go""#);
    let mut view = open(&claude);
    view.until(|now| matches!(now.status.phase, Phase::Idle(_)).then_some(()))
        .await;
    // It exits between the look at the terminal and the message.
    claude.state().exits_after = Some(1);
    let sent = view.send("s1", "rm the old files", false).await;
    assert!(sent.is_err(), "{sent:?}");
    let state = claude.state();
    assert_eq!(state.exits_after, Some(0), "it never exited");
    assert_eq!(state.got, [""; 0]);
    assert_eq!(state.pressed, [""; 0]);
}

/// The agent was lent, not the terminal (ADR-0104).
#[tokio::test(flavor = "multi_thread")]
async fn a_bot_types_only_in_the_conversation_that_was_lent() {
    let claude = Claude::new();
    claude.writes("u1", "user", r#""Go""#);
    let mut view = open(&claude);
    view.until(|now| now.conversation.clone()).await;
    let sent = view.send_only_to(OTHER_SESSION, "Go on").await;
    assert_eq!(sent, Err(ChatRefusalCode::Stale));
    assert_eq!(claude.state().got, [""; 0]);
    assert_eq!(claude.state().pressed, [""; 0]);

    claude.asks(&[SIZE]);
    let request = view.request().await;
    let other = OTHER_SESSION.parse().unwrap();
    let by = Typist::Bot { only: Some(&other) };
    let answer = [ChatQuestionAnswer {
        question_id: request.questions[0].id.clone(),
        option_ids: vec!["1".parse().unwrap()],
        text: String::new(),
    }];
    let answered = view
        .lease
        .with(async |session| {
            let answered = session.answer(&request.id, Ok(&answer), "Iris", by).await;
            answered.map(|_| ()).map_err(|refusal| refusal.code)
        })
        .await;
    assert_eq!(answered, Err(ChatRefusalCode::Stale));
    assert_eq!(claude.state().got, [""; 0]);
    assert_eq!(claude.state().pressed, [""; 0]);
}

#[tokio::test(flavor = "multi_thread")]
async fn another_conversation_in_a_lent_terminal_is_no_agent_for_its_bot() {
    let claude = Claude::new();
    let mut view = open(&claude);
    let lent = SESSION.parse().unwrap();
    let away = |now: &Snapshot| match now.status_in(Some(&lent)).phase {
        Phase::Unavailable(why) => why.reason == ChatUnavailableReason::NoAgent,
        _ => false,
    };
    // An agent that has said nothing yet is another one too.
    view.until(|now| matches!(now.status.phase, Phase::NotStarted(_)).then_some(()))
        .await;
    assert!(away(&view.now()));

    claude.writes("u1", "user", r#""Go""#);
    claude.reports(AgentStatusState::Idle);
    let known = view
        .until(|now| now.conversation.is_some().then(|| now.clone()))
        .await;
    assert!(!away(&known));
    let other = OTHER_SESSION.parse().unwrap();
    assert!(matches!(
        known.status_in(Some(&other)).phase,
        Phase::Unavailable(_)
    ));
    assert_eq!(known.status_in(None), known.status);
    view.send_only_to(SESSION, "Go on").await.unwrap();
    assert_eq!(claude.state().got, ["Go on"]);
}

async fn open_at_rest(claude: &Arc<Claude>) -> View {
    claude.writes("u1", "user", r#""Go""#);
    claude.reports(AgentStatusState::Idle);
    let mut view = open(claude);
    view.until(|now| matches!(now.status.phase, Phase::Idle(_)).then_some(()))
        .await;
    view
}

#[tokio::test(flavor = "multi_thread")]
async fn a_bot_types_nothing_while_the_message_field_cannot_be_read() {
    let claude = Claude::new();
    let view = open_at_rest(&claude).await;
    claude.state().draft = "half a sentence".to_owned();
    // The upper part of a large screen, where the field is not.
    claude.state().frozen = Some("\u{23fa} Done.\n\n  All tests pass.".to_owned());
    let refused = view.send_only_to(SESSION, "Go on").await;
    assert_eq!(refused, Err(ChatRefusalCode::FieldNotReadable));
    claude.state().frozen = None;
    let refused = view.send_only_to(SESSION, "Go on").await;
    assert_eq!(refused, Err(ChatRefusalCode::Draft));
    assert_eq!(claude.state().got, [""; 0]);
    assert_eq!(claude.state().pressed, [""; 0]);
    assert_eq!(claude.state().draft, "half a sentence");

    claude.state().draft.clear();
    view.send_only_to(SESSION, "Go on").await.unwrap();
    assert_eq!(claude.state().got, ["Go on"]);
}

/// Chat keeps the last whole screen through one miss. A Bot must not type because of it.
#[tokio::test(flavor = "multi_thread")]
async fn a_bot_does_not_type_because_of_a_look_from_before() {
    let claude = Claude::new();
    let view = open_at_rest(&claude).await;
    // The field was empty in the last whole look.
    claude.state().draft = "half a sentence".to_owned();
    claude.state().unpainted = true;
    for _ in 0..2 {
        let refused = view.send_only_to(SESSION, "Go on").await;
        assert_eq!(refused, Err(ChatRefusalCode::FieldNotReadable));
    }
    assert_eq!(claude.state().got, [""; 0]);
    assert_eq!(claude.state().pressed, [""; 0]);
}

/// Another size has the agent draw everything again, and its field can come before the text in it.
#[tokio::test(flavor = "multi_thread")]
async fn a_bot_does_not_type_into_a_field_that_only_looks_empty() {
    let claude = Claude::new();
    let view = open_at_rest(&claude).await;
    claude.state().draft = "half a sentence".to_owned();
    claude.state().redraws = vec![field(""), String::new(), field(""), field("")];
    let refused = view.send_only_to(SESSION, "Go on").await;
    assert_eq!(refused, Err(ChatRefusalCode::Draft));
    assert_eq!(claude.state().got, [""; 0]);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_bot_answers_no_question_that_it_cannot_see() {
    let claude = Claude::new();
    claude.writes("u1", "user", r#""Go""#);
    claude.asks(&[SIZE]);
    let mut view = open(&claude);
    let request = view.request().await;
    let answer = async |view: &View| {
        let answers: &[(&[&str], &str)] = &[(&["2"], "")];
        view.answer_as("Iris", &request, answers, false).await
    };
    // The agent's record has the question also while the screen shows none of it.
    claude.state().frozen = Some("\u{23fa} One moment.".to_owned());
    let refused = answer(&view).await;
    assert_eq!(refused, Err(ChatRefusalCode::FieldNotReadable));
    // The row where somebody can have typed is not on the screen.
    claude.state().frozen = None;
    claude.state().fits = 2;
    let refused = answer(&view).await;
    assert_eq!(refused, Err(ChatRefusalCode::FieldNotReadable));
    assert_eq!(claude.state().pressed, [""; 0]);

    claude.state().fits = 9;
    assert_eq!(answer(&view).await, Ok(()));
    assert_eq!(claude.state().got, ["Medium"]);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_bot_does_not_replace_the_answer_that_somebody_types() {
    let claude = Claude::new();
    claude.writes("u1", "user", r#""Go""#);
    claude.asks(&[SIZE]);
    let mut view = open(&claude);
    let request = view.request().await;
    if let Open::Ask { at, .. } = &mut claude.state().open {
        *at = 4;
    }
    claude.state().paste("own words");
    let answered = view.answer_as("Iris", &request, &[(&["2"], "")], false);
    assert_eq!(answered.await, Err(ChatRefusalCode::Draft));
    assert_eq!(claude.state().pressed, [""; 0]);
    claude.state().paste("");
    let answered = view.answer_as("Iris", &request, &[(&["2"], "")], false);
    assert_eq!(answered.await, Ok(()));
    assert_eq!(claude.state().got.len(), 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_permission_is_allowed_or_refused_with_a_reason() {
    for (options, text, got) in [
        (&["1"][..], "", "Yes"),
        (&["2"][..], "", "Yes, and switch to auto mode"),
        (&[][..], "use tmp instead", "No: use tmp instead"),
    ] {
        let claude = Claude::new();
        claude.writes("u1", "user", r#""Go""#);
        claude.state().open = Open::Permission { at: 0, amend: None };
        claude.reports(AgentStatusState::Blocked);
        let mut view = open(&claude);
        let request = view.request().await;
        assert_eq!(request.kind, ChatRequestKind::Permission);
        assert_eq!(request.command, "touch probe");
        assert!(request.questions[0].own_words);
        view.answer(&request, &[(options, text)]).await.unwrap();
        assert_eq!(claude.state().got, [got]);
    }
}

/// The dialog has taken an answer when something else is there, and not when nothing is.
#[tokio::test(flavor = "multi_thread")]
async fn a_dialog_that_is_only_drawn_again_was_not_answered() {
    let claude = Claude::new();
    claude.writes("u1", "user", r#""Go""#);
    claude.state().open = Open::Permission { at: 0, amend: None };
    claude.reports(AgentStatusState::Blocked);
    let mut view = open(&claude);
    let request = view.request().await;
    claude.state().loses_enter = true;
    let answered = view.answer(&request, &[(&["1"], "")]).await;
    assert_eq!(answered, Err(ChatRefusalCode::NotConfirmed));
    assert_eq!(claude.state().got, [""; 0]);
}

/// The dialog is on the screen before core knows that the agent waits.
#[tokio::test(flavor = "multi_thread")]
async fn a_permission_is_one_request_from_the_moment_it_shows() {
    let claude = Claude::new();
    claude.writes("u1", "user", r#""Go""#);
    claude.hook_reports("touch  probe");
    claude.reports(AgentStatusState::Working);
    claude.state().open = Open::Permission { at: 0, amend: None };
    let mut view = open(&claude);
    let request = view.request().await;
    assert_eq!(request.command, "touch  probe");

    claude.reports(AgentStatusState::Blocked);
    view.answer(&request, &[(&["1"], "")]).await.unwrap();
    assert_eq!(claude.state().got, ["Yes"]);
}

/// The file still has the report of the first dialog when the second one shows.
#[tokio::test(flavor = "multi_thread")]
async fn a_dialog_is_never_shown_with_the_report_of_the_one_before() {
    let claude = Claude::new();
    claude.writes("u1", "user", r#""Go""#);
    claude.hook_reports("touch  probe");
    claude.state().open = Open::Permission { at: 0, amend: None };
    claude.reports(AgentStatusState::Blocked);
    let mut view = open(&claude);
    let first = view.request().await;
    tokio::time::sleep(Duration::from_millis(600)).await;
    view.answer(&first, &[(&["1"], "")]).await.unwrap();

    claude.state().open = Open::Permission { at: 0, amend: None };
    claude.reports(AgentStatusState::Blocked);
    view.working().await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(asked(&view.now().status), None);

    claude.hook_reports("touch   probe");
    let second = view.request().await;
    assert_eq!(second.command, "touch   probe");
    assert_ne!(second.id, first.id);
}

/// An old screen could show a request that is over beside what core says now.
#[tokio::test(flavor = "multi_thread")]
async fn a_screen_that_cannot_be_read_whole_shows_no_request() {
    let claude = Claude::new();
    claude.writes("u1", "user", r#""Go""#);
    claude.state().open = Open::Permission { at: 0, amend: None };
    claude.reports(AgentStatusState::Blocked);
    let mut view = open(&claude);
    let request = view.request().await;

    claude.state().unpainted = true;
    let why = view
        .until(|now| match &now.status.phase {
            Phase::Unavailable(why) => Some(why.clone()),
            _ => None,
        })
        .await;
    assert_eq!(why.reason, ChatUnavailableReason::NotReadable);
    assert!(view.answer(&request, &[(&["1"], "")]).await.is_err());
    assert_eq!(claude.state().got, [""; 0]);

    claude.state().unpainted = false;
    assert_eq!(view.request().await.id, request.id);
}

/// Nothing else would look again at an agent that rests.
#[tokio::test(flavor = "multi_thread")]
async fn a_look_that_got_no_screen_is_soon_made_again() {
    let claude = Claude::new();
    claude.writes("u1", "user", r#""Go""#);
    claude.reports(AgentStatusState::Idle);
    let mut view = open(&claude);
    view.until(|now| matches!(now.status.phase, Phase::Idle(_)).then_some(()))
        .await;
    tokio::time::sleep(SETTLES_WITHIN).await;

    claude.state().open = Open::Permission { at: 0, amend: None };
    claude.state().unpainted = true;
    claude.reports(AgentStatusState::Idle);
    tokio::time::sleep(Duration::from_millis(100)).await;
    claude.state().unpainted = false;
    assert_eq!(view.request().await.command, "touch probe");
}

/// Core names the process of an agent a moment after it knows which agent it is.
#[tokio::test(flavor = "multi_thread")]
async fn a_permission_of_an_agent_that_just_started_waits_for_its_report() {
    let claude = Claude::new();
    claude.writes("u1", "user", r#""Go""#);
    claude.hook_reports("touch  probe");
    claude.state().open = Open::Permission { at: 0, amend: None };
    claude.state().unnamed = true;
    claude.reports(AgentStatusState::Blocked);
    let mut view = open(&claude);
    view.working().await;
    claude.state().unnamed = false;
    assert_eq!(view.request().await.command, "touch  probe");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_permission_shows_also_when_the_process_stays_unknown() {
    let claude = Claude::new();
    claude.state().open = Open::Permission { at: 0, amend: None };
    claude.state().unnamed = true;
    claude.state().hooked = true;
    claude.reports(AgentStatusState::Blocked);
    assert_eq!(open(&claude).request().await.command, "touch probe");
}

#[tokio::test(flavor = "multi_thread")]
async fn an_answer_that_gets_stuck_is_finished_on_the_agents_screen() {
    let claude = Claude::new();
    claude.writes("u1", "user", r#""Go""#);
    claude.asks(&[SIZE]);
    let mut view = open(&claude);
    let request = view.request().await;
    let screen = claude.state().screen();
    claude.state().frozen = Some(screen);
    assert_eq!(
        view.answer(&request, &[(&["2"], "")]).await,
        Err(ChatRefusalCode::NotConfirmed)
    );
    // Nothing was confirmed blindly.
    assert!(!claude.state().pressed.contains(&"enter".to_owned()));
    let title = view
        .until(|now| match &now.status.phase {
            Phase::Panel(panel) => Some(panel.title.clone()),
            _ => None,
        })
        .await;
    assert_eq!(title, "Finish this one here");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_panel_takes_keys_until_it_closes() {
    let claude = Claude::new();
    let mut view = open(&claude);
    view.send("s1", "/config", false).await.unwrap();
    let panel = view
        .until(|now| match &now.status.phase {
            Phase::Panel(panel) => Some(panel.clone()),
            _ => None,
        })
        .await;
    assert!(
        panel
            .keys
            .iter()
            .any(|key| key.key == "esc" && key.label == "Close")
    );
    let press = async |id: &str, key: &str| {
        view.lease
            .with(async |session| {
                session
                    .press(&id.parse().unwrap(), Input::Key(key.to_owned()))
                    .await
            })
            .await
            .map_err(|refusal| refusal.code)
    };
    assert_eq!(press("panel-9", "esc").await, Err(ChatRefusalCode::Stale));
    assert_eq!(
        press(panel.id.as_str(), "ctrl+c").await,
        Err(ChatRefusalCode::Stale)
    );
    press(panel.id.as_str(), "esc").await.unwrap();
    view.until(|now| matches!(now.status.phase, Phase::NotStarted(_)).then_some(()))
        .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn an_effort_waits_for_the_turn_and_is_for_this_session_only() {
    let claude = Claude::new();
    claude.writes("u1", "user", r#""Go""#);
    claude.reports(AgentStatusState::Working);
    let mut view = open(&claude);
    view.working().await;
    let effort = |now: &Snapshot| {
        let effort = now.status.settings.iter().find(|it| it.id == "effort");
        effort.map(|it| (it.value.clone(), it.waiting.clone()))
    };
    view.lease
        .with(async |session| session.set("effort", "high").await)
        .await
        .unwrap();
    assert_eq!(claude.state().effort, 1);
    view.until(|now| effort(now).filter(|(_, waiting)| waiting == "high"))
        .await;
    claude.reports(AgentStatusState::Idle);
    let began = std::time::Instant::now();
    view.until(|now| effort(now).filter(|(value, waiting)| value == "high" && waiting.is_empty()))
        .await;
    assert!(began.elapsed() < Duration::from_secs(4));
    let state = claude.state();
    assert_eq!(state.effort, 2);
    assert_eq!(state.pressed.last().map(String::as_str), Some("s"));
}

#[tokio::test(flavor = "multi_thread")]
async fn an_agent_that_does_not_stop_shows_its_own_keys() {
    let claude = Claude::new();
    claude.writes("u1", "user", r#""Go""#);
    claude.reports(AgentStatusState::Working);
    claude.state().stubborn = true;
    let mut view = open(&claude);
    view.working().await;
    let stop = async |view: &View| {
        view.lease
            .with(async |session| session.stop().await)
            .await
            .unwrap();
    };
    stop(&view).await;
    let title = view
        .until(|now| match &now.status.phase {
            Phase::Panel(panel) => Some(panel.title.clone()),
            _ => None,
        })
        .await;
    assert_eq!(title, "Stop did not take effect");
    claude.state().stubborn = false;
    stop(&view).await;
    view.until(|now| matches!(now.status.phase, Phase::Idle(_)).then_some(()))
        .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_request_answered_in_the_terminal_says_so() {
    let claude = Claude::new();
    claude.writes("u1", "user", r#""Go""#);
    claude.asks(&[SIZE]);
    let mut view = open(&claude);
    let request = view.request().await;
    claude.state().goes_on();
    claude.writes(
        "r1",
        "user",
        r#"[{"type":"tool_result","tool_use_id":"use-ask","content":"Small"}]"#,
    );
    let answered = view.until(|now| now.status.answered.clone()).await;
    assert_eq!(answered.request_id, request.id);
    assert_eq!(
        (answered.device.as_str(), answered.answer.as_str()),
        ("", "")
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn older_rows_and_details_are_read_when_asked_for() {
    let claude = Claude::new();
    for turn in 0..6 {
        claude.writes(&format!("u{turn}"), "user", &format!(r#""Message {turn}""#));
        claude.writes(
            &format!("a{turn}"),
            "assistant",
            &format!(r#"[{{"type":"text","text":"Reply {turn}"}}]"#),
        );
    }
    let mut view = open(&claude);
    let rows = view
        .until(|now| (now.rows.len() == 12).then(|| Arc::clone(&now.rows)))
        .await;
    let before = rows[8].id.clone();
    let (page, older) = view
        .lease
        .with(async |session| {
            session
                .read_older(&SESSION.parse().unwrap(), &before, 3)
                .await
        })
        .await
        .unwrap();
    assert_eq!(page, rows[5..8]);
    assert!(older);
    let gone = view
        .lease
        .with(async |session| {
            session
                .read_older(&SESSION.parse().unwrap(), &"not-there".parse().unwrap(), 3)
                .await
        })
        .await;
    assert!(gone.is_none());
}

/// A limit for a reader that never ends. It first finishes the read in progress, which starts agent
/// processes and takes several seconds on a busy computer.
const READER_END: Duration = Duration::from_secs(60);

#[tokio::test(flavor = "multi_thread")]
async fn the_reader_ends_with_its_last_watcher() {
    let claude = Claude::new();
    let mut view = open(&claude);
    view.until(|_| Some(())).await;
    let View { lease, tasks, .. } = view;
    drop(lease);
    tasks.close();
    tokio::time::timeout(READER_END, tasks.wait())
        .await
        .expect("nobody watches, so nothing reads");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_device_that_comes_back_finds_what_it_sent() {
    let claude = Claude::new();
    let mut view = open(&claude);
    view.until(|_| Some(())).await;
    view.send("s1", "Add a retry", false).await.unwrap();
    // Its connection is gone, and the message gets its row while nobody watches.
    let View {
        chats,
        lease,
        tasks,
    } = view;
    drop(lease);
    tasks.close();
    tokio::time::timeout(READER_END, tasks.wait())
        .await
        .expect("nobody watches, so nothing reads");
    claude.writes("u1", "user", r#""Add a retry""#);

    // Twice: the first time puts it on its row, and that is kept too.
    for _ in 0..2 {
        let mut view = View {
            lease: chats.lease(&terminal()),
            chats: chats.clone(),
            tasks: tasks.clone(),
        };
        let row = view.until(|now| now.rows.first().cloned()).await;
        assert_eq!(you(&row), Some(("Add a retry", "s1")));
        drop(view);
        tokio::time::timeout(READER_END, tasks.wait())
            .await
            .expect("nobody watches, so nothing reads");
    }
}
