//! On-demand Runtime process server running over an inherited private Unix socketpair (ADR-0072,
//! ADR-0081). Builds a single global `RpcRouter<RuntimeAuthorizer>` hosting all Runtime domain
//! services and the private `RuntimeInternalService`.

use std::path::PathBuf;
use std::sync::Arc;

use sigo_bots::BotSnapshotsServiceState;
use sigo_bots::{
    BotSnapshotPublisher, BotSnapshotsRpc, BotsOpenError, BotsRpc, BotsServiceState,
    Config as BotsConfig, SnapshotPublisherConfig,
};
use sigo_channel::session::{MuxSession, SessionOptions, SessionRole};
use sigo_connectors::{ConnectorsRpc, ConnectorsServiceState};
use sigo_model_access::{ModelAccessRpc, ModelAccessServiceState};
#[cfg(unix)]
use sigo_platform::fd::adopt_inherited_fd;
use sigo_protocol::bots::v1::{
    BotSnapshotsServiceServer, BotsServiceServer, bot_snapshots_service, bots_service,
};
use sigo_protocol::connectors::v1::{ConnectorsServiceServer, connectors_service};
use sigo_protocol::model_access::v1::{ModelAccessServiceServer, model_access_service};
use sigo_protocol::routines::v1::{RoutinesServiceServer, routines_service};
use sigo_protocol::runtime::v1::{
    BotEventsRequest, BotEventsResponse, DrainRequest, DrainResponse, FlushSnapshotsRequest,
    FlushSnapshotsResponse, IdleCheckRequest, IdleCheckResponse, PrepareLivePreviewRequest,
    PrepareLivePreviewResponse, RelaySyncRequest, RelaySyncResponse, RuntimeInternalService,
    RuntimeInternalServiceServer, WakeRequest, WakeResponse, WakeSource, WatchRuntimeStateRequest,
    WatchRuntimeStateResponse, WebhookDeliverRequest, WebhookDeliverResponse,
};
use sigo_protocol::skills::v1::{SkillsServiceServer, skills_service};
use sigo_routines::{RoutinesRpc, RoutinesServiceState};
use sigo_rpc::{
    ResponseSink, RpcCall, RpcHandlerFuture, RpcRouter, ServiceDispatcher, StatusCode, Trailer,
};
use sigo_skills::{SkillsRpc, SkillsServiceState};
use sigo_store::StoreError;
use sigo_types::error::{DomainError, IntoDomainError, codes};
use sigo_types::time::SystemClock;
use thiserror::Error;
use tokio::net::UnixStream;
use tokio::sync::{Notify, broadcast, watch};
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

use crate::domain_ports::{
    AccessRevocationEpoch, BotStoreExistsPort, ConnectorsActivityPort, ModelAccessActivityPort,
};
use crate::host_rpc::HostClient;
use crate::namespace::{BOTS_DB_FILE, BotsDatabase, DriftedService, Namespace};
use crate::rpc_auth::{DaemonPeer, RuntimeAuthorizer, RuntimeInternalCtx};
use crate::runtime_ports::{
    BotStoreDirectory, ConnectorsAdapter, ModelAccessAdapter, RoutinesAdapter, SkillsAdapter,
};
use crate::state_publisher::{RuntimeStatePublisher, next_bot_event};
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

struct RuntimeInternalRpc {
    bots: Namespace<BotsServices>,
    routines: Namespace<Arc<RoutinesServiceState>>,
    state_publisher: RuntimeStatePublisher,
    bot_events_notify: Arc<Notify>,
    activity: RuntimeActivityTracker,
    drain_tx: watch::Sender<bool>,
}

impl RuntimeInternalRpc {
    /// Recomputes the next Routine wake. Without readable Bots no Routine can run, so none is due.
    async fn refresh_next_wake(&self) -> Option<i64> {
        self.bots.ready()?;
        self.routines.ready()?.refresh_next_wake().await
    }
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
        let runs_due_work = matches!(
            source,
            RuntimeWakeSource::Schedule | RuntimeWakeSource::ConditionCheck
        );
        match (self.bots.ready(), self.routines.ready()) {
            (Some(_), Some(routines)) if runs_due_work => routines.tick_due_work().await,
            _ => {
                self.refresh_next_wake().await;
            }
        }
        // A wake only helps a Bot turn; repeating it for unreadable Bots would never end.
        let next_wake_at_ms = self
            .activity
            .next_wake_at_ms()
            .filter(|_| self.bots.ready().is_some());
        if let Some(bots) = self.bots.ready() {
            bots.snapshots.schedule_publish_if_key_changed().await;
        }
        self.state_publisher.publish_now().await;
        Ok(WakeResponse {
            accepted: true,
            pid: std::process::id(),
            active_leases: self.activity.active_leases() as u64,
            next_wake_at_ms,
        })
    }

    async fn idle_check(
        &self,
        _caller: RuntimeInternalCtx,
        _request: IdleCheckRequest,
    ) -> Result<IdleCheckResponse, Trailer> {
        let leases = self.activity.active_leases();
        let next_wake = self.refresh_next_wake().await;
        let pending_routines = match self.routines.ready() {
            Some(routines) => routines.has_pending_durable_work().await,
            None => false,
        };
        let pending_bots = match self.bots.ready() {
            Some(bots) => bots
                .state
                .has_pending_durable_work()
                .await
                .map_err(|err| Trailer::error(StatusCode::Internal, "", err.to_string()))?,
            None => false,
        };
        Ok(IdleCheckResponse {
            idle: leases == 0 && !pending_bots && !pending_routines,
            active_leases: leases as u64,
            next_wake_at_ms: next_wake,
        })
    }

    async fn drain(
        &self,
        _caller: RuntimeInternalCtx,
        _request: DrainRequest,
    ) -> Result<DrainResponse, Trailer> {
        self.state_publisher.publish_now().await;
        self.drain_tx.send_replace(true);
        Ok(DrainResponse { drained: true })
    }

    async fn webhook_deliver(
        &self,
        _caller: RuntimeInternalCtx,
        request: WebhookDeliverRequest,
    ) -> Result<WebhookDeliverResponse, Trailer> {
        let response = self
            .routines
            .require()?
            .deliver_relay_webhook_json(&request.delivery_json)
            .await
            .map_err(IntoDomainError::into_domain_error)?;
        self.state_publisher.notify();
        Ok(WebhookDeliverResponse {
            ack: response.ack,
            outcome: response.outcome.as_str().to_owned(),
            delivery_id: response.delivery_id.into_inner(),
            next_wake_at_ms: response.next_wake_at_ms,
        })
    }

    async fn relay_sync(
        &self,
        _caller: RuntimeInternalCtx,
        _request: RelaySyncRequest,
    ) -> Result<RelaySyncResponse, Trailer> {
        let response = self
            .routines
            .require()?
            .sync_relay_webhooks()
            .await
            .map_err(IntoDomainError::into_domain_error)?;
        self.state_publisher.notify();
        Ok(RelaySyncResponse {
            routes_synced: response.routes_synced,
            deliveries_processed: response.deliveries_processed,
            next_wake_at_ms: response.next_wake_at_ms,
        })
    }

    async fn prepare_live_preview(
        &self,
        _caller: RuntimeInternalCtx,
        request: PrepareLivePreviewRequest,
    ) -> Result<PrepareLivePreviewResponse, Trailer> {
        let bots = &self.bots.require()?.state;
        let _lease = self.activity.acquire_lease();
        let invalid_id = |source| {
            sigo_bots::ProofError::InvalidId {
                message: "Invalid OpenLivePreviewRequest.",
                source,
            }
            .into_domain_error()
        };
        let bot_id = request.bot_id.trim().parse().map_err(invalid_id)?;
        let proof_id = request.proof_id.trim().parse().map_err(invalid_id)?;
        let preview = bots
            .prepare_live_preview(&bot_id, &proof_id, request.wake)
            .await
            .map_err(IntoDomainError::into_domain_error)?;
        Ok(crate::preview_conversion::to_response(preview))
    }

    async fn flush_snapshots(
        &self,
        _caller: RuntimeInternalCtx,
        _request: FlushSnapshotsRequest,
    ) -> Result<FlushSnapshotsResponse, Trailer> {
        let flushed = match self.bots.ready() {
            Some(bots) => {
                let resp = bots.snapshots.publish_all_now().await;
                FlushSnapshotsResponse {
                    published: resp.published,
                    bots_published: resp.bots_published,
                }
            }
            None => FlushSnapshotsResponse::default(),
        };
        self.state_publisher.publish_now().await;
        Ok(flushed)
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
        let mut events = self.bots.ready().map(|bots| bots.state.subscribe_events());
        loop {
            let should_ping = tokio::select! {
                () = caller.call().cancelled() => break,
                () = self.bot_events_notify.notified() => true,
                evt = next_bot_event(&mut events) => match evt {
                    Ok(env) => matches!(
                        env.kind.as_str(),
                        "decision_card_updated"
                            | "task_updated"
                            | "bots_updated"
                            | "bot_deleted"
                            | "turn_finished"
                    ),
                    Err(broadcast::error::RecvError::Lagged(_)) => true,
                    Err(broadcast::error::RecvError::Closed) => break,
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

fn migration_blocked(database: &BotsDatabase) -> Option<DomainError> {
    [&database.connectors, &database.routines, &database.skills]
        .into_iter()
        .find_map(Namespace::drift)
        .map(|drift| DomainError::from(drift.clone()))
}

/// Runs the Runtime host over an already-connected private `UnixStream` until drained,
/// parent-disconnected, or signalled.
pub async fn serve_runtime_unix_stream(
    stream: UnixStream,
    config: RuntimeHostConfig,
) -> Result<(), RuntimeHostError> {
    serve_runtime_unix_stream_with_lifecycle(stream, config, RuntimeLifecycle::new()).await
}

async fn open_bots_services(
    config: BotsConfig,
    host: Arc<HostClient>,
) -> Result<BotsServices, RuntimeHostError> {
    let state_dir = config.state_dir.clone();
    let state = Arc::new(BotsServiceState::open(config).await?);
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

/// Runs the Runtime host over an already-connected private `UnixStream` using the supplied
/// [`RuntimeLifecycle`] cancellation hierarchy and [`TaskTracker`].
#[expect(clippy::too_many_lines, reason = "split in SIGO-1258")]
pub async fn serve_runtime_unix_stream_with_lifecycle(
    stream: UnixStream,
    config: RuntimeHostConfig,
    lifecycle: RuntimeLifecycle,
) -> Result<(), RuntimeHostError> {
    let session =
        MuxSession::open_local_unix(stream, SessionRole::Responder, SessionOptions::default())?;
    let host = Arc::new(HostClient::new(session.clone()));
    let database = BotsDatabase::open(&config.state_dir.join(BOTS_DB_FILE))?;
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

    let bots_services = bots_store
        .try_map(async |store| {
            let mut bots_config = BotsConfig::new(
                config.state_dir.clone(),
                config.environment_id.clone(),
                config.environment_name.clone(),
                store,
                Arc::new(activity.clone()),
                lifecycle.active_turns_token.clone(),
                lifecycle.run_supervisor_token.clone(),
                lifecycle.tracker.clone(),
                Arc::<HostClient>::clone(&host),
            )
            .with_migration_blocked(migration_blocked);
            if let Some(state) = model_access_state.ready() {
                bots_config = bots_config
                    .with_model_access(Arc::new(ModelAccessAdapter::new(Arc::clone(state))));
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

    let bot_events_notify = Arc::new(Notify::new());
    let state_publisher = RuntimeStatePublisher::new(
        config.state_dir.clone(),
        config.environment_id.clone(),
        bots_services.ready().map(|bots| Arc::clone(&bots.state)),
        routines_state.ready().map(Arc::clone),
    );
    if let Some(routines) = routines_state.ready() {
        let notify = Arc::clone(&bot_events_notify);
        let publisher = state_publisher.clone();
        routines.set_on_change(Arc::new(move || {
            notify.notify_waiters();
            publisher.notify();
        }));
    }
    if let Some(state) = connectors {
        let publisher = state_publisher.clone();
        state.set_on_change(Arc::new(move || publisher.notify()));
    }

    let (drain_tx, mut drain_rx) = watch::channel(false);
    if let Some(bots) = bots_services.ready() {
        bots.snapshots.spawn_background_loop_tracked(
            &lifecycle.tracker,
            lifecycle.snapshot_publisher_token.clone(),
        );
    }
    state_publisher.spawn_loop(
        &lifecycle.tracker,
        lifecycle.snapshot_publisher_token.clone(),
    );

    let mut router = RpcRouter::new(RuntimeAuthorizer).with_service(
        RuntimeInternalServiceServer::new(RuntimeInternalRpc {
            bots: bots_services.clone(),
            routines: routines_state.clone(),
            state_publisher: state_publisher.clone(),
            bot_events_notify,
            activity,
            drain_tx,
        }),
    );
    router = match &bots_services {
        Namespace::Ready(bots) => router
            .with_service(notifying(
                BotsServiceServer::new(BotsRpc::new(Arc::clone(&bots.state))),
                &state_publisher,
            ))
            .with_service(notifying(
                BotSnapshotsServiceServer::new(BotSnapshotsRpc::new(Arc::new(
                    BotSnapshotsServiceState::new(Arc::clone(&bots.state), bots.snapshots.clone()),
                ))),
                &state_publisher,
            )),
        Namespace::Drifted(drift) => router
            .with_service(DriftedService::new(bots_service::SERVICE_NAME, drift))
            .with_service(DriftedService::new(
                bot_snapshots_service::SERVICE_NAME,
                drift,
            )),
    };
    router = match &model_access_state {
        Namespace::Ready(state) => router.with_service(notifying(
            ModelAccessServiceServer::new(ModelAccessRpc::new(Arc::clone(state))),
            &state_publisher,
        )),
        Namespace::Drifted(drift) => router.with_service(DriftedService::new(
            model_access_service::SERVICE_NAME,
            drift,
        )),
    };
    router = match &routines_state {
        Namespace::Ready(state) => router.with_service(notifying(
            RoutinesServiceServer::new(RoutinesRpc::new(Arc::clone(state))),
            &state_publisher,
        )),
        Namespace::Drifted(drift) => {
            router.with_service(DriftedService::new(routines_service::SERVICE_NAME, drift))
        }
    };
    router = match &skills_state {
        Namespace::Ready(state) => router.with_service(notifying(
            SkillsServiceServer::new(SkillsRpc::new(Arc::clone(state))),
            &state_publisher,
        )),
        Namespace::Drifted(drift) => {
            router.with_service(DriftedService::new(skills_service::SERVICE_NAME, drift))
        }
    };
    router = match &connectors_state {
        Some(Namespace::Ready(state)) => router.with_service(notifying(
            ConnectorsServiceServer::new(ConnectorsRpc::new(Arc::clone(state))),
            &state_publisher,
        )),
        Some(Namespace::Drifted(drift)) => {
            router.with_service(DriftedService::new(connectors_service::SERVICE_NAME, drift))
        }
        None => router,
    };
    let router = Arc::new(router);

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
    sqlite.close();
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
