//! Desktop handoff state tracker (ADR-0007, ADR-0014, SIGO-79, SIGO-862).
//!
//! Tracks the last focused terminal and computer away/return presence reported by the Local owner
//! (Desktop). When focus stays on a terminal for at least `HANDOFF_DWELL_MS` and the computer
//! subsequently locks or goes idle (`away = true`), resolves the terminal title once and attaches
//! a transient `InboxHandoff` entry to the Inbox snapshot for `HANDOFF_TTL_MS`. The entry clears
//! on expiry (exact `sleep_until`, zero idle polling), on return (`away = false`), or when a
//! Trusted device opens that terminal.

use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use herdr_client::types::{TerminalListParams, TerminalState};
use tokio::sync::watch;

use crate::agents::inbox::{InboxHandoff, TerminalReference};
use crate::agents::projection::AgentProjectionManager;
use crate::streams::TerminalStreamManager;

/// Minimum focus dwell duration before leaving produces a handoff entry (30 s).
pub const HANDOFF_DWELL_MS: u64 = 30_000;

/// How long a handoff entry remains visible in mobile Inbox after leaving (2 h).
pub const HANDOFF_TTL_MS: u64 = 2 * 60 * 60 * 1000;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HandoffTarget {
    pub core_id: String,
    pub address: String,
}

#[derive(Debug, Clone)]
struct FocusState {
    target: HandoffTarget,
    since: u64,
}

struct HandoffInnerState {
    focus: Option<FocusState>,
    away_since: Option<u64>,
    /// Most recent away state reported by Desktop (`None` on CLI host -> treated as away).
    desktop_away: Option<bool>,
    handoff: Option<InboxHandoff>,
    pending_target: Option<HandoffTarget>,
    pending_task: Option<tokio::task::JoinHandle<()>>,
    expiry_task: Option<tokio::task::JoinHandle<()>>,
}

struct DesktopHandoffInner {
    environment_id: String,
    dwell_ms: u64,
    ttl_ms: u64,
    agents: Option<AgentProjectionManager>,
    streams: Option<TerminalStreamManager>,
    state: Mutex<HandoffInnerState>,
    version_tx: watch::Sender<u64>,
}

fn system_now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis().min(u128::from(u64::MAX)) as u64)
        .unwrap_or(0)
}

/// Transient Desktop handoff tracker shared across `InboxService`, `NotificationsManager`, and
/// `TerminalStreamManager`.
#[derive(Clone)]
pub struct DesktopHandoffTracker {
    inner: Arc<DesktopHandoffInner>,
}

impl DesktopHandoffTracker {
    pub fn new(
        environment_id: String,
        agents: AgentProjectionManager,
        streams: TerminalStreamManager,
    ) -> Self {
        Self::with_timings(
            environment_id,
            Some(agents),
            Some(streams),
            HANDOFF_DWELL_MS,
            HANDOFF_TTL_MS,
        )
    }

    /// Creates a lightweight standalone tracker for unit tests without live core wiring.
    pub fn standalone(environment_id: String, dwell_ms: u64, ttl_ms: u64) -> Self {
        Self::with_timings(environment_id, None, None, dwell_ms, ttl_ms)
    }

    fn with_timings(
        environment_id: String,
        agents: Option<AgentProjectionManager>,
        streams: Option<TerminalStreamManager>,
        dwell_ms: u64,
        ttl_ms: u64,
    ) -> Self {
        let (version_tx, _) = watch::channel(0u64);
        Self {
            inner: Arc::new(DesktopHandoffInner {
                environment_id,
                dwell_ms,
                ttl_ms,
                agents,
                streams,
                state: Mutex::new(HandoffInnerState {
                    focus: None,
                    away_since: None,
                    desktop_away: None,
                    handoff: None,
                    pending_target: None,
                    pending_task: None,
                    expiry_task: None,
                }),
                version_tx,
            }),
        }
    }

    /// Subscribes to monotonic handoff/presence change ticks (zero polling).
    pub fn subscribe(&self) -> watch::Receiver<u64> {
        self.inner.version_tx.subscribe()
    }

    /// Current handoff entry, if active and unexpired.
    pub fn current(&self) -> Option<InboxHandoff> {
        let guard = self.inner.state.lock().expect("handoff lock");
        guard.handoff.clone()
    }

    /// True when no one is actively using the computer: Desktop reported `away = true` OR Desktop
    /// never reported presence (CLI host). Matches TS `isDesktopAway() !== false`.
    pub fn is_away(&self) -> bool {
        let guard = self.inner.state.lock().expect("handoff lock");
        guard.desktop_away != Some(false)
    }

    /// Reports the last focused terminal (`None` when unfocused) and focus start timestamp (ms).
    /// Does not modify an existing handoff entry.
    pub fn focus(&self, target: Option<HandoffTarget>, since: u64) {
        let mut guard = self.inner.state.lock().expect("handoff lock");
        guard.focus = target.map(|t| FocusState { target: t, since });
    }

    /// Reports computer lock/idle (`away = true`) or user return (`away = false`) at `at` (ms).
    pub fn presence(&self, away: bool, at: u64) {
        let mut guard = self.inner.state.lock().expect("handoff lock");
        let prev_desktop_away = guard.desktop_away;
        guard.desktop_away = Some(away);
        let away_changed = prev_desktop_away != Some(away);

        if !away {
            guard.away_since = None;
            Self::cancel_pending_locked(&mut guard);
            let cleared = Self::set_handoff_locked(&mut guard, None, &self.inner);
            drop(guard);
            if cleared || away_changed {
                self.notify();
            }
            return;
        }

        if guard.away_since.is_some() {
            drop(guard);
            if away_changed {
                self.notify();
            }
            return;
        }
        guard.away_since = Some(at);

        let Some(focus) = guard.focus.clone() else {
            drop(guard);
            if away_changed {
                self.notify();
            }
            return;
        };
        if at < focus.since || at - focus.since < self.inner.dwell_ms {
            drop(guard);
            if away_changed {
                self.notify();
            }
            return;
        }
        let expires_at = at.saturating_add(self.inner.ttl_ms);
        if expires_at <= system_now_ms() {
            drop(guard);
            if away_changed {
                self.notify();
            }
            return;
        }

        Self::cancel_pending_locked(&mut guard);
        let target = focus.target;
        guard.pending_target = Some(target.clone());

        let tracker = self.clone();
        let target_clone = target;
        let task = tokio::spawn(async move {
            let title = tracker.resolve_title(&target_clone).await;
            let mut guard = tracker.inner.state.lock().expect("handoff lock");
            if guard.pending_target.as_ref() != Some(&target_clone) || guard.away_since != Some(at)
            {
                return;
            }
            guard.pending_target = None;
            guard.pending_task = None;
            let Some(title) = title else {
                return;
            };
            let env_id = tracker.inner.agents.as_ref().map_or_else(
                || tracker.inner.environment_id.clone(),
                |a| a.local_environment_id(),
            );
            let entry = InboxHandoff {
                reference: TerminalReference {
                    environment_id: env_id,
                    core_id: target_clone.core_id,
                    address: target_clone.address,
                },
                title,
                left_at: at,
                expires_at,
            };
            let changed = Self::set_handoff_locked(&mut guard, Some(entry), &tracker.inner);
            drop(guard);
            if changed {
                tracker.notify();
            }
        });
        guard.pending_task = Some(task);
        drop(guard);
        if away_changed {
            self.notify();
        }
    }

    /// Called when a Trusted device opens/observes `(core_id, address)`. Clears any matching
    /// handoff entry or pending lookup. Local owner opening the terminal does NOT call this.
    pub fn opened(&self, core_id: &str, address: &str) {
        let mut guard = self.inner.state.lock().expect("handoff lock");
        if guard
            .pending_target
            .as_ref()
            .is_some_and(|t| t.core_id == core_id && t.address == address)
        {
            Self::cancel_pending_locked(&mut guard);
        }
        let changed = if guard
            .handoff
            .as_ref()
            .is_some_and(|h| h.reference.core_id == core_id && h.reference.address == address)
        {
            Self::set_handoff_locked(&mut guard, None, &self.inner)
        } else {
            false
        };
        drop(guard);
        if changed {
            self.notify();
        }
    }

    /// Cancels background lookup and expiry timers on daemon shutdown.
    pub fn close(&self) {
        let mut guard = self.inner.state.lock().expect("handoff lock");
        Self::cancel_pending_locked(&mut guard);
        if let Some(handle) = guard.expiry_task.take() {
            handle.abort();
        }
    }

    async fn resolve_title(&self, target: &HandoffTarget) -> Option<String> {
        if let Some(ref agents) = self.inner.agents
            && let Some(projected) = agents.current()
            && let Some(entry) = projected.inbox.entries.iter().find(|e| {
                e.reference.core_id == target.core_id && e.reference.address == target.address
            })
        {
            return Some(entry.title.clone());
        }
        let streams = self.inner.streams.as_ref()?;
        let cores = streams.list_core_sessions().await;
        let (_, _, session) = cores.into_iter().find(|(id, _, _)| id == &target.core_id)?;
        let list = session
            .terminal_list(TerminalListParams {
                all: Some(false),
                ..Default::default()
            })
            .await
            .ok()?;
        let term = list
            .terminals
            .into_iter()
            .find(|t| t.address == target.address && t.state == TerminalState::Live)?;
        let title = term.name.filter(|s| !s.is_empty()).unwrap_or({
            if !term.title.is_empty() {
                term.title
            } else {
                term.address
            }
        });
        Some(title)
    }

    fn cancel_pending_locked(guard: &mut HandoffInnerState) {
        guard.pending_target = None;
        if let Some(handle) = guard.pending_task.take() {
            handle.abort();
        }
    }

    fn set_handoff_locked(
        guard: &mut HandoffInnerState,
        next: Option<InboxHandoff>,
        inner: &Arc<DesktopHandoffInner>,
    ) -> bool {
        if let Some(handle) = guard.expiry_task.take() {
            handle.abort();
        }
        if guard.handoff == next {
            return false;
        }
        guard.handoff = next.clone();
        if let Some(entry) = next {
            let wait_ms = entry.expires_at.saturating_sub(system_now_ms());
            let tracker = DesktopHandoffTracker {
                inner: Arc::clone(inner),
            };
            let expected_left_at = entry.left_at;
            let expected_expires_at = entry.expires_at;
            guard.expiry_task = Some(tokio::spawn(async move {
                let deadline = tokio::time::Instant::now() + Duration::from_millis(wait_ms.max(1));
                tokio::time::sleep_until(deadline).await;
                let mut g = tracker.inner.state.lock().expect("handoff lock");
                let matches = g.handoff.as_ref().is_some_and(|h| {
                    h.left_at == expected_left_at && h.expires_at == expected_expires_at
                });
                if matches {
                    g.handoff = None;
                    g.expiry_task = None;
                    drop(g);
                    tracker.notify();
                }
            }));
        }
        true
    }

    fn notify(&self) {
        let next = self.inner.version_tx.borrow().wrapping_add(1);
        let _ = self.inner.version_tx.send(next);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn brief_glance_does_not_create_handoff_and_away_flag_tracks_desktop_presence() {
        let tracker = DesktopHandoffTracker::standalone("env-1".to_owned(), 30_000, 60_000);
        // Never reported (CLI host) -> treated as away
        assert!(tracker.is_away());

        let now = system_now_ms();
        tracker.presence(false, now);
        assert!(!tracker.is_away());

        tracker.focus(
            Some(HandoffTarget {
                core_id: "c1".to_owned(),
                address: "t1".to_owned(),
            }),
            now,
        );
        // Only 5s dwell (< 30s)
        tracker.presence(true, now + 5_000);
        assert!(tracker.is_away());
        tokio::time::sleep(Duration::from_millis(20)).await;
        assert!(tracker.current().is_none());

        tracker.presence(false, now + 6_000);
        assert!(!tracker.is_away());
    }
}
