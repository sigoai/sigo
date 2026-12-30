//! Desktop's local Host daemon. One task orders commands and observes the current generation.
//! Slow IO returns a tagged completion. A replaced connection cannot write its old health back.

mod actions;
mod connection;
mod directory;
mod retry;
mod snapshot;
mod stream;
use self::retry::LostConnection;
pub use self::snapshot::{ConnectionState, Snapshot, Surface};
pub use self::stream::StreamPort;

use crate::host_service::{HostService, HostServiceStore, UpdateFailure};
use sigo_environment_client::{
    BackoffConfig, CoreHealthEvent, CoreHealthSnapshot, CorePowerEvent, CorePowerReport,
    CoreStateSnapshot, DegradedCapabilityInfo, EnvironmentClient, EnvironmentClientError,
    EnvironmentConnectionSnapshot, PowerMonitor, PrepareRestartInfo, jitter_seed,
};
use sigo_types::BoxFuture;
use std::{path::PathBuf, sync::Arc, time::Duration};
use tokio::sync::{mpsc, oneshot, watch};
use tokio::task::JoinSet;
use tokio::time::Instant;
use tokio_util::sync::CancellationToken;

/// Failures across the Host supervision boundary retain their source until the shell presents them.
#[derive(Debug, thiserror::Error)]
pub enum SupervisorError {
    #[error("The supervisor stopped. Reopen Sigo and try again.")]
    Stopped,
    #[error("The computer is busy. Try again when the current action finishes.")]
    Busy,
    #[error("Local environment not connected. Reconnect this computer and try again.")]
    NoEnvironment,
    #[error("Local core is not responding. Choose a core or try again.")]
    CoreUnavailable,
    #[error("{0}")]
    Environment(#[from] EnvironmentClientError),
    #[error("{0}")]
    Service(#[from] UpdateFailure),
    #[error("{0}")]
    Workbench(#[source] Box<dyn std::error::Error + Send + Sync>),
}

/// The workbench and menu bar are owned by other Desktop contexts (ADR-0107).
pub trait SupervisorPort: Send + Sync {
    fn surface(&self, service: &HostService, reached: bool) -> Surface;
    fn gate_input(&self, gated: bool);
    fn open_workbench(&self) -> BoxFuture<'_, Result<(), SupervisorError>>;
    fn disconnect(&self) -> BoxFuture<'_, ()>;
    fn has_unopened_connection(&self) -> BoxFuture<'_, bool>;
    fn resume_window(&self) -> BoxFuture<'_, ()>;
    fn recover_terminals(&self, remount: bool) -> BoxFuture<'_, Result<(), SupervisorError>>;
    fn sync_shell(&self);
    fn disable_login(&self) -> BoxFuture<'_, ()>;
}

#[derive(Clone, Copy)]
pub enum Action {
    TurnOff,
    TurnOn,
    Remove,
    Reconnect,
    TryAgain,
    InstallCommand,
    RetryCore,
}

enum Command {
    Start(Arc<dyn StreamPort>, PathBuf),
    Project(oneshot::Sender<()>),
    Reach(bool),
    StateDirChanged,
    Sync(oneshot::Sender<()>),
    Read(oneshot::Sender<Result<CoreStateSnapshot, SupervisorError>>),
    Action(Action, oneshot::Sender<()>),
    Restart(
        Option<String>,
        oneshot::Sender<Result<PrepareRestartInfo, SupervisorError>>,
    ),
    Health(CoreHealthEvent, oneshot::Sender<()>),
    Power(
        CorePowerEvent,
        Option<i64>,
        oneshot::Sender<CorePowerReport>,
    ),
    ClearNotices,
    StreamHealth {
        env: EnvironmentClient,
        generation: u64,
        health: watch::Receiver<CoreHealthSnapshot>,
        event: bool,
    },
}

#[derive(Clone)]
pub struct Supervisor {
    commands: mpsc::Sender<Command>,
    snapshot: watch::Receiver<Snapshot>,
}

impl Supervisor {
    /// The application tracks the returned task with its shutdown token.
    pub fn new(
        service: HostServiceStore,
        environment: watch::Receiver<Option<EnvironmentClient>>,
        port: Arc<dyn SupervisorPort>,
        shutdown: CancellationToken,
    ) -> (Self, SupervisorTask) {
        let (commands, inbox) = mpsc::channel(32);
        let initial = Snapshot::new(port.surface(&service.current(), false));
        let (out, snapshot) = watch::channel(initial.clone());
        let task = SupervisorTask {
            service,
            port,
            environment,
            shutdown,
            inbox,
            commands: commands.downgrade(),
            out,
            state: initial,
            power: PowerMonitor::new(),
            power_revision: 0,
            connection: None,
            streams: None,
            stream_cancel: None,
            lost: LostConnection::default(),
            last_generation: None,
            was_connected: false,
            core_seen_on: None,
            recovering: false,
            reached: false,
            pending: None,
            read_version: 0,
            phase_version: 0,
            recovery: None,
            effects: JoinSet::new(),
            service_cancel: None,
            directory_watch: None,
        };
        (Self { commands, snapshot }, task)
    }

    #[must_use]
    pub fn snapshot(&self) -> Snapshot {
        self.snapshot.borrow().clone()
    }

    #[must_use]
    pub fn subscribe(&self) -> watch::Receiver<Snapshot> {
        self.snapshot.clone()
    }

    /// Explicit commands wait for bounded capacity. The accepted operation survives a dropped
    /// reply. Only the application shutdown token stops the owner.
    async fn ask<T>(
        &self,
        command: impl FnOnce(oneshot::Sender<T>) -> Command,
    ) -> Result<T, SupervisorError> {
        let (tx, rx) = oneshot::channel();
        self.commands
            .send(command(tx))
            .await
            .map_err(|_| SupervisorError::Stopped)?;
        rx.await.map_err(|_| SupervisorError::Stopped)
    }

    pub async fn start(&self, stream: Arc<dyn StreamPort>, state_dir: PathBuf) {
        let _ = self.commands.send(Command::Start(stream, state_dir)).await;
    }

    pub async fn project(&self) {
        let _ = self.ask(Command::Project).await;
    }

    pub async fn reach(&self, online: bool) {
        let _ = self.commands.send(Command::Reach(online)).await;
    }

    pub async fn sync(&self) -> Result<Snapshot, SupervisorError> {
        self.ask(Command::Sync).await?;
        Ok(self.snapshot())
    }

    pub async fn core_state(&self) -> Result<CoreStateSnapshot, SupervisorError> {
        self.ask(Command::Read).await?
    }

    pub async fn action(&self, action: Action) -> Snapshot {
        let _ = self.ask(|reply| Command::Action(action, reply)).await;
        self.snapshot()
    }

    pub async fn restart(
        &self,
        executable: Option<String>,
    ) -> Result<PrepareRestartInfo, SupervisorError> {
        self.ask(|reply| Command::Restart(executable, reply))
            .await?
    }

    pub async fn power(
        &self,
        event: CorePowerEvent,
        at: Option<i64>,
    ) -> Result<CorePowerReport, SupervisorError> {
        self.ask(|reply| Command::Power(event, at, reply)).await
    }

    pub async fn health(&self, event: CoreHealthEvent) -> Result<Snapshot, SupervisorError> {
        self.ask(|reply| Command::Health(event, reply)).await?;
        Ok(self.snapshot())
    }

    pub async fn clear_notices(&self) {
        let _ = self.commands.send(Command::ClearNotices).await;
        self.project().await;
    }

    pub async fn wait_for_restart(&self) {
        let _ = self
            .subscribe()
            .wait_for(|state| state.connection != ConnectionState::PlannedRestart)
            .await;
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Pending {
    Action,
    Restart,
}

#[derive(Clone, Copy)]
enum Recovery {
    Resume { sync: bool },
    Terminals { remount: bool },
}

enum Completed {
    Action(Result<(), SupervisorError>, oneshot::Sender<()>),
    Restart(
        Result<PrepareRestartInfo, SupervisorError>,
        oneshot::Sender<Result<PrepareRestartInfo, SupervisorError>>,
    ),
    Read {
        version: u64,
        phase_version: u64,
        env: EnvironmentClient,
        generation: u64,
        degraded: Option<Vec<DegradedCapabilityInfo>>,
        core: Result<CoreStateSnapshot, SupervisorError>,
        reply: ReadReply,
    },
    Health(
        EnvironmentClient,
        u64,
        watch::Receiver<CoreHealthSnapshot>,
        Option<oneshot::Sender<()>>,
    ),
    Power(u64, CorePowerReport, oneshot::Sender<CorePowerReport>),
    Recovered,
    Observed,
    WatcherEnded,
    ServiceEnded,
}

enum ReadReply {
    Automatic,
    Sync(oneshot::Sender<()>),
    State(oneshot::Sender<Result<CoreStateSnapshot, SupervisorError>>),
}

pub struct SupervisorTask {
    service: HostServiceStore,
    port: Arc<dyn SupervisorPort>,
    environment: watch::Receiver<Option<EnvironmentClient>>,
    shutdown: CancellationToken,
    inbox: mpsc::Receiver<Command>,
    commands: mpsc::WeakSender<Command>,
    out: watch::Sender<Snapshot>,
    state: Snapshot,
    power: PowerMonitor,
    power_revision: u64,
    connection: Option<watch::Receiver<EnvironmentConnectionSnapshot>>,
    streams: Option<Arc<dyn StreamPort>>,
    stream_cancel: Option<CancellationToken>,
    lost: LostConnection,
    last_generation: Option<u64>,
    was_connected: bool,
    core_seen_on: Option<u64>,
    recovering: bool,
    reached: bool,
    pending: Option<Pending>,
    read_version: u64,
    phase_version: u64,
    recovery: Option<Recovery>,
    effects: JoinSet<Completed>,
    service_cancel: Option<CancellationToken>,
    directory_watch: Option<sigo_platform::fs_watch::FsWatch>,
}

impl SupervisorTask {
    pub async fn run(mut self) {
        let mut service = self.service.subscribe();
        let mut restarts = self.service.subscribe_restarts();
        let mut command_issue = self.service.subscribe_command_issue();
        loop {
            let deadline = self.lost.look_at();
            tokio::select! {
                biased;
                () = self.shutdown.cancelled() => break,
                changed = self.environment.changed() => {
                    if changed.is_err() { break; }
                    self.replace_environment();
                }
                changed = connection_changed(&mut self.connection) => {
                    if !changed { break; }
                    self.changed_connection();
                }
                changed = service.changed() => {
                    if changed.is_err() { break; }
                    self.follow_service();
                }
                changed = restarts.changed() => {
                    if changed.is_err() { break; }
                    self.publish();
                }
                changed = command_issue.changed() => {
                    if changed.is_err() { break; }
                    self.publish();
                }
                () = deadline_elapsed(deadline) => {
                    self.lost = LostConnection::Looked;
                    self.look_again();
                }
                result = self.effects.join_next(), if !self.effects.is_empty() => {
                    match result {
                        Some(Ok(done)) => self.complete(done),
                        Some(Err(error)) => {
                            tracing::error!(%error, "Host supervision task failed");
                            break;
                        }
                        None => {}
                    }
                }
                command = self.inbox.recv() => {
                    let Some(command) = command else { break; };
                    self.handle(command);
                }
            }
        }
        if let Some(cancel) = self.stream_cancel.take() {
            cancel.cancel();
        }
        self.effects.shutdown().await;
    }

    fn handle(&mut self, command: Command) {
        match command {
            Command::Start(stream, state_dir) => {
                if self.streams.is_some() {
                    return;
                }
                self.streams = Some(stream);
                if let Some(tx) = self.commands.upgrade() {
                    self.directory_watch = directory::spawn_state_directory_watch(&state_dir, tx);
                }
                self.replace_environment();
                let service = self.service.clone();
                self.effects.spawn(async move {
                    service.converge_at_launch().await;
                    Completed::Observed
                });
            }
            Command::Project(reply) => {
                self.publish();
                let _ = reply.send(());
            }
            Command::Reach(online) => {
                if self.reached != online {
                    self.reached = online;
                    self.publish();
                }
            }
            Command::StateDirChanged => {
                if !self
                    .current_env()
                    .is_some_and(|env| env.snapshot().connected)
                {
                    self.look_again();
                }
            }
            Command::Sync(reply) => self.read(ReadReply::Sync(reply)),
            Command::Read(reply) => self.read(ReadReply::State(reply)),
            Command::Action(action, reply) => self.action(action, reply),
            Command::Restart(executable, reply) => self.restart(executable, reply),
            Command::Health(event, reply) => {
                if let Some(env) = self.current_env() {
                    self.health(env, event, Some(reply));
                } else {
                    self.publish();
                    let _ = reply.send(());
                }
            }
            Command::Power(event, at, reply) => {
                self.power_revision = self.power_revision.wrapping_add(1);
                let revision = self.power_revision;
                let env = self.current_env();
                self.effects.spawn(async move {
                    Completed::Power(
                        revision,
                        PowerMonitor::dispatch(env.as_ref(), event, at).await,
                        reply,
                    )
                });
            }
            Command::ClearNotices => {
                self.state.notices.clear();
                self.publish();
            }
            Command::StreamHealth {
                env,
                generation,
                health,
                event,
            } => {
                self.stream_health(&env, generation, &health, event);
            }
        }
    }

    fn current_env(&self) -> Option<EnvironmentClient> {
        self.environment.borrow().clone()
    }

    fn publish(&mut self) {
        let service = self.service.current();
        let env = self.current_env().map(|env| env.snapshot());
        let planned = self.pending == Some(Pending::Restart) || self.service.restarts();
        self.state.project(service, env.as_ref(), planned);
        self.state.surface = self.port.surface(&self.state.service, self.reached);
        self.state.command_issue = self.service.command_issue();
        self.state.power = self.power.current_state();
        self.port.gate_input(!self.state.input_allowed);
        if self.state != *self.out.borrow() {
            self.state.revision = self.state.revision.saturating_add(1);
            self.out.send_replace(self.state.clone());
        }
    }

    fn follow_service(&mut self) {
        self.publish();
        if let Some(cancel) = self.service_cancel.take() {
            cancel.cancel();
        }
        let cancel = self.shutdown.child_token();
        self.service_cancel = Some(cancel.clone());
        let service = self.service.clone();
        let port = Arc::clone(&self.port);
        self.effects.spawn(async move {
            let _ = cancel
                .run_until_cancelled(follow_workbench(service, port))
                .await;
            Completed::ServiceEnded
        });
    }
}

async fn follow_workbench(service: HostServiceStore, port: Arc<dyn SupervisorPort>) {
    let mut failures = 0;
    loop {
        let state = service.current();
        if state.opens_workbench() {
            if let Err(error) = port.open_workbench().await {
                tracing::warn!(%error, "could not open the workbench of this computer");
                failures += 1;
                let pause = BackoffConfig::default().delay_ms(failures, jitter_seed());
                tokio::time::sleep(Duration::from_millis(pause)).await;
                if !port.has_unopened_connection().await {
                    service.look_again().await;
                }
                continue;
            }
        } else if state == HostService::TurnedOff {
            port.disconnect().await;
        }
        if matches!(state, HostService::Blocked { .. }) {
            service.wait_until_allowed().await;
            service.try_again().await;
        }
        return;
    }
}

async fn connection_changed(
    rx: &mut Option<watch::Receiver<EnvironmentConnectionSnapshot>>,
) -> bool {
    match rx {
        Some(rx) => rx.changed().await.is_ok(),
        None => std::future::pending().await,
    }
}

async fn deadline_elapsed(deadline: Option<Instant>) {
    match deadline {
        Some(at) => tokio::time::sleep_until(at).await,
        None => std::future::pending().await,
    }
}
