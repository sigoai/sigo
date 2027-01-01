//! Private Runtime RPC and snapshot projections for the supervisor actor.

use super::{RuntimeUnavailable, RuntimeWakeSource};
use sigo_protocol::runtime::v1::{
    DrainRequest, FlushSnapshotsRequest, IdleCheckRequest, PrepareLivePreviewRequest,
    RelaySyncRequest, RuntimeInternalServiceClient, RuntimeStateSnapshot, WakeRequest,
    WatchRuntimeStateRequest, WatchRuntimeStateResponse, WebhookDeliverRequest,
};
use sigo_protocol::runtime_state::{merge_runtime_state_update, read_runtime_state};
use sigo_rpc::{RpcCallOptions, RpcClient, RpcError, ServerResponseStream, StatusCode, Trailer};
use sigo_types::error::codes;
use sigo_types::id::{AttemptId, BotId, CoreId, TaskId, TerminalId, WebhookDeliveryId};
use std::path::Path;

#[derive(Clone)]
pub struct RuntimeClient(RuntimeInternalServiceClient);

pub struct WakeResult {
    pub accepted: bool,
    pub next_wake_at_ms: Option<i64>,
}

pub struct IdleStatus {
    pub idle: bool,
    pub next_wake_at_ms: Option<i64>,
}

pub struct WebhookResult {
    pub ack: bool,
    pub delivery_id: WebhookDeliveryId,
    pub next_wake_at_ms: Option<i64>,
}

pub use sigo_live_preview::PreviewResult;

#[derive(Debug, thiserror::Error)]
pub enum PreviewError {
    #[error(transparent)]
    Unavailable(#[from] RuntimeUnavailable),
    #[error(transparent)]
    Rpc(#[from] RpcError),
    #[error("Runtime returned an invalid Live Preview identifier: {0}")]
    InvalidId(#[from] sigo_types::id::IdError),
}

impl From<PreviewError> for Trailer {
    fn from(error: PreviewError) -> Self {
        match error {
            PreviewError::Unavailable(error) => error.into_trailer(),
            PreviewError::Rpc(RpcError::Status {
                status,
                domain_code,
                message,
                details,
            }) => Self {
                status,
                domain_code,
                message,
                details,
            },
            PreviewError::InvalidId(error) => Self::error(
                StatusCode::Unavailable,
                codes::RUNTIME_UNAVAILABLE,
                format!("Runtime returned an invalid Live Preview identifier: {error}"),
            ),
            PreviewError::Rpc(other) => Self::error(
                StatusCode::Unavailable,
                codes::RUNTIME_UNAVAILABLE,
                format!("Runtime prepare_live_preview failed: {other}"),
            ),
        }
    }
}

fn options(deadline_ms: u64) -> RpcCallOptions {
    RpcCallOptions {
        deadline_ms,
        ..Default::default()
    }
}

impl RuntimeClient {
    pub fn new(client: RpcClient) -> Self {
        Self(RuntimeInternalServiceClient::new(client))
    }

    pub async fn start_workspace_task(
        &self,
        request: sigo_protocol::runtime::v1::StartWorkspaceTaskRequest,
    ) -> Result<sigo_protocol::runtime::v1::StartWorkspaceTaskResponse, Trailer> {
        self.0
            .start_workspace_task(&request, options(15_000))
            .await
            .map_err(|error| match error {
                RpcError::Status {
                    status,
                    domain_code,
                    message,
                    details,
                } => Trailer {
                    status,
                    domain_code,
                    message,
                    details,
                },
                _ => Trailer::error(
                    StatusCode::Unavailable,
                    codes::RUNTIME_UNAVAILABLE,
                    "Sigo could not confirm the start. Run sigo task start again.",
                ),
            })
    }

    pub async fn wake_on_boot(&self, timeout: std::time::Duration) -> bool {
        let request = self.wake(
            RuntimeWakeSource::Request,
            Some("boot".to_owned()),
            u64::try_from(timeout.as_millis()).unwrap_or(u64::MAX),
        );
        matches!(tokio::time::timeout(timeout, request).await, Ok(Ok(response)) if response.accepted)
    }

    pub async fn wake(
        &self,
        source: RuntimeWakeSource,
        detail: Option<String>,
        deadline_ms: u64,
    ) -> Result<WakeResult, RpcError> {
        let response = self
            .0
            .wake(
                &WakeRequest {
                    source: source.into_proto() as i32,
                    detail,
                },
                options(deadline_ms),
            )
            .await?;
        Ok(WakeResult {
            accepted: response.accepted,
            next_wake_at_ms: response.next_wake_at_ms,
        })
    }

    pub async fn webhook_deliver(&self, delivery_json: String) -> Result<WebhookResult, RpcError> {
        let response = self
            .0
            .webhook_deliver(&WebhookDeliverRequest { delivery_json }, options(15_000))
            .await?;
        Ok(WebhookResult {
            ack: response.ack,
            delivery_id: response.delivery_id.parse().map_err(|error| {
                RpcError::Protocol(format!("Invalid Runtime webhook delivery ID: {error}"))
            })?,
            next_wake_at_ms: response.next_wake_at_ms,
        })
    }

    pub async fn relay_sync(&self) -> Result<Option<i64>, RpcError> {
        self.0
            .relay_sync(&RelaySyncRequest {}, options(15_000))
            .await
            .map(|response| response.next_wake_at_ms)
    }

    pub async fn prepare_live_preview(
        &self,
        bot_id: BotId,
        attempt_id: AttemptId,
        wake: bool,
    ) -> Result<PreviewResult, PreviewError> {
        let response = self
            .0
            .prepare_live_preview(
                &PrepareLivePreviewRequest {
                    bot_id: bot_id.into_inner(),
                    attempt_id: attempt_id.into_inner(),
                    wake,
                },
                options(15_000),
            )
            .await?;
        Ok(PreviewResult {
            ok: response.ok,
            reason: response.reason,
            note: response.note,
            attempt_id: response.attempt_id.map(TryInto::try_into).transpose()?,
            title: response.title,
            target_url: response.target_url,
            terminal_core_id: response
                .terminal_core_id
                .map(TryInto::try_into)
                .transpose()?,
            terminal_address: response
                .terminal_address
                .map(TryInto::try_into)
                .transpose()?,
        })
    }

    pub async fn flush_snapshots(&self) {
        let _ = self
            .0
            .flush_snapshots(&FlushSnapshotsRequest {}, options(5_000))
            .await;
    }

    pub async fn idle_check(&self, deadline_ms: u64) -> Option<IdleStatus> {
        let response = self
            .0
            .idle_check(&IdleCheckRequest {}, options(deadline_ms))
            .await
            .ok()?;
        Some(IdleStatus {
            idle: response.idle,
            next_wake_at_ms: response.next_wake_at_ms,
        })
    }

    pub async fn drain(&self, deadline_ms: u64) {
        let _ = self.0.drain(&DrainRequest {}, options(deadline_ms)).await;
    }

    pub async fn watch(&self) -> Option<StateStream> {
        self.0
            .watch_runtime_state(&WatchRuntimeStateRequest {}, options(0))
            .await
            .ok()
            .map(StateStream)
    }
}

pub struct StateStream(ServerResponseStream<WatchRuntimeStateResponse>);
pub struct StateUpdate(WatchRuntimeStateResponse);

impl StateStream {
    pub async fn recv(&mut self) -> Result<Option<StateUpdate>, RpcError> {
        self.0.recv().await.map(|value| value.map(StateUpdate))
    }
}

/// A **Lent terminal**, which the Bot of a Task looks after.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TerminalLoan {
    pub core_id: CoreId,
    pub terminal_id: TerminalId,
    pub bot_id: BotId,
    pub bot_name: String,
    pub avatar_seed: u32,
    pub avatar_tone: u32,
    pub task_id: TaskId,
    pub since: i64,
    /// The Bot reads what the agent asks.
    pub bot_answers: bool,
    /// What the agent asks now waits for the person.
    pub asks_person: bool,
}

#[derive(Clone)]
pub struct State(RuntimeStateSnapshot);

impl State {
    pub fn read(path: &Path) -> Option<Self> {
        read_runtime_state(path).ok().flatten().map(Self)
    }

    pub fn merge(previous: Option<Self>, update: &StateUpdate) -> Self {
        Self(merge_runtime_state_update(
            previous.map(|state| state.0),
            &update.0,
        ))
    }

    pub fn next_wake(&self) -> Option<i64> {
        self.0
            .demand
            .as_ref()
            .and_then(|demand| demand.next_wake_at_ms)
    }

    pub fn wake_now(&self) -> bool {
        self.0.demand.as_ref().is_some_and(|demand| demand.wake_now)
    }

    /// The Lent terminals. One that names no valid terminal, Bot or Task is left out.
    pub fn loans(&self) -> Vec<TerminalLoan> {
        self.0
            .loans
            .iter()
            .filter_map(|loan| {
                let bot = loan.assignee.clone()?.into_bot()?;
                Some(TerminalLoan {
                    core_id: loan.core_id.parse().ok()?,
                    terminal_id: loan.terminal_id.parse().ok()?,
                    bot_id: bot.id.parse().ok()?,
                    bot_name: bot.name,
                    avatar_seed: loan.avatar_seed,
                    avatar_tone: loan.avatar_tone,
                    task_id: loan.task_id.parse().ok()?,
                    since: loan.since,
                    bot_answers: loan.bot_answers,
                    asks_person: loan.asks_person,
                })
            })
            .collect()
    }

    pub fn turn_running(&self) -> bool {
        self.0.bot_turn_running
    }

    pub fn reset_turn(&mut self) {
        self.0.bot_turn_running = false;
    }
}

impl State {
    pub fn bot_push_source(
        read: impl Fn() -> Option<Self> + Send + Sync + 'static,
    ) -> std::sync::Arc<dyn sigo_notifications::BotPushSnapshotPort> {
        std::sync::Arc::new(super::RuntimeStateBotPushSource::new(move || {
            read().map(|state| state.0)
        }))
    }
}

#[doc(hidden)]
impl StateUpdate {
    pub fn demand(wake_now: bool) -> Self {
        Self(WatchRuntimeStateResponse {
            revision: 1,
            demand: Some(sigo_protocol::runtime::v1::RuntimeDemand {
                wake_now,
                next_wake_at_ms: None,
            }),
            ..Default::default()
        })
    }

    pub fn turn(running: bool) -> Self {
        Self(WatchRuntimeStateResponse {
            revision: 1,
            bot_turn_running: Some(running),
            ..Default::default()
        })
    }
}
