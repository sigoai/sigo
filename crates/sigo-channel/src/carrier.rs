use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, Mutex};

use sigo_types::sync::MutexExt;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::sync::{Notify, mpsc};

use crate::error::MuxError;
use crate::limits::MAX_SECURE_CHANNEL_FRAME;

pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

const MAX_QUEUED_FRAMES: usize = 256;
const MAX_QUEUED_FRAME_BYTES: usize = 1024 * 1024;

/// Outbound half of a reliable, ordered, frame-delimited carrier.
pub trait CarrierSender: Send + 'static {
    fn max_frame_size(&self) -> usize;
    fn send(&mut self, frame: Vec<u8>) -> BoxFuture<'_, Result<(), MuxError>>;
}

/// Inbound half of a reliable, ordered, frame-delimited carrier.
pub trait CarrierReceiver: Send + 'static {
    fn recv(&mut self) -> BoxFuture<'_, Result<Vec<u8>, MuxError>>;
}

/// Shared handle to close a carrier from either half or a session controller.
#[derive(Clone)]
pub struct CarrierCloser {
    inner: Arc<CloseState>,
}

type CloseCallback = Box<dyn Fn(&str) + Send + Sync>;

struct CloseState {
    reason: Mutex<Option<String>>,
    notify: Notify,
    on_close: Mutex<Option<CloseCallback>>,
}

impl CarrierCloser {
    pub fn new() -> Self {
        Self {
            inner: Arc::new(CloseState {
                reason: Mutex::new(None),
                notify: Notify::new(),
                on_close: Mutex::new(None),
            }),
        }
    }

    pub fn with_callback<F>(callback: F) -> Self
    where
        F: Fn(&str) + Send + Sync + 'static,
    {
        Self {
            inner: Arc::new(CloseState {
                reason: Mutex::new(None),
                notify: Notify::new(),
                on_close: Mutex::new(Some(Box::new(callback))),
            }),
        }
    }

    pub fn close(&self, reason: impl Into<String>) {
        let msg = reason.into();
        let should_fire = {
            let mut guard = self.inner.reason.lock_unpoisoned();
            if guard.is_some() {
                false
            } else {
                *guard = Some(msg.clone());
                true
            }
        };
        if should_fire {
            if let Some(cb) = self.inner.on_close.lock_unpoisoned().as_ref() {
                cb(&msg);
            }
            self.inner.notify.notify_waiters();
        }
    }

    pub fn closed_reason(&self) -> Option<String> {
        self.inner.reason.lock_unpoisoned().clone()
    }

    pub fn is_closed(&self) -> bool {
        self.inner.reason.lock_unpoisoned().is_some()
    }

    pub async fn closed(&self) -> String {
        loop {
            let notified = self.inner.notify.notified();
            if let Some(reason) = self.closed_reason() {
                return reason;
            }
            notified.await;
        }
    }
}

impl Default for CarrierCloser {
    fn default() -> Self {
        Self::new()
    }
}

/// Full-duplex frame carrier that splits into independent sender, receiver, and closer handles.
pub struct CarrierParts {
    pub max_frame_size: usize,
    pub sender: Box<dyn CarrierSender>,
    pub receiver: Box<dyn CarrierReceiver>,
    pub closer: CarrierCloser,
}

impl CarrierParts {
    pub fn new(
        max_frame_size: usize,
        sender: Box<dyn CarrierSender>,
        receiver: Box<dyn CarrierReceiver>,
        closer: CarrierCloser,
    ) -> Result<Self, MuxError> {
        if max_frame_size < 64 {
            return Err(MuxError::InvalidCarrierFrame);
        }
        Ok(Self {
            max_frame_size: max_frame_size.min(MAX_SECURE_CHANNEL_FRAME),
            sender,
            receiver,
            closer,
        })
    }
}

struct MemorySender {
    max_frame_size: usize,
    tx: mpsc::Sender<Vec<u8>>,
    peer_queued_bytes: Arc<Mutex<usize>>,
    closer: CarrierCloser,
}

impl CarrierSender for MemorySender {
    fn max_frame_size(&self) -> usize {
        self.max_frame_size
    }

    fn send(&mut self, frame: Vec<u8>) -> BoxFuture<'_, Result<(), MuxError>> {
        Box::pin(async move {
            if let Some(reason) = self.closer.closed_reason() {
                return Err(MuxError::SessionClosed(reason));
            }
            if frame.is_empty() || frame.len() > self.max_frame_size {
                return Err(MuxError::InvalidCarrierFrame);
            }
            let len = frame.len();
            {
                let mut bytes = self.peer_queued_bytes.lock_unpoisoned();
                let Some(queued) = bytes
                    .checked_add(len)
                    .filter(|q| *q <= MAX_QUEUED_FRAME_BYTES)
                else {
                    self.closer.close("Invalid or excessive carrier frames.");
                    return Err(MuxError::SessionClosed(
                        "Invalid or excessive carrier frames.".into(),
                    ));
                };
                *bytes = queued;
            }
            let send_fut = self.tx.send(frame);
            tokio::select! {
                res = send_fut => res.map_err(|_| {
                    MuxError::SessionClosed(
                        self.closer.closed_reason().unwrap_or_else(|| "Carrier closed.".into())
                    )
                }),
                reason = self.closer.closed() => Err(MuxError::SessionClosed(reason)),
            }
        })
    }
}

struct MemoryReceiver {
    max_frame_size: usize,
    rx: mpsc::Receiver<Vec<u8>>,
    queued_bytes: Arc<Mutex<usize>>,
    closer: CarrierCloser,
}

impl MemoryReceiver {
    fn finalize_frame(&self, frame: Vec<u8>) -> Result<Vec<u8>, MuxError> {
        {
            let mut bytes = self.queued_bytes.lock_unpoisoned();
            *bytes = bytes.saturating_sub(frame.len());
        }
        if frame.is_empty() || frame.len() > self.max_frame_size {
            self.closer.close("Invalid or excessive carrier frames.");
            return Err(MuxError::InvalidCarrierFrame);
        }
        Ok(frame)
    }
}

impl CarrierReceiver for MemoryReceiver {
    fn recv(&mut self) -> BoxFuture<'_, Result<Vec<u8>, MuxError>> {
        Box::pin(async move {
            // Deliver frames already buffered before surfacing a concurrent peer close,
            // matching ordered stream/WebSocket semantics (e.g. ChannelKeyRefresh + close).
            if let Ok(frame) = self.rx.try_recv() {
                return self.finalize_frame(frame);
            }
            if let Some(reason) = self.closer.closed_reason() {
                return Err(MuxError::SessionClosed(reason));
            }
            tokio::select! {
                biased;
                maybe = self.rx.recv() => {
                    let frame = maybe.ok_or_else(|| {
                        MuxError::SessionClosed(
                            self.closer.closed_reason().unwrap_or_else(|| "Carrier closed.".into())
                        )
                    })?;
                    self.finalize_frame(frame)
                }
                reason = self.closer.closed() => {
                    if let Ok(frame) = self.rx.try_recv() {
                        return self.finalize_frame(frame);
                    }
                    Err(MuxError::SessionClosed(reason))
                }
            }
        })
    }
}

/// Creates a connected in-memory pair of frame carriers for testing and in-process sessions.
pub fn memory_carrier_pair(max_frame_size: usize) -> (CarrierParts, CarrierParts) {
    let limit = max_frame_size.clamp(64, MAX_SECURE_CHANNEL_FRAME);
    let (a_to_b_tx, a_to_b_rx) = mpsc::channel(MAX_QUEUED_FRAMES);
    let (b_to_a_tx, b_to_a_rx) = mpsc::channel(MAX_QUEUED_FRAMES);
    let a_queued = Arc::new(Mutex::new(0usize));
    let b_queued = Arc::new(Mutex::new(0usize));
    let closer = CarrierCloser::new();

    let a = CarrierParts {
        max_frame_size: limit,
        sender: Box::new(MemorySender {
            max_frame_size: limit,
            tx: a_to_b_tx,
            peer_queued_bytes: Arc::clone(&b_queued),
            closer: closer.clone(),
        }),
        receiver: Box::new(MemoryReceiver {
            max_frame_size: limit,
            rx: b_to_a_rx,
            queued_bytes: Arc::clone(&a_queued),
            closer: closer.clone(),
        }),
        closer: closer.clone(),
    };

    let b = CarrierParts {
        max_frame_size: limit,
        sender: Box::new(MemorySender {
            max_frame_size: limit,
            tx: b_to_a_tx,
            peer_queued_bytes: Arc::clone(&a_queued),
            closer: closer.clone(),
        }),
        receiver: Box::new(MemoryReceiver {
            max_frame_size: limit,
            rx: a_to_b_rx,
            queued_bytes: b_queued,
            closer: closer.clone(),
        }),
        closer,
    };

    (a, b)
}

/// Wrapper over a 4-byte big-endian length-prefixed byte stream (`AsyncRead + AsyncWrite`),
/// used for local Unix sockets, loopback TCP, and stdin/stdout interop harnesses.
struct FramedWriteHalf<W> {
    max_frame_size: usize,
    writer: W,
    closer: CarrierCloser,
}

impl<W: AsyncWrite + Unpin + Send + 'static> CarrierSender for FramedWriteHalf<W> {
    fn max_frame_size(&self) -> usize {
        self.max_frame_size
    }

    fn send(&mut self, frame: Vec<u8>) -> BoxFuture<'_, Result<(), MuxError>> {
        Box::pin(async move {
            if let Some(reason) = self.closer.closed_reason() {
                return Err(MuxError::SessionClosed(reason));
            }
            if frame.is_empty() || frame.len() > self.max_frame_size {
                return Err(MuxError::InvalidCarrierFrame);
            }
            let len_prefix = u32::try_from(frame.len())
                .map_err(|_| MuxError::InvalidCarrierFrame)?
                .to_be_bytes();
            let write_fut = async {
                self.writer.write_all(&len_prefix).await?;
                self.writer.write_all(&frame).await?;
                self.writer.flush().await
            };
            tokio::select! {
                res = write_fut => res.map_err(|err| {
                    let msg = format!("stream write failed: {err}");
                    self.closer.close(msg.clone());
                    MuxError::SessionClosed(msg)
                }),
                reason = self.closer.closed() => Err(MuxError::SessionClosed(reason)),
            }
        })
    }
}

struct FramedReadHalf<R> {
    max_frame_size: usize,
    reader: R,
    closer: CarrierCloser,
}

impl<R: AsyncRead + Unpin + Send + 'static> CarrierReceiver for FramedReadHalf<R> {
    fn recv(&mut self) -> BoxFuture<'_, Result<Vec<u8>, MuxError>> {
        Box::pin(async move {
            if let Some(reason) = self.closer.closed_reason() {
                return Err(MuxError::SessionClosed(reason));
            }
            let read_fut = async {
                let mut len_buf = [0u8; 4];
                self.reader.read_exact(&mut len_buf).await?;
                let len = u32::from_be_bytes(len_buf) as usize;
                if len == 0 || len > self.max_frame_size {
                    return Err(std::io::Error::new(
                        std::io::ErrorKind::InvalidData,
                        "frame length out of bounds",
                    ));
                }
                let mut payload = vec![0u8; len];
                self.reader.read_exact(&mut payload).await?;
                Ok(payload)
            };
            tokio::select! {
                res = read_fut => res.map_err(|err| {
                    let msg = format!("stream read failed: {err}");
                    self.closer.close(msg.clone());
                    MuxError::SessionClosed(msg)
                }),
                reason = self.closer.closed() => Err(MuxError::SessionClosed(reason)),
            }
        })
    }
}

/// Builds a 4-byte BE length-prefixed carrier from any split `AsyncRead` + `AsyncWrite` pair.
pub fn framed_stream_carrier<R, W>(
    reader: R,
    writer: W,
    max_frame_size: usize,
) -> Result<CarrierParts, MuxError>
where
    R: AsyncRead + Unpin + Send + 'static,
    W: AsyncWrite + Unpin + Send + 'static,
{
    let limit = max_frame_size.min(MAX_SECURE_CHANNEL_FRAME);
    if limit < 64 {
        return Err(MuxError::InvalidCarrierFrame);
    }
    let closer = CarrierCloser::new();
    CarrierParts::new(
        limit,
        Box::new(FramedWriteHalf {
            max_frame_size: limit,
            writer,
            closer: closer.clone(),
        }),
        Box::new(FramedReadHalf {
            max_frame_size: limit,
            reader,
            closer: closer.clone(),
        }),
        closer,
    )
}

/// Builds a 4-byte BE length-prefixed carrier over a local Unix domain socket stream.
/// Per ADR-0072, local Unix sockets run plaintext mux without Noise.
#[cfg(unix)]
pub fn unix_stream_carrier(
    stream: tokio::net::UnixStream,
    max_frame_size: usize,
) -> Result<CarrierParts, MuxError> {
    let (read_half, write_half) = stream.into_split();
    framed_stream_carrier(read_half, write_half, max_frame_size)
}
