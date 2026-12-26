//! One terminal's Chat state: how it is found by looking, and how a person acts on it (ADR-0102).
//!
//! Every action looks again before it presses a key, so an answer to something that is gone fails.

use std::collections::{HashMap, VecDeque};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use herdr_client::types::AgentStatusState;
use sigo_protocol::chat::v1::{
    ChatAnswered, ChatAsking, ChatChoice, ChatDetail, ChatIdle, ChatNotStarted, ChatPanel,
    ChatQuestionAnswer, ChatRefusal, ChatRefusalCode, ChatRequest, ChatRequestKind, ChatRow,
    ChatSetting, ChatStatus, ChatUnavailable, ChatUnavailableReason, ChatWorking, chat_row::Kind,
    chat_service_press_request::Input, chat_status::Phase as StatusPhase,
};
use sigo_protocol::runtime::v1::AttemptRecord;
use sigo_protocol::terminals::v1::TerminalRef;
use tokio::time::{Instant, sleep};

use crate::adapter::{
    Adapter, AdapterPaths, Change, Choices, Setting, Settings, TerminalFacts, adapter,
};
use crate::constants::{CLAUDE_CHAT_LABEL, may_be_typed};
use crate::fold::{Folded, Seed, with_images};
use crate::keys::{Miss, Seat, still_there};
use crate::limits::{Reading, to_chat};
use crate::lists::Lists;
use crate::look::{Hint, Look, look, same_words};
use crate::model::PermissionEntry;
use crate::paint::Screen;
use crate::phase::{self, Phase};
use crate::ports::{InputFailure, TerminalPort};
use crate::query::Queries;
use crate::reader::{Before, Reader};
use crate::record::NoRecord;
use crate::updates::Snapshot;
use crate::words::now_ms;

/// Core knows which agent runs a moment before it knows its process, which leads to its files.
const NAMED_WITHIN: Duration = Duration::from_secs(3);
/// How often a screen is looked at that can change without a report.
const LOOK_AGAIN: Duration = Duration::from_secs(1);
/// Some agents open a dialog just after a turn without saying that they wait.
const SETTLES_WITHIN: Duration = Duration::from_secs(5);
/// How long a drawing agent may show nothing Sigo knows before an action gives up on it.
const DRAWN_WITHIN: Duration = Duration::from_millis(600);
const STOPS_WITHIN: Duration = Duration::from_secs(3);
const CHANGES_WITHIN: Duration = Duration::from_secs(2);
/// Core needs a moment to name the process of an agent, which leads to its conversation.
const FOUND_WITHIN: Duration = Duration::from_secs(4);
const FIND_AGAIN: Duration = Duration::from_millis(200);
/// Messages that wait for their row.
const MOST_SENT: usize = 50;
/// A draft has at most this many lines to delete.
const DRAFT_LINES: usize = 64;

const SETTINGS: &[(&str, &str)] = &[("model", "Model"), ("effort", "Effort")];

/// What an action needs, the same for every terminal.
pub(crate) struct Host {
    pub port: Arc<dyn TerminalPort>,
    pub paths: AdapterPaths,
    pub queries: Queries,
    pub lists: Lists,
}

/// Work that takes too long to wait for. It runs beside the reader and comes back as [`Late`].
pub(crate) enum Work {
    Seed(String, Before),
    Limits(&'static Adapter, TerminalFacts, PathBuf),
}

pub(crate) enum Late {
    Seed(String, Seed),
    Limits(Option<Reading>),
}

impl Work {
    pub(crate) fn run(self, paths: &AdapterPaths) -> Late {
        match self {
            Self::Seed(conversation, before) => Late::Seed(conversation, before.read()),
            Self::Limits(adapter, terminal, transcript) => {
                Late::Limits((adapter.limits)(&terminal, paths, &transcript))
            }
        }
    }
}

/// What reads the files of one agent process.
struct Files {
    adapter: &'static Adapter,
    paths: AdapterPaths,
    pid: Option<u32>,
    reader: Reader,
    settings: Box<dyn Settings>,
    folded: Arc<Folded>,
    folded_for: Option<(u64, bool)>,
    limits_for: Option<u64>,
    limits_at: Option<Instant>,
    /// The conversation whose earlier part was given out to be read.
    seeded: String,
    made_at: Instant,
}

/// What one look found.
struct Seen {
    look: Look,
    phase: Phase,
    report: Option<PermissionEntry>,
    folded: Arc<Folded>,
    conversation: String,
    epoch: u64,
    older: bool,
    settings: Vec<Setting>,
    unreadable: Option<&'static str>,
    limits: Option<Reading>,
    limits_due: bool,
    watch: Vec<PathBuf>,
    before: Option<Before>,
    transcript: PathBuf,
}

impl Files {
    fn new(adapter: &'static Adapter, paths: &AdapterPaths, terminal: &TerminalFacts) -> Self {
        Self {
            adapter,
            paths: paths.clone(),
            pid: terminal.pid,
            reader: Reader::new(adapter, paths.clone()),
            settings: (adapter.settings)(terminal, paths),
            folded: Arc::default(),
            folded_for: None,
            limits_for: None,
            limits_at: None,
            seeded: String::new(),
            made_at: Instant::now(),
        }
    }

    fn fold(&mut self, live: bool) -> Arc<Folded> {
        let wanted = Some((self.reader.version(), live));
        if self.folded_for != wanted {
            self.folded = Arc::new(self.reader.fold(live));
            self.folded_for = wanted;
        }
        Arc::clone(&self.folded)
    }

    /// Reads what is new and puts it together. `done_with` is a request that was answered, which the record may still
    /// have open.
    fn look(&mut self, terminal: &TerminalFacts, screen: &Screen, done_with: Option<&str>) -> Seen {
        let unreadable = self.reader.read(terminal).err();
        let look = look(screen, &self.adapter.screen);
        let live = terminal.working() || terminal.blocked() || terminal.state.is_none();
        let mut folded = self.fold(live);
        let asked = folded
            .asked
            .as_ref()
            .filter(|asked| Some(asked.id.as_str()) != done_with);
        let report = self.reader.report(terminal, &look);
        let mut phase = phase::phase(terminal, &look, asked, folded.open_turn, report.as_ref());
        // The screen alone wraps the command, and answers to it would be for another request than the one that the hook
        // of this agent tells of.
        if matches!(phase, Phase::Choose(ChatRequestKind::Permission, _))
            && terminal.pid.is_none()
            && terminal.label(CLAUDE_CHAT_LABEL).is_some()
            && self.made_at.elapsed() < NAMED_WITHIN
        {
            phase = Phase::Working;
        }
        if live && matches!(phase, Phase::Idle { .. }) {
            folded = self.fold(false);
        }
        let transcript = self
            .reader
            .transcript()
            .map(PathBuf::from)
            .unwrap_or_default();
        let version = Some(self.reader.version());
        let mut limits = None;
        let mut limits_due = false;
        if self.adapter.limits_every.is_none() {
            // Codex keeps them in its transcripts, so a second passes between two reads.
            let rested = self.limits_at.is_none_or(|at| at.elapsed() >= LOOK_AGAIN);
            if rested {
                limits = (self.adapter.limits)(terminal, &self.paths, &transcript);
                self.limits_at = Some(Instant::now());
                self.limits_for = version;
            }
            limits_due = self.limits_for != version;
        }
        let conversation = self.reader.conversation().to_owned();
        let before = (self.seeded != conversation)
            .then(|| self.reader.before())
            .flatten();
        self.seeded.clone_from(&conversation);
        Seen {
            look,
            phase,
            report,
            folded,
            conversation,
            epoch: self.reader.epoch(),
            older: self.reader.older(),
            settings: self.settings.now(screen),
            unreadable,
            limits,
            limits_due,
            watch: self.reader.watch().to_vec(),
            before,
            transcript,
        }
    }
}

/// A message on its way to its row.
struct Sent {
    id: String,
    text: String,
    at: i64,
}

/// What Chat views sent to a terminal. It is kept when nobody watches: a device that lost its connection comes back
/// to see whether its message arrived.
#[derive(Default)]
pub(crate) struct Sends {
    conversation: String,
    /// Not on a row yet.
    waiting: VecDeque<Sent>,
    /// The `send_id` of rows, by their id.
    rows: HashMap<String, String>,
}

impl Sends {
    pub(crate) fn is_empty(&self) -> bool {
        self.waiting.is_empty() && self.rows.is_empty()
    }
}

/// What a person chose for one setting.
#[derive(Default)]
struct Chosen {
    /// The choice and its label, until the agent is ready to take it.
    waiting: Option<(String, String)>,
    /// The label of a choice that was taken, and what the agent said before. It shows until the agent says something else.
    taken: Option<(String, String)>,
    problem: String,
    /// What the agent's own list had, and what it said then of the other settings.
    choices: Option<(Vec<Setting>, Vec<ChatChoice>)>,
}

/// Why there is no Chat, when there is none.
struct Nothing {
    reason: ChatUnavailableReason,
    text: &'static str,
}

/// An answer that went in: which wait of the terminal it ended.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Ended {
    pub turn: u64,
    pub since: i64,
}

pub(crate) struct Session {
    host: Arc<Host>,
    terminal: TerminalRef,
    facts: TerminalFacts,
    adapter: Option<&'static Adapter>,
    files: Option<Files>,
    screen: Arc<Screen>,
    seen: Option<Seen>,
    nothing: Option<Nothing>,
    request: Option<ChatRequest>,
    panel: Option<ChatPanel>,
    panels: u64,
    /// The request answered last, and since when the agent waited for it.
    done_with: Option<(String, i64)>,
    /// A request whose keys got stuck half way. The person finishes it on the agent's screen.
    stuck: Option<String>,
    /// The agent state that `Stop` did not end.
    stop_failed: Option<i64>,
    /// A stopped message that came back to the agent's message field.
    handed_back: Option<String>,
    /// A message was refused because the message field holds text. Core does not report when somebody deletes it, so the
    /// reader looks until then.
    waits_for_field: bool,
    sends: Sends,
    rows: Arc<Vec<ChatRow>>,
    rows_of: Option<Arc<Folded>>,
    chosen: HashMap<&'static str, Chosen>,
    limits: Option<Reading>,
    limits_asked: Option<Instant>,
    answered: Option<ChatAnswered>,
    busy: bool,
    rested_at: Option<Instant>,
    work: Vec<Work>,
}

fn refuse(code: ChatRefusalCode, text: impl Into<String>) -> ChatRefusal {
    ChatRefusal {
        code: code as i32,
        text: text.into(),
        draft: String::new(),
    }
}

fn stale() -> ChatRefusal {
    refuse(ChatRefusalCode::Stale, "This is no longer open.")
}

fn waits() -> ChatRefusal {
    refuse(
        ChatRefusalCode::Busy,
        "The agent is waiting on a request. Answer it first.",
    )
}

fn unknown_text() -> ChatRefusal {
    refuse(
        ChatRefusalCode::NotSent,
        "This has characters that a terminal cannot take, or is too long.",
    )
}

impl From<InputFailure> for ChatRefusal {
    fn from(failure: InputFailure) -> Self {
        match failure {
            InputFailure::Blocked => waits(),
            InputFailure::Unavailable => refuse(
                ChatRefusalCode::NotSent,
                "This terminal can no longer take input.",
            ),
            InputFailure::Unknown => refuse(
                ChatRefusalCode::NotConfirmed,
                "Could not confirm the message reached the terminal. Check it before sending again.",
            ),
        }
    }
}

impl From<Miss> for ChatRefusal {
    fn from(miss: Miss) -> Self {
        match miss {
            Miss::Gone => stale(),
            Miss::Stuck => refuse(
                ChatRefusalCode::NotConfirmed,
                "The agent did not follow. Check what it shows.",
            ),
            Miss::Input(failure) => failure.into(),
        }
    }
}

impl Session {
    pub(crate) fn new(host: Arc<Host>, terminal: TerminalRef, sends: Sends) -> Self {
        Self {
            host,
            terminal,
            facts: TerminalFacts::default(),
            adapter: None,
            files: None,
            screen: Arc::default(),
            seen: None,
            nothing: None,
            request: None,
            panel: None,
            panels: 0,
            done_with: None,
            stuck: None,
            stop_failed: None,
            handed_back: None,
            waits_for_field: false,
            sends,
            rows: Arc::default(),
            rows_of: None,
            chosen: HashMap::new(),
            limits: None,
            limits_asked: None,
            answered: None,
            busy: false,
            rested_at: None,
            work: Vec::new(),
        }
    }

    // --- Looking ---

    pub(crate) async fn refresh(&mut self) {
        let host = Arc::clone(&self.host);
        let Some(mut facts) = host
            .port
            .facts(&self.terminal)
            .await
            .filter(|facts| facts.live)
        else {
            return self.show_nothing(ChatUnavailableReason::NoTerminal, "This terminal has ended");
        };
        // Until the agent reports that it went on, it does what the answer let it do.
        if facts.blocked()
            && self
                .done_with
                .as_ref()
                .is_some_and(|(_, since)| *since == facts.state_ms)
        {
            facts.state = Some(AgentStatusState::Working);
        }
        self.facts = facts;
        if let Some(paint) = host.port.paint(&self.terminal).await {
            self.screen = Arc::new(Screen::parse(&paint));
        }
        if self.facts.remote_machine {
            return self.show_nothing(
                ChatUnavailableReason::NotReadable,
                "Chat is not available for terminals on a remote machine yet",
            );
        }
        let Some(app) = self.facts.app.as_deref() else {
            return self.show_nothing(
                ChatUnavailableReason::NoAgent,
                "Regular terminals have no chat history",
            );
        };
        let Some(adapter) = adapter(app) else {
            return self.show_nothing(
                ChatUnavailableReason::NoAgent,
                "Chat is not available for this agent yet",
            );
        };
        self.adapter = Some(adapter);
        let mut files = match self.files.take() {
            Some(files) if std::ptr::eq(files.adapter, adapter) && files.pid == self.facts.pid => {
                files
            }
            _ => Files::new(adapter, &host.paths, &self.facts),
        };
        let (facts, screen) = (self.facts.clone(), Arc::clone(&self.screen));
        let done_with = self.done_with.as_ref().map(|(id, _)| id.clone());
        let read = tokio::task::spawn_blocking(move || {
            let seen = files.look(&facts, &screen, done_with.as_deref());
            (files, seen)
        });
        // It fails only while the Host daemon stops.
        let Ok((files, seen)) = read.await else {
            return;
        };
        self.files = Some(files);
        self.nothing = None;
        self.take_in(adapter, seen);
    }

    fn show_nothing(&mut self, reason: ChatUnavailableReason, text: &'static str) {
        self.nothing = Some(Nothing { reason, text });
        self.seen = None;
        self.files = None;
        self.request = None;
        self.chosen.clear();
        self.busy = false;
        self.show_panel((reason == ChatUnavailableReason::NotReadable).then_some((
            &[],
            "",
            "",
            "",
        )));
    }

    /// `(keys, link, title, text)` of the panel to show, if any. It keeps its id as long as one stays open.
    fn show_panel(&mut self, open: Option<(&[Hint], &str, &str, &str)>) {
        let Some((keys, link, title, text)) = open else {
            self.panel = None;
            return;
        };
        if self.panel.is_none() {
            self.panels += 1;
        }
        self.panel = Some(ChatPanel {
            title: title.to_owned(),
            text: text.to_owned(),
            ..phase::panel(format!("panel-{}", self.panels), &self.screen, keys, link)
        });
    }

    fn take_in(&mut self, adapter: &'static Adapter, mut seen: Seen) {
        if self
            .seen
            .as_ref()
            .is_some_and(|before| before.conversation != seen.conversation)
        {
            self.answered = None;
        }
        if self.sends.conversation != seen.conversation {
            self.sends.conversation.clone_from(&seen.conversation);
            self.sends.rows.clear();
        }
        if seen.limits.is_some() {
            self.limits = seen.limits.take();
        }
        if let Some(before) = seen.before.take() {
            self.work
                .push(Work::Seed(seen.conversation.clone(), before));
        }
        let working = seen.phase == Phase::Working;
        if !matches!(seen.look, Look::Ready { draft: Some(_), .. }) {
            self.waits_for_field = false;
        }
        if self.stop_failed != Some(self.facts.state_ms) || !working {
            self.stop_failed = None;
        }
        let request = phase::request(&seen.phase, &self.facts, seen.report.as_ref())
            .filter(|_| seen.unreadable.is_none());
        self.note_answer(request.as_ref(), working);
        if self.stuck.as_deref() != request.as_ref().map(|request| request.id.as_str()) {
            self.stuck = None;
        }
        self.request = request;

        let hints = |look: &Look| match look {
            Look::List(list) => list.hints.clone(),
            Look::Panel { keys, .. } => keys.clone(),
            Look::Ready { .. } | Look::Unknown { .. } => Vec::new(),
        };
        let still_works = format!("{} still works. These are its own keys.", adapter.name);
        let shown = hints(&seen.look);
        let open = if let Some(why) = seen.unreadable {
            Some((shown.as_slice(), "", "Shown as in the terminal", why))
        } else if self.stop_failed.is_some() {
            Some((
                shown.as_slice(),
                "",
                "Stop did not take effect",
                still_works.as_str(),
            ))
        } else if self.stuck.is_some() {
            Some((
                shown.as_slice(),
                "",
                "Finish this one here",
                "Sigo could not press all of its keys.",
            ))
        } else if let Phase::Panel { keys, link } = &seen.phase {
            Some((keys.as_slice(), link.as_str(), "", ""))
        } else {
            None
        };
        self.show_panel(open);

        let busy = working || self.facts.blocked();
        if self.busy && !busy {
            self.rested_at = Some(Instant::now());
            for chosen in self.chosen.values_mut() {
                chosen.problem.clear();
            }
        }
        let turn_ended = self.busy && !busy;
        self.busy = busy;
        if let Some(every) = adapter.limits_every
            && (self.limits_asked.is_none()
                || (turn_ended && self.limits_asked.is_some_and(|at| at.elapsed() >= every)))
        {
            self.limits_asked = Some(Instant::now());
            self.work.push(Work::Limits(
                adapter,
                self.facts.clone(),
                seen.transcript.clone(),
            ));
        }
        self.name_rows(&seen.folded);
        self.seen = Some(seen);
    }

    /// A request that went away while the agent went on was answered somewhere else.
    fn note_answer(&mut self, now: Option<&ChatRequest>, working: bool) {
        let Some(before) = &self.request else { return };
        let here = self
            .done_with
            .as_ref()
            .is_some_and(|(id, _)| *id == before.id);
        if now.map(|request| &request.id) == Some(&before.id) || here || !working {
            return;
        }
        self.answered = Some(ChatAnswered {
            request_id: before.id.clone(),
            question: question_of(before),
            at: now_ms(),
            ..Default::default()
        });
    }

    pub(crate) fn take_sends(&mut self) -> Sends {
        std::mem::take(&mut self.sends)
    }

    /// Puts the `send_id` of a sent message on its row, first come first served.
    fn name_rows(&mut self, folded: &Arc<Folded>) {
        let mut same = self
            .rows_of
            .as_ref()
            .is_some_and(|of| Arc::ptr_eq(of, folded));
        for row in &folded.rows {
            let Some(Kind::You(you)) = &row.kind else {
                continue;
            };
            if self.sends.waiting.is_empty() {
                break;
            }
            if self.sends.rows.contains_key(&row.id) {
                continue;
            }
            let of = self.sends.waiting.iter().position(|sent| {
                same_words(&you.text, &sent.text) && (row.at == 0 || row.at + 5000 > sent.at)
            });
            if let Some(sent) = of.and_then(|at| self.sends.waiting.remove(at)) {
                self.sends.rows.insert(row.id.clone(), sent.id);
                same = false;
            }
        }
        if same {
            return;
        }
        let mut rows = folded.rows.clone();
        for row in &mut rows {
            if let (Some(Kind::You(you)), Some(id)) = (&mut row.kind, self.sends.rows.get(&row.id))
            {
                you.send_id.clone_from(id);
            }
        }
        self.rows = Arc::new(rows);
        self.rows_of = Some(Arc::clone(folded));
    }

    /// What clients are told.
    pub(crate) fn snapshot(&self) -> Snapshot {
        let (Some(adapter), Some(seen), None) = (self.adapter, &self.seen, &self.nothing) else {
            let nothing = self.nothing.as_ref();
            return Snapshot {
                agent: self.facts.app.clone().unwrap_or_default(),
                status: ChatStatus {
                    phase: Some(StatusPhase::Unavailable(ChatUnavailable {
                        reason: nothing.map_or(0, |nothing| nothing.reason as i32),
                        text: nothing.map_or("", |nothing| nothing.text).to_owned(),
                        panel: self.panel.clone(),
                    })),
                    ..Default::default()
                },
                ..Default::default()
            };
        };
        let folded = &seen.folded;
        let mut waiting: Vec<&Sent> = self.sends.waiting.iter().collect();
        let queued = folded
            .queued
            .iter()
            .cloned()
            .map(|mut queued| {
                let of = waiting
                    .iter()
                    .position(|sent| same_words(&queued.text, &sent.text));
                if let Some(at) = of {
                    queued.send_id.clone_from(&waiting.remove(at).id);
                }
                queued
            })
            .collect();
        Snapshot {
            agent: adapter.app.to_owned(),
            agent_name: adapter.name.to_owned(),
            conversation: seen.conversation.clone(),
            epoch: seen.epoch,
            rows: Arc::clone(&self.rows),
            older: seen.older,
            status: ChatStatus {
                phase: Some(self.phase(seen)),
                tasks: folded.tasks.clone(),
                background: folded.background.clone(),
                queued,
                settings: self.settings(seen),
                limits: self
                    .limits
                    .as_ref()
                    .map(|reading| to_chat(reading, now_ms())),
                answered: self.answered.clone(),
            },
        }
    }

    fn phase(&self, seen: &Seen) -> StatusPhase {
        if let Some(why) = seen.unreadable {
            return StatusPhase::Unavailable(ChatUnavailable {
                reason: ChatUnavailableReason::NotReadable as i32,
                text: why.to_owned(),
                panel: self.panel.clone(),
            });
        }
        if let Some(panel) = &self.panel {
            return StatusPhase::Panel(panel.clone());
        }
        if let Some(request) = &self.request {
            return StatusPhase::Asking(ChatAsking {
                request: Some(request.clone()),
            });
        }
        let folded = &seen.folded;
        match &seen.phase {
            Phase::Idle { example, .. }
                if seen.conversation.is_empty() && folded.rows.is_empty() =>
            {
                StatusPhase::NotStarted(ChatNotStarted {
                    example: example.clone(),
                })
            }
            Phase::Idle { suggestion, .. } => StatusPhase::Idle(ChatIdle {
                suggestion: suggestion.clone(),
                unsent_text: matches!(seen.look, Look::Ready { draft: Some(_), .. }),
            }),
            _ => StatusPhase::Working(ChatWorking {
                // The record of a turn that has just begun still ends with the one before.
                since: if folded.open_turn {
                    folded.since
                } else {
                    self.facts.state_ms
                },
                line: folded.line.clone(),
                agents: folded.agents,
            }),
        }
    }

    fn settings(&self, seen: &Seen) -> Vec<ChatSetting> {
        SETTINGS
            .iter()
            .filter_map(|(id, name)| {
                let now = seen.settings.iter().find(|setting| setting.id == *id)?;
                let chosen = self.chosen.get(id);
                let taken = chosen
                    .and_then(|chosen| chosen.taken.as_ref())
                    .filter(|(_, before)| *before == now.value);
                Some(ChatSetting {
                    id: (*id).to_owned(),
                    name: (*name).to_owned(),
                    value: taken.map_or(&now.value, |(label, _)| label).clone(),
                    waiting: chosen
                        .and_then(|chosen| chosen.waiting.as_ref())
                        .map(|(_, label)| label.clone())
                        .unwrap_or_default(),
                    problem: chosen
                        .map(|chosen| chosen.problem.clone())
                        .unwrap_or_default(),
                })
            })
            .collect()
    }

    /// When to look again although nothing is reported; none lets the reader sleep.
    pub(crate) fn look_again(&self) -> Option<Duration> {
        if self.nothing.is_some() {
            return self.panel.as_ref().map(|_| LOOK_AGAIN);
        }
        let seen = self.seen.as_ref()?;
        let settles = self
            .rested_at
            .is_some_and(|at| at.elapsed() < SETTLES_WITHIN);
        if self.panel.is_some()
            || !matches!(seen.phase, Phase::Idle { .. })
            || self.facts.state.is_none()
            || self.has_waiting()
            || self.waits_for_field
            || seen.limits_due
            || settles
        {
            return Some(LOOK_AGAIN);
        }
        // The numbers of a window go when it is reset.
        let windows = self.limits.iter().flat_map(|reading| &reading.groups);
        let now = now_ms();
        windows
            .flat_map(|(_, windows)| windows)
            .map(|window| window.resets_at.saturating_sub(now))
            .filter_map(|left| u64::try_from(left).ok().filter(|left| *left > 0))
            .min()
            .map(|left| Duration::from_millis(left) + LOOK_AGAIN)
    }

    pub(crate) fn facts(&self) -> &TerminalFacts {
        &self.facts
    }

    pub(crate) fn watched(&self) -> &[PathBuf] {
        self.seen.as_ref().map_or(&[], |seen| &seen.watch)
    }

    pub(crate) fn take_work(&mut self) -> Vec<Work> {
        std::mem::take(&mut self.work)
    }

    pub(crate) fn take_late(&mut self, late: Late) {
        match late {
            Late::Seed(conversation, seed) => {
                if let Some(files) = &mut self.files {
                    files.reader.plant(&conversation, seed);
                }
            }
            Late::Limits(reading) => {
                if reading.is_some() {
                    self.limits = reading;
                }
            }
        }
    }

    /// Runs `read` on the files, away from the threads that serve requests.
    async fn with_files<T: Send + 'static>(
        &mut self,
        read: impl FnOnce(&mut Files) -> T + Send + 'static,
    ) -> Option<T> {
        let mut files = self.files.take()?;
        let done = tokio::task::spawn_blocking(move || {
            let result = read(&mut files);
            (files, result)
        });
        let (files, result) = done.await.ok()?;
        self.files = Some(files);
        Some(result)
    }

    // --- Reading more ---

    fn is_open(&self, conversation: &str) -> bool {
        self.seen
            .as_ref()
            .is_some_and(|seen| seen.conversation == conversation)
    }

    /// Up to `count` rows before the row `before`, and whether there are more; none when that row is gone.
    pub(crate) async fn read_older(
        &mut self,
        conversation: &str,
        before: &str,
        count: usize,
    ) -> Option<(Vec<ChatRow>, bool)> {
        self.refresh().await;
        loop {
            if !self.is_open(conversation) {
                return None;
            }
            let at = self.rows.iter().position(|row| row.id == before)?;
            let more = self.seen.as_ref().is_some_and(|seen| seen.older);
            if at >= count || !more || !self.with_files(|files| files.reader.grow()).await? {
                let from = at.saturating_sub(count);
                let rows = self.rows.get(from..at).unwrap_or_default().to_vec();
                return Some((rows, from > 0 || more));
            }
            self.refresh().await;
        }
    }

    pub(crate) async fn read_detail(&mut self, conversation: &str, id: &str) -> Option<ChatDetail> {
        if !self.is_open(conversation) || self.files.is_none() {
            self.refresh().await;
        }
        if !self.is_open(conversation) {
            return None;
        }
        let id = id.to_owned();
        self.with_files(move |files| files.reader.detail(&id, &files.folded.groups))
            .await?
    }

    /// What the agent did since `since`. An error is one sentence that says why it cannot be read.
    pub(crate) async fn record(&mut self, since: i64) -> Result<AttemptRecord, NoRecord> {
        let deadline = Instant::now() + FOUND_WITHIN;
        loop {
            self.refresh().await;
            if let Some(StatusPhase::Unavailable(why)) = self.snapshot().status.phase {
                return Err(NoRecord(why.text));
            }
            let read = self.with_files(move |files| files.reader.record(since));
            if let Some(record) = read.await.flatten() {
                return Ok(record);
            }
            if Instant::now() >= deadline {
                return Err(NoRecord("This agent has no conversation yet".to_owned()));
            }
            sleep(FIND_AGAIN).await;
        }
    }

    /// The choices of a setting, and the command that opens the agent's own longer list.
    pub(crate) async fn read_choices(
        &mut self,
        setting: &str,
    ) -> Result<(Vec<ChatChoice>, &'static str), ChatRefusal> {
        self.refresh().await;
        let Some(&(id, _)) = SETTINGS.iter().find(|(id, _)| *id == setting) else {
            return Err(stale());
        };
        let known = self
            .with_files(move |files| files.settings.choices(id))
            .await
            .ok_or_else(|| ChatRefusal::from(InputFailure::Unavailable))?;
        let command = match known {
            Choices::Known(choices, more) => return Ok((choices, more)),
            Choices::OnScreen(command) => command,
        };
        let now = self.settings_now();
        // What can be chosen for one may hang on the other.
        let others = |settings: &[Setting]| -> Vec<Setting> {
            settings.iter().filter(|it| it.id != id).cloned().collect()
        };
        let kept = self
            .chosen
            .get(id)
            .and_then(|chosen| chosen.choices.clone());
        let choices = match kept {
            Some((for_these, choices)) if for_these == others(&now) => choices,
            _ => {
                let (host, terminal, adapter) = self.seat()?;
                let seat = seat(&host, &terminal, adapter);
                self.empty_field()?;
                let choices = seat.read_choices(command).await?;
                self.chosen.entry(id).or_default().choices = Some((others(&now), choices.clone()));
                choices
            }
        };
        let value = now
            .iter()
            .find(|setting| setting.id == id)
            .map(|setting| setting.value.as_str())
            .filter(|value| !value.is_empty());
        let marked = choices
            .into_iter()
            .map(|choice| ChatChoice {
                current: value.map_or(choice.current, |value| names(&choice, value)),
                ..choice
            })
            .collect();
        Ok((marked, ""))
    }

    fn settings_now(&self) -> Vec<Setting> {
        self.seen
            .as_ref()
            .map(|seen| seen.settings.clone())
            .unwrap_or_default()
    }

    // --- Acting ---

    fn seat(&self) -> Result<(Arc<Host>, TerminalRef, &'static Adapter), ChatRefusal> {
        let adapter = self
            .adapter
            .filter(|_| self.nothing.is_none())
            .ok_or_else(|| ChatRefusal::from(InputFailure::Unavailable))?;
        Ok((Arc::clone(&self.host), self.terminal.clone(), adapter))
    }

    /// A command can be typed now: the agent rests and its message field is empty.
    fn empty_field(&self) -> Result<(), ChatRefusal> {
        let busy = || {
            refuse(
                ChatRefusalCode::Busy,
                "Wait until the agent is ready, then try again.",
            )
        };
        let seen = self.seen.as_ref().ok_or_else(busy)?;
        match (&seen.look, &seen.phase) {
            (Look::Ready { draft: None, .. }, Phase::Idle { .. }) => Ok(()),
            (Look::Ready { draft: Some(_), .. }, Phase::Idle { .. }) => Err(refuse(
                ChatRefusalCode::Busy,
                "The terminal has text that was not sent. Send or delete it first.",
            )),
            _ => Err(busy()),
        }
    }

    pub(crate) async fn send(
        &mut self,
        send_id: &str,
        text: &str,
        images: &[String],
        replace_draft: bool,
    ) -> Result<(), ChatRefusal> {
        self.refresh().await;
        let (host, terminal, adapter) = self.seat()?;
        let seat = seat(&host, &terminal, adapter);
        let message = with_images(text, images);
        if message.trim().is_empty() || !may_be_typed(&message) {
            return Err(unknown_text());
        }
        let message = adapter.keys.ready_to_send(message);
        let shown = seat
            .until(DRAWN_WITHIN, |_, look| {
                (!matches!(look, Look::Unknown { .. })).then(|| look.clone())
            })
            .await?;
        let field = shown.is_some();
        match shown {
            Some(Look::Ready { draft: None, .. }) => {}
            Some(Look::Ready {
                draft: Some(draft), ..
            }) => {
                if !replace_draft && self.handed_back.as_ref() != Some(&draft) {
                    self.waits_for_field = true;
                    return Err(ChatRefusal {
                        draft,
                        ..refuse(
                            ChatRefusalCode::Draft,
                            "The terminal has text that was not sent.",
                        )
                    });
                }
                clear_draft(&seat).await?;
            }
            None if !self.facts.blocked() => {
                // No field shows. The agent may have exited meanwhile, and its shell would run the
                // message.
                self.refresh().await;
                let (_, _, now) = self.seat()?;
                if !std::ptr::eq(now, adapter) || self.facts.blocked() {
                    return Err(waits());
                }
            }
            _ => return Err(waits()),
        }
        self.handed_back = None;
        let at = now_ms();
        let started = if field && message.starts_with('/') {
            seat.run(&message).await?;
            None
        } else {
            let force = self.facts.blocked();
            host.port.send(&terminal, message.clone(), force).await?
        };
        if started != Some(true) && !self.busy {
            confirm_sent(&seat, &message).await?;
        }
        if self.sends.waiting.len() >= MOST_SENT {
            self.sends.waiting.pop_front();
        }
        self.sends.waiting.push_back(Sent {
            id: send_id.to_owned(),
            text: text.to_owned(),
            at,
        });
        self.refresh().await;
        Ok(())
    }

    /// With `replace_draft` off it refuses while the row for own words holds some.
    pub(crate) async fn answer(
        &mut self,
        request_id: &str,
        answers: &[ChatQuestionAnswer],
        device: &str,
        replace_draft: bool,
    ) -> Result<Ended, ChatRefusal> {
        self.refresh().await;
        let (host, terminal, adapter) = self.seat()?;
        let request = self
            .request
            .clone()
            .filter(|request| request.id == request_id && self.panel.is_none())
            .ok_or_else(stale)?;
        let replies = phase::replies(&request, answers)
            .filter(|replies| {
                replies
                    .iter()
                    .all(|it| it.text.is_empty() || may_be_typed(&it.text))
            })
            .ok_or_else(unknown_text)?;
        let ended = Ended {
            turn: self.facts.turn,
            since: self.facts.state_ms,
        };
        let seat = seat(&host, &terminal, adapter);
        let pressed = match self.seen.as_ref().map(|seen| &seen.phase) {
            Some(Phase::Questions(asked)) => {
                if !replace_draft && let Some(draft) = seat.words_typed(&asked.questions).await? {
                    return Err(ChatRefusal {
                        draft,
                        ..refuse(
                            ChatRefusalCode::Draft,
                            "Somebody types an answer in the terminal.",
                        )
                    });
                }
                seat.answer_questions(&asked.questions, &replies).await
            }
            Some(Phase::Choose(_, list)) => {
                let reply = replies.first().ok_or_else(stale)?;
                seat.answer_list(list, reply).await
            }
            _ => return Err(stale()),
        };
        if let Err(miss) = pressed {
            if miss == Miss::Stuck {
                self.stuck = Some(request.id);
            }
            self.refresh().await;
            return Err(miss.into());
        }
        self.done_with = Some((request.id.clone(), ended.since));
        self.answered = Some(ChatAnswered {
            request_id: request.id.clone(),
            question: question_of(&request),
            answer: phase::answer_words(&request, &replies),
            device: device.to_owned(),
            at: now_ms(),
        });
        self.refresh().await;
        Ok(ended)
    }

    pub(crate) async fn press(&mut self, panel_id: &str, input: Input) -> Result<(), ChatRefusal> {
        self.refresh().await;
        let panel = self
            .panel
            .clone()
            .filter(|panel| panel.id == panel_id)
            .ok_or_else(stale)?;
        let host = Arc::clone(&self.host);
        match input {
            Input::Key(key) => {
                if !phase::panel_takes(&panel, &key) {
                    return Err(stale());
                }
                let keys = key.split(' ').map(str::to_owned).collect();
                host.port.keys(&self.terminal, keys).await?;
            }
            Input::Text(text) => {
                if text.is_empty() || !may_be_typed(&text) {
                    return Err(unknown_text());
                }
                let takes_enter = panel.keys.iter().any(|key| key.key == "enter");
                // Where the panel has a button for Enter, the person presses it.
                // shortcut: core types only ASCII without Enter, so other text goes in with it; use `terminal.send`
                // without Enter once core has that.
                if takes_enter && text.bytes().all(|byte| (b' '..=b'~').contains(&byte)) {
                    let typed = text.chars().map(|ch| match ch {
                        ' ' => "space".to_owned(),
                        ch => ch.to_string(),
                    });
                    host.port.keys(&self.terminal, typed.collect()).await?;
                } else {
                    host.port.send(&self.terminal, text, true).await?;
                }
            }
        }
        let before = Arc::clone(&self.screen);
        for _ in 0..8 {
            sleep(Duration::from_millis(25)).await;
            self.refresh().await;
            if self.screen != before {
                break;
            }
        }
        Ok(())
    }

    pub(crate) async fn stop(&mut self) -> Result<(), ChatRefusal> {
        self.refresh().await;
        let (host, terminal, adapter) = self.seat()?;
        if !self.busy {
            return Ok(());
        }
        let since = self.facts.state_ms;
        let stopped = match adapter.keys.stop {
            None => host.port.stop(&terminal).await?,
            Some(key) => {
                host.port.keys(&terminal, vec![key.to_owned()]).await?;
                let end = Instant::now() + STOPS_WITHIN;
                loop {
                    self.refresh().await;
                    if !self.busy || Instant::now() >= end {
                        break !self.busy;
                    }
                    sleep(Duration::from_millis(100)).await;
                }
            }
        };
        self.refresh().await;
        if !stopped && self.busy && self.facts.state_ms == since {
            self.stop_failed = Some(since);
            self.refresh().await;
        }
        if adapter.keys.hands_back
            && let Some(Seen {
                look: Look::Ready { draft, .. },
                ..
            }) = &self.seen
        {
            self.handed_back.clone_from(draft);
        }
        Ok(())
    }

    pub(crate) async fn set(&mut self, setting: &str, choice: &str) -> Result<(), ChatRefusal> {
        self.refresh().await;
        self.seat()?;
        let Some(&(id, _)) = SETTINGS.iter().find(|(id, _)| *id == setting) else {
            return Err(stale());
        };
        if choice.is_empty() || !may_be_typed(choice) {
            return Err(unknown_text());
        }
        let label = self.label_of(id, choice).await;
        let chosen = self.chosen.entry(id).or_default();
        chosen.problem.clear();
        chosen.taken = None;
        chosen.waiting = Some((choice.to_owned(), label));
        // One that cannot be made now waits until the agent is ready.
        self.apply_waiting().await;
        Ok(())
    }

    async fn label_of(&mut self, id: &'static str, choice: &str) -> String {
        let choices = match self
            .chosen
            .get(id)
            .and_then(|chosen| chosen.choices.clone())
        {
            Some((_, choices)) => choices,
            None => match self
                .with_files(move |files| files.settings.choices(id))
                .await
            {
                Some(Choices::Known(choices, _)) => choices,
                _ => Vec::new(),
            },
        };
        choices
            .iter()
            .find(|known| known.id == choice)
            .map_or_else(|| choice.to_owned(), |known| known.label.clone())
    }

    pub(crate) fn has_waiting(&self) -> bool {
        self.chosen.values().any(|chosen| chosen.waiting.is_some())
    }

    /// Makes the changes that waited for the agent, one after the other.
    pub(crate) async fn apply_waiting(&mut self) {
        for (id, _) in SETTINGS {
            if self.empty_field().is_err() {
                return;
            }
            let Some((choice, label)) = self
                .chosen
                .get_mut(id)
                .and_then(|chosen| chosen.waiting.take())
            else {
                continue;
            };
            self.apply(id, choice, label).await;
        }
    }

    async fn apply(&mut self, id: &'static str, choice: String, label: String) {
        let Ok((host, terminal, adapter)) = self.seat() else {
            return;
        };
        let value = |session: &Self| -> String {
            let now = session.settings_now();
            now.into_iter()
                .find(|setting| setting.id == id)
                .map(|setting| setting.value)
                .unwrap_or_default()
        };
        let before = value(self);
        let change = self
            .with_files(move |files| files.settings.change(id, &choice))
            .await
            .flatten();
        let typed = matches!(change, Some(Change::Type(_)));
        let mut took = match &change {
            Some(change) => seat(&host, &terminal, adapter).change(change).await.is_ok(),
            None => false,
        };
        let end = Instant::now() + CHANGES_WITHIN;
        while took {
            self.refresh().await;
            if value(self) != before || same_words(&value(self), &label) {
                break;
            }
            if self.empty_field().is_err() {
                // It asks something first.
                break;
            }
            // An agent that does not say what it uses shows nothing to wait for.
            let silent = !typed && before.is_empty();
            if silent || Instant::now() >= end {
                // A typed command shows at once. Its own list says that it took the row by closing.
                took = !typed;
                break;
            }
            sleep(Duration::from_millis(100)).await;
        }
        let chosen = self.chosen.entry(id).or_default();
        if took {
            chosen.taken = Some((label, before));
        } else {
            chosen.problem = if before.is_empty() {
                format!("{} did not take it", adapter.name)
            } else {
                format!("{} kept {before}", adapter.name)
            };
        }
    }
}

fn seat<'a>(host: &'a Host, terminal: &'a TerminalRef, adapter: &'static Adapter) -> Seat<'a> {
    Seat {
        port: &*host.port,
        terminal,
        adapter,
    }
}

fn question_of(request: &ChatRequest) -> String {
    match request.questions.first() {
        Some(question) if !question.text.is_empty() => question.text.clone(),
        _ => request.about.clone(),
    }
}

fn names(choice: &ChatChoice, value: &str) -> bool {
    choice.id == value || same_words(&choice.label, value)
}

async fn clear_draft(seat: &Seat<'_>) -> Result<(), ChatRefusal> {
    for _ in 0..DRAFT_LINES {
        seat.press(&["ctrl+u"]).await?;
        let left = seat
            .until(DRAWN_WITHIN, |_, look| match look {
                Look::Ready { draft, .. } => Some(draft.is_some()),
                _ => None,
            })
            .await?;
        if left == Some(false) {
            return Ok(());
        }
    }
    Err(Miss::Stuck.into())
}

/// A paste can swallow the Enter after it, so a message that still stands in the field gets another one.
async fn confirm_sent(seat: &Seat<'_>, message: &str) -> Result<(), ChatRefusal> {
    let gone = |_: &Screen, look: &Look| (!still_there(look, message)).then_some(());
    if seat.until(DRAWN_WITHIN, gone).await?.is_some() {
        return Ok(());
    }
    seat.press(&["enter"]).await?;
    if seat.until(DRAWN_WITHIN, gone).await?.is_some() {
        return Ok(());
    }
    Err(InputFailure::Unknown.into())
}
