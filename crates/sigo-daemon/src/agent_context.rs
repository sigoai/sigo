//! Fail-closed native caller attribution into Agent context (ADR-0063, ADR-0072).
//!
//! Never trusts environment variables alone: walks the kernel process ancestry from the Unix
//! socket peer credentials, reads fresh local `herdr-core` pane facts, re-verifies every process
//! in the chain after querying core to defeat TOCTOU PID reuse, and classifies the caller as
//! `Ordinary`, `Agent(CallerPane)`, or `Unknown` (fail closed).

use std::time::Duration;

use herdr_client::types::{TerminalListParams, TerminalState};

use crate::agents::inbox::TerminalReference;
use crate::peer::{PeerCredentials, PeerOrigin, ProcessIdentity, read_process_identity};
use crate::streams::TerminalStreamManager;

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
    pub agent: Option<String>,
    pub created_at: Option<u64>,
}

/// Classification of a local Unix socket caller.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AgentContext {
    /// Confirmed ordinary local process (outside any reported coding-agent pane).
    Ordinary,
    /// Confirmed process running inside a reported coding-agent pane in local `herdr-core`.
    Agent(CallerPane),
    /// Attribution failed or was ambiguous; protected writes MUST fail closed.
    Unknown,
}

#[cfg(unix)]
fn current_euid() -> u32 {
    // SAFETY: `geteuid` has no preconditions and always succeeds.
    unsafe { libc::geteuid() }
}

/// Walks the process ancestry from `caller` up to init (`ppid <= 1`), guarding against UID
/// transitions, PID reuse (`parent.started > current.started`), cycles, and depth >= 48.
pub fn walk_ancestry(
    caller: &PeerCredentials,
    read: &impl Fn(u32) -> Option<ProcessIdentity>,
) -> Option<Vec<ProcessIdentity>> {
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
            return Some(result);
        }
        let parent = read(current.parent)?;
        if parent.started > current.started {
            return None;
        }
        // A UID transition is not an attributable continuation of this local user's lineage.
        if parent.uid != current.uid {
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
    if matching.len() != 1 {
        return AgentContext::Unknown;
    }
    let pane = matching[0];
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
    let fg_pid = foreground_identity as u32;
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
    streams: &TerminalStreamManager,
    environment_id: &str,
) -> Result<Vec<CallerPane>, &'static str> {
    let cores = streams.live_core_sessions().await;
    if cores.is_empty() {
        return Err("No local core is available.");
    }
    let mut panes = Vec::new();
    for (core_id, _socket_path, session) in cores {
        let list = session
            .terminal_list(TerminalListParams {
                all: Some(true),
                labels: None,
            })
            .await
            .map_err(|_| "Local core directory read failed.")?;

        for term in list.terminals {
            // Exclude remote Machine targets; their PIDs belong to another host.
            if term.address.contains('/') {
                continue;
            }
            if term.state != TerminalState::Live {
                continue;
            }
            let root_pid = term.pid.filter(|&p| p > 0);
            if term.reported && root_pid.is_none() {
                return Err("Local core is missing a reported pane process.");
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
            panes.push(CallerPane {
                terminal: TerminalReference {
                    environment_id: environment_id.to_owned(),
                    core_id: core_id.clone(),
                    address: term.address,
                },
                root_pid,
                foreground_pid,
                reported: term.reported,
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
    streams: &TerminalStreamManager,
    environment_id: &str,
) -> AgentContext {
    #[cfg(not(unix))]
    {
        let _ = (caller, streams, environment_id);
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
        let Some(processes) = walk_ancestry(caller, &read_process_identity) else {
            return AgentContext::Unknown;
        };
        let Ok(Ok(panes)) = tokio::time::timeout(
            CORE_CALLER_QUERY_TIMEOUT,
            read_caller_panes(streams, environment_id),
        )
        .await
        else {
            return AgentContext::Unknown;
        };
        // Secondary TOCTOU check: every process in the ancestry must still have identical identity.
        if !processes
            .iter()
            .all(|entry| same_process(entry, read_process_identity(entry.pid).as_ref()))
        {
            return AgentContext::Unknown;
        }
        classify_lineage(&processes, &panes, &read_process_identity)
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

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
            started_at_ms: (started / 1_000) as i64,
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
            terminal: TerminalReference {
                environment_id: "env-1".to_owned(),
                core_id: "core-1".to_owned(),
                address: "t1".to_owned(),
            },
            root_pid,
            foreground_pid,
            reported,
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
}
