//! Image paste & file upload landing over the terminal data channel (ADR-0027, ADR-0028, SIGO-839).
//!
//! Mirrors `apps/host-daemon/src/{terminal-data-images,terminal-image-format,terminal-image-path}.ts`:
//! - Structural format validation (PNG with CRC-32, GIF, JPEG, WebP; max 8192x8192 & 16M pixels).
//! - Platform-aware shell argument quoting for landed image paths.
//! - Chunked transfer to local `herdr-core` (`terminal.put_begin`/`put_chunk`/`put_finish`/`put_abort`)
//!   and buffered transfer to `hc machine` targets (`terminal.put` with 30s timeout).
//! - Per-mount paste lifecycle: max 4 concurrent transfers, cancel, drop, cancel_uploads, dispose.

use sigo_types::id::CoreId;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64_STD;
use herdr_client::error::CoreError;
use herdr_client::session::{CoreRpcCallOptions, CoreSession, CoreSessionOptions};
use herdr_client::types::TerminalState;
use serde_json::json;
use sigo_records::records::{
    FileUploadStatus, MAX_TERMINAL_IMAGE_BYTES, MAX_TERMINAL_UPLOAD_PATH_BYTES, PasteResult,
    TerminalImageType,
};
use sigo_types::BoxFuture;
use tokio::sync::{mpsc, oneshot};
use tokio_util::task::TaskTracker;

/// Maximum concurrent in-flight pastes/uploads per mount.
pub(crate) const MAX_PASTES_PER_MOUNT: usize = 4;
/// Timeout for `hc machine` `terminal.put` transfer (matches `TERMINAL_IMAGE_MACHINE_PUT_TIMEOUT_MS`).
pub(crate) const MACHINE_PUT_TIMEOUT: Duration = Duration::from_secs(30);
/// Per-RPC timeout for local `terminal.put_*` calls.
const CORE_FILE_RPC_TIMEOUT: Duration = Duration::from_secs(5);

/// Route information describing the live terminal instance for a file landing transfer.
#[derive(Debug, Clone)]
pub(crate) struct TerminalLandingRoute {
    pub socket_path: PathBuf,
    pub core_id: CoreId,
    pub address: String,
    pub pid: u32,
    pub created_ms: u64,
    pub machine: Option<MachineLandingTarget>,
}

/// Additional routing metadata when the terminal lives on a remote `hc machine`.
#[derive(Debug, Clone)]
pub(crate) struct MachineLandingTarget {
    pub host_core_id: CoreId,
    pub machine_name: String,
}

/// Completed file landed on the target core.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct LandedTerminalFile {
    pub path: String,
    pub foreground: Option<String>,
}

/// File extension corresponding to each supported `TerminalImageType`.
pub(crate) const fn terminal_image_extension(image_type: TerminalImageType) -> &'static str {
    match image_type {
        TerminalImageType::Png => "png",
        TerminalImageType::Jpeg => "jpg",
        TerminalImageType::Gif => "gif",
        TerminalImageType::Webp => "webp",
    }
}

use crate::image_format::{terminal_image_path_argument, valid_terminal_image};
// ---- Core file landing RPCs (local `terminal.put_*` & machine `terminal.put`) ----

/// Why a file could not be written next to a terminal's `herdr-core`.
#[derive(Debug, thiserror::Error)]
enum FileLandingError {
    #[error(transparent)]
    Core(#[from] CoreError),

    /// The terminal was replaced, or the core sent an unusable reply.
    #[error("{0}")]
    Rejected(&'static str),
}

struct LocalCoreFileTransfer {
    session: CoreSession,
    address: String,
    expected_pid: u32,
    expected_created_ms: u64,
    total_bytes: u32,
    transfer_id: sigo_types::id::TransferId,
    begun: bool,
}

impl LocalCoreFileTransfer {
    async fn open(
        route: &TerminalLandingRoute,
        name: &str,
        total: u32,
    ) -> Result<Self, FileLandingError> {
        let opts = CoreSessionOptions {
            framed: true,
            require_framed: true,
            expected_core_id: Some(route.core_id.clone()),
            default_rpc_timeout: CORE_FILE_RPC_TIMEOUT,
            idle_heartbeat: None,
            ..Default::default()
        };
        let session = CoreSession::connect(&route.socket_path, opts).await?;
        let mut transfer = Self {
            session,
            address: route.address.clone(),
            expected_pid: route.pid,
            expected_created_ms: route.created_ms,
            total_bytes: total,
            transfer_id: uuid::Uuid::new_v4()
                .simple()
                .to_string()
                .parse()
                .map_err(|_| FileLandingError::Rejected("Invalid transfer identity"))?,
            begun: false,
        };
        transfer.verify_instance().await?;
        let reply = transfer
            .session
            .call_raw(
                "terminal.put_begin",
                &json!({
                    "terminal": transfer.address,
                    "name": name,
                    "bytes": total,
                    "transfer": transfer.transfer_id,
                }),
                CoreRpcCallOptions {
                    timeout: Some(CORE_FILE_RPC_TIMEOUT),
                    write: true,
                },
            )
            .await?;
        if reply.get("transfer").and_then(|v| v.as_str()) != Some(transfer.transfer_id.as_str()) {
            transfer.close().await;
            return Err(FileLandingError::Rejected(
                "invalid terminal.put_begin reply",
            ));
        }
        transfer.begun = true;
        Ok(transfer)
    }

    async fn verify_instance(&self) -> Result<Option<String>, FileLandingError> {
        let term = self.session.terminal_get(&self.address).await?;
        if term.state != TerminalState::Live
            || term.pid != Some(self.expected_pid)
            || term.created_ms != self.expected_created_ms
        {
            return Err(FileLandingError::Rejected(
                "terminal unavailable for file transfer",
            ));
        }
        Ok(term.foreground.map(|fg| fg.name))
    }

    async fn chunk(&mut self, offset: u32, data: &[u8]) -> Result<(), FileLandingError> {
        let reply = self
            .session
            .call_raw(
                "terminal.put_chunk",
                &json!({
                    "transfer": self.transfer_id,
                    "offset": offset,
                    "data": BASE64_STD.encode(data),
                }),
                CoreRpcCallOptions {
                    timeout: Some(CORE_FILE_RPC_TIMEOUT),
                    write: true,
                },
            )
            .await?;
        let expected_bytes = u64::from(offset) + data.len() as u64;
        if reply.get("bytes").and_then(serde_json::Value::as_u64) != Some(expected_bytes) {
            return Err(FileLandingError::Rejected(
                "invalid terminal.put_chunk reply",
            ));
        }
        Ok(())
    }

    async fn finish(&mut self) -> Result<LandedTerminalFile, FileLandingError> {
        self.verify_instance().await?;
        let reply = self
            .session
            .call_raw(
                "terminal.put_finish",
                &json!({ "transfer": self.transfer_id }),
                CoreRpcCallOptions {
                    timeout: Some(CORE_FILE_RPC_TIMEOUT),
                    write: true,
                },
            )
            .await?;
        self.begun = false;
        let bytes = reply.get("bytes").and_then(serde_json::Value::as_u64);
        let path = reply
            .get("path")
            .and_then(|v| v.as_str())
            .map(ToOwned::to_owned);
        let Some(path) = path else {
            return Err(FileLandingError::Rejected(
                "missing path in terminal.put_finish reply",
            ));
        };
        if bytes != Some(u64::from(self.total_bytes)) {
            return Err(FileLandingError::Rejected(
                "byte count mismatch in terminal.put_finish reply",
            ));
        }
        let foreground = self.verify_instance().await?;
        self.session.close("file transfer complete");
        Ok(LandedTerminalFile { path, foreground })
    }

    async fn close(&mut self) {
        if self.begun && self.session.is_open() {
            self.begun = false;
            let _ = self
                .session
                .call_raw(
                    "terminal.put_abort",
                    &json!({ "transfer": self.transfer_id }),
                    CoreRpcCallOptions {
                        timeout: Some(Duration::from_secs(1)),
                        write: true,
                    },
                )
                .await;
        }
        self.session.close("file transfer closed");
    }
}

async fn put_machine_terminal_file(
    route: &TerminalLandingRoute,
    machine: &MachineLandingTarget,
    name: &str,
    bytes: &[u8],
) -> Result<LandedTerminalFile, FileLandingError> {
    struct CloseSessionOnDrop(CoreSession);
    impl Drop for CloseSessionOnDrop {
        fn drop(&mut self) {
            self.0.close("machine file transfer closed");
        }
    }

    let opts = CoreSessionOptions {
        framed: true,
        require_framed: true,
        expected_core_id: Some(machine.host_core_id.clone()),
        default_rpc_timeout: CORE_FILE_RPC_TIMEOUT,
        idle_heartbeat: None,
        ..Default::default()
    };
    let session = CoreSession::connect(&route.socket_path, opts).await?;
    let _close_session = CloseSessionOnDrop(session.clone());
    let terminal_param = format!("{}/{}", route.core_id, route.address);
    let expected_address = format!("{}/{}", machine.machine_name, route.address);

    let verify = async |session: &CoreSession| -> Result<Option<String>, FileLandingError> {
        let term = session.terminal_get(&terminal_param).await?;
        if term.address != expected_address
            || term.state != TerminalState::Live
            || term.pid != Some(route.pid)
            || term.created_ms != route.created_ms
        {
            return Err(FileLandingError::Rejected("machine terminal unavailable"));
        }
        Ok(term.foreground.map(|fg| fg.name))
    };

    let res = async {
        verify(&session).await?;
        let reply = session
            .call_raw(
                "terminal.put",
                &json!({
                    "terminal": terminal_param,
                    "name": name,
                    "data": BASE64_STD.encode(bytes),
                }),
                CoreRpcCallOptions {
                    timeout: Some(MACHINE_PUT_TIMEOUT),
                    write: true,
                },
            )
            .await?;
        let landed_bytes = reply.get("bytes").and_then(serde_json::Value::as_u64);
        let Some(path) = reply
            .get("path")
            .and_then(|v| v.as_str())
            .map(ToOwned::to_owned)
        else {
            return Err(FileLandingError::Rejected(
                "missing path in machine terminal.put reply",
            ));
        };
        if landed_bytes != Some(bytes.len() as u64) {
            return Err(FileLandingError::Rejected(
                "byte count mismatch in machine terminal.put reply",
            ));
        }
        let foreground = verify(&session).await?;
        Ok(LandedTerminalFile { path, foreground })
    }
    .await;

    session.close("machine file transfer done");
    res
}

// ---- Per-mount paste / file upload coordinator ----

#[derive(Debug, Clone)]
pub(crate) enum LandingKind {
    Image {
        image_type: TerminalImageType,
        bracketed: bool,
    },
    FileUpload {
        name: String,
    },
}

/// Incoming chunk for an image paste or file upload.
#[derive(Debug, Clone)]
pub(crate) struct LandingChunk {
    pub paste_id: u32,
    pub epoch: u32,
    pub total: u32,
    pub offset: u32,
    pub kind: LandingKind,
    pub data: Vec<u8>,
}

/// Callbacks injected by the terminal records mount for settling pastes and writing paths.
pub(crate) trait MountLandingCallbacks: Send + Sync + 'static {
    fn holds(&self, epoch: u32) -> BoxFuture<'_, bool>;
    /// Writes a path at the cursor, after a text paste that is still open. Dropping the future
    /// before that withdraws the path.
    fn write(&self, epoch: u32, bytes: &[u8]) -> BoxFuture<'_, bool>;
    fn reply_paste(&self, paste_id: u32, result: PasteResult);
    fn reply_file(&self, paste_id: u32, status: FileUploadStatus);
}

enum WorkerMsg {
    Chunk {
        offset: u32,
        data: Vec<u8>,
        finish_bracketed: Option<bool>,
    },
    Cancel {
        reply_rejected: bool,
    },
}

struct ActiveTransfer {
    epoch: u32,
    total: u32,
    received: u32,
    is_file_upload: bool,
    image_type: Option<TerminalImageType>,
    upload_name: Option<String>,
    tx: mpsc::UnboundedSender<WorkerMsg>,
    cancel_tx: Option<oneshot::Sender<()>>,
}

/// Manages concurrent image pastes and file uploads on a single mounted terminal.
pub(crate) struct MountImages {
    callbacks: Arc<dyn MountLandingCallbacks>,
    transfers: HashMap<u32, ActiveTransfer>,
    tasks: TaskTracker,
}

impl MountImages {
    pub(crate) fn new(callbacks: Arc<dyn MountLandingCallbacks>, tasks: TaskTracker) -> Self {
        Self {
            callbacks,
            transfers: HashMap::new(),
            tasks,
        }
    }

    pub(crate) fn receive(&mut self, chunk: LandingChunk, route: Option<TerminalLandingRoute>) {
        let is_file_upload = matches!(chunk.kind, LandingKind::FileUpload { .. });
        if chunk.total > MAX_TERMINAL_IMAGE_BYTES {
            self.reply_rejected(chunk.paste_id, is_file_upload, chunk.offset == 0);
            return;
        }
        // Clean up finished workers whose receivers have closed.
        self.transfers.retain(|_, t| !t.tx.is_closed());
        self.end_other_epochs(chunk.epoch);

        if chunk.offset == 0 {
            if let Some(existing) = self.transfers.remove(&chunk.paste_id) {
                Self::stop_transfer(existing, true);
                return;
            }
            let Some(route) = route else {
                self.reply_rejected(chunk.paste_id, is_file_upload, true);
                return;
            };
            if self.transfers.len() >= MAX_PASTES_PER_MOUNT {
                self.reply_rejected(chunk.paste_id, is_file_upload, true);
                return;
            }
            self.start_transfer(chunk, route);
            return;
        }

        let Some(existing) = self.transfers.get_mut(&chunk.paste_id) else {
            self.reply_rejected(chunk.paste_id, is_file_upload, false);
            return;
        };

        let kind_matches = match &chunk.kind {
            LandingKind::Image { image_type, .. } => {
                !existing.is_file_upload && existing.image_type == Some(*image_type)
            }
            LandingKind::FileUpload { name } => {
                existing.is_file_upload && existing.upload_name.as_deref() == Some(name.as_str())
            }
        };
        let continues_transfer = chunk.offset == existing.received
            && chunk.total == existing.total
            && chunk.epoch == existing.epoch
            && kind_matches;
        let next_received = u32::try_from(chunk.data.len())
            .ok()
            .and_then(|len| chunk.offset.checked_add(len))
            .filter(|next| continues_transfer && *next <= chunk.total);
        let Some(received) = next_received else {
            if let Some(bad) = self.transfers.remove(&chunk.paste_id) {
                Self::stop_transfer(bad, false);
            }
            if is_file_upload {
                self.callbacks
                    .reply_file(chunk.paste_id, FileUploadStatus::Failed);
            } else {
                self.callbacks
                    .reply_paste(chunk.paste_id, PasteResult::Failed);
            }
            return;
        };

        existing.received = received;
        let finish_bracketed = (received == chunk.total).then_some(match &chunk.kind {
            LandingKind::Image { bracketed, .. } => *bracketed,
            LandingKind::FileUpload { .. } => false,
        });
        let _ = existing.tx.send(WorkerMsg::Chunk {
            offset: chunk.offset,
            data: chunk.data,
            finish_bracketed,
        });
        if finish_bracketed.is_some() {
            // The worker finishes and replies by itself. The entry stays, so `cancel` can still stop
            // a `terminal.put` or `terminal.put_finish` before the path is written.
        }
    }

    /// Client cancelled this paste (`paste_cancel`).
    pub(crate) fn cancel(&mut self, paste_id: u32) {
        if let Some(transfer) = self.transfers.remove(&paste_id) {
            Self::stop_transfer(transfer, true);
        }
    }

    /// Chunk was rejected (stale epoch / not held): abort silently without emitting a `paste` reply.
    pub(crate) fn drop_transfer(&mut self, paste_id: u32) {
        if let Some(transfer) = self.transfers.remove(&paste_id) {
            Self::stop_transfer(transfer, false);
        }
    }

    /// The pane was hidden or control changed: every upload ends, and its client hears about it. A
    /// path that is written already stays, and its upload is over.
    pub(crate) fn cancel_uploads(&mut self) {
        for (_, transfer) in self.transfers.drain() {
            Self::stop_transfer(transfer, true);
        }
    }

    /// Every take has its own epoch, so an upload of another one lost its control on the way.
    fn end_other_epochs(&mut self, epoch: u32) {
        for (_, transfer) in self.transfers.extract_if(|_, t| t.epoch != epoch) {
            Self::stop_transfer(transfer, true);
        }
    }

    /// Mount or channel ended: abort all transfers without emitting replies.
    pub(crate) fn dispose(&mut self) {
        let all: Vec<ActiveTransfer> = self.transfers.drain().map(|(_, t)| t).collect();
        for t in all {
            Self::stop_transfer(t, false);
        }
    }

    fn stop_transfer(mut transfer: ActiveTransfer, reply_rejected: bool) {
        let _ = transfer.tx.send(WorkerMsg::Cancel { reply_rejected });
        if let Some(cancel_tx) = transfer.cancel_tx.take() {
            let _ = cancel_tx.send(());
        }
    }

    fn reply_rejected(&self, paste_id: u32, is_file_upload: bool, is_first: bool) {
        if is_file_upload {
            self.callbacks
                .reply_file(paste_id, FileUploadStatus::Rejected);
        } else if is_first {
            self.callbacks.reply_paste(paste_id, PasteResult::Rejected);
        }
    }

    fn start_transfer(&mut self, chunk: LandingChunk, route: TerminalLandingRoute) {
        let paste_id = chunk.paste_id;
        let epoch = chunk.epoch;
        let total = chunk.total;
        let Some(received) = u32::try_from(chunk.data.len())
            .ok()
            .filter(|received| *received <= total)
        else {
            let is_file = matches!(chunk.kind, LandingKind::FileUpload { .. });
            if is_file {
                self.callbacks
                    .reply_file(paste_id, FileUploadStatus::Failed);
            } else {
                self.callbacks.reply_paste(paste_id, PasteResult::Failed);
            }
            return;
        };
        let (is_file_upload, image_type, upload_name, file_name) = match &chunk.kind {
            LandingKind::Image { image_type, .. } => (
                false,
                Some(*image_type),
                None,
                format!("sigo-clipboard.{}", terminal_image_extension(*image_type)),
            ),
            LandingKind::FileUpload { name } => (true, None, Some(name.clone()), name.clone()),
        };
        let finish_bracketed = (received == total).then_some(match &chunk.kind {
            LandingKind::Image { bracketed, .. } => *bracketed,
            LandingKind::FileUpload { .. } => false,
        });

        let (tx, rx) = mpsc::unbounded_channel();
        let (cancel_tx, cancel_rx) = oneshot::channel();
        let _ = tx.send(WorkerMsg::Chunk {
            offset: 0,
            data: chunk.data,
            finish_bracketed,
        });

        let callbacks = Arc::clone(&self.callbacks);
        self.tasks.spawn(run_transfer_worker(
            route, paste_id, epoch, total, file_name, image_type, callbacks, rx, cancel_rx,
        ));

        self.transfers.insert(
            paste_id,
            ActiveTransfer {
                epoch,
                total,
                received,
                is_file_upload,
                image_type,
                upload_name,
                tx,
                cancel_tx: Some(cancel_tx),
            },
        );
    }
}

#[expect(
    clippy::too_many_arguments,
    reason = "parameter struct waits for a second use"
)]
async fn run_transfer_worker(
    route: TerminalLandingRoute,
    paste_id: u32,
    epoch: u32,
    total: u32,
    file_name: String,
    image_type: Option<TerminalImageType>,
    callbacks: Arc<dyn MountLandingCallbacks>,
    mut rx: mpsc::UnboundedReceiver<WorkerMsg>,
    mut cancel_rx: oneshot::Receiver<()>,
) {
    let is_file_upload = image_type.is_none();
    let is_machine = route.machine.is_some();
    let mut image_or_machine_buf = if !is_file_upload || is_machine {
        vec![0u8; total as usize]
    } else {
        Vec::new()
    };
    let mut local_transfer: Option<LocalCoreFileTransfer> = None;

    let reply_fail = |callbacks: &Arc<dyn MountLandingCallbacks>| {
        if is_file_upload {
            callbacks.reply_file(paste_id, FileUploadStatus::Failed);
        } else {
            callbacks.reply_paste(paste_id, PasteResult::Failed);
        }
    };
    let reply_reject = |callbacks: &Arc<dyn MountLandingCallbacks>| {
        if is_file_upload {
            callbacks.reply_file(paste_id, FileUploadStatus::Rejected);
        } else {
            callbacks.reply_paste(paste_id, PasteResult::Rejected);
        }
    };

    // Open local core transfer immediately for non-machine routes (matching TS `openImageLanding`).
    if !is_machine {
        let opened = tokio::select! {
            biased;
            _ = &mut cancel_rx => {
                // Check whether cancel requested a Rejected reply.
                let mut should_reply = false;
                while let Ok(msg) = rx.try_recv() {
                    if let WorkerMsg::Cancel { reply_rejected } = msg {
                        should_reply = reply_rejected;
                    }
                }
                if should_reply {
                    reply_reject(&callbacks);
                }
                return;
            }
            res = LocalCoreFileTransfer::open(&route, &file_name, total) => res,
        };
        if let Ok(t) = opened {
            local_transfer = Some(t);
        } else {
            reply_fail(&callbacks);
            return;
        }
    }

    loop {
        let msg = tokio::select! {
            biased;
            _ = &mut cancel_rx => {
                let mut should_reply = false;
                while let Ok(m) = rx.try_recv() {
                    if let WorkerMsg::Cancel { reply_rejected } = m {
                        should_reply = reply_rejected;
                    }
                }
                if let Some(mut t) = local_transfer.take() {
                    t.close().await;
                }
                if should_reply {
                    reply_reject(&callbacks);
                }
                return;
            }
            maybe = rx.recv() => if let Some(m) = maybe { m } else {
                if let Some(mut t) = local_transfer.take() {
                    t.close().await;
                }
                return;
            },
        };

        match msg {
            WorkerMsg::Cancel { reply_rejected } => {
                if let Some(mut t) = local_transfer.take() {
                    t.close().await;
                }
                if reply_rejected {
                    reply_reject(&callbacks);
                }
                return;
            }
            WorkerMsg::Chunk {
                offset,
                data,
                finish_bracketed,
            } => {
                let end = offset as usize + data.len();
                if !image_or_machine_buf.is_empty()
                    && let Some(slot) = image_or_machine_buf.get_mut(offset as usize..end)
                {
                    slot.copy_from_slice(&data);
                }

                if !data.is_empty()
                    && let Some(t) = local_transfer.as_mut()
                {
                    let res = tokio::select! {
                        biased;
                        _ = &mut cancel_rx => {
                            let mut should_reply = false;
                            while let Ok(m) = rx.try_recv() {
                                if let WorkerMsg::Cancel { reply_rejected } = m {
                                    should_reply = reply_rejected;
                                }
                            }
                            t.close().await;
                            if should_reply {
                                reply_reject(&callbacks);
                            }
                            return;
                        }
                        r = t.chunk(offset, &data) => r,
                    };
                    if res.is_err() {
                        if let Some(mut t) = local_transfer.take() {
                            t.close().await;
                        }
                        reply_fail(&callbacks);
                        return;
                    }
                }

                // Chunks reach the worker only after `offset + len <= total` was checked.
                let received = offset.saturating_add(u32::try_from(data.len()).unwrap_or(u32::MAX));
                if is_file_upload && received > 0 {
                    callbacks.reply_file(paste_id, FileUploadStatus::Progress { received });
                }

                let Some(bracketed) = finish_bracketed else {
                    continue;
                };

                // All bytes received: validate image structure before finishing core transfer.
                if let Some(img_type) = image_type
                    && !valid_terminal_image(&image_or_machine_buf, img_type)
                {
                    if let Some(mut t) = local_transfer.take() {
                        t.close().await;
                    }
                    callbacks.reply_paste(paste_id, PasteResult::Invalid);
                    return;
                }

                let landed_res = if let Some(machine) = route.machine.as_ref() {
                    tokio::select! {
                        biased;
                        _ = &mut cancel_rx => {
                            let mut should_reply = false;
                            while let Ok(m) = rx.try_recv() {
                                if let WorkerMsg::Cancel { reply_rejected } = m {
                                    should_reply = reply_rejected;
                                }
                            }
                            if should_reply {
                                reply_reject(&callbacks);
                            }
                            return;
                        }
                        r = put_machine_terminal_file(&route, machine, &file_name, &image_or_machine_buf) => r,
                    }
                } else if let Some(mut t) = local_transfer.take() {
                    tokio::select! {
                        biased;
                        _ = &mut cancel_rx => {
                            let mut should_reply = false;
                            while let Ok(m) = rx.try_recv() {
                                if let WorkerMsg::Cancel { reply_rejected } = m {
                                    should_reply = reply_rejected;
                                }
                            }
                            t.close().await;
                            if should_reply {
                                reply_reject(&callbacks);
                            }
                            return;
                        }
                        r = t.finish() => r,
                    }
                } else {
                    Err(FileLandingError::Rejected("missing transfer"))
                };

                let Ok(landed) = landed_res else {
                    reply_fail(&callbacks);
                    return;
                };

                if is_file_upload {
                    if !callbacks.holds(epoch).await {
                        callbacks.reply_file(paste_id, FileUploadStatus::Rejected);
                    } else if landed.path.len() > MAX_TERMINAL_UPLOAD_PATH_BYTES {
                        callbacks.reply_file(paste_id, FileUploadStatus::Failed);
                    } else {
                        callbacks
                            .reply_file(paste_id, FileUploadStatus::Done { path: landed.path });
                    }
                    return;
                }

                let Some(argument) =
                    terminal_image_path_argument(&landed.path, landed.foreground.as_deref())
                else {
                    callbacks.reply_paste(paste_id, PasteResult::PathInvalid);
                    return;
                };
                let text = if bracketed {
                    format!("\x1b[200~{argument}\x1b[201~")
                } else {
                    argument
                };
                let written = tokio::select! {
                    biased;
                    written = callbacks.write(epoch, text.as_bytes()) => written,
                    _ = &mut cancel_rx => {
                        // A mount that ended has nobody to tell.
                        let told = std::iter::from_fn(|| rx.try_recv().ok())
                            .any(|msg| matches!(msg, WorkerMsg::Cancel { reply_rejected: true }));
                        if !told {
                            return;
                        }
                        false
                    }
                };
                let result = if written {
                    PasteResult::Done
                } else {
                    PasteResult::Rejected
                };
                callbacks.reply_paste(paste_id, result);
                return;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Passes the replies of image pastes on; control is always held.
    struct Replies(mpsc::UnboundedSender<(u32, PasteResult)>);

    impl MountLandingCallbacks for Replies {
        fn holds(&self, _: u32) -> BoxFuture<'_, bool> {
            Box::pin(async { true })
        }
        fn write(&self, _: u32, _: &[u8]) -> BoxFuture<'_, bool> {
            Box::pin(async { true })
        }
        fn reply_paste(&self, paste_id: u32, result: PasteResult) {
            let _ = self.0.send((paste_id, result));
        }
        fn reply_file(&self, _: u32, _: FileUploadStatus) {}
    }

    /// The first byte of an image that has more to come.
    fn first_chunk(paste_id: u32, epoch: u32) -> LandingChunk {
        LandingChunk {
            paste_id,
            epoch,
            total: 2,
            offset: 0,
            kind: LandingKind::Image {
                image_type: TerminalImageType::Png,
                bracketed: false,
            },
            data: vec![0x89],
        }
    }

    /// A Remote machine's terminal: nothing connects before the whole image is there.
    fn machine_route() -> TerminalLandingRoute {
        TerminalLandingRoute {
            socket_path: PathBuf::from("/nonexistent"),
            core_id: "core".parse().unwrap(),
            address: "t1".to_owned(),
            pid: 1,
            created_ms: 1,
            machine: Some(MachineLandingTarget {
                host_core_id: "host".parse().unwrap(),
                machine_name: "machine".to_owned(),
            }),
        }
    }

    #[tokio::test]
    async fn hiding_the_pane_ends_an_image_upload() {
        let (tx, mut replies) = mpsc::unbounded_channel();
        let mut images = MountImages::new(Arc::new(Replies(tx)), TaskTracker::new());
        images.receive(first_chunk(1, 5), Some(machine_route()));
        images.cancel_uploads();
        let reply = tokio::time::timeout(Duration::from_secs(5), replies.recv()).await;
        assert_eq!(reply, Ok(Some((1, PasteResult::Rejected))));
        assert!(images.transfers.is_empty());
    }

    #[tokio::test]
    async fn an_upload_ends_when_control_was_lost_and_taken_again() {
        let (tx, mut replies) = mpsc::unbounded_channel();
        let mut images = MountImages::new(Arc::new(Replies(tx)), TaskTracker::new());
        images.receive(first_chunk(1, 4), Some(machine_route()));
        images.receive(first_chunk(2, 4), Some(machine_route()));

        // Every take has its own epoch.
        images.receive(first_chunk(3, 5), Some(machine_route()));

        let mut ended = Vec::new();
        while ended.len() < 2 {
            let reply = tokio::time::timeout(Duration::from_secs(5), replies.recv());
            ended.push(reply.await.expect("an answer in time").expect("a reply"));
        }
        ended.sort_by_key(|(paste_id, _)| *paste_id);
        assert_eq!(
            ended,
            [(1, PasteResult::Rejected), (2, PasteResult::Rejected)]
        );
        assert_eq!(images.transfers.keys().copied().collect::<Vec<_>>(), [3]);
    }
}
