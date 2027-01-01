//! What is different between the agents (ADR-0102): a table of facts and a few functions. How a
//! Chat state is made from them is the same code for all.

use serde_json::Value;
use sigo_types::id::{CliSessionId, ProviderToolId};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::Duration;
use tokio_util::sync::CancellationToken;

use crate::chat::ChatChoice;
use herdr_client::types::{AgentStatusState, BlockedKind, Terminal, TerminalState};

use crate::commands::Listed;
use crate::hooks::HookReport;
use crate::keys::KeyFacts;
use crate::lending::PermissionMode;
use crate::limits::Reading;
use crate::log::Source;
use crate::look::{Look, ScreenFacts};
use crate::model::PlanEntry;
use crate::paint::Screen;
use crate::query::Queries;

pub(crate) struct Adapter {
    /// `status.app` that the agent reports.
    pub app: &'static str,
    pub name: &'static str,
    pub versions: VersionRange,
    pub screen: ScreenFacts,
    pub keys: KeyFacts,
    /// The conversation of a terminal. It reads files and asks the system, so it blocks.
    pub find: fn(&TerminalFacts, &AdapterPaths, &CancellationToken) -> Found,
    /// Where a conversation is written down, without a terminal. `None` when the agent has removed it, or Sigo cannot read
    /// this agent's conversations without its terminal. It blocks.
    pub past: fn(&AdapterPaths, &CliSessionId) -> Option<Past>,
    /// What its `/` lists in the terminal's folder; blocks. Call it through `Host::read_commands`.
    pub commands: fn(&TerminalFacts, &AdapterPaths, &Queries) -> Listed,
    /// Files and folders that the list comes from: when one changes, it is read again. A list kept for a while finds
    /// what is not among them.
    pub places: fn(&Path, &AdapterPaths) -> Vec<PathBuf>,
    pub settings: fn(&TerminalFacts, &AdapterPaths) -> Box<dyn Settings>,
    /// The newest limits that any of its sessions on this computer reported, with the transcript of
    /// this one; blocks.
    pub limits: fn(&TerminalFacts, &AdapterPaths, &Path, &CancellationToken) -> Option<Reading>,
    /// Asking for the limits starts a program, so it is done at most this often.
    pub limits_every: Option<Duration>,
    /// The folder the agent works in, when a line of its transcript says it. It can leave the one it was started in.
    pub folder: Option<fn(&Value) -> Option<&str>>,
    /// How much the agent does without asking, when this line of its transcript states it.
    pub permission_mode: fn(&str) -> Option<PermissionMode>,
    /// It reports that it waits, but not for what, so the Inbox reads that from the screen.
    pub asks_silently: bool,
}

/// Every agent Chat knows. A new one is one more entry.
const ADAPTERS: &[&Adapter] = &[
    &crate::claude::ADAPTER,
    &crate::codex::ADAPTER,
    &crate::agy::ADAPTER,
    &crate::opencode::ADAPTER,
    &crate::pi::ADAPTER,
];

pub(crate) fn adapter(app: &str) -> Option<&'static Adapter> {
    ADAPTERS.iter().copied().find(|known| known.app == app)
}

/// The name people read for the agent that `herdr-core` reports as `app`. `None` for an agent Sigo
/// does not know.
pub fn agent_name(app: &str) -> Option<&'static str> {
    adapter(app).map(|adapter| adapter.name)
}

/// What `find` says about a terminal.
pub(crate) enum Found {
    Open(Box<Conversation>),
    NotStarted,
    /// The agent runs, but its conversation cannot be read.
    Unreadable(Unreadable),
}

/// Why the conversation of an agent cannot be read.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Unreadable {
    /// The version is outside the verified range.
    NewerThanKnown,
    /// One sentence says why.
    Because(&'static str),
}

impl Unreadable {
    /// What a client reads.
    pub(crate) const fn text(self) -> &'static str {
        match self {
            Self::NewerThanKnown => {
                "Sigo does not know this version of the agent yet. You can answer and write here as always."
            }
            Self::Because(why) => why,
        }
    }
}

pub(crate) struct Conversation {
    pub id: CliSessionId,
    /// When the agent's process started, in Unix milliseconds; 0 when that is not known.
    pub started_at: i64,
    pub source: Source,
    pub permission: Option<PermissionReport>,
    /// The newest plan, when the transcript does not have it.
    pub plan: Option<PlanEntry>,
    /// Where the transcripts of its subagents are listed.
    pub subagents: Option<fn(&Path) -> Vec<SubagentFile>>,
    /// Changes at or below these paths may change the conversation.
    pub watch: Vec<PathBuf>,
}

/// A conversation that is only read.
pub(crate) struct Past {
    pub source: Source,
    pub subagents: Option<fn(&Path) -> Vec<SubagentFile>>,
}

/// An ID that names a file and nothing else. It comes from a client.
pub(crate) fn names_a_file(id: &CliSessionId) -> bool {
    (8..=64).contains(&id.as_str().len())
        && id
            .as_str()
            .bytes()
            .all(|b| b.is_ascii_hexdigit() || b == b'-')
}

/// Where permission requests are recorded, and what reads the last one of a conversation. It may be about a dialog that
/// is over.
pub(crate) struct PermissionReport {
    pub path: PathBuf,
    pub read: fn(&Path, &CliSessionId, &Look) -> Option<HookReport>,
}

#[derive(Debug, Clone)]
pub(crate) struct SubagentFile {
    pub tool_use_id: ProviderToolId,
    pub path: PathBuf,
}

/// A setting as the agent says it stands.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Setting {
    /// `model` or `effort`.
    pub id: &'static str,
    /// Empty when the agent has not said it.
    pub value: String,
}

/// How to make a change.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Change {
    /// A command does it.
    Type(String),
    /// A row of the list this command opens, taken with `s`: for this session only.
    Pick { command: &'static str, row: String },
    /// A step on the scale this command opens, taken with `s`.
    Slide { command: &'static str, step: String },
}

pub(crate) enum Choices {
    /// These, and a command that opens the agent's own longer list; empty when there is none.
    Known(Vec<ChatChoice>, &'static str),
    /// They stand in the list or on the scale this command opens.
    OnScreen(&'static str),
}

/// Reads and changes what one agent process uses. The reads look at files, so they block.
pub(crate) trait Settings: Send {
    fn now(&mut self, screen: &Screen) -> Vec<Setting>;
    fn choices(&mut self, setting: &str, stops: &CancellationToken) -> Choices;
    fn change(&mut self, setting: &str, choice: &str, stops: &CancellationToken) -> Option<Change>;
}

/// Verified agent versions, `[from, below)`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct VersionRange {
    pub from: [u32; 3],
    pub below: [u32; 3],
}

impl VersionRange {
    pub(crate) fn contains(self, version: &str) -> bool {
        let mut parts = version.splitn(3, '.').map(|part| {
            let digits = part
                .find(|c: char| !c.is_ascii_digit())
                .unwrap_or(part.len());
            part.get(..digits).and_then(|part| part.parse::<u32>().ok())
        });
        let (Some(Some(major)), Some(Some(minor)), Some(Some(patch))) =
            (parts.next(), parts.next(), parts.next())
        else {
            return false;
        };
        (self.from..self.below).contains(&[major, minor, patch])
    }
}

/// Where agents and the Host daemon keep files.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct AdapterPaths {
    pub claude_home: PathBuf,
    pub codex_home: PathBuf,
    pub agy_home: PathBuf,
    /// Where `OpenCode` keeps its database, and what the person set up for it.
    pub opencode_data: PathBuf,
    pub opencode_config: PathBuf,
    /// What the hooks of launched agents write.
    pub reports: PathBuf,
}

/// What core says about a terminal.
#[derive(Debug, Clone, Default)]
pub struct TerminalFacts {
    pub live: bool,
    pub app: Option<String>,
    pub state: Option<AgentStatusState>,
    /// Why it waits, and in which words.
    pub blocked_kind: Option<BlockedKind>,
    pub blocked_msg: String,
    /// When `state` was reported.
    pub state_ms: i64,
    pub turn: u64,
    pub pid: Option<u32>,
    pub argv: Vec<String>,
    pub cwd: PathBuf,
    pub remote_machine: bool,
    pub labels: BTreeMap<String, String>,
    /// The title that the program gave the terminal.
    pub title: String,
    /// The ids under which a program reports on several things.
    pub records: Vec<String>,
}

impl TerminalFacts {
    /// `fallback_to_terminal_pid` takes the terminal's own process when core names no foreground
    /// one (explainer follow-ups).
    pub fn from_local_terminal(term: &Terminal, fallback_to_terminal_pid: bool) -> Self {
        let status = term.status.as_ref();
        let foreground = term.foreground.as_ref();
        let pid = foreground
            .and_then(|process| u32::try_from(process.pid).ok())
            .or_else(|| {
                (fallback_to_terminal_pid && foreground.is_none())
                    .then_some(term.pid)
                    .flatten()
            })
            .filter(|pid| *pid > 0);
        Self {
            live: term.state == TerminalState::Live,
            app: status
                .and_then(|status| status.app.clone())
                .filter(|app| !app.is_empty()),
            state: status.map(|status| status.state.clone()),
            blocked_kind: status.and_then(|status| status.kind.clone()),
            blocked_msg: status
                .and_then(|status| status.msg.clone())
                .unwrap_or_default(),
            state_ms: term
                .status_ms
                .and_then(|ms| i64::try_from(ms).ok())
                .unwrap_or(0),
            turn: term.turn,
            pid,
            argv: foreground
                .map(|process| process.argv.clone())
                .filter(|argv| !argv.is_empty())
                .unwrap_or_else(|| term.argv.clone()),
            cwd: foreground
                .map(|process| process.cwd.as_str())
                .filter(|cwd| !cwd.is_empty())
                .unwrap_or(&term.cwd)
                .into(),
            remote_machine: false,
            labels: term.labels.clone(),
            title: term.title.clone(),
            records: term.records.keys().cloned().collect(),
        }
    }

    /// A terminal on a remote machine. Its files are not here.
    pub fn remote(app: Option<String>) -> Self {
        Self {
            live: true,
            app,
            remote_machine: true,
            ..Self::default()
        }
    }

    pub(crate) fn working(&self) -> bool {
        self.state == Some(AgentStatusState::Working)
    }

    pub(crate) fn blocked(&self) -> bool {
        self.state == Some(AgentStatusState::Blocked)
    }

    pub(crate) fn label(&self, key: &str) -> Option<&str> {
        self.labels
            .get(key)
            .map(String::as_str)
            .filter(|value| !value.is_empty())
    }

    /// The conversation id of a local agent terminal. It reads files, so it blocks.
    pub(crate) fn conversation_id(
        &self,
        paths: &AdapterPaths,
        stops: &CancellationToken,
    ) -> Option<CliSessionId> {
        if self.remote_machine {
            return None;
        }
        match (adapter(self.app.as_deref()?)?.find)(self, paths, stops) {
            Found::Open(conversation) => Some(conversation.id),
            Found::NotStarted | Found::Unreadable(_) => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_version_range_takes_its_start_and_not_its_end() {
        let range = VersionRange {
            from: [2, 1, 0],
            below: [3, 0, 0],
        };
        for (version, inside) in [
            ("2.1.0", true),
            ("2.1.358", true),
            ("2.1.358-beta.1", true),
            ("2.0.9", false),
            ("3.0.0", false),
            ("2.1", false),
            ("next", false),
        ] {
            assert_eq!(range.contains(version), inside, "{version}");
        }
    }

    #[test]
    fn every_agent_is_found_by_its_app() {
        for (app, name) in [
            ("claude-code", "Claude Code"),
            ("codex", "Codex"),
            ("antigravity", "Antigravity"),
            ("opencode", "OpenCode"),
            ("pi", "Pi"),
        ] {
            assert_eq!(adapter(app).map(|adapter| adapter.name), Some(name));
        }
        assert!(adapter("shell").is_none());
    }
}
