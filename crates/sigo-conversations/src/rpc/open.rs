//! Opens agent conversation feeds through the unified [`ChatAdapterRegistry`].

use std::sync::Arc;
use std::time::Duration;

use sigo_protocol::conversations::v1::{
    ChannelErrorCode, ChannelResponse, ConfigEvent, NotStartedEvent, UnavailableEvent,
    UnavailableReason, channel_response,
};
use sigo_protocol::terminals::v1::TerminalRef;
use tokio::sync::{mpsc, watch};
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

use crate::CONVERSATIONS_OPEN_LATEST_COUNT;
use crate::adapter::{
    ChatAdapter, FeedEvent, OpenFeed, ReadFeedRequest, ResolvedWithAdapter, ScreenState,
};
use crate::ports::Conversations;

const NOT_STARTED_POLL_INTERVAL: Duration = Duration::from_millis(1000);

pub(crate) enum InternalEvent {
    NotStarted {
        id: u64,
        adapter: Arc<dyn ChatAdapter>,
    },
    FeedOpened {
        id: u64,
        adapter: Arc<dyn ChatAdapter>,
        feed: OpenFeed,
    },
    OpenFinished {
        id: u64,
    },
    Feed {
        id: u64,
        event: FeedEvent,
    },
    ScreenState {
        id: u64,
        state: ScreenState,
        blocked_at_ms: Option<u64>,
    },
}

pub(crate) fn is_not_started_reason(reason: UnavailableReason) -> bool {
    matches!(
        reason,
        UnavailableReason::NoConversationForPid | UnavailableReason::TranscriptNotFound
    )
}

pub(crate) struct OpenTaskConfig {
    pub(crate) id: u64,
    pub(crate) reference: TerminalRef,
    pub(crate) service: Conversations,
    pub(crate) out_tx: mpsc::UnboundedSender<ChannelResponse>,
    pub(crate) internal_tx: mpsc::UnboundedSender<InternalEvent>,
    pub(crate) cancel_rx: watch::Receiver<bool>,
    pub(crate) tasks: TaskTracker,
    pub(crate) channel_cancel: CancellationToken,
}

pub(crate) async fn run_open_subscription(mut cfg: OpenTaskConfig) {
    let mut told_not_started = false;
    let mut last_config: Vec<sigo_protocol::conversations::v1::ConfigOption> = Vec::new();
    loop {
        if *cfg.cancel_rx.borrow() {
            return;
        }
        let Some(facts) = cfg
            .service
            .terminal
            .resolve_terminal_facts(&cfg.reference)
            .await
        else {
            let _ = cfg.out_tx.send(ChannelResponse {
                id: cfg.id,
                payload: Some(channel_response::Payload::Error(
                    sigo_protocol::conversations::v1::ErrorEvent {
                        code: ChannelErrorCode::TerminalNotFound as i32,
                    },
                )),
            });
            let _ = cfg
                .internal_tx
                .send(InternalEvent::OpenFinished { id: cfg.id });
            return;
        };
        if *cfg.cancel_rx.borrow() {
            return;
        }
        let paths = cfg.service.config.adapter_paths();
        let outcome = cfg
            .service
            .chat_adapters
            .resolve_with_adapter(&facts, &paths)
            .await;
        if *cfg.cancel_rx.borrow() {
            return;
        }
        match outcome {
            ResolvedWithAdapter::Open { adapter, session } => {
                let (ftx, mut frx) = mpsc::unbounded_channel();
                let forward_tx = cfg.internal_tx.clone();
                let sub_id = cfg.id;
                let forward_tasks = cfg.tasks.clone();
                let forward_cancel = cfg.channel_cancel.clone();
                forward_tasks.spawn(async move {
                    loop {
                        tokio::select! {
                            biased;
                            () = forward_cancel.cancelled() => break,
                            maybe = frx.recv() => {
                                let Some(ev) = maybe else { break; };
                                if forward_tx
                                    .send(InternalEvent::Feed { id: sub_id, event: ev })
                                    .is_err()
                                {
                                    break;
                                }
                            }
                        }
                    }
                });
                let read_result = adapter
                    .read(ReadFeedRequest {
                        terminal: facts.clone(),
                        resolved: session,
                        paths: paths.clone(),
                        latest_count: CONVERSATIONS_OPEN_LATEST_COUNT,
                        poll_interval: NOT_STARTED_POLL_INTERVAL,
                        event_tx: ftx,
                    })
                    .await;
                if *cfg.cancel_rx.borrow() {
                    if let Ok(mut feed) = read_result {
                        feed.stop();
                    }
                    return;
                }
                match read_result {
                    Ok(mut feed) => {
                        if feed.unreadable {
                            feed.stop();
                            send_unavailable(
                                &cfg.out_tx,
                                cfg.id,
                                UnavailableReason::UnreadableTranscript,
                            );
                            let _ = cfg
                                .internal_tx
                                .send(InternalEvent::OpenFinished { id: cfg.id });
                            return;
                        }
                        let _ = cfg.internal_tx.send(InternalEvent::FeedOpened {
                            id: cfg.id,
                            adapter,
                            feed,
                        });
                        return;
                    }
                    Err(reason) if is_not_started_reason(reason) => {
                        let config = if adapter.supports_config() {
                            adapter.initial_config(&facts, &paths).await
                        } else {
                            Vec::new()
                        };
                        if !told_not_started {
                            told_not_started = true;
                            last_config = config.clone();
                            let _ = cfg.out_tx.send(ChannelResponse {
                                id: cfg.id,
                                payload: Some(channel_response::Payload::NotStarted(
                                    NotStartedEvent { config },
                                )),
                            });
                            let _ = cfg.internal_tx.send(InternalEvent::NotStarted {
                                id: cfg.id,
                                adapter: Arc::clone(&adapter),
                            });
                        } else if config != last_config {
                            last_config = config.clone();
                            let _ = cfg.out_tx.send(ChannelResponse {
                                id: cfg.id,
                                payload: Some(channel_response::Payload::Config(ConfigEvent {
                                    options: config,
                                })),
                            });
                        }
                        tokio::select! {
                            _ = cfg.cancel_rx.wait_for(|&v| v) => return,
                            () = tokio::time::sleep(NOT_STARTED_POLL_INTERVAL) => {}
                        }
                    }
                    Err(reason) => {
                        send_unavailable(&cfg.out_tx, cfg.id, reason);
                        let _ = cfg
                            .internal_tx
                            .send(InternalEvent::OpenFinished { id: cfg.id });
                        return;
                    }
                }
            }
            ResolvedWithAdapter::NotStarted { adapter } => {
                let config = if adapter.supports_config() {
                    adapter.initial_config(&facts, &paths).await
                } else {
                    Vec::new()
                };
                if !told_not_started {
                    told_not_started = true;
                    last_config = config.clone();
                    let _ = cfg.out_tx.send(ChannelResponse {
                        id: cfg.id,
                        payload: Some(channel_response::Payload::NotStarted(NotStartedEvent {
                            config,
                        })),
                    });
                    let _ = cfg.internal_tx.send(InternalEvent::NotStarted {
                        id: cfg.id,
                        adapter,
                    });
                } else if config != last_config {
                    last_config = config.clone();
                    let _ = cfg.out_tx.send(ChannelResponse {
                        id: cfg.id,
                        payload: Some(channel_response::Payload::Config(ConfigEvent {
                            options: config,
                        })),
                    });
                }
                tokio::select! {
                    _ = cfg.cancel_rx.wait_for(|&v| v) => return,
                    () = tokio::time::sleep(NOT_STARTED_POLL_INTERVAL) => {}
                }
            }
            ResolvedWithAdapter::Unavailable(reason) => {
                send_unavailable(&cfg.out_tx, cfg.id, reason);
                let _ = cfg
                    .internal_tx
                    .send(InternalEvent::OpenFinished { id: cfg.id });
                return;
            }
        }
    }
}

pub(crate) fn send_unavailable(
    out_tx: &mpsc::UnboundedSender<ChannelResponse>,
    id: u64,
    reason: UnavailableReason,
) {
    let _ = out_tx.send(ChannelResponse {
        id,
        payload: Some(channel_response::Payload::Unavailable(UnavailableEvent {
            reason: reason as i32,
        })),
    });
}

pub(crate) struct OpeningHandle {
    pub(crate) cancel_tx: watch::Sender<bool>,
    pub(crate) task: tokio::task::JoinHandle<()>,
}

impl OpeningHandle {
    pub(crate) fn stop(self) {
        let _ = self.cancel_tx.send(true);
        self.task.abort();
    }
}
