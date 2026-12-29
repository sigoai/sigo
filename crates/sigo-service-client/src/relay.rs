//! Relay v2 host registration and paired data WebSocket clients (`sigo-v2`).

use sigo_types::BoxFuture;
use sigo_types::id::EnvironmentId;
use std::collections::VecDeque;
use std::sync::Arc;
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use http::HeaderValue;
use tokio::net::TcpStream;
use tokio::sync::{mpsc, oneshot, watch};
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::{self, Message};
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream};
use tokio_util::task::TaskTracker;

use crate::connect_websocket;
use crate::error::{ServiceError, ServiceResult};
use crate::origin::ServiceOrigin;
use crate::signing::{EnvironmentSigner, host_daemon_challenge_message};

pub(crate) const RELAY_PROTOCOL_V2: &str = "sigo-v2";
pub(crate) const RELAY_CHALLENGE: &str = "challenge ";
pub(crate) const RELAY_STANDBY_CHALLENGE: &str = "standby-challenge ";
pub(crate) const RELAY_PROOF: &str = "proof ";
pub(crate) const RELAY_READY: &str = "ready";
pub(crate) const RELAY_STANDBY_READY: &str = "standby-ready";
pub(crate) const RELAY_STANDBY_COMMIT: &str = "standby-commit";
pub(crate) const RELAY_LATENCY: &str = "latency ";
pub(crate) const RELAY_POOL: &str = "pool ";
pub(crate) const RELAY_DIAL: &str = "dial ";
pub(crate) const RELAY_PAIRED: &str = "paired";
pub(crate) const RELAY_DATA_RECEIPT: &str = "receipt ";
pub(crate) const RELAY_DATA_RECEIVED: &str = "received";
pub const MAX_RELAY_LATENCY_MS: u64 = 60_000;
pub const MAX_RELAY_CHANNELS: usize = 64;
pub const RELAY_V2_POOL_SIZE: usize = 2;
pub const RELAY_V2_DIAL_LIMIT: usize = 4;
pub const RELAY_V2_DIAL_TIMEOUT_MS: u64 = 5_000;
pub const RELAY_V2_MAX_FRAME: usize = 64 * 1024;
/// Longest wait for the peer to receive the last frames before a local close.
const CLOSE_RECEIPT_TIMEOUT: Duration = Duration::from_secs(2);
pub(crate) const RELAY_V2_WINDOW_FRAMES: usize = 16;
pub(crate) const RELAY_V2_WINDOW_BYTES: usize = 256 * 1024;

/// Validates a lowercase UUID v4-style Relay ticket / environment identifier.
pub fn is_relay_id(value: &str) -> bool {
    let bytes = value.as_bytes();
    if bytes.len() != 36 {
        return false;
    }
    for (idx, &b) in bytes.iter().enumerate() {
        if matches!(idx, 8 | 13 | 18 | 23) {
            if b != b'-' {
                return false;
            }
        } else if !matches!(b, b'0'..=b'9' | b'a'..=b'f') {
            return false;
        }
    }
    true
}

/// Decoded inbound control frame on an authenticated `sigo-v2` Host registration socket.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RelayControlEvent {
    Pong,
    Pool(String),
    Dial(String),
    Text(String),
    Closed,
}

/// Active host control connection registered on the Relay origin (`sigo-v2`).
pub struct RelayHostConnection {
    stream: WebSocketStream<MaybeTlsStream<TcpStream>>,
    standby: bool,
}

impl RelayHostConnection {
    /// Connects to `ws(s)://<relay_origin>/v2/environments/<id>/host?key=<pub>` and
    /// completes the signed `challenge` -> `proof` -> `ready` (or standby) handshake.
    pub async fn connect(
        relay_origin: &ServiceOrigin,
        environment_id: &EnvironmentId,
        signer: &EnvironmentSigner,
        standby: bool,
    ) -> ServiceResult<Self> {
        let mut path = format!(
            "/v2/environments/{environment_id}/host?key={}",
            signer.public_key_b64u()
        );
        if standby {
            path.push_str("&standby=1");
        }
        let url = relay_origin.ws_url(&path)?;
        let mut request = url
            .as_str()
            .into_client_request()
            .map_err(ServiceError::WebSocketTransport)?;
        request.headers_mut().insert(
            "Sec-WebSocket-Protocol",
            HeaderValue::from_static(RELAY_PROTOCOL_V2),
        );

        let (mut stream, response) = connect_websocket(request, true)?
            .await
            .map_err(ServiceError::WebSocketTransport)?;

        let negotiated = response
            .headers()
            .get("sec-websocket-protocol")
            .and_then(|v| v.to_str().ok());
        if negotiated != Some(RELAY_PROTOCOL_V2) {
            return Err(ServiceError::Protocol(format!(
                "relay did not negotiate {RELAY_PROTOCOL_V2} subprotocol"
            )));
        }

        let challenge_text = read_text_frame(&mut stream).await?;
        let expected_prefix = if standby {
            RELAY_STANDBY_CHALLENGE
        } else {
            RELAY_CHALLENGE
        };
        let nonce = challenge_text
            .strip_prefix(expected_prefix)
            .ok_or_else(|| {
                ServiceError::Protocol(format!(
                    "unexpected relay challenge frame: {challenge_text}"
                ))
            })?;

        let message = host_daemon_challenge_message(environment_id, nonce, standby);
        let signature = signer.sign_b64u(message.as_bytes())?;
        stream
            .send(Message::Text(format!("{RELAY_PROOF}{signature}").into()))
            .await
            .map_err(ServiceError::WebSocketTransport)?;

        let ready_text = read_text_frame(&mut stream).await?;
        let expected_ready = if standby {
            RELAY_STANDBY_READY
        } else {
            RELAY_READY
        };
        if ready_text != expected_ready {
            return Err(ServiceError::Protocol(format!(
                "expected relay '{expected_ready}', got '{ready_text}'"
            )));
        }

        Ok(Self { stream, standby })
    }

    pub fn is_standby(&self) -> bool {
        self.standby
    }

    /// Sends an application-level `"ping"` heartbeat (answered by Relay DO auto-response `"pong"`).
    pub async fn send_ping(&mut self) -> ServiceResult<()> {
        self.send_text("ping").await
    }

    /// Sends an arbitrary text control frame on the Relay host control WebSocket.
    pub async fn send_text(&mut self, text: impl Into<String>) -> ServiceResult<()> {
        self.stream
            .send(Message::Text(text.into().into()))
            .await
            .map_err(ServiceError::WebSocketTransport)
    }

    /// Replies to a WebSocket control ping frame.
    pub async fn send_pong(&mut self, payload: Vec<u8>) -> ServiceResult<()> {
        self.stream
            .send(Message::Pong(payload.into()))
            .await
            .map_err(ServiceError::WebSocketTransport)
    }

    /// Reports host-to-Relay round-trip latency (`latency <ms>`).
    pub async fn send_latency(&mut self, latency_ms: u64) -> ServiceResult<()> {
        if latency_ms > MAX_RELAY_LATENCY_MS {
            return Err(ServiceError::Protocol(
                "latency exceeds MAX_RELAY_LATENCY_MS".to_owned(),
            ));
        }
        self.send_text(format!("{RELAY_LATENCY}{latency_ms}")).await
    }

    /// Promotes a standby host registration to active (`standby-commit` -> `ready`).
    pub async fn commit_standby(&mut self) -> ServiceResult<()> {
        if !self.standby {
            return Ok(());
        }
        self.send_text(RELAY_STANDBY_COMMIT).await?;
        let reply = read_text_frame(&mut self.stream).await?;
        if reply != RELAY_READY {
            return Err(ServiceError::Protocol(format!(
                "expected '{RELAY_READY}' after standby-commit, got '{reply}'"
            )));
        }
        self.standby = false;
        Ok(())
    }

    /// Reads the next typed Relay control event, automatically answering WebSocket Ping frames.
    pub async fn next_event(&mut self) -> ServiceResult<RelayControlEvent> {
        loop {
            match self.stream.next().await {
                Some(Ok(Message::Text(text))) => {
                    let s = text.as_str();
                    if s == "pong" {
                        return Ok(RelayControlEvent::Pong);
                    }
                    if let Some(ticket) = s.strip_prefix(RELAY_POOL) {
                        return Ok(RelayControlEvent::Pool(ticket.to_owned()));
                    }
                    if let Some(ticket) = s.strip_prefix(RELAY_DIAL) {
                        return Ok(RelayControlEvent::Dial(ticket.to_owned()));
                    }
                    return Ok(RelayControlEvent::Text(text.to_string()));
                }
                Some(Ok(Message::Ping(payload))) => {
                    self.send_pong(payload.to_vec()).await?;
                }
                Some(Ok(Message::Pong(_) | Message::Binary(_) | Message::Frame(_))) => {}
                Some(Ok(Message::Close(_))) | None => return Ok(RelayControlEvent::Closed),
                Some(Err(err)) => return Err(ServiceError::WebSocketTransport(err)),
            }
        }
    }

    pub async fn next_frame(&mut self) -> ServiceResult<Option<Message>> {
        match self.stream.next().await {
            Some(Ok(msg)) => Ok(Some(msg)),
            Some(Err(err)) => Err(ServiceError::WebSocketTransport(err)),
            None => Ok(None),
        }
    }

    pub async fn close(mut self) -> ServiceResult<()> {
        self.stream
            .close(None)
            .await
            .map_err(ServiceError::WebSocketTransport)
    }
}

/// Outbound half of a paired Relay v2 data WebSocket (`sigo-v2` sliding window + receipts).
pub struct RelayDataSender {
    tx: mpsc::Sender<OutboundDataFrame>,
    close_tx: watch::Sender<Option<String>>,
}

impl RelayDataSender {
    pub async fn send(&self, frame: Vec<u8>) -> ServiceResult<()> {
        if frame.is_empty() || frame.len() > RELAY_V2_MAX_FRAME {
            return Err(ServiceError::Protocol(
                "invalid relay data frame size".to_owned(),
            ));
        }
        let (done_tx, done_rx) = oneshot::channel();
        // Reserve before moving the frame so a closed channel error carries no payload.
        self.tx
            .reserve()
            .await
            .map_err(|err| ServiceError::RelayChannelClosed(Box::new(err)))?
            .send(OutboundDataFrame {
                bytes: frame,
                done: done_tx,
            });
        done_rx
            .await
            .map_err(|err| ServiceError::RelayChannelClosed(Box::new(err)))?
            .map_err(ServiceError::from)
    }

    pub fn close(&self, reason: impl Into<String>) {
        let _ = self.close_tx.send(Some(reason.into()));
    }
}

/// Inbound half of a paired Relay v2 data WebSocket.
pub struct RelayDataReceiver {
    rx: mpsc::Receiver<Vec<u8>>,
    close_tx: watch::Sender<Option<String>>,
}

impl RelayDataReceiver {
    pub async fn recv(&mut self) -> Option<Vec<u8>> {
        self.rx.recv().await
    }

    pub fn close(&self, reason: impl Into<String>) {
        let _ = self.close_tx.send(Some(reason.into()));
    }
}

/// Shared closer handle for a Relay v2 data channel.
#[derive(Clone)]
pub struct RelayDataCloser {
    close_tx: watch::Sender<Option<String>>,
}

impl RelayDataCloser {
    pub fn close(&self, reason: impl Into<String>) {
        let _ = self.close_tx.send(Some(reason.into()));
    }
}

/// Why a Relay data channel stopped: a Relay close reason or a transport failure.
#[derive(Debug, Clone)]
enum RelayClosed {
    Reason(String),
    Channel(watch::error::RecvError),
    Transport(Arc<tungstenite::Error>),
}

impl From<RelayClosed> for ServiceError {
    fn from(closed: RelayClosed) -> Self {
        match closed {
            RelayClosed::Reason(reason) => Self::WebSocket(reason),
            RelayClosed::Channel(err) => Self::RelayChannelClosed(Box::new(err)),
            RelayClosed::Transport(error) => Self::RelayTransport(error),
        }
    }
}

struct OutboundDataFrame {
    bytes: Vec<u8>,
    done: oneshot::Sender<Result<(), RelayClosed>>,
}

/// Paired Relay v2 data channel implementing `paired`, `receipt <uuid>`, `received`,
/// and the 16-frame / 256 KiB sliding window.
pub struct RelayDataChannel {
    paired_rx: watch::Receiver<Option<Result<(), RelayClosed>>>,
    sender: RelayDataSender,
    receiver: RelayDataReceiver,
    closer: RelayDataCloser,
    _tasks: TaskTracker,
}

impl RelayDataChannel {
    /// Connects a Host daemon data socket for a Relay `pool` or `dial` ticket.
    pub fn connect_host<'a>(
        relay_origin: &'a ServiceOrigin,
        environment_id: &'a EnvironmentId,
        ticket: &'a str,
    ) -> BoxFuture<'a, ServiceResult<Self>> {
        Box::pin(async move {
            if !is_relay_id(ticket) {
                return Err(ServiceError::Protocol("invalid relay ticket".to_owned()));
            }
            let path = format!("/v2/environments/{environment_id}/data?ticket={ticket}");
            let url = relay_origin.ws_url(&path)?;
            let mut request = url
                .as_str()
                .into_client_request()
                .map_err(ServiceError::WebSocketTransport)?;
            request.headers_mut().insert(
                "Sec-WebSocket-Protocol",
                HeaderValue::from_static(RELAY_PROTOCOL_V2),
            );
            Self::connect_request(request).await
        })
    }

    /// Connects a client data socket (`Sec-WebSocket-Protocol: sigo-v2, <account_jwt>`).
    pub fn connect_client<'a>(
        relay_origin: &'a ServiceOrigin,
        environment_id: &'a EnvironmentId,
        account_token: &'a str,
        origin: &'a str,
    ) -> BoxFuture<'a, ServiceResult<Self>> {
        Box::pin(async move {
            let path = format!("/v2/environments/{environment_id}/client");
            let url = relay_origin.ws_url(&path)?;
            let mut request = url
                .as_str()
                .into_client_request()
                .map_err(ServiceError::WebSocketTransport)?;
            let proto_header = format!("{RELAY_PROTOCOL_V2}, {account_token}");
            request.headers_mut().insert(
                "Sec-WebSocket-Protocol",
                HeaderValue::from_str(&proto_header).map_err(ServiceError::WebSocketHeader)?,
            );
            request.headers_mut().insert(
                "Origin",
                HeaderValue::from_str(origin).map_err(ServiceError::WebSocketHeader)?,
            );
            Self::connect_request(request).await
        })
    }

    async fn connect_request(request: http::Request<()>) -> ServiceResult<Self> {
        let (stream, response) = connect_websocket(request, true)?
            .await
            .map_err(ServiceError::WebSocketTransport)?;
        let negotiated = response
            .headers()
            .get("sec-websocket-protocol")
            .and_then(|v| v.to_str().ok());
        if negotiated != Some(RELAY_PROTOCOL_V2) {
            return Err(ServiceError::Protocol(format!(
                "relay data socket did not negotiate {RELAY_PROTOCOL_V2}"
            )));
        }
        Ok(Self::from_stream(stream))
    }

    /// Spawns the background pump over an already-upgraded `sigo-v2` data WebSocket stream.
    pub fn from_stream(stream: WebSocketStream<MaybeTlsStream<TcpStream>>) -> Self {
        let (paired_tx, paired_rx) = watch::channel(None);
        let (outbound_tx, outbound_rx) = mpsc::channel(RELAY_V2_WINDOW_FRAMES);
        let (inbound_tx, inbound_rx) = mpsc::channel(RELAY_V2_WINDOW_FRAMES * 2);
        let (close_tx, close_rx) = watch::channel(None);

        let tasks = TaskTracker::new();
        tasks.spawn(run_data_pump(
            stream,
            paired_tx,
            outbound_rx,
            inbound_tx,
            close_rx,
        ));

        let sender = RelayDataSender {
            tx: outbound_tx,
            close_tx: close_tx.clone(),
        };
        let receiver = RelayDataReceiver {
            rx: inbound_rx,
            close_tx: close_tx.clone(),
        };
        let closer = RelayDataCloser { close_tx };

        Self {
            paired_rx,
            sender,
            receiver,
            closer,
            _tasks: tasks,
        }
    }

    /// Waits until Relay sends `"paired"` on this data socket (or an optional timeout elapses).
    pub fn wait_paired(&mut self, timeout: Option<Duration>) -> BoxFuture<'_, ServiceResult<()>> {
        Box::pin(async move {
            let fut = async {
                let val = self
                    .paired_rx
                    .wait_for(Option::is_some)
                    .await
                    .map_err(|err| ServiceError::RelayChannelClosed(Box::new(err)))?;
                match val.as_ref() {
                    Some(Ok(())) => Ok(()),
                    Some(Err(closed)) => Err(closed.clone().into()),
                    None => Err(ServiceError::WebSocket(
                        "relay data channel closed".to_owned(),
                    )),
                }
            };
            match timeout {
                Some(dur) => tokio::time::timeout(dur, fut).await.map_err(|err| {
                    self.closer.close("relay pairing timed out");
                    ServiceError::RelayPairTimeout(err)
                })?,
                None => fut.await,
            }
        })
    }

    /// Returns a cloneable closer handle for aborting the data channel before or after pairing.
    pub fn closer(&self) -> RelayDataCloser {
        self.closer.clone()
    }

    /// Splits this channel into independent sender, receiver, and closer handles.
    pub fn split(self) -> (RelayDataSender, RelayDataReceiver, RelayDataCloser) {
        (self.sender, self.receiver, self.closer)
    }
}

async fn run_data_pump(
    mut stream: WebSocketStream<MaybeTlsStream<TcpStream>>,
    paired_tx: watch::Sender<Option<Result<(), RelayClosed>>>,
    mut outbound_rx: mpsc::Receiver<OutboundDataFrame>,
    inbound_tx: mpsc::Sender<Vec<u8>>,
    mut close_rx: watch::Receiver<Option<String>>,
) {
    let mut paired = false;
    let mut awaiting_receipt = false;
    let mut inflight: VecDeque<usize> = VecDeque::new();
    let mut inflight_bytes: usize = 0;
    let mut pending_out: Option<OutboundDataFrame> = None;

    let fail_reason = loop {
        // Flush any pending outbound frame if the sliding window now has room.
        if paired
            && inflight.len() < RELAY_V2_WINDOW_FRAMES
            && let Some(frame) = pending_out
                .take_if(|frame| inflight_bytes + frame.bytes.len() <= RELAY_V2_WINDOW_BYTES)
        {
            let len = frame.bytes.len();
            match stream.send(Message::Binary(frame.bytes.into())).await {
                Ok(()) => {
                    inflight.push_back(len);
                    inflight_bytes += len;
                    let _ = frame.done.send(Ok(()));
                }
                Err(err) => {
                    let failure = RelayClosed::Transport(Arc::new(err));
                    let _ = frame.done.send(Err(failure.clone()));
                    break failure;
                }
            }
            continue;
        }

        let can_accept_outbound = paired
            && pending_out.is_none()
            && inflight.len() < RELAY_V2_WINDOW_FRAMES
            && inflight_bytes < RELAY_V2_WINDOW_BYTES;

        if let Some(reason) = close_rx.borrow().clone() {
            break RelayClosed::Reason(reason);
        }

        tokio::select! {
            biased;
            changed = close_rx.changed() => {
                match changed {
                    Ok(()) => {
                        if let Some(reason) = close_rx.borrow().clone() {
                            break RelayClosed::Reason(reason);
                        }
                    }
                    Err(err) => break RelayClosed::Channel(err),
                }
            }
            maybe_out = outbound_rx.recv(), if can_accept_outbound => {
                let Some(frame) = maybe_out else {
                    break RelayClosed::Reason("relay sender dropped".to_owned());
                };
                if inflight.len() < RELAY_V2_WINDOW_FRAMES
                    && inflight_bytes + frame.bytes.len() <= RELAY_V2_WINDOW_BYTES
                {
                    let len = frame.bytes.len();
                    match stream.send(Message::Binary(frame.bytes.into())).await {
                        Ok(()) => {
                            inflight.push_back(len);
                            inflight_bytes += len;
                            let _ = frame.done.send(Ok(()));
                        }
                        Err(err) => {
                            let failure = RelayClosed::Transport(Arc::new(err));
                            let _ = frame.done.send(Err(failure.clone()));
                            break failure;
                        }
                    }
                } else {
                    pending_out = Some(frame);
                }
            }
            maybe_in = stream.next() => {
                match maybe_in {
                    Some(Ok(Message::Ping(payload))) => {
                        if let Err(err) = stream.send(Message::Pong(payload)).await {
                            break RelayClosed::Transport(Arc::new(err));
                        }
                    }
                    Some(Ok(Message::Pong(_) | Message::Frame(_))) => {}
                    Some(Ok(Message::Close(frame))) => {
                        let reason = frame.map_or_else(|| "relay closed data socket".to_owned(), |f| format!("relay closed ({}): {}", f.code, f.reason));
                        break RelayClosed::Reason(reason);
                    }
                    Some(Ok(Message::Text(text))) => {
                        let text = text.as_str();
                        if !paired {
                            if text == RELAY_PAIRED {
                                paired = true;
                                let _ = paired_tx.send(Some(Ok(())));
                            } else {
                                break RelayClosed::Reason(format!("unexpected relay frame before pairing: {text}"));
                            }
                        } else if awaiting_receipt {
                            let Some(receipt_id) = text.strip_prefix(RELAY_DATA_RECEIPT) else {
                                break RelayClosed::Reason("invalid relay receipt marker".to_owned());
                            };
                            if !is_relay_id(receipt_id) {
                                break RelayClosed::Reason("invalid relay receipt id".to_owned());
                            }
                            awaiting_receipt = false;
                            if let Err(err) = stream.send(Message::Text(text.to_owned().into())).await {
                                break RelayClosed::Transport(Arc::new(err));
                            }
                        } else if text == RELAY_DATA_RECEIVED {
                            if let Some(len) = inflight.pop_front() {
                                inflight_bytes = inflight_bytes.saturating_sub(len);
                            } else {
                                break RelayClosed::Reason("unsolicited relay acknowledgement".to_owned());
                            }
                        } else {
                            break RelayClosed::Reason(format!("unexpected relay text frame: {text}"));
                        }
                    }
                    Some(Ok(Message::Binary(bytes))) => {
                        if !paired {
                            break RelayClosed::Reason("relay binary data arrived before pairing".to_owned());
                        }
                        if awaiting_receipt {
                            break RelayClosed::Reason("missing relay receipt marker before next frame".to_owned());
                        }
                        if bytes.is_empty() || bytes.len() > RELAY_V2_MAX_FRAME {
                            break RelayClosed::Reason("invalid relay binary frame size".to_owned());
                        }
                        awaiting_receipt = true;
                        if inbound_tx.send(bytes.to_vec()).await.is_err() {
                            break RelayClosed::Reason("relay receiver dropped".to_owned());
                        }
                    }
                    Some(Err(err)) => {
                        break RelayClosed::Transport(Arc::new(err));
                    }
                    None => {
                        break RelayClosed::Reason("relay data socket ended".to_owned());
                    }
                }
            }
        }
    };

    if close_rx.borrow().is_some() {
        let received = await_received(&mut stream, inflight.len());
        let _ = tokio::time::timeout(CLOSE_RECEIPT_TIMEOUT, received).await;
    }
    let _ = stream.close(None).await;
    if !paired {
        let _ = paired_tx.send(Some(Err(fail_reason.clone())));
    }
    if let Some(pending) = pending_out {
        let _ = pending.done.send(Err(fail_reason));
    }
}

/// Waits until the peer has received the last `inflight` frames, or the socket ends.
///
/// Closing a socket that still holds unread input resets the connection, and a reset discards
/// frames that Relay has not forwarded yet, such as the answer to a sign-out. Input is dropped: the
/// session that would read it has ended.
async fn await_received(
    stream: &mut WebSocketStream<MaybeTlsStream<TcpStream>>,
    mut inflight: usize,
) {
    while inflight > 0 {
        match stream.next().await {
            Some(Ok(Message::Text(text))) if text.as_str() == RELAY_DATA_RECEIVED => inflight -= 1,
            Some(Ok(Message::Close(_)) | Err(_)) | None => return,
            Some(Ok(_)) => {}
        }
    }
}

async fn read_text_frame(
    stream: &mut WebSocketStream<MaybeTlsStream<TcpStream>>,
) -> ServiceResult<String> {
    while let Some(frame) = stream.next().await {
        match frame.map_err(ServiceError::WebSocketTransport)? {
            Message::Text(text) => return Ok(text.to_string()),
            Message::Ping(payload) => {
                stream
                    .send(Message::Pong(payload))
                    .await
                    .map_err(ServiceError::WebSocketTransport)?;
            }
            Message::Pong(_) | Message::Frame(_) => {}
            Message::Close(close) => {
                return Err(ServiceError::Protocol(format!(
                    "relay closed connection during handshake: {close:?}"
                )));
            }
            Message::Binary(_) => {
                return Err(ServiceError::Protocol(
                    "unexpected binary frame during relay handshake".to_owned(),
                ));
            }
        }
    }
    Err(ServiceError::Protocol(
        "relay closed connection before completing handshake".to_owned(),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_relay_uuid_ids() {
        assert!(is_relay_id("01234567-89ab-cdef-0123-456789abcdef"));
        assert!(!is_relay_id("01234567-89AB-cdef-0123-456789abcdef"));
        assert!(!is_relay_id("not-a-uuid"));
        assert!(!is_relay_id(""));
    }
}
