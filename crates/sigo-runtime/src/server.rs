//! On-demand Runtime process server running over an inherited private Unix socketpair (ADR-0072,
//! ADR-0081). Builds a single global `RpcRouter<RuntimeAuthorizer>` hosting all Runtime domain
//! services and the private `RuntimeInternalService`.

use std::path::PathBuf;
use std::sync::Arc;

use sigo_bots::{
    BotSnapshotPublisher, BotsOpenError, BotsServiceState, Config as BotsConfig, OwnerMessages,
    SnapshotPublisherConfig,
};
use sigo_channel::session::{MuxSession, SessionOptions, SessionRole};
use sigo_connectors::ConnectorsServiceState;
use sigo_model_access::ModelAccessServiceState;
#[cfg(unix)]
use sigo_platform::fd::adopt_inherited_fd;
use sigo_routines::RoutinesServiceState;
use sigo_skills::SkillsServiceState;
use sigo_store::{SqliteStore, StoreError};
use sigo_types::error::DomainError;
use sigo_types::time::SystemClock;
use thiserror::Error;
use tokio::net::UnixStream;
use tokio::sync::{Notify, watch};
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

use crate::attempt_terminals_rpc::DaemonAttemptTerminals;
use crate::domain_ports::{
    AccessRevocationEpoch, BotStoreExistsPort, ConnectorsActivityPort, LinkedAccountService,
    ModelAccessActivityPort,
};
use crate::host_rpc::HostClient;
use crate::namespace::{BOTS_DB_FILE, BotsDatabase, Namespace};
use crate::rpc_auth::DaemonPeer;
use crate::runtime_ports::{
    BotStoreDirectory, ConnectorsAdapter, ModelAccessAdapter, RoutinesAdapter, SkillsAdapter,
};
use crate::state_publisher::RuntimeStatePublisher;
use crate::wake::RuntimeActivityTracker;

mod chat_apps;
#[cfg(test)]
mod chat_tests;
mod rpc;

/// Rooted cancellation token hierarchy and [`TaskTracker`] for an on-demand `sigo-runtime`
/// process (ADR-0082 section 4):
/// `runtime_token -> {active_turns_token, attempts_token, snapshot_publisher_token}`.
#[derive(Clone)]
pub struct RuntimeLifecycle {
    pub runtime_token: CancellationToken,
    pub active_turns_token: CancellationToken,
    pub attempts_token: CancellationToken,
    pub snapshot_publisher_token: CancellationToken,
    pub tracker: TaskTracker,
    owner_messages: watch::Sender<Option<OwnerMessages>>,
    accounts_changed: watch::Sender<()>,
    #[cfg(test)]
    telegram: Option<sigo_chat_apps::Telegram>,
    #[cfg(test)]
    lark: Option<sigo_chat_apps::Lark>,
    #[cfg(test)]
    clock: Option<Arc<sigo_types::time::FakeClock>>,
    #[cfg(test)]
    model: Option<Arc<dyn sigo_bots::ModelAccessPort>>,
    #[cfg(test)]
    turns: Arc<std::sync::OnceLock<sigo_bots::TurnEngine>>,
    #[cfg(test)]
    relay: Option<Arc<dyn sigo_service_client::RuntimeRelay>>,
}

impl Default for RuntimeLifecycle {
    fn default() -> Self {
        Self::new()
    }
}

impl RuntimeLifecycle {
    /// In-process callers get a port only while Bots is available in this Runtime.
    pub fn owner_messages(&self) -> watch::Receiver<Option<OwnerMessages>> {
        self.owner_messages.subscribe()
    }

    fn publish_owner_messages(&self, bots: Option<&BotsServices>) {
        self.owner_messages
            .send_replace(bots.map(|bots| bots.state.turns.owner_messages()));
    }

    pub fn new() -> Self {
        let runtime_token = CancellationToken::new();
        Self {
            active_turns_token: runtime_token.child_token(),
            attempts_token: runtime_token.child_token(),
            snapshot_publisher_token: runtime_token.child_token(),
            runtime_token,
            tracker: TaskTracker::new(),
            owner_messages: watch::channel(None).0,
            accounts_changed: watch::channel(()).0,
            #[cfg(test)]
            telegram: None,
            #[cfg(test)]
            lark: None,
            #[cfg(test)]
            clock: None,
            #[cfg(test)]
            model: None,
            #[cfg(test)]
            turns: Arc::default(),
            #[cfg(test)]
            relay: None,
        }
    }
}

/// Configuration for running an on-demand Runtime host process.
#[derive(Debug, Clone)]
pub struct RuntimeHostConfig {
    pub state_dir: PathBuf,
    pub environment_id: sigo_types::id::EnvironmentId,
    pub environment_name: Option<String>,
}

/// Errors emitted while bootstrapping or serving the Runtime host process.
#[derive(Debug, Error)]
pub enum RuntimeHostError {
    #[error("failed to open bots store: {0}")]
    Store(#[from] StoreError),
    #[error("failed to initialize bots services: {0}")]
    Bots(#[from] BotsOpenError),
    #[error("failed to initialize model access store: {0}")]
    ModelAccess(#[from] sigo_model_access::ModelAccessError),
    #[error("failed to attach runtime transport: {0}")]
    Io(#[from] std::io::Error),
    #[error("failed to initialize runtime mux session: {0}")]
    Mux(#[from] sigo_channel::error::MuxError),
}

/// What the Runtime runs on top of the `bots` namespace.
#[derive(Clone)]
struct BotsServices {
    state: Arc<BotsServiceState>,
    snapshots: BotSnapshotPublisher,
}

fn migration_blocked(database: &BotsDatabase) -> Option<DomainError> {
    [
        &database.connectors,
        &database.routines,
        &database.skills,
        &database.chat_apps,
    ]
    .into_iter()
    .find_map(Namespace::drift)
    .map(|drift| DomainError::from(drift.clone()))
}

fn start_publishers(
    config: &RuntimeHostConfig,
    host: &Arc<HostClient>,
    lifecycle: &RuntimeLifecycle,
    bots: Option<&BotsServices>,
    routines: Option<&Arc<RoutinesServiceState>>,
    connectors: Option<&ConnectorsServiceState>,
    sqlite: Option<SqliteStore>,
) -> (Arc<Notify>, RuntimeStatePublisher) {
    let bot_events_notify = Arc::new(Notify::new());
    let state_publisher = RuntimeStatePublisher::new(
        config.state_dir.clone(),
        config.environment_id.clone(),
        bots.map(|bots| Arc::clone(&bots.state)),
        routines.map(Arc::clone),
        sqlite,
    );
    if let Some(routines) = routines {
        let notify = Arc::clone(&bot_events_notify);
        let publisher = state_publisher.clone();
        routines.set_on_change(Arc::new(move || {
            notify.notify_waiters();
            publisher.notify();
        }));
    }
    follow_connections(lifecycle, connectors, bots, state_publisher.clone());

    if let Some(bots) = bots {
        if let Ok(work) = bots.state.local_tasks() {
            lifecycle.tracker.spawn(
                Arc::clone(host).publish_workspace_work(
                    work.attempts.clone(),
                    lifecycle.attempts_token.clone(),
                ),
            );
        }
        bots.snapshots.spawn_background_loop_tracked(
            &lifecycle.tracker,
            lifecycle.snapshot_publisher_token.clone(),
        );
    }
    state_publisher.spawn_loop(
        &lifecycle.tracker,
        lifecycle.snapshot_publisher_token.clone(),
    );

    (bot_events_notify, state_publisher)
}

fn serve_session(
    lifecycle: &RuntimeLifecycle,
    session: &MuxSession,
    router: Arc<sigo_rpc::RpcRouter<crate::rpc_auth::RuntimeAuthorizer>>,
) {
    let session_token = lifecycle.runtime_token.child_token();
    let session = session.clone();
    lifecycle.tracker.spawn(async move {
        router
            .serve_session(session, Arc::new(DaemonPeer), session_token)
            .await;
    });
}

/// Runs the Runtime host over an already-connected private `UnixStream` until drained,
/// parent-disconnected, or signalled.
pub async fn serve_runtime_unix_stream(
    stream: UnixStream,
    config: RuntimeHostConfig,
) -> Result<(), RuntimeHostError> {
    serve_runtime_unix_stream_with_lifecycle(stream, config, RuntimeLifecycle::new()).await
}

async fn resume_schedules(
    lifecycle: &RuntimeLifecycle,
    state_dir: &std::path::Path,
    bots: Option<&BotsServices>,
    routines: Option<&Arc<RoutinesServiceState>>,
) {
    if let (Some(bots), Some(routines)) = (bots, routines) {
        routines.set_turn_starter(Arc::new(crate::runtime_ports::RoutineStarter {
            bots: Arc::downgrade(&bots.state),
            state_dir: state_dir.to_owned(),
        }));
        let mut events = bots.state.subscribe_events();
        routines.resume_schedules().await;
        let routines = Arc::clone(routines);
        let token = lifecycle.runtime_token.clone();
        lifecycle.tracker.spawn(async move {
            use tokio::sync::broadcast::error::RecvError;
            loop {
                let event = tokio::select! {
                    biased;
                    () = token.cancelled() => break,
                    event = events.recv() => event,
                };
                let retry = match event {
                    Err(RecvError::Closed) => break,
                    Err(RecvError::Lagged(_)) => true,
                    Ok(event) => matches!(
                        event.kind.as_str(),
                        "bots_updated"
                            | "model_readiness_updated"
                            | "turn_finished"
                            | "decision_card_updated"
                    ),
                };
                if retry {
                    routines.retry_waiting().await;
                }
            }
        });
    }
}

async fn open_bots_services(
    config: BotsConfig,
    host: Arc<HostClient>,
) -> Result<BotsServices, RuntimeHostError> {
    let state_dir = config.state_dir.clone();
    let state = Arc::new(Box::pin(BotsServiceState::open(config)).await?);
    let revocations = Arc::new(AccessRevocationEpoch::new(&state_dir));
    let snapshots = BotSnapshotPublisher::open(
        state_dir,
        Arc::clone(&state),
        SnapshotPublisherConfig::from_env(),
        revocations,
        host,
    )
    .await
    .map_err(|err| RuntimeHostError::Io(std::io::Error::other(err)))?;
    Ok(BotsServices { state, snapshots })
}

/// Coalesce readiness changes while the previous update is reading the stores.
fn publish_readiness_on_change(
    lifecycle: &RuntimeLifecycle,
    bots: &Arc<BotsServiceState>,
    model_access: &ModelAccessServiceState,
) {
    let changed = Arc::new(Notify::new());
    let notify = Arc::clone(&changed);
    model_access.set_on_readiness_changed(Arc::new(move || notify.notify_one()));
    let bots = Arc::clone(bots);
    let token = lifecycle.runtime_token.clone();
    lifecycle.tracker.spawn(async move {
        loop {
            tokio::select! {
                biased;
                () = token.cancelled() => break,
                () = changed.notified() => bots.publish_model_readiness(None).await,
            }
        }
    });
}

/// Publishes each change of a connection, and lets the turns go on that wait for it. The first look is
/// now, for what happened while no Runtime ran.
fn follow_connections(
    lifecycle: &RuntimeLifecycle,
    connectors: Option<&ConnectorsServiceState>,
    bots: Option<&BotsServices>,
    publisher: RuntimeStatePublisher,
) {
    let changed = Arc::new(Notify::new());
    let notify = Arc::clone(&changed);
    if let Some(connectors) = connectors {
        connectors.set_on_change(Arc::new(move || {
            publisher.notify();
            notify.notify_one();
        }));
    }
    let Some(bots) = bots else {
        return;
    };
    let bots = Arc::clone(&bots.state);
    let token = lifecycle.runtime_token.clone();
    changed.notify_one();
    lifecycle.tracker.spawn(async move {
        loop {
            tokio::select! {
                biased;
                () = token.cancelled() => break,
                () = changed.notified() => bots.turns.settle_connection_waits().await,
            }
        }
    });
}

#[cfg(unix)]
async fn wait_for_signal(signal: Option<tokio::signal::unix::Signal>) {
    if let Some(mut signal) = signal {
        signal.recv().await;
    } else {
        std::future::pending::<()>().await;
    }
}

fn attempt_terminals(
    config: &RuntimeHostConfig,
    lifecycle: &RuntimeLifecycle,
) -> DaemonAttemptTerminals {
    DaemonAttemptTerminals {
        state_dir: config.state_dir.clone(),
        tracker: lifecycle.tracker.clone(),
        stop: lifecycle.attempts_token.clone(),
    }
}

/// Runs the Runtime host over an already-connected private `UnixStream` using the supplied
/// [`RuntimeLifecycle`] cancellation hierarchy and [`TaskTracker`].
pub async fn serve_runtime_unix_stream_with_lifecycle(
    stream: UnixStream,
    config: RuntimeHostConfig,
    lifecycle: RuntimeLifecycle,
) -> Result<(), RuntimeHostError> {
    let session =
        MuxSession::open_local_unix(stream, SessionRole::Responder, SessionOptions::default())?;
    let host = Arc::new(HostClient::new(session.clone()));
    let database = BotsDatabase::open(&config.state_dir.join(BOTS_DB_FILE)).await?;
    let migration_blocked = migration_blocked(&database);
    let sqlite = database.sqlite;
    let bots_store = database.bots;
    let activity = RuntimeActivityTracker::new();
    let model_access_state = database
        .model_access
        .try_map(async |()| {
            ModelAccessServiceState::open(
                sigo_model_access::Config::new(
                    config.environment_id.clone(),
                    config.state_dir.clone(),
                    lifecycle.tracker.clone(),
                    sigo_bots::cli_sees_images,
                ),
                sqlite.clone(),
                Arc::new(BotStoreExistsPort::new(bots_store.clone())),
                Arc::new(ModelAccessActivityPort::new(activity.clone())),
            )
            .await
            .map(Arc::new)
        })
        .await?;
    let routines_state = database
        .routines
        .try_map(async |()| {
            RoutinesServiceState::open(sigo_routines::Config::new(
                config.state_dir.clone(),
                config.environment_id.clone(),
                sqlite.clone(),
                Arc::new(activity.clone()),
                Arc::new(BotStoreDirectory::new(bots_store.clone())),
                Arc::<HostClient>::clone(&host),
            ))
            .await
            .map(Arc::new)
            .map_err(|err| RuntimeHostError::Io(std::io::Error::other(err)))
        })
        .await?;
    let connectors_state = database
        .connectors
        .try_map(async |()| {
            ConnectorsServiceState::open(
                sigo_connectors::Config::new(
                    config.environment_id.clone(),
                    config.state_dir.clone(),
                    lifecycle.tracker.clone(),
                    Arc::new(LinkedAccountService::new(Arc::<HostClient>::clone(&host))),
                )
                .with_clock(Arc::new(SystemClock)),
                sqlite.clone(),
                Arc::new(ConnectorsActivityPort::new(activity.clone())),
            )
            .await
            .map(Arc::new)
        })
        .await
        .inspect_err(|err| {
            tracing::warn!(%err, "Connectors initialization degraded; Bots remain available.");
        })
        .ok();
    let connectors = connectors_state.as_ref().and_then(Namespace::ready);
    let skills_state = database
        .skills
        .try_map(async |()| {
            SkillsServiceState::open(sigo_skills::Config::new(
                config.state_dir.clone(),
                sqlite.clone(),
                Arc::new(activity.clone()),
                Arc::new(sigo_bots::BotSkillsEventSink),
            ))
            .await
            .map(Arc::new)
            .map_err(|err| RuntimeHostError::Io(std::io::Error::other(err)))
        })
        .await?;

    let opened_chat_apps = Arc::new(std::sync::OnceLock::new());
    let bots_services = bots_store
        .try_map(async |store| {
            let terminals = Arc::new(attempt_terminals(&config, &lifecycle));
            let mut bots_config = BotsConfig::new(
                config.state_dir.clone(),
                config.environment_id.clone(),
                config.environment_name.clone(),
                store,
                Arc::new(activity.clone()),
                lifecycle.active_turns_token.clone(),
                lifecycle.attempts_token.clone(),
                lifecycle.tracker.clone(),
                Arc::<HostClient>::clone(&host),
            )
            .with_migration_blocked(migration_blocked)
            .with_cli_session_folders(sigo_bots::CliSessionFolders::of_user())
            .with_attempt_terminals(Arc::<DaemonAttemptTerminals>::clone(&terminals))
            .with_attempt_work(terminals);
            bots_config.workspace_work = Some(Arc::<HostClient>::clone(&host));
            bots_config.relay = Some(Arc::<HostClient>::clone(&host));
            if database.chat_apps.ready().is_some() {
                bots_config.migration = Some(chat_apps::migration(&lifecycle, &opened_chat_apps));
            }
            if let Some(state) = model_access_state.ready() {
                bots_config = bots_config
                    .with_model_access(Arc::new(ModelAccessAdapter::new(Arc::clone(state))));
            }
            #[cfg(test)]
            {
                bots_config = chat_tests::in_a_test(bots_config, lifecycle.model.as_ref());
                bots_config.relay = lifecycle.relay.clone().or(bots_config.relay);
            }
            if let Some(state) = skills_state.ready() {
                bots_config =
                    bots_config.with_skills(Arc::new(SkillsAdapter::new(Arc::clone(state))));
            }
            if let Some(state) = routines_state.ready() {
                bots_config =
                    bots_config.with_routines(Arc::new(RoutinesAdapter::new(Arc::clone(state))));
            }
            if let Some(state) = connectors {
                bots_config = bots_config
                    .with_connectors(Arc::new(ConnectorsAdapter::new(Arc::clone(state))));
            }
            open_bots_services(bots_config, Arc::clone(&host)).await
        })
        .await?;
    if let (Some(bots), Some(model_access)) = (bots_services.ready(), model_access_state.ready()) {
        publish_readiness_on_change(&lifecycle, &bots.state, model_access);
    }

    #[cfg(test)]
    if let Some(bots) = bots_services.ready() {
        let _ = lifecycle.turns.set(bots.state.turns.clone());
    }
    lifecycle.publish_owner_messages(bots_services.ready());
    let (bot_events_notify, state_publisher) = start_publishers(
        &config,
        &host,
        &lifecycle,
        bots_services.ready(),
        routines_state.ready(),
        connectors.map(Arc::as_ref),
        database.chat_apps.ready().map(|()| sqlite.clone()),
    );
    resume_schedules(
        &lifecycle,
        &config.state_dir,
        bots_services.ready(),
        routines_state.ready(),
    )
    .await;
    let (drain_tx, mut drain_rx) = watch::channel(false);
    let chat_apps = database
        .chat_apps
        .try_map(async |()| {
            chat_apps::open(
                sqlite.clone(),
                &config,
                &lifecycle,
                activity.clone(),
                bots_services.ready(),
                state_publisher.clone(),
                Arc::<HostClient>::clone(&host),
            )
            .await
        })
        .await
        .map_err(|err| RuntimeHostError::Io(std::io::Error::other(err)))?;
    if let Some(chat_apps) = chat_apps.ready() {
        let _ = opened_chat_apps.set(chat_apps.downgrade());
    }
    let router = rpc::router(
        &bots_services,
        &routines_state,
        &model_access_state,
        &skills_state,
        connectors_state.as_ref(),
        &chat_apps,
        &state_publisher,
        bot_events_notify,
        activity,
        drain_tx,
    );

    serve_session(&lifecycle, &session, router);

    let mut drained = false;
    #[cfg(unix)]
    {
        use tokio::signal::unix::{SignalKind, signal};
        let sigterm = signal(SignalKind::terminate()).ok();
        let sigint = signal(SignalKind::interrupt()).ok();
        tokio::select! {
            biased;
            () = lifecycle.runtime_token.cancelled() => {
                session.close("runtime cancelled");
            }
            _ = session.closed() => {}
            () = async { let _ = drain_rx.wait_for(|&v| v).await; } => {
                drained = true;
            }
            () = wait_for_signal(sigterm) => {
                session.close("runtime terminated");
            }
            () = wait_for_signal(sigint) => {
                session.close("runtime interrupted");
            }
        }
    }
    #[cfg(not(unix))]
    {
        tokio::select! {
            biased;
            () = lifecycle.runtime_token.cancelled() => {
                session.close("runtime cancelled");
            }
            _ = session.closed() => {}
            _ = async { let _ = drain_rx.wait_for(|&v| v).await; } => {
                drained = true;
            }
        }
    }
    if drained {
        lifecycle.active_turns_token.cancel();
        lifecycle.attempts_token.cancel();
        lifecycle.snapshot_publisher_token.cancel();
        // Allow the Drain RPC response trailer to flush cleanly before closing the mux.
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        session.close("runtime drained");
    }

    lifecycle.owner_messages.send_replace(None);
    lifecycle.runtime_token.cancel();
    if let Some(bots) = bots_services.ready() {
        let _ = tokio::time::timeout(
            std::time::Duration::from_secs(2),
            bots.state.wait_for_active_turns(),
        )
        .await;
        bots.state.shutdown();
    }
    if let Some(model_access) = model_access_state.ready() {
        model_access.shutdown();
    }
    state_publisher.publish_now().await;
    lifecycle.tracker.close();
    lifecycle.tracker.wait().await;
    sqlite.close_async().await;
    if drained {
        sigo_host_state::set_routine_recovery(&config.state_dir, false)?;
    }
    Ok(())
}

/// Runs the Runtime host by adopting an inherited Unix socketpair file descriptor (`--fd`).
#[cfg(unix)]
pub async fn serve_runtime_inherited_fd(
    fd: i32,
    config: RuntimeHostConfig,
) -> Result<(), RuntimeHostError> {
    let fd = u32::try_from(fd).ok().filter(|&fd| fd > 2).ok_or_else(|| {
        std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "Invalid inherited runtime file descriptor.",
        )
    })?;
    let std_stream = std::os::unix::net::UnixStream::from(adopt_inherited_fd(fd)?);
    std_stream.set_nonblocking(true)?;
    let tokio_stream = UnixStream::from_std(std_stream)?;
    tracing::info!(pid = std::process::id(), "Runtime process started");
    let outcome = serve_runtime_unix_stream(tokio_stream, config).await;
    match &outcome {
        Ok(()) => tracing::info!("Runtime process stopped"),
        Err(err) => tracing::error!(%err, "Runtime process failed"),
    }
    outcome
}
