//! Pure, sans-IO state reducer turning domain `ConversationsService` + `InboxService` events into
//! acyclic [`ConversationSnapshot`]s ready for NSH's virtualized `<List>` (ADR-0086, ADR-0087).

use std::collections::{HashMap, HashSet};
use std::fmt::Write as _;

use crate::agent_limits::LimitsAgent;
use crate::proto_edge::format_unified_diff;
use crate::types::{
    AgentConfigOption, ChatEntryKind, ChatRow, ChatToolCallRow, ComposerState,
    ConversationAskDomain, ConversationEntryDomain, ConversationSnapshot, ConversationStats,
    ConversationStatus, InboxAgentState, InboxPermissionDetail, InboxRequestToken,
    InboxStreamEvent, MessageKindDomain, NeedsTerminalReason, NoticeTone, PermissionOption,
    PermissionPrompt, PermissionSource, PlanTask, SendFailureKind, SlashCommand, ToolHunkDomain,
    ToolInputPair, ToolKind, ToolStatus, UnavailableReason,
};

/// The only agent that hands an unanswered message back on Stop (`handsBack` in
/// `contexts/conversations/src/contract/agents.ts`).
const HANDS_BACK_AGENT: &str = "claude-code";
/// The only agent that drafts the user's next message (decision 0127).
const SUGGESTING_AGENT: &str = "claude-code";

#[derive(Debug, Clone)]
struct ToolCallMeta {
    file: Option<String>,
    raw_index: usize,
}

/// A user message the agent has not started to answer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct UnansweredMessage {
    /// Transcript entry, or `None` while the agent has not recorded the message yet.
    entry_id: Option<String>,
    text: String,
}

/// The transcript's position when a message is sent, to tell whether it has been recorded since.
#[derive(Debug, Clone, Copy)]
pub(crate) struct SendMark {
    rows: usize,
    working: bool,
}

/// Pure, sans-IO reducer building flat acyclic [`ConversationSnapshot`] rows from domain events.
#[derive(Debug, Default)]
pub struct ConversationProjection {
    version: u64,
    status: ConversationStatus,
    conversation_id: String,
    terminal_label: String,
    agent_name: String,
    raw_rows: Vec<ChatRow>,
    index_by_id: HashMap<String, usize>,
    tool_calls: HashMap<String, ToolCallMeta>,
    active_permission: Option<PermissionPrompt>,
    inbox_request: Option<InboxRequestToken>,
    inbox_agent_state: InboxAgentState,
    active_plan: Vec<PlanTask>,
    config_options: Vec<AgentConfigOption>,
    commands: Vec<SlashCommand>,
    draft_conflict: Option<String>,
    /// The agent as core reports it (`claude-code`); empty until the Inbox names one.
    agent_app: String,
    /// Sent text the transcript has not recorded yet.
    unrecorded_text: Option<String>,
    /// Entries the agent handed back; they stay out of the stream when the transcript reopens.
    handed_back_ids: HashSet<String>,
    unavailable_reason: Option<UnavailableReason>,
    needs_terminal_reason: Option<NeedsTerminalReason>,
    last_error: Option<String>,
    streaming: bool,
    has_older: bool,
    loading_older: bool,
    reopen_count: u32,
    total_events: u64,
    snapshots_published: u64,
}

impl ConversationProjection {
    /// Creates a new projection in `Connecting` state for `terminal_label`.
    #[must_use]
    pub fn new(terminal_label: impl Into<String>) -> Self {
        Self {
            status: ConversationStatus::Connecting,
            terminal_label: terminal_label.into(),
            agent_name: String::from("Claude Code"),
            ..Self::default()
        }
    }

    pub fn set_terminal_label(&mut self, label: impl Into<String>) {
        self.terminal_label = label.into();
    }

    pub fn set_agent_name(&mut self, name: impl Into<String>) {
        let trimmed = name.into();
        if !trimmed.trim().is_empty() {
            self.agent_name = normalize_agent_display_name(&trimmed);
        }
    }

    pub fn record_reopen(&mut self) {
        self.reopen_count = self.reopen_count.saturating_add(1);
    }

    pub fn set_loading_older(&mut self, loading: bool) {
        self.loading_older = loading;
        self.bump_version();
    }

    pub fn set_status(&mut self, status: ConversationStatus, error: Option<String>) {
        self.status = status;
        self.last_error = error;
        if status != ConversationStatus::Unavailable {
            self.unavailable_reason = None;
        }
        if matches!(
            status,
            ConversationStatus::Error | ConversationStatus::Ended | ConversationStatus::Unavailable
        ) {
            self.clear_streaming_flags();
        }
        self.bump_version();
    }

    #[must_use]
    pub fn active_inbox_request(&self) -> Option<InboxRequestToken> {
        self.inbox_request.clone()
    }

    pub fn apply_opened(
        &mut self,
        conversation_id: String,
        entries: Vec<ConversationEntryDomain>,
        more: bool,
    ) {
        self.total_events += 1;
        self.status = ConversationStatus::Connected;
        self.conversation_id = conversation_id;
        self.raw_rows.clear();
        self.index_by_id.clear();
        self.tool_calls.clear();
        self.active_permission = None;
        self.active_plan.clear();
        self.unavailable_reason = None;
        self.streaming = false;
        self.has_older = more;
        self.loading_older = false;
        self.last_error = None;
        for entry in entries {
            self.apply_entry(entry);
        }
        // Historical entries from `OpenedEvent` are settled until live updates report active work.
        self.clear_streaming_flags();
        self.bump_version();
    }

    pub fn apply_entries(&mut self, entries: Vec<ConversationEntryDomain>) {
        self.total_events += 1;
        for entry in entries {
            self.apply_entry(entry);
        }
        self.bump_version();
    }

    pub fn apply_older(&mut self, entries: Vec<ConversationEntryDomain>, more: bool) {
        self.total_events += 1;
        self.loading_older = false;
        self.has_older = more;
        if entries.is_empty() {
            self.bump_version();
            return;
        }
        let mut prefix = ConversationProjection::new(self.terminal_label.clone());
        prefix.agent_name.clone_from(&self.agent_name);
        for entry in entries {
            prefix.apply_entry(entry);
        }
        prefix.clear_streaming_flags();
        let mut combined = prefix.raw_rows;
        for row in std::mem::take(&mut self.raw_rows) {
            if !prefix.index_by_id.contains_key(&row.id) {
                combined.push(row);
            }
        }
        self.raw_rows = combined;
        self.rebuild_indices();
        self.bump_version();
    }

    pub fn apply_not_started(&mut self, config: Vec<AgentConfigOption>) {
        self.total_events += 1;
        self.status = ConversationStatus::NotStarted;
        self.unavailable_reason = None;
        self.last_error = None;
        if !config.is_empty() {
            self.config_options = config;
        }
        self.clear_streaming_flags();
        self.bump_version();
    }

    pub fn apply_config(&mut self, options: Vec<AgentConfigOption>) {
        self.total_events += 1;
        self.config_options = options;
        self.bump_version();
    }

    pub fn apply_config_selected(&mut self, config_id: &str, value: &str) {
        for opt in &mut self.config_options {
            if opt.id == config_id {
                value.clone_into(&mut opt.value);
                if let Some(choice) = opt.choices.iter().find(|c| c.value == value) {
                    opt.label = Some(choice.name.clone());
                }
            }
        }
        self.bump_version();
    }

    pub fn apply_commands(&mut self, commands: Vec<SlashCommand>) {
        self.total_events += 1;
        self.commands = commands;
        self.bump_version();
    }

    pub fn apply_unavailable(&mut self, reason: UnavailableReason) {
        self.total_events += 1;
        self.status = ConversationStatus::Unavailable;
        self.unavailable_reason = Some(reason);
        self.last_error = None;
        self.clear_streaming_flags();
        self.bump_version();
    }

    pub fn apply_needs_terminal(&mut self, active: bool, reason: Option<NeedsTerminalReason>) {
        self.total_events += 1;
        if active {
            self.needs_terminal_reason =
                Some(reason.unwrap_or(NeedsTerminalReason::UnrecognizedPrompt));
        } else {
            self.needs_terminal_reason = None;
            if self.inbox_agent_state != InboxAgentState::InProgress {
                self.clear_streaming_flags();
            }
        }
        self.bump_version();
    }

    pub fn apply_inbox_event(&mut self, event: InboxStreamEvent) {
        self.total_events += 1;
        match event {
            InboxStreamEvent::Removed => {
                self.inbox_request = None;
                self.inbox_agent_state = InboxAgentState::Unknown;
                if self
                    .active_permission
                    .as_ref()
                    .is_some_and(|p| p.source == PermissionSource::Inbox)
                {
                    self.active_permission = None;
                }
            }
            InboxStreamEvent::Entry(entry) => {
                let crate::types::InboxStreamEntry {
                    state,
                    agent,
                    message,
                    request,
                    permission,
                } = *entry;
                self.inbox_agent_state = state;
                if !agent.trim().is_empty() {
                    self.agent_app.clone_from(&agent);
                    self.set_agent_name(agent);
                }
                match state {
                    InboxAgentState::NeedsYou => {
                        self.inbox_request.clone_from(&request);
                        self.clear_streaming_flags();
                        let token = request.as_ref().map_or_else(
                            || String::from("inbox:pending"),
                            |r| format!("inbox:{}:{}", r.turn, r.blocked_at),
                        );
                        let should_create = self
                            .active_permission
                            .as_ref()
                            .is_none_or(|p| p.settled || p.source == PermissionSource::Inbox);
                        if should_create {
                            let (question, command, options, escape_key) =
                                if let Some(perm) = permission {
                                    let opts = perm
                                        .options
                                        .into_iter()
                                        .map(|o| PermissionOption {
                                            label: format!("{}. {}", o.key, o.text),
                                            description: None,
                                            keys: vec![o.key],
                                        })
                                        .collect();
                                    (perm.question, perm.command, opts, perm.escape)
                                } else {
                                    let q =
                                        message.filter(|m| !m.trim().is_empty()).unwrap_or_else(
                                            || String::from("Agent is waiting for permission"),
                                        );
                                    let opts = vec![
                                        PermissionOption {
                                            label: String::from("1. Yes"),
                                            description: Some(String::from("Allow once")),
                                            keys: vec![String::from("1")],
                                        },
                                        PermissionOption {
                                            label: String::from("2. No"),
                                            description: Some(String::from("Deny")),
                                            keys: vec![String::from("2")],
                                        },
                                    ];
                                    (q, None, opts, Some(String::from("esc")))
                                };
                            self.active_permission = Some(PermissionPrompt {
                                entry_id: token,
                                source: PermissionSource::Inbox,
                                header: Some(String::from("Waiting for reply")),
                                question,
                                command,
                                diff_patch: None,
                                options,
                                escape_key,
                                multiple: false,
                                settled: false,
                                settled_label: None,
                            });
                        }
                    }
                    InboxAgentState::InProgress => {
                        self.inbox_request = None;
                        if self
                            .active_permission
                            .as_ref()
                            .is_some_and(|p| p.settled || p.source == PermissionSource::Inbox)
                        {
                            self.active_permission = None;
                        }
                        self.streaming = true;
                    }
                    InboxAgentState::Done | InboxAgentState::Idle => {
                        self.inbox_request = None;
                        if self
                            .active_permission
                            .as_ref()
                            .is_some_and(|p| p.settled || p.source == PermissionSource::Inbox)
                        {
                            self.active_permission = None;
                        }
                        self.clear_streaming_flags();
                    }
                    InboxAgentState::Error => {
                        self.inbox_request = None;
                        self.clear_streaming_flags();
                    }
                    InboxAgentState::Unknown => {}
                }
            }
        }
        self.bump_version();
    }

    pub(crate) fn send_mark(&self) -> SendMark {
        SendMark {
            rows: self.raw_rows.len(),
            working: self.streaming,
        }
    }

    pub(crate) fn apply_sent(&mut self, text: String, mark: SendMark) {
        self.draft_conflict = None;
        // A message sent while the agent works waits in its queue, so Stop ends the earlier turn.
        if !mark.working && self.raw_rows.len() == mark.rows {
            self.unrecorded_text = Some(text);
        }
        self.bump_version();
    }

    pub(crate) fn apply_send_failed(&mut self, reason: SendFailureKind, draft: Option<String>) {
        self.draft_conflict =
            (reason == SendFailureKind::HasDraft).then(|| draft.unwrap_or_default());
        self.bump_version();
    }

    /// Whether the agent drafts the user's next message (decision 0127).
    pub(crate) fn suggests_next_message(&self) -> bool {
        self.agent_app == SUGGESTING_AGENT
    }

    /// The message Stop would hand back now (decision 0119 section 8).
    pub(crate) fn unanswered_message(&self) -> Option<UnansweredMessage> {
        if self.agent_app != HANDS_BACK_AGENT {
            return None;
        }
        if let Some(text) = &self.unrecorded_text {
            return Some(UnansweredMessage {
                entry_id: None,
                text: text.clone(),
            });
        }
        self.raw_rows
            .last()
            .filter(|row| is_user_message(row))
            .map(|row| UnansweredMessage {
                entry_id: Some(row.id.clone()),
                text: row.text.clone(),
            })
    }

    /// Takes the message a finished Stop handed back out of the stream and returns its text.
    ///
    /// `at_stop` is the unanswered message when Stop was pressed: the agent may drop it from the
    /// transcript before it confirms, while an answer that began in between keeps it in place.
    pub(crate) fn take_handed_back(
        &mut self,
        at_stop: Option<UnansweredMessage>,
    ) -> Option<String> {
        let message = self
            .unanswered_message()
            .or_else(|| at_stop.filter(|message| !self.has_recorded(message)))?;
        self.unrecorded_text = None;
        if let Some(id) = message.entry_id {
            self.raw_rows.retain(|row| row.id != id);
            self.rebuild_indices();
            self.handed_back_ids.insert(id);
        }
        self.bump_version();
        Some(message.text)
    }

    fn has_recorded(&self, message: &UnansweredMessage) -> bool {
        match &message.entry_id {
            Some(id) => self.index_by_id.contains_key(id),
            None => self
                .raw_rows
                .iter()
                .any(|row| is_user_message(row) && row.text == message.text),
        }
    }

    pub fn clear_draft_conflict(&mut self) {
        if self.draft_conflict.is_some() {
            self.draft_conflict = None;
            self.bump_version();
        }
    }

    pub(crate) fn apply_answered(&mut self, entry_id: &str, chosen_label: Option<String>) {
        if let Some(perm) = self.active_permission.as_mut()
            && (perm.entry_id == entry_id || entry_id.is_empty())
        {
            perm.settled = true;
            perm.settled_label = chosen_label.or_else(|| Some(String::from("Answered")));
        }
        self.inbox_request = None;
        self.bump_version();
    }

    pub fn apply_permission_detail_update(&mut self, detail: InboxPermissionDetail) {
        if let Some(perm) = self.active_permission.as_mut()
            && perm.source == PermissionSource::Inbox
            && !perm.settled
        {
            perm.question = detail.question;
            perm.command = detail.command;
            perm.options = detail
                .options
                .into_iter()
                .map(|o| PermissionOption {
                    label: format!("{}. {}", o.key, o.text),
                    description: None,
                    keys: vec![o.key],
                })
                .collect();
            perm.escape_key = detail.escape;
            self.bump_version();
        }
    }

    pub fn mark_published(&mut self) {
        self.snapshots_published += 1;
    }

    /// Produces a flat, acyclic [`ConversationSnapshot`] with consecutive non-edit tool runs
    /// grouped into `ChatEntryKind::ToolGroup` rows (`ChatToolGroup.dc.html`).
    #[must_use]
    pub fn snapshot(&self) -> ConversationSnapshot {
        let composer_state = match self.status {
            ConversationStatus::Connecting => ComposerState::Connecting,
            ConversationStatus::Unavailable => ComposerState::Unavailable,
            ConversationStatus::Error | ConversationStatus::Ended => ComposerState::Error,
            ConversationStatus::Connected | ConversationStatus::NotStarted => {
                if self.needs_terminal_reason.is_some() {
                    ComposerState::NeedsTerminal
                } else if self.active_permission.as_ref().is_some_and(|p| !p.settled) {
                    ComposerState::NeedsPermission
                } else if self.streaming {
                    ComposerState::Streaming
                } else {
                    ComposerState::Ready
                }
            }
        };

        let rows = group_tool_runs(&self.raw_rows);
        let has_code_block = rows.iter().any(|it| it.text.contains("```"));
        let has_diff = rows.iter().any(|it| it.diff_patch.is_some())
            || self
                .active_permission
                .as_ref()
                .is_some_and(|p| p.diff_patch.is_some());
        let has_permission = self.active_permission.is_some();

        ConversationSnapshot {
            version: self.version,
            status: self.status,
            conversation_id: self.conversation_id.clone(),
            terminal_label: self.terminal_label.clone(),
            agent_name: self.agent_name.clone(),
            limits_agent: LimitsAgent::from_app(&self.agent_app),
            suggests_next_message: self.suggests_next_message(),
            stats: ConversationStats {
                total_events: self.total_events,
                snapshots_published: self.snapshots_published,
                row_count: rows.len(),
                has_code_block,
                has_diff,
                has_permission,
            },
            rows,
            active_permission: self.active_permission.clone(),
            active_plan: self.active_plan.clone(),
            config_options: self.config_options.clone(),
            commands: self.commands.clone(),
            composer_state,
            draft_conflict: self.draft_conflict.clone(),
            unavailable_reason: self.unavailable_reason,
            unavailable_message: self.unavailable_reason.map(|r| r.user_message().to_owned()),
            needs_terminal_reason: self.needs_terminal_reason,
            needs_terminal_message: self
                .needs_terminal_reason
                .map(|r| r.user_message().to_owned()),
            last_error: self.last_error.clone(),
            streaming: self.streaming,
            has_older: self.has_older,
            loading_older: self.loading_older,
            reopen_count: self.reopen_count,
        }
    }

    fn bump_version(&mut self) {
        self.version += 1;
    }

    fn may_mark_streaming(&self) -> bool {
        matches!(
            self.inbox_agent_state,
            InboxAgentState::InProgress | InboxAgentState::Unknown
        )
    }

    fn clear_streaming_flags(&mut self) {
        self.streaming = false;
        for row in &mut self.raw_rows {
            row.streaming = false;
            if row.kind == ChatEntryKind::Message && row.status == "streaming" {
                row.status = String::from("done");
            }
            if row.kind == ChatEntryKind::Thinking && row.status == "streaming" {
                row.status = String::from("done");
                row.title = String::from("Thought");
            }
        }
    }

    fn rebuild_indices(&mut self) {
        self.index_by_id.clear();
        for (idx, row) in self.raw_rows.iter().enumerate() {
            self.index_by_id.insert(row.id.clone(), idx);
        }
        // Refresh tool_calls raw_index offsets if any tool_use_id maps into raw_rows.
        self.tool_calls
            .retain(|_, meta| meta.raw_index < self.raw_rows.len());
    }

    fn apply_entry(&mut self, entry: ConversationEntryDomain) {
        if matches!(&entry, ConversationEntryDomain::Message { id, .. } if self.handed_back_ids.contains(id))
        {
            return;
        }
        self.unrecorded_text = None;
        match entry {
            ConversationEntryDomain::Message {
                id,
                kind,
                text,
                continues,
                ask,
            } => self.apply_message(id, kind, text, continues, ask),
            ConversationEntryDomain::Thinking { id, text } => {
                if text.trim().is_empty() {
                    return;
                }
                if let Some(&idx) = self.index_by_id.get(&id) {
                    if let Some(row) = self.raw_rows.get_mut(idx) {
                        row.text = text;
                        row.streaming = true;
                        row.status = String::from("streaming");
                        row.title = String::from("Thinking...");
                    }
                } else {
                    let idx = self.raw_rows.len();
                    self.index_by_id.insert(id.clone(), idx);
                    self.raw_rows.push(ChatRow {
                        id,
                        kind: ChatEntryKind::Thinking,
                        role: String::from("assistant"),
                        title: String::from("Thinking..."),
                        what: String::new(),
                        text,
                        output: String::new(),
                        file: None,
                        diff_patch: None,
                        diff_added: 0,
                        diff_removed: 0,
                        tool_kind: None,
                        status: if self.may_mark_streaming() {
                            String::from("streaming")
                        } else {
                            String::from("done")
                        },
                        streaming: self.may_mark_streaming(),
                        exit_code: None,
                        duration_ms: None,
                        failed_count: 0,
                        grouped_tools: Vec::new(),
                        plan_tasks: Vec::new(),
                    });
                }
                if self.may_mark_streaming() {
                    self.streaming = true;
                }
            }
            ConversationEntryDomain::ToolCall {
                id,
                tool_use_id,
                tool_kind,
                name,
                text,
                file,
                input,
                description,
                ask,
            } => self.apply_tool_call(
                &id,
                tool_use_id,
                tool_kind,
                name,
                text,
                file,
                &input,
                description.as_deref(),
                ask,
            ),
            ConversationEntryDomain::ToolResult {
                id,
                tool_use_id,
                status,
                text,
                line_count,
                exit_code,
                hunks,
                added,
                removed,
                duration_ms,
            } => self.apply_tool_result(
                id,
                &tool_use_id,
                status,
                &text,
                line_count,
                exit_code,
                &hunks,
                added,
                removed,
                duration_ms,
            ),
            ConversationEntryDomain::Permission {
                id,
                tool_use_id: _,
                question,
                command,
                options,
                escape,
                diff_patch,
            } => {
                self.clear_streaming_flags();
                self.active_permission = Some(PermissionPrompt {
                    entry_id: id,
                    source: PermissionSource::Conversation,
                    header: Some(String::from("Waiting for reply")),
                    question,
                    command,
                    diff_patch,
                    options,
                    escape_key: escape,
                    multiple: false,
                    settled: false,
                    settled_label: None,
                });
            }
            ConversationEntryDomain::Notice {
                id,
                text,
                tone,
                duration_ms,
            } => {
                if matches!(
                    tone,
                    NoticeTone::Done | NoticeTone::Failed | NoticeTone::Stopped
                ) {
                    self.clear_streaming_flags();
                }
                if !text.trim().is_empty() {
                    if let Some(&idx) = self.index_by_id.get(&id) {
                        if let Some(row) = self.raw_rows.get_mut(idx) {
                            row.text = text;
                            row.duration_ms = duration_ms;
                        }
                    } else {
                        let idx = self.raw_rows.len();
                        self.index_by_id.insert(id.clone(), idx);
                        self.raw_rows.push(ChatRow {
                            id,
                            kind: ChatEntryKind::Notice,
                            role: String::from("system"),
                            title: match tone {
                                NoticeTone::Done => String::from("Done"),
                                NoticeTone::Failed => String::from("Failed"),
                                NoticeTone::Stopped => String::from("Stopped"),
                                NoticeTone::Info => String::from("Notice"),
                            },
                            what: String::new(),
                            text,
                            output: String::new(),
                            file: None,
                            diff_patch: None,
                            diff_added: 0,
                            diff_removed: 0,
                            tool_kind: None,
                            status: tone.as_str().to_owned(),
                            streaming: false,
                            exit_code: None,
                            duration_ms,
                            failed_count: 0,
                            grouped_tools: Vec::new(),
                            plan_tasks: Vec::new(),
                        });
                    }
                }
            }
            ConversationEntryDomain::Command { id, text } => {
                let idx = self.raw_rows.len();
                self.index_by_id.insert(id.clone(), idx);
                self.raw_rows.push(ChatRow {
                    id,
                    kind: ChatEntryKind::Command,
                    role: String::from("user"),
                    title: String::from("Command"),
                    what: String::new(),
                    text,
                    output: String::new(),
                    file: None,
                    diff_patch: None,
                    diff_added: 0,
                    diff_removed: 0,
                    tool_kind: None,
                    status: String::from("done"),
                    streaming: false,
                    exit_code: None,
                    duration_ms: None,
                    failed_count: 0,
                    grouped_tools: Vec::new(),
                    plan_tasks: Vec::new(),
                });
            }
            ConversationEntryDomain::CommandOutput { id, text } => {
                let idx = self.raw_rows.len();
                self.index_by_id.insert(id.clone(), idx);
                self.raw_rows.push(ChatRow {
                    id,
                    kind: ChatEntryKind::CommandOutput,
                    role: String::from("system"),
                    title: String::from("Command output"),
                    what: String::new(),
                    text: format!("```\n{text}\n```"),
                    output: text,
                    file: None,
                    diff_patch: None,
                    diff_added: 0,
                    diff_removed: 0,
                    tool_kind: None,
                    status: String::from("done"),
                    streaming: false,
                    exit_code: None,
                    duration_ms: None,
                    failed_count: 0,
                    grouped_tools: Vec::new(),
                    plan_tasks: Vec::new(),
                });
            }
            ConversationEntryDomain::Plan { id, replace, tasks } => {
                if tasks.is_empty() {
                    return;
                }
                if replace || self.active_plan.is_empty() {
                    self.active_plan.clone_from(&tasks);
                } else {
                    for task in &tasks {
                        if let Some(existing) =
                            self.active_plan.iter_mut().find(|t| t.key == task.key)
                        {
                            *existing = task.clone();
                        } else {
                            self.active_plan.push(task.clone());
                        }
                    }
                }
                let summary = tasks
                    .iter()
                    .map(|t| format!("- {}", t.text))
                    .collect::<Vec<_>>()
                    .join("\n");
                let idx = self.raw_rows.len();
                self.index_by_id.insert(id.clone(), idx);
                self.raw_rows.push(ChatRow {
                    id,
                    kind: ChatEntryKind::Plan,
                    role: String::from("assistant"),
                    title: format!("Tasks ({})", tasks.len()),
                    what: String::new(),
                    text: summary,
                    output: String::new(),
                    file: None,
                    diff_patch: None,
                    diff_added: 0,
                    diff_removed: 0,
                    tool_kind: None,
                    status: String::from("done"),
                    streaming: false,
                    exit_code: None,
                    duration_ms: None,
                    failed_count: 0,
                    grouped_tools: Vec::new(),
                    plan_tasks: tasks,
                });
            }
        }
    }

    fn apply_message(
        &mut self,
        id: String,
        kind: MessageKindDomain,
        text: String,
        continues: bool,
        ask: Option<ConversationAskDomain>,
    ) {
        if kind == MessageKindDomain::NewConversation || kind == MessageKindDomain::Compaction {
            let label = if kind == MessageKindDomain::NewConversation {
                String::from("New conversation")
            } else {
                String::from("Conversation compacted")
            };
            let idx = self.raw_rows.len();
            self.index_by_id.insert(id.clone(), idx);
            self.raw_rows.push(ChatRow {
                id,
                kind: ChatEntryKind::Divider,
                role: String::from("system"),
                title: label,
                what: String::new(),
                text,
                output: String::new(),
                file: None,
                diff_patch: None,
                diff_added: 0,
                diff_removed: 0,
                tool_kind: None,
                status: String::from("done"),
                streaming: false,
                exit_code: None,
                duration_ms: None,
                failed_count: 0,
                grouped_tools: Vec::new(),
                plan_tasks: Vec::new(),
            });
            return;
        }

        let is_assistant = kind == MessageKindDomain::Assistant;
        let role = if is_assistant { "assistant" } else { "user" };

        if !is_assistant {
            if self.active_permission.as_ref().is_some_and(|p| p.settled) {
                self.active_permission = None;
            }
            self.clear_streaming_flags();
        }

        if let Some(&idx) = self.index_by_id.get(&id) {
            if let Some(row) = self.raw_rows.get_mut(idx) {
                row.text = text;
                if is_assistant {
                    row.streaming = true;
                    row.status = String::from("streaming");
                }
            }
        } else if is_assistant
            && continues
            && let Some(last) = self.raw_rows.last_mut()
            && last.kind == ChatEntryKind::Message
            && last.role == "assistant"
        {
            if !last.text.is_empty() && !text.is_empty() {
                last.text.push_str("\n\n");
            }
            last.text.push_str(&text);
            last.streaming = true;
            last.status = String::from("streaming");
            let last_idx = self.raw_rows.len() - 1;
            self.index_by_id.insert(id.clone(), last_idx);
        } else {
            if is_assistant {
                for row in &mut self.raw_rows {
                    row.streaming = false;
                }
            }
            let idx = self.raw_rows.len();
            self.index_by_id.insert(id.clone(), idx);
            self.raw_rows.push(ChatRow {
                id: id.clone(),
                kind: ChatEntryKind::Message,
                role: role.to_owned(),
                title: if is_assistant {
                    self.agent_name.clone()
                } else {
                    String::from("You")
                },
                what: String::new(),
                text,
                output: String::new(),
                file: None,
                diff_patch: None,
                diff_added: 0,
                diff_removed: 0,
                tool_kind: None,
                status: if is_assistant {
                    String::from("streaming")
                } else {
                    String::from("done")
                },
                streaming: is_assistant && self.may_mark_streaming(),
                exit_code: None,
                duration_ms: None,
                failed_count: 0,
                grouped_tools: Vec::new(),
                plan_tasks: Vec::new(),
            });
        }

        if is_assistant && self.may_mark_streaming() {
            self.streaming = true;
        }
        if let Some(ask) = ask {
            self.apply_ask(&id, ask);
        }
    }

    #[expect(
        clippy::too_many_arguments,
        reason = "parameter struct waits for a second use"
    )]
    fn apply_tool_call(
        &mut self,
        id: &str,
        tool_use_id: String,
        tool_kind: ToolKind,
        name: String,
        text: String,
        file: Option<String>,
        input: &[ToolInputPair],
        description: Option<&str>,
        ask: Option<ConversationAskDomain>,
    ) {
        let what = file
            .clone()
            .or_else(|| description.map(ToOwned::to_owned))
            .unwrap_or_else(|| first_line_preview(&text));
        let title = if let Some(ref f) = file {
            format!("{} · {f}", tool_kind.active_verb())
        } else if !what.is_empty() {
            format!("{} · {what}", tool_kind.active_verb())
        } else {
            name
        };
        let mut body = text;
        if body.is_empty() && !input.is_empty() {
            body = input
                .iter()
                .map(|pair| format!("{}: {}", pair.key, pair.value))
                .collect::<Vec<_>>()
                .join("\n");
        }
        let raw_index = if let Some(&idx) = self.index_by_id.get(id) {
            if let Some(row) = self.raw_rows.get_mut(idx) {
                row.title = title;
                row.what = what;
                row.text = body;
                row.file.clone_from(&file);
                row.tool_kind = Some(tool_kind);
            }
            idx
        } else {
            let idx = self.raw_rows.len();
            self.index_by_id.insert(id.to_owned(), idx);
            self.raw_rows.push(ChatRow {
                id: id.to_owned(),
                kind: ChatEntryKind::ToolCall,
                role: String::from("tool"),
                title,
                what,
                text: body,
                output: String::new(),
                file: file.clone(),
                diff_patch: None,
                diff_added: 0,
                diff_removed: 0,
                tool_kind: Some(tool_kind),
                status: ToolStatus::Running.as_str().to_owned(),
                streaming: false,
                exit_code: None,
                duration_ms: None,
                failed_count: 0,
                grouped_tools: Vec::new(),
                plan_tasks: Vec::new(),
            });
            idx
        };
        if !tool_use_id.is_empty() {
            self.tool_calls
                .insert(tool_use_id, ToolCallMeta { file, raw_index });
        }
        if self.may_mark_streaming() {
            self.streaming = true;
        }
        if let Some(ask) = ask {
            self.apply_ask(id, ask);
        }
    }

    #[expect(
        clippy::too_many_arguments,
        reason = "parameter struct waits for a second use"
    )]
    fn apply_tool_result(
        &mut self,
        id: String,
        tool_use_id: &str,
        status: ToolStatus,
        text: &str,
        line_count: u32,
        exit_code: Option<i32>,
        hunks: &[ToolHunkDomain],
        added: Option<u32>,
        removed: Option<u32>,
        duration_ms: Option<u64>,
    ) {
        let meta = self.tool_calls.get(tool_use_id).cloned();
        let file = meta.as_ref().and_then(|m| m.file.clone());
        let diff_patch = if hunks.is_empty() {
            None
        } else {
            Some(format_unified_diff(
                file.as_deref().unwrap_or("change.txt"),
                hunks,
            ))
        };
        let (diff_added, diff_removed) = count_hunk_changes(hunks, added, removed);

        if let Some(meta) = meta
            && let Some(row) = self.raw_rows.get_mut(meta.raw_index)
        {
            status.as_str().clone_into(&mut row.status);
            row.exit_code = exit_code;
            row.duration_ms = duration_ms;
            if let Some(tk) = row.tool_kind {
                let verb = if status == ToolStatus::Running {
                    tk.active_verb()
                } else {
                    tk.past_verb()
                };
                if let Some(ref f) = row.file {
                    row.title = format!("{verb} · {f}");
                } else if !row.what.is_empty() {
                    row.title = format!("{verb} · {}", row.what);
                }
            }
            if diff_patch.is_some() {
                row.diff_patch = diff_patch;
                row.diff_added = diff_added;
                row.diff_removed = diff_removed;
            } else if !text.trim().is_empty() {
                let snippet = truncate_lines(text, 24);
                row.output = snippet;
            }
            let _ = line_count;
            return;
        }

        let idx = self.raw_rows.len();
        self.index_by_id.insert(id.clone(), idx);
        let output = if diff_patch.is_none() && !text.trim().is_empty() {
            truncate_lines(text, 24)
        } else {
            String::new()
        };
        self.raw_rows.push(ChatRow {
            id,
            kind: ChatEntryKind::ToolCall,
            role: String::from("tool"),
            title: file
                .as_ref()
                .map_or_else(|| String::from("Tool result"), |f| format!("Edited · {f}")),
            what: file.clone().unwrap_or_default(),
            text: String::new(),
            output,
            file,
            diff_patch,
            diff_added,
            diff_removed,
            tool_kind: Some(ToolKind::Other),
            status: status.as_str().to_owned(),
            streaming: false,
            exit_code,
            duration_ms,
            failed_count: u32::from(status == ToolStatus::Failed),
            grouped_tools: Vec::new(),
            plan_tasks: Vec::new(),
        });
    }

    fn apply_ask(&mut self, entry_id: &str, ask: ConversationAskDomain) {
        self.clear_streaming_flags();
        let (header, question, options, multiple) = if !ask.options.is_empty() {
            (
                ask.header,
                ask.question,
                ask.options
                    .into_iter()
                    .map(|o| PermissionOption {
                        label: o.label,
                        description: o.description,
                        keys: o.keys,
                    })
                    .collect(),
                ask.several,
            )
        } else if let Some(first) = ask.questions.into_iter().next() {
            (
                first.header.or(ask.header),
                first.question,
                first
                    .options
                    .into_iter()
                    .map(|o| PermissionOption {
                        label: o.label,
                        description: o.description,
                        keys: o.keys,
                    })
                    .collect(),
                first.multiple || ask.several,
            )
        } else {
            return;
        };
        self.active_permission = Some(PermissionPrompt {
            entry_id: entry_id.to_owned(),
            source: PermissionSource::Conversation,
            header: header.or_else(|| Some(String::from("Waiting for reply"))),
            question,
            command: None,
            diff_patch: None,
            options,
            escape_key: Some(String::from("esc")),
            multiple,
            settled: false,
            settled_label: None,
        });
    }
}

/// Groups runs of 2+ consecutive non-diff tool calls into a collapsible `ChatEntryKind::ToolGroup`
/// row matching `ChatToolGroup.dc.html` ("Ran 2 commands, read 1 file"). Edit rows carrying diffs
/// stay visible as standalone rows so `<DiffView>` is immediately inspectable.
fn group_tool_runs(raw: &[ChatRow]) -> Vec<ChatRow> {
    let mut out = Vec::with_capacity(raw.len());
    let mut run: Vec<&ChatRow> = Vec::new();

    let flush = |run: &mut Vec<&ChatRow>, out: &mut Vec<ChatRow>| {
        if run.is_empty() {
            return;
        }
        let Some(first) = run.first() else {
            return;
        };
        if run.len() == 1 {
            out.push((*first).clone());
            run.clear();
            return;
        }
        let first_id = first.id.clone();
        let mut commands = 0u32;
        let mut files = 0u32;
        let mut edits = 0u32;
        let mut searches = 0u32;
        let mut other = 0u32;
        let mut failed = 0u32;
        let mut any_running = false;
        let mut current_what = String::new();
        let mut grouped = Vec::with_capacity(run.len());

        for item in run.drain(..) {
            match item.tool_kind.unwrap_or(ToolKind::Other) {
                ToolKind::Command => commands += 1,
                ToolKind::File => files += 1,
                ToolKind::Edit => edits += 1,
                ToolKind::Search => searches += 1,
                ToolKind::Agent | ToolKind::Other => other += 1,
            }
            let status = match item.status.as_str() {
                "running" => {
                    any_running = true;
                    current_what.clone_from(&item.what);
                    ToolStatus::Running
                }
                "failed" => {
                    failed += 1;
                    ToolStatus::Failed
                }
                "interrupted" => ToolStatus::Interrupted,
                _ => ToolStatus::Done,
            };
            grouped.push(ChatToolCallRow {
                id: item.id.clone(),
                tool_use_id: item.id.clone(),
                tool_kind: item.tool_kind.unwrap_or(ToolKind::Other),
                name: item.title.clone(),
                title: item.title.clone(),
                what: item.what.clone(),
                text: item.text.clone(),
                output: item.output.clone(),
                file: item.file.clone(),
                diff_patch: item.diff_patch.clone(),
                diff_added: item.diff_added,
                diff_removed: item.diff_removed,
                status,
                exit_code: item.exit_code,
                line_count: 0,
                duration_ms: item.duration_ms,
            });
        }

        let summary = format_tool_group_summary(commands, files, edits, searches, other);
        let group_status = if any_running {
            "running"
        } else if failed > 0 {
            "failed"
        } else {
            "done"
        };

        out.push(ChatRow {
            id: format!("group:{first_id}"),
            kind: ChatEntryKind::ToolGroup,
            role: String::from("tool"),
            title: summary,
            what: current_what,
            text: String::new(),
            output: String::new(),
            file: None,
            diff_patch: None,
            diff_added: 0,
            diff_removed: 0,
            tool_kind: None,
            status: group_status.to_owned(),
            streaming: any_running,
            exit_code: None,
            duration_ms: None,
            failed_count: failed,
            grouped_tools: grouped,
            plan_tasks: Vec::new(),
        });
    };

    for row in raw {
        let is_groupable = row.kind == ChatEntryKind::ToolCall && row.diff_patch.is_none();
        if is_groupable {
            run.push(row);
        } else {
            flush(&mut run, &mut out);
            out.push(row.clone());
        }
    }
    flush(&mut run, &mut out);
    out
}

fn format_tool_group_summary(
    commands: u32,
    files: u32,
    edits: u32,
    searches: u32,
    other: u32,
) -> String {
    let mut parts = Vec::new();
    if commands > 0 {
        parts.push(if commands == 1 {
            String::from("Ran 1 command")
        } else {
            format!("Ran {commands} commands")
        });
    }
    if files > 0 {
        let verb = if parts.is_empty() { "Read" } else { "read" };
        parts.push(if files == 1 {
            format!("{verb} 1 file")
        } else {
            format!("{verb} {files} files")
        });
    }
    if edits > 0 {
        let verb = if parts.is_empty() { "Edited" } else { "edited" };
        parts.push(if edits == 1 {
            format!("{verb} 1 file")
        } else {
            format!("{verb} {edits} files")
        });
    }
    if searches > 0 {
        let verb = if parts.is_empty() {
            "Searched"
        } else {
            "searched"
        };
        parts.push(if searches == 1 {
            format!("{verb} 1 time")
        } else {
            format!("{verb} {searches} times")
        });
    }
    if other > 0 {
        let verb = if parts.is_empty() { "Ran" } else { "ran" };
        parts.push(if other == 1 {
            format!("{verb} 1 tool")
        } else {
            format!("{verb} {other} tools")
        });
    }
    if parts.is_empty() {
        String::from("Tool activity")
    } else {
        parts.join(", ")
    }
}

fn count_hunk_changes(
    hunks: &[ToolHunkDomain],
    explicit_added: Option<u32>,
    explicit_removed: Option<u32>,
) -> (u32, u32) {
    if let (Some(a), Some(r)) = (explicit_added, explicit_removed) {
        return (a, r);
    }
    let mut added = 0u32;
    let mut removed = 0u32;
    for hunk in hunks {
        for line in &hunk.lines {
            if line.starts_with('+') {
                added += 1;
            } else if line.starts_with('-') {
                removed += 1;
            }
        }
    }
    (
        explicit_added.unwrap_or(added),
        explicit_removed.unwrap_or(removed),
    )
}

fn truncate_lines(text: &str, max_lines: usize) -> String {
    let lines: Vec<&str> = text.lines().collect();
    if lines.len() <= max_lines {
        return text.to_owned();
    }
    let mut kept = lines.get(..max_lines).unwrap_or_default().join("\n");
    let _ = write!(kept, "\n... ({} more lines)", lines.len() - max_lines);
    kept
}

fn first_line_preview(text: &str) -> String {
    let first = text.lines().next().unwrap_or("").trim();
    if first.chars().count() <= 80 {
        first.to_owned()
    } else {
        let truncated: String = first.chars().take(77).collect();
        format!("{truncated}...")
    }
}

fn is_user_message(row: &ChatRow) -> bool {
    row.kind == ChatEntryKind::Message && row.role == "user"
}

fn normalize_agent_display_name(raw: &str) -> String {
    let lower = raw.to_ascii_lowercase();
    if lower.contains("claude") {
        String::from("Claude Code")
    } else if lower.contains("codex") {
        String::from("Codex")
    } else if lower.contains("agy") || lower.contains("antigravity") {
        String::from("Antigravity")
    } else {
        raw.to_owned()
    }
}
