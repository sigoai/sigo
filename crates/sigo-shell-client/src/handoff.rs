//! Desktop Handoff (DP-051). One task owns the dwell machine, ordered reports and reconnects.

mod connection;
mod focus;
#[cfg(test)]
mod tests;

use std::time::{SystemTime, UNIX_EPOCH};

use sigo_environment_client::{ConnectedCoreHandle, EnvironmentClient, WindowDemand};
use sigo_terminal_client::{
    AwayTracker, HandoffAction, HandoffEvent, HandoffMachine, HandoffPhase, HandoffTarget,
    PRESENCE_POLL, PresenceInput, PresenceSources,
};
use sigo_types::id::{CoreId, TerminalId};
use tokio::sync::{mpsc, oneshot, watch};
use tokio::time::{Instant, MissedTickBehavior};
use tokio_util::sync::CancellationToken;

use connection::ConnectionWatch;
use focus::FocusWatch;

/// Platform and workbench inputs. Only the layout adapter knows its presentation type.
pub struct HandoffSources<T> {
    pub environment: watch::Receiver<Option<EnvironmentClient>>,
    pub window: WindowDemand,
    pub layout: watch::Receiver<T>,
    pub core: watch::Receiver<Option<ConnectedCoreHandle>>,
    pub project: fn(&T, Option<&ConnectedCoreHandle>) -> Option<HandoffTarget>,
    pub presence: PresenceSources,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HandoffSnapshot {
    pub phase: HandoffPhase,
    pub focus_reports_sent: u64,
    pub presence_reports_sent: u64,
}

struct Command {
    event: HandoffEvent,
    reply: oneshot::Sender<HandoffSnapshot>,
}

#[derive(Clone)]
pub struct HandoffController {
    commands: mpsc::Sender<Command>,
    snapshots: watch::Receiver<HandoffSnapshot>,
}

impl HandoffController {
    /// Returns the handle and the single task to run under the Desktop shutdown token.
    pub fn start<T: Send + Sync + 'static>(
        sources: HandoffSources<T>,
        shutdown: CancellationToken,
    ) -> (Self, impl Future<Output = ()> + Send + 'static) {
        // Commands are ordered edges. A full mailbox backpressures callers until space is free.
        let (commands, rx) = mpsc::channel(16);
        let (publish, snapshots) = watch::channel(HandoffSnapshot {
            phase: HandoffPhase::Idle,
            focus_reports_sent: 0,
            presence_reports_sent: 0,
        });
        let actor = Actor {
            machine: HandoffMachine::default(),
            focus: FocusWatch::new(&sources, &shutdown),
            connections: ConnectionWatch::new(sources.environment),
            presence: sources.presence,
            shutdown,
            snapshots: publish,
            commands: rx,
        };
        (
            Self {
                commands,
                snapshots,
            },
            actor.run(),
        )
    }

    #[must_use]
    pub fn snapshot(&self) -> HandoffSnapshot {
        self.snapshots.borrow().clone()
    }

    #[must_use]
    pub fn subscribe(&self) -> watch::Receiver<HandoffSnapshot> {
        self.snapshots.clone()
    }

    pub async fn report_focus_async(
        &self,
        target: Option<HandoffTarget>,
        at_ms: Option<u64>,
    ) -> HandoffSnapshot {
        self.apply(HandoffEvent::FocusChanged {
            target,
            at_ms: at_ms.unwrap_or_else(current_unix_ms),
        })
        .await
    }

    pub async fn lock_screen_async(&self, at_ms: Option<u64>) -> HandoffSnapshot {
        self.apply(HandoffEvent::ScreenLocked {
            at_ms: at_ms.unwrap_or_else(current_unix_ms),
        })
        .await
    }

    pub async fn unlock_screen_async(&self, at_ms: Option<u64>) -> HandoffSnapshot {
        self.apply(HandoffEvent::ScreenUnlocked {
            at_ms: at_ms.unwrap_or_else(current_unix_ms),
        })
        .await
    }

    pub async fn report_remote_opened(
        &self,
        core_id: &CoreId,
        terminal_id: &TerminalId,
    ) -> HandoffSnapshot {
        self.apply(HandoffEvent::RemoteOpened {
            core_id: core_id.clone(),
            terminal_id: terminal_id.clone(),
        })
        .await
    }

    async fn apply(&self, event: HandoffEvent) -> HandoffSnapshot {
        let (reply, response) = oneshot::channel();
        if self.commands.send(Command { event, reply }).await.is_ok()
            && let Ok(snapshot) = response.await
        {
            return snapshot;
        }
        // Shutdown closes outstanding commands. The last published state remains readable.
        self.snapshot()
    }
}

struct Actor<T> {
    machine: HandoffMachine,
    focus: FocusWatch<T>,
    connections: ConnectionWatch,
    presence: PresenceSources,
    shutdown: CancellationToken,
    snapshots: watch::Sender<HandoffSnapshot>,
    commands: mpsc::Receiver<Command>,
}

impl<T> Actor<T> {
    async fn run(mut self) {
        let mut tracker = AwayTracker::new((self.presence.sample)());
        if tracker.is_away() {
            self.apply(HandoffEvent::ScreenLocked {
                at_ms: current_unix_ms(),
            })
            .await;
        }
        let mut poll = tokio::time::interval_at(Instant::now() + PRESENCE_POLL, PRESENCE_POLL);
        poll.set_missed_tick_behavior(MissedTickBehavior::Delay);
        loop {
            let input = tokio::select! {
                () = self.shutdown.cancelled() => return,
                command = self.commands.recv() => {
                    let Some(command) = command else { return };
                    self.apply(command.event).await;
                    let _ = command.reply.send(self.snapshots.borrow().clone());
                    continue;
                }
                target = self.focus.next() => {
                    self.apply(HandoffEvent::FocusChanged { target, at_ms: current_unix_ms() }).await;
                    continue;
                }
                connected = self.connections.next() => {
                    if !connected {
                        return;
                    }
                    self.replay().await;
                    continue;
                }
                input = self.presence.next_event() => input,
                _ = poll.tick() => PresenceInput::Poll { sample: (self.presence.sample)() },
            };
            let event = match tracker.apply(input) {
                Some(true) => HandoffEvent::ScreenLocked {
                    at_ms: current_unix_ms(),
                },
                Some(false) => HandoffEvent::ScreenUnlocked {
                    at_ms: current_unix_ms(),
                },
                None => continue,
            };
            self.apply(event).await;
        }
    }

    async fn apply(&mut self, event: HandoffEvent) {
        let actions = self.machine.transition(event);
        self.report(actions).await;
    }

    /// A fresh Host has no focus history. Restore the original dwell and leave times in order.
    async fn replay(&mut self) {
        let now = current_unix_ms();
        let phase = self.machine.phase();
        let (target, since_ms) = phase.focus().map_or((None, now), |focus| {
            (Some(focus.target.clone()), focus.since_ms)
        });
        let away_since = phase.away_since_ms();
        self.report([
            HandoffAction::ReportFocus { target, since_ms },
            HandoffAction::ReportPresence {
                away: away_since.is_some(),
                at_ms: away_since.unwrap_or(now),
            },
        ])
        .await;
    }

    async fn report(&mut self, actions: impl IntoIterator<Item = HandoffAction>) {
        let mut snapshot = self.snapshots.borrow().clone();
        snapshot.phase = self.machine.phase().clone();
        for action in actions {
            let counter = match action {
                HandoffAction::ReportFocus { .. } => &mut snapshot.focus_reports_sent,
                HandoffAction::ReportPresence { .. } => &mut snapshot.presence_reports_sent,
                HandoffAction::HandoffUpdated { .. } => continue,
            };
            if self.connections.report(action, &self.shutdown).await {
                *counter += 1;
            }
        }
        self.snapshots.send_if_modified(|current| {
            if *current == snapshot {
                return false;
            }
            *current = snapshot;
            true
        });
    }
}

fn current_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()
        .and_then(|d| u64::try_from(d.as_millis()).ok())
        .unwrap_or(0)
}
