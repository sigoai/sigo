//! On-demand Runtime process server running over an inherited private Unix socketpair (ADR-0072,
//! ADR-0081). Builds a single global `RpcRouter<RuntimeAuthorizer>` hosting all Runtime domain
//! services and the private `RuntimeInternalService`.

use std::path::PathBuf;
use std::sync::Arc;

use sigo_bots::BotSnapshotsServiceState;
use sigo_bots::{
    BotSnapshotPublisher, BotSnapshotsRpc, BotsOpenError, BotsRpc, BotsServiceState, BotsStore,
    Config as BotsConfig, SnapshotPublisherConfig,
};
use sigo_channel::session::{MuxSession, SessionOptions, SessionRole};
use sigo_connectors::{ConnectorsRpc, ConnectorsServiceState};
use sigo_model_access::{ModelAccessRpc, ModelAccessServiceState};
#[cfg(unix)]
use sigo_platform::fd::adopt_inherited_fd;
use sigo_protocol::bots::v1::{BotSnapshotsServiceServer, BotsServiceServer};
use sigo_protocol::connectors::v1::ConnectorsServiceServer;
use sigo_protocol::model_access::v1::ModelAccessServiceServer;
use sigo_protocol::routines::v1::RoutinesServiceServer;
use sigo_protocol::runtime::v1::{
    BotEventsRequest, BotEventsResponse, DrainRequest, DrainResponse, FlushSnapshotsRequest,
    FlushSnapshotsResponse, IdleCheckRequest, IdleCheckResponse, PrepareLivePreviewRequest,
    PrepareLivePreviewResponse, RelaySyncRequest, RelaySyncResponse, RuntimeInternalService,
    RuntimeInternalServiceServer, WakeRequest, WakeResponse, WakeSource, WatchRuntimeStateRequest,
    WatchRuntimeStateResponse, WebhookDeliverRequest, WebhookDeliverResponse,
};
use sigo_protocol::skills::v1::SkillsServiceServer;
use sigo_routines::{RoutinesRpc, RoutinesServiceState};
use sigo_rpc::{
    ResponseSink, RpcCall, RpcHandlerFuture, RpcRouter, ServiceDispatcher, StatusCode, Trailer,
};
use sigo_skills::{SkillsRpc, SkillsServiceState};
use sigo_store::{SchemaPlan, SqliteStore, StoreError, rehearse_and_apply};
use sigo_types::error::codes;
use sigo_types::time::SystemClock;
use thiserror::Error;
use tokio::net::UnixStream;
use tokio::sync::{Notify, watch};
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

use crate::domain_ports::{
    AccessRevocationEpoch, BotStoreExistsPort, ConnectorsActivityPort, ModelAccessActivityPort,
};
use crate::rpc_auth::{DaemonPeer, RuntimeAuthorizer, RuntimeInternalCtx};
use crate::runtime_ports::{
    BotStoreDirectory, ConnectorsAdapter, ModelAccessAdapter, RoutinesAdapter, SkillsAdapter,
};
use crate::state_publisher::RuntimeStatePublisher;
use crate::wake::{RuntimeActivityTracker, RuntimeWakeSource};

/// Rooted cancellation token hierarchy and [`TaskTracker`] for an on-demand `sigo-runtime`
/// process (ADR-0082 section 4):
/// `runtime_token -> {active_turns_token, run_supervisor_token, snapshot_publisher_token}`.
#[derive(Clone)]
pub struct RuntimeLifecycle {
    pub runtime_token: CancellationToken,
    pub active_turns_token: CancellationToken,
    pub run_supervisor_token: CancellationToken,
    pub snapshot_publisher_token: CancellationToken,
    pub tracker: TaskTracker,
}

impl Default for RuntimeLifecycle {
    fn default() -> Self {
        Self::new()
    }
}

impl RuntimeLifecycle {
    pub fn new() -> Self {
        let runtime_token = CancellationToken::new();
        Self {
            active_turns_token: runtime_token.child_token(),
            run_supervisor_token: runtime_token.child_token(),
            snapshot_publisher_token: runtime_token.child_token(),
            runtime_token,
            tracker: TaskTracker::new(),
        }
    }
}

/// Configuration for running an on-demand Runtime host process.
#[derive(Debug, Clone)]
pub struct RuntimeHostConfig {
    pub state_dir: PathBuf,
    pub environment_id: String,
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

struct RuntimeInternalRpc {
    bots: Arc<BotsServiceState>,
    routines: Arc<RoutinesServiceState>,
    snapshots: BotSnapshotPublisher,
    state_publisher: RuntimeStatePublisher,
    bot_events_notify: Arc<Notify>,
    activity: RuntimeActivityTracker,
    drain_tx: watch::Sender<bool>,
}

impl RuntimeInternalService<RuntimeAuthorizer> for RuntimeInternalRpc {
    async fn wake(
        &self,
        _caller: RuntimeInternalCtx,
        request: WakeRequest,
    ) -> Result<WakeResponse, Trailer> {
        let source = WakeSource::try_from(request.source)
            .ok()
            .and_then(|src| RuntimeWakeSource::try_from(src).ok())
            .ok_or_else(|| {
                Trailer::error(
                    StatusCode::InvalidArgument,
                    codes::INVALID_REQUEST,
                    "Invalid WakeSource.",
                )
            })?;
        if matches!(
            source,
            RuntimeWakeSource::Schedule | RuntimeWakeSource::ConditionCheck
        ) {
            self.routines.tick_due_work().await;
        } else {
            self.routines.refresh_next_wake();
        }
        self.snapshots.schedule_publish_if_key_changed();
        self.state_publisher.publish_now();
        Ok(WakeResponse {
            accepted: true,
            pid: std::process::id(),
            active_leases: self.activity.active_leases() as u64,
            next_wake_at_ms: self.activity.next_wake_at_ms(),
        })
    }

    async fn idle_check(
        &self,
        _caller: RuntimeInternalCtx,
        _request: IdleCheckRequest,
    ) -> Result<IdleCheckResponse, Trailer> {
        let leases = self.activity.active_leases();
        let next_wake = self.routines.refresh_next_wake();
        let pending_routines = self.routines.has_pending_durable_work();
        let bots = Arc::clone(&self.bots);
        let pending_bots = tokio::task::spawn_blocking(move || bots.has_pending_durable_work())
            .await
            .map_err(|err| Trailer::error(StatusCode::Internal, "", err.to_string()))?
            .map_err(|err| Trailer::error(StatusCode::Internal, "", err.to_string()))?;
        Ok(IdleCheckResponse {
            idle: leases == 0 && !pending_bots && !pending_routines,
            active_leases: leases as u64,
            next_wake_at_ms: next_wake,
        })
    }

    fn drain(
        &self,
        _caller: RuntimeInternalCtx,
        _request: DrainRequest,
    ) -> impl Future<Output = Result<DrainResponse, Trailer>> + Send {
        std::future::ready({
            self.state_publisher.publish_now();
            self.drain_tx.send_replace(true);
            Ok(DrainResponse { drained: true })
        })
    }

    async fn webhook_deliver(
        &self,
        _caller: RuntimeInternalCtx,
        request: WebhookDeliverRequest,
    ) -> Result<WebhookDeliverResponse, Trailer> {
        let response = self
            .routines
            .deliver_relay_webhook_json(&request.delivery_json)
            .await?;
        self.state_publisher.notify();
        Ok(response)
    }

    async fn relay_sync(
        &self,
        _caller: RuntimeInternalCtx,
        _request: RelaySyncRequest,
    ) -> Result<RelaySyncResponse, Trailer> {
        let response = self.routines.sync_relay_webhooks().await?;
        self.state_publisher.notify();
        Ok(response)
    }

    async fn prepare_live_preview(
        &self,
        _caller: RuntimeInternalCtx,
        request: PrepareLivePreviewRequest,
    ) -> Result<PrepareLivePreviewResponse, Trailer> {
        let bots = Arc::clone(&self.bots);
        let _lease = self.activity.acquire_lease();
        tokio::task::spawn_blocking(move || bots.prepare_live_preview(&request))
            .await
            .map_err(|err| Trailer::error(StatusCode::Internal, "", err.to_string()))?
    }

    async fn flush_snapshots(
        &self,
        _caller: RuntimeInternalCtx,
        _request: FlushSnapshotsRequest,
    ) -> Result<FlushSnapshotsResponse, Trailer> {
        let resp = self.snapshots.publish_all_now().await;
        self.state_publisher.publish_now();
        Ok(FlushSnapshotsResponse {
            published: resp.published,
            bots_published: resp.bots_published,
        })
    }

    async fn watch_runtime_state(
        &self,
        caller: RuntimeInternalCtx,
        _request: WatchRuntimeStateRequest,
        responses: ResponseSink<WatchRuntimeStateResponse>,
    ) -> Result<(), Trailer> {
        let mut rx = self.state_publisher.subscribe();
        let mut previous: Option<sigo_protocol::runtime::v1::RuntimeStateSnapshot> = None;
        loop {
            let current = rx.borrow_and_update().clone();
            if let Some(snapshot) = current {
                let should_send = previous
                    .as_ref()
                    .is_none_or(|prev| prev.revision != snapshot.revision);
                if should_send {
                    let update = RuntimeStatePublisher::delta_from(previous.as_ref(), &snapshot);
                    if responses.send(&update).await.is_err() {
                        break;
                    }
                    previous = Some(snapshot);
                }
            }
            tokio::select! {
                biased;
                () = caller.call().cancelled() => break,
                changed = rx.changed() => {
                    if changed.is_err() {
                        break;
                    }
                }
            }
        }
        Ok(())
    }

    async fn bot_events(
        &self,
        caller: RuntimeInternalCtx,
        _request: BotEventsRequest,
        responses: ResponseSink<BotEventsResponse>,
    ) -> Result<(), Trailer> {
        let mut rx = self.bots.subscribe_events();
        loop {
            let should_ping = tokio::select! {
                () = caller.call().cancelled() => break,
                () = self.bot_events_notify.notified() => true,
                evt = rx.recv() => match evt {
                    Ok(env) => matches!(
                        env.kind.as_str(),
                        "decision_card_updated"
                            | "task_updated"
                            | "bots_updated"
                            | "bot_deleted"
                            | "turn_finished"
                    ),
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => true,
                    Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                },
            };
            if should_ping && responses.send(&BotEventsResponse {}).await.is_err() {
                break;
            }
        }
        Ok(())
    }
}

struct NotifyingDispatcher<S> {
    inner: S,
    publisher: RuntimeStatePublisher,
}

fn notifying<S>(inner: S, publisher: &RuntimeStatePublisher) -> NotifyingDispatcher<S> {
    NotifyingDispatcher {
        inner,
        publisher: publisher.clone(),
    }
}

impl<S: ServiceDispatcher<RuntimeAuthorizer>> ServiceDispatcher<RuntimeAuthorizer>
    for NotifyingDispatcher<S>
{
    fn service_name(&self) -> &'static str {
        self.inner.service_name()
    }

    fn dispatch(
        &self,
        method: &str,
        authorizer: &RuntimeAuthorizer,
        caller: &DaemonPeer,
        call: RpcCall,
    ) -> Result<Option<RpcHandlerFuture>, Trailer> {
        let publisher = self.publisher.clone();
        let inner = self.inner.dispatch(method, authorizer, caller, call)?;
        Ok(inner.map(|future| -> RpcHandlerFuture {
            Box::pin(async move {
                let outcome = future.await;
                publisher.notify();
                outcome
            })
        }))
    }
}

fn apply_schema_plans(sqlite: &SqliteStore, plans: &[SchemaPlan]) -> Result<(), StoreError> {
    let db_path = sqlite.path().to_path_buf();
    let plans: Vec<SchemaPlan> = plans.to_vec();
    sqlite.write(move |conn| {
        for plan in &plans {
            rehearse_and_apply(&db_path, conn, plan)?;
        }
        Ok(())
    })
}

/// Runs the Runtime host over an already-connected private `UnixStream` until drained,
/// parent-disconnected, or signalled.
pub async fn serve_runtime_unix_stream(
    stream: UnixStream,
    config: RuntimeHostConfig,
) -> Result<(), RuntimeHostError> {
    serve_runtime_unix_stream_with_lifecycle(stream, config, RuntimeLifecycle::new()).await
}

/// Runs the Runtime host over an already-connected private `UnixStream` using the supplied
/// [`RuntimeLifecycle`] cancellation hierarchy and [`TaskTracker`].
pub async fn serve_runtime_unix_stream_with_lifecycle(
    stream: UnixStream,
    config: RuntimeHostConfig,
    lifecycle: RuntimeLifecycle,
) -> Result<(), RuntimeHostError> {
    let bots_store = BotsStore::open_in_state_dir(&config.state_dir)?;
    let sqlite = bots_store.sqlite().clone();
    apply_schema_plans(
        &sqlite,
        &[sigo_routines::schema_plan(), sigo_skills::schema_plan()],
    )?;
    let activity = RuntimeActivityTracker::new();
    let environment_id_value =
        sigo_types::id::EnvironmentId::try_from(config.environment_id.clone()).map_err(|err| {
            RuntimeHostError::Io(std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                err.to_string(),
            ))
        })?;
    let model_access_state = Arc::new(ModelAccessServiceState::open(
        sigo_model_access::Config::new(
            environment_id_value.clone(),
            config.state_dir.clone(),
            lifecycle.tracker.clone(),
        ),
        sqlite.clone(),
        Arc::new(BotStoreExistsPort::new(bots_store.clone())),
        Arc::new(ModelAccessActivityPort::new(activity.clone())),
    )?);
    let routines_state = Arc::new(
        RoutinesServiceState::open(sigo_routines::Config::new(
            config.state_dir.clone(),
            config.environment_id.clone(),
            sqlite.clone(),
            Arc::new(activity.clone()),
            Arc::new(BotStoreDirectory::new(bots_store.clone())),
        ))
        .map_err(|err| RuntimeHostError::Io(std::io::Error::other(err)))?,
    );
    let connectors_state = match ConnectorsServiceState::open(
        sigo_connectors::Config::new(
            environment_id_value,
            config.state_dir.clone(),
            lifecycle.tracker.clone(),
        )
        .with_clock(Arc::new(SystemClock)),
        sqlite.clone(),
        Arc::new(ConnectorsActivityPort::new(activity.clone())),
    ) {
        Ok(conn_state) => Some(Arc::new(conn_state)),
        Err(err) => {
            tracing::warn!(%err, "Connectors initialization degraded; Bots remain available.");
            None
        }
    };
    let skills_state = Arc::new(
        SkillsServiceState::open(sigo_skills::Config::new(
            config.state_dir.clone(),
            sqlite.clone(),
            Arc::new(activity.clone()),
            Arc::new(sigo_bots::BotSkillsEventSink),
        ))
        .map_err(|err| RuntimeHostError::Io(std::io::Error::other(err)))?,
    );

    let mut bots_config = BotsConfig::new(
        config.state_dir.clone(),
        config.environment_id.clone(),
        config.environment_name.clone(),
        bots_store.clone(),
        Arc::new(activity.clone()),
        lifecycle.active_turns_token.clone(),
        lifecycle.run_supervisor_token.clone(),
        lifecycle.tracker.clone(),
    )
    .with_model_access(Arc::new(ModelAccessAdapter::new(Arc::clone(
        &model_access_state,
    ))))
    .with_skills(Arc::new(SkillsAdapter::new(Arc::clone(&skills_state))))
    .with_routines(Arc::new(RoutinesAdapter::new(Arc::clone(&routines_state))));
    if let Some(ref conn_state) = connectors_state {
        bots_config =
            bots_config.with_connectors(Arc::new(ConnectorsAdapter::new(Arc::clone(conn_state))));
    }
    let bots_state = Arc::new(BotsServiceState::open(bots_config)?);
    {
        let bots_for_readiness = Arc::clone(&bots_state);
        model_access_state.set_on_readiness_changed(Arc::new(move || {
            bots_for_readiness.publish_model_readiness(None);
        }));
    }

    let bot_events_notify = Arc::new(Notify::new());
    let state_publisher = RuntimeStatePublisher::new(
        config.state_dir.clone(),
        config.environment_id.clone(),
        Arc::clone(&bots_state),
        Arc::clone(&routines_state),
    );
    {
        let notify = Arc::clone(&bot_events_notify);
        let publisher = state_publisher.clone();
        routines_state.set_on_change(Arc::new(move || {
            notify.notify_waiters();
            publisher.notify();
        }));
    }
    if let Some(conn_state) = &connectors_state {
        let publisher = state_publisher.clone();
        conn_state.set_on_change(Arc::new(move || publisher.publish_now()));
    }

    let snapshot_publisher = BotSnapshotPublisher::open(
        config.state_dir.clone(),
        Arc::clone(&bots_state),
        SnapshotPublisherConfig::from_env(),
        Arc::new(AccessRevocationEpoch::new(&config.state_dir)),
    )
    .map_err(|err| RuntimeHostError::Io(std::io::Error::other(err)))?;
    let snapshots_state = Arc::new(BotSnapshotsServiceState::new(
        Arc::clone(&bots_state),
        snapshot_publisher.clone(),
    ));

    let (drain_tx, mut drain_rx) = watch::channel(false);
    snapshot_publisher.spawn_background_loop_tracked(
        &lifecycle.tracker,
        lifecycle.snapshot_publisher_token.clone(),
    );
    state_publisher.spawn_loop(
        &lifecycle.tracker,
        lifecycle.snapshot_publisher_token.clone(),
        bots_state.subscribe_events(),
    );

    let mut router = RpcRouter::new(RuntimeAuthorizer)
        .with_service(notifying(
            BotsServiceServer::new(BotsRpc::new(Arc::clone(&bots_state))),
            &state_publisher,
        ))
        .with_service(notifying(
            BotSnapshotsServiceServer::new(BotSnapshotsRpc::new(snapshots_state)),
            &state_publisher,
        ))
        .with_service(notifying(
            ModelAccessServiceServer::new(ModelAccessRpc::new(Arc::clone(&model_access_state))),
            &state_publisher,
        ))
        .with_service(notifying(
            RoutinesServiceServer::new(RoutinesRpc::new(Arc::clone(&routines_state))),
            &state_publisher,
        ))
        .with_service(notifying(
            SkillsServiceServer::new(SkillsRpc::new(skills_state)),
            &state_publisher,
        ))
        .with_service(RuntimeInternalServiceServer::new(RuntimeInternalRpc {
            bots: Arc::clone(&bots_state),
            routines: routines_state,
            snapshots: snapshot_publisher,
            state_publisher: state_publisher.clone(),
            bot_events_notify,
            activity,
            drain_tx,
        }));
    if let Some(conn_state) = connectors_state {
        router = router.with_service(notifying(
            ConnectorsServiceServer::new(ConnectorsRpc::new(conn_state)),
            &state_publisher,
        ));
    }
    let router = Arc::new(router);

    let session =
        MuxSession::open_local_unix(stream, SessionRole::Responder, SessionOptions::default())?;
    let rpc_session_token = lifecycle.runtime_token.child_token();
    {
        let session = session.clone();
        let router = Arc::clone(&router);
        let session_token = rpc_session_token.clone();
        lifecycle.tracker.spawn(async move {
            router
                .serve_session(session, Arc::new(DaemonPeer), session_token)
                .await;
        });
    }

    let mut drained = false;
    #[cfg(unix)]
    {
        use tokio::signal::unix::{SignalKind, signal};
        let mut sigterm = signal(SignalKind::terminate()).ok();
        let mut sigint = signal(SignalKind::interrupt()).ok();
        tokio::select! {
            biased;
            () = lifecycle.runtime_token.cancelled() => {
                session.close("runtime cancelled");
            }
            _ = session.closed() => {}
            () = async { let _ = drain_rx.wait_for(|&v| v).await; } => {
                drained = true;
            }
            () = async {
                if let Some(ref mut s) = sigterm {
                    s.recv().await;
                } else {
                    std::future::pending::<()>().await;
                }
            } => {
                session.close("runtime terminated");
            }
            () = async {
                if let Some(ref mut s) = sigint {
                    s.recv().await;
                } else {
                    std::future::pending::<()>().await;
                }
            } => {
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
        lifecycle.run_supervisor_token.cancel();
        lifecycle.snapshot_publisher_token.cancel();
        // Allow the Drain RPC response trailer to flush cleanly before closing the mux.
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        session.close("runtime drained");
    }

    lifecycle.runtime_token.cancel();
    let _ = tokio::time::timeout(
        std::time::Duration::from_secs(2),
        bots_state.wait_for_active_turns(),
    )
    .await;
    bots_state.shutdown();
    model_access_state.shutdown();
    state_publisher.publish_now();
    lifecycle.tracker.close();
    lifecycle.tracker.wait().await;
    bots_store.close();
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
