//! Fail-closed native caller attribution into Agent context (ADR-0063, ADR-0072).
//!
//! Never trusts environment variables alone: walks the kernel process ancestry from the Unix
//! socket peer credentials, reads fresh local `herdr-core` pane facts, re-verifies every process
//! in the chain after querying core to defeat TOCTOU PID reuse, and classifies the caller as
//! `Ordinary`, `Agent(CallerPane)`, `Bot`, `NoCore`, or `Unknown` (fail closed).

use sigo_types::id::EnvironmentId;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::time::Duration;

use herdr_client::labels::{SIGO_BOT_ATTEMPT_LABEL, SIGO_BOT_EARLIER_ATTEMPT_LABEL};
use herdr_client::types::{TerminalListParams, TerminalState};
use sigo_platform::process::{ProcessIdentity, inspect_process};
use sigo_types::peer::{PeerCredentials, PeerOrigin};

use crate::inbox::{BOT_OWNED_TERMINAL_LABEL, TerminalReference};
use crate::ports::TerminalCorePort;

const MAX_ANCESTRY_DEPTH: usize = 48;
const MAX_ROOT_START_SKEW_MS: i64 = 10_000;
const CORE_CALLER_QUERY_TIMEOUT: Duration = Duration::from_millis(1_500);

/// Local `herdr-core` live pane metadata used for fail-closed caller attribution.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CallerPane {
    pub terminal: TerminalReference,
    pub root_pid: u32,
    pub foreground_pid: Option<u32>,
    pub reported: bool,
    pub bot_owned: bool,
    pub parent_address: Option<String>,
    pub agent: Option<String>,
    pub created_at: Option<u64>,
}

/// Classification of a local Unix socket caller.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AgentContext {
    /// Confirmed ordinary local process (outside any reported coding-agent or Bot pane).
    Ordinary,
    /// Confirmed process running inside a reported coding-agent pane in local `herdr-core`.
    Agent(CallerPane),
    /// Confirmed process running inside a Bot-owned terminal (`sigo.bot`) or its descendants.
    Bot,
    /// No local core runs, so there is no terminal of an agent or a Bot that the caller could be in.
    /// Only calls that need no core take this for a person; the others fail closed as for `Unknown`.
    NoCore,
    /// Attribution failed or was ambiguous; protected writes MUST fail closed.
    Unknown,
}

#[cfg(unix)]
fn current_euid() -> u32 {
    sigo_platform::host::effective_user_id()
}

/// The processes of this user that `caller` descends from, itself first.
struct Lineage {
    processes: Vec<ProcessIdentity>,
    /// The parent above them that belongs to another user, as `login` does under Terminal.app. `None`
    /// when they go up to init.
    ends_at: Option<u32>,
}

/// Walks the process ancestry from `caller` up to init (`ppid <= 1`), guarding against UID
/// transitions, PID reuse (`parent.started > current.started`), cycles, and depth >= 48.
pub fn walk_ancestry(
    caller: &PeerCredentials,
    read: &impl Fn(u32) -> Option<ProcessIdentity>,
) -> Option<Vec<ProcessIdentity>> {
    lineage(caller, read)
        .filter(|lineage| lineage.ends_at.is_none())
        .map(|lineage| lineage.processes)
}

fn lineage(
    caller: &PeerCredentials,
    read: &impl Fn(u32) -> Option<ProcessIdentity>,
) -> Option<Lineage> {
    if caller.origin != PeerOrigin::UnixSocket || caller.pid == 0 || caller.start_time_us == 0 {
        return None;
    }
    let first = read(caller.pid)?;
    if first.uid != caller.uid || first.start_time_us != caller.start_time_us {
        return None;
    }
    let mut result = vec![first.clone()];
    let mut current = first;
    while result.len() < MAX_ANCESTRY_DEPTH {
        if current.parent <= 1 {
            return Some(Lineage {
                processes: result,
                ends_at: None,
            });
        }
        // A UID transition is not an attributable continuation of this local user's lineage. The
        // system may not show the process of another user at all.
        let Some(parent) = read(current.parent).filter(|parent| parent.uid == current.uid) else {
            return Some(Lineage {
                processes: result,
                ends_at: Some(current.parent),
            });
        };
        if parent.started > current.started {
            return None;
        }
        if result.iter().any(|entry| entry.pid == parent.pid) {
            return None;
        }
        result.push(parent.clone());
        current = parent;
    }
    None
}

fn same_process(expected: &ProcessIdentity, current: Option<&ProcessIdentity>) -> bool {
    let Some(current) = current else {
        return false;
    };
    current.uid == expected.uid
        && current.parent == expected.parent
        && current.group == expected.group
        && current.foreground_group == expected.foreground_group
        && current.started == expected.started
}

fn has_bot_label(labels: &BTreeMap<String, String>) -> bool {
    labels.contains_key(BOT_OWNED_TERMINAL_LABEL)
        || labels.contains_key(SIGO_BOT_ATTEMPT_LABEL)
        || labels.contains_key(SIGO_BOT_EARLIER_ATTEMPT_LABEL)
}

/// Terminal labels and parent address, keyed by terminal address.
pub(crate) type TerminalAncestry<'a, S = std::hash::RandomState> =
    HashMap<&'a str, (&'a BTreeMap<String, String>, Option<&'a str>), S>;

pub fn is_bot_owned_terminal<S: std::hash::BuildHasher>(
    address: &str,
    by_address: &TerminalAncestry<'_, S>,
) -> bool {
    let mut visited = HashSet::new();
    let mut current = Some(address);
    while let Some(addr) = current {
        if visited.len() >= MAX_ANCESTRY_DEPTH || !visited.insert(addr) {
            return false;
        }
        let Some(&(labels, parent)) = by_address.get(addr) else {
            return false;
        };
        if has_bot_label(labels) {
            return true;
        }
        current = parent;
    }
    false
}

fn pane_is_bot_owned(pane: &CallerPane, panes: &[CallerPane]) -> bool {
    if pane.bot_owned {
        return true;
    }
    let mut visited = HashSet::new();
    visited.insert(pane.terminal.address.as_str());
    let mut current = pane.parent_address.as_deref();
    while let Some(parent_addr) = current {
        if visited.len() >= MAX_ANCESTRY_DEPTH || !visited.insert(parent_addr) {
            return false;
        }
        let Some(parent) = panes.iter().find(|candidate| {
            candidate.terminal.environment_id == pane.terminal.environment_id
                && candidate.terminal.core_id == pane.terminal.core_id
                && candidate.terminal.address.as_str() == parent_addr
        }) else {
            return false;
        };
        if parent.bot_owned {
            return true;
        }
        current = parent.parent_address.as_deref();
    }
    false
}

/// Classifies an already-verified process ancestry against fresh local `herdr-core` panes.
pub fn classify_lineage(
    processes: &[ProcessIdentity],
    panes: &[CallerPane],
    read: &impl Fn(u32) -> Option<ProcessIdentity>,
) -> AgentContext {
    let matching: Vec<&CallerPane> = panes
        .iter()
        .filter(|pane| processes.iter().any(|proc| proc.pid == pane.root_pid))
        .collect();
    if matching.is_empty() {
        return AgentContext::Ordinary;
    }
    // Fail closed for Bot-owned terminals (and their descendants) before considering Ordinary or Agent.
    if matching.iter().any(|pane| pane_is_bot_owned(pane, panes)) {
        return AgentContext::Bot;
    }
    let &[pane] = matching.as_slice() else {
        return AgentContext::Unknown;
    };
    if !pane.reported {
        return AgentContext::Ordinary;
    }
    let Some(created_at) = pane.created_at else {
        return AgentContext::Unknown;
    };
    let Some(root) = processes.iter().find(|proc| proc.pid == pane.root_pid) else {
        return AgentContext::Unknown;
    };
    let Ok(created_at_i64) = i64::try_from(created_at) else {
        return AgentContext::Unknown;
    };
    if (root.started_at_ms - created_at_i64).abs() > MAX_ROOT_START_SKEW_MS {
        return AgentContext::Unknown;
    }
    // Core may report an agent before populating foreground.pid. The live tty's foreground
    // group is a kernel-observed fallback, scoped to the same confirmed Core root.
    let foreground_identity = pane
        .foreground_pid
        .and_then(|p| i32::try_from(p).ok())
        .unwrap_or(root.foreground_group);
    if foreground_identity <= 0 {
        return AgentContext::Unknown;
    }
    let Ok(fg_pid) = u32::try_from(foreground_identity) else {
        return AgentContext::Unknown;
    };
    let Some(foreground) = read(fg_pid) else {
        return AgentContext::Unknown;
    };
    if foreground.uid != root.uid || foreground.started < root.started {
        return AgentContext::Unknown;
    }
    let owns_foreground = processes.iter().any(|proc| proc.pid == fg_pid);
    // A pane with a reported agent and ambiguous foreground cannot certify an ordinary caller.
    if !owns_foreground {
        return AgentContext::Unknown;
    }
    AgentContext::Agent(pane.clone())
}

/// Reads fresh live pane facts from all local `herdr-core` instances (excluding Machine targets).
///
/// Fails closed (`Err`) if no local core is reachable, any core query fails, or any live reported
/// pane is missing its root PID.
pub async fn read_caller_panes(
    core: &dyn TerminalCorePort,
    environment_id: &EnvironmentId,
) -> Result<Vec<CallerPane>, &'static str> {
    let cores = core.live_core_sessions().await;
    if cores.is_empty() {
        return Err("No local core is available.");
    }
    let mut panes = Vec::new();
    for entry in cores {
        let core_id = entry.core_id;
        let session = entry.session;
        let list = session
            .terminal_list(TerminalListParams {
                all: Some(true),
                labels: None,
            })
            .await
            .map_err(|_| "Local core directory read failed.")?;

        let by_address: HashMap<&str, (&BTreeMap<String, String>, Option<&str>)> = list
            .terminals
            .iter()
            .filter(|term| !term.address.contains('/'))
            .map(|term| {
                let parent = term.parent.as_deref().filter(|p| !p.contains('/'));
                (term.address.as_str(), (&term.labels, parent))
            })
            .collect();

        for term in &list.terminals {
            // Exclude remote Machine targets; their PIDs belong to another host.
            if term.address.contains('/') {
                continue;
            }
            if term.state != TerminalState::Live {
                continue;
            }
            let bot_owned = is_bot_owned_terminal(&term.address, &by_address);
            let root_pid = term.pid.filter(|&p| p > 0);
            if (term.reported || bot_owned) && root_pid.is_none() {
                return Err("Local core is missing a reported or bot-owned pane process.");
            }
            let Some(root_pid) = root_pid else {
                continue;
            };
            let foreground_pid = term
                .foreground
                .as_ref()
                .and_then(|fg| u32::try_from(fg.pid).ok())
                .filter(|&p| p > 0);
            let agent = term
                .status
                .as_ref()
                .and_then(|s| s.app.as_deref())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToOwned::to_owned);
            let created_at = (term.created_ms > 0).then_some(term.created_ms);
            let parent_address = term
                .parent
                .as_deref()
                .filter(|p| !p.contains('/'))
                .map(ToOwned::to_owned);
            let Ok(address) = term.address.parse() else {
                continue;
            };
            let terminal = TerminalReference {
                environment_id: environment_id.clone(),
                core_id: core_id.clone(),
                address,
            };
            panes.push(CallerPane {
                terminal,
                root_pid,
                foreground_pid,
                reported: term.reported,
                bot_owned,
                parent_address,
                agent,
                created_at,
            });
        }
    }
    Ok(panes)
}

/// Classifies a native Unix socket caller using kernel peer credentials, full process ancestry,
/// fresh local `herdr-core` pane facts, and secondary post-query TOCTOU re-verification.
pub async fn classify_native_caller(
    caller: &PeerCredentials,
    core: &dyn TerminalCorePort,
    environment_id: &EnvironmentId,
) -> AgentContext {
    #[cfg(not(unix))]
    {
        let _ = (caller, core, environment_id);
        AgentContext::Unknown
    }

    #[cfg(unix)]
    {
        if !caller.is_local_owner
            || caller.origin != PeerOrigin::UnixSocket
            || caller.uid != current_euid()
        {
            return AgentContext::Unknown;
        }
        let Some(processes) = walk_ancestry(caller, &inspect_process) else {
            return AgentContext::Unknown;
        };
        let Ok(Ok(panes)) = tokio::time::timeout(
            CORE_CALLER_QUERY_TIMEOUT,
            read_caller_panes(core, environment_id),
        )
        .await
        else {
            let runs = tokio::time::timeout(CORE_CALLER_QUERY_TIMEOUT, core.is_core_running());
            return if runs.await.unwrap_or(true) {
                AgentContext::Unknown
            } else {
                AgentContext::NoCore
            };
        };
        // Secondary TOCTOU check: every process in the ancestry must still have identical identity.
        if !processes
            .iter()
            .all(|entry| same_process(entry, inspect_process(entry.pid).as_ref()))
        {
            return AgentContext::Unknown;
        }
        classify_lineage(&processes, &panes, &inspect_process)
    }
}

/// Whether a native Unix socket caller certainly runs in no terminal of a local `herdr-core`.
///
/// [`classify_native_caller`] says `Unknown` for every program under Terminal.app, whose `login`
/// belongs to root. That such a caller is in no terminal can still be told.
pub async fn runs_outside_of_terminals(
    caller: &PeerCredentials,
    core: &dyn TerminalCorePort,
    environment_id: &EnvironmentId,
) -> bool {
    #[cfg(not(unix))]
    {
        let _ = (caller, core, environment_id);
        false
    }

    #[cfg(unix)]
    {
        if !caller.is_local_owner || caller.uid != current_euid() {
            return false;
        }
        let Some(lineage) = lineage(caller, &inspect_process) else {
            return false;
        };
        let panes = tokio::time::timeout(
            CORE_CALLER_QUERY_TIMEOUT,
            read_caller_panes(core, environment_id),
        );
        let Ok(Ok(panes)) = panes.await else {
            let runs = tokio::time::timeout(CORE_CALLER_QUERY_TIMEOUT, core.is_core_running());
            return !runs.await.unwrap_or(true);
        };
        lineage
            .processes
            .iter()
            .all(|entry| same_process(entry, inspect_process(entry.pid).as_ref()))
            && is_in_no_pane(&lineage, &panes)
    }
}

fn is_in_no_pane(lineage: &Lineage, panes: &[CallerPane]) -> bool {
    !panes.iter().any(|pane| {
        lineage.ends_at == Some(pane.root_pid)
            || lineage.processes.iter().any(|it| it.pid == pane.root_pid)
    })
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use sigo_types::id::TerminalId;

    use super::*;

    fn proc_entry(pid: u32, parent: u32, uid: u32, started: u64, fg_group: i32) -> ProcessIdentity {
        ProcessIdentity {
            pid,
            parent,
            group: pid,
            foreground_group: fg_group,
            uid,
            started,
            start_time_us: started,
            started_at_ms: i64::try_from(started / 1_000).unwrap(),
        }
    }

    fn caller_for(proc: &ProcessIdentity) -> PeerCredentials {
        PeerCredentials {
            uid: proc.uid,
            pid: proc.pid,
            start_time_us: proc.start_time_us,
            is_local_owner: true,
            origin: PeerOrigin::UnixSocket,
        }
    }

    fn sample_pane(
        root_pid: u32,
        foreground_pid: Option<u32>,
        reported: bool,
        created_at: Option<u64>,
    ) -> CallerPane {
        CallerPane {
            terminal: TerminalReference::try_new(
                "env-1".to_owned(),
                "core-1".to_owned(),
                "t1".to_owned(),
            )
            .unwrap(),
            root_pid,
            foreground_pid,
            reported,
            bot_owned: false,
            parent_address: None,
            agent: Some("claude-code".to_owned()),
            created_at,
        }
    }

    #[test]
    fn walk_ancestry_succeeds_and_rejects_uid_jump_pid_reuse_cycle_and_depth() {
        let mut table = HashMap::new();
        let root = proc_entry(10, 1, 501, 1_700_000_000_000_000, 20);
        let agent = proc_entry(20, 10, 501, 1_700_000_001_000_000, 20);
        let cli = proc_entry(30, 20, 501, 1_700_000_002_000_000, 20);
        table.insert(10, root);
        table.insert(20, agent);
        table.insert(30, cli.clone());

        let chain =
            walk_ancestry(&caller_for(&cli), &|pid| table.get(&pid).cloned()).expect("valid chain");
        assert_eq!(
            chain.iter().map(|p| p.pid).collect::<Vec<_>>(),
            vec![30, 20, 10]
        );

        // UID jump fails closed.
        let mut uid_jump = table.clone();
        uid_jump.get_mut(&10).unwrap().uid = 0;
        assert!(walk_ancestry(&caller_for(&cli), &|pid| uid_jump.get(&pid).cloned()).is_none());

        // What is below the other user is known, and that a pane there would hold the caller.
        let below = lineage(&caller_for(&cli), &|pid| uid_jump.get(&pid).cloned()).unwrap();
        assert_eq!(below.ends_at, Some(10));
        assert!(is_in_no_pane(&below, &[sample_pane(99, None, true, None)]));
        assert!(!is_in_no_pane(&below, &[sample_pane(10, None, true, None)]));
        assert!(!is_in_no_pane(&below, &[sample_pane(20, None, true, None)]));

        // Parent newer than child (PID reuse) fails closed.
        let mut newer_parent = table.clone();
        newer_parent.get_mut(&20).unwrap().started = 1_700_000_009_000_000;
        assert!(walk_ancestry(&caller_for(&cli), &|pid| newer_parent.get(&pid).cloned()).is_none());

        // Cycle fails closed.
        let mut cycle = table.clone();
        cycle.get_mut(&10).unwrap().parent = 30;
        assert!(walk_ancestry(&caller_for(&cli), &|pid| cycle.get(&pid).cloned()).is_none());

        // Depth >= 48 fails closed.
        let mut deep = HashMap::new();
        for i in 2..=55u32 {
            let parent = if i == 2 { 1 } else { i - 1 };
            deep.insert(
                i,
                proc_entry(i, parent, 501, 1_700_000_000_000_000 + u64::from(i), 55),
            );
        }
        let deep_caller = caller_for(deep.get(&55).unwrap());
        assert!(walk_ancestry(&deep_caller, &|pid| deep.get(&pid).cloned()).is_none());
    }

    #[test]
    fn classify_lineage_distinguishes_ordinary_agent_and_fail_closed_unknown() {
        let mut table = HashMap::new();
        let root = proc_entry(100, 1, 501, 1_700_000_000_000_000, 200);
        let agent = proc_entry(200, 100, 501, 1_700_000_001_000_000, 200);
        let cli = proc_entry(300, 200, 501, 1_700_000_002_000_000, 200);
        let other_fg = proc_entry(250, 100, 501, 1_700_000_001_500_000, 250);
        table.insert(100, root.clone());
        table.insert(200, agent.clone());
        table.insert(300, cli.clone());
        table.insert(250, other_fg);
        let chain = vec![cli, agent, root];
        let read = |pid: u32| table.get(&pid).cloned();

        // Outside any core pane -> Ordinary.
        assert_eq!(classify_lineage(&chain, &[], &read), AgentContext::Ordinary);

        // Inside unreported shell pane -> Ordinary.
        let shell_pane = sample_pane(100, Some(200), false, Some(1_700_000_000_000));
        assert_eq!(
            classify_lineage(&chain, &[shell_pane], &read),
            AgentContext::Ordinary
        );

        // Inside reported agent pane with matching foreground_pid -> Agent.
        let agent_pane = sample_pane(100, Some(200), true, Some(1_700_000_000_500));
        assert_eq!(
            classify_lineage(&chain, std::slice::from_ref(&agent_pane), &read),
            AgentContext::Agent(agent_pane.clone())
        );

        // Fallback to kernel tty foreground_group when foreground_pid is absent -> Agent.
        let fallback_pane = sample_pane(100, None, true, Some(1_700_000_000_500));
        assert_eq!(
            classify_lineage(&chain, std::slice::from_ref(&fallback_pane), &read),
            AgentContext::Agent(fallback_pane)
        );

        // Ambiguous foreground (not in caller lineage) -> Unknown (fail closed).
        let ambiguous_fg = sample_pane(100, Some(250), true, Some(1_700_000_000_500));
        assert_eq!(
            classify_lineage(&chain, &[ambiguous_fg], &read),
            AgentContext::Unknown
        );

        // Creation time skew > 10s -> Unknown (fail closed).
        let skewed = sample_pane(100, Some(200), true, Some(1_700_000_020_000));
        assert_eq!(
            classify_lineage(&chain, &[skewed], &read),
            AgentContext::Unknown
        );

        // Multiple matching panes -> Unknown (fail closed).
        let dup = sample_pane(200, Some(200), true, Some(1_700_000_001_000));
        assert_eq!(
            classify_lineage(&chain, &[agent_pane, dup], &read),
            AgentContext::Unknown
        );
    }

    #[test]
    fn classify_lineage_denies_bot_owned_panes_and_descendants_regardless_of_reported_state() {
        let mut table = HashMap::new();
        let root = proc_entry(100, 1, 501, 1_700_000_000_000_000, 200);
        let agent = proc_entry(200, 100, 501, 1_700_000_001_000_000, 200);
        let cli = proc_entry(300, 200, 501, 1_700_000_002_000_000, 200);
        table.insert(100, root.clone());
        table.insert(200, agent.clone());
        table.insert(300, cli.clone());
        let chain = vec![cli, agent, root];
        let read = |pid: u32| table.get(&pid).cloned();

        // Unreported Bot terminal -> Bot (never Ordinary).
        let mut unreported_bot = sample_pane(100, Some(200), false, Some(1_700_000_000_500));
        unreported_bot.bot_owned = true;
        assert_eq!(
            classify_lineage(&chain, &[unreported_bot], &read),
            AgentContext::Bot
        );

        // Reported Bot terminal -> Bot (never native Agent).
        let mut reported_bot = sample_pane(100, Some(200), true, Some(1_700_000_000_500));
        reported_bot.bot_owned = true;
        assert_eq!(
            classify_lineage(&chain, &[reported_bot], &read),
            AgentContext::Bot
        );

        // Child terminal whose herdr-core parent is Bot-owned -> Bot even when unlabeled and unreported.
        let mut bot_parent = sample_pane(999, None, false, Some(1_700_000_000_000));
        bot_parent.terminal.address = TerminalId::try_from("t-bot".to_owned()).unwrap();
        bot_parent.bot_owned = true;
        let mut child_pane = sample_pane(100, Some(200), false, Some(1_700_000_000_500));
        child_pane.terminal.address = TerminalId::try_from("t-child".to_owned()).unwrap();
        child_pane.parent_address = Some("t-bot".to_owned());
        assert_eq!(
            classify_lineage(&chain, &[bot_parent, child_pane], &read),
            AgentContext::Bot
        );

        // Child process inside a nested pane whose OS ancestor is a Bot pane -> Bot.
        let mut os_bot_ancestor = sample_pane(100, None, false, Some(1_700_000_000_000));
        os_bot_ancestor.terminal.address = TerminalId::try_from("t-bot-os".to_owned()).unwrap();
        os_bot_ancestor.bot_owned = true;
        let mut nested_pane = sample_pane(200, Some(200), true, Some(1_700_000_001_000));
        nested_pane.terminal.address = TerminalId::try_from("t-nested".to_owned()).unwrap();
        assert_eq!(
            classify_lineage(&chain, &[os_bot_ancestor, nested_pane], &read),
            AgentContext::Bot
        );

        // Core label inheritance handles exited Bot parent -> live child terminal.
        let mut bot_labels = BTreeMap::new();
        bot_labels.insert(BOT_OWNED_TERMINAL_LABEL.to_owned(), "bot-123".to_owned());
        let empty_labels = BTreeMap::new();
        let mut by_address: HashMap<&str, (&BTreeMap<String, String>, Option<&str>)> =
            HashMap::new();
        by_address.insert("t-bot-exited", (&bot_labels, None));
        by_address.insert("t-live-child", (&empty_labels, Some("t-bot-exited")));
        by_address.insert("t-normal", (&empty_labels, None));
        assert!(is_bot_owned_terminal("t-bot-exited", &by_address));
        assert!(is_bot_owned_terminal("t-live-child", &by_address));
        assert!(!is_bot_owned_terminal("t-normal", &by_address));
        for label in ["sigo.bot_attempt", "sigo.bot_run"] {
            let attempt = BTreeMap::from([(label.to_owned(), "a1".to_owned())]);
            let alone = HashMap::from([("t-attempt", (&attempt, None))]);
            assert!(is_bot_owned_terminal("t-attempt", &alone), "{label}");
        }
    }
}
