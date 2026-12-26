use super::{Action, Completed, Pending, ReadReply, SupervisorPort, SupervisorTask};
use crate::host_service::{HostServiceStore, UpdateFailure};
use crate::host_service_port::ServiceError;
use sigo_environment_client::{
    CoreHealthEvent, CoreStateSnapshot, EnvironmentClient, PrepareRestartInfo,
};
use std::{sync::Arc, time::Duration};
use tokio::sync::oneshot;

const NO_ENVIRONMENT: &str =
    "Local environment not connected. Reconnect this computer and try again.";

impl SupervisorTask {
    pub(super) fn action(&mut self, action: Action, reply: oneshot::Sender<()>) {
        if self.pending.is_some() {
            let _ = reply.send(());
            return;
        }
        self.pending = Some(Pending::Action);
        self.state.action_in_flight = true;
        self.state.action_error.clear();
        self.publish();
        let service = self.service.clone();
        let port = Arc::clone(&self.port);
        let env = self.current_env();
        self.effects.spawn(async move {
            let result = run_action(action, service, port, env).await;
            Completed::Action(result, reply)
        });
    }

    pub(super) fn restart(
        &mut self,
        executable: Option<String>,
        reply: oneshot::Sender<Result<PrepareRestartInfo, String>>,
    ) {
        if self.pending.is_some() {
            let _ = reply.send(Err(String::from(
                "The computer is busy. Try again when the current action finishes.",
            )));
            return;
        }
        let Some(env) = self.current_env() else {
            let _ = reply.send(Err(NO_ENVIRONMENT.to_owned()));
            return;
        };
        self.pending = Some(Pending::Restart);
        self.publish();
        let port = Arc::clone(&self.port);
        self.effects.spawn(async move {
            let result = restart(env, executable, port).await;
            Completed::Restart(result, reply)
        });
    }

    pub(super) fn read(&mut self, reply: ReadReply) {
        let Some(env) = self.current_env().filter(|env| env.snapshot().connected) else {
            self.publish();
            reply.finish(Err(NO_ENVIRONMENT.to_owned()));
            return;
        };
        self.read_version = self.read_version.wrapping_add(1);
        let version = self.read_version;
        let phase_version = self.phase_version;
        let generation = env.snapshot().generation;
        self.effects.spawn(async move {
            let degraded = if matches!(reply, ReadReply::State(_)) {
                None
            } else {
                env.status().await.ok().map(|status| status.degraded)
            };
            let core = env
                .get_core_state()
                .await
                .map_err(|error| error.to_string());
            Completed::Read {
                version,
                phase_version,
                env,
                generation,
                degraded,
                core,
                reply,
            }
        });
    }

    pub(super) fn complete(&mut self, result: Completed) {
        match result {
            Completed::Action(result, reply) => {
                self.pending = None;
                self.state.action_in_flight = false;
                self.state.action_error = result.err().unwrap_or_default();
                self.publish();
                self.resume_deferred();
                self.read(ReadReply::Sync(reply));
            }
            Completed::Restart(result, reply) => {
                self.pending = None;
                self.publish();
                self.resume_deferred();
                let _ = reply.send(result);
            }
            Completed::Read {
                version,
                phase_version,
                env,
                generation,
                degraded,
                core,
                reply,
            } => {
                if version == self.read_version && self.is_current(&env, generation) {
                    if let Some(degraded) = degraded {
                        self.state.degraded = degraded;
                    }
                    if let Ok(state) = &core {
                        let phase = self.state.core_phase;
                        self.state.apply_core(state);
                        if phase_version != self.phase_version {
                            self.state.core_phase = phase;
                        }
                    }
                    self.publish();
                }
                reply.finish(core);
            }
            Completed::Health(env, generation, health, reply) => {
                if self.is_current(&env, generation) {
                    self.phase_version = self.phase_version.wrapping_add(1);
                    self.state.apply_health(&health.borrow());
                    self.publish();
                }
                if let Some(reply) = reply {
                    let _ = reply.send(());
                }
            }
            Completed::Power(revision, report, reply) => {
                if revision == self.power_revision {
                    self.power.observe(report);
                    self.publish();
                }
                let _ = reply.send(report);
            }
            Completed::Recovered => {
                self.recovering = false;
                self.resume_deferred();
            }
            Completed::Observed | Completed::WatcherEnded | Completed::ServiceEnded => {}
        }
    }
}

impl ReadReply {
    fn finish(self, result: Result<CoreStateSnapshot, String>) {
        match self {
            Self::Automatic => {}
            Self::Sync(reply) => {
                let _ = reply.send(());
            }
            Self::State(reply) => {
                let _ = reply.send(result);
            }
        }
    }
}

async fn run_action(
    action: Action,
    service: HostServiceStore,
    port: Arc<dyn SupervisorPort>,
    env: Option<EnvironmentClient>,
) -> Result<(), String> {
    let result = match action {
        Action::TurnOff => service.turn_off().await,
        Action::TurnOn => service.turn_on().await,
        Action::Remove => {
            port.disable_login().await;
            service.remove().await
        }
        Action::Reconnect => {
            service.reconnect().await;
            return Ok(());
        }
        Action::TryAgain => {
            service.try_again().await;
            return Ok(());
        }
        Action::RetryCore => {
            let Some(env) = env else {
                service.look_again().await;
                return Ok(());
            };
            env.apply_core_health_event(CoreHealthEvent::RetryRequested)
                .await;
            env.request_reconnect();
            let state = env
                .get_core_state()
                .await
                .map_err(|error| error.to_string())?;
            if !matches!(state.current.state.as_str(), "reachable" | "connected") {
                return Err(String::from(
                    "Local core is not responding. Choose a core or try again.",
                ));
            }
            return port.recover_terminals(true).await;
        }
    };
    result.map_err(|failure| match failure {
        UpdateFailure::Blocked => {
            format!("{} {}", ServiceError::Blocked, ServiceError::Blocked.next())
        }
        UpdateFailure::Failed { details } => details,
    })?;
    if matches!(action, Action::TurnOff | Action::Remove) {
        port.disconnect().await;
    }
    Ok(())
}

async fn restart(
    env: EnvironmentClient,
    executable: Option<String>,
    port: Arc<dyn SupervisorPort>,
) -> Result<PrepareRestartInfo, String> {
    let handoff = env
        .prepare_restart(executable)
        .await
        .map_err(|error| error.to_string())?;
    let mut connection = env.subscribe();
    let connected =
        connection.wait_for(|state| state.connected && state.daemon_pid == handoff.new_pid);
    let _ = tokio::time::timeout(Duration::from_secs(15), connected).await;
    let _ = port.recover_terminals(false).await;
    port.sync_shell();
    Ok(handoff)
}
