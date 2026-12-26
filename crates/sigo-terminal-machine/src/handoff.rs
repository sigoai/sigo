//! Sans-IO Desktop Handoff dwell and screen-lock/away state machine (ADR-0007, ADR-0014, DP-051).
//!
//! Enforces canonical handoff semantics without performing I/O or reading system clocks:
//! - Brief glances (`dwell < HANDOFF_DWELL_MS`) produce no handoff entry on screen lock.
//! - Focusing a terminal for at least `HANDOFF_DWELL_MS` (30 s) then locking the screen surfaces
//!   a transient `HandoffEntry` with `expires_at_ms = left_at_ms + HANDOFF_TTL_MS` (2 h).
//! - Unlocking the screen clears the active handoff entry while preserving the focused terminal's
//!   `since_ms` timestamp so locking again without changing focus resurfaces handoff.
//! - Opening that terminal on a paired phone (`RemoteOpened`) clears the handoff entry while
//!   remaining away.

use alloc::borrow::ToOwned;
use alloc::string::String;
use alloc::vec::Vec;
use sigo_types::id::{CoreId, TerminalId};

/// Minimum focus dwell duration before screen lock produces a handoff entry (30 s).
pub const HANDOFF_DWELL_MS: u64 = 30_000;

/// Duration a handoff entry stays active after leaving the computer (2 h).
pub const HANDOFF_TTL_MS: u64 = 2 * 60 * 60 * 1000;

/// System idle time that counts as having left the computer (5 min); a screen lock counts at once.
/// Same value as `HANDOFF_IDLE_MS` in `contexts/terminals/src/handoff.ts`.
pub const HANDOFF_IDLE_MS: u64 = 5 * 60 * 1000;

/// Target terminal eligible for Desktop handoff.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct HandoffTarget {
    pub core_id: CoreId,
    pub terminal_id: TerminalId,
    pub title: String,
}

/// Active focus record held by [`HandoffMachine`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FocusedTerminal {
    pub target: HandoffTarget,
    pub since_ms: u64,
}

/// Surfaced handoff entry visible to paired devices in Inbox.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HandoffEntry {
    pub core_id: CoreId,
    pub terminal_id: TerminalId,
    pub title: String,
    pub left_at_ms: u64,
    pub expires_at_ms: u64,
}

/// Exhaustive lifecycle state of the Desktop handoff machine.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HandoffPhase {
    /// User is at the computer with no focused terminal.
    Idle,
    /// User is at the computer focusing a terminal since `since_ms`.
    Focusing { focus: FocusedTerminal },
    /// Computer is locked/away, but no handoff entry is active (no focus, brief glance, expired,
    /// or already opened on a remote device).
    AwayNoHandoff {
        focus: Option<FocusedTerminal>,
        away_since_ms: u64,
    },
    /// Computer is locked/away and a dwelt terminal has surfaced for handoff.
    Surfaced {
        focus: FocusedTerminal,
        away_since_ms: u64,
        entry: HandoffEntry,
    },
}

impl HandoffPhase {
    /// Stable phase label for view-model snapshots.
    #[must_use]
    pub const fn label(&self) -> &'static str {
        match self {
            Self::Idle => "idle",
            Self::Focusing { .. } => "focusing",
            Self::AwayNoHandoff { .. } => "away_no_handoff",
            Self::Surfaced { .. } => "surfaced",
        }
    }

    /// Returns `true` when the computer is currently away / screen-locked.
    #[must_use]
    pub const fn is_away(&self) -> bool {
        matches!(self, Self::AwayNoHandoff { .. } | Self::Surfaced { .. })
    }

    /// Returns when the user left the computer, or `None` while present.
    #[must_use]
    pub const fn away_since_ms(&self) -> Option<u64> {
        match self {
            Self::AwayNoHandoff { away_since_ms, .. } | Self::Surfaced { away_since_ms, .. } => {
                Some(*away_since_ms)
            }
            Self::Idle | Self::Focusing { .. } => None,
        }
    }

    /// Returns the active handoff entry, if surfaced.
    #[must_use]
    pub fn entry(&self) -> Option<&HandoffEntry> {
        match self {
            Self::Surfaced { entry, .. } => Some(entry),
            Self::Idle | Self::Focusing { .. } | Self::AwayNoHandoff { .. } => None,
        }
    }

    /// Returns the currently tracked focus state, if any.
    #[must_use]
    pub fn focus(&self) -> Option<&FocusedTerminal> {
        match self {
            Self::Idle => None,
            Self::Focusing { focus } | Self::Surfaced { focus, .. } => Some(focus),
            Self::AwayNoHandoff { focus, .. } => focus.as_ref(),
        }
    }
}

/// Input events accepted by [`HandoffMachine::transition`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HandoffEvent {
    /// Active focused terminal changed (`None` when unfocused or Peek closed).
    FocusChanged {
        target: Option<HandoffTarget>,
        at_ms: u64,
    },
    /// The user left: the screen locked, the computer slept, or it went idle.
    ScreenLocked { at_ms: u64 },
    /// The user came back: unlocked the screen or used the computer again.
    ScreenUnlocked { at_ms: u64 },
    /// A paired remote device (e.g., phone) opened `(core_id, terminal_id)`.
    RemoteOpened {
        core_id: CoreId,
        terminal_id: TerminalId,
    },
    /// Time advanced to `now_ms` (expires a surfaced handoff at or after `expires_at_ms`).
    Tick { now_ms: u64 },
}

/// Side-effect actions emitted by [`HandoffMachine::transition`] for the Layer 3/4 driver.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HandoffAction {
    /// Call `NotificationsService/ReportHandoffFocus`.
    ReportFocus {
        target: Option<HandoffTarget>,
        since_ms: u64,
    },
    /// Call `NotificationsService/ReportHandoffPresence`.
    ReportPresence { away: bool, at_ms: u64 },
    /// Active handoff projection changed (`Some(entry)` surfaced, `None` cleared).
    HandoffUpdated { entry: Option<HandoffEntry> },
}

/// Pure sans-IO Desktop handoff state machine.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HandoffMachine {
    phase: HandoffPhase,
    dwell_ms: u64,
    ttl_ms: u64,
}

impl Default for HandoffMachine {
    fn default() -> Self {
        Self::new(HANDOFF_DWELL_MS, HANDOFF_TTL_MS)
    }
}

impl HandoffMachine {
    /// Creates a new handoff state machine with explicit `dwell_ms` and `ttl_ms` thresholds.
    #[must_use]
    pub const fn new(dwell_ms: u64, ttl_ms: u64) -> Self {
        Self {
            phase: HandoffPhase::Idle,
            dwell_ms,
            ttl_ms,
        }
    }

    /// Configured minimum dwell duration in milliseconds.
    #[must_use]
    pub const fn dwell_ms(&self) -> u64 {
        self.dwell_ms
    }

    /// Configured handoff TTL duration in milliseconds.
    #[must_use]
    pub const fn ttl_ms(&self) -> u64 {
        self.ttl_ms
    }

    /// Current exhaustive lifecycle phase.
    #[must_use]
    pub fn phase(&self) -> &HandoffPhase {
        &self.phase
    }

    /// Current surfaced handoff entry, if any.
    #[must_use]
    pub fn current_entry(&self) -> Option<&HandoffEntry> {
        self.phase.entry()
    }

    /// Applies `event` and returns protocol/UI actions to execute.
    pub fn transition(&mut self, event: HandoffEvent) -> Vec<HandoffAction> {
        let mut actions = Vec::new();
        match event {
            HandoffEvent::FocusChanged { target, at_ms } => {
                let same_focus = match (&target, self.phase.focus()) {
                    (Some(next), Some(curr)) => {
                        next.core_id == curr.target.core_id
                            && next.terminal_id == curr.target.terminal_id
                    }
                    (None, None) => true,
                    _ => false,
                };
                if same_focus {
                    // Refresh title if it became known without resetting `since_ms`.
                    if let Some(next_target) = target {
                        self.update_focus_title(&next_target.title);
                    }
                    return actions;
                }

                let next_focus = target.clone().map(|t| FocusedTerminal {
                    target: t,
                    since_ms: at_ms,
                });
                match &mut self.phase {
                    HandoffPhase::Idle | HandoffPhase::Focusing { .. } => {
                        self.phase = match next_focus {
                            Some(focus) => HandoffPhase::Focusing { focus },
                            None => HandoffPhase::Idle,
                        };
                    }
                    HandoffPhase::AwayNoHandoff { focus, .. } => {
                        *focus = next_focus;
                    }
                    HandoffPhase::Surfaced {
                        focus,
                        away_since_ms,
                        entry,
                    } => {
                        // Do not disturb an already surfaced handoff entry on background focus
                        // updates (matching daemon `DesktopHandoffTracker::focus` semantics).
                        if let Some(next_f) = next_focus {
                            *focus = next_f;
                        } else {
                            let away_since = *away_since_ms;
                            let _ = entry;
                            self.phase = HandoffPhase::AwayNoHandoff {
                                focus: None,
                                away_since_ms: away_since,
                            };
                            actions.push(HandoffAction::HandoffUpdated { entry: None });
                        }
                    }
                }
                actions.push(HandoffAction::ReportFocus {
                    target,
                    since_ms: at_ms,
                });
            }
            HandoffEvent::ScreenLocked { at_ms } => {
                if self.phase.is_away() {
                    return actions;
                }
                actions.push(HandoffAction::ReportPresence { away: true, at_ms });
                let focus = self.phase.focus().cloned();
                if let Some(focused) = focus {
                    let dwelt = at_ms >= focused.since_ms
                        && at_ms.saturating_sub(focused.since_ms) >= self.dwell_ms;
                    if dwelt && self.ttl_ms > 0 {
                        let entry = HandoffEntry {
                            core_id: focused.target.core_id.clone(),
                            terminal_id: focused.target.terminal_id.clone(),
                            title: focused.target.title.clone(),
                            left_at_ms: at_ms,
                            expires_at_ms: at_ms.saturating_add(self.ttl_ms),
                        };
                        self.phase = HandoffPhase::Surfaced {
                            focus: focused,
                            away_since_ms: at_ms,
                            entry: entry.clone(),
                        };
                        actions.push(HandoffAction::HandoffUpdated { entry: Some(entry) });
                    } else {
                        self.phase = HandoffPhase::AwayNoHandoff {
                            focus: Some(focused),
                            away_since_ms: at_ms,
                        };
                    }
                } else {
                    self.phase = HandoffPhase::AwayNoHandoff {
                        focus: None,
                        away_since_ms: at_ms,
                    };
                }
            }
            HandoffEvent::ScreenUnlocked { at_ms } => {
                let was_surfaced = matches!(self.phase, HandoffPhase::Surfaced { .. });
                let focus = self.phase.focus().cloned();
                self.phase = match focus {
                    Some(focused) => HandoffPhase::Focusing { focus: focused },
                    None => HandoffPhase::Idle,
                };
                actions.push(HandoffAction::ReportPresence { away: false, at_ms });
                if was_surfaced {
                    actions.push(HandoffAction::HandoffUpdated { entry: None });
                }
            }
            HandoffEvent::RemoteOpened {
                core_id,
                terminal_id,
            } => {
                if let HandoffPhase::Surfaced {
                    focus,
                    away_since_ms,
                    entry,
                } = &self.phase
                    && entry.core_id == core_id
                    && entry.terminal_id == terminal_id
                {
                    let preserved_focus = focus.clone();
                    let away_since = *away_since_ms;
                    self.phase = HandoffPhase::AwayNoHandoff {
                        focus: Some(preserved_focus),
                        away_since_ms: away_since,
                    };
                    actions.push(HandoffAction::HandoffUpdated { entry: None });
                }
            }
            HandoffEvent::Tick { now_ms } => {
                if let HandoffPhase::Surfaced {
                    focus,
                    away_since_ms,
                    entry,
                } = &self.phase
                    && now_ms >= entry.expires_at_ms
                {
                    let preserved_focus = focus.clone();
                    let away_since = *away_since_ms;
                    self.phase = HandoffPhase::AwayNoHandoff {
                        focus: Some(preserved_focus),
                        away_since_ms: away_since,
                    };
                    actions.push(HandoffAction::HandoffUpdated { entry: None });
                }
            }
        }
        actions
    }

    fn update_focus_title(&mut self, title: &str) {
        if title.is_empty() {
            return;
        }
        match &mut self.phase {
            HandoffPhase::Focusing { focus } | HandoffPhase::Surfaced { focus, .. } => {
                title.clone_into(&mut focus.target.title);
            }
            HandoffPhase::AwayNoHandoff { focus: Some(f), .. } => {
                title.clone_into(&mut f.target.title);
            }
            HandoffPhase::Idle | HandoffPhase::AwayNoHandoff { focus: None, .. } => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use proptest::prelude::*;

    use super::*;

    fn target(id: &str) -> HandoffTarget {
        HandoffTarget {
            core_id: CoreId::from_static("core-1"),
            terminal_id: id.parse().unwrap(),
            title: format!("probe-{id}"),
        }
    }

    #[test]
    fn brief_glance_ignored_then_dwell_surfaces_and_unlock_or_phone_clears() {
        let mut machine = HandoffMachine::default();

        // 1. Brief glance (3 s < 30 s) -> lock emits presence but no handoff.
        let a1 = machine.transition(HandoffEvent::FocusChanged {
            target: Some(target("t7")),
            at_ms: 1_000_000,
        });
        assert_eq!(
            a1,
            vec![HandoffAction::ReportFocus {
                target: Some(target("t7")),
                since_ms: 1_000_000,
            }]
        );
        let a2 = machine.transition(HandoffEvent::ScreenLocked { at_ms: 1_003_000 });
        assert_eq!(
            a2,
            vec![HandoffAction::ReportPresence {
                away: true,
                at_ms: 1_003_000,
            }]
        );
        assert!(machine.current_entry().is_none());

        // Unlock, clear focus, reopen and dwell 31 s -> lock surfaces handoff.
        let _ = machine.transition(HandoffEvent::ScreenUnlocked { at_ms: 1_004_000 });
        let _ = machine.transition(HandoffEvent::FocusChanged {
            target: None,
            at_ms: 1_005_000,
        });
        let _ = machine.transition(HandoffEvent::FocusChanged {
            target: Some(target("t7")),
            at_ms: 1_010_000,
        });
        let lock_at = 1_010_000 + HANDOFF_DWELL_MS + 1_000;
        let a3 = machine.transition(HandoffEvent::ScreenLocked { at_ms: lock_at });
        assert_eq!(a3.len(), 2);
        let entry = machine.current_entry().expect("handoff surfaced");
        assert_eq!(entry.terminal_id, TerminalId::from_static("t7"));
        assert_eq!(entry.left_at_ms, lock_at);
        assert_eq!(entry.expires_at_ms - entry.left_at_ms, HANDOFF_TTL_MS);

        // Unlock clears handoff.
        let a4 = machine.transition(HandoffEvent::ScreenUnlocked {
            at_ms: lock_at + 1_000,
        });
        assert!(machine.current_entry().is_none());
        assert!(
            a4.contains(&HandoffAction::HandoffUpdated { entry: None }),
            "unlock must emit handoff clear"
        );

        // Lock again with unchanged focus -> resurfaces handoff, then remote open clears it.
        let relock_at = lock_at + 2_000;
        let _ = machine.transition(HandoffEvent::ScreenLocked { at_ms: relock_at });
        assert!(machine.current_entry().is_some());

        // The same terminal address on a different core does not clear this handoff.
        let other = machine.transition(HandoffEvent::RemoteOpened {
            core_id: CoreId::from_static("core-2"),
            terminal_id: TerminalId::from_static("t7"),
        });
        assert!(other.is_empty());
        assert!(machine.current_entry().is_some());

        let a5 = machine.transition(HandoffEvent::RemoteOpened {
            core_id: CoreId::from_static("core-1"),
            terminal_id: TerminalId::from_static("t7"),
        });
        assert_eq!(a5, vec![HandoffAction::HandoffUpdated { entry: None }]);
        assert!(machine.current_entry().is_none());
        assert!(machine.phase().is_away());
    }

    fn arb_handoff_event() -> impl Strategy<Value = HandoffEvent> {
        prop_oneof![
            (prop::option::of(0_u8..3), 0_u64..500_000_u64).prop_map(|(id, at_ms)| {
                HandoffEvent::FocusChanged {
                    target: id.map(|n| target(&format!("t{n}"))),
                    at_ms,
                }
            }),
            (0_u64..500_000_u64).prop_map(|at_ms| HandoffEvent::ScreenLocked { at_ms }),
            (0_u64..500_000_u64).prop_map(|at_ms| HandoffEvent::ScreenUnlocked { at_ms }),
            (0_u8..3).prop_map(|n| HandoffEvent::RemoteOpened {
                core_id: CoreId::from_static("core-1"),
                terminal_id: format!("t{n}").parse().unwrap(),
            }),
            (0_u64..10_000_000_u64).prop_map(|now_ms| HandoffEvent::Tick { now_ms }),
        ]
    }

    proptest! {
        #[test]
        fn handoff_machine_never_surfaces_before_dwell_and_preserves_ttl_invariant(
            events in prop::collection::vec(arb_handoff_event(), 1..120)
        ) {
            let mut machine = HandoffMachine::new(HANDOFF_DWELL_MS, HANDOFF_TTL_MS);
            for event in events {
                let prev_focus = machine.phase().focus().cloned();
                let was_away = machine.phase().is_away();
                let is_unlock = matches!(event, HandoffEvent::ScreenUnlocked { .. });
                let lock_at = match &event {
                    HandoffEvent::ScreenLocked { at_ms } => Some(*at_ms),
                    _ => None,
                };
                let actions = machine.transition(event);
                if is_unlock {
                    prop_assert!(machine.current_entry().is_none());
                    prop_assert!(!machine.phase().is_away());
                }
                if let Some(at_ms) = lock_at
                    && !was_away
                {
                    let eligible = prev_focus.as_ref().is_some_and(|f| {
                        at_ms >= f.since_ms && at_ms.saturating_sub(f.since_ms) >= HANDOFF_DWELL_MS
                    });
                    if eligible {
                        let entry = machine
                            .current_entry()
                            .expect("must surface handoff when dwell >= HANDOFF_DWELL_MS");
                        prop_assert_eq!(entry.left_at_ms, at_ms);
                        prop_assert_eq!(entry.expires_at_ms, at_ms.saturating_add(HANDOFF_TTL_MS));
                        let surfaced_emitted = actions.iter().any(|a| {
                            matches!(a, HandoffAction::HandoffUpdated { entry: Some(_) })
                        });
                        prop_assert!(surfaced_emitted);
                    } else {
                        prop_assert!(
                            machine.current_entry().is_none(),
                            "must never surface handoff when dwell < HANDOFF_DWELL_MS"
                        );
                    }
                }
                if let HandoffPhase::Surfaced { away_since_ms, entry, .. } = machine.phase() {
                    prop_assert_eq!(entry.left_at_ms, *away_since_ms);
                    prop_assert_eq!(entry.expires_at_ms, away_since_ms.saturating_add(HANDOFF_TTL_MS));
                }
            }
        }
    }
}
