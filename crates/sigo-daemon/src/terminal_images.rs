//! Image paste & file upload landing over the terminal data channel (ADR-0027, ADR-0028, SIGO-839).
//!
//! Mirrors `apps/host-daemon/src/{terminal-data-images,terminal-image-format,terminal-image-path}.ts`:
//! - Structural format validation (PNG with CRC-32, GIF, JPEG, WebP; max 8192x8192 & 16M pixels).
//! - Platform-aware shell argument quoting for landed image paths.
//! - Chunked transfer to local `herdr-core` (`terminal.put_begin`/`put_chunk`/`put_finish`/`put_abort`)
//!   and buffered transfer to `hc machine` targets (`terminal.put` with 30s timeout).
//! - Per-mount paste lifecycle: max 4 concurrent transfers, cancel, drop, cancel_files, supersede, dispose.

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
use tokio::sync::{mpsc, oneshot};

/// Maximum image side length in pixels (matches TS `terminal-image-format.ts`).
const MAX_SIDE: u64 = 8192;
/// Maximum total pixels per pasted image (16M).
const MAX_PIXELS: u64 = 16 * 1024 * 1024;
/// Maximum concurrent in-flight pastes/uploads per mount.
pub const MAX_PASTES_PER_MOUNT: usize = 4;
/// Timeout for `hc machine` `terminal.put` transfer (matches `TERMINAL_IMAGE_MACHINE_PUT_TIMEOUT_MS`).
pub const MACHINE_PUT_TIMEOUT: Duration = Duration::from_secs(30);
/// Per-RPC timeout for local `terminal.put_*` calls.
const CORE_FILE_RPC_TIMEOUT: Duration = Duration::from_secs(5);

/// Route information describing the live terminal instance for a file landing transfer.
#[derive(Debug, Clone)]
pub struct TerminalLandingRoute {
    pub socket_path: PathBuf,
    pub core_id: String,
    pub address: String,
    pub pid: u32,
    pub created_ms: u64,
    pub machine: Option<MachineLandingTarget>,
}

/// Additional routing metadata when the terminal lives on a remote `hc machine`.
#[derive(Debug, Clone)]
pub struct MachineLandingTarget {
    pub host_core_id: String,
    pub machine_name: String,
}

/// Completed file landed on the target core.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LandedTerminalFile {
    pub path: String,
    pub foreground: Option<String>,
}

/// File extension corresponding to each supported `TerminalImageType`.
pub const fn terminal_image_extension(image_type: TerminalImageType) -> &'static str {
    match image_type {
        TerminalImageType::Png => "png",
        TerminalImageType::Jpeg => "jpg",
        TerminalImageType::Gif => "gif",
        TerminalImageType::Webp => "webp",
    }
}

// ---- Structural image format validation (mirrors `terminal-image-format.ts`) ----

const fn build_crc32_table() -> [u32; 256] {
    let mut table = [0u32; 256];
    let mut i = 0;
    while i < 256 {
        let mut c = i as u32;
        let mut k = 0;
        while k < 8 {
            if c & 1 != 0 {
                c = 0xedb8_8320 ^ (c >> 1);
            } else {
                c >>= 1;
            }
            k += 1;
        }
        table[i] = c;
        i += 1;
    }
    table
}

const CRC32_TABLE: [u32; 256] = build_crc32_table();

fn crc32(bytes: &[u8]) -> u32 {
    let mut crc = 0xffff_ffffu32;
    for &b in bytes {
        let idx = ((crc ^ u32::from(b)) & 0xff) as usize;
        crc = CRC32_TABLE[idx] ^ (crc >> 8);
    }
    !crc
}

fn size_ok(width: u64, height: u64) -> bool {
    width > 0
        && height > 0
        && width <= MAX_SIDE
        && height <= MAX_SIDE
        && width.saturating_mul(height) <= MAX_PIXELS
}

fn read_be_u16(bytes: &[u8], offset: usize) -> Option<u16> {
    let slice: [u8; 2] = bytes.get(offset..offset + 2)?.try_into().ok()?;
    Some(u16::from_be_bytes(slice))
}

fn read_be_u32(bytes: &[u8], offset: usize) -> Option<u32> {
    let slice: [u8; 4] = bytes.get(offset..offset + 4)?.try_into().ok()?;
    Some(u32::from_be_bytes(slice))
}

fn read_le_u16(bytes: &[u8], offset: usize) -> Option<u16> {
    let slice: [u8; 2] = bytes.get(offset..offset + 2)?.try_into().ok()?;
    Some(u16::from_le_bytes(slice))
}

fn read_le_u32(bytes: &[u8], offset: usize) -> Option<u32> {
    let slice: [u8; 4] = bytes.get(offset..offset + 4)?.try_into().ok()?;
    Some(u32::from_le_bytes(slice))
}

fn valid_png(bytes: &[u8]) -> bool {
    if bytes.len() < 8 || &bytes[..8] != b"\x89PNG\r\n\x1a\n" {
        return false;
    }
    let mut offset = 8usize;
    let mut index = 0usize;
    let mut has_data = false;
    while offset + 12 <= bytes.len() {
        let Some(length) = read_be_u32(bytes, offset) else {
            return false;
        };
        let Some(end) = offset
            .checked_add(12)
            .and_then(|v| v.checked_add(length as usize))
        else {
            return false;
        };
        if end > bytes.len() {
            return false;
        }
        let chunk_type = &bytes[offset + 4..offset + 8];
        let Some(expected_crc) = read_be_u32(bytes, end - 4) else {
            return false;
        };
        if crc32(&bytes[offset + 4..offset + 8 + length as usize]) != expected_crc {
            return false;
        }
        if index == 0 {
            if chunk_type != b"IHDR" || length != 13 {
                return false;
            }
            let Some(w) = read_be_u32(bytes, offset + 8) else {
                return false;
            };
            let Some(h) = read_be_u32(bytes, offset + 12) else {
                return false;
            };
            if !size_ok(u64::from(w), u64::from(h)) {
                return false;
            }
        }
        if chunk_type == b"IDAT" && length > 0 {
            has_data = true;
        }
        if chunk_type == b"IEND" {
            return length == 0 && end == bytes.len() && has_data;
        }
        offset = end;
        index += 1;
    }
    false
}

fn valid_gif(bytes: &[u8]) -> bool {
    if bytes.len() < 14 || (&bytes[..6] != b"GIF87a" && &bytes[..6] != b"GIF89a") {
        return false;
    }
    let Some(w) = read_le_u16(bytes, 6) else {
        return false;
    };
    let Some(h) = read_le_u16(bytes, 8) else {
        return false;
    };
    if !size_ok(u64::from(w), u64::from(h)) {
        return false;
    }
    if bytes[bytes.len() - 1] != 0x3b {
        return false;
    }
    bytes[13..].contains(&0x2c)
}

fn valid_jpeg(bytes: &[u8]) -> bool {
    if bytes.len() < 4 || bytes[0] != 0xff || bytes[1] != 0xd8 {
        return false;
    }
    if bytes[bytes.len() - 2] != 0xff || bytes[bytes.len() - 1] != 0xd9 {
        return false;
    }
    let mut offset = 2usize;
    let mut frame = false;
    while offset + 4 <= bytes.len() {
        if bytes[offset] != 0xff {
            return false;
        }
        let marker = bytes[offset + 1];
        if marker == 0xff {
            offset += 1;
            continue;
        }
        let Some(length) = read_be_u16(bytes, offset + 2) else {
            return false;
        };
        let seg_len = usize::from(length);
        if seg_len < 2 || offset + 2 + seg_len > bytes.len() {
            return false;
        }
        // SOF0-SOF15, excluding DHT (C4), JPG (C8), and DAC (CC).
        if (0xc0..=0xcf).contains(&marker) && !matches!(marker, 0xc4 | 0xc8 | 0xcc) {
            if seg_len < 8 {
                return false;
            }
            let Some(h) = read_be_u16(bytes, offset + 5) else {
                return false;
            };
            let Some(w) = read_be_u16(bytes, offset + 7) else {
                return false;
            };
            if !size_ok(u64::from(w), u64::from(h)) {
                return false;
            }
            frame = true;
        }
        if marker == 0xda {
            return frame;
        }
        offset += 2 + seg_len;
    }
    false
}

fn valid_webp(bytes: &[u8]) -> bool {
    if bytes.len() < 30 || &bytes[..4] != b"RIFF" || &bytes[8..12] != b"WEBP" {
        return false;
    }
    let Some(riff_len) = read_le_u32(bytes, 4) else {
        return false;
    };
    if riff_len as usize != bytes.len() - 8 {
        return false;
    }
    let chunk = &bytes[12..16];
    let Some(length) = read_le_u32(bytes, 16) else {
        return false;
    };
    let Some(end) = 20usize.checked_add(length as usize) else {
        return false;
    };
    if end > bytes.len() {
        return false;
    }
    match chunk {
        b"VP8 " => {
            if length < 10 || bytes[23] != 0x9d || bytes[24] != 0x01 || bytes[25] != 0x2a {
                return false;
            }
            let Some(w_raw) = read_le_u16(bytes, 26) else {
                return false;
            };
            let Some(h_raw) = read_le_u16(bytes, 28) else {
                return false;
            };
            size_ok(u64::from(w_raw & 0x3fff), u64::from(h_raw & 0x3fff))
        }
        b"VP8L" => {
            if length < 5 || bytes[20] != 0x2f {
                return false;
            }
            let Some(bits) = read_le_u32(bytes, 21) else {
                return false;
            };
            let w = u64::from(bits & 0x3fff) + 1;
            let h = u64::from((bits >> 14) & 0x3fff) + 1;
            size_ok(w, h)
        }
        b"VP8X" => {
            if length < 10 {
                return false;
            }
            let w =
                u64::from(bytes[24]) | (u64::from(bytes[25]) << 8) | (u64::from(bytes[26]) << 16);
            let h =
                u64::from(bytes[27]) | (u64::from(bytes[28]) << 8) | (u64::from(bytes[29]) << 16);
            size_ok(w + 1, h + 1)
        }
        _ => false,
    }
}

/// Validates that `bytes` structurally match the declared `TerminalImageType`.
pub fn valid_terminal_image(bytes: &[u8], image_type: TerminalImageType) -> bool {
    match image_type {
        TerminalImageType::Png => valid_png(bytes),
        TerminalImageType::Gif => valid_gif(bytes),
        TerminalImageType::Jpeg => valid_jpeg(bytes),
        TerminalImageType::Webp => valid_webp(bytes),
    }
}

// ---- Path argument quoting (mirrors `terminal-image-path.ts`) ----

/// Quotes a landed file path as a shell argument for the target platform (ADR-0027).
pub fn terminal_image_path_argument(path: &str, foreground: Option<&str>) -> Option<String> {
    if path.encode_utf16().count() > 4096 || path.chars().any(char::is_control) {
        return None;
    }
    if path.starts_with('/') {
        return Some(format!("'{}'", path.replace('\'', "'\\''")));
    }
    let is_windows_drive = path.len() >= 3
        && path.as_bytes()[0].is_ascii_alphabetic()
        && path.as_bytes()[1] == b':'
        && path.as_bytes()[2] == b'\\';
    let is_unc = path.starts_with("\\\\");
    if (!is_windows_drive && !is_unc) || path.contains('"') {
        return None;
    }
    let shell = foreground.map(|fg| {
        let lower = fg.to_ascii_lowercase();
        lower.strip_suffix(".exe").unwrap_or(&lower).to_owned()
    });
    if matches!(shell.as_deref(), Some("powershell" | "pwsh")) {
        let mut quoted = String::with_capacity(path.len() + 4);
        quoted.push('\'');
        for ch in path.chars() {
            if matches!(ch, '\'' | '\u{2018}' | '\u{2019}' | '\u{201A}' | '\u{201B}') {
                quoted.push(ch);
            }
            quoted.push(ch);
        }
        quoted.push('\'');
        return Some(quoted);
    }
    if path.contains('%') || path.contains('!') {
        return None;
    }
    if shell.as_deref() == Some("cmd")
        || !path.chars().any(|c| {
            matches!(
                c,
                '$' | '`' | '\u{201C}' | '\u{201D}' | '\u{201E}' | '\u{201F}'
            )
        })
    {
        return Some(format!("\"{path}\""));
    }
    None
}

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
    transfer_id: String,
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
            transfer_id: uuid::Uuid::new_v4().simple().to_string(),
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
        if reply.get("bytes").and_then(|v| v.as_u64()) != Some(expected_bytes) {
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
        let bytes = reply.get("bytes").and_then(|v| v.as_u64());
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
    let opts = CoreSessionOptions {
        framed: true,
        require_framed: true,
        expected_core_id: Some(machine.host_core_id.clone()),
        default_rpc_timeout: CORE_FILE_RPC_TIMEOUT,
        idle_heartbeat: None,
        ..Default::default()
    };
    let session = CoreSession::connect(&route.socket_path, opts).await?;
    struct CloseSessionOnDrop(CoreSession);
    impl Drop for CloseSessionOnDrop {
        fn drop(&mut self) {
            self.0.close("machine file transfer closed");
        }
    }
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
        let landed_bytes = reply.get("bytes").and_then(|v| v.as_u64());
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
pub enum LandingKind {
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
pub struct LandingChunk {
    pub paste_id: u32,
    pub epoch: u32,
    pub total: u32,
    pub offset: u32,
    pub kind: LandingKind,
    pub data: Vec<u8>,
}

/// Callbacks injected by the terminal records mount for settling pastes and writing paths.
pub trait MountLandingCallbacks: Send + Sync + 'static {
    fn holds(&self, epoch: u32) -> bool;
    fn write(&self, epoch: u32, bytes: &[u8]) -> bool;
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
pub struct MountImages {
    callbacks: Arc<dyn MountLandingCallbacks>,
    transfers: HashMap<u32, ActiveTransfer>,
}

impl MountImages {
    pub fn new(callbacks: Arc<dyn MountLandingCallbacks>) -> Self {
        Self {
            callbacks,
            transfers: HashMap::new(),
        }
    }

    pub fn receive(&mut self, chunk: LandingChunk, route: Option<TerminalLandingRoute>) {
        let is_file_upload = matches!(chunk.kind, LandingKind::FileUpload { .. });
        if chunk.total > MAX_TERMINAL_IMAGE_BYTES {
            self.reply_rejected(chunk.paste_id, is_file_upload, chunk.offset == 0);
            return;
        }
        // Clean up finished workers whose receivers have closed.
        self.transfers.retain(|_, t| !t.tx.is_closed());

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
        let next_received = chunk
            .offset
            .checked_add(chunk.data.len() as u32)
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
            // Worker will finish asynchronously and emit the final reply; keep entry only until closed?
            // Remove from active map once final chunk is handed off? No: keep so `cancel`/`supersede`
            // can still abort an in-flight `terminal.put` or `terminal.put_finish` before path commit!
        }
    }

    /// Client cancelled this paste (`paste_cancel`).
    pub fn cancel(&mut self, paste_id: u32) {
        if let Some(transfer) = self.transfers.remove(&paste_id) {
            Self::stop_transfer(transfer, true);
        }
    }

    /// Chunk was rejected (stale epoch / not held): abort silently without emitting a `paste` reply.
    pub fn drop_transfer(&mut self, paste_id: u32) {
        if let Some(transfer) = self.transfers.remove(&paste_id) {
            Self::stop_transfer(transfer, false);
        }
    }

    /// Cancel all in-flight `file_upload` transfers (on hide or control epoch change).
    pub fn cancel_files(&mut self) {
        let ids: Vec<u32> = self
            .transfers
            .iter()
            .filter(|(_, t)| t.is_file_upload && !t.tx.is_closed())
            .map(|(id, _)| *id)
            .collect();
        for id in ids {
            if let Some(t) = self.transfers.remove(&id) {
                Self::stop_transfer(t, true);
            }
        }
    }

    /// Subsequent user input arrived: cancel all uncommitted pastes/uploads.
    pub fn supersede(&mut self) {
        let all: Vec<ActiveTransfer> = self.transfers.drain().map(|(_, t)| t).collect();
        for t in all {
            if !t.tx.is_closed() {
                Self::stop_transfer(t, true);
            }
        }
    }

    /// Mount or channel ended: abort all transfers without emitting replies.
    pub fn dispose(&mut self) {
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
        let received = chunk.data.len() as u32;
        if received > total {
            let is_file = matches!(chunk.kind, LandingKind::FileUpload { .. });
            if is_file {
                self.callbacks
                    .reply_file(paste_id, FileUploadStatus::Failed);
            } else {
                self.callbacks.reply_paste(paste_id, PasteResult::Failed);
            }
            return;
        }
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
        tokio::spawn(run_transfer_worker(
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

#[allow(clippy::too_many_arguments)]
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
        match opened {
            Ok(t) => local_transfer = Some(t),
            Err(_) => {
                reply_fail(&callbacks);
                return;
            }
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
            maybe = rx.recv() => match maybe {
                Some(m) => m,
                None => {
                    if let Some(mut t) = local_transfer.take() {
                        t.close().await;
                    }
                    return;
                }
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
                if !image_or_machine_buf.is_empty() && end <= image_or_machine_buf.len() {
                    image_or_machine_buf[offset as usize..end].copy_from_slice(&data);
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

                let received = offset + data.len() as u32;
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
                    if !callbacks.holds(epoch) {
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
                let result = if callbacks.write(epoch, text.as_bytes()) {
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

    fn build_png(width: u32, height: u32, idat: &[u8]) -> Vec<u8> {
        fn push_chunk(out: &mut Vec<u8>, kind: &[u8; 4], data: &[u8]) {
            out.extend_from_slice(&(data.len() as u32).to_be_bytes());
            let crc_start = out.len();
            out.extend_from_slice(kind);
            out.extend_from_slice(data);
            let sum = crc32(&out[crc_start..]);
            out.extend_from_slice(&sum.to_be_bytes());
        }
        let mut out = b"\x89PNG\r\n\x1a\n".to_vec();
        let mut ihdr = Vec::with_capacity(13);
        ihdr.extend_from_slice(&width.to_be_bytes());
        ihdr.extend_from_slice(&height.to_be_bytes());
        ihdr.extend_from_slice(&[8, 6, 0, 0, 0]);
        push_chunk(&mut out, b"IHDR", &ihdr);
        if !idat.is_empty() {
            push_chunk(&mut out, b"IDAT", idat);
        }
        push_chunk(&mut out, b"IEND", &[]);
        out
    }

    #[test]
    fn validates_png_structure_crc_and_dimensions() {
        let valid = build_png(16, 16, &[0x78, 0x9c, 0x01, 0x00]);
        assert!(valid_terminal_image(&valid, TerminalImageType::Png));

        // Corrupt a byte inside IDAT -> CRC mismatch.
        let mut bad_crc = valid.clone();
        let idx = bad_crc.len() - 18;
        bad_crc[idx] ^= 0xff;
        assert!(!valid_terminal_image(&bad_crc, TerminalImageType::Png));

        // Missing IDAT -> invalid.
        let no_idat = build_png(16, 16, &[]);
        assert!(!valid_terminal_image(&no_idat, TerminalImageType::Png));

        // Over 16M pixel limit (8192 x 8192 = 64M > 16M) -> invalid.
        let too_many_pixels = build_png(8192, 8192, &[1]);
        assert!(!valid_terminal_image(
            &too_many_pixels,
            TerminalImageType::Png
        ));

        // Trailing garbage after IEND -> invalid.
        let mut trailing = valid;
        trailing.push(0);
        assert!(!valid_terminal_image(&trailing, TerminalImageType::Png));
    }

    #[test]
    fn validates_gif_jpeg_and_webp() {
        // GIF89a 10x10 with image descriptor 0x2c and trailer 0x3b.
        let mut gif = b"GIF89a".to_vec();
        gif.extend_from_slice(&10u16.to_le_bytes());
        gif.extend_from_slice(&10u16.to_le_bytes());
        gif.extend_from_slice(&[0, 0, 0, 0x2c, 0, 0x3b]);
        assert!(valid_terminal_image(&gif, TerminalImageType::Gif));
        let mut bad_gif = gif.clone();
        *bad_gif.last_mut().unwrap() = 0x00;
        assert!(!valid_terminal_image(&bad_gif, TerminalImageType::Gif));

        // Minimal JPEG SOI + SOF0 (8x4) + SOS + EOI.
        let jpeg: Vec<u8> = vec![
            0xff, 0xd8, // SOI
            0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x04, 0x00, 0x08, 0x01, 0x01, 0x11,
            0x00, // SOF0
            0xff, 0xda, 0x00, 0x02, // SOS
            0xff, 0xd9, // EOI
        ];
        assert!(valid_terminal_image(&jpeg, TerminalImageType::Jpeg));
        assert!(!valid_terminal_image(&jpeg[..15], TerminalImageType::Jpeg));

        // Minimal WebP VP8L (4x2).
        let mut webp = Vec::new();
        webp.extend_from_slice(b"RIFF");
        webp.extend_from_slice(&22u32.to_le_bytes()); // total len 30 - 8
        webp.extend_from_slice(b"WEBP");
        webp.extend_from_slice(b"VP8L");
        webp.extend_from_slice(&10u32.to_le_bytes());
        webp.push(0x2f);
        let bits: u32 = (4 - 1) | ((2 - 1) << 14);
        webp.extend_from_slice(&bits.to_le_bytes());
        webp.extend_from_slice(&[0; 5]);
        assert_eq!(webp.len(), 30);
        assert!(valid_terminal_image(&webp, TerminalImageType::Webp));
        let mut wrong_type = webp.clone();
        wrong_type[20] = 0x00;
        assert!(!valid_terminal_image(&wrong_type, TerminalImageType::Webp));
    }

    #[test]
    fn quotes_posix_and_windows_paths_like_host_daemon() {
        assert_eq!(
            terminal_image_path_argument("/tmp/sigo-clipboard.png", None).as_deref(),
            Some("'/tmp/sigo-clipboard.png'")
        );
        assert_eq!(
            terminal_image_path_argument("/tmp/it's a file.png", None).as_deref(),
            Some("'/tmp/it'\\''s a file.png'")
        );
        assert_eq!(
            terminal_image_path_argument("/tmp/bad\nname.png", None),
            None
        );
        assert_eq!(
            terminal_image_path_argument("C:\\Users\\a'b\\img.png", Some("pwsh.exe")).as_deref(),
            Some("'C:\\Users\\a''b\\img.png'")
        );
        assert_eq!(
            terminal_image_path_argument("C:\\Users\\a\\img.png", Some("cmd.exe")).as_deref(),
            Some("\"C:\\Users\\a\\img.png\"")
        );
        assert_eq!(
            terminal_image_path_argument("C:\\Users\\%TEMP%\\img.png", Some("cmd.exe")),
            None
        );
        assert_eq!(
            terminal_image_path_argument("C:\\Users\\$home\\img.png", None),
            None
        );
        assert_eq!(
            terminal_image_path_argument("relative/path.png", None),
            None
        );
    }
}
