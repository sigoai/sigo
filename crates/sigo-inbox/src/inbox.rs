//! Pure Inbox domain model, sorting, grouping, arrangement, and projection from `herdr-core`
//! terminal facts.
//!
//! Verified 100% against `packages/golden-vectors/vectors/inbox/inbox.json`.

use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};

use herdr_client::labels::{
    HERDR_PINNED_LABEL as CLIENT_PINNED_LABEL, HERDR_SEEN_LABEL as CLIENT_SEEN_LABEL, is_pinned,
    parse_seen_turn,
};
use herdr_client::tab_label::session_title;
use herdr_client::types::{AgentStatusState, Terminal as CoreTerminal, TerminalState};
use serde::{Deserialize, Serialize};
use sigo_types::id::{CoreId, EnvironmentId, TerminalId};

use crate::approvals::OperationApproval;
use crate::collation::icu_root_cmp;

/// Core terminal label recording the highest turn seen by a user (`herdr.seen`).
pub const HERDR_SEEN_LABEL: &str = CLIENT_SEEN_LABEL;

/// Core terminal label recording whether a live terminal is pinned (`herdr.pinned`).
pub const HERDR_PINNED_LABEL: &str = CLIENT_PINNED_LABEL;

/// Core terminal label for Bot-owned coding terminals excluded from raw Inbox rows (Decision 0049).
pub const BOT_OWNED_TERMINAL_LABEL: &str = "sigo.bot";

/// Core terminal label for Scratch terminals excluded from raw Inbox rows (Decision 0113).
pub const SCRATCH_TERMINAL_LABEL: &str = "sigo.scratch";

/// Five canonical values of `herdr-core` `status.state` (OSC 7501).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AgentState {
    Idle,
    Working,
    Done,
    Blocked,
    Error,
}

impl AgentState {
    /// Parses a wire `status.state` value into a known `AgentState`, returning `None` for
    /// unrecognized future states from a newer `herdr-core`.
    pub fn from_core_state(state: &AgentStatusState) -> Option<Self> {
        match state {
            AgentStatusState::Idle => Some(Self::Idle),
            AgentStatusState::Working => Some(Self::Working),
            AgentStatusState::Done => Some(Self::Done),
            AgentStatusState::Blocked => Some(Self::Blocked),
            AgentStatusState::Error => Some(Self::Error),
            AgentStatusState::Unknown(_) => None,
        }
    }

    /// Canonical user-facing display label (`AGENTS.md` / `GLOSSARY.md`).
    pub const fn display_label(self) -> &'static str {
        match self {
            Self::Blocked => "Needs you",
            Self::Working => "In progress",
            Self::Done => "Done",
            Self::Idle => "Idle",
            Self::Error => "Error",
        }
    }

    pub const fn to_proto(self) -> i32 {
        use sigo_protocol::terminals::v1::AgentState as ProtoState;
        match self {
            Self::Idle => ProtoState::Idle as i32,
            Self::Working => ProtoState::InProgress as i32,
            Self::Done => ProtoState::Done as i32,
            Self::Blocked => ProtoState::NeedsYou as i32,
            Self::Error => ProtoState::Error as i32,
        }
    }

    pub fn from_proto(value: i32) -> Option<Self> {
        use sigo_protocol::terminals::v1::AgentState as ProtoState;
        match ProtoState::try_from(value).ok()? {
            ProtoState::Unspecified => None,
            ProtoState::Idle => Some(Self::Idle),
            ProtoState::InProgress => Some(Self::Working),
            ProtoState::Done => Some(Self::Done),
            ProtoState::NeedsYou => Some(Self::Blocked),
            ProtoState::Error => Some(Self::Error),
        }
    }
}

/// Canonical display label for an optional `AgentState` (`None` maps to `Idle`).
pub const fn agent_state_label(state: Option<AgentState>) -> &'static str {
    match state {
        Some(s) => s.display_label(),
        None => "Idle",
    }
}

/// Canonical display label reflecting shared `herdr.seen` Done/Idle classification while preserving
/// `Error` vs `Needs you` inside the Attention group (ADR-0072).
pub const fn effective_agent_state_label(
    state: Option<AgentState>,
    group: InboxGroup,
) -> &'static str {
    if matches!(state, Some(AgentState::Error)) {
        return "Error";
    }
    match group {
        InboxGroup::Attention => "Needs you",
        InboxGroup::Done => "Done",
        InboxGroup::Active => "In progress",
        InboxGroup::Idle => "Idle",
    }
}

/// Canonical Inbox groups displayed in order: Needs you, Done, In progress, Idle.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum InboxGroup {
    Attention,
    Done,
    Active,
    Idle,
}

pub const INBOX_GROUPS: [InboxGroup; 4] = [
    InboxGroup::Attention,
    InboxGroup::Done,
    InboxGroup::Active,
    InboxGroup::Idle,
];

impl InboxGroup {
    pub const fn rank(self) -> u8 {
        match self {
            Self::Attention => 0,
            Self::Done => 1,
            Self::Active => 2,
            Self::Idle => 3,
        }
    }

    pub const fn to_proto(self) -> i32 {
        use sigo_protocol::terminals::v1::InboxGroup as ProtoGroup;
        match self {
            Self::Attention => ProtoGroup::NeedsYou as i32,
            Self::Done => ProtoGroup::Done as i32,
            Self::Active => ProtoGroup::InProgress as i32,
            Self::Idle => ProtoGroup::Idle as i32,
        }
    }

    pub fn from_proto(value: i32) -> Option<Self> {
        use sigo_protocol::terminals::v1::InboxGroup as ProtoGroup;
        match ProtoGroup::try_from(value).ok()? {
            ProtoGroup::Unspecified => None,
            ProtoGroup::NeedsYou => Some(Self::Attention),
            ProtoGroup::Done => Some(Self::Done),
            ProtoGroup::InProgress => Some(Self::Active),
            ProtoGroup::Idle => Some(Self::Idle),
        }
    }
}

/// Canonical mapping from agent state, turn, and `herdr.seen` label to `InboxGroup`.
///
/// Matches `contexts/terminals/src/inbox.ts:inboxGroupOf`.
pub fn inbox_group_of(state: Option<AgentState>, turn: u64, seen: Option<u64>) -> InboxGroup {
    match state {
        Some(AgentState::Blocked | AgentState::Error) => InboxGroup::Attention,
        Some(AgentState::Working) => InboxGroup::Active,
        None => InboxGroup::Idle,
        Some(AgentState::Idle | AgentState::Done) => {
            let unread_done = match seen {
                None => state == Some(AgentState::Done),
                Some(seen_turn) => turn > seen_turn,
            };
            if unread_done {
                InboxGroup::Done
            } else {
                InboxGroup::Idle
            }
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalReference {
    pub environment_id: EnvironmentId,
    pub core_id: CoreId,
    pub address: TerminalId,
}

impl TerminalReference {
    /// Builds a typed reference, rejecting invalid ID newtype values.
    pub fn try_new(environment_id: String, core_id: String, address: String) -> Option<Self> {
        Some(Self {
            environment_id: EnvironmentId::try_from(environment_id).ok()?,
            core_id: CoreId::try_from(core_id).ok()?,
            address: TerminalId::try_from(address).ok()?,
        })
    }

    pub fn key(&self) -> String {
        serde_json::to_string(&[
            self.environment_id.as_str(),
            self.core_id.as_str(),
            self.address.as_str(),
        ])
        .unwrap_or_default()
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InboxRequest {
    pub reference: TerminalReference,
    pub created_at: u64,
    pub turn: u64,
    pub blocked_at: u64,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InboxMark {
    pub read: bool,
    pub snoozed_until: Option<u64>,
    pub reminded_at: Option<u64>,
    pub muted: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub pinned: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InboxPermissionOption {
    pub key: String,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InboxPermissionPrompt {
    pub question: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub command: Option<String>,
    pub options: Vec<InboxPermissionOption>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub escape: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InboxEntry {
    pub reference: TerminalReference,
    pub created_at: Option<u64>,
    pub group: InboxGroup,
    pub state: Option<AgentState>,
    pub title: String,
    #[serde(default)]
    pub agent: Option<String>,
    pub kind: Option<String>,
    pub message: Option<String>,
    pub progress: Option<u32>,
    pub since: Option<u64>,
    pub turn: u64,
    pub parent: Option<TerminalReference>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub detached: bool,
    pub cwd: Option<String>,
    pub request: Option<InboxRequest>,
    pub mark: InboxMark,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub permission: Option<InboxPermissionPrompt>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub loan: Option<InboxLoan>,
}

/// The Bot that looks after a Lent terminal (ADR-0104).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InboxLoan {
    pub bot_id: String,
    pub bot_name: String,
    pub avatar_seed: u32,
    pub avatar_tone: u32,
    pub task_id: String,
    pub since: i64,
    /// The agent asked something and the Bot answers it, so nobody has to look.
    pub answering: bool,
}

/// A Lent terminal, and who answers what its agent asks now.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HeldTerminal {
    pub core_id: String,
    pub address: String,
    pub loan: InboxLoan,
    /// The Bot reads what the agent asks. False also when no Runtime is there to do it.
    pub bot_answers: bool,
    /// What the agent asks now waits for the person.
    pub asks_person: bool,
}

#[expect(
    clippy::trivially_copy_pass_by_ref,
    reason = "serde `skip_serializing_if` passes the field by reference"
)]
fn is_false(value: &bool) -> bool {
    !*value
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InboxTerminal {
    pub reference: TerminalReference,
    pub title: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InboxHandoff {
    pub reference: TerminalReference,
    pub title: String,
    pub left_at: u64,
    pub expires_at: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TerminalInbox {
    pub entries: Vec<InboxEntry>,
    pub fallback: Option<Vec<InboxTerminal>>,
    pub handoff: Option<InboxHandoff>,
    pub approvals: Vec<OperationApproval>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InboxHelper {
    pub entry: InboxEntry,
    pub depth: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InboxRow {
    pub entry: InboxEntry,
    pub helpers: Vec<InboxHelper>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InboxSection {
    pub group: InboxGroup,
    pub rows: Vec<InboxRow>,
}

/// Resolution outcome for verifying whether a blocked request or terminal is still current.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum InboxResolution {
    Current(TerminalReference),
    Handled,
    Superseded,
    Unverifiable,
    TerminalUnavailable,
    CoreUnavailable,
}

#[derive(Debug, Clone)]
struct Answerable {
    blocked: bool,
    created_at: Option<u64>,
    current: Option<InboxRequest>,
    waiting: bool,
}

/// Machine metadata attached to a proxied core target.
#[derive(Debug, Clone)]
pub struct CoreMachineInfo {
    pub name: String,
    pub host: String,
    pub source_core_id: String,
}

/// Terminal facts for one core passed into `project_inbox`.
#[derive(Debug, Clone)]
pub struct CoreTerminals {
    pub core_id: String,
    pub core_name: Option<String>,
    pub terminals: Vec<CoreTerminal>,
    pub placed: Option<HashSet<String>>,
    pub machine: Option<CoreMachineInfo>,
}

/// Projected Inbox together with its authoritative request resolver.
#[derive(Debug, Clone)]
pub struct ProjectedInbox {
    pub environment_id: String,
    pub inbox: TerminalInbox,
    answerable: HashMap<String, HashMap<String, Answerable>>,
}

impl ProjectedInbox {
    /// Resolves whether a terminal reference is live and currently blocked.
    pub fn resolve_reference(&self, reference: &TerminalReference) -> InboxResolution {
        self.resolve_inner(reference, None)
    }

    /// Resolves whether a blocked `InboxRequest` is still current, handled, superseded, or gone.
    pub fn resolve_request(&self, request: &InboxRequest) -> InboxResolution {
        self.resolve_inner(&request.reference, Some(request))
    }

    fn resolve_inner(
        &self,
        reference: &TerminalReference,
        request: Option<&InboxRequest>,
    ) -> InboxResolution {
        if reference.environment_id.as_str() != self.environment_id {
            return InboxResolution::TerminalUnavailable;
        }
        let Some(terminals) = self.answerable.get(reference.core_id.as_str()) else {
            return InboxResolution::CoreUnavailable;
        };
        let Some(terminal) = terminals.get(reference.address.as_str()) else {
            return InboxResolution::TerminalUnavailable;
        };
        if let Some(req) = request
            && (terminal.waiting
                || terminal
                    .created_at
                    .is_some_and(|created| created != req.created_at))
        {
            return InboxResolution::TerminalUnavailable;
        }
        if !terminal.blocked {
            return InboxResolution::Handled;
        }
        let Some(req) = request else {
            return InboxResolution::Current(reference.clone());
        };
        let Some(current) = &terminal.current else {
            return InboxResolution::Unverifiable;
        };
        if current.turn == req.turn && current.blocked_at == req.blocked_at {
            InboxResolution::Current(reference.clone())
        } else {
            InboxResolution::Superseded
        }
    }
}

/// Sorts two Inbox entries by canonical group order, then newest `since`, then newest `created_at`,
/// then ICU root collation of `JSON([environmentId, coreId, address])`.
pub fn compare_inbox_entries(a: &InboxEntry, b: &InboxEntry) -> Ordering {
    a.group
        .rank()
        .cmp(&b.group.rank())
        .then_with(|| b.since.unwrap_or(0).cmp(&a.since.unwrap_or(0)))
        .then_with(|| b.created_at.unwrap_or(0).cmp(&a.created_at.unwrap_or(0)))
        .then_with(|| icu_root_cmp(&a.reference.key(), &b.reference.key()))
}

/// Extracts snoozed entries into a sorted collapsed slice while keeping non-snoozed entries.
pub fn partition_snoozed(entries: &[InboxEntry]) -> (Vec<InboxEntry>, Vec<InboxEntry>) {
    let mut remaining = Vec::new();
    let mut snoozed = Vec::new();
    for entry in entries {
        if entry.mark.snoozed_until.is_none() {
            remaining.push(entry.clone());
        } else {
            snoozed.push(entry.clone());
        }
    }
    snoozed.sort_by(compare_inbox_entries);
    (remaining, snoozed)
}

fn row_urgency(row: &InboxRow) -> InboxGroup {
    if row
        .helpers
        .iter()
        .any(|child| child.entry.group == InboxGroup::Attention)
    {
        return InboxGroup::Attention;
    }
    if row.entry.group == InboxGroup::Idle
        && row
            .helpers
            .iter()
            .any(|child| child.entry.group == InboxGroup::Active)
    {
        return InboxGroup::Active;
    }
    row.entry.group
}

/// Arranges flat Inbox entries into the four canonical sections (`attention`, `done`, `active`,
/// `idle`), nesting helper sub-agents under their parent root and escalating root urgency.
pub fn arrange_inbox(entries: &[InboxEntry]) -> Vec<InboxSection> {
    fn descend(
        idx: usize,
        sorted: &[InboxEntry],
        children: &HashMap<usize, Vec<usize>>,
        shown: &mut HashSet<usize>,
        helpers: &mut Vec<InboxHelper>,
        depth: usize,
    ) {
        let Some(child_list) = children.get(&idx) else {
            return;
        };
        for &child_idx in child_list {
            if !shown.insert(child_idx) {
                continue;
            }
            let Some(child) = sorted.get(child_idx) else {
                continue;
            };
            let mut child = child.clone();
            if child.detached && child.group == InboxGroup::Done {
                child.group = InboxGroup::Idle;
            }
            helpers.push(InboxHelper {
                entry: child,
                depth,
            });
            descend(child_idx, sorted, children, shown, helpers, depth + 1);
        }
    }

    let mut sorted = entries.to_vec();
    sorted.sort_by(compare_inbox_entries);

    let by_key: HashMap<String, usize> = sorted
        .iter()
        .enumerate()
        .map(|(idx, entry)| (entry.reference.key(), idx))
        .collect();

    let mut children: HashMap<usize, Vec<usize>> = HashMap::new();
    let mut roots: Vec<usize> = Vec::new();
    for (idx, entry) in sorted.iter().enumerate() {
        let parent_idx = entry
            .parent
            .as_ref()
            .and_then(|parent| by_key.get(&parent.key()).copied())
            .filter(|&p| p != idx);
        if let Some(p) = parent_idx {
            children.entry(p).or_default().push(idx);
        } else if !entry.detached {
            roots.push(idx);
        }
    }

    let mut shown: HashSet<usize> = HashSet::new();

    let mut sections_map: HashMap<InboxGroup, Vec<InboxRow>> =
        INBOX_GROUPS.iter().map(|&g| (g, Vec::new())).collect();

    for idx in roots {
        let Some(entry) = sorted.get(idx) else {
            continue;
        };
        shown.insert(idx);
        let mut row = InboxRow {
            entry: entry.clone(),
            helpers: Vec::new(),
        };
        descend(idx, &sorted, &children, &mut shown, &mut row.helpers, 1);
        let group = row_urgency(&row);
        if let Some(bucket) = sections_map.get_mut(&group) {
            bucket.push(row);
        }
    }
    for (idx, entry) in sorted.iter().enumerate() {
        if !entry.detached && !shown.contains(&idx) {
            shown.insert(idx);
            let mut row = InboxRow {
                entry: entry.clone(),
                helpers: Vec::new(),
            };
            descend(idx, &sorted, &children, &mut shown, &mut row.helpers, 1);
            let group = row_urgency(&row);
            if let Some(bucket) = sections_map.get_mut(&group) {
                bucket.push(row);
            }
        }
    }

    INBOX_GROUPS
        .iter()
        .map(|&group| {
            let mut rows = sections_map.remove(&group).unwrap_or_default();
            rows.sort_by(|a, b| {
                let mut left = a.entry.clone();
                left.group = group;
                let mut right = b.entry.clone();
                right.group = group;
                compare_inbox_entries(&left, &right)
            });
            InboxSection { group, rows }
        })
        .collect()
}

/// Entries needing attention in display order (used for `Cmd+J` cycling).
pub fn attention_order(sections: &[InboxSection]) -> Vec<InboxEntry> {
    let mut out = Vec::new();
    for section in sections {
        for row in &section.rows {
            if row.entry.group == InboxGroup::Attention {
                out.push(row.entry.clone());
            }
            for helper in &row.helpers {
                if helper.entry.group == InboxGroup::Attention {
                    out.push(helper.entry.clone());
                }
            }
        }
    }
    out
}

/// Next `Needs you` entry after `current`, wrapping around to the start.
pub fn next_attention(
    sections: &[InboxSection],
    current: Option<&TerminalReference>,
) -> Option<InboxEntry> {
    let order = attention_order(sections);
    if order.is_empty() {
        return None;
    }
    let idx = current
        .and_then(|cur| order.iter().position(|e| e.reference == *cur))
        .map_or(0, |pos| (pos + 1) % order.len());
    let next = order.get(idx)?;
    if current.is_some_and(|cur| next.reference == *cur) {
        None
    } else {
        Some(next.clone())
    }
}

/// Derives the canonical Inbox entry title (`status.title -> name -> session_title -> address`).
pub fn inbox_entry_title(terminal: &CoreTerminal) -> String {
    if let Some(title) = terminal
        .status
        .as_ref()
        .and_then(|s| s.title.as_deref())
        .filter(|s| !s.is_empty())
    {
        return title.to_owned();
    }
    inbox_fallback_title(terminal)
}

/// Derives the fallback title for a live terminal (`name -> session_title -> address`).
pub fn inbox_fallback_title(terminal: &CoreTerminal) -> String {
    if let Some(name) = terminal.name.as_deref().filter(|s| !s.is_empty()) {
        return name.to_owned();
    }
    let cleaned = session_title(&terminal.title, &terminal.labels);
    if !cleaned.is_empty() {
        return cleaned;
    }
    terminal.address.clone()
}

fn seen_turn_of(terminal: &CoreTerminal) -> Option<u64> {
    parse_seen_turn(&terminal.labels)
}

fn has_non_empty_label(terminal: &CoreTerminal, key: &str) -> bool {
    terminal
        .labels
        .get(key)
        .is_some_and(|value| !value.is_empty())
}

fn parent_reference(
    reference: &TerminalReference,
    parent: Option<&str>,
    targets: &[CoreTerminals],
    source_core_id: &str,
) -> Option<TerminalReference> {
    let parent = parent.filter(|s| !s.is_empty())?;
    let Some(slash) = parent.find('/') else {
        return Some(TerminalReference {
            environment_id: reference.environment_id.clone(),
            core_id: reference.core_id.clone(),
            address: TerminalId::try_from(parent.to_owned()).ok()?,
        });
    };
    let prefix = &parent[..slash];
    let rest = &parent[slash + 1..];
    let local = targets.iter().find(|t| t.core_id == source_core_id);
    let direct = if local.and_then(|t| t.core_name.as_deref()) == Some(prefix) {
        local
    } else {
        targets.iter().find(|t| {
            t.core_id == prefix
                || t.machine
                    .as_ref()
                    .is_some_and(|m| m.source_core_id == source_core_id && m.name == prefix)
        })
    };
    let core_id = if let Some(found) = direct {
        Some(found.core_id.as_str())
    } else {
        let by_host: Vec<&CoreTerminals> = targets
            .iter()
            .filter(|t| {
                t.machine
                    .as_ref()
                    .is_some_and(|m| m.source_core_id == source_core_id && m.host == prefix)
            })
            .collect();
        match by_host.as_slice() {
            [only] => Some(only.core_id.as_str()),
            _ => None,
        }
    };
    core_id.and_then(|cid| {
        TerminalReference::try_new(
            reference.environment_id.to_string(),
            cid.to_owned(),
            rest.to_owned(),
        )
    })
}

fn terminal_created_at(terminal: &CoreTerminal) -> Option<u64> {
    (terminal.created_ms > 0).then_some(terminal.created_ms)
}

fn entry_of(
    reference: TerminalReference,
    terminal: &CoreTerminal,
    parent: Option<TerminalReference>,
    detached: bool,
) -> InboxEntry {
    let state = terminal
        .status
        .as_ref()
        .and_then(|s| AgentState::from_core_state(&s.state));
    let created_at = terminal_created_at(terminal);
    let since = terminal.status_ms;
    let turn = terminal.turn;
    let seen = seen_turn_of(terminal);
    let group = inbox_group_of(state, turn, seen);
    let request = match (state, created_at, since) {
        (Some(AgentState::Blocked), Some(created), Some(blocked_at)) => Some(InboxRequest {
            reference: reference.clone(),
            created_at: created,
            turn,
            blocked_at,
        }),
        _ => None,
    };
    let agent = terminal
        .status
        .as_ref()
        .and_then(|s| s.app.as_deref())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned);
    let kind = terminal
        .status
        .as_ref()
        .and_then(|s| s.kind.as_ref())
        .map(|k| k.as_str().to_owned());
    let message = terminal.status.as_ref().and_then(|s| s.msg.clone());
    let progress = terminal
        .status
        .as_ref()
        .and_then(|s| s.progress)
        .map(u32::from);
    let cwd = terminal
        .foreground
        .as_ref()
        .map(|fg| fg.cwd.clone())
        .filter(|s| !s.is_empty());

    InboxEntry {
        reference,
        created_at,
        group,
        state,
        title: inbox_entry_title(terminal),
        agent,
        kind,
        message,
        progress,
        since,
        turn,
        parent,
        detached,
        cwd,
        request,
        mark: InboxMark {
            read: group == InboxGroup::Idle,
            snoozed_until: None,
            reminded_at: None,
            muted: false,
            pinned: terminal.state == TerminalState::Live && is_pinned(&terminal.labels),
        },
        permission: None,
        loan: None,
    }
}

/// Names the Bot on the entry of a Lent terminal.
///
/// While the Bot judges what the agent asks, the agent counts as working: a person who came for it
/// would find nothing to do. A finished turn is the Bot's to read, so it is never `Done` here.
fn lend_entry(entry: &mut InboxEntry, held: &HeldTerminal) {
    let mut loan = held.loan.clone();
    match entry.state {
        Some(AgentState::Blocked) if held.bot_answers && !held.asks_person => {
            loan.answering = true;
            entry.state = Some(AgentState::Working);
            entry.group = InboxGroup::Active;
            entry.kind = None;
            entry.message = None;
            entry.request = None;
        }
        Some(AgentState::Done | AgentState::Idle) => {
            entry.state = Some(AgentState::Idle);
            entry.group = InboxGroup::Idle;
        }
        _ => {}
    }
    entry.mark.read = entry.group == InboxGroup::Idle;
    entry.loan = Some(loan);
}

/// Projects live agents and their child terminals from `herdr-core` terminal facts.
///
/// Matches `contexts/terminals/src/infrastructure/core-inbox.ts:projectInbox`.
pub fn project_inbox(environment_id: &str, targets: &[CoreTerminals]) -> ProjectedInbox {
    project_lent_inbox(environment_id, targets, &[])
}

/// [`project_inbox`] for a computer whose Bots look after `held`.
pub fn project_lent_inbox(
    environment_id: &str,
    targets: &[CoreTerminals],
    held: &[HeldTerminal],
) -> ProjectedInbox {
    let mut entries = Vec::new();
    let mut live = Vec::new();
    let mut answerable: HashMap<String, HashMap<String, Answerable>> = HashMap::new();

    for core in targets {
        if answerable.contains_key(&core.core_id) {
            continue;
        }
        let mut by_address: HashMap<String, Answerable> = HashMap::new();
        let source_core_id = core
            .machine
            .as_ref()
            .map_or(core.core_id.as_str(), |m| m.source_core_id.as_str());

        for terminal in &core.terminals {
            if terminal.state != TerminalState::Live {
                continue;
            }
            // Kept terminal lost its foreground process and is waiting for a replacement shell.
            if terminal.foreground.is_none() {
                by_address.insert(
                    terminal.address.clone(),
                    Answerable {
                        blocked: false,
                        created_at: terminal_created_at(terminal),
                        current: None,
                        waiting: true,
                    },
                );
                continue;
            }
            let Some(reference) = TerminalReference::try_new(
                environment_id.to_owned(),
                core.core_id.clone(),
                terminal.address.clone(),
            ) else {
                continue;
            };
            if has_non_empty_label(terminal, BOT_OWNED_TERMINAL_LABEL)
                || has_non_empty_label(terminal, SCRATCH_TERMINAL_LABEL)
            {
                by_address.insert(
                    terminal.address.clone(),
                    Answerable {
                        blocked: terminal
                            .status
                            .as_ref()
                            .is_some_and(|s| s.state == AgentStatusState::Blocked),
                        created_at: terminal_created_at(terminal),
                        current: None,
                        waiting: false,
                    },
                );
                continue;
            }

            live.push(InboxTerminal {
                reference: reference.clone(),
                title: inbox_fallback_title(terminal),
            });

            let parent = parent_reference(
                &reference,
                terminal.parent.as_deref(),
                targets,
                source_core_id,
            );
            let detached = core
                .placed
                .as_ref()
                .is_some_and(|placed| !placed.contains(&terminal.address));
            let mut entry = if terminal.reported || parent.is_some() {
                Some(entry_of(
                    reference,
                    terminal,
                    parent,
                    detached || terminal.status.is_none(),
                ))
            } else {
                None
            };
            let lent = held
                .iter()
                .find(|it| it.core_id == core.core_id && it.address == terminal.address);
            if let (Some(entry), Some(lent)) = (&mut entry, lent) {
                lend_entry(entry, lent);
            }

            by_address.insert(
                terminal.address.clone(),
                Answerable {
                    blocked: entry
                        .as_ref()
                        .is_some_and(|e| e.state == Some(AgentState::Blocked)),
                    created_at: terminal_created_at(terminal),
                    current: entry.as_ref().and_then(|e| e.request.clone()),
                    waiting: false,
                },
            );
            if let Some(entry) = entry {
                entries.push(entry);
            }
        }
        answerable.insert(core.core_id.clone(), by_address);
    }

    entries.sort_by(compare_inbox_entries);
    let fallback = if entries.is_empty() { Some(live) } else { None };
    ProjectedInbox {
        environment_id: environment_id.to_owned(),
        inbox: TerminalInbox {
            entries,
            fallback,
            handoff: None,
            approvals: Vec::new(),
        },
        answerable,
    }
}
