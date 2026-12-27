//! Async `herdr-core` client session supporting plain NDJSON mode, 9-byte framed multiplexing,
//! byte credits, cross-frame event reassembly, active liveness heartbeat, and fd handoff.

use crate::error::{
    CoreError, CoreIdentityChangedError, CoreProtocolError, CoreSessionError, CoreSessionErrorCode,
    CoreSessionErrorStage,
};
use crate::events::{CoreEventNotification, EventSnapshot, parse_event_notification};
use crate::framing::{
    CONTROL_CHANNEL, CoreFrame, FrameKind, Grid, HEADER_BYTES, HandshakeIdentity, JsonLines,
    MAX_MESSAGE_BYTES, decode_credit_payload, decode_resize_payload, decode_size_control_payload,
    drain_frames, drain_lines, encode_credit_payload, encode_facts_payload, encode_frame,
    encode_json_rpc_request, encode_resize_payload, encode_size_control_payload,
    parse_handshake_result, parse_json_rpc_message,
};
#[cfg(unix)]
use crate::handoff::{CoreConnectionHandoff, CoreHandoffMetadata};
use crate::types::{
    AttachResult, Display, DocGetParams, DocGetResult, DocSetParams, DocSetResult,
    EventsSubscribeParams, InterruptResult, ListResult, METHOD_DOC_GET, METHOD_DOC_SET,
    METHOD_EVENTS_SUBSCRIBE, METHOD_HELLO, METHOD_MACHINE_CONNECT, METHOD_MACHINE_LIST,
    METHOD_MACHINE_RM, METHOD_SERVER_STATUS, METHOD_TERMINAL_ATTACH, METHOD_TERMINAL_GET,
    METHOD_TERMINAL_INTERRUPT, METHOD_TERMINAL_KEYS, METHOD_TERMINAL_KILL, METHOD_TERMINAL_LABEL,
    METHOD_TERMINAL_LIST, METHOD_TERMINAL_READ, METHOD_TERMINAL_RM, METHOD_TERMINAL_RUN,
    METHOD_TERMINAL_SEND, MachineConnectParams, MachineListResult, MachineRmParams, MachineView,
    ReadResult, RemoveResult, RunResult, SendResult, StatusResult, SubscribeResult, Terminal,
    TerminalAttachParams, TerminalGetParams, TerminalInterruptParams, TerminalKeysParams,
    TerminalKillParams, TerminalLabelParams, TerminalListParams, TerminalReadParams,
    TerminalRmParams, TerminalRunParams, TerminalSendParams,
};
use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use sigo_types::id::CoreId;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::{Duration, Instant};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::UnixStream;
use tokio::sync::{Mutex, Notify, Semaphore, mpsc, oneshot, watch};
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

mod handshake;
pub use handshake::probe_core_alive;
use handshake::{connect_unix_with_timeout, perform_handshake, verify_core_id};
mod channels;
pub use channels::{
    AdoptedAttachSpec, AttachFeatures, AttachFrame, CoreEventSubscription, CoreTerminalChannel,
    CoreTerminalWriter,
};
#[cfg(unix)]
mod handoff;
mod heartbeat;
use heartbeat::run_idle_heartbeat;
mod commands;

pub const DEFAULT_CONNECT_TIMEOUT: Duration = Duration::from_secs(3);
pub const DEFAULT_HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(3);
pub const DEFAULT_RPC_TIMEOUT: Duration = Duration::from_secs(3);
pub const DEFAULT_IDLE_HEARTBEAT: Duration = Duration::from_secs(15);
pub const DEFAULT_PROBE_TIMEOUT: Duration = Duration::from_secs(2);
pub const DEFAULT_MAX_IN_FLIGHT: usize = 64;

/// Configuration for connecting or adopting a `CoreSession`.
#[derive(Clone, Debug)]
pub struct CoreSessionOptions {
    /// Request framed mode in `hello` (`true` by default). Set `false` for plain NDJSON mode.
    pub framed: bool,
    /// Fail handshake with `FramedUnsupported` if core replies `framed: false`.
    pub require_framed: bool,
    /// If set, verify `hello.core.id` matches (failing with `IdentityChanged` otherwise).
    pub expected_core_id: Option<CoreId>,
    pub connect_timeout: Duration,
    pub handshake_timeout: Duration,
    pub default_rpc_timeout: Duration,
    /// Idle interval before launching an independent active `hello` probe (`None` disables).
    pub idle_heartbeat: Option<Duration>,
    pub probe_timeout: Duration,
    pub max_in_flight: usize,
}

impl Default for CoreSessionOptions {
    fn default() -> Self {
        Self {
            framed: true,
            require_framed: false,
            expected_core_id: None,
            connect_timeout: DEFAULT_CONNECT_TIMEOUT,
            handshake_timeout: DEFAULT_HANDSHAKE_TIMEOUT,
            default_rpc_timeout: DEFAULT_RPC_TIMEOUT,
            idle_heartbeat: Some(DEFAULT_IDLE_HEARTBEAT),
            probe_timeout: DEFAULT_PROBE_TIMEOUT,
            max_in_flight: DEFAULT_MAX_IN_FLIGHT,
        }
    }
}

/// Per-RPC call options.
#[derive(Clone, Debug, Default)]
pub struct CoreRpcCallOptions {
    pub timeout: Option<Duration>,
    /// Marks a state-mutating RPC so a disconnect after dispatch reports `outcome_unknown = true`.
    pub write: bool,
}

/// Reason why a liveness probe was triggered.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HeartbeatTrigger {
    Idle,
    Wake,
    Manual,
}

/// Result of one active liveness probe round.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum HeartbeatOutcome {
    Ok,
    IdentityChanged,
    Failed(CoreSessionErrorCode),
}

/// Event emitted after each liveness probe.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HeartbeatEvent {
    pub trigger: HeartbeatTrigger,
    pub outcome: HeartbeatOutcome,
    pub duration: Duration,
}

/// Long-lived asynchronous session to `herdr-core` over a Unix domain socket.
#[derive(Clone)]
pub struct CoreSession {
    inner: Arc<CoreSessionInner>,
}

type ActiveProbeSlot = Mutex<Option<watch::Receiver<Option<Result<HandshakeIdentity, CoreError>>>>>;

struct CoreSessionInner {
    path: PathBuf,
    identity: HandshakeIdentity,
    default_rpc_timeout: Duration,
    probe_timeout: Duration,
    cmd_tx: DriverCommands,
    in_flight_limit: Arc<Semaphore>,
    open: AtomicBool,
    heartbeat_paused: AtomicBool,
    last_activity_ms: AtomicU64,
    last_event_heartbeat_ms: AtomicU64,
    activity_notify: Notify,
    close_rx: watch::Receiver<Option<CoreError>>,
    active_probe: ActiveProbeSlot,
    heartbeat_tx: tokio::sync::broadcast::Sender<HeartbeatEvent>,
    started_at: Instant,
    tasks: TaskTracker,
}

impl CoreSession {
    /// Connect to `path`, perform the `hello` handshake, validate identity, and start the session driver.
    pub async fn connect(
        path: impl AsRef<Path>,
        options: CoreSessionOptions,
    ) -> Result<Self, CoreError> {
        let path = path.as_ref().to_path_buf();
        let mut stream = connect_unix_with_timeout(&path, options.connect_timeout).await?;
        let (identity, remainder) = perform_handshake(
            &mut stream,
            options.framed,
            options.require_framed,
            options.handshake_timeout,
        )
        .await?;

        verify_core_id(options.expected_core_id.as_ref(), &identity.id)?;

        Ok(Self::spawn_from_stream(
            path,
            stream,
            identity,
            remainder,
            BTreeMap::new(),
            2,
            &options,
        ))
    }

    fn spawn_from_stream(
        path: PathBuf,
        stream: UnixStream,
        identity: HandshakeIdentity,
        initial_inbound: Vec<u8>,
        initial_credit: BTreeMap<u32, u32>,
        next_rpc_id: u64,
        options: &CoreSessionOptions,
    ) -> Self {
        Self::spawn_from_stream_with_channels(
            path,
            stream,
            identity,
            initial_inbound,
            initial_credit,
            next_rpc_id,
            HashMap::new(),
            false,
            options,
        )
    }

    #[expect(
        clippy::too_many_arguments,
        reason = "parameter struct waits for a second use"
    )]
    fn spawn_from_stream_with_channels(
        path: PathBuf,
        stream: UnixStream,
        identity: HandshakeIdentity,
        initial_inbound: Vec<u8>,
        initial_credit: BTreeMap<u32, u32>,
        next_rpc_id: u64,
        initial_attach: HashMap<u32, AttachChannelState>,
        return_initial_credit: bool,
        options: &CoreSessionOptions,
    ) -> Self {
        let (tx, cmd_rx) = mpsc::channel(COMMAND_CAPACITY);
        let cmd_tx = DriverCommands {
            tx,
            overflow: CancellationToken::new(),
        };
        let (close_tx, close_rx) = watch::channel(None);
        let (heartbeat_tx, _) = tokio::sync::broadcast::channel(32);
        let max_in_flight = options.max_in_flight.max(1);
        let inner = Arc::new(CoreSessionInner {
            path,
            identity,
            default_rpc_timeout: options.default_rpc_timeout,
            probe_timeout: options.probe_timeout,
            cmd_tx,
            in_flight_limit: Arc::new(Semaphore::new(max_in_flight)),
            open: AtomicBool::new(true),
            heartbeat_paused: AtomicBool::new(false),
            last_activity_ms: AtomicU64::new(0),
            last_event_heartbeat_ms: AtomicU64::new(0),
            activity_notify: Notify::new(),
            close_rx,
            active_probe: Mutex::new(None),
            heartbeat_tx,
            started_at: Instant::now(),
            tasks: TaskTracker::new(),
        });

        let driver_inner = Arc::clone(&inner);
        inner.tasks.spawn(async move {
            run_driver(
                driver_inner,
                stream,
                initial_inbound,
                initial_credit,
                next_rpc_id,
                initial_attach,
                return_initial_credit,
                cmd_rx,
                close_tx,
            )
            .await;
        });

        let session = Self {
            inner: Arc::clone(&inner),
        };
        if let Some(idle_interval) = options.idle_heartbeat
            && !idle_interval.is_zero()
        {
            let hb_session = session.clone();
            inner.tasks.spawn(async move {
                run_idle_heartbeat(hb_session, idle_interval).await;
            });
        }
        session
    }

    pub fn path(&self) -> &Path {
        &self.inner.path
    }

    pub fn identity(&self) -> &HandshakeIdentity {
        &self.inner.identity
    }

    pub fn core_id(&self) -> &CoreId {
        &self.inner.identity.id
    }

    pub fn core_name(&self) -> Option<&str> {
        self.inner.identity.name.as_deref()
    }

    pub fn is_framed(&self) -> bool {
        self.inner.identity.framed
    }

    pub fn supports_size_control(&self) -> bool {
        self.inner.identity.size_control
    }

    pub fn is_open(&self) -> bool {
        self.inner.open.load(Ordering::Acquire) && !self.inner.cmd_tx.overflow.is_cancelled()
    }

    /// Close the session proactively (idempotent).
    pub fn close(&self, reason: impl Into<String>) {
        self.terminate_with_error(CoreError::session(CoreSessionError::new(
            CoreSessionErrorStage::Stream,
            CoreSessionErrorCode::Closed,
            reason,
        )));
    }

    /// Send an untyped JSON-RPC 2.0 request on channel 0 (framed) or plain NDJSON.
    pub async fn call_raw<P: Serialize>(
        &self,
        method: &str,
        params: &P,
        options: CoreRpcCallOptions,
    ) -> Result<Value, CoreError> {
        if !self.is_open() {
            return Err(self.closed_error());
        }
        let permit = Arc::clone(&self.inner.in_flight_limit)
            .acquire_owned()
            .await
            .map_err(|_| self.closed_error())?;

        let timeout = options.timeout.unwrap_or(self.inner.default_rpc_timeout);
        let params_val = serde_json::to_value(params).map_err(CoreError::from)?;
        let (reply_tx, reply_rx) = oneshot::channel();
        let (id_tx, id_rx) = oneshot::channel();

        self.inner
            .cmd_tx
            .send(DriverCmd::Rpc {
                method: method.to_owned(),
                params: params_val,
                write: options.write,
                kind: RpcKind::Standard,
                id_tx,
                reply_tx,
            })
            .map_err(|_| self.closed_error())?;

        let rpc_id = id_rx.await.map_err(|_| self.closed_error())?;
        let cancel_guard = RpcCancelGuard {
            cmd_tx: self.inner.cmd_tx.clone(),
            rpc_id,
            channel_allocating: false,
            armed: true,
        };

        let result = match tokio::time::timeout(timeout, reply_rx).await {
            Ok(Ok(res)) => res,
            Ok(Err(_)) => Err(if options.write {
                match self.closed_error() {
                    CoreError::Session(session_err) => CoreError::session(
                        (*session_err)
                            .clone()
                            .with_method(method)
                            .with_outcome_unknown(true),
                    ),
                    other => other,
                }
            } else {
                self.closed_error()
            }),
            Err(err) => Err(CoreError::session(
                CoreSessionError::new(
                    CoreSessionErrorStage::Rpc,
                    CoreSessionErrorCode::Timeout,
                    format!("Core RPC `{method}` timed out."),
                )
                .with_source(err)
                .with_method(method)
                .with_duration(timeout)
                .with_outcome_unknown(options.write),
            )),
        };

        if result.is_ok() {
            cancel_guard.disarm();
        }
        drop(permit);
        result
    }

    /// Send a typed JSON-RPC 2.0 request and deserialize its response.
    pub async fn call_typed<P: Serialize, R: DeserializeOwned>(
        &self,
        method: &str,
        params: &P,
        options: CoreRpcCallOptions,
    ) -> Result<R, CoreError> {
        let raw = self.call_raw(method, params, options).await?;
        serde_json::from_value(raw).map_err(CoreError::from)
    }

    /// Subscribe to core events (`events.subscribe`). Works in both framed and plain modes.
    pub async fn subscribe_events(
        &self,
        params: EventsSubscribeParams,
        timeout: Option<Duration>,
    ) -> Result<CoreEventSubscription, CoreError> {
        if !self.is_open() {
            return Err(self.closed_error());
        }
        let permit = Arc::clone(&self.inner.in_flight_limit)
            .acquire_owned()
            .await
            .map_err(|_| self.closed_error())?;
        let timeout = timeout.unwrap_or(self.inner.default_rpc_timeout);
        let params_val = serde_json::to_value(&params).map_err(CoreError::from)?;
        let (event_tx, event_rx) = stream_channel();
        let (reply_tx, reply_rx) = oneshot::channel();
        let (id_tx, id_rx) = oneshot::channel();

        self.inner
            .cmd_tx
            .send(DriverCmd::Rpc {
                method: METHOD_EVENTS_SUBSCRIBE.to_owned(),
                params: params_val,
                write: false,
                kind: RpcKind::SubscribeEvents { event_tx },
                id_tx,
                reply_tx,
            })
            .map_err(|_| self.closed_error())?;

        let rpc_id = id_rx.await.map_err(|_| self.closed_error())?;
        let cancel_guard = RpcCancelGuard {
            cmd_tx: self.inner.cmd_tx.clone(),
            rpc_id,
            channel_allocating: true,
            armed: true,
        };

        let raw = match tokio::time::timeout(timeout, reply_rx).await {
            Ok(Ok(res)) => res,
            Ok(Err(_)) => Err(self.closed_error()),
            Err(err) => Err(CoreError::session(
                CoreSessionError::new(
                    CoreSessionErrorStage::Rpc,
                    CoreSessionErrorCode::Timeout,
                    "Core RPC `events.subscribe` timed out.",
                )
                .with_source(err)
                .with_method(METHOD_EVENTS_SUBSCRIBE)
                .with_duration(timeout),
            )),
        }?;
        cancel_guard.disarm();
        drop(permit);

        let sub: SubscribeResult = serde_json::from_value(raw).map_err(CoreError::from)?;
        Ok(CoreEventSubscription {
            channel: sub.channel,
            initial: EventSnapshot {
                seq: sub.seq,
                terminals: sub.terminals,
            },
            rx: event_rx,
            cmd_tx: self.inner.cmd_tx.clone(),
            closed: false,
        })
    }

    /// Multiplex a framed `terminal.attach` channel onto this session.
    pub async fn attach_terminal(
        &self,
        params: TerminalAttachParams,
        timeout: Option<Duration>,
    ) -> Result<CoreTerminalChannel, CoreError> {
        if !self.is_framed() {
            return Err(CoreError::Protocol(CoreProtocolError::new(
                "Multiplexed terminal.attach requires a framed CoreSession.",
            )));
        }
        if !self.is_open() {
            return Err(self.closed_error());
        }
        let permit = Arc::clone(&self.inner.in_flight_limit)
            .acquire_owned()
            .await
            .map_err(|_| self.closed_error())?;
        let timeout = timeout.unwrap_or(self.inner.default_rpc_timeout);
        let params_val = serde_json::to_value(&params).map_err(CoreError::from)?;
        let (frame_tx, frame_rx) = stream_channel();
        let (reply_tx, reply_rx) = oneshot::channel();
        let (id_tx, id_rx) = oneshot::channel();

        self.inner
            .cmd_tx
            .send(DriverCmd::Rpc {
                method: METHOD_TERMINAL_ATTACH.to_owned(),
                params: params_val,
                write: false,
                kind: RpcKind::AttachTerminal { frame_tx },
                id_tx,
                reply_tx,
            })
            .map_err(|_| self.closed_error())?;

        let rpc_id = id_rx.await.map_err(|_| self.closed_error())?;
        let cancel_guard = RpcCancelGuard {
            cmd_tx: self.inner.cmd_tx.clone(),
            rpc_id,
            channel_allocating: true,
            armed: true,
        };

        let raw = match tokio::time::timeout(timeout, reply_rx).await {
            Ok(Ok(res)) => res,
            Ok(Err(_)) => Err(self.closed_error()),
            Err(err) => Err(CoreError::session(
                CoreSessionError::new(
                    CoreSessionErrorStage::Rpc,
                    CoreSessionErrorCode::Timeout,
                    "Core RPC `terminal.attach` timed out.",
                )
                .with_source(err)
                .with_method(METHOD_TERMINAL_ATTACH)
                .with_duration(timeout),
            )),
        }?;
        cancel_guard.disarm();
        drop(permit);

        let attached: AttachResult = serde_json::from_value(raw).map_err(CoreError::from)?;
        Ok(CoreTerminalChannel {
            channel: attached.channel,
            terminal: attached.terminal,
            features: AttachFeatures {
                resize_notifications: attached.resize_notifications,
                size_control: attached.size_control.unwrap_or(false),
                automatic_input: attached.automatic_input,
            },
            rx: frame_rx,
            cmd_tx: self.inner.cmd_tx.clone(),
            closed: false,
        })
    }

    fn closed_error(&self) -> CoreError {
        self.inner.close_rx.borrow().clone().unwrap_or_else(|| {
            if self.inner.cmd_tx.overflow.is_cancelled() {
                return command_overflow();
            }
            CoreError::session(CoreSessionError::new(
                CoreSessionErrorStage::Stream,
                CoreSessionErrorCode::Closed,
                "Core session is closed.",
            ))
        })
    }
}

struct RpcCancelGuard {
    cmd_tx: DriverCommands,
    rpc_id: u64,
    channel_allocating: bool,
    armed: bool,
}

impl RpcCancelGuard {
    fn disarm(mut self) {
        self.armed = false;
    }
}

impl Drop for RpcCancelGuard {
    fn drop(&mut self) {
        if self.armed {
            let _ = self.cmd_tx.send(DriverCmd::CancelRpc {
                rpc_id: self.rpc_id,
                channel_allocating: self.channel_allocating,
            });
        }
    }
}

type StreamSender<T> = mpsc::Sender<Result<T, CoreError>>;
type StreamReceiver<T> = mpsc::Receiver<Result<T, CoreError>>;
const STREAM_CAPACITY: usize = 256;

// The driver is the only sender. Reserve one slot for the terminal error so
// overflow can close just this stream after its queued records are delivered.
fn stream_channel<T>() -> (StreamSender<T>, StreamReceiver<T>) {
    mpsc::channel(STREAM_CAPACITY + 1)
}

fn enqueue_stream_item<T>(tx: &StreamSender<T>, item: T) -> Result<(), CoreError> {
    if tx.capacity() <= 1 {
        return Err(CoreSessionError::new(
            CoreSessionErrorStage::Stream,
            CoreSessionErrorCode::Backpressure,
            "Core stream consumer fell behind.",
        )
        .into());
    }
    // A dropped receiver has already requested CLOSE.
    let _ = tx.try_send(Ok(item));
    Ok(())
}

enum RpcKind {
    Standard,
    SubscribeEvents {
        event_tx: StreamSender<CoreEventNotification>,
    },
    AttachTerminal {
        frame_tx: StreamSender<AttachFrame>,
    },
}

const COMMAND_CAPACITY: usize = 256;

// Drop, credit returns and input all enqueue synchronously. If the queue fills,
// cancel the session out of band so a lost CLOSE or credit cannot stall a channel.
#[derive(Clone)]
struct DriverCommands {
    tx: mpsc::Sender<DriverCmd>,
    overflow: CancellationToken,
}

impl DriverCommands {
    fn send(&self, cmd: DriverCmd) -> Result<(), CoreError> {
        if self.overflow.is_cancelled() {
            return Err(command_overflow());
        }
        match self.tx.try_send(cmd) {
            Ok(()) => Ok(()),
            Err(mpsc::error::TrySendError::Full(_)) => {
                self.overflow.cancel();
                Err(command_overflow())
            }
            Err(mpsc::error::TrySendError::Closed(_)) => Err(CoreSessionError::new(
                CoreSessionErrorStage::Stream,
                CoreSessionErrorCode::Closed,
                "Core session is closed.",
            )
            .into()),
        }
    }
}

fn command_overflow() -> CoreError {
    CoreSessionError::new(
        CoreSessionErrorStage::Stream,
        CoreSessionErrorCode::Backpressure,
        "Core session command queue is full.",
    )
    .into()
}

enum DriverCmd {
    Rpc {
        method: String,
        params: Value,
        write: bool,
        kind: RpcKind,
        id_tx: oneshot::Sender<u64>,
        reply_tx: oneshot::Sender<Result<Value, CoreError>>,
    },
    CancelRpc {
        rpc_id: u64,
        channel_allocating: bool,
    },
    CloseEventChannel {
        channel: u32,
    },
    SendAttachFrame {
        channel: u32,
        kind: FrameKind,
        payload: Vec<u8>,
    },
    ReturnAttachCredit {
        channel: u32,
        bytes: u32,
    },
    CloseAttachChannel {
        channel: u32,
    },
    AdoptAttachChannel {
        channel: u32,
        tx: StreamSender<AttachFrame>,
        ack: oneshot::Sender<Result<(), CoreError>>,
    },
    #[cfg(unix)]
    ExportHandoff {
        reply: oneshot::Sender<Result<CoreConnectionHandoff, CoreError>>,
    },
    Terminate {
        error: CoreError,
    },
}

struct PendingRpc {
    method: String,
    write: bool,
    kind: RpcKind,
    reply_tx: oneshot::Sender<Result<Value, CoreError>>,
}

struct EventChannelState {
    lines: JsonLines,
    tx: StreamSender<CoreEventNotification>,
}

struct AttachChannelState {
    tx: StreamSender<AttachFrame>,
}

struct DriverState {
    inner: Arc<CoreSessionInner>,
    inbound_buf: Vec<u8>,
    outbound_buf: Vec<u8>,
    pending_rpcs: HashMap<u64, PendingRpc>,
    event_channels: HashMap<u32, EventChannelState>,
    attach_channels: HashMap<u32, AttachChannelState>,
    closing_channels: HashSet<u32>,
    aborted_channel_rpcs: HashSet<u64>,
    outstanding_credit: BTreeMap<u32, u32>,
    next_rpc_id: u64,
}

impl DriverState {
    fn touch_activity(&self) {
        let now_ms = u64::try_from(self.inner.started_at.elapsed().as_millis()).unwrap_or(u64::MAX);
        self.inner.last_activity_ms.store(now_ms, Ordering::Release);
        self.inner.activity_notify.notify_waiters();
    }

    fn queue_frame(
        &mut self,
        channel: u32,
        kind: FrameKind,
        payload: &[u8],
    ) -> Result<(), CoreProtocolError> {
        let encoded = encode_frame(channel, kind, payload)?;
        self.outbound_buf.extend_from_slice(&encoded);
        Ok(())
    }

    fn queue_rpc_payload(&mut self, payload: &[u8]) -> Result<(), CoreProtocolError> {
        if self.inner.identity.framed {
            self.queue_frame(CONTROL_CHANNEL, FrameKind::Data, payload)
        } else {
            self.outbound_buf.extend_from_slice(payload);
            self.outbound_buf.push(b'\n');
            Ok(())
        }
    }

    fn drain_inbound(&mut self) -> Result<(), CoreError> {
        if self.inner.identity.framed {
            let frames = drain_frames(&mut self.inbound_buf)?;
            for frame in frames {
                self.handle_frame(frame)?;
            }
        } else {
            let lines = drain_lines(&mut self.inbound_buf)?;
            for line in lines {
                self.handle_control_payload(&line)?;
            }
        }
        Ok(())
    }

    fn handle_frame(&mut self, frame: CoreFrame) -> Result<(), CoreError> {
        self.touch_activity();
        if frame.channel == CONTROL_CHANNEL {
            match frame.kind {
                FrameKind::Data => self.handle_control_payload(&frame.payload)?,
                FrameKind::Credit => {
                    let _ = decode_credit_payload(&frame.payload)?;
                }
                FrameKind::Close => {
                    return Err(CoreError::session(CoreSessionError::new(
                        CoreSessionErrorStage::Stream,
                        CoreSessionErrorCode::Closed,
                        "Core closed control channel.",
                    )));
                }
                other => {
                    return Err(CoreError::Protocol(CoreProtocolError::new(format!(
                        "Unexpected frame kind {other:?} on control channel."
                    ))));
                }
            }
            return Ok(());
        }

        if self.closing_channels.contains(&frame.channel) {
            if frame.kind == FrameKind::Close {
                self.closing_channels.remove(&frame.channel);
            }
            return Ok(());
        }

        if self.event_channels.contains_key(&frame.channel) {
            self.handle_event_frame(&frame);
            return Ok(());
        }

        if self.attach_channels.contains_key(&frame.channel) {
            self.handle_attach_frame(frame);
            return Ok(());
        }

        // Ignore unknown/stale channel frames gracefully if a channel was recently closed.
        Ok(())
    }

    fn handle_control_payload(&mut self, payload: &[u8]) -> Result<(), CoreError> {
        self.touch_activity();
        let incoming = parse_json_rpc_message(payload)?;
        match incoming {
            crate::framing::JsonRpcIncoming::Notification { method, params } => {
                if let Some(ev) = self.event_channels.get(&CONTROL_CHANNEL) {
                    match parse_event_notification(&method, params) {
                        Ok(notif) => {
                            if matches!(notif, CoreEventNotification::Heartbeat) {
                                let now_ms =
                                    u64::try_from(self.inner.started_at.elapsed().as_millis())
                                        .unwrap_or(u64::MAX);
                                self.inner
                                    .last_event_heartbeat_ms
                                    .store(now_ms, Ordering::Release);
                            }
                            if let Err(err) = enqueue_stream_item(&ev.tx, notif) {
                                let _ = ev.tx.try_send(Err(err));
                                self.event_channels.remove(&CONTROL_CHANNEL);
                            }
                        }
                        Err(err) => {
                            let _ = ev.tx.try_send(Err(CoreError::Protocol(err)));
                            self.event_channels.remove(&CONTROL_CHANNEL);
                        }
                    }
                }
            }
            crate::framing::JsonRpcIncoming::Result { id, result } => {
                if let Some(pending) = self.pending_rpcs.remove(&id) {
                    match pending.kind {
                        RpcKind::Standard => {
                            let _ = pending.reply_tx.send(Ok(result));
                        }
                        RpcKind::SubscribeEvents { event_tx } => {
                            let channel_key = result
                                .get("channel")
                                .and_then(Value::as_u64)
                                .and_then(|c| u32::try_from(c).ok())
                                .unwrap_or(CONTROL_CHANNEL);
                            if channel_key > 0 {
                                self.closing_channels.remove(&channel_key);
                            }
                            self.event_channels.insert(
                                channel_key,
                                EventChannelState {
                                    lines: JsonLines::new(),
                                    tx: event_tx,
                                },
                            );
                            let _ = pending.reply_tx.send(Ok(result));
                        }
                        RpcKind::AttachTerminal { frame_tx } => {
                            let Some(channel_num) = result
                                .get("channel")
                                .and_then(Value::as_u64)
                                .and_then(|c| u32::try_from(c).ok())
                                .filter(|&c| c >= 1)
                            else {
                                let _ = pending.reply_tx.send(Err(CoreError::Protocol(
                                    CoreProtocolError::new("Unsupported core attach response."),
                                )));
                                return Ok(());
                            };
                            self.closing_channels.remove(&channel_num);
                            self.attach_channels
                                .insert(channel_num, AttachChannelState { tx: frame_tx });
                            let _ = pending.reply_tx.send(Ok(result));
                        }
                    }
                } else if self.aborted_channel_rpcs.remove(&id)
                    && self.inner.identity.framed
                    && let Some(orphan) = result
                        .get("channel")
                        .and_then(Value::as_u64)
                        .and_then(|c| u32::try_from(c).ok())
                        .filter(|&c| c >= 1)
                {
                    let _ = self.queue_frame(orphan, FrameKind::Close, &[]);
                    self.closing_channels.insert(orphan);
                }
            }
            crate::framing::JsonRpcIncoming::Error { id, error } => {
                self.aborted_channel_rpcs.remove(&id);
                if let Some(pending) = self.pending_rpcs.remove(&id) {
                    let _ = pending.reply_tx.send(Err(CoreError::rpc(error)));
                }
            }
        }
        Ok(())
    }

    fn handle_event_frame(&mut self, frame: &CoreFrame) {
        let ch = frame.channel;
        match frame.kind {
            FrameKind::Data => {
                let credit_bytes = u32::try_from(frame.payload.len()).unwrap_or(u32::MAX);
                let mut fatal: Option<CoreError> = None;
                if let Some(state) = self.event_channels.get_mut(&ch) {
                    match state.lines.push(&frame.payload) {
                        Ok(lines) => {
                            for line in lines {
                                match parse_json_rpc_message(&line) {
                                    Ok(crate::framing::JsonRpcIncoming::Notification {
                                        method,
                                        params,
                                    }) => match parse_event_notification(&method, params) {
                                        Ok(notif) => {
                                            if matches!(notif, CoreEventNotification::Heartbeat) {
                                                let now_ms = u64::try_from(
                                                    self.inner.started_at.elapsed().as_millis(),
                                                )
                                                .unwrap_or(u64::MAX);
                                                self.inner
                                                    .last_event_heartbeat_ms
                                                    .store(now_ms, Ordering::Release);
                                            }
                                            if let Err(err) = enqueue_stream_item(&state.tx, notif)
                                            {
                                                fatal = Some(err);
                                                break;
                                            }
                                        }
                                        Err(err) => {
                                            fatal = Some(CoreError::Protocol(err));
                                            break;
                                        }
                                    },
                                    Ok(_) => {
                                        fatal = Some(CoreError::Protocol(CoreProtocolError::new(
                                            "Expected JSON-RPC notification on event channel.",
                                        )));
                                        break;
                                    }
                                    Err(err) => {
                                        fatal = Some(CoreError::Protocol(err));
                                        break;
                                    }
                                }
                            }
                        }
                        Err(err) => {
                            fatal = Some(CoreError::Protocol(err));
                        }
                    }
                }
                if let Some(err) = fatal {
                    if let Some(state) = self.event_channels.remove(&ch) {
                        let _ = state.tx.try_send(Err(err));
                    }
                    let _ = self.queue_frame(ch, FrameKind::Close, &[]);
                    self.closing_channels.insert(ch);
                } else if credit_bytes > 0 {
                    // Return byte credit immediately for consumed event frame payloads.
                    let _ = self.queue_frame(
                        ch,
                        FrameKind::Credit,
                        &encode_credit_payload(credit_bytes),
                    );
                }
            }
            FrameKind::Close => {
                self.event_channels.remove(&ch);
            }
            FrameKind::Credit => {
                if let Err(err) = decode_credit_payload(&frame.payload) {
                    if let Some(state) = self.event_channels.remove(&ch) {
                        let _ = state.tx.try_send(Err(CoreError::Protocol(
                            CoreProtocolError::new(format!(
                                "Invalid CREDIT frame on event channel {ch}."
                            ))
                            .with_source(err),
                        )));
                    }
                    let _ = self.queue_frame(ch, FrameKind::Close, &[]);
                    self.closing_channels.insert(ch);
                }
            }
            other => {
                if let Some(state) = self.event_channels.remove(&ch) {
                    let _ = state
                        .tx
                        .try_send(Err(CoreError::Protocol(CoreProtocolError::new(format!(
                            "Unexpected frame kind {other:?} on event channel {ch}."
                        )))));
                }
                let _ = self.queue_frame(ch, FrameKind::Close, &[]);
                self.closing_channels.insert(ch);
            }
        }
    }

    fn handle_attach_frame(&mut self, frame: CoreFrame) {
        let ch = frame.channel;
        let item = match frame.kind {
            FrameKind::Data => {
                let len = u32::try_from(frame.payload.len()).unwrap_or(u32::MAX);
                if len > 0 {
                    let owed = self.outstanding_credit.entry(ch).or_insert(0);
                    *owed = owed.saturating_add(len);
                }
                Ok(AttachFrame::Data(frame.payload))
            }
            FrameKind::Resize => decode_resize_payload(&frame.payload).map(AttachFrame::Resize),
            FrameKind::SizeControl => decode_size_control_payload(&frame.payload)
                .map(|(grid, active)| AttachFrame::SizeControl { grid, active }),
            FrameKind::Close => {
                self.attach_channels.remove(&ch);
                self.outstanding_credit.remove(&ch);
                return;
            }
            FrameKind::Credit => {
                let Err(err) = decode_credit_payload(&frame.payload) else {
                    return;
                };
                Err(
                    CoreProtocolError::new(format!("Invalid CREDIT frame on attach channel {ch}."))
                        .with_source(err),
                )
            }
            other => Err(CoreProtocolError::new(format!(
                "Unsupported core viewer frame kind {other:?} on channel {ch}."
            ))),
        };
        if let Some(state) = self.attach_channels.get(&ch)
            && let Err(err) = item
                .map_err(CoreError::from)
                .and_then(|item| enqueue_stream_item(&state.tx, item))
        {
            let _ = state.tx.try_send(Err(err));
            self.attach_channels.remove(&ch);
            self.outstanding_credit.remove(&ch);
            let _ = self.queue_frame(ch, FrameKind::Close, &[]);
            self.closing_channels.insert(ch);
        }
    }

    fn fail_all(&mut self, error: &CoreError) {
        self.inner.open.store(false, Ordering::Release);
        self.inner.activity_notify.notify_waiters();
        for (_, pending) in self.pending_rpcs.drain() {
            let err = if pending.write {
                match error {
                    CoreError::Session(session_err) => CoreError::session(
                        (**session_err)
                            .clone()
                            .with_method(pending.method)
                            .with_outcome_unknown(true),
                    ),
                    other => other.clone(),
                }
            } else {
                error.clone()
            };
            let _ = pending.reply_tx.send(Err(err));
        }
        for (_, ev) in self.event_channels.drain() {
            let _ = ev.tx.try_send(Err(error.clone()));
        }
        for (_, attach) in self.attach_channels.drain() {
            let _ = attach.tx.try_send(Err(error.clone()));
        }
        self.closing_channels.clear();
        self.aborted_channel_rpcs.clear();
    }
}

mod driver;
use driver::run_driver;
