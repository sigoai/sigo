use super::{Completed, LostConnection, Pending, ReadReply, Recovery, SupervisorTask, stream};
use sigo_environment_client::{
    CoreDisconnectCause, CoreHealthEvent, CoreHealthKind, CoreHealthSnapshot, EnvironmentClient,
    EnvironmentConnectionSnapshot,
};
use std::sync::Arc;
use tokio::{
    sync::{oneshot, watch},
    time::Instant,
};

impl SupervisorTask {
    pub(super) fn replace_environment(&mut self) {
        let next = self.environment.borrow_and_update().clone();
        self.read_version = self.read_version.wrapping_add(1);
        self.last_generation = None;
        self.was_connected = false;
        self.lost = LostConnection::No;
        self.core_seen_on = None;
        self.recovery = None;
        self.state.degraded.clear();
        if let Some(cancel) = self.stream_cancel.take() {
            cancel.cancel();
        }
        self.connection = next.as_ref().map(EnvironmentClient::subscribe);
        if let Some(env) = next {
            self.start_streams(env);
            self.changed_connection();
        } else if let Some(directory) = &mut self.directory_watch {
            directory.follow(false, &self.commands);
        }
        self.publish();
    }

    fn start_streams(&mut self, env: EnvironmentClient) {
        let (Some(port), Some(commands)) = (&self.streams, self.commands.upgrade()) else {
            return;
        };
        let cancel = self.shutdown.child_token();
        self.stream_cancel = Some(cancel.clone());
        let reader = stream::follow(
            env.clone(),
            commands.clone(),
            Arc::clone(port),
            cancel.clone(),
            self.shutdown.clone(),
        );
        let health = stream::follow_health(env, commands, cancel);
        self.effects.spawn(async move {
            tokio::join!(reader, health);
            Completed::WatcherEnded
        });
    }

    pub(super) fn changed_connection(&mut self) {
        let Some(rx) = &mut self.connection else {
            return;
        };
        let snapshot = rx.borrow_and_update().clone();
        let Some(env) = self.environment.borrow().clone() else {
            return;
        };
        if let Some(directory) = &mut self.directory_watch {
            directory.follow(snapshot.connected, &self.commands);
        }
        if snapshot.connected {
            self.connected(&snapshot);
        } else {
            self.disconnected(env, &snapshot);
        }
        self.publish();
    }

    fn connected(&mut self, snapshot: &EnvironmentConnectionSnapshot) {
        let last = self.last_generation.replace(snapshot.generation);
        let was_connected = std::mem::replace(&mut self.was_connected, true);
        self.lost = LostConnection::No;
        if !self.service.current().opens_workbench() {
            self.look_again();
        }
        if last == Some(snapshot.generation) {
            return;
        }
        self.read(ReadReply::Automatic);
        self.recover(Recovery::Resume {
            sync: last.is_some() && !was_connected,
        });
    }

    fn disconnected(&mut self, env: EnvironmentClient, snapshot: &EnvironmentConnectionSnapshot) {
        let was_connected = std::mem::replace(&mut self.was_connected, false);
        if snapshot.planned_restart
            || self.service.restarts()
            || self.pending == Some(Pending::Restart)
        {
            self.lost = LostConnection::No;
            return;
        }
        if snapshot.suppress_interruption_notice() {
            return;
        }
        if snapshot.state_label == "failed" || snapshot.version_mismatch.is_some() {
            self.lost = LostConnection::Looked;
            self.look_again();
        } else {
            self.lost.still_lost(Instant::now());
        }
        if was_connected {
            self.port.gate_input(true);
            self.health(
                env,
                CoreHealthEvent::CoreDisconnected {
                    cause: CoreDisconnectCause::HostDaemonUnavailable,
                },
                None,
            );
        }
    }

    pub(super) fn look_again(&mut self) {
        let service = self.service.clone();
        self.effects.spawn(async move {
            service.look_again().await;
            Completed::Observed
        });
    }

    pub(super) fn health(
        &mut self,
        env: EnvironmentClient,
        event: CoreHealthEvent,
        reply: Option<oneshot::Sender<()>>,
    ) {
        let generation = env.snapshot().generation;
        self.effects.spawn(async move {
            env.apply_core_health_event(event).await;
            let health = env.subscribe_core_health().await;
            Completed::Health(env, generation, health, reply)
        });
    }

    pub(super) fn stream_health(
        &mut self,
        env: &EnvironmentClient,
        generation: u64,
        health: &watch::Receiver<CoreHealthSnapshot>,
        event: bool,
    ) {
        if !self.is_current(env, generation) {
            return;
        }
        // Read the watch at the point of application. A queued warning cannot overwrite recovery.
        let health = health.borrow().clone();
        if !event
            && !matches!(
                health.phase,
                CoreHealthKind::Reconnecting | CoreHealthKind::Warning
            )
        {
            return;
        }
        let previous = self.state.core_phase;
        self.phase_version = self.phase_version.wrapping_add(1);
        self.state.apply_health(&health);
        if event {
            self.state.directory_events = self.state.directory_events.saturating_add(1);
            if health.phase == CoreHealthKind::Connected {
                self.power_revision = self.power_revision.wrapping_add(1);
                self.power.mark_idle();
                let remount = self.core_seen_on.replace(generation) == Some(generation);
                if previous != CoreHealthKind::Connected {
                    self.recover(Recovery::Terminals { remount });
                }
            }
        }
        self.publish();
    }

    pub(super) fn is_current(&self, env: &EnvironmentClient, generation: u64) -> bool {
        self.environment
            .borrow()
            .as_ref()
            .is_some_and(|active| active.same_client(env))
            && env.snapshot().generation == generation
    }

    pub(super) fn recover(&mut self, recovery: Recovery) {
        if self.pending.is_some() || self.recovering {
            // Preserve a core remount over a redundant window wake.
            if !matches!(self.recovery, Some(Recovery::Terminals { .. })) {
                self.recovery = Some(recovery);
            }
            return;
        }
        self.recovering = true;
        let port = Arc::clone(&self.port);
        let cancel = self
            .stream_cancel
            .clone()
            .unwrap_or_else(|| self.shutdown.child_token());
        self.effects.spawn(async move {
            let work = async {
                match recovery {
                    Recovery::Resume { sync } => {
                        port.resume_window().await;
                        if sync {
                            port.sync_shell();
                        }
                    }
                    Recovery::Terminals { remount } => {
                        let _ = port.recover_terminals(remount).await;
                        port.sync_shell();
                    }
                }
            };
            let _ = cancel.run_until_cancelled(work).await;
            Completed::Recovered
        });
    }

    pub(super) fn resume_deferred(&mut self) {
        if let Some(next) = self.recovery.take() {
            self.recover(next);
        }
    }
}
