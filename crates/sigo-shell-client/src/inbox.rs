//! Unified cross-Computer Inbox projection and `AgentState` derivation for `sigo-shell-client`.
//!
//! Group order is strictly:
//! `Pinned` -> `Needs you` (including `Error`) -> `Done` -> `In progress` -> `Idle` -> `Snoozed`
//! (`Snoozed` collapsed by default).
//!
//! Parent-child helper nesting, `request`, `permission`, and `approvals` fields are preserved,
//! and offline Computers retain their last snapshot marked `computer_offline = true`.

use std::cmp::Ordering;
use std::collections::{BTreeMap, BTreeSet};

use sigo_environment_client::{
    BotInboxEntryInfo, BotSummaryInfo, ExplainerOperationApprovalInfo, InboxAgentRequestInfo,
    InboxEntryDetail, InboxFallbackTerminalInfo, InboxHandoffInfo, InboxPermissionPromptInfo,
    InboxSnapshotInfo, LocalTaskInboxEntryInfo, LocalTaskWaitKind, OperationApprovalInfo,
    OperationApprovalStateKind,
};

use crate::slices::{
    BotAvatarSlice, BotTaskTarget, ExplainerOperationApprovalSlice, InboxAgentRequestSlice,
    InboxEntrySlice, InboxFallbackSlice, InboxGroupSlice, InboxHandoffSlice, InboxLoanSlice,
    InboxPermissionOptionSlice, InboxPermissionPromptSlice, InboxTarget, LocalTaskTarget,
    OperationApprovalSlice, SidebarInboxSlice, TerminalTarget,
};

/// Canonical Inbox group order across all Computers.
pub const INBOX_GROUP_ORDER: [&str; 6] = [
    "Pinned",
    "Needs you",
    "Done",
    "In progress",
    "Idle",
    "Snoozed",
];

/// Canonical agent states recognized from `InboxService`.
const CANONICAL_AGENT_STATES: [&str; 5] = ["Needs you", "In progress", "Done", "Idle", "Error"];

/// Returns the canonical `AgentState` string strictly from `InboxService` entries for a terminal.
///
/// Never derives an agent state from daemon catalog terminal `live` / `finished` status.
#[must_use]
pub fn agent_state_for_terminal(
    inbox_entries: &BTreeMap<(String, String), InboxEntryDetail>,
    core_id: &str,
    terminal_id: &str,
) -> Option<String> {
    let entry = inbox_entry_for_terminal(inbox_entries, core_id, terminal_id)?;
    shown_agent_state(entry).map(str::to_owned)
}

/// The Inbox entry of a terminal, on any core when `core_id` does not match.
pub(crate) fn inbox_entry_for_terminal<'a>(
    inbox_entries: &'a BTreeMap<(String, String), InboxEntryDetail>,
    core_id: &str,
    terminal_id: &str,
) -> Option<&'a InboxEntryDetail> {
    inbox_entries
        .get(&(core_id.to_owned(), terminal_id.to_owned()))
        .or_else(|| {
            inbox_entries
                .iter()
                .find(|((_, tid), _)| tid == terminal_id)
                .map(|(_, detail)| detail)
        })
}

/// Normalizes an `InboxService` agent state string to one of the 5 canonical values.
#[must_use]
pub(crate) fn canonical_agent_state(raw: &str) -> Option<&'static str> {
    let trimmed = raw.trim();
    CANONICAL_AGENT_STATES
        .iter()
        .copied()
        .find(|&candidate| candidate.eq_ignore_ascii_case(trimmed))
}

/// The state an entry shows. `entry.state` is what the agent last reported, which stays `Done` after
/// its turn was seen. Only `entry.group` applies `herdr.seen`, so it decides between `Done` and
/// `Idle`.
#[must_use]
pub fn shown_agent_state(entry: &InboxEntryDetail) -> Option<&'static str> {
    match canonical_agent_state(&entry.state)? {
        "Done" | "Idle" if entry.group == "Done" => Some("Done"),
        "Done" => Some("Idle"),
        reported => Some(reported),
    }
}

/// Priority rank for aggregating the highest-priority agent state on a Space or Tab.
#[must_use]
pub(crate) fn agent_state_priority(state: &str) -> u8 {
    match state {
        "Needs you" => 5,
        "Error" => 4,
        "In progress" => 3,
        "Done" => 2,
        "Idle" => 1,
        _ => 0,
    }
}

/// Picks the higher-priority canonical agent state between `current` and `candidate`.
#[must_use]
pub(crate) fn higher_agent_state(
    current: Option<String>,
    candidate: Option<&str>,
) -> Option<String> {
    let Some(cand) = candidate.and_then(canonical_agent_state) else {
        return current;
    };
    match &current {
        Some(existing) if agent_state_priority(existing) >= agent_state_priority(cand) => current,
        _ => Some(cand.to_owned()),
    }
}

/// Per-Computer Inbox source passed into [`project_unified_inbox`].
#[derive(Debug, Clone)]
pub struct ComputerInboxSource<'a> {
    pub environment_id: &'a str,
    pub computer_name: &'a str,
    pub offline: bool,
    pub snapshot: &'a InboxSnapshotInfo,
    /// Bot tasks of this Computer. Empty while signed out.
    pub bot_tasks: &'a [BotInboxEntryInfo],
    /// Local Tasks of this Computer that wait for their owner. Empty while signed out.
    pub local_tasks: &'a [LocalTaskInboxEntryInfo],
    /// The Bots of this Computer: a Local Task shows the name and picture of its Bot.
    pub bots: &'a [BotSummaryInfo],
    /// Lookup from `(core_id, terminal_id)` to canonical Space display name.
    pub space_names_by_terminal: &'a BTreeMap<(String, String), String>,
}

/// Options controlling Inbox collapse state.
#[derive(Debug, Clone, Default)]
pub struct InboxProjectionOptions {
    pub connected: bool,
    pub inbox_collapsed: bool,
    /// Explicit group collapse overrides (`"Snoozed"` defaults to collapsed when absent).
    pub group_collapsed_overrides: BTreeMap<String, bool>,
}

fn classify_group(entry: &InboxEntryDetail) -> &'static str {
    if entry.mark.snoozed_until.is_some() {
        return "Snoozed";
    }
    if entry.mark.pinned {
        return "Pinned";
    }
    let state = shown_agent_state(entry).unwrap_or("Idle");
    if state == "Needs you" || state == "Error" || entry.group.eq_ignore_ascii_case("Needs you") {
        return "Needs you";
    }
    if state == "Done" || entry.group.eq_ignore_ascii_case("Done") {
        return "Done";
    }
    if state == "In progress" || entry.group.eq_ignore_ascii_case("In progress") {
        return "In progress";
    }
    "Idle"
}

fn map_request(req: &InboxAgentRequestInfo) -> InboxAgentRequestSlice {
    InboxAgentRequestSlice {
        environment_id: req.environment_id.clone(),
        core_id: req.core_id.clone(),
        terminal_id: req.terminal_id.clone(),
        created_at: req.created_at,
        turn: req.turn,
        blocked_at: req.blocked_at,
    }
}

fn map_permission(perm: &InboxPermissionPromptInfo) -> InboxPermissionPromptSlice {
    InboxPermissionPromptSlice {
        question: perm.question.clone(),
        command: perm.command.clone(),
        options: perm
            .options
            .iter()
            .map(|opt| InboxPermissionOptionSlice {
                key: opt.key.clone(),
                text: opt.text.clone(),
            })
            .collect(),
        escape: perm.escape.clone(),
    }
}

/// Name of the state of an operation approval, as the UI slices carry it.
#[must_use]
pub fn operation_approval_state(state: OperationApprovalStateKind) -> &'static str {
    match state {
        OperationApprovalStateKind::Unspecified => "unspecified",
        OperationApprovalStateKind::Pending => "pending",
        OperationApprovalStateKind::Executing => "executing",
        OperationApprovalStateKind::Approved => "approved",
        OperationApprovalStateKind::Declined => "declined",
        OperationApprovalStateKind::Expired => "expired",
        OperationApprovalStateKind::Unavailable => "unavailable",
        OperationApprovalStateKind::OutcomeUnknown => "outcome_unknown",
    }
}

fn map_explainer(exp: &ExplainerOperationApprovalInfo) -> ExplainerOperationApprovalSlice {
    ExplainerOperationApprovalSlice {
        id: exp.id.clone(),
        version: exp.version,
        thumbnail: exp.thumbnail,
        workspace_name: exp.workspace_name.clone(),
        member_count: exp.member_count,
    }
}

fn map_approval(
    approval: &OperationApprovalInfo,
    computer_name: &str,
    computer_offline: bool,
) -> OperationApprovalSlice {
    OperationApprovalSlice {
        id: approval.id.clone(),
        origin: approval.origin.clone(),
        agent: approval.agent.clone(),
        environment_id: approval.environment_id.clone(),
        computer_name: computer_name.to_owned(),
        computer_offline,
        core_id: approval.core_id.clone(),
        terminal_id: approval.terminal_id.clone(),
        action: approval.action.clone(),
        target: approval.target.clone(),
        created_at: approval.created_at,
        expires_at: approval.expires_at,
        state: operation_approval_state(approval.state).to_owned(),
        decided_by: approval.decided_by.clone(),
        explainer: approval.explainer.as_ref().map(map_explainer),
    }
}

fn map_fallback(
    fb: &InboxFallbackTerminalInfo,
    computer_name: &str,
    computer_offline: bool,
) -> InboxFallbackSlice {
    InboxFallbackSlice {
        environment_id: fb.environment_id.clone(),
        computer_name: computer_name.to_owned(),
        computer_offline,
        core_id: fb.core_id.clone(),
        terminal_id: fb.terminal_id.clone(),
        title: fb.title.clone(),
    }
}

fn map_handoff(h: &InboxHandoffInfo) -> InboxHandoffSlice {
    InboxHandoffSlice {
        environment_id: h.environment_id.clone(),
        core_id: h.core_id.clone(),
        terminal_id: h.terminal_id.clone(),
        title: h.title.clone(),
        left_at: h.left_at,
        expires_at: h.expires_at,
    }
}

/// Inbox group of a Bot task (Decisions 0049 and 0067).
fn map_bot_inbox_group(raw: &str) -> &'static str {
    match raw.trim().to_ascii_lowercase().as_str() {
        "pinned" => "Pinned",
        "needs_you" | "needs you" | "attention" | "error" => "Needs you",
        "done" | "completed" => "Done",
        "in_progress" | "in progress" | "running" | "active" => "In progress",
        "snoozed" => "Snoozed",
        _ => "Idle",
    }
}

fn map_bot_inbox_state(status: &str, group: &str) -> &'static str {
    match status.trim().to_ascii_lowercase().as_str() {
        "error" | "failed" => "Error",
        "waiting_for_you" | "needs_you" | "attention" => "Needs you",
        "running" | "in_progress" | "active" => "In progress",
        "done" | "completed" => "Done",
        _ => match group {
            "Needs you" => "Needs you",
            "In progress" => "In progress",
            "Done" => "Done",
            _ => "Idle",
        },
    }
}

#[derive(Debug, Clone)]
struct PreparedEntry {
    parent: Option<InboxTarget>,
    group: &'static str,
    slice: InboxEntrySlice,
}

fn prepare_bot_task(source: &ComputerInboxSource<'_>, task: &BotInboxEntryInfo) -> PreparedEntry {
    let group = map_bot_inbox_group(&task.inbox_group);
    PreparedEntry {
        parent: None,
        group,
        slice: InboxEntrySlice {
            target: InboxTarget::BotTask(BotTaskTarget {
                environment_id: source.environment_id.to_owned(),
                bot_id: task.bot_id.clone(),
                task_id: task.task_id.clone(),
            }),
            bot_avatar: Some(BotAvatarSlice {
                seed: task.bot_avatar.seed,
                tone: task.bot_avatar.tone.clamp(1, 5),
            }),
            computer_name: source.computer_name.to_owned(),
            computer_offline: source.offline,
            space_name: task.bot_name.clone(),
            group: group.to_owned(),
            state: map_bot_inbox_state(&task.status, group).to_owned(),
            title: task.title.clone(),
            agent: String::new(),
            kind: String::new(),
            message: task.waiting_reason.clone(),
            progress: None,
            cwd: String::new(),
            parent_core_id: None,
            parent_terminal_id: None,
            depth: 0,
            unread: task.unread,
            muted: false,
            snoozed: group == "Snoozed",
            pinned: group == "Pinned",
            since: u64::try_from(task.since).unwrap_or(0),
            turn: 0,
            request: None,
            permission: None,
            loan: None,
        },
    }
}

/// The words are the ones that the card opens with.
const fn local_task_message(waits_for: LocalTaskWaitKind) -> &'static str {
    match waits_for {
        LocalTaskWaitKind::Review => "Review",
        LocalTaskWaitKind::Failure => "Failed",
        LocalTaskWaitKind::KeptWorktree => "Changes left",
        LocalTaskWaitKind::Question => "Question",
        LocalTaskWaitKind::Guardrail => "Guardrail",
    }
}

fn prepare_local_task(
    source: &ComputerInboxSource<'_>,
    task: &LocalTaskInboxEntryInfo,
) -> Option<PreparedEntry> {
    let bot = source.bots.iter().find(|bot| bot.id == task.bot_id)?;
    let environment_id = source.environment_id.to_owned();
    let (bot_id, task_id) = (task.bot_id.clone(), task.task_id.clone());
    let target = match task.waits_for {
        LocalTaskWaitKind::Review
        | LocalTaskWaitKind::Failure
        | LocalTaskWaitKind::KeptWorktree => InboxTarget::LocalTask(LocalTaskTarget {
            environment_id,
            bot_id,
            task_id,
        }),
        // What was said before is part of an answer to an agent, so the row opens the conversation.
        LocalTaskWaitKind::Question | LocalTaskWaitKind::Guardrail => {
            InboxTarget::BotTask(BotTaskTarget {
                environment_id,
                bot_id,
                task_id,
            })
        }
    };
    Some(PreparedEntry {
        parent: None,
        group: "Needs you",
        slice: InboxEntrySlice {
            target,
            bot_avatar: Some(BotAvatarSlice {
                seed: bot.avatar.seed,
                tone: bot.avatar.tone.clamp(1, 5),
            }),
            computer_name: source.computer_name.to_owned(),
            computer_offline: source.offline,
            space_name: bot.name.clone(),
            group: "Needs you".to_owned(),
            state: "Needs you".to_owned(),
            title: task.title.clone(),
            agent: String::new(),
            kind: String::new(),
            loan: None,
            message: Some(local_task_message(task.waits_for).to_owned()),
            progress: None,
            cwd: String::new(),
            parent_core_id: None,
            parent_terminal_id: None,
            depth: 0,
            unread: true,
            muted: false,
            snoozed: false,
            pinned: false,
            since: u64::try_from(task.since).unwrap_or(0),
            turn: 0,
            request: None,
            permission: None,
        },
    })
}

/// Whether an entry counts toward `Needs you`. Mute stops pushes only, so a muted entry counts.
fn is_waiting(entry: &InboxEntrySlice) -> bool {
    !entry.snoozed
        && !entry.computer_offline
        && matches!(entry.state.as_str(), "Needs you" | "Error")
}

fn compare_newest_first(a: &InboxEntrySlice, b: &InboxEntrySlice) -> Ordering {
    b.since.cmp(&a.since).then_with(|| a.target.cmp(&b.target))
}

fn sort_prepared(entries: &mut [PreparedEntry]) {
    entries.sort_by(|a, b| compare_newest_first(&a.slice, &b.slice));
}

fn push_with_children(
    entry: &PreparedEntry,
    depth: u32,
    children_map: &BTreeMap<InboxTarget, Vec<PreparedEntry>>,
    visited: &mut BTreeSet<InboxTarget>,
    out: &mut Vec<InboxEntrySlice>,
) {
    if !visited.insert(entry.slice.target.clone()) {
        return;
    }
    let mut row = entry.slice.clone();
    row.depth = depth;
    out.push(row);

    if let Some(children) = children_map.get(&entry.slice.target) {
        for child in children {
            push_with_children(child, depth + 1, children_map, visited, out);
        }
    }
}

/// Projects the unified multi-Computer [`SidebarInboxSlice`] from all in-scope Computers.
#[must_use]
pub fn project_unified_inbox(
    sources: &[ComputerInboxSource<'_>],
    options: &InboxProjectionOptions,
) -> SidebarInboxSlice {
    let mut all_prepared: Vec<PreparedEntry> = Vec::new();
    let mut fallback: Vec<InboxFallbackSlice> = Vec::new();
    let mut has_fallback = false;
    let mut approvals: Vec<OperationApprovalSlice> = Vec::new();
    let mut handoff: Option<InboxHandoffSlice> = None;

    for source in sources {
        if source.snapshot.has_fallback {
            has_fallback = true;
            for fb in &source.snapshot.fallback {
                fallback.push(map_fallback(fb, source.computer_name, source.offline));
            }
        }
        for approval in &source.snapshot.approvals {
            approvals.push(map_approval(approval, source.computer_name, source.offline));
        }
        if handoff.is_none()
            && let Some(h) = &source.snapshot.handoff
        {
            handoff = Some(map_handoff(h));
        }

        all_prepared.extend(
            source
                .bot_tasks
                .iter()
                .map(|task| prepare_bot_task(source, task)),
        );

        all_prepared.extend(
            source
                .local_tasks
                .iter()
                .filter_map(|task| prepare_local_task(source, task)),
        );

        for detail in &source.snapshot.entries {
            let env_id = if detail.environment_id.is_empty() {
                source.environment_id.to_owned()
            } else {
                detail.environment_id.clone()
            };
            let group = classify_group(detail);
            let state = shown_agent_state(detail).unwrap_or("Idle");
            let space_name = source
                .space_names_by_terminal
                .get(&(detail.core_id.clone(), detail.terminal_id.clone()))
                .cloned()
                .unwrap_or_default();
            let snoozed = detail.mark.snoozed_until.is_some();
            let pinned = detail.mark.pinned;
            let parent = detail.parent_terminal_id.as_ref().map(|parent_tid| {
                InboxTarget::Terminal(TerminalTarget {
                    environment_id: env_id.clone(),
                    core_id: detail
                        .parent_core_id
                        .clone()
                        .unwrap_or_else(|| detail.core_id.clone()),
                    terminal_id: parent_tid.clone(),
                })
            });
            let slice = InboxEntrySlice {
                target: InboxTarget::Terminal(TerminalTarget {
                    environment_id: env_id,
                    core_id: detail.core_id.clone(),
                    terminal_id: detail.terminal_id.clone(),
                }),
                bot_avatar: None,
                computer_name: source.computer_name.to_owned(),
                computer_offline: source.offline,
                space_name,
                group: group.to_owned(),
                state: state.to_owned(),
                title: detail.title.clone(),
                agent: detail.agent.clone(),
                kind: detail.kind.clone(),
                message: detail.message.clone(),
                progress: detail.progress,
                cwd: detail.cwd.clone(),
                parent_core_id: detail.parent_core_id.clone(),
                parent_terminal_id: detail.parent_terminal_id.clone(),
                depth: 0,
                unread: !detail.mark.read,
                muted: detail.mark.muted,
                snoozed,
                pinned,
                since: detail.since.or(detail.created_at).unwrap_or(0),
                turn: detail.turn,
                request: detail.request.as_ref().map(map_request),
                permission: detail.permission.as_ref().map(map_permission),
                loan: detail.loan.as_ref().map(|loan| InboxLoanSlice {
                    bot_id: loan.bot_id.clone(),
                    bot_name: loan.bot_name.clone(),
                    avatar: BotAvatarSlice {
                        seed: loan.avatar.seed,
                        tone: loan.avatar.tone.clamp(1, 5),
                    },
                    answering: loan.answering,
                }),
            };
            all_prepared.push(PreparedEntry {
                parent,
                group,
                slice,
            });
        }
    }

    // One row of `Needs you` each: an agent that asks and also has requests to approve is one.
    let asking: BTreeSet<(&str, &str, &str)> = all_prepared
        .iter()
        .filter(|entry| is_waiting(&entry.slice))
        .filter_map(|entry| match &entry.slice.target {
            InboxTarget::Terminal(terminal) => Some((
                terminal.environment_id.as_str(),
                terminal.core_id.as_str(),
                terminal.terminal_id.as_str(),
            )),
            InboxTarget::BotTask(_) | InboxTarget::LocalTask(_) => None,
        })
        .collect();
    let approving: BTreeSet<(&str, &str, &str)> = sources
        .iter()
        .flat_map(|source| &source.snapshot.approvals)
        .filter(|approval| approval.state == OperationApprovalStateKind::Pending)
        .map(|approval| {
            (
                approval.environment_id.as_str(),
                approval.core_id.as_str(),
                // A request from outside a terminal is a row of its own.
                if approval.terminal_id.is_empty() {
                    approval.id.as_str()
                } else {
                    approval.terminal_id.as_str()
                },
            )
        })
        .collect();
    let waiting_tasks = all_prepared
        .iter()
        .filter(|entry| entry.slice.target.as_terminal().is_none() && is_waiting(&entry.slice))
        .count();
    let needs_you_count =
        u32::try_from(asking.union(&approving).count() + waiting_tasks).unwrap_or(u32::MAX);

    // Build parent-child nesting lookup across known keys.
    let known: BTreeSet<InboxTarget> = all_prepared
        .iter()
        .map(|entry| entry.slice.target.clone())
        .collect();
    let mut children_map: BTreeMap<InboxTarget, Vec<PreparedEntry>> = BTreeMap::new();
    let mut top_level_by_group: BTreeMap<&'static str, Vec<PreparedEntry>> = BTreeMap::new();

    for entry in all_prepared {
        if let Some(parent) = &entry.parent
            && parent != &entry.slice.target
            && known.contains(parent)
        {
            children_map.entry(parent.clone()).or_default().push(entry);
            continue;
        }
        top_level_by_group
            .entry(entry.group)
            .or_default()
            .push(entry);
    }

    for children in children_map.values_mut() {
        sort_prepared(children);
    }

    let mut groups: Vec<InboxGroupSlice> = Vec::new();
    let mut flattened: Vec<InboxEntrySlice> = Vec::new();
    let mut visited: BTreeSet<InboxTarget> = BTreeSet::new();

    for group_label in INBOX_GROUP_ORDER {
        let Some(mut top_level) = top_level_by_group.remove(group_label) else {
            continue;
        };
        if top_level.is_empty() {
            continue;
        }
        sort_prepared(&mut top_level);
        let default_collapsed = group_label == "Snoozed";
        let collapsed = options
            .group_collapsed_overrides
            .get(group_label)
            .copied()
            .unwrap_or(default_collapsed);

        groups.push(InboxGroupSlice {
            label: group_label.to_owned(),
            count: u32::try_from(top_level.len()).unwrap_or(u32::MAX),
            collapsed,
        });

        for entry in &top_level {
            push_with_children(entry, 0, &children_map, &mut visited, &mut flattened);
        }
    }

    // Deterministic approval ordering (most recent first, then by id).
    approvals.sort_by(|a, b| {
        b.created_at
            .cmp(&a.created_at)
            .then_with(|| a.id.cmp(&b.id))
    });

    SidebarInboxSlice {
        problem: None,
        connected: options.connected,
        inbox_collapsed: options.inbox_collapsed,
        needs_you_count,
        has_fallback,
        fallback,
        groups,
        entries: flattened,
        approvals,
        handoff,
    }
}
