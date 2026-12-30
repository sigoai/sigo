//! Entries of a transcript become the rows of a Chat state (ADR-0102). A pure function, the same for
//! every agent.

use std::collections::{HashMap, HashSet};

use crate::chat::{
    ChatAgent, ChatBackground, ChatBackgroundItem, ChatFileChange, ChatNotice, ChatNoticeTone,
    ChatQueued, ChatReply, ChatRow, ChatStep, ChatStepKind, ChatSteps, ChatTask, ChatTasks,
    ChatTurnEnd, ChatWorkState, ChatYou, Kind,
};
use sigo_types::id::ChatRowId;

use crate::model::{
    AskQuestion, Entry, MessageKind, NoticeEntry, NoticeTone, PlanEntry, PlanTaskStatus,
    ToolCallEntry, ToolKind, ToolResultEntry, ToolResultStatus,
};
use crate::words;

/// What came before the entries at hand: tasks and background work that still count.
#[derive(Debug, Clone, Default)]
pub(crate) struct Seed {
    pub plans: Vec<PlanEntry>,
    /// Calls that went on in the background, with their results.
    pub background: Vec<Entry>,
}

pub(crate) struct Transcript<'a> {
    pub entries: &'a [Entry],
    /// What subagents did, by the call that started them.
    pub nested: &'a HashMap<sigo_types::id::ProviderToolId, &'a [Entry]>,
    pub seed: &'a Seed,
    /// The newest plan of an agent whose transcript has none.
    pub plan: Option<&'a PlanEntry>,
    /// The agent works or waits for an answer, so the last turn goes on.
    pub live: bool,
    pub agent_name: &'a str,
    /// When this agent process started. What an earlier one left in the background is gone.
    pub started_at: i64,
}

/// Questions the agent waits on.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Asked {
    pub id: String,
    pub questions: Vec<AskQuestion>,
    pub at: i64,
}

#[derive(Debug, Clone, Default)]
pub(crate) struct Folded {
    pub rows: Vec<ChatRow>,
    /// The steps of each `steps` row, by its id.
    pub groups: HashMap<ChatRowId, Vec<ChatStep>>,
    pub tasks: Option<ChatTasks>,
    pub background: Option<ChatBackground>,
    /// When the turn at hand started, and what the agent does now.
    pub since: i64,
    pub line: String,
    pub agents: u32,
    /// Messages that wait for the turn to end.
    pub queued: Vec<ChatQueued>,
    pub asked: Option<Asked>,
    /// The transcript ends in the middle of a turn. For an agent that does not report its state.
    pub open_turn: bool,
}

/// The person wrote, or the agent started by itself because something in the background ended.
fn starts_turn(entry: &Entry) -> bool {
    match entry {
        Entry::Message(message) => message.kind == MessageKind::User,
        Entry::Command(_) => true,
        Entry::Notice(notice) => !notice.mid_turn && notice.tool_use_id.is_some(),
        _ => false,
    }
}

/// What Claude Code prints when a list was closed without a choice. Sigo opens and closes some itself, to read them.
fn closed_unused(output: &str) -> bool {
    let output = output.trim();
    output == "Cancelled" || output.starts_with("Kept ") || output.ends_with(" dismissed")
}

/// Where the first whole turn of a window starts.
pub(crate) fn first_turn(entries: &[Entry]) -> Option<usize> {
    entries.iter().position(starts_turn)
}

/// Results, and how background work ended, by the call they belong to.
struct Ends<'a> {
    results: HashMap<&'a str, &'a ToolResultEntry>,
    notices: HashMap<&'a str, &'a NoticeEntry>,
    stopped: HashSet<&'a str>,
}

impl<'a> Ends<'a> {
    fn of(entries: impl Iterator<Item = &'a Entry>) -> Self {
        let mut ends = Self {
            results: HashMap::new(),
            notices: HashMap::new(),
            stopped: HashSet::new(),
        };
        for entry in entries {
            match entry {
                Entry::ToolResult(result) => {
                    ends.results.insert(result.tool_use_id.as_str(), result);
                }
                Entry::Notice(notice) => {
                    if let Some(id) = &notice.tool_use_id {
                        ends.notices.insert(id.as_str(), notice);
                    }
                }
                // Background work the agent stopped itself ends without a notice.
                Entry::ToolCall(call)
                    if matches!(call.name.as_str(), "TaskStop" | "KillShell" | "KillBash") =>
                {
                    ends.stopped
                        .extend(call.input.iter().map(|pair| pair.value.as_str()));
                }
                _ => {}
            }
        }
        ends
    }

    /// A call that went on in the background: where it stands.
    fn background(&self, call: &ToolCallEntry) -> Option<ChatWorkState> {
        let result = self.results.get(call.tool_use_id.as_str())?;
        if !result.background {
            return None;
        }
        Some(match self.notices.get(call.tool_use_id.as_str()) {
            Some(notice) => match notice.tone {
                NoticeTone::Done => ChatWorkState::Done,
                NoticeTone::Failed => ChatWorkState::Failed,
                NoticeTone::Stopped => ChatWorkState::Stopped,
            },
            None if result
                .task_id
                .as_ref()
                .is_some_and(|id| self.stopped.contains(id.as_str())) =>
            {
                ChatWorkState::Stopped
            }
            None => ChatWorkState::Running,
        })
    }

    fn state(&self, call: &ToolCallEntry, live: bool) -> ChatWorkState {
        self.background(call).unwrap_or_else(|| {
            words::state_of(self.results.get(call.tool_use_id.as_str()).copied(), live)
        })
    }
}

/// The turn being folded.
#[derive(Default)]
struct Turn {
    /// Its first row, and whether anything but the person's own message is in it.
    from: usize,
    started: i64,
    ended: i64,
    files: Vec<ChatFileChange>,
    steps: Vec<ChatStep>,
    steps_at: i64,
    worked: bool,
}

pub(crate) fn fold(transcript: &Transcript<'_>) -> Folded {
    let entries = transcript.entries;
    let ends = Ends::of(
        entries
            .iter()
            .chain(transcript.nested.values().copied().flatten())
            .chain(&transcript.seed.background),
    );
    let last_turn = entries.iter().rposition(starts_turn).unwrap_or(0);
    let mut out = Folded::default();
    let mut turn = Turn::default();
    let mut plan = Plan::default();
    for change in &transcript.seed.plans {
        plan.apply(change, false);
    }
    let mut closed = true;

    for (index, entry) in entries.iter().enumerate() {
        // A transcript may contain malformed IDs. Only addressable entries can become rows.
        let Ok(id) = entry.id().parse::<ChatRowId>() else {
            continue;
        };
        let at = entry.at_ms();
        let live = transcript.live && index >= last_turn;
        if starts_turn(entry) {
            end_turn(&mut out, &mut turn, true);
            turn.started = at;
            plan.changed_now = false;
            closed = false;
        }
        if at > 0 {
            if turn.started == 0 {
                turn.started = at;
            }
            turn.ended = at;
        }
        match entry {
            Entry::Message(message) => match message.kind {
                MessageKind::User => {
                    let (images, text) = sent_images(&message.text);
                    out.rows.push(row(
                        id,
                        at,
                        Kind::You(ChatYou {
                            text: text.to_owned(),
                            images,
                            ..Default::default()
                        }),
                    ));
                }
                MessageKind::Assistant if !message.ask.is_empty() => {
                    turn.worked = true;
                    push_step(&mut turn, at, question_step(id, &message.ask));
                }
                MessageKind::Assistant => {
                    turn.worked = true;
                    end_steps(&mut out, &mut turn);
                    out.rows.push(row(
                        id,
                        at,
                        Kind::Reply(ChatReply {
                            text: message.text.clone(),
                        }),
                    ));
                }
                MessageKind::Compaction => {
                    end_steps(&mut out, &mut turn);
                    // After an answer it stands between two turns.
                    if matches!(
                        out.rows.last(),
                        Some(ChatRow {
                            kind: Kind::Reply(_),
                            ..
                        })
                    ) {
                        end_turn(&mut out, &mut turn, true);
                    }
                    let mut line = notice(
                        id,
                        at,
                        &format!(
                            "The conversation got long, so {} shortened it.",
                            transcript.agent_name
                        ),
                        ChatNoticeTone::Divider,
                    );
                    line.opens = !message.text.is_empty();
                    out.rows.push(line);
                }
            },
            Entry::Command(command) => {
                let (images, text) = sent_images(&command.text);
                out.rows.push(row(
                    id,
                    at,
                    Kind::You(ChatYou {
                        text: text.to_owned(),
                        images,
                        command: true,
                        ..Default::default()
                    }),
                ));
            }
            Entry::CommandOutput(output) => {
                // It belongs to the command right before it, which is done now.
                closed = true;
                if let Some(last) = out.rows.last_mut()
                    && matches!(&last.kind, Kind::You(you) if you.command)
                {
                    if closed_unused(&output.text) {
                        out.rows.pop();
                    } else if !output.text.trim().is_empty() {
                        last.opens = true;
                    }
                }
            }
            Entry::Thinking(thinking) => {
                turn.worked = true;
                if !thinking.text.trim().is_empty() {
                    let next = entries.get(index + 1).map_or(0, Entry::at_ms);
                    let running = live && index + 1 == entries.len();
                    push_step(&mut turn, at, thought(id, next - at, at, running));
                }
            }
            Entry::ToolCall(call) if call.tool == ToolKind::Agent => {
                turn.worked = true;
                end_steps(&mut out, &mut turn);
                let nested = transcript
                    .nested
                    .get(&call.tool_use_id)
                    .copied()
                    .unwrap_or_default();
                for inner in nested {
                    if let Entry::ToolCall(inner) = inner {
                        note_edit(&mut turn, inner, &ends);
                    }
                }
                let agent = agent_row(call, nested, &ends, live);
                if agent.1.state == ChatWorkState::Running {
                    out.agents += 1;
                }
                let mut shown = row(id, at, Kind::Agent(agent.1));
                shown.opens = agent.0;
                out.rows.push(shown);
            }
            Entry::ToolCall(call) => {
                turn.worked = true;
                note_edit(&mut turn, call, &ends);
                let result = ends.results.get(call.tool_use_id.as_str()).copied();
                let state = ends.state(call, live);
                let mut step = words::step(id, call, result, state);
                if ends.background(call) == Some(ChatWorkState::Running) {
                    "in the background".clone_into(&mut step.note);
                }
                push_step(&mut turn, at, step);
            }
            Entry::ToolResult(_) => {}
            Entry::Plan(change) => plan.apply(change, true),
            Entry::Queue(change) if change.waits => out.queued.push(ChatQueued {
                id,
                text: change.text.clone(),
                send_id: None,
            }),
            Entry::Queue(change) => {
                let at = out.queued.iter().position(|it| it.text == change.text);
                if !out.queued.is_empty() {
                    out.queued.remove(at.unwrap_or(0));
                }
            }
            Entry::Notice(entry) => {
                end_steps(&mut out, &mut turn);
                turn.worked = true;
                add_notice(&mut out, id, entry, at, entries);
                if entry.tone == NoticeTone::Stopped && entry.tool_use_id.is_none() {
                    end_turn(&mut out, &mut turn, true);
                    closed = true;
                }
            }
        }
        if starts_turn(entry) {
            turn.worked = false;
        }
    }
    out.since = turn.started;
    let replied = matches!(
        out.rows.last(),
        Some(ChatRow {
            kind: Kind::Reply(_),
            ..
        })
    ) && turn.steps.is_empty();
    out.open_turn = !closed && !replied;
    if let Some(change) = transcript.plan {
        let turn_began = entries.get(last_turn).map_or(0, Entry::at_ms);
        plan.apply(change, words::at_ms(change.at.as_deref()) >= turn_began);
    }
    end_turn(&mut out, &mut turn, !transcript.live);

    out.asked = transcript
        .live
        .then(|| asked(entries.get(last_turn..).unwrap_or_default(), &ends))
        .flatten();
    out.line = entries
        .get(last_turn..)
        .unwrap_or_default()
        .iter()
        .rev()
        .find_map(|entry| match entry {
            Entry::ToolCall(call) if !ends.results.contains_key(call.tool_use_id.as_str()) => {
                Some(words::now(call))
            }
            _ => None,
        })
        .unwrap_or_else(|| "Thinking".to_owned());
    if !transcript.live {
        out.queued.clear();
    }
    out.tasks = plan.tasks(transcript.live);
    out.background = background(transcript, &ends);
    out
}

fn row(id: ChatRowId, at: i64, kind: Kind) -> ChatRow {
    ChatRow {
        id,
        at,
        kind,
        end: None,
        opens: false,
    }
}

fn notice(id: ChatRowId, at: i64, text: &str, tone: ChatNoticeTone) -> ChatRow {
    row(
        id,
        at,
        Kind::Notice(ChatNotice {
            text: text.to_owned(),
            tone,
            code: String::new(),
        }),
    )
}

fn add_notice(out: &mut Folded, id: ChatRowId, entry: &NoticeEntry, at: i64, entries: &[Entry]) {
    let tone = match entry.tone {
        NoticeTone::Failed => ChatNoticeTone::Failed,
        NoticeTone::Done | NoticeTone::Stopped => ChatNoticeTone::Plain,
    };
    let agent = entry.tool_use_id.as_ref().and_then(|id| {
        entries.iter().find_map(|entry| match entry {
            Entry::ToolCall(call) if call.tool_use_id == *id && call.tool == ToolKind::Agent => {
                Some(agent_name(call))
            }
            _ => None,
        })
    });
    let text = match (agent, entry.tone) {
        (Some(agent), NoticeTone::Done) => format!("{agent} finished in the background"),
        (Some(agent), NoticeTone::Failed) => format!("{agent} failed in the background"),
        (Some(agent), NoticeTone::Stopped) => format!("{agent} was stopped"),
        (None, NoticeTone::Stopped) if entry.tool_use_id.is_none() => {
            "You stopped this turn".to_owned()
        }
        (None, _) => entry.text.clone(),
    };
    // A retry that fails the same way takes the place of the one before it.
    if tone == ChatNoticeTone::Failed
        && let Some(last) = out.rows.last_mut()
        && matches!(&last.kind, Kind::Notice(before)
            if before.tone == tone && before.text == text)
    {
        last.at = at;
        return;
    }
    let mut shown = notice(id, at, &text, tone);
    shown.opens = entry.result.as_ref().is_some_and(|text| !text.is_empty());
    out.rows.push(shown);
}

fn push_step(turn: &mut Turn, at: i64, step: ChatStep) {
    if turn.steps.is_empty() {
        turn.steps_at = at;
    }
    turn.steps.push(step);
}

fn thought(id: ChatRowId, took: i64, at: i64, running: bool) -> ChatStep {
    let took = if at > 0 { took } else { 0 };
    let verb = if running {
        "Thinking".to_owned()
    } else if took >= 1000 {
        format!("Thought for {}", words::duration(took))
    } else {
        "Thought".to_owned()
    };
    let state = if running {
        ChatWorkState::Running
    } else {
        ChatWorkState::Done
    };
    ChatStep {
        opens: true,
        ..ChatStep::new(id, ChatStepKind::Thinking, verb, state)
    }
}

fn question_step(id: ChatRowId, ask: &[AskQuestion]) -> ChatStep {
    ChatStep {
        subject: ask
            .iter()
            .map(|ask| ask.question.as_str())
            .collect::<Vec<_>>()
            .join(" "),
        ..ChatStep::new(
            id,
            ChatStepKind::Question,
            "Asked".to_owned(),
            ChatWorkState::Done,
        )
    }
}

/// The steps since the last row become one row.
fn end_steps(out: &mut Folded, turn: &mut Turn) {
    let steps = std::mem::take(&mut turn.steps);
    let Some(first) = steps.first() else {
        return;
    };
    let Ok(id) = format!("steps-{}", first.id).parse::<ChatRowId>() else {
        return;
    };
    let (line, problem) = words::summary(&steps);
    let single = (steps.len() == 1).then(|| first.clone());
    out.rows.push(ChatRow {
        id: id.clone(),
        at: turn.steps_at,
        opens: single.as_ref().is_none_or(|step| step.opens),
        kind: Kind::Steps(ChatSteps {
            line,
            problem,
            running: steps
                .iter()
                .any(|step| step.state == ChatWorkState::Running),
            step: single,
        }),
        end: None,
    });
    out.groups.insert(id, steps);
}

fn end_turn(out: &mut Folded, turn: &mut Turn, finished: bool) {
    end_steps(out, turn);
    if finished
        && turn.worked
        && out.rows.len() > turn.from
        && let Some(last) = out.rows.last_mut()
    {
        last.end = Some(ChatTurnEnd {
            at: turn.ended,
            duration_ms: (turn.ended - turn.started).max(0),
            files: std::mem::take(&mut turn.files),
        });
    }
    *turn = Turn {
        from: out.rows.len(),
        ..Turn::default()
    };
}

/// Counts a finished edit; one that failed or still runs changed nothing.
fn note_edit(turn: &mut Turn, call: &ToolCallEntry, ends: &Ends<'_>) {
    if call.tool != ToolKind::Edit {
        return;
    }
    let Some(result) = ends
        .results
        .get(call.tool_use_id.as_str())
        .filter(|result| result.status == ToolResultStatus::Done)
    else {
        return;
    };
    let file = call.file.clone().unwrap_or_else(|| call.text.clone());
    if file.is_empty() {
        return;
    }
    if let Some(known) = turn.files.iter_mut().find(|known| known.file == file) {
        known.added = known.added.saturating_add(result.added);
        known.removed = known.removed.saturating_add(result.removed);
        return;
    }
    turn.files.push(ChatFileChange {
        path: if call.text.is_empty() {
            file.clone()
        } else {
            call.text.clone()
        },
        file,
        added: result.added,
        removed: result.removed,
        lines: Vec::new(),
    });
}

fn agent_name(call: &ToolCallEntry) -> &str {
    call.agent_type
        .as_deref()
        .filter(|name| !name.is_empty())
        .unwrap_or("Agent")
}

/// The row of a subagent, and whether it opens to anything.
fn agent_row(
    call: &ToolCallEntry,
    nested: &[Entry],
    ends: &Ends<'_>,
    live: bool,
) -> (bool, ChatAgent) {
    let background = ends.background(call).is_some();
    let state = ends.state(call, live);
    let calls: Vec<&ToolCallEntry> = nested
        .iter()
        .filter_map(|entry| match entry {
            Entry::ToolCall(call) => Some(call),
            _ => None,
        })
        .collect();
    let result = ends.results.get(call.tool_use_id.as_str()).copied();
    let notice = ends.notices.get(call.tool_use_id.as_str()).copied();
    let (said_tools, said_ms) = if background {
        (
            notice.and_then(|notice| notice.tool_count),
            notice.and_then(|notice| notice.duration_ms),
        )
    } else {
        (
            result.and_then(|result| result.tool_count),
            result.and_then(|result| result.duration_ms),
        )
    };
    let tools = said_tools.unwrap_or_else(|| u32::try_from(calls.len()).unwrap_or(u32::MAX));
    let started = words::at_ms(call.at.as_deref());
    let last = nested.last().map_or(0, Entry::at_ms);
    let duration_ms = said_ms
        .and_then(|ms| i64::try_from(ms).ok())
        .unwrap_or_else(|| {
            if started > 0 {
                (last - started).max(0)
            } else {
                0
            }
        });
    let line = if state == ChatWorkState::Running {
        calls
            .last()
            .map_or_else(|| "Starting".to_owned(), |call| words::now(call))
    } else {
        let mut parts = Vec::new();
        if tools > 0 {
            parts.push(words::plural(tools as usize, "tool", "tools"));
        }
        if duration_ms > 0 {
            parts.push(words::duration(duration_ms));
        }
        parts.join(" \u{b7} ")
    };
    let says = result.is_some_and(|result| !result.text.is_empty())
        || notice.is_some_and(|notice| notice.result.is_some());
    (
        !calls.is_empty() || says,
        ChatAgent {
            name: agent_name(call).to_owned(),
            task: words::first_line(&call.text).to_owned(),
            line,
            state,
            background,
            tools,
            duration_ms,
        },
    )
}

fn asked(turn: &[Entry], ends: &Ends<'_>) -> Option<Asked> {
    turn.iter().rev().find_map(|entry| match entry {
        Entry::ToolCall(call)
            if !call.ask.is_empty() && !ends.results.contains_key(call.tool_use_id.as_str()) =>
        {
            Some(Asked {
                id: call.id.clone(),
                questions: call.ask.clone(),
                at: entry.at_ms(),
            })
        }
        Entry::Message(message) if !message.ask.is_empty() => Some(Asked {
            id: message.id.clone(),
            questions: message.ask.clone(),
            at: entry.at_ms(),
        }),
        _ => None,
    })
}

/// The agent's task list, in the order the tasks were made.
#[derive(Default)]
struct Plan {
    tasks: Vec<Task>,
    /// The turn at hand changed it.
    changed_now: bool,
}

struct Task {
    key: String,
    text: Option<String>,
    active: Option<String>,
    status: PlanTaskStatus,
    since: i64,
}

impl Plan {
    fn apply(&mut self, change: &PlanEntry, now: bool) {
        self.changed_now |= now;
        let at = words::at_ms(change.at.as_deref());
        let before = if change.replace {
            std::mem::take(&mut self.tasks)
        } else {
            Vec::new()
        };
        for task in &change.tasks {
            let since = before
                .iter()
                .find(|known| known.key == task.key && known.status == task.status)
                .map_or(at, |known| known.since);
            if let Some(known) = self.tasks.iter_mut().find(|known| known.key == task.key) {
                if known.status != task.status {
                    known.since = at;
                }
                known.status = task.status;
                known.text = task.text.clone().or(known.text.take());
                known.active = task.active.clone().or(known.active.take());
            } else {
                self.tasks.push(Task {
                    key: task.key.clone(),
                    text: task.text.clone(),
                    active: task.active.clone(),
                    status: task.status,
                    since,
                });
            }
        }
    }

    /// Shown while there is something left of it; a list the agent finished is history.
    fn tasks(&self, live: bool) -> Option<ChatTasks> {
        let done = self
            .tasks
            .iter()
            .filter(|task| task.status == PlanTaskStatus::Completed)
            .count();
        let left = done < self.tasks.len();
        if self.tasks.is_empty()
            || !(live && (left || self.changed_now)) && !(left && self.changed_now)
        {
            return None;
        }
        let text = |task: &Task| {
            task.text
                .clone()
                .unwrap_or_else(|| format!("Task #{}", task.key))
        };
        Some(ChatTasks {
            line: format!("{done} of {} done", self.tasks.len()),
            now: self
                .tasks
                .iter()
                .find(|task| task.status == PlanTaskStatus::InProgress)
                .map(|task| task.active.clone().unwrap_or_else(|| text(task)))
                .unwrap_or_default(),
            tasks: self
                .tasks
                .iter()
                .map(|task| ChatTask {
                    id: task.key.clone(),
                    text: text(task),
                    state: match task.status {
                        PlanTaskStatus::Pending => ChatWorkState::Unspecified,
                        PlanTaskStatus::InProgress => ChatWorkState::Running,
                        PlanTaskStatus::Completed => ChatWorkState::Done,
                    },
                    since: if task.status == PlanTaskStatus::InProgress {
                        task.since
                    } else {
                        0
                    },
                })
                .collect(),
        })
    }
}

/// Everything that still runs beside the conversation.
fn background(transcript: &Transcript<'_>, ends: &Ends<'_>) -> Option<ChatBackground> {
    let mut agents = 0;
    let mut items: Vec<ChatBackgroundItem> = Vec::new();
    for entry in transcript.seed.background.iter().chain(transcript.entries) {
        let Entry::ToolCall(call) = entry else {
            continue;
        };
        let at = entry.at_ms();
        let Ok(id) = call.id.parse::<ChatRowId>() else {
            continue;
        };
        if ends.background(call) != Some(ChatWorkState::Running)
            || at < transcript.started_at
            || items.iter().any(|item| item.id == id)
        {
            continue;
        }
        agents += usize::from(call.tool == ToolKind::Agent);
        items.push(ChatBackgroundItem {
            id,
            text: call
                .description
                .clone()
                .unwrap_or_else(|| words::first_line(&call.text).to_owned()),
            state: ChatWorkState::Running,
            since: at,
        });
    }
    if items.is_empty() {
        return None;
    }
    let commands = items.len() - agents;
    let mut parts = Vec::new();
    if agents > 0 {
        parts.push(words::plural(agents, "agent", "agents"));
    }
    if commands > 0 {
        parts.push(words::plural(commands, "command", "commands"));
    }
    Some(ChatBackground {
        line: format!("{} in the background", parts.join(" and ")),
        items,
    })
}

/// An agent reads a command or a skill at the start of a message, so nothing may stand before it.
pub(crate) fn starts_with_command(text: &str) -> bool {
    text.starts_with(['/', '$'])
}

/// A message as it is typed into the agent: `images` are quoted paths (ADR-0027).
pub(crate) fn with_images(text: &str, images: &[String]) -> String {
    let words = (!text.is_empty()).then_some(text);
    let images = images.iter().map(String::as_str);
    let parts: Vec<&str> = if starts_with_command(text) {
        words.into_iter().chain(images).collect()
    } else {
        images.chain(words).collect()
    };
    parts.join(" ")
}

/// The pictures and the words of a message that [`with_images`] made.
pub(crate) fn sent_images(text: &str) -> (Vec<String>, &str) {
    if !starts_with_command(text) {
        return leading_images(text);
    }
    text.match_indices(char::is_whitespace)
        .find_map(|(at, _)| {
            let (images, left) = leading_images(text.get(at..)?.trim_start());
            (!images.is_empty() && left.is_empty()).then(|| (images, text[..at].trim_end()))
        })
        .unwrap_or_else(|| (Vec::new(), text))
}

fn leading_images(text: &str) -> (Vec<String>, &str) {
    let mut images = Vec::new();
    let mut rest = text;
    while let Some((path, after)) = quoted(rest) {
        let lower = path.to_lowercase();
        if ![".png", ".jpg", ".jpeg", ".gif", ".webp"]
            .iter()
            .any(|kind| lower.ends_with(kind))
        {
            break;
        }
        images.push(path);
        rest = after;
    }
    (images, rest)
}

/// A path in a shell's quotes at the start of `text`: `'...'` with `'\''` for a quote, or `"..."`.
fn quoted(text: &str) -> Option<(String, &str)> {
    let (path, after) = if let Some(body) = text.strip_prefix('"') {
        let end = body.find('"')?;
        (body.get(..end)?.to_owned(), body.get(end + 1..)?)
    } else {
        let mut rest = text.strip_prefix('\'')?;
        let mut path = String::new();
        loop {
            let end = rest.find('\'')?;
            path.push_str(rest.get(..end)?);
            let after = rest.get(end + 1..)?;
            match after.strip_prefix("\\''") {
                Some(more) => {
                    path.push('\'');
                    rest = more;
                }
                None => break (path, after),
            }
        }
    };
    let words = after.trim_start();
    (after.is_empty() || words.len() < after.len()).then_some((path, words))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{
        CommandEntry, CommandOutputEntry, MessageEntry, PlanTask, ThinkingEntry, ToolInputPair,
    };

    #[expect(clippy::unnecessary_wraps, reason = "entries hold it as an option")]
    fn at(second: u32) -> Option<String> {
        Some(format!(
            "2026-12-25T10:{:02}:{:02}.000Z",
            second / 60,
            second % 60
        ))
    }

    fn message(id: &str, kind: MessageKind, text: &str, second: u32) -> Entry {
        Entry::Message(MessageEntry {
            id: id.into(),
            kind,
            text: text.into(),
            at: at(second),
            ask: Vec::new(),
        })
    }

    fn you(id: &str, text: &str, second: u32) -> Entry {
        message(id, MessageKind::User, text, second)
    }

    fn reply(id: &str, text: &str, second: u32) -> Entry {
        message(id, MessageKind::Assistant, text, second)
    }

    fn call(id: &str, tool: ToolKind, name: &str, text: &str, second: u32) -> ToolCallEntry {
        ToolCallEntry {
            id: id.into(),
            tool_use_id: format!("use-{id}").parse().unwrap(),
            tool,
            name: name.into(),
            text: text.into(),
            at: at(second),
            ..Default::default()
        }
    }

    fn result(of: &str, status: ToolResultStatus, second: u32) -> ToolResultEntry {
        ToolResultEntry {
            id: format!("result-{of}"),
            tool_use_id: format!("use-{of}").parse().unwrap(),
            status,
            at: at(second),
            ..Default::default()
        }
    }

    fn folded(entries: &[Entry], live: bool) -> Folded {
        fold(&Transcript {
            entries,
            nested: &HashMap::new(),
            seed: &Seed::default(),
            plan: None,
            live,
            agent_name: "Claude Code",
            started_at: 0,
        })
    }

    /// One word per row: its kind and what it says.
    fn lines(folded: &Folded) -> Vec<String> {
        folded
            .rows
            .iter()
            .map(|row| {
                let says = match &row.kind {
                    Kind::You(you) => format!("you: {}", you.text),
                    Kind::Reply(reply) => format!("reply: {}", reply.text),
                    Kind::Steps(steps) => match &steps.step {
                        Some(step) => {
                            format!("step: {} {} {}", step.verb, step.subject, step.problem)
                                .trim_end()
                                .to_owned()
                        }
                        None => format!("steps: {} {}", steps.line, steps.problem)
                            .trim_end()
                            .to_owned(),
                    },
                    Kind::Agent(agent) => format!("agent: {} {}", agent.task, agent.line),
                    Kind::Notice(notice) => format!("notice: {}", notice.text),
                };
                if row.end.is_some() {
                    format!("{says} |")
                } else {
                    says
                }
            })
            .collect()
    }

    #[test]
    fn work_between_two_messages_is_one_line_and_the_last_row_ends_the_turn() {
        let mut edit = call("4", ToolKind::Edit, "Edit", "src/keymap.ts", 6);
        edit.file = Some("/w/src/keymap.ts".into());
        let mut edited = result("4", ToolResultStatus::Done, 7);
        edited.added = 4;
        edited.removed = 2;
        let mut failed = result("5", ToolResultStatus::Failed, 20);
        failed.exit_code = Some(1);
        let entries = [
            you("1", "Fix the keys", 0),
            reply("2", "I look first.", 2),
            Entry::ToolCall(call("3", ToolKind::File, "Read", "src/keymap.ts", 3)),
            Entry::ToolResult(result("3", ToolResultStatus::Done, 4)),
            Entry::ToolCall(edit),
            Entry::ToolResult(edited),
            Entry::ToolCall(call("5", ToolKind::Command, "Bash", "pnpm check", 8)),
            Entry::ToolResult(failed),
            reply("6", "Done.", 30),
        ];
        let done = folded(&entries, false);
        assert_eq!(
            lines(&done),
            [
                "you: Fix the keys",
                "reply: I look first.",
                "steps: Read 1 file, edited 1 file, ran 1 command 1 failed",
                "reply: Done. |",
            ]
        );
        let end = done.rows[3].end.as_ref().unwrap();
        assert_eq!(end.duration_ms, 30_000);
        assert_eq!(end.files.len(), 1);
        assert_eq!((end.files[0].added, end.files[0].removed), (4, 2));
        assert_eq!(done.groups["steps-3"][2].problem, "Exit 1");
        assert!(folded(&entries, true).rows[3].end.is_none());
    }

    #[test]
    fn a_running_call_is_what_the_agent_does_now() {
        let entries = [
            you("1", "Check it", 0),
            Entry::ToolCall(call("2", ToolKind::File, "Read", "a.ts", 1)),
            Entry::ToolResult(result("2", ToolResultStatus::Done, 2)),
            Entry::ToolCall(call("3", ToolKind::Command, "Bash", "pnpm check", 3)),
        ];
        let live = folded(&entries, true);
        assert_eq!(
            lines(&live),
            [
                "you: Check it",
                "steps: Read 1 file. Now running pnpm check"
            ]
        );
        assert_eq!(live.line, "Running pnpm check");
        assert!(live.since > 0);
        // Without a result when the agent is done, it was stopped.
        assert_eq!(
            lines(&folded(&entries, false)),
            ["you: Check it", "steps: Read 1 file 1 stopped |"]
        );
        assert_eq!(folded(&entries[..3], true).line, "Thinking");
    }

    #[test]
    fn a_question_waits_until_it_has_an_answer() {
        let mut ask = call("2", ToolKind::Other, "AskUserQuestion", "", 1);
        ask.ask = vec![AskQuestion {
            question: "Which size?".into(),
            ..Default::default()
        }];
        let mut entries = vec![you("1", "Ask me", 0), Entry::ToolCall(ask)];
        assert_eq!(folded(&entries, true).asked.unwrap().id, "2");
        let mut answer = result("2", ToolResultStatus::Done, 9);
        answer.text = "\"Which size?\"=\"Small\"".into();
        entries.push(Entry::ToolResult(answer));
        let answered = folded(&entries, true);
        assert_eq!(answered.asked, None);
        let step = &answered.groups["steps-2"][0];
        assert_eq!(
            (
                step.verb.as_str(),
                step.subject.as_str(),
                step.note.as_str()
            ),
            ("Asked", "Which size?", "Small")
        );
    }

    #[test]
    fn commands_stops_and_compactions_have_their_own_rows() {
        let entries = [
            Entry::Command(CommandEntry {
                id: "1".into(),
                text: "/context".into(),
                at: at(0),
            }),
            Entry::CommandOutput(CommandOutputEntry {
                id: "2".into(),
                text: "12% used".into(),
                at: at(0),
            }),
            Entry::Command(CommandEntry {
                id: "1b".into(),
                text: "/model".into(),
                at: at(1),
            }),
            Entry::CommandOutput(CommandOutputEntry {
                id: "2b".into(),
                text: "Kept model as `Haiku 5.5`".into(),
                at: at(1),
            }),
            you("3", "Go on", 5),
            Entry::Thinking(ThinkingEntry {
                id: "4".into(),
                text: "Hm.".into(),
                at: at(6),
            }),
            Entry::Notice(NoticeEntry {
                id: "5".into(),
                text: "Stopped".into(),
                tone: NoticeTone::Stopped,
                at: at(18),
                ..Default::default()
            }),
            you("6", "Again", 20),
            reply("7", "Yes.", 21),
            message("8", MessageKind::Compaction, "The story so far", 22),
        ];
        let all = folded(&entries, false);
        assert_eq!(
            lines(&all),
            [
                "you: /context",
                "you: Go on",
                "step: Thought for 12s",
                "notice: You stopped this turn |",
                "you: Again",
                "reply: Yes. |",
                "notice: The conversation got long, so Claude Code shortened it.",
            ]
        );
        assert!(all.rows[0].opens && all.rows[6].opens);
    }

    #[test]
    fn background_work_runs_until_it_says_that_it_ended() {
        let mut started = result("2", ToolResultStatus::Done, 2);
        started.background = true;
        started.task_id = Some("t1".parse().unwrap());
        let mut entries = vec![
            you("1", "Watch it", 0),
            Entry::ToolCall(call("2", ToolKind::Command, "Bash", "pnpm dev", 1)),
            Entry::ToolResult(started),
            reply("3", "It runs.", 3),
        ];
        let running = folded(&entries, false).background.unwrap();
        assert_eq!(running.line, "1 command in the background");
        let mut stop = call("4", ToolKind::Other, "TaskStop", "", 9);
        stop.input = vec![ToolInputPair {
            key: "task_id".into(),
            value: "t1".into(),
        }];
        entries.push(Entry::ToolCall(stop));
        assert_eq!(folded(&entries, false).background, None);
    }

    #[test]
    fn tasks_show_while_something_is_left_of_them() {
        use PlanTaskStatus::{Completed, InProgress, Pending};

        let plan = |id: &str, statuses: &[PlanTaskStatus]| {
            Entry::Plan(PlanEntry {
                id: id.into(),
                replace: true,
                tasks: statuses
                    .iter()
                    .enumerate()
                    .map(|(n, status)| PlanTask {
                        key: n.to_string(),
                        text: Some(format!("Step {n}")),
                        active: Some(format!("Doing {n}")),
                        status: *status,
                    })
                    .collect(),
                at: at(2),
            })
        };
        let mut entries = vec![
            you("1", "Plan it", 0),
            plan("2", &[Completed, InProgress, Pending]),
        ];
        let tasks = folded(&entries, true).tasks.unwrap();
        assert_eq!(
            (tasks.line.as_str(), tasks.now.as_str()),
            ("1 of 3 done", "Doing 1")
        );
        entries.push(plan("3", &[Completed, Completed, Completed]));
        assert_eq!(folded(&entries, true).tasks.unwrap().line, "3 of 3 done");
        assert_eq!(folded(&entries, false).tasks, None);
    }

    #[test]
    fn a_plan_from_outside_the_transcript_belongs_to_the_turn_it_was_made_in() {
        let entries = [you("1", "Plan it", 10), you("2", "Something else", 30)];
        let line = |status, made| {
            let plan = PlanEntry {
                replace: true,
                tasks: vec![PlanTask {
                    key: "1".into(),
                    text: Some("Read".into()),
                    status,
                    ..Default::default()
                }],
                at: at(made),
                ..Default::default()
            };
            let folded = fold(&Transcript {
                entries: &entries,
                nested: &HashMap::new(),
                seed: &Seed::default(),
                plan: Some(&plan),
                live: true,
                agent_name: "Codex",
                started_at: 0,
            });
            folded.tasks.map(|tasks| tasks.line)
        };
        assert_eq!(
            line(PlanTaskStatus::Completed, 40).as_deref(),
            Some("1 of 1 done")
        );
        assert_eq!(line(PlanTaskStatus::Completed, 20), None);
    }

    #[test]
    fn pictures_at_the_start_of_a_message_are_not_words() {
        assert_eq!(
            sent_images(r"'/tmp/it'\''s.png' '/b.jpg' look at 'this'"),
            (
                vec!["/tmp/it's.png".to_owned(), "/b.jpg".to_owned()],
                "look at 'this'"
            )
        );
        assert_eq!(sent_images("'hello' there"), (Vec::new(), "'hello' there"));
        assert_eq!(
            sent_images("/look at 'this' '/tmp/a b.png' '/c.jpg'"),
            (
                vec!["/tmp/a b.png".to_owned(), "/c.jpg".to_owned()],
                "/look at 'this'"
            )
        );
        for words in ["/look '/tmp/a.png' again", "see '/tmp/a.png'", "/look"] {
            assert_eq!(sent_images(words), (Vec::new(), words));
        }
    }
}
