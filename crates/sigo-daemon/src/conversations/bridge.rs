//! Host daemon's Unix socket client for a running Chat bridge (`sigo chat <agent>`)
//! (ADR-0012, SIGO-860; mirrors `contexts/conversations/src/server/bridge-feed.ts`).

use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use sigo_protocol::conversations::v1::{
    ConfigFailureReason, ConfigOption, ConversationCommand, ConversationEntry, ImageFailureReason,
    SendFailureReason, StopFailureReason, UnavailableReason,
};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::UnixStream;
use tokio::sync::{mpsc, oneshot, watch};

use crate::chat_bridge::protocol::{
    BridgeMessage, BridgeRequest, parse_bridge_message, serialize_bridge_request,
};
use crate::conversations::budget::{FRAME_ENTRIES_BUDGET, latest_within_budget};
use crate::conversations::claude::{FeedEvent, OpenFeed};

const HELLO_TIMEOUT: Duration = Duration::from_secs(5);
const PROMPT_TIMEOUT: Duration = Duration::from_secs(10);
const STOP_TIMEOUT: Duration = Duration::from_secs(8);

#[derive(Debug)]
enum ReceiptAnswer {
    Prompted,
    Attached(String),
    Stopped(bool),
    ConfigSet(bool),
}

struct BridgeSharedState {
    opened: bool,
    closed: bool,
    history: Vec<ConversationEntry>,
    commands: Vec<ConversationCommand>,
    config: Vec<ConfigOption>,
    event_tx: Option<mpsc::UnboundedSender<FeedEvent>>,
    receipts: HashMap<u64, oneshot::Sender<ReceiptAnswer>>,
}

/// Cloneable handle to an active Chat bridge Unix socket connection.
#[derive(Clone)]
pub struct BridgeFeedHandle {
    writer_tx: mpsc::UnboundedSender<String>,
    shared: Arc<StdMutex<BridgeSharedState>>,
    next_seq: Arc<AtomicU64>,
    refuses_images: bool,
}

impl BridgeFeedHandle {
    pub fn refuses_images(&self) -> bool {
        self.refuses_images
    }

    pub fn commands(&self) -> Vec<ConversationCommand> {
        self.shared
            .lock()
            .map(|g| g.commands.clone())
            .unwrap_or_default()
    }

    pub fn config(&self) -> Vec<ConfigOption> {
        self.shared
            .lock()
            .map(|g| g.config.clone())
            .unwrap_or_default()
    }

    /// Atomically transitions the bridge feed to live streaming mode, returning
    /// `(initial_entries, initial_more, full_history, from_index, initial_config)` so no entries
    /// or config updates arriving between `hello` and `OpenedEvent` can be dropped or duplicated.
    pub fn activate(
        &self,
        latest_count: usize,
        event_tx: mpsc::UnboundedSender<FeedEvent>,
    ) -> (
        Vec<ConversationEntry>,
        bool,
        Vec<ConversationEntry>,
        usize,
        Vec<ConfigOption>,
    ) {
        let Ok(mut guard) = self.shared.lock() else {
            return (Vec::new(), false, Vec::new(), 0, Vec::new());
        };
        guard.opened = true;
        guard.event_tx = Some(event_tx);
        let history = guard.history.clone();
        let latest = latest_within_budget(&history, latest_count, FRAME_ENTRIES_BUDGET);
        let from = history.len().saturating_sub(latest.len());
        let config = guard.config.clone();
        (latest, from > 0, history, from, config)
    }

    async fn send_request(
        &self,
        make_req: impl FnOnce(u64) -> BridgeRequest,
        timeout: Duration,
    ) -> Result<ReceiptAnswer, ()> {
        let seq = self.next_seq.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = oneshot::channel();
        {
            let Ok(mut guard) = self.shared.lock() else {
                return Err(());
            };
            if guard.closed {
                return Err(());
            }
            guard.receipts.insert(seq, tx);
        }
        let mut line = serialize_bridge_request(&make_req(seq));
        line.push('\n');
        if self.writer_tx.send(line).is_err() {
            if let Ok(mut guard) = self.shared.lock() {
                guard.receipts.remove(&seq);
            }
            return Err(());
        }
        match tokio::time::timeout(timeout, rx).await {
            Ok(Ok(ans)) => Ok(ans),
            _ => {
                if let Ok(mut guard) = self.shared.lock() {
                    guard.receipts.remove(&seq);
                }
                Err(())
            }
        }
    }

    pub async fn send_prompt(&self, text: String) -> Result<(), SendFailureReason> {
        if self.is_closed() {
            return Err(SendFailureReason::Unavailable);
        }
        match self
            .send_request(|seq| BridgeRequest::Prompt { seq, text }, PROMPT_TIMEOUT)
            .await
        {
            Ok(ReceiptAnswer::Prompted) => Ok(()),
            _ => Err(SendFailureReason::Unknown),
        }
    }

    pub async fn stop_turn(&self) -> Result<(), StopFailureReason> {
        if self.is_closed() {
            return Err(StopFailureReason::Unavailable);
        }
        match self
            .send_request(|seq| BridgeRequest::Stop { seq }, STOP_TIMEOUT)
            .await
        {
            Ok(ReceiptAnswer::Stopped(true)) => Ok(()),
            Ok(ReceiptAnswer::Stopped(false)) => Err(StopFailureReason::NotStopped),
            _ => Err(StopFailureReason::Unknown),
        }
    }

    pub async fn set_config(
        &self,
        config_id: String,
        value: String,
    ) -> Result<(), ConfigFailureReason> {
        if self.is_closed() {
            return Err(ConfigFailureReason::Unavailable);
        }
        match self
            .send_request(
                |seq| BridgeRequest::SetConfig {
                    seq,
                    config_id,
                    value,
                },
                PROMPT_TIMEOUT,
            )
            .await
        {
            Ok(ReceiptAnswer::ConfigSet(true)) => Ok(()),
            Ok(ReceiptAnswer::ConfigSet(false)) => Err(ConfigFailureReason::Failed),
            _ => Err(ConfigFailureReason::Unknown),
        }
    }

    pub async fn attach_image(
        &self,
        media_type: String,
        bytes: &[u8],
    ) -> Result<String, ImageFailureReason> {
        if self.refuses_images || self.is_closed() {
            return Err(ImageFailureReason::Unavailable);
        }
        let data = BASE64_STANDARD.encode(bytes);
        match self
            .send_request(
                |seq| BridgeRequest::Attach {
                    seq,
                    media_type,
                    data,
                },
                PROMPT_TIMEOUT,
            )
            .await
        {
            Ok(ReceiptAnswer::Attached(name)) => Ok(name),
            _ => Err(ImageFailureReason::Failed),
        }
    }

    fn is_closed(&self) -> bool {
        self.shared.lock().map(|g| g.closed).unwrap_or(true)
    }
}

/// Connects to a Chat bridge Unix socket at `socket_path` and awaits its initial `hello` or
/// `unavailable` message.
pub async fn connect_bridge_feed(
    socket_path: &Path,
    latest_count: usize,
) -> Result<OpenFeed, UnavailableReason> {
    let stream = UnixStream::connect(socket_path)
        .await
        .map_err(|_| UnavailableReason::NoSessionForPid)?;
    let (read_half, mut write_half) = stream.into_split();
    let mut reader = BufReader::new(read_half);

    let mut first_line = String::new();
    let read_res = tokio::time::timeout(HELLO_TIMEOUT, reader.read_line(&mut first_line)).await;
    let Ok(Ok(n)) = read_res else {
        return Err(UnavailableReason::NoSessionForPid);
    };
    if n == 0 {
        return Err(UnavailableReason::NoSessionForPid);
    }

    let first_msg = parse_bridge_message(first_line.trim_end_matches(['\r', '\n']))
        .ok_or(UnavailableReason::NoSessionForPid)?;
    let (conversation_id, initial_history, images) = match first_msg {
        BridgeMessage::Hello {
            conversation_id,
            entries,
            images,
        } => (conversation_id, entries, images),
        BridgeMessage::Unavailable { reason } => return Err(reason.to_proto_reason()),
        _ => return Err(UnavailableReason::NoSessionForPid),
    };

    let (writer_tx, mut writer_rx) = mpsc::unbounded_channel::<String>();
    let (stop_tx, mut stop_rx) = watch::channel(false);
    let shared = Arc::new(StdMutex::new(BridgeSharedState {
        opened: false,
        closed: false,
        history: initial_history.clone(),
        commands: Vec::new(),
        config: Vec::new(),
        event_tx: None,
        receipts: HashMap::new(),
    }));

    let mut stop_writer = stop_rx.clone();
    let shared_writer = Arc::clone(&shared);
    let writer_handle = tokio::spawn(async move {
        loop {
            let line = tokio::select! {
                _ = async { let _ = stop_writer.wait_for(|&v| v).await; } => break,
                maybe = writer_rx.recv() => {
                    let Some(line) = maybe else {
                        break;
                    };
                    line
                }
            };
            if write_half.write_all(line.as_bytes()).await.is_err() {
                break;
            }
            let _ = write_half.flush().await;
        }
        if let Ok(mut guard) = shared_writer.lock() {
            guard.closed = true;
            guard.receipts.clear();
        }
    });

    let shared_reader = Arc::clone(&shared);
    let reader_handle = tokio::spawn(async move {
        let mut line = String::new();
        loop {
            line.clear();
            let read_n = tokio::select! {
                _ = async { let _ = stop_rx.wait_for(|&v| v).await; } => break,
                res = reader.read_line(&mut line) => res.unwrap_or_default(),
            };
            if read_n == 0 {
                break;
            }
            let Some(msg) = parse_bridge_message(line.trim_end_matches(['\r', '\n'])) else {
                continue;
            };
            let Ok(mut guard) = shared_reader.lock() else {
                break;
            };
            match msg {
                BridgeMessage::Entries { entries } => {
                    guard.history.extend(entries.clone());
                    if guard.opened
                        && let Some(ref tx) = guard.event_tx
                    {
                        let _ = tx.send(FeedEvent::Entries(entries));
                    }
                }
                BridgeMessage::Commands { commands } => {
                    guard.commands = commands;
                }
                BridgeMessage::Config { options } => {
                    guard.config = options.clone();
                    if guard.opened
                        && let Some(ref tx) = guard.event_tx
                    {
                        let _ = tx.send(FeedEvent::Config(options));
                    }
                }
                BridgeMessage::Prompted { seq } => {
                    if let Some(waiter) = guard.receipts.remove(&seq) {
                        let _ = waiter.send(ReceiptAnswer::Prompted);
                    }
                }
                BridgeMessage::Attached { seq, name } => {
                    if let Some(waiter) = guard.receipts.remove(&seq) {
                        let _ = waiter.send(ReceiptAnswer::Attached(name));
                    }
                }
                BridgeMessage::Stopped { seq, stopped } => {
                    if let Some(waiter) = guard.receipts.remove(&seq) {
                        let _ = waiter.send(ReceiptAnswer::Stopped(stopped));
                    }
                }
                BridgeMessage::ConfigSet { seq, ok } => {
                    if let Some(waiter) = guard.receipts.remove(&seq) {
                        let _ = waiter.send(ReceiptAnswer::ConfigSet(ok));
                    }
                }
                BridgeMessage::Hello { .. } | BridgeMessage::Unavailable { .. } => {}
            }
        }
        if let Ok(mut guard) = shared_reader.lock() {
            guard.closed = true;
            guard.receipts.clear();
        }
    });

    // Yield once so immediately-following `config`/`commands` frames written right after `hello`
    // have a chance to be parsed before activation (and any later ones still stream via `FeedEvent::Config`).
    tokio::task::yield_now().await;

    let latest = latest_within_budget(&initial_history, latest_count, FRAME_ENTRIES_BUDGET);
    let from = initial_history.len().saturating_sub(latest.len());

    let bridge_handle = BridgeFeedHandle {
        writer_tx,
        shared,
        next_seq: Arc::new(AtomicU64::new(1)),
        refuses_images: !images,
    };

    Ok(OpenFeed {
        conversation_id,
        initial_entries: latest,
        initial_more: from > 0,
        unreadable: false,
        refuses_images: !images,
        bridge: Some(bridge_handle),
        history: initial_history,
        from,
        stop_tx,
        handles: vec![writer_handle, reader_handle],
        tails: Arc::new(StdMutex::new(Vec::new())),
    })
}
