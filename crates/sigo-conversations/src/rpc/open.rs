//! Opens Claude, Codex, and bridge conversation feeds for an active subscription.

use std::time::Duration;

use sigo_protocol::conversations::v1::{
    ChannelErrorCode, ChannelResponse, ErrorEvent, NotStartedEvent, UnavailableEvent,
    UnavailableReason, channel_response,
};
use sigo_protocol::terminals::v1::TerminalRef;
use tokio::sync::{mpsc, watch};
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

use crate::bridge::connect_bridge_feed;
use crate::chat_bridge::bridge_agent_for_app;
use crate::claude::{resolve_claude_conversation, start_claude_feed};
use crate::codex::{codex_report_path, resolve_codex_conversation, start_codex_feed};
use crate::feed::{FeedEvent, OpenFeed};
use crate::hooks::claude_permission_path;
use crate::ports::Conversations;
use crate::{ANTIGRAVITY_APP, CLAUDE_CODE_APP, CODEX_APP, CONVERSATIONS_OPEN_LATEST_COUNT};

const NOT_STARTED_POLL_INTERVAL: Duration = Duration::from_millis(1000);

pub(crate) enum InternalEvent {
    FeedOpened { id: u64, feed: OpenFeed },
    OpenFinished { id: u64 },
    Feed { id: u64, event: FeedEvent },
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
    let mut told: Option<&'static str> = None;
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
                payload: Some(channel_response::Payload::Error(ErrorEvent {
                    code: ChannelErrorCode::TerminalNotFound as i32,
                })),
            });
            let _ = cfg
                .internal_tx
                .send(InternalEvent::OpenFinished { id: cfg.id });
            return;
        };
        if *cfg.cancel_rx.borrow() {
            return;
        }
        if facts.remote_machine {
            send_unavailable(&cfg.out_tx, cfg.id, UnavailableReason::MachineTarget);
            let _ = cfg
                .internal_tx
                .send(InternalEvent::OpenFinished { id: cfg.id });
            return;
        }
        let Some(app) = facts.app.as_deref() else {
            send_unavailable(&cfg.out_tx, cfg.id, UnavailableReason::NotAgentTerminal);
            let _ = cfg
                .internal_tx
                .send(InternalEvent::OpenFinished { id: cfg.id });
            return;
        };

        let resolved: Result<OpenFeed, UnavailableReason> = match app {
            CLAUDE_CODE_APP => {
                let ch = cfg.service.config.claude_home.clone();
                let pid = facts.pid;
                let res =
                    tokio::task::spawn_blocking(move || resolve_claude_conversation(&ch, pid))
                        .await
                        .unwrap_or(Err(UnavailableReason::InvalidTranscriptFile));
                match res {
                    Ok(conv) => {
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
                                            .send(InternalEvent::Feed {
                                                id: sub_id,
                                                event: ev,
                                            })
                                            .is_err()
                                        {
                                            break;
                                        }
                                    }
                                }
                            }
                        });
                        let permission_path = facts.claude_chat.as_deref().and_then(|token| {
                            claude_permission_path(&cfg.service.config.codex_reports_dir, token)
                        });
                        start_claude_feed(
                            cfg.service.config.claude_home.clone(),
                            conv,
                            permission_path,
                            CONVERSATIONS_OPEN_LATEST_COUNT,
                            NOT_STARTED_POLL_INTERVAL,
                            ftx,
                        )
                        .await
                        .map_err(|_| UnavailableReason::TranscriptNotFound)
                    }
                    Err(reason) => Err(reason),
                }
            }
            CODEX_APP => {
                let report_path = facts.codex_chat.as_deref().and_then(|token| {
                    codex_report_path(&cfg.service.config.codex_reports_dir, token)
                });
                let Some(report_path) = report_path else {
                    send_unavailable(&cfg.out_tx, cfg.id, UnavailableReason::NotLaunchedBySigo);
                    let _ = cfg
                        .internal_tx
                        .send(InternalEvent::OpenFinished { id: cfg.id });
                    return;
                };
                let rp = report_path.clone();
                let res = tokio::task::spawn_blocking(move || resolve_codex_conversation(&rp))
                    .await
                    .unwrap_or(Err(UnavailableReason::UnreadableTranscript));
                match res {
                    Ok(report) => {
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
                                            .send(InternalEvent::Feed {
                                                id: sub_id,
                                                event: ev,
                                            })
                                            .is_err()
                                        {
                                            break;
                                        }
                                    }
                                }
                            }
                        });
                        start_codex_feed(
                            report_path,
                            report,
                            CONVERSATIONS_OPEN_LATEST_COUNT,
                            NOT_STARTED_POLL_INTERVAL,
                            ftx,
                        )
                        .await
                        .map_err(|_| UnavailableReason::TranscriptNotFound)
                    }
                    Err(reason) => Err(reason),
                }
            }
            ANTIGRAVITY_APP => Err(UnavailableReason::NotLaunchedBySigo),
            other if bridge_agent_for_app(Some(other)).is_some() => match facts.pid {
                Some(pid) => {
                    let socket_path = cfg.service.config.bridges_dir.join(format!("{pid}.sock"));
                    connect_bridge_feed(&socket_path, CONVERSATIONS_OPEN_LATEST_COUNT).await
                }
                None => Err(UnavailableReason::NotLaunchedBySigo),
            },
            _ => Err(UnavailableReason::UnsupportedAgent),
        };

        if *cfg.cancel_rx.borrow() {
            return;
        }

        match resolved {
            Ok(mut feed) => {
                if feed.unreadable {
                    feed.stop();
                    send_unavailable(&cfg.out_tx, cfg.id, UnavailableReason::UnreadableTranscript);
                    let _ = cfg
                        .internal_tx
                        .send(InternalEvent::OpenFinished { id: cfg.id });
                    return;
                }
                let _ = cfg
                    .internal_tx
                    .send(InternalEvent::FeedOpened { id: cfg.id, feed });
                return;
            }
            Err(reason)
                if is_not_started_reason(reason) || reason == UnavailableReason::AgentSignedOut =>
            {
                let signed_out = reason == UnavailableReason::AgentSignedOut;
                let waiting = if signed_out {
                    "agent_signed_out"
                } else {
                    "not_started"
                };
                if told != Some(waiting) {
                    told = Some(waiting);
                    if signed_out {
                        send_unavailable(&cfg.out_tx, cfg.id, UnavailableReason::AgentSignedOut);
                    } else {
                        let _ = cfg.out_tx.send(ChannelResponse {
                            id: cfg.id,
                            payload: Some(channel_response::Payload::NotStarted(NotStartedEvent {
                                config: Vec::new(),
                            })),
                        });
                    }
                }
                tokio::select! {
                    _ = cfg.cancel_rx.wait_for(|&v| v) => return,
                    _ = tokio::time::sleep(NOT_STARTED_POLL_INTERVAL) => {}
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
