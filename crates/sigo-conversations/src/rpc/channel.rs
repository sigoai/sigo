//! Bidirectional `ConversationsService/Channel` handler and coordinator.

use std::collections::HashMap;
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Duration;

use sigo_protocol::conversations::v1::{
    AnswerFailedEvent, AnswerFailureReason, AnsweredEvent, ChannelEndReason, ChannelErrorCode,
    ChannelRequest, ChannelResponse, CommandsEvent, ConfigEvent, ConfigFailedEvent,
    ConfigFailureReason, EndEvent, EntriesEvent, ErrorEvent, ImageFailureReason,
    OlderEvent, OpenedEvent, SendFailedEvent, SendFailureReason, SentEvent, StopFailedEvent,
    StopFailureReason, StoppedEvent, SuggestionEvent, UnavailableReason, channel_request,
    channel_response,
};
use sigo_protocol::terminals::v1::TerminalRef;
use sigo_rpc::{RequestStream, ResponseSink, RpcContext, Trailer};
use sigo_types::sync::MutexExt;
use tokio::sync::{mpsc, watch};
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

use crate::budget::{FRAME_ENTRIES_BUDGET, chunk_within_budget};
use crate::adapter::{ChatAdapter, FeedEvent, OpenFeed};
use crate::images::{ChatImageUploads, SaveImageFn, terminal_image_extension};
use crate::ports::{ConversationCaller, Conversations};
use crate::rpc::open::{
    InternalEvent, OpenTaskConfig, OpeningHandle, run_open_subscription, send_unavailable,
};
use crate::rpc::terminal::{
    AskedQuestion, answer_open_question, caller_may_control, send_chat_message, stop_agent_turn,
    update_open_question,
};
use crate::{
    CLAUDE_CODE_APP, CONVERSATIONS_MAX_SUBSCRIPTIONS, CONVERSATIONS_OLDER_PAGE_COUNT,
    is_valid_answer_keys, is_valid_conversation_message_text,
};

/// Core bidirectional `ConversationsService/Channel` handler.
pub(crate) async fn handle_conversations_channel(
    service: Conversations,
    mut req: RequestStream<ChannelRequest>,
    resp: ResponseSink<ChannelResponse>,
    ctx: RpcContext,
    caller: ConversationCaller,
) -> Result<(), Trailer> {
    let (out_tx, mut out_rx) = mpsc::unbounded_channel::<ChannelResponse>();
    let (in_tx, in_rx) = mpsc::unbounded_channel::<ChannelRequest>();
    let (writer_closed_tx, mut writer_closed_rx) = watch::channel(false);
    let tasks = TaskTracker::new();
    let cancel = CancellationToken::new();

    // Dedicated sequential reader task: `MuxStream::recv()` is not cancel-safe across `select!`.
    let reader = tasks.spawn(async move {
        while let Ok(Some(msg)) = req.recv().await {
            if in_tx.send(msg).is_err() {
                break;
            }
        }
    });

    let coord_service = service;
    let coord_caller = caller.clone();
    let coord_ctx = ctx.clone();
    let coord_out_tx = out_tx.clone();
    let coord_tasks = tasks.clone();
    let coord_cancel = cancel.clone();

    let coordinator = tasks.spawn(async move {
        run_channel_coordinator(
            in_rx,
            coord_ctx,
            coord_service,
            coord_caller,
            &mut writer_closed_rx,
            coord_out_tx,
            coord_tasks,
            coord_cancel,
        )
        .await;
    });
    drop(out_tx);

    // Sequential writer loop: `resp.send(...)` is NEVER cancelled inside `tokio::select!`.
    while let Some(message) = out_rx.recv().await {
        if resp.send(&message).await.is_err() {
            let _ = writer_closed_tx.send(true);
            break;
        }
    }

    let _ = writer_closed_tx.send(true);
    let _ = coordinator.await;
    reader.abort();
    cancel.cancel();
    tasks.close();
    let _ = tokio::time::timeout(Duration::from_millis(500), tasks.wait()).await;
    Ok(())
}

#[allow(clippy::too_many_arguments)]
async fn run_channel_coordinator(
    mut in_rx: mpsc::UnboundedReceiver<ChannelRequest>,
    ctx: RpcContext,
    service: Conversations,
    caller: ConversationCaller,
    writer_closed_rx: &mut watch::Receiver<bool>,
    out_tx: mpsc::UnboundedSender<ChannelResponse>,
    tasks: TaskTracker,
    cancel: CancellationToken,
) {
    let (internal_tx, mut internal_rx) = mpsc::unbounded_channel::<InternalEvent>();
    let mut openings: HashMap<u64, OpeningHandle> = HashMap::new();
    let mut feeds: HashMap<u64, OpenFeed> = HashMap::new();
    let mut references: HashMap<u64, TerminalRef> = HashMap::new();
    let asked_by_sub: Arc<StdMutex<HashMap<u64, AskedQuestion>>> =
        Arc::new(StdMutex::new(HashMap::new()));

    let save_service = service.clone();
    let save_caller = caller.clone();
    let save_fn: SaveImageFn = Arc::new(move |reference, media_type, bytes, cancel_rx| {
        let service = save_service.clone();
        let caller = save_caller.clone();
        Box::pin(async move {
            if !caller_may_control(&service, &caller) {
                return Err(ImageFailureReason::Forbidden);
            }
            if terminal_image_extension(&media_type).is_none() {
                return Err(ImageFailureReason::Invalid);
            }
            service
                .terminal
                .save_terminal_image(&reference, &media_type, &bytes, cancel_rx)
                .await
        })
    });
    let mut uploads = ChatImageUploads::new(out_tx.clone(), Some(save_fn));

    loop {
        tokio::select! {
            biased;
            _ = ctx.cancelled() => {
                if ctx.is_revoked() {
                    let _ = out_tx.send(ChannelResponse {
                        id: 0,
                        payload: Some(channel_response::Payload::End(EndEvent {
                            reason: ChannelEndReason::AccessRevoked as i32,
                        })),
                    });
                }
                break;
            }
            _ = writer_closed_rx.wait_for(|&v| v) => break,
            Some(internal) = internal_rx.recv() => {
                match internal {
                    InternalEvent::OpenFinished { id } => {
                        openings.remove(&id);
                        if !feeds.contains_key(&id) {
                            references.remove(&id);
                        }
                    }
                    InternalEvent::NotStarted { id: _id, adapter: _adapter } => {}
                    InternalEvent::FeedOpened { id, adapter: _adapter, mut feed } => {
                        if openings.remove(&id).is_none() {
                            feed.stop();
                            continue;
                        }
                        let initial_config = std::mem::take(&mut feed.initial_config);
                        let config_follows = !initial_config.is_empty();
                        let initial_entries = std::mem::take(&mut feed.initial_entries);
                        {
                            let mut guard = asked_by_sub.lock_unpoisoned();
                            if let Some(q) = update_open_question(None, &initial_entries) {
                                guard.insert(id, q);
                            } else {
                                guard.remove(&id);
                            }
                        }
                        #[allow(deprecated)]
                        let opened = OpenedEvent {
                            conversation_id: feed.conversation_id.clone(),
                            entries: initial_entries,
                            more: feed.initial_more,
                            refuses_images: false,
                            cursor: None,
                            from: None,
                            config_follows,
                        };
                        feeds.insert(id, feed);
                        let _ = out_tx.send(ChannelResponse {
                            id,
                            payload: Some(channel_response::Payload::Opened(opened)),
                        });
                        if config_follows {
                            let _ = out_tx.send(ChannelResponse {
                                id,
                                payload: Some(channel_response::Payload::Config(ConfigEvent {
                                    options: initial_config,
                                })),
                            });
                        }
                    }
                    InternalEvent::Feed { id, event } => {
                        if !feeds.contains_key(&id) {
                            continue;
                        }
                        match event {
                            FeedEvent::Entries(entries) => {
                                {
                                    let mut guard = asked_by_sub.lock_unpoisoned();
                                    let prev = guard.remove(&id);
                                    if let Some(next) = update_open_question(prev, &entries) {
                                        guard.insert(id, next);
                                    }
                                }
                                for chunk in chunk_within_budget(&entries, FRAME_ENTRIES_BUDGET) {
                                    let _ = out_tx.send(ChannelResponse {
                                        id,
                                        payload: Some(channel_response::Payload::Entries(
                                            EntriesEvent {
                                                entries: chunk,
                                                cursor: None,
                                                from: None,
                                            },
                                        )),
                                    });
                                }
                            }
                            FeedEvent::Config(options) => {
                                let _ = out_tx.send(ChannelResponse {
                                    id,
                                    payload: Some(channel_response::Payload::Config(ConfigEvent {
                                        options,
                                    })),
                                });
                            }
                            FeedEvent::Reopened {
                                conversation_id,
                                history,
                                latest_count,
                                initial_config,
                            } => {
                                if let Some(feed) = feeds.get_mut(&id) {
                                    let (entries, more) =
                                        feed.reopen(conversation_id.clone(), history, latest_count);
                                    let config_follows = !initial_config.is_empty();
                                    #[allow(deprecated)]
                                    let opened = OpenedEvent {
                                        conversation_id,
                                        entries,
                                        more,
                                        refuses_images: false,
                                        cursor: None,
                                        from: None,
                                        config_follows,
                                    };
                                    let _ = out_tx.send(ChannelResponse {
                                        id,
                                        payload: Some(channel_response::Payload::Opened(opened)),
                                    });
                                    if config_follows {
                                        let _ = out_tx.send(ChannelResponse {
                                            id,
                                            payload: Some(channel_response::Payload::Config(
                                                ConfigEvent {
                                                    options: initial_config,
                                                },
                                            )),
                                        });
                                    }
                                }
                            }
                            FeedEvent::Unreadable => {
                                if let Some(mut feed) = feeds.remove(&id) {
                                    feed.stop();
                                }
                                asked_by_sub.lock_unpoisoned().remove(&id);
                                references.remove(&id);
                                uploads.drop_subscription(id);
                                send_unavailable(&out_tx, id, UnavailableReason::UnreadableTranscript);
                            }
                        }
                    }
                }
            }
            incoming = in_rx.recv() => {
                match incoming {
                    Some(msg) => {
                        if msg.id == 0 {
                            let _ = out_tx.send(ChannelResponse {
                                id: 0,
                                payload: Some(channel_response::Payload::End(EndEvent {
                                    reason: ChannelEndReason::ProtocolError as i32,
                                })),
                            });
                            break;
                        }
                        let Some(payload) = msg.payload else {
                            let _ = out_tx.send(ChannelResponse {
                                id: 0,
                                payload: Some(channel_response::Payload::End(EndEvent {
                                    reason: ChannelEndReason::ProtocolError as i32,
                                })),
                            });
                            break;
                        };
                        let id = msg.id;
                        match payload {
                            channel_request::Payload::Open(open_req) => {
                                if openings.contains_key(&id)
                                    || feeds.contains_key(&id)
                                    || openings.len() + feeds.len()
                                        >= CONVERSATIONS_MAX_SUBSCRIPTIONS
                                {
                                    let _ = out_tx.send(ChannelResponse {
                                        id,
                                        payload: Some(channel_response::Payload::Error(
                                            ErrorEvent {
                                                code: ChannelErrorCode::LimitExceeded as i32,
                                            },
                                        )),
                                    });
                                    continue;
                                }
                                let Some(reference) = open_req.reference else {
                                    let _ = out_tx.send(ChannelResponse {
                                        id,
                                        payload: Some(channel_response::Payload::Error(
                                            ErrorEvent {
                                                code: ChannelErrorCode::InvalidRequest as i32,
                                            },
                                        )),
                                    });
                                    continue;
                                };
                                references.insert(id, reference.clone());
                                let (cancel_tx, cancel_rx) = watch::channel(false);
                                let cfg = OpenTaskConfig {
                                    id,
                                    reference,
                                    service: service.clone(),
                                    out_tx: out_tx.clone(),
                                    internal_tx: internal_tx.clone(),
                                    cancel_rx,
                                    tasks: tasks.clone(),
                                    channel_cancel: cancel.clone(),
                                };
                                let task = tasks.spawn(run_open_subscription(cfg));
                                openings.insert(id, OpeningHandle { cancel_tx, task });
                            }
                            channel_request::Payload::Close(_) => {
                                if let Some(handle) = openings.remove(&id) {
                                    handle.stop();
                                }
                                if let Some(mut feed) = feeds.remove(&id) {
                                    feed.stop();
                                }
                                asked_by_sub.lock_unpoisoned().remove(&id);
                                references.remove(&id);
                                uploads.drop_subscription(id);
                            }
                            channel_request::Payload::Send(send_req) => {
                                let seq = send_req.seq;
                                if !is_valid_conversation_message_text(&send_req.text) {
                                    let _ = out_tx.send(ChannelResponse {
                                        id: 0,
                                        payload: Some(channel_response::Payload::End(EndEvent {
                                            reason: ChannelEndReason::ProtocolError as i32,
                                        })),
                                    });
                                    break;
                                }
                                let Some(reference) = references.get(&id).cloned() else {
                                    let _ = out_tx.send(ChannelResponse {
                                        id,
                                        payload: Some(channel_response::Payload::SendFailed(
                                            SendFailedEvent {
                                                seq,
                                                reason: SendFailureReason::NotOpen as i32,
                                                draft: None,
                                            },
                                        )),
                                    });
                                    continue;
                                };
                                let svc = service.clone();
                                let cl = caller.clone();
                                let tx = out_tx.clone();
                                tasks.spawn(async move {
                                    let outcome =
                                        send_chat_message(&svc, &cl, &reference, send_req.text).await;
                                    let payload = match outcome {
                                        Ok(()) => channel_response::Payload::Sent(SentEvent { seq }),
                                        Err(reason) => channel_response::Payload::SendFailed(
                                            SendFailedEvent {
                                                seq,
                                                reason: reason as i32,
                                                draft: None,
                                            },
                                        ),
                                    };
                                    let _ = tx.send(ChannelResponse {
                                        id,
                                        payload: Some(payload),
                                    });
                                });
                            }
                            channel_request::Payload::Stop(stop_req) => {
                                let seq = stop_req.seq;
                                let Some(reference) = references.get(&id).cloned() else {
                                    let _ = out_tx.send(ChannelResponse {
                                        id,
                                        payload: Some(channel_response::Payload::StopFailed(
                                            StopFailedEvent {
                                                seq,
                                                reason: StopFailureReason::NotOpen as i32,
                                            },
                                        )),
                                    });
                                    continue;
                                };
                                let svc = service.clone();
                                let cl = caller.clone();
                                let tx = out_tx.clone();
                                tasks.spawn(async move {
                                    let outcome = stop_agent_turn(&svc, &cl, &reference).await;
                                    let payload = match outcome {
                                        Ok(()) => {
                                            channel_response::Payload::Stopped(StoppedEvent { seq })
                                        }
                                        Err(reason) => channel_response::Payload::StopFailed(
                                            StopFailedEvent {
                                                seq,
                                                reason: reason as i32,
                                            },
                                        ),
                                    };
                                    let _ = tx.send(ChannelResponse {
                                        id,
                                        payload: Some(payload),
                                    });
                                });
                            }
                            channel_request::Payload::Commands(cmd_req) => {
                                let seq = cmd_req.seq;
                                let reference = references.get(&id).cloned();
                                let adapter: Option<Arc<dyn ChatAdapter>> = None;
                                let svc = service.clone();
                                let tx = out_tx.clone();
                                tasks.spawn(async move {
                                    let commands = match (reference, adapter) {
                                        (Some(r), Some(adapter)) => match svc
                                            .terminal
                                            .resolve_terminal_facts(&r)
                                            .await
                                        {
                                            Some(facts) if !facts.remote_machine => {
                                                adapter
                                                    .commands(&facts, &svc.config.adapter_paths())
                                                    .await
                                            }
                                            _ => Vec::new(),
                                        },
                                        _ => Vec::new(),
                                    };
                                    let _ = tx.send(ChannelResponse {
                                        id,
                                        payload: Some(channel_response::Payload::Commands(
                                            CommandsEvent { seq, commands },
                                        )),
                                    });
                                });
                            }
                            channel_request::Payload::SetConfig(cfg_req) => {
                                let seq = cfg_req.seq;
                                let _ = out_tx.send(ChannelResponse {
                                    id,
                                    payload: Some(channel_response::Payload::ConfigFailed(
                                        ConfigFailedEvent {
                                            seq,
                                            reason: ConfigFailureReason::Unavailable as i32,
                                        },
                                    )),
                                });
                            }
                            channel_request::Payload::Image(slice) => {
                                uploads.receive(id, slice, references.get(&id).cloned());
                            }
                            channel_request::Payload::ImageCancel(cancel) => {
                                uploads.cancel(id, cancel.seq);
                            }
                            channel_request::Payload::Older(older_req) => {
                                let (entries, more) = feeds
                                    .get_mut(&id)
                                    .map(|f| f.older(CONVERSATIONS_OLDER_PAGE_COUNT))
                                    .unwrap_or_else(|| (Vec::new(), false));
                                let _ = out_tx.send(ChannelResponse {
                                    id,
                                    payload: Some(channel_response::Payload::Older(OlderEvent {
                                        seq: older_req.seq,
                                        entries,
                                        more,
                                    })),
                                });
                            }
                            channel_request::Payload::Suggestion(sugg_req) => {
                                let seq = sugg_req.seq;
                                let reference = if feeds.contains_key(&id) {
                                    references.get(&id).cloned()
                                } else {
                                    None
                                };
                                let terminal = service.terminal.clone();
                                let tx = out_tx.clone();
                                tasks.spawn(async move {
                                    let text = match reference {
                                        Some(ref r) => {
                                            match terminal.resolve_terminal_facts(r).await {
                                                Some(facts)
                                                    if !facts.remote_machine
                                                        && facts.app.as_deref()
                                                            == Some(CLAUDE_CODE_APP) =>
                                                {
                                                    terminal.read_terminal_text(r).await.and_then(|t| {
                                                        crate::claude::claude_suggestion(&t)
                                                    })
                                                }
                                                _ => None,
                                            }
                                        }
                                        None => None,
                                    };
                                    let _ = tx.send(ChannelResponse {
                                        id,
                                        payload: Some(channel_response::Payload::Suggestion(
                                            SuggestionEvent { seq, text },
                                        )),
                                    });
                                });
                            }
                            channel_request::Payload::Answer(answer_req) => {
                                let seq = answer_req.seq;
                                if answer_req.entry.is_empty()
                                    || answer_req.entry.len() > 256
                                    || !is_valid_answer_keys(&answer_req.keys)
                                {
                                    let _ = out_tx.send(ChannelResponse {
                                        id: 0,
                                        payload: Some(channel_response::Payload::End(EndEvent {
                                            reason: ChannelEndReason::ProtocolError as i32,
                                        })),
                                    });
                                    break;
                                }
                                let Some(reference) = references.get(&id).cloned() else {
                                    let _ = out_tx.send(ChannelResponse {
                                        id,
                                        payload: Some(channel_response::Payload::AnswerFailed(
                                            AnswerFailedEvent {
                                                seq,
                                                reason: AnswerFailureReason::NotOpen as i32,
                                            },
                                        )),
                                    });
                                    continue;
                                };
                                if !caller_may_control(&service, &caller) {
                                    let _ = out_tx.send(ChannelResponse {
                                        id,
                                        payload: Some(channel_response::Payload::AnswerFailed(
                                            AnswerFailedEvent {
                                                seq,
                                                reason: AnswerFailureReason::Forbidden as i32,
                                            },
                                        )),
                                    });
                                    continue;
                                }
                                let current_asked = asked_by_sub
                                    .lock_unpoisoned().get(&id).cloned();
                                let Some(asked) = current_asked
                                    .filter(|a| a.entry == answer_req.entry)
                                else {
                                    let _ = out_tx.send(ChannelResponse {
                                        id,
                                        payload: Some(channel_response::Payload::AnswerFailed(
                                            AnswerFailedEvent {
                                                seq,
                                                reason: AnswerFailureReason::Stale as i32,
                                            },
                                        )),
                                    });
                                    continue;
                                };
                                let svc = service.clone();
                                let cl = caller.clone();
                                let tx = out_tx.clone();
                                let asked_map = Arc::clone(&asked_by_sub);
                                let entry = answer_req.entry;
                                let keys = answer_req.keys;
                                tasks.spawn(async move {
                                    let outcome = answer_open_question(
                                        &svc,
                                        &cl,
                                        id,
                                        &reference,
                                        &entry,
                                        &keys,
                                        asked.at_ms,
                                        &asked_map,
                                    )
                                    .await;
                                    let payload = match outcome {
                                        Ok(()) => channel_response::Payload::Answered(
                                            AnsweredEvent { seq },
                                        ),
                                        Err(reason) => channel_response::Payload::AnswerFailed(
                                            AnswerFailedEvent {
                                                seq,
                                                reason: reason as i32,
                                            },
                                        ),
                                    };
                                    let _ = tx.send(ChannelResponse {
                                        id,
                                        payload: Some(payload),
                                    });
                                });
                            }
                        }
                    }
                    None => break,
                }
            }
        }
    }

    // Teardown: stop every active watcher, opening poller, and in-flight upload (0 idle wakeups).
    for (_, handle) in openings.drain() {
        handle.stop();
    }
    for (_, mut feed) in feeds.drain() {
        feed.stop();
    }
    asked_by_sub.lock_unpoisoned().clear();
    uploads.close_all();
    references.clear();
    cancel.cancel();
    tasks.close();
}
