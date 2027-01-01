//! Private Runtime control RPCs and the router for externally forwarded services.

use std::path::PathBuf;
use std::sync::Arc;

use sigo_bots::{BotSnapshotsRpc, BotSnapshotsServiceState, BotsRpc, TasksRpc};
use sigo_connectors::{ConnectorsRpc, ConnectorsServiceState};
use sigo_model_access::{ModelAccessRpc, ModelAccessServiceState};
use sigo_protocol::bots::v1::{
    BotSnapshotsServiceServer, BotsServiceServer, bot_snapshots_service, bots_service,
};
use sigo_protocol::connectors::v2::{ConnectorsServiceServer, connectors_service};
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
use sigo_store::MigrationDrift;
use sigo_types::error::{DomainError, IntoDomainError, codes};
use sigo_types::id::{AttemptId, IdError};
use tokio::sync::{Notify, broadcast, watch};

mod preview;

use super::BotsServices;
use crate::namespace::Namespace;
use crate::rpc_auth::{DaemonPeer, RuntimeAuthorizer, RuntimeInternalCtx};
use crate::state_publisher::{RuntimeStatePublisher, next_bot_event};
use crate::wake::{RuntimeActivityTracker, RuntimeWakeSource};
use sigo_protocol::tasks::v1::{TasksServiceServer, tasks_service};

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
    async fn start_workspace_task(
        &self,
        _: RuntimeInternalCtx,
        request: sigo_protocol::runtime::v1::StartWorkspaceTaskRequest,
    ) -> Result<sigo_protocol::runtime::v1::StartWorkspaceTaskResponse, Trailer> {
        let bots = self.bots.ready().ok_or_else(|| {
            Trailer::error(
                StatusCode::Unavailable,
                codes::RUNTIME_UNAVAILABLE,
                "Sigo cannot open Attempt storage. Check the Computer service and try again.",
            )
        })?;
        let evidence = bots.state.evidence_capture()?;
        let invalid = |_| {
            Trailer::error(
                StatusCode::InvalidArgument,
                codes::INVALID_REQUEST,
                "Invalid Task or agent identity.",
            )
        };
        if request.recovery_generation <= 0 {
            return Err(Trailer::error(
                StatusCode::FailedPrecondition,
                codes::INVALID_REQUEST,
                "Update the Computer service and refresh the Task.",
            ));
        }
        let directory = PathBuf::from(request.directory);
        if !directory.is_absolute() {
            return Err(Trailer::error(
                StatusCode::InvalidArgument,
                codes::INVALID_REQUEST,
                "The directory of the agent must be an absolute path.",
            ));
        }
        let start = sigo_bots::WorkspaceStart {
            recovery_generation: request.recovery_generation,
            service: request.service,
            account: request.account_id.parse().map_err(invalid)?,
            workspace: request.workspace_id.parse().map_err(invalid)?,
            task: request.task_id.parse().map_err(invalid)?,
            environment: request.environment_id.parse().map_err(invalid)?,
            agent: request.agent_name,
            title: request.title,
            description: request.description,
            place: if [
                &request.core_id,
                &request.terminal_id,
                &request.conversation_id,
            ]
            .into_iter()
            .all(String::is_empty)
            {
                sigo_bots::StartPlace::Outside { directory }
            } else {
                sigo_bots::StartPlace::Terminal {
                    terminal: sigo_bots::LentTerminal(sigo_types::id::TerminalRef {
                        core_id: request.core_id.parse().map_err(invalid)?,
                        terminal_id: request.terminal_id.parse().map_err(invalid)?,
                    }),
                    conversation: request.conversation_id.parse().map_err(invalid)?,
                    directory,
                }
            },
            take_over: request.take_over,
            active_work: request
                .active_work_id
                .map(|id| id.parse())
                .transpose()
                .map_err(invalid)?,
        };
        let started = evidence
            .start_workspace(start)
            .await
            .map_err(|err| match err {
                sigo_bots::AttemptsError::TerminalBusy => DomainError::new(
                    sigo_types::error::ErrorKind::FailedPrecondition,
                    codes::TERMINAL_UNAVAILABLE,
                    "This terminal already has unfinished work. Report the current Task first.",
                )
                .with_detail(
                    "next",
                    "Use its sigo attempt report command, then start this Task.",
                )
                .into(),
                other => Trailer::from(other.into_domain_error()),
            })?;
        self.state_publisher.publish_now().await;
        Ok(sigo_protocol::runtime::v1::StartWorkspaceTaskResponse {
            title: started.requirements.title.as_str().to_owned(),
            checklist: started.requirements.description.items(),
            description: started.requirements.description.as_str().to_owned(),
            report_token: started.token,
        })
    }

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
        let invalid_id = |_: IdError| {
            Trailer::error(
                StatusCode::InvalidArgument,
                codes::INVALID_REQUEST,
                "Invalid OpenLivePreviewRequest.",
            )
        };
        let bot_id = request.bot_id.trim().parse().map_err(invalid_id)?;
        let attempt: AttemptId = request.attempt_id.trim().parse().map_err(invalid_id)?;
        let preview = bots
            .prepare_live_preview(&bot_id, &attempt, request.wake)
            .await
            .map_err(IntoDomainError::into_domain_error)?;
        Ok(preview::to_response(preview))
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
        let mut previous: Option<crate::state_publisher::Snapshot> = None;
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

// All namespaces share the same session and revision publisher.
#[expect(
    clippy::too_many_arguments,
    reason = "One dependency for each mounted service and its lifecycle"
)]
pub(super) fn router(
    bots_services: &Namespace<BotsServices>,
    routines_state: &Namespace<Arc<RoutinesServiceState>>,
    model_access_state: &Namespace<Arc<ModelAccessServiceState>>,
    skills_state: &Namespace<Arc<SkillsServiceState>>,
    connectors_state: Option<&Namespace<Arc<ConnectorsServiceState>>>,
    chat_apps: &Namespace<sigo_chat_apps::ChatApps>,
    state_publisher: &RuntimeStatePublisher,
    bot_events_notify: Arc<Notify>,
    activity: RuntimeActivityTracker,
    drain_tx: watch::Sender<bool>,
) -> Arc<RpcRouter<RuntimeAuthorizer>> {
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
    router = match bots_services {
        Namespace::Ready(bots) => router
            .with_service(notifying(
                TasksServiceServer::new(TasksRpc::new(Arc::clone(&bots.state))),
                state_publisher,
            ))
            .with_service(notifying(
                BotsServiceServer::new(BotsRpc::new(Arc::clone(&bots.state))),
                state_publisher,
            ))
            .with_service(notifying(
                BotSnapshotsServiceServer::new(BotSnapshotsRpc::new(Arc::new(
                    BotSnapshotsServiceState::new(Arc::clone(&bots.state), bots.snapshots.clone()),
                ))),
                state_publisher,
            )),
        Namespace::Drifted(drift) => router
            .with_service(DriftedService::new(tasks_service::SERVICE_NAME, drift))
            .with_service(DriftedService::new(bots_service::SERVICE_NAME, drift))
            .with_service(DriftedService::new(
                bot_snapshots_service::SERVICE_NAME,
                drift,
            )),
    };
    router = match model_access_state {
        Namespace::Ready(state) => router.with_service(notifying(
            ModelAccessServiceServer::new(ModelAccessRpc::new(Arc::clone(state))),
            state_publisher,
        )),
        Namespace::Drifted(drift) => router.with_service(DriftedService::new(
            model_access_service::SERVICE_NAME,
            drift,
        )),
    };
    router = match routines_state {
        Namespace::Ready(state) => router.with_service(notifying(
            RoutinesServiceServer::new(RoutinesRpc::new(Arc::clone(state))),
            state_publisher,
        )),
        Namespace::Drifted(drift) => {
            router.with_service(DriftedService::new(routines_service::SERVICE_NAME, drift))
        }
    };
    router = match skills_state {
        Namespace::Ready(state) => router.with_service(notifying(
            SkillsServiceServer::new(SkillsRpc::new(Arc::clone(state))),
            state_publisher,
        )),
        Namespace::Drifted(drift) => {
            router.with_service(DriftedService::new(skills_service::SERVICE_NAME, drift))
        }
    };
    router = match connectors_state {
        Some(Namespace::Ready(state)) => router.with_service(notifying(
            ConnectorsServiceServer::new(ConnectorsRpc::new(Arc::clone(state))),
            state_publisher,
        )),
        Some(Namespace::Drifted(drift)) => {
            router.with_service(DriftedService::new(connectors_service::SERVICE_NAME, drift))
        }
        None => router,
    };
    router = match chat_apps {
        Namespace::Ready(state) => router.with_service(
            sigo_protocol::chat_apps::v1::ChatAppsServiceServer::new(state.clone()),
        ),
        Namespace::Drifted(drift) => router.with_service(DriftedService::new(
            sigo_protocol::chat_apps::v1::chat_apps_service::SERVICE_NAME,
            drift,
        )),
    };
    Arc::new(router)
}

/// Stands in for a service whose namespace is drifted: every call fails with the drift.
pub(crate) struct DriftedService {
    service_name: &'static str,
    drift: MigrationDrift,
}

impl DriftedService {
    pub(crate) fn new(service_name: &'static str, drift: &MigrationDrift) -> Self {
        Self {
            service_name,
            drift: drift.clone(),
        }
    }
}

impl ServiceDispatcher<RuntimeAuthorizer> for DriftedService {
    fn service_name(&self) -> &'static str {
        self.service_name
    }

    fn dispatch(
        &self,
        _method: &str,
        _authorizer: &RuntimeAuthorizer,
        _caller: &DaemonPeer,
        _call: RpcCall,
    ) -> Result<Option<RpcHandlerFuture>, Trailer> {
        Err(DomainError::from(self.drift.clone()).into())
    }
}

impl TryFrom<WakeSource> for RuntimeWakeSource {
    type Error = &'static str;

    fn try_from(value: WakeSource) -> Result<Self, Self::Error> {
        match value {
            WakeSource::Unspecified => Err("WakeSource must not be unspecified."),
            WakeSource::Request => Ok(Self::Request),
            WakeSource::Schedule => Ok(Self::Schedule),
            WakeSource::Webhook => Ok(Self::Webhook),
            WakeSource::ConditionCheck => Ok(Self::ConditionCheck),
        }
    }
}
