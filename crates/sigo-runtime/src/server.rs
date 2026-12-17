//! On-demand Runtime process server running over an inherited private Unix socketpair (ADR-0072).

use std::path::PathBuf;
use std::sync::Arc;

use sigo_channel::session::{MuxSession, SessionOptions, SessionRole};
#[cfg(unix)]
use sigo_platform::fd::adopt_inherited_fd;
use sigo_protocol::{
    METHOD_RUNTIME_INTERNAL_BOT_EVENTS, METHOD_RUNTIME_INTERNAL_DRAIN,
    METHOD_RUNTIME_INTERNAL_FLUSH_SNAPSHOTS, METHOD_RUNTIME_INTERNAL_IDLE_CHECK,
    METHOD_RUNTIME_INTERNAL_PREPARE_PREVIEW, METHOD_RUNTIME_INTERNAL_RELAY_SYNC,
    METHOD_RUNTIME_INTERNAL_WAKE, METHOD_RUNTIME_INTERNAL_WEBHOOK_DELIVER,
};
use sigo_rpc::{RpcServer, StatusCode, Trailer};
use sigo_types::time::{Clock, SystemClock};
use thiserror::Error;
use tokio::net::UnixStream;
use tokio::sync::{Notify, watch};

use crate::bots_service::{BotsServiceState, register_bots_handlers};
use crate::connectors::{
    ConnectorHttpClient, ConnectorStore, ConnectorsServiceState, register_connectors_handlers,
};
use crate::files::BotFileStore;
use crate::model_access::{ModelAccessServiceState, register_model_access_handlers};
use crate::proofs::RuntimePreparePreviewRequest;
use crate::routines::{RoutinesServiceState, register_routines_handlers};
use crate::skills::{SkillsServiceState, register_skills_handlers};
use crate::snapshots::{
    BotSnapshotPublisher, BotSnapshotsServiceState, SnapshotPublisherConfig,
    register_bot_snapshots_handlers,
};
use crate::store::BotStore;
use crate::wake::{
    RuntimeActivityTracker, RuntimeDrainResponse, RuntimeIdleCheckResponse, RuntimeWakeRequest,
    RuntimeWakeResponse, RuntimeWakeSource,
};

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
    Store(#[from] sigo_store::StoreError),
    #[error("failed to initialize model access store: {0}")]
    ModelAccess(#[from] crate::model_access::ModelStoreError),
    #[error("failed to attach runtime transport: {0}")]
    Io(#[from] std::io::Error),
    #[error("failed to initialize runtime mux session: {0}")]
    Mux(#[from] sigo_channel::error::MuxError),
}

/// Runs the Runtime host over an already-connected private `UnixStream` until drained,
/// parent-disconnected, or signalled.
pub async fn serve_runtime_unix_stream(
    stream: UnixStream,
    config: RuntimeHostConfig,
) -> Result<(), RuntimeHostError> {
    let store = BotStore::open_in_state_dir(&config.state_dir)?;
    let files = BotFileStore::new(config.state_dir.join("bots"));
    let activity = RuntimeActivityTracker::new();
    let environment_id = config.environment_id.clone();
    let model_access_state = Arc::new(ModelAccessServiceState::open(
        store.clone(),
        &config.state_dir,
        config.environment_id.clone(),
        activity.clone(),
    )?);
    let bots_state = Arc::new(BotsServiceState::new_with_model_access(
        config.environment_id.clone(),
        config.environment_name,
        store.clone(),
        files,
        Some(Arc::clone(&model_access_state)),
        activity.clone(),
    ));
    bots_state.tasks.recover_on_startup();
    {
        let bots_for_readiness = Arc::clone(&bots_state);
        model_access_state.set_on_readiness_changed(Arc::new(move || {
            bots_for_readiness.turns.publish_model_readiness(None);
        }));
    }
    let routines_state = Arc::new(
        RoutinesServiceState::open(
            config.state_dir.clone(),
            config.environment_id,
            store.clone(),
            activity.clone(),
        )
        .map_err(|err| RuntimeHostError::Io(std::io::Error::other(err)))?,
    );

    let bot_events_notify = Arc::new(Notify::new());
    {
        let notify = Arc::clone(&bot_events_notify);
        routines_state.set_on_change(Arc::new(move || {
            notify.notify_waiters();
        }));
    }

    let snapshot_publisher = BotSnapshotPublisher::open(
        config.state_dir.clone(),
        Arc::clone(&bots_state),
        Arc::clone(&routines_state),
        SnapshotPublisherConfig::from_env(),
    )
    .map_err(|err| RuntimeHostError::Io(std::io::Error::other(err)))?;
    let snapshots_state = Arc::new(BotSnapshotsServiceState::new(
        Arc::clone(&bots_state),
        Arc::clone(&routines_state),
        snapshot_publisher.clone(),
    ));

    let connectors_state = match ConnectorStore::open(
        store.sqlite().clone(),
        &config.state_dir,
        environment_id,
    ) {
        Ok(conn_store) => {
            let now_ms = SystemClock.now().0;
            let _ = conn_store.quarantine_unreadable_connections(now_ms);
            match ConnectorHttpClient::new() {
                Ok(http) => Some(Arc::new(ConnectorsServiceState::new(
                    conn_store,
                    http,
                    activity.clone(),
                ))),
                Err(err) => {
                    tracing::warn!(%err, "Connectors HTTP client initialization degraded; Bots remain available.");
                    None
                }
            }
        }
        Err(err) => {
            tracing::warn!(%err, "Connectors store initialization degraded; Bots remain available.");
            None
        }
    };
    if let Some(ref conn_state) = connectors_state {
        bots_state.turns.set_connectors(Arc::clone(conn_state));
    }

    let skills_state = Arc::new(
        SkillsServiceState::open(store.sqlite().clone(), &config.state_dir, activity.clone())
            .map_err(|err| RuntimeHostError::Io(std::io::Error::other(err)))?,
    );
    bots_state.set_skills(Arc::clone(&skills_state));
    bots_state.turns.set_routines(Arc::clone(&routines_state));

    let session =
        MuxSession::open_local_unix(stream, SessionRole::Responder, SessionOptions::default())?;
    let server = RpcServer::new(session.clone()).with_caller_kind("daemon");
    register_bots_handlers(&server, Arc::clone(&bots_state));
    register_bot_snapshots_handlers(&server, Arc::clone(&snapshots_state));
    register_routines_handlers(&server, Arc::clone(&routines_state));
    register_skills_handlers(&server, Arc::clone(&skills_state));
    if let Some(ref conn_state) = connectors_state {
        register_connectors_handlers(&server, Arc::clone(conn_state));
    }
    register_model_access_handlers(&server, Arc::clone(&model_access_state));

    let (drain_tx, mut drain_rx) = watch::channel(false);
    snapshot_publisher.spawn_background_loop(drain_rx.clone());
    register_internal_control_handlers(
        &server,
        store.clone(),
        Arc::clone(&bots_state),
        routines_state,
        snapshot_publisher,
        bot_events_notify,
        activity,
        drain_tx,
    );

    let dispatch = server.spawn_dispatch();

    let mut drained = false;
    #[cfg(unix)]
    {
        use tokio::signal::unix::{SignalKind, signal};
        let mut sigterm = signal(SignalKind::terminate()).ok();
        let mut sigint = signal(SignalKind::interrupt()).ok();
        tokio::select! {
            _ = session.closed() => {}
            _ = async { let _ = drain_rx.wait_for(|&v| v).await; } => {
                drained = true;
            }
            _ = async {
                if let Some(ref mut s) = sigterm {
                    s.recv().await;
                } else {
                    std::future::pending::<()>().await;
                }
            } => {
                session.close("runtime terminated");
            }
            _ = async {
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
            _ = session.closed() => {}
            _ = async { let _ = drain_rx.wait_for(|&v| v).await; } => {
                drained = true;
            }
        }
    }
    if drained {
        // Allow the Drain RPC response trailer to flush cleanly before closing the mux.
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        session.close("runtime drained");
    }

    dispatch.abort();
    bots_state.tasks.shutdown();
    model_access_state.shutdown();
    store.close();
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

#[allow(clippy::too_many_arguments)]
fn register_internal_control_handlers(
    server: &RpcServer,
    store: BotStore,
    bots: Arc<BotsServiceState>,
    routines: Arc<RoutinesServiceState>,
    snapshots: BotSnapshotPublisher,
    bot_events_notify: Arc<Notify>,
    activity: RuntimeActivityTracker,
    drain_tx: watch::Sender<bool>,
) {
    {
        let activity = activity.clone();
        let routines = Arc::clone(&routines);
        server.handle_unary_bytes_to_completion(METHOD_RUNTIME_INTERNAL_WAKE, move |body, _ctx| {
            let activity = activity.clone();
            let routines = Arc::clone(&routines);
            async move {
                let req: RuntimeWakeRequest = serde_json::from_slice(&body).map_err(|err| {
                    Trailer::error(
                        StatusCode::InvalidArgument,
                        "invalid_request",
                        format!("Invalid RuntimeWakeRequest: {err}"),
                    )
                })?;
                activity.record_wake(req.source);
                if matches!(
                    req.source,
                    RuntimeWakeSource::Schedule | RuntimeWakeSource::ConditionCheck
                ) {
                    routines.tick_due_work().await;
                } else {
                    routines.refresh_next_wake();
                }
                let resp = RuntimeWakeResponse {
                    accepted: true,
                    pid: std::process::id(),
                    active_leases: activity.active_leases(),
                    next_wake_at_ms: activity.next_wake_at_ms(),
                };
                serde_json::to_vec(&resp)
                    .map_err(|err| Trailer::error(StatusCode::Internal, "", err.to_string()))
            }
        });
    }

    {
        let routines = Arc::clone(&routines);
        server.handle_unary_bytes_to_completion(
            METHOD_RUNTIME_INTERNAL_WEBHOOK_DELIVER,
            move |body, _ctx| {
                let routines = Arc::clone(&routines);
                async move {
                    let raw_json = std::str::from_utf8(&body).map_err(|err| {
                        Trailer::error(
                            StatusCode::InvalidArgument,
                            "invalid_request",
                            format!("Webhook delivery payload must be UTF-8: {err}"),
                        )
                    })?;
                    let resp = routines.deliver_relay_webhook_json(raw_json).await?;
                    serde_json::to_vec(&resp)
                        .map_err(|err| Trailer::error(StatusCode::Internal, "", err.to_string()))
                }
            },
        );
    }

    {
        let routines = Arc::clone(&routines);
        server.handle_unary_bytes_to_completion(
            METHOD_RUNTIME_INTERNAL_RELAY_SYNC,
            move |_body, _ctx| {
                let routines = Arc::clone(&routines);
                async move {
                    let resp = routines.sync_relay_webhooks().await?;
                    serde_json::to_vec(&resp)
                        .map_err(|err| Trailer::error(StatusCode::Internal, "", err.to_string()))
                }
            },
        );
    }

    {
        let routines = Arc::clone(&routines);
        server.handle_unary_bytes(METHOD_RUNTIME_INTERNAL_IDLE_CHECK, move |_body, _ctx| {
            let store = store.clone();
            let routines = Arc::clone(&routines);
            let activity = activity.clone();
            async move {
                let leases = activity.active_leases();
                let next_wake = routines.refresh_next_wake();
                let pending_routines = routines.has_pending_durable_work();
                let pending_bots =
                    tokio::task::spawn_blocking(move || store.has_pending_durable_work())
                        .await
                        .map_err(|err| Trailer::error(StatusCode::Internal, "", err.to_string()))?
                        .map_err(|err| Trailer::error(StatusCode::Internal, "", err.to_string()))?;
                let resp = RuntimeIdleCheckResponse {
                    idle: leases == 0 && !pending_bots && !pending_routines,
                    active_leases: leases,
                    next_wake_at_ms: next_wake,
                };
                serde_json::to_vec(&resp)
                    .map_err(|err| Trailer::error(StatusCode::Internal, "", err.to_string()))
            }
        });
    }

    {
        let bots = Arc::clone(&bots);
        server.handle_unary_bytes(
            METHOD_RUNTIME_INTERNAL_PREPARE_PREVIEW,
            move |body, _ctx| {
                let bots = Arc::clone(&bots);
                async move {
                    let _lease = bots.activity.acquire_lease();
                    let req: RuntimePreparePreviewRequest =
                        serde_json::from_slice(&body).map_err(|err| {
                            Trailer::error(
                                StatusCode::InvalidArgument,
                                "invalid_request",
                                format!("Invalid RuntimePreparePreviewRequest: {err}"),
                            )
                        })?;
                    let resp =
                        tokio::task::spawn_blocking(move || bots.proofs.prepare_live_preview(req))
                            .await
                            .map_err(|err| {
                                Trailer::error(StatusCode::Internal, "", err.to_string())
                            })??;
                    serde_json::to_vec(&resp)
                        .map_err(|err| Trailer::error(StatusCode::Internal, "", err.to_string()))
                }
            },
        );
    }

    {
        server.handle_unary_bytes_to_completion(
            METHOD_RUNTIME_INTERNAL_FLUSH_SNAPSHOTS,
            move |_body, _ctx| {
                let snapshots = snapshots.clone();
                async move {
                    let resp = snapshots.publish_all_now().await;
                    let summary = serde_json::json!({
                        "published": resp.published,
                        "botsPublished": resp.bots_published,
                    });
                    serde_json::to_vec(&summary)
                        .map_err(|err| Trailer::error(StatusCode::Internal, "", err.to_string()))
                }
            },
        );
    }

    {
        let bots = Arc::clone(&bots);
        let notify = Arc::clone(&bot_events_notify);
        server.handle(
            METHOD_RUNTIME_INTERNAL_BOT_EVENTS,
            Arc::new(move |req_stream, writer, ctx| {
                let bots = Arc::clone(&bots);
                let notify = Arc::clone(&notify);
                Box::pin(async move {
                    let _ = req_stream.recv_bytes().await;
                    let mut rx = bots.turns.subscribe();
                    loop {
                        let should_ping = tokio::select! {
                            () = ctx.cancelled() => break,
                            _ = notify.notified() => true,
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
                        if should_ping && writer.send_bytes(&[1u8]).await.is_err() {
                            break;
                        }
                    }
                    Ok(())
                })
            }),
        );
    }

    {
        server.handle_unary_bytes(METHOD_RUNTIME_INTERNAL_DRAIN, move |_body, _ctx| {
            let drain_tx = drain_tx.clone();
            async move {
                drain_tx.send_replace(true);
                let resp = RuntimeDrainResponse { drained: true };
                serde_json::to_vec(&resp)
                    .map_err(|err| Trailer::error(StatusCode::Internal, "", err.to_string()))
            }
        });
    }
}
