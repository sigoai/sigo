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
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::{Duration, Instant};
use tokio::io::{AsyncReadExt, AsyncWriteExt, Interest};
use tokio::net::UnixStream;
use tokio::sync::{Mutex, Notify, Semaphore, mpsc, oneshot, watch};
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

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

/// Independent active liveness probe: opens a short-lived Unix socket, executes plain `hello`,
/// verifies `expected_core_id` when provided, and closes the socket immediately.
pub async fn probe_core_alive(
    path: impl AsRef<Path>,
    expected_core_id: Option<&CoreId>,
    timeout: Duration,
) -> Result<HandshakeIdentity, CoreError> {
    let path = path.as_ref();
    let started = Instant::now();
    let mut stream = connect_unix_with_timeout(path, timeout).await?;
    let remaining = timeout.saturating_sub(started.elapsed());
    let (identity, _) = perform_handshake(&mut stream, false, false, remaining).await?;
    verify_core_id(expected_core_id, &identity.id)?;
    Ok(identity)
}

fn verify_core_id(expected: Option<&CoreId>, actual: &CoreId) -> Result<(), CoreError> {
    if let Some(expected) = expected
        && actual != expected
    {
        return Err(CoreIdentityChangedError {
            expected_core_id: expected.clone(),
            actual_core_id: actual.clone(),
        }
        .into());
    }
    Ok(())
}

async fn connect_unix_with_timeout(
    path: &Path,
    timeout: Duration,
) -> Result<UnixStream, CoreError> {
    let started = Instant::now();
    match tokio::time::timeout(timeout, UnixStream::connect(path)).await {
        Ok(Ok(stream)) => Ok(stream),
        Ok(Err(err)) => Err(CoreSessionError::new(
            CoreSessionErrorStage::Connect,
            CoreSessionErrorCode::ConnectFailed,
            err.to_string(),
        )
        .with_source(err)
        .with_duration(started.elapsed())
        .into()),
        Err(err) => Err(CoreSessionError::new(
            CoreSessionErrorStage::Connect,
            CoreSessionErrorCode::Timeout,
            "Core connection timed out.",
        )
        .with_source(err)
        .with_duration(started.elapsed())
        .into()),
    }
}

async fn perform_handshake(
    stream: &mut UnixStream,
    framed: bool,
    require_framed: bool,
    timeout: Duration,
) -> Result<(HandshakeIdentity, Vec<u8>), CoreError> {
    let started = Instant::now();
    let mut request = encode_json_rpc_request(
        1,
        METHOD_HELLO,
        &json!({ "generation": 1, "framed": framed }),
    )?;
    request.push(b'\n');

    let handshake_fut = async {
        stream.write_all(&request).await.map_err(|err| {
            CoreError::session(
                CoreSessionError::new(
                    CoreSessionErrorStage::Handshake,
                    CoreSessionErrorCode::Closed,
                    format!("Failed to write core handshake: {err}"),
                )
                .with_source(err)
                .with_duration(started.elapsed()),
            )
        })?;

        let mut buf = Vec::with_capacity(512);
        let mut chunk = [0u8; 4096];
        loop {
            if let Some(newline) = buf.iter().position(|&b| b == b'\n') {
                if newline > MAX_MESSAGE_BYTES {
                    return Err(CoreError::session(
                        CoreSessionError::new(
                            CoreSessionErrorStage::Handshake,
                            CoreSessionErrorCode::ProtocolError,
                            "Core handshake line exceeds limit.",
                        )
                        .with_duration(started.elapsed()),
                    ));
                }
                let (line, remainder) = buf.split_at(newline);
                let line = line.to_vec();
                let remainder = remainder.get(1..).unwrap_or_default().to_vec();
                let incoming = parse_json_rpc_message(&line).map_err(|err| {
                    CoreError::session(
                        CoreSessionError::new(
                            CoreSessionErrorStage::Handshake,
                            CoreSessionErrorCode::HandshakeFailed,
                            err.message.clone(),
                        )
                        .with_source(err)
                        .with_duration(started.elapsed()),
                    )
                })?;
                let result = match incoming {
                    crate::framing::JsonRpcIncoming::Result { id: 1, result } => result,
                    crate::framing::JsonRpcIncoming::Error { id: 1, error } => {
                        return Err(CoreError::rpc(error));
                    }
                    _ => {
                        return Err(CoreError::session(
                            CoreSessionError::new(
                                CoreSessionErrorStage::Handshake,
                                CoreSessionErrorCode::HandshakeFailed,
                                "Unexpected core handshake reply.",
                            )
                            .with_duration(started.elapsed()),
                        ));
                    }
                };
                let identity = parse_handshake_result(&result).map_err(|err| {
                    CoreError::session(
                        CoreSessionError::new(
                            CoreSessionErrorStage::Handshake,
                            CoreSessionErrorCode::HandshakeFailed,
                            err.message.clone(),
                        )
                        .with_source(err)
                        .with_duration(started.elapsed()),
                    )
                })?;
                if require_framed && !identity.framed {
                    return Err(CoreError::session(
                        CoreSessionError::new(
                            CoreSessionErrorStage::Handshake,
                            CoreSessionErrorCode::FramedUnsupported,
                            "Core did not accept framed mode.",
                        )
                        .with_duration(started.elapsed()),
                    ));
                }
                return Ok((identity, remainder));
            }
            if buf.len() > MAX_MESSAGE_BYTES {
                return Err(CoreError::session(
                    CoreSessionError::new(
                        CoreSessionErrorStage::Handshake,
                        CoreSessionErrorCode::ProtocolError,
                        "Core handshake line exceeds limit.",
                    )
                    .with_duration(started.elapsed()),
                ));
            }
            let n = stream.read(&mut chunk).await.map_err(|err| {
                CoreError::session(
                    CoreSessionError::new(
                        CoreSessionErrorStage::Handshake,
                        CoreSessionErrorCode::Closed,
                        err.to_string(),
                    )
                    .with_source(err)
                    .with_duration(started.elapsed()),
                )
            })?;
            if n == 0 {
                return Err(CoreError::session(
                    CoreSessionError::new(
                        CoreSessionErrorStage::Handshake,
                        CoreSessionErrorCode::Closed,
                        "Core socket closed during handshake.",
                    )
                    .with_duration(started.elapsed()),
                ));
            }
            let Some(read) = chunk.get(..n) else {
                return Err(CoreError::session(
                    CoreSessionError::new(
                        CoreSessionErrorStage::Handshake,
                        CoreSessionErrorCode::ProtocolError,
                        "Core socket read reported more bytes than its buffer.",
                    )
                    .with_duration(started.elapsed()),
                ));
            };
            buf.extend_from_slice(read);
        }
    };

    match tokio::time::timeout(timeout, handshake_fut).await {
        Ok(res) => res,
        Err(err) => Err(CoreError::session(
            CoreSessionError::new(
                CoreSessionErrorStage::Handshake,
                CoreSessionErrorCode::Timeout,
                "Core handshake timed out.",
            )
            .with_source(err)
            .with_duration(started.elapsed()),
        )),
    }
}

/// Decoded inbound frame on a `terminal.attach` channel.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum AttachFrame {
    Data(Vec<u8>),
    Resize(Grid),
    SizeControl { grid: Grid, active: bool },
}

/// Multiplexed `events.subscribe` stream handle (works in both framed and plain modes).
pub struct CoreEventSubscription {
    channel: Option<u32>,
    initial: EventSnapshot,
    rx: StreamReceiver<CoreEventNotification>,
    cmd_tx: DriverCommands,
    closed: bool,
}

impl CoreEventSubscription {
    pub fn channel(&self) -> Option<u32> {
        self.channel
    }

    pub fn initial(&self) -> &EventSnapshot {
        &self.initial
    }

    /// Receive the next decoded notification, or `None` when the subscription closes cleanly.
    pub async fn next_event(&mut self) -> Option<Result<CoreEventNotification, CoreError>> {
        let item = self.rx.recv().await;
        if item.is_none() {
            self.closed = true;
        }
        item
    }

    /// Proactively close this event subscription (sending `CLOSE` on framed channels).
    pub fn close(&mut self) {
        if self.closed {
            return;
        }
        self.closed = true;
        let _ = self.cmd_tx.send(DriverCmd::CloseEventChannel {
            channel: self.channel.unwrap_or(CONTROL_CHANNEL),
        });
    }
}

impl Drop for CoreEventSubscription {
    fn drop(&mut self) {
        self.close();
    }
}

/// Frame features `herdr-core` negotiated for one `terminal.attach` channel.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct AttachFeatures {
    /// Core sends `RESIZE` frames when the PTY grid changes.
    pub resize_notifications: bool,
    /// Core accepts `SIZE_CONTROL` frames from this viewer.
    pub size_control: bool,
    /// Core accepts `AUTOMATIC_INPUT` frames for terminal-generated replies.
    pub automatic_input: bool,
}

impl AttachFeatures {
    fn automatic_input_kind(self) -> FrameKind {
        if self.automatic_input {
            FrameKind::AutomaticInput
        } else {
            FrameKind::Data
        }
    }
}

/// Lightweight cloneable writer half of a `CoreTerminalChannel` (`send_input`, `send_resize`,
/// `send_facts`, `close`), allowing a background task to drain inbound frames and return byte
/// credits independently.
#[derive(Clone)]
pub struct CoreTerminalWriter {
    channel: u32,
    features: AttachFeatures,
    cmd_tx: DriverCommands,
}

impl CoreTerminalWriter {
    pub fn channel(&self) -> u32 {
        self.channel
    }

    pub fn size_control(&self) -> bool {
        self.features.size_control
    }

    pub fn send_input(&self, data: &[u8]) -> Result<(), CoreError> {
        self.send_raw_frame(FrameKind::Data, data.to_vec())
    }

    pub fn send_automatic_input(&self, data: &[u8]) -> Result<(), CoreError> {
        self.send_raw_frame(self.features.automatic_input_kind(), data.to_vec())
    }

    pub fn send_resize(&self, grid: Grid) -> Result<(), CoreError> {
        self.send_raw_frame(FrameKind::Resize, encode_resize_payload(grid).to_vec())
    }

    pub fn send_size_control(&self, grid: Grid, active: bool) -> Result<(), CoreError> {
        self.send_raw_frame(
            FrameKind::SizeControl,
            encode_size_control_payload(grid, active).to_vec(),
        )
    }

    pub fn send_facts(&self, display: &Display) -> Result<(), CoreError> {
        let payload = encode_facts_payload(display)?;
        self.send_raw_frame(FrameKind::Facts, payload)
    }

    pub fn close(&self) {
        let _ = self.cmd_tx.send(DriverCmd::CloseAttachChannel {
            channel: self.channel,
        });
    }

    fn send_raw_frame(&self, kind: FrameKind, payload: Vec<u8>) -> Result<(), CoreError> {
        self.cmd_tx.send(DriverCmd::SendAttachFrame {
            channel: self.channel,
            kind,
            payload,
        })
    }
}

/// Live `terminal.attach` framed channel handle.
pub struct CoreTerminalChannel {
    channel: u32,
    terminal: Terminal,
    features: AttachFeatures,
    rx: StreamReceiver<AttachFrame>,
    cmd_tx: DriverCommands,
    closed: bool,
}

impl CoreTerminalChannel {
    pub fn channel(&self) -> u32 {
        self.channel
    }

    pub fn terminal(&self) -> &Terminal {
        &self.terminal
    }

    pub fn features(&self) -> AttachFeatures {
        self.features
    }

    pub fn resize_notifications(&self) -> bool {
        self.features.resize_notifications
    }

    pub fn size_control(&self) -> bool {
        self.features.size_control
    }

    pub fn automatic_input(&self) -> bool {
        self.features.automatic_input
    }

    /// Returns a cloneable writer handle for sending input/resize/facts while another task drains
    /// inbound frames and returns byte credits.
    pub fn writer(&self) -> CoreTerminalWriter {
        CoreTerminalWriter {
            channel: self.channel,
            features: self.features,
            cmd_tx: self.cmd_tx.clone(),
        }
    }

    /// Receive the next `DATA`, `RESIZE`, or `SIZE_CONTROL` frame, or `None` on peer close.
    pub async fn next_frame(&mut self) -> Option<Result<AttachFrame, CoreError>> {
        let item = self.rx.recv().await;
        if item.is_none() {
            self.closed = true;
        }
        item
    }

    /// Non-blocking drain of any already-buffered inbound frames (used during planned handoff).
    pub fn try_next_frame(&mut self) -> Option<Result<AttachFrame, CoreError>> {
        self.rx.try_recv().ok()
    }

    /// Send raw interactive input bytes (`DATA` frame).
    pub fn send_input(&self, data: &[u8]) -> Result<(), CoreError> {
        self.send_raw_frame(FrameKind::Data, data.to_vec())
    }

    /// Send terminal-generated query reply (`AUTOMATIC_INPUT` when supported, else `DATA`).
    pub fn send_automatic_input(&self, data: &[u8]) -> Result<(), CoreError> {
        self.send_raw_frame(self.features.automatic_input_kind(), data.to_vec())
    }

    /// Send a 4-byte LE `RESIZE` frame.
    pub fn send_resize(&self, grid: Grid) -> Result<(), CoreError> {
        self.send_raw_frame(FrameKind::Resize, encode_resize_payload(grid).to_vec())
    }

    /// Send a 5-byte LE `SIZE_CONTROL` frame.
    pub fn send_size_control(&self, grid: Grid, active: bool) -> Result<(), CoreError> {
        self.send_raw_frame(
            FrameKind::SizeControl,
            encode_size_control_payload(grid, active).to_vec(),
        )
    }

    /// Send a `FOCUS` frame.
    pub fn send_focus(&self) -> Result<(), CoreError> {
        self.send_raw_frame(FrameKind::Focus, Vec::new())
    }

    /// Send a viewer `FACTS` JSON frame.
    pub fn send_facts(&self, display: &Display) -> Result<(), CoreError> {
        let payload = encode_facts_payload(display)?;
        self.send_raw_frame(FrameKind::Facts, payload)
    }

    /// Return consumed PTY byte credits (`CREDIT` frame) to `herdr-core`.
    pub fn return_credit(&self, bytes: u32) -> Result<(), CoreError> {
        if bytes == 0 {
            return Ok(());
        }
        self.cmd_tx.send(DriverCmd::ReturnAttachCredit {
            channel: self.channel,
            bytes,
        })
    }

    fn send_raw_frame(&self, kind: FrameKind, payload: Vec<u8>) -> Result<(), CoreError> {
        if self.closed {
            return Err(CoreError::session(CoreSessionError::new(
                CoreSessionErrorStage::Stream,
                CoreSessionErrorCode::Closed,
                "Core attach channel is closed.",
            )));
        }
        self.cmd_tx.send(DriverCmd::SendAttachFrame {
            channel: self.channel,
            kind,
            payload,
        })
    }

    /// Proactively close this attach channel (sending `CLOSE` and discarding trailing frames until echoed).
    pub fn close(&mut self) {
        if self.closed {
            return;
        }
        self.closed = true;
        let _ = self.cmd_tx.send(DriverCmd::CloseAttachChannel {
            channel: self.channel,
        });
    }
}

impl Drop for CoreTerminalChannel {
    fn drop(&mut self) {
        self.close();
    }
}

/// Description of an existing framed attach channel adopted across a daemon restart.
#[derive(Clone, Debug)]
pub struct AdoptedAttachSpec {
    pub channel: u32,
    pub terminal: Terminal,
    pub features: AttachFeatures,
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

    /// Adopt a live `herdr-core` socket transferred via `CoreConnectionHandoff` without re-running `hello`.
    /// Any already-buffered `unparsed_inbound` bytes are drained immediately without losing a single byte.
    #[cfg(unix)]
    pub fn adopt_handoff(
        handoff: CoreConnectionHandoff,
        options: &CoreSessionOptions,
    ) -> Result<Self, CoreError> {
        let (session, _) = Self::adopt_handoff_with_channels(handoff, Vec::new(), options)?;
        Ok(session)
    }

    /// Adopt a live `herdr-core` socket AND pre-register its active `terminal.attach` channels
    /// BEFORE draining any `unparsed_inbound` bytes or reading from the socket.
    ///
    /// Pre-existing `outstanding_credit` entries for adopted channels are returned to `herdr-core`
    /// immediately so PTY output never stalls across a planned daemon restart.
    #[cfg(unix)]
    pub fn adopt_handoff_with_channels(
        handoff: CoreConnectionHandoff,
        specs: Vec<AdoptedAttachSpec>,
        options: &CoreSessionOptions,
    ) -> Result<(Self, Vec<CoreTerminalChannel>), CoreError> {
        handoff.stream.set_nonblocking(true).map_err(|err| {
            CoreError::session(
                CoreSessionError::new(
                    CoreSessionErrorStage::Connect,
                    CoreSessionErrorCode::ConnectFailed,
                    format!("Failed to set adopted socket non-blocking: {err}"),
                )
                .with_source(err),
            )
        })?;
        let stream = UnixStream::from_std(handoff.stream).map_err(|err| {
            CoreError::session(
                CoreSessionError::new(
                    CoreSessionErrorStage::Connect,
                    CoreSessionErrorCode::ConnectFailed,
                    format!("Failed to adopt core socket into Tokio: {err}"),
                )
                .with_source(err),
            )
        })?;
        let identity = handoff.metadata.identity();
        let mut initial_attach = HashMap::with_capacity(specs.len());
        let mut channel_rxs = Vec::with_capacity(specs.len());
        for spec in specs {
            let (tx, rx) = stream_channel();
            initial_attach.insert(spec.channel, AttachChannelState { tx });
            channel_rxs.push((spec, rx));
        }
        let session = Self::spawn_from_stream_with_channels(
            handoff.metadata.socket_path,
            stream,
            identity,
            handoff.metadata.unparsed_inbound,
            handoff.metadata.outstanding_credit,
            handoff.metadata.next_rpc_id.max(2),
            initial_attach,
            true,
            options,
        );
        let channels = channel_rxs
            .into_iter()
            .map(|(spec, rx)| CoreTerminalChannel {
                channel: spec.channel,
                terminal: spec.terminal,
                features: spec.features,
                rx,
                cmd_tx: session.inner.cmd_tx.clone(),
                closed: false,
            })
            .collect();
        Ok((session, channels))
    }

    /// Re-register an existing framed `terminal.attach` channel on an adopted session so inbound
    /// PTY frames continue flowing into the returned `CoreTerminalChannel`.
    pub async fn adopt_attach_channel(
        &self,
        spec: AdoptedAttachSpec,
    ) -> Result<CoreTerminalChannel, CoreError> {
        if !self.is_framed() {
            return Err(CoreError::Protocol(CoreProtocolError::new(
                "Adopted attach channel requires a framed CoreSession.",
            )));
        }
        let (tx, rx) = stream_channel();
        let (ack_tx, ack_rx) = oneshot::channel();
        self.inner
            .cmd_tx
            .send(DriverCmd::AdoptAttachChannel {
                channel: spec.channel,
                tx,
                ack: ack_tx,
            })
            .map_err(|_| self.closed_error())?;
        ack_rx.await.map_err(|_| self.closed_error())??;
        Ok(CoreTerminalChannel {
            channel: spec.channel,
            terminal: spec.terminal,
            features: spec.features,
            rx,
            cmd_tx: self.inner.cmd_tx.clone(),
            closed: false,
        })
    }

    /// Stop the session driver cleanly without closing the Unix socket, returning the live
    /// `CoreConnectionHandoff` (socket fd + unparsed inbound bytes + outstanding byte credits).
    #[cfg(unix)]
    pub async fn export_handoff(&self) -> Result<CoreConnectionHandoff, CoreError> {
        let (tx, rx) = oneshot::channel();
        self.inner
            .cmd_tx
            .send(DriverCmd::ExportHandoff { reply: tx })
            .map_err(|_| self.closed_error())?;
        rx.await.map_err(|_| self.closed_error())?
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

    /// Subscribe to liveness heartbeat probe events.
    pub fn subscribe_heartbeats(&self) -> tokio::sync::broadcast::Receiver<HeartbeatEvent> {
        self.inner.heartbeat_tx.subscribe()
    }

    /// Wait until this session terminates, returning its terminal error.
    pub async fn closed(&self) -> CoreError {
        let mut rx = self.inner.close_rx.clone();
        loop {
            if let Some(err) = rx.borrow().clone() {
                return err;
            }
            if rx.changed().await.is_err() {
                return self.closed_error();
            }
        }
    }

    /// Pause idle heartbeat monitoring (e.g. during system sleep).
    pub fn pause_heartbeat(&self) {
        self.inner.heartbeat_paused.store(true, Ordering::Release);
        self.inner.activity_notify.notify_waiters();
    }

    /// Resume idle heartbeat monitoring and optionally run an immediate active probe.
    pub async fn resume_heartbeat(&self, probe: bool) -> bool {
        if !self.is_open() {
            return false;
        }
        self.inner.heartbeat_paused.store(false, Ordering::Release);
        self.touch_activity();
        if !probe {
            return self.is_open();
        }
        self.probe_now(HeartbeatTrigger::Wake).await.is_ok() && self.is_open()
    }

    /// Run a deduplicated independent active liveness probe against `self.path()`.
    /// Terminates the session on failure or `IdentityChanged`.
    pub async fn probe_now(
        &self,
        trigger: HeartbeatTrigger,
    ) -> Result<HandshakeIdentity, CoreError> {
        if !self.is_open() {
            return Err(CoreError::session(CoreSessionError::new(
                CoreSessionErrorStage::Heartbeat,
                CoreSessionErrorCode::Closed,
                "Core session is closed before probing.",
            )));
        }
        if self.inner.heartbeat_paused.load(Ordering::Acquire) {
            return Err(CoreError::session(CoreSessionError::new(
                CoreSessionErrorStage::Heartbeat,
                CoreSessionErrorCode::Aborted,
                "Core heartbeat is paused.",
            )));
        }

        // Deduplicate concurrent probes so only one short-lived socket is opened per round.
        let mut leader_tx = None;
        let mut follower_rx = {
            let mut slot = self.inner.active_probe.lock().await;
            if let Some(existing) = slot.as_ref() {
                existing.clone()
            } else {
                let (tx, rx) = watch::channel(None);
                *slot = Some(rx.clone());
                leader_tx = Some(tx);
                rx
            }
        };

        let Some(tx) = leader_tx else {
            loop {
                if let Some(res) = follower_rx.borrow().clone() {
                    return res;
                }
                if follower_rx.changed().await.is_err() {
                    return Err(self.closed_error());
                }
            }
        };

        let started = Instant::now();
        let probe_res = probe_core_alive(
            &self.inner.path,
            Some(&self.inner.identity.id),
            self.inner.probe_timeout,
        )
        .await;
        let duration = started.elapsed();

        {
            let mut slot = self.inner.active_probe.lock().await;
            *slot = None;
        }

        match &probe_res {
            Ok(_) => {
                if self.is_open() {
                    self.touch_activity();
                    let _ = self.inner.heartbeat_tx.send(HeartbeatEvent {
                        trigger,
                        outcome: HeartbeatOutcome::Ok,
                        duration,
                    });
                }
            }
            Err(err @ CoreError::IdentityChanged(_)) => {
                let _ = self.inner.heartbeat_tx.send(HeartbeatEvent {
                    trigger,
                    outcome: HeartbeatOutcome::IdentityChanged,
                    duration,
                });
                self.terminate_with_error(err.clone());
            }
            Err(err) => {
                let code = match &err {
                    CoreError::Session(session_err) => session_err.code,
                    _ => CoreSessionErrorCode::Timeout,
                };
                let _ = self.inner.heartbeat_tx.send(HeartbeatEvent {
                    trigger,
                    outcome: HeartbeatOutcome::Failed(code),
                    duration,
                });
                self.terminate_with_error(CoreError::session(
                    CoreSessionError::new(CoreSessionErrorStage::Heartbeat, code, err.to_string())
                        .with_source(err.clone())
                        .with_duration(duration),
                ));
            }
        }

        let _ = tx.send(Some(probe_res.clone()));
        probe_res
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

    // --- Typed convenience methods covering the core contract ---

    pub async fn server_status(&self) -> Result<StatusResult, CoreError> {
        self.call_typed(
            METHOD_SERVER_STATUS,
            &json!({}),
            CoreRpcCallOptions::default(),
        )
        .await
    }

    pub async fn terminal_list(&self, params: TerminalListParams) -> Result<ListResult, CoreError> {
        self.call_typed(METHOD_TERMINAL_LIST, &params, CoreRpcCallOptions::default())
            .await
    }

    pub async fn terminal_get(&self, terminal: impl Into<String>) -> Result<Terminal, CoreError> {
        let params = TerminalGetParams {
            caller: None,
            terminal: terminal.into(),
        };
        self.call_typed(METHOD_TERMINAL_GET, &params, CoreRpcCallOptions::default())
            .await
    }

    pub async fn terminal_run(&self, params: TerminalRunParams) -> Result<RunResult, CoreError> {
        self.call_typed(
            METHOD_TERMINAL_RUN,
            &params,
            CoreRpcCallOptions {
                write: true,
                ..Default::default()
            },
        )
        .await
    }

    pub async fn terminal_kill(&self, terminal: impl Into<String>) -> Result<Terminal, CoreError> {
        let params = TerminalKillParams {
            caller: None,
            terminal: terminal.into(),
        };
        self.call_typed(
            METHOD_TERMINAL_KILL,
            &params,
            CoreRpcCallOptions {
                write: true,
                ..Default::default()
            },
        )
        .await
    }

    pub async fn terminal_rm(
        &self,
        terminal: impl Into<String>,
    ) -> Result<RemoveResult, CoreError> {
        let params = TerminalRmParams {
            caller: None,
            terminal: terminal.into(),
        };
        self.call_typed(
            METHOD_TERMINAL_RM,
            &params,
            CoreRpcCallOptions {
                write: true,
                ..Default::default()
            },
        )
        .await
    }

    pub async fn terminal_label(
        &self,
        terminal: impl Into<String>,
        labels: BTreeMap<String, String>,
    ) -> Result<Terminal, CoreError> {
        let params = TerminalLabelParams {
            labels,
            terminal: terminal.into(),
        };
        self.call_typed(
            METHOD_TERMINAL_LABEL,
            &params,
            CoreRpcCallOptions {
                write: true,
                ..Default::default()
            },
        )
        .await
    }

    pub async fn terminal_read(&self, params: TerminalReadParams) -> Result<ReadResult, CoreError> {
        self.call_typed(METHOD_TERMINAL_READ, &params, CoreRpcCallOptions::default())
            .await
    }

    pub async fn terminal_send(&self, params: TerminalSendParams) -> Result<SendResult, CoreError> {
        self.call_typed(
            METHOD_TERMINAL_SEND,
            &params,
            CoreRpcCallOptions {
                write: true,
                ..Default::default()
            },
        )
        .await
    }

    pub async fn terminal_keys(
        &self,
        params: TerminalKeysParams,
    ) -> Result<crate::types::KeysResult, CoreError> {
        self.call_typed(
            METHOD_TERMINAL_KEYS,
            &params,
            CoreRpcCallOptions {
                write: true,
                ..Default::default()
            },
        )
        .await
    }

    /// Execute a program directly on the core host (`machine.exec`).
    pub async fn machine_exec(
        &self,
        argv: &[String],
        cwd: Option<&str>,
        on: Option<&str>,
        timeout_seconds: Option<u32>,
        rpc_timeout: Option<Duration>,
    ) -> Result<crate::types::ExecResult, CoreError> {
        let mut params = serde_json::Map::new();
        params.insert("argv".to_owned(), json!(argv));
        if let Some(dir) = cwd {
            params.insert("cwd".to_owned(), json!(dir));
        }
        if let Some(machine) = on {
            params.insert("on".to_owned(), json!(machine));
        }
        if let Some(secs) = timeout_seconds {
            params.insert("timeout".to_owned(), json!(secs));
        }
        self.call_typed(
            "machine.exec",
            &Value::Object(params),
            CoreRpcCallOptions {
                write: true,
                timeout: rpc_timeout,
            },
        )
        .await
    }

    pub async fn terminal_interrupt(
        &self,
        params: TerminalInterruptParams,
    ) -> Result<InterruptResult, CoreError> {
        self.call_typed(
            METHOD_TERMINAL_INTERRUPT,
            &params,
            CoreRpcCallOptions {
                write: true,
                ..Default::default()
            },
        )
        .await
    }

    pub async fn doc_get(&self, name: impl Into<String>) -> Result<DocGetResult, CoreError> {
        let params = DocGetParams {
            name: name.into(),
            on: None,
        };
        self.call_typed(METHOD_DOC_GET, &params, CoreRpcCallOptions::default())
            .await
    }

    pub async fn doc_set(
        &self,
        name: impl Into<String>,
        version: u64,
        value: Value,
    ) -> Result<DocSetResult, CoreError> {
        let params = DocSetParams {
            name: name.into(),
            on: None,
            value,
            version,
        };
        self.call_typed(
            METHOD_DOC_SET,
            &params,
            CoreRpcCallOptions {
                write: true,
                ..Default::default()
            },
        )
        .await
    }

    pub async fn machine_list(&self) -> Result<MachineListResult, CoreError> {
        self.call_typed(
            METHOD_MACHINE_LIST,
            &json!({}),
            CoreRpcCallOptions::default(),
        )
        .await
    }

    /// Dials a remote machine now and reports its line. A failed dial is an answer, not an error:
    /// the machine then comes back as `unreachable` or `needs_login`.
    pub async fn machine_connect(
        &self,
        name: impl Into<String>,
        timeout: Duration,
    ) -> Result<MachineView, CoreError> {
        self.call_typed(
            METHOD_MACHINE_CONNECT,
            &MachineConnectParams {
                machine: name.into(),
            },
            CoreRpcCallOptions {
                write: true,
                timeout: Some(timeout),
            },
        )
        .await
    }

    /// Forgets a remote machine. Its terminals keep running there.
    pub async fn machine_rm(&self, name: impl Into<String>) -> Result<RemoveResult, CoreError> {
        self.call_typed(
            METHOD_MACHINE_RM,
            &MachineRmParams {
                machine: name.into(),
            },
            CoreRpcCallOptions {
                write: true,
                ..Default::default()
            },
        )
        .await
    }

    fn touch_activity(&self) {
        let now_ms = u64::try_from(self.inner.started_at.elapsed().as_millis()).unwrap_or(u64::MAX);
        self.inner.last_activity_ms.store(now_ms, Ordering::Release);
        self.inner.activity_notify.notify_waiters();
    }

    fn terminate_with_error(&self, error: CoreError) {
        let _ = self.inner.cmd_tx.send(DriverCmd::Terminate { error });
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

async fn run_idle_heartbeat(session: CoreSession, interval: Duration) {
    // An active `events.subscribe` stream emits `heartbeat` every 15 s on the existing
    // connection. Treat a recent inbound heartbeat as liveness so we do not open a duplicate
    // short-lived hello socket every interval; if heartbeats stop, the active probe runs again
    // and still detects a hung core or identity change.
    const EVENT_HEARTBEAT_GRACE_MS: u64 = 2_000;
    let interval_ms = u64::try_from(interval.as_millis()).unwrap_or(u64::MAX);
    let heartbeat_limit_ms = interval_ms.saturating_add(EVENT_HEARTBEAT_GRACE_MS);
    while session.is_open() {
        if session.inner.heartbeat_paused.load(Ordering::Acquire) {
            session.inner.activity_notify.notified().await;
            continue;
        }
        let last_ms = session.inner.last_activity_ms.load(Ordering::Acquire);
        let now_ms =
            u64::try_from(session.inner.started_at.elapsed().as_millis()).unwrap_or(u64::MAX);
        let elapsed = Duration::from_millis(now_ms.saturating_sub(last_ms));
        if elapsed >= interval {
            let last_event_heartbeat = session
                .inner
                .last_event_heartbeat_ms
                .load(Ordering::Acquire);
            let heartbeat_age_ms = now_ms.saturating_sub(last_event_heartbeat);
            if last_event_heartbeat != 0 && heartbeat_age_ms < heartbeat_limit_ms {
                let wait = Duration::from_millis(heartbeat_limit_ms - heartbeat_age_ms);
                tokio::select! {
                    () = tokio::time::sleep(wait) => {}
                    () = session.inner.activity_notify.notified() => {}
                }
                continue;
            }
            if session.probe_now(HeartbeatTrigger::Idle).await.is_err() {
                break;
            }
            continue;
        }
        let wait = interval.saturating_sub(elapsed);
        tokio::select! {
            () = tokio::time::sleep(wait) => {}
            () = session.inner.activity_notify.notified() => {}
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

#[expect(
    clippy::too_many_arguments,
    reason = "parameter struct waits for a second use"
)]
#[expect(clippy::too_many_lines, reason = "split in SIGO-1258")]
async fn run_driver(
    inner: Arc<CoreSessionInner>,
    stream: UnixStream,
    initial_inbound: Vec<u8>,
    initial_credit: BTreeMap<u32, u32>,
    next_rpc_id: u64,
    initial_attach: HashMap<u32, AttachChannelState>,
    return_initial_credit: bool,
    mut cmd_rx: mpsc::Receiver<DriverCmd>,
    close_tx: watch::Sender<Option<CoreError>>,
) {
    let mut state = DriverState {
        inner,
        inbound_buf: initial_inbound,
        outbound_buf: Vec::new(),
        pending_rpcs: HashMap::new(),
        event_channels: HashMap::new(),
        attach_channels: initial_attach,
        closing_channels: HashSet::new(),
        aborted_channel_rpcs: HashSet::new(),
        outstanding_credit: initial_credit,
        next_rpc_id,
    };

    if return_initial_credit && state.inner.identity.framed {
        let to_return: Vec<(u32, u32)> = state
            .outstanding_credit
            .iter()
            .filter_map(|(&ch, &owed)| {
                (owed > 0 && state.attach_channels.contains_key(&ch)).then_some((ch, owed))
            })
            .collect();
        for (ch, owed) in to_return {
            state.outstanding_credit.remove(&ch);
            let _ = state.queue_frame(ch, FrameKind::Credit, &encode_credit_payload(owed));
        }
    }

    if !state.inbound_buf.is_empty()
        && let Err(err) = state.drain_inbound()
    {
        state.fail_all(&err);
        let _ = close_tx.send(Some(err));
        return;
    }

    // On the heap so the driver future stays below the large_futures limit.
    let mut read_scratch = vec![0u8; 8192];

    let overflow = state.inner.cmd_tx.overflow.clone();
    loop {
        // Allow one complete frame plus its header. A blocked socket must not
        // turn the bounded command queue into an unlimited byte buffer.
        if state.outbound_buf.len() > MAX_MESSAGE_BYTES + HEADER_BYTES {
            let err = CoreError::session(CoreSessionError::new(
                CoreSessionErrorStage::Stream,
                CoreSessionErrorCode::Backpressure,
                "Core socket write backlog exceeds limit.",
            ));
            state.fail_all(&err);
            let _ = close_tx.send(Some(err));
            return;
        }
        let interest = if state.outbound_buf.is_empty() {
            Interest::READABLE
        } else {
            Interest::READABLE | Interest::WRITABLE
        };

        tokio::select! {
            () = overflow.cancelled() => {
                let err = command_overflow();
                state.fail_all(&err);
                let _ = close_tx.send(Some(err));
                return;
            }
            ready_res = stream.ready(interest) => {
                match ready_res {
                    Ok(ready) => {
                        if ready.is_writable() && !state.outbound_buf.is_empty() {
                            while !state.outbound_buf.is_empty() {
                                match stream.try_write(&state.outbound_buf) {
                                    Ok(0) => {
                                        let err = CoreError::session(CoreSessionError::new(
                                            CoreSessionErrorStage::Stream,
                                            CoreSessionErrorCode::Closed,
                                            "Core socket closed on write.",
                                        ));
                                        state.fail_all(&err);
                                        let _ = close_tx.send(Some(err));
                                        return;
                                    }
                                    Ok(n) => {
                                        state.outbound_buf.drain(..n);
                                    }
                                    Err(err) if err.kind() == io::ErrorKind::WouldBlock => break,
                                    Err(err) => {
                                        let cerr = CoreError::session(CoreSessionError::new(
                                            CoreSessionErrorStage::Stream,
                                            CoreSessionErrorCode::Closed,
                                            err.to_string(),
                                        ).with_source(err));
                                        state.fail_all(&cerr);
                                        let _ = close_tx.send(Some(cerr));
                                        return;
                                    }
                                }
                            }
                        }

                        if ready.is_readable() {
                            let mut eof = false;
                            loop {
                                match stream.try_read(&mut read_scratch) {
                                    Ok(0) => {
                                        eof = true;
                                        break;
                                    }
                                    Ok(n) => {
                                        // `try_read` never reports more bytes than the buffer holds.
                                        state.inbound_buf.extend_from_slice(
                                            read_scratch.get(..n).unwrap_or_default(),
                                        );
                                    }
                                    Err(err) if err.kind() == io::ErrorKind::WouldBlock => break,
                                    Err(err) => {
                                        let cerr = CoreError::session(CoreSessionError::new(
                                            CoreSessionErrorStage::Stream,
                                            CoreSessionErrorCode::Closed,
                                            err.to_string(),
                                        ).with_source(err));
                                        state.fail_all(&cerr);
                                        let _ = close_tx.send(Some(cerr));
                                        return;
                                    }
                                }
                            }
                            if let Err(err) = state.drain_inbound() {
                                state.fail_all(&err);
                                let _ = close_tx.send(Some(err));
                                return;
                            }
                            if eof {
                                let err = CoreError::session(CoreSessionError::new(
                                    CoreSessionErrorStage::Stream,
                                    CoreSessionErrorCode::Closed,
                                    "Core socket closed.",
                                ));
                                state.fail_all(&err);
                                let _ = close_tx.send(Some(err));
                                return;
                            }
                        }
                    }
                    Err(err) => {
                        let cerr = CoreError::session(CoreSessionError::new(
                            CoreSessionErrorStage::Stream,
                            CoreSessionErrorCode::Closed,
                            err.to_string(),
                        ).with_source(err));
                        state.fail_all(&cerr);
                        let _ = close_tx.send(Some(cerr));
                        return;
                    }
                }
            }
            maybe_cmd = cmd_rx.recv() => {
                if overflow.is_cancelled() {
                    continue;
                }
                let Some(cmd) = maybe_cmd else {
                    let err = CoreError::session(CoreSessionError::new(
                        CoreSessionErrorStage::Stream,
                        CoreSessionErrorCode::Closed,
                        "Core session handles dropped.",
                    ));
                    state.fail_all(&err);
                    let _ = close_tx.send(Some(err));
                    return;
                };
                match cmd {
                    DriverCmd::Rpc { method, params, write, kind, id_tx, reply_tx } => {
                        let id = state.next_rpc_id;
                        state.next_rpc_id = state.next_rpc_id.saturating_add(1);
                        let _ = id_tx.send(id);
                        match encode_json_rpc_request(id, &method, &params) {
                            Ok(payload) => {
                                if let Err(err) = state.queue_rpc_payload(&payload) {
                                    let _ = reply_tx.send(Err(CoreError::Protocol(err)));
                                } else {
                                    state.pending_rpcs.insert(id, PendingRpc { method, write, kind, reply_tx });
                                }
                            }
                            Err(err) => {
                                let _ = reply_tx.send(Err(CoreError::Protocol(err)));
                            }
                        }
                    }
                    DriverCmd::CancelRpc { rpc_id, channel_allocating } => {
                        state.pending_rpcs.remove(&rpc_id);
                        if channel_allocating {
                            state.aborted_channel_rpcs.insert(rpc_id);
                        }
                    }
                    DriverCmd::CloseEventChannel { channel } => {
                        let active = state.event_channels.remove(&channel).is_some();
                        if active && state.inner.identity.framed && channel > 0 {
                            let _ = state.queue_frame(channel, FrameKind::Close, &[]);
                            state.closing_channels.insert(channel);
                        }
                    }
                    DriverCmd::SendAttachFrame { channel, kind, payload } => {
                        if state.attach_channels.contains_key(&channel) {
                            let _ = state.queue_frame(channel, kind, &payload);
                        }
                    }
                    DriverCmd::ReturnAttachCredit { channel, bytes } => {
                        if state.attach_channels.contains_key(&channel) {
                            if let Some(owed) = state.outstanding_credit.get_mut(&channel) {
                                *owed = owed.saturating_sub(bytes);
                                if *owed == 0 {
                                    state.outstanding_credit.remove(&channel);
                                }
                            }
                            let _ = state.queue_frame(channel, FrameKind::Credit, &encode_credit_payload(bytes));
                        }
                    }
                    DriverCmd::CloseAttachChannel { channel } => {
                        let active = state.attach_channels.remove(&channel).is_some();
                        state.outstanding_credit.remove(&channel);
                        if active && state.inner.identity.framed && channel > 0 {
                            let _ = state.queue_frame(channel, FrameKind::Close, &[]);
                            state.closing_channels.insert(channel);
                        }
                    }
                    DriverCmd::AdoptAttachChannel { channel, tx, ack } => {
                        state.closing_channels.remove(&channel);
                        state.attach_channels.insert(channel, AttachChannelState { tx });
                        let _ = ack.send(Ok(()));
                        if !state.inbound_buf.is_empty()
                            && let Err(err) = state.drain_inbound()
                        {
                            state.fail_all(&err);
                            let _ = close_tx.send(Some(err));
                            return;
                        }
                    }
                    #[cfg(unix)]
                    DriverCmd::ExportHandoff { reply } => {
                        // Flush any pending outbound bytes before detaching the UnixStream.
                        while !state.outbound_buf.is_empty() {
                            let ready = tokio::select! {
                                () = overflow.cancelled() => {
                                    let err = command_overflow();
                                    state.fail_all(&err);
                                    let _ = close_tx.send(Some(err.clone()));
                                    let _ = reply.send(Err(err));
                                    return;
                                }
                                ready = stream.ready(Interest::WRITABLE) => ready,
                            };
                            match ready {
                                Ok(_) => match stream.try_write(&state.outbound_buf) {
                                    Ok(0) => break,
                                    Ok(n) => {
                                        state.outbound_buf.drain(..n);
                                    }
                                    Err(err) if err.kind() == io::ErrorKind::WouldBlock => {}
                                    Err(_) => break,
                                },
                                Err(_) => break,
                            }
                        }
                        let handoff_err = CoreError::session(CoreSessionError::new(
                            CoreSessionErrorStage::Stream,
                            CoreSessionErrorCode::Closed,
                            "Core session exported for handoff.",
                        ));
                        let metadata = CoreHandoffMetadata {
                            socket_path: state.inner.path.clone(),
                            core_id: state.inner.identity.id.clone(),
                            core_name: state.inner.identity.name.clone(),
                            core_version: state.inner.identity.version.clone(),
                            framed: state.inner.identity.framed,
                            size_control: state.inner.identity.size_control,
                            features: state.inner.identity.features.clone(),
                            methods: state.inner.identity.methods.clone(),
                            next_rpc_id: state.next_rpc_id,
                            unparsed_inbound: std::mem::take(&mut state.inbound_buf),
                            outstanding_credit: std::mem::take(&mut state.outstanding_credit),
                        };
                        state.fail_all(&handoff_err);
                        let _ = close_tx.send(Some(handoff_err));
                        let res = stream.into_std().map(|std_stream| CoreConnectionHandoff {
                            stream: std_stream,
                            metadata,
                        }).map_err(|err| CoreError::session(CoreSessionError::new(
                            CoreSessionErrorStage::Stream,
                            CoreSessionErrorCode::Closed,
                            format!("Failed to export core socket fd: {err}"),
                        ).with_source(err)));
                        let _ = reply.send(res);
                        return;
                    }
                    DriverCmd::Terminate { error } => {
                        state.fail_all(&error);
                        let _ = close_tx.send(Some(error));
                        return;
                    }
                }
            }
        }
    }
}
