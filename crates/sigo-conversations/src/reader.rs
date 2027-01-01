//! What the files of an agent say about the conversation in its terminal (ADR-0102). Everything here blocks.

use sigo_types::id::{ChatRowId, CliSessionId, ProviderToolId};
use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::{BufRead as _, BufReader, Read as _};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use crate::chat::{ChatDetail, ChatRow, ChatStep};

use crate::adapter::{Adapter, AdapterPaths, Found, PermissionReport, SubagentFile, TerminalFacts};
use crate::claude::subagent_source;
use crate::fold::{Folded, Seed, Transcript, first_turn, fold};
use crate::hooks::HookReport;
use crate::log::{Change, Line, LineParser, Log, Source};
use crate::look::Look;
use crate::model::{Entry, PlanEntry, ToolCallEntry, ToolKind};
use crate::record::{AttemptRecord, record};

const UNREADABLE: &str = "Sigo could not read this conversation.";
/// A turn longer than this shows from its middle on.
const LONGEST_TURN: u64 = 32 * 1024 * 1024;
/// A Bot checks an Attempt that can be many turns long.
const LONGEST_RECORD: u64 = 128 * 1024 * 1024;

/// No two readers share an epoch, so that a client never takes one for the other.
static EPOCHS: AtomicU64 = AtomicU64::new(1);

fn new_epoch() -> u64 {
    EPOCHS.fetch_add(1, Ordering::Relaxed)
}

pub(crate) struct Reader {
    adapter: &'static Adapter,
    paths: AdapterPaths,
    open: Option<Open>,
    /// Another one when rows went away, so that clients start over.
    epoch: u64,
    /// Another one whenever anything it read is different.
    version: u64,
}

struct Open {
    id: CliSessionId,
    started_at: i64,
    log: Log,
    permission: Option<PermissionReport>,
    plan: Option<PlanEntry>,
    list_subagents: Option<fn(&Path) -> Vec<SubagentFile>>,
    subagents: HashMap<ProviderToolId, Log>,
    seed: Seed,
    watch: Vec<PathBuf>,
}

/// Opens a transcript at its end, with one turn from its start on.
fn open_log(source: Source) -> std::io::Result<Log> {
    let mut log = Log::open(source)?;
    while first_turn(log.entries()).is_none() && log.span() < LONGEST_TURN && log.grow()? {}
    Ok(log)
}

/// What reads the part of a transcript that the window does not have.
pub(crate) struct Before {
    path: PathBuf,
    parser: LineParser,
    until: u64,
}

impl Reader {
    pub(crate) fn new(adapter: &'static Adapter, paths: AdapterPaths) -> Self {
        Self {
            adapter,
            paths,
            open: None,
            epoch: new_epoch(),
            version: 0,
        }
    }

    /// Reads a conversation without its terminal. `None` when it is not written down any more, or cannot be read.
    pub(crate) fn past(
        adapter: &'static Adapter,
        paths: AdapterPaths,
        id: CliSessionId,
    ) -> Option<Self> {
        let found = (adapter.past)(&paths, &id)?;
        let mut open = Open {
            id,
            started_at: 0,
            log: open_log(found.source).ok()?,
            permission: None,
            plan: None,
            list_subagents: found.subagents,
            subagents: HashMap::new(),
            seed: Seed::default(),
            watch: Vec::new(),
        };
        if open.log.is_unreadable() {
            return None;
        }
        open.read_subagents();
        Some(Self {
            open: Some(open),
            ..Self::new(adapter, paths)
        })
    }

    /// Reads further back in a conversation without a terminal.
    fn grow_past(&mut self) -> bool {
        let grew = self.grow();
        if let Some(open) = self.open.as_mut().filter(|_| grew) {
            open.read_subagents();
        }
        grew
    }

    /// Up to `count` rows before the row `before`, or the newest, and whether there are more. `None` when that row is gone.
    pub(crate) fn past_rows(
        &mut self,
        before: Option<&ChatRowId>,
        count: usize,
    ) -> Option<(Vec<ChatRow>, bool)> {
        loop {
            let rows = self.fold(false).rows;
            let end = match before {
                Some(before) => rows.iter().position(|row| &row.id == before),
                None => Some(rows.len()),
            };
            if end.is_some_and(|end| end >= count) || !self.grow_past() {
                let from = end?.saturating_sub(count);
                let older = from > 0 || self.older();
                return Some((rows.get(from..end?)?.to_vec(), older));
            }
        }
    }

    /// What a row or a step opens to, wherever it is in the conversation.
    pub(crate) fn past_detail(&mut self, id: &ChatRowId) -> Option<ChatDetail> {
        loop {
            let groups = self.fold(false).groups;
            if let Some(detail) = self.detail(id.as_str(), &groups) {
                return Some(detail);
            }
            if !self.grow_past() {
                return None;
            }
        }
    }

    /// Finds the conversation and reads what is new in it. An error is one sentence that says why it cannot be read.
    pub(crate) fn read(
        &mut self,
        terminal: &TerminalFacts,
        stops: &tokio_util::sync::CancellationToken,
    ) -> Result<(), &'static str> {
        let found = match (self.adapter.find)(terminal, &self.paths, stops) {
            Found::Open(found) => *found,
            Found::NotStarted => {
                self.close();
                return Ok(());
            }
            Found::Unreadable(why) => {
                self.close();
                return Err(why.text());
            }
        };
        match &mut self.open {
            Some(open) if open.id == found.id && open.log.path() == found.source.path => {
                open.permission = found.permission;
                open.watch = found.watch;
                if open.plan != found.plan {
                    open.plan = found.plan;
                    self.version += 1;
                }
                match open.log.read_new().map_err(|_| UNREADABLE)? {
                    Change::Nothing => {}
                    Change::Grew => self.version += 1,
                    Change::StartedOver => {
                        self.version += 1;
                        self.epoch = new_epoch();
                    }
                }
            }
            open => {
                let log = open_log(found.source).map_err(|_| UNREADABLE)?;
                self.version += 1;
                self.epoch = new_epoch();
                *open = Some(Open {
                    id: found.id,
                    started_at: found.started_at,
                    log,
                    permission: found.permission,
                    plan: found.plan,
                    list_subagents: found.subagents,
                    subagents: HashMap::new(),
                    seed: Seed::default(),
                    watch: found.watch,
                });
            }
        }
        let Some(open) = &mut self.open else {
            return Ok(());
        };
        if open.log.is_unreadable() {
            return Err(UNREADABLE);
        }
        if open.read_subagents() {
            self.version += 1;
        }
        Ok(())
    }

    fn close(&mut self) {
        if self.open.take().is_some() {
            self.version += 1;
            self.epoch = new_epoch();
        }
    }

    /// Reads further back. Returns whether there was more.
    pub(crate) fn grow(&mut self) -> bool {
        let grew = self
            .open
            .as_mut()
            .is_some_and(|open| open.log.grow().unwrap_or(false));
        self.version += u64::from(grew);
        grew
    }

    pub(crate) fn version(&self) -> u64 {
        self.version
    }

    pub(crate) fn epoch(&self) -> u64 {
        self.epoch
    }

    /// Empty before the first message.
    pub(crate) fn conversation(&self) -> Option<CliSessionId> {
        self.open.as_ref().map(|open| open.id.clone())
    }

    pub(crate) fn transcript(&self) -> Option<&Path> {
        self.open.as_ref().map(|open| open.log.path())
    }

    pub(crate) fn watch(&self) -> &[PathBuf] {
        self.open.as_ref().map_or(&[], |open| &open.watch)
    }

    /// What the agent did since `since`. `None` without a conversation.
    pub(crate) fn record(&mut self, since: i64) -> Option<AttemptRecord> {
        let open = self.open.as_mut()?;
        let reaches = |entries: &[Entry]| {
            let mut times = entries.iter().map(Entry::at_ms);
            times.find(|at| *at > 0).is_some_and(|at| at < since)
        };
        let mut grew = false;
        while !reaches(open.log.entries())
            && open.log.span() < LONGEST_RECORD
            && open.log.grow().unwrap_or(false)
        {
            grew = true;
        }
        if grew {
            open.read_subagents();
            self.version += 1;
        }
        let nested = open.nested();
        let mut transcripts = vec![open.log.entries()];
        transcripts.extend(nested.values().copied());
        Some(AttemptRecord {
            cut_off: open.log.start() > 0 && !reaches(open.log.entries()),
            ..record(&transcripts, since)
        })
    }

    /// Whether the transcript has more before the rows of [`Reader::fold`].
    pub(crate) fn older(&self) -> bool {
        self.open.as_ref().is_some_and(|open| open.log.start() > 0)
    }

    pub(crate) fn fold(&self, live: bool) -> Folded {
        let Some(open) = &self.open else {
            return Folded::default();
        };
        let mut folded = fold(&Transcript {
            entries: open.log.entries(),
            nested: &open.nested(),
            seed: &open.seed,
            plan: open.plan.as_ref(),
            live,
            agent_name: self.adapter.name,
            started_at: open.started_at,
        });
        // The window most likely starts in the middle of a turn, which shows once the rest of it is read.
        if open.log.start() > 0
            && let Some(first) =
                first_turn(open.log.entries()).and_then(|at| open.log.entries().get(at))
            && let Some(at) = folded
                .rows
                .iter()
                .position(|row| row.id.as_str() == first.id())
        {
            folded.rows.drain(..at);
        }
        folded
    }

    pub(crate) fn detail(
        &self,
        id: &str,
        groups: &HashMap<ChatRowId, Vec<ChatStep>>,
    ) -> Option<ChatDetail> {
        let open = self.open.as_ref()?;
        crate::detail::detail(id, open.log.entries(), &open.nested(), groups)
            .or_else(|| crate::detail::detail(id, &open.seed.background, &HashMap::new(), groups))
    }

    /// The last permission request on record. It can be about a dialog that is over.
    pub(crate) fn report(&self, look: &Look) -> Option<HookReport> {
        let open = self.open.as_ref()?;
        let report = open.permission.as_ref()?;
        (report.read)(&report.path, &open.id, look)
    }

    pub(crate) fn before(&self) -> Option<Before> {
        let log = &self.open.as_ref()?.log;
        // A database has no lines to go through.
        (log.start() > 0 && !log.is_table()).then(|| Before {
            path: log.path().to_path_buf(),
            parser: log.new_parser(),
            until: log.start(),
        })
    }

    pub(crate) fn plant(&mut self, conversation: &CliSessionId, seed: Seed) {
        if let Some(open) = &mut self.open
            && &open.id == conversation
        {
            open.seed = seed;
            self.version += 1;
        }
    }
}

impl Open {
    fn nested(&self) -> HashMap<ProviderToolId, &[Entry]> {
        self.subagents
            .iter()
            .map(|(id, log)| (id.clone(), log.entries()))
            .collect()
    }

    /// Only subagents the window shows are read. One that cannot be read shows without its steps. Tells whether anything
    /// is new.
    fn read_subagents(&mut self) -> bool {
        let mut new = false;
        for log in self.subagents.values_mut() {
            new |= log.read_new().is_ok_and(|change| change != Change::Nothing);
        }
        let Some(list) = self.list_subagents else {
            return new;
        };
        let shown: HashSet<&str> = self
            .log
            .entries()
            .iter()
            .filter_map(|entry| match entry {
                Entry::ToolCall(call) if call.tool == ToolKind::Agent => {
                    Some(call.tool_use_id.as_str())
                }
                _ => None,
            })
            .collect();
        if shown.iter().all(|id| self.subagents.contains_key(*id)) {
            return new;
        }
        for file in list(self.log.path()) {
            if shown.contains(file.tool_use_id.as_str())
                && !self.subagents.contains_key(&file.tool_use_id)
                && let Ok(log) = Log::open(subagent_source(&file))
            {
                self.subagents.insert(file.tool_use_id, log);
                new = true;
            }
        }
        new
    }
}

impl Before {
    /// Goes through the file once and keeps only what still counts: the tasks, and work that went on in the background
    /// and has not said that it ended.
    pub(crate) fn read(mut self) -> Seed {
        let mut seed = Seed::default();
        let Ok(file) = File::open(&self.path) else {
            return seed;
        };
        let mut calls: HashMap<ProviderToolId, ToolCallEntry> = HashMap::new();
        for line in BufReader::new(file.take(self.until)).split(b'\n') {
            let Ok(line) = line else { break };
            let Line::Entries { entries, .. } =
                (self.parser)(String::from_utf8_lossy(&line).trim())
            else {
                continue;
            };
            for entry in entries {
                match entry {
                    Entry::Plan(plan) => {
                        if plan.replace {
                            seed.plans.clear();
                        }
                        seed.plans.push(plan);
                    }
                    Entry::ToolCall(call) => {
                        calls.insert(call.tool_use_id.clone(), call);
                    }
                    Entry::ToolResult(result) => {
                        if let Some(call) = calls.remove(&result.tool_use_id)
                            && (result.background
                                || call.name.starts_with("Kill")
                                || call.name == "TaskStop")
                        {
                            seed.background.push(Entry::ToolCall(call));
                            seed.background.push(Entry::ToolResult(result));
                        }
                    }
                    Entry::Notice(notice) => {
                        if let Some(ended) = &notice.tool_use_id {
                            seed.background.retain(|entry| match entry {
                                Entry::ToolCall(call) => call.tool_use_id != *ended,
                                Entry::ToolResult(result) => result.tool_use_id != *ended,
                                _ => true,
                            });
                        }
                    }
                    _ => {}
                }
            }
        }
        seed
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::adapter::adapter;

    const ID: &str = "11111111-2222-3333-4444-555555555555";

    struct Home(PathBuf);

    impl Home {
        fn new() -> Self {
            let folder = format!("sigo-past-{}-{}", std::process::id(), new_epoch());
            let home = std::env::temp_dir().join(folder);
            std::fs::create_dir_all(&home).unwrap();
            Self(home)
        }

        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for Home {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn paths(home: &Path) -> AdapterPaths {
        AdapterPaths {
            claude_home: home.join("claude"),
            codex_home: home.join("codex"),
            agy_home: home.join("agy"),
            opencode_data: home.join("opencode"),
            opencode_config: home.join("opencode"),
            reports: home.join("reports"),
        }
    }

    fn write_turns(home: &Path, turns: usize) {
        let folder = home.join("claude/projects/-gone-worktree");
        std::fs::create_dir_all(&folder).unwrap();
        let mut lines = String::new();
        for turn in 0..turns {
            let at = format!("2026-12-31T10:{:02}:{:02}.000Z", turn / 60, turn % 60);
            let you = serde_json::json!({"type": "user", "uuid": format!("you-{turn}"), "timestamp": at,
                "message": {"role": "user", "content": format!("Question {turn}")}});
            let call = serde_json::json!({"type": "assistant", "uuid": format!("call-{turn}"), "timestamp": at,
                "message": {"role": "assistant", "content": [{"type": "tool_use", "id": format!("tool-{turn}"),
                    "name": "Bash", "input": {"command": format!("echo {turn}")}}]}});
            let result = serde_json::json!({"type": "user", "uuid": format!("result-{turn}"), "timestamp": at,
                "message": {"role": "user", "content": [{"type": "tool_result",
                    "tool_use_id": format!("tool-{turn}"), "content": format!("printed {turn}")}]}});
            for line in [you, call, result] {
                lines.push_str(&line.to_string());
                lines.push('\n');
            }
        }
        std::fs::write(folder.join(format!("{ID}.jsonl")), lines).unwrap();
    }

    fn past(home: &Path, app: &str, id: &str) -> Option<Reader> {
        Reader::past(adapter(app).unwrap(), paths(home), id.parse().unwrap())
    }

    #[test]
    fn a_conversation_is_read_without_its_terminal_from_its_end_to_its_start() {
        let home = Home::new();
        write_turns(home.path(), 4);
        let mut reader = past(home.path(), "claude-code", ID).unwrap();
        let (all, older) = reader.past_rows(None, 100).unwrap();
        assert!(!older);
        assert_eq!(all.len(), 8, "a question and its work, four times");

        let (newest, older) = reader.past_rows(None, 3).unwrap();
        assert!(older);
        assert_eq!(newest, all[5..]);
        let (before, older) = reader.past_rows(Some(&newest[0].id), 100).unwrap();
        assert!(!older);
        assert_eq!(before, all[..5]);
        assert!(
            reader
                .past_rows(Some(&"nothing".parse().unwrap()), 3)
                .is_none()
        );
    }

    #[test]
    fn its_work_opens_to_what_the_command_printed() {
        let home = Home::new();
        write_turns(home.path(), 2);
        let mut reader = past(home.path(), "claude-code", ID).unwrap();
        let (rows, _) = reader.past_rows(None, 100).unwrap();
        let detail = reader.past_detail(&rows[1].id).unwrap();
        assert_eq!(detail.lines[0].text, "printed 0");
        assert!(reader.past_detail(&"nothing".parse().unwrap()).is_none());
    }

    #[test]
    fn one_that_is_gone_or_names_another_place_is_not_read() {
        let home = Home::new();
        write_turns(home.path(), 1);
        std::fs::write(home.path().join("claude/secret-file.jsonl"), "{}\n").unwrap();
        for id in [
            "99999999-2222-3333-4444-555555555555",
            "../../secret-file",
            "../secret-file",
        ] {
            assert!(past(home.path(), "claude-code", id).is_none(), "{id}");
            assert!(past(home.path(), "codex", id).is_none(), "{id}");
        }
    }
}
