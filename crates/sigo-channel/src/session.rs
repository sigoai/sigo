use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use sigo_types::{BoxFuture, sync::MutexExt};
use tokio::sync::{Notify, mpsc, oneshot, watch};
use tokio::time::Instant;
use tokio_util::task::TaskTracker;

use crate::carrier::{CarrierCloser, CarrierParts};
use crate::compression::{decompress_message, try_compress_message};
use crate::crypto::{AwsLcCryptoProvider, CryptoProvider, DeviceSigner};
use crate::error::{HandshakeError, MuxError};
use crate::handshake::{
    InitiatorConfig, NegotiatedChannel, PeerDevice, ResponderConfig, negotiate_initiator,
    negotiate_responder,
};
use crate::limits::{
    AUTHENTICATION_TIMEOUT, COMPRESSION_THRESHOLD, CREDIT_THRESHOLD, CREDIT_WINDOW,
    HEARTBEAT_DEAD_TIMEOUT, HEARTBEAT_INTERVAL, MAX_BUFFERED_BYTES, MAX_STREAM_MESSAGE,
    MAX_STREAMS, MUX_HEADER_SIZE, SCHEDULING_QUANTUM,
};
use crate::mux_frames::{
    DATA_COMPRESSED, DATA_END, DATA_START, FRAME_CLOSE, FRAME_CREDIT, FRAME_DATA, FRAME_OPEN,
    FRAME_RESET, StreamOptions, StreamPriority, decode_open, encode_mux_frame, encode_open,
};
use crate::transport::{AUTH_ACK, TransportReceiver, TransportSender};

/// Role of a mux session endpoint (determines odd/even stream ID parity and AUTH_ACK direction).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SessionRole {
    Initiator,
    Responder,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SecurityMode {
    Noise,
    Local,
}

/// Optional per-stream callback that clamps maximum accepted incoming message bytes
/// before any payload buffer is allocated. Exceeding a limit `< MAX_STREAM_MESSAGE`
/// resets only that stream without killing the session.
pub type MaxIncomingMessageFn = Arc<dyn Fn(&StreamOptions) -> usize + Send + Sync>;

/// Optional active heartbeat probe callback invoked every `interval` on a live session.
pub type HeartbeatProbeFn =
    Arc<dyn Fn(MuxSession) -> BoxFuture<'static, Result<(), MuxError>> + Send + Sync>;

/// Keepalive configuration for a `MuxSession`.
#[derive(Clone)]
pub struct KeepaliveConfig {
    /// Heartbeat interval (default 15s for Noise sessions).
    pub interval: Duration,
    /// Dead-peer timeout when no inbound activity arrives (default 30s).
    pub dead_timeout: Duration,
    /// Optional active probe invoked every `interval` (e.g., `EnvironmentService/Ping`).
    pub probe: Option<HeartbeatProbeFn>,
}

impl KeepaliveConfig {
    /// Passive dead-peer monitor (30s idle timeout, checked at 15s intervals).
    pub fn passive_default() -> Self {
        Self {
            interval: HEARTBEAT_INTERVAL,
            dead_timeout: HEARTBEAT_DEAD_TIMEOUT,
            probe: None,
        }
    }

    /// Active probe keepalive (15s probe interval, 30s dead timeout).
    pub fn active(probe: HeartbeatProbeFn) -> Self {
        Self {
            interval: HEARTBEAT_INTERVAL,
            dead_timeout: HEARTBEAT_DEAD_TIMEOUT,
            probe: Some(probe),
        }
    }
}

/// Session-level options for `MuxSession`.
#[derive(Clone, Default)]
pub struct SessionOptions {
    pub max_incoming_message_bytes: Option<MaxIncomingMessageFn>,
    pub keepalive: Option<KeepaliveConfig>,
    pub auth_timeout: Option<Duration>,
}

struct OutgoingMessage {
    encoded: Vec<u8>,
    original_len: usize,
    reserved: usize,
    offset: usize,
    written: Option<oneshot::Sender<Result<(), MuxError>>>,
    background_terminal: bool,
}

struct IncomingMessage {
    wire: Vec<u8>,
    original_len: usize,
    reserved: usize,
    offset: usize,
    completed: Option<Vec<u8>>,
}

/// Local sending half of a stream: `close()` queues `CLOSE` after any pending write.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum SendHalf {
    Open,
    /// `close()` was called; `CLOSE` goes out once the queued write drains.
    Closing,
    /// `CLOSE` was written to the wire.
    Closed,
}

struct StreamState {
    id: u32,
    options: StreamOptions,
    max_incoming_bytes: usize,
    opened: bool,
    send_half: SendHalf,
    received_close: bool,
    outgoing: Option<OutgoingMessage>,
    incoming: Option<IncomingMessage>,
    reader: Option<oneshot::Sender<Result<Option<Vec<u8>>, MuxError>>>,
    outgoing_credit: usize,
    incoming_credit: usize,
    awaiting_consumption: bool,
    failure: Option<MuxError>,
    cancel_tx: watch::Sender<bool>,
    finished_tx: watch::Sender<bool>,
    close_sent_tx: watch::Sender<bool>,
}

impl StreamState {
    fn new(id: u32, options: StreamOptions, opened: bool, max_incoming_bytes: usize) -> Self {
        let (cancel_tx, _) = watch::channel(false);
        let (finished_tx, _) = watch::channel(false);
        let (close_sent_tx, _) = watch::channel(false);
        Self {
            id,
            options,
            max_incoming_bytes: max_incoming_bytes.min(MAX_STREAM_MESSAGE),
            opened,
            send_half: SendHalf::Open,
            received_close: false,
            outgoing: None,
            incoming: None,
            reader: None,
            outgoing_credit: CREDIT_WINDOW,
            incoming_credit: CREDIT_WINDOW,
            awaiting_consumption: false,
            failure: None,
            cancel_tx,
            finished_tx,
            close_sent_tx,
        }
    }

    fn effective_priority(&self) -> StreamPriority {
        if let Some(out) = &self.outgoing
            && out.background_terminal
            && self.options.priority == StreamPriority::InteractiveTerminal
        {
            return StreamPriority::BackgroundTerminal;
        }
        self.options.priority
    }

    fn is_ready(&self) -> bool {
        if !self.opened || self.failure.is_some() || self.send_half == SendHalf::Closed {
            return false;
        }
        let Some(out) = &self.outgoing else {
            return self.send_half == SendHalf::Closing;
        };
        if out.offset == 0 {
            !self.awaiting_consumption && self.outgoing_credit >= 9
        } else {
            self.outgoing_credit >= 2
        }
    }

    fn take_frame(&mut self, max_frame_bytes: usize) -> (Vec<u8>, bool, bool) {
        let Some(out) = self.outgoing.as_mut() else {
            self.send_half = SendHalf::Closed;
            return (encode_mux_frame(FRAME_CLOSE, self.id, &[]), false, true);
        };
        let first = out.offset == 0;
        let header_size = if first { 9 } else { 1 };
        // `offset` never passes the encoded length, so these subtractions never saturate.
        let remaining = out.encoded.len().saturating_sub(out.offset);
        let max_by_frame = max_frame_bytes
            .saturating_sub(MUX_HEADER_SIZE)
            .saturating_sub(header_size);
        let max_by_credit = self.outgoing_credit.saturating_sub(header_size);
        let chunk_len = remaining.min(max_by_frame).min(max_by_credit);
        let start = out.offset;
        out.offset = out.offset.saturating_add(chunk_len);
        let end = out.offset == out.encoded.len();
        let compressed = first && out.encoded.len() != out.original_len;

        let mut payload = Vec::with_capacity(crate::numeric::capacity(&[header_size, chunk_len]));
        let flags = (if first { DATA_START } else { 0 })
            | (if end { DATA_END } else { 0 })
            | (if compressed { DATA_COMPRESSED } else { 0 });
        payload.push(flags);
        if first {
            #[expect(
                clippy::cast_possible_truncation,
                reason = "send_with_options rejects messages above MAX_STREAM_MESSAGE (64 MiB), and compressed bytes are kept only when shorter"
            )]
            let (original_len, wire_len) = (out.original_len as u32, out.encoded.len() as u32);
            payload.extend_from_slice(&original_len.to_be_bytes());
            payload.extend_from_slice(&wire_len.to_be_bytes());
        }
        payload.extend(out.encoded.iter().skip(start).take(chunk_len));
        // `chunk_len` is capped by the credit left after the header, so this never saturates.
        self.outgoing_credit = self.outgoing_credit.saturating_sub(payload.len());
        if end {
            self.awaiting_consumption = true;
        }
        (encode_mux_frame(FRAME_DATA, self.id, &payload), end, false)
    }

    fn grant_credit_frame(&mut self, complete: bool) -> Vec<u8> {
        #[expect(
            clippy::cast_possible_truncation,
            reason = "the grant is at most CREDIT_WINDOW (256 KiB)"
        )]
        let amount = CREDIT_WINDOW.saturating_sub(self.incoming_credit) as u32;
        self.incoming_credit = CREDIT_WINDOW;
        let mut payload = Vec::with_capacity(5);
        payload.push(u8::from(complete));
        payload.extend_from_slice(&amount.to_be_bytes());
        encode_mux_frame(FRAME_CREDIT, self.id, &payload)
    }
}

struct PendingOpening {
    stream_id: u32,
    frame: Vec<u8>,
}

enum ScheduledWork {
    AuthAck,
    Control(Vec<u8>),
    Open(Vec<u8>),
    StreamData {
        stream_id: u32,
        frame: Vec<u8>,
        finished_message: bool,
        sent_close: bool,
    },
}

struct SessionState {
    frame_size: usize,
    send_ack: bool,
    pending_auth: bool,
    next_id: u64,
    remote_parity: u32,
    latest_remote_id: u32,
    streams: HashMap<u32, StreamState>,
    /// Round-robin scheduling order of active stream IDs.
    stream_order: Vec<u32>,
    openings: VecDeque<PendingOpening>,
    control: VecDeque<Vec<u8>>,
    buffered_bytes: usize,
    /// Calls the peer had finished when the channel ended, with the last message still unread.
    finished_calls: HashMap<u32, Option<Vec<u8>>>,
    failure: Option<MuxError>,
    authenticated: bool,
    last_inbound: Instant,
    max_incoming_fn: Option<MaxIncomingMessageFn>,
    incoming_stream_tx: mpsc::UnboundedSender<MuxStream>,
}

impl SessionState {
    fn reserve(&mut self, bytes: usize) -> Result<(), MuxError> {
        let buffered = self.buffered_bytes.saturating_add(bytes);
        if buffered > MAX_BUFFERED_BYTES {
            return Err(MuxError::BufferLimitExceeded);
        }
        self.buffered_bytes = buffered;
        Ok(())
    }

    fn release(&mut self, bytes: usize) {
        self.buffered_bytes = self.buffered_bytes.saturating_sub(bytes);
    }

    fn enqueue_control(&mut self, frame: Vec<u8>) -> Result<(), MuxError> {
        if self.control.len() >= MAX_STREAMS * 4 {
            return Err(MuxError::ControlQueueOverflow);
        }
        self.control.push_back(frame);
        Ok(())
    }

    fn remove_stream(&mut self, id: u32) -> Option<StreamState> {
        self.stream_order.retain(|&s| s != id);
        self.streams.remove(&id)
    }

    fn abort_stream(&mut self, id: u32, err: MuxError) {
        if let Some(mut stream) = self.remove_stream(id) {
            stream.failure = Some(err.clone());
            let _ = stream.cancel_tx.send(true);
            if let Some(mut out) = stream.outgoing.take() {
                self.release(out.reserved);
                if let Some(tx) = out.written.take() {
                    let _ = tx.send(Err(err.clone()));
                }
            }
            if let Some(inc) = stream.incoming.take() {
                self.release(inc.reserved);
            }
            if let Some(reader) = stream.reader.take() {
                let _ = reader.send(Err(err));
            }
            let _ = stream.close_sent_tx.send(true);
            let _ = stream.finished_tx.send(true);
        }
    }

    fn try_retire(&mut self, id: u32) {
        let should_retire = self.streams.get(&id).is_some_and(|s| {
            s.received_close && s.send_half == SendHalf::Closed && s.incoming.is_none()
        });
        if should_retire && let Some(stream) = self.remove_stream(id) {
            let _ = stream.close_sent_tx.send(true);
            let _ = stream.finished_tx.send(true);
        }
    }

    fn select_next_work(&mut self) -> Option<ScheduledWork> {
        if self.failure.is_some() {
            return None;
        }
        if self.send_ack {
            self.send_ack = false;
            return Some(ScheduledWork::AuthAck);
        }
        if let Some(ctrl) = self.control.pop_front() {
            return Some(ScheduledWork::Control(ctrl));
        }
        while let Some(opening) = self.openings.pop_front() {
            if let Some(stream) = self.streams.get_mut(&opening.stream_id) {
                stream.opened = true;
                return Some(ScheduledWork::Open(opening.frame));
            }
        }
        // Choose highest-priority (lowest rank) ready stream, rotating it behind equal-priority peers.
        let mut best_pos: Option<usize> = None;
        let mut best_rank = u8::MAX;
        for (pos, &id) in self.stream_order.iter().enumerate() {
            if let Some(stream) = self.streams.get(&id)
                && stream.is_ready()
            {
                let rank = stream.effective_priority().as_wire();
                if rank < best_rank {
                    best_rank = rank;
                    best_pos = Some(pos);
                }
            }
        }
        let pos = best_pos?;
        let id = self.stream_order.remove(pos);
        self.stream_order.push(id);
        let max_bytes = self.frame_size.min(SCHEDULING_QUANTUM);
        let stream = self.streams.get_mut(&id)?;
        let (frame, finished_message, sent_close) = stream.take_frame(max_bytes);
        Some(ScheduledWork::StreamData {
            stream_id: id,
            frame,
            finished_message,
            sent_close,
        })
    }

    fn finish_all(&mut self, err: &MuxError) {
        if self.failure.is_some() {
            return;
        }
        self.failure = Some(err.clone());
        let ids: Vec<u32> = self.streams.keys().copied().collect();
        for id in ids {
            // Only for streams we opened: a request whose caller is gone must not run.
            if id % 2 != self.remote_parity
                && let Some(stream) = self.streams.get_mut(&id)
                && stream.received_close
            {
                let last = stream
                    .incoming
                    .as_mut()
                    .and_then(|inc| inc.completed.take());
                self.finished_calls.insert(id, last);
            }
            self.abort_stream(id, err.clone());
        }
        self.openings.clear();
        self.control.clear();
    }
}

/// Numbers the sessions of this process in the order they opened.
static NEXT_SESSION: AtomicU64 = AtomicU64::new(1);

struct SessionInner {
    number: u64,
    state: Mutex<SessionState>,
    write_notify: Notify,
    closer: CarrierCloser,
    // Publish with `send_replace`: `send` drops the value while nobody is subscribed.
    auth_tx: watch::Sender<Option<Result<(), MuxError>>>,
    closed_tx: watch::Sender<Option<MuxError>>,
    reply: Vec<u8>,
    peer_device: Option<PeerDevice>,
    incoming_stream_rx: tokio::sync::Mutex<mpsc::UnboundedReceiver<MuxStream>>,
    tasks: TaskTracker,
}

impl SessionInner {
    fn fail(&self, err: &MuxError) {
        let should_notify = {
            let mut state = self.state.lock_unpoisoned();
            if state.failure.is_some() {
                false
            } else {
                state.finish_all(err);
                true
            }
        };
        if should_notify {
            if self.auth_tx.borrow().is_none() {
                self.auth_tx.send_replace(Some(Err(err.clone())));
            }
            self.closed_tx.send_replace(Some(err.clone()));
            self.closer.close(err.to_string());
            self.write_notify.notify_waiters();
        }
    }

    fn mark_authenticated(&self) {
        let mut state = self.state.lock_unpoisoned();
        if !state.authenticated {
            state.authenticated = true;
            self.auth_tx.send_replace(Some(Ok(())));
        }
    }
}

/// Handle to a live Secure channel or Local plaintext mux session.
#[derive(Clone)]
pub struct MuxSession {
    inner: Arc<SessionInner>,
}

impl MuxSession {
    /// Establishes an encrypted Noise NK initiator session (using `AwsLcCryptoProvider`)
    /// and waits for `AUTH_ACK` transmission.
    pub async fn open_initiator<D: DeviceSigner>(
        carrier: CarrierParts,
        config: InitiatorConfig<D>,
        options: SessionOptions,
    ) -> Result<Self, MuxError> {
        Self::open_initiator_with_provider(Arc::new(AwsLcCryptoProvider), carrier, config, options)
            .await
    }

    /// Establishes an encrypted Noise NK initiator session with a custom `CryptoProvider`.
    pub async fn open_initiator_with_provider<P: CryptoProvider + 'static, D: DeviceSigner>(
        provider: Arc<P>,
        carrier: CarrierParts,
        config: InitiatorConfig<D>,
        options: SessionOptions,
    ) -> Result<Self, MuxError> {
        let negotiated = negotiate_initiator(provider, carrier, config).await?;
        let session = Self::from_negotiated(negotiated, SessionRole::Initiator, options);
        session.authenticated().await?;
        Ok(session)
    }

    /// Accepts an encrypted Noise NK responder session (using `AwsLcCryptoProvider`).
    /// Returns immediately after sending Flight 2 so the responder may open server-initiated
    /// early streams; await `session.authenticated()` before dispatching authenticated calls.
    pub async fn accept_responder(
        carrier: CarrierParts,
        config: ResponderConfig,
        options: SessionOptions,
    ) -> Result<Self, MuxError> {
        Self::accept_responder_with_provider(
            Arc::new(AwsLcCryptoProvider),
            carrier,
            config,
            options,
        )
        .await
    }

    /// Accepts an encrypted Noise NK responder session with a custom `CryptoProvider`.
    pub async fn accept_responder_with_provider<P: CryptoProvider + 'static>(
        provider: Arc<P>,
        carrier: CarrierParts,
        config: ResponderConfig,
        options: SessionOptions,
    ) -> Result<Self, MuxError> {
        let negotiated = negotiate_responder(provider, carrier, config).await?;
        Ok(Self::from_negotiated(
            negotiated,
            SessionRole::Responder,
            options,
        ))
    }

    /// Opens a plaintext mux session with NO Noise layer.
    /// Use ONLY on carriers that already authenticate the Local owner (e.g. local Unix socket).
    pub fn open_local(carrier: CarrierParts, role: SessionRole, options: SessionOptions) -> Self {
        let frame_size = carrier.max_frame_size;
        Self::spawn::<AwsLcCryptoProvider>(
            carrier,
            TransportSender::Plaintext { frame_size },
            TransportReceiver::Plaintext,
            role,
            SecurityMode::Local,
            Vec::new(),
            None,
            options,
        )
    }

    /// Opens a plaintext mux session over a local Unix domain socket (no Noise, per ADR-0072).
    #[cfg(unix)]
    pub fn open_local_unix(
        stream: tokio::net::UnixStream,
        role: SessionRole,
        options: SessionOptions,
    ) -> Result<Self, MuxError> {
        let carrier =
            crate::carrier::unix_stream_carrier(stream, crate::limits::MAX_SECURE_CHANNEL_FRAME)?;
        Ok(Self::open_local(carrier, role, options))
    }

    /// Wraps an already-negotiated Noise channel into a live `MuxSession`.
    pub fn from_negotiated<P: CryptoProvider + 'static>(
        negotiated: NegotiatedChannel<P>,
        role: SessionRole,
        options: SessionOptions,
    ) -> Self {
        let carrier = CarrierParts {
            max_frame_size: negotiated.max_frame_size,
            sender: negotiated.carrier_tx,
            receiver: negotiated.carrier_rx,
            closer: negotiated.closer,
        };
        Self::spawn(
            carrier,
            TransportSender::Noise(negotiated.sender),
            TransportReceiver::Noise(negotiated.receiver),
            role,
            SecurityMode::Noise,
            negotiated.reply,
            negotiated.peer_device,
            options,
        )
    }

    #[expect(
        clippy::too_many_arguments,
        reason = "parameter struct waits for a second use"
    )]
    fn spawn<P: CryptoProvider + 'static>(
        carrier: CarrierParts,
        mut transport_tx: TransportSender<P>,
        mut transport_rx: TransportReceiver<P>,
        role: SessionRole,
        security: SecurityMode,
        reply: Vec<u8>,
        peer_device: Option<PeerDevice>,
        options: SessionOptions,
    ) -> Self {
        let frame_size = transport_tx.frame_size();
        let next_id: u64 = match role {
            SessionRole::Initiator => 1,
            SessionRole::Responder => 2,
        };
        let remote_parity = u32::from(next_id.is_multiple_of(2));
        let send_ack = security == SecurityMode::Noise && role == SessionRole::Initiator;
        let pending_auth = security == SecurityMode::Noise && role == SessionRole::Responder;
        let initially_auth = !send_ack && !pending_auth;

        // Unbounded: the session dispatches OPEN synchronously under its state lock and owns
        // both ends. MAX_STREAMS limits live streams, but RESET can leave handles queued.
        let (incoming_stream_tx, incoming_stream_rx) = mpsc::unbounded_channel();
        let (auth_tx, _) = watch::channel(if initially_auth { Some(Ok(())) } else { None });
        let (closed_tx, _) = watch::channel(None);

        let inner = Arc::new(SessionInner {
            number: NEXT_SESSION.fetch_add(1, Ordering::Relaxed),
            state: Mutex::new(SessionState {
                frame_size,
                send_ack,
                pending_auth,
                next_id,
                remote_parity,
                latest_remote_id: 0,
                streams: HashMap::new(),
                stream_order: Vec::new(),
                openings: VecDeque::new(),
                control: VecDeque::new(),
                buffered_bytes: 0,
                finished_calls: HashMap::new(),
                failure: None,
                authenticated: initially_auth,
                last_inbound: Instant::now(),
                max_incoming_fn: options.max_incoming_message_bytes,
                incoming_stream_tx,
            }),
            write_notify: Notify::new(),
            closer: carrier.closer.clone(),
            auth_tx,
            closed_tx,
            reply,
            peer_device,
            incoming_stream_rx: tokio::sync::Mutex::new(incoming_stream_rx),
            tasks: TaskTracker::new(),
        });

        // Auth timeout guard for Noise sessions.
        if !initially_auth {
            let auth_inner = Arc::clone(&inner);
            let auth_timeout = options.auth_timeout.unwrap_or(AUTHENTICATION_TIMEOUT);
            inner.tasks.spawn(async move {
                let mut rx = auth_inner.auth_tx.subscribe();
                tokio::select! {
                    () = tokio::time::sleep(auth_timeout) => {
                        let not_auth = !auth_inner.state.lock_unpoisoned().authenticated;
                        if not_auth {
                            auth_inner.fail(&MuxError::AuthenticationTimeout);
                        }
                    }
                    _ = rx.wait_for(Option::is_some) => {}
                }
            });
        }

        // Writer pump task.
        let writer_inner = Arc::clone(&inner);
        let mut carrier_tx = carrier.sender;
        inner.tasks.spawn(async move {
            loop {
                let notified = writer_inner.write_notify.notified();
                let work = {
                    let mut state = writer_inner.state.lock_unpoisoned();
                    if state.failure.is_some() {
                        break;
                    }
                    state.select_next_work()
                };

                let Some(work) = work else {
                    notified.await;
                    continue;
                };

                // Check outbound rekey before sending application record.
                if let Err(err) = transport_tx.rotate_if_due(&mut *carrier_tx).await {
                    writer_inner.fail(&err);
                    break;
                }

                match work {
                    ScheduledWork::AuthAck => {
                        if let Err(err) = transport_tx.send(&mut *carrier_tx, vec![AUTH_ACK]).await
                        {
                            writer_inner.fail(&err);
                            break;
                        }
                        writer_inner.mark_authenticated();
                    }
                    ScheduledWork::Control(frame) | ScheduledWork::Open(frame) => {
                        if let Err(err) = transport_tx.send(&mut *carrier_tx, frame).await {
                            writer_inner.fail(&err);
                            break;
                        }
                    }
                    ScheduledWork::StreamData {
                        stream_id,
                        frame,
                        finished_message,
                        sent_close,
                    } => {
                        if let Err(err) = transport_tx.send(&mut *carrier_tx, frame).await {
                            writer_inner.fail(&err);
                            break;
                        }
                        let mut state = writer_inner.state.lock_unpoisoned();
                        if finished_message {
                            let released = if let Some(stream) = state.streams.get_mut(&stream_id)
                                && let Some(mut out) = stream.outgoing.take()
                            {
                                if let Some(tx) = out.written.take() {
                                    let _ = tx.send(Ok(()));
                                }
                                Some(out.reserved)
                            } else {
                                None
                            };
                            if let Some(bytes) = released {
                                state.release(bytes);
                            }
                        }
                        if sent_close {
                            if let Some(stream) = state.streams.get(&stream_id) {
                                let _ = stream.close_sent_tx.send(true);
                            }
                            state.try_retire(stream_id);
                        }
                    }
                }
            }
        });

        // Reader task.
        let reader_inner = Arc::clone(&inner);
        let mut carrier_rx = carrier.receiver;
        inner.tasks.spawn(async move {
            loop {
                match transport_rx.next(&mut *carrier_rx).await {
                    Ok(frame) => {
                        let res = dispatch_incoming(&reader_inner, &frame);
                        if let Err(err) = res {
                            reader_inner.fail(&err);
                            break;
                        }
                    }
                    Err(err) => {
                        reader_inner.fail(&err);
                        break;
                    }
                }
            }
        });

        // Optional keepalive / heartbeat driver (15s probe, 30s dead timeout).
        let session = Self {
            inner: Arc::clone(&inner),
        };
        if let Some(keepalive) = options.keepalive {
            let ka_session = session.clone();
            let ka_inner = Arc::clone(&inner);
            let now = Instant::now();
            let first_tick = now.checked_add(keepalive.interval).unwrap_or(now);
            inner.tasks.spawn(async move {
                let mut closed_rx = ka_inner.closed_tx.subscribe();
                let mut ticker = tokio::time::interval_at(first_tick, keepalive.interval);
                ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
                loop {
                    tokio::select! {
                        _ = closed_rx.wait_for(Option::is_some) => break,
                        _ = ticker.tick() => {
                            let idle = {
                                let state = ka_inner.state.lock_unpoisoned();
                                if state.failure.is_some() {
                                    break;
                                }
                                state.last_inbound.elapsed()
                            };
                            if idle >= keepalive.dead_timeout {
                                ka_inner.fail(&MuxError::HeartbeatTimeout);
                                break;
                            }
                            if let Some(probe) = &keepalive.probe {
                                let probe_fn = Arc::clone(probe);
                                let probe_session = ka_session.clone();
                                let probe_inner = Arc::clone(&ka_inner);
                                let remaining = keepalive.dead_timeout.saturating_sub(idle);
                                ka_inner.tasks.spawn(async move {
                                    if let Ok(Ok(())) = tokio::time::timeout(remaining, probe_fn(probe_session)).await {} else {
                                        let elapsed = probe_inner
                                            .state
                                            .lock_unpoisoned()
                                            .last_inbound
                                            .elapsed();
                                        if elapsed >= keepalive.dead_timeout {
                                            probe_inner.fail(&MuxError::HeartbeatTimeout);
                                        }
                                    }
                                });
                            }
                        }
                    }
                }
            });
        }

        // Kick writer pump (e.g. to send AUTH_ACK immediately for initiator).
        inner.write_notify.notify_one();
        session
    }

    /// Resolves once authentication completes (for initiator: AUTH_ACK sent; for responder: AUTH_ACK received).
    pub async fn authenticated(&self) -> Result<(), MuxError> {
        let mut rx = self.inner.auth_tx.subscribe();
        let val = rx
            .wait_for(Option::is_some)
            .await
            .map_err(|_| MuxError::SessionClosed("session dropped".into()))?;
        val.clone()
            .unwrap_or_else(|| Err(MuxError::SessionClosed("session dropped".into())))
    }

    /// Resolves with the terminal error when the session closes.
    pub async fn closed(&self) -> MuxError {
        let mut rx = self.inner.closed_tx.subscribe();
        match rx.wait_for(Option::is_some).await {
            Ok(val) => val
                .clone()
                .unwrap_or_else(|| MuxError::SessionClosed("closed".into())),
            Err(_) => MuxError::SessionClosed("session dropped".into()),
        }
    }

    /// Handshake reply bytes received by the initiator in Flight 2.
    pub fn reply(&self) -> &[u8] {
        &self.inner.reply
    }

    /// Accepted peer device identity on a responder session.
    pub fn peer_device(&self) -> Option<&PeerDevice> {
        self.inner.peer_device.as_ref()
    }

    /// Number of streams currently tracked by this session (not yet retired).
    pub fn active_stream_count(&self) -> usize {
        self.inner.state.lock_unpoisoned().streams.len()
    }

    /// Bytes currently buffered across all streams and control queues in this session.
    pub fn buffered_bytes(&self) -> usize {
        self.inner.state.lock_unpoisoned().buffered_bytes
    }

    /// Opens a new mux stream with the next local stream ID (odd for initiator, even for responder).
    pub fn open_stream(&self, options: &StreamOptions) -> Result<MuxStream, MuxError> {
        let stream = {
            let mut state = self.inner.state.lock_unpoisoned();
            if let Some(err) = &state.failure {
                return Err(err.clone());
            }
            if state.streams.len() >= MAX_STREAMS || state.next_id > u64::from(u32::MAX) {
                return Err(MuxError::StreamLimitExceeded);
            }
            let payload = encode_open(options, state.frame_size)?;
            let normalized = decode_open(&payload)?;
            let id = u32::try_from(state.next_id).map_err(|_| MuxError::StreamLimitExceeded)?;
            // Checked against u32::MAX above, so a u64 cannot overflow here.
            state.next_id = state.next_id.saturating_add(2);
            let max_incoming = state
                .max_incoming_fn
                .as_ref()
                .map_or(MAX_STREAM_MESSAGE, |f| f(&normalized));
            let stream_state = StreamState::new(id, normalized.clone(), false, max_incoming);
            let cancel_rx = stream_state.cancel_tx.subscribe();
            let finished_rx = stream_state.finished_tx.subscribe();
            let close_sent_rx = stream_state.close_sent_tx.subscribe();
            state.streams.insert(id, stream_state);
            state.stream_order.push(id);
            state.openings.push_back(PendingOpening {
                stream_id: id,
                frame: encode_mux_frame(FRAME_OPEN, id, &payload),
            });
            MuxStream {
                id,
                options: normalized,
                session: Arc::clone(&self.inner),
                cancel_rx,
                finished_rx,
                close_sent_rx,
            }
        };
        self.inner.write_notify.notify_one();
        Ok(stream)
    }

    /// Accepts the next peer-opened mux stream, or returns `None` if the session has closed.
    pub async fn accept_stream(&self) -> Option<MuxStream> {
        let mut rx = self.inner.incoming_stream_rx.lock().await;
        let mut closed_rx = self.inner.closed_tx.subscribe();
        tokio::select! {
            biased;
            maybe = rx.recv() => maybe,
            _ = closed_rx.wait_for(Option::is_some) => rx.try_recv().ok(),
        }
    }

    /// Closes the session and aborts all active streams.
    pub fn close(&self, reason: impl Into<String>) {
        self.inner.fail(&MuxError::SessionClosed(reason.into()));
    }
}

fn dispatch_incoming(inner: &Arc<SessionInner>, bytes: &[u8]) -> Result<(), MuxError> {
    let mut wake_writer = false;
    let res = {
        let mut state = inner.state.lock_unpoisoned();
        state.last_inbound = Instant::now();

        if state.pending_auth {
            if bytes != [AUTH_ACK] {
                return Err(MuxError::ExpectedAuthAck);
            }
            state.pending_auth = false;
            state.authenticated = true;
            inner.auth_tx.send_replace(Some(Ok(())));
            return Ok(());
        }

        let Some((&[frame_type, id0, id1, id2, id3], payload)) =
            bytes.split_first_chunk::<MUX_HEADER_SIZE>()
        else {
            return Err(MuxError::InvalidFrame);
        };
        if !matches!(
            frame_type,
            FRAME_OPEN | FRAME_DATA | FRAME_CREDIT | FRAME_CLOSE | FRAME_RESET
        ) {
            return Err(MuxError::InvalidFrame);
        }
        let id = u32::from_be_bytes([id0, id1, id2, id3]);
        if id == 0 {
            return Err(MuxError::InvalidStreamId);
        }
        let from_remote = (id % 2) == state.remote_parity;

        if frame_type == FRAME_OPEN {
            if !from_remote || id <= state.latest_remote_id || state.streams.len() >= MAX_STREAMS {
                return Err(MuxError::InvalidPeerStreamId);
            }
            let options = decode_open(payload)?;
            state.latest_remote_id = id;
            let max_incoming = state
                .max_incoming_fn
                .as_ref()
                .map_or(MAX_STREAM_MESSAGE, |f| f(&options));
            let stream_state = StreamState::new(id, options.clone(), true, max_incoming);
            let cancel_rx = stream_state.cancel_tx.subscribe();
            let finished_rx = stream_state.finished_tx.subscribe();
            let close_sent_rx = stream_state.close_sent_tx.subscribe();
            state.streams.insert(id, stream_state);
            state.stream_order.push(id);
            let handle = MuxStream {
                id,
                options,
                session: Arc::clone(inner),
                cancel_rx,
                finished_rx,
                close_sent_rx,
            };
            let _ = state.incoming_stream_tx.send(handle);
            return Ok(());
        }

        if !state.streams.contains_key(&id) {
            let unopened = if from_remote {
                id > state.latest_remote_id
            } else {
                u64::from(id) >= state.next_id
            };
            if unopened {
                return Err(MuxError::UnopenedStream);
            }
            // In-flight frame arrived after local reset/retire: ignore safely.
            return Ok(());
        }

        let is_opened = state.streams.get(&id).is_some_and(|s| s.opened);
        if !is_opened {
            return Err(MuxError::UnopenedStream);
        }

        match frame_type {
            FRAME_DATA => {
                wake_writer = receive_data(&mut state, id, payload)?;
            }
            FRAME_CREDIT => {
                receive_credit(&mut state, id, payload)?;
                wake_writer = true;
            }
            FRAME_CLOSE => {
                receive_close(&mut state, id, payload)?;
            }
            FRAME_RESET => {
                if !payload.is_empty() {
                    return Err(MuxError::InvalidReset);
                }
                state.abort_stream(id, MuxError::StreamReset);
            }
            _ => return Err(MuxError::InvalidFrame),
        }
        Ok(())
    };
    if wake_writer {
        inner.write_notify.notify_one();
    }
    res
}

fn receive_credit(state: &mut SessionState, id: u32, payload: &[u8]) -> Result<(), MuxError> {
    let &[complete @ (0 | 1), a0, a1, a2, a3] = payload else {
        return Err(MuxError::InvalidCredit);
    };
    let complete = complete == 1;
    let amount = u32::from_be_bytes([a0, a1, a2, a3]) as usize;
    let stream = state.streams.get_mut(&id).ok_or(MuxError::UnopenedStream)?;
    let credit = stream.outgoing_credit.saturating_add(amount);
    if amount == 0
        || credit > CREDIT_WINDOW
        || (complete && (!stream.awaiting_consumption || credit != CREDIT_WINDOW))
    {
        return Err(MuxError::CreditOutOfOrder);
    }
    stream.outgoing_credit = credit;
    if complete {
        stream.awaiting_consumption = false;
    }
    Ok(())
}

fn receive_data(state: &mut SessionState, id: u32, payload: &[u8]) -> Result<bool, MuxError> {
    let Some((&flags, after_flags)) = payload.split_first() else {
        return Err(MuxError::InvalidData);
    };
    let first = (flags & DATA_START) != 0;
    let end = (flags & DATA_END) != 0;
    let compressed = (flags & DATA_COMPRESSED) != 0;
    // A START chunk carries `[original_len: u32][wire_len: u32]` before its bytes.
    let (lengths, chunk) = if first {
        match after_flags.split_first_chunk::<8>() {
            Some((lengths, chunk)) => (Some(*lengths), chunk),
            None => (None, after_flags),
        }
    } else {
        (None, after_flags)
    };

    let (should_reset_stream, begin_reservation) = {
        let stream = state.streams.get(&id).ok_or(MuxError::UnopenedStream)?;
        if stream.received_close
            || (first && lengths.is_none())
            || payload.len() > stream.incoming_credit
            || (flags & !(DATA_START | DATA_END | DATA_COMPRESSED)) != 0
            || (!first && (compressed || chunk.is_empty()))
            || first == stream.incoming.is_some()
            || stream
                .incoming
                .as_ref()
                .is_some_and(|i| i.completed.is_some())
        {
            return Err(MuxError::InvalidData);
        }

        if let Some([o0, o1, o2, o3, w0, w1, w2, w3]) = lengths {
            let orig_len = u32::from_be_bytes([o0, o1, o2, o3]) as usize;
            let wire_len = u32::from_be_bytes([w0, w1, w2, w3]) as usize;
            if orig_len > stream.max_incoming_bytes
                && stream.max_incoming_bytes < MAX_STREAM_MESSAGE
            {
                (true, None)
            } else {
                let valid_lengths = orig_len <= MAX_STREAM_MESSAGE
                    && if compressed {
                        stream.options.compressible
                            && orig_len >= COMPRESSION_THRESHOLD
                            && wire_len < orig_len
                    } else {
                        wire_len == orig_len
                    };
                if !valid_lengths {
                    return Err(MuxError::InvalidMessageLengths);
                }
                let reserved = if compressed {
                    wire_len.saturating_add(orig_len).saturating_add(1)
                } else {
                    orig_len
                };
                (false, Some((orig_len, wire_len, reserved)))
            }
        } else {
            (false, None)
        }
    };

    if should_reset_stream {
        state.enqueue_control(encode_mux_frame(FRAME_RESET, id, &[]))?;
        state.abort_stream(id, MuxError::StreamReset);
        return Ok(true);
    }

    if let Some((orig_len, wire_len, reserved)) = begin_reservation {
        state.reserve(reserved)?;
        let stream = state.streams.get_mut(&id).ok_or(MuxError::UnopenedStream)?;
        stream.incoming = Some(IncomingMessage {
            wire: vec![0u8; wire_len],
            original_len: orig_len,
            reserved,
            offset: 0,
            completed: None,
        });
    }

    let mut wake_writer = false;
    let mut credit_frame_to_send: Option<Vec<u8>> = None;
    let mut consumed_reserved: Option<usize> = None;

    {
        let stream = state.streams.get_mut(&id).ok_or(MuxError::UnopenedStream)?;
        let inc = stream.incoming.as_mut().ok_or(MuxError::InvalidData)?;
        let next_offset = inc.offset.saturating_add(chunk.len());
        let completes = next_offset == inc.wire.len();
        let destination = inc
            .wire
            .get_mut(inc.offset..next_offset)
            .filter(|_| end == completes)
            .ok_or(MuxError::MessageLengthMismatch)?;
        destination.copy_from_slice(chunk);
        stream.incoming_credit = stream
            .incoming_credit
            .checked_sub(payload.len())
            .ok_or(MuxError::InvalidCredit)?;
        inc.offset = next_offset;

        if end {
            let result = if inc.wire.len() == inc.original_len {
                std::mem::take(&mut inc.wire)
            } else {
                decompress_message(&inc.wire, inc.original_len)?
            };
            if let Some(reader) = stream.reader.take() {
                match reader.send(Ok(Some(result))) {
                    Ok(()) => {
                        consumed_reserved = Some(inc.reserved);
                        stream.incoming = None;
                        credit_frame_to_send = Some(stream.grant_credit_frame(true));
                    }
                    Err(Ok(Some(undelivered))) => {
                        inc.completed = Some(undelivered);
                    }
                    Err(_) => {}
                }
            } else {
                inc.completed = Some(result);
            }
        } else if stream.incoming_credit <= CREDIT_THRESHOLD {
            credit_frame_to_send = Some(stream.grant_credit_frame(false));
        }
    }

    if let Some(reserved) = consumed_reserved {
        state.release(reserved);
        state.try_retire(id);
    }
    if let Some(frame) = credit_frame_to_send {
        state.enqueue_control(frame)?;
        wake_writer = true;
    }

    Ok(wake_writer)
}

fn receive_close(state: &mut SessionState, id: u32, payload: &[u8]) -> Result<(), MuxError> {
    {
        let stream = state.streams.get_mut(&id).ok_or(MuxError::UnopenedStream)?;
        let has_incomplete_incoming = stream
            .incoming
            .as_ref()
            .is_some_and(|inc| inc.completed.is_none());
        if !payload.is_empty() || stream.received_close || has_incomplete_incoming {
            return Err(MuxError::InvalidClose);
        }
        stream.received_close = true;
        if let Some(reader) = stream.reader.take() {
            let _ = reader.send(Ok(None));
        }
    }
    state.try_retire(id);
    Ok(())
}

/// Bidirectional message-framed mux stream within a `MuxSession`.
pub struct MuxStream {
    id: u32,
    options: StreamOptions,
    session: Arc<SessionInner>,
    cancel_rx: watch::Receiver<bool>,
    finished_rx: watch::Receiver<bool>,
    close_sent_rx: watch::Receiver<bool>,
}

/// Observes one stream's outbound CLOSE without keeping the stream itself alive.
/// A reset or carrier failure also releases the waiter.
#[derive(Clone)]
pub struct CloseReceipt(watch::Receiver<bool>);

impl CloseReceipt {
    pub async fn wait(mut self) {
        let _ = self.0.wait_for(|&sent| sent).await;
    }
}

impl MuxStream {
    pub fn id(&self) -> u32 {
        self.id
    }

    /// The number of its session in this process. A session that opened later has a higher one.
    pub fn session_number(&self) -> u64 {
        self.session.number
    }

    pub fn options(&self) -> &StreamOptions {
        &self.options
    }

    /// Returns true if the stream has been reset or the session failed.
    pub fn is_cancelled(&self) -> bool {
        *self.cancel_rx.borrow()
    }

    /// Resolves when the stream is reset or the underlying session closes with an error.
    pub async fn cancelled(&self) {
        let mut rx = self.cancel_rx.clone();
        let _ = rx.wait_for(|&v| v).await;
    }

    /// Resolves when both halves finish cleanly, or on reset / session failure.
    pub async fn finished(&self) {
        let mut rx = self.finished_rx.clone();
        let _ = rx.wait_for(|&v| v).await;
    }

    /// Sends one complete message on this stream and resolves when its final DATA chunk is sent.
    pub async fn send(&self, bytes: Vec<u8>) -> Result<(), MuxError> {
        self.send_with_options(bytes, false).await
    }

    /// Sends one complete message, optionally demoting an `InteractiveTerminal` stream to
    /// `BackgroundTerminal` priority for this write.
    pub async fn send_with_options(
        &self,
        bytes: Vec<u8>,
        background_terminal: bool,
    ) -> Result<(), MuxError> {
        if bytes.len() > MAX_STREAM_MESSAGE {
            return Err(MuxError::StreamCannotSend);
        }
        let original_len = bytes.len();
        let should_compress = self.options.compressible && original_len >= COMPRESSION_THRESHOLD;
        let encoded = if should_compress {
            try_compress_message(&bytes).unwrap_or(bytes)
        } else {
            bytes
        };
        let reserved = if should_compress {
            original_len.saturating_mul(2)
        } else {
            original_len
        };

        let rx = {
            let mut state = self.session.state.lock_unpoisoned();
            if let Some(err) = &state.failure {
                return Err(err.clone());
            }
            {
                let stream = state.streams.get(&self.id).ok_or(MuxError::StreamReset)?;
                if let Some(err) = &stream.failure {
                    return Err(err.clone());
                }
                if stream.send_half != SendHalf::Open || stream.outgoing.is_some() {
                    return Err(MuxError::StreamCannotSend);
                }
            }
            state.reserve(reserved)?;
            let (tx, rx) = oneshot::channel();
            let stream = state
                .streams
                .get_mut(&self.id)
                .ok_or(MuxError::StreamReset)?;
            stream.outgoing = Some(OutgoingMessage {
                encoded,
                original_len,
                reserved,
                offset: 0,
                written: Some(tx),
                background_terminal,
            });
            rx
        };

        self.session.write_notify.notify_one();
        rx.await.map_err(|_| MuxError::StreamReset)?
    }

    /// Reads the next complete message from the peer, returning `Ok(None)` on clean peer `CLOSE`.
    pub async fn recv(&self) -> Result<Option<Vec<u8>>, MuxError> {
        struct ReaderGuard<'a> {
            session: &'a Arc<SessionInner>,
            id: u32,
            armed: bool,
        }

        impl Drop for ReaderGuard<'_> {
            fn drop(&mut self) {
                if self.armed {
                    let mut state = self.session.state.lock_unpoisoned();
                    if let Some(stream) = state.streams.get_mut(&self.id) {
                        stream.reader = None;
                    }
                }
            }
        }

        let pending_rx = {
            let mut state = self.session.state.lock_unpoisoned();
            let Some(stream) = state.streams.get_mut(&self.id) else {
                if let Some(last) = state.finished_calls.get_mut(&self.id) {
                    return Ok(last.take());
                }
                if *self.cancel_rx.borrow() {
                    return Err(state.failure.clone().unwrap_or(MuxError::StreamReset));
                }
                return Ok(None);
            };
            if let Some(err) = &stream.failure {
                return Err(err.clone());
            }
            if stream.reader.is_some() {
                return Err(MuxError::InvalidData);
            }
            if let Some(inc) = stream.incoming.as_mut()
                && let Some(result) = inc.completed.take()
            {
                let reserved = inc.reserved;
                stream.incoming = None;
                let credit_frame = stream.grant_credit_frame(true);
                state.release(reserved);
                let queued = state.enqueue_control(credit_frame);
                state.try_retire(self.id);
                drop(state);
                if let Err(err) = queued {
                    // Without this credit the peer could never send on the stream again.
                    self.session.fail(&err);
                    return Err(err);
                }
                self.session.write_notify.notify_one();
                return Ok(Some(result));
            }
            if stream.received_close {
                return Ok(None);
            }
            let (tx, rx) = oneshot::channel();
            stream.reader = Some(tx);
            rx
        };

        let mut guard = ReaderGuard {
            session: &self.session,
            id: self.id,
            armed: true,
        };
        let outcome = pending_rx.await.map_err(|_| MuxError::StreamReset)?;
        guard.armed = false;
        outcome
    }

    /// Half-closes the sending direction after any queued write finishes.
    pub fn close(&self) {
        let should_wake = {
            let mut state = self.session.state.lock_unpoisoned();
            if let Some(stream) = state.streams.get_mut(&self.id)
                && stream.send_half == SendHalf::Open
                && stream.failure.is_none()
            {
                stream.send_half = SendHalf::Closing;
                true
            } else {
                false
            }
        };
        if should_wake {
            self.session.write_notify.notify_one();
        }
    }

    /// Half-closes the sending direction and waits until the `CLOSE` frame is flushed on the wire
    /// (or the stream/session fails), so a trailer written immediately before is never raced by
    /// session shutdown or a subsequent `RESET`.
    pub async fn close_and_flush(&self) {
        self.close();
        self.close_receipt().wait().await;
    }

    /// Subscribes before a handler returns so its caller can wait for the exact reply.
    pub fn close_receipt(&self) -> CloseReceipt {
        CloseReceipt(self.close_sent_rx.clone())
    }

    /// Aborts both sending and receiving halves and transmits `RESET` if `OPEN` was already sent.
    pub fn reset(&self) {
        let mut wake = false;
        let overflow_err = {
            let mut state = self.session.state.lock_unpoisoned();
            let send_reset = state
                .streams
                .get(&self.id)
                .is_some_and(|s| s.opened && s.failure.is_none());
            let mut overflow = None;
            if send_reset {
                if let Err(err) = state.enqueue_control(encode_mux_frame(FRAME_RESET, self.id, &[]))
                {
                    overflow = Some(err);
                } else {
                    wake = true;
                }
            }
            state.abort_stream(self.id, MuxError::StreamReset);
            overflow
        };
        if let Some(err) = overflow_err {
            self.session.fail(&err);
        } else if wake {
            self.session.write_notify.notify_one();
        }
    }
}

/// Converts a `HandshakeError` into `MuxError` cleanly.
pub fn handshake_to_mux(err: HandshakeError) -> MuxError {
    MuxError::Transport(err)
}

#[cfg(test)]
mod prop_tests;
